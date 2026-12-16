using System.Buffers;
using System.Security.Cryptography;
using Dg.Core.Credentials;
using Dg.Core.Files;
using Dg.Core.Json;

namespace Dg.Daemon.Crypto;

public sealed record FallbackKeyFile(Secret KeyBase64, string KeyId, int FormatVersion);

public static class KeyFile
{
    private const int FormatVersion = 1;
    private const int PermissionBits = 0b111_111_111;
    private const int RequiredMode = 0b110_000_000;

    public static FallbackKeyFile Mint(string keyPath, ReadOnlySpan<byte> kek, string keyId)
    {
        ArgumentNullException.ThrowIfNull(keyPath);
        ArgumentNullException.ThrowIfNull(keyId);
        var contents = new FallbackKeyFile(new Secret(Convert.ToBase64String(kek)), keyId, FormatVersion);
        var temp = $"{keyPath}.{Environment.ProcessId}.{Guid.NewGuid():N}.tmp";
        try
        {
            PrivateFile.Create(temp, Serialize(contents));
            return HardLink.TryCreate(temp, keyPath) ? contents : Read(keyPath);
        }
        finally
        {
            File.Delete(temp);
        }
    }

    public static FallbackKeyFile Read(string keyPath)
    {
        ArgumentNullException.ThrowIfNull(keyPath);
        using var stream = new FileStream(keyPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        if (!OperatingSystem.IsWindows())
        {
            var mode = (int)File.GetUnixFileMode(stream.SafeFileHandle) & PermissionBits;
            if (mode != RequiredMode)
                throw new InvalidOperationException(
                    $"key file {keyPath} has mode {Convert.ToString(mode, 8)}, expected {Convert.ToString(RequiredMode, 8)} — refusing to read it"
                );
        }
        using var memory = new MemoryStream();
        try
        {
            stream.CopyTo(memory);
            return Parse(memory.GetBuffer().AsSpan(0, (int)memory.Length));
        }
        finally
        {
            CryptographicOperations.ZeroMemory(memory.GetBuffer());
        }
    }

    private static byte[] Serialize(FallbackKeyFile contents)
    {
        var buffer = new ArrayBufferWriter<byte>(128);
        var writer = new JsJsonWriter(buffer);
        writer.BeginObject();
        writer.PropertyName("keyBase64");
        writer.String(contents.KeyBase64.Reveal());
        writer.PropertyName("keyId");
        writer.String(contents.KeyId);
        writer.PropertyName("formatVersion");
        writer.Number(contents.FormatVersion);
        writer.EndObject();
        return buffer.WrittenSpan.ToArray();
    }

    private static FallbackKeyFile Parse(ReadOnlySpan<byte> utf8)
    {
        if (!JsJson.TryParse(utf8, out var root) || root is not { Kind: JsKind.Object })
            throw new FormatException("the key file is not a JSON object");
        return new FallbackKeyFile(
            new Secret(Field(root, "keyBase64", JsKind.String).AsString()),
            Field(root, "keyId", JsKind.String).AsString(),
            (int)Field(root, "formatVersion", JsKind.Number).AsNumber()
        );
    }

    private static JsValue Field(JsValue root, string name, JsKind kind) =>
        root.TryGetProperty(name, out var value) && value is { } found && found.Kind == kind
            ? found
            : throw new FormatException($"the key file has no usable \"{name}\"");
}
