using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Daemon.Store;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Tests.Relay;

public sealed class InboxStoreTests
{
    private const string Result = "cli-inbox-result";
    private const string ClientId = "fixture-client-id-9f3a";
    private const string CacheValue = "sensitive-oauth-fixture-58a4ab";

    private static JsonNode Profile(string provider = "gmail") =>
        new JsonObject
        {
            ["provider"] = provider,
            [provider] = new JsonObject
            {
                ["clientId"] = ClientId,
                ["authMode"] = "browser",
                ["redirectUri"] = "http://127.0.0.1:8765/oauth/callback",
                ["scopes"] = new JsonArray("https://www.googleapis.com/auth/gmail.modify"),
                ["pageSize"] = 100,
                ["clientSecretEnv"] = "DG_INBOX_GMAIL_CLIENT_SECRET",
            },
        };

    private static JsonElement Ask(RelayRig rig, long cli, string id, string operation, string? name = null, string? provider = null, JsonNode? profile = null, string? cache = null)
    {
        var before = rig.Sent(cli, Result).Count;
        rig.Post(cli, RelayRig.InboxOperation(id, operation, name, provider, profile, cache));
        var results = rig.Sent(cli, Result);
        Assert.Equal(before + 1, results.Count);
        return results[^1];
    }

    [Fact]
    public void ProfileSetThenGet_RoundTripsTheProfileWithNoExtensionSend()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(RelayRig.InboxVersion);

        var set = Ask(rig, cli, "set", "profile-set", "personal", profile: Profile());
        var get = Ask(rig, cli, "get", "profile-get", "personal");

        Assert.True(RelayRig.JsonEqual(set, new JsonObject { ["type"] = Result, ["sessionId"] = rig.SessionId, ["requestId"] = "set", ["ok"] = true, ["value"] = null }), set.GetRawText());
        Assert.True(get.GetProperty("ok").GetBoolean());
        Assert.True(RelayRig.JsonEqual(get.GetProperty("value"), Profile()));
        Assert.Empty(rig.Sent(extension, "inbox-browser-request"));
    }

    [Fact]
    public void ProfileGet_ForAnUnknownName_AnswersNull()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();

        var get = Ask(rig, cli, "get", "profile-get", "nobody");

        Assert.True(get.GetProperty("ok").GetBoolean());
        Assert.Equal(JsonValueKind.Null, get.GetProperty("value").ValueKind);
    }

    [Fact]
    public void ProfileList_OrdersByNameOrdinallyAndOmitsEveryValue()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        foreach (var name in new[] { "b", "B", "a", "Z" })
            Ask(rig, cli, $"set-{name}", "profile-set", name, profile: Profile());
        Ask(rig, cli, "cache", "cache-set", "a", "gmail", cache: CacheValue);

        var list = Ask(rig, cli, "list", "profile-list");

        var names = list.GetProperty("value").EnumerateArray().Select(row => row.GetProperty("name").GetString()).ToList();
        Assert.Equal(["B", "Z", "a", "b"], names);
        Assert.All(list.GetProperty("value").EnumerateArray(), row => Assert.Equal(["name", "provider"], row.EnumerateObject().Select(member => member.Name).Order(StringComparer.Ordinal).ToList()));
        Assert.DoesNotContain(CacheValue, list.GetRawText(), StringComparison.Ordinal);
        Assert.DoesNotContain(ClientId, list.GetRawText(), StringComparison.Ordinal);
    }

    [Fact]
    public void CacheSetThenGet_ReturnsTheCacheString_AndTwoProvidersOfOneNameStayApart()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();

        Ask(rig, cli, "s1", "cache-set", "personal", "gmail", cache: CacheValue);
        Ask(rig, cli, "s2", "cache-set", "personal", "outlook", cache: "other-provider-cache");

        Assert.Equal(CacheValue, Ask(rig, cli, "g1", "cache-get", "personal", "gmail").GetProperty("value").GetString());
        Assert.Equal("other-provider-cache", Ask(rig, cli, "g2", "cache-get", "personal", "outlook").GetProperty("value").GetString());
        Assert.Equal(JsonValueKind.Null, Ask(rig, cli, "g3", "cache-get", "personal", "protonmail").GetProperty("value").ValueKind);
    }

    [Fact]
    public void CacheSet_ForAnExistingNameAndProvider_ReplacesTheValue()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        Ask(rig, cli, "s1", "cache-set", "personal", "gmail", cache: "first");

        Ask(rig, cli, "s2", "cache-set", "personal", "gmail", cache: "second");

        Assert.Equal("second", Ask(rig, cli, "g1", "cache-get", "personal", "gmail").GetProperty("value").GetString());
        Assert.Equal(1, rig.Cli.Count("SELECT COUNT(*) FROM inbox_auth_caches"));
    }

    [Fact]
    public void ProfileGet_OfARowWhoseCiphertextBelongsToAnotherName_AnswersTheStorageFailureOnly()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        Ask(rig, cli, "s1", "profile-set", "alpha", profile: Profile());
        Ask(rig, cli, "s2", "profile-set", "beta", profile: Profile("outlook"));
        SwapProfileBlobs(rig, "alpha", "beta");

        var get = Ask(rig, cli, "g1", "profile-get", "beta");

        Assert.False(get.GetProperty("ok").GetBoolean());
        Assert.Equal(RelayTexts.InboxStorage, get.GetProperty("error").GetString());
        Assert.Equal(["error", "ok", "requestId", "sessionId", "type"], get.EnumerateObject().Select(member => member.Name).Order(StringComparer.Ordinal).ToList());
    }

    [Fact]
    public void CacheGet_OfARowWhoseCiphertextBelongsToAnotherProvider_AnswersTheStorageFailureOnly()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        Ask(rig, cli, "s1", "cache-set", "personal", "gmail", cache: CacheValue);
        Ask(rig, cli, "s2", "cache-set", "personal", "outlook", cache: "other");
        using (var raw = RawDb.Open(rig.Cli.Store.Home.DbPath, readOnly: false))
        {
            RawDb.Run(
                raw,
                "UPDATE inbox_auth_caches SET cache_ciphertext = (SELECT cache_ciphertext FROM inbox_auth_caches WHERE provider = 'gmail'), cache_iv = (SELECT cache_iv FROM inbox_auth_caches WHERE provider = 'gmail'), cache_tag = (SELECT cache_tag FROM inbox_auth_caches WHERE provider = 'gmail') WHERE provider = 'outlook'"
            );
        }

        var get = Ask(rig, cli, "g1", "cache-get", "personal", "outlook");

        Assert.Equal(RelayTexts.InboxStorage, get.GetProperty("error").GetString());
    }

    [Fact]
    public void StoreFailure_AnswersOnlyTheStorageFailureText()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.Rig.FailStore = static effect => effect is Dg.Daemon.Relay.InboxStoreCall;

        var get = Ask(rig, cli, "g1", "profile-get", "personal");

        Assert.False(get.GetProperty("ok").GetBoolean());
        Assert.Equal(RelayTexts.InboxStorage, get.GetProperty("error").GetString());
    }

    [Fact]
    public void ProfileOperation_OnAClosedSession_AnswersTheActiveRefusalBeforeAnyStoreCall()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        Ask(rig, cli, "warm", "profile-list");
        rig.MarkSessionClosed();
        var storeCalls = rig.Rig.Effects.OfType<IStoreEffect>().Count();

        var refused = Ask(rig, cli, "same", "profile-list");

        Assert.Equal(RelayTexts.InboxActive, refused.GetProperty("error").GetString());
        Assert.Equal(storeCalls, rig.Rig.Effects.OfType<IStoreEffect>().Count());
    }

    [Fact]
    public void ProfileAndCacheValues_NeverAppearInTheToStringOfAnEffectAMessageOrTheState()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        Ask(rig, cli, "s1", "profile-set", "personal", profile: Profile());
        Ask(rig, cli, "s2", "cache-set", "personal", "gmail", cache: CacheValue);
        Ask(rig, cli, "g1", "profile-get", "personal");
        Ask(rig, cli, "g2", "cache-get", "personal", "gmail");

        var printed = rig.Rig.Effects.Where(effect => effect is not SendFrame).Select(effect => effect.ToString())
            .Concat(rig.Rig.Messages.Select(message => message.ToString()))
            .Append(rig.State.ToString())
            .ToList();

        Assert.NotEmpty(printed);
        Assert.All(printed, text =>
        {
            Assert.DoesNotContain(CacheValue, text, StringComparison.Ordinal);
            Assert.DoesNotContain(ClientId, text, StringComparison.Ordinal);
        });
    }

    private static void SwapProfileBlobs(RelayRig rig, string from, string to)
    {
        using var raw = RawDb.Open(rig.Cli.Store.Home.DbPath, readOnly: false);
        using var command = raw.CreateCommand();
        command.CommandText =
            $"UPDATE inbox_profiles SET profile_ciphertext = (SELECT profile_ciphertext FROM inbox_profiles WHERE name = '{from}'), profile_iv = (SELECT profile_iv FROM inbox_profiles WHERE name = '{from}'), profile_tag = (SELECT profile_tag FROM inbox_profiles WHERE name = '{from}') WHERE name = '{to}'";
        command.ExecuteNonQuery();
    }
}

public sealed class InboxStoreInteropTests
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(120);

    private static string? Bun() =>
        (Environment.GetEnvironmentVariable("PATH") ?? "")
            .Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries)
            .Select(dir => Path.Combine(dir, "bun"))
            .FirstOrDefault(File.Exists);

    private static async Task<JsonNode> RunBunAsync(string bun, StoreHome home, string command)
    {
        var script = RepoPaths.Combine("pkg", "dg-daemon", "__tests__", "native", "inbox-interop-home.ts");
        var info = new ProcessStartInfo(bun) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (var arg in new[] { "run", script, command, home.Env["DG_HOME"]! })
            info.ArgumentList.Add(arg);
        foreach (var (name, value) in home.Env)
        {
            if (value is not null)
                info.Environment[name] = value;
        }
        info.Environment["TMPDIR"] = Path.GetTempPath();
        using var process = Process.Start(info)!;
        var output = process.StandardOutput.ReadToEndAsync(TestContext.Current.CancellationToken);
        var error = process.StandardError.ReadToEndAsync(TestContext.Current.CancellationToken);
        await process.WaitForExitAsync(TestContext.Current.CancellationToken).WaitAsync(Limit, TestContext.Current.CancellationToken);
        Assert.True(process.ExitCode == 0, await error);
        return JsonNode.Parse(await output)!;
    }

    [Fact]
    public async Task Inbox_ProfileAndCachesThatBunWrote_AreReadByTheNativeStore()
    {
        var bun = Bun();
        Assert.SkipWhen(bun is null, "bun is not on PATH");
        using var home = new StoreHome();
        var seed = await RunBunAsync(bun!, home, "write");
        using var rig = new RelayRig(home);
        var cli = rig.OpenCli();
        var name = seed["name"]!.GetValue<string>();

        rig.Post(cli, RelayRig.InboxOperation("g", "profile-get", name));
        rig.Post(cli, RelayRig.InboxOperation("l", "profile-list"));

        var results = rig.Sent(cli, "cli-inbox-result");
        Assert.True(RelayRig.JsonEqual(results[0].GetProperty("value"), seed["profile"]!));
        Assert.Equal(name, results[1].GetProperty("value")[0].GetProperty("name").GetString());
        foreach (var cache in seed["caches"]!.AsArray())
        {
            var provider = cache!["provider"]!.GetValue<string>();
            rig.Post(cli, RelayRig.InboxOperation($"c-{provider}", "cache-get", name, provider));
            Assert.Equal(cache["value"]!.GetValue<string>(), rig.Sent(cli, "cli-inbox-result").Last().GetProperty("value").GetString());
        }
    }

    [Fact]
    public async Task Inbox_ProfileAndCachesThatTheNativeStoreWrote_AreReadByBun()
    {
        var bun = Bun();
        Assert.SkipWhen(bun is null, "bun is not on PATH");
        using var home = new StoreHome();
        var seed = await RunBunAsync(bun!, home, "seed");
        using (var rig = new RelayRig(home))
        {
            var cli = rig.OpenCli();
            var name = seed["name"]!.GetValue<string>();
            rig.Post(cli, RelayRig.InboxOperation("s", "profile-set", name, profile: seed["profile"]));
            foreach (var cache in seed["caches"]!.AsArray())
                rig.Post(cli, RelayRig.InboxOperation($"c-{cache!["provider"]}", "cache-set", name, cache["provider"]!.GetValue<string>(), cache: cache["value"]!.GetValue<string>()));
            Assert.All(rig.Sent(cli, "cli-inbox-result"), frame => Assert.True(frame.GetProperty("ok").GetBoolean()));
        }
        SqliteConnection.ClearAllPools();

        var read = await RunBunAsync(bun!, home, "read");

        Assert.True(JsonNode.DeepEquals(seed["profile"], read["profile"]));
        Assert.Equal(seed["name"]!.GetValue<string>(), read["list"]![0]!["name"]!.GetValue<string>());
        for (var i = 0; i < seed["caches"]!.AsArray().Count; i++)
            Assert.Equal(seed["caches"]![i]!["value"]!.GetValue<string>(), read["caches"]![i]!["value"]!.GetValue<string>());
    }
}
