using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;

namespace AlpenRide.Api.Services;

public sealed record LanCertificateBundle(
    X509Certificate2 Certificate,
    string PfxPath,
    string CerPath,
    string Hostname,
    IReadOnlyList<string> LanIpv4Addresses,
    string Sha256Fingerprint);

/// <summary>
/// Automatically generates and persists a self-signed X.509 v3 TLS certificate covering
/// localhost, 127.0.0.1, the workstation hostname, and all active LAN IPv4 addresses.
/// Required so remote laptops on the local network open AlpenRide in a Secure Context (HTTPS)
/// where Web Bluetooth (Tacx NEO Bike + Garmin HRM-Pro Plus) and WebGPU are both enabled.
/// </summary>
public static class LanCertificateService
{
    private static string LoadOrCreatePfxPassword(string certDir)
    {
        var envPwd = Environment.GetEnvironmentVariable("ALPENRIDE_CERT_PASSWORD");
        if (!string.IsNullOrWhiteSpace(envPwd)) return envPwd;
        var pwdPath = Path.Combine(certDir, "alpenride-lan.pwd");
        if (File.Exists(pwdPath))
        {
            var existing = File.ReadAllText(pwdPath).Trim();
            if (existing.Length >= 16) return existing;
        }
        var generated = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));
        File.WriteAllText(pwdPath, generated);
        return generated;
    }

    private static string ComputeSha256Fingerprint(X509Certificate2 cert)
    {
        var hash = SHA256.HashData(cert.RawData);
        return string.Join(":", hash.Select(b => b.ToString("X2")));
    }

    public static List<string> GetLocalLanIpv4Addresses()
    {
        var ips = new HashSet<string>(StringComparer.Ordinal);
        try
        {
            foreach (var ni in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (ni.OperationalStatus != OperationalStatus.Up) continue;
                if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                var props = ni.GetIPProperties();
                foreach (var ua in props.UnicastAddresses)
                {
                    if (ua.Address.AddressFamily != AddressFamily.InterNetwork) continue;
                    var str = ua.Address.ToString();
                    if (str.StartsWith("127.", StringComparison.Ordinal)) continue;
                    if (str.StartsWith("169.254.", StringComparison.Ordinal)) continue;
                    ips.Add(str);
                }
            }
        }
        catch
        {
            // Fall back gracefully if restricted environment blocks interface enumeration
        }

        var sorted = ips.ToList();
        sorted.Sort(StringComparer.Ordinal);
        return sorted;
    }

    public static LanCertificateBundle EnsureLanCertificate(string certDir)
    {
        Directory.CreateDirectory(certDir);
        var pfxPath = Path.Combine(certDir, "alpenride-lan.pfx");
        var cerPath = Path.Combine(certDir, "alpenride-lan.cer");
        var metaPath = Path.Combine(certDir, "alpenride-lan.san.txt");
        var pfxPassword = LoadOrCreatePfxPassword(certDir);

        var hostname = Dns.GetHostName();
        var lanIps = GetLocalLanIpv4Addresses();
        var expectedSanKey = $"{hostname}|{string.Join(",", lanIps)}";

        if (File.Exists(pfxPath) && File.Exists(cerPath) && File.Exists(metaPath))
        {
            try
            {
                var savedSanKey = File.ReadAllText(metaPath).Trim();
                if (string.Equals(savedSanKey, expectedSanKey, StringComparison.Ordinal))
                {
                    var existing = X509CertificateLoader.LoadPkcs12FromFile(
                        pfxPath,
                        pfxPassword,
                        X509KeyStorageFlags.Exportable);
                    if (existing.NotAfter > DateTimeOffset.UtcNow.AddDays(30))
                    {
                        return new LanCertificateBundle(
                            existing, pfxPath, cerPath, hostname, lanIps, ComputeSha256Fingerprint(existing));
                    }
                    existing.Dispose();
                }
            }
            catch
            {
                // Regenerate cleanly if existing cert file is corrupt or unreadable
            }
        }

        using var rsa = RSA.Create(2048);
        var req = new CertificateRequest(
            $"CN=AlpenRide LAN Host ({hostname})",
            rsa,
            HashAlgorithmName.SHA256,
            RSASignaturePadding.Pkcs1);

        // Mark as self-signed root CA + server auth so trusting alpenride-lan.cer on the laptop yields a green padlock!
        req.CertificateExtensions.Add(new X509BasicConstraintsExtension(
            certificateAuthority: true,
            hasPathLengthConstraint: false,
            pathLengthConstraint: 0,
            critical: true));

        req.CertificateExtensions.Add(new X509KeyUsageExtension(
            X509KeyUsageFlags.DigitalSignature |
            X509KeyUsageFlags.KeyEncipherment |
            X509KeyUsageFlags.KeyCertSign,
            critical: true));

        req.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension(
            new OidCollection { new Oid("1.3.6.1.5.5.7.3.1") }, // id-kp-serverAuth
            critical: false));

        var san = new SubjectAlternativeNameBuilder();
        san.AddDnsName("localhost");
        san.AddIpAddress(IPAddress.Loopback);
        san.AddIpAddress(IPAddress.IPv6Loopback);
        if (!string.IsNullOrWhiteSpace(hostname))
        {
            san.AddDnsName(hostname);
            if (!hostname.Contains('.'))
            {
                san.AddDnsName($"{hostname}.local");
            }
        }
        foreach (var ipStr in lanIps)
        {
            if (IPAddress.TryParse(ipStr, out var ip))
            {
                san.AddIpAddress(ip);
            }
        }
        req.CertificateExtensions.Add(san.Build());

        var now = DateTimeOffset.UtcNow;
        using var created = req.CreateSelfSigned(now.AddDays(-1), now.AddYears(2));
        var pfxBytes = created.Export(X509ContentType.Pfx, pfxPassword);
        var cerBytes = created.Export(X509ContentType.Cert);

        File.WriteAllBytes(pfxPath, pfxBytes);
        File.WriteAllBytes(cerPath, cerBytes);
        File.WriteAllText(metaPath, expectedSanKey);

        var loaded = X509CertificateLoader.LoadPkcs12FromFile(
            pfxPath,
            pfxPassword,
            X509KeyStorageFlags.Exportable);

        return new LanCertificateBundle(
            loaded, pfxPath, cerPath, hostname, lanIps, ComputeSha256Fingerprint(loaded));
    }
}
