import { mkdirSync } from "node:fs";
import { win32 } from "node:path";
import { quoteWindowsArg } from "@dg/common/node";

const POSIX_GUARD_SCRIPT = `
read -r pid
read -r _
await_group_exit() {
	polls=0
	while kill -0 "-$pid"; do
		[ "$polls" -ge 40 ] && return 1
		polls=$((polls + 1))
		sleep 0.05
	done
}
only_zombies_left() {
	rows=$(ps -A -o pgid= -o stat=) || return 1
	while read -r group stat; do
		case "$group $stat" in
			"$pid Z"*) ;;
			"$pid "*) return 1 ;;
		esac
	done <<ROWS
$rows
ROWS
}
failed=0
if [ -n "$pid" ]; then
	kill -TERM "-$pid"
	if ! await_group_exit; then
		kill -KILL "-$pid"
		await_group_exit || only_zombies_left || failed=1
	fi
fi
rm -rf -- "$1" || failed=1
exit "$failed"
`;

const LAUNCH_SCRIPT = `read -r go && exec "$@" </dev/null`;

export type VerifyBrowser = {
	stderr: ReadableStream<Uint8Array>;
	stop(): Promise<void>;
};

const WINDOWS_GUARD_SCRIPT = `
$ErrorActionPreference = 'Stop'
$command = $env:DG_BROWSER_COMMAND
$profileDir = $env:DG_BROWSER_PROFILE
Remove-Item Env:DG_BROWSER_GUARD, Env:DG_BROWSER_COMMAND, Env:DG_BROWSER_PROFILE
$gone = $true
try {
	$null = New-Item -ItemType Directory -Path $profileDir
	Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class DgBrowserGuard
{
	const uint ExtendedStartup = 0x00080000;
	const uint CreateNoWindow = 0x08000000;
	const int UseStdHandles = 0x100;
	const uint KillOnJobClose = 0x2000;
	const int StdError = -12;
	static readonly IntPtr JobListAttribute = (IntPtr)0x0002000D;

	[StructLayout(LayoutKind.Sequential)]
	struct StartupInfo
	{
		public int Size;
		public IntPtr Reserved, Desktop, Title;
		public int X, Y, Width, Height, Columns, Rows, Fill, Flags;
		public short Show, Reserved2Size;
		public IntPtr Reserved2, Input, Output, Error;
		public IntPtr Attributes;
	}

	[StructLayout(LayoutKind.Sequential)]
	struct ProcessInfo
	{
		public IntPtr Process, Thread;
		public int ProcessId, ThreadId;
	}

	[StructLayout(LayoutKind.Sequential)]
	struct JobLimits
	{
		public long ProcessTime, JobTime;
		public uint Flags;
		public UIntPtr MinWorkingSet, MaxWorkingSet;
		public uint ActiveProcesses;
		public UIntPtr Affinity;
		public uint Priority, Scheduling;
		public ulong Io1, Io2, Io3, Io4, Io5, Io6;
		public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
	}

	[StructLayout(LayoutKind.Sequential)]
	struct JobAccounting
	{
		public long UserTime, KernelTime, PeriodUserTime, PeriodKernelTime;
		public uint PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
	}

	[DllImport("kernel32.dll", SetLastError = true)]
	static extern IntPtr CreateJobObjectW(IntPtr attributes, IntPtr name);
	[DllImport("kernel32.dll", SetLastError = true)]
	static extern bool SetInformationJobObject(IntPtr job, int kind, ref JobLimits limits, int size);
	[DllImport("kernel32.dll", SetLastError = true)]
	static extern bool QueryInformationJobObject(IntPtr job, int kind, out JobAccounting info, int size, IntPtr returned);
	[DllImport("kernel32.dll", SetLastError = true)]
	static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
	[DllImport("kernel32.dll", SetLastError = true)]
	static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returned);
	[DllImport("kernel32.dll", SetLastError = true)]
	static extern bool TerminateJobObject(IntPtr job, uint code);
	[DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
	static extern bool CreateProcessW(string application, StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes, bool inherit, uint flags, IntPtr environment, string directory, ref StartupInfo startup, out ProcessInfo info);
	[DllImport("kernel32.dll", SetLastError = true)]
	static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
	[DllImport("kernel32.dll", SetLastError = true)]
	static extern IntPtr GetStdHandle(int kind);

	static void Check(bool ok)
	{
		if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error());
	}

	public static bool Run(string command)
	{
		IntPtr job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
		Check(job != IntPtr.Zero);
		JobLimits limits = new JobLimits();
		limits.Flags = KillOnJobClose;
		Check(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(JobLimits))));

		IntPtr size = IntPtr.Zero;
		InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
		IntPtr attributes = Marshal.AllocHGlobal(size);
		Check(InitializeProcThreadAttributeList(attributes, 1, 0, ref size));
		IntPtr jobs = Marshal.AllocHGlobal(IntPtr.Size);
		Marshal.WriteIntPtr(jobs, job);
		Check(UpdateProcThreadAttribute(attributes, 0, JobListAttribute, jobs, (IntPtr)IntPtr.Size, IntPtr.Zero, IntPtr.Zero));

		StartupInfo startup = new StartupInfo();
		startup.Size = Marshal.SizeOf(typeof(StartupInfo));
		startup.Flags = UseStdHandles;
		startup.Error = GetStdHandle(StdError);
		startup.Attributes = attributes;
		ProcessInfo browser;
		Check(CreateProcessW(null, new StringBuilder(command), IntPtr.Zero, IntPtr.Zero, true, ExtendedStartup | CreateNoWindow, IntPtr.Zero, null, ref startup, out browser));

		Thread harness = new Thread(delegate()
		{
			try
			{
				Stream input = Console.OpenStandardInput();
				while (input.ReadByte() != -1) { }
			}
			catch (IOException) { }
			TerminateJobObject(job, 1);
		});
		harness.IsBackground = true;
		harness.Start();
		WaitForSingleObject(browser.Process, 0xFFFFFFFF);
		TerminateJobObject(job, 1);

		for (int poll = 0; poll < 100; poll++)
		{
			JobAccounting info;
			if (QueryInformationJobObject(job, 1, out info, Marshal.SizeOf(typeof(JobAccounting)), IntPtr.Zero) && info.ActiveProcesses == 0)
				return true;
			Thread.Sleep(50);
		}
		return false;
	}
}
'@
	$gone = [DgBrowserGuard]::Run($command)
} catch {
	[Console]::Error.WriteLine($_.Exception.Message)
}
for ($try = 0; $try -lt 50 -and (Test-Path -LiteralPath $profileDir); $try++) {
	if ($try -gt 0) { Start-Sleep -Milliseconds 100 }
	Remove-Item -LiteralPath $profileDir -Recurse -Force -ErrorAction SilentlyContinue
}
if (-not $gone -or (Test-Path -LiteralPath $profileDir)) { exit 1 }
exit 0
`;

function stopThrough(
	guard: { stdin: Bun.FileSink; exited: Promise<number> },
	profileDir: string,
): () => Promise<void> {
	return async () => {
		await guard.stdin.end();
		const code = await guard.exited;
		if (code !== 0)
			throw new Error(
				`browser cleanup failed (guard exit ${code}); check for a leftover ${profileDir}`,
			);
	};
}

function spawnOnWindows(command: string[], profileDir: string, env: NodeJS.ProcessEnv): VerifyBrowser {
	const system = win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
	const guard = Bun.spawn(
		[
			win32.join(system, "cmd.exe"),
			"/d",
			"/c",
			win32.join(system, "WindowsPowerShell", "v1.0", "powershell.exe"),
			"-NoProfile",
			"-NonInteractive",
			"-InputFormat",
			"None",
			"-Command",
			"Invoke-Expression",
			"$env:DG_BROWSER_GUARD",
			`#${win32.basename(profileDir)}`,
		],
		{
			env: {
				...env,
				PSModulePath: undefined,
				DG_BROWSER_GUARD: WINDOWS_GUARD_SCRIPT,
				DG_BROWSER_COMMAND: command.map(quoteWindowsArg).join(" "),
				DG_BROWSER_PROFILE: profileDir,
			},
			stdin: "pipe",
			stdout: "ignore",
			stderr: "pipe",
			windowsHide: true,
		},
	);
	return { stderr: guard.stderr, stop: stopThrough(guard, profileDir) };
}

/** Create the profile and start a browser; neither outlives this process, whatever ends it. */
export async function spawnVerifyBrowser(
	command: string[],
	profileDir: string,
	env: NodeJS.ProcessEnv = process.env,
): Promise<VerifyBrowser> {
	if (process.platform === "win32") return spawnOnWindows(command, profileDir, env);
	const guard = Bun.spawn(
		["/bin/sh", "-c", POSIX_GUARD_SCRIPT, "dg-browser-guard", profileDir],
		{ stdin: "pipe", stdout: "ignore", stderr: "ignore", detached: true },
	);
	const stop = stopThrough(guard, profileDir);
	try {
		mkdirSync(profileDir, { mode: 0o700 });
		const proc = Bun.spawn(
			["/bin/sh", "-c", LAUNCH_SCRIPT, "dg-browser-launch", ...command],
			{ stdin: "pipe", stdout: "ignore", stderr: "pipe", detached: true, env },
		);
		guard.stdin.write(`${proc.pid}\n`);
		await guard.stdin.flush();
		proc.stdin.write("go\n");
		await proc.stdin.end();
		void proc.exited.then(() => guard.stdin.end());
		return { stderr: proc.stderr, stop };
	} catch (err) {
		await stop();
		throw err;
	}
}
