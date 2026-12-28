import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    DBUS_BUS_NAME,
    DBUS_INTERFACE_XML,
    DBUS_OBJECT_PATH,
} from '../shared/constants.js';

export class ExtensionDbusService {
    constructor(handlers) {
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
            this._dbusImpl.unexport();
            this._dbusImpl = null;
        }
    }

    TestAction(actionJson) {
        let action;
        try {
            action = JSON.parse(actionJson);
        } catch {
            return;
        }
        this._handlers.testAction(action);
    }

    emitActionTriggered(event) {
        if (!this._dbusImpl)
            return;
        this._dbusImpl.emit_signal('ActionTriggered', new GLib.Variant('(s)', [JSON.stringify(event)]));
    }
}
