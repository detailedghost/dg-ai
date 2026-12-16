using Dg.Daemon.State;

namespace Dg.Daemon.Runtime;

/// <summary>An effect whose failure is logged with the exception type only, never its message.</summary>
public interface IQuietEffect : IDaemonEffect;
