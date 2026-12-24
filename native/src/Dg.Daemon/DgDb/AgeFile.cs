using System.Buffers;
using System.Text;

namespace Dg.Daemon.DgDb;

/// <summary>An <c>mlkem768x25519</c> stanza; <see cref="Share"/> is the second argument as written.</summary>
internal sealed record AgeStanza(int ArgumentCount, string Share, byte[] Body)
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("ArgumentCount = ").Append(ArgumentCount).Append(", Body = ").Append(Body.Length).Append(" bytes");
        return true;
    }
}

/// <summary>The checked shape of an age header; only the <c>mlkem768x25519</c> stanzas are kept, in file order.</summary>
internal sealed record AgeHeader(IReadOnlyList<AgeStanza> Stanzas, byte[] Mac, int SignedLength, int PayloadOffset)
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Stanzas = ").Append(Stanzas.Count).Append(", Mac = ").Append(Mac.Length).Append(" bytes");
        return true;
    }
}

internal static class AgeFile
{
    public const string PostQuantumType = "mlkem768x25519";

    private const int MaxHeaderBytes = 1024 * 1024;
    private const int MaxPostQuantumStanzas = 512;
    private const int MaxBodyLineChars = 64;
    private const int BodyLineBytes = 48;
    private static ReadOnlySpan<byte> Version => "age-encryption.org/v1"u8;
    private static ReadOnlySpan<byte> StanzaStart => "-> "u8;
    private static ReadOnlySpan<byte> MacStart => "--- "u8;
    private static ReadOnlySpan<byte> PostQuantumName => "mlkem768x25519"u8;

    /// <summary>Throws <see cref="AgeException"/> with the invalid text when the header is not well formed.</summary>
    public static AgeHeader Parse(ReadOnlySpan<byte> file)
    {
        var position = 0;
        if (!Version.SequenceEqual(NextLine(file, ref position)))
            throw Invalid();
        var stanzas = new List<AgeStanza>();
        while (true)
        {
            var lineStart = position;
            var line = NextLine(file, ref position);
            if (line.StartsWith(StanzaStart))
            {
                ReadStanza(file, line[StanzaStart.Length..], ref position, stanzas);
                continue;
            }
            if (!line.StartsWith(MacStart))
                throw Invalid();
            var text = line[MacStart.Length..];
            var mac = new byte[AgeBase64.IsValidLength(text.Length) ? AgeBase64.DecodedLength(text.Length) : 0];
            if (!AgeBase64.IsValidLength(text.Length) || !AgeBase64.TryDecode(text, mac))
                throw Invalid();
            return new AgeHeader(stanzas, mac, lineStart + 3, position);
        }
    }

    private static void ReadStanza(ReadOnlySpan<byte> file, ReadOnlySpan<byte> arguments, ref int position, List<AgeStanza> stanzas)
    {
        var count = 0;
        var first = default(ReadOnlySpan<byte>);
        var second = default(ReadOnlySpan<byte>);
        for (var rest = arguments; ; )
        {
            var space = rest.IndexOf((byte)' ');
            var token = space < 0 ? rest : rest[..space];
            if (token.IsEmpty)
                throw Invalid();
            if (count == 0)
                first = token;
            else if (count == 1)
                second = token;
            count++;
            if (space < 0)
                break;
            rest = rest[(space + 1)..];
        }
        var keep = first.SequenceEqual(PostQuantumName);
        var body = keep ? new ArrayBufferWriter<byte>() : null;
        Span<byte> decoded = stackalloc byte[BodyLineBytes];
        while (true)
        {
            var line = NextLine(file, ref position);
            if (line.Length > MaxBodyLineChars || !AgeBase64.IsValidLength(line.Length))
                throw Invalid();
            var written = decoded[..AgeBase64.DecodedLength(line.Length)];
            if (!AgeBase64.TryDecode(line, written))
                throw Invalid();
            body?.Write(written);
            if (written.Length < BodyLineBytes)
                break;
        }
        if (body is not null && stanzas.Count == MaxPostQuantumStanzas)
            throw Invalid();
        if (body is not null)
            stanzas.Add(new AgeStanza(count, count > 1 ? Encoding.ASCII.GetString(second) : string.Empty, body.WrittenSpan.ToArray()));
    }

    private static ReadOnlySpan<byte> NextLine(ReadOnlySpan<byte> file, ref int position)
    {
        var rest = file[position..];
        var end = rest.IndexOf((byte)'\n');
        if (end < 0)
            throw Invalid();
        var line = rest[..end];
        if (line.IndexOfAnyExceptInRange((byte)32, (byte)126) >= 0)
            throw Invalid();
        position += end + 1;
        if (position > MaxHeaderBytes)
            throw Invalid();
        return line;
    }

    private static AgeException Invalid() => new(AgeTexts.Invalid);
}
