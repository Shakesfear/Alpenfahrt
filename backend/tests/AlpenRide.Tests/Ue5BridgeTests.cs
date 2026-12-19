using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using AlpenRide.Api.Services;
using Microsoft.AspNetCore.Mvc.Testing;
using Xunit;

namespace AlpenRide.Tests;

[CollectionDefinition("AlpenRideApi")]
public sealed class AlpenRideApiCollection : ICollectionFixture<IsolatedAlpenRideFactory> { }

public sealed class IsolatedAlpenRideFactory : WebApplicationFactory<Program>, IDisposable
{
    private readonly string _tempDir;
    private readonly string? _prevDbPath;
    private readonly string? _prevBlePath;

    public IsolatedAlpenRideFactory()
    {
        _tempDir = Path.Combine(Path.GetTempPath(), $"alpenride_ue5test_{Guid.NewGuid():N}");
        Directory.CreateDirectory(_tempDir);
        _prevDbPath = Environment.GetEnvironmentVariable("CYCLING_DB_PATH");
        _prevBlePath = Environment.GetEnvironmentVariable("ALPENRIDE_BLE_LOG_PATH");
        Environment.SetEnvironmentVariable("CYCLING_DB_PATH", Path.Combine(_tempDir, "test.sqlite"));
        Environment.SetEnvironmentVariable("ALPENRIDE_BLE_LOG_PATH", Path.Combine(_tempDir, "ble-debug.jsonl"));
    }

    public new void Dispose()
    {
        base.Dispose();
        Environment.SetEnvironmentVariable("CYCLING_DB_PATH", _prevDbPath);
        Environment.SetEnvironmentVariable("ALPENRIDE_BLE_LOG_PATH", _prevBlePath);
        try
        {
            if (Directory.Exists(_tempDir)) Directory.Delete(_tempDir, recursive: true);
        }
        catch
        {
            // ignore Windows file release timing
        }
    }
}

[Collection("AlpenRideApi")]
public sealed class Ue5BridgeTests
{
    private readonly IsolatedAlpenRideFactory _factory;

    public Ue5BridgeTests(IsolatedAlpenRideFactory factory)
    {
        _factory = factory;
    }

    [Fact]
    public async Task WebSocketSimBridge_RelaysAndReplaysRouteToLateJoiningUe5()
    {
        var wsClient = _factory.Server.CreateWebSocketClient();
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(8));

        using var laptopWs = await wsClient.ConnectAsync(new Uri(_factory.Server.BaseAddress, "/ws/sim?role=laptop"), cts.Token);
        // Drain initial bridge_status
        var initMsg = await ReceiveTextAsync(laptopWs, cts.Token);
        Assert.Contains("bridge_status", initMsg);

        // Laptop sends route_loaded BEFORE UE5 connects
        var routeMsg = "{\"type\":\"route_loaded\",\"routeId\":\"swiss-gotthard-tremola\",\"name\":\"St. Gotthard Pass\"}";
        await SendTextAsync(laptopWs, routeMsg, cts.Token);

        // Now UE5 connects late -> should immediately receive the compact route_ref message (<128 bytes)!
        using var ue5Ws = await wsClient.ConnectAsync(new Uri(_factory.Server.BaseAddress, "/ws/sim?role=ue5"), cts.Token);
        var replayed = await ReceiveTextAsync(ue5Ws, cts.Token);
        Assert.Contains("route_ref", replayed);
        Assert.Contains("swiss-gotthard-tremola", replayed);
        Assert.True(replayed.Length < 128, $"Expected compact route_ref (<128B), got {replayed.Length}B");

        // Check REST /api/ue5/status reports both connected
        using var http = _factory.CreateClient();
        var statusJson = await http.GetStringAsync("/api/ue5/status", cts.Token);
        using var doc = JsonDocument.Parse(statusJson);
        Assert.True(doc.RootElement.GetProperty("ue5SimConnected").GetBoolean());
        Assert.Equal(1, doc.RootElement.GetProperty("laptopClients").GetInt32());
        Assert.Equal("swiss-gotthard-tremola", doc.RootElement.GetProperty("activeRouteId").GetString());

        // Check REST /api/routes/{id}/ue5-route serves full compact station payload over HTTP
        var routeJson = await http.GetStringAsync("/api/routes/swiss-gotthard-tremola/ue5-route", cts.Token);
        using var routeDoc = JsonDocument.Parse(routeJson);
        Assert.Equal("route_loaded", routeDoc.RootElement.GetProperty("type").GetString());
        Assert.Equal("swiss-gotthard-tremola", routeDoc.RootElement.GetProperty("routeId").GetString());
        Assert.True(routeDoc.RootElement.GetProperty("stations").GetArrayLength() > 100);
    }

    [Fact]
    public void Ue5BridgeHub_PersistsAndReadsBackBleDebugJsonl()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), $"alpenride_ble_{Guid.NewGuid():N}");
        var logPath = Path.Combine(tempDir, "ble-debug.jsonl");
        try
        {
            var hub = new Ue5BridgeHub(logPath);
            hub.RecordBleDebugJson("{\"trainer\":{\"state\":\"connected\",\"w\":0},\"dbg\":{\"ch\":\"FTMS\"}}");
            hub.RecordBleDebugJson("not-json");
            var lines = hub.ReadRecentBleDebugLines(10);
            Assert.Single(lines);
            using var doc = JsonDocument.Parse(lines[0]);
            Assert.Equal("http", doc.RootElement.GetProperty("src").GetString());
            Assert.Equal("FTMS", doc.RootElement.GetProperty("data").GetProperty("dbg").GetProperty("ch").GetString());
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true);
        }
    }

    private static async Task SendTextAsync(WebSocket ws, string text, CancellationToken ct)
    {
        var bytes = Encoding.UTF8.GetBytes(text);
        await ws.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, ct);
    }

    private static async Task<string> ReceiveTextAsync(WebSocket ws, CancellationToken ct)
    {
        var buf = new byte[16 * 1024];
        var res = await ws.ReceiveAsync(buf, ct);
        return Encoding.UTF8.GetString(buf, 0, res.Count);
    }
}
