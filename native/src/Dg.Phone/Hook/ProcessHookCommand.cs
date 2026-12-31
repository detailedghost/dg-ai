using System.ComponentModel;
using System.Diagnostics;
using System.Text;
using Dg.Core.Paths;

namespace Dg.Phone.Hook;

public sealed class ProcessHookCommand : IHookCommand
{
    private static readonly TimeSpan PipeGrace = TimeSpan.FromMilliseconds(500);
    private static readonly UTF8Encoding Utf8 = new(false);

    public async ValueTask<bool> RunAsync(HookTarget target, string stdin)
    {
        ArgumentNullException.ThrowIfNull(target);
        ArgumentNullException.ThrowIfNull(stdin);
        using var timeout = new CancellationTokenSource(TimeSpan.FromMilliseconds(target.TimeoutMs));
        if (ExecutableLookup.Which(target.Argv[0]) is not { } program)
            return false;
        var info = new ProcessStartInfo(Path.GetFullPath(program))
        {
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
        };
        for (var i = 1; i < target.Argv.Count; i++)
            info.ArgumentList.Add(target.Argv[i]);
        Process process;
        try
        {
            process = Process.Start(info) ?? throw new InvalidOperationException("no process");
        }
        catch (Exception e) when (e is Win32Exception or InvalidOperationException)
        {
            return false;
        }
        using (process)
        {
            Task[] drains =
            [
                process.StandardOutput.BaseStream.CopyToAsync(Stream.Null),
                process.StandardError.BaseStream.CopyToAsync(Stream.Null),
            ];
            var write = WriteAsync(process, stdin);
            try
            {
                try
                {
                    await process.WaitForExitAsync(timeout.Token);
                }
                catch (OperationCanceledException)
                {
                    Kill(process);
                    await process.WaitForExitAsync();
                }
                await Task.WhenAny(Task.WhenAll(drains), Task.Delay(PipeGrace));
                await Task.WhenAny(write, Task.Delay(PipeGrace));
                return process.ExitCode == 0;
            }
            finally
            {
                process.StandardOutput.Dispose();
                process.StandardError.Dispose();
                process.StandardInput.BaseStream.Dispose();
                _ = Task.WhenAll(drains).ContinueWith(static task => task.Exception, TaskContinuationOptions.OnlyOnFaulted);
            }
        }
    }

    private static async Task WriteAsync(Process process, string stdin)
    {
        try
        {
            await process.StandardInput.BaseStream.WriteAsync(Utf8.GetBytes(stdin));
            process.StandardInput.Close();
        }
        catch (Exception e) when (e is IOException or ObjectDisposedException or InvalidOperationException) { }
    }

    private static void Kill(Process process)
    {
        try
        {
            process.Kill(entireProcessTree: true);
        }
        catch (Exception e) when (e is InvalidOperationException or Win32Exception or NotSupportedException) { }
    }
}
