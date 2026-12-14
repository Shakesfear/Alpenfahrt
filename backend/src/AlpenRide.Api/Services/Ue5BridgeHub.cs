using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;

namespace AlpenRide.Api.Services;

public sealed record Ue5BridgeStatus(
    bool Ue5SimConnected,
    bool Ue5StreamerConnected,
    int LaptopClients,
    int StreamPlayers,
    string? ActiveRouteId,
    string? LastUe5Info);

/// <summary>
/// Dual-channel low-latency WebSocket hub bridging the trainer laptop browser and the
/// RTX 5090 Unreal Engine 5.5 workstation renderer:
/// 1) /ws/sim?role=laptop|ue5  -> 60 Hz RiderPose, RoutePackage, WeatherState & Camera commands
/// 2) /ws/ps?role=player|streamer -> WebRTC Pixel Streaming SDP Offer/Answer + ICE signaling relay
/// </summary>
public sealed class Ue5BridgeHub
{
    private readonly ConcurrentDictionary<string, WebSocket> _laptopSockets = new();
    private readonly ConcurrentDictionary<string, WebSocket> _ue5Sockets = new();
    private readonly ConcurrentDictionary<string, WebSocket> _psPlayers = new();
    private readonly ConcurrentDictionary<string, WebSocket> _psStreamers = new();

    private readonly object _cacheLock = new();
    private string? _activeControllerId;
    private string? _lastRouteJson;
    private string? _lastRouteId;
    private string? _lastWeatherJson;
    private string? _lastProfileJson;
    private string? _lastUe5Info;

    public Ue5BridgeStatus GetStatus()
    {
        lock (_cacheLock)
        {
            return new Ue5BridgeStatus(
                Ue5SimConnected: !_ue5Sockets.IsEmpty,
                Ue5StreamerConnected: !_psStreamers.IsEmpty,
                LaptopClients: _laptopSockets.Count,
                StreamPlayers: _psPlayers.Count,
                ActiveRouteId: _lastRouteId,
                LastUe5Info: _lastUe5Info);
        }
    }

    public async Task HandleSimSocketAsync(WebSocket socket, string role, CancellationToken ct)
    {
        var id = Guid.NewGuid().ToString("N")[..10];
        bool isUe5 = string.Equals(role, "ue5", StringComparison.OrdinalIgnoreCase);
        var ownMap = isUe5 ? _ue5Sockets : _laptopSockets;
        ownMap[id] = socket;
        if (!isUe5)
        {
            lock (_cacheLock)
            {
                _activeControllerId = id;
            }
        }

        try
        {
            await BroadcastStatusAsync(ct);

            // Replay active route, weather, and rider profile immediately when UE5 connects late
            if (isUe5)
            {
                string? routeMsg;
                string? weatherMsg;
                string? profileMsg;
                lock (_cacheLock)
                {
                    routeMsg = _lastRouteJson;
                    weatherMsg = _lastWeatherJson;
                    profileMsg = _lastProfileJson;
                }
                if (routeMsg != null) await SendTextSafeAsync(socket, routeMsg, ct);
                if (weatherMsg != null) await SendTextSafeAsync(socket, weatherMsg, ct);
                if (profileMsg != null) await SendTextSafeAsync(socket, profileMsg, ct);
            }

            await ReadLoopAsync(socket, async msg =>
            {
                if (!isUe5)
                {
                    var msgType = TryGetStringProperty(msg, "type");
                    bool shouldForward;
                    lock (_cacheLock)
                    {
                        if (msgType == "claim_control")
                        {
                            _activeControllerId = id;
                            shouldForward = false;
                        }
                        else
                        {
                            if (_activeControllerId == null || msgType == "route_loaded" || msgType == "route_ref")
                            {
                                _activeControllerId = id;
                            }
                            shouldForward = string.Equals(_activeControllerId, id, StringComparison.Ordinal);
                        }
                    }

                    if (shouldForward)
                    {
                        var outbound = NormalizeAndCacheOutboundState(msg, msgType);
                        await BroadcastToMapAsync(_ue5Sockets, outbound, ct);
                    }
                }
                else
                {
                    CaptureUe5Info(msg);
                    await BroadcastToMapAsync(_laptopSockets, msg, ct);
                }
            }, ct);
        }
        finally
        {
            ownMap.TryRemove(id, out _);
            if (!isUe5)
            {
                lock (_cacheLock)
                {
                    if (string.Equals(_activeControllerId, id, StringComparison.Ordinal))
                    {
                        _activeControllerId = _laptopSockets.Keys.FirstOrDefault();
                    }
                }
            }
            await BroadcastStatusAsync(CancellationToken.None);
            await CloseSafeAsync(socket);
        }
    }

    public async Task HandlePixelStreamingSocketAsync(WebSocket socket, string role, CancellationToken ct)
    {
        var id = $"ps-{Guid.NewGuid().ToString("N")[..8]}";
        bool isStreamer = string.Equals(role, "streamer", StringComparison.OrdinalIgnoreCase);
        var ownMap = isStreamer ? _psStreamers : _psPlayers;
        ownMap[id] = socket;

        try
        {
            // Send standard Pixel Streaming WebRTC ICE config (LAN direct host candidates, zero external STUN needed)
            var configMsg = JsonSerializer.Serialize(new
            {
                type = "config",
                peerConnectionOptions = new { iceServers = Array.Empty<object>() },
            });
            await SendTextSafeAsync(socket, configMsg, ct);

            if (isStreamer)
            {
                // Request streamer identity & notify any waiting laptop players
                await SendTextSafeAsync(socket, "{\"type\":\"identify\"}", ct);
                foreach (var playerId in _psPlayers.Keys)
                {
                    var joinMsg = JsonSerializer.Serialize(new
                    {
                        type = "playerConnected",
                        playerId,
                        dataChannel = true,
                        sfu = false,
                        sendOffer = true,
                    });
                    await SendTextSafeAsync(socket, joinMsg, ct);
                }
            }
            else
            {
                // Notify connected UE5 streamer(s) that a laptop player joined and wants an Offer
                var joinMsg = JsonSerializer.Serialize(new
                {
                    type = "playerConnected",
                    playerId = id,
                    dataChannel = true,
                    sfu = false,
                    sendOffer = true,
                });
                await BroadcastToMapAsync(_psStreamers, joinMsg, ct);
            }

            await BroadcastStatusAsync(ct);

            await ReadLoopAsync(socket, async rawMsg =>
            {
                if (isStreamer)
                {
                    // Route streamer offer / iceCandidate to target playerId (or all players if omitted)
                    var targetPlayer = TryGetStringProperty(rawMsg, "playerId");
                    if (!string.IsNullOrWhiteSpace(targetPlayer) && _psPlayers.TryGetValue(targetPlayer, out var playerSock))
                    {
                        await SendTextSafeAsync(playerSock, rawMsg, ct);
                    }
                    else
                    {
                        await BroadcastToMapAsync(_psPlayers, rawMsg, ct);
                    }
                }
                else
                {
                    // Inject playerId into player answer / iceCandidate / offer and forward to UE5 streamer
                    var enriched = InjectPlayerId(rawMsg, id);
                    await BroadcastToMapAsync(_psStreamers, enriched, ct);
                }
            }, ct);
        }
        finally
        {
            ownMap.TryRemove(id, out _);
            if (!isStreamer)
            {
                var leftMsg = JsonSerializer.Serialize(new { type = "playerDisconnected", playerId = id });
                await BroadcastToMapAsync(_psStreamers, leftMsg, CancellationToken.None);
            }
            await BroadcastStatusAsync(CancellationToken.None);
            await CloseSafeAsync(socket);
        }
    }

    private string NormalizeAndCacheOutboundState(string json, string? msgType)
    {
        try
        {
            if (msgType is "route_loaded" or "route_ref")
            {
                var routeId = TryGetStringProperty(json, "routeId");
                if (!string.IsNullOrWhiteSpace(routeId))
                {
                    // Always send a compact ~70-byte route_ref over WebSocket so UE5 fetches full stations
                    // over localhost HTTP (/api/routes/{id}/ue5-route) with zero WebSocket frame size limits!
                    var refJson = JsonSerializer.Serialize(new { type = "route_ref", routeId });
                    lock (_cacheLock)
                    {
                        _lastRouteId = routeId;
                        _lastRouteJson = refJson;
                    }
                    return refJson;
                }
            }
            else if (msgType == "weather_update")
            {
                lock (_cacheLock)
                {
                    _lastWeatherJson = json;
                }
            }
            else if (msgType == "rider_profile")
            {
                lock (_cacheLock)
                {
                    _lastProfileJson = json;
                }
            }
        }
        catch
        {
            // Ignore malformed JSON cache inspect
        }
        return json;
    }

    private void CaptureUe5Info(string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.TryGetProperty("type", out var tProp) && tProp.GetString() == "ue5_status")
            {
                lock (_cacheLock)
                {
                    _lastUe5Info = json;
                }
            }
        }
        catch
        {
            // Ignore
        }
    }

    private async Task BroadcastStatusAsync(CancellationToken ct)
    {
        var st = GetStatus();
        var payload = JsonSerializer.Serialize(new
        {
            type = "bridge_status",
            ue5SimConnected = st.Ue5SimConnected,
            ue5StreamerConnected = st.Ue5StreamerConnected,
            laptopClients = st.LaptopClients,
            streamPlayers = st.StreamPlayers,
            activeRouteId = st.ActiveRouteId,
        });
        await BroadcastToMapAsync(_laptopSockets, payload, ct);
    }

    private static string? TryGetStringProperty(string json, string prop)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.TryGetProperty(prop, out var val) && val.ValueKind == JsonValueKind.String)
            {
                return val.GetString();
            }
        }
        catch
        {
            // Ignore
        }
        return null;
    }

    private static string InjectPlayerId(string json, string playerId)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.ValueKind != JsonValueKind.Object) return json;
            using var ms = new MemoryStream();
            using (var writer = new Utf8JsonWriter(ms))
            {
                writer.WriteStartObject();
                bool hasPlayerId = false;
                foreach (var prop in doc.RootElement.EnumerateObject())
                {
                    if (prop.NameEquals("playerId")) hasPlayerId = true;
                    prop.WriteTo(writer);
                }
                if (!hasPlayerId)
                {
                    writer.WriteString("playerId", playerId);
                }
                writer.WriteEndObject();
            }
            return Encoding.UTF8.GetString(ms.ToArray());
        }
        catch
        {
            return json;
        }
    }

    private static async Task ReadLoopAsync(WebSocket socket, Func<string, Task> onMessage, CancellationToken ct)
    {
        var buffer = new byte[64 * 1024];
        using var ms = new MemoryStream();
        while (socket.State == WebSocketState.Open && !ct.IsCancellationRequested)
        {
            WebSocketReceiveResult result;
            try
            {
                result = await socket.ReceiveAsync(buffer, ct);
            }
            catch
            {
                break;
            }
            if (result.MessageType == WebSocketMessageType.Close) break;
            ms.Write(buffer, 0, result.Count);
            if (result.EndOfMessage)
            {
                if (result.MessageType == WebSocketMessageType.Text)
                {
                    var text = Encoding.UTF8.GetString(ms.GetBuffer(), 0, (int)ms.Length);
                    await onMessage(text);
                }
                ms.SetLength(0);
            }
        }
    }

    private static async Task BroadcastToMapAsync(
        ConcurrentDictionary<string, WebSocket> map,
        string text,
        CancellationToken ct)
    {
        if (map.IsEmpty) return;
        var bytes = Encoding.UTF8.GetBytes(text);
        var seg = new ArraySegment<byte>(bytes);
        foreach (var kv in map)
        {
            if (kv.Value.State != WebSocketState.Open) continue;
            try
            {
                await kv.Value.SendAsync(seg, WebSocketMessageType.Text, true, ct);
            }
            catch
            {
                // Socket dropped concurrently
            }
        }
    }

    private static async Task SendTextSafeAsync(WebSocket socket, string text, CancellationToken ct)
    {
        if (socket.State != WebSocketState.Open) return;
        try
        {
            var bytes = Encoding.UTF8.GetBytes(text);
            await socket.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, ct);
        }
        catch
        {
            // Ignore closed socket
        }
    }

    private static async Task CloseSafeAsync(WebSocket socket)
    {
        if (socket.State is WebSocketState.Open or WebSocketState.CloseReceived)
        {
            try
            {
                await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "bye", CancellationToken.None);
            }
            catch
            {
                // Ignore
            }
        }
    }
}
