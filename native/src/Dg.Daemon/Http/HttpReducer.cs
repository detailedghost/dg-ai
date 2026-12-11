using Dg.Daemon.Host;
using Dg.Daemon.Runtime;
using Dg.Daemon.State;

namespace Dg.Daemon.Http;

public static class HttpReducer
{
    public static bool Handles(IDaemonMessage message) =>
        message is HttpRequestReceived or HttpClientAborted or HttpBodyRead or EffectFailed;

    public static ReduceResult Reduce(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
        message switch
        {
            HttpRequestReceived received => Route(state, received.RequestId, received.Head, facts, HttpRoutes.Table),
            HttpClientAborted aborted => Abandon(state, aborted.RequestId),
            HttpBodyRead read => BodyArrived(state, read),
            EffectFailed { Effect: ReadBody failed } => Failed(state, failed.RequestId),
            EffectFailed => new ReduceResult(state, []),
            _ => throw new InvalidOperationException($"unhandled message {message.GetType().Name}"),
        };

    public static ReduceResult Route(
        DaemonState state,
        long requestId,
        DaemonRequest head,
        MessageFacts facts,
        IReadOnlyList<HttpRoute> table
    )
    {
        var route = HttpRoutes.Find(table, head);
        if (route is { BeforeHostGuard: true })
            return Answer(state, requestId, HealthAnswer(state.Identity, head));
        if (!HostGuard.IsLoopbackHost(head.Header("Host"), state.Identity.Port))
            return Answer(state, requestId, HttpAnswers.Refused);
        if (route is null)
            return Answer(state, requestId, HttpAnswers.NotFound);
        if (route.BodyCap is { } cap)
            return new ReduceResult(
                state with { Http = state.Http.With(new PendingRequest(requestId, route.Id.ToString(), cap, head)) },
                [new ReadBody(requestId, cap)]
            );
        return Answer(
            state,
            requestId,
            route.Id switch
            {
                RouteId.Status => HttpBodies.Status(state.Identity, facts),
                _ => throw new InvalidOperationException($"route {route.Id} has no answer"),
            }
        );
    }

    private static DaemonResponse HealthAnswer(DaemonIdentity identity, DaemonRequest head) =>
        !HostGuard.IsLoopbackHost(head.Header("Host"), identity.Port) || HostGuard.IsBrowserOrigin(head.Header("Origin"))
            ? HttpAnswers.NoContent
            : HttpBodies.Health(identity);

    private static ReduceResult Answer(DaemonState state, long requestId, DaemonResponse response) =>
        new(state, [new Respond(requestId, response)]);

    private static ReduceResult Abandon(DaemonState state, long requestId) =>
        state.Http.Pending.ContainsKey(requestId)
            ? new ReduceResult(state with { Http = state.Http.Without(requestId) }, [])
            : new ReduceResult(state, []);

    private static ReduceResult Failed(DaemonState state, long requestId) =>
        state.Http.Pending.ContainsKey(requestId)
            ? new ReduceResult(
                state with { Http = state.Http.Without(requestId) },
                [new Respond(requestId, DaemonResponse.InternalError)]
            )
            : new ReduceResult(state, []);

    private static ReduceResult BodyArrived(DaemonState state, HttpBodyRead read)
    {
        if (!state.Http.Pending.ContainsKey(read.RequestId))
            return new ReduceResult(state, []);
        var answer = read.TooLarge ? HttpAnswers.PayloadTooLarge : DaemonResponse.InternalError;
        return new ReduceResult(
            state with { Http = state.Http.Without(read.RequestId) },
            [new Respond(read.RequestId, answer)]
        );
    }
}
