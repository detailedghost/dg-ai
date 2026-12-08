using System.Text.Json;

namespace Dg.Phone.Tests.Crypto;

internal static class PhoneFixtures
{
    private static readonly string Root = FindRoot();

    public static JsonDocument Load(string name) =>
        JsonDocument.Parse(File.ReadAllText(Path.Combine(Root, name)));

    public static byte[] Bytes(this JsonElement element, string property) =>
        Convert.FromHexString(element.GetProperty(property).GetString()!);

    public static string Text(this JsonElement element, string property) =>
        element.GetProperty(property).GetString()!;

    private static string FindRoot()
    {
        for (
            var dir = new DirectoryInfo(AppContext.BaseDirectory);
            dir is not null;
            dir = dir.Parent
        )
        {
            var candidate = Path.Combine(
                dir.FullName,
                "pkg",
                "common",
                "fixtures",
                "phone",
                "nip44"
            );
            if (Directory.Exists(candidate))
                return candidate;
        }
        throw new DirectoryNotFoundException(
            "pkg/common/fixtures/phone/nip44 not found above the test assembly"
        );
    }
}
