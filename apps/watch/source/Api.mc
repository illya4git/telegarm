import Toybox.Communications;
import Toybox.Lang;
import Toybox.System;

// Thin JSON-over-HTTPS client for the proxy. One request in flight at a time:
// the Flow is strictly sequential, and serializing keeps the heap flat.
class Api {
    // Result codes for `check()`: 0 = ok, > 0 = Proto.ERR_*, NET = transport failure.
    static const OK = 0;
    static const NET = -1;
    // Local "no proxy URL" code passed to callbacks; outside the range of
    // Connect IQ's own negative codes (which go down to about -1005).
    static const NO_URL = -90001;

    var sid as String? = null;
    // Human-readable reason and code of the last failure (for the status screen).
    var lastMessage as String = "";
    var lastCode as Number = 0;

    private var _cb as Method? = null;
    private var _path as String = "";

    function initialize() {}

    // Sends `body` to `path`; `cb` receives (code as Number, data as Dictionary).
    // `data` is {} when the response had no JSON object body.
    function post(path as String, body as Dictionary, cb as Method) as Void {
        var url = Prefs.proxyUrl();
        if (url.length() == 0) {
            lastMessage = "Set proxy URL in app settings";
            cb.invoke(NO_URL, {});
            return;
        }
        _cb = cb;
        _path = path;
        var headers = {
            "Content-Type" => Communications.REQUEST_CONTENT_TYPE_JSON,
            Proto.HDR_CLIENT_KEY => Prefs.clientKey(),
            Proto.HDR_VERSION => Proto.VERSION.toString()
        };
        var s = sid;
        if (s != null) {
            headers[Proto.HDR_SESSION] = s;
        }
        Communications.makeWebRequest(url + path, body as Dictionary<Object, Object>, {
            :method => Communications.HTTP_REQUEST_METHOD_POST,
            :headers => headers,
            :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON
        }, method(:onResponse));
    }

    // Drops any pending callback (e.g. the screen that asked has gone away).
    function cancel() as Void {
        _cb = null;
    }

    function onResponse(code as Number, data as Dictionary or String or Null) as Void {
        var cb = _cb;
        _cb = null;
        // Debug trace (simulator console / device log). Never prints t or sid.
        var d = data instanceof Dictionary ? data : {};
        System.println("[api] " + _path + " -> " + code + " st=" + d.get("st") + " e=" + d.get("e") + " m=" + d.get("m")
            + (cb == null ? " (dropped)" : ""));
        if (cb != null) {
            cb.invoke(code, data instanceof Dictionary ? data : {});
        }
    }

    // Classifies a response: OK, a Proto.ERR_* code, or NET. Sets lastMessage.
    function check(code as Number, data as Dictionary) as Number {
        if (code == 200) {
            var e = data.get("e");
            if (!(e instanceof Number)) {
                return OK;
            }
            var m = data.get("m");
            var msg = "Unknown error";
            if (m instanceof String && m.length() > 0) {
                msg = m;
            }
            var w = data.get("w");
            if (w instanceof Number) {
                msg += " (" + w.toString() + "s)";
            }
            lastMessage = msg;
            lastCode = e;
            return e;
        }
        lastCode = code;
        if (code != NO_URL) { // message already set by post()
            lastMessage = describe(code);
        }
        return NET;
    }

    static function describe(code as Number) as String {
        switch (code) {
            case Communications.BLE_CONNECTION_UNAVAILABLE:
                return "Phone not connected";
            case Communications.NETWORK_REQUEST_TIMED_OUT:
                return "Request timed out";
            case Communications.NETWORK_RESPONSE_OUT_OF_MEMORY:
            case Communications.NETWORK_RESPONSE_TOO_LARGE:
                return "Response too large";
            case Communications.INVALID_HTTP_BODY_IN_NETWORK_RESPONSE:
                return "Bad proxy response";
            case Communications.SECURE_CONNECTION_REQUIRED:
                return "Proxy URL must be HTTPS";
        }
        if (code > 0) {
            return "HTTP " + code;
        }
        return "Network error " + code;
    }
}
