using System.ComponentModel;
using System.Diagnostics;
using System.Text;

namespace Dg.Phone.Files;

public readonly record struct WormholeStart(
    string Path,
    IReadOnlyList<string> Args,
    string? WorkingDirectory,
    string Platform
);

public interface IWormholeChild : IDisposable
{
    Task<int?> ExitedAsync { get; }

    void Pump(Action<string> onOutput);

    void Write(string text);

    void Kill();
}

public interface IWormholeSpawner
{
    IWormholeChild Start(WormholeStart start);
}

public sealed class ProcessWormholeSpawner : IWormholeSpawner
{
    public static ProcessWormholeSpawner Instance { get; } = new();

    private ProcessWormholeSpawner() { }

    public IWormholeChild Start(WormholeStart start)
    {
        var info = new ProcessStartInfo(start.Path)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        foreach (var arg in start.Args)
            info.ArgumentList.Add(arg);
        if (start.WorkingDirectory is not null)
            info.WorkingDirectory = start.WorkingDirectory;
        info.Environment.Clear();
        if (start.Platform == "win32")
        {
            foreach (var name in (ReadOnlySpan<string>)["SystemRoot", "TEMP", "TMP"])
            {
                if (Environment.GetEnvironmentVariable(name) is { } value)
                    info.Environment[name] = value;
            }
        }
        try
        {
            return new ProcessChild(Process.Start(info) ?? throw new IOException("wormhole did not start"));
        }
        catch (Exception e) when (e is Win32Exception or IOException or InvalidOperationException)
        {
            return NeverStartedChild.Instance;
        }
    }

    private sealed class NeverStartedChild : IWormholeChild
    {
        public static NeverStartedChild Instance { get; } = new();

        public Task<int?> ExitedAsync { get; } = Task.FromResult<int?>(null);

        public void Pump(Action<string> onOutput) { }

        public void Write(string text) { }

        public void Kill() { }

        public void Dispose() { }
    }

    private sealed class ProcessChild : IWormholeChild
    {
        private readonly Process _process;
        private readonly TaskCompletionSource _output = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly Task<int?> _exited;

        public ProcessChild(Process process)
        {
            _process = process;
            _ = DrainAsync(process.StandardError.BaseStream);
            _exited = ExitAsync();
        }

        public Task<int?> ExitedAsync => _exited;

        public void Pump(Action<string> onOutput) => _ = ReadAsync(onOutput);

        public void Write(string text)
        {
            try
            {
                var stream = _process.StandardInput.BaseStream;
                stream.Write(Encoding.UTF8.GetBytes(text));
                stream.Flush();
            }
            catch (Exception e) when (e is IOException or ObjectDisposedException or InvalidOperationException) { }
        }

        public void Kill()
        {
            try
            {
                if (!_process.HasExited)
                    _process.Kill(entireProcessTree: true);
            }
            catch (Exception e) when (e is InvalidOperationException or Win32Exception) { }
        }

        public void Dispose() => _process.Dispose();

        private async Task<int?> ExitAsync()
        {
            await _process.WaitForExitAsync();
            await Task.WhenAny(_output.Task, Task.Delay(250));
            return _process.ExitCode;
        }

        private async Task ReadAsync(Action<string> onOutput)
        {
            try
            {
                var decoder = Encoding.UTF8.GetDecoder();
                var bytes = new byte[4096];
                var chars = new char[Encoding.UTF8.GetMaxCharCount(bytes.Length)];
                var stream = _process.StandardOutput.BaseStream;
                int read;
                while ((read = await stream.ReadAsync(bytes)) > 0)
                {
                    var count = decoder.GetChars(bytes, 0, read, chars, 0);
                    if (count > 0)
                        onOutput(new string(chars, 0, count));
                }
            }
            catch (Exception e) when (e is IOException or ObjectDisposedException or InvalidOperationException) { }
            finally
            {
                _output.TrySetResult();
            }
        }

        private static async Task DrainAsync(Stream stream)
        {
            try
            {
                await stream.CopyToAsync(Stream.Null);
            }
            catch (Exception e) when (e is IOException or ObjectDisposedException or InvalidOperationException) { }
        }
    }
}
