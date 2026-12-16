namespace Dg.Core.Files;

public sealed class InstallLockHeldException(string message) : IOException(message);
