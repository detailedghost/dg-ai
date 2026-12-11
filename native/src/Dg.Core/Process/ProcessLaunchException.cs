namespace Dg.Core.Process;

public sealed class ProcessLaunchException(string message, Exception? inner = null) : Exception(message, inner);
