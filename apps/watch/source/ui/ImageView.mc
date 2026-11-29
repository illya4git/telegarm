import Toybox.Graphics;
import Toybox.Lang;
import Toybox.StringUtil;
import Toybox.System;
import Toybox.Timer;
import Toybox.WatchUi;

// Full-screen image preview. Image rows (Proto IMG_*: per row a background
// colour, then per further colour a run of pattern glyphs from the "pixels"
// font) arrive in pages of whole rows and are drawn into an
// off-screen bitmap a few rows per timer tick: a handful of native calls per
// row and no per-pixel work (the FR55 needs ~1 ms per interpreted step). The
// picture fills in from the top while later pages are still downloading.
//   START / BACK  back to the chat
class ImageView extends WatchUi.View {
    // Drawing per tick (watchdog), checked after each row.
    const MS_PER_TICK = 200;
    const TICK_MS = 50;
    // The screen is redrawn at most this often while drawing (14 ms each).
    const REDRAW_MS = 500;
    // drawText puts the glyphs' top row one pixel below y (measured in the
    // simulator); this brings the pattern onto the row being drawn.
    const GLYPH_DY = -1;

    private var _status as String = "Loading...";
    private var _error as Boolean = false;
    private var _bitmap as Graphics.BufferedBitmap? = null;
    private var _font as Graphics.FontType? = null;
    private var _w as Number = 0;
    private var _h as Number = 0;
    private var _y as Number = 0; // next row to draw
    // Pages not drawn yet (as bytes: compact, cheap to index) and the read
    // position in the first one.
    private var _pages as Array<ByteArray> = [] as Array<ByteArray>;
    private var _pos as Number = 0;
    private var _timer as Timer.Timer? = null;
    // Called when a page has been drawn (the owner may fetch the next one);
    // cleared on hide so the view does not keep the owner alive.
    private var _onNeed as Method? = null;
    // A screen update was requested and has not run yet: ticks wait for it,
    // otherwise back-to-back ticks never let it run.
    private var _redrawPending as Boolean = false;
    private var _lastRedraw as Number = 0;
    // MEASUREMENT (temporary): printed once the image is complete.
    private var _mT0 as Number = 0; // first page arrived
    private var _mTicks as Number = 0;
    private var _mBusy as Number = 0; // ms spent drawing rows
    private var _mDraws as Number = 0; // drawText calls
    private var _mStarved as Number = 0; // ticks with no page to draw
    private var _mRedraws as Number = 0;
    private var _mRedrawMs as Number = 0;

    function initialize() {
        View.initialize();
    }

    function setStatus(text as String) as Void {
        _status = text;
        WatchUi.requestUpdate();
    }

    function setError(text as String) as Void {
        _status = text;
        _error = true;
        stop();
        WatchUi.requestUpdate();
    }

    // A w × h image is coming: an 8-colour bitmap, black to start with.
    function begin(w as Number, h as Number) as Void {
        var palette = Proto.PREVIEW_PALETTE;
        var bitmap = new Graphics.BufferedBitmap({ :width => w, :height => h, :palette => palette });
        var dc = bitmap.getDc();
        dc.setColor(0x000000, 0x000000);
        dc.clear();
        _bitmap = bitmap;
        _font = WatchUi.loadResource(Rez.Fonts.pixels) as Graphics.FontType;
        _w = w;
        _h = h;
        _mT0 = System.getTimer();
        // System.getTimer() counts from power-on and wraps after ~24.8 days, so it
        // can be negative: only differences are meaningful (an initial 0 was
        // never "500 ms ago", which stopped all progressive redraws).
        _lastRedraw = _mT0 - REDRAW_MS;
    }

    function addPage(text as String) as Void {
        _pages.add(StringUtil.convertEncodedString(text, {
            :fromRepresentation => StringUtil.REPRESENTATION_STRING_PLAIN_TEXT,
            :toRepresentation => StringUtil.REPRESENTATION_BYTE_ARRAY
        }) as ByteArray);
        if (_timer == null) {
            var timer = new Timer.Timer();
            _timer = timer;
            timer.start(method(:tick), TICK_MS, true);
        }
    }

    function setOnNeed(onNeed as Method?) as Void {
        _onNeed = onNeed;
    }

    // Pages received but not fully drawn yet.
    function queued() as Number {
        return _pages.size();
    }

    // Value of one ImageCode symbol.
    private function val(code as Number) as Number {
        return code - Proto.IMG_FIRST - (code > Proto.IMG_SKIP ? 1 : 0);
    }

    // Draws whole rows into the bitmap until the time budget is used up.
    function tick() as Void {
        var bitmap = _bitmap;
        var font = _font;
        if (_redrawPending) {
            return;
        }
        if (bitmap == null || font == null || _pages.size() == 0 || _y >= _h) {
            if (_y >= _h || bitmap == null) {
                stop();
            } else {
                _mStarved++;
            }
            return;
        }
        var t0 = System.getTimer();
        var dc = bitmap.getDc();
        var palette = Proto.PREVIEW_PALETTE;
        var page = _pages[0];
        var size = page.size();
        var i = _pos;
        var y = _y;
        var w = _w;
        var h = _h;
        var g = Proto.IMG_GLYPH_WIDTH;
        var toText = {
            :fromRepresentation => StringUtil.REPRESENTATION_BYTE_ARRAY,
            :toRepresentation => StringUtil.REPRESENTATION_STRING_PLAIN_TEXT
        };
        var draws = 0;
        while (y < h && i < size) {
            var bg = val(page[i]);
            var k = val(page[i + 1]);
            i += 2;
            // Always fill, black too: it also paints over the marker row the
            // previous row's glyphs left here (see tools/pixel-font.ts).
            dc.setColor(palette[bg], palette[bg]);
            dc.fillRectangle(0, y, w, 1);
            for (var r = 0; r < k; r++) {
                var c = val(page[i]);
                var col = val(page[i + 1]);
                var n = val(page[i + 2]);
                i += 3;
                if (c >= Proto.IMG_COLOURS) { // fill run: n solid glyph columns
                    c -= Proto.IMG_COLOURS;
                    dc.setColor(palette[c], palette[c]);
                    dc.fillRectangle(col * g, y, n * g, 1);
                    continue;
                }
                var glyphs = StringUtil.convertEncodedString(page.slice(i, i + n), toText) as String;
                i += n;
                dc.setColor(palette[c], Graphics.COLOR_TRANSPARENT);
                dc.drawText(col * g, y + GLYPH_DY, font, glyphs, Graphics.TEXT_JUSTIFY_LEFT);
                draws++;
            }
            y++;
            if (System.getTimer() - t0 > MS_PER_TICK) {
                break;
            }
        }
        _pos = i;
        _y = y;
        var pageDone = i >= size;
        if (pageDone) {
            _pages.remove(page);
            _pos = 0;
        }
        _mTicks++;
        _mBusy += System.getTimer() - t0;
        _mDraws += draws;
        if (y >= h) {
            _pages = [] as Array<ByteArray>;
            stop();
            System.println("[img] drawn " + (System.getTimer() - _mT0) + " ms after first page: ticks=" + _mTicks
                + " busy=" + _mBusy + "ms drawTexts=" + _mDraws + " starved=" + _mStarved
                + " redraws=" + _mRedraws + "/" + _mRedrawMs + "ms");
        }
        var now = System.getTimer();
        if (y >= h || now - _lastRedraw >= REDRAW_MS) {
            _lastRedraw = now;
            _redrawPending = true;
            WatchUi.requestUpdate();
        }
        var onNeed = _onNeed;
        if (pageDone && onNeed != null && y < h) {
            onNeed.invoke();
        }
    }

    private function stop() as Void {
        var timer = _timer;
        if (timer != null) {
            timer.stop();
        }
        _timer = null;
    }

    function onHide() as Void {
        stop(); // also breaks the view ↔ timer reference
        _onNeed = null;
        _bitmap = null; // the biggest thing on the heap (~30 KB at 208 px)
        _font = null;
        _pages = [] as Array<ByteArray>;
    }

    function onUpdate(dc as Graphics.Dc) as Void {
        _redrawPending = false;
        var w = dc.getWidth();
        var h = dc.getHeight();
        dc.setColor(Ui.FG, Ui.BG);
        dc.clear();
        var bitmap = _bitmap;
        if (bitmap != null) {
            var t0 = System.getTimer();
            dc.drawBitmap((w - _w) / 2, (h - _h) / 2, bitmap);
            _mRedraws++;
            _mRedrawMs += System.getTimer() - t0;
        }
        if (bitmap == null || _error) {
            dc.setColor(_error ? Ui.ERROR : Ui.ACCENT, Graphics.COLOR_TRANSPARENT);
            Ui.drawBlock(dc, bitmap == null ? h / 2 : h * 85 / 100, _status, bitmap == null ? Graphics.FONT_SMALL : Graphics.FONT_XTINY, w * 70 / 100);
        }
    }
}

class ImageDelegate extends WatchUi.BehaviorDelegate {
    private var _onBack as Method;

    function initialize(onBack as Method) {
        BehaviorDelegate.initialize();
        _onBack = onBack;
    }

    function onSelect() as Boolean {
        _onBack.invoke();
        return true;
    }

    function onBack() as Boolean {
        _onBack.invoke();
        return true;
    }
}
