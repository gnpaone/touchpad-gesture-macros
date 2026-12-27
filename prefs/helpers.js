import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';

import { formatActionSummary } from '../shared/actions.js';
import { openActionEditor } from './actionEditor.js';

export function bindComboRow(row, settings, key, options, extraOnChange = null) {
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
        if (extraOnChange)
            extraOnChange(options[idx].id);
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
        if (extraOnChange)
            extraOnChange(opt.id);
    });

    const sigId = settings.connect(`changed::${key}`, sync);
    return () => settings.disconnect(sigId);
}

export function bindIntSpinRow(row, settings, key) {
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

export function bindDoubleSpinRow(row, settings, key) {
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

export function makeActionPickerRow(window, bridge, title, action, onChanged) {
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
