import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {
    ACTION_CATALOG,
    ACTION_CATEGORIES,
    MOUSE_ACTIONS,
} from '../shared/constants.js';
import { findActionMeta, findMouseActionMeta } from '../shared/actions.js';

const XKB_EVDEV_OFFSET = 8;

const MODIFIER_CAPTURE_KEYS = [
    { mask: Gdk.ModifierType.CONTROL_MASK, name: 'Ctrl', evdev: 29 },
    { mask: Gdk.ModifierType.ALT_MASK, name: 'Alt', evdev: 56 },
    { mask: Gdk.ModifierType.SUPER_MASK, name: 'Super', evdev: 125 },
    { mask: Gdk.ModifierType.SHIFT_MASK, name: 'Shift', evdev: 42 },
];

export function openActionEditor(parentWidget, currentAction, onSave) {
    const initial = currentAction
        ? JSON.parse(JSON.stringify(currentAction))
        : { type: 'none', label: 'Disabled', params: {} };
    initial.params = initial.params || {};

    const meta = findActionMeta(initial.type);
    let selectedCategory = meta.category || 'none';
    let selectedType = initial.type || 'none';
    const params = { ...initial.params };

    const dialog = new Adw.Dialog({
        title: 'Choose Action',
        content_width: 480,
        content_height: 540,
    });

    const toolbar = new Adw.ToolbarView();
    dialog.set_child(toolbar);

    const header = new Adw.HeaderBar({ show_end_title_buttons: false, show_start_title_buttons: false });
    const cancelBtn = new Gtk.Button({ label: 'Cancel' });
    cancelBtn.connect('clicked', () => dialog.close());
    header.pack_start(cancelBtn);

    const saveBtn = new Gtk.Button({ label: 'Save', css_classes: ['suggested-action'] });
    header.pack_end(saveBtn);
    toolbar.add_top_bar(header);

    const page = new Adw.PreferencesPage();
    toolbar.set_content(page);

    const mainGroup = new Adw.PreferencesGroup({ title: 'Action Type' });
    page.add(mainGroup);

    const catRow = new Adw.ComboRow({ title: 'Category' });
    const catModel = new Gtk.StringList();
    for (const c of ACTION_CATEGORIES)
        catModel.append(c.title);
    catRow.model = catModel;
    catRow.selected = Math.max(0, ACTION_CATEGORIES.findIndex(c => c.id === selectedCategory));
    mainGroup.add(catRow);

    const actionRow = new Adw.ComboRow({ title: 'Action' });
    mainGroup.add(actionRow);

    const paramsGroup = new Adw.PreferencesGroup({ title: 'Parameters' });
    page.add(paramsGroup);

    let paramRows = [];
    const clearParamRows = () => {
        for (const r of paramRows)
            paramsGroup.remove(r);
        paramRows = [];
    };

    const addParamRow = row => {
        paramsGroup.add(row);
        paramRows.push(row);
    };

    const rebuildParams = () => {
        clearParamRows();
        const type = selectedType;
        const typeMeta = findActionMeta(type);

        if (typeMeta.hasSeconds) {
            paramsGroup.visible = true;
            const secRow = new Adw.SpinRow({
                title: 'Seek seconds per step',
                adjustment: new Gtk.Adjustment({
                    lower: 1,
                    upper: 120,
                    step_increment: 1,
                    value: Number(params.seconds ?? 5),
                }),
            });
            secRow.connect('notify::value', () => {
                params.seconds = Math.round(secRow.value);
            });
            addParamRow(secRow);
            return;
        }

        if (type === 'key_combo') {
            paramsGroup.visible = true;
            let updatingFromCapture = false;
            const comboEntry = new Adw.EntryRow({
                title: 'Shortcut',
                text: params.combo || '',
            });
            comboEntry.connect('changed', () => {
                if (updatingFromCapture)
                    return;
                params.combo = comboEntry.text.trim();
                delete params.keycodes;
            });
            addParamRow(comboEntry);

            const captureRow = new Adw.ActionRow({
                title: 'Capture from keyboard',
                subtitle: 'Records exact Linux evdev keycodes across any layout',
            });
            const recBtn = new Gtk.ToggleButton({
                label: 'Record Keys',
                valign: Gtk.Align.CENTER,
            });
            const keyCtrl = new Gtk.EventControllerKey();
            keyCtrl.connect('key-pressed', (_ctrl, keyval, keycode, state) => {
                if (!recBtn.active)
                    return false;
                const isModOnly = [
                    Gdk.KEY_Control_L, Gdk.KEY_Control_R,
                    Gdk.KEY_Alt_L, Gdk.KEY_Alt_R,
                    Gdk.KEY_Shift_L, Gdk.KEY_Shift_R,
                    Gdk.KEY_Super_L, Gdk.KEY_Super_R,
                    Gdk.KEY_Meta_L, Gdk.KEY_Meta_R,
                ].includes(keyval);
                if (isModOnly)
                    return true;

                const parts = [];
                const keycodes = [];
                for (const mod of MODIFIER_CAPTURE_KEYS) {
                    if (state & mod.mask) {
                        parts.push(mod.name);
                        keycodes.push(mod.evdev);
                    }
                }
                const displayName = Gdk.keyval_name(keyval);
                if (displayName)
                    parts.push(displayName.length === 1 ? displayName.toUpperCase() : displayName);

                const evdevCode = keycode > XKB_EVDEV_OFFSET ? keycode - XKB_EVDEV_OFFSET : 0;
                if (evdevCode > 0 && !keycodes.includes(evdevCode))
                    keycodes.push(evdevCode);

                if (parts.length > 0) {
                    const combo = parts.join('+');
                    params.combo = combo;
                    if (keycodes.length > 0)
                        params.keycodes = keycodes;
                    else
                        delete params.keycodes;

                    updatingFromCapture = true;
                    try {
                        comboEntry.text = combo;
                    } finally {
                        updatingFromCapture = false;
                    }
                }
                recBtn.active = false;
                return true;
            });
            dialog.add_controller(keyCtrl);
            recBtn.connect('toggled', () => {
                recBtn.label = recBtn.active ? 'Press combo...' : 'Record Keys';
                if (recBtn.active)
                    recBtn.grab_focus();
            });
            captureRow.add_suffix(recBtn);
            addParamRow(captureRow);

            const relRow = new Adw.SwitchRow({
                title: 'Wait for active modifier release',
                subtitle: 'Defers conflicting combos until modifier is released',
                active: params.releaseModifier !== false,
            });
            relRow.connect('notify::active', () => {
                params.releaseModifier = relRow.active;
            });
            addParamRow(relRow);
            return;
        }

        if (type === 'mouse_action') {
            paramsGroup.visible = true;
            const mRow = new Adw.ComboRow({ title: 'Mouse Action' });
            const mModel = new Gtk.StringList();
            for (const o of MOUSE_ACTIONS)
                mModel.append(o.title);
            mRow.model = mModel;
            const idx = Math.max(0, MOUSE_ACTIONS.findIndex(o => o.id === params.action));
            mRow.selected = idx;
            params.action = MOUSE_ACTIONS[idx].id;

            const amtRow = new Adw.SpinRow({
                title: 'Scroll amount',
                adjustment: new Gtk.Adjustment({
                    lower: 1,
                    upper: 20,
                    step_increment: 1,
                    value: Number(params.amount ?? 3),
                }),
                visible: Boolean(findMouseActionMeta(params.action)?.scrollable),
            });
            amtRow.connect('notify::value', () => {
                params.amount = Math.round(amtRow.value);
            });
            mRow.connect('notify::selected', () => {
                const chosen = MOUSE_ACTIONS[mRow.selected];
                if (chosen) {
                    params.action = chosen.id;
                    amtRow.visible = Boolean(chosen.scrollable);
                }
            });
            addParamRow(mRow);
            addParamRow(amtRow);
            return;
        }

        if (type === 'open_app') {
            paramsGroup.visible = true;
            const apps = Gio.AppInfo.get_all()
                .filter(a => a.should_show())
                .sort((a, b) => a.get_name().localeCompare(b.get_name()));

            const searchRow = new Adw.EntryRow({
                title: 'Filter installed apps',
            });
            const appCombo = new Adw.ComboRow({ title: 'Application' });
            let visibleApps = apps.slice();

            const refillApps = filter => {
                const f = (filter || '').toLowerCase().trim();
                visibleApps = f
                    ? apps.filter(a =>
                        a.get_name().toLowerCase().includes(f) ||
                        (a.get_id() || '').toLowerCase().includes(f))
                    : apps.slice();
                const model = new Gtk.StringList();
                for (const a of visibleApps)
                    model.append(a.get_name());
                appCombo.model = model;
                const matchIdx = visibleApps.findIndex(a => a.get_id() === params.desktopId);
                if (matchIdx >= 0)
                    appCombo.selected = matchIdx;
            };
            refillApps('');
            searchRow.connect('changed', () => refillApps(searchRow.text));
            appCombo.connect('notify::selected', () => {
                const chosen = visibleApps[appCombo.selected];
                if (chosen) {
                    params.desktopId = chosen.get_id();
                    params.appName = chosen.get_name();
                }
            });
            addParamRow(searchRow);
            addParamRow(appCombo);
            return;
        }

        if (type === 'command') {
            paramsGroup.visible = true;
            const cmdEntry = new Adw.EntryRow({
                title: 'Shell command',
                text: params.command || '',
            });
            cmdEntry.connect('changed', () => {
                params.command = cmdEntry.text.trim();
            });
            addParamRow(cmdEntry);
            return;
        }

        paramsGroup.visible = false;
    };

    let catActions = [];
    let syncingActions = false;
    const rebuildActions = () => {
        catActions = ACTION_CATALOG.filter(a => a.category === selectedCategory);
        const model = new Gtk.StringList();
        for (const a of catActions)
            model.append(a.title);
        syncingActions = true;
        actionRow.model = model;
        const idx = Math.max(0, catActions.findIndex(a => a.type === selectedType));
        actionRow.selected = idx;
        selectedType = catActions[idx]?.type ?? 'none';
        syncingActions = false;
        rebuildParams();
    };

    catRow.connect('notify::selected', () => {
        const cat = ACTION_CATEGORIES[catRow.selected];
        if (!cat)
            return;
        selectedCategory = cat.id;
        rebuildActions();
    });

    actionRow.connect('notify::selected', () => {
        if (syncingActions)
            return;
        const act = catActions[actionRow.selected];
        if (!act)
            return;
        selectedType = act.type;
        rebuildParams();
    });

    saveBtn.connect('clicked', () => {
        const chosenMeta = findActionMeta(selectedType);
        const result = {
            type: selectedType,
            label: chosenMeta.title,
            params: { ...params },
        };
        if (chosenMeta.hasSeconds)
            result.params.seconds = Number(result.params.seconds ?? 5);
        onSave?.(result);
        dialog.close();
    });

    rebuildActions();
    dialog.present(parentWidget);
}
