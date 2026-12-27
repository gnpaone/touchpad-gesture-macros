import Gio from 'gi://Gio';

import {
    DBUS_BUS_NAME,
    DBUS_INTERFACE_XML,
    DBUS_OBJECT_PATH,
} from '../shared/constants.js';
import { safeParseJson } from '../shared/actions.js';

const ExtensionProxy = Gio.DBusProxy.makeProxyWrapper(DBUS_INTERFACE_XML);

export function checkEvdevInstalledSync() {
    try {
        const proc = Gio.Subprocess.new(
            ['python3', '-c', 'import evdev'],
            Gio.SubprocessFlags.STDERR_SILENCE | Gio.SubprocessFlags.STDOUT_SILENCE
        );
        return Boolean(proc.wait_check(null));
    } catch {
        return false;
    }
}

export function checkEvdevInstalled(callback) {
    try {
        const proc = Gio.Subprocess.new(
            ['python3', '-c', 'import evdev'],
            Gio.SubprocessFlags.STDERR_SILENCE | Gio.SubprocessFlags.STDOUT_SILENCE
        );
        proc.wait_check_async(null, (p, res) => {
            try {
                callback(Boolean(p.wait_check_finish(res)));
            } catch {
                callback(false);
            }
        });
    } catch {
        callback(false);
    }
}

export class ExtensionBridge {
    constructor() {
        this._proxy = null;
        this._sigIds = [];
        this._statusListeners = new Set();
        this._posListeners = new Set();
        this._eventListeners = new Set();
        this._recListeners = new Set();
        this._normalizeCallbacks = new Map();
        this._normalizeSeq = 0;

        this._proxy = new ExtensionProxy(
            Gio.DBus.session,
            DBUS_BUS_NAME,
            DBUS_OBJECT_PATH,
            (proxy, err) => {
                if (err || !proxy)
                    return;
                this._connectSignals();
                this.getStatusAsync();
            }
        );
    }

    _connectSignals() {
        if (!this._proxy)
            return;
        this._sigIds.push(
            this._proxy.connectSignal('StatusChanged', (_p, _s, [json]) => {
                const status = safeParseJson(json, {});
                for (const fn of this._statusListeners)
                    fn(status);
            }),
            this._proxy.connectSignal('TouchPosition', (_p, _s, [json]) => {
                const pos = safeParseJson(json, {});
                for (const fn of this._posListeners)
                    fn(pos);
            }),
            this._proxy.connectSignal('ActionTriggered', (_p, _s, [json]) => {
                const ev = safeParseJson(json, {});
                for (const fn of this._eventListeners)
                    fn(ev);
            }),
            this._proxy.connectSignal('RecordingPreview', (_p, _s, [json]) => {
                const pts = safeParseJson(json, []);
                for (const l of this._recListeners)
                    l.onPreview(pts);
            }),
            this._proxy.connectSignal('RecordingFinished', (_p, _s, [json]) => {
                const pts = safeParseJson(json, []);
                for (const l of this._recListeners)
                    l.onFinished(pts);
            }),
            this._proxy.connectSignal('RecordingCancelled', (_p, _s, [reason]) => {
                for (const l of this._recListeners)
                    l.onCancelled(reason);
            }),
            this._proxy.connectSignal('StrokeNormalized', (_p, _s, [reqId, json]) => {
                const cb = this._normalizeCallbacks.get(reqId);
                if (cb) {
                    this._normalizeCallbacks.delete(reqId);
                    cb(safeParseJson(json, []));
                }
            })
        );
    }

    getStatusAsync() {
        if (!this._proxy)
            return;
        this._proxy.GetStatusRemote((res, err) => {
            if (err || !res)
                return;
            const status = safeParseJson(res[0], {});
            for (const fn of this._statusListeners)
                fn(status);
        });
    }

    setMonitor(enabled) {
        if (this._proxy)
            this._proxy.SetMonitorRemote(Boolean(enabled), () => { });
    }

    restartDaemon() {
        if (this._proxy)
            this._proxy.RestartDaemonRemote(() => { });
    }

    startRecording() {
        if (this._proxy)
            this._proxy.StartRecordingRemote(() => { });
    }

    cancelRecording() {
        if (this._proxy)
            this._proxy.CancelRecordingRemote(() => { });
    }

    normalizeStroke(points, callback) {
        if (!this._proxy)
            return;
        const reqId = `norm_${++this._normalizeSeq}`;
        this._normalizeCallbacks.set(reqId, callback);
        this._proxy.NormalizeStrokeRemote(reqId, JSON.stringify(points), () => { });
    }

    testAction(action) {
        if (this._proxy)
            this._proxy.TestActionRemote(JSON.stringify(action), () => { });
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
        this.setMonitor(false);
        this.cancelRecording();
        if (this._proxy) {
            for (const id of this._sigIds)
                this._proxy.disconnectSignal(id);
        }
        this._sigIds = [];
        this._statusListeners.clear();
        this._posListeners.clear();
        this._eventListeners.clear();
        this._recListeners.clear();
        this._normalizeCallbacks.clear();
        this._proxy = null;
    }
}
