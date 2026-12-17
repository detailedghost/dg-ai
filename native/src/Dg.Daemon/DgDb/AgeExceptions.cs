namespace Dg.Daemon.DgDb;

public sealed class AgeException(string message) : Exception(message);

public sealed class AgeIdentityException(string message) : Exception(message);

/// <summary>The data key of a live dg.db could not be read; the message is the exact line after <c>dg daemon: </c>.</summary>
public sealed class DekUnavailableException(string reason) : Exception($"{Prefix}{reason}")
{
    public const string Prefix = "cannot open the dg.db data key: ";
}
