using System.Buffers;
using System.Text;
using Dg.Core.Json;

namespace Dg.Daemon.Http;

public static class JsNumberText
{
    public static string Of(double value)
    {
        var buffer = new ArrayBufferWriter<byte>();
        new JsJsonWriter(buffer).Number(value);
        return Encoding.UTF8.GetString(buffer.WrittenSpan);
    }
}
