using System.Text;
using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.Host;
using Dg.Daemon.Http;
using Dg.Daemon.State;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Credentials;

/// <summary>The name and meta a secret intake code stores its value under; the meta stays in the daemon.</summary>
public sealed record SecretIntent(string Name, JsValue Meta)
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Name = ").Append(Name);
        return true;
    }
}

/// <summary>A running credentials exec; the copy dir is removed when the child exits.</summary>
public sealed record PendingExec(string RequestId, long SocketId, string ChildKey)
{
    public string? CopyDir { get; init; }

    public string Command { get; init; } = "";

    /// <summary>The completion key of each output frame; negative, so it never meets a Sockets completion key.</summary>
    public long SendKey { get; init; }
}

public enum FrameStep
{
    Operate,
    GrantCheck,
}

public enum ServiceStep
{
    Verify,
    Read,
}

public abstract record ACredentialsWait(long Ticket);

public sealed record FrameWait(long Ticket, long SocketId, CredentialsCliRequest Request, FrameStep Step) : ACredentialsWait(Ticket)
{
    public string? Prefix { get; init; }
}

public sealed record ExecWait(long Ticket, long SocketId, CredentialsCliRequest Request, IReadOnlyList<Secret> Values) : ACredentialsWait(Ticket)
{
    protected override bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Ticket = ").Append(Ticket).Append(", SocketId = ").Append(SocketId).Append(", Values = ").Append(Values.Count);
        return true;
    }
}

/// <summary>A POST /jobs/&lt;job&gt;/credentials request that waits for a credentials store result.</summary>
public sealed record JobCredentialsWait(long Ticket, long RequestId, string Operation, string Prefix) : ACredentialsWait(Ticket);

/// <summary>A service API refresh that waits for the stored meta or the write of the fetched value.</summary>
public sealed record RefreshWait(long Ticket, long RequestId, string Name, Dg.Core.Credentials.Secret Value) : ACredentialsWait(Ticket)
{
    public DateTimeOffset At { get; init; }
}

public sealed record ServiceWait(long Ticket, long RequestId, ServiceStep Step, string Prefix) : ACredentialsWait(Ticket)
{
    public DaemonRequest? Head { get; init; }
}

public sealed record IntakeWait(long Ticket, long RequestId, string Code) : ACredentialsWait(Ticket)
{
    protected override bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Ticket = ").Append(Ticket).Append(", RequestId = ").Append(RequestId);
        return true;
    }
}

public sealed record PwExtWait(long Ticket, long SocketId, string SessionId, string RequestId, string Site, string Name, bool Check, bool Store) : ACredentialsWait(Ticket);

public sealed record UpgradeWait(long Ticket, long RequestId, bool CanUpgrade) : ACredentialsWait(Ticket);

public sealed record CredentialsState
{
    public static CredentialsState Empty { get; } = new();

    public IReadOnlyList<ACredentialsWait> Waits { get; init; } = [];

    public IReadOnlyList<PendingExec> Execs { get; init; } = [];

    public long NextTicket { get; init; } = 1;

    public PageCodes<SecretIntent> Intents { get; init; } = PageCodes<SecretIntent>.Empty;

    public AttachLimiter IntakeLimiter { get; init; } = AttachLimiter.Empty;

    public (CredentialsState State, long Ticket) Wait(Func<long, ACredentialsWait> make)
    {
        var ticket = NextTicket;
        return (this with { Waits = [.. Waits, make(ticket)], NextTicket = ticket + 1 }, ticket);
    }

    public (CredentialsState State, ACredentialsWait? Found) Take(long ticket)
    {
        for (var i = 0; i < Waits.Count; i++)
        {
            if (Waits[i].Ticket != ticket)
                continue;
            var kept = new List<ACredentialsWait>(Waits.Count - 1);
            for (var j = 0; j < Waits.Count; j++)
            {
                if (j != i)
                    kept.Add(Waits[j]);
            }
            return (this with { Waits = kept }, Waits[i]);
        }
        return (this, null);
    }

    public PendingExec? FindExec(string childKey)
    {
        foreach (var exec in Execs)
        {
            if (exec.ChildKey == childKey)
                return exec;
        }
        return null;
    }

    public PendingExec? FindSender(long sendKey)
    {
        foreach (var exec in Execs)
        {
            if (exec.SendKey == sendKey)
                return exec;
        }
        return null;
    }

    public CredentialsState WithoutExec(string childKey)
    {
        var kept = new List<PendingExec>(Execs.Count);
        foreach (var exec in Execs)
        {
            if (exec.ChildKey != childKey)
                kept.Add(exec);
        }
        return this with { Execs = kept };
    }
}

public sealed record CredentialsRequested(long SocketId, CredentialsCliRequest Request) : IDaemonMessage;

public sealed record PwExtStoreRequested(long SocketId, string SessionId, string RequestId, string Site, string Name, Secret Value, JsValue Meta) : IDaemonMessage;

public sealed record PwExtReadRequested(long SocketId, string SessionId, string RequestId, string Site, string Name, bool Check) : IDaemonMessage;
