using System.Net;
using System.Net.Sockets;
using System.Text;
using Dg.Daemon.Tests.Host;

namespace Dg.Daemon.Tests.Http;

public sealed class HttpFailureTests : IDisposable
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(15);
    private readonly RuntimeProbe _probe = new();

    public void Dispose() => _probe.Dispose();

    private sealed class RespondRecorder : IEffectInterpreter
    {
        public List<Respond> Sent { get; } = [];

        public bool Handles(IDaemonEffect effect) => effect is Respond;

        public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster)
        {
            lock (Sent)
                Sent.Add((Respond)effect);
            return null;
        }
    }

    [Fact]
    public async Task Run_ReducerThrowsForHttpRequest_StillSendsOneInternalErrorResponse()
    {
        ReduceResult Faulty(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
            message is HttpRequestReceived { RequestId: 1 }
                ? throw new InvalidOperationException("reducer failed")
                : RootReducer.Reduce(state, message, facts);
        var recorder = new RespondRecorder();
        var runtime = new DaemonRuntime(TestStates.Start(), Faulty, [recorder], _probe.Time, _probe.Logger);
        var run = runtime.RunAsync(CancellationToken.None);

        runtime.Post(TestStates.Get(1, "/healthz", TestStates.Loopback(4100)));
        runtime.Post(TestStates.Get(2, "/healthz", TestStates.Loopback(4100)));
        runtime.Complete();
        await run.WaitAsync(Limit, TestContext.Current.CancellationToken);

        var failed = Assert.Single(recorder.Sent, respond => respond.RequestId == 1);
        Assert.Equal(500, failed.Response.Status);
        Assert.Equal("text/plain; charset=utf-8", failed.Response.ContentType);
        Assert.Equal("internal error", System.Text.Encoding.UTF8.GetString(failed.Response.Body.Span));
        Assert.True(failed.Response.NoSniff);
        Assert.Equal(200, Assert.Single(recorder.Sent, respond => respond.RequestId == 2).Response.Status);
    }

    private sealed class CapturePoster : IMessagePoster
    {
        private readonly List<IDaemonMessage> _posted = [];

        public IReadOnlyList<IDaemonMessage> Posted
        {
            get
            {
                lock (_posted)
                    return [.. _posted];
            }
        }

        public void Post(IDaemonMessage message)
        {
            lock (_posted)
                _posted.Add(message);
        }
    }

    private sealed class ScriptedBody(Func<long, BodyRead> read) : IRequestBody
    {
        public ValueTask<BodyRead> ReadAsync(long cap, int headroom, CancellationToken ct) => ValueTask.FromResult(read(cap));
    }

    private static DaemonRequest PostWith(IRequestBody? body) =>
        new("POST", "/probe", new Dictionary<string, string>(), ReadOnlyMemory<byte>.Empty) { BodySource = body };

    private static async Task<IDaemonMessage> NextAsync(CapturePoster poster, int index)
    {
        using var deadline = new CancellationTokenSource(Limit);
        while (poster.Posted.Count <= index)
            await Task.Delay(5, deadline.Token);
        return poster.Posted[index];
    }

    private static async Task<(HttpBridge Bridge, CapturePoster Poster, Task<DaemonResponse> Answer, long Id)> OpenAsync(
        IRequestBody? body,
        CancellationToken ct
    )
    {
        var bridge = new HttpBridge();
        var poster = new CapturePoster();
        bridge.Attach(poster);
        var answer = bridge.HandleAsync(PostWith(body), ct).AsTask();
        var received = Assert.IsType<HttpRequestReceived>(await NextAsync(poster, 0));
        return (bridge, poster, answer, received.RequestId);
    }

    [Fact]
    public async Task HttpRequestReceived_FromTheBridge_CarriesTheHeadWithoutTheBodySource()
    {
        var (_, poster, _, _) = await OpenAsync(new ScriptedBody(_ => BodyRead.Empty), TestContext.Current.CancellationToken);

        var received = Assert.IsType<HttpRequestReceived>(poster.Posted[0]);

        Assert.Null(received.Head.BodySource);
    }

    [Fact]
    public async Task ReadBody_ForARequestWithNoBodySource_ReadsAnEmptyBody()
    {
        var (bridge, poster, _, id) = await OpenAsync(null, TestContext.Current.CancellationToken);

        new HttpInterpreter(bridge).Run(new ReadBody(id, 8), poster);

        var read = Assert.IsType<HttpBodyRead>(await NextAsync(poster, 1));
        Assert.False(read.TooLarge);
        Assert.Equal(0, read.Body.Length);
    }

    [Fact]
    public async Task ReadBody_ForAnUnknownRequest_PostsAClientAbort()
    {
        var bridge = new HttpBridge();
        var poster = new CapturePoster();
        bridge.Attach(poster);

        new HttpInterpreter(bridge).Run(new ReadBody(404, 8), poster);

        Assert.Equal(new HttpClientAborted(404), await NextAsync(poster, 0));
    }

    [Fact]
    public async Task ReadBody_SocketFailsMidRead_PostsAClientAbort()
    {
        var body = new ScriptedBody(_ => throw new IOException("reset"));
        var (bridge, poster, _, id) = await OpenAsync(body, TestContext.Current.CancellationToken);

        new HttpInterpreter(bridge).Run(new ReadBody(id, 8), poster);

        Assert.Equal(new HttpClientAborted(id), await NextAsync(poster, 1));
    }

    [Fact]
    public async Task ReadBody_BodyReaderFailsUnexpectedly_PostsAnEffectFailureForTheReadBody()
    {
        var body = new ScriptedBody(_ => throw new InvalidOperationException("already read"));
        var (bridge, poster, _, id) = await OpenAsync(body, TestContext.Current.CancellationToken);
        var effect = new ReadBody(id, 8);

        new HttpInterpreter(bridge).Run(effect, poster);

        var failed = Assert.IsType<EffectFailed>(await NextAsync(poster, 1));
        Assert.Equal(effect, failed.Effect);
    }

    [Fact]
    public async Task Respond_OpenRequest_CompletesTheHandlerWithThatResponse()
    {
        var (bridge, poster, answer, id) = await OpenAsync(null, TestContext.Current.CancellationToken);

        new HttpInterpreter(bridge).Run(new Respond(id, HttpAnswers.NotFound), poster);

        Assert.Equal(404, (await answer.WaitAsync(Limit, TestContext.Current.CancellationToken)).Status);
    }

    [Fact]
    public async Task Respond_ClientAlreadyAborted_DoesNotThrowAndPostsOneClientAbortOnly()
    {
        using var abort = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        var (bridge, poster, answer, id) = await OpenAsync(null, abort.Token);

        await abort.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => answer.WaitAsync(Limit, TestContext.Current.CancellationToken));
        var failure = Record.Exception(() => new HttpInterpreter(bridge).Run(new Respond(id, HttpAnswers.NotFound), poster));

        Assert.Null(failure);
        Assert.False(bridge.Complete(id, HttpAnswers.NotFound));
        Assert.Equal([new HttpClientAborted(id)], poster.Posted.Skip(1));
    }

    [Fact]
    public void Respond_ForAnUnknownRequest_IsIgnored()
    {
        var bridge = new HttpBridge();
        bridge.Attach(new CapturePoster());

        var failure = Record.Exception(() => new HttpInterpreter(bridge).Run(new Respond(7, HttpAnswers.NotFound), new CapturePoster()));

        Assert.Null(failure);
    }

    [Fact]
    public async Task HandleAsync_BeforeTheBridgeIsAttached_Throws()
    {
        var bridge = new HttpBridge();

        await Assert.ThrowsAsync<InvalidOperationException>(() => bridge.HandleAsync(PostWith(null), TestContext.Current.CancellationToken).AsTask());
    }

    private static ReduceResult BodyRoutes(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
        message is HttpRequestReceived { Head.Path: "/probe" } received
            ? HttpReducer.Route(
                state,
                received.RequestId,
                received.Head,
                facts,
                [new HttpRoute(RouteId.Status, "POST", "/probe", BodyCap: 8)]
            )
            : RootReducer.Reduce(state, message, facts);

    private sealed class ThrowingFor(Func<IDaemonEffect, bool> when) : IEffectInterpreter
    {
        public bool Handles(IDaemonEffect effect) => when(effect);

        public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster) =>
            throw new IOException("closed");
    }

    [Fact]
    public async Task Run_ReadBodyInterpreterThrowsForAnHttpRequest_StillAnswersItOnceWithTheInternalError()
    {
        var recorder = new RespondRecorder();
        var runtime = new DaemonRuntime(
            TestStates.Start(4100),
            BodyRoutes,
            [new ThrowingFor(effect => effect is ReadBody), recorder],
            _probe.Time,
            _probe.Logger
        );
        var run = runtime.RunAsync(CancellationToken.None);

        runtime.Post(TestStates.Request(1, "POST", "/probe", TestStates.Loopback(4100)));
        runtime.Complete();
        await run.WaitAsync(Limit, TestContext.Current.CancellationToken);

        var sent = Assert.Single(recorder.Sent);
        Assert.Equal(1, sent.RequestId);
        Assert.Equal(500, sent.Response.Status);
        Assert.Empty(runtime.State.Http.Pending);
    }

    private static DaemonRequest ProbePost(IRequestBody body) =>
        new("POST", "/probe", new Dictionary<string, string> { ["Host"] = TestStates.Loopback(4100) }, ReadOnlyMemory<byte>.Empty)
        {
            BodySource = body,
        };

    [Theory]
    [InlineData("socket")]
    [InlineData("unexpected")]
    public async Task HandleAsync_BodyReadFails_ReturnsInsteadOfHangingTheExchange(string failure)
    {
        IRequestBody body = new ScriptedBody(_ =>
            failure == "socket" ? throw new IOException("reset") : throw new InvalidOperationException("already read")
        );
        var bridge = new HttpBridge();
        var runtime = new DaemonRuntime(
            TestStates.Start(4100),
            BodyRoutes,
            [new HttpInterpreter(bridge)],
            _probe.Time,
            _probe.Logger
        );
        bridge.Attach(runtime);
        var run = runtime.RunAsync(CancellationToken.None);

        var answer = bridge.HandleAsync(ProbePost(body), CancellationToken.None).AsTask();
        var finished = await Task.WhenAny(answer, Task.Delay(Limit, TestContext.Current.CancellationToken));
        runtime.Complete();
        await run.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Same(answer, finished);
    }

    [Fact]
    public void Run_ReducerThrowsForTheBodyOfAPendingRequest_StillAnswersItOnceWithTheInternalError()
    {
        ReduceResult Faulty(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
            message is HttpBodyRead ? throw new InvalidOperationException("reducer failed") : BodyRoutes(state, message, facts);
        var harness = new ReducerHarness(TestStates.Start(4100), Faulty);
        harness.Send(TestStates.Request(5, "POST", "/probe", TestStates.Loopback(4100)));

        harness.Send(HttpBodyRead.Bytes(5, new byte[8]));

        var sent = Assert.Single(harness.Effects.OfType<Respond>());
        Assert.Equal(5, sent.RequestId);
        Assert.Equal(500, sent.Response.Status);
        Assert.Contains(harness.Log, line => line.Contains("reducer failed for HttpBodyRead", StringComparison.Ordinal));
    }

    private sealed record Spin(int Round) : IDaemonMessage;

    [Fact]
    public void Run_DepthLimitCutsATurnWhileARequestIsPending_AnswersTheRootRequestOnceWithTheInternalError()
    {
        ReduceResult Spinning(DaemonState state, IDaemonMessage message, MessageFacts facts)
        {
            if (message is Spin spin)
                return new ReduceResult(state, [new Raise(new Spin(spin.Round + 1))]);
            var routed = BodyRoutes(state, message, facts);
            return message is HttpRequestReceived { RequestId: 9 }
                ? routed with { Effects = [.. routed.Effects, new Raise(new Spin(0))] }
                : routed;
        }
        var harness = new ReducerHarness(TestStates.Start(4100), Spinning);

        harness.Send(TestStates.Request(9, "POST", "/probe", TestStates.Loopback(4100)));

        var sent = Assert.Single(harness.Effects.OfType<Respond>());
        Assert.Equal(9, sent.RequestId);
        Assert.Equal(500, sent.Response.Status);
        Assert.Equal(1, harness.Log.Count(line => line.Contains("turn depth exceeded", StringComparison.Ordinal)));
        Assert.Empty(harness.State.Http.Pending);
    }

    [Fact]
    public async Task Run_RespondInterpreterThrowsForAClosedClient_KeepsServingTheNextRequest()
    {
        var recorder = new RespondRecorder();
        var runtime = new DaemonRuntime(
            TestStates.Start(4100),
            RootReducer.Reduce,
            [new ThrowingFor(effect => effect is Respond { RequestId: 1 }), recorder],
            _probe.Time,
            _probe.Logger
        );
        var run = runtime.RunAsync(CancellationToken.None);

        runtime.Post(TestStates.Get(1, "/healthz", TestStates.Loopback(4100)));
        runtime.Post(TestStates.Get(2, "/healthz", TestStates.Loopback(4100)));
        runtime.Complete();
        await run.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(2, Assert.Single(recorder.Sent).RequestId);
    }

    [Fact]
    public async Task HandleAsync_NoAnswerWithinTheIdleTimeout_CancelsTheExchangeAndPostsOneClientAbort()
    {
        var clock = new ManualTimeProvider(TestStates.Epoch);
        var bridge = new HttpBridge(clock);
        var poster = new CapturePoster();
        bridge.Attach(poster);
        var answer = bridge.HandleAsync(PostWith(null), CancellationToken.None).AsTask();
        var received = Assert.IsType<HttpRequestReceived>(await NextAsync(poster, 0));
        await Task.Delay(50, TestContext.Current.CancellationToken);

        clock.Advance(HttpBridge.IdleTimeout - TimeSpan.FromSeconds(1));
        await Task.Delay(50, TestContext.Current.CancellationToken);
        Assert.False(answer.IsCompleted);
        using var deadline = new CancellationTokenSource(Limit);
        while (!answer.IsCompleted)
        {
            clock.Advance(TimeSpan.FromSeconds(2));
            await Task.Delay(5, deadline.Token);
        }

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => answer);
        Assert.Equal([new HttpClientAborted(received.RequestId)], poster.Posted.Skip(1));
        Assert.False(bridge.Complete(received.RequestId, HttpAnswers.NotFound));
    }

    private sealed class ForwardingPoster : IMessagePoster
    {
        private readonly List<IDaemonMessage> _seen = [];

        public HttpBridge? Bridge { get; set; }

        public IReadOnlyList<IDaemonMessage> Seen
        {
            get
            {
                lock (_seen)
                    return [.. _seen];
            }
        }

        public void Post(IDaemonMessage message)
        {
            lock (_seen)
                _seen.Add(message);
            if (message is HttpRequestReceived received)
                new HttpInterpreter(Bridge!).Run(new ReadBody(received.RequestId, 1024), this);
        }
    }

    [Fact]
    public async Task HandleAsync_ClientDisconnectsMidBodyOnARealSocket_EndsTheExchangeClosesTheConnectionAndPostsOneClientAbort()
    {
        var bridge = new HttpBridge();
        var poster = new ForwardingPoster { Bridge = bridge };
        bridge.Attach(poster);
        var port = ServeHarness.FreePort();
        await using var host = new SocketHost(_probe.Logger);
        using var stop = new CancellationTokenSource();
        host.Bind(port);
        var serving = host.ServeAsync(bridge, stop.Token);

        using var client = new TcpClient();
        await client.ConnectAsync(IPAddress.Loopback, port, TestContext.Current.CancellationToken);
        var stream = client.GetStream();
        var head = $"POST /probe HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Length: 100\r\n\r\n0123456789";
        await stream.WriteAsync(Encoding.Latin1.GetBytes(head), TestContext.Current.CancellationToken);
        client.Client.Shutdown(SocketShutdown.Send);
        var reply = new List<byte>();
        var buffer = new byte[256];
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        deadline.CancelAfter(Limit);
        int read;
        while ((read = await stream.ReadAsync(buffer, deadline.Token)) > 0)
            reply.AddRange(buffer.AsSpan(0, read).ToArray());
        await stop.CancelAsync();
        await serving.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Empty(reply);
        var aborted = Assert.Single(poster.Seen.OfType<HttpClientAborted>());
        Assert.Equal(Assert.Single(poster.Seen.OfType<HttpRequestReceived>()).RequestId, aborted.RequestId);
    }
}
