using Dg.Core.Json;

namespace Dg.Daemon.Wire;

public static class RelayWire
{
    public static bool IsRelayType(string type) =>
        type
            is PwExtFormat.BrowserRequestType
                or PwExtFormat.BrowserResultType
                or PwExtFormat.BrowserCancelType
                or ProtoFormat.BrowserRequestType
                or ProtoFormat.BrowserResultType
                or ProtoFormat.BrowserProgressType
                or InboxFormat.BrowserRequestType
                or InboxFormat.BrowserResultType;

    public static bool IsInbound(string type) =>
        type is PwExtFormat.BrowserResultType or ProtoFormat.BrowserResultType or ProtoFormat.BrowserProgressType or InboxFormat.BrowserResultType;

    public static WireResult<JsValue> Validate(string type, JsValue frame, string path)
    {
        ArgumentNullException.ThrowIfNull(type);
        ArgumentNullException.ThrowIfNull(frame);
        ArgumentNullException.ThrowIfNull(path);
        var error = type switch
        {
            PwExtFormat.BrowserRequestType => PwExtFormat.BrowserRequestError(frame, path),
            PwExtFormat.BrowserResultType => PwExtFormat.BrowserResultError(frame, path),
            PwExtFormat.BrowserCancelType => PwExtFormat.BrowserCancelError(frame, path),
            ProtoFormat.BrowserRequestType or ProtoFormat.BrowserResultType or ProtoFormat.BrowserProgressType => ProtoFormat.FrameError(type, frame, path),
            InboxFormat.BrowserRequestType or InboxFormat.BrowserResultType => InboxFormat.FrameError(type, frame, path),
            _ => "not a relay frame",
        };
        return error is null ? WireResult<JsValue>.Ok(frame) : WireResult<JsValue>.Fail(error);
    }
}
