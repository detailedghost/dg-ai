using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Cryptography;

namespace Dg.Daemon.Crypto;

[SupportedOSPlatform("windows")]
internal static unsafe partial class Dpapi
{
    private const uint UiForbidden = 0x1;

    public static byte[] Protect(ReadOnlySpan<byte> plaintext) => Transform(plaintext, protect: true);

    public static byte[] Unprotect(ReadOnlySpan<byte> blob) => Transform(blob, protect: false);

    private static byte[] Transform(ReadOnlySpan<byte> input, bool protect)
    {
        fixed (byte* pointer = input)
        {
            var source = new DataBlob { Length = (uint)input.Length, Data = pointer };
            DataBlob result = default;
            var ok = protect
                ? CryptProtectData(ref source, null, null, 0, 0, UiForbidden, ref result)
                : CryptUnprotectData(ref source, null, null, 0, 0, UiForbidden, ref result);
            if (!ok)
                throw new CryptographicException(Marshal.GetLastPInvokeError());
            try
            {
                return new ReadOnlySpan<byte>(result.Data, (int)result.Length).ToArray();
            }
            finally
            {
                CryptographicOperations.ZeroMemory(new Span<byte>(result.Data, (int)result.Length));
                LocalFree(result.Data);
            }
        }
    }

    [LibraryImport("crypt32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool CryptProtectData(ref DataBlob dataIn, char* description, DataBlob* entropy, nint reserved, nint prompt, uint flags, ref DataBlob dataOut);

    [LibraryImport("crypt32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool CryptUnprotectData(ref DataBlob dataIn, char* description, DataBlob* entropy, nint reserved, nint prompt, uint flags, ref DataBlob dataOut);

    [LibraryImport("kernel32.dll")]
    private static partial nint LocalFree(void* memory);

    [StructLayout(LayoutKind.Sequential)]
    private struct DataBlob
    {
        public uint Length;
        public byte* Data;
    }
}
