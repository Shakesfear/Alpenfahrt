using System.Buffers.Binary;
using System.Globalization;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Xml.Linq;
using AlpenRide.Core;

namespace AlpenRide.Geo;

/// <summary>
/// Imports historical cycling activities from Garmin/Wahoo/Zwift binary `.FIT`, `.GPX`
/// (with Garmin TrackPointExtension power/HR/cadence), `.TCX`, and compressed archives
/// (`.fit.gz`, `.gpx.gz`, `.tcx.gz`, `.gz`, `.zip`, including Strava &amp; Garmin bulk ZIPs)
/// into normalized `RideSession` objects for 6-month PMC (CTL/ATL/TSB) and PDC analysis.
/// </summary>
public static class ActivityImporter
{
    private const long FitEpochUnixSec = 631_065_600L;
    private const int MaxDecompressedBytes = 64 * 1024 * 1024;
    private const long MaxTotalArchiveDecompressedBytes = 256L * 1024 * 1024;
    private const int MaxZipEntries = 2000;

    private sealed class DecompressionBudget
    {
        public long Remaining = MaxTotalArchiveDecompressedBytes;
    }

    /// <summary>
    /// Parses a single activity file (`.fit`, `.gpx`, `.tcx`), transparently decompressing
    /// `.fit.gz` / `.gpx.gz` / `.tcx.gz` (GZip or ZLib) or a single-activity `.zip`.
    /// </summary>
    public static RideSession ParseActivityFile(string fileName, byte[] bytes)
    {
        var (rides, errors) = ParseActivityFileOrArchive(fileName, bytes);
        if (rides.Count > 0) return rides[0];
        throw new InvalidOperationException(errors.Count > 0 ? errors[0] : $"No supported activity found in '{fileName}'.");
    }

    /// <summary>
    /// Parses either a single activity file (raw or GZip/ZLib-compressed) OR a `.zip` archive
    /// containing one or many `.fit`, `.fit.gz`, `.gpx`, `.gpx.gz`, `.tcx`, `.tcx.gz` entries
    /// (such as Garmin Connect `_ACTIVITY.zip` or Strava bulk `export_*.zip`).
    /// </summary>
    public static (List<RideSession> Rides, List<string> Errors) ParseActivityFileOrArchive(
        string fileName,
        byte[] bytes,
        int depth = 0) => ParseActivityFileOrArchiveCore(fileName, bytes, depth, new DecompressionBudget());

    private static (List<RideSession> Rides, List<string> Errors) ParseActivityFileOrArchiveCore(
        string fileName,
        byte[] bytes,
        int depth,
        DecompressionBudget budget)
    {
        var rides = new List<RideSession>();
        var errors = new List<string>();

        if (bytes.Length == 0)
        {
            errors.Add($"{fileName}: File is empty.");
            return (rides, errors);
        }
        if (depth > 2)
        {
            errors.Add($"{fileName}: Nested archive depth limit exceeded.");
            return (rides, errors);
        }

        // 1. ZIP archive (Garmin Connect single .fit.zip OR Strava/Garmin multi-file bulk .zip)
        if (LooksLikeZip(bytes) || fileName.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
        {
            try
            {
                using var ms = new MemoryStream(bytes, writable: false);
                using var archive = new ZipArchive(ms, ZipArchiveMode.Read, leaveOpen: false);
                int processedEntries = 0;
                foreach (var entry in archive.Entries)
                {
                    if (processedEntries >= MaxZipEntries)
                    {
                        errors.Add($"{fileName}: Reached archive entry limit ({MaxZipEntries}).");
                        break;
                    }
                    // Skip directories, macOS metadata, and non-activity companion files (e.g. activities.csv)
                    if (string.IsNullOrEmpty(entry.Name) || entry.FullName.EndsWith('/')) continue;
                    if (entry.FullName.StartsWith("__MACOSX/", StringComparison.OrdinalIgnoreCase) ||
                        entry.Name.StartsWith("._", StringComparison.Ordinal))
                        continue;
                    if (!IsSupportedArchiveEntryName(entry.Name))
                        continue;

                    processedEntries++;
                    try
                    {
                        if (budget.Remaining <= 0)
                        {
                            errors.Add($"{fileName}: Reached total archive decompression limit ({MaxTotalArchiveDecompressedBytes / (1024 * 1024)} MB).");
                            break;
                        }
                        int entryLimit = (int)Math.Min(MaxDecompressedBytes, budget.Remaining);
                        using var es = entry.Open();
                        var entryBytes = ReadBoundedBytes(es, entryLimit, entry.FullName);
                        budget.Remaining -= entryBytes.Length;
                        var (subRides, subErrors) = ParseActivityFileOrArchiveCore(entry.Name, entryBytes, depth + 1, budget);
                        rides.AddRange(subRides);
                        errors.AddRange(subErrors);
                    }
                    catch (Exception ex)
                    {
                        errors.Add($"{entry.FullName}: {ex.Message}");
                    }
                }
                if (rides.Count == 0 && errors.Count == 0)
                {
                    errors.Add($"{fileName}: ZIP archive contained no .fit, .gpx, or .tcx activity files.");
                }
            }
            catch (Exception ex)
            {
                errors.Add($"{fileName}: Invalid ZIP archive ({ex.Message}).");
            }
            return (rides, errors);
        }

        // 2. GZip-compressed activity (e.g. Strava `.fit.gz`, `.gpx.gz`, `.tcx.gz`)
        if (LooksLikeGzip(bytes) || fileName.EndsWith(".gz", StringComparison.OrdinalIgnoreCase))
        {
            try
            {
                using var ms = new MemoryStream(bytes, writable: false);
                using var gz = new GZipStream(ms, CompressionMode.Decompress, leaveOpen: false);
                var raw = ReadBoundedBytes(gz, MaxDecompressedBytes, fileName);
                var innerName = fileName.EndsWith(".gz", StringComparison.OrdinalIgnoreCase)
                    ? fileName[..^3]
                    : fileName;
                return ParseActivityFileOrArchive(innerName, raw, depth + 1);
            }
            catch (Exception ex)
            {
                errors.Add($"{fileName}: Failed to decompress GZip file ({ex.Message}).");
                return (rides, errors);
            }
        }

        // 3. ZLib-compressed activity stream (RFC 1950 header, e.g. 0x78 0x9C / 0x78 0xDA)
        if (LooksLikeZlib(bytes))
        {
            try
            {
                using var ms = new MemoryStream(bytes, writable: false);
                using var zl = new ZLibStream(ms, CompressionMode.Decompress, leaveOpen: false);
                var raw = ReadBoundedBytes(zl, MaxDecompressedBytes, fileName);
                if (LooksLikeFit(raw) || LooksLikeXmlActivity(raw))
                {
                    return ParseActivityFileOrArchive(fileName, raw, depth + 1);
                }
            }
            catch
            {
                // Not a valid ZLib stream; fall through to standard parser
            }
        }

        // 4. Uncompressed raw .FIT / .TCX / .GPX
        try
        {
            rides.Add(ParseRawActivityBytes(fileName, bytes));
        }
        catch (Exception ex)
        {
            errors.Add($"{fileName}: {ex.Message}");
        }
        return (rides, errors);
    }

    private static RideSession ParseRawActivityBytes(string fileName, byte[] bytes)
    {
        var ext = Path.GetExtension(fileName).ToLowerInvariant();
        if (LooksLikeFit(bytes)) return ParseFit(fileName, bytes);

        return ext switch
        {
            ".fit" => ParseFit(fileName, bytes),
            ".tcx" => ParseTcx(fileName, Encoding.UTF8.GetString(bytes)),
            ".gpx" => ParseGpx(fileName, Encoding.UTF8.GetString(bytes)),
            _ => Encoding.UTF8.GetString(bytes).Contains("<TrainingCenterDatabase", StringComparison.OrdinalIgnoreCase)
                ? ParseTcx(fileName, Encoding.UTF8.GetString(bytes))
                : ParseGpx(fileName, Encoding.UTF8.GetString(bytes)),
        };
    }

    private static bool IsSupportedArchiveEntryName(string name)
    {
        var lower = name.ToLowerInvariant();
        return lower.EndsWith(".fit", StringComparison.Ordinal) ||
               lower.EndsWith(".fit.gz", StringComparison.Ordinal) ||
               lower.EndsWith(".gpx", StringComparison.Ordinal) ||
               lower.EndsWith(".gpx.gz", StringComparison.Ordinal) ||
               lower.EndsWith(".tcx", StringComparison.Ordinal) ||
               lower.EndsWith(".tcx.gz", StringComparison.Ordinal) ||
               lower.EndsWith(".zip", StringComparison.Ordinal);
    }

    private static bool LooksLikeZip(byte[] bytes) =>
        bytes.Length >= 4 && bytes[0] == 0x50 && bytes[1] == 0x4B &&
        (bytes[2] == 0x03 || bytes[2] == 0x05 || bytes[2] == 0x07);

    private static bool LooksLikeGzip(byte[] bytes) =>
        bytes.Length >= 2 && bytes[0] == 0x1F && bytes[1] == 0x8B;

    private static bool LooksLikeZlib(byte[] bytes) =>
        bytes.Length >= 2 && bytes[0] == 0x78 && (bytes[1] == 0x01 || bytes[1] == 0x5E || bytes[1] == 0x9C || bytes[1] == 0xDA);

    private static bool LooksLikeXmlActivity(byte[] bytes)
    {
        var prefix = Encoding.UTF8.GetString(bytes, 0, Math.Min(bytes.Length, 512));
        return prefix.Contains("<gpx", StringComparison.OrdinalIgnoreCase) ||
               prefix.Contains("<TrainingCenterDatabase", StringComparison.OrdinalIgnoreCase);
    }

    private static byte[] ReadBoundedBytes(Stream stream, int maxBytes, string label)
    {
        using var outMs = new MemoryStream();
        var buf = new byte[65536];
        int total = 0;
        int read;
        while ((read = stream.Read(buf, 0, buf.Length)) > 0)
        {
            total += read;
            if (total > maxBytes)
                throw new InvalidOperationException($"Decompressed entry '{label}' exceeds {maxBytes / (1024 * 1024)} MB safety limit.");
            outMs.Write(buf, 0, read);
        }
        return outMs.ToArray();
    }

    private static bool LooksLikeFit(byte[] bytes) =>
        bytes.Length >= 14 && bytes[8] == (byte)'.' && bytes[9] == (byte)'F' && bytes[10] == (byte)'I' && bytes[11] == (byte)'T';

    private sealed class FitFieldDef
    {
        public byte FieldNum;
        public byte Size;
        public byte BaseType;
    }

    private sealed class FitMsgDef
    {
        public ushort GlobalMsgNum;
        public bool BigEndian;
        public List<FitFieldDef> Fields = new();
        public int DevFieldsTotalBytes;
    }

    /// <summary>
    /// Native binary Garmin FIT Activity Reader (Protocol 1.0 & 2.0):
    /// decodes `record` (Mesg 20) 1Hz power/HR/cadence/speed/altitude/GPS streams
    /// and `session` (Mesg 18) summary fallback metrics.
    /// </summary>
    public static RideSession ParseFit(string fileName, byte[] bytes)
    {
        if (bytes.Length < 14)
            throw new InvalidOperationException("FIT file too short.");

        int headerSize = bytes[0];
        if (headerSize < 12 || headerSize > bytes.Length)
            throw new InvalidOperationException("Invalid FIT header size.");
        if (!(bytes[8] == (byte)'.' && bytes[9] == (byte)'F' && bytes[10] == (byte)'I' && bytes[11] == (byte)'T'))
            throw new InvalidOperationException("Missing .FIT header signature.");

        uint dataSize = BinaryPrimitives.ReadUInt32LittleEndian(bytes.AsSpan(4, 4));
        int pos = headerSize;
        int endPos = (int)Math.Min((long)bytes.Length, (long)headerSize + dataSize);

        var defs = new Dictionary<int, FitMsgDef>();
        var samples = new List<RideSample>(1024);

        uint? firstTs = null;
        uint lastTs = 0;
        uint? sessionStartTs = null;
        double sessionDurSec = 0;
        double sessionDistM = 0;
        double sessionAscentM = 0;
        double sessionAvgPower = 0;
        double sessionMaxPower = 0;
        double? sessionNpW = null;
        double? sessionAvgHr = null;
        double? sessionMaxHr = null;
        double sessionAvgCad = 0;
        double sessionAvgSpeedMs = 0;

        while (pos < endPos)
        {
            byte hdr = bytes[pos++];
            bool isCompressedTs = (hdr & 0x80) != 0;

            if (!isCompressedTs && (hdr & 0x40) != 0)
            {
                // Definition Message
                bool hasDevData = (hdr & 0x20) != 0;
                int localMsg = hdr & 0x0F;
                if (pos + 5 > endPos) break;
                pos++; // reserved
                byte arch = bytes[pos++];
                bool bigEndian = arch != 0;
                ushort globalMsg = bigEndian
                    ? BinaryPrimitives.ReadUInt16BigEndian(bytes.AsSpan(pos, 2))
                    : BinaryPrimitives.ReadUInt16LittleEndian(bytes.AsSpan(pos, 2));
                pos += 2;
                int numFields = bytes[pos++];

                var def = new FitMsgDef { GlobalMsgNum = globalMsg, BigEndian = bigEndian };
                for (int i = 0; i < numFields && pos + 3 <= endPos; i++)
                {
                    def.Fields.Add(new FitFieldDef
                    {
                        FieldNum = bytes[pos],
                        Size = bytes[pos + 1],
                        BaseType = bytes[pos + 2],
                    });
                    pos += 3;
                }
                if (hasDevData && pos < endPos)
                {
                    int numDev = bytes[pos++];
                    for (int i = 0; i < numDev && pos + 3 <= endPos; i++)
                    {
                        def.DevFieldsTotalBytes += bytes[pos + 1];
                        pos += 3;
                    }
                }
                defs[localMsg] = def;
                continue;
            }

            // Data Message (normal or compressed timestamp)
            int localType = isCompressedTs ? ((hdr >> 5) & 0x03) : (hdr & 0x0F);
            if (!defs.TryGetValue(localType, out var msgDef))
                break;

            uint recordTs = lastTs;
            if (isCompressedTs && lastTs > 0)
            {
                uint offset = (uint)(hdr & 0x1F);
                uint low5 = lastTs & 0x1Fu;
                recordTs = offset >= low5
                    ? (lastTs & ~0x1Fu) + offset
                    : (lastTs & ~0x1Fu) + offset + 32u;
                lastTs = recordTs;
            }

            int msgStart = pos;
            int totalBytes = msgDef.DevFieldsTotalBytes;
            foreach (var f in msgDef.Fields) totalBytes += f.Size;
            if (msgStart + totalBytes > endPos) break;

            if (msgDef.GlobalMsgNum == 20) // record
            {
                double lat = 0, lon = 0, ele = 0, dist = 0, spd = 0, pwr = 0, cad = 0;
                double? hr = null;
                bool hasEnhancedAlt = false;
                bool hasEnhancedSpd = false;
                uint? tsField = null;

                int fPos = msgStart;
                foreach (var f in msgDef.Fields)
                {
                    var span = bytes.AsSpan(fPos, f.Size);
                    fPos += f.Size;
                    switch (f.FieldNum)
                    {
                        case 253: // timestamp u32
                            if (ReadUInt32(span, msgDef.BigEndian, out var tsVal) && tsVal != 0xFFFFFFFFu)
                                tsField = tsVal;
                            break;
                        case 0: // position_lat s32 semicircles
                            if (ReadInt32(span, msgDef.BigEndian, out var latS) && latS != 0x7FFFFFFF)
                                lat = latS * (180.0 / 2147483648.0);
                            break;
                        case 1: // position_long s32 semicircles
                            if (ReadInt32(span, msgDef.BigEndian, out var lonS) && lonS != 0x7FFFFFFF)
                                lon = lonS * (180.0 / 2147483648.0);
                            break;
                        case 2: // altitude u16 (scale 5, offset 500)
                            if (!hasEnhancedAlt && ReadUInt16(span, msgDef.BigEndian, out var altRaw) && altRaw != 0xFFFF)
                                ele = (altRaw / 5.0) - 500.0;
                            break;
                        case 78: // enhanced_altitude u32 (scale 5, offset 500)
                            if (ReadUInt32(span, msgDef.BigEndian, out var eAlt) && eAlt != 0xFFFFFFFFu)
                            {
                                ele = (eAlt / 5.0) - 500.0;
                                hasEnhancedAlt = true;
                            }
                            break;
                        case 3: // heart_rate u8
                            if (span.Length >= 1 && span[0] != 0xFF && span[0] > 20)
                                hr = span[0];
                            break;
                        case 4: // cadence u8
                            if (span.Length >= 1 && span[0] != 0xFF)
                                cad = span[0];
                            break;
                        case 5: // distance u32 (m * 100)
                            if (ReadUInt32(span, msgDef.BigEndian, out var dRaw) && dRaw != 0xFFFFFFFFu)
                                dist = dRaw / 100.0;
                            break;
                        case 6: // speed u16 (m/s * 1000)
                            if (!hasEnhancedSpd && ReadUInt16(span, msgDef.BigEndian, out var sRaw) && sRaw != 0xFFFF)
                                spd = sRaw / 1000.0;
                            break;
                        case 73: // enhanced_speed u32 (m/s * 1000)
                            if (ReadUInt32(span, msgDef.BigEndian, out var esRaw) && esRaw != 0xFFFFFFFFu)
                            {
                                spd = esRaw / 1000.0;
                                hasEnhancedSpd = true;
                            }
                            break;
                        case 7: // power u16 (Watts)
                            if (ReadUInt16(span, msgDef.BigEndian, out var pRaw) && pRaw != 0xFFFF && pRaw < 3000)
                                pwr = pRaw;
                            break;
                    }
                }

                if (tsField.HasValue)
                {
                    recordTs = tsField.Value;
                    lastTs = recordTs;
                }
                if (firstTs == null && recordTs > 0) firstTs = recordTs;
                double elapsedSec = firstTs.HasValue && recordTs >= firstTs.Value
                    ? recordTs - firstTs.Value
                    : samples.Count;

                samples.Add(new RideSample
                {
                    ElapsedSec = elapsedSec,
                    Lat = lat,
                    Lon = lon,
                    ElevationM = ele,
                    DistanceM = dist,
                    SpeedMs = spd,
                    PowerW = pwr,
                    CadenceRpm = cad,
                    HeartRateBpm = hr,
                    Grade = 0,
                });
            }
            else if (msgDef.GlobalMsgNum == 18) // session
            {
                int fPos = msgStart;
                foreach (var f in msgDef.Fields)
                {
                    var span = bytes.AsSpan(fPos, f.Size);
                    fPos += f.Size;
                    switch (f.FieldNum)
                    {
                        case 2: // start_time
                            if (ReadUInt32(span, msgDef.BigEndian, out var st) && st != 0xFFFFFFFFu) sessionStartTs = st;
                            break;
                        case 7: // total_elapsed_time (ms)
                            if (sessionDurSec <= 0 && ReadUInt32(span, msgDef.BigEndian, out var et) && et != 0xFFFFFFFFu) sessionDurSec = et / 1000.0;
                            break;
                        case 8: // total_timer_time (ms)
                            if (ReadUInt32(span, msgDef.BigEndian, out var tt) && tt != 0xFFFFFFFFu) sessionDurSec = tt / 1000.0;
                            break;
                        case 9: // total_distance (cm)
                            if (ReadUInt32(span, msgDef.BigEndian, out var td) && td != 0xFFFFFFFFu) sessionDistM = td / 100.0;
                            break;
                        case 14: // avg_speed (mm/s)
                            if (ReadUInt16(span, msgDef.BigEndian, out var asp) && asp != 0xFFFF) sessionAvgSpeedMs = asp / 1000.0;
                            break;
                        case 16: // avg_heart_rate
                            if (span.Length >= 1 && span[0] != 0xFF && span[0] > 20) sessionAvgHr = span[0];
                            break;
                        case 17: // max_heart_rate
                            if (span.Length >= 1 && span[0] != 0xFF && span[0] > 20) sessionMaxHr = span[0];
                            break;
                        case 18: // avg_cadence
                            if (span.Length >= 1 && span[0] != 0xFF) sessionAvgCad = span[0];
                            break;
                        case 20: // avg_power
                            if (ReadUInt16(span, msgDef.BigEndian, out var ap) && ap != 0xFFFF && ap < 3000) sessionAvgPower = ap;
                            break;
                        case 21: // max_power
                            if (ReadUInt16(span, msgDef.BigEndian, out var mp) && mp != 0xFFFF && mp < 3500) sessionMaxPower = mp;
                            break;
                        case 22: // total_ascent
                            if (ReadUInt16(span, msgDef.BigEndian, out var ta) && ta != 0xFFFF) sessionAscentM = ta;
                            break;
                        case 34: // normalized_power
                            if (ReadUInt16(span, msgDef.BigEndian, out var np) && np != 0xFFFF && np < 3000) sessionNpW = np;
                            break;
                    }
                }
            }

            pos = msgStart + totalBytes;
        }

        if (samples.Count == 0 && sessionDurSec <= 0)
            throw new InvalidOperationException("FIT file contained no activity records or session summary.");

        uint anchorTs = sessionStartTs ?? firstTs ?? (uint)Math.Max(0, DateTimeOffset.UtcNow.ToUnixTimeSeconds() - FitEpochUnixSec);
        long startedAtUnixMs = (anchorTs + FitEpochUnixSec) * 1000L;

        return FinalizeImportedRide(
            fileName,
            startedAtUnixMs,
            samples,
            fallbackDurationSec: sessionDurSec,
            fallbackDistanceM: sessionDistM,
            fallbackAscentM: sessionAscentM,
            fallbackAvgPowerW: sessionAvgPower,
            fallbackMaxPowerW: sessionMaxPower,
            fallbackNpW: sessionNpW,
            fallbackAvgHr: sessionAvgHr,
            fallbackMaxHr: sessionMaxHr,
            fallbackAvgCad: sessionAvgCad,
            fallbackAvgSpeedKmh: sessionAvgSpeedMs * 3.6);
    }

    public static RideSession ParseGpx(string fileName, string xml)
    {
        var doc = XDocument.Parse(xml);
        var trkpts = doc.Descendants().Where(e => e.Name.LocalName == "trkpt").ToList();
        if (trkpts.Count < 2)
            throw new InvalidOperationException("GPX file contained fewer than 2 trackpoints.");

        var name = doc.Descendants().FirstOrDefault(e => e.Name.LocalName == "name")?.Value?.Trim();
        var samples = new List<RideSample>(trkpts.Count);
        DateTimeOffset? firstTime = null;
        double cumDist = 0;
        double prevLat = 0, prevLon = 0;

        for (int i = 0; i < trkpts.Count; i++)
        {
            var pt = trkpts[i];
            double lat = ParseDouble(pt.Attribute("lat")?.Value);
            double lon = ParseDouble(pt.Attribute("lon")?.Value);
            double ele = ParseDouble(pt.Elements().FirstOrDefault(e => e.Name.LocalName == "ele")?.Value);
            var timeStr = pt.Elements().FirstOrDefault(e => e.Name.LocalName == "time")?.Value;
            DateTimeOffset? dt = DateTimeOffset.TryParse(timeStr, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal, out var parsed)
                ? parsed
                : null;

            if (firstTime == null && dt.HasValue) firstTime = dt;
            double elapsedSec = (firstTime.HasValue && dt.HasValue)
                ? Math.Max(0, (dt.Value - firstTime.Value).TotalSeconds)
                : i;

            if (i > 0 && (Math.Abs(lat) > 0.001 || Math.Abs(lon) > 0.001))
            {
                cumDist += HaversineMeters(prevLat, prevLon, lat, lon);
            }
            prevLat = lat;
            prevLon = lon;

            double pwr = 0;
            double cad = 0;
            double? hr = null;
            foreach (var desc in pt.Descendants())
            {
                var ln = desc.Name.LocalName.ToLowerInvariant();
                if (ln is "power" or "watts" && pwr <= 0)
                {
                    var v = ParseDouble(desc.Value);
                    if (v is > 0 and < 3000) pwr = v;
                }
                else if (ln is "hr" or "heartrate" && hr == null)
                {
                    var v = ParseDouble(desc.Value);
                    if (v is > 25 and < 240) hr = v;
                }
                else if (ln is "cad" or "cadence" && cad <= 0)
                {
                    var v = ParseDouble(desc.Value);
                    if (v is > 0 and < 220) cad = v;
                }
            }

            double spd = 0;
            if (samples.Count > 0)
            {
                var prev = samples[^1];
                var dT = elapsedSec - prev.ElapsedSec;
                if (dT > 0.1) spd = Math.Clamp((cumDist - prev.DistanceM) / dT, 0, 35);
            }

            samples.Add(new RideSample
            {
                ElapsedSec = elapsedSec,
                Lat = lat,
                Lon = lon,
                ElevationM = ele,
                DistanceM = cumDist,
                SpeedMs = spd,
                PowerW = pwr,
                CadenceRpm = cad,
                HeartRateBpm = hr,
                Grade = 0,
            });
        }

        long startedAt = (firstTime ?? DateTimeOffset.UtcNow).ToUnixTimeMilliseconds();
        return FinalizeImportedRide(string.IsNullOrWhiteSpace(name) ? fileName : name, startedAt, samples);
    }

    public static RideSession ParseTcx(string fileName, string xml)
    {
        var doc = XDocument.Parse(xml);
        var pts = doc.Descendants().Where(e => e.Name.LocalName == "Trackpoint").ToList();
        if (pts.Count < 2)
            throw new InvalidOperationException("TCX file contained fewer than 2 trackpoints.");

        var samples = new List<RideSample>(pts.Count);
        DateTimeOffset? firstTime = null;

        for (int i = 0; i < pts.Count; i++)
        {
            var pt = pts[i];
            var timeStr = pt.Elements().FirstOrDefault(e => e.Name.LocalName == "Time")?.Value;
            DateTimeOffset? dt = DateTimeOffset.TryParse(timeStr, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal, out var parsed)
                ? parsed
                : null;
            if (firstTime == null && dt.HasValue) firstTime = dt;
            double elapsedSec = (firstTime.HasValue && dt.HasValue)
                ? Math.Max(0, (dt.Value - firstTime.Value).TotalSeconds)
                : i;

            var posEl = pt.Elements().FirstOrDefault(e => e.Name.LocalName == "Position");
            double lat = ParseDouble(posEl?.Elements().FirstOrDefault(e => e.Name.LocalName == "LatitudeDegrees")?.Value);
            double lon = ParseDouble(posEl?.Elements().FirstOrDefault(e => e.Name.LocalName == "LongitudeDegrees")?.Value);
            double ele = ParseDouble(pt.Elements().FirstOrDefault(e => e.Name.LocalName == "AltitudeMeters")?.Value);
            double dist = ParseDouble(pt.Elements().FirstOrDefault(e => e.Name.LocalName == "DistanceMeters")?.Value);
            double cad = ParseDouble(pt.Elements().FirstOrDefault(e => e.Name.LocalName == "Cadence")?.Value);
            double? hr = null;
            var hrVal = ParseDouble(pt.Descendants().FirstOrDefault(e => e.Name.LocalName == "HeartRateBpm")?.Descendants().FirstOrDefault(e => e.Name.LocalName == "Value")?.Value);
            if (hrVal is > 25 and < 240) hr = hrVal;

            double pwr = 0;
            double spd = 0;
            foreach (var desc in pt.Descendants())
            {
                var ln = desc.Name.LocalName.ToLowerInvariant();
                if (ln is "watts" or "power" && pwr <= 0)
                {
                    var v = ParseDouble(desc.Value);
                    if (v is > 0 and < 3000) pwr = v;
                }
                else if (ln == "speed" && spd <= 0)
                {
                    var v = ParseDouble(desc.Value);
                    if (v is > 0 and < 35) spd = v;
                }
            }
            if (spd <= 0 && samples.Count > 0)
            {
                var prev = samples[^1];
                var dT = elapsedSec - prev.ElapsedSec;
                if (dT > 0.1 && dist >= prev.DistanceM) spd = Math.Clamp((dist - prev.DistanceM) / dT, 0, 35);
            }

            samples.Add(new RideSample
            {
                ElapsedSec = elapsedSec,
                Lat = lat,
                Lon = lon,
                ElevationM = ele,
                DistanceM = dist,
                SpeedMs = spd,
                PowerW = pwr,
                CadenceRpm = cad,
                HeartRateBpm = hr,
                Grade = 0,
            });
        }

        long startedAt = (firstTime ?? DateTimeOffset.UtcNow).ToUnixTimeMilliseconds();
        return FinalizeImportedRide(fileName, startedAt, samples);
    }

    private static RideSession FinalizeImportedRide(
        string displayName,
        long startedAtUnixMs,
        List<RideSample> samples,
        double fallbackDurationSec = 0,
        double fallbackDistanceM = 0,
        double fallbackAscentM = 0,
        double fallbackAvgPowerW = 0,
        double fallbackMaxPowerW = 0,
        double? fallbackNpW = null,
        double? fallbackAvgHr = null,
        double? fallbackMaxHr = null,
        double fallbackAvgCad = 0,
        double fallbackAvgSpeedKmh = 0)
    {
        double sumP = 0, maxP = 0, sumCad = 0, sumHr = 0, maxHr = 0, ascent = 0;
        int pCount = 0, cadCount = 0, hrCount = 0;

        for (int i = 0; i < samples.Count; i++)
        {
            var s = samples[i];
            if (s.PowerW > 0) { sumP += s.PowerW; pCount++; if (s.PowerW > maxP) maxP = s.PowerW; }
            if (s.CadenceRpm > 0) { sumCad += s.CadenceRpm; cadCount++; }
            if (s.HeartRateBpm is > 25) { sumHr += s.HeartRateBpm.Value; hrCount++; if (s.HeartRateBpm.Value > maxHr) maxHr = s.HeartRateBpm.Value; }
            if (i > 0)
            {
                var dEle = s.ElevationM - samples[i - 1].ElevationM;
                if (dEle is > 0.1 and < 20) ascent += dEle;
            }
        }

        double durationSec = samples.Count >= 2 ? Math.Max(fallbackDurationSec, samples[^1].ElapsedSec) : fallbackDurationSec;
        if (durationSec <= 0) durationSec = Math.Max(1, samples.Count);
        double totalDistM = samples.Count > 0 ? Math.Max(fallbackDistanceM, samples[^1].DistanceM) : fallbackDistanceM;
        double totalAscentM = fallbackAscentM > 0 ? fallbackAscentM : ascent;
        double avgPower = pCount > 0 ? sumP / samples.Count : fallbackAvgPowerW;
        double maxPower = Math.Max(maxP, fallbackMaxPowerW);
        double avgCad = cadCount > 0 ? sumCad / cadCount : fallbackAvgCad;
        double? avgHr = hrCount > 0 ? sumHr / hrCount : fallbackAvgHr;
        double? finalMaxHr = maxHr > 0 ? maxHr : fallbackMaxHr;
        double avgSpdKmh = durationSec > 1 && totalDistM > 0
            ? (totalDistM / durationSec) * 3.6
            : fallbackAvgSpeedKmh;

        // Downsample extremely large >5 Hz files cleanly to 1 Hz to keep SQLite compact while preserving exact 1-second streams
        var compactSamples = CompactToOneHz(samples);
        var cleanTitle = Path.GetFileNameWithoutExtension(displayName);
        if (string.IsNullOrWhiteSpace(cleanTitle)) cleanTitle = "Imported Ride";
        var hashInput = $"{startedAtUnixMs}:{Math.Round(durationSec)}:{Math.Round(totalDistM)}";
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(hashInput)))[..10].ToLowerInvariant();

        return new RideSession
        {
            Id = $"import-{hash}",
            RouteId = "imported",
            RouteName = cleanTitle,
            StartedAtUnixMs = startedAtUnixMs,
            DurationSec = Math.Round(durationSec, 1),
            TotalDistanceM = Math.Round(totalDistM, 1),
            TotalAscentM = Math.Round(totalAscentM, 1),
            AvgPowerW = Math.Round(avgPower, 1),
            MaxPowerW = Math.Round(maxPower, 1),
            NormalizedPowerW = fallbackNpW,
            AvgSpeedKmh = Math.Round(avgSpdKmh, 2),
            AvgHeartRateBpm = avgHr.HasValue ? Math.Round(avgHr.Value, 1) : null,
            MaxHeartRateBpm = finalMaxHr.HasValue ? Math.Round(finalMaxHr.Value, 1) : null,
            AvgCadenceRpm = Math.Round(avgCad, 1),
            ExternalSource = "import",
            HasStreams = compactSamples.Count >= 10,
            Samples = compactSamples,
        };
    }

    private static List<RideSample> CompactToOneHz(List<RideSample> samples)
    {
        if (samples.Count <= 7200) return samples;
        var outList = new List<RideSample>(samples.Count / 2);
        double lastSec = -10;
        foreach (var s in samples)
        {
            if (s.ElapsedSec - lastSec >= 0.95)
            {
                outList.Add(s);
                lastSec = s.ElapsedSec;
            }
        }
        return outList;
    }

    private static bool ReadUInt16(ReadOnlySpan<byte> s, bool be, out ushort val)
    {
        if (s.Length < 2) { val = 0; return false; }
        val = be ? BinaryPrimitives.ReadUInt16BigEndian(s) : BinaryPrimitives.ReadUInt16LittleEndian(s);
        return true;
    }

    private static bool ReadUInt32(ReadOnlySpan<byte> s, bool be, out uint val)
    {
        if (s.Length < 4) { val = 0; return false; }
        val = be ? BinaryPrimitives.ReadUInt32BigEndian(s) : BinaryPrimitives.ReadUInt32LittleEndian(s);
        return true;
    }

    private static bool ReadInt32(ReadOnlySpan<byte> s, bool be, out int val)
    {
        if (s.Length < 4) { val = 0; return false; }
        val = be ? BinaryPrimitives.ReadInt32BigEndian(s) : BinaryPrimitives.ReadInt32LittleEndian(s);
        return true;
    }

    private static double ParseDouble(string? raw) =>
        double.TryParse(raw, NumberStyles.Float, CultureInfo.InvariantCulture, out var v) && double.IsFinite(v) ? v : 0.0;

    private static double HaversineMeters(double lat1, double lon1, double lat2, double lon2)
    {
        const double R = 6371000.0;
        double dLat = (lat2 - lat1) * Math.PI / 180.0;
        double dLon = (lon2 - lon1) * Math.PI / 180.0;
        double a = Math.Sin(dLat / 2) * Math.Sin(dLat / 2) +
                   Math.Cos(lat1 * Math.PI / 180.0) * Math.Cos(lat2 * Math.PI / 180.0) *
                   Math.Sin(dLon / 2) * Math.Sin(dLon / 2);
        return R * 2 * Math.Atan2(Math.Sqrt(a), Math.Sqrt(Math.Max(0, 1 - a)));
    }
}
