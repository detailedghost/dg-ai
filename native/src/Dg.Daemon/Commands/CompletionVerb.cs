namespace Dg.Daemon.Commands;

/// <summary>Prints the embedded dg completion script.</summary>
public static class CompletionVerb
{
    public static int Run(Dg.Core.Output.OutputWriter output, string shell)
    {
        ArgumentNullException.ThrowIfNull(output);
        using var stream =
            typeof(CompletionVerb).Assembly.GetManifestResourceStream($"completion/dg-completion.{shell}")
            ?? throw new InvalidOperationException($"no embedded completion script for {shell}");
        using var reader = new StreamReader(stream);
        output.Write(reader.ReadToEnd());
        output.Flush();
        return 0;
    }
}
