import {
    ACTION_CATALOG,
    MODIFIER_OPTIONS,
    MOUSE_ACTIONS,
    SWIPE_PAIR_PRESETS,
} from './constants.js';
import {
    ensureDefaultsLoaded,
    loadBundledDefaults,
} from './backup.js';

const _ACTION_META_MAP = new Map(ACTION_CATALOG.map(item => [item.type, item]));
const _MOUSE_META_MAP = new Map(MOUSE_ACTIONS.map(item => [item.id, item]));
const _SWIPE_PRESET_MAP = new Map(SWIPE_PAIR_PRESETS.map(item => [item.id, item]));

export function safeParseJson(raw, fallback) {
    if (!raw || typeof raw !== 'string')
        return fallback;
    try {
        const parsed = JSON.parse(raw);
        return parsed === null || parsed === undefined ? fallback : parsed;
    } catch {
        return fallback;
    }
}

export function findActionMeta(type) {
    return _ACTION_META_MAP.get(type) ?? ACTION_CATALOG[0];
}

export function findMouseActionMeta(id) {
    return _MOUSE_META_MAP.get(id) ?? MOUSE_ACTIONS[0];
}

export function getSwipePresetsForAxis(axis) {
    return SWIPE_PAIR_PRESETS.filter(p => p.axes.includes(axis));
}

export function resolveModifierKeycodes(settings) {
    const id = settings.get_string('modifier-key');
    const opt = MODIFIER_OPTIONS.find(o => o.id === id);
    if (opt?.keycodes?.length)
        return opt.keycodes.slice();
    const custom = settings.get_int('custom-modifier-keycode');
    return [custom > 0 ? custom : 29];
}

export function formatActionSummary(action) {
    if (!action || !action.type || action.type === 'none')
        return 'Disabled';

    const params = action.params ?? {};
    switch (action.type) {
        case 'key_combo':
            if (params.combo)
                return `Keys: ${params.combo}`;
            if (Array.isArray(params.keycodes) && params.keycodes.length)
                return `Keys: [${params.keycodes.join(', ')}]`;
            return 'Keyboard Shortcut (unset)';
        case 'mouse_action': {
            const meta = findMouseActionMeta(params.action);
            if (meta?.scrollable && params.amount)
                return `Mouse: ${meta.title} (${params.amount})`;
            return `Mouse: ${meta?.title || params.action || 'Mouse Action'}`;
        }
        case 'open_app':
            return params.appName
                ? `Open ${params.appName}`
                : (params.desktopId ? `Open ${params.desktopId}` : 'Open App (unset)');
        case 'command':
            return params.command ? `Cmd: ${params.command}` : 'Shell Command (unset)';
        case 'media_seek_forward':
            return `Seek Forward (+${params.seconds || 5}s)`;
        case 'media_seek_backward':
            return `Seek Backward (-${params.seconds || 5}s)`;
        default:
            return action.label || findActionMeta(action.type).title;
    }
}

export function getActionIcon(action) {
    if (!action || !action.type)
        return 'action-unavailable-symbolic';
    return findActionMeta(action.type).icon || 'applications-system-symbolic';
}

export function resolveSwipePair(axis, mode, cfg = {}, seekSeconds = 5) {
    const preset = _SWIPE_PRESET_MAP.get(mode);
    if (!preset || preset.id === 'disabled') {
        return {
            positive: { type: 'none', params: {} },
            negative: { type: 'none', params: {} },
        };
    }
    if (preset.id === 'custom') {
        return {
            positive: (axis === 'h' ? cfg.swipeRightAction : cfg.swipeUpAction) ?? { type: 'none', params: {} },
            negative: (axis === 'h' ? cfg.swipeLeftAction : cfg.swipeDownAction) ?? { type: 'none', params: {} },
        };
    }
    return {
        positive: preset.positive(seekSeconds, axis),
        negative: preset.negative(seekSeconds, axis),
    };
}

export function formatEdgeMapLabel(cfg, axis) {
    if (!cfg?.enabled)
        return 'OFF';
    const preset = _SWIPE_PRESET_MAP.get(cfg.swipeMode);
    const swipePart = preset && preset.id !== 'disabled' ? preset.shortLabel : '';
    const dtPart = cfg.doubleTapEnabled && cfg.doubleTapAction?.type && cfg.doubleTapAction.type !== 'none'
        ? (axis === 'h' ? formatActionSummary(cfg.doubleTapAction).replace('Media', '').trim().slice(0, 14) : '')
        : '';
    if (swipePart && dtPart)
        return `${swipePart} / ${dtPart}`;
    return swipePart || dtPart || 'ON';
}

function _getBundledJsonDefault(extensionDir, key, fallback) {
    if (!extensionDir)
        return fallback;
    try {
        const defs = loadBundledDefaults(extensionDir).settings ?? {};
        const val = defs[key];
        if (val !== undefined && val !== null)
            return typeof val === 'string' ? safeParseJson(val, fallback) : JSON.parse(JSON.stringify(val));
    } catch {}
    return fallback;
}

function _loadJsonWithDefault(settings, extensionDir, key) {
    const def = _getBundledJsonDefault(extensionDir, key, {});
    const cur = safeParseJson(settings.get_string(key), {});
    return { ...def, ...cur };
}

export function loadEdgeConfigs(settings, extensionDir = null) {
    if (extensionDir)
        ensureDefaultsLoaded(settings, extensionDir);
    const left = _loadJsonWithDefault(settings, extensionDir, 'left-edge-config');
    const right = _loadJsonWithDefault(settings, extensionDir, 'right-edge-config');
    const bottom = _loadJsonWithDefault(settings, extensionDir, 'bottom-edge-config');
    const defTop = _getBundledJsonDefault(extensionDir, 'top-edge-config', { slots: [], divisions: 3 });
    const rawTop = safeParseJson(settings.get_string('top-edge-config'), {});
    const defSlots = Array.isArray(defTop.slots) ? defTop.slots : [];
    const slots = Array.isArray(rawTop.slots) ? rawTop.slots.slice(0, 5) : defSlots.slice();
    while (slots.length < 5) {
        const idx = slots.length;
        slots.push(defSlots[idx] ?? {
            enabled: false,
            label: `Macro ${idx + 1}`,
            action: { type: 'none', label: 'Disabled', params: {} },
        });
    }
    const top = {
        ...defTop,
        ...rawTop,
        divisions: Math.max(1, Math.min(5, Number(rawTop.divisions ?? defTop.divisions ?? 3))),
        slots,
    };
    return { left, right, bottom, top };
}

export function loadGestures(settings, extensionDir = null) {
    if (extensionDir)
        ensureDefaultsLoaded(settings, extensionDir);
    const parsed = safeParseJson(settings.get_string('gestures-json'), []);
    return Array.isArray(parsed) ? parsed : [];
}

export function saveGestures(settings, gestures) {
    settings.set_string('gestures-json', JSON.stringify(gestures));
    settings.set_boolean('gestures-initialized', true);
}

export function makeUniqueId(prefix = 'gesture') {
    return `${prefix}_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
}
