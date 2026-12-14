using System.Buffers;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.Relay;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Store;

public sealed partial class StoreInterpreter
{
    private const string InboxProfileDomain = "inbox-profile";
    private const string InboxProfileSession = "__inbox__";
    private const string InboxCacheDomain = "inbox-auth-cache";

    private InboxStoreAnswered Inbox(InboxStoreCall call)
    {
        Secret? json = call.Operation switch
        {
            "profile-get" => ReadProfile(call.Name!),
            "profile-set" => Unit(() => WriteProfile(call.Name!, call.Value!)),
            "profile-list" => new Secret(ProfileList()),
            "cache-get" => ReadCache(call.Name!, call.Provider!),
            "cache-set" => Unit(() => Db.SetInboxAuthCache(call.Name!, call.Provider!, _box.EncryptRecord(call.Value!.Reveal(), AadFor(InboxCacheDomain, call.Provider!, call.Name!)))),
            _ => throw new InvalidOperationException($"unknown inbox operation {call.Operation}"),
        };
        return new InboxStoreAnswered(call, json);
    }

    private static Secret? Unit(Action action)
    {
        action();
        return null;
    }

    private void WriteProfile(string name, Secret profile)
    {
        var validated = InboxFormat.ValidateProfile(JsJson.Parse(Encoding.UTF8.GetBytes(profile.Reveal())));
        if (!validated.IsOk)
            throw new InvalidOperationException("the inbox profile did not validate");
        var provider = validated.Value.TryGetProperty("provider", out var named) ? named!.AsString() : "";
        Db.SetInboxProfile(name, provider, _box.EncryptRecord(profile.Reveal(), AadFor(InboxProfileDomain, InboxProfileSession, name)));
    }

    private Secret? ReadProfile(string name)
    {
        if (Db.ReadInboxProfile(name) is not { } row)
            return null;
        var json = _box.Decrypt(row.Ciphertext, row.Nonce, row.Tag, AadFor(InboxProfileDomain, InboxProfileSession, name));
        var validated = InboxFormat.ValidateProfile(JsJson.Parse(json));
        if (!validated.IsOk)
            throw new InvalidOperationException("the stored inbox profile did not validate");
        return new Secret(Encoding.UTF8.GetString(JsJson.Stringify(validated.Value)));
    }

    private Secret? ReadCache(string name, string provider)
    {
        if (Db.ReadInboxAuthCache(name, provider) is not { } row)
            return null;
        var text = _box.DecryptText(row.Ciphertext, row.Nonce, row.Tag, AadFor(InboxCacheDomain, provider, name));
        var buffer = new ArrayBufferWriter<byte>(text.Length + 16);
        using (var writer = new Utf8JsonWriter(buffer, new JsonWriterOptions { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping }))
            writer.WriteStringValue(text);
        return new Secret(Encoding.UTF8.GetString(buffer.WrittenSpan));
    }

    private string ProfileList()
    {
        var buffer = new ArrayBufferWriter<byte>(256);
        using (var writer = new Utf8JsonWriter(buffer, new JsonWriterOptions { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping }))
        {
            writer.WriteStartArray();
            foreach (var row in Db.ListInboxProfiles())
            {
                writer.WriteStartObject();
                writer.WriteString("name", row.Name);
                writer.WriteString("provider", row.Provider);
                writer.WriteEndObject();
            }
            writer.WriteEndArray();
        }
        return Encoding.UTF8.GetString(buffer.WrittenSpan);
    }
}
