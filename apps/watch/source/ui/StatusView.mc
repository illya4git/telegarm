import Toybox.Graphics;
import Toybox.Lang;
import Toybox.WatchUi;

// Title + message + optional footer hint. Used for progress, errors and "signed in".
class StatusView extends WatchUi.View {
    private var _title as String;
    private var _body as String;
    private var _footer as String?;
    private var _isError as Boolean;

    function initialize(title as String, body as String, footer as String?, isError as Boolean) {
        View.initialize();
        _title = title;
        _body = body;
        _footer = footer;
        _isError = isError;
    }

    function onUpdate(dc as Graphics.Dc) as Void {
        var w = dc.getWidth();
        var h = dc.getHeight();
        dc.setColor(Ui.FG, Ui.BG);
        dc.clear();

        dc.setColor(_isError ? Ui.ERROR : Ui.ACCENT, Graphics.COLOR_TRANSPARENT);
        dc.drawText(w / 2, h * 22 / 100, Graphics.FONT_SMALL, _title, Ui.CENTER);

        dc.setColor(Ui.FG, Graphics.COLOR_TRANSPARENT);
        Ui.drawBlock(dc, h / 2, _body, Graphics.FONT_SMALL, w * 78 / 100);

        var footer = _footer;
        if (footer != null) {
            dc.setColor(Ui.DIM, Graphics.COLOR_TRANSPARENT);
            Ui.drawBlock(dc, h * 79 / 100, footer, Graphics.FONT_XTINY, w * 62 / 100);
        }
    }
}

// START → onSelect (if any). BACK → onBack, or default behaviour (exit at root).
class StatusDelegate extends WatchUi.BehaviorDelegate {
    private var _onSelect as Method?;
    private var _onBack as Method?;

    function initialize(onSelect as Method?, onBack as Method?) {
        BehaviorDelegate.initialize();
        _onSelect = onSelect;
        _onBack = onBack;
    }

    function onSelect() as Boolean {
        var cb = _onSelect;
        if (cb != null) {
            cb.invoke();
            return true;
        }
        return false;
    }

    function onBack() as Boolean {
        var cb = _onBack;
        if (cb != null) {
            cb.invoke();
            return true;
        }
        return false;
    }
}
