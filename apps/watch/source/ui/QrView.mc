import Toybox.Graphics;
import Toybox.Lang;
import Toybox.WatchUi;

// Draws the login QR from hex-encoded rows sent by the proxy (no bitmaps:
// the matrix is ~400 bytes of JSON and renders pixel-crisp at any size).
class QrView extends WatchUi.View {
    private var _n as Number = 0;
    private var _rows as Array<String>? = null;

    function initialize() {
        View.initialize();
    }

    function setMatrix(n as Number, rows as Array<String>) as Void {
        _n = n;
        _rows = rows;
        WatchUi.requestUpdate();
    }

    function onUpdate(dc as Graphics.Dc) as Void {
        var w = dc.getWidth();
        var h = dc.getHeight();
        // White everywhere = an unlimited quiet zone, easiest for phone cameras.
        dc.setColor(Graphics.COLOR_BLACK, Graphics.COLOR_WHITE);
        dc.clear();

        var rows = _rows;
        if (rows == null || _n == 0) {
            dc.drawText(w / 2, h / 2, Graphics.FONT_SMALL, "Loading...", Ui.CENTER);
            return;
        }

        // Largest square inscribed in the round screen, keeping a 2 px white rim
        // at the corners so the finder patterns never touch the black bezel.
        // Modules get fractional sizes (edges rounded per module) instead of a
        // whole-pixel size, which would cap the code at a much smaller square.
        var r = (w < h ? w : h) / 2;
        var size = ((r - 2) * 1414) / 1000;
        var x0 = (w - size) / 2;
        var y0 = (h - size) / 2;

        var n = _n;
        for (var y = 0; y < rows.size() && y < n; y++) {
            var top = y0 + (y * size) / n;
            var rowH = y0 + ((y + 1) * size) / n - top;
            var chars = rows[y].toCharArray();
            var runStart = -1;
            var col = 0;
            for (var i = 0; i < chars.size(); i++) {
                var v = hexValue(chars[i]);
                for (var b = 3; b >= 0; b--) {
                    if (col >= n) {
                        break;
                    }
                    var on = ((v >> b) & 1) == 1;
                    if (on && runStart < 0) {
                        runStart = col;
                    } else if (!on && runStart >= 0) {
                        fillRun(dc, x0, size, n, runStart, col, top, rowH);
                        runStart = -1;
                    }
                    col++;
                }
            }
            if (runStart >= 0) {
                fillRun(dc, x0, size, n, runStart, n, top, rowH);
            }
        }
    }

    // Fills modules [from, to) of one row; edges are computed per module so
    // adjacent runs tile exactly with no gaps or overlaps.
    private function fillRun(dc as Graphics.Dc, x0 as Number, size as Number, n as Number,
            from as Number, to as Number, top as Number, rowH as Number) as Void {
        var left = x0 + (from * size) / n;
        dc.fillRectangle(left, top, x0 + (to * size) / n - left, rowH);
    }

    private function hexValue(c as Char) as Number {
        var n = c.toNumber();
        if (n >= 97) {
            return n - 87; // a-f
        }
        if (n >= 65) {
            return n - 55; // A-F
        }
        return n - 48; // 0-9
    }
}

class QrDelegate extends WatchUi.BehaviorDelegate {
    private var _onBack as Method;

    function initialize(onBack as Method) {
        BehaviorDelegate.initialize();
        _onBack = onBack;
    }

    function onBack() as Boolean {
        _onBack.invoke();
        return true;
    }
}
