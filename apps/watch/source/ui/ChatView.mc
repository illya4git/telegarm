import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Math;
import Toybox.System;
import Toybox.Timer;
import Toybox.WatchUi;

// Scrollable message history of one chat, newest at the bottom.
//
//   scrolling:  UP / DOWN scroll (UP at the top loads older messages)
//               START selects the message nearest the centre, BACK chat list
//   selection:  UP / DOWN move it one message, START actions, BACK scrolling
//
// The owner merges fresh newest pages in (polling) with mergeNewest().
//
// The text column is sized for the middle of the round screen: lines are fully
// visible around the centre and may be cut by the bezel near the top/bottom
// edges; scrolling brings any line to the centre.
//
// Rows are Proto MsgRow arrays: [id, from ("" = me), text, unix time, flags,
// reactions?, reply?] (reactions: rich text, own ones tag-marked; reply:
// [name, text, flags] of the original).
// Wrapped lines are cached and rebuilt only when rows change.
class ChatView extends WatchUi.View {
    // Older pages stop loading beyond this many messages (heap safety).
    const MAX_MESSAGES = 45;
    // Stop loading older messages below this much free heap (bytes).
    const MIN_FREE_HEAP = 30000;
    const GAP = 6; // between messages
    // Column width = the circle's chord at this fraction of the radius from the centre.
    const FULL_BAND = 45; // %
    // A new header (sender + time) is shown when the sender changes or after this pause.
    const HEADER_PAUSE = 1800;
    // Reaction pills: kinds, inner padding, spacing, gap above, corner radius.
    const PILL = 0;
    const PILL_OWN = 1;
    const PILL_MORE = 2;
    const PILL_PAD = 4;
    const PILL_GAP = 3;
    const PILL_TOP = 4;
    const PILL_RADIUS = 6;
    // Reply quote: bar width, text indent after the bar, gap below.
    const REPLY_BAR = 2;
    const REPLY_INDENT = 6;
    const REPLY_GAP = 1;

    private var _title as String;
    private var _rows as Array<Array> = [] as Array<Array>;
    private var _next as Number? = null;
    private var _loading as Boolean = true;
    private var _status as String? = null;

    // Per-message wrap cache, parallel to _rows: null or [lines, emojiMask,
    // header, pills, reply] (bit j set = line j contains emoji; lines beyond 30
    // are checked when laid out). Messages are wrapped once, so loading older
    // rows only wraps the new batch, and a merge only the new/changed ones.
    private var _wrapped as Array = [] as Array;
    // Rows from this index on are laid out (wrapping runs newest-first in
    // chunks). A null entry at or after it (new or changed by a merge) takes no
    // space until it is wrapped.
    private var _ready as Number = 0;
    private var _timer as Timer.Timer? = null;
    // Characters wrapped per redraw before continuing on a timer.
    const WRAP_BUDGET = 1200;

    // Layout: content y of each message top and whether it shows a header
    // (valid from _ready on); null = needs build().
    private var _tops as Array<Number>? = null;
    private var _ends as Array<Number>? = null; // content y of each message bottom
    private var _heads as Array<Boolean>? = null;
    private var _total as Number = 0;
    private var _scroll as Number = 0;
    private var _stickBottom as Boolean = true;
    // Distance from the content bottom to keep when older rows are prepended.
    private var _anchor as Number? = null;
    // Selected message (row index, laid out) or null while scrolling freely;
    // _selCenter: the next layout centres it.
    private var _sel as Number? = null;
    private var _selCenter as Boolean = false;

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
        _wrapped = new [rows.size()];
        _ready = rows.size();
        _next = next;
        _loading = false;
        _status = null;
        _tops = null;
        _stickBottom = true;
        _sel = null;
        WatchUi.requestUpdate();
    }

    // Adds older rows on top, keeping the visible position.
    function prependRows(rows as Array<Array>, next as Number?) as Void {
        _anchor = _total - _scroll;
        var wrapped = new [rows.size()];
        wrapped.addAll(_wrapped);
        _wrapped = wrapped;
        _ready += rows.size();
        var sel = _sel;
        if (sel != null) {
            _sel = sel + rows.size();
        }
        rows.addAll(_rows);
        _rows = rows;
        _next = next;
        _loading = false;
        _status = null;
        _tops = null;
        WatchUi.requestUpdate();
    }

    // Merges a fresh newest page (oldest → newest, from polling): our rows from
    // the page's oldest id on are replaced by it (edits, reactions, deletions),
    // newer ones appended, older history kept. Unchanged messages keep their
    // wrapped lines; the selection follows its message. A page that does not
    // overlap ours (more new messages than a page) replaces everything.
    function mergeNewest(rows as Array<Array>, next as Number?) as Void {
        var n = _rows.size();
        if (rows.size() == 0) {
            return;
        }
        var oldest = rows[0][0] as Number;
        var k = n;
        while (k > 0 && (_rows[k - 1][0] as Number) >= oldest) {
            k--;
        }
        if (k == n) {
            setRows(rows, next);
            return;
        }
        var sel = _sel;
        var selId = sel != null ? _rows[sel][0] as Number : null;
        var merged = _rows.slice(0, k) as Array<Array>;
        var wrapped = _wrapped.slice(0, k);
        var changed = rows.size() != n - k;
        for (var i = 0; i < rows.size(); i++) {
            var r = rows[i];
            var cache = null;
            for (var j = k; j < n; j++) {
                if (_rows[j][0] == r[0]) {
                    if (sameRow(_rows[j], r)) {
                        cache = _wrapped[j];
                    }
                    break;
                }
            }
            if (cache == null) {
                changed = true;
            }
            merged.add(r);
            wrapped.add(cache as Array?);
        }
        if (!changed) {
            return;
        }
        _rows = merged;
        _wrapped = wrapped;
        if (_ready > merged.size()) {
            _ready = merged.size();
        }
        if (sel != null) {
            var at = merged.size() - 1;
            while (at > _ready && (merged[at][0] as Number) > (selId as Number)) {
                at--; // the selected message, or the next older one if it was deleted
            }
            _sel = at;
            _selCenter = true;
        }
        _tops = null;
        WatchUi.requestUpdate();
    }

    // Same content on screen (text, sender, flags, reactions, reply).
    private function sameRow(a as Array, b as Array) as Boolean {
        if (a.size() != b.size() || a[4] != b[4] || !(a[2] as String).equals(b[2] as String)
                || !(a[1] as String).equals(b[1] as String)) {
            return false;
        }
        if (a.size() > 5 && !(a[5] as String).equals(b[5] as String)) {
            return false;
        }
        if (a.size() > 6) {
            var ra = a[6] as Array;
            var rb = b[6] as Array;
            return (ra[0] as String).equals(rb[0] as String) && (ra[1] as String).equals(rb[1] as String)
                && (ra[2] as Number) == (rb[2] as Number);
        }
        return true;
    }

    // Older history is offered while under MAX_MESSAGES and the heap has room:
    // long messages can fill it well before the count limit.
    function hasOlder() as Boolean {
        return _next != null && _rows.size() < MAX_MESSAGES
            && System.getSystemStats().freeMemory > MIN_FREE_HEAP;
    }

    function olderCursor() as Number? {
        return _next;
    }

    // Also true while wrapping is still in progress (older rows not laid out yet).
    function isLoading() as Boolean {
        return _loading || _ready > 0;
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

    // --------------------------------------------------------- selection

    function isSelecting() as Boolean {
        return _sel != null;
    }

    function selectedRow() as Array? {
        var s = _sel;
        return s != null ? _rows[s] : null;
    }

    // Selects the laid-out message nearest the centre of the viewport.
    function select() as Void {
        var tops = _tops;
        var ends = _ends;
        if (tops == null || ends == null) {
            return;
        }
        var c = _scroll + _height / 2;
        var best = null;
        var bestD = 0;
        for (var i = _ready; i < _rows.size(); i++) {
            if (_wrapped[i] == null) {
                continue;
            }
            var d = c < tops[i] ? tops[i] - c : (c > ends[i] ? c - ends[i] : 0);
            if (best == null || d < bestD) {
                best = i;
                bestD = d;
            }
            if (tops[i] > c) {
                break; // later messages are only farther away
            }
        }
        if (best != null) {
            _sel = best;
            centerSel();
            WatchUi.requestUpdate();
        }
    }

    function unselect() as Void {
        _sel = null;
        _stickBottom = _scroll >= maxScroll();
        WatchUi.requestUpdate();
    }

    // Moves the selection one message up. Returns true when it already is the
    // oldest laid-out message (the caller may load older ones).
    function selectPrev() as Boolean {
        var s = _sel;
        if (s == null) {
            return false;
        }
        var i = s - 1;
        while (i >= _ready && _wrapped[i] == null) {
            i--;
        }
        if (i < _ready) {
            return true;
        }
        _sel = i;
        centerSel();
        WatchUi.requestUpdate();
        return false;
    }

    function selectNext() as Void {
        var s = _sel;
        if (s == null) {
            return;
        }
        var i = s + 1;
        while (i < _rows.size() && _wrapped[i] == null) {
            i++;
        }
        if (i < _rows.size()) {
            _sel = i;
            centerSel();
            WatchUi.requestUpdate();
        }
    }

    // Scrolls the selected message to the middle of the fully visible band
    // (its top to the band's top when it is taller than the band).
    private function centerSel() as Void {
        var s = _sel;
        var tops = _tops;
        var ends = _ends;
        if (s == null || tops == null || ends == null) {
            return;
        }
        var top = tops[s];
        var h = ends[s] - top;
        var y = h <= _bandBottom - _bandTop ? top + h / 2 - (_bandTop + _bandBottom) / 2 : top - _bandTop;
        if (y > maxScroll()) {
            y = maxScroll();
        }
        if (y < minScroll()) {
            y = minScroll();
        }
        _scroll = y;
        _stickBottom = false;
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

    // Timer continuation of build(): lay out again, keeping the view in place.
    // Older rows appear above, so the distance to the bottom is kept; merged
    // rows (below or in view) keep the top instead.
    function continueWrap() as Void {
        if (!_stickBottom && _anchor == null && _ready > 0) {
            _anchor = _total - _scroll;
        }
        _tops = null;
        WatchUi.requestUpdate();
    }

    // [lines, emojiMask, header, pills] for one message; emoji lines are found
    // once here so drawing never has to scan text, and the header (sender +
    // time) is formatted once. pills: reaction layout (see layoutPills) or null.
    private function wrapMessage(dc as Graphics.Dc, text as String, row as Array) as Array {
        var out = ((row[4] as Number) & Proto.FLAG_OUT) != 0;
        var header = Ui.fit(dc, out ? "You" : row[1] as String, Graphics.FONT_XTINY, _width - 50) + "  " + Ui.time(row[3] as Number);
        var rich = Rich.hasSpecial(text);
        var lines = Ui.wrapText(dc, text, Graphics.FONT_TINY, _width, rich);
        if (rich) {
            Rich.balanceTags(lines);
        }
        var pills = null;
        var reactions = row.size() > 5 ? row[5] as String? : null;
        if (reactions != null && reactions.length() > 0) {
            pills = layoutPills(dc, reactions);
        }
        var reply = row.size() > 6 ? row[6] as Array? : null;
        if (reply != null) {
            reply = layoutReply(dc, reply);
        }
        var mask = 0;
        if (rich) {
            for (var j = 0; j < lines.size(); j++) {
                if (j >= 30) {
                    mask |= 1; // keep non-zero: later lines are checked when laid out
                    break;
                }
                if (Rich.hasSpecial(lines[j])) {
                    mask |= 1 << j;
                }
            }
        }
        return [lines, mask, header, pills, reply];
    }

    // Proto ReplyRef [name, text, flags] → [name, text, nameColor], cut to one
    // line of FONT_XTINY after the bar: name up to half the width, the rest
    // for the (rich) text, "..." when it does not fit.
    private function layoutReply(dc as Graphics.Dc, ref as Array) as Array {
        var font = Graphics.FONT_XTINY;
        var own = ((ref[2] as Number) & Proto.FLAG_OUT) != 0;
        var name = own ? "You" : ref[0] as String;
        var avail = _width - REPLY_INDENT;
        if (name.length() > 0) {
            name = Ui.fit(dc, name, font, avail / 2);
            avail -= dc.getTextWidthInPixels(name + " ", font);
        }
        return [name, Rich.fit(dc, ref[1] as String, font, avail), own ? Ui.MINE : Ui.ACCENT];
    }

    // Height of the reply line above the body (0 for no reply).
    private function replyHeight(reply as Array?, headH as Number) as Number {
        return reply == null ? 0 : headH + REPLY_GAP;
    }

    // Reactions as pills, flowed into rows of the column width. The proxy
    // sends space-separated tokens; tag-marked tokens are the user's own,
    // "+N" counts the kinds not shown. Returns [[text, x, row, width, kind]].
    private function layoutPills(dc as Graphics.Dc, text as String) as Array<Array> {
        var open = Proto.MARK_TAG_OPEN.toChar().toString();
        var close = Proto.MARK_TAG_CLOSE.toChar().toString();
        var pills = [] as Array<Array>;
        var x = 0;
        var row = 0;
        var rest = text;
        while (rest.length() > 0) {
            var sp = rest.find(" ");
            var tok = (sp == null ? rest : rest.substring(0, sp)) as String;
            rest = (sp == null ? "" : rest.substring(sp + 1, rest.length())) as String;
            if (tok.length() == 0) {
                continue;
            }
            var kind = PILL;
            if (tok.find(open) == 0) {
                kind = PILL_OWN;
                tok = tok.substring(1, tok.length()) as String;
                var end = tok.find(close);
                if (end != null) {
                    tok = tok.substring(0, end) as String;
                }
            } else if (tok.find("+") == 0) {
                kind = PILL_MORE;
            }
            var pw = Rich.width(dc, tok, Graphics.FONT_XTINY) + (kind == PILL_MORE ? 0 : 2 * PILL_PAD);
            if (x > 0 && x + pw > _width) {
                row++;
                x = 0;
            }
            pills.add([tok, x, row, pw, kind]);
            x += pw + PILL_GAP;
        }
        return pills;
    }

    // Height of the reaction block below the body (0 without reactions).
    private function pillsHeight(pills as Array<Array>?, pillH as Number) as Number {
        if (pills == null || pills.size() == 0) {
            return 0;
        }
        var rows = (pills[pills.size() - 1][2] as Number) + 1;
        return PILL_TOP + rows * (pillH + PILL_GAP) - PILL_GAP;
    }

    private function build(dc as Graphics.Dc) as Void {
        var r = dc.getWidth() / 2;
        _top = dc.getHeight() * 10 / 100;
        _height = dc.getHeight() - 2 * _top;
        var d = r * FULL_BAND / 100;
        _width = 2 * Math.sqrt((r * r - d * d).toFloat()).toNumber() - 4;
        // The band where the full column width is visible, in viewport coordinates.
        _bandTop = dc.getHeight() / 2 - d - _top;
        _bandBottom = dc.getHeight() / 2 + d - _top;

        // Wrap a bounded amount of text per redraw, newest messages first, and
        // continue on a timer: wrapping a long history in one event trips the
        // watchdog. Only the wrapped (newest) suffix of the rows is laid out;
        // older ones appear above as they are wrapped, without moving the view.
        var budget = WRAP_BUDGET;
        // New or changed messages from a merge first (newest first); until
        // wrapped they take no space.
        var pending = false;
        for (var i = _rows.size() - 1; i >= _ready; i--) {
            if (_wrapped[i] == null) {
                if (budget <= 0) {
                    pending = true;
                    break;
                }
                var text = _rows[i][2] as String;
                _wrapped[i] = wrapMessage(dc, text, _rows[i]);
                budget -= text.length() + 40;
            }
        }
        while (_ready > 0 && budget > 0) {
            var i = _ready - 1;
            if (_wrapped[i] == null) {
                var text = _rows[i][2] as String;
                _wrapped[i] = wrapMessage(dc, text, _rows[i]);
                budget -= text.length() + 40;
            }
            _ready = i;
        }
        if (_ready > 0 || pending) {
            var timer = _timer;
            if (timer == null) {
                timer = new Timer.Timer();
                _timer = timer;
            }
            timer.start(method(:continueWrap), 50, false);
        }

        var bodyH = dc.getFontHeight(Graphics.FONT_TINY);
        var headH = dc.getFontHeight(Graphics.FONT_XTINY);
        var pillH = headH;
        // Per-message positions only (not per line): laying out is O(messages)
        // and drawing skips whole messages outside the viewport.
        var n = _rows.size();
        var tops = new [n] as Array<Number>;
        var ends = new [n] as Array<Number>;
        var heads = new [n] as Array<Boolean>;
        var y = 0;
        var prevFrom = null;
        var prevTime = 0;
        for (var i = _ready; i < n; i++) {
            var cached = _wrapped[i] as Array?;
            if (cached == null) { // merged in, not wrapped yet: no space
                tops[i] = y;
                ends[i] = y;
                heads[i] = false;
                continue;
            }
            var row = _rows[i];
            var from = row[1] as String;
            var ts = row[3] as Number;
            if (prevFrom != null) {
                y += GAP;
            }
            tops[i] = y;
            var head = (prevFrom == null || !from.equals(prevFrom as String) || ts - prevTime > HEADER_PAUSE) as Boolean;
            heads[i] = head;
            if (head) {
                y += headH;
            }
            prevFrom = from;
            prevTime = ts;
            y += replyHeight(cached[4] as Array?, headH) + (cached[0] as Array).size() * bodyH
                + pillsHeight(cached[3] as Array<Array>?, pillH);
            ends[i] = y;
        }
        _tops = tops;
        _ends = ends;
        _heads = heads;
        _total = y;

        var anchor = _anchor;
        if (anchor != null) {
            _scroll = _total - anchor;
            _anchor = null;
        } else if (_stickBottom) {
            _scroll = maxScroll();
        }
        if (_selCenter) {
            _selCenter = false;
            centerSel();
        }
        if (_scroll > maxScroll()) {
            _scroll = maxScroll();
        }
        if (_scroll < minScroll()) {
            _scroll = minScroll();
        }
    }

    // ----------------------------------------------------------- drawing

    // Reply quote at viewport y: a bar, then the name in its colour, then the text.
    private function drawReply(dc as Graphics.Dc, x0 as Number, y as Number, reply as Array, lineH as Number) as Void {
        var font = Graphics.FONT_XTINY;
        dc.setColor(reply[2] as Number, Graphics.COLOR_TRANSPARENT);
        dc.fillRectangle(x0, _top + y + 2, REPLY_BAR, lineH - 4);
        var x = x0 + REPLY_INDENT;
        var name = reply[0] as String;
        if (name.length() > 0) {
            dc.drawText(x, _top + y, font, name, Graphics.TEXT_JUSTIFY_LEFT);
            x += dc.getTextWidthInPixels(name + " ", font);
        }
        Rich.draw(dc, x, _top + y, reply[1] as String, font, Ui.FG, Ui.TAG);
        dc.setColor(Ui.FG, Graphics.COLOR_TRANSPARENT);
    }

    // Reaction pills with their block top at viewport y `top`: others'
    // outlined, the user's own filled, "+N" as plain text.
    private function drawPills(dc as Graphics.Dc, x0 as Number, top as Number, pills as Array<Array>, pillH as Number) as Void {
        for (var k = 0; k < pills.size(); k++) {
            var p = pills[k];
            var py = top + (p[2] as Number) * (pillH + PILL_GAP);
            if (py > _height) {
                break;
            }
            if (py + pillH < 0) {
                continue;
            }
            var px = x0 + (p[1] as Number);
            var pw = p[3] as Number;
            var kind = p[4] as Number;
            var text = p[0] as String;
            if (kind == PILL_MORE) {
                Rich.draw(dc, px, _top + py, text, Graphics.FONT_XTINY, Ui.FG, Ui.FG);
            } else if (kind == PILL_OWN) {
                dc.setColor(Ui.MINE, Graphics.COLOR_TRANSPARENT);
                dc.fillRoundedRectangle(px, _top + py, pw, pillH, PILL_RADIUS);
                Rich.draw(dc, px + PILL_PAD, _top + py, text, Graphics.FONT_XTINY, Ui.BG, Ui.BG);
            } else {
                dc.setColor(Ui.ACCENT, Graphics.COLOR_TRANSPARENT);
                dc.drawRoundedRectangle(px, _top + py, pw, pillH, PILL_RADIUS);
                Rich.draw(dc, px + PILL_PAD, _top + py, text, Graphics.FONT_XTINY, Ui.FG, Ui.FG);
            }
        }
        dc.setColor(Ui.FG, Graphics.COLOR_TRANSPARENT);
    }

    function onUpdate(dc as Graphics.Dc) as Void {
        var w = dc.getWidth();
        var h = dc.getHeight();
        dc.setColor(Ui.FG, Ui.BG);
        dc.clear();
        if (_tops == null) {
            build(dc);
        }
        var tops = _tops as Array<Number>;
        var heads = _heads as Array<Boolean>;
        var x0 = (w - _width) / 2;

        dc.setClip(0, _top, w, _height);
        var bodyH = dc.getFontHeight(Graphics.FONT_TINY);
        var headH = dc.getFontHeight(Graphics.FONT_XTINY);
        var pillH = headH;
        var n = _rows.size();
        for (var i = _ready; i < n; i++) {
            var y = tops[i] - _scroll;
            if (y > _height) {
                break;
            }
            var cached = _wrapped[i] as Array?;
            if (cached == null) {
                continue; // merged in, not wrapped yet
            }
            var lines = cached[0] as Array<String>;
            var pills = cached[3] as Array<Array>?;
            var reply = cached[4] as Array?;
            var bottom = y + (heads[i] ? headH : 0) + replyHeight(reply, headH) + lines.size() * bodyH
                + pillsHeight(pills, pillH);
            if (bottom < 0) {
                continue; // whole message above the viewport
            }
            if (i == _sel) {
                // Selection: a band behind the whole message (half the gap around it).
                dc.setColor(Ui.SELECT, Ui.SELECT);
                dc.fillRectangle(0, _top + y - GAP / 2, w, bottom - y + GAP);
            }
            if (heads[i]) {
                var out = ((_rows[i][4] as Number) & Proto.FLAG_OUT) != 0;
                if (y + headH >= 0) {
                    dc.setColor(out ? Ui.MINE : Ui.ACCENT, Graphics.COLOR_TRANSPARENT);
                    dc.drawText(x0, _top + y, Graphics.FONT_XTINY, cached[2] as String, Graphics.TEXT_JUSTIFY_LEFT);
                }
                y += headH;
            }
            if (reply != null) {
                if (y + headH >= 0) {
                    drawReply(dc, x0, y, reply, headH);
                }
                y += headH + REPLY_GAP;
            }
            var mask = cached[1] as Number;
            dc.setColor(Ui.FG, Graphics.COLOR_TRANSPARENT);
            // First visible line only: lines above the viewport are skipped arithmetically.
            var j = y < -bodyH ? (-y) / bodyH : 0;
            for (; j < lines.size(); j++) {
                var ly = y + j * bodyH;
                if (ly > _height) {
                    break;
                }
                var emoji = j < 30 ? (mask & (1 << j)) != 0 : (mask != 0 && Rich.hasSpecial(lines[j]));
                if (emoji) {
                    Rich.draw(dc, x0, _top + ly, lines[j], Graphics.FONT_TINY, Ui.FG, Ui.TAG);
                    dc.setColor(Ui.FG, Graphics.COLOR_TRANSPARENT);
                } else {
                    dc.drawText(x0, _top + ly, Graphics.FONT_TINY, lines[j], Graphics.TEXT_JUSTIFY_LEFT);
                }
            }
            if (pills != null) {
                drawPills(dc, x0, y + lines.size() * bodyH + PILL_TOP, pills, pillH);
            }
        }
        dc.clearClip();

        if (_ready >= n) { // nothing laid out yet
            var msg = _status != null ? _status as String : (isLoading() ? "Loading..." : "No messages");
            dc.setColor(_status != null ? Ui.ERROR : Ui.ACCENT, Graphics.COLOR_TRANSPARENT);
            Ui.drawBlock(dc, h / 2, msg, Graphics.FONT_SMALL, w * 70 / 100);
            return;
        }

        // Top band: error, else older-history state when at the top, else the title.
        var topText = _title;
        var color = Ui.ACCENT;
        if (_status != null) {
            topText = _status as String;
            color = Ui.ERROR;
        } else if (isLoading()) {
            topText = "Loading...";
        } else if (_scroll <= minScroll()) {
            topText = hasOlder() ? "UP: older" : _next != null ? "(limit)" : "Start of chat";
        }
        // The chat title is rich text (emoji).
        Ui.drawRichCentered(dc, w / 2, _top / 2 + 2, topText, Graphics.FONT_XTINY, w * 45 / 100, color);

        Ui.drawScrollArc(dc, _scroll - minScroll(), maxScroll() - minScroll(), _height);
    }
}

// Scrolling: UP/DOWN scroll, START selects, BACK runs `onBack`.
// Selection: UP/DOWN move it, START runs `onActions`, BACK unselects.
// UP at the oldest loaded message (either mode) runs `onOlder`.
class ChatDelegate extends WatchUi.BehaviorDelegate {
    private var _view as ChatView;
    private var _onOlder as Method;
    private var _onActions as Method;
    private var _onBack as Method;

    function initialize(view as ChatView, onOlder as Method, onActions as Method, onBack as Method) {
        BehaviorDelegate.initialize();
        _view = view;
        _onOlder = onOlder;
        _onActions = onActions;
        _onBack = onBack;
    }

    function onPreviousPage() as Boolean {
        var atTop = _view.isSelecting() ? _view.selectPrev() : _view.scrollUp();
        if (atTop && _view.hasOlder() && !_view.isLoading()) {
            _onOlder.invoke();
        }
        return true;
    }

    function onNextPage() as Boolean {
        if (_view.isSelecting()) {
            _view.selectNext();
        } else {
            _view.scrollDown();
        }
        return true;
    }

    function onSelect() as Boolean {
        if (_view.isSelecting()) {
            _onActions.invoke();
        } else {
            _view.select();
        }
        return true;
    }

    function onBack() as Boolean {
        if (_view.isSelecting()) {
            _view.unselect();
        } else {
            _onBack.invoke();
        }
        return true;
    }
}
