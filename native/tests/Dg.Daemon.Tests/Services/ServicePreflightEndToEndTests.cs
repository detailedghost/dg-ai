using System.Globalization;
using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Jobs;
using Dg.Daemon.Services;

namespace Dg.Daemon.Tests.Services;

[System.Runtime.Versioning.UnsupportedOSPlatform("windows")]
public sealed class ServicePreflightEndToEndTests : IDisposable
{
    private const long RequestId = 41;
    private readonly StoreHome _home = new();
    private readonly string _cwd = Directory.CreateTempSubdirectory("dg-preflight-cwd-").FullName;
    private readonly JobInterpreter _interpreter;
    private readonly ReducerHarness _rig;

    public ServicePreflightEndToEndTests()
    {
        var config = JsJson.Parse(Encoding.UTF8.GetBytes("{\"jobs\":{\"svc\":{\"continuous\":true,\"argv\":[\"/bin/sh\",\"-c\",\"exit 0\"],\"cwd\":\"" + _cwd.Replace("\\", "\\\\", StringComparison.Ordinal) + "\",\"enabled\":false}}}"));
        _interpreter = new JobInterpreter(
            new JobInterpreterSeams
            {
                Paths = _home.Paths,
                Environment = new Dictionary<string, string?> { ["PATH"] = "/usr/bin:/bin", ["HOME"] = _home.Root },
                LoadConfig = () => config,
                DaemonUrl = () => "http://127.0.0.1:4100",
                ReadCredential = _ => null,
            }
        );
        _rig = new ReducerHarness(TestStates.Start(), interpreters: [_interpreter]) { Facts = new MessageFacts(TestStates.Epoch) { JobsConfig = config } };
    }

    public void Dispose()
    {
        _interpreter.Dispose();
        _home.Dispose();
        Directory.Delete(_cwd, recursive: true);
    }

    private string PidFile => ServicePidFile.PathOf(_home.Paths.DaemonDir, "svc");

    private ServiceStartFailed ManualStartFailure()
    {
        _rig.Send(new ServiceStartRequested("svc") { RequestId = RequestId });
        var failed = Assert.Single(_rig.Posted.OfType<ServiceStartFailed>());
        Assert.Empty(_rig.Posted.OfType<JobChildStarted>());
        _rig.Send(failed);
        return failed;
    }

    private void AssertReleasedWithAnswer(ServiceStartFailed failed)
    {
        var entry = _rig.State.Services.Get("svc")!;
        Assert.Equal(ServiceRunState.Stopped, entry.State);
        Assert.Null(entry.StartRequest);
        Assert.Equal(0, _rig.State.Services.RunningCount);
        var answer = Assert.Single(_rig.Effects.OfType<Respond>(), respond => respond.RequestId == RequestId);
        Assert.Equal(ServicesReducer.ServiceFail(failed.Kind, failed.Reason).Status, answer.Response.Status);
        Assert.True(answer.Response.Status >= 400);
    }

    [Fact]
    public void ManualStart_WhenThePidFileIsADirectory_PostsAStartFailureAndAnswersTheRequest()
    {
        Directory.CreateDirectory(PidFile);

        var failed = ManualStartFailure();

        Assert.Equal(ServiceFailKind.Invalid, failed.Kind);
        Assert.NotEmpty(failed.Reason);
        AssertReleasedWithAnswer(failed);
    }

    [Fact]
    public void ManualStart_WhenThePidFileIsUnreadable_PostsAStartFailureAndAnswersTheRequest()
    {
        Assert.SkipWhen(Environment.IsPrivilegedProcess, "root reads any file");
        Directory.CreateDirectory(Path.GetDirectoryName(PidFile)!);
        File.WriteAllText(PidFile, "1");
        File.SetUnixFileMode(PidFile, UnixFileMode.None);

        var failed = ManualStartFailure();

        Assert.Equal(ServiceFailKind.Invalid, failed.Kind);
        Assert.NotEmpty(failed.Reason);
        AssertReleasedWithAnswer(failed);
    }

    [Fact]
    public void ManualStart_WhenThePidFileNamesALiveProcess_AnswersAConflictWithTheBunText()
    {
        var pid = Environment.ProcessId;
        Directory.CreateDirectory(Path.GetDirectoryName(PidFile)!);
        File.WriteAllText(PidFile, pid.ToString(CultureInfo.InvariantCulture));

        var failed = ManualStartFailure();

        Assert.Equal(ServiceFailKind.Conflict, failed.Kind);
        Assert.Equal($"an earlier instance (pid {pid}) is still running; stop it, or delete {PidFile} if that pid is not the service", failed.Reason);
        AssertReleasedWithAnswer(failed);
        Assert.True(File.Exists(PidFile));
    }
}
