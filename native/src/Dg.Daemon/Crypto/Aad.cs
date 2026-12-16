using System.Buffers;
using Dg.Core.Json;

namespace Dg.Daemon.Crypto;

public static class Aad
{
    public static byte[] Build(string domain, string sessionId, string rowId, int formatVersion)
    {
        ArgumentNullException.ThrowIfNull(domain);
        ArgumentNullException.ThrowIfNull(sessionId);
        ArgumentNullException.ThrowIfNull(rowId);
        var buffer = new ArrayBufferWriter<byte>(128);
        var writer = new JsJsonWriter(buffer);
        writer.BeginObject();
        writer.PropertyName("d");
        writer.String(domain);
        writer.PropertyName("s");
        writer.String(sessionId);
        writer.PropertyName("r");
        writer.String(rowId);
        writer.PropertyName("v");
        writer.Number(formatVersion);
        writer.EndObject();
        return buffer.WrittenSpan.ToArray();
    }
}
