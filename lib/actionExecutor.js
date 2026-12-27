import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import { findActionMeta, formatActionSummary, getActionIcon } from '../shared/actions.js';

const SCREEN_POWER_XML = `
<node>
  <interface name="org.gnome.SettingsDaemon.Power.Screen">
    <property name="Brightness" type="i" access="readwrite"/>
  </interface>
</node>
`;

const ScreenPowerProxy = Gio.DBusProxy.makeProxyWrapper(SCREEN_POWER_XML);

export class ActionExecutor {
    constructor(settings, daemonClient, feedbackManager) {
        this._settings = settings;
        this._daemon = daemonClient;
        this._feedback = feedbackManager;
        this._mixer = Volume.getMixerControl();
        this._soundSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.sound' });
        this._interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        this._colorSettings = new Gio.Settings({ schema_id: 'org.gnome.settings-daemon.plugins.color' });
        this._notifSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.notifications' });
        this._shellKeybindings = new Gio.Settings({ schema_id: 'org.gnome.shell.keybindings' });
        this._mutterKeybindings = new Gio.Settings({ schema_id: 'org.gnome.mutter.keybindings' });
        this._wmKeybindings = new Gio.Settings({ schema_id: 'org.gnome.desktop.wm.keybindings' });
        this._screenProxy = null;
        this._lastOsdTs = 0;

        try {
            this._screenProxy = new ScreenPowerProxy(
                Gio.DBus.session,
                'org.gnome.SettingsDaemon.Power',
                '/org/gnome/SettingsDaemon/Power',
                () => { }
            );
        } catch { }

        this._handlers = {
            volume_up: (_p, steps) => { this._adjustVolume(this._settings.get_double('volume-step') * steps); return false; },
            volume_down: (_p, steps) => { this._adjustVolume(-this._settings.get_double('volume-step') * steps); return false; },
            toggle_mute: () => { this._toggleMute(); return false; },
            toggle_mic_mute: () => { this._toggleMicMute(); return false; },
            switch_audio_output: () => { this._cycleAudioDevice('sink'); return false; },
            switch_audio_input: () => { this._cycleAudioDevice('source'); return false; },
            brightness_up: (_p, steps) => { this._adjustBrightness(this._settings.get_double('brightness-step') * steps); return false; },
            brightness_down: (_p, steps) => { this._adjustBrightness(-this._settings.get_double('brightness-step') * steps); return false; },
            media_play_pause: () => { this._mprisAction('PlayPause', 'XF86AudioPlay', 'Play / Pause', 'media-playback-start-symbolic'); return false; },
            media_next: () => { this._mprisAction('Next', 'XF86AudioNext', 'Next Track', 'media-skip-forward-symbolic'); return false; },
            media_prev: () => { this._mprisAction('Previous', 'XF86AudioPrev', 'Previous Track', 'media-skip-backward-symbolic'); return false; },
            media_seek_forward: (p, steps) => { this._mprisSeek(Number(p.seconds ?? this._settings.get_int('seek-seconds')) * steps); return false; },
            media_seek_backward: (p, steps) => { this._mprisSeek(-Number(p.seconds ?? this._settings.get_int('seek-seconds')) * steps); return false; },
            media_seek_key_forward: (_p, steps, silent) => {
                this._repeatKey('Right', steps);
                if (!silent)
                    this._feedback.showToast('Seek Forward', 'media-seek-forward-symbolic', 650);
                return false;
            },
            media_seek_key_backward: (_p, steps, silent) => {
                this._repeatKey('Left', steps);
                if (!silent)
                    this._feedback.showToast('Seek Backward', 'media-seek-backward-symbolic', 650);
                return false;
            },
            screenshot_ui: () => this._openScreenshotUI(),
            screenshot_full: () => this._triggerBinding(this._shellKeybindings, 'screenshot', 'Shift+Print'),
            screenshot_window: () => this._triggerBinding(this._shellKeybindings, 'screenshot-window', 'Alt+Print'),
            screen_record: () => this._triggerBinding(this._shellKeybindings, 'show-screen-recording-ui', 'Ctrl+Alt+Shift+R'),
            switch_display: () => this._triggerBinding(this._mutterKeybindings, 'switch-monitor', 'Super+P'),
            toggle_overview: () => Main.overview.toggle(),
            workspace_next: () => this._switchWorkspace(1),
            workspace_prev: () => this._switchWorkspace(-1),
            toggle_dark_mode: () => { this._toggleDarkMode(); return false; },
            toggle_night_light: () => { this._toggleNightLight(); return false; },
            toggle_dnd: () => { this._toggleDnd(); return false; },
            lock_screen: () => this._lockScreen(),
            suspend: () => this._systemAction('activateSuspend'),
            power_menu: () => this._systemAction('activatePowerOff'),
            window_close: () => this._windowOp(w => w.delete(global.get_current_time())),
            window_toggle_maximize: () => this._windowToggleMaximize(),
            window_minimize: () => this._windowOp(w => w.minimize()),
            window_toggle_fullscreen: () => this._windowOp(w => (w.is_fullscreen() ? w.unmake_fullscreen() : w.make_fullscreen())),
            window_tile_left: () => this._triggerBinding(this._mutterKeybindings, 'toggle-tiled-left', 'Super+Left'),
            window_tile_right: () => this._triggerBinding(this._mutterKeybindings, 'toggle-tiled-right', 'Super+Right'),
            window_toggle_above: () => this._windowOp(w => (w.is_above() ? w.unmake_above() : w.make_above())),
            key_combo: p => {
                if (p.combo || (Array.isArray(p.keycodes) && p.keycodes.length))
                    this._daemon.sendKeyCombo(p.combo || '', p.releaseModifier !== false, p.keycodes || null);
            },
            mouse_action: p => {
                if (p.action)
                    this._daemon.sendMouseAction(p.action, p.amount ?? 2);
            },
            open_app: p => this._openApp(p),
            command: p => {
                if (p.command)
                    this._runCommand(p.command);
            },
        };
    }

    execute(action, context = {}) {
        if (!action || !action.type || action.type === 'none')
            return;

        const handler = this._handlers[action.type];
        if (!handler) {
            log(`[touchpad-gesture-macros] No handler registered for action: ${action.type}`);
            return;
        }

        const steps = Math.max(1, Number(context.steps ?? 1));
        const params = action.params ?? {};
        const meta = findActionMeta(action.type);
        const silentToast = Boolean(context.silentToast ?? meta.usesOsd);

        const result = handler(params, steps, silentToast);
        if (result !== false && !silentToast) {
            const label = context.toastLabel
                || (context.sourceLabel
                    ? `${context.sourceLabel}: ${formatActionSummary(action)}`
                    : formatActionSummary(action));
            this._feedback.showToast(label, getActionIcon(action));
        }
    }

    _shouldEmitOsd() {
        const now = GLib.get_monotonic_time();
        if (now - this._lastOsdTs < 25000)
            return false;
        this._lastOsdTs = now;
        return true;
    }

    _adjustVolume(deltaFraction) {
        const sink = this._mixer?.get_default_sink();
        if (!sink)
            return;

        const maxNorm = this._mixer.get_vol_max_norm();
        const overamp = this._soundSettings.get_boolean('allow-volume-above-100-percent');
        const maxRatio = overamp ? 1.5 : 1.0;
        const maxVol = Math.round(maxNorm * maxRatio);

        const nextVol = Math.max(0, Math.min(maxVol, Math.round(sink.volume + deltaFraction * maxNorm)));
        sink.volume = nextVol;
        sink.push_volume();
        if (deltaFraction > 0 && sink.is_muted)
            sink.change_is_muted(false);

        const ratio = nextVol / maxNorm;
        const icon = this._volumeIcon(ratio, sink.is_muted);
        if (this._shouldEmitOsd())
            this._feedback.showOsd(icon, null, ratio, maxRatio);
    }

    _toggleMute() {
        const sink = this._mixer?.get_default_sink();
        if (!sink)
            return;
        const muted = !sink.is_muted;
        sink.change_is_muted(muted);
        const maxNorm = this._mixer.get_vol_max_norm();
        const ratio = muted ? 0 : sink.volume / maxNorm;
        const icon = this._volumeIcon(ratio, muted);
        this._feedback.showOsd(icon, muted ? 'Muted' : null, ratio, 1);
    }

    _toggleMicMute() {
        const source = this._mixer?.get_default_source();
        if (!source)
            return;
        const muted = !source.is_muted;
        source.change_is_muted(muted);
        const icon = muted ? 'microphone-sensitivity-muted-symbolic' : 'audio-input-microphone-symbolic';
        this._feedback.showOsd(icon, muted ? 'Mic Muted' : 'Mic Live', muted ? 0 : 1, 1);
    }

    _volumeIcon(ratio, muted) {
        if (muted || ratio <= 0.001)
            return 'audio-volume-muted-symbolic';
        if (ratio <= 0.33)
            return 'audio-volume-low-symbolic';
        if (ratio <= 0.66)
            return 'audio-volume-medium-symbolic';
        if (ratio <= 1.01)
            return 'audio-volume-high-symbolic';
        return 'audio-volume-overamplified-symbolic';
    }

    _cycleAudioDevice(kind) {
        if (!this._mixer)
            return;
        const list = kind === 'sink' ? this._mixer.get_sinks() : this._mixer.get_sources();
        if (!list || list.length === 0)
            return;
        const filtered = list.filter(s => s && !s.is_event_stream && s.description);
        if (filtered.length < 2) {
            this._feedback.showToast(
                kind === 'sink' ? 'Only 1 audio output available' : 'Only 1 audio input available',
                kind === 'sink' ? 'audio-speakers-symbolic' : 'audio-input-microphone-symbolic'
            );
            return;
        }
        const current = kind === 'sink'
            ? this._mixer.get_default_sink()
            : this._mixer.get_default_source();
        const curIdx = filtered.findIndex(s => current && s.id === current.id);
        const next = filtered[(curIdx + 1) % filtered.length];
        if (kind === 'sink')
            this._mixer.set_default_sink(next);
        else
            this._mixer.set_default_source(next);

        this._feedback.showToast(
            `${kind === 'sink' ? 'Audio Out' : 'Mic'}: ${next.description}`,
            kind === 'sink' ? 'audio-speakers-symbolic' : 'audio-input-microphone-symbolic',
            1800
        );
    }

    _adjustBrightness(deltaFraction) {
        const scale = Main.brightnessManager?._globalScale;
        if (scale && typeof scale._value === 'number' && typeof scale._setValue === 'function') {
            const next = Math.max(0.01, Math.min(1.0, scale._value + deltaFraction));
            scale._setValue(next);
            if (this._shouldEmitOsd())
                this._feedback.showOsd('display-brightness-symbolic', null, next, 1);
            return;
        }

        if (this._screenProxy && typeof this._screenProxy.Brightness === 'number' && this._screenProxy.Brightness >= 0) {
            const currentPct = this._screenProxy.Brightness;
            const nextPct = Math.max(1, Math.min(100, Math.round(currentPct + deltaFraction * 100)));
            this._screenProxy.Brightness = nextPct;
            if (this._shouldEmitOsd())
                this._feedback.showOsd('display-brightness-symbolic', null, nextPct / 100, 1);
        }
    }

    _findMprisBusName(callback) {
        Gio.DBus.session.call(
            'org.freedesktop.DBus',
            '/org/freedesktop/DBus',
            'org.freedesktop.DBus',
            'ListNames',
            null,
            new GLib.VariantType('(as)'),
            Gio.DBusCallFlags.NONE,
            1000,
            null,
            (conn, res) => {
                let names = [];
                try {
                    const reply = conn.call_finish(res);
                    names = reply.deep_unpack()[0].filter(n => n.startsWith('org.mpris.MediaPlayer2.'));
                } catch { }
                if (names.length === 0) {
                    callback(null);
                    return;
                }
                if (names.length === 1) {
                    callback(names[0]);
                    return;
                }
                let pending = names.length;
                let chosen = names[0];
                let foundPlaying = false;
                for (const busName of names) {
                    conn.call(
                        busName,
                        '/org/mpris/MediaPlayer2',
                        'org.freedesktop.DBus.Properties',
                        'Get',
                        new GLib.Variant('(ss)', ['org.mpris.MediaPlayer2.Player', 'PlaybackStatus']),
                        new GLib.VariantType('(v)'),
                        Gio.DBusCallFlags.NONE,
                        600,
                        null,
                        (c, r) => {
                            try {
                                const val = c.call_finish(r).deep_unpack()[0].deep_unpack();
                                if (val === 'Playing' && !foundPlaying) {
                                    foundPlaying = true;
                                    chosen = busName;
                                }
                            } catch { }
                            pending--;
                            if (pending === 0)
                                callback(chosen);
                        }
                    );
                }
            }
        );
    }

    _mprisAction(method, fallbackKey, label, icon) {
        this._findMprisBusName(busName => {
            if (!busName) {
                this._daemon.sendKeyCombo(fallbackKey, true);
                this._feedback.showToast(label, icon, 900);
                return;
            }
            Gio.DBus.session.call(
                busName,
                '/org/mpris/MediaPlayer2',
                'org.mpris.MediaPlayer2.Player',
                method,
                null,
                null,
                Gio.DBusCallFlags.NONE,
                1000,
                null,
                (conn, res) => {
                    try {
                        conn.call_finish(res);
                    } catch {
                        this._daemon.sendKeyCombo(fallbackKey, true);
                    }
                    this._feedback.showToast(label, icon, 900);
                }
            );
        });
    }

    _mprisSeek(seconds) {
        const offsetUs = Math.round(seconds * 1000000);
        const fallbackKey = seconds >= 0 ? 'Right' : 'Left';
        const label = seconds >= 0 ? `Seek +${seconds}s` : `Seek ${seconds}s`;
        const icon = seconds >= 0 ? 'media-seek-forward-symbolic' : 'media-seek-backward-symbolic';

        this._findMprisBusName(busName => {
            if (!busName) {
                this._daemon.sendKeyCombo(fallbackKey, true);
                if (this._shouldEmitOsd())
                    this._feedback.showToast(label, icon, 650);
                return;
            }
            Gio.DBus.session.call(
                busName,
                '/org/mpris/MediaPlayer2',
                'org.mpris.MediaPlayer2.Player',
                'Seek',
                new GLib.Variant('(x)', [offsetUs]),
                null,
                Gio.DBusCallFlags.NONE,
                1000,
                null,
                (conn, res) => {
                    try {
                        conn.call_finish(res);
                    } catch {
                        this._daemon.sendKeyCombo(fallbackKey, true);
                    }
                    if (this._shouldEmitOsd())
                        this._feedback.showToast(label, icon, 650);
                }
            );
        });
    }

    _repeatKey(keyName, count) {
        const times = Math.min(5, Math.max(1, count));
        for (let i = 0; i < times; i++)
            this._daemon.sendKeyCombo(keyName, true);
    }

    _triggerBinding(settingsObj, keyName, fallbackCombo) {
        let combo = fallbackCombo;
        try {
            const bound = settingsObj?.get_strv(keyName);
            if (Array.isArray(bound) && bound.length > 0 && bound[0])
                combo = bound[0];
        } catch { }
        this._daemon.sendKeyCombo(combo, true);
    }

    _openScreenshotUI() {
        try {
            if (Main.screenshotUI && typeof Main.screenshotUI.open === 'function') {
                Main.screenshotUI.open();
                return;
            }
        } catch { }
        this._triggerBinding(this._shellKeybindings, 'show-screenshot-ui', 'Print');
    }

    _switchWorkspace(delta) {
        const wm = global.workspace_manager;
        const active = wm.get_active_workspace_index();
        const total = wm.get_n_workspaces();
        const target = Math.max(0, Math.min(total - 1, active + delta));
        if (target !== active)
            wm.get_workspace_by_index(target)?.activate(global.get_current_time());
    }

    _toggleDarkMode() {
        const current = this._interfaceSettings.get_string('color-scheme');
        const nextDark = current !== 'prefer-dark';
        this._interfaceSettings.set_string('color-scheme', nextDark ? 'prefer-dark' : 'default');
        this._feedback.showToast(
            nextDark ? 'Dark Mode: On' : 'Dark Mode: Off',
            nextDark ? 'weather-clear-night-symbolic' : 'weather-clear-symbolic'
        );
    }

    _toggleNightLight() {
        const next = !this._colorSettings.get_boolean('night-light-enabled');
        this._colorSettings.set_boolean('night-light-enabled', next);
        this._feedback.showToast(
            next ? 'Night Light: On' : 'Night Light: Off',
            'night-light-symbolic'
        );
    }

    _toggleDnd() {
        const banners = this._notifSettings.get_boolean('show-banners');
        const dndOn = banners;
        this._notifSettings.set_boolean('show-banners', !banners);
        this._feedback.showToast(
            dndOn ? 'Do Not Disturb: On' : 'Do Not Disturb: Off',
            dndOn ? 'notifications-disabled-symbolic' : 'preferences-system-notifications-symbolic'
        );
    }

    _lockScreen() {
        if (Main.screenShield && typeof Main.screenShield.lock === 'function') {
            Main.screenShield.lock(true);
            return;
        }
        Gio.DBus.session.call(
            'org.gnome.ScreenSaver',
            '/org/gnome/ScreenSaver',
            'org.gnome.ScreenSaver',
            'Lock',
            null,
            null,
            Gio.DBusCallFlags.NONE,
            1000,
            null,
            () => { }
        );
    }

    _systemAction(methodName) {
        try {
            const sys = SystemActions.getDefault();
            if (typeof sys[methodName] === 'function')
                sys[methodName]();
        } catch { }
    }

    _windowOp(fn) {
        const win = global.display.focus_window;
        if (!win)
            return;
        try {
            fn(win);
        } catch { }
    }

    _windowToggleMaximize() {
        const win = global.display.focus_window;
        if (!win)
            return;
        try {
            if (typeof win.is_maximized === 'function') {
                if (win.is_maximized())
                    win.unmaximize();
                else
                    win.maximize();
            } else {
                this._triggerBinding(this._wmKeybindings, 'toggle-maximized', 'Alt+F10');
            }
        } catch {
            try {
                this._triggerBinding(this._wmKeybindings, 'toggle-maximized', 'Alt+F10');
            } catch { }
        }
    }

    _openApp(params) {
        if (params.desktopId) {
            try {
                const appInfo = Gio.DesktopAppInfo.new(params.desktopId);
                if (appInfo) {
                    appInfo.launch([], null);
                    return;
                }
            } catch { }
        }
        if (params.command)
            this._runCommand(params.command);
    }

    _runCommand(cmd) {
        try {
            GLib.spawn_command_line_async(cmd);
        } catch (err) {
            this._feedback.showToast(`Command failed: ${err.message}`, 'dialog-error-symbolic', 2200);
        }
    }

    destroy() {
        this._handlers = null;
        this._screenProxy = null;
        this._soundSettings = null;
        this._interfaceSettings = null;
        this._colorSettings = null;
        this._notifSettings = null;
        this._shellKeybindings = null;
        this._mutterKeybindings = null;
        this._wmKeybindings = null;
        this._mixer = null;
    }
}
