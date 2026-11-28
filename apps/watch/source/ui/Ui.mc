import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Time;
import Toybox.Time.Gregorian;

// Drawing helpers tuned for the 208×208 round, 8-colour MIP screen.
module Ui {
    const FG = Graphics.COLOR_WHITE;
    const BG = Graphics.COLOR_BLACK;
    const ACCENT = Graphics.COLOR_BLUE;
    const DIM = Graphics.COLOR_LT_GRAY;
    const ERROR = Graphics.COLOR_RED;

    const CENTER = Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER;

    // Splits `text` into lines no wider than `width`: "\n" is a hard break,
    // lines break on spaces, and words wider than a line (URLs) are cut.
    function wrap(dc as Graphics.Dc, text as String, font as Graphics.FontType, width as Number) as Array<String> {
        var lines = [] as Array<String>;
        var rest = text;
        while (true) {
            var nl = rest.find("\n");
            wrapParagraph(dc, (nl == null ? rest : rest.substring(0, nl)) as String, font, width, lines);
            if (nl == null) {
                break;
            }
            rest = rest.substring(nl + 1, rest.length()) as String;
        }
        return lines;
    }

    function wrapParagraph(dc as Graphics.Dc, para as String, font as Graphics.FontType, width as Number, lines as Array<String>) as Void {
        if (para.length() == 0) {
            lines.add("");
            return;
        }
        var line = "";
        var rest = para;
        while (rest.length() > 0) {
            var sp = rest.find(" ");
            var word = (sp == null ? rest : rest.substring(0, sp)) as String;
            rest = (sp == null ? "" : rest.substring(sp + 1, rest.length())) as String;
            var candidate = line.length() == 0 ? word : line + " " + word;
            if (dc.getTextWidthInPixels(candidate, font) <= width) {
                line = candidate;
                continue;
            }
            if (line.length() > 0) {
                lines.add(line);
            }
            // Hard-cut words that do not fit on a line of their own.
            var ww = dc.getTextWidthInPixels(word, font);
            while (ww > width && word.length() > 1) {
                var cut = word.length() * width / ww; // estimate, then fix up
                if (cut < 1) {
                    cut = 1;
                }
                while (cut > 1 && dc.getTextWidthInPixels(word.substring(0, cut) as String, font) > width) {
                    cut--;
                }
                while (cut < word.length() - 1 && dc.getTextWidthInPixels(word.substring(0, cut + 1) as String, font) <= width) {
                    cut++;
                }
                lines.add(word.substring(0, cut) as String);
                word = word.substring(cut, word.length()) as String;
                ww = dc.getTextWidthInPixels(word, font);
            }
            line = word;
        }
        if (line.length() > 0) {
            lines.add(line);
        }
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
