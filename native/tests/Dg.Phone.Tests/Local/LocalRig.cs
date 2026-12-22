using Dg.Core.Plugins.Contract;
using Dg.Phone.Local;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Store;
using Dg.Phone.Tests.Relay;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Local;

internal sealed class LocalRig : IAsyncDisposable
{
    private readonly PhoneDbHarness _harness;

    private LocalRig(IRelayPool pool, IReadOnlyList<string> ownRelays, string? root)
    {
        Root = root ?? Directory.CreateTempSubdirectory("dgl").FullName;
        _harness = new PhoneDbHarness();
        Db = _harness.Open();
        Pool = pool;
        Logs = [];
        Server = LocalServer.Start(
            new LocalServerOptions
            {
                PhoneRoot = Root,
                Db = Db,
                Pool = pool,
                OwnRelays = () => ownRelays,
                Time = TimeProvider.System,
                Log = line =>
                {
                    lock (Logs)
                        Logs.Add(line);
                },
            }
        );
    }

    public static LocalRig With(IRelayPool pool, IReadOnlyList<string>? ownRelays = null, string? root = null) =>
        new(pool, ownRelays ?? [], root);

    public string Root { get; }

    public PhoneDb Db { get; }

    public IRelayPool Pool { get; }

    public List<string> Logs { get; }

    public LocalServer? Server { get; }

    public string SocketPath => LocalEndpoint.SocketPath(Root);

    public async ValueTask<LocalClient> ClientAsync() =>
        await LocalClient.ConnectAsync(Root, TestContext.Current.CancellationToken)
        ?? throw new InvalidOperationException("no listener answered");

    public async ValueTask<LocalConnection> RawAsync(bool hello = true)
    {
        var stream = await LocalEndpoint.ConnectAsync(Root, TestContext.Current.CancellationToken);
        var connection = new LocalConnection(stream);
        if (hello)
        {
            await SendAsync(connection, 1, new LocalRequest { Op = LocalProtocol.HelloOp, Protocol = 1 });
            await connection.ReadAsync(TestContext.Current.CancellationToken);
        }
        return connection;
    }

    public static ValueTask SendAsync(LocalConnection connection, uint id, LocalRequest request) =>
        connection.WriteAsync(FrameFlags.None, id, LocalJson.Write(request), TestContext.Current.CancellationToken);

    public async ValueTask DisposeAsync()
    {
        if (Server is not null)
            await Server.DisposeAsync();
        Db.Dispose();
        _harness.Dispose();
        if (Directory.Exists(Root))
            Directory.Delete(Root, true);
    }
}
