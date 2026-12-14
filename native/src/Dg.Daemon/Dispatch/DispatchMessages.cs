using System.Text;
using Dg.Core.Json;
using Dg.Core.Process;
using Dg.Daemon.State;

namespace Dg.Daemon.Dispatch;

/// <summary>A command-invocation frame from a page socket; its facts carry the random block for the row id.</summary>
public sealed record CommandInvocationRequested(long SocketId, string SessionId, string Label, JsValue Params) : IDaemonMessage
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("SocketId = ").Append(SocketId).Append(", SessionId = ").Append(SessionId).Append(", Label = ").Append(Label);
        return true;
    }
}

/// <summary>Checks the session cwd and argv[0] on the daemon PATH, and reads the allowlisted daemon environment for the child.</summary>
public sealed record CheckDispatchLaunch(string Cwd, string? Executable) : IDaemonEffect;

public sealed record DispatchLaunchChecked(bool CwdExists, ExecutableLookupResult Lookup, IReadOnlyDictionary<string, string> Env) : IDaemonMessage
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("CwdExists = ").Append(CwdExists).Append(", Env = ").Append(Env.Count);
        return true;
    }
}
