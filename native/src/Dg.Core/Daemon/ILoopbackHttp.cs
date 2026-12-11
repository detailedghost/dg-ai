namespace Dg.Core.Daemon;

public sealed record LoopbackResponse(int Status, ReadOnlyMemory<byte> Body);

public interface ILoopbackHttp
{
    Task<LoopbackResponse> GetAsync(
        int port,
        string path,
        string hostHeader,
        TimeSpan timeout,
        CancellationToken cancellationToken
    );
}
