using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using Dg.Phone.Direct.Offer;

namespace Dg.Phone.Direct.Link;

internal sealed record LinkAttemptOptions
{
    public required string Sid { get; init; }
    public required LinkRole Role { get; init; }
    public required ILinkNetwork Network { get; init; }
    public required LinkOptions Link { get; init; }
    public required HandshakeGate Gate { get; init; }
    public required Action<ALinkInput> Report { get; init; }
}

/// <summary>The ports, the dials and the one open stack of one sid.</summary>
internal sealed class LinkAttempt : IAsyncDisposable
{
    public static readonly TimeSpan OfferLife = TimeSpan.FromMinutes(5);
    public static readonly TimeSpan ConnectWindow = TimeSpan.FromSeconds(15);
    public static readonly TimeSpan DialLimit = TimeSpan.FromMilliseconds(1500);
    public static readonly TimeSpan DialGap = TimeSpan.FromMilliseconds(500);

    public static readonly TimeSpan AcceptRetry = TimeSpan.FromMilliseconds(100);
    public const int DialsPerTarget = 3;
    public const int MinPort = 1024;

    /// <summary>RFC 6544 port of an address that cannot listen. The peer accepts its dials and never dials it.</summary>
    public const int DialOnlyPort = 9;

    private readonly LinkAttemptOptions _o;
    private readonly List<ILinkPort> _ports = [];
    private readonly CancellationTokenSource _stop = new();
    private readonly HandshakeGate _own = new(HandshakeGate.PerLink);
    private readonly SemaphoreSlim _clientTurn = new(1, 1);
    private readonly TaskCompletionSource<LinkStack> _opened = new(
        TaskCreationOptions.RunContinuationsAsynchronously
    );
    private readonly ITimer _expiry;
    private Task _work = Task.CompletedTask;

    public LinkAttempt(LinkAttemptOptions options)
    {
        _o = options;
        List<DirectCandidate> candidates = [];
        foreach (var address in AddressesOf(options.Network))
        {
            var endpoint = new IPEndPoint(address, DialOnlyPort);
            try
            {
                var port = options.Network.Listen(address);
                _ports.Add(port);
                endpoint = port.Endpoint;
            }
            catch (Exception e) when (e is not OutOfMemoryException) { }
            candidates.Add(new DirectCandidate(DirectTransport.Tcp, DirectKind.Lan, endpoint));
        }
        Candidates = candidates;
        _expiry = Time.CreateTimer(
            _ => _o.Report(new OfferExpired(_o.Sid)),
            null,
            OfferLife,
            Timeout.InfiniteTimeSpan
        );
    }

    public IReadOnlyList<DirectCandidate> Candidates { get; }

    /// <summary>Canceled when the attempt ends, so its offer or answer goes to no more relays.</summary>
    public CancellationToken Stopped => _stop.Token;

    public string Fingerprint => _o.Link.Certificate.Fingerprint;

    public LinkStack? Stack =>
        _opened.Task.IsCompletedSuccessfully ? _opened.Task.Result : null;

    private TimeProvider Time => _o.Link.Time;

    public void Connect(PeerTerms peer)
    {
        _expiry.Dispose();
        _work = Task.Run(() => RunAsync(peer));
    }

    /// <summary>Closes each port at once. <see cref="DisposeAsync"/> waits for the rest.</summary>
    public void Stop()
    {
        _expiry.Dispose();
        _stop.Cancel();
        ClosePorts();
    }

    public async ValueTask DisposeAsync()
    {
        Stop();
        await _work.ConfigureAwait(false);
        _o.Link.Certificate.Dispose();
    }

    private static IReadOnlyList<IPAddress> AddressesOf(ILinkNetwork network)
    {
        try
        {
            return network.Addresses();
        }
        catch (NetworkInformationException)
        {
            return [];
        }
    }

    private async Task RunAsync(PeerTerms peer)
    {
        if (await OpenAsync(peer).ConfigureAwait(false) is not { } stack)
        {
            _o.Report(new ConnectFailed(_o.Sid));
            return;
        }
        await using (stack.ConfigureAwait(false))
        {
            _o.Report(new LinkOpened(_o.Sid));
            try
            {
                await stack.Completion.WaitAsync(_stop.Token).ConfigureAwait(false);
            }
            catch (OperationCanceledException) { }
        }
        _o.Report(new LinkEnded(_o.Sid));
    }

    private async Task<LinkStack?> OpenAsync(PeerTerms peer)
    {
        using var window = new CancellationTokenSource(ConnectWindow, Time);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(
            _stop.Token,
            window.Token
        );
        List<Task> work = [DialAsync(peer, linked.Token)];
        foreach (var port in _ports)
            work.Add(AcceptAsync(port, peer, linked.Token));
        try
        {
            await _opened.Task.WaitAsync(linked.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            _opened.TrySetCanceled(CancellationToken.None);
        }
        ClosePorts();
        await linked.CancelAsync().ConfigureAwait(false);
        try
        {
            await Task.WhenAll(work).ConfigureAwait(false);
        }
        catch (Exception e) when (e is not OutOfMemoryException) { }
        return Stack;
    }

    /// <summary>A contact picks these addresses, so own addresses and system ports are left out.</summary>
    private List<IPEndPoint> TargetsOf(PeerTerms peer)
    {
        List<IPEndPoint> targets = [];
        foreach (var candidate in peer.Candidates)
        {
            var endpoint = candidate.Endpoint;
            if (
                candidate.Kind == DirectKind.Lan
                && endpoint.Port >= MinPort
                && LanAddresses.IsLan(endpoint.Address)
                && !targets.Contains(endpoint)
                && !_o.Network.IsOwn(endpoint.Address)
            )
                targets.Add(endpoint);
        }
        return targets;
    }

    private static bool IsNamed(PeerTerms peer, IPAddress remote)
    {
        foreach (var candidate in peer.Candidates)
        {
            if (LanAddresses.IsSame(candidate.Endpoint.Address, remote))
                return true;
        }
        return false;
    }

    private async Task DialAsync(PeerTerms peer, CancellationToken cancellationToken)
    {
        try
        {
            await Task.WhenAll(
                    TargetsOf(peer).Select(target => DialTargetAsync(target, peer, cancellationToken))
                )
                .ConfigureAwait(false);
        }
        catch (Exception e) when (e is OperationCanceledException or NetworkInformationException) { }
    }

    private async Task DialTargetAsync(
        IPEndPoint target,
        PeerTerms peer,
        CancellationToken cancellationToken
    )
    {
        for (var round = 0; round < DialsPerTarget; round++)
        {
            if (await TryDialAsync(target, cancellationToken).ConfigureAwait(false) is { } stream)
                await HandshakeAsync(stream, peer, cancellationToken).ConfigureAwait(false);
            await Task.Delay(DialGap, Time, cancellationToken).ConfigureAwait(false);
        }
    }

    private async Task<Stream?> TryDialAsync(
        IPEndPoint target,
        CancellationToken cancellationToken
    )
    {
        using var limit = new CancellationTokenSource(DialLimit, Time);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(
            cancellationToken,
            limit.Token
        );
        try
        {
            return await _o
                .Network.ConnectAsync(target, linked.Token)
                .ConfigureAwait(false);
        }
        catch (Exception e) when (e is SocketException or IOException or OperationCanceledException)
        {
            return null;
        }
    }

    private async Task AcceptAsync(
        ILinkPort port,
        PeerTerms peer,
        CancellationToken cancellationToken
    )
    {
        List<Task> running = [];
        try
        {
            while (true)
            {
                if (await TryAcceptAsync(port, cancellationToken).ConfigureAwait(false) is not { } accepted)
                {
                    await Task.Delay(AcceptRetry, Time, cancellationToken).ConfigureAwait(false);
                    continue;
                }
                var (stream, remote) = accepted;
                running.RemoveAll(static task => task.IsCompleted);
                if (IsNamed(peer, remote) && TryEnterGates())
                    running.Add(AcceptedAsync(stream, peer, cancellationToken));
                else
                    await stream.DisposeAsync().ConfigureAwait(false);
            }
        }
        catch (Exception e)
            when (e is OperationCanceledException or ObjectDisposedException) { }
        await Task.WhenAll(running).ConfigureAwait(false);
    }

    private static async Task<LinkSocket?> TryAcceptAsync(
        ILinkPort port,
        CancellationToken cancellationToken
    )
    {
        try
        {
            return await port.AcceptAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (SocketException)
        {
            return null;
        }
    }

    /// <summary>One contact cannot take each shared slot, because its link has a smaller limit.</summary>
    private bool TryEnterGates()
    {
        if (!_own.TryEnter())
            return false;
        if (_o.Gate.TryEnter())
            return true;
        _own.Exit();
        return false;
    }

    private async Task AcceptedAsync(
        Stream stream,
        PeerTerms peer,
        CancellationToken cancellationToken
    )
    {
        try
        {
            await HandshakeAsync(stream, peer, cancellationToken).ConfigureAwait(false);
        }
        finally
        {
            _o.Gate.Exit();
            _own.Exit();
        }
    }

    /// <summary>The TLS client sends one upgrade at a time, so both sides keep the same socket.</summary>
    private async Task HandshakeAsync(
        Stream stream,
        PeerTerms peer,
        CancellationToken cancellationToken
    )
    {
        var hasTurn = false;
        var isHandedOver = false;
        try
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (_opened.Task.IsCompleted)
                return;
            isHandedOver = true;
            var stack = await LinkStack
                .OpenAsync(
                    stream,
                    _o.Role,
                    peer.Fp,
                    _o.Link,
                    cancellationToken,
                    _o.Role == LinkRole.Client ? TakeTurnAsync : null
                )
                .ConfigureAwait(false);
            if (!_opened.TrySetResult(stack))
                await stack.DisposeAsync().ConfigureAwait(false);
        }
        catch (Exception e) when (e is not OutOfMemoryException) { }
        finally
        {
            if (hasTurn)
                _clientTurn.Release();
            if (!isHandedOver)
                await stream.DisposeAsync().ConfigureAwait(false);
        }

        async Task TakeTurnAsync(CancellationToken token)
        {
            await _clientTurn.WaitAsync(token).ConfigureAwait(false);
            hasTurn = true;
            if (_opened.Task.IsCompleted)
                throw new OperationCanceledException("another socket is open");
        }
    }

    private void ClosePorts()
    {
        foreach (var port in _ports)
            port.Dispose();
    }
}
