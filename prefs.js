import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {
    DBUS_BUS_NAME,
    DBUS_INTERFACE_XML,
    DBUS_OBJECT_PATH,
    MODIFIER_OPTIONS,
    TOP_TRIGGER_MODES,
} from './shared/constants.js';
import {
    ensureDefaultsLoadedAsync,
    exportSettingsToJson,
    importSettingsFromJson,
    loadDefaultGesturesAsync,
    resetAllToDefaultsAsync,
} from './shared/backup.js';
import {
    formatActionSummary,
    getSwipePresetsForAxis,
    loadEdgeConfigs,
    loadGestures,
    safeParseJson,
    saveGestures,
} from './shared/actions.js';
import { TouchpadMapWidget } from './ui/touchpadMap.js';
import { GestureCanvas } from './ui/gestureCanvas.js';
import { openActionEditor } from './ui/actionEditor.js';
import { openGestureDialog } from './ui/gestureDialog.js';

const ExtensionProxy = Gio.DBusProxy.makeProxyWrapper(DBUS_INTERFACE_XML);

class ExtensionBridge {
    constructor() {
        this._proxy = null;
        this._sigIds = [];
        this._statusListeners = new Set();
        this._posListeners = new Set();
        this._eventListeners = new Set();
        this._recListeners = new Set();
        this._normalizeCallbacks = new Map();
        this._normalizeSeq = 0;

        try {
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
        } catch { }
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
                    l.onPreview?.(pts);
            }),
            this._proxy.connectSignal('RecordingFinished', (_p, _s, [json]) => {
                const pts = safeParseJson(json, []);
                for (const l of this._recListeners)
                    l.onFinished?.(pts);
            }),
            this._proxy.connectSignal('RecordingCancelled', (_p, _s, [reason]) => {
                for (const l of this._recListeners)
                    l.onCancelled?.(reason);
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
        try {
            this._proxy.GetStatusRemote((res, err) => {
                if (err || !res)
                    return;
                const status = safeParseJson(res[0], {});
                for (const fn of this._statusListeners)
                    fn(status);
            });
        } catch { }
    }

    setMonitor(enabled) {
        try {
            this._proxy?.SetMonitorRemote(Boolean(enabled), () => { });
        } catch { }
    }

    restartDaemon() {
        try {
            this._proxy?.RestartDaemonRemote(() => { });
        } catch { }
    }

    startRecording() {
        try {
            this._proxy?.StartRecordingRemote(() => { });
        } catch { }
    }

    cancelRecording() {
        try {
            this._proxy?.CancelRecordingRemote(() => { });
        } catch { }
    }

    normalizeStroke(points, callback) {
        if (!this._proxy || typeof callback !== 'function')
            return;
        const reqId = `norm_${++this._normalizeSeq}`;
        this._normalizeCallbacks.set(reqId, callback);
        try {
            this._proxy.NormalizeStrokeRemote(reqId, JSON.stringify(points), () => { });
        } catch {
            this._normalizeCallbacks.delete(reqId);
        }
    }

    testAction(action) {
        try {
            this._proxy?.TestActionRemote(JSON.stringify(action), () => { });
        } catch { }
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
            for (const id of this._sigIds) {
                try {
                    this._proxy.disconnectSignal(id);
                } catch { }
            }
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

function bindComboRow(row, settings, key, options, extraOnChange = null) {
    const model = new Gtk.StringList();
    for (const opt of options)
        model.append(opt.title);
    row.model = model;

    let syncing = false;
    const sync = () => {
        const cur = settings.get_string(key);
        const idx = Math.max(0, options.findIndex(o => o.id === cur));
        syncing = true;
        try {
            if (row.selected !== idx)
                row.selected = idx;
            if (options[idx].subtitle)
                row.subtitle = options[idx].subtitle;
        } finally {
            syncing = false;
        }
        extraOnChange?.(options[idx].id);
    };
    sync();

    row.connect('notify::selected', () => {
        if (syncing)
            return;
        const opt = options[row.selected];
        if (!opt)
            return;
        if (opt.subtitle)
            row.subtitle = opt.subtitle;
        if (settings.get_string(key) !== opt.id)
            settings.set_string(key, opt.id);
        extraOnChange?.(opt.id);
    });

    const sigId = settings.connect(`changed::${key}`, sync);
    return () => settings.disconnect(sigId);
}

function bindIntSpinRow(row, settings, key) {
    let syncing = false;
    const sync = () => {
        const val = settings.get_int(key);
        if (Math.round(row.value) !== val) {
            syncing = true;
            try {
                row.value = val;
            } finally {
                syncing = false;
            }
        }
    };
    sync();
    row.connect('notify::value', () => {
        if (syncing)
            return;
        const val = Math.round(row.value);
        if (settings.get_int(key) !== val)
            settings.set_int(key, val);
    });
    const sigId = settings.connect(`changed::${key}`, sync);
    return () => settings.disconnect(sigId);
}

function bindDoubleSpinRow(row, settings, key) {
    let syncing = false;
    const sync = () => {
        const val = settings.get_double(key);
        if (Math.abs(row.value - val) > 1e-6) {
            syncing = true;
            try {
                row.value = val;
            } finally {
                syncing = false;
            }
        }
    };
    sync();
    row.connect('notify::value', () => {
        if (syncing)
            return;
        const val = Number(row.value.toFixed(4));
        if (Math.abs(settings.get_double(key) - val) > 1e-6)
            settings.set_double(key, val);
    });
    const sigId = settings.connect(`changed::${key}`, sync);
    return () => settings.disconnect(sigId);
}

function makeActionPickerRow(window, bridge, title, action, onChanged) {
    const row = new Adw.ActionRow({
        title,
        subtitle: formatActionSummary(action),
        activatable: true,
    });

    const testBtn = new Gtk.Button({
        icon_name: 'media-playback-start-symbolic',
        tooltip_text: 'Test Action',
        valign: Gtk.Align.CENTER,
        css_classes: ['flat'],
    });
    testBtn.connect('clicked', () => bridge.testAction(action));

    const editBtn = new Gtk.Button({
        label: 'Change',
        valign: Gtk.Align.CENTER,
    });

    const openEditor = () => {
        openActionEditor(window, action, updated => {
            action = updated;
            row.subtitle = formatActionSummary(updated);
            onChanged(updated);
        });
    };

    editBtn.connect('clicked', openEditor);
    row.connect('activated', openEditor);
    row.add_suffix(testBtn);
    row.add_suffix(editBtn);
    return row;
}

const EVDEV_INSTALL_COMMANDS = [
    { distro: 'Arch / Manjaro / EndeavourOS', cmd: 'sudo pacman -S python-evdev' },
    { distro: 'Ubuntu / Debian / Pop!_OS', cmd: 'sudo apt install python3-evdev' },
    { distro: 'Fedora', cmd: 'sudo dnf install python3-evdev' },
    { distro: 'openSUSE', cmd: 'sudo zypper install python3-evdev' },
];

function checkEvdevInstalledSync() {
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

function checkEvdevInstalled(callback) {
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

export default class TouchpadGestureMacrosPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        window.set_default_size(760, 740);
        window.search_enabled = true;

        const settings = this.getSettings();
        const bridge = new ExtensionBridge();
        const cleanupFns = [];
        let missingPage = null;
        let fullUiBuilt = false;
        let builtPages = [];
        let monitorTimerId = 0;
        let closed = false;

        const showToast = title => {
            try {
                window.add_toast(new Adw.Toast({ title }));
            } catch { }
        };

        const reloadFullUi = () => {
            if (monitorTimerId) {
                GLib.Source.remove(monitorTimerId);
                monitorTimerId = 0;
            }
            for (const fn of cleanupFns)
                fn();
            cleanupFns.length = 0;
            for (const page of builtPages) {
                try {
                    window.remove(page);
                } catch { }
            }
            builtPages = [];
            fullUiBuilt = false;
            buildFullUi();
        };

        const showMissingEvdevPage = () => {
            if (missingPage)
                return;
            missingPage = new Adw.PreferencesPage({
                title: 'Setup Required',
                icon_name: 'dialog-warning-symbolic',
            });

            const statusGroup = new Adw.PreferencesGroup();
            const statusPage = new Adw.StatusPage({
                icon_name: 'dialog-warning-symbolic',
                title: 'python-evdev is Required',
                description: 'This extension needs python-evdev to read touchpad coordinates and modifier state on Wayland. Install it for your distribution below, then click Check Again.',
                vexpand: false,
            });
            const recheckBtn = new Gtk.Button({
                label: 'Check Again',
                halign: Gtk.Align.CENTER,
                css_classes: ['suggested-action', 'pill'],
            });
            statusPage.set_child(recheckBtn);
            statusGroup.add(statusPage);
            missingPage.add(statusGroup);

            const cmdGroup = new Adw.PreferencesGroup({
                title: 'Install Commands',
                description: 'Copy and run the command matching your system:',
            });
            for (const item of EVDEV_INSTALL_COMMANDS) {
                const row = new Adw.ActionRow({
                    title: item.distro,
                    subtitle: item.cmd,
                });
                const copyBtn = new Gtk.Button({
                    icon_name: 'edit-copy-symbolic',
                    tooltip_text: 'Copy command',
                    valign: Gtk.Align.CENTER,
                    css_classes: ['flat'],
                });
                copyBtn.connect('clicked', () => {
                    Gdk.Display.get_default()?.get_clipboard()?.set(item.cmd);
                    copyBtn.icon_name = 'emblem-ok-symbolic';
                });
                row.add_suffix(copyBtn);
                cmdGroup.add(row);
            }
            missingPage.add(cmdGroup);

            const hintGroup = new Adw.PreferencesGroup({
                title: 'Input Permissions',
                description: 'Your user also needs read access to /dev/input/event* (typically via the input group: sudo usermod -aG input "$USER", then log out and back in).',
            });
            missingPage.add(hintGroup);

            recheckBtn.connect('clicked', () => {
                recheckBtn.sensitive = false;
                recheckBtn.label = 'Checking...';
                checkEvdevInstalled(ok => {
                    if (closed)
                        return;
                    if (ok) {
                        if (missingPage) {
                            window.remove(missingPage);
                            missingPage = null;
                        }
                        buildFullUi();
                        bridge.restartDaemon();
                    } else {
                        recheckBtn.sensitive = true;
                        recheckBtn.label = 'Still Missing — Check Again';
                    }
                });
            });

            window.add(missingPage);
        };

        const extensionDir = this.path;

        const buildFullUi = () => {
            if (fullUiBuilt)
                return;
            fullUiBuilt = true;

            let edges = loadEdgeConfigs(settings, extensionDir);
            const touchpadMap = new TouchpadMapWidget(edges);

            const refreshMap = () => {
                edges = loadEdgeConfigs(settings, extensionDir);
                touchpadMap.setEdgeConfigs(edges);
            };

            monitorTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
                monitorTimerId = 0;
                bridge.setMonitor(true);
                return GLib.SOURCE_REMOVE;
            });

            const overviewPage = new Adw.PreferencesPage({
                title: 'Overview',
                icon_name: 'input-touchpad-symbolic',
            });
            window.add(overviewPage);
            builtPages.push(overviewPage);

            const statusGroup = new Adw.PreferencesGroup({
                title: 'Touchpad Helper Status',
            });
            overviewPage.add(statusGroup);

            const statusRow = new Adw.ActionRow({
                title: 'Checking touchpad connection...',
                subtitle: 'Waiting for background helper daemon',
            });
            const statusIcon = new Gtk.Image({
                icon_name: 'dialog-information-symbolic',
                valign: Gtk.Align.CENTER,
            });
            statusRow.add_prefix(statusIcon);

            const restartBtn = new Gtk.Button({
                label: 'Restart Helper',
                valign: Gtk.Align.CENTER,
            });
            restartBtn.connect('clicked', () => bridge.restartDaemon());
            statusRow.add_suffix(restartBtn);
            statusGroup.add(statusRow);

            const enableRow = new Adw.SwitchRow({
                title: 'Enable Touchpad Gesture Macros',
                subtitle: 'Master switch for all edge controls, top macros, and interior gestures',
            });
            settings.bind('enabled', enableRow, 'active', Gio.SettingsBindFlags.DEFAULT);
            statusGroup.add(enableRow);

            const mapGroup = new Adw.PreferencesGroup({
                title: 'Live Touchpad Map',
                description: 'Touch your touchpad (with or without the modifier key) to test zone detection live.',
            });
            overviewPage.add(mapGroup);
            mapGroup.add(touchpadMap);

            const lastEventRow = new Adw.ActionRow({
                title: 'Last Triggered Event',
                subtitle: 'Hold your modifier key and swipe/double-tap an edge or draw a gesture',
            });
            mapGroup.add(lastEventRow);

            const modGroup = new Adw.PreferencesGroup({
                title: 'Required Modifier Key',
                description: 'All edge controls, top macros, and single-finger gestures only activate while this key is held.',
            });
            overviewPage.add(modGroup);

            const customKeyRow = new Adw.SpinRow({
                title: 'Custom Evdev Keycode',
                subtitle: 'Press Capture Key or enter a Linux evdev code',
                adjustment: new Gtk.Adjustment({
                    lower: 1,
                    upper: 767,
                    step_increment: 1,
                    value: settings.get_int('custom-modifier-keycode'),
                }),
                visible: settings.get_string('modifier-key') === 'custom',
            });
            cleanupFns.push(bindIntSpinRow(customKeyRow, settings, 'custom-modifier-keycode'));

            const captureModBtn = new Gtk.ToggleButton({
                label: 'Capture Key',
                valign: Gtk.Align.CENTER,
            });
            const modKeyCtrl = new Gtk.EventControllerKey();
            modKeyCtrl.connect('key-pressed', (_ctrl, keyval, keycode) => {
                if (!captureModBtn.active)
                    return false;
                if (keyval === Gdk.KEY_Escape) {
                    captureModBtn.active = false;
                    return true;
                }
                const evdevCode = keycode > 8 ? keycode - 8 : 0;
                if (evdevCode > 0) {
                    const keyName = Gdk.keyval_name(keyval) || `Key ${evdevCode}`;
                    settings.set_int('custom-modifier-keycode', evdevCode);
                    settings.set_string('modifier-key', 'custom');
                    customKeyRow.subtitle = `Current: ${keyName} · code ${evdevCode}`;
                }
                captureModBtn.active = false;
                return true;
            });
            window.add_controller(modKeyCtrl);
            captureModBtn.connect('toggled', () => {
                captureModBtn.label = captureModBtn.active ? 'Press any key...' : 'Capture Key';
                if (captureModBtn.active)
                    captureModBtn.grab_focus();
            });
            customKeyRow.add_suffix(captureModBtn);

            const modRow = new Adw.ComboRow({ title: 'Activation Modifier' });
            cleanupFns.push(bindComboRow(
                modRow,
                settings,
                'modifier-key',
                MODIFIER_OPTIONS,
                id => { customKeyRow.visible = (id === 'custom'); }
            ));
            modGroup.add(modRow);
            modGroup.add(customKeyRow);

            const feelGroup = new Adw.PreferencesGroup({
                title: 'Feedback & Timing',
            });
            overviewPage.add(feelGroup);

            const osdRow = new Adw.SwitchRow({
                title: 'Native GNOME OSD',
                subtitle: 'Show built-in volume, mute, and brightness overlays',
            });
            settings.bind('show-osd', osdRow, 'active', Gio.SettingsBindFlags.DEFAULT);
            feelGroup.add(osdRow);

            const toastRow = new Adw.SwitchRow({
                title: 'Floating Action Toast',
                subtitle: 'Show a subtle pill overlay when macros or gestures fire',
            });
            settings.bind('show-hud-toast', toastRow, 'active', Gio.SettingsBindFlags.DEFAULT);
            feelGroup.add(toastRow);

            const indicatorRow = new Adw.SwitchRow({
                title: 'Top Bar Indicator',
                subtitle: 'Show quick status and enable/disable toggle in the GNOME panel',
            });
            settings.bind('show-panel-indicator', indicatorRow, 'active', Gio.SettingsBindFlags.DEFAULT);
            feelGroup.add(indicatorRow);

            const grabEdgeRow = new Adw.SwitchRow({
                title: 'Freeze Cursor on Edge Zones',
                subtitle: 'Temporarily block pointer movement while holding modifier on an enabled edge',
            });
            settings.bind('grab-on-edge', grabEdgeRow, 'active', Gio.SettingsBindFlags.DEFAULT);
            feelGroup.add(grabEdgeRow);

            const dblTapRow = new Adw.SpinRow({
                title: 'Double-Tap Window (ms)',
                adjustment: new Gtk.Adjustment({ lower: 150, upper: 700, step_increment: 10 }),
            });
            cleanupFns.push(bindIntSpinRow(dblTapRow, settings, 'double-tap-ms'));
            feelGroup.add(dblTapRow);

            const swipeStepRow = new Adw.SpinRow({
                title: 'Swipe Step Distance (fraction of pad)',
                subtitle: 'Smaller = faster adjustments, larger = finer control',
                digits: 3,
                adjustment: new Gtk.Adjustment({ lower: 0.015, upper: 0.12, step_increment: 0.002 }),
            });
            cleanupFns.push(bindDoubleSpinRow(swipeStepRow, settings, 'swipe-step'));
            feelGroup.add(swipeStepRow);

            const volStepRow = new Adw.SpinRow({
                title: 'Volume Step (fraction, 0.03 = 3%)',
                digits: 2,
                adjustment: new Gtk.Adjustment({ lower: 0.01, upper: 0.15, step_increment: 0.01 }),
            });
            cleanupFns.push(bindDoubleSpinRow(volStepRow, settings, 'volume-step'));
            feelGroup.add(volStepRow);

            const brtStepRow = new Adw.SpinRow({
                title: 'Brightness Step (fraction, 0.03 = 3%)',
                digits: 2,
                adjustment: new Gtk.Adjustment({ lower: 0.01, upper: 0.15, step_increment: 0.01 }),
            });
            cleanupFns.push(bindDoubleSpinRow(brtStepRow, settings, 'brightness-step'));
            feelGroup.add(brtStepRow);

            const seekSecRow = new Adw.SpinRow({
                title: 'Media Seek Step (seconds)',
                adjustment: new Gtk.Adjustment({ lower: 1, upper: 60, step_increment: 1 }),
            });
            cleanupFns.push(bindIntSpinRow(seekSecRow, settings, 'seek-seconds'));
            feelGroup.add(seekSecRow);

            const backupGroup = new Adw.PreferencesGroup({
                title: 'Backup & Restore',
                description: 'Export your complete configuration and gestures to a JSON file, import a backup, or reset to the bundled default.',
            });
            overviewPage.add(backupGroup);

            const backupRow = new Adw.ActionRow({
                title: 'Configuration Backup',
                subtitle: 'Includes modifier, edge zones, top macro slots, timing, and all recorded gestures',
            });
            const backupBtns = new Gtk.Box({ spacing: 8, valign: Gtk.Align.CENTER });

            const exportBtn = new Gtk.Button({
                label: 'Export JSON…',
                icon_name: 'document-save-symbolic',
                valign: Gtk.Align.CENTER,
            });
            exportBtn.connect('clicked', () => {
                const fileDialog = new Gtk.FileDialog({
                    title: 'Export Touchpad Gesture Macros Backup',
                    initial_name: 'touchpad-gesture-macros-backup.json',
                });
                const filter = new Gtk.FileFilter();
                filter.set_name('JSON files');
                filter.add_pattern('*.json');
                const filters = new Gio.ListStore({ item_type: Gtk.FileFilter });
                filters.append(filter);
                fileDialog.set_filters(filters);

                fileDialog.save(window, null, (dlg, res) => {
                    let file;
                    try {
                        file = dlg.save_finish(res);
                    } catch {
                        return; // Cancelled
                    }
                    try {
                        const jsonText = exportSettingsToJson(settings);
                        const bytes = new TextEncoder().encode(jsonText);
                        file.replace_contents(
                            bytes,
                            null,
                            false,
                            Gio.FileCreateFlags.REPLACE_DESTINATION,
                            null
                        );
                        showToast(`Exported backup to ${file.get_basename()}`);
                    } catch (err) {
                        showToast(`Export failed: ${err.message}`);
                    }
                });
            });

            const importBtn = new Gtk.Button({
                label: 'Import JSON…',
                icon_name: 'document-open-symbolic',
                valign: Gtk.Align.CENTER,
            });
            importBtn.connect('clicked', () => {
                const fileDialog = new Gtk.FileDialog({
                    title: 'Import Touchpad Gesture Macros Backup',
                });
                const filter = new Gtk.FileFilter();
                filter.set_name('JSON files');
                filter.add_pattern('*.json');
                const filters = new Gio.ListStore({ item_type: Gtk.FileFilter });
                filters.append(filter);
                fileDialog.set_filters(filters);

                fileDialog.open(window, null, (dlg, res) => {
                    let file;
                    try {
                        file = dlg.open_finish(res);
                    } catch {
                        return; // Cancelled
                    }
                    try {
                        const [ok, rawBytes] = file.load_contents(null);
                        if (!ok)
                            throw new Error('Could not read file contents');
                        const text = new TextDecoder('utf-8').decode(rawBytes);
                        const { applied, skipped } = importSettingsFromJson(settings, text);
                        reloadFullUi();
                        const suffix = skipped.length ? ` (${skipped.length} ignored)` : '';
                        showToast(`Imported ${applied} settings${suffix}`);
                    } catch (err) {
                        showToast(`Import failed: ${err.message}`);
                    }
                });
            });

            const resetAllBtn = new Gtk.Button({
                label: 'Reset All',
                icon_name: 'view-refresh-symbolic',
                valign: Gtk.Align.CENTER,
                css_classes: ['destructive-action'],
            });
            resetAllBtn.connect('clicked', () => {
                const confirm = new Adw.AlertDialog({
                    heading: 'Reset all settings to defaults?',
                    body: 'This restores the default settings, replacing all edge rules, top macros, and recorded gestures.',
                });
                confirm.add_response('cancel', 'Cancel');
                confirm.add_response('reset', 'Reset All');
                confirm.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
                confirm.set_default_response('cancel');
                confirm.set_close_response('cancel');
                confirm.connect('response', (_dlg, response) => {
                    if (response !== 'reset')
                        return;
                    resetAllToDefaultsAsync(settings, extensionDir)
                        .then(() => {
                            if (closed)
                                return;
                            reloadFullUi();
                            showToast('Reset all settings');
                        })
                        .catch(err => {
                            if (!closed)
                                showToast(`Reset failed: ${err.message}`);
                        });
                });
                confirm.present(window);
            });

            backupBtns.append(exportBtn);
            backupBtns.append(importBtn);
            backupBtns.append(resetAllBtn);
            backupRow.add_suffix(backupBtns);
            backupGroup.add(backupRow);

            const edgesPage = new Adw.PreferencesPage({
                title: 'Edges & Macros',
                icon_name: 'view-fullscreen-symbolic',
            });
            window.add(edgesPage);
            builtPages.push(edgesPage);

            const buildSideOrBottomEdge = (key, title, description, isHorizontal) => {
                const group = new Adw.PreferencesGroup({ title, description });
                edgesPage.add(group);

                const cfg = loadEdgeConfigs(settings, extensionDir)[key.replace('-edge-config', '')];
                const save = () => {
                    settings.set_string(key, JSON.stringify(cfg));
                    refreshMap();
                };

                const enRow = new Adw.SwitchRow({
                    title: `Enable ${title}`,
                    active: Boolean(cfg.enabled),
                });
                enRow.connect('notify::active', () => {
                    cfg.enabled = enRow.active;
                    save();
                });
                group.add(enRow);

                const sizeRow = new Adw.SpinRow({
                    title: 'Edge Thickness (%)',
                    adjustment: new Gtk.Adjustment({
                        lower: 5,
                        upper: 30,
                        step_increment: 1,
                        value: Math.round((cfg.size ?? 0.13) * 100),
                    }),
                });
                sizeRow.connect('notify::value', () => {
                    cfg.size = Number((sizeRow.value / 100).toFixed(2));
                    save();
                });
                group.add(sizeRow);

                const presets = getSwipePresetsForAxis(isHorizontal ? 'h' : 'v');
                const swipeRow = new Adw.ComboRow({ title: 'Swipe Action' });
                const pModel = new Gtk.StringList();
                for (const p of presets)
                    pModel.append(p.title);
                swipeRow.model = pModel;
                swipeRow.selected = Math.max(0, presets.findIndex(p => p.id === cfg.swipeMode));
                group.add(swipeRow);

                const posKey = isHorizontal ? 'swipeRightAction' : 'swipeUpAction';
                const negKey = isHorizontal ? 'swipeLeftAction' : 'swipeDownAction';
                const customPosRow = makeActionPickerRow(
                    window,
                    bridge,
                    isHorizontal ? 'Custom Swipe Right Action' : 'Custom Swipe Up Action',
                    cfg[posKey],
                    act => { cfg[posKey] = act; save(); }
                );
                const customNegRow = makeActionPickerRow(
                    window,
                    bridge,
                    isHorizontal ? 'Custom Swipe Left Action' : 'Custom Swipe Down Action',
                    cfg[negKey],
                    act => { cfg[negKey] = act; save(); }
                );
                customPosRow.visible = cfg.swipeMode === 'custom';
                customNegRow.visible = cfg.swipeMode === 'custom';
                group.add(customPosRow);
                group.add(customNegRow);

                swipeRow.connect('notify::selected', () => {
                    const chosen = presets[swipeRow.selected];
                    if (!chosen)
                        return;
                    cfg.swipeMode = chosen.id;
                    customPosRow.visible = chosen.id === 'custom';
                    customNegRow.visible = chosen.id === 'custom';
                    save();
                });

                const invRow = new Adw.SwitchRow({
                    title: 'Invert Swipe Direction',
                    active: Boolean(cfg.invertSwipe),
                });
                invRow.connect('notify::active', () => {
                    cfg.invertSwipe = invRow.active;
                    save();
                });
                group.add(invRow);

                const dtEnRow = new Adw.SwitchRow({
                    title: 'Enable Double-Tap Action',
                    active: Boolean(cfg.doubleTapEnabled),
                });
                const dtActionRow = makeActionPickerRow(
                    window,
                    bridge,
                    'Double-Tap Action',
                    cfg.doubleTapAction,
                    act => { cfg.doubleTapAction = act; save(); }
                );
                dtActionRow.visible = Boolean(cfg.doubleTapEnabled);
                dtEnRow.connect('notify::active', () => {
                    cfg.doubleTapEnabled = dtEnRow.active;
                    dtActionRow.visible = dtEnRow.active;
                    save();
                });
                group.add(dtEnRow);
                group.add(dtActionRow);
            };

            buildSideOrBottomEdge(
                'left-edge-config',
                'Left Edge',
                'Default: swipe up/down for volume, double-tap to toggle mute.',
                false
            );
            buildSideOrBottomEdge(
                'right-edge-config',
                'Right Edge',
                'Default: swipe up/down for brightness (double-tap optional).',
                false
            );
            buildSideOrBottomEdge(
                'bottom-edge-config',
                'Bottom Edge',
                'Default: swipe left/right to seek forward/backward in songs/videos, double-tap for play/pause.',
                true
            );

            const topGroup = new Adw.PreferencesGroup({
                title: 'Top Edge Macro Zones',
                description: 'Split the top edge into 1 whole zone or up to 5 independent double-tap macro slots.',
            });
            edgesPage.add(topGroup);

            const topCfg = loadEdgeConfigs(settings, extensionDir).top;
            const saveTop = () => {
                settings.set_string('top-edge-config', JSON.stringify(topCfg));
                refreshMap();
            };

            const topEnRow = new Adw.SwitchRow({
                title: 'Enable Top Edge Macros',
                active: Boolean(topCfg.enabled),
            });
            topEnRow.connect('notify::active', () => {
                topCfg.enabled = topEnRow.active;
                saveTop();
            });
            topGroup.add(topEnRow);

            const topSizeRow = new Adw.SpinRow({
                title: 'Top Edge Height (%)',
                adjustment: new Gtk.Adjustment({
                    lower: 5,
                    upper: 30,
                    step_increment: 1,
                    value: Math.round((topCfg.size ?? 0.15) * 100),
                }),
            });
            topSizeRow.connect('notify::value', () => {
                topCfg.size = Number((topSizeRow.value / 100).toFixed(2));
                saveTop();
            });
            topGroup.add(topSizeRow);

            const topDivRow = new Adw.SpinRow({
                title: 'Number of Top Macro Zones',
                subtitle: '1 = entire top edge, up to 5 equal slots left-to-right',
                adjustment: new Gtk.Adjustment({
                    lower: 1,
                    upper: 5,
                    step_increment: 1,
                    value: Number(topCfg.divisions ?? 3),
                }),
            });
            topGroup.add(topDivRow);

            const topTriggerRow = new Adw.ComboRow({ title: 'Trigger Mode' });
            const tmModel = new Gtk.StringList();
            for (const m of TOP_TRIGGER_MODES)
                tmModel.append(m.title);
            topTriggerRow.model = tmModel;
            topTriggerRow.selected = Math.max(0, TOP_TRIGGER_MODES.findIndex(m => m.id === topCfg.triggerMode));
            topTriggerRow.connect('notify::selected', () => {
                const m = TOP_TRIGGER_MODES[topTriggerRow.selected];
                if (m) {
                    topCfg.triggerMode = m.id;
                    saveTop();
                }
            });
            topGroup.add(topTriggerRow);

            const slotGroup = new Adw.PreferencesGroup({ title: 'Top Macro Slot Actions' });
            edgesPage.add(slotGroup);

            let slotRows = [];
            const rebuildTopSlots = () => {
                for (const r of slotRows)
                    slotGroup.remove(r);
                slotRows = [];

                const count = Math.max(1, Math.min(5, Number(topCfg.divisions ?? 3)));
                for (let i = 0; i < count; i++) {
                    const slot = topCfg.slots[i];
                    const expander = new Adw.ExpanderRow({
                        title: `Slot ${i + 1}: ${slot.label || `Macro ${i + 1}`}`,
                        subtitle: slot.enabled ? formatActionSummary(slot.action) : 'Disabled',
                        show_enable_switch: true,
                        enable_expansion: Boolean(slot.enabled),
                    });
                    expander.connect('notify::enable-expansion', () => {
                        slot.enabled = expander.enable_expansion;
                        expander.subtitle = slot.enabled ? formatActionSummary(slot.action) : 'Disabled';
                        saveTop();
                    });

                    const labelEntry = new Adw.EntryRow({
                        title: 'Short Label',
                        text: slot.label || `Macro ${i + 1}`,
                    });
                    labelEntry.connect('changed', () => {
                        slot.label = labelEntry.text.trim() || `Macro ${i + 1}`;
                        expander.title = `Slot ${i + 1}: ${slot.label}`;
                        saveTop();
                    });
                    expander.add_row(labelEntry);

                    const actRow = makeActionPickerRow(
                        window,
                        bridge,
                        'Action',
                        slot.action,
                        updated => {
                            slot.action = updated;
                            expander.subtitle = slot.enabled ? formatActionSummary(updated) : 'Disabled';
                            saveTop();
                        }
                    );
                    expander.add_row(actRow);

                    slotGroup.add(expander);
                    slotRows.push(expander);
                }
            };

            topDivRow.connect('notify::value', () => {
                topCfg.divisions = Math.round(topDivRow.value);
                saveTop();
                rebuildTopSlots();
            });
            rebuildTopSlots();

            const gesturePage = new Adw.PreferencesPage({
                title: 'Gestures',
                icon_name: 'draw-freehand-symbolic',
            });
            window.add(gesturePage);
            builtPages.push(gesturePage);

            const gSettingsGroup = new Adw.PreferencesGroup({
                title: 'Interior Single-Finger Gestures',
                description: 'Draw single-finger shapes in the center of your touchpad (outside enabled edges) while holding the modifier key.',
            });
            gesturePage.add(gSettingsGroup);

            const gEnRow = new Adw.SwitchRow({
                title: 'Enable Single-Finger Gestures',
            });
            settings.bind('gestures-enabled', gEnRow, 'active', Gio.SettingsBindFlags.DEFAULT);
            gSettingsGroup.add(gEnRow);

            const gGrabRow = new Adw.SwitchRow({
                title: 'Freeze Cursor While Drawing',
                subtitle: 'Two-finger scroll, pinch, and physical clicks still pass through normally',
            });
            settings.bind('gesture-grab-interior', gGrabRow, 'active', Gio.SettingsBindFlags.DEFAULT);
            gSettingsGroup.add(gGrabRow);

            const gMinLenRow = new Adw.SpinRow({
                title: 'Minimum Stroke Length',
                subtitle: 'Prevents accidental triggers from tiny movements',
                digits: 2,
                adjustment: new Gtk.Adjustment({ lower: 0.08, upper: 0.50, step_increment: 0.02 }),
            });
            cleanupFns.push(bindDoubleSpinRow(gMinLenRow, settings, 'gesture-min-length'));
            gSettingsGroup.add(gMinLenRow);

            const gThreshRow = new Adw.SpinRow({
                title: 'Match Strictness (0.40 – 0.95)',
                subtitle: 'Higher = stricter shape match, lower = more forgiving',
                digits: 2,
                adjustment: new Gtk.Adjustment({ lower: 0.40, upper: 0.95, step_increment: 0.02 }),
            });
            cleanupFns.push(bindDoubleSpinRow(gThreshRow, settings, 'gesture-match-threshold'));
            gSettingsGroup.add(gThreshRow);

            const gListGroup = new Adw.PreferencesGroup({
                title: 'Recorded Gestures',
                description: 'Green dot = start of stroke, orange arrow = end direction.',
            });
            gesturePage.add(gListGroup);

            const headerBtnBox = new Gtk.Box({ spacing: 6, valign: Gtk.Align.CENTER });
            const addBtn = new Gtk.Button({
                label: 'Record New Gesture',
                icon_name: 'list-add-symbolic',
                css_classes: ['suggested-action'],
            });
            const restoreBtn = new Gtk.Button({
                label: 'Restore Defaults',
                tooltip_text: 'Reset gesture list to built-in starter gestures',
            });
            headerBtnBox.append(restoreBtn);
            headerBtnBox.append(addBtn);
            gListGroup.set_header_suffix(headerBtnBox);

            let gestureRows = [];
            let gestures = loadGestures(settings, extensionDir);

            const persistGestures = () => {
                saveGestures(settings, gestures);
            };

            const rebuildGestureList = () => {
                for (const r of gestureRows)
                    gListGroup.remove(r);
                gestureRows = [];

                if (gestures.length === 0) {
                    const empty = new Adw.ActionRow({
                        title: 'No gestures saved',
                        subtitle: 'Click "Record New Gesture" to create your first single-finger gesture.',
                    });
                    gListGroup.add(empty);
                    gestureRows.push(empty);
                    return;
                }

                for (let idx = 0; idx < gestures.length; idx++) {
                    const g = gestures[idx];
                    const row = new Adw.ActionRow({
                        title: g.name || 'Unnamed Gesture',
                        subtitle: formatActionSummary(g.action),
                    });

                    const thumb = new GestureCanvas({ size: 46, points: g.points || [] });
                    thumb.margin_end = 4;
                    row.add_prefix(thumb);

                    const toggle = new Gtk.Switch({
                        active: g.enabled !== false,
                        valign: Gtk.Align.CENTER,
                    });
                    toggle.connect('notify::active', () => {
                        g.enabled = toggle.active;
                        persistGestures();
                    });

                    const testBtn = new Gtk.Button({
                        icon_name: 'media-playback-start-symbolic',
                        tooltip_text: 'Test Action',
                        valign: Gtk.Align.CENTER,
                        css_classes: ['flat'],
                    });
                    testBtn.connect('clicked', () => bridge.testAction(g.action));

                    const editBtn = new Gtk.Button({
                        icon_name: 'document-edit-symbolic',
                        tooltip_text: 'Edit / Re-record',
                        valign: Gtk.Align.CENTER,
                        css_classes: ['flat'],
                    });
                    editBtn.connect('clicked', () => {
                        openGestureDialog(window, {
                            gesture: g,
                            bridge,
                            onSave: updated => {
                                gestures[idx] = updated;
                                persistGestures();
                                rebuildGestureList();
                            },
                        });
                    });

                    const delBtn = new Gtk.Button({
                        icon_name: 'user-trash-symbolic',
                        tooltip_text: 'Delete Gesture',
                        valign: Gtk.Align.CENTER,
                        css_classes: ['flat', 'destructive-action'],
                    });
                    delBtn.connect('clicked', () => {
                        gestures.splice(idx, 1);
                        persistGestures();
                        rebuildGestureList();
                    });

                    row.add_suffix(testBtn);
                    row.add_suffix(editBtn);
                    row.add_suffix(delBtn);
                    row.add_suffix(toggle);

                    gListGroup.add(row);
                    gestureRows.push(row);
                }
            };

            addBtn.connect('clicked', () => {
                openGestureDialog(window, {
                    bridge,
                    onSave: created => {
                        gestures.push(created);
                        persistGestures();
                        rebuildGestureList();
                    },
                });
            });

            restoreBtn.connect('clicked', () => {
                loadDefaultGesturesAsync(extensionDir)
                    .then(defaults => {
                        if (closed)
                            return;
                        gestures = defaults;
                        persistGestures();
                        rebuildGestureList();
                        showToast('Restored default gestures');
                    })
                    .catch(err => {
                        if (!closed)
                            showToast(`Restore failed: ${err.message}`);
                    });
            });

            rebuildGestureList();

            cleanupFns.push(
                bridge.onStatus(status => {
                    if (status?.ok) {
                        statusIcon.icon_name = 'emblem-ok-symbolic';
                        statusRow.title = status.touchpadName || 'Touchpad Connected';
                        const vi = status.virtualInputOk ? 'Virtual input ready' : 'Virtual input unavailable (check /dev/uinput)';
                        statusRow.subtitle = `${status.touchpadPath || ''} · ${status.keyboardCount || 0} keyboards · ${vi}`;
                        if (status.aspectRatio)
                            touchpadMap.setAspectRatio(status.aspectRatio);
                    } else {
                        statusIcon.icon_name = 'dialog-warning-symbolic';
                        if (status?.error === 'missing_evdev')
                            statusRow.title = 'Missing dependency: python-evdev';
                        else if (status?.error === 'permission_denied')
                            statusRow.title = 'Permission required for /dev/input';
                        else
                            statusRow.title = 'Touchpad helper not connected';
                        statusRow.subtitle = status?.message || 'Enable the extension and verify python-evdev & input group.';
                    }
                }),
                bridge.onTouchPosition(pos => {
                    touchpadMap.setFingerState(pos);
                }),
                bridge.onActionTriggered(ev => {
                    lastEventRow.subtitle = ev?.label || JSON.stringify(ev);
                })
            );
        };

        if (checkEvdevInstalledSync()) {
            buildFullUi();
            ensureDefaultsLoadedAsync(settings, extensionDir)
                .then(seeded => {
                    if (seeded && !closed)
                        reloadFullUi();
                })
                .catch(() => { });
        } else {
            showMissingEvdevPage();
        }

        window.connect('close-request', () => {
            closed = true;
            if (monitorTimerId) {
                GLib.Source.remove(monitorTimerId);
                monitorTimerId = 0;
            }
            for (const fn of cleanupFns)
                fn();
            cleanupFns.length = 0;
            bridge.destroy();
        });
    }
}
