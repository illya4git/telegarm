import Toybox.Graphics;
import Toybox.Lang;
import Toybox.StringUtil;
import Toybox.System;
import Toybox.Timer;
import Toybox.WatchUi;

// Full-screen image preview. Pixel data (Proto PIX_*: palette indices, two per
// character, run-length coded repeats) arrives in pages and is decoded into an
// off-screen bitmap a slice per timer tick (watchdog), so the picture fills in
// from the top while later pages are still downloading.
//   START / BACK  back to the chat
class ImageView extends WatchUi.View {
    // Work per tick (watchdog): decoding steps (a pixel, or a whole same-colour
    // stretch within a row) and milliseconds, whichever runs out first.
    const STEPS_PER_TICK = 500; // 1500 tripped the simulator's watchdog
    const MS_PER_TICK = 30;
    const TICK_MS = 50;

    private var _status as String = "Loading...";
    private var _error as Boolean = false;
    private var _bitmap as Graphics.BufferedBitmap? = null;
    private var _w as Number = 0;
    private var _h as Number = 0;
    // Decoder state: next pixel, previous pair, the colour run being collected
    // (palette index, -1 = none) and the colour last set on the bitmap.
    private var _x as Number = 0;
    private var _y as Number = 0;
    private var _prev as Number = 0;
    private var _run as Number = -1;
    private var _runX as Number = 0;
    private var _black as Number = 0;
    // Pixels of the current character not placed yet (a run can span ticks)
    // and how many of it were placed (even = left pixel of the pair next).
    private var _rem as Number = 0;
    private var _k as Number = 0;
    // Pages not decoded yet (as bytes: compact, cheap to index) and the read
    // position in the first one.
    private var _pages as Array<ByteArray> = [] as Array<ByteArray>;
    private var _pos as Number = 0;
    private var _timer as Timer.Timer? = null;
    // Called when a page has been decoded (the owner may fetch the next one);
    // cleared on hide so the view does not keep the owner alive.
    private var _onNeed as Method? = null;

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

    // A w × h image is coming: an 8-colour bitmap, black (the background,
    // never drawn explicitly).
    function begin(w as Number, h as Number) as Void {
        var palette = Proto.PREVIEW_PALETTE;
        var bitmap = new Graphics.BufferedBitmap({ :width => w, :height => h, :palette => palette });
        _black = palette.indexOf(0x000000);
        var dc = bitmap.getDc();
        dc.setColor(0x000000, 0x000000);
        dc.clear();
        _bitmap = bitmap;
        _w = w;
        _h = h;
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

    // Pages received but not fully decoded yet.
    function queued() as Number {
        return _pages.size();
    }

    // Decodes into the bitmap until the step or time budget is used up. A
    // same-colour pair (e.g. the black corners) is placed as one stretch per
    // row instead of pixel by pixel: one character can stand for 54 pixels.
    function tick() as Void {
        var bitmap = _bitmap;
        if (bitmap == null || _pages.size() == 0 || _y >= _h) {
            if (_y >= _h || bitmap == null) {
                stop();
            }
            return;
        }
        var t0 = System.getTimer();
        var dc = bitmap.getDc();
        var palette = Proto.PREVIEW_PALETTE;
        var page = _pages[0];
        var size = page.size();
        // Locals for speed; written back at the end.
        var i = _pos;
        var x = _x;
        var y = _y;
        var w = _w;
        var h = _h;
        var prev = _prev;
        var run = _run;
        var runX = _runX;
        var rem = _rem;
        var k = _k;
        var black = _black;
        var first = Proto.PIX_FIRST;
        var skip = Proto.PIX_SKIP;
        var pairs = Proto.PIX_PAIRS;
        var steps = 0;
        while (y < h && steps < STEPS_PER_TICK) {
            if (rem == 0) {
                if (i >= size) {
                    break;
                }
                var c = page[i];
                i++;
                var v = c - first - (c > skip ? 1 : 0);
                if (v < pairs) {
                    prev = v;
                    rem = 2;
                } else {
                    rem = 2 * (v - pairs + 1);
                }
                k = 0;
            }
            var a = prev >> 3;
            var b = prev & 7;
            var p = (k & 1) == 0 ? a : b;
            var n = 1;
            if (a == b) { // one colour: the whole rest of the run, up to the row end
                n = rem < w - x ? rem : w - x;
            }
            if (p != run) {
                if (run >= 0 && run != black) {
                    dc.setColor(palette[run], palette[run]);
                    dc.fillRectangle(runX, y, x - runX, 1);
                }
                run = p;
                runX = x;
            }
            x += n;
            rem -= n;
            k += n;
            if (x == w) { // end of row: draw its last run
                if (run != black) {
                    dc.setColor(palette[run], palette[run]);
                    dc.fillRectangle(runX, y, w - runX, 1);
                }
                x = 0;
                y++;
                run = -1;
            }
            steps++;
            if ((steps & 63) == 0 && System.getTimer() - t0 > MS_PER_TICK) {
                break;
            }
        }
        _pos = i;
        _x = x;
        _y = y;
        _prev = prev;
        _run = run;
        _runX = runX;
        _rem = rem;
        _k = k;
        var pageDone = i >= size && rem == 0;
        if (pageDone) {
            _pages.remove(page);
            _pos = 0;
        }
        if (y >= h) {
            _pages = [] as Array<ByteArray>;
            stop();
        }
        WatchUi.requestUpdate();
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
        _pages = [] as Array<ByteArray>;
    }

    function onUpdate(dc as Graphics.Dc) as Void {
        var w = dc.getWidth();
        var h = dc.getHeight();
        dc.setColor(Ui.FG, Ui.BG);
        dc.clear();
        var bitmap = _bitmap;
        if (bitmap != null) {
            dc.drawBitmap((w - _w) / 2, (h - _h) / 2, bitmap);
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
