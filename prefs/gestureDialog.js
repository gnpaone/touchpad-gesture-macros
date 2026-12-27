import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';

import { formatActionSummary, makeUniqueId } from '../shared/actions.js';
import { GestureCanvas } from './gestureCanvas.js';
import { openActionEditor } from './actionEditor.js';

export function openGestureDialog(parentWidget, options = {}) {
    const {
        gesture = null,
        bridge = null,
        onSave = null,
    } = options;

    const isEdit = Boolean(gesture);
    let currentPoints = gesture?.points ? gesture.points.slice() : [];
    let currentAction = gesture?.action
        ? JSON.parse(JSON.stringify(gesture.action))
        : { type: 'toggle_overview', label: 'Toggle Overview', params: {} };

    const dialog = new Adw.Dialog({
        title: isEdit ? 'Edit Gesture' : 'Record New Gesture',
        content_width: 480,
        content_height: 580,
    });

    const toolbar = new Adw.ToolbarView();
    dialog.set_child(toolbar);

    const header = new Adw.HeaderBar({ show_start_title_buttons: false, show_end_title_buttons: false });
    const cancelBtn = new Gtk.Button({ label: 'Cancel' });
    header.pack_start(cancelBtn);
    const saveBtn = new Gtk.Button({
        label: 'Save Gesture',
        css_classes: ['suggested-action'],
        sensitive: currentPoints.length >= 2,
    });
    header.pack_end(saveBtn);
    toolbar.add_top_bar(header);

    const page = new Adw.PreferencesPage();
    toolbar.set_content(page);

    const infoGroup = new Adw.PreferencesGroup({ title: 'Gesture Details' });
    page.add(infoGroup);

    const nameEntry = new Adw.EntryRow({
        title: 'Gesture Name',
        text: gesture?.name || '',
    });
    infoGroup.add(nameEntry);

    const actionRow = new Adw.ActionRow({
        title: 'Bound Action',
        subtitle: formatActionSummary(currentAction),
        activatable: true,
    });
    const pickBtn = new Gtk.Button({ label: 'Change...', valign: Gtk.Align.CENTER });
    const openPicker = () => {
        openActionEditor(dialog, currentAction, updated => {
            currentAction = updated;
            actionRow.subtitle = formatActionSummary(currentAction);
        });
    };
    pickBtn.connect('clicked', openPicker);
    actionRow.connect('activated', openPicker);
    actionRow.add_suffix(pickBtn);
    infoGroup.add(actionRow);

    const drawGroup = new Adw.PreferencesGroup({
        title: 'Single-Finger Shape',
        description: 'Click "Record from Touchpad" and draw a single-finger stroke anywhere on your touchpad — or sketch directly in the box below with your mouse.',
    });
    page.add(drawGroup);

    const canvas = new GestureCanvas({
        interactive: true,
        points: currentPoints,
        onStrokeChanged: pts => {
            currentPoints = pts;
            saveBtn.sensitive = currentPoints.length >= 2;
            if (bridge?.normalizeStroke) {
                statusLabel.label = 'Normalizing stroke...';
                bridge.normalizeStroke(pts, normalized => {
                    if (Array.isArray(normalized) && normalized.length >= 2) {
                        currentPoints = normalized;
                        canvas.setPoints(normalized);
                        statusLabel.label = `Captured ${normalized.length} points (normalized)`;
                    }
                });
            } else {
                statusLabel.label = `Captured ${pts.length} points (raw — daemon offline)`;
            }
        },
    });
    drawGroup.add(canvas);

    const btnBox = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 8,
        halign: Gtk.Align.CENTER,
        margin_top: 8,
    });
    const recordBtn = new Gtk.Button({
        label: 'Record from Touchpad',
        icon_name: 'media-record-symbolic',
        css_classes: ['suggested-action'],
    });
    const clearBtn = new Gtk.Button({
        label: 'Clear',
        icon_name: 'edit-clear-symbolic',
    });
    btnBox.append(recordBtn);
    btnBox.append(clearBtn);
    drawGroup.add(btnBox);

    const statusLabel = new Gtk.Label({
        label: currentPoints.length >= 2 ? 'Shape ready.' : 'No gesture recorded yet.',
        css_classes: ['dim-label'],
        margin_top: 6,
    });
    drawGroup.add(statusLabel);

    let unsubscribe = null;
    const cleanup = () => {
        if (unsubscribe) {
            unsubscribe();
            unsubscribe = null;
        }
        if (bridge)
            bridge.cancelRecording();
    };

    if (bridge) {
        unsubscribe = bridge.subscribeRecording({
            onPreview: pts => {
                canvas.setPoints(pts);
            },
            onFinished: pts => {
                canvas.setRecording(false);
                recordBtn.sensitive = true;
                recordBtn.label = 'Re-record from Touchpad';
                currentPoints = pts;
                canvas.setPoints(pts);
                saveBtn.sensitive = currentPoints.length >= 2;
                statusLabel.label = `Recorded from touchpad (${pts.length} points).`;
            },
            onCancelled: reason => {
                canvas.setRecording(false);
                recordBtn.sensitive = true;
                recordBtn.label = 'Record from Touchpad';
                statusLabel.label = reason === 'too_short'
                    ? 'Stroke was too short — try drawing a larger shape.'
                    : (reason === 'timeout' ? 'Recording timed out.' : 'Recording cancelled.');
            },
        });
    } else {
        recordBtn.sensitive = false;
        statusLabel.label = 'Enable extension for live touchpad recording (mouse sketch still works).';
    }

    recordBtn.connect('clicked', () => {
        canvas.setRecording(true);
        recordBtn.sensitive = false;
        recordBtn.label = 'Waiting for stroke...';
        statusLabel.label = 'Draw one single-finger stroke on your touchpad now...';
        if (bridge)
            bridge.startRecording();
    });

    clearBtn.connect('clicked', () => {
        currentPoints = [];
        canvas.setPoints([]);
        saveBtn.sensitive = false;
        statusLabel.label = 'Cleared.';
    });

    cancelBtn.connect('clicked', () => {
        cleanup();
        dialog.close();
    });

    saveBtn.connect('clicked', () => {
        if (currentPoints.length < 2)
            return;
        const name = nameEntry.text.trim() || formatActionSummary(currentAction);
        const result = {
            id: gesture?.id || makeUniqueId('custom'),
            name,
            enabled: gesture ? gesture.enabled !== false : true,
            points: currentPoints,
            action: currentAction,
        };
        cleanup();
        onSave(result);
        dialog.close();
    });

    dialog.connect('closed', cleanup);
    dialog.present(parentWidget);
}
