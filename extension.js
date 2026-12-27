import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

import { DaemonClient } from './lib/daemonClient.js';
import { FeedbackManager } from './lib/feedbackManager.js';
import { ActionExecutor } from './lib/actionExecutor.js';
import { ExtensionDbusService } from './lib/dbusService.js';
import { FEEDBACK_ONLY_KEYS } from './shared/constants.js';
import { ensureDefaultsLoadedAsync } from './shared/backup.js';
import {
    loadEdgeConfigs,
    loadGestures,
    resolveModifierKeycodes,
    resolveSwipePair,
} from './shared/actions.js';

export default class TouchpadGestureMacrosExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._edgeConfigs = loadEdgeConfigs(this._settings);
        this._gestures = loadGestures(this._settings);

        this._feedback = new FeedbackManager(this._settings, this, {
            onRestart: () => this._daemon?.restart(),
        });

        this._daemon = new DaemonClient(this.path, {
            onStatus: status => this._onDaemonStatus(status),
            onEvent: event => this._onDaemonEvent(event),
        });

        this._executor = new ActionExecutor(this._settings, this._daemon, this._feedback);

        this._dbus = new ExtensionDbusService({
            getStatus: () => this._daemon?.lastStatus ?? {},
            refreshStatus: () => this._daemon?.requestStatus(),
            restartDaemon: () => this._daemon?.restart(),
            setMonitor: enabled => this._daemon?.setMonitor(enabled),
            startRecording: () => this._daemon?.startRecording(15),
            cancelRecording: () => this._daemon?.cancelRecording(),
            normalizeStroke: (requestId, points) => this._daemon?.normalizeStroke(requestId, points),
            testAction: action => this._executor?.execute(action, { sourceLabel: 'Test' }),
        });

        this._signalIds = [
            this._settings.connect('changed', (_settings, key) => {
                if (FEEDBACK_ONLY_KEYS.has(key))
                    return;
                this._reloadConfig();
            }),
        ];

        this._dbus.start();
        this._daemon.start();
        this._reloadConfig();

        ensureDefaultsLoadedAsync(this._settings, this.path)
            .then(seeded => {
                if (seeded && this._settings)
                    this._reloadConfig();
            })
            .catch(() => { });
    }

    disable() {
        if (this._signalIds) {
            for (const id of this._signalIds)
                this._settings.disconnect(id);
            this._signalIds = [];
        }

        this._dbus?.stop();
        this._dbus = null;

        this._daemon?.stop();
        this._daemon = null;

        this._executor?.destroy();
        this._executor = null;

        this._feedback?.destroy();
        this._feedback = null;

        this._edgeConfigs = null;
        this._gestures = null;
        this._settings = null;
    }

    _reloadConfig() {
        this._edgeConfigs = loadEdgeConfigs(this._settings);
        this._gestures = loadGestures(this._settings);

        const { left, right, bottom, top } = this._edgeConfigs;

        const daemonConfig = {
            enabled: this._settings.get_boolean('enabled'),
            modifierKeycodes: resolveModifierKeycodes(this._settings),
            touchpadPath: this._settings.get_string('touchpad-device-path'),
            tapMaxMs: this._settings.get_int('tap-max-ms'),
            doubleTapMs: this._settings.get_int('double-tap-ms'),
            tapMaxMove: this._settings.get_double('tap-max-move'),
            swipeStep: this._settings.get_double('swipe-step'),
            grabOnEdge: this._settings.get_boolean('grab-on-edge'),
            leftEdge: {
                enabled: Boolean(left.enabled),
                size: Number(left.size),
                invertSwipe: Boolean(left.invertSwipe),
                doubleTapEnabled: Boolean(left.doubleTapEnabled),
            },
            rightEdge: {
                enabled: Boolean(right.enabled),
                size: Number(right.size),
                invertSwipe: Boolean(right.invertSwipe),
                doubleTapEnabled: Boolean(right.doubleTapEnabled),
            },
            bottomEdge: {
                enabled: Boolean(bottom.enabled),
                size: Number(bottom.size),
                invertSwipe: Boolean(bottom.invertSwipe),
                doubleTapEnabled: Boolean(bottom.doubleTapEnabled),
            },
            topEdge: {
                enabled: Boolean(top.enabled),
                size: Number(top.size),
                divisions: Number(top.divisions),
                triggerMode: top.triggerMode || 'double_tap',
            },
            gesturesEnabled: this._settings.get_boolean('gestures-enabled'),
            gestureGrabInterior: this._settings.get_boolean('gesture-grab-interior'),
            gestureMinLength: this._settings.get_double('gesture-min-length'),
            gestureMatchThreshold: this._settings.get_double('gesture-match-threshold'),
            gestures: this._gestures.map(g => ({
                id: g.id,
                name: g.name,
                enabled: g.enabled !== false,
                points: g.points || [],
                samples: g.samples || [],
            })),
        };

        this._daemon?.configure(daemonConfig);
    }

    _onDaemonStatus(status) {
        this._feedback?.updateStatus(status);
        this._dbus?.emitStatusChanged(status);
    }

    _onDaemonEvent(event) {
        switch (event.type) {
            case 'touch_pos':
                this._dbus?.emitTouchPosition(event);
                break;
            case 'recording_preview':
                this._dbus?.emitRecordingPreview(event.points || []);
                break;
            case 'recording_finished':
                this._dbus?.emitRecordingFinished(event.points || []);
                break;
            case 'recording_cancelled':
                this._dbus?.emitRecordingCancelled(event.reason || 'cancelled');
                break;
            case 'stroke_normalized':
                this._dbus?.emitStrokeNormalized(event.requestId || '', event.points || []);
                break;
            case 'edge_active':
                this._feedback?.setEdgeActive(Boolean(event.active), event.zone);
                break;
            case 'edge_swipe':
                this._handleEdgeSwipe(event);
                break;
            case 'edge_double_tap':
            case 'edge_tap':
                this._handleEdgeTap(event);
                break;
            case 'gesture_matched':
                this._handleGestureMatched(event);
                break;
            case 'gesture_unmatched':
                this._dbus?.emitActionTriggered({
                    kind: 'gesture_unmatched',
                    score: event.score ?? 0,
                    label: `No gesture match (best score ${Math.round((event.score ?? 0) * 100)}%)`,
                });
                break;
            case 'error':
                log(`[touchpad-gesture-macros] ${event.message}`);
                break;
        }
    }

    _handleEdgeSwipe(event) {
        const { zone, direction, steps = 1 } = event;
        const seekSeconds = this._settings.get_int('seek-seconds');

        if (zone === 'left' || zone === 'right') {
            const cfg = this._edgeConfigs[zone];
            if (!cfg?.enabled || cfg.swipeMode === 'disabled')
                return;
            const pair = resolveSwipePair('v', cfg.swipeMode, cfg, seekSeconds);
            const action = direction === 'up' ? pair.positive : pair.negative;
            this._executor.execute(action, {
                steps,
                sourceLabel: `${zone === 'left' ? 'Left' : 'Right'} Edge`,
            });
            this._dbus?.emitActionTriggered({
                kind: 'edge_swipe',
                zone,
                direction,
                steps,
                label: `${zone === 'left' ? 'Left' : 'Right'} swipe ${direction}`,
            });
        } else if (zone === 'bottom') {
            const cfg = this._edgeConfigs.bottom;
            if (!cfg?.enabled || cfg.swipeMode === 'disabled')
                return;
            const pair = resolveSwipePair('h', cfg.swipeMode, cfg, seekSeconds);
            const action = direction === 'right' ? pair.positive : pair.negative;
            this._executor.execute(action, {
                steps,
                sourceLabel: 'Bottom Edge',
            });
            this._dbus?.emitActionTriggered({
                kind: 'edge_swipe',
                zone: 'bottom',
                direction,
                steps,
                label: `Bottom swipe ${direction}`,
            });
        }
    }

    _handleEdgeTap(event) {
        const { zone, slot = 0 } = event;
        if (zone === 'top') {
            const top = this._edgeConfigs.top;
            if (!top?.enabled)
                return;
            const divisions = Math.max(1, Math.min(5, Number(top.divisions ?? 3)));
            if (slot < 0 || slot >= divisions)
                return;
            const slotCfg = top.slots?.[slot];
            if (!slotCfg || !slotCfg.enabled || !slotCfg.action)
                return;
            const slotLabel = slotCfg.label ? `Top ${slot + 1} (${slotCfg.label})` : `Top Macro ${slot + 1}`;
            this._executor.execute(slotCfg.action, { sourceLabel: slotLabel });
            this._dbus?.emitActionTriggered({
                kind: event.type,
                zone: 'top',
                slot,
                label: slotLabel,
            });
            return;
        }

        const cfg = this._edgeConfigs[zone];
        if (!cfg?.enabled || !cfg.doubleTapEnabled || !cfg.doubleTapAction)
            return;
        const zoneLabel = `${zone.charAt(0).toUpperCase()}${zone.slice(1)} Edge Double-Tap`;
        this._executor.execute(cfg.doubleTapAction, { sourceLabel: zoneLabel });
        this._dbus?.emitActionTriggered({
            kind: event.type,
            zone,
            label: zoneLabel,
        });
    }

    _handleGestureMatched(event) {
        const gesture = this._gestures.find(g => g.id === event.id && g.enabled !== false);
        if (!gesture || !gesture.action)
            return;
        const pct = Math.round((event.score ?? 0) * 100);
        this._executor.execute(gesture.action, { toastLabel: gesture.name });
        this._dbus?.emitActionTriggered({
            kind: 'gesture_matched',
            id: gesture.id,
            score: event.score ?? 0,
            label: `Gesture: ${gesture.name} (${pct}%)`,
        });
    }
}
