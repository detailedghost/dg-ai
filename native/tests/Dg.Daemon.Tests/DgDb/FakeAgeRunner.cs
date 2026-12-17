using Dg.Daemon.DgDb;

namespace Dg.Daemon.Tests.DgDb;

/// <summary>An in-process age: it answers every call with the given bytes and records the arguments and stdin.</summary>
internal sealed class FakeAgeRunner(byte[] stdout, int code = 0, string stderr = "") : IAgeRunner
{
    public List<IReadOnlyList<string>> Calls { get; } = [];

    public List<string?> Stdin { get; } = [];

    public byte[]? LastStdout { get; private set; }

    public AgeResult Run(IReadOnlyList<string> arguments, string? stdin)
    {
        Calls.Add(arguments);
        Stdin.Add(stdin);
        LastStdout = [.. stdout];
        return new AgeResult(code, LastStdout, stderr);
    }
}
