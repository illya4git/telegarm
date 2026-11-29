import Toybox.Graphics;
import Toybox.Lang;
import Toybox.WatchUi;

// Full-screen image preview (already dithered to the screen palette by the
// proxy), centred; a status text while loading or after an error.
//   START / BACK  back to the chat
class ImageView extends WatchUi.View {
    private var _image as WatchUi.BitmapResource or Graphics.BitmapReference or Null = null;
    private var _status as String = "Loading...";
    private var _error as Boolean = false;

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
        WatchUi.requestUpdate();
    }

    function setImage(image as WatchUi.BitmapResource or Graphics.BitmapReference) as Void {
        _image = image;
        WatchUi.requestUpdate();
    }

    function onHide() as Void {
        _image = null; // the bitmap is the biggest thing on the heap
    }

    function onUpdate(dc as Graphics.Dc) as Void {
        var w = dc.getWidth();
        var h = dc.getHeight();
        dc.setColor(Ui.FG, Ui.BG);
        dc.clear();
        var image = _image;
        if (image != null) {
            dc.drawBitmap((w - image.getWidth()) / 2, (h - image.getHeight()) / 2, image);
            return;
        }
        dc.setColor(_error ? Ui.ERROR : Ui.ACCENT, Graphics.COLOR_TRANSPARENT);
        Ui.drawBlock(dc, h / 2, _status, Graphics.FONT_SMALL, w * 70 / 100);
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
