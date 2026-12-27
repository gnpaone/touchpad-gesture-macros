import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    DBUS_BUS_NAME,
    DBUS_INTERFACE_XML,
    DBUS_OBJECT_PATH,
} from '../shared/constants.js';

export class ExtensionDbusService {
    constructor(handlers = {}) {
        this._handlers = handlers;
        this._dbusImpl = null;
        this._ownerId = 0;
    }

    start() {
        if (this._dbusImpl)
            return;

        this._dbusImpl = Gio.DBusExportedObject.wrapJSObject(DBUS_INTERFACE_XML, this);
        this._dbusImpl.export(Gio.DBus.session, DBUS_OBJECT_PATH);
        this._ownerId = Gio.bus_own_name(
            Gio.BusType.SESSION,
            DBUS_BUS_NAME,
            Gio.BusNameOwnerFlags.ALLOW_REPLACEMENT | Gio.BusNameOwnerFlags.REPLACE,
            null,
            null,
            null
        );
    }

    stop() {
        if (this._ownerId) {
            Gio.bus_unown_name(this._ownerId);
            this._ownerId = 0;
        }
        if (this._dbusImpl) {
            try {
                this._dbusImpl.unexport();
            } catch {}
            this._dbusImpl = null;
        }
    }

    GetStatus() {
        return JSON.stringify(this._handlers.getStatus?.() ?? {});
    }

    RefreshStatus() {
        this._handlers.refreshStatus?.();
    }

    RestartDaemon() {
        this._handlers.restartDaemon?.();
    }

    SetMonitor(enabled) {
        this._handlers.setMonitor?.(Boolean(enabled));
    }

    StartRecording() {
        this._handlers.startRecording?.();
    }

    CancelRecording() {
        this._handlers.cancelRecording?.();
    }

    NormalizeStroke(requestId, pointsJson) {
        try {
            const points = JSON.parse(pointsJson);
            this._handlers.normalizeStroke?.(String(requestId || ''), points);
        } catch {}
    }

    TestAction(actionJson) {
        try {
            const action = JSON.parse(actionJson);
            this._handlers.testAction?.(action);
        } catch {}
    }

    emitStatusChanged(status) {
        this._emit('StatusChanged', new GLib.Variant('(s)', [JSON.stringify(status)]));
    }

    emitTouchPosition(pos) {
        this._emit('TouchPosition', new GLib.Variant('(s)', [JSON.stringify(pos)]));
    }

    emitRecordingPreview(points) {
        this._emit('RecordingPreview', new GLib.Variant('(s)', [JSON.stringify(points)]));
    }

    emitRecordingFinished(points) {
        this._emit('RecordingFinished', new GLib.Variant('(s)', [JSON.stringify(points)]));
    }

    emitRecordingCancelled(reason) {
        this._emit('RecordingCancelled', new GLib.Variant('(s)', [String(reason || 'cancelled')]));
    }

    emitStrokeNormalized(requestId, points) {
        this._emit('StrokeNormalized', new GLib.Variant('(ss)', [String(requestId || ''), JSON.stringify(points)]));
    }

    emitActionTriggered(event) {
        this._emit('ActionTriggered', new GLib.Variant('(s)', [JSON.stringify(event)]));
    }

    _emit(signalName, variant) {
        if (!this._dbusImpl)
            return;
        try {
            this._dbusImpl.emit_signal(signalName, variant);
        } catch {}
    }
}
