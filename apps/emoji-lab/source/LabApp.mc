import Toybox.Application;
import Toybox.Communications;
import Toybox.Graphics;
import Toybox.Lang;
import Toybox.System;
import Toybox.Time;
import Toybox.Timer;
import Toybox.WatchUi;

// Shows the real ListView / ChatView with canned data (emoji from many font
// pages, tags, reactions, replies) and logs heap use, so rendering can be
// checked without a proxy.
//
//   chat list ─START─▶ chat (START: log heap) ─BACK─▶ chat list
//   chat list ─BACK──▶ folder list ─START─▶ chat list, BACK exits
//   scrolling to the end of the chat list appends canned rows (paging).
//   chat: select a message, START → the real ImageView, pixel pages from a
//   local server answering /p and /pp like the proxy: apps/proxy/scripts/
//   lab-preview.ts (needs "Use Device HTTPS Requirements" off in the simulator).
const LAB_PREVIEW_URL = "http://127.0.0.1:8099";

class LabApp extends Application.AppBase {
    private var _list as ListView? = null;
    private var _pages as Number = 0;

    function initialize() {
        AppBase.initialize();
    }

    function getInitialView() as [WatchUi.Views] or [WatchUi.Views, WatchUi.InputDelegates] {
        var view = listView();
        return [view, new ListDelegate(view, method(:openChat), method(:showFolders), method(:more))];
    }

    // ---------------------------------------------------------- chat list

    private function listView() as ListView {
        var view = new ListView("Emoji lab " + e(1089), true);
        _list = view;
        _pages = 0;
        view.setRows(chatRows(), true);
        return view;
    }

    function showList() as Void {
        var view = _list;
        if (view == null) {
            view = listView();
        }
        WatchUi.switchToView(view, new ListDelegate(view, method(:openChat), method(:showFolders), method(:more)), WatchUi.SLIDE_IMMEDIATE);
    }

    // Paging: appends canned rows (three pages, then the list is complete).
    function more() as Void {
        var view = _list as ListView;
        _pages++;
        var rows = [] as Array<Array>;
        for (var i = 0; i < 5; i++) {
            var k = _pages * 10 + i;
            rows.add([k.toString(), "Group " + k + " " + e(k * 41 % 1900), i, "Bob: " + t("[photo]") + " page " + _pages, i % 2 == 0 ? 0 : Proto.FLAG_MUTED]);
        }
        view.appendRows(rows, _pages < 3);
        var s = System.getSystemStats();
        System.println("[lab] page " + _pages + "; rows=" + view.count() + " used=" + s.usedMemory + " free=" + s.freeMemory);
    }

    private function chatRows() as Array<Array> {
        return [
            ["1", "Alice " + e(0), 2, "Great " + e(1089) + " also the rocket launch " + e(999) + " is today", 0],
            ["2", "Family " + e(1902) + e(143), 128, "Mom: " + t("[voice 0:12]"), 0],
            ["3", "Telegarm dev chat with a very long title", 5, "You: " + t("[file: quarterly-report-final-v2.pdf]"), Proto.FLAG_MUTED],
            ["4", "Bob", 0, "Done " + e(1557) + " thinking " + e(35) + " about the cat " + e(580), Proto.FLAG_PINNED],
            ["5", "Saved Messages", 0, "", 0],
            ["6", "Слава Україні " + e(1902), 1, "Олена: дякую " + e(212), 0],
            ["7", "Running club " + e(1557), 0, "Bob: " + t("[sticker " + e(7) + "]"), Proto.FLAG_MUTED]
        ] as Array<Array>;
    }

    // ---------------------------------------------------------- folders

    function showFolders() as Void {
        _list = null;
        var view = new ListView("Folders", false);
        view.setRows([
            [0, "All chats", 0, "", 0],
            [7, "Work " + e(1557), 0, "", 0],
            [8, "Family " + e(1902), 0, "", 0],
            [1, "Archive", 0, "", 0],
            [-1, "Account: Lab User", 0, "", 0]
        ] as Array<Array>, false);
        view.setFocus(1);
        WatchUi.switchToView(view, new ListDelegate(view, method(:pickFolder), null, null), WatchUi.SLIDE_IMMEDIATE);
    }

    function pickFolder(i as Number) as Void {
        showList();
    }

    // ------------------------------------------------------------- chat

    function openChat(i as Number) as Void {
        var now = Time.now().value();
        var rows = [
            [1, "Alice", "Morning! " + e(0) + " Coffee? " + e(836), now - 3600, 0],
            [2, "", "Sure " + e(197) + e(197) + " see you at 9", now - 3500, Proto.FLAG_OUT],
            [3, "Alice", "Great " + e(1089) + e(1089) + e(1089) + " also the rocket launch " + e(999) + " is today", now - 3400, 0],
            [4, "Alice", e(7) + e(7) + e(7), now - 3390, 0],
            [5, "", "Слава Україні " + e(1902) + " " + e(143) + " дякую " + e(212), now - 120, Proto.FLAG_OUT],
            [6, "Bob", "Done " + e(1557) + " thinking " + e(35) + " about the cat " + e(580) + " and " + e(1079) + " " + e(229) + " " + e(95), now - 60, 0]
        ] as Array<Array>;
        var view = new ChatView((_list as ListView).row(i)[1] as String);
        // Proxy notes (tag markers), incl. one wrapping over two lines.
        rows.add([7, "Bob", t("[fwd]") + " " + t("[photo]") + " look at this", now - 50, 0]);
        rows.add([8, "Bob", t("[voice 0:12]"), now - 40, 0]);
        rows.add([9, "", t("[file: quarterly-report-final-v2.pdf]") + " here " + e(197), now - 30, Proto.FLAG_OUT]);
        rows.add([10, "Bob", t("[sticker " + e(7) + "]"), now - 20, 0]);
        // Reactions (row[5]): counts, own ones tag-marked, one wrapping over two lines.
        rows[1].add(t(e(197)));
        rows[2].add(e(197) + "3 " + t(e(1089)) + " " + e(580) + "12");
        rows.add([11, "Alice", "Who is in for Friday?", now - 10, 0,
            e(197) + "24 " + t(e(0) + "5") + " " + e(1089) + "3 " + e(999) + "2 " + e(35) + " " + e(1557) + " +3"]);
        // Replies (row[6] = [name, text, flags]): to text, to a tagged note, own, long quote cut.
        rows.add([12, "Bob", "Me! " + e(197), now - 8, 0, "", ["Alice", "Who is in for Friday?", 0]]);
        rows.add([13, "", "Nice shot", now - 6, Proto.FLAG_OUT, "", ["Bob", t("[photo]") + " look at this", 0]]);
        rows.add([14, "Alice", "Sorry, Saturday works better for me", now - 4, 0, t(e(197)),
            ["", "Great " + e(1089) + " also the rocket launch " + e(999) + " is today and tomorrow", Proto.FLAG_OUT]]);
        view.setRows(rows, null);
        _chat = view;
        _chatRows = rows.slice(0, null) as Array<Array>; // own copy: the view keeps `rows`
        var timer = new Timer.Timer();
        _poll = timer;
        timer.start(method(:poll), 5000, true);
        showChat();
    }

    function showChat() as Void {
        var view = _chat as ChatView;
        WatchUi.switchToView(view, new LabDelegate(view, method(:showImage), method(:closeChat)), WatchUi.SLIDE_IMMEDIATE);
    }

    // START on a selected message: the real ImageView fed like the app does.
    private var _image as ImageView? = null;

    function showImage() as Void {
        System.println("[lab] image: free before=" + System.getSystemStats().freeMemory);
        var view = new ImageView();
        _image = view;
        WatchUi.switchToView(view, new ImageDelegate(method(:closeImage)), WatchUi.SLIDE_IMMEDIATE);
        post(Proto.R_PREVIEW, { "c" => "1", "m" => 1, "s" => 208 });
    }

    private function post(path as String, body as Dictionary) as Void {
        Communications.makeWebRequest(LAB_PREVIEW_URL + path, body as Dictionary<Object, Object>, {
            :method => Communications.HTTP_REQUEST_METHOD_POST,
            :headers => { "Content-Type" => Communications.REQUEST_CONTENT_TYPE_JSON },
            :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON
        }, method(:onPage));
    }

    function onPage(code as Number, data as Dictionary or String or Null) as Void {
        var view = _image;
        if (view == null) {
            return;
        }
        if (code != 200 || !(data instanceof Dictionary)) {
            view.setError(Api.describe(code));
            return;
        }
        var w = data.get("w");
        if (w instanceof Number) {
            view.begin(w, data["h"] as Number);
            view.setOnNeed(method(:need));
        }
        _busy = false;
        view.addPage(data["d"] as String);
        var nx = data.get("nx");
        _next = nx instanceof Number ? nx : null;
        System.println("[lab] page; next=" + nx + " queued=" + view.queued() + " free=" + System.getSystemStats().freeMemory);
        need();
    }

    // Same rule as Flow.previewNeed: at most one page waiting to be decoded.
    private var _next as Number? = null;
    private var _busy as Boolean = false;

    function need() as Void {
        var view = _image;
        var next = _next;
        if (view == null || next == null || _busy || view.queued() > 1) {
            return;
        }
        _busy = true;
        post(Proto.R_PREVIEW_PAGE, { "k" => "lab-key-1", "o" => next });
    }

    function closeImage() as Void {
        _image = null;
        showChat();
    }

    private var _chat as ChatView? = null;
    private var _chatRows as Array<Array> = [] as Array<Array>;
    private var _poll as Timer.Timer? = null;

    // Simulated polling: a "newest page" of the last 5 messages plus a new one,
    // with the reactions of the oldest of those changed.
    function poll() as Void {
        var view = _chat;
        if (view == null) {
            return;
        }
        var last = _chatRows[_chatRows.size() - 1];
        var id = (last[0] as Number) + 1;
        _chatRows.add([id, id % 2 == 0 ? "Bob" : "", "Polled message " + id + " " + e(id * 37 % 1900), Time.now().value(), id % 2 == 0 ? 0 : Proto.FLAG_OUT]);
        var page = _chatRows.slice(_chatRows.size() - 6, null) as Array<Array>;
        var changed = (page[0] as Array).slice(0, 5) as Array;
        changed.add(e(197) + id);
        page[0] = changed;
        view.mergeNewest(page, null);
        System.println("[lab] merged " + id + "; free=" + System.getSystemStats().freeMemory);
    }

    function closeChat() as Void {
        var timer = _poll;
        if (timer != null) {
            timer.stop();
        }
        _poll = null;
        _chat = null;
        showList();
    }

    private function t(s as String) as String {
        return Proto.MARK_TAG_OPEN.toChar().toString() + s + Proto.MARK_TAG_CLOSE.toChar().toString();
    }

    private function e(i as Number) as String {
        return (EmojiFonts.FIRST + i).toChar().toString();
    }
}

class LabDelegate extends ChatDelegate {
    function initialize(view as ChatView, onActions as Method, onBack as Method) {
        ChatDelegate.initialize(view, method(:noop), onActions, onBack);
    }

    function noop() as Void {}

    // Heap use (for ad-hoc calls while experimenting).
    function report() as Void {
        var s = System.getSystemStats();
        System.println("[lab] used=" + s.usedMemory + " free=" + s.freeMemory + " total=" + s.totalMemory);
    }
}
