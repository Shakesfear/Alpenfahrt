using System.Buffers.Binary;

namespace AlpenRide.Terrain;

public sealed class DecodedQuantizedMesh
{
    public required float MinHeight { get; init; }
    public required float MaxHeight { get; init; }
    public required int VertexCount { get; init; }
    public required float[] UNorm { get; init; }
    public required float[] VNorm { get; init; }
    public required float[] Heights { get; init; }
    public required uint[] Indices { get; init; }
}

/// <summary>
/// High-performance zero-dependency Cesium Quantized Mesh 1.0 binary parser (`Span<byte>`).
/// Decodes ZigZag delta-encoded vertex buffers and High-Water-Mark triangle indices.
/// </summary>
public static class QuantizedMeshDecoder
{
    private const int HeaderSizeBytes = 88;
    private const float MaxQuant = 32767f;

    private static int DecodeZigZag(ushort val) => (val >> 1) ^ -(val & 1);

    public static DecodedQuantizedMesh Parse(ReadOnlySpan<byte> data)
    {
        if (data.Length < HeaderSizeBytes + 8)
            throw new InvalidDataException("Quantized mesh buffer is too small.");

        float minHeight = BinaryPrimitives.ReadSingleLittleEndian(data.Slice(24, 4));
        float maxHeight = BinaryPrimitives.ReadSingleLittleEndian(data.Slice(28, 4));

        int offset = HeaderSizeBytes;
        uint vertexCountU = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(offset, 4));
        offset += 4;

        if (vertexCountU == 0 || vertexCountU > 2_000_000)
            throw new InvalidDataException($"Invalid quantized mesh vertexCount={vertexCountU}.");
        int vertexCount = (int)vertexCountU;
        long vertexBytes = (long)vertexCount * 6L;
        if (offset + vertexBytes + 4L > data.Length)
            throw new InvalidDataException($"Truncated quantized mesh vertex buffer (vertexCount={vertexCount}).");

        var uNorm = new float[vertexCount];
        var vNorm = new float[vertexCount];
        var heights = new float[vertexCount];

        int uOff = offset;
        int vOff = uOff + vertexCount * 2;
        int hOff = vOff + vertexCount * 2;
        offset = hOff + vertexCount * 2;

        int uAcc = 0, vAcc = 0, hAcc = 0;
        float hSpan = maxHeight - minHeight;

        for (int i = 0; i < vertexCount; i++)
        {
            uAcc += DecodeZigZag(BinaryPrimitives.ReadUInt16LittleEndian(data.Slice(uOff + i * 2, 2)));
            vAcc += DecodeZigZag(BinaryPrimitives.ReadUInt16LittleEndian(data.Slice(vOff + i * 2, 2)));
            hAcc += DecodeZigZag(BinaryPrimitives.ReadUInt16LittleEndian(data.Slice(hOff + i * 2, 2)));

            uNorm[i] = Math.Clamp(uAcc / MaxQuant, 0f, 1f);
            vNorm[i] = Math.Clamp(vAcc / MaxQuant, 0f, 1f);
            heights[i] = minHeight + Math.Clamp(hAcc / MaxQuant, 0f, 1f) * hSpan;
        }

        // Index data is 2-byte or 4-byte aligned depending on vertexCount > 65536
        bool is32Bit = vertexCount > 65536;
        int align = is32Bit ? 4 : 2;
        int rem = offset % align;
        if (rem != 0) offset += align - rem;

        if (offset + 4 > data.Length)
            throw new InvalidDataException("Truncated quantized mesh index header.");

        uint triCountU = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(offset, 4));
        offset += 4;
        long idxCountL = (long)triCountU * 3L;
        int elemSize = is32Bit ? 4 : 2;
        if (triCountU > 4_000_000 || offset + idxCountL * elemSize > data.Length)
            throw new InvalidDataException($"Invalid quantized mesh triangleCount={triCountU}.");
        int idxCount = (int)idxCountL;
        var indices = new uint[idxCount];

        uint highest = 0;
        if (is32Bit)
        {
            for (int i = 0; i < idxCount; i++)
            {
                uint code = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(offset, 4));
                offset += 4;
                if (code > highest)
                    throw new InvalidDataException("Invalid high-water-mark index code.");
                uint idx = highest - code;
                if (idx >= vertexCountU)
                    throw new InvalidDataException($"Triangle index {idx} out of bounds.");
                indices[i] = idx;
                if (code == 0) highest++;
            }
        }
        else
        {
            for (int i = 0; i < idxCount; i++)
            {
                uint code = BinaryPrimitives.ReadUInt16LittleEndian(data.Slice(offset, 2));
                offset += 2;
                if (code > highest)
                    throw new InvalidDataException("Invalid high-water-mark index code.");
                uint idx = highest - code;
                if (idx >= vertexCountU)
                    throw new InvalidDataException($"Triangle index {idx} out of bounds.");
                indices[i] = idx;
                if (code == 0) highest++;
            }
        }

        return new DecodedQuantizedMesh
        {
            MinHeight = minHeight,
            MaxHeight = maxHeight,
            VertexCount = vertexCount,
            UNorm = uNorm,
            VNorm = vNorm,
            Heights = heights,
            Indices = indices,
        };
    }
}
