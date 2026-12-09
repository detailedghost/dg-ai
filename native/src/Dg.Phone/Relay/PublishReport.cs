namespace Dg.Phone.Relay;

public enum RelayStatus
{
    Ok,
    Rejected,
    Unconfirmed,
}

public sealed record RelayResult(string Relay, RelayStatus Status, string Reason = "");

public sealed record RelayFailure(string Relay, string Reason);

public sealed record PublishReport(
    IReadOnlyList<string> Ok,
    IReadOnlyList<string> Unconfirmed,
    IReadOnlyList<RelayFailure> Failed,
    IReadOnlyList<RelayResult> Results
)
{
    public bool ShouldSaveOutgoing
    {
        get
        {
            foreach (var result in Results)
            {
                if (result.Status != RelayStatus.Rejected)
                    return true;
            }
            return false;
        }
    }
}
