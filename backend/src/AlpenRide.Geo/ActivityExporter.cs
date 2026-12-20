using System.Buffers.Binary;
using System.Globalization;
using System.Text;
using System.Xml;
using AlpenRide.Core;

namespace AlpenRide.Geo;

/// <summary>
/// Exports recorded AlpenRide cycling sessions to:
/// 1. Official Garmin Binary `.FIT` activity files (Protocol 2.0, Profile 21.x, CRC-16 verified)
///    containing `file_id`, `record` (GPS semicircles, altitude, distance, speed, power, cadence, HR),
///    `lap`, `session`, and `activity` messages—ready for Garmin Connect & Strava upload.
/// 2. Standard `.GPX 1.1` with Garmin `TrackPointExtension v1` (`hr`, `cad`, `power`).
/// </summary>
public static class ActivityExporter
{
    // Garmin FIT epoch: 1989-12-31T00:00:00Z (Unix seconds 631065600)
    private const long FitEpochUnixSec = 631_065_600L;
    private static readonly ushort[] FitCrcTable =
    [
        0x0000, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401,
        0xA001, 0x6C00, 0x7800, 0xB401, 0x5000, 0x9C01, 0x8801, 0x4400,
    ];

    public static ushort ComputeFitCrc16(ReadOnlySpan<byte> data)
    {
        ushort crc = 0;
        for (int i = 0; i < data.Length; i++)
        {
            byte b = data[i];
            ushort tmp = FitCrcTable[crc & 0xF];
            crc = (ushort)((crc >> 4) & 0x0FFF);
            crc = (ushort)(crc ^ tmp ^ FitCrcTable[b & 0xF]);
            tmp = FitCrcTable[crc & 0xF];
            crc = (ushort)((crc >> 4) & 0x0FFF);
            crc = (ushort)(crc ^ tmp ^ FitCrcTable[(b >> 4) & 0xF]);
        }
        return crc;
    }

    public static byte[] ExportFit(RideSession ride)
    {
        using var dataMs = new MemoryStream(Math.Max(2048, ride.Samples.Count * 36));
        using var bw = new BinaryWriter(dataMs, Encoding.ASCII, leaveOpen: true);

        uint startFitTs = ToFitTimestamp(ride.StartedAtUnixMs);
        uint endFitTs = startFitTs + (uint)Math.Max(1, Math.Round(ride.DurationSec));

        // Detect valid GPS track & compute start/end/bounding-box semicircles for Strava & Garmin Connect maps
        bool hasGps = false;
        int startLatSemi = int.MaxValue, startLonSemi = int.MaxValue;
        int endLatSemi = int.MaxValue, endLonSemi = int.MaxValue;
        int minLatSemi = int.MaxValue, maxLatSemi = int.MinValue;
        int minLonSemi = int.MaxValue, maxLonSemi = int.MinValue;
        foreach (var s in ride.Samples)
        {
            if (IsValidGps(s.Lat, s.Lon))
            {
                int latS = DegreesToSemicircles(s.Lat);
                int lonS = DegreesToSemicircles(s.Lon);
                if (!hasGps)
                {
                    hasGps = true;
                    startLatSemi = latS;
                    startLonSemi = lonS;
                }
                endLatSemi = latS;
                endLonSemi = lonS;
                if (latS < minLatSemi) minLatSemi = latS;
                if (latS > maxLatSemi) maxLatSemi = latS;
                if (lonS < minLonSemi) minLonSemi = lonS;
                if (lonS > maxLonSemi) maxLonSemi = lonS;
            }
        }
        if (!hasGps)
        {
            minLatSemi = maxLatSemi = minLonSemi = maxLonSemi = int.MaxValue;
        }
        // FIT sub_sport: 58 = virtual_activity (Strava displays GPS route map as Virtual Ride); 6 = indoor_cycling (no GPS)
        byte subSport = hasGps ? (byte)58 : (byte)6;

        // --- Local Msg 0: file_id (Global Mesg 0) ---
        // Fields: type(0,enum/1), manufacturer(1,uint16/2), product(2,uint16/2), serial_number(3,uint32z/4), time_created(4,uint32/4)
        WriteDefinition(bw, localMsg: 0, globalMsg: 0,
            (0, 1, 0x00),   // type = 4 (activity)
            (1, 2, 0x84),   // manufacturer = 255 (development)
            (2, 2, 0x84),   // product = 1001 (AlpenRide)
            (3, 4, 0x8C),   // serial_number (uint32z)
            (4, 4, 0x86));  // time_created
        bw.Write((byte)0x00); // Data record header, localMsg 0
        bw.Write((byte)4);    // Activity
        bw.Write((ushort)255);
        bw.Write((ushort)1001);
        bw.Write(0x414C504Eu); // "ALPN"
        bw.Write(startFitTs);

        // --- Local Msg 5: event (Global Mesg 21) — timer start ---
        WriteDefinition(bw, localMsg: 5, globalMsg: 21,
            (253, 4, 0x86), // timestamp
            (0, 1, 0x00),   // event = 0 (timer)
            (1, 1, 0x00),   // event_type = 0 (start) / 4 (stop_all)
            (4, 1, 0x02));  // event_group = 0
        bw.Write((byte)0x05);
        bw.Write(startFitTs);
        bw.Write((byte)0); // timer
        bw.Write((byte)0); // start
        bw.Write((byte)0);

        // --- Local Msg 1: record (Global Mesg 20) ---
        // Fields: timestamp(253,u32), pos_lat(0,s32), pos_lon(1,s32), altitude(2,u16), enhanced_altitude(78,u32),
        //         heart_rate(3,u8), cadence(4,u8), distance(5,u32), speed(6,u16), enhanced_speed(73,u32), power(7,u16)
        WriteDefinition(bw, localMsg: 1, globalMsg: 20,
            (253, 4, 0x86),
            (0, 4, 0x85),
            (1, 4, 0x85),
            (2, 2, 0x84),
            (78, 4, 0x86),
            (3, 1, 0x02),
            (4, 1, 0x02),
            (5, 4, 0x86),
            (6, 2, 0x84),
            (73, 4, 0x86),
            (7, 2, 0x84));

        foreach (var s in ride.Samples)
        {
            uint ts = startFitTs + (uint)Math.Max(0, Math.Round(s.ElapsedSec));
            bool sampleHasGps = IsValidGps(s.Lat, s.Lon);
            int latSemi = sampleHasGps ? DegreesToSemicircles(s.Lat) : int.MaxValue;
            int lonSemi = sampleHasGps ? DegreesToSemicircles(s.Lon) : int.MaxValue;
            // FIT altitude & enhanced_altitude = (ele_m + 500) * 5
            double scaledAlt = Math.Round((s.ElevationM + 500.0) * 5.0);
            ushort altRaw = (ushort)Math.Clamp(scaledAlt, 0, 65534);
            uint enhAltRaw = (uint)Math.Clamp(scaledAlt, 0, uint.MaxValue - 1);
            byte hrRaw = s.HeartRateBpm.HasValue && s.HeartRateBpm.Value > 20
                ? (byte)Math.Clamp(Math.Round(s.HeartRateBpm.Value), 20, 240)
                : (byte)0xFF;
            byte cadRaw = (byte)Math.Clamp(Math.Round(s.CadenceRpm), 0, 240);
            // FIT distance = meters * 100
            uint distRaw = (uint)Math.Max(0, Math.Round(s.DistanceM * 100.0));
            // FIT speed & enhanced_speed = m/s * 1000
            double scaledSpd = Math.Round(s.SpeedMs * 1000.0);
            ushort spdRaw = (ushort)Math.Clamp(scaledSpd, 0, 65534);
            uint enhSpdRaw = (uint)Math.Clamp(scaledSpd, 0, uint.MaxValue - 1);
            ushort pwrRaw = (ushort)Math.Clamp(Math.Round(s.PowerW), 0, 65534);

            bw.Write((byte)0x01); // Data record header, localMsg 1
            bw.Write(ts);
            bw.Write(latSemi);
            bw.Write(lonSemi);
            bw.Write(altRaw);
            bw.Write(enhAltRaw);
            bw.Write(hrRaw);
            bw.Write(cadRaw);
            bw.Write(distRaw);
            bw.Write(spdRaw);
            bw.Write(enhSpdRaw);
            bw.Write(pwrRaw);
        }

        // Timer stop_all event
        bw.Write((byte)0x05);
        bw.Write(endFitTs);
        bw.Write((byte)0); // timer
        bw.Write((byte)4); // stop_all
        bw.Write((byte)0);

        uint durMs = (uint)Math.Max(1000, Math.Round(ride.DurationSec * 1000.0));
        uint totalDistRaw = (uint)Math.Max(0, Math.Round(ride.TotalDistanceM * 100.0));
        ushort totalAscentRaw = (ushort)Math.Clamp(Math.Round(ride.TotalAscentM), 0, 65534);
        ushort avgSpeedRaw = (ushort)Math.Clamp(Math.Round((ride.AvgSpeedKmh / 3.6) * 1000.0), 0, 65534);
        ushort avgPowerRaw = (ushort)Math.Clamp(Math.Round(ride.AvgPowerW), 0, 65534);
        ushort maxPowerRaw = (ushort)Math.Clamp(Math.Round(ride.MaxPowerW), 0, 65534);
        byte avgHrRaw = ride.AvgHeartRateBpm.HasValue && ride.AvgHeartRateBpm.Value > 20
            ? (byte)Math.Clamp(Math.Round(ride.AvgHeartRateBpm.Value), 20, 240)
            : (byte)0xFF;
        byte avgCadRaw = (byte)Math.Clamp(Math.Round(ride.AvgCadenceRpm), 0, 240);
        ushort npRaw = ride.NormalizedPowerW.HasValue && ride.NormalizedPowerW.Value > 0
            ? (ushort)Math.Clamp(Math.Round(ride.NormalizedPowerW.Value), 0, 65534)
            : (ushort)0xFFFF;
        ushort tssRaw = ride.Tss.HasValue && ride.Tss.Value > 0
            ? (ushort)Math.Clamp(Math.Round(ride.Tss.Value * 10.0), 0, 65534)
            : (ushort)0xFFFF;
        ushort ifRaw = ride.IntensityFactor.HasValue && ride.IntensityFactor.Value > 0
            ? (ushort)Math.Clamp(Math.Round(ride.IntensityFactor.Value * 1000.0), 0, 65534)
            : (ushort)0xFFFF;

        // --- Local Msg 2: lap (Global Mesg 19) ---
        WriteDefinition(bw, localMsg: 2, globalMsg: 19,
            (253, 4, 0x86), // timestamp
            (0, 1, 0x00),   // event = 9 (lap)
            (1, 1, 0x00),   // event_type = 1 (stop)
            (2, 4, 0x86),   // start_time
            (3, 4, 0x85),   // start_position_lat
            (4, 4, 0x85),   // start_position_long
            (5, 4, 0x85),   // end_position_lat
            (6, 4, 0x85),   // end_position_long
            (7, 4, 0x86),   // total_elapsed_time (s*1000)
            (8, 4, 0x86),   // total_timer_time (s*1000)
            (9, 4, 0x86),   // total_distance (m*100)
            (13, 2, 0x84),  // avg_speed
            (15, 1, 0x02),  // avg_heart_rate
            (17, 1, 0x02),  // avg_cadence
            (19, 2, 0x84),  // avg_power
            (20, 2, 0x84),  // max_power
            (21, 2, 0x84),  // total_ascent
            (24, 1, 0x00),  // lap_trigger = 7 (session_end)
            (25, 1, 0x00),  // sport = 2 (cycling)
            (39, 1, 0x00)); // sub_sport = 58 (virtual_activity) when GPS present
        bw.Write((byte)0x02);
        bw.Write(endFitTs);
        bw.Write((byte)9);
        bw.Write((byte)1);
        bw.Write(startFitTs);
        bw.Write(startLatSemi);
        bw.Write(startLonSemi);
        bw.Write(endLatSemi);
        bw.Write(endLonSemi);
        bw.Write(durMs);
        bw.Write(durMs);
        bw.Write(totalDistRaw);
        bw.Write(avgSpeedRaw);
        bw.Write(avgHrRaw);
        bw.Write(avgCadRaw);
        bw.Write(avgPowerRaw);
        bw.Write(maxPowerRaw);
        bw.Write(totalAscentRaw);
        bw.Write((byte)7); // session_end
        bw.Write((byte)2); // cycling
        bw.Write(subSport);

        // --- Local Msg 3: session (Global Mesg 18) ---
        WriteDefinition(bw, localMsg: 3, globalMsg: 18,
            (253, 4, 0x86), // timestamp
            (0, 1, 0x00),   // event = 9 (lap/session)
            (1, 1, 0x00),   // event_type = 1 (stop)
            (2, 4, 0x86),   // start_time
            (3, 4, 0x85),   // start_position_lat
            (4, 4, 0x85),   // start_position_long
            (5, 1, 0x00),   // sport = 2 (cycling)
            (6, 1, 0x00),   // sub_sport = 58 (virtual_activity) when GPS present
            (7, 4, 0x86),   // total_elapsed_time
            (8, 4, 0x86),   // total_timer_time
            (9, 4, 0x86),   // total_distance
            (14, 2, 0x84),  // avg_speed
            (16, 1, 0x02),  // avg_heart_rate
            (18, 1, 0x02),  // avg_cadence
            (20, 2, 0x84),  // avg_power
            (21, 2, 0x84),  // max_power
            (22, 2, 0x84),  // total_ascent
            (26, 2, 0x84),  // num_laps = 1
            (28, 1, 0x00),  // trigger = 0 (activity_end)
            (29, 4, 0x85),  // nec_lat
            (30, 4, 0x85),  // nec_long
            (31, 4, 0x85),  // swc_lat
            (32, 4, 0x85),  // swc_long
            (34, 2, 0x84),  // normalized_power
            (35, 2, 0x84),  // training_stress_score (x10)
            (36, 2, 0x84)); // intensity_factor (x1000)
        bw.Write((byte)0x03);
        bw.Write(endFitTs);
        bw.Write((byte)9);
        bw.Write((byte)1);
        bw.Write(startFitTs);
        bw.Write(startLatSemi);
        bw.Write(startLonSemi);
        bw.Write((byte)2); // cycling
        bw.Write(subSport);
        bw.Write(durMs);
        bw.Write(durMs);
        bw.Write(totalDistRaw);
        bw.Write(avgSpeedRaw);
        bw.Write(avgHrRaw);
        bw.Write(avgCadRaw);
        bw.Write(avgPowerRaw);
        bw.Write(maxPowerRaw);
        bw.Write(totalAscentRaw);
        bw.Write((ushort)1);
        bw.Write((byte)0); // activity_end
        bw.Write(maxLatSemi);
        bw.Write(maxLonSemi);
        bw.Write(minLatSemi);
        bw.Write(minLonSemi);
        bw.Write(npRaw);
        bw.Write(tssRaw);
        bw.Write(ifRaw);

        // --- Local Msg 4: activity (Global Mesg 34) ---
        WriteDefinition(bw, localMsg: 4, globalMsg: 34,
            (253, 4, 0x86), // timestamp
            (0, 4, 0x86),   // total_timer_time
            (1, 2, 0x84),   // num_sessions = 1
            (2, 1, 0x00),   // type = 0 (manual)
            (3, 1, 0x00),   // event = 26 (activity)
            (4, 1, 0x00));  // event_type = 1 (stop)
        bw.Write((byte)0x04);
        bw.Write(endFitTs);
        bw.Write(durMs);
        bw.Write((ushort)1);
        bw.Write((byte)0);
        bw.Write((byte)26);
        bw.Write((byte)1);

        bw.Flush();
        var dataBytes = dataMs.ToArray();

        // Build 14-byte FIT file header + payload + 2-byte trailing CRC-16
        var file = new byte[14 + dataBytes.Length + 2];
        file[0] = 14;         // Header size
        file[1] = 0x20;       // Protocol version 2.0
        BinaryPrimitives.WriteUInt16LittleEndian(file.AsSpan(2, 2), 2140); // Profile version 21.40
        BinaryPrimitives.WriteUInt32LittleEndian(file.AsSpan(4, 4), (uint)dataBytes.Length);
        file[8] = (byte)'.';
        file[9] = (byte)'F';
        file[10] = (byte)'I';
        file[11] = (byte)'T';
        ushort headerCrc = ComputeFitCrc16(file.AsSpan(0, 12));
        BinaryPrimitives.WriteUInt16LittleEndian(file.AsSpan(12, 2), headerCrc);

        Buffer.BlockCopy(dataBytes, 0, file, 14, dataBytes.Length);
        ushort fileCrc = ComputeFitCrc16(file.AsSpan(0, 14 + dataBytes.Length));
        BinaryPrimitives.WriteUInt16LittleEndian(file.AsSpan(14 + dataBytes.Length, 2), fileCrc);

        return file;
    }

    public static string ExportGpx(RideSession ride)
    {
        var sb = new StringBuilder(Math.Max(2048, ride.Samples.Count * 220));
        var settings = new XmlWriterSettings { Indent = true, Encoding = Encoding.UTF8, OmitXmlDeclaration = false };
        var startUtc = DateTimeOffset.FromUnixTimeMilliseconds(ride.StartedAtUnixMs);

        using (var xw = XmlWriter.Create(sb, settings))
        {
            xw.WriteStartDocument();
            xw.WriteStartElement("gpx", "http://www.topografix.com/GPX/1/1");
            xw.WriteAttributeString("version", "1.1");
            xw.WriteAttributeString("creator", "AlpenRide Swiss Indoor Cycling Simulator");
            xw.WriteAttributeString("xmlns", "gpxtpx", null, "http://www.garmin.com/xmlschemas/TrackPointExtension/v1");

            xw.WriteStartElement("metadata");
            xw.WriteElementString("name", $"AlpenRide — {ride.RouteName}");
            xw.WriteElementString("time", startUtc.ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture));
            xw.WriteEndElement();

            xw.WriteStartElement("trk");
            xw.WriteElementString("name", ride.RouteName);
            xw.WriteElementString("type", "virtual_ride");
            xw.WriteStartElement("trkseg");

            foreach (var s in ride.Samples)
            {
                var ptTime = startUtc.AddSeconds(s.ElapsedSec);
                xw.WriteStartElement("trkpt");
                xw.WriteAttributeString("lat", s.Lat.ToString("F6", CultureInfo.InvariantCulture));
                xw.WriteAttributeString("lon", s.Lon.ToString("F6", CultureInfo.InvariantCulture));
                xw.WriteElementString("ele", s.ElevationM.ToString("F1", CultureInfo.InvariantCulture));
                xw.WriteElementString("time", ptTime.ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture));

                xw.WriteStartElement("extensions");
                xw.WriteElementString("power", Math.Round(s.PowerW).ToString(CultureInfo.InvariantCulture));
                xw.WriteStartElement("gpxtpx", "TrackPointExtension", "http://www.garmin.com/xmlschemas/TrackPointExtension/v1");
                if (s.HeartRateBpm.HasValue && s.HeartRateBpm.Value > 20)
                    xw.WriteElementString("gpxtpx", "hr", "http://www.garmin.com/xmlschemas/TrackPointExtension/v1",
                        Math.Round(s.HeartRateBpm.Value).ToString(CultureInfo.InvariantCulture));
                xw.WriteElementString("gpxtpx", "cad", "http://www.garmin.com/xmlschemas/TrackPointExtension/v1",
                    Math.Round(s.CadenceRpm).ToString(CultureInfo.InvariantCulture));
                xw.WriteEndElement(); // TrackPointExtension
                xw.WriteEndElement(); // extensions

                xw.WriteEndElement(); // trkpt
            }

            xw.WriteEndElement(); // trkseg
            xw.WriteEndElement(); // trk
            xw.WriteEndElement(); // gpx
            xw.WriteEndDocument();
        }
        return sb.ToString();
    }

    private static void WriteDefinition(
        BinaryWriter bw,
        byte localMsg,
        ushort globalMsg,
        params (byte FieldDefNum, byte Size, byte BaseType)[] fields)
    {
        bw.Write((byte)(0x40 | (localMsg & 0x0F))); // Definition header
        bw.Write((byte)0);                          // Reserved
        bw.Write((byte)0);                          // Little-endian architecture
        bw.Write(globalMsg);                        // Global message number
        bw.Write((byte)fields.Length);
        foreach (var (num, size, baseType) in fields)
        {
            bw.Write(num);
            bw.Write(size);
            bw.Write(baseType);
        }
    }

    private static uint ToFitTimestamp(long unixMs)
    {
        long unixSec = unixMs / 1000L;
        return unixSec > FitEpochUnixSec ? (uint)(unixSec - FitEpochUnixSec) : 1u;
    }

    private static bool IsValidGps(double lat, double lon) =>
        double.IsFinite(lat) && double.IsFinite(lon) &&
        lat >= -90.0 && lat <= 90.0 && lon >= -180.0 && lon <= 180.0 &&
        (Math.Abs(lat) > 1e-6 || Math.Abs(lon) > 1e-6);

    private static int DegreesToSemicircles(double degrees) =>
        (int)Math.Round(degrees * (2147483648.0 / 180.0));
}
