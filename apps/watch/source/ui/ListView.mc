import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Math;
import Toybox.WatchUi;

// Vertical list for the round screen with rich text (emoji, tag colours):
// the chat list and the folder list. Rows are Proto ChatRow arrays
// [id, title, unread, preview, flags]; a one-line list ignores the preview.
//
//   UP / DOWN  move the focus (the focused row stays in the middle)
//   START      pick           BACK  back (or exit at the root)
//
// More rows: the owner checks wantsMore() after giving rows and after each
// move (ListDelegate does), calls setLoading(), and answers with appendRows()
// or setError(). The view holds no callbacks into the owner (no ref cycles).
class ListView extends WatchUi.View {
    // Ask for more rows when the focus is this close to the last one.
    const PREFETCH = 3;
    const PAD = 4; // vertical padding inside a row
    const MARGIN = 6; // horizontal margin to the bezel
    const BADGE_MAX = 99;

    private var _title as String;
    private var _twoLine as Boolean;
    private var _rows as Array<Array> = [] as Array<Array>;
    private var _focus as Number = 0;
    private var _more as Boolean = false;
    private var _loading as Boolean = true;
    private var _status as String? = null;
    // Fitted text of the rows last drawn: row index → [width, title, preview, badge, badgeW].
    private var _fit as Dictionary<Number, Array> = {} as Dictionary<Number, Array>;

    function initialize(title as String, twoLine as Boolean) {
        View.initialize();
        _title = title;
        _twoLine = twoLine;
    }

    // -------------------------------------------------------------- data

    function setTitle(title as String) as Void {
        _title = title;
        WatchUi.requestUpdate();
    }

    // Shows "Loading..." (whole screen when empty, else below the last row).
    function setLoading() as Void {
        _loading = true;
        _status = null;
        WatchUi.requestUpdate();
    }

    function setError(msg as String) as Void {
        _loading = false;
        _status = msg;
        WatchUi.requestUpdate();
    }

    // Replaces the rows (first page / refresh), keeping the focus index if possible.
    function setRows(rows as Array<Array>, more as Boolean) as Void {
        _rows = rows;
        _fit = {} as Dictionary<Number, Array>;
        if (_focus >= rows.size()) {
            _focus = rows.size() > 0 ? rows.size() - 1 : 0;
        }
        _more = more;
        _loading = false;
        _status = null;
        WatchUi.requestUpdate();
    }

    function appendRows(rows as Array<Array>, more as Boolean) as Void {
        _rows.addAll(rows);
        _more = more;
        _loading = false;
        _status = null;
        WatchUi.requestUpdate();
    }

    function setFocus(i as Number) as Void {
        if (i >= 0 && i < _rows.size()) {
            _focus = i;
            WatchUi.requestUpdate();
        }
    }

    function focus() as Number {
        return _focus;
    }

    function count() as Number {
        return _rows.size();
    }

    function row(i as Number) as Array {
        return _rows[i];
    }

    // True when the owner should load more rows now: they exist, nothing is
    // in flight, and the focus is near the end.
    function wantsMore() as Boolean {
        return _more && !_loading && _status == null && _focus >= _rows.size() - PREFETCH;
    }

    // ------------------------------------------------------------- input

    function up() as Void {
        if (_focus > 0) {
            _focus--;
            WatchUi.requestUpdate();
        }
    }

    // Returns true when more rows should be loaded (near the end, or DOWN on
    // the last row after a failed load = retry).
    function down() as Boolean {
        if (_focus < _rows.size() - 1) {
            _focus++;
            WatchUi.requestUpdate();
            return wantsMore();
        }
        if (_more && _status != null) {
            _status = null;
            return true;
        }
        return false;
    }

    function onHide() as Void {
        _fit = {} as Dictionary<Number, Array>; // re-fitted on the next show
    }

    // ----------------------------------------------------------- drawing

    function onUpdate(dc as Graphics.Dc) as Void {
        var w = dc.getWidth();
        var h = dc.getHeight();
        dc.setColor(Ui.FG, Ui.BG);
        dc.clear();
        var top = h * 10 / 100;
        var n = _rows.size();

        if (n == 0) {
            var msg = _status != null ? _status as String : (_loading ? "Loading..." : "Empty");
            dc.setColor(_status != null ? Ui.ERROR : Ui.ACCENT, Graphics.COLOR_TRANSPARENT);
            Ui.drawBlock(dc, h / 2, msg, Graphics.FONT_SMALL, w * 70 / 100);
            if (_status != null) {
                dc.setColor(Ui.DIM, Graphics.COLOR_TRANSPARENT);
                dc.drawText(w / 2, h * 78 / 100, Graphics.FONT_XTINY, "START: retry", Ui.CENTER);
            }
            drawTitle(dc, w, top);
            return;
        }

        var tf = Graphics.FONT_TINY;
        var sf = Graphics.FONT_XTINY;
        var th = dc.getFontHeight(tf);
        var sh = dc.getFontHeight(sf);
        var rowH = _twoLine ? th + sh + 2 * PAD : th + 3 * PAD;
        var cy = h / 2;
        var r = w / 2;

        dc.setClip(0, top, w, h - 2 * top);
        var fit = {} as Dictionary<Number, Array>;
        var first = _focus - (cy - top) / rowH - 1;
        if (first < 0) {
            first = 0;
        }
        for (var i = first; i <= n; i++) { // i == n: status row
            var y = cy - rowH / 2 + (i - _focus) * rowH;
            if (y > h - top) {
                break;
            }
            if (y + rowH < top) {
                continue;
            }
            if (i == n) {
                drawStatusRow(dc, w, y, rowH);
                break;
            }
            // Each line gets the circle's width at its own height; both are
            // left-aligned at the narrower one's edge.
            var ty = _twoLine ? y + PAD : y + 3 * PAD / 2;
            var hwT = halfWidth(ty, ty + th, cy, r, rowH);
            var hwP = _twoLine ? halfWidth(ty + th, ty + th + sh, cy, r, rowH) : hwT;
            var x0 = w / 2 - (hwT < hwP ? hwT : hwP);
            var tw = w / 2 + hwT - x0;
            var pw = w / 2 + hwP - x0;
            var f = _fit.get(i);
            if (f == null || (f[0] as Number) != tw * 1000 + pw) {
                f = fitRow(dc, _rows[i], tw, pw, tf, sf);
            }
            fit.put(i, f);
            drawRow(dc, i, x0, y, rowH, f);
        }
        _fit = fit;
        dc.clearClip();

        drawTitle(dc, w, top);
        Ui.drawScrollArc(dc, _focus, n - 1, 3);
    }

    // Half the usable width of a line spanning screen rows [a, b]: the
    // circle's chord at the edge farther from the centre. Lines beyond the
    // focused row's neighbours reuse the neighbours' width (the bezel cuts them).
    private function halfWidth(a as Number, b as Number, cy as Number, r as Number, rowH as Number) as Number {
        var d1 = a - cy;
        var d2 = b - cy;
        d1 = d1 < 0 ? -d1 : d1;
        d2 = d2 < 0 ? -d2 : d2;
        var d = d1 > d2 ? d1 : d2;
        if (d > rowH * 3 / 2) {
            d = rowH * 3 / 2;
        }
        return Math.sqrt((r * r - d * d).toFloat()).toNumber() - MARGIN;
    }

    // [key, title, preview, badge, badgeW, titleW] for one row with title
    // width `tw` and preview width `pw` (key = both, for the cache).
    private function fitRow(dc as Graphics.Dc, row as Array, tw as Number, pw as Number, tf as Graphics.FontType, sf as Graphics.FontType) as Array {
        var unread = row[2] as Number;
        var badge = unread > BADGE_MAX ? BADGE_MAX + "+" : (unread > 0 ? unread.toString() : "");
        var bw = badge.length() > 0 ? dc.getTextWidthInPixels(badge, sf) + 2 * PAD : 0;
        var title = Rich.fit(dc, row[1] as String, tf, tw - (bw > 0 ? bw + PAD : 0));
        var preview = _twoLine ? Rich.fit(dc, row[3] as String, sf, pw) : "";
        return [tw * 1000 + pw, title, preview, badge, bw, tw];
    }

    // One row (fitted text `f`, column at x0): focus band, title (+ unread badge), preview.
    private function drawRow(dc as Graphics.Dc, i as Number, x0 as Number, y as Number, rowH as Number, f as Array) as Void {
        var tf = Graphics.FONT_TINY;
        var sf = Graphics.FONT_XTINY;
        var th = dc.getFontHeight(tf);
        var sh = dc.getFontHeight(sf);
        var rw = f[5] as Number;
        if (i == _focus) {
            dc.setColor(Ui.SELECT, Ui.SELECT);
            dc.fillRectangle(0, y, dc.getWidth(), rowH);
        }
        var ty = _twoLine ? y + PAD : y + 3 * PAD / 2;
        Rich.draw(dc, x0, ty, f[1] as String, tf, Ui.FG, Ui.TAG);
        var bw = f[4] as Number;
        if (bw > 0) {
            // Unread count: filled pill, outlined when the chat is muted.
            var bx = x0 + rw - bw;
            var by = ty + (th - sh) / 2;
            var muted = ((_rows[i][4] as Number) & Proto.FLAG_MUTED) != 0;
            dc.setColor(Ui.ACCENT, Graphics.COLOR_TRANSPARENT);
            if (muted) {
                dc.drawRoundedRectangle(bx, by, bw, sh, sh / 2);
                dc.setColor(Ui.FG, Graphics.COLOR_TRANSPARENT);
            } else {
                dc.fillRoundedRectangle(bx, by, bw, sh, sh / 2);
                dc.setColor(Ui.BG, Graphics.COLOR_TRANSPARENT);
            }
            dc.drawText(bx + bw / 2, by, sf, f[3] as String, Graphics.TEXT_JUSTIFY_CENTER);
        }
        if (_twoLine) {
            Rich.draw(dc, x0, ty + th, f[2] as String, sf, Ui.FG, Ui.TAG);
        }
        dc.setColor(Ui.FG, Graphics.COLOR_TRANSPARENT);
    }

    // Below the last row: loading state or the error of a failed "more".
    private function drawStatusRow(dc as Graphics.Dc, w as Number, y as Number, rowH as Number) as Void {
        var text = null;
        if (_loading) {
            dc.setColor(Ui.ACCENT, Graphics.COLOR_TRANSPARENT);
            text = "Loading...";
        } else if (_status != null) {
            dc.setColor(Ui.ERROR, Graphics.COLOR_TRANSPARENT);
            text = Ui.fit(dc, _status as String, Graphics.FONT_XTINY, w * 60 / 100);
        }
        if (text != null) {
            dc.drawText(w / 2, y + rowH / 2, Graphics.FONT_XTINY, text, Ui.CENTER);
        }
    }

    private function drawTitle(dc as Graphics.Dc, w as Number, top as Number) as Void {
        Ui.drawRichCentered(dc, w / 2, top / 2 + 2, _title, Graphics.FONT_XTINY, w * 45 / 100, Ui.ACCENT);
    }
}

// UP/DOWN move, START picks (`onPick(index)`, -1 = list empty: retry),
// BACK runs `onBack` or exits; `onMore` is invoked when the view wants rows.
class ListDelegate extends WatchUi.BehaviorDelegate {
    private var _view as ListView;
    private var _onPick as Method;
    private var _onBack as Method?;
    private var _onMore as Method?;

    function initialize(view as ListView, onPick as Method, onBack as Method?, onMore as Method?) {
        BehaviorDelegate.initialize();
        _view = view;
        _onPick = onPick;
        _onBack = onBack;
        _onMore = onMore;
    }

    function onPreviousPage() as Boolean {
        _view.up();
        return true;
    }

    function onNextPage() as Boolean {
        var more = _onMore;
        if (_view.down() && more != null) {
            more.invoke();
        }
        return true;
    }

    function onSelect() as Boolean {
        _onPick.invoke(_view.count() > 0 ? _view.focus() : -1);
        return true;
    }

    function onBack() as Boolean {
        var back = _onBack;
        if (back == null) {
            return false; // root screen: exit
        }
        back.invoke();
        return true;
    }
}
