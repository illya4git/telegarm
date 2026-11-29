import Toybox.Lang;
import Toybox.System;
import Toybox.Timer;
import Toybox.WatchUi;

// Screen flow + auth state machine on the watch side.
//
// Every screen is shown with switchToView, so the view stack stays one deep:
// BACK on a root screen exits the app, everything else is routed explicitly.
// Responses that arrive after the user moved on are dropped via `_step`.
class Flow {
    enum Step {
        STEP_BUSY,
        STEP_LOGIN,
        STEP_QR,
        STEP_ENTRY,
        STEP_READY,
        STEP_FOLDERS,
        STEP_CHATS,
        STEP_CHAT,
        STEP_ACTIONS,
        STEP_IMAGE
    }

    const QR_POLL_MS = 2000;
    const QR_MAX_NET_FAILS = 3;

    private var _api as Api;
    private var _step as Step = STEP_BUSY;
    private var _next as Method? = null;

    private var _qrView as QrView? = null;
    private var _qrTimer as Timer.Timer? = null;
    private var _qrVer as Number = -1;
    private var _qrFails as Number = 0;

    private var _codeTitle as String = "Login code";
    private var _hint as String? = null;
    private var _me as String = "";

    function initialize() {
        _api = new Api();
    }

    function initialView() as [WatchUi.Views] or [WatchUi.Views, WatchUi.InputDelegates] {
        var token = Prefs.token();
        if (token != null) {
            _resume(token);
            return [new StatusView("Telegarm", "Connecting...", null, false), new StatusDelegate(null, null)];
        }
        _step = STEP_LOGIN;
        return [loginMenu(), new PickDelegate(method(:onLoginPick), false)];
    }

    function shutdown() as Void {
        _stopQr();
        _stopPoll();
        _api.cancel();
    }

    // ------------------------------------------------------------- screens

    private function _show(view as WatchUi.Views, delegate as WatchUi.InputDelegates) as Void {
        WatchUi.switchToView(view, delegate, WatchUi.SLIDE_IMMEDIATE);
    }

    private function _busy(msg as String) as Void {
        _step = STEP_BUSY;
        _show(new StatusView("Telegarm", msg, null, false), new StatusDelegate(null, method(:showLogin)));
    }

    // Error screen: START runs `retry`, BACK returns to the login menu.
    private function _fail(retry as Method) as Void {
        _step = STEP_BUSY;
        _show(new StatusView("Error " + _api.lastCode, _api.lastMessage, "START: retry", true), new StatusDelegate(retry, method(:showLogin)));
    }

    private function _entry(title as String, mode as EntryView.Mode, secret as Boolean, onDone as Method) as Void {
        _step = STEP_ENTRY;
        var view = new EntryView(title, mode, secret);
        _show(view, new EntryDelegate(view, onDone, method(:showLogin)));
    }

    // Offers a value saved in app settings vs. typing it in.
    private function _choose(title as String, savedLabel as String, onPick as Method) as Void {
        _step = STEP_ENTRY;
        _show(Menus.make(title, [["Use saved", savedLabel, :saved], ["Enter manually", null, :manual]]),
            new PickDelegate(onPick, true));
    }

    private function loginMenu() as WatchUi.Menu2 {
        return Menus.make("Sign in", [["QR code", "Scan with phone", :qr], ["Phone", "Login code", :phone]]);
    }

    function showLogin() as Void {
        _stopQr();
        _api.cancel();
        _step = STEP_LOGIN;
        _show(loginMenu(), new PickDelegate(method(:onLoginPick), false));
    }

    // Signed in (after login or resume): straight to the last folder's chats.
    function showReady() as Void {
        _folder = Prefs.folder();
        _chatList = null;
        showChats();
        loadChats();
    }

    function readyMenu() as Void {
        _step = STEP_READY;
        _show(Menus.make(_me.length() > 0 ? _me : "Account", [["Log out", "End Telegram session", :logout]]),
            new PickDelegate(method(:onReadyPick), true));
    }

    function onReadyPick(id as Object) as Void {
        if (id == :logout) {
            logout();
        } else {
            showFolders();
        }
    }

    // The stored token was revoked (e.g. session terminated from another device).
    private function _signedOut() as Void {
        _stopPoll();
        _chatView = null;
        Prefs.setToken(null);
        _api.sid = null;
        _me = "";
        showLogin();
    }

    // ------------------------------------------------------ folders + chats
    //
    // Chat list of one folder (two-line ListView, more rows load on scroll);
    // BACK shows the folder list (All chats, the user's folders, Archive,
    // Account), BACK there exits. The chosen folder is remembered.

    const CHATS_PAGE = 10;
    // Chat rows kept at most, and free heap needed to load more (bytes).
    const MAX_CHATS = 80;
    const MIN_FREE_HEAP = 30000;
    const HISTORY_PAGE = 15;

    private var _folder as Number = Proto.FOLDER_ALL;
    private var _folders as Array<Array> = [] as Array<Array>; // Proto FolderRow
    private var _foldersView as ListView? = null;
    // Kept while a chat is open, so BACK returns to the same rows and focus.
    private var _chatList as ListView? = null;
    private var _chatsNext as Number? = null;
    private var _chatId as String = "";
    private var _chatView as ChatView? = null;

    function showChats() as Void {
        _step = STEP_CHATS;
        var view = _chatList;
        if (view == null) {
            view = new ListView("Telegarm", true);
            _chatList = view;
        }
        _show(view, new ListDelegate(view, method(:onChatPick), method(:showFolders), method(:moreChats)));
    }

    // (Re)loads the first page in place (fresh unread counts), with enough
    // rows to keep the focused one.
    function loadChats() as Void {
        var view = _chatList;
        if (view == null) {
            return;
        }
        var n = view.focus() + 4;
        n = n < CHATS_PAGE ? CHATS_PAGE : (n > 20 ? 20 : n);
        view.setLoading();
        _api.post(Proto.R_CHATS, { "f" => _folder, "o" => 0, "n" => n }, method(:onChats));
    }

    function onChats(code as Number, data as Dictionary) as Void {
        var view = _chatList;
        if (view == null || !_listOk(STEP_CHATS, view, code, data, "c")) {
            return;
        }
        // The proxy names the folder it listed (All if ours was deleted).
        var fi = data.get("fi");
        if (fi instanceof Number) {
            _folder = fi;
            Prefs.setFolder(fi);
        }
        var t = data.get("t");
        if (t instanceof String) {
            view.setTitle(t);
        }
        var rows = data["c"] as Array<Array>;
        _chatsNext = data.get("nx") as Number?;
        view.setRows(rows, _canMore(rows.size()));
        if (view.wantsMore()) {
            moreChats();
        }
    }

    function moreChats() as Void {
        var view = _chatList;
        var next = _chatsNext;
        if (_step != STEP_CHATS || view == null || next == null) {
            return;
        }
        view.setLoading();
        _api.post(Proto.R_CHATS, { "f" => _folder, "o" => next, "n" => CHATS_PAGE }, method(:onMoreChats));
    }

    function onMoreChats(code as Number, data as Dictionary) as Void {
        var view = _chatList;
        if (view == null || !_listOk(STEP_CHATS, view, code, data, "c")) {
            return;
        }
        var rows = data["c"] as Array<Array>;
        _chatsNext = data.get("nx") as Number?;
        view.appendRows(rows, _canMore(view.count() + rows.size()));
        if (view.wantsMore()) {
            moreChats();
        }
    }

    // More chats are offered while the proxy has them, under MAX_CHATS and
    // with heap to spare (rows stay in memory while a chat is open).
    private function _canMore(count as Number) as Boolean {
        return _chatsNext != null && count < MAX_CHATS && System.getSystemStats().freeMemory > MIN_FREE_HEAP;
    }

    function onChatPick(i as Number) as Void {
        if (i < 0) {
            loadChats(); // empty list after an error: retry
        } else {
            openChat(i);
        }
    }

    function showFolders() as Void {
        _step = STEP_FOLDERS;
        _chatList = null; // frees the rows; picking a folder starts fresh
        var view = new ListView("Folders", false);
        _foldersView = view;
        if (_folders.size() > 0) {
            view.setRows(_folderRows(), false);
            view.setFocus(_folderIndex());
            view.setLoading();
        }
        _show(view, new ListDelegate(view, method(:onFolderPick), null, null));
        _api.post(Proto.R_FOLDERS, {}, method(:onFolders));
    }

    function onFolders(code as Number, data as Dictionary) as Void {
        var view = _foldersView;
        if (view == null || !_listOk(STEP_FOLDERS, view, code, data, "f")) {
            return;
        }
        _folders = data["f"] as Array<Array>;
        view.setRows(_folderRows(), false);
        view.setFocus(_folderIndex());
    }

    // Folders as one-line rows (ChatRow shape), plus the Account entry.
    private function _folderRows() as Array<Array> {
        var rows = [] as Array<Array>;
        for (var i = 0; i < _folders.size(); i++) {
            rows.add([_folders[i][0], _folders[i][1], 0, "", 0]);
        }
        rows.add([-1, _me.length() > 0 ? "Account: " + _me : "Account", 0, "", 0]);
        return rows;
    }

    private function _folderIndex() as Number {
        for (var i = 0; i < _folders.size(); i++) {
            if (_folders[i][0] == _folder) {
                return i;
            }
        }
        return 0;
    }

    function onFolderPick(i as Number) as Void {
        if (i < 0) {
            showFolders(); // empty list after an error: retry
            return;
        }
        _foldersView = null;
        if (i >= _folders.size()) {
            readyMenu();
            return;
        }
        _folder = _folders[i][0] as Number;
        Prefs.setFolder(_folder);
        showChats();
        loadChats();
    }

    // True if a list response is for the screen still shown and usable;
    // otherwise shows the error in the list (or signs out). `key` = the
    // expected array field, which also rejects a stray response.
    private function _listOk(step as Step, view as ListView, code as Number, data as Dictionary, key as String) as Boolean {
        if (_step != step) {
            return false;
        }
        var e = _api.check(code, data);
        if (e == Proto.ERR_TOKEN) {
            _signedOut();
            return false;
        }
        if (e != Api.OK) {
            view.setError(_api.lastMessage);
            return false;
        }
        return data.get(key) instanceof Array;
    }

    // ---------------------------------------------------------------- chat

    // The open chat polls its newest page every POLL_MS (merged in place).
    // One history request at a time: a poll is skipped while another is in
    // flight, and a request for older messages supersedes a running poll.
    const POLL_MS = 10000;
    enum HistoryReq {
        REQ_NONE,
        REQ_NEWEST,
        REQ_OLDER,
        REQ_POLL
    }
    private var _historyReq as HistoryReq = REQ_NONE;
    private var _pollTimer as Timer.Timer? = null;

    function openChat(i as Number) as Void {
        var row = (_chatList as ListView).row(i);
        _chatId = row[0] as String;
        var view = new ChatView(row[1] as String);
        _chatView = view;
        showChat();
        _historyReq = REQ_NEWEST;
        view.setLoading(true);
        _api.post(Proto.R_HISTORY, { "c" => _chatId, "n" => HISTORY_PAGE }, method(:onHistory));
        var timer = new Timer.Timer();
        _pollTimer = timer;
        timer.start(method(:poll), POLL_MS, true);
    }

    // Shows the open chat (again, e.g. after the action menu) in its last state.
    function showChat() as Void {
        var view = _chatView;
        if (view == null) {
            return;
        }
        _step = STEP_CHAT;
        _show(view, new ChatDelegate(view, method(:loadOlder), method(:showActions), method(:closeChat)));
    }

    function loadOlder() as Void {
        var view = _chatView;
        if (view == null) {
            return;
        }
        var cursor = view.olderCursor();
        if (cursor == null) {
            return;
        }
        _historyReq = REQ_OLDER;
        view.setLoading(true);
        _api.post(Proto.R_HISTORY, { "c" => _chatId, "o" => cursor, "n" => HISTORY_PAGE }, method(:onHistory));
    }

    // Timer: fetch the newest page quietly, unless busy or not on the chat screen.
    function poll() as Void {
        var view = _chatView;
        if (_step != STEP_CHAT || view == null || _historyReq != REQ_NONE || view.isLoading()) {
            return;
        }
        _historyReq = REQ_POLL;
        _api.post(Proto.R_HISTORY, { "c" => _chatId, "n" => HISTORY_PAGE }, method(:onHistory));
    }

    // Applied while the chat is open, also behind the action menu.
    function onHistory(code as Number, data as Dictionary) as Void {
        var req = _historyReq;
        _historyReq = REQ_NONE;
        var view = _chatView;
        if (view == null) {
            return;
        }
        var e = _api.check(code, data);
        if (e == Proto.ERR_TOKEN) {
            _signedOut();
            return;
        }
        var rows = data.get("m");
        if (e != Api.OK || !(rows instanceof Array)) {
            if (req != REQ_POLL) { // a failed poll just waits for the next one
                view.setError(_api.lastMessage);
            }
            return;
        }
        var next = data.get("nx") as Number?;
        if (req == REQ_OLDER) {
            view.prependRows(rows as Array<Array>, next);
        } else if (req == REQ_POLL) {
            view.mergeNewest(rows as Array<Array>, next);
        } else {
            view.setRows(rows as Array<Array>, next);
        }
    }

    // START on a selected message: the actions it supports (read-only so far).
    function showActions() as Void {
        var view = _chatView;
        var row = view != null ? view.selectedRow() : null;
        if (row == null) {
            return;
        }
        var items = [] as Array<Array>;
        if (((row[4] as Number) & Proto.FLAG_IMAGE) != 0) {
            items.add(["View image", null, :image]);
        }
        if (items.size() == 0) {
            items.add(["No actions", "for this message", :none]);
        }
        _step = STEP_ACTIONS;
        _show(Menus.make("Message", items), new PickDelegate(method(:onActionPick), true));
    }

    function onActionPick(id as Object) as Void {
        if (id == :image) {
            viewImage();
        } else {
            showChat(); // :none and :back: back to the selection
        }
    }

    // ------------------------------------------------------- image preview
    //
    // The proxy renders a dithered, screen-filling preview and sends its
    // pixels as text in pages (/p, then /pp by key and offset) over the normal
    // JSON channel, so no image service ever sees it. ImageView decodes a page
    // while the next one downloads; at most one page is fetched ahead.

    // Free heap needed before asking for a preview: the 8-colour 208 px bitmap
    // (~30 KB, measured) plus two pages of pixel text and a response being parsed.
    const PREVIEW_MIN_HEAP = 48000;
    private var _imageView as ImageView? = null;
    private var _previewKey as String = "";
    private var _previewNext as Number? = null;
    private var _previewBusy as Boolean = false; // a page request is in flight

    function viewImage() as Void {
        var chat = _chatView;
        var row = chat != null ? chat.selectedRow() : null;
        if (row == null) {
            showChat();
            return;
        }
        var view = new ImageView();
        _imageView = view;
        _step = STEP_IMAGE;
        _show(view, new ImageDelegate(method(:closeImage)));
        // Make room: the chat's emoji fonts reload on return; the chat list
        // rows (kept for BACK) are reloaded then too.
        Rich.reset();
        if (System.getSystemStats().freeMemory < PREVIEW_MIN_HEAP) {
            _chatList = null;
        }
        if (System.getSystemStats().freeMemory < PREVIEW_MIN_HEAP) {
            view.setError("Not enough memory");
            return;
        }
        _previewNext = null;
        _previewBusy = true;
        var size = System.getDeviceSettings().screenWidth;
        _mStart = System.getTimer();
        _mReq = _mStart;
        System.println("[img] start, free=" + System.getSystemStats().freeMemory + " timer=" + _mStart);
        _api.post(Proto.R_PREVIEW, { "c" => _chatId, "m" => row[0], "s" => size }, method(:onPreview));
    }

    // MEASUREMENT (temporary): when "View image" was picked / the pending page was requested.
    private var _mStart as Number = 0;
    private var _mReq as Number = 0;

    function onPreview(code as Number, data as Dictionary) as Void {
        var view = _imageView;
        if (!_imageOk(view, code, data)) {
            return;
        }
        var k = data.get("k");
        var w = data.get("w");
        var h = data.get("h");
        if (!(k instanceof String) || !(w instanceof Number) || !(h instanceof Number)) {
            (view as ImageView).setError("Bad preview");
            return;
        }
        _previewKey = k;
        (view as ImageView).begin(w, h);
        (view as ImageView).setOnNeed(method(:previewNeed));
        _previewData(view as ImageView, data);
    }

    function onPreviewPage(code as Number, data as Dictionary) as Void {
        var view = _imageView;
        if (_imageOk(view, code, data)) {
            _previewData(view as ImageView, data);
        }
    }

    private function _previewData(view as ImageView, data as Dictionary) as Void {
        _previewBusy = false;
        var now = System.getTimer();
        System.println("[img] page: net=" + (now - _mReq) + "ms chars=" + (data["d"] as String).length()
            + " at=" + (now - _mStart) + "ms queued=" + view.queued() + " free=" + System.getSystemStats().freeMemory);
        view.addPage(data["d"] as String);
        var nx = data.get("nx");
        _previewNext = nx instanceof Number ? nx : null;
        previewNeed();
    }

    // Fetches the next page while at most one is waiting to be decoded (also
    // called by ImageView after each decoded page).
    function previewNeed() as Void {
        var view = _imageView;
        var next = _previewNext;
        if (_step != STEP_IMAGE || view == null || next == null || _previewBusy || view.queued() > 1) {
            return;
        }
        _previewBusy = true;
        _mReq = System.getTimer();
        _api.post(Proto.R_PREVIEW_PAGE, { "k" => _previewKey, "o" => next }, method(:onPreviewPage));
    }

    // True if a preview response is for the image screen still shown and has
    // pixel data; otherwise shows the error (or signs out).
    private function _imageOk(view as ImageView?, code as Number, data as Dictionary) as Boolean {
        if (_step != STEP_IMAGE || view == null) {
            return false;
        }
        var e = _api.check(code, data);
        if (e == Proto.ERR_TOKEN) {
            _signedOut();
            return false;
        }
        if (e != Api.OK || !(data.get("d") instanceof String)) {
            view.setError(_api.lastMessage);
            return false;
        }
        return true;
    }

    function closeImage() as Void {
        _api.cancel(); // drop a page still on its way
        _imageView = null;
        _previewNext = null;
        showChat(); // the selection is kept
    }

    function closeChat() as Void {
        _stopPoll();
        _chatView = null;
        _historyReq = REQ_NONE;
        Rich.reset(); // free the chat's emoji font pages
        _api.cancel();
        showChats();
        loadChats();
    }

    private function _stopPoll() as Void {
        var timer = _pollTimer;
        if (timer != null) {
            timer.stop();
        }
        _pollTimer = null;
    }

    // -------------------------------------------------------------- resume

    private function _resume(token as String) as Void {
        _step = STEP_BUSY;
        _api.sid = null;
        _api.post(Proto.R_SESSION_RESUME, { "t" => token }, method(:onResume));
    }

    function retryResume() as Void {
        var token = Prefs.token();
        if (token == null) {
            showLogin();
            return;
        }
        _busy("Connecting...");
        _resume(token);
    }

    function onResume(code as Number, data as Dictionary) as Void {
        var e = _api.check(code, data);
        if (e == Api.OK) {
            _api.sid = data["sid"] as String;
            _me = _str(data.get("me"));
            showReady();
        } else if (e == Proto.ERR_TOKEN) {
            Prefs.setToken(null);
            showLogin();
        } else {
            _fail(method(:retryResume));
        }
    }

    // ------------------------------------------------------- new session

    function onLoginPick(id as Symbol) as Void {
        _open(id == :qr ? method(:startQr) : method(:askPhone));
    }

    private function _open(next as Method) as Void {
        _busy("Connecting...");
        _next = next;
        _api.sid = null;
        _api.post(Proto.R_SESSION_OPEN, {}, method(:onOpen));
    }

    function onOpen(code as Number, data as Dictionary) as Void {
        if (_api.check(code, data) != Api.OK) {
            _fail(method(:showLogin));
            return;
        }
        _api.sid = data["sid"] as String;
        var next = _next;
        _next = null;
        if (next != null) {
            next.invoke();
        }
    }

    // Common handler for every auth response that succeeded.
    private function _onAuthState(data as Dictionary) as Void {
        var st = data["st"];
        if (st == Proto.ST_READY) {
            var t = data["t"];
            if (t instanceof String) {
                Prefs.setToken(t);
            }
            _me = _str(data.get("me"));
            showReady();
        } else if (st == Proto.ST_CODE_WAIT) {
            var ty = data["ty"];
            _codeTitle = ty == Proto.CODE_APP ? "Code from Telegram" : ty == Proto.CODE_SMS ? "Code from SMS" : "Login code";
            askCode();
        } else if (st == Proto.ST_PASSWORD_WAIT) {
            var h = data["h"];
            _hint = h instanceof String ? h : null;
            askPassword();
        } else {
            showLogin();
        }
    }

    // ------------------------------------------------------------------ QR

    function startQr() as Void {
        _step = STEP_QR;
        _qrVer = -1;
        _qrFails = 0;
        var view = new QrView();
        _qrView = view;
        _show(view, new QrDelegate(method(:showLogin)));
        pollQr();
    }

    function pollQr() as Void {
        if (_step != STEP_QR) {
            return;
        }
        _api.post(Proto.R_AUTH_QR, _qrVer >= 0 ? { "v" => _qrVer } : {}, method(:onQr));
    }

    function onQr(code as Number, data as Dictionary) as Void {
        if (_step != STEP_QR) {
            return;
        }
        var e = _api.check(code, data);
        if (e == Api.NET && _qrFails < QR_MAX_NET_FAILS) {
            _qrFails++;
            _scheduleQr();
            return;
        }
        if (e != Api.OK) {
            _stopQr();
            _fail(method(:showLogin));
            return;
        }
        _qrFails = 0;
        if (data["st"] == Proto.ST_QR_WAIT) {
            var rows = data["r"];
            var view = _qrView;
            if (rows instanceof Array && view != null) {
                _qrVer = data["v"] as Number;
                view.setMatrix(data["n"] as Number, rows as Array<String>);
            }
            _scheduleQr();
            return;
        }
        _stopQr();
        _onAuthState(data);
    }

    private function _scheduleQr() as Void {
        var timer = _qrTimer;
        if (timer == null) {
            timer = new Timer.Timer();
            _qrTimer = timer;
        }
        timer.start(method(:pollQr), QR_POLL_MS, false);
    }

    private function _stopQr() as Void {
        var timer = _qrTimer;
        if (timer != null) {
            timer.stop();
        }
        _qrTimer = null;
        _qrView = null;
    }

    // --------------------------------------------------------------- phone

    function askPhone() as Void {
        var saved = Prefs.phone();
        if (saved.length() > 0) {
            _choose("Phone", saved, method(:onPhoneSource));
        } else {
            enterPhone();
        }
    }

    function onPhoneSource(id as Symbol) as Void {
        if (id == :saved) {
            onPhoneEntered(Prefs.phone());
        } else if (id == :manual) {
            enterPhone();
        } else {
            showLogin();
        }
    }

    function enterPhone() as Void {
        _entry("Phone number", EntryView.MODE_PHONE, false, method(:onPhoneEntered));
    }

    function onPhoneEntered(phone as String) as Void {
        _busy("Sending code...");
        _api.post(Proto.R_AUTH_PHONE, { "p" => phone }, method(:onPhoneSent));
    }

    function onPhoneSent(code as Number, data as Dictionary) as Void {
        var e = _api.check(code, data);
        if (e == Api.OK) {
            _onAuthState(data);
        } else {
            _fail(e == Proto.ERR_PHONE_INVALID ? method(:askPhone) : method(:showLogin));
        }
    }

    // ---------------------------------------------------------------- code

    function askCode() as Void {
        _entry(_codeTitle, EntryView.MODE_DIGITS, false, method(:onCodeEntered));
    }

    function onCodeEntered(c as String) as Void {
        _busy("Checking code...");
        _api.post(Proto.R_AUTH_CODE, { "c" => c }, method(:onCodeChecked));
    }

    function onCodeChecked(code as Number, data as Dictionary) as Void {
        var e = _api.check(code, data);
        if (e == Api.OK) {
            _onAuthState(data);
        } else {
            _fail(e == Proto.ERR_CODE_INVALID ? method(:askCode) : method(:showLogin));
        }
    }

    // ------------------------------------------------------------ password

    function askPassword() as Void {
        if (Prefs.password().length() > 0) {
            _choose("2FA password", "From settings", method(:onPasswordSource));
        } else {
            enterPassword();
        }
    }

    function onPasswordSource(id as Symbol) as Void {
        if (id == :saved) {
            onPasswordEntered(Prefs.password());
        } else if (id == :manual) {
            enterPassword();
        } else {
            showLogin();
        }
    }

    function enterPassword() as Void {
        var hint = _hint;
        _entry(hint != null ? "Hint: " + hint : "2FA password", EntryView.MODE_TEXT, true, method(:onPasswordEntered));
    }

    function onPasswordEntered(pw as String) as Void {
        _busy("Checking password...");
        _api.post(Proto.R_AUTH_PASSWORD, { "pw" => pw }, method(:onPasswordChecked));
    }

    function onPasswordChecked(code as Number, data as Dictionary) as Void {
        var e = _api.check(code, data);
        if (e == Api.OK) {
            _onAuthState(data);
        } else {
            _fail(e == Proto.ERR_PASSWORD_INVALID ? method(:askPassword) : method(:showLogin));
        }
    }

    // -------------------------------------------------------------- logout

    function logout() as Void {
        _busy("Logging out...");
        _api.post(Proto.R_AUTH_LOGOUT, {}, method(:onLogout));
    }

    function onLogout(code as Number, data as Dictionary) as Void {
        var e = _api.check(code, data);
        if (e == Api.OK || e == Proto.ERR_TOKEN) {
            Prefs.setToken(null);
            _api.sid = null;
            _me = "";
            showLogin();
        } else if (e == Proto.ERR_SESSION) {
            // Proxy session idled out: resume, then the user can log out again.
            retryResume();
        } else {
            _step = STEP_BUSY;
            _show(new StatusView("Error " + _api.lastCode, _api.lastMessage, "START: retry", true),
                new StatusDelegate(method(:logout), method(:showFolders)));
        }
    }

    // ---------------------------------------------------------------- misc

    private function _str(v as Object?) as String {
        return v instanceof String ? v : "";
    }
}
