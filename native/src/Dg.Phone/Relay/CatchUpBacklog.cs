namespace Dg.Phone.Relay;

/// <summary>What catch-up still has to read. Without a <paramref name="Page"/> it starts again at the newest wrap.</summary>
internal sealed record CatchUpBacklog(IReadOnlyList<string> Relays, CatchUpPage? Page);

/// <param name="ReadSince">The start of the read, which becomes the cursor after the last page.</param>
/// <param name="Until">The newest time that the page may hold.</param>
/// <param name="Tries">How often some relay did not finish its answer for this page.</param>
internal sealed record CatchUpPage(long ReadSince, long Until, int Tries = 0);
