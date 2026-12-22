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

    private readonly LinkAttemptOptions _o;
    private readonly List<ILinkPort> _ports = [];
    private readonly CancellationTokenSource _stop = new();
    private readonly SemaphoreSlim _clientTurn = new(1, 1);
    private readonly TaskCompletionSource<LinkStack> _opened = new(
        TaskCreationOptions.RunContinuationsAsynchronously
    );
    private readonly ITimer _expiry;
    private Task _work = Task.CompletedTask;

    public LinkAttempt(LinkAttemptOptions options)
    {
        _o = options;
        foreach (var address in AddressesOf(options.Network))
        {
            try
            {
                _ports.Add(options.Network.Listen(address));
            }
            catch (Exception e) when (e is not OutOfMemoryException) { }
        }
        Candidates =
        [
            .. _ports.Select(static port => new DirectCandidate(
                DirectTransport.Tcp,
                DirectKind.Lan,
                port.Endpoint
            )),
        ];
        _expiry = Time.CreateTimer(
            _ => _o.Report(new OfferExpired(_o.Sid)),
            null,
            OfferLife,
            Timeout.InfiniteTimeSpan
        );
    }

    public IReadOnlyList<DirectCandidate> Candidates { get; }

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
        await Task.WhenAll(work).ConfigureAwait(false);
        return Stack;
    }

    private async Task DialAsync(PeerTerms peer, CancellationToken cancellationToken)
    {
        try
        {
            while (true)
            {
                foreach (var candidate in peer.Candidates)
                {
                    if (
                        candidate.Kind == DirectKind.Lan
                        && LanAddresses.IsLan(candidate.Endpoint.Address)
                        && await TryDialAsync(candidate, cancellationToken).ConfigureAwait(false)
                            is { } stream
                    )
                        await HandshakeAsync(stream, peer, cancellationToken).ConfigureAwait(false);
                    cancellationToken.ThrowIfCancellationRequested();
                }
                await Task.Delay(DialGap, Time, cancellationToken).ConfigureAwait(false);
            }
        }
        catch (OperationCanceledException) { }
    }

    private async Task<Stream?> TryDialAsync(
        DirectCandidate candidate,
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
                .Network.ConnectAsync(candidate.Endpoint, linked.Token)
                .ConfigureAwait(false);
        }
        catch (Exception e) when (e is SocketException or OperationCanceledException)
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
                var stream = await port.AcceptAsync(cancellationToken).ConfigureAwait(false);
                running.RemoveAll(static task => task.IsCompleted);
                if (_o.Gate.TryEnter())
                    running.Add(AcceptedAsync(stream, peer, cancellationToken));
                else
                    await stream.DisposeAsync().ConfigureAwait(false);
            }
        }
        catch (Exception e)
            when (e is OperationCanceledException or SocketException or ObjectDisposedException) { }
        await Task.WhenAll(running).ConfigureAwait(false);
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
        }
    }

    /// <summary>The TLS client runs one handshake at a time, so both sides keep the same socket.</summary>
    private async Task HandshakeAsync(
        Stream stream,
        PeerTerms peer,
        CancellationToken cancellationToken
    )
    {
        var isClient = _o.Role == LinkRole.Client;
        var hasTurn = false;
        var isHandedOver = false;
        try
        {
            if (isClient)
            {
                await _clientTurn.WaitAsync(cancellationToken).ConfigureAwait(false);
                hasTurn = true;
            }
            cancellationToken.ThrowIfCancellationRequested();
            if (_opened.Task.IsCompleted)
                return;
            isHandedOver = true;
            var stack = await LinkStack
                .OpenAsync(stream, _o.Role, peer.Fp, _o.Link, cancellationToken)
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
    }

    private void ClosePorts()
    {
        foreach (var port in _ports)
            port.Dispose();
    }
}
