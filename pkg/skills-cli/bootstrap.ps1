# Install the compiled dg program for Windows into %LOCALAPPDATA%\dg, then run `dg install`.
#
#   irm https://github.com/detailedghost/dg-ai/releases/latest/download/bootstrap.ps1 | iex
#
# Piped `irm | iex` cannot take switches. To pass one, run the script as a script block:
#
#   & ([scriptblock]::Create((irm https://github.com/detailedghost/dg-ai/releases/latest/download/bootstrap.ps1))) -ChatOnly
#
# -CliOnly     skip the extension.
# -AgentOnly   install for a non-Claude agent that only needs phone.
# -SkillsOnly  copy the skill files, then the dg program; no extension and no `dg install`.
#              Add -NoCli for an offline copy of the skill files that downloads no release, and
#              -Dest <dir> to choose where they go.
# -ChatOnly     download only the chat skills for Claude chat: the checksum-verified
#              dg-chat-skills-<x.y.z>.zip unpacked into .\dg-chat-skills (or -Dest <dir>), one upload-ready
#              ZIP per skill. No dg program, no extension, and nothing it unpacks is run.
# -Codex       also copy the skills into $CODEX_HOME\skills.
# -Version <x.y.z>  install that release instead of the newest. A leading v is accepted.
#
# Older scripts may still set DG_CLI_ONLY, DG_AGENT_ONLY, DG_SKILLS_ONLY, DG_SKILLS_NO_CLI, DG_SKILLS_DEST,
# DG_INSTALL_CODEX or DG_VERSION; those keep working, and a switch always wins.
#
# Layout: bin\<release>\dg.exe and a bin\current junction in the data dir, and bin\dg.exe as a hard link to
# the release's dg.exe. The release's dg-windows-x64.exe.gz is unpacked with GZipStream (the raw
# dg-windows-x64.exe is the fallback), and the unpacked dg-windows-x64.exe is verified against SHA256SUMS and must report
# the release version before any link changes. Old dg-skills, dg-agent and dg-daemon launchers and dg.cmd are
# removed. A 6.3 runtime\ and lib\ are left in place. Re-running upgrades in place.
# The native front door is on by default: bin\<release>\dg.exe is the verified dg-front-win-<arch>.exe, the program
# above sits beside it as dg-core.exe, and bin\dg-core.exe is a hard link next to bin\dg.exe. DG_FRONT=0 or
# front.enabled = false in config.toml keeps the program at dg.exe alone. A front door that is missing, fails its
# checksum or does not run keeps the program at dg.exe.
param(
	[string]$Version,
	[switch]$CliOnly,
	[switch]$AgentOnly,
	[switch]$SkillsOnly,
	[switch]$NoCli,
	[switch]$ChatOnly,
	[switch]$Codex,
	[switch]$NoAutostart,
	[string]$Dest
)
$ErrorActionPreference = "Stop"

$wantCliOnly = $CliOnly.IsPresent -or $env:DG_CLI_ONLY -eq "1"
$wantAgentOnly = $AgentOnly.IsPresent -or $env:DG_AGENT_ONLY -eq "1"
$wantSkillsOnly = $SkillsOnly.IsPresent -or $env:DG_SKILLS_ONLY -eq "1"
$wantNoCli = $NoCli.IsPresent -or $env:DG_SKILLS_NO_CLI -eq "1"
$wantCodex = $Codex.IsPresent -or $env:DG_INSTALL_CODEX -eq "1"
$wantChatOnly = $ChatOnly.IsPresent

# Copy skill directories as data, matching @dg/common filesToInstall.
# A skill is an immediate child directory that contains SKILL.md.
# Symlinks are refused. Files are copied and never invoked.
function Copy-DgSkillTree {
	param($Source, $Destination)
	if (-not (Test-Path -LiteralPath $Source)) {
		throw "dg: no skills directory at $Source"
	}
	$links = Get-ChildItem -LiteralPath $Source -Recurse -Force | Where-Object {
		$_.Attributes -band [IO.FileAttributes]::ReparsePoint
	}
	if ($links) { throw "dg: refusing to copy a symlink from $Source" }
	New-Item -ItemType Directory -Force -Path $Destination | Out-Null
	$retiredHashes = @{
		"browser" = @("b969dfcd494d1232535baa69aaea096c45bdd4d7b05d08ba1934848f1725d03d", "d6a0bc0f0be59c15d66071106e9a3f80de76411a859376e70e9c45cecda431bc", "8dbdb20953aadcf2a0f9f6579ed228a7e884b2dd0ac044040ae08fbe606d1eb5", "cd5c05e9e74ceb784c358df6d94dc6d859fd5629abc0c440cdcad3914d3b7ee3", "dcfa9b73b33518527707f4d4cbf1dd6102b02656fb04f933cf4d7d134d6a15ee", "8000b280e0f6b100fed10da775e095ee64233a775753dfcd52af5a514e289384", "c4b44d927c2d44d8db1edb866a6c05cf93d35d9051e540b2cc1a1b6c2ddd7276", "e49882446a5b2fbb5dede1aa196d870377b0621eead0d3c00d8eefe89459bf84", "dda25c04098fc1b8d47287314bb9275f7e7c2d98c841c242ab25ac97d41323cc", "be8b6a3feb55e35abf4f827f36d2552ed977cee9a8cb2d44ba8e348c5c15079c", "ac752084481c4f2243a9957ef886185a758fc531aa7bfed47d3885c0f72ea712", "d4603c4b80e8c79c29abfe4705a6b8ddea19371db81b218f9feea451571c9829", "b0850898d8586b779f016d2cb1d07b79e9fee829e76aa199cba0c2070fa7e85f", "6cbaad37b810c89fb7c67f0a3eb251909ab0dceea67b3539d3d29992cc5f27c1", "2d984bc20bec7a2942d5c5a945447b1ab0bd8fac0db57414748c19054c3c8225", "68fe24a50f58c4519ab5531ca8958c9e1b260e7ab5a46c30e2844bd8a3d8fd3f", "cd7757c1c3d0d37f55937894924a373856ac298e4e967902b6b31f72c047ab49", "a8778e69801e97add7ab360f3bf2de713eaa198d120a13b573b83af866f5159e", "cae1f4cb6dc1542ac09648e92739ba3e85358cd4150ddcea9c02f37d09abf974", "5cc7d86cde958b20f160c5e7464f82b0a950dbdf6536bdfba486cae2208828d7", "3adf53ef20e804bc1c1097ac5ef2f477b206cccef07918b04026c6a7794a621d", "1a96b704aefa69f44264be622c937a0edabbe2929c25452ef724e5adaa170bd8", "0ead03f59800b9f61eda85ebe24c7ae24b9231d149d19f8ae4288e40e9cc3f36", "1661d1c79902c420156a040fc654a2a161c2a039f221fc394b071a5470747355", "8a6902729d3602d5dfef9f45b43b7cd90a4f3532cc169a7746629a92c66dac6f", "3397015189d9466b3709112e71d54644603da9ada241e96f5778ef42c5e22410", "ff38fc419e07fc60efbd24fdeca191c446a10de28de8fd2280bc00d04638f039", "b8f43b137d532362d02e66bd3ec994d7df0117dccac753e473f51d07f6912c23", "2a6a9bf6962b558cf0c418206ba8e942dc1cfa5e69e60d3ef30949238067c903", "4c76b530c8262cf18f34339b77b5abbd3ff5b9adcb7eba4e74944ca06e189689", "926fa3ec0b9a4df41092b7412fce783dd8d9b7b8adce16d40666c19dd466da4d", "d83397cd3e6d119e88b3d7076b1c70dae61dc2303d28f2c54551ef1018b1c189", "dbe38cc5affd5a9646aed5ec3b6cf7996a3a86b39d93f4509c8606873c1839cb", "2b4f458a849518d038d393ce4a95bfe110acad175ad49e4979b65b4369260278", "1f93ee9b3e672eeb85fb63076403db8dc818e010bfe40f0d12841237c2ce6886", "abba20a6b591f8e2782ba7bfc21cd89bac12509eb9ba662a2ead3df273bb5e3f", "87299ac43a0a7e83ccaff96f4a13a6d84771b9a69b058c239ba78230ade54847", "aecd7a52ae736542406fc2923bb1a7285e2f802aba89d3da4a484ba8ddc8128a")
		"teach" = @("b32cdde3ab7f7239d157dd2225c984e48c02aa981cb962b42cdda5cdd1c4dc68", "bb06ec5c6763216f76a7af5fbbea839476008747740ded023d285a5afddbd3c9", "f5c44555744159f345cfdd1ab1eede4977f06cf31b911edffc48e35747b313a9", "d173128190d9450759d3ca5a261987448e176665fabb9cd7a0ffba4d4f006020")
		"channel-review" = @("7b485c917cb0ea11a89f7094230ef7a8b994e5a7f828a730f873dddf2d7f78bf", "6b245aeacc3baf4da214fe218354d62f6332ce5f634d92c40b975bfe3a5d6f62", "acb3d8953b4e96795b03d44a156961c6d2824b10bae4b70c421f266f7118fe26", "78ab89baddb467b84a916c62d3bb92fb015dba895fe0d8e77ce8354abbbc4023", "c750347942ad7ea1fc379a91fba5ee4c21685c7175217ad2d772874755ac892d", "d91fcd86bd850a4565b8a255ad59d38f70700f99c6d6445d0879db3bd0a1d70c", "10d038d8f34f1ff6e96b3b1cce0860d6c98a9aab9fd735e0e6ac18baf8110494", "07afcb0dee1fd889e08baf6873cb2bc0dd70703b59381e672875f4175a033e99", "e16939181f85a347fd336e634f1299b6fff656edd6b48d663e3910aa5f86f498", "8e25cd2de02f83a2c2b090152e9094a66771d77f44128a238770e3432ac87f9c", "d468349b27183f60be6a644abf1aae40530debc6793462a074d335a629026bb2", "cb8f31aec020130817b0c139b55ae3f2d29adbdc8c338d45a1cd0201002fb765", "9011768b1c46042d7a823d0e13b5e401f37c4b453bdd66cf34f3fa54aed165d6", "d96f665bd908b76a5d1eb0406f26c522e536135c94b9c95e5b0f4d6c34beab0b", "cb2211bf7a5037e39efee9a758bab44d86a9900964f3edffd3f15bf27b193f12", "7a3b86b56cd264259eaf337879b80aa3162687af0af752b50032625a1a91c48d", "858ed9659d064dd1d2a1c3439ab5437c1937512bd8d231ecd8015662790ce780", "88e800b316a406760861f94cff43afd9ebfec2445ca54766a22ec2867d1782ca", "7db7be71f7e70e268a73a706018573b0e53ea0a5936c19eccd89254d2659b044", "567f078cf2f843266a3b820abd3580079acf5a56818a1cfb26f5c65ae784f6e1", "a1f922857d9f5b85cf46d6db449922b0f2c2fee51b3d09ed96fb8bb9f2b3b66f", "897625648a0efaef34d419b36c77f94c9ae91374762be449ce1d48bd3b7282e6", "3763b37452965ac607f7c659cf6ec72d04e7561556e47b7044f097e80ff6cc1a", "f41b786d65ade0504731f8e2fd4a00a306e73ae6e299b6a9b9e4bc8af3f1252a", "3dab5eaae0dd6b020932b0be04d9b8939d1f8a02f769caa22a40281833454aa1", "7070ba50514a29fec3ebc5dccad98a3b07052661ba66dbf7989835b65b0b2422", "7ccbea78fcc77babbbd71772ff175fe20b3687f9c787db754e03079962167f72", "914f066a1cf64ac44d474c23d5eafe5d0aac4fa22d14cf640a2546a543381bbc", "04ea9d6c7f3ee28916b93a8c059f1e23b97ccf36f5a53cb82aef76d22cd76a15", "1950365fd2ac8c8a83f292ab71478995fefc771c979b24095702c034101a39fe", "9dacc404d611ee2266f1a0d44ea39bac7417db833f6f99a4e1426c70926b1cc5", "8ecf481714a8f76af0ad4929eb1dd2c163966232fe32e6ba43ace02b197f07dc", "46e7cda11330b7155aa012ce9a0d083daf3a80627f3bdf1430786d64e88d27b7", "82bbb8c03851fe8fb9eb041b25abff50dcd49ad76768f7269d837957445393ad", "84e7e5ca91d7781251e8d89fd794d7a3d85eaf572c9b17ed2acf68ab2b7310d2", "2c5d498b4bd2b9c0c4ac1e2523e7e638f57445824d21ed1c9ec732b74871a44a")
		"wait-what" = @("3ff07fa007759e417d95c4885ed333a84119cc0d621f7e3d805ca46b6ffb3dd6", "6f40fe8148898ee8cb306b8fec3f8f674ee346f5ef54bf9f2d2790e43e1e1f4a", "9b0cee4706ad7eb61490d3cb997b1dad7cfebd2dc974e4735b5a2fb65a1bcb3e", "f923f0a108954acb787d4b9d331bc44525ab70721df0e00e719284007a773bd0")
	}
	foreach ($retired in @("browser", "channel-review", "phone-friend", "teach", "wait-what")) {
		$retiredPath = Join-Path $Destination $retired
		if (-not (Test-Path -LiteralPath $retiredPath)) { continue }
		if ($retiredHashes.ContainsKey($retired)) {
			$retiredSkill = Join-Path $retiredPath "SKILL.md"
			if (-not (Test-Path -LiteralPath $retiredSkill -PathType Leaf)) { continue }
			try {
				$retiredHash = (Get-FileHash -LiteralPath $retiredSkill -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
			} catch {
				continue
			}
			if ($retiredHashes[$retired] -notcontains $retiredHash) { continue }
		}
		Remove-Item -LiteralPath $retiredPath -Recurse -Force
	}
	$manifest = @()
	$found = $false
	foreach ($skill in Get-ChildItem -LiteralPath $Source -Directory) {
		$manifestPath = Join-Path $skill.FullName "SKILL.md"
		if (-not (Test-Path -LiteralPath $manifestPath)) { continue }
		$found = $true
		$target = Join-Path $Destination $skill.Name
		if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }
		New-Item -ItemType Directory -Force -Path $target | Out-Null
		foreach ($file in Get-ChildItem -LiteralPath $skill.FullName -Recurse -File -Force) {
			$rel = $file.FullName.Substring($skill.FullName.Length).TrimStart('\', '/')
			if ($rel -match '(^|[\\/])\.\.([\\/]|$)') { throw "dg: refusing $rel" }
			$out = Join-Path $target $rel
			New-Item -ItemType Directory -Force -Path (Split-Path -Parent $out) | Out-Null
			Copy-Item -LiteralPath $file.FullName -Destination $out -Force
			$manifest += ($skill.Name + "/" + ($rel -replace '\\', '/'))
		}
	}
	if (-not $found) { throw "dg: $Source has no skill directories" }
	$manifest | Sort-Object | ForEach-Object { Write-Host $_ }
	Write-Host "Installed $($manifest.Count) skill files at $Destination."
	Write-Host "Skills-only install: no skill content was executed."
}

$repo = "detailedghost/dg-ai"
$headers = @{ "User-Agent" = "dg-ai" }
$script:rel = $null

$script:pinnedVersion = $null
$rawVersion = if ($Version) { $Version } elseif ($env:DG_VERSION) { $env:DG_VERSION } else { $null }
if ($rawVersion) {
	if ($rawVersion -like "v*") { $script:pinnedVersion = $rawVersion.Substring(1) }
	else { $script:pinnedVersion = $rawVersion }
}

function Resolve-DgRelease {
	if ($script:rel) { return $script:rel }
	$perPage = 100
	$pageCap = 10
	$scanned = 0
	$want = if ($script:pinnedVersion) { "v$($script:pinnedVersion)" } else { $null }
	$candidates = @()
	for ($page = 1; $page -le $pageCap; $page++) {
		$batch = @(Invoke-RestMethod -Headers $headers -Uri "https://api.github.com/repos/$repo/releases?per_page=$perPage&page=$page")
		$scanned += $batch.Count
		if ($want) {
			$script:rel = $batch | Where-Object { $_.tag_name -eq $want -and -not $_.draft } | Select-Object -First 1
			if ($script:rel) { break }
		} else {
			$candidates += @($batch | Where-Object { $_.tag_name -match '^v\d+\.\d+\.\d+$' -and -not $_.draft })
		}
		if ($batch.Count -lt $perPage) { break }
	}
	if (-not $want) {
		$script:rel = $candidates | Sort-Object { [version]$_.tag_name.Substring(1) } -Descending | Select-Object -First 1
	}
	if (-not $script:rel) {
		if ($want) { throw "dg: no release named $want found in the $scanned releases scanned" }
		throw "dg: no vX.Y.Z release found in the $scanned releases scanned"
	}
	return $script:rel
}

function Expand-DgSourceArchive {
	param([string]$Archive, [string]$Destination)
	Expand-Archive -Path $Archive -DestinationPath $Destination -Force
	$roots = @(Get-ChildItem -LiteralPath $Destination -Directory)
	if ($roots.Count -ne 1) { throw "dg: expected one directory in the source archive, found $($roots.Count)" }
	return $roots[0].FullName
}

function Get-DgSkillsSource {
	if ($env:DG_SKILLS_SOURCE) { return $env:DG_SKILLS_SOURCE }
	if ($PSScriptRoot) {
		$local = Join-Path $PSScriptRoot "..\..\plugins\dg\skills"
		if (Test-Path -LiteralPath (Join-Path $local "browser\SKILL.md")) {
			return (Resolve-Path -LiteralPath $local).Path
		}
	}
	$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("dg-ai-skills-" + [guid]::NewGuid())
	$script:skillsTmp = $tmp
	New-Item -ItemType Directory -Force -Path $tmp | Out-Null
	$archive = Join-Path $tmp "dg-ai.zip"
	$tag = (Resolve-DgRelease).tag_name
	Invoke-WebRequest -Headers $headers -Uri "https://github.com/$repo/archive/refs/tags/$tag.zip" -OutFile $archive
	$sourceRoot = Expand-DgSourceArchive -Archive $archive -Destination (Join-Path $tmp "source")
	return (Join-Path $sourceRoot "plugins\dg\skills")
}

if ($wantSkillsOnly -and $wantCliOnly) {
	throw "dg: pass only one of -SkillsOnly and -CliOnly"
}
if ($wantSkillsOnly -and $wantAgentOnly) {
	throw "dg: pass only one of -SkillsOnly and -AgentOnly"
}
if ($wantCliOnly -and $wantAgentOnly) {
	throw "dg: pass only one of -CliOnly and -AgentOnly"
}
if ($wantChatOnly) {
	foreach ($other in @(@($wantCliOnly, "-CliOnly"), @($wantSkillsOnly, "-SkillsOnly"), @($wantAgentOnly, "-AgentOnly"), @($wantCodex, "-Codex"), @($wantNoCli, "-NoCli"))) {
		if ($other[0]) { throw "dg: -ChatOnly installs nothing but the chat skills; drop $($other[1])" }
	}
}

if ($env:DG_HOME) {
	$dgRoot = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($env:DG_HOME)
	$dgHome = Join-Path $dgRoot "data"
	$binDir = Join-Path $dgRoot "bin"
} else {
	$localAppData = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $env:USERPROFILE "AppData\Local" }
	$dgHome = Join-Path $localAppData "dg"
	$binDir = Join-Path $dgHome "bin"
}

if ($wantSkillsOnly) {
	$skillsDest = if ($Dest) { $Dest } elseif ($env:DG_SKILLS_DEST) { $env:DG_SKILLS_DEST } else { Join-Path $dgHome "skills" }
	try {
		Copy-DgSkillTree -Source (Get-DgSkillsSource) -Destination $skillsDest
	} finally {
		if ($script:skillsTmp) { Remove-Item -Recurse -Force $script:skillsTmp -ErrorAction SilentlyContinue }
	}
	if ($wantNoCli) {
		Write-Host "Skipped the dg CLI (-NoCli): offline copy only."
		exit 0
	}
}

function Get-DgSha256([string]$Path) {
	return (Get-FileHash -Algorithm SHA256 -Path $Path).Hash.ToLowerInvariant()
}

function Assert-DgSha256 {
	param([string]$Path, [string]$Name, [string]$Expected)
	if (-not $Expected) { throw "dg: no checksum for $Name" }
	if ((Get-DgSha256 $Path) -ne $Expected.ToLowerInvariant()) {
		throw "dg: checksum mismatch for $Name"
	}
}

function Get-DgSumsEntry {
	param([string]$SumsPath, [string]$Name)
	foreach ($line in Get-Content $SumsPath) {
		if ($line -match '^([0-9A-Fa-f]{64})\s+\*?(.+)$' -and $Matches[2] -eq $Name) {
			return $Matches[1].ToLowerInvariant()
		}
	}
	return $null
}

function Save-DgAsset {
	param($Release, [string]$Name, [string]$Destination)
	$url = $Release.assets | Where-Object { $_.name -eq $Name } | Select-Object -ExpandProperty browser_download_url -First 1
	if (-not $url) { throw "dg: no $Name asset in $($Release.tag_name)" }
	Invoke-WebRequest -Headers $headers -Uri $url -OutFile $Destination
}

function Select-DgAsset {
	param($Release, [string]$Raw)
	if ($Release.assets | Where-Object { $_.name -eq "$Raw.gz" }) { return "$Raw.gz" }
	return $Raw
}

function Expand-DgGzip {
	param([string]$Path, [string]$Destination)
	$in = [System.IO.File]::OpenRead($Path)
	try {
		$gzip = New-Object System.IO.Compression.GZipStream($in, [System.IO.Compression.CompressionMode]::Decompress)
		try {
			$out = [System.IO.File]::Create($Destination)
			try { $gzip.CopyTo($out) } finally { $out.Dispose() }
		} finally { $gzip.Dispose() }
	} finally { $in.Dispose() }
}

function Set-DgJunction {
	param([string]$Link, [string]$Target)
	$staged = "$Link.$PID.tmp"
	if (Test-Path -LiteralPath $staged) { [System.IO.Directory]::Delete($staged) }
	New-Item -ItemType Junction -Path $staged -Target $Target | Out-Null
	if (Test-Path -LiteralPath $Link) { [System.IO.Directory]::Delete($Link) }
	Rename-Item -LiteralPath $staged -NewName (Split-Path -Leaf $Link)
}

function Write-DgFrontNote([string]$Reason) {
	Write-Host "dg: the front door was not installed ($Reason); dg runs the Bun program only"
}

function Get-DgConfigFile {
	if ($env:DG_HOME) { return Join-Path $dgRoot "config\config.toml" }
	$appData = if ($env:APPDATA) { $env:APPDATA } else { Join-Path $env:USERPROFILE "AppData\Roaming" }
	return Join-Path $appData "dg\config.toml"
}

function Test-DgConfigFrontOff {
	$file = Get-DgConfigFile
	if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { return $false }
	$inTable = $false
	$inFront = $false
	foreach ($raw in Get-Content -LiteralPath $file) {
		$line = (($raw -replace '\s*#.*$', '') -replace '\s', '')
		if ($line -match '^\[') { $inTable = $true; $inFront = ($line -eq '[front]'); continue }
		if ($inFront -and $line -eq 'enabled=false') { return $true }
		if (-not $inTable -and $line -eq 'front.enabled=false') { return $true }
	}
	return $false
}

function Test-DgFrontWanted {
	$fromEnv = "$env:DG_FRONT".Trim().ToLowerInvariant()
	if (@("0", "false", "no", "off") -contains $fromEnv) { return $false }
	if (@("1", "true", "yes", "on") -contains $fromEnv) { return $true }
	return -not (Test-DgConfigFrontOff)
}

function Test-DgFrontVersion {
	param([string]$Path, [string]$Expected)
	$info = New-Object System.Diagnostics.ProcessStartInfo
	$info.FileName = $Path
	$info.Arguments = "--version"
	$info.UseShellExecute = $false
	$info.RedirectStandardOutput = $true
	$info.RedirectStandardError = $true
	$info.CreateNoWindow = $true
	try { $process = [System.Diagnostics.Process]::Start($info) } catch { return $false }
	try {
		$limit = if ($env:DG_FRONT_TIMEOUT) { [int]$env:DG_FRONT_TIMEOUT * 1000 } else { 10000 }
		if (-not $process.WaitForExit($limit)) {
			try { $process.Kill() } catch {}
			return $false
		}
		if ($process.ExitCode -ne 0) { return $false }
		$first = ($process.StandardOutput.ReadToEnd().Trim() -split '\s+')[0]
		return $first -eq $Expected
	} finally { $process.Dispose() }
}

function Install-DgFrontDoor {
	param($Release, [string]$Work, [string]$SumsPath, [string]$Stage, [string]$Name, [string]$Version)
	$expected = Get-DgSumsEntry $SumsPath $Name
	if (-not $expected) { Write-DgFrontNote "v$Version has no $Name"; return }
	$fetch = Select-DgAsset $Release $Name
	Write-Host "Downloading $fetch..."
	$frontDownloaded = Join-Path $Work $Name
	try {
		if ($fetch -eq $Name) {
			Save-DgAsset $Release $fetch $frontDownloaded
		} else {
			$packed = Join-Path $Work $fetch
			Save-DgAsset $Release $fetch $packed
			Expand-DgGzip $packed $frontDownloaded
		}
	} catch { Write-DgFrontNote "could not download $fetch"; return }
	try { Assert-DgSha256 $frontDownloaded $Name $expected } catch { Write-DgFrontNote ($_.Exception.Message -replace '^dg: ', ''); return }
	$dg = Join-Path $Stage "dg.exe"
	$core = Join-Path $Stage "dg-core.exe"
	Move-Item -LiteralPath $dg -Destination $core
	try {
		Copy-Item -LiteralPath $frontDownloaded -Destination $dg
		if (-not (Test-DgFrontVersion $dg $Version)) { throw "did not run and report $Version" }
		$script:frontInstalled = $true
	} catch {
		Move-Item -LiteralPath $core -Destination $dg -Force
		Write-DgFrontNote "$Name $($_.Exception.Message)"
	}
}

function Write-DgSqliteNote([string]$Reason) {
	Write-Host "dg: the SQLite library was not installed ($Reason); the phone listener runs on Bun"
}

function Install-DgSqliteLibrary {
	param($Release, [string]$Work, [string]$SumsPath, [string]$Stage, [string]$Name, [string]$Version)
	$expected = Get-DgSumsEntry $SumsPath $Name
	if (-not $expected) { Write-DgSqliteNote "v$Version has no $Name"; return }
	Write-Host "Downloading $Name..."
	$downloaded = Join-Path $Work $Name
	try { Save-DgAsset $Release $Name $downloaded } catch { Write-DgSqliteNote "could not download $Name"; return }
	try { Assert-DgSha256 $downloaded $Name $expected } catch { Write-DgSqliteNote ($_.Exception.Message -replace '^dg: ', ''); return }
	$target = Join-Path $Stage "e_sqlite3.dll"
	try { Copy-Item -LiteralPath $downloaded -Destination $target } catch {
		Remove-Item -LiteralPath $target -Force -ErrorAction SilentlyContinue
		Write-DgSqliteNote "could not place $Name"
	}
}

function Set-DgSqliteLink {
	param([string]$BinDir, [string]$DgHome, [string]$VersionDir)
	$dest = Join-Path $BinDir "e_sqlite3.dll"
	$source = Join-Path $VersionDir "e_sqlite3.dll"
	Get-ChildItem -LiteralPath $BinDir -Filter ".e_sqlite3.dll.*.old" -Force -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
	$wanted = Test-Path -LiteralPath $source -PathType Leaf
	$aside = $null
	if (Test-Path -LiteralPath $dest) {
		$linkedHash = Get-DgSha256 $dest
		$ours = $false
		foreach ($known in Get-ChildItem -LiteralPath (Join-Path $DgHome "bin") -Directory -Force -ErrorAction SilentlyContinue) {
			$known_dll = Join-Path $known.FullName "e_sqlite3.dll"
			if ($known.Name -match '^\d+\.\d+\.\d+$' -and (Test-Path -LiteralPath $known_dll -PathType Leaf) -and (Get-DgSha256 $known_dll) -eq $linkedHash) { $ours = $true; break }
		}
		if (-not $ours) {
			if ($wanted) { Write-Host "dg: kept $dest; it is not a dg file. Remove it or rename it, then run the bootstrap again" }
			return
		}
		$aside = Join-Path $BinDir (".e_sqlite3.dll." + [guid]::NewGuid().ToString("N").Substring(0, 8) + ".old")
		Rename-Item -LiteralPath $dest -NewName (Split-Path -Leaf $aside)
	}
	if (-not $wanted) {
		if ($aside) { Remove-Item -LiteralPath $aside -Force -ErrorAction SilentlyContinue }
		return
	}
	try {
		New-Item -Path $dest -ItemType HardLink -Target $source | Out-Null
	} catch {
		if ($aside) { Rename-Item -LiteralPath $aside -NewName "e_sqlite3.dll" }
		throw
	}
	if ($aside) { Remove-Item -LiteralPath $aside -Force -ErrorAction SilentlyContinue }
}

function Test-DgAvx2 {
	Add-Type -Namespace Dg -Name Cpu -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool IsProcessorFeaturePresent(uint feature);'
	return [Dg.Cpu]::IsProcessorFeaturePresent(40)
}

# The chat skills are data for a chat upload: ZIPs and a Markdown guide. They are verified,
# unpacked into one folder, and never opened or run.
if ($wantChatOnly) {
	$chatDest = if ($Dest) { $Dest } else { Join-Path (Get-Location).Path "dg-chat-skills" }
	$rel = Resolve-DgRelease
	$tag = $rel.tag_name
	$asset = "dg-chat-skills-$($tag.Substring(1)).zip"
	$work = Join-Path ([System.IO.Path]::GetTempPath()) ("dg-chat-skills-" + [guid]::NewGuid())
	New-Item -ItemType Directory -Force -Path $work | Out-Null
	try {
		$sumsPath = Join-Path $work "SHA256SUMS"
		Save-DgAsset $rel "SHA256SUMS" $sumsPath
		$expected = Get-DgSumsEntry $sumsPath $asset
		if (-not $expected) { throw "dg: SHA256SUMS in $tag has no entry for $asset" }
		Write-Host "Downloading $asset..."
		$zipPath = Join-Path $work $asset
		Save-DgAsset $rel $asset $zipPath
		Assert-DgSha256 $zipPath $asset $expected
		Add-Type -AssemblyName System.IO.Compression.FileSystem
		$archive = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
		try { $entries = @($archive.Entries | ForEach-Object { $_.FullName }) } finally { $archive.Dispose() }
		if ($entries.Count -eq 0) { throw "dg: $asset is empty" }
		foreach ($entry in $entries) {
			if ($entry -ne "UPLOAD.md" -and $entry -notmatch '^dg-[a-z0-9-]+\.zip$') { throw "dg: refusing $entry in $asset" }
		}
		New-Item -ItemType Directory -Force -Path $chatDest | Out-Null
		Expand-Archive -Path $zipPath -DestinationPath $chatDest -Force
		Write-Host "Chat skills $($tag.Substring(1)) are in ${chatDest}:"
		$entries | Where-Object { $_ -like "dg-*.zip" } | ForEach-Object { Write-Host "  $_" }
		Write-Host "Upload each ZIP as a skill in Claude: Customize, then Skills, then Upload a skill."
		Write-Host "Turn on code execution in Settings, under Capabilities. A Team or Enterprise owner can add them for everyone."
		Write-Host "Chat-only install: nothing else was installed and nothing was run."
	} finally {
		Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
	}
	exit 0
}

$arch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "x64" }
$platform = "windows-$arch"
if ($platform -eq "windows-x64" -and -not (Test-DgAvx2)) { $platform = "windows-x64-baseline" }
$asset = "dg-$platform.exe"
$frontAsset = "dg-front-win-$arch.exe"
$sqliteAsset = "dg-sqlite-win-$arch.dll"

function Test-DgLauncher {
	param([string]$Path)
	$item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
	if (-not $item) { return $true }
	if ($item.LinkType) {
		if (-not (Test-Path -LiteralPath $Path)) { return $true }
		foreach ($target in @($item.Target)) {
			if ($target -and ([string]$target).StartsWith($dgHome, [System.StringComparison]::OrdinalIgnoreCase)) { return $true }
		}
		return $false
	}
	if ($item.PSIsContainer) { return $false }
	try {
		$stream = [System.IO.File]::Open($item.FullName, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
		try {
			$buffer = New-Object byte[] 4096
			$count = $stream.Read($buffer, 0, 4096)
		} finally { $stream.Dispose() }
		if ($count -eq 0) { return $false }
		$head = [byte[]]($buffer[0..($count - 1)])
		if ($head -contains 0) { return $false }
		return [System.Text.Encoding]::UTF8.GetString($head).Contains('lib\current\dg.js')
	} catch { return $false }
}

function Remove-DgFile {
	param([string]$Path)
	try { Remove-Item -LiteralPath $Path -Force } catch { Move-Item -LiteralPath $Path -Destination "$Path.$([guid]::NewGuid().ToString('N').Substring(0, 8)).old" }
}

$rel = Resolve-DgRelease
$tag = $rel.tag_name
$releaseVersion = $tag.Substring(1)
$work = Join-Path ([System.IO.Path]::GetTempPath()) ("dg-bootstrap-" + [guid]::NewGuid())
New-Item -ItemType Directory -Force -Path $work | Out-Null
$exitCode = 0
$stage = $null
$versionDir = Join-Path $dgHome "bin\$releaseVersion"
$program = Join-Path $versionDir "dg.exe"

try {
	if (-not (Test-Path -LiteralPath $program)) {
		$sumsPath = Join-Path $work "SHA256SUMS"
		Save-DgAsset $rel "SHA256SUMS" $sumsPath
		$expected = Get-DgSumsEntry $sumsPath $asset
		if (-not $expected) { throw "dg: SHA256SUMS in $tag has no entry for $asset" }
		$fetch = Select-DgAsset $rel $asset
		Write-Host "Downloading $fetch..."
		$downloaded = Join-Path $work $asset
		if ($fetch -eq $asset) {
			Save-DgAsset $rel $fetch $downloaded
		} else {
			$packed = Join-Path $work $fetch
			Save-DgAsset $rel $fetch $packed
			try { Expand-DgGzip $packed $downloaded } catch { throw "dg: could not unpack $fetch" }
		}
		Assert-DgSha256 $downloaded $asset $expected

		New-Item -ItemType Directory -Force -Path (Join-Path $dgHome "bin"), $binDir | Out-Null
		$stage = Join-Path $dgHome (Join-Path "bin" (".stage." + [guid]::NewGuid().ToString("N").Substring(0, 8)))
		New-Item -ItemType Directory -Force -Path $stage | Out-Null
		$staged = Join-Path $stage "dg.exe"
		Copy-Item -LiteralPath $downloaded -Destination $staged
		$reported = & $staged --version 2>$null | Select-Object -First 1
		if ($LASTEXITCODE -ne 0) { throw "dg: the downloaded $asset did not run" }
		$first = ("$reported".Trim() -split '\s+')[0]
		if ($first -ne $releaseVersion) { throw "dg: $asset reports '$first', expected $releaseVersion" }
		$script:frontInstalled = $false
		if (Test-DgFrontWanted) { Install-DgFrontDoor $rel $work $sumsPath $stage $frontAsset $releaseVersion }
		if ($script:frontInstalled) { Install-DgSqliteLibrary $rel $work $sumsPath $stage $sqliteAsset $releaseVersion }
		if (Test-Path -LiteralPath $versionDir) { Remove-Item -Recurse -Force $versionDir }
		Move-Item -LiteralPath $stage -Destination $versionDir
		$stage = $null
	} elseif ((Test-Path -LiteralPath (Join-Path $versionDir "dg-core.exe")) -and -not (Test-Path -LiteralPath (Join-Path $versionDir "e_sqlite3.dll")) -and (Test-DgFrontWanted)) {
		try {
			$sumsPath = Join-Path $work "SHA256SUMS"
			Save-DgAsset $rel "SHA256SUMS" $sumsPath
			if (Get-DgSumsEntry $sumsPath $sqliteAsset) { Install-DgSqliteLibrary $rel $work $sumsPath $versionDir $sqliteAsset $releaseVersion }
		} catch { Write-DgSqliteNote "could not look for $sqliteAsset" }
	}
	New-Item -ItemType Directory -Force -Path $binDir | Out-Null

	Set-DgJunction (Join-Path $dgHome "bin\current") $versionDir

	$dgExe = Join-Path $binDir "dg.exe"
	Get-ChildItem -LiteralPath $binDir -Filter ".dg.exe.*.old" -Force -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
	$dgRun = $dgExe
	$owned = $true
	if (Test-Path -LiteralPath $dgExe) {
		$have = Get-DgSha256 $dgExe
		$owned = $false
		foreach ($known in Get-ChildItem -LiteralPath (Join-Path $dgHome "bin") -Directory -Force -ErrorAction SilentlyContinue) {
			$candidate = Join-Path $known.FullName "dg.exe"
			if ($known.Name -match '^\d+\.\d+\.\d+$' -and (Test-Path -LiteralPath $candidate -PathType Leaf) -and (Get-DgSha256 $candidate) -eq $have) { $owned = $true; break }
		}
	}
	if (-not $owned) {
		Write-Host "dg: kept $dgExe; it is not a dg launcher. Remove it or rename it, then run the bootstrap again"
		$dgRun = Join-Path $dgHome "bin\current\dg.exe"
	} else {
		$aside = $null
		if (Test-Path -LiteralPath $dgExe) {
			$aside = Join-Path $binDir (".dg.exe." + [guid]::NewGuid().ToString("N").Substring(0, 8) + ".old")
			Rename-Item -LiteralPath $dgExe -NewName (Split-Path -Leaf $aside)
		}
		try {
			New-Item -ItemType HardLink -Path $dgExe -Target $program | Out-Null
		} catch {
			if ($aside) { Rename-Item -LiteralPath $aside -NewName "dg.exe" }
			throw
		}
		if ($aside) { Remove-Item -LiteralPath $aside -Force -ErrorAction SilentlyContinue }
	}

	Get-ChildItem -LiteralPath $binDir -Filter ".dg-core.exe.*.old" -Force -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
	if ($owned) {
		$coreExe = Join-Path $binDir "dg-core.exe"
		$coreProgram = Join-Path $versionDir "dg-core.exe"
		$coreOwned = $true
		if (Test-Path -LiteralPath $coreExe) {
			$coreHave = Get-DgSha256 $coreExe
			$coreOwned = $false
			foreach ($known in Get-ChildItem -LiteralPath (Join-Path $dgHome "bin") -Directory -Force -ErrorAction SilentlyContinue) {
				$coreCandidate = Join-Path $known.FullName "dg-core.exe"
				if ($known.Name -match '^\d+\.\d+\.\d+$' -and (Test-Path -LiteralPath $coreCandidate -PathType Leaf) -and (Get-DgSha256 $coreCandidate) -eq $coreHave) { $coreOwned = $true; break }
			}
		}
		if (-not $coreOwned) {
			if (Test-Path -LiteralPath $coreProgram) { Write-Host "dg: kept $coreExe; it is not a dg launcher. Remove it or rename it, then run the bootstrap again" }
		} elseif (Test-Path -LiteralPath $coreProgram) {
			$coreAside = $null
			if (Test-Path -LiteralPath $coreExe) {
				$coreAside = Join-Path $binDir (".dg-core.exe." + [guid]::NewGuid().ToString("N").Substring(0, 8) + ".old")
				Rename-Item -LiteralPath $coreExe -NewName (Split-Path -Leaf $coreAside)
			}
			try {
				New-Item -ItemType HardLink -Path $coreExe -Target $coreProgram | Out-Null
			} catch {
				if ($coreAside) { Rename-Item -LiteralPath $coreAside -NewName "dg-core.exe" }
				throw
			}
			if ($coreAside) { Remove-Item -LiteralPath $coreAside -Force -ErrorAction SilentlyContinue }
		} elseif (Test-Path -LiteralPath $coreExe) {
			try { Remove-Item -LiteralPath $coreExe -Force } catch { Rename-Item -LiteralPath $coreExe -NewName (".dg-core.exe." + [guid]::NewGuid().ToString("N").Substring(0, 8) + ".old") }
		}
	}

	if ($owned) {
		try { Set-DgSqliteLink $binDir $dgHome $versionDir } catch { Write-DgSqliteNote "could not link e_sqlite3.dll beside dg.exe: $($_.Exception.Message)" }
	}

	$oldDgCmd = Join-Path $binDir "dg.cmd"
	if ((Test-Path -LiteralPath $oldDgCmd) -and (Test-DgLauncher $oldDgCmd)) { Remove-DgFile $oldDgCmd }

	foreach ($old in @("dg-skills", "dg-agent", "dg-daemon")) {
		foreach ($ext in @(".cmd", ".exe")) {
			$path = Join-Path $binDir "$old$ext"
			if (-not (Test-Path -LiteralPath $path) -and -not (Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue)) { continue }
			if (Test-DgLauncher $path) { Remove-DgFile $path }
			else { Write-Host "dg: kept $path; it is not a dg launcher and dg no longer uses it" }
		}
		Remove-Item -LiteralPath (Join-Path $binDir ".$old.version") -Force -ErrorAction SilentlyContinue
	}
	Write-Host "dg $releaseVersion installed at $versionDir"

	$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
	$pathParts = @($userPath -split ";" | Where-Object { $_ })
	if ($pathParts -notcontains $binDir) {
		$newPath = (@($pathParts) + $binDir) -join ";"
		[Environment]::SetEnvironmentVariable("Path", $newPath, "User")
		Write-Host "added $binDir to the user PATH; open a new shell"
	}

	if ($wantSkillsOnly) { exit 0 }

	$installArgs = @("install")
	if ($wantCliOnly) { $installArgs += "--cli-only" }
	elseif ($wantAgentOnly) { $installArgs += "--agent-only" }
	else { Write-Host "Setting up the dg-ai-extension..." }
	if ($script:pinnedVersion) { $installArgs += @("--version", $script:pinnedVersion) }
	if ($NoAutostart.IsPresent) { $installArgs += "--no-autostart" }

	$env:DG_SKILLS_BOOTSTRAP = "1"
	& $dgRun @installArgs
	$exitCode = $LASTEXITCODE
} finally {
	if ($stage) { Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue }
	Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
if ($exitCode -ne 0) { exit $exitCode }

if ($wantCodex) {
	$codexRoot = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE ".codex" }
	$tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("dg-ai-" + [guid]::NewGuid())
	$archive = Join-Path $tmpDir "dg-ai.zip"
	New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
	try {
		Invoke-WebRequest -Headers $headers -Uri "https://github.com/$repo/archive/refs/tags/$tag.zip" -OutFile $archive
		$sourceRoot = Expand-DgSourceArchive -Archive $archive -Destination (Join-Path $tmpDir "source")
		$skillsDir = Join-Path $codexRoot "skills"
		New-Item -ItemType Directory -Force -Path $skillsDir | Out-Null
		foreach ($skill in Get-ChildItem -Directory (Join-Path $sourceRoot "plugins\dg\skills")) {
			if (($wantCliOnly -or $wantAgentOnly) -and (Select-String -Path (Join-Path $skill.FullName "SKILL.md") -Pattern "^requires:.*extension" -Quiet)) { continue }
			Copy-Item -Recurse -Force $skill.FullName $skillsDir
		}
	} finally {
		Remove-Item -Recurse -Force $tmpDir -ErrorAction SilentlyContinue
	}
	Write-Host "Codex skills installed in $skillsDir"
}
