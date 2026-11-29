import Toybox.Communications;
import Toybox.Lang;
import Toybox.System;

// Thin JSON-over-HTTPS client for the proxy. One callback at a time: a new
// post() supersedes a pending one, whose response is then dropped.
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
    private var _body as Dictionary = {};
    // Transparent re-login: the original call parked while /s/resume runs.
    private var _retrying as Boolean = false;
    private var _origCb as Method? = null;
    private var _origPath as String = "";
    private var _origBody as Dictionary = {};
    // Requests sent and not answered yet (> 1 only when a screen moved on).
    private var _inFlight as Number = 0;

    function initialize() {}

    // Sends `body` to `path`; `cb` receives (code as Number, data as Dictionary).
    // `data` is {} when the response had no JSON object body.
    //
    // If the proxy session has expired (idle timeout, proxy restart) and a
    // token is stored, the session is resumed and the call retried once,
    // without the caller noticing.
    function post(path as String, body as Dictionary, cb as Method) as Void {
        _retrying = false;
        _origCb = null;
        _send(path, body, cb);
    }

    private function _send(path as String, body as Dictionary, cb as Method) as Void {
        var url = Prefs.proxyUrl();
        if (url.length() == 0) {
            lastMessage = "Set proxy URL in app settings";
            cb.invoke(NO_URL, {});
            return;
        }
        _cb = cb;
        _path = path;
        _body = body;
        _inFlight++;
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
        _origCb = null;
    }

    function onResponse(code as Number, data as Dictionary or String or Null) as Void {
        // A newer request was sent while this one was running: this response
        // answers the superseded one (responses arrive in order), so it must
        // not reach the newer request's callback.
        _inFlight--;
        if (_inFlight > 0) {
            System.println("[api] response of a superseded request dropped");
            return;
        }
        var cb = _cb;
        _cb = null;
        // Debug trace (simulator console / device log file): path, status and
        // protocol error only. Never content: `m` is the error text in error
        // responses but the message list in history responses, and t/sid are
        // secrets.
        var d = data instanceof Dictionary ? data : {};
        var e = d.get("e");
        System.println("[api] " + _path + " -> " + code + " st=" + d.get("st") + " e=" + e
            + (e != null ? " m=" + d.get("m") : "") + (cb == null ? " (dropped)" : ""));
        if (cb == null) {
            return;
        }
        var token = Prefs.token();
        if (!_retrying && code == 200 && d.get("e") == Proto.ERR_SESSION && token != null
            && !_path.equals(Proto.R_SESSION_OPEN) && !_path.equals(Proto.R_SESSION_RESUME)) {
            _retrying = true;
            _origCb = cb;
            _origPath = _path;
            _origBody = _body;
            sid = null;
            _send(Proto.R_SESSION_RESUME, { "t" => token }, method(:onAutoResume));
            return;
        }
        cb.invoke(code, d);
    }

    function onAutoResume(code as Number, data as Dictionary) as Void {
        var cb = _origCb;
        _origCb = null;
        if (cb == null) {
            return;
        }
        var s = data.get("sid");
        if (code == 200 && data.get("e") == null && s instanceof String) {
            sid = s;
            _send(_origPath, _origBody, cb);
        } else {
            // e.g. ERR_TOKEN: the caller handles it like any other error.
            cb.invoke(code, data);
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
