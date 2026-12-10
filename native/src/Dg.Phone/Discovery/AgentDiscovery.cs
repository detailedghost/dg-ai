using Dg.Core.Paths;
using Dg.Phone.Receive;
using Dg.Phone.Store;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Discovery;

public sealed class AgentDiscovery(AgentDiscoveryOptions options) : IAgentDiscovery
{
    private const int FileCap = 200;
    private const long FileBytes = 65_536;
    private const long IndexBytes = 1_048_576;
    private const long SessionFileBytes = 1_048_576;
    private const int IndexLines = 500;
    private const int WalkDepth = 4;
    private const int TooManyOpenFiles = 24;
    private const int TooManyOpenFilesSystem = 23;
    private const long FreshTicks = 2 * TimeSpan.TicksPerSecond;

    private readonly Lock _gate = new();
    private int _reportedOpenError;
    private readonly FileCache<Found> _claude = new();
    private readonly FileCache<Found> _grok = new();
    private readonly FileCache<List<CodexRow>> _codex = new();
    private readonly FileCache<SessionFile> _sessions = new();

    private sealed record Candidate(
        string Runtime,
        string Name,
        bool Current,
        long? ActiveAt,
        string? Id,
        bool Fallback,
        int Order
    );

    private sealed record Found(string Name, bool Current, long? ActiveAt, string? Id);

    private sealed record CodexRow(
        string Name,
        bool Current,
        string? Id,
        long? ActiveAt,
        int Index
    );

    public IReadOnlyList<DiscoveredAgent> Discover()
    {
        lock (_gate)
        {
            try
            {
                List<Candidate> candidates = [];
                Claude(candidates);
                Codex(candidates);
                Grok(candidates);
                Dg(candidates);
                _claude.Commit();
                _grok.Commit();
                _codex.Commit();
                _sessions.Commit();
                return Assign(candidates, options.Time.GetUtcNow().ToUnixTimeSeconds());
            }
            finally
            {
                _claude.Discard();
                _grok.Discard();
                _codex.Discard();
                _sessions.Discard();
            }
        }
    }

    private T? Read<T, TState>(
        FileCache<T> cache,
        string path,
        long maxBytes,
        TState state,
        Func<string, TState, T?> parse
    )
        where T : class
    {
        try
        {
            var info = new FileInfo(path);
            if (!RegularFiles.Is(info) || info.Length > maxBytes)
                return null;
            var stamp = new FileStamp(info.LastWriteTimeUtc.Ticks, info.Length);
            if (cache.TryGet(path, stamp, out var hit))
                return hit;
            var read = ReadBounded(path, maxBytes, info.Length);
            if (read.Text is null)
                return read.Incomplete ? cache.Stale(path) : null;
            var value = parse(read.Text, state);
            if (read.Complete && !IsFresh(stamp))
                cache.Keep(path, stamp, value);
            return value;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or NotSupportedException)
        {
            return null;
        }
    }

    private bool IsFresh(FileStamp stamp) =>
        Math.Abs(options.Time.GetUtcNow().UtcTicks - stamp.Ticks) < FreshTicks;

    private string? Env(string name) =>
        options.Env.TryGetValue(name, out var value) ? value : null;

    private string? EnvTrimmed(string name) => JsText.TrimmedOrNull(Env(name));

    private string Root(string variable, string fallback) =>
        Env(variable) is { Length: > 0 } configured && Path.IsPathRooted(configured)
            ? configured
            : Path.Join(options.Home, fallback);

    private static void Add(
        List<Candidate> list,
        string runtime,
        string name,
        bool current,
        long? activeAt,
        string? id,
        bool fallback
    ) => list.Add(new Candidate(runtime, name, current, activeAt, id, fallback, list.Count));

    private void Claude(List<Candidate> output)
    {
        var root = Root("CLAUDE_CONFIG_DIR", ".claude");
        var sessionId = EnvTrimmed("CLAUDE_CODE_SESSION_ID") ?? EnvTrimmed("CLAUDE_SESSION_ID");
        foreach (var path in WalkJson(Path.Join(root, "sessions"), FileCap, 0))
        {
            var found = Read(_claude, path, FileBytes, (path, sessionId), static (text, state) => ParseClaude(text, state.path, state.sessionId));
            if (found is not null)
                Add(output, "claude", found.Name, found.Current, found.ActiveAt, found.Id, true);
        }
    }

    private static Found? ParseClaude(string text, string path, string? sessionId)
    {
        if (JsRecord.Parse(text) is not { } record)
            return null;
        try
        {
            var id = record.FirstString("id", "sessionId", "session_id") ?? sessionId;
            var name = SessionNames.Choose(
                new SessionNameInput(
                    "claude",
                    id,
                    [
                        record.FirstString("customTitle", "custom_title"),
                        record.FirstString("summary", "aiTitle", "ai_title"),
                    ],
                    record.Trimmed("name"),
                    record.FirstString("prompt", "firstPrompt", "first_prompt", "preview")
                )
            );
            return name is null
                ? null
                : new Found(
                    name,
                    record.AnyIdEquals(sessionId),
                    SessionNames.LatestTime(record.Activity(), Mtime(path)),
                    record.FirstString("id", "sessionId", "session_id")
                );
        }
        catch (InvalidOperationException)
        {
            return null;
        }
        finally
        {
            record.Dispose();
        }
    }

    private void Codex(List<Candidate> output)
    {
        var root = Root("CODEX_HOME", ".codex");
        var threadId = EnvTrimmed("CODEX_THREAD_ID");
        var rows = Read(
            _codex,
            Path.Join(root, "session_index.jsonl"),
            IndexBytes,
            threadId,
            static (text, thread) => ParseCodex(text, thread)
        );
        if (rows is null)
            return;
        foreach (var row in rows)
            Add(output, "codex", row.Name, row.Current, row.ActiveAt, row.Id, true);
    }

    private static List<CodexRow> ParseCodex(string text, string? threadId)
    {
        List<CodexRow> rows = [];
        foreach (var line in SessionNames.TailLines(text, IndexLines))
        {
            if (CodexFromLine(line, threadId, rows.Count) is { } row)
                rows.Add(row);
        }
        return CollapseCodex(rows);
    }

    private static CodexRow? CodexFromLine(string line, string? threadId, int index)
    {
        if (JsRecord.Parse(line) is not { } record)
            return null;
        try
        {
            var id = record.FirstString("id", "thread_id");
            var current = !string.IsNullOrEmpty(threadId) && id == threadId;
            var name = SessionNames.Choose(
                new SessionNameInput(
                    "codex",
                    id,
                    [
                        record.FirstString("custom_title", "customTitle"),
                        record.FirstString("title"),
                        record.FirstString("summary", "ai_title", "aiTitle"),
                    ],
                    record.FirstString("thread_name", "name"),
                    record.FirstString("preview", "first_user_message", "firstUserMessage", "prompt"),
                    true
                )
            );
            if (name is null)
                return null;
            return new CodexRow(
                name,
                current,
                id,
                SessionNames.LatestTime(record.Seconds("updated_at"), record.Seconds("updatedAt")),
                index
            );
        }
        catch (InvalidOperationException)
        {
            return null;
        }
        finally
        {
            record.Dispose();
        }
    }

    private static List<CodexRow> CollapseCodex(List<CodexRow> rows)
    {
        Dictionary<string, CodexRow> best = new(StringComparer.Ordinal);
        List<string> order = [];
        foreach (var row in rows)
        {
            var key = !string.IsNullOrEmpty(row.Id) ? row.Id : $"\0{row.Index}";
            if (!best.TryGetValue(key, out var prev))
            {
                order.Add(key);
                best[key] = row;
                continue;
            }
            if (AgentNames.PreferNewer(row.ActiveAt, row.Index, prev.ActiveAt, prev.Index))
                best[key] = row;
        }
        List<CodexRow> result = [];
        foreach (var key in order)
            result.Add(best[key]);
        return result;
    }

    private void Grok(List<Candidate> output)
    {
        var agent = EnvTrimmed("GROK_AGENT_NAME");
        var bot = EnvTrimmed("GROK_BOT_NAME");
        if (agent is not null && SessionNames.Choose(new SessionNameInput("grok", Label: agent)) is { } named)
            Add(output, "grok", named, true, null, null, true);
        if (
            bot is not null
            && bot != agent
            && SessionNames.Choose(new SessionNameInput("grok", Label: bot)) is { } botName
        )
            Add(output, "grok", botName, agent is null, null, null, true);
        var root = Root("GROK_HOME", ".grok");
        foreach (var path in WalkJson(Path.Join(root, "agents"), FileCap, 0))
        {
            var found = Read(_grok, path, FileBytes, (path, agent, bot), static (text, state) => ParseGrok(text, state.path, state.agent, state.bot));
            if (found is not null)
                Add(output, "grok", found.Name, false, found.ActiveAt, found.Id, true);
        }
    }

    private static Found? ParseGrok(string text, string path, string? agent, string? bot)
    {
        if (JsRecord.Parse(text) is not { } record)
            return null;
        try
        {
            var stored = record.Trimmed("name");
            if (stored is null || stored == agent || stored == bot)
                return null;
            var id = record.FirstString("id") ?? FileStem(path);
            var name = SessionNames.Choose(
                new SessionNameInput(
                    "grok",
                    id,
                    [record.FirstString("title"), record.FirstString("summary")],
                    stored,
                    record.FirstString("prompt", "preview")
                )
            );
            return name is null
                ? null
                : new Found(name, false, SessionNames.LatestTime(record.Activity(), Mtime(path)), id);
        }
        catch (InvalidOperationException)
        {
            return null;
        }
        finally
        {
            record.Dispose();
        }
    }

    private static string? FileStem(string path)
    {
        var name = Path.GetFileName(path);
        if (name.EndsWith(".json", StringComparison.OrdinalIgnoreCase))
            name = name[..^5];
        return JsText.TrimmedOrNull(name);
    }

    private sealed record SessionFile(string SessionId, string AgentIdentity, string Cwd);

    private void Dg(List<Candidate> output)
    {
        var files = ReadSessionFiles();
        List<SessionFile> fromDb = [];
        foreach (var row in ReadDaemonIdentities())
        {
            var known = false;
            foreach (var file in files)
            {
                if (file.SessionId == row.SessionId)
                {
                    known = true;
                    break;
                }
            }
            if (!known)
                fromDb.Add(row);
        }
        var sessionId = JsText.TrimmedOrNull(options.SessionId);
        if (sessionId is null && files.Count > 0)
            sessionId = SoleSession(files);
        foreach (var record in files)
            AddDg(output, record, sessionId);
        foreach (var record in fromDb)
            AddDg(output, record, sessionId);
    }

    private void AddDg(List<Candidate> output, SessionFile record, string? sessionId) =>
        Add(
            output,
            "dg",
            record.AgentIdentity,
            record.SessionId == sessionId,
            Mtime(Path.Join(options.SessionsDir, $"{record.SessionId}.json")),
            record.SessionId,
            false
        );

    private string? SoleSession(List<SessionFile> files)
    {
        if (RealPath.Resolve(options.Cwd) is not { } here)
            return null;
        SessionFile? match = null;
        var count = 0;
        foreach (var file in files)
        {
            if (RealPath.Resolve(file.Cwd) == here)
            {
                match = file;
                count++;
            }
        }
        return count == 1 ? match!.SessionId : null;
    }

    private List<SessionFile> ReadSessionFiles()
    {
        List<SessionFile> records = [];
        string[] names;
        try
        {
            names = Directory.GetFileSystemEntries(options.SessionsDir);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return records;
        }
        Array.Sort(names, StringComparer.Ordinal);
        foreach (var path in names)
        {
            if (!path.EndsWith(".json", StringComparison.Ordinal))
                continue;
            if (Read(_sessions, path, SessionFileBytes, 0, static (text, _) => ParseSessionFile(text)) is { } file)
                records.Add(file);
        }
        return records;
    }

    private static SessionFile? ParseSessionFile(string text)
    {
        if (JsRecord.Parse(text) is not { } record)
            return null;
        try
        {
            return RequiredString(record, "sessionId") is { } id
                && RequiredString(record, "token") is not null
                && RequiredString(record, "cwd") is { } cwd
                && RequiredString(record, "agentIdentity") is { } identity
                ? new SessionFile(id, identity, cwd)
                : null;
        }
        catch (InvalidOperationException)
        {
            return null;
        }
        finally
        {
            record.Dispose();
        }
    }

    private static string? RequiredString(JsRecord record, string key) =>
        JsText.Str(record.Get(key));

    private List<SessionFile> ReadDaemonIdentities()
    {
        List<SessionFile> rows = [];
        if (!File.Exists(options.DaemonDb))
            return rows;
        try
        {
            using var connection = new SqliteConnection(
                new SqliteConnectionStringBuilder
                {
                    DataSource = options.DaemonDb,
                    Mode = SqliteOpenMode.ReadOnly,
                    Pooling = false,
                    DefaultTimeout = 1,
                }.ToString()
            );
            connection.Open();
            HashSet<string> columns = new(StringComparer.Ordinal);
            using (var info = connection.CreateCommand())
            {
                info.CommandText = "PRAGMA table_info(sessions)";
                using var reader = info.ExecuteReader();
                while (reader.Read())
                    columns.Add(reader.GetString(1));
            }
            if (!columns.Contains("cwd") || !columns.Contains("agent_identity") || !columns.Contains("state"))
                return rows;
            using var query = connection.CreateCommand();
            query.CommandText =
                "SELECT id, cwd, agent_identity FROM sessions WHERE state = 'active' AND cwd IS NOT NULL AND agent_identity IS NOT NULL";
            using var result = query.ExecuteReader();
            while (result.Read())
                rows.Add(new SessionFile(result.GetString(0), result.GetString(2), result.GetString(1)));
        }
        catch (Exception e)
            when (e is SqliteException or InvalidOperationException or IOException or InvalidCastException)
        {
            return [];
        }
        return rows;
    }

    private static List<DiscoveredAgent> Assign(List<Candidate> candidates, long now)
    {
        List<Candidate> ranked = [];
        foreach (var candidate in candidates)
        {
            if (
                candidate.Current
                || candidate.ActiveAt is not { } at
                || now - at <= AgentNames.RosterActiveWindowSeconds
            )
                ranked.Add(candidate);
        }
        ranked.Sort(Compare);
        HashSet<string> used = new(StringComparer.Ordinal);
        List<DiscoveredAgent> result = [];
        foreach (var candidate in ranked)
        {
            if (!candidate.Fallback)
            {
                if (SessionNames.SlugHandle(candidate.Name) is not { } handle || !used.Add(handle))
                    continue;
                result.Add(new DiscoveredAgent(candidate.Runtime, candidate.Name, handle, candidate.Current, candidate.ActiveAt));
                continue;
            }
            if (Claim(candidate, used) is { } claimed)
            {
                used.Add(claimed.Handle);
                result.Add(
                    new DiscoveredAgent(
                        candidate.Runtime,
                        claimed.Name,
                        claimed.Handle,
                        candidate.Current,
                        candidate.ActiveAt
                    )
                );
            }
        }
        return result;
    }

    private static (string Name, string Handle)? Claim(Candidate candidate, HashSet<string> used)
    {
        if (SessionNames.IsPlaceholder(candidate.Name))
            return null;
        var preferred = SessionNames.SlugHandle(candidate.Name);
        if (
            preferred is not null
            && !used.Contains(preferred)
            && !SessionNames.SlugDropsText(candidate.Name, preferred)
        )
            return (candidate.Name, preferred);
        var fallback = SessionNames.FallbackHandle(candidate.Runtime, candidate.Id, used);
        return fallback is null ? null : (fallback, fallback);
    }

    private static int Compare(Candidate left, Candidate right)
    {
        if (left.Current != right.Current)
            return left.Current ? -1 : 1;
        var leftAt = left.ActiveAt ?? long.MinValue;
        var rightAt = right.ActiveAt ?? long.MinValue;
        if (leftAt != rightAt)
            return rightAt.CompareTo(leftAt);
        var byName = SessionNames.Collate(left.Name, right.Name);
        if (byName != 0)
            return byName;
        var byRuntime = SessionNames.Collate(left.Runtime, right.Runtime);
        if (byRuntime != 0)
            return byRuntime;
        var byId = SessionNames.Collate(left.Id ?? "", right.Id ?? "");
        return byId != 0 ? byId : left.Order.CompareTo(right.Order);
    }

    private readonly record struct FileRead(string? Text, bool Complete, bool Incomplete = false);

    private FileRead ReadBounded(string path, long maxBytes, long expected)
    {
        using var handle = RegularFiles.OpenRead(path, out var error);
        if (handle is null)
        {
            ReportOpenError(path, error);
            return new FileRead(null, false);
        }
        var length = RandomAccess.GetLength(handle);
        if (length > maxBytes)
            return new FileRead(null, false);
        var buffer = new byte[length + 1];
        var total = 0;
        while (total < buffer.Length)
        {
            var read = RandomAccess.Read(handle, buffer.AsSpan(total), total);
            if (read == 0)
                break;
            total += read;
        }
        if (total != length)
            return new FileRead(null, false, Incomplete: true);
        return new FileRead(JsRecord.Decode(buffer.AsSpan(0, total)), length == expected);
    }

    private void ReportOpenError(string path, int error)
    {
        if (error is not (TooManyOpenFiles or TooManyOpenFilesSystem) || error == _reportedOpenError)
            return;
        _reportedOpenError = error;
        options.Log?.Invoke($"phone: discovery could not open {path}: errno {error}");
    }

    private static long? Mtime(string path)
    {
        try
        {
            var info = new FileInfo(path);
            if (!RegularFiles.Is(info))
                return null;
            var seconds = new DateTimeOffset(info.LastWriteTimeUtc, TimeSpan.Zero).ToUnixTimeSeconds();
            return seconds > 0 ? seconds : null;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    private static List<string> WalkJson(string dir, int left, int depth)
    {
        List<string> output = [];
        if (left <= 0 || depth > WalkDepth)
            return output;
        string[] names;
        try
        {
            names = Directory.GetFileSystemEntries(dir);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return output;
        }
        Array.Sort(names, StringComparer.Ordinal);
        foreach (var path in names)
        {
            if (output.Count >= left)
                break;
            try
            {
                var info = new FileInfo(path);
                if (info.LinkTarget is not null)
                    continue;
                if ((info.Attributes & FileAttributes.Directory) != 0)
                {
                    output.AddRange(WalkJson(path, left - output.Count, depth + 1));
                    continue;
                }
                if (
                    path.EndsWith(".json", StringComparison.Ordinal)
                    && RegularFiles.Is(info)
                    && info.Length <= FileBytes
                )
                    output.Add(path);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            { }
        }
        return output;
    }
}
