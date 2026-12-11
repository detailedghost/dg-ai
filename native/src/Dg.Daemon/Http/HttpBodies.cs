using System.Buffers;
using Dg.Core.Json;
using Dg.Daemon.Host;
using Dg.Daemon.State;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Http;

public static class HttpBodies
{
    public const string KeySourceInterim = "unavailable (no key store open)";

    public static DaemonResponse Health(DaemonIdentity identity)
    {
        var buffer = new ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer);
        writer.BeginObject();
        writer.PropertyName("daemon");
        writer.String("dg-daemon");
        writer.PropertyName("protocolVersion");
        writer.Number(ChatFormat.ProtocolVersion);
        writer.PropertyName("instanceId");
        writer.String(identity.InstanceId);
        writer.PropertyName("daemonId");
        writer.String(identity.DaemonId);
        writer.EndObject();
        return DaemonResponse.Json(buffer.WrittenMemory.ToArray());
    }

    public static DaemonResponse Status(DaemonIdentity identity, MessageFacts facts)
    {
        var buffer = new ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer);
        writer.BeginObject();
        writer.PropertyName("daemon");
        writer.String("dg-daemon");
        writer.PropertyName("version");
        writer.String(DaemonBuild.PackageVersion);
        writer.PropertyName("instanceId");
        writer.String(identity.InstanceId);
        writer.PropertyName("boundPort");
        writer.Number(identity.Port);
        writer.PropertyName("keySource");
        writer.String(identity.KeySource);
        writer.PropertyName("lastError");
        if (facts.LastError is { } lastError)
            writer.String(lastError);
        else
            writer.Null();
        writer.PropertyName("wslNetworkingMode");
        writer.String(identity.WslNetworkingMode);
        writer.PropertyName("sessionCount");
        writer.Number(0);
        writer.PropertyName("versions");
        writer.BeginObject();
        writer.PropertyName("package");
        writer.String(DaemonBuild.PackageVersion);
        writer.PropertyName("protocol");
        writer.Number(ChatFormat.ProtocolVersion);
        writer.PropertyName("userVersion");
        writer.Number(identity.UserVersion);
        writer.PropertyName("extension");
        writer.Null();
        writer.EndObject();
        writer.EndObject();
        return DaemonResponse.Json(buffer.WrittenMemory.ToArray());
    }
}
