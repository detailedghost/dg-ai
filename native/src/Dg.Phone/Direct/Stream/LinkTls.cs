using System.Net.Security;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;

namespace Dg.Phone.Direct;

internal static class LinkTls
{
    private const SslProtocols Protocols = SslProtocols.Tls12 | SslProtocols.Tls13;

    public static async Task AuthenticateAsync(
        SslStream tls,
        LinkRole role,
        ReadOnlyMemory<byte> pin,
        X509Certificate2 own,
        CancellationToken cancellationToken
    )
    {
        var context = SslStreamCertificateContext.Create(own, null, offline: true);
        RemoteCertificateValidationCallback check = (_, peer, _, _) => Matches(peer, pin.Span);
        if (role == LinkRole.Client)
            await tls.AuthenticateAsClientAsync(
                    new SslClientAuthenticationOptions
                    {
                        TargetHost = "",
                        ClientCertificateContext = context,
                        RemoteCertificateValidationCallback = check,
                        EnabledSslProtocols = Protocols,
                        CertificateChainPolicy = OfflineChain(),
                        AllowRenegotiation = false,
                        AllowTlsResume = false,
                    },
                    cancellationToken
                )
                .ConfigureAwait(false);
        else
            await tls.AuthenticateAsServerAsync(
                    new SslServerAuthenticationOptions
                    {
                        ServerCertificateContext = context,
                        ClientCertificateRequired = true,
                        RemoteCertificateValidationCallback = check,
                        EnabledSslProtocols = Protocols,
                        CertificateChainPolicy = OfflineChain(),
                        AllowRenegotiation = false,
                        AllowTlsResume = false,
                    },
                    cancellationToken
                )
                .ConfigureAwait(false);
        if (!IsForwardSecret(tls.SslProtocol, tls.NegotiatedCipherSuite))
            throw new AuthenticationException("direct link cipher suite refused");
    }

    internal static bool IsForwardSecret(SslProtocols protocol, TlsCipherSuite suite) =>
        protocol switch
        {
            SslProtocols.Tls13 => true,
            SslProtocols.Tls12 => suite
                is TlsCipherSuite.TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256
                    or TlsCipherSuite.TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384
                    or TlsCipherSuite.TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256
                    or TlsCipherSuite.TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256
                    or TlsCipherSuite.TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384
                    or TlsCipherSuite.TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256,
            _ => false,
        };

    private static bool Matches(X509Certificate? peer, ReadOnlySpan<byte> pin) =>
        peer is not null
        && CryptographicOperations.FixedTimeEquals(SHA256.HashData(peer.GetRawCertData()), pin);

    private static X509ChainPolicy OfflineChain() =>
        new()
        {
            TrustMode = X509ChainTrustMode.CustomRootTrust,
            RevocationMode = X509RevocationMode.NoCheck,
            DisableCertificateDownloads = true,
        };
}
