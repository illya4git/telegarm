import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Math;
import Toybox.WatchUi;

// Scrollable message history of one chat, newest at the bottom.
//
//   UP / DOWN  scroll (UP at the top loads older messages)
//   START      reload newest          BACK   chat list
//
// The text column is sized for the middle of the round screen: lines are fully
// visible around the centre and may be cut by the bezel near the top/bottom
// edges; scrolling brings any line to the centre.
//
// Rows are Proto MsgRow arrays: [id, from ("" = me), text, unix time, flags].
// Wrapped lines are cached and rebuilt only when rows change.
class ChatView extends WatchUi.View {
    // Older pages stop loading beyond this many messages (heap safety).
    const MAX_MESSAGES = 45;
    const GAP = 6; // between messages
    // Column width = the circle's chord at this fraction of the radius from the centre.
    const FULL_BAND = 45; // %
    // A new header (sender + time) is shown when the sender changes or after this pause.
    const HEADER_PAUSE = 1800;

    private var _title as String;
    private var _rows as Array<Array> = [] as Array<Array>;
    private var _next as Number? = null;
    private var _loading as Boolean = true;
    private var _status as String? = null;

    // Layout cache: one entry per visual line: [contentY, text, kind].
    // kind: 0 body, 1 header (other), 2 header (me).
    private var _layout as Array<Array>? = null;
    private var _total as Number = 0;
    private var _scroll as Number = 0;
    private var _stickBottom as Boolean = true;
    // Distance from the content bottom to keep when older rows are prepended.
    private var _anchor as Number? = null;

    // Viewport (screen coordinates), set on first layout.
    private var _top as Number = 21;
    private var _height as Number = 166;
    private var _width as Number = 186;
    private var _bandTop as Number = 36;
    private var _bandBottom as Number = 130;

    function initialize(title as String) {
        View.initialize();
        _title = title;
    }

    // -------------------------------------------------------------- data

    function setLoading(loading as Boolean) as Void {
        _loading = loading;
        if (loading) {
            _status = null;
        }
        WatchUi.requestUpdate();
    }

    function setError(msg as String) as Void {
        _loading = false;
        _status = msg;
        WatchUi.requestUpdate();
    }

    // Replaces everything (first load / refresh) and jumps to the newest message.
    function setRows(rows as Array<Array>, next as Number?) as Void {
        _rows = rows;
        _next = next;
        _loading = false;
        _status = null;
        _layout = null;
        _stickBottom = true;
        WatchUi.requestUpdate();
    }

    // Adds older rows on top, keeping the visible position.
    function prependRows(rows as Array<Array>, next as Number?) as Void {
        _anchor = _total - _scroll;
        rows.addAll(_rows);
        _rows = rows;
        _next = next;
        _loading = false;
        _status = null;
        _layout = null;
        WatchUi.requestUpdate();
    }

    function hasOlder() as Boolean {
        return _next != null && _rows.size() < MAX_MESSAGES;
    }

    function olderCursor() as Number? {
        return _next;
    }

    function isLoading() as Boolean {
        return _loading;
    }

    // ------------------------------------------------------------ scroll

    // Returns true when already at the top (the caller may load older rows).
    function scrollUp() as Boolean {
        var min = minScroll();
        if (_scroll <= min) {
            return true;
        }
        _scroll -= step();
        if (_scroll < min) {
            _scroll = min;
        }
        _stickBottom = false;
        WatchUi.requestUpdate();
        return false;
    }

    function scrollDown() as Void {
        var max = maxScroll();
        _scroll += step();
        if (_scroll >= max) {
            _scroll = max;
            _stickBottom = true;
        }
        WatchUi.requestUpdate();
    }

    // Half a screen: lines cut by the bezel at one edge end up in the middle.
    private function step() as Number {
        return _height / 2;
    }

    // Scroll limits let the content ends stop at the edges of the fully
    // visible middle band (not the viewport edges, where the bezel cuts lines):
    // the oldest line can sit at the band's top, the newest at its bottom.
    private function minScroll() as Number {
        return -_bandTop;
    }

    private function maxScroll() as Number {
        var m = _total - _bandBottom;
        var min = minScroll();
        return m > min ? m : min;
    }

    // ------------------------------------------------------------ layout

    private function build(dc as Graphics.Dc) as Void {
        var r = dc.getWidth() / 2;
        _top = dc.getHeight() * 10 / 100;
        _height = dc.getHeight() - 2 * _top;
        var d = r * FULL_BAND / 100;
        _width = 2 * Math.sqrt((r * r - d * d).toFloat()).toNumber() - 4;
        // The band where the full column width is visible, in viewport coordinates.
        _bandTop = dc.getHeight() / 2 - d - _top;
        _bandBottom = dc.getHeight() / 2 + d - _top;

        var bodyH = dc.getFontHeight(Graphics.FONT_TINY);
        var headH = dc.getFontHeight(Graphics.FONT_XTINY);
        var layout = [] as Array<Array>;
        var y = 0;
        var prevFrom = null;
        var prevTime = 0;
        for (var i = 0; i < _rows.size(); i++) {
            var row = _rows[i];
            var from = row[1] as String;
            var ts = row[3] as Number;
            var out = ((row[4] as Number) & Proto.FLAG_OUT) != 0;
            if (i > 0) {
                y += GAP;
            }
            if (prevFrom == null || !from.equals(prevFrom) || ts - prevTime > HEADER_PAUSE) {
                var who = out ? "You" : from;
                layout.add([y, Ui.fit(dc, who, Graphics.FONT_XTINY, _width - 50) + "  " + Ui.time(ts), out ? 2 : 1]);
                y += headH;
            }
            prevFrom = from;
            prevTime = ts;
            var lines = Ui.wrap(dc, row[2] as String, Graphics.FONT_TINY, _width);
            for (var j = 0; j < lines.size(); j++) {
                layout.add([y, lines[j], 0]);
                y += bodyH;
            }
        }
        _layout = layout;
        _total = y;

        var anchor = _anchor;
        if (anchor != null) {
            _scroll = _total - anchor;
            _anchor = null;
        } else if (_stickBottom) {
            _scroll = maxScroll();
        }
        if (_scroll > maxScroll()) {
            _scroll = maxScroll();
        }
        if (_scroll < minScroll()) {
            _scroll = minScroll();
        }
    }

    // ----------------------------------------------------------- drawing

    function onUpdate(dc as Graphics.Dc) as Void {
        var w = dc.getWidth();
        var h = dc.getHeight();
        dc.setColor(Ui.FG, Ui.BG);
        dc.clear();
        if (_layout == null) {
            build(dc);
        }
        var layout = _layout as Array<Array>;
        var x0 = (w - _width) / 2;

        dc.setClip(0, _top, w, _height);
        var bodyH = dc.getFontHeight(Graphics.FONT_TINY);
        for (var i = 0; i < layout.size(); i++) {
            var item = layout[i];
            var y = (item[0] as Number) - _scroll;
            if (y + bodyH < 0) {
                continue;
            }
            if (y > _height) {
                break;
            }
            var kind = item[2] as Number;
            if (kind == 0) {
                dc.setColor(Ui.FG, Graphics.COLOR_TRANSPARENT);
                dc.drawText(x0, _top + y, Graphics.FONT_TINY, item[1] as String, Graphics.TEXT_JUSTIFY_LEFT);
            } else {
                dc.setColor(kind == 2 ? Graphics.COLOR_GREEN : Ui.ACCENT, Graphics.COLOR_TRANSPARENT);
                dc.drawText(x0, _top + y, Graphics.FONT_XTINY, item[1] as String, Graphics.TEXT_JUSTIFY_LEFT);
            }
        }
        dc.clearClip();

        if (layout.size() == 0) {
            var msg = _status != null ? _status as String : (_loading ? "Loading..." : "No messages");
            dc.setColor(_status != null ? Ui.ERROR : Ui.DIM, Graphics.COLOR_TRANSPARENT);
            Ui.drawBlock(dc, h / 2, msg, Graphics.FONT_SMALL, w * 70 / 100);
            return;
        }

        // Top band: error, else older-history state when at the top, else the title.
        var topText = _title;
        var color = Ui.ACCENT;
        if (_status != null) {
            topText = _status as String;
            color = Ui.ERROR;
        } else if (_loading) {
            topText = "Loading...";
        } else if (_scroll <= minScroll()) {
            topText = hasOlder() ? "UP: older" : _rows.size() >= MAX_MESSAGES ? "(limit)" : "Start of chat";
        }
        dc.setColor(color, Graphics.COLOR_TRANSPARENT);
        dc.drawText(w / 2, _top / 2 + 2, Graphics.FONT_XTINY, Ui.fit(dc, topText, Graphics.FONT_XTINY, w * 45 / 100), Ui.CENTER);

        // Scroll position: an arc along the right edge of the bezel.
        // Angles are degrees counter-clockwise from 3 o'clock; the track spans
        // ±TRACK/2 around it, top of the content at the upper end.
        var range = maxScroll() - minScroll();
        if (range > 0) {
            var track = 60;
            var thumb = track * _height / (range + _height);
            if (thumb < 8) {
                thumb = 8;
            }
            var upper = track / 2 - (track - thumb) * (_scroll - minScroll()) / range;
            var radius = w / 2 - 4;
            dc.setPenWidth(1);
            dc.setColor(Ui.DIM, Graphics.COLOR_TRANSPARENT);
            dc.drawArc(w / 2, h / 2, radius, Graphics.ARC_COUNTER_CLOCKWISE, -track / 2, track / 2);
            dc.setPenWidth(4);
            dc.setColor(Ui.FG, Graphics.COLOR_TRANSPARENT);
            dc.drawArc(w / 2, h / 2, radius, Graphics.ARC_COUNTER_CLOCKWISE, upper - thumb, upper);
            dc.setPenWidth(1);
        }
    }
}

class ChatDelegate extends WatchUi.BehaviorDelegate {
    private var _view as ChatView;
    private var _onOlder as Method;
    private var _onRefresh as Method;
    private var _onBack as Method;

    function initialize(view as ChatView, onOlder as Method, onRefresh as Method, onBack as Method) {
        BehaviorDelegate.initialize();
        _view = view;
        _onOlder = onOlder;
        _onRefresh = onRefresh;
        _onBack = onBack;
    }

    function onPreviousPage() as Boolean {
        if (_view.scrollUp() && _view.hasOlder() && !_view.isLoading()) {
            _onOlder.invoke();
        }
        return true;
    }

    function onNextPage() as Boolean {
        _view.scrollDown();
        return true;
    }

    function onSelect() as Boolean {
        if (!_view.isLoading()) {
            _onRefresh.invoke();
        }
        return true;
    }

    function onBack() as Boolean {
        _onBack.invoke();
        return true;
    }
}
