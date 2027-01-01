using Dg.Phone.Cli;
using Dg.Phone.Keys;
using Dg.Phone.Store;

namespace Dg.Phone.Read;

internal sealed record ReadSeams
{
    public static ReadSeams System { get; } = new();

    public TimeProvider Time { get; init; } = TimeProvider.System;

    public Func<TimeSpan, CancellationToken, Task> Sleep { get; init; } = static (span, ct) => Task.Delay(span, ct);

    public Func<double> Random { get; init; } = static () => global::System.Random.Shared.NextDouble();

    public Func<PhoneRun, PhoneDb, IKeySource> Keys { get; init; } =
        static (run, db) => new KeyStore(db, new GrantCredentialStore(run.Home.Paths));

    public Func<string> HandoffToken { get; init; } =
        static () => Convert.ToHexStringLower(global::System.Security.Cryptography.RandomNumberGenerator.GetBytes(16));

    public bool Listen { get; init; } = true;

    public TimeSpan PrintWait { get; init; } = TimeSpan.FromSeconds(5);

    public TimeSpan ReleaseWait { get; init; } = TimeSpan.FromSeconds(30);
}
