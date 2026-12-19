using System.Security.Cryptography.X509Certificates;
using AlpenRide.Api.Services;
using Xunit;

namespace AlpenRide.Tests;

public sealed class LanCertificateTests
{
    [Fact]
    public void EnsureLanCertificate_GeneratesAndReusesValidX509WithSan()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), $"alpenride-cert-test-{Guid.NewGuid():N}");
        try
        {
            var first = LanCertificateService.EnsureLanCertificate(tempDir);
            Assert.True(File.Exists(first.PfxPath));
            Assert.True(File.Exists(first.CerPath));
            Assert.True(first.Certificate.HasPrivateKey);
            Assert.True(first.Certificate.NotAfter > DateTimeOffset.UtcNow.AddDays(365));
            Assert.True(first.Certificate.NotAfter <= DateTimeOffset.UtcNow.AddYears(3));
            Assert.False(string.IsNullOrWhiteSpace(first.Sha256Fingerprint));
            Assert.True(File.Exists(Path.Combine(tempDir, "alpenride-lan.pwd")));

            var sanExt = first.Certificate.Extensions["2.5.29.17"];
            Assert.NotNull(sanExt);
            var sanText = sanExt!.Format(false);
            Assert.Contains("localhost", sanText, StringComparison.OrdinalIgnoreCase);
            Assert.Contains("127.0.0.1", sanText, StringComparison.OrdinalIgnoreCase);

            var second = LanCertificateService.EnsureLanCertificate(tempDir);
            Assert.Equal(first.Certificate.Thumbprint, second.Certificate.Thumbprint);

            first.Certificate.Dispose();
            second.Certificate.Dispose();
        }
        finally
        {
            if (Directory.Exists(tempDir))
            {
                Directory.Delete(tempDir, recursive: true);
            }
        }
    }
}
