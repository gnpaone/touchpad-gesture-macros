import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import { formatActionSummary, loadGestures, saveGestures } from '../shared/actions.js';
import { loadDefaultGesturesAsync } from '../shared/backup.js';
import { bindDoubleSpinRow } from './helpers.js';
import { GestureCanvas } from './gestureCanvas.js';
import { openGestureDialog } from './gestureDialog.js';

export function buildGesturesPage({
    window,
    settings,
    bridge,
    extensionDir,
    cleanupFns,
    isClosed,
    showToast,
}) {
    const page = new Adw.PreferencesPage({
        title: 'Gestures',
        icon_name: 'draw-freehand-symbolic',
    });

    const gSettingsGroup = new Adw.PreferencesGroup({
        title: 'Interior Single-Finger Gestures',
        description: 'Draw single-finger shapes in the center of your touchpad (outside enabled edges) while holding the modifier key.',
    });
    page.add(gSettingsGroup);

    const gEnRow = new Adw.SwitchRow({ title: 'Enable Single-Finger Gestures' });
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
    page.add(gListGroup);

    const headerBtnBox = new Gtk.Box({ spacing: 6, valign: Gtk.Align.CENTER });
    const addBtn = new Gtk.Button({
        label: 'Record New Gesture',
        icon_name: 'list-add-symbolic',
        css_classes: ['suggested-action'],
    });
    const restoreBtn = new Gtk.Button({
        label: 'Restore Defaults',
        tooltip_text: 'Reset gesture list to default gestures',
    });
    headerBtnBox.append(restoreBtn);
    headerBtnBox.append(addBtn);
    gListGroup.set_header_suffix(headerBtnBox);

    let gestureRows = [];
    let gestures = loadGestures(settings);

    const persistGestures = () => saveGestures(settings, gestures);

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
                if (isClosed())
                    return;
                gestures = defaults;
                persistGestures();
                rebuildGestureList();
                showToast('Restored default gestures');
            })
            .catch(err => {
                if (!isClosed())
                    showToast(`Restore failed: ${err.message}`);
            });
    });

    rebuildGestureList();
    return page;
}
