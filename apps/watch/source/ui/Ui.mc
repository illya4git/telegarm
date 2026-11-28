import Toybox.Graphics;
import Toybox.Lang;

// Drawing helpers tuned for the 208×208 round, 8-colour MIP screen.
module Ui {
    const FG = Graphics.COLOR_WHITE;
    const BG = Graphics.COLOR_BLACK;
    const ACCENT = Graphics.COLOR_BLUE;
    const DIM = Graphics.COLOR_LT_GRAY;
    const ERROR = Graphics.COLOR_RED;

    const CENTER = Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER;

    // Splits `text` into lines no wider than `width`, breaking on spaces.
    function wrap(dc as Graphics.Dc, text as String, font as Graphics.FontType, width as Number) as Array<String> {
        var lines = [] as Array<String>;
        var line = "";
        var rest = text;
        while (rest.length() > 0) {
            var sp = rest.find(" ");
            var word = (sp == null ? rest : rest.substring(0, sp)) as String;
            rest = (sp == null ? "" : rest.substring(sp + 1, rest.length())) as String;
            var candidate = line.length() == 0 ? word : line + " " + word;
            if (line.length() > 0 && dc.getTextWidthInPixels(candidate, font) > width) {
                lines.add(line);
                line = word;
            } else {
                line = candidate;
            }
        }
        if (line.length() > 0) {
            lines.add(line);
        }
        return lines;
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
