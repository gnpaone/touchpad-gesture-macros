import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    DAEMON_BUS_NAME,
    DAEMON_INTERFACE_XML,
    DAEMON_OBJECT_PATH,
    DBUS_BUS_NAME,
    DBUS_INTERFACE_XML,
    DBUS_OBJECT_PATH,
} from '../shared/constants.js';
import { safeParseJson } from '../shared/actions.js';

const DaemonProxy = Gio.DBusProxy.makeProxyWrapper(DAEMON_INTERFACE_XML);
const ExtensionProxy = Gio.DBusProxy.makeProxyWrapper(DBUS_INTERFACE_XML);

export function checkDaemonAvailableSync() {
    const names = new Set();
    for (const method of ['ListNames', 'ListActivatableNames']) {
        const reply = Gio.DBus.session.call_sync(
            'org.freedesktop.DBus',
            '/org/freedesktop/DBus',
            'org.freedesktop.DBus',
            method,
            null,
            new GLib.VariantType('(as)'),
            Gio.DBusCallFlags.NONE,
            1000,
            null
        );
        for (const n of reply.deep_unpack()[0])
            names.add(n);
    }
    return names.has(DAEMON_BUS_NAME);
}

export function checkDaemonAvailable(callback) {
    let pending = 2;
    let found = false;
    const done = () => {
        pending--;
        if (pending === 0)
            callback(found);
    };
    for (const method of ['ListNames', 'ListActivatableNames']) {
        Gio.DBus.session.call(
            'org.freedesktop.DBus',
            '/org/freedesktop/DBus',
            'org.freedesktop.DBus',
            method,
            null,
            new GLib.VariantType('(as)'),
            Gio.DBusCallFlags.NONE,
            1000,
            null,
            (conn, res) => {
                try {
                    const reply = conn.call_finish(res);
                    if (reply.deep_unpack()[0].includes(DAEMON_BUS_NAME))
                        found = true;
                } catch (err) {
                    log(`[touchpad-gesture-macros] D-Bus ${method} check failed: ${err.message}`);
                }
                done();
            }
        );
    }
}

function _startDaemonService(callback) {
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
            try {
                conn.call_finish(res);
            } catch (err) {
                log(`[touchpad-gesture-macros] StartServiceByName failed: ${err.message}`);
            }
            if (callback)
                callback();
        }
    );
}

export class ExtensionBridge {
    constructor() {
        this._daemonProxy = null;
        this._extProxy = null;
        this._daemonSigIds = [];
        this._extSigIds = [];
        this._statusListeners = new Set();
        this._posListeners = new Set();
        this._eventListeners = new Set();
        this._recListeners = new Set();
        this._normalizeCallbacks = new Map();
        this._normalizeSeq = 0;
        this._monitorWanted = false;
        this._restartTimerId = 0;

        this._watchId = Gio.bus_watch_name(
            Gio.BusType.SESSION,
            DAEMON_BUS_NAME,
            Gio.BusNameWatcherFlags.AUTO_START,
            () => {
                if (!this._watchId)
                    return;
                if (this._daemonProxy)
                    this._syncDaemonState();
                else
                    this._ensureDaemonProxy();
            },
            () => {
                this._disconnectDaemonProxy();
                this._emitStatus({
                    ok: false,
                    error: 'daemon_missing',
                    message: 'Daemon is not running. Click Restart Helper or re-enable the extension.',
                });
            }
        );

        this._ensureDaemonProxy();

        new ExtensionProxy(
            Gio.DBus.session,
            DBUS_BUS_NAME,
            DBUS_OBJECT_PATH,
            (proxy, err) => {
                if (!this._watchId || err || !proxy)
                    return;
                this._extProxy = proxy;
                this._extSigIds.push(
                    proxy.connectSignal('ActionTriggered', (_p, _s, [json]) => {
                        const ev = safeParseJson(json, {});
                        for (const fn of this._eventListeners)
                            fn(ev);
                    })
                );
            }
        );
    }

    _ensureDaemonProxy() {
        if (this._daemonProxy || !this._watchId)
            return;

        new DaemonProxy(
            Gio.DBus.session,
            DAEMON_BUS_NAME,
            DAEMON_OBJECT_PATH,
            (proxy, err) => {
                if (!this._watchId || err || !proxy || this._daemonProxy)
                    return;
                this._daemonProxy = proxy;
                this._connectDaemonSignals();
                this._syncDaemonState();
            }
        );
    }

    _syncDaemonState() {
        if (!this._daemonProxy)
            return;
        this.getStatusAsync();
        if (this._monitorWanted)
            this._daemonProxy.SetMonitorRemote(true, () => { });
    }

    _connectDaemonSignals() {
        this._daemonSigIds.push(
            this._daemonProxy.connectSignal('StatusChanged', (_p, _s, [json]) => {
                this._emitStatus(safeParseJson(json, {}));
            }),
            this._daemonProxy.connectSignal('TouchPosition', (_p, _s, [json]) => {
                const pos = safeParseJson(json, {});
                for (const fn of this._posListeners)
                    fn(pos);
            }),
            this._daemonProxy.connectSignal('RecordingPreview', (_p, _s, [json]) => {
                const pts = safeParseJson(json, []);
                for (const l of this._recListeners)
                    l.onPreview(pts);
            }),
            this._daemonProxy.connectSignal('RecordingFinished', (_p, _s, [json]) => {
                const pts = safeParseJson(json, []);
                for (const l of this._recListeners)
                    l.onFinished(pts);
            }),
            this._daemonProxy.connectSignal('RecordingCancelled', (_p, _s, [reason]) => {
                for (const l of this._recListeners)
                    l.onCancelled(reason);
            }),
            this._daemonProxy.connectSignal('StrokeNormalized', (_p, _s, [reqId, json]) => {
                const cb = this._normalizeCallbacks.get(reqId);
                if (cb) {
                    this._normalizeCallbacks.delete(reqId);
                    cb(safeParseJson(json, []));
                }
            })
        );
    }

    _disconnectDaemonProxy() {
        if (!this._daemonProxy)
            return;
        for (const id of this._daemonSigIds)
            this._daemonProxy.disconnectSignal(id);
        this._daemonSigIds = [];
        this._daemonProxy = null;
    }

    _emitStatus(status) {
        for (const fn of this._statusListeners)
            fn(status);
    }

    getStatusAsync() {
        if (!this._daemonProxy)
            return;
        this._daemonProxy.GetStatusRemote((res, err) => {
            if (err || !res)
                return;
            this._emitStatus(safeParseJson(res[0], {}));
        });
    }

    setMonitor(enabled) {
        this._monitorWanted = Boolean(enabled);
        if (this._daemonProxy)
            this._daemonProxy.SetMonitorRemote(this._monitorWanted, () => { });
    }

    restartDaemon() {
        if (this._restartTimerId) {
            GLib.Source.remove(this._restartTimerId);
            this._restartTimerId = 0;
        }
        this._emitStatus({
            ok: false,
            error: 'restarting',
            message: 'Restarting touchpad helper daemon...',
        });
        const startNew = () => {
            this._restartTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
                this._restartTimerId = 0;
                if (this._watchId) {
                    _startDaemonService(() => {
                        if (this._watchId)
                            this._ensureDaemonProxy();
                    });
                }
                return GLib.SOURCE_REMOVE;
            });
        };
        if (this._daemonProxy) {
            const oldProxy = this._daemonProxy;
            this._disconnectDaemonProxy();
            oldProxy.QuitRemote(() => startNew());
        } else {
            startNew();
        }
    }

    startRecording() {
        if (this._daemonProxy)
            this._daemonProxy.StartRecordingRemote(15, () => { });
    }

    cancelRecording() {
        if (this._daemonProxy)
            this._daemonProxy.CancelRecordingRemote(() => { });
    }

    normalizeStroke(points, callback) {
        if (!this._daemonProxy)
            return;
        const reqId = `norm_${++this._normalizeSeq}`;
        this._normalizeCallbacks.set(reqId, callback);
        this._daemonProxy.NormalizeStrokeRemote(reqId, JSON.stringify(points), () => { });
    }

    testAction(action) {
        if (this._extProxy)
            this._extProxy.TestActionRemote(JSON.stringify(action), () => { });
    }

    onStatus(fn) {
        this._statusListeners.add(fn);
        return () => this._statusListeners.delete(fn);
    }

    onTouchPosition(fn) {
        this._posListeners.add(fn);
        return () => this._posListeners.delete(fn);
    }

    onActionTriggered(fn) {
        this._eventListeners.add(fn);
        return () => this._eventListeners.delete(fn);
    }

    subscribeRecording(listeners) {
        this._recListeners.add(listeners);
        return () => this._recListeners.delete(listeners);
    }

    destroy() {
        if (this._restartTimerId) {
            GLib.Source.remove(this._restartTimerId);
            this._restartTimerId = 0;
        }
        if (this._watchId) {
            Gio.bus_unwatch_name(this._watchId);
            this._watchId = 0;
        }
        this.setMonitor(false);
        this.cancelRecording();
        this._disconnectDaemonProxy();
        if (this._extProxy) {
            for (const id of this._extSigIds)
                this._extProxy.disconnectSignal(id);
        }
        this._extSigIds = [];
        this._statusListeners.clear();
        this._posListeners.clear();
        this._eventListeners.clear();
        this._recListeners.clear();
        this._normalizeCallbacks.clear();
        this._extProxy = null;
    }
}
