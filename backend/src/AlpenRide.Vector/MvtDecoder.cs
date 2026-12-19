using System.Buffers.Binary;
using System.IO.Compression;
using System.Text;

namespace AlpenRide.Vector;

public enum MvtGeomType
{
    Unknown = 0,
    Point = 1,
    LineString = 2,
    Polygon = 3,
}

public readonly record struct MvtPoint(int X, int Y);

public sealed class MvtFeature
{
    public MvtGeomType Type { get; init; }
    public Dictionary<string, object?> Properties { get; init; } = new();
    public List<List<MvtPoint>> Geometry { get; init; } = new();
}

public sealed class MvtLayer
{
    public string Name { get; init; } = string.Empty;
    public int Extent { get; init; } = 4096;
    public List<MvtFeature> Features { get; init; } = new();
}

/// <summary>
/// Zero-dependency native C# Mapbox Vector Tile (MVT 2.1 / Protobuf wire format) decoder.
/// Automatically handles gzip-compressed tiles, packed uint32 tags/geometry commands,
/// ZigZag delta coordinates, and string/int/double/bool property values.
/// </summary>
public static class MvtDecoder
{
    private const int MaxDecompressedMvtBytes = 16 * 1024 * 1024;

    public static Dictionary<string, MvtLayer> Decode(ReadOnlySpan<byte> raw)
    {
        byte[]? decompressed = null;
        if (raw.Length >= 2 && raw[0] == 0x1F && raw[1] == 0x8B)
        {
            using var ms = new MemoryStream(raw.ToArray());
            using var gz = new GZipStream(ms, CompressionMode.Decompress);
            using var outMs = new MemoryStream();
            var buf = new byte[16 * 1024];
            int total = 0;
            while (true)
            {
                int read = gz.Read(buf, 0, buf.Length);
                if (read == 0) break;
                total += read;
                if (total > MaxDecompressedMvtBytes)
                    throw new InvalidDataException($"Decompressed MVT tile exceeds {MaxDecompressedMvtBytes} byte safety limit.");
                outMs.Write(buf, 0, read);
            }
            decompressed = outMs.ToArray();
            raw = decompressed;
        }

        var layers = new Dictionary<string, MvtLayer>(StringComparer.Ordinal);
        int pos = 0;
        while (pos < raw.Length)
        {
            if (!TryReadVarint(raw, ref pos, out ulong tag)) break;
            int fieldNum = (int)(tag >> 3);
            int wireType = (int)(tag & 0x7);

            if (fieldNum == 3 && wireType == 2) // repeated Layer layers = 3
            {
                if (!TryReadVarint(raw, ref pos, out ulong len)) break;
                if (len > (ulong)(raw.Length - pos)) break;
                int sliceLen = (int)len;
                var layer = DecodeLayer(raw.Slice(pos, sliceLen));
                if (!string.IsNullOrEmpty(layer.Name))
                    layers[layer.Name] = layer;
                pos += sliceLen;
            }
            else
            {
                SkipField(raw, ref pos, wireType);
            }
        }
        return layers;
    }

    private static MvtLayer DecodeLayer(ReadOnlySpan<byte> data)
    {
        string name = string.Empty;
        int extent = 4096;
        var keys = new List<string>();
        var values = new List<object?>();
        var rawFeatures = new List<(int Start, int Length)>();

        int pos = 0;
        while (pos < data.Length)
        {
            if (!TryReadVarint(data, ref pos, out ulong tag)) break;
            int fieldNum = (int)(tag >> 3);
            int wireType = (int)(tag & 0x7);

            switch (fieldNum)
            {
                case 1 when wireType == 2: // name
                    name = ReadString(data, ref pos);
                    break;
                case 2 when wireType == 2: // repeated Feature
                {
                    if (!TryReadVarint(data, ref pos, out ulong len)) break;
                    int flen = (int)len;
                    if (pos + flen <= data.Length) rawFeatures.Add((pos, flen));
                    pos += flen;
                    break;
                }
                case 3 when wireType == 2: // repeated string keys
                    keys.Add(ReadString(data, ref pos));
                    break;
                case 4 when wireType == 2: // repeated Value values
                {
                    if (!TryReadVarint(data, ref pos, out ulong len)) break;
                    int vlen = (int)len;
                    if (pos + vlen <= data.Length) values.Add(DecodeValue(data.Slice(pos, vlen)));
                    pos += vlen;
                    break;
                }
                case 5 when wireType == 0: // uint32 extent
                    if (TryReadVarint(data, ref pos, out ulong ext)) extent = (int)ext;
                    break;
                default:
                    SkipField(data, ref pos, wireType);
                    break;
            }
        }

        var features = new List<MvtFeature>(rawFeatures.Count);
        foreach (var (start, length) in rawFeatures)
        {
            features.Add(DecodeFeature(data.Slice(start, length), keys, values));
        }

        return new MvtLayer { Name = name, Extent = extent > 0 ? extent : 4096, Features = features };
    }

    private static object? DecodeValue(ReadOnlySpan<byte> data)
    {
        int pos = 0;
        while (pos < data.Length)
        {
            if (!TryReadVarint(data, ref pos, out ulong tag)) break;
            int fieldNum = (int)(tag >> 3);
            int wireType = (int)(tag & 0x7);

            switch (fieldNum)
            {
                case 1 when wireType == 2: return ReadString(data, ref pos);
                case 2 when wireType == 5 && pos + 4 <= data.Length:
                    return BinaryPrimitives.ReadSingleLittleEndian(data.Slice(pos, 4));
                case 3 when wireType == 1 && pos + 8 <= data.Length:
                    return BinaryPrimitives.ReadDoubleLittleEndian(data.Slice(pos, 8));
                case 4 when wireType == 0 && TryReadVarint(data, ref pos, out ulong i64):
                    return (long)i64;
                case 5 when wireType == 0 && TryReadVarint(data, ref pos, out ulong u64):
                    return u64;
                case 6 when wireType == 0 && TryReadVarint(data, ref pos, out ulong s64):
                    return DecodeZigZag64(s64);
                case 7 when wireType == 0 && TryReadVarint(data, ref pos, out ulong b):
                    return b != 0;
                default:
                    SkipField(data, ref pos, wireType);
                    break;
            }
        }
        return null;
    }

    private static MvtFeature DecodeFeature(
        ReadOnlySpan<byte> data,
        List<string> keys,
        List<object?> values)
    {
        var geomType = MvtGeomType.Unknown;
        var props = new Dictionary<string, object?>(StringComparer.Ordinal);
        var geomCmds = new List<uint>();

        int pos = 0;
        while (pos < data.Length)
        {
            if (!TryReadVarint(data, ref pos, out ulong tag)) break;
            int fieldNum = (int)(tag >> 3);
            int wireType = (int)(tag & 0x7);

            switch (fieldNum)
            {
                case 2 when wireType == 2: // packed uint32 tags
                {
                    if (!TryReadVarint(data, ref pos, out ulong len)) break;
                    int end = Math.Min(data.Length, pos + (int)len);
                    while (pos < end)
                    {
                        if (!TryReadVarint(data, ref pos, out ulong kIdx)) break;
                        if (pos >= end || !TryReadVarint(data, ref pos, out ulong vIdx)) break;
                        if ((int)kIdx < keys.Count && (int)vIdx < values.Count)
                            props[keys[(int)kIdx]] = values[(int)vIdx];
                    }
                    break;
                }
                case 3 when wireType == 0: // GeomType
                    if (TryReadVarint(data, ref pos, out ulong gt)) geomType = (MvtGeomType)gt;
                    break;
                case 4 when wireType == 2: // packed uint32 geometry
                {
                    if (!TryReadVarint(data, ref pos, out ulong len)) break;
                    int end = Math.Min(data.Length, pos + (int)len);
                    while (pos < end && TryReadVarint(data, ref pos, out ulong cmd))
                        geomCmds.Add((uint)cmd);
                    break;
                }
                default:
                    SkipField(data, ref pos, wireType);
                    break;
            }
        }

        return new MvtFeature
        {
            Type = geomType,
            Properties = props,
            Geometry = DecodeGeometryCommands(geomCmds, geomType),
        };
    }

    private static List<List<MvtPoint>> DecodeGeometryCommands(List<uint> cmds, MvtGeomType type)
    {
        var rings = new List<List<MvtPoint>>();
        List<MvtPoint>? current = null;
        int x = 0, y = 0;
        int i = 0;

        while (i < cmds.Count)
        {
            uint cmdInt = cmds[i++];
            uint cmdId = cmdInt & 0x7;
            int count = (int)(cmdInt >> 3);

            if (cmdId == 1) // MoveTo
            {
                for (int k = 0; k < count && i + 1 < cmds.Count; k++)
                {
                    x += DecodeZigZag32(cmds[i++]);
                    y += DecodeZigZag32(cmds[i++]);
                    if (type == MvtGeomType.Point)
                    {
                        current ??= new List<MvtPoint>();
                        if (rings.Count == 0) rings.Add(current);
                        current.Add(new MvtPoint(x, y));
                    }
                    else
                    {
                        current = new List<MvtPoint> { new(x, y) };
                        rings.Add(current);
                    }
                }
            }
            else if (cmdId == 2) // LineTo
            {
                for (int k = 0; k < count && i + 1 < cmds.Count; k++)
                {
                    x += DecodeZigZag32(cmds[i++]);
                    y += DecodeZigZag32(cmds[i++]);
                    current?.Add(new MvtPoint(x, y));
                }
            }
            else if (cmdId == 7) // ClosePath
            {
                if (current != null && current.Count > 0)
                    current.Add(current[0]);
            }
        }
        return rings;
    }

    private static int DecodeZigZag32(uint v) => (int)((v >> 1) ^ (uint)-(int)(v & 1));
    private static long DecodeZigZag64(ulong v) => (long)((v >> 1) ^ (ulong)-(long)(v & 1));

    private static string ReadString(ReadOnlySpan<byte> data, ref int pos)
    {
        if (!TryReadVarint(data, ref pos, out ulong len)) return string.Empty;
        int slen = (int)len;
        if (pos + slen > data.Length) { pos = data.Length; return string.Empty; }
        var s = Encoding.UTF8.GetString(data.Slice(pos, slen));
        pos += slen;
        return s;
    }

    private static bool TryReadVarint(ReadOnlySpan<byte> data, ref int pos, out ulong value)
    {
        value = 0;
        int shift = 0;
        while (pos < data.Length && shift < 64)
        {
            byte b = data[pos++];
            value |= (ulong)(b & 0x7F) << shift;
            if ((b & 0x80) == 0) return true;
            shift += 7;
        }
        return false;
    }

    private static void SkipField(ReadOnlySpan<byte> data, ref int pos, int wireType)
    {
        switch (wireType)
        {
            case 0:
                TryReadVarint(data, ref pos, out _);
                break;
            case 1:
                pos = Math.Min(data.Length, pos + 8);
                break;
            case 2:
                if (TryReadVarint(data, ref pos, out ulong len))
                    pos = Math.Min(data.Length, pos + (int)len);
                break;
            case 5:
                pos = Math.Min(data.Length, pos + 4);
                break;
            default:
                pos = data.Length;
                break;
        }
    }
}
