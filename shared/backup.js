import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.File.prototype, 'load_contents_async', 'load_contents_finish');

export const BACKUP_FORMAT = 'touchpad-gesture-macros-backup';
export const BACKUP_VERSION = 1;

const INTERNAL_KEYS = new Set(['gestures-initialized']);
const JSON_STRING_KEYS = new Set([
    'left-edge-config',
    'right-edge-config',
    'bottom-edge-config',
    'top-edge-config',
    'gestures-json',
]);

let _cachedDefaults = null;

async function _readTextFileAsync(path) {
    const file = Gio.File.new_for_path(path);
    const [bytes] = await file.load_contents_async(null);
    return new TextDecoder('utf-8').decode(bytes);
}

function _getSchemaKeyTypes(settings) {
    const schema = settings.settings_schema;
    const types = new Map();
    if (!schema)
        return types;
    for (const key of schema.list_keys()) {
        const schemaKey = schema.get_key(key);
        types.set(key, schemaKey.get_value_type().dup_string());
    }
    return types;
}

export async function preloadBundledDefaults(extensionDir) {
    if (_cachedDefaults)
        return _cachedDefaults;
    const path = GLib.build_filenamev([extensionDir, 'shared', 'default.json']);
    const parsed = JSON.parse(await _readTextFileAsync(path));
    _cachedDefaults = (parsed && typeof parsed === 'object' && parsed.settings && typeof parsed.settings === 'object')
        ? parsed
        : { format: BACKUP_FORMAT, version: BACKUP_VERSION, settings: parsed };
    return _cachedDefaults;
}

export function getCachedDefaults() {
    return _cachedDefaults ?? { format: BACKUP_FORMAT, version: BACKUP_VERSION, settings: {} };
}

export async function loadDefaultGesturesAsync(extensionDir) {
    try {
        const bundle = await preloadBundledDefaults(extensionDir);
        const list = bundle.settings?.['gestures-json'];
        return Array.isArray(list) ? JSON.parse(JSON.stringify(list)) : [];
    } catch {
        return [];
    }
}

export function exportSettingsObject(settings) {
    const types = _getSchemaKeyTypes(settings);
    const out = {};
    for (const [key, typeSig] of types) {
        if (INTERNAL_KEYS.has(key))
            continue;
        if (typeSig === 'b') {
            out[key] = settings.get_boolean(key);
        } else if (typeSig === 'i') {
            out[key] = settings.get_int(key);
        } else if (typeSig === 'd') {
            out[key] = settings.get_double(key);
        } else if (typeSig === 's') {
            const raw = settings.get_string(key);
            if (JSON_STRING_KEYS.has(key)) {
                try {
                    out[key] = JSON.parse(raw);
                    continue;
                } catch { }
            }
            out[key] = raw;
        }
    }
    return {
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        exportedAt: new Date().toISOString(),
        settings: out,
    };
}

export function exportSettingsToJson(settings) {
    return `${JSON.stringify(exportSettingsObject(settings), null, 2)}\n`;
}

export function applySettingsObject(settings, data) {
    const rawSettings = (data && typeof data === 'object' && data.settings && typeof data.settings === 'object')
        ? data.settings
        : data;

    if (!rawSettings || typeof rawSettings !== 'object' || Array.isArray(rawSettings))
        throw new Error('Invalid backup JSON: expected a settings object.');

    const types = _getSchemaKeyTypes(settings);
    let applied = 0;
    const skipped = [];

    for (const [key, value] of Object.entries(rawSettings)) {
        if (INTERNAL_KEYS.has(key))
            continue;
        const typeSig = types.get(key);
        if (!typeSig) {
            skipped.push(key);
            continue;
        }

        if (typeSig === 'b' && typeof value === 'boolean') {
            settings.set_boolean(key, value);
            applied++;
        } else if (typeSig === 'i' && typeof value === 'number' && Number.isFinite(value)) {
            settings.set_int(key, Math.round(value));
            applied++;
        } else if (typeSig === 'd' && typeof value === 'number' && Number.isFinite(value)) {
            settings.set_double(key, value);
            applied++;
        } else if (typeSig === 's') {
            if (typeof value === 'string') {
                settings.set_string(key, value);
                applied++;
            } else if (value !== null && typeof value === 'object') {
                settings.set_string(key, JSON.stringify(value));
                applied++;
            } else {
                skipped.push(key);
            }
        } else {
            skipped.push(key);
        }
    }

    if (applied === 0)
        throw new Error('Backup JSON contained no recognized settings for this extension.');

    settings.set_boolean('gestures-initialized', true);
    return { applied, skipped };
}

export function importSettingsFromJson(settings, rawJson) {
    let parsed;
    try {
        parsed = JSON.parse(rawJson);
    } catch (err) {
        throw new Error(`Invalid JSON syntax: ${err.message}`, { cause: err });
    }
    return applySettingsObject(settings, parsed);
}

export async function ensureDefaultsLoadedAsync(settings, extensionDir) {
    const initialized = settings.get_boolean('gestures-initialized');
    const leftRaw = settings.get_string('left-edge-config');
    const topRaw = settings.get_string('top-edge-config');
    const needsEdgeSeed = !leftRaw || leftRaw === '{}' || !topRaw || topRaw === '{}';

    try {
        const bundle = await preloadBundledDefaults(extensionDir);
        if (initialized && !needsEdgeSeed)
            return false;

        const defs = bundle.settings || {};
        if (!initialized) {
            applySettingsObject(settings, defs);
            return true;
        }
        const edgeKeys = ['left-edge-config', 'right-edge-config', 'bottom-edge-config', 'top-edge-config'];
        for (const key of edgeKeys) {
            const cur = settings.get_string(key);
            if ((!cur || cur === '{}') && defs[key] !== undefined) {
                const val = typeof defs[key] === 'string' ? defs[key] : JSON.stringify(defs[key]);
                settings.set_string(key, val);
            }
        }
        return true;
    } catch (err) {
        log(`[touchpad-gesture-macros] Failed to load shared/default.json: ${err.message}`);
        return false;
    }
}

export async function resetAllToDefaultsAsync(settings, extensionDir) {
    const bundle = await preloadBundledDefaults(extensionDir);
    return applySettingsObject(settings, bundle);
}
