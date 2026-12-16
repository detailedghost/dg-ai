namespace Dg.Core.Files;

public sealed record InstallLockOptions
{
    public int Tries { get; init; } = 40;

    public TimeSpan Wait { get; init; } = TimeSpan.FromMilliseconds(50);

    public string FileName { get; init; } = ".install.lock";

    public TimeProvider Time { get; init; } = TimeProvider.System;
}
