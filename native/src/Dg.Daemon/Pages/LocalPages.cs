using System.Globalization;
using Dg.Daemon.Host;

namespace Dg.Daemon.Pages;

public static class LocalPages
{
    private const string HtmlType = "text/html; charset=utf-8";
    private const string ScriptType = "text/javascript; charset=utf-8";

    private static readonly byte[]?[] Cache = new byte[8][];

    private static readonly KeyValuePair<string, string>[] Hardening =
    [
        new("X-Frame-Options", "DENY"),
        new("Cache-Control", "no-store"),
    ];

    public static DaemonResponse? Answer(string path, int port) =>
        path switch
        {
            "/chat" => Html(0, "chat.html", port),
            "/board" => Html(1, "board.html", port),
            "/secret" => Html(2, "secret.html", port),
            "/settings" => Html(6, "settings.html", port),
            "/chat.js" => Script(3, "chat.js"),
            "/board.js" => Script(4, "board.js"),
            "/secret.js" => Script(5, "secret.js"),
            "/settings.js" => Script(7, "settings.js"),
            _ => null,
        };

    private static DaemonResponse Html(int slot, string name, int port) =>
        new(200, HtmlType, Bytes(slot, name))
        {
            NoSniff = true,
            Headers = [.. Hardening, new("Content-Security-Policy", ContentSecurityPolicy(port))],
        };

    private static DaemonResponse Script(int slot, string name) =>
        new(200, ScriptType, Bytes(slot, name)) { NoSniff = true, Headers = Hardening };

    private static string ContentSecurityPolicy(int port) =>
        string.Create(
            CultureInfo.InvariantCulture,
            $"default-src 'none'; script-src 'self'; connect-src 'self' ws://127.0.0.1:{port}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:"
        );

    private static byte[] Bytes(int slot, string name)
    {
        if (Volatile.Read(ref Cache[slot]) is { } loaded)
            return loaded;
        using var stream = typeof(LocalPages).Assembly.GetManifestResourceStream($"pages/{name}")
            ?? throw new InvalidOperationException($"the page file {name} is not embedded");
        var bytes = new byte[stream.Length];
        stream.ReadExactly(bytes);
        Volatile.Write(ref Cache[slot], bytes);
        return bytes;
    }
}
