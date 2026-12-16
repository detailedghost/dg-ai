using System.Globalization;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using Dg.Core.Json;
using Dg.Daemon.Tests.Serve;

namespace Dg.Daemon.Tests.Rig;

internal sealed class HttpFixtureRunner(ServeRun run, string owner, string cwd)
{
    private static readonly string[] Listed = ["content-type", "x-content-type-options", "x-frame-options", "cache-control", "content-security-policy"];
    private readonly Dictionary<string, string> _bound = new(StringComparer.Ordinal);

    public sealed record Reply(int Status, IReadOnlyDictionary<string, string> Headers, byte[] Body);

    public static IReadOnlyList<string> ListedHeaders => Listed;

    public static string ExtensionOrigin()
    {
        var text = File.ReadAllText(RepoPaths.Combine("pkg", "common", "src", "extension-id.ts"));
        var start = text.IndexOf("DG_CHROME_EXTENSION_ID = \"", StringComparison.Ordinal) + "DG_CHROME_EXTENSION_ID = \"".Length;
        return $"chrome-extension://{text[start..text.IndexOf('"', start)]}";
    }

    public string Resolve(string text, bool jsonString = false)
    {
        string Value(string raw) => jsonString ? System.Text.Json.JsonEncodedText.Encode(raw).ToString() : raw;
        return text
            .Replace("@@port@@", run.Port.ToString(CultureInfo.InvariantCulture), StringComparison.Ordinal)
            .Replace("@@host@@", Value($"127.0.0.1:{run.Port}"), StringComparison.Ordinal)
            .Replace("@@owner-token@@", Value(owner), StringComparison.Ordinal)
            .Replace("@@cwd-missing@@", Value(Path.Combine(cwd, "does-not-exist")), StringComparison.Ordinal)
            .Replace("@@cwd@@", Value(cwd), StringComparison.Ordinal)
            .Replace("@@extension-origin@@", Value(ExtensionOrigin()), StringComparison.Ordinal);
    }

    private string Substitute(string text, bool jsonString = false)
    {
        var resolved = Resolve(text, jsonString);
        foreach (var (name, value) in _bound)
            resolved = resolved.Replace($"@@var:{name}@@", jsonString ? System.Text.Json.JsonEncodedText.Encode(value).ToString() : value, StringComparison.Ordinal);
        return resolved;
    }

    public async Task<System.Net.WebSockets.ClientWebSocket> AttachCliAsync(string idVar, CancellationToken ct)
    {
        var socket = new System.Net.WebSockets.ClientWebSocket();
        socket.Options.SetRequestHeader(Dg.Daemon.Wire.CliWire.SessionIdHeader, _bound[idVar]);
        socket.Options.SetRequestHeader(Dg.Daemon.Wire.CliWire.SessionTokenHeader, _bound[string.Concat("token", idVar.AsSpan(2))]);
        await socket.ConnectAsync(new Uri($"ws://127.0.0.1:{run.Port}/cli"), ct);
        await Task.Delay(100, ct);
        return socket;
    }

    public async Task<Reply> SendAsync(JsValue request, CancellationToken ct)
    {
        var method = request.Text("method");
        var path = Substitute(request.Text("path"));
        var query = request.TextOrNull("query");
        var body = request.TextOrNull("body");
        var headers = new List<(string Name, string Value)>();
        var sawHost = false;
        foreach (var (name, value) in request.At("headers").Properties)
        {
            headers.Add((name, Substitute(value.AsString())));
            sawHost |= string.Equals(name, "Host", StringComparison.OrdinalIgnoreCase);
        }
        if (!sawHost)
            headers.Add(("Host", $"127.0.0.1:{run.Port}"));
        var payload = body is null ? [] : Encoding.UTF8.GetBytes(Substitute(body, jsonString: true));
        var head = new StringBuilder().Append(method).Append(' ').Append(path).Append(query is null ? "" : "?" + Substitute(query)).Append(" HTTP/1.1\r\n");
        foreach (var (name, value) in headers)
            head.Append(name).Append(": ").Append(value).Append("\r\n");
        if (body is not null)
            head.Append("Content-Length: ").Append(payload.Length).Append("\r\n");
        head.Append("Connection: close\r\n\r\n");
        using var client = new TcpClient();
        await client.ConnectAsync(System.Net.IPAddress.Loopback, run.Port, ct);
        var stream = client.GetStream();
        await stream.WriteAsync(Encoding.Latin1.GetBytes(head.ToString()), ct);
        await stream.WriteAsync(payload, ct);
        using var raw = new MemoryStream();
        await stream.CopyToAsync(raw, ct);
        return Parse(raw.ToArray());
    }

    private static Reply Parse(byte[] raw)
    {
        var split = raw.AsSpan().IndexOf("\r\n\r\n"u8);
        var headText = Encoding.Latin1.GetString(raw, 0, split);
        var lines = headText.Split("\r\n");
        var status = int.Parse(lines[0].Split(' ')[1], CultureInfo.InvariantCulture);
        var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var line in lines.Skip(1))
        {
            var colon = line.IndexOf(':', StringComparison.Ordinal);
            headers[line[..colon].Trim()] = line[(colon + 1)..].Trim();
        }
        return new Reply(status, headers, raw[(split + 4)..]);
    }

    public void Check(string where, JsValue step, Reply actual)
    {
        var response = step.At("response");
        Assert.True(response.Long("status") == actual.Status, $"{where}: status {actual.Status}, wanted {response.Long("status")}; body {Encoding.UTF8.GetString(actual.Body)}");
        if (response.Has("compare") && response.Text("compare") == "status")
            return;
        var headers = response.At("headers");
        var body = response.At("body");
        if (headers.Properties.Count > 0)
        {
            foreach (var name in Listed)
            {
                var wanted = headers.Has(name) ? headers.Text(name) : null;
                actual.Headers.TryGetValue(name, out var got);
                CompareHeader(where, name, wanted, got, body.Has("json"));
            }
        }
        CheckBody(where, body, actual);
        Bind(step, actual);
    }

    private void CompareHeader(string where, string name, string? wanted, string? got, bool json)
    {
        if (wanted is null)
        {
            Assert.True(got is null, $"{where}: header {name} must be absent, got {got}");
            return;
        }
        Assert.True(got is not null, $"{where}: header {name} is missing, wanted {wanted}");
        var expectedValue = Substitute(wanted);
        if (name == "content-type" && json)
        {
            Assert.Equal(expectedValue.Split(';')[0].Trim(), got.Split(';')[0].Trim());
            return;
        }
        if (name == "content-type")
        {
            Assert.Equal(expectedValue.Replace(" ", "", StringComparison.Ordinal), got.Replace(" ", "", StringComparison.Ordinal));
            return;
        }
        Assert.Equal(expectedValue, got);
    }

    private void CheckBody(string where, JsValue body, Reply actual)
    {
        if (body.Has("empty"))
        {
            Assert.True(actual.Body.Length == 0, $"{where}: body must be empty");
            return;
        }
        if (body.Has("text"))
        {
            Assert.Equal(Substitute(body.Text("text")), Encoding.UTF8.GetString(actual.Body));
            return;
        }
        if (body.Has("file"))
        {
            Assert.Equal(File.ReadAllBytes(RepoPaths.Combine("pkg", "pages", "dist", body.Text("file"))), actual.Body);
            return;
        }
        using var parsed = JsonDocument.Parse(actual.Body);
        MatchJson(where, body.At("json"), parsed.RootElement);
    }

    private void MatchJson(string where, JsValue expected, JsonElement actual)
    {
        switch (expected.Kind)
        {
            case JsKind.Object:
                Assert.True(actual.ValueKind == JsonValueKind.Object, $"{where}: expected an object");
                Assert.Equal(
                    expected.Properties.Select(p => p.Key).Order(StringComparer.Ordinal),
                    actual.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal)
                );
                foreach (var (name, value) in expected.Properties)
                    MatchJson($"{where}.{name}", value, actual.GetProperty(name));
                break;
            case JsKind.Array:
                Assert.True(actual.ValueKind == JsonValueKind.Array && actual.GetArrayLength() == expected.Items.Count, $"{where}: array length");
                for (var i = 0; i < expected.Items.Count; i++)
                    MatchJson($"{where}[{i}]", expected.Items[i], actual[i]);
                break;
            case JsKind.String:
                Assert.True(actual.ValueKind == JsonValueKind.String || expected.AsString() == "@@port@@", $"{where}: expected a string");
                MatchString(where, expected.AsString(), actual);
                break;
            case JsKind.Number:
                Assert.Equal(expected.AsNumber(), actual.GetDouble());
                break;
            case JsKind.Boolean:
                Assert.Equal(expected.AsBoolean(), actual.GetBoolean());
                break;
            default:
                Assert.Equal(JsonValueKind.Null, actual.ValueKind);
                break;
        }
    }

    private void MatchString(string where, string expected, JsonElement actual)
    {
        var got = actual.ValueKind == JsonValueKind.Number ? actual.GetRawText() : actual.GetString()!;
        var ok = expected switch
        {
            "@@uuid@@" => SessionRig.IsUuid(got),
            "@@token@@" => got.Length == 43 && got.All(IsBase64Url),
            "@@code@@" => got.Length == 32 && got.All(IsBase64Url),
            "@@friendly-name@@" => IsFriendlyName(got),
            "@@version@@" => got.Length > 0,
            "@@port@@" => got == run.Port.ToString(CultureInfo.InvariantCulture),
            _ => got == Substitute(expected),
        };
        Assert.True(ok, $"{where}: \"{got}\" does not match {expected}");
    }

    private static bool IsBase64Url(char c) => char.IsAsciiLetterOrDigit(c) || c is '-' or '_';

    private static bool IsFriendlyName(string text)
    {
        var parts = text.Split('-');
        return (parts.Length is 2 or 3)
            && parts.Take(2).All(part => part.Length > 0 && part.All(char.IsAsciiLetterLower))
            && (parts.Length == 2 || parts[2].All(char.IsAsciiDigit));
    }

    private void Bind(JsValue step, Reply actual)
    {
        if (!step.Has("bind"))
            return;
        using var parsed = JsonDocument.Parse(actual.Body);
        foreach (var (variable, pointer) in step.At("bind").Properties)
        {
            var node = parsed.RootElement;
            foreach (var segment in pointer.AsString().Split('/', StringSplitOptions.RemoveEmptyEntries))
                node = node.GetProperty(segment);
            _bound[variable] = node.GetString()!;
        }
    }
}
