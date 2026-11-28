import Toybox.Application;
import Toybox.Graphics;
import Toybox.Lang;
import Toybox.System;
import Toybox.Time;
import Toybox.Timer;
import Toybox.WatchUi;

// Shows the real ChatView with canned messages (emoji from many font pages)
// and logs heap use, so emoji rendering can be checked without a proxy.
class LabApp extends Application.AppBase {
    private var _timer as Timer.Timer? = null;

    function initialize() {
        AppBase.initialize();
    }

    function getInitialView() as [WatchUi.Views] or [WatchUi.Views, WatchUi.InputDelegates] {
        var now = Time.now().value();
        var rows = [
            [1, "Alice", "Morning! " + e(0) + " Coffee? " + e(836), now - 3600, 0],
            [2, "", "Sure " + e(197) + e(197) + " see you at 9", now - 3500, Proto.FLAG_OUT],
            [3, "Alice", "Great " + e(1089) + e(1089) + e(1089) + " also the rocket launch " + e(999) + " is today", now - 3400, 0],
            [4, "Alice", e(7) + e(7) + e(7), now - 3390, 0],
            [5, "", "Слава Україні " + e(1902) + " " + e(143) + " дякую " + e(212), now - 120, Proto.FLAG_OUT],
            [6, "Bob", "Done " + e(1557) + " thinking " + e(35) + " about the cat " + e(580) + " and " + e(1079) + " " + e(229) + " " + e(95), now - 60, 0]
        ] as Array<Array>;
        var view = new ChatView("Emoji lab");
        _view = view;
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
        var delegate = new LabDelegate(view);
        _timer = new Timer.Timer();
        return [view, delegate];
    }

    private var _view as ChatView? = null;

    function prepend() as Void {
        var view = _view as ChatView;
        view.prependRows(longRows(15, Time.now().value() - 90000), null);
        var s = System.getSystemStats();
        System.println("[lab] prepended; used=" + s.usedMemory + " free=" + s.freeMemory);
    }

    private function longRows(n as Number, ts as Number) as Array<Array> {
        var out = [] as Array<Array>;
        var body = "";
        for (var k = 0; k < 12; k++) {
            body += "Lorem ipsum dolor " + e(k * 150) + " sit amet, consectetur " + e(k * 37 + 5) + " ";
        }
        for (var i = 0; i < n; i++) {
            out.add([i, i % 2 == 0 ? "Alice" : "", body, ts + i * 60, i % 2 == 0 ? 0 : Proto.FLAG_OUT]);
        }
        return out;
    }

    private function t(s as String) as String {
        return Proto.MARK_TAG_OPEN.toChar().toString() + s + Proto.MARK_TAG_CLOSE.toChar().toString();
    }

    private function e(i as Number) as String {
        return (EmojiFonts.FIRST + i).toChar().toString();
    }
}

class LabDelegate extends ChatDelegate {
    function initialize(view as ChatView) {
        ChatDelegate.initialize(view, method(:noop), method(:report), method(:noop));
    }

    function noop() as Void {}

    // START: log heap use.
    function report() as Void {
        var s = System.getSystemStats();
        System.println("[lab] used=" + s.usedMemory + " free=" + s.freeMemory + " total=" + s.totalMemory);
    }
}
