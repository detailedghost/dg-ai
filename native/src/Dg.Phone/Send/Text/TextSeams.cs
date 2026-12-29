using System.Text;
using Dg.Core.Paths;
using Dg.Phone.Keys;
using Dg.Phone.Listener;
using Dg.Phone.Local;
using Dg.Phone.Relay;
using Dg.Phone.Store;

namespace Dg.Phone.Send.Text;

internal sealed class TextSeams
{
    public const int MaxStdinBytes = 64 * 1024;

    public static TextSeams Default { get; } = new();

    public TimeProvider Time { get; init; } = TimeProvider.System;

    public Func<DgPaths, PhoneDb?> OpenDb { get; init; } = PhoneListenCommand.OpenDb;

    public Func<DgPaths, PhoneDb, IKeySource> Keys { get; init; } =
        static (paths, db) => new KeyStore(db, new GrantCredentialStore(paths));

    public Func<TimeProvider, IRelayPool> CreatePool { get; init; } = SendPool.Create;

    public Func<string, CancellationToken, ValueTask<LocalClient?>> Connect { get; init; } = LocalClient.ConnectAsync;

    public TimeSpan ListenerLimit { get; init; } = LocalProtocol.PublishLimit;

    public TimeSpan PrintWait { get; init; } = TimeSpan.FromSeconds(5);

    public Func<int, HolderVerdict>? Verdict { get; init; }

    public Func<CancellationToken, ValueTask<string?>> ReadStdin { get; init; } = ReadStandardInputAsync;

    private static async ValueTask<string?> ReadStandardInputAsync(CancellationToken cancellationToken)
    {
        await using var input = Console.OpenStandardInput();
        using var buffer = new MemoryStream();
        var chunk = new byte[8192];
        int read;
        while ((read = await input.ReadAsync(chunk, cancellationToken).ConfigureAwait(false)) > 0)
        {
            if (buffer.Length + read > MaxStdinBytes)
                return null;
            buffer.Write(chunk, 0, read);
        }
        return Encoding.UTF8.GetString(buffer.GetBuffer(), 0, (int)buffer.Length);
    }
}
