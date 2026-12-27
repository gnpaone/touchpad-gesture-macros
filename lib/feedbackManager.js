import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

export class FeedbackManager {
    constructor(settings, extension, callbacks = {}) {
        this._settings = settings;
        this._extension = extension;
        this._callbacks = callbacks;
        this._indicator = null;
        this._statusItem = null;
        this._enableSwitch = null;
        this._icon = null;
        this._toastActor = null;
        this._toastIcon = null;
        this._toastLabel = null;
        this._toastTimeoutId = 0;
        this._signalIds = [];
        this._lastStatus = null;

        this._signalIds.push(
            this._settings.connect('changed::show-panel-indicator', () => this._syncIndicator()),
            this._settings.connect('changed::enabled', () => this._syncEnabledState())
        );

        this._syncIndicator();
    }

    showOsd(iconName, label = null, level = null, maxLevel = 1) {
        if (!this._settings.get_boolean('show-osd'))
            return;
        try {
            const gicon = Gio.Icon.new_for_string(iconName);
            const mgr = Main.osdWindowManager;
            if (typeof mgr.showAll === 'function')
                mgr.showAll(gicon, label, level, maxLevel);
            else if (typeof mgr.showOne === 'function')
                mgr.showOne(-1, gicon, label, level, maxLevel);
            else if (typeof mgr.show === 'function')
                mgr.show(-1, gicon, label, level, maxLevel);
        } catch { }
    }

    showToast(text, iconName = 'input-touchpad-symbolic', durationMs = 1300) {
        if (!this._settings.get_boolean('show-hud-toast'))
            return;

        this._ensureToast();
        if (!this._toastActor)
            return;

        this._toastIcon.icon_name = iconName || 'input-touchpad-symbolic';
        this._toastLabel.text = text;

        const monitor = Main.layoutManager.primaryMonitor;
        if (monitor) {
            this._toastActor.show();
            this._toastActor.opacity = 0;
            const [, natW] = this._toastActor.get_preferred_width(-1);
            const [, natH] = this._toastActor.get_preferred_height(-1);
            this._toastActor.set_position(
                Math.round(monitor.x + (monitor.width - natW) / 2),
                Math.round(monitor.y + monitor.height - natH - 96)
            );
        }

        this._toastActor.remove_all_transitions();
        this._toastActor.ease({
            opacity: 255,
            duration: 110,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });

        if (this._toastTimeoutId) {
            GLib.Source.remove(this._toastTimeoutId);
            this._toastTimeoutId = 0;
        }
        this._toastTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, durationMs, () => {
            this._toastTimeoutId = 0;
            if (this._toastActor) {
                this._toastActor.ease({
                    opacity: 0,
                    duration: 220,
                    mode: Clutter.AnimationMode.EASE_IN_QUAD,
                    onComplete: () => this._toastActor?.hide(),
                });
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    setEdgeActive(active, zone) {
        if (!this._icon)
            return;
        if (active && zone)
            this._icon.opacity = 255;
        else
            this._syncEnabledState();
    }

    updateStatus(status) {
        this._lastStatus = status;
        if (!this._statusItem)
            return;
        if (status?.ok)
            this._statusItem.label.text = status.touchpadName || 'Touchpad Connected';
        else if (status?.error === 'missing_evdev')
            this._statusItem.label.text = 'Missing dependency: python-evdev';
        else if (status?.error === 'permission_denied')
            this._statusItem.label.text = 'Permission needed (/dev/input)';
        else
            this._statusItem.label.text = status?.message || 'Waiting for touchpad...';
        this._syncEnabledState();
    }

    _ensureToast() {
        if (this._toastActor)
            return;
        this._toastActor = new St.BoxLayout({
            reactive: false,
            can_focus: false,
            track_hover: false,
            style: [
                'background-color: rgba(24, 24, 28, 0.90);',
                'border: 1px solid rgba(255, 255, 255, 0.16);',
                'border-radius: 999px;',
                'padding: 8px 16px;',
                'spacing: 8px;',
                'box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);',
            ].join(' '),
        });
        this._toastIcon = new St.Icon({
            icon_name: 'input-touchpad-symbolic',
            icon_size: 16,
            style: 'color: #ffffff;',
        });
        this._toastLabel = new St.Label({
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
            style: 'color: #ffffff; font-weight: 600; font-size: 13px;',
        });
        this._toastActor.add_child(this._toastIcon);
        this._toastActor.add_child(this._toastLabel);
        this._toastActor.hide();
        Main.uiGroup.add_child(this._toastActor);
    }

    _syncIndicator() {
        const show = this._settings.get_boolean('show-panel-indicator');
        if (show && !this._indicator)
            this._createIndicator();
        else if (!show && this._indicator)
            this._destroyIndicator();
    }

    _createIndicator() {
        this._indicator = new PanelMenu.Button(0.0, 'Touchpad Gesture Macros', false);
        this._icon = new St.Icon({
            icon_name: 'input-touchpad-symbolic',
            style_class: 'system-status-icon',
        });
        this._indicator.add_child(this._icon);

        this._statusItem = new PopupMenu.PopupMenuItem('Touchpad starting...', { reactive: false });
        this._indicator.menu.addMenuItem(this._statusItem);

        this._indicator.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._enableSwitch = new PopupMenu.PopupSwitchMenuItem(
            'Enable Gesture Macros',
            this._settings.get_boolean('enabled')
        );
        this._enableSwitch.connect('toggled', (_item, state) => {
            if (this._settings.get_boolean('enabled') !== state)
                this._settings.set_boolean('enabled', state);
        });
        this._indicator.menu.addMenuItem(this._enableSwitch);

        const restartItem = new PopupMenu.PopupMenuItem('Restart Touchpad Helper');
        restartItem.connect('activate', () => this._callbacks.onRestart?.());
        this._indicator.menu.addMenuItem(restartItem);

        const prefsItem = new PopupMenu.PopupMenuItem('Preferences...');
        prefsItem.connect('activate', () => this._extension.openPreferences());
        this._indicator.menu.addMenuItem(prefsItem);

        Main.panel.addToStatusArea('touchpad-gesture-macros', this._indicator);
        if (this._lastStatus)
            this.updateStatus(this._lastStatus);
        else
            this._syncEnabledState();
    }

    _syncEnabledState() {
        const enabled = this._settings.get_boolean('enabled');
        if (this._enableSwitch && this._enableSwitch.state !== enabled)
            this._enableSwitch.setToggleState(enabled);
        if (this._icon) {
            if (!enabled)
                this._icon.opacity = 110;
            else if (this._lastStatus && !this._lastStatus.ok)
                this._icon.opacity = 155;
            else
                this._icon.opacity = 255;
        }
    }

    _destroyIndicator() {
        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
            this._statusItem = null;
            this._enableSwitch = null;
            this._icon = null;
        }
    }

    destroy() {
        for (const id of this._signalIds)
            this._settings.disconnect(id);
        this._signalIds = [];

        if (this._toastTimeoutId) {
            GLib.Source.remove(this._toastTimeoutId);
            this._toastTimeoutId = 0;
        }
        if (this._toastActor) {
            this._toastActor.destroy();
            this._toastActor = null;
            this._toastIcon = null;
            this._toastLabel = null;
        }
        this._destroyIndicator();
    }
}
