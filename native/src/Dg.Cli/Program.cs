using Dg.Cli;
using Dg.Core.Process;

if (SetsidWord.TryRun(args) is { } setsidExit)
    return setsidExit;

return await FrontDoor.RunAsync(args, CancellationToken.None);
