import Toybox.Graphics;
import Toybox.Lang;
import Toybox.WatchUi;

// Old-phone style text entry: the text sits in the middle of the screen and
// ends with an editable "slot".
//
//   UP / DOWN   change the slot's character (the cycle starts with "empty")
//   START       keep the character, open a new empty slot; on an empty slot: done
//   BACK        clear the slot; on an empty slot: delete the previous character;
//               with no text at all: cancel
//   hold UP     switch character set (abc / ABC / 123 / #+= / абв / АБВ);
//               in digit-only modes: done
class EntryView extends WatchUi.View {
    enum Mode {
        MODE_DIGITS,
        MODE_PHONE,
        MODE_TEXT
    }

    private var _title as String;
    private var _secret as Boolean;
    private var _sets as Array<String>;
    private var _setNames as Array<String>;
    private var _set as Number = 0;
    // Slot position in the current set's cycle: 0 = empty, i = set[i - 1].
    private var _slot as Number = 0;
    private var _text as String = "";

    function initialize(title as String, mode as Mode, secret as Boolean) {
        View.initialize();
        _title = title;
        _secret = secret;
        if (mode == MODE_DIGITS) {
            _sets = ["0123456789"];
            _setNames = ["123"];
        } else if (mode == MODE_PHONE) {
            _sets = ["+0123456789"];
            _setNames = ["123"];
        } else {
            _sets = [
                "abcdefghijklmnopqrstuvwxyz",
                "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
                "0123456789",
                " !\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~",
                "абвгґдеєжзиіїйклмнопрстуфхцчшщьюя",
                "АБВГҐДЕЄЖЗИІЇЙКЛМНОПРСТУФХЦЧШЩЬЮЯ"
            ];
            _setNames = ["abc", "ABC", "123", "#+=", "абв", "АБВ"];
        }
    }

    // ------------------------------------------------------------ editing

    function hasSets() as Boolean {
        return _sets.size() > 1;
    }

    function slotEmpty() as Boolean {
        return _slot == 0;
    }

    // Text including a non-empty slot.
    function value() as String {
        return _text + slotChar();
    }

    private function slotChar() as String {
        if (_slot == 0) {
            return "";
        }
        return _sets[_set].substring(_slot - 1, _slot) as String;
    }

    function cycle(delta as Number) as Void {
        var n = _sets[_set].length() + 1;
        _slot = ((_slot + delta) % n + n) % n;
        WatchUi.requestUpdate();
    }

    // Keeps the slot's character and opens a new empty slot.
    function commit() as Void {
        _text += slotChar();
        _slot = 0;
        WatchUi.requestUpdate();
    }

    // Clears the slot, or deletes the previous character. False if nothing to delete.
    function backspace() as Boolean {
        if (_slot != 0) {
            _slot = 0;
        } else if (_text.length() > 0) {
            _text = _text.substring(0, _text.length() - 1) as String;
        } else {
            return false;
        }
        WatchUi.requestUpdate();
        return true;
    }

    function nextSet() as Void {
        _set = (_set + 1) % _sets.size();
        _slot = 0;
        WatchUi.requestUpdate();
    }

    // ------------------------------------------------------------ drawing

    function onUpdate(dc as Graphics.Dc) as Void {
        var w = dc.getWidth();
        var h = dc.getHeight();
        var cx = w / 2;
        var cy = h / 2;
        dc.setColor(Ui.FG, Ui.BG);
        dc.clear();

        dc.setColor(Ui.ACCENT, Graphics.COLOR_TRANSPARENT);
        dc.drawText(cx, h * 27 / 100, Graphics.FONT_XTINY, Ui.tail(dc, _title, Graphics.FONT_XTINY, w * 70 / 100), Ui.CENTER);

        // Text + slot, centered as one line; the tail is kept when too long.
        var font = Graphics.FONT_MEDIUM;
        var fh = dc.getFontHeight(font);
        var slot = slotChar();
        var slotW = slot.length() > 0 && !slot.equals(" ")
            ? dc.getTextWidthInPixels(slot, font)
            : dc.getTextWidthInPixels("n", font);
        slotW += 6;

        var shown = _text;
        if (_secret) {
            shown = "";
            for (var i = 0; i < _text.length(); i++) {
                shown += "*";
            }
        }
        var maxW = w * 84 / 100;
        shown = Ui.tail(dc, shown, font, maxW - slotW);
        var textW = shown.length() > 0 ? dc.getTextWidthInPixels(shown, font) : 0;
        var x = cx - (textW + slotW) / 2;

        dc.setColor(Ui.FG, Graphics.COLOR_TRANSPARENT);
        if (textW > 0) {
            dc.drawText(x, cy, font, shown, Graphics.TEXT_JUSTIFY_LEFT | Graphics.TEXT_JUSTIFY_VCENTER);
        }
        var sx = x + textW + 1;
        if (_slot == 0) {
            // Empty slot: a cursor bar under where the next character goes.
            dc.setColor(Ui.ACCENT, Graphics.COLOR_TRANSPARENT);
            dc.fillRectangle(sx + 1, cy + fh / 2 - 4, slotW - 2, 3);
        } else {
            dc.setColor(Ui.ACCENT, Ui.ACCENT);
            dc.fillRoundedRectangle(sx, cy - fh / 2, slotW, fh, 4);
            dc.setColor(Ui.BG, Graphics.COLOR_TRANSPARENT);
            dc.drawText(sx + slotW / 2, cy, font, slot, Ui.CENTER);
        }

        // Contextual hints in the lower part of the screen.
        dc.setColor(Ui.DIM, Graphics.COLOR_TRANSPARENT);
        var hint = _slot != 0 ? "START: next" : (_text.length() > 0 ? "START: done" : "UP/DOWN: pick");
        dc.drawText(cx, h * 70 / 100, Graphics.FONT_XTINY, hint, Ui.CENTER);
        if (hasSets()) {
            dc.drawText(cx, h * 80 / 100, Graphics.FONT_XTINY,
                _setNames[_set] + "  hold UP: " + _setNames[(_set + 1) % _sets.size()], Ui.CENTER);
        }
    }
}

class EntryDelegate extends WatchUi.BehaviorDelegate {
    private var _view as EntryView;
    private var _onDone as Method;   // (text as String) as Void
    private var _onCancel as Method; // () as Void

    function initialize(view as EntryView, onDone as Method, onCancel as Method) {
        BehaviorDelegate.initialize();
        _view = view;
        _onDone = onDone;
        _onCancel = onCancel;
    }

    function onPreviousPage() as Boolean { // UP
        _view.cycle(1);
        return true;
    }

    function onNextPage() as Boolean { // DOWN
        _view.cycle(-1);
        return true;
    }

    function onSelect() as Boolean { // START
        if (_view.slotEmpty()) {
            submit();
        } else {
            _view.commit();
        }
        return true;
    }

    function onMenu() as Boolean { // hold UP
        if (_view.hasSets()) {
            _view.nextSet();
        } else {
            submit();
        }
        return true;
    }

    function onBack() as Boolean {
        if (!_view.backspace()) {
            _onCancel.invoke();
        }
        return true;
    }

    private function submit() as Void {
        var text = _view.value();
        if (text.length() > 0) {
            _onDone.invoke(text);
        }
    }
}
