import Toybox.Application;
import Toybox.Lang;
import Toybox.WatchUi;

class TelegarmApp extends Application.AppBase {
    private var _flow as Flow?;

    function initialize() {
        AppBase.initialize();
    }

    function getInitialView() as [WatchUi.Views] or [WatchUi.Views, WatchUi.InputDelegates] {
        var flow = new Flow();
        _flow = flow;
        return flow.initialView();
    }

    function onStop(state as Dictionary?) as Void {
        var flow = _flow;
        if (flow != null) {
            flow.shutdown();
        }
        _flow = null;
    }
}
