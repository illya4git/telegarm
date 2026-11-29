import Toybox.Application;
import Toybox.Lang;

// App settings (editable in Garmin Connect, defaults baked from .env) and
// the long-term token store. Nothing here ever leaves the watch except the
// token, which is sent only to the configured proxy.
module Prefs {
    const TOKEN_KEY = "tok";
    const FOLDER_KEY = "fld";

    function str(key as String) as String {
        var v = Application.Properties.getValue(key);
        return v instanceof String ? v : "";
    }

    function proxyUrl() as String {
        var url = str("proxyUrl");
        while (url.length() > 0 && (url.substring(url.length() - 1, url.length()) as String).equals("/")) {
            url = url.substring(0, url.length() - 1) as String;
        }
        return url;
    }

    function clientKey() as String { return str("clientKey"); }
    function phone() as String { return str("phone"); }
    function password() as String { return str("password"); }

    function token() as String? {
        var t = Application.Storage.getValue(TOKEN_KEY);
        return t instanceof String ? t : null;
    }

    // Folder whose chats are shown on start (Proto.FOLDER_*, or a Telegram folder id).
    function folder() as Number {
        var f = Application.Storage.getValue(FOLDER_KEY);
        return f instanceof Number ? f : Proto.FOLDER_ALL;
    }

    function setFolder(f as Number) as Void {
        Application.Storage.setValue(FOLDER_KEY, f);
    }

    function setToken(t as String?) as Void {
        if (t == null) {
            Application.Storage.deleteValue(TOKEN_KEY);
        } else {
            Application.Storage.setValue(TOKEN_KEY, t);
        }
    }
}
