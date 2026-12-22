using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;

namespace Dg.Phone.Direct;

internal sealed class LinkCertificate : IDisposable
{
    private static readonly TimeSpan Margin = TimeSpan.FromDays(1);

    private LinkCertificate(X509Certificate2 certificate)
    {
        Certificate = certificate;
        Fingerprint = Convert.ToHexStringLower(SHA256.HashData(certificate.RawDataMemory.Span));
    }

    public X509Certificate2 Certificate { get; }

    public string Fingerprint { get; }

    public static LinkCertificate Create(TimeProvider time)
    {
        ArgumentNullException.ThrowIfNull(time);
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var request = new CertificateRequest("CN=dg", key, HashAlgorithmName.SHA256);
        var now = time.GetUtcNow();
        return new LinkCertificate(request.CreateSelfSigned(now - Margin, now + Margin));
    }

    public void Dispose() => Certificate.Dispose();
}
