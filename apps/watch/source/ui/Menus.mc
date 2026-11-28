import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Math;
import Toybox.System;
import Toybox.WatchUi;

// Forwards the picked item id (a Symbol) to `onPick`; BACK sends :back
// (or, without `handleBack`, falls through to the default pop/exit).
class PickDelegate extends WatchUi.Menu2InputDelegate {
    private var _onPick as Method; // (id as Object) as Void: Symbol or Number
    private var _handleBack as Boolean;

    function initialize(onPick as Method, handleBack as Boolean) {
        Menu2InputDelegate.initialize();
        _onPick = onPick;
        _handleBack = handleBack;
    }

    function onSelect(item as WatchUi.MenuItem) as Void {
        _onPick.invoke(item.getId());
    }

    function onBack() as Void {
        if (_handleBack) {
            _onPick.invoke(:back);
        } else {
            Menu2InputDelegate.onBack();
        }
    }
}

// Menu2 title drawn in the smallest font on one line (a String title gets a
// large font and wraps into the first item on round screens).
class MenuTitle extends WatchUi.Drawable {
    private var _text as String;

    function initialize(text as String) {
        Drawable.initialize({});
        _text = text;
    }

    // One line if it fits the circle at that height, else two lines (the upper
    // one is narrower), with "..." only when even two lines are not enough.
    function draw(dc as Graphics.Dc) as Void {
        var font = Graphics.FONT_XTINY;
        var fh = dc.getFontHeight(font);
        var cx = dc.getWidth() / 2;
        dc.setColor(Ui.FG, Graphics.COLOR_TRANSPARENT);

        var single = dc.getHeight() * 6 / 10;
        if (dc.getTextWidthInPixels(_text, font) <= lineWidth(single, fh)) {
            dc.drawText(cx, single, font, _text, Ui.CENTER);
            return;
        }

        var y2 = dc.getHeight() - fh / 2 - 1;
        var y1 = y2 - fh * 85 / 100;
        var w1 = lineWidth(y1, fh);
        var w2 = lineWidth(y2, fh);
        if (y1 - fh / 2 < 0 || w1 <= 0) {
            dc.drawText(cx, single, font, Ui.fit(dc, _text, font, lineWidth(single, fh)), Ui.CENTER);
            return;
        }

        // Greedy split: as many words as fit on the upper line.
        var first = "";
        var rest = _text;
        while (rest.length() > 0) {
            var sp = rest.find(" ");
            var word = (sp == null ? rest : rest.substring(0, sp)) as String;
            var candidate = first.length() == 0 ? word : first + " " + word;
            if (dc.getTextWidthInPixels(candidate, font) > w1) {
                break;
            }
            first = candidate;
            rest = (sp == null ? "" : rest.substring(sp + 1, rest.length())) as String;
        }
        if (first.length() == 0) {
            // A single word wider than the upper line: put it all on the lower one.
            dc.drawText(cx, y2, font, Ui.fit(dc, _text, font, w2), Ui.CENTER);
            return;
        }
        dc.drawText(cx, y1, font, first, Ui.CENTER);
        if (rest.length() > 0) {
            dc.drawText(cx, y2, font, Ui.fit(dc, rest, font, w2), Ui.CENTER);
        }
    }

    // Usable text width for a line centered at `cy` (title-area coordinates,
    // which start at the top of the screen): the circle's chord at the top of
    // the glyphs, minus a small margin.
    private function lineWidth(cy as Number, fh as Number) as Number {
        var r = System.getDeviceSettings().screenWidth / 2;
        var d = r - (cy - fh * 35 / 100);
        if (d >= r) {
            return 0;
        }
        return 2 * Math.sqrt((r * r - d * d).toFloat()).toNumber() - 10;
    }
}

module Menus {
    // Builds a Menu2 from [[label, sublabel or null, id], ...].
    function make(title as String, items as Array<Array>) as WatchUi.Menu2 {
        var menu = new WatchUi.Menu2({ :title => new MenuTitle(title) });
        for (var i = 0; i < items.size(); i++) {
            var it = items[i];
            menu.addItem(new WatchUi.MenuItem(it[0] as String, it[1] as String?, it[2] as Symbol, null));
        }
        return menu;
    }
}
