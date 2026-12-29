import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    DAEMON_API_VERSION,
    DAEMON_BUS_NAME,
    DAEMON_INTERFACE_XML,
    DAEMON_OBJECT_PATH,
} from '../shared/constants.js';
import { safeParseJson } from '../shared/actions.js';

const DaemonProxy = Gio.DBusProxy.makeProxyWrapper(DAEMON_INTERFACE_XML);

export function startDaemonService(callback) {
    Gio.DBus.session.call(
        'org.freedesktop.DBus',
        '/org/freedesktop/DBus',
        'org.freedesktop.DBus',
        'StartServiceByName',
        new GLib.Variant('(su)', [DAEMON_BUS_NAME, 0]),
        new GLib.VariantType('(u)'),
        Gio.DBusCallFlags.NONE,
        3000,
        null,
        (conn, res) => {
            let ok = false;
            try {
                conn.call_finish(res);
                ok = true;
            } catch (err) {
                log(`[touchpad-gesture-macros] StartServiceByName failed: ${err.message}`);
            }
            if (callback)
                callback(ok);
        }
    );
}

export class DaemonClient {
    constructor(callbacks) {
        this._callbacks = callbacks;
        this._proxy = null;
        this._sigIds = [];
        this._watchId = 0;
        this._restartTimerId = 0;
        this._lastConfig = null;
        this._lastStatus = {
            apiVersion: DAEMON_API_VERSION,
            ok: false,
            error: 'daemon_missing',
            message: 'Install touchpad-gesture-macros-daemon — see https://github.com/gnpaone/touchpad-gesture-macros/blob/master/README.md#setup',
            touchpadName: '',
            touchpadPath: '',
            aspectRatio: 1.5,
            keyboardCount: 0,
            virtualInputOk: false,
        };
    }

    get lastStatus() {
        return this._lastStatus;
    }

    start() {
        if (this._watchId)
            return;

        this._watchId = Gio.bus_watch_name(
            Gio.BusType.SESSION,
            DAEMON_BUS_NAME,
            Gio.BusNameWatcherFlags.AUTO_START,
            () => {
                if (this._proxy)
                    this._syncProxyState();
                else
                    this._ensureProxy();
            },
            () => {
                this._disconnectProxy();
                this._updateStatus({
                    ok: false,
                    error: 'daemon_missing',
                    message: 'Daemon is not running. See https://github.com/gnpaone/touchpad-gesture-macros/blob/master/README.md#setup',
                });
            }
        );
        this._ensureProxy();
    }

    stop() {
        if (this._restartTimerId) {
            GLib.Source.remove(this._restartTimerId);
            this._restartTimerId = 0;
        }
        if (this._watchId) {
            Gio.bus_unwatch_name(this._watchId);
            this._watchId = 0;
        }
        if (this._proxy) {
            this._proxy.QuitRemote(() => { });
            this._disconnectProxy();
        }
    }

    restart() {
        if (this._restartTimerId) {
            GLib.Source.remove(this._restartTimerId);
            this._restartTimerId = 0;
        }
        const startNew = () => {
            this._restartTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
                this._restartTimerId = 0;
                startDaemonService(() => {
                    if (this._watchId)
                        this._ensureProxy();
                });
                return GLib.SOURCE_REMOVE;
            });
        };
        if (this._proxy) {
            const oldProxy = this._proxy;
            this._disconnectProxy();
            oldProxy.QuitRemote(() => startNew());
        } else {
            startNew();
        }
    }

    configure(config) {
        this._lastConfig = config;
        if (this._proxy)
            this._proxy.ConfigureRemote(JSON.stringify(config), () => { });
    }

    requestStatus() {
        if (this._proxy)
            this._proxy.RefreshStatusRemote(() => { });
    }

    sendKeyCombo(combo, releaseModifier = true, keycodes = null) {
        if (!this._proxy)
            return;
        const codes = Array.isArray(keycodes) ? keycodes : [];
        this._proxy.SendKeyComboRemote(combo || '', Boolean(releaseModifier), codes, () => { });
    }

    sendMouseAction(action, amount = 3) {
        if (this._proxy)
            this._proxy.SendMouseActionRemote(action, Math.round(amount), () => { });
    }

    _ensureProxy() {
        if (this._proxy)
            return;

        new DaemonProxy(
            Gio.DBus.session,
            DAEMON_BUS_NAME,
            DAEMON_OBJECT_PATH,
            (proxy, err) => {
                if (err || !proxy) {
                    this._updateStatus({
                        ok: false,
                        error: 'daemon_missing',
                        message: err ? err.message : 'Unable to connect to daemon over D-Bus.',
                    });
                    return;
                }
                if (this._watchId === 0 || this._proxy)
                    return;

                this._proxy = proxy;
                this._connectSignals();
                this._syncProxyState();
            }
        );
    }

    _syncProxyState() {
        if (!this._proxy)
            return;
        if (this._lastConfig)
            this._proxy.ConfigureRemote(JSON.stringify(this._lastConfig), () => { });
        this._proxy.GetStatusRemote((res, statusErr) => {
            if (!statusErr && res)
                this._updateStatus(safeParseJson(res[0], {}));
        });
    }

    _connectSignals() {
        this._sigIds = [
            this._proxy.connectSignal('StatusChanged', (_p, _s, [json]) => {
                this._updateStatus(safeParseJson(json, {}));
            }),
            this._proxy.connectSignal('EdgeActive', (_p, _s, [active, zone, slot]) => {
                this._callbacks.onEvent({ type: 'edge_active', active, zone, slot });
            }),
            this._proxy.connectSignal('EdgeSwipe', (_p, _s, [zone, direction, steps]) => {
                this._callbacks.onEvent({ type: 'edge_swipe', zone, direction, steps });
            }),
            this._proxy.connectSignal('EdgeTap', (_p, _s, [zone, slot]) => {
                this._callbacks.onEvent({ type: 'edge_tap', zone, slot });
            }),
            this._proxy.connectSignal('EdgeDoubleTap', (_p, _s, [zone, slot]) => {
                this._callbacks.onEvent({ type: 'edge_double_tap', zone, slot });
            }),
            this._proxy.connectSignal('GestureMatched', (_p, _s, [id, name, score]) => {
                this._callbacks.onEvent({ type: 'gesture_matched', id, name, score });
            }),
            this._proxy.connectSignal('GestureUnmatched', (_p, _s, [score]) => {
                this._callbacks.onEvent({ type: 'gesture_unmatched', score });
            }),
            this._proxy.connectSignal('ErrorOccurred', (_p, _s, [message]) => {
                this._callbacks.onEvent({ type: 'error', message });
            }),
        ];
    }

    _disconnectProxy() {
        if (!this._proxy)
            return;
        for (const id of this._sigIds)
            this._proxy.disconnectSignal(id);
        this._sigIds = [];
        this._proxy = null;
    }

    _updateStatus(status) {
        this._lastStatus = { ...this._lastStatus, ...status };
        this._callbacks.onStatus(this._lastStatus);
    }
}
