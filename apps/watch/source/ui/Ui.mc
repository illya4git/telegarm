import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Time;
import Toybox.Time.Gregorian;

// Drawing helpers tuned for the 208×208 round, 8-colour MIP screen.
module Ui {
    const FG = Graphics.COLOR_WHITE;
    const BG = Graphics.COLOR_BLACK;
    const ACCENT = Graphics.COLOR_BLUE; // 0x00AAFF, shown as cyan on the FR55
    // Secondary elements (hints, scrollbar track). The FR55 palette has no
    // greys (LT_GRAY renders white) and COLOR_BLUE snaps to cyan (= ACCENT),
    // so this is the pure blue 0x0000FF: dark on black, deliberately quiet.
    const DIM = Graphics.COLOR_DK_BLUE;
    const ERROR = Graphics.COLOR_RED;
    // Proxy notes in message bodies ("[photo]", "[fwd]").
    const TAG = Graphics.COLOR_YELLOW;
    // The user's own things (own message headers, own reactions).
    const MINE = Graphics.COLOR_GREEN;

    const CENTER = Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER;

    // Splits `text` into lines no wider than `width`: "\n" is a hard break,
    // lines break on spaces, and words wider than a line (URLs) are cut.
    function wrap(dc as Graphics.Dc, text as String, font as Graphics.FontType, width as Number) as Array<String> {
        return wrapText(dc, text, font, width, Rich.hasSpecial(text));
    }

    // Same, with the emoji check done by the caller: `rich` = false measures
    // whole words with the system font (no per-character work).
    function wrapText(dc as Graphics.Dc, text as String, font as Graphics.FontType, width as Number, rich as Boolean) as Array<String> {
        var lines = [] as Array<String>;
        var rest = text;
        while (true) {
            var nl = rest.find("\n");
            wrapParagraph(dc, (nl == null ? rest : rest.substring(0, nl)) as String, font, width, rich, lines);
            if (nl == null) {
                break;
            }
            rest = rest.substring(nl + 1, rest.length()) as String;
        }
        return lines;
    }

    function wrapParagraph(dc as Graphics.Dc, para as String, font as Graphics.FontType, width as Number, rich as Boolean, lines as Array<String>) as Void {
        if (para.length() == 0) {
            lines.add("");
            return;
        }
        // Each word is measured once and line widths are summed: re-measuring the
        // growing line per word is quadratic and trips the watchdog on long chats.
        var spaceW = dc.getTextWidthInPixels(" ", font);
        var line = "";
        var lineW = 0;
        var rest = para;
        while (rest.length() > 0) {
            var sp = rest.find(" ");
            var word = (sp == null ? rest : rest.substring(0, sp)) as String;
            rest = (sp == null ? "" : rest.substring(sp + 1, rest.length())) as String;
            if (word.length() == 0) {
                continue;
            }
            var ww = measure(dc, word, font, rich);
            if (line.length() == 0 && ww <= width) {
                line = word;
                lineW = ww;
                continue;
            }
            if (line.length() > 0 && lineW + spaceW + ww <= width) {
                line += " " + word;
                lineW += spaceW + ww;
                continue;
            }
            if (line.length() > 0) {
                lines.add(line);
            }
            // Hard-cut words that do not fit on a line of their own.
            while (ww > width && word.length() > 1) {
                var cut = word.length() * width / ww; // estimate, then fix up
                if (cut < 1) {
                    cut = 1;
                }
                while (cut > 1 && measure(dc, word.substring(0, cut) as String, font, rich) > width) {
                    cut--;
                }
                while (cut < word.length() - 1 && measure(dc, word.substring(0, cut + 1) as String, font, rich) <= width) {
                    cut++;
                }
                lines.add(word.substring(0, cut) as String);
                word = word.substring(cut, word.length()) as String;
                ww = measure(dc, word, font, rich);
            }
            line = word;
            lineW = ww;
        }
        if (line.length() > 0) {
            lines.add(line);
        }
    }

    function measure(dc as Graphics.Dc, text as String, font as Graphics.FontType, rich as Boolean) as Number {
        return rich ? Rich.width(dc, text, font) : dc.getTextWidthInPixels(text, font);
    }

    // "14:05" for today, otherwise "28.11 14:05".
    function time(ts as Number) as String {
        var t = Gregorian.info(new Time.Moment(ts), Time.FORMAT_SHORT);
        var now = Gregorian.info(Time.now(), Time.FORMAT_SHORT);
        var hm = t.hour.format("%02d") + ":" + t.min.format("%02d");
        if (t.day == now.day && t.month == now.month && t.year == now.year) {
            return hm;
        }
        return t.day + "." + (t.month as Number).format("%02d") + " " + hm;
    }

    // Draws wrapped text centered around `cy`.
    function drawBlock(dc as Graphics.Dc, cy as Number, text as String, font as Graphics.FontType, width as Number) as Void {
        var lines = wrap(dc, text, font, width);
        var h = dc.getFontHeight(font);
        var y = cy - (lines.size() * h) / 2 + h / 2;
        for (var i = 0; i < lines.size(); i++) {
            dc.drawText(dc.getWidth() / 2, y + i * h, font, lines[i], CENTER);
        }
    }

    // Keeps the head of `text` that fits `width`, suffixed with "..." if cut.
    function fit(dc as Graphics.Dc, text as String, font as Graphics.FontType, width as Number) as String {
        if (dc.getTextWidthInPixels(text, font) <= width) {
            return text;
        }
        var s = text;
        while (s.length() > 1 && dc.getTextWidthInPixels(s + "...", font) > width) {
            s = s.substring(0, s.length() - 1) as String;
        }
        return s + "...";
    }

    // Keeps the tail of `text` that fits `width`, prefixed with "<" if cut.
    function tail(dc as Graphics.Dc, text as String, font as Graphics.FontType, width as Number) as String {
        if (dc.getTextWidthInPixels(text, font) <= width) {
            return text;
        }
        var s = text;
        while (s.length() > 1 && dc.getTextWidthInPixels("<" + s, font) > width) {
            s = s.substring(1, s.length()) as String;
        }
        return "<" + s;
    }
}
