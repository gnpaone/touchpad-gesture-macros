import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import { MODIFIER_OPTIONS } from '../shared/constants.js';
import {
    exportSettingsToJson,
    importSettingsFromJson,
    resetAllToDefaultsAsync,
} from '../shared/backup.js';
import { bindComboRow, bindDoubleSpinRow, bindIntSpinRow } from './helpers.js';

Gio._promisify(Gio.File.prototype, 'replace_contents_async', 'replace_contents_finish');

function _makeJsonFilterStore() {
    const filter = new Gtk.FileFilter();
    filter.set_name('JSON files');
    filter.add_pattern('*.json');
    const filters = new Gio.ListStore({ item_type: Gtk.FileFilter });
    filters.append(filter);
    return filters;
}

export function buildOverviewPage({
    window,
    settings,
    bridge,
    extensionDir,
    touchpadMap,
    cleanupFns,
    isClosed,
    reloadFullUi,
    showToast,
}) {
    const page = new Adw.PreferencesPage({
        title: 'Overview',
        icon_name: 'input-touchpad-symbolic',
    });

    const statusGroup = new Adw.PreferencesGroup({ title: 'Touchpad Helper Status' });
    page.add(statusGroup);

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
    page.add(mapGroup);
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
    page.add(modGroup);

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

    const feelGroup = new Adw.PreferencesGroup({ title: 'Feedback & Timing' });
    page.add(feelGroup);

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
        description: 'Export your configuration and gestures to a JSON file, import a backup, or reset to defaults.',
    });
    page.add(backupGroup);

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
        fileDialog.set_filters(_makeJsonFilterStore());
        fileDialog.save(window, null, (dlg, res) => {
            let file;
            try {
                file = dlg.save_finish(res);
            } catch {
                return;
            }
            const bytes = new TextEncoder().encode(exportSettingsToJson(settings));
            file.replace_contents_async(
                bytes,
                null,
                false,
                Gio.FileCreateFlags.REPLACE_DESTINATION,
                null
            ).then(() => {
                if (!isClosed())
                    showToast(`Exported backup to ${file.get_basename()}`);
            }).catch(err => {
                if (!isClosed())
                    showToast(`Export failed: ${err.message}`);
            });
        });
    });

    const importBtn = new Gtk.Button({
        label: 'Import JSON…',
        icon_name: 'document-open-symbolic',
        valign: Gtk.Align.CENTER,
    });
    importBtn.connect('clicked', () => {
        const fileDialog = new Gtk.FileDialog({ title: 'Import Touchpad Gesture Macros Backup' });
        fileDialog.set_filters(_makeJsonFilterStore());
        fileDialog.open(window, null, (dlg, res) => {
            let file;
            try {
                file = dlg.open_finish(res);
            } catch {
                return;
            }
            file.load_contents_async(null)
                .then(([rawBytes]) => {
                    const text = new TextDecoder('utf-8').decode(rawBytes);
                    const { applied, skipped } = importSettingsFromJson(settings, text);
                    if (isClosed())
                        return;
                    reloadFullUi();
                    const suffix = skipped.length ? ` (${skipped.length} ignored)` : '';
                    showToast(`Imported ${applied} settings${suffix}`);
                })
                .catch(err => {
                    if (!isClosed())
                        showToast(`Import failed: ${err.message}`);
                });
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
                    if (isClosed())
                        return;
                    reloadFullUi();
                    showToast('Reset all settings');
                })
                .catch(err => {
                    if (!isClosed())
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

    cleanupFns.push(
        bridge.onStatus(status => {
            if (status && status.ok) {
                statusIcon.icon_name = 'emblem-ok-symbolic';
                statusRow.title = status.touchpadName || 'Touchpad Connected';
                const vi = status.virtualInputOk ? 'Virtual input ready' : 'Virtual input unavailable (check /dev/uinput)';
                statusRow.subtitle = `${status.touchpadPath || ''} · ${status.keyboardCount || 0} keyboards · ${vi}`;
                if (status.aspectRatio)
                    touchpadMap.setAspectRatio(status.aspectRatio);
            } else {
                statusIcon.icon_name = 'dialog-warning-symbolic';
                if (status && status.error === 'restarting')
                    statusRow.title = 'Restarting touchpad helper...';
                else if (status && status.error === 'daemon_missing')
                    statusRow.title = 'Daemon not installed / running';
                else if (status && status.error === 'permission_denied')
                    statusRow.title = 'Permission required for /dev/input';
                else
                    statusRow.title = 'Touchpad helper not connected';
                statusRow.subtitle = (status && status.message) || 'Install touchpad-gesture-macros-daemon (cargo/AUR/deb/rpm) and run install-service.';
            }
        }),
        bridge.onTouchPosition(pos => touchpadMap.setFingerState(pos)),
        bridge.onActionTriggered(ev => {
            lastEventRow.subtitle = (ev && ev.label) || JSON.stringify(ev);
        }),
        () => window.remove_controller(modKeyCtrl)
    );

    return page;
}
