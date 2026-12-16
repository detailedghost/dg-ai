using Dg.Daemon.Crypto;
using Dg.Daemon.Wire;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Store;

internal sealed record RawLaneRow(
    string ChatKey,
    Envelope Chat,
    Envelope Task,
    string Stage,
    Envelope? Mr,
    Envelope? Eta,
    Envelope? Next,
    Envelope? Url,
    string Kind,
    Envelope Publisher,
    string UpdatedAt
);

internal sealed record RawMergeRow(string Id, Envelope Mr, Envelope Title, string At);

internal sealed record RawSettingsRow(Envelope? GoLive, Envelope? GoNoGo);

internal sealed record LaneEnvelopes(
    Envelope Chat,
    Envelope Task,
    Envelope? Mr,
    Envelope? Eta,
    Envelope? Next,
    Envelope? Url,
    Envelope Publisher
);

public sealed partial class DaemonDb
{
    internal void UpsertLane(string chatKey, OverwatchLane lane, LaneEnvelopes sealedFields) =>
        Run(
            """
            INSERT INTO overwatch_lanes (
                chat_key, chat_ciphertext, chat_iv, chat_tag,
                task_ciphertext, task_iv, task_tag, stage,
                mr_ciphertext, mr_iv, mr_tag,
                eta_ciphertext, eta_iv, eta_tag,
                next_ciphertext, next_iv, next_tag,
                url_ciphertext, url_iv, url_tag,
                kind, publisher_ciphertext, publisher_iv, publisher_tag, updated_at
            ) VALUES (
                $key, $chat, $chatIv, $chatTag,
                $task, $taskIv, $taskTag, $stage,
                $mr, $mrIv, $mrTag,
                $eta, $etaIv, $etaTag,
                $next, $nextIv, $nextTag,
                $url, $urlIv, $urlTag,
                $kind, $publisher, $publisherIv, $publisherTag, $updatedAt
            )
            ON CONFLICT(chat_key) DO UPDATE SET
                chat_ciphertext = excluded.chat_ciphertext,
                chat_iv = excluded.chat_iv,
                chat_tag = excluded.chat_tag,
                task_ciphertext = excluded.task_ciphertext,
                task_iv = excluded.task_iv,
                task_tag = excluded.task_tag,
                stage = excluded.stage,
                mr_ciphertext = excluded.mr_ciphertext,
                mr_iv = excluded.mr_iv,
                mr_tag = excluded.mr_tag,
                eta_ciphertext = excluded.eta_ciphertext,
                eta_iv = excluded.eta_iv,
                eta_tag = excluded.eta_tag,
                next_ciphertext = excluded.next_ciphertext,
                next_iv = excluded.next_iv,
                next_tag = excluded.next_tag,
                url_ciphertext = excluded.url_ciphertext,
                url_iv = excluded.url_iv,
                url_tag = excluded.url_tag,
                kind = excluded.kind,
                publisher_ciphertext = excluded.publisher_ciphertext,
                publisher_iv = excluded.publisher_iv,
                publisher_tag = excluded.publisher_tag,
                updated_at = excluded.updated_at
            """,
            ("$key", chatKey),
            ("$chat", sealedFields.Chat.Ciphertext),
            ("$chatIv", sealedFields.Chat.Nonce),
            ("$chatTag", sealedFields.Chat.Tag),
            ("$task", sealedFields.Task.Ciphertext),
            ("$taskIv", sealedFields.Task.Nonce),
            ("$taskTag", sealedFields.Task.Tag),
            ("$stage", lane.Stage),
            ("$mr", sealedFields.Mr?.Ciphertext),
            ("$mrIv", sealedFields.Mr?.Nonce),
            ("$mrTag", sealedFields.Mr?.Tag),
            ("$eta", sealedFields.Eta?.Ciphertext),
            ("$etaIv", sealedFields.Eta?.Nonce),
            ("$etaTag", sealedFields.Eta?.Tag),
            ("$next", sealedFields.Next?.Ciphertext),
            ("$nextIv", sealedFields.Next?.Nonce),
            ("$nextTag", sealedFields.Next?.Tag),
            ("$url", sealedFields.Url?.Ciphertext),
            ("$urlIv", sealedFields.Url?.Nonce),
            ("$urlTag", sealedFields.Url?.Tag),
            ("$kind", lane.Kind),
            ("$publisher", sealedFields.Publisher.Ciphertext),
            ("$publisherIv", sealedFields.Publisher.Nonce),
            ("$publisherTag", sealedFields.Publisher.Tag),
            ("$updatedAt", lane.UpdatedAt)
        );

    internal bool RemoveLane(string chatKey) => Run("DELETE FROM overwatch_lanes WHERE chat_key = $key", ("$key", chatKey)) > 0;

    internal void AddMerge(string id, Envelope mr, Envelope title, string at, string cutoff, int keep) =>
        Immediate(() =>
        {
            Run("DELETE FROM overwatch_merges WHERE at < $cutoff", ("$cutoff", cutoff));
            Run(
                """
                INSERT INTO overwatch_merges (
                    id, mr_ciphertext, mr_iv, mr_tag,
                    title_ciphertext, title_iv, title_tag, at
                ) VALUES ($id, $mr, $mrIv, $mrTag, $title, $titleIv, $titleTag, $at)
                ON CONFLICT(id) DO UPDATE SET
                    mr_ciphertext = excluded.mr_ciphertext,
                    mr_iv = excluded.mr_iv,
                    mr_tag = excluded.mr_tag,
                    title_ciphertext = excluded.title_ciphertext,
                    title_iv = excluded.title_iv,
                    title_tag = excluded.title_tag,
                    at = excluded.at
                """,
                ("$id", id),
                ("$mr", mr.Ciphertext),
                ("$mrIv", mr.Nonce),
                ("$mrTag", mr.Tag),
                ("$title", title.Ciphertext),
                ("$titleIv", title.Nonce),
                ("$titleTag", title.Tag),
                ("$at", at)
            );
            return Run(
                "DELETE FROM overwatch_merges WHERE id NOT IN (SELECT id FROM overwatch_merges ORDER BY at DESC LIMIT $keep)",
                ("$keep", (long)keep)
            );
        });

    internal void SetLaunch(Envelope goLive, Envelope? goNoGo) =>
        Run(
            """
            INSERT INTO overwatch_settings (
                id, go_live_ciphertext, go_live_iv, go_live_tag,
                go_no_go_ciphertext, go_no_go_iv, go_no_go_tag
            ) VALUES (1, $goLive, $goLiveIv, $goLiveTag, $goNoGo, $goNoGoIv, $goNoGoTag)
            ON CONFLICT(id) DO UPDATE SET
                go_live_ciphertext = excluded.go_live_ciphertext,
                go_live_iv = excluded.go_live_iv,
                go_live_tag = excluded.go_live_tag,
                go_no_go_ciphertext = excluded.go_no_go_ciphertext,
                go_no_go_iv = excluded.go_no_go_iv,
                go_no_go_tag = excluded.go_no_go_tag
            """,
            ("$goLive", goLive.Ciphertext),
            ("$goLiveIv", goLive.Nonce),
            ("$goLiveTag", goLive.Tag),
            ("$goNoGo", goNoGo?.Ciphertext),
            ("$goNoGoIv", goNoGo?.Nonce),
            ("$goNoGoTag", goNoGo?.Tag)
        );

    internal List<RawLaneRow> ReadLanes()
    {
        using var command = Command(
            """
            SELECT chat_key, chat_ciphertext, chat_iv, chat_tag, task_ciphertext, task_iv, task_tag, stage,
                mr_ciphertext, mr_iv, mr_tag, eta_ciphertext, eta_iv, eta_tag,
                next_ciphertext, next_iv, next_tag, url_ciphertext, url_iv, url_tag,
                kind, publisher_ciphertext, publisher_iv, publisher_tag, updated_at
            FROM overwatch_lanes ORDER BY updated_at DESC, chat_key
            """
        );
        using var reader = command.ExecuteReader();
        var rows = new List<RawLaneRow>();
        while (reader.Read())
        {
            rows.Add(
                new RawLaneRow(
                    reader.GetString(0),
                    Sealed(reader, 1),
                    Sealed(reader, 4),
                    reader.GetString(7),
                    Optional(reader, 8),
                    Optional(reader, 11),
                    Optional(reader, 14),
                    Optional(reader, 17),
                    reader.GetString(20),
                    Sealed(reader, 21),
                    reader.GetString(24)
                )
            );
        }
        return rows;
    }

    internal List<RawMergeRow> ReadMerges(string start, string end)
    {
        using var command = Command(
            """
            SELECT id, mr_ciphertext, mr_iv, mr_tag, title_ciphertext, title_iv, title_tag, at
            FROM overwatch_merges WHERE at >= $start AND at < $end ORDER BY at DESC
            """,
            ("$start", start),
            ("$end", end)
        );
        using var reader = command.ExecuteReader();
        var rows = new List<RawMergeRow>();
        while (reader.Read())
            rows.Add(new RawMergeRow(reader.GetString(0), Sealed(reader, 1), Sealed(reader, 4), reader.GetString(7)));
        return rows;
    }

    internal RawSettingsRow? ReadSettings()
    {
        using var command = Command(
            "SELECT go_live_ciphertext, go_live_iv, go_live_tag, go_no_go_ciphertext, go_no_go_iv, go_no_go_tag FROM overwatch_settings WHERE id = 1"
        );
        using var reader = command.ExecuteReader();
        return reader.Read() ? new RawSettingsRow(Optional(reader, 0), Optional(reader, 3)) : null;
    }

    private static Envelope Sealed(SqliteDataReader reader, int first) =>
        new(Blob(reader, first), Blob(reader, first + 1), Blob(reader, first + 2));

    private static Envelope? Optional(SqliteDataReader reader, int first) =>
        reader.IsDBNull(first) || reader.IsDBNull(first + 1) || reader.IsDBNull(first + 2) ? null : Sealed(reader, first);
}
