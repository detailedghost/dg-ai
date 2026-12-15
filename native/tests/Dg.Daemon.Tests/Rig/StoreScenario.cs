using System.Globalization;
using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.Store;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Tests.Rig;

internal sealed class StoreScenario
{
    private StoreScenario(string name, JsValue json)
    {
        Name = name;
        Json = json;
    }

    public string Name { get; }

    public JsValue Json { get; }

    public static IEnumerable<string> Names => FixtureJson.Names("db/scenarios");

    public static StoreScenario Load(string name) => new(name, FixtureJson.Load("db", "scenarios", name + ".json"));

    public static IEnumerable<string> NamesIn(string folder) => FixtureJson.Names(folder);

    public static StoreScenario LoadFrom(string folder, string name) => new(name, FixtureJson.Load([.. folder.Split('/'), name + ".json"]));

    public DateTimeOffset OpenAt => DateTimeOffset.Parse(Json.Text("openAt"), CultureInfo.InvariantCulture);

    public ScriptedRandom Random() =>
        ScriptedRandom.Replay(Json.List("nonces").Select(item => Convert.FromBase64String(item.AsString())), Json.List("uuids").Select(item => item.AsString()));

    public StoreHome Seed()
    {
        var home = new StoreHome(env => env["DG_CLAIM_LEASE_MS"] = Json.Long("claimLeaseMs").ToString(CultureInfo.InvariantCulture));
        home.WriteKeyFile(Json.Bytes("kek"), Json.Text("keyId"));
        var created = DaemonDb.Open(home.DbPath, new DaemonDbOptions());
        Assert.IsType<DaemonDbOpened>(created).Db.Dispose();
        using var raw = RawDb.Open(home.DbPath, readOnly: false);
        using var insert = raw.CreateCommand();
        insert.CommandText =
            "INSERT INTO crypto_meta (id, format_version, key_id, key_source, wrapped_data_key) VALUES (1, $format, $keyId, $source, $wrapped)";
        insert.Parameters.AddWithValue("$format", Json.Long("formatVersion"));
        insert.Parameters.AddWithValue("$keyId", Json.Text("keyId"));
        insert.Parameters.AddWithValue("$source", Json.Text("keySource"));
        insert.Parameters.AddWithValue("$wrapped", Json.Bytes("wrapped"));
        insert.ExecuteNonQuery();
        return home;
    }

    public StoreRig OpenRig(StoreHome home) =>
        StoreRig.Open(home, Random(), new ManualTimeProvider(OpenAt, Json.Has("timeZone") ? TimeZoneInfo.FindSystemTimeZoneById(Json.Text("timeZone")) : null));

    public List<string> Replay(StoreRig rig)
    {
        var results = new List<string>();
        foreach (var op in Json.List("ops"))
            results.Add(Apply(rig, op));
        return results;
    }

    public List<string> ExpectedResults() => Json.List("results").Select(Expected).ToList();

    public Dictionary<string, string> ExpectedTables()
    {
        var tables = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var (table, spec) in Json.At("tables").Properties)
            tables[table] = RawDb.Describe(spec.List("rows").Select(Cells).ToList());
        return tables;
    }

    public Dictionary<string, string> ActualTables(StoreHome home)
    {
        using var raw = RawDb.Open(home.DbPath);
        var tables = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var (table, spec) in Json.At("tables").Properties)
            tables[table] = RawDb.Describe(RawDb.Rows(raw, $"SELECT * FROM {table} ORDER BY {spec.Text("orderBy")}"));
        return tables;
    }

    public static Dictionary<string, string> AllTables(StoreHome home)
    {
        using var raw = RawDb.Open(home.DbPath);
        var tables = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var table in RawDb.Tables(raw))
            tables[table] = RawDb.Describe(RawDb.Rows(raw, $"SELECT * FROM {table} ORDER BY 1"));
        return tables;
    }

    public static PersistedSession SessionOf(JsValue json) =>
        new()
        {
            SessionId = json.Text("sessionId"),
            Token = new Secret(json.Text("token")),
            Cwd = json.Text("cwd"),
            AgentIdentity = json.Text("agentIdentity"),
            FriendlyName = json.TextOrNull("friendlyName"),
            Workset = json.TextOrNull("workset"),
            Role = json.Text("role"),
            State = json.Text("state"),
            CliAttached = json.Flag("cliAttached"),
            CreatedAt = json.Long("createdAt"),
            LastActivityAt = json.Long("lastActivityAt"),
            CliQuietSince = json.LongOrNull("cliQuietSince"),
            CliDetachedAt = json.LongOrNull("cliDetachedAt"),
            ClosedAt = json.LongOrNull("closedAt"),
        };

    public static string DescribeSession(PersistedSession session) =>
        string.Join(
            "|",
            session.SessionId,
            session.Token.Reveal(),
            session.Cwd,
            session.AgentIdentity,
            session.FriendlyName ?? "-",
            session.Workset ?? "-",
            session.Role,
            session.State,
            session.CliAttached,
            session.CreatedAt,
            session.LastActivityAt,
            session.CliQuietSince?.ToString(CultureInfo.InvariantCulture) ?? "-",
            session.CliDetachedAt?.ToString(CultureInfo.InvariantCulture) ?? "-",
            session.ClosedAt?.ToString(CultureInfo.InvariantCulture) ?? "-"
        );

    public static string DescribeMessage(PeekedMessage message) =>
        string.Join("|", message.Seq, message.Id, message.Role, message.Body, message.CreatedAt, message.AttachmentId ?? "-", message.SubagentName ?? "-");

    public static string DescribeMessage(JsValue json) =>
        string.Join("|", json.Long("seq"), json.Text("id"), json.Text("role"), json.Text("body"), json.Text("createdAt"), json.TextOrNull("attachmentId") ?? "-", json.TextOrNull("subagentName") ?? "-");

    public static string DescribeEvent(StatusEvent status) => string.Join("|", status.Seq, status.State, status.CreatedAt);

    public static string DescribeEvent(JsValue json) => string.Join("|", json.Long("seq"), json.Text("state"), json.Text("createdAt"));

    private static Dictionary<string, string> Cells(JsValue row)
    {
        var cells = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var (column, value) in row.Properties)
        {
            cells[column] = value.Kind switch
            {
                JsKind.Null => "null",
                JsKind.String => "s:" + value.AsString(),
                JsKind.Number => "n:" + ((long)value.AsNumber()).ToString(CultureInfo.InvariantCulture),
                _ when value.Has("text") => "s:" + value.Text("text"),
                _ => "blob:" + value.Text("blob"),
            };
        }
        return cells;
    }

    private static string Expected(JsValue result) =>
        result.Kind switch
        {
            JsKind.Null => "none",
            JsKind.Boolean => result.AsBoolean() ? "true" : "false",
            JsKind.Number => ((long)result.AsNumber()).ToString(CultureInfo.InvariantCulture),
            _ when result.Has("lanes") => "board:" + System.Text.Encoding.UTF8.GetString(JsJson.Stringify(result)),
            _ when result.Has("from") => DescribeAgentClaim(
                result.Text("claimId"), result.Long("seq"), result.Text("id"), result.Text("from"), result.Text("to"), result.Text("body"), result.Text("createdAt")),
            _ when result.Has("claimId") => DescribeClaim(
                result.Text("claimId"), result.Long("seq"), result.Text("id"), result.Text("sessionId"), result.Text("role"),
                result.Text("body"), result.Text("createdAt"), result.TextOrNull("attachmentId"), result.TextOrNull("subagentName")),
            _ when result.Has("sessions") => $"archive:{result.Long("sessions")}:{result.Long("messages")}",
            _ => $"seq:{result.Long("seq")}",
        };

    private static string DescribeAgentClaim(string claimId, long seq, string id, string from, string to, string body, string createdAt) =>
        string.Join("|", "agent-claim", claimId, seq, id, from, to, body, createdAt);

    private static string DescribeClaim(string claimId, long seq, string id, string sessionId, string role, string body, string createdAt, string? attachmentId, string? subagentName) =>
        string.Join("|", "claim", claimId, seq, id, sessionId, role, body, createdAt, attachmentId ?? "-", subagentName ?? "-");

    private static string Apply(StoreRig rig, JsValue op)
    {
        var at = op.Has("at") ? DateTimeOffset.Parse(op.Text("at"), CultureInfo.InvariantCulture) : rig.Now;
        switch (op.Text("op"))
        {
            case "saveSession":
                rig.SaveSession(SessionOf(op.At("session")));
                return "none";
            case "archiveSession":
                rig.ArchiveSession(SessionOf(op.At("session")), op.Text("reason"), at);
                return "none";
            case "insertMessage":
                return $"seq:{rig.InsertMessage(op.Text("sessionId"), op.Text("id"), op.Text("role"), op.Text("body"), at, op.TextOrNull("attachmentId"), op.TextOrNull("subagentName")).Seq}";
            case "insertStatusEvent":
                return $"seq:{rig.InsertStatusEvent(op.Text("sessionId"), op.Text("state"), at).Seq}";
            case "claimNext":
                return rig.ClaimNext(op.Text("sessionId"), at) is { } claimed
                    ? DescribeClaim(claimed.ClaimId, claimed.Seq, claimed.Id, claimed.SessionId, claimed.Role, claimed.Body, claimed.CreatedAt, claimed.AttachmentId, claimed.SubagentName)
                    : "none";
            case "ack":
                return rig.Ack(op.Text("sessionId"), op.Text("claimId"), at) ? "true" : "false";
            case "pruneMessages":
                return rig.PruneMessages((int)op.Long("limit")).ToString(CultureInfo.InvariantCulture);
            case "pruneArchive":
                var counts = rig.PruneArchive(at, (int)op.Long("maxRows"), op.Long("ttlMs"));
                return $"archive:{counts.Sessions}:{counts.Messages}";
            case "insertAgentMessage":
                return $"seq:{rig.InsertAgentMessage(op.Text("sessionId"), op.Text("senderIdentity"), op.Text("recipientIdentity"), op.Text("id"), op.Text("body"), at).Seq}";
            case "claimNextAgentMessage":
                return rig.ClaimNextAgentMessage(op.Text("identity"), op.Text("sessionId"), at) is { } agent
                    ? DescribeAgentClaim(agent.ClaimId, agent.Seq, agent.Id, agent.From, agent.To, agent.Body, agent.CreatedAt)
                    : "none";
            case "ackAgentMessage":
                return rig.AckAgentMessage(op.Text("identity"), op.Text("claimId"), at) ? "true" : "false";
            case "pruneAgentMessages":
                return rig.PruneAgentMessages(at).ToString(CultureInfo.InvariantCulture);
            case "saveCommandManifest":
                rig.SaveCommandManifest(op.Text("sessionId"), op.At("commands"), op.List("subagents").Select(item => item.AsString()).ToList(), at);
                return "none";
            case "recoverStaleClaims":
                return rig.RecoverStaleClaims().ToString(CultureInfo.InvariantCulture);
            case "upsertLane":
                var lane = op.At("lane");
                var board = rig.Run<OverwatchBoardRead>(new ReadOverwatchBoard(at)).Board;
                var update = new Dg.Daemon.Overwatch.OverwatchLaneUpdate(lane.Text("chat"))
                {
                    Task = lane.TextOrNull("task"),
                    Stage = lane.TextOrNull("stage"),
                    Mr = lane.TextOrNull("mr"),
                    Eta = lane.TextOrNull("eta"),
                    Next = lane.TextOrNull("next"),
                    Url = lane.TextOrNull("url"),
                    Kind = lane.TextOrNull("kind"),
                    ClearNext = lane.Has("clearNext") ? lane.Flag("clearNext") : null,
                };
                var applied = Dg.Daemon.Overwatch.OverwatchBoards.ApplyLaneUpdate(
                    Dg.Daemon.Overwatch.OverwatchBoards.Find(board, update.Chat),
                    update,
                    lane.Text("publisher"),
                    DaemonDb.Iso(at)
                );
                rig.Run<StoreAcked>(new UpsertOverwatchLane(applied.Value));
                return "none";
            case "removeLane":
                return rig.Run<OverwatchLaneRemoved>(new RemoveOverwatchLane(op.Text("chat"))).Removed ? "true" : "false";
            case "addMerge":
                rig.Run<StoreAcked>(new AddOverwatchMerge(op.Text("mr"), op.Text("title"), at));
                return "none";
            case "setLaunch":
                rig.Run<StoreAcked>(new SetOverwatchLaunch(op.Text("goLive"), op.TextOrNull("goNoGo")));
                return "none";
            case "getBoard":
                return "board:" + System.Text.Encoding.UTF8.GetString(Dg.Daemon.Overwatch.OverwatchFrames.Board(rig.Run<OverwatchBoardRead>(new ReadOverwatchBoard(at)).Board));
            case "insertCommandInvocation":
                var argv = op.List("argv").Select(item => item.AsString()).ToList();
                return $"seq:{rig.Run<CommandInvocationInserted>(new InsertCommandInvocation(op.Text("sessionId"), op.Text("id"), argv, op.Text("label"), at)).Seq}";
            case "updateCommandInvocationResult":
                rig.Run<StoreAcked>(new UpdateCommandInvocationResult(op.Long("seq"), op.Text("sessionId"), op.Text("id"), op.Text("stdout"), op.Text("stderr"), op.Flag("truncated")));
                return "none";
            default:
                throw new InvalidOperationException($"the scenario has an unknown op {op.Text("op")}");
        }
    }
}
