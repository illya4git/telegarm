import Toybox.Graphics;
import Toybox.Lang;
import Toybox.WatchUi;

// Rich text from the proxy (message bodies), two kinds of special chars:
//  - emoji: one Private Use Area char each (EmojiFonts.FIRST + index), drawn
//    from bitmap font pages of EmojiFonts.PAGE glyphs, loaded on demand and
//    evicted least-recently-used;
//  - markers Proto.MARK_TAG_OPEN / MARK_TAG_CLOSE (zero width) around
//    proxy notes like "[photo]", which are drawn in the tag colour.
// Everything else uses the system font.
module Rich {
    // Loaded pages: at most MAX_PAGES × ~2 KB of heap. A screen full of mixed
    // emoji can touch ~6 pages; fewer would reload fonts on every redraw.
    const MAX_PAGES = 6;

    var _fonts as Dictionary<Number, Graphics.FontType> = {} as Dictionary<Number, Graphics.FontType>;
    var _lru as Array<Number> = [] as Array<Number>; // oldest first

    // True if `text` has emoji or tag markers, i.e. needs width()/draw().
    function hasSpecial(text as String) as Boolean {
        var first = EmojiFonts.FIRST;
        var last = EmojiFonts.FIRST + EmojiFonts.COUNT;
        var open = Proto.MARK_TAG_OPEN;
        var close = Proto.MARK_TAG_CLOSE;
        var chars = text.toCharArray();
        var n = chars.size();
        for (var i = 0; i < n; i++) {
            var code = chars[i].toNumber();
            if ((code >= first && code < last) || code == open || code == close) {
                return true;
            }
        }
        return false;
    }

    // Makes every line self-contained: a tag left open at the end of a line is
    // closed there and reopened at the start of the next one.
    function balanceTags(lines as Array<String>) as Void {
        var open = Proto.MARK_TAG_OPEN;
        var close = Proto.MARK_TAG_CLOSE;
        var inTag = false;
        for (var j = 0; j < lines.size(); j++) {
            var line = lines[j];
            var started = inTag;
            var chars = line.toCharArray();
            for (var i = 0; i < chars.size(); i++) {
                var code = chars[i].toNumber();
                if (code == open) {
                    inTag = true;
                } else if (code == close) {
                    inTag = false;
                }
            }
            if (started) {
                line = open.toChar().toString() + line;
            }
            if (inTag) {
                line += close.toChar().toString();
            }
            lines[j] = line;
        }
    }

    // Emoji font page for a code, loading it (and evicting the LRU page) if needed.
    function page(p as Number) as Graphics.FontType? {
        var f = _fonts.get(p);
        if (f != null) {
            var at = _lru.indexOf(p);
            if (at >= 0 && at < _lru.size() - 1) {
                _lru.remove(p);
                _lru.add(p);
            }
            return f;
        }
        var res = EmojiFonts.resource(p);
        if (res == null) {
            return null;
        }
        while (_lru.size() >= MAX_PAGES) {
            var old = _lru[0];
            _lru.remove(old);
            _fonts.remove(old);
        }
        var font = WatchUi.loadResource(res) as Graphics.FontType;
        _fonts.put(p, font);
        _lru.add(p);
        return font;
    }

    // Frees all loaded pages (e.g. when leaving the chat screen).
    function reset() as Void {
        _fonts = {} as Dictionary<Number, Graphics.FontType>;
        _lru = [] as Array<Number>;
    }

    // Width of `text` in pixels when drawn with draw().
    function width(dc as Graphics.Dc, text as String, font as Graphics.FontType) as Number {
        var first = EmojiFonts.FIRST;
        var last = EmojiFonts.FIRST + EmojiFonts.COUNT;
        var open = Proto.MARK_TAG_OPEN;
        var close = Proto.MARK_TAG_CLOSE;
        var chars = text.toCharArray();
        var n = chars.size();
        var w = 0;
        var start = 0;
        for (var i = 0; i < n; i++) {
            var code = chars[i].toNumber();
            var emoji = code >= first && code < last;
            if (!emoji && code != open && code != close) {
                continue;
            }
            if (i > start) {
                w += dc.getTextWidthInPixels(text.substring(start, i) as String, font);
            }
            if (emoji) {
                w += EmojiFonts.ADVANCE;
            }
            start = i + 1;
        }
        if (start == 0) {
            return dc.getTextWidthInPixels(text, font);
        }
        if (start < n) {
            w += dc.getTextWidthInPixels(text.substring(start, n) as String, font);
        }
        return w;
    }

    // Keeps the head of `text` that fits `maxW` on one line, "..." if cut
    // (tags closed). "" if nothing fits. Rich text is wrapped at words, then
    // the gap is filled with the next word's first characters.
    function fit(dc as Graphics.Dc, text as String, font as Graphics.FontType, maxW as Number) as String {
        if (maxW <= 0) {
            return "";
        }
        if (!hasSpecial(text)) {
            return Ui.fit(dc, text, font, maxW);
        }
        if (width(dc, text, font) <= maxW) {
            return text;
        }
        var avail = maxW - dc.getTextWidthInPixels("...", font);
        var lines = Ui.wrapText(dc, text, font, avail, true);
        if (lines.size() == 0) {
            return "";
        }
        var line = lines[0];
        if (lines.size() > 1) {
            // Short strings only (one line): a per-character fill is cheap.
            var base = line + " ";
            var rest = lines[1];
            var k = 0;
            while (k < rest.length() && width(dc, base + rest.substring(0, k + 1), font) <= avail) {
                k++;
            }
            if (k > 0) {
                line = base + rest.substring(0, k);
            }
        }
        var one = [line] as Array<String>;
        balanceTags(one);
        return one[0] + "...";
    }

    // Draws a line with special chars (callers draw plain lines with
    // dc.drawText directly), left-aligned with its top at (x, y): text in
    // `color`, tagged notes in `tagColor`, emoji centred vertically on the line
    // of `font` in the colour of their surroundings. Text between special
    // chars is drawn as substrings, never rebuilt char by char.
    function draw(dc as Graphics.Dc, x as Number, y as Number, text as String, font as Graphics.FontType,
            color as Graphics.ColorType, tagColor as Graphics.ColorType) as Void {
        var ey = y + (dc.getFontHeight(font) - EmojiFonts.SIZE) / 2;
        var first = EmojiFonts.FIRST;
        var last = EmojiFonts.FIRST + EmojiFonts.COUNT;
        var open = Proto.MARK_TAG_OPEN;
        var close = Proto.MARK_TAG_CLOSE;
        dc.setColor(color, Graphics.COLOR_TRANSPARENT);
        var chars = text.toCharArray();
        var n = chars.size();
        var start = 0;
        for (var i = 0; i < n; i++) {
            var code = chars[i].toNumber();
            var emoji = code >= first && code < last;
            if (!emoji && code != open && code != close) {
                continue;
            }
            if (i > start) {
                var seg = text.substring(start, i) as String;
                dc.drawText(x, y, font, seg, Graphics.TEXT_JUSTIFY_LEFT);
                x += dc.getTextWidthInPixels(seg, font);
            }
            if (emoji) {
                var f = page((code - first) / EmojiFonts.PAGE);
                if (f != null) {
                    dc.drawText(x, ey, f, chars[i].toString(), Graphics.TEXT_JUSTIFY_LEFT);
                }
                x += EmojiFonts.ADVANCE;
            } else {
                dc.setColor(code == open ? tagColor : color, Graphics.COLOR_TRANSPARENT);
            }
            start = i + 1;
        }
        if (start < n) {
            dc.drawText(x, y, font, text.substring(start, n) as String, Graphics.TEXT_JUSTIFY_LEFT);
        }
    }
}
