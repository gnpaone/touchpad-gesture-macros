import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';

import { TOP_TRIGGER_MODES } from '../shared/constants.js';
import {
    formatActionSummary,
    getSwipePresetsForAxis,
    loadEdgeConfigs,
} from '../shared/actions.js';
import { makeActionPickerRow } from './helpers.js';

export function buildEdgesPage({ window, settings, bridge, refreshMap }) {
    const page = new Adw.PreferencesPage({
        title: 'Edges & Macros',
        icon_name: 'view-fullscreen-symbolic',
    });

    const buildSideOrBottomEdge = (key, title, description, isHorizontal) => {
        const group = new Adw.PreferencesGroup({ title, description });
        page.add(group);

        const cfg = loadEdgeConfigs(settings)[key.replace('-edge-config', '')];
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
    page.add(topGroup);

    const topCfg = loadEdgeConfigs(settings).top;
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
    page.add(slotGroup);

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

            expander.add_row(makeActionPickerRow(
                window,
                bridge,
                'Action',
                slot.action,
                updated => {
                    slot.action = updated;
                    expander.subtitle = slot.enabled ? formatActionSummary(updated) : 'Disabled';
                    saveTop();
                }
            ));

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

    return page;
}
