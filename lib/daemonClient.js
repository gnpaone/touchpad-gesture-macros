import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export class DaemonClient {
    constructor(extensionPath, callbacks = {}) {
        this._extensionPath = extensionPath;
        this._callbacks = callbacks;
        this._proc = null;
        this._stdin = null;
        this._stdout = null;
        this._cancellable = null;
        this._stopped = true;
        this._restartSourceId = 0;
        this._restartAttempts = 0;
        this._lastStatus = {
            ok: false,
            error: 'starting',
            message: 'Starting touchpad helper daemon...',
            touchpadName: '',
            touchpadPath: '',
            width: 0,
            height: 0,
            aspectRatio: 1.5,
            keyboardCount: 0,
            virtualInputOk: false,
        };
        this._lastConfig = null;
        this._monitorEnabled = false;
        this._fatalError = null;
        this._encoder = new TextEncoder();
    }

    get lastStatus() {
        return this._lastStatus;
    }

    start() {
        this._stopped = false;
        this._fatalError = null;
        this._clearRestartTimer();
        this._spawn();
    }

    stop() {
        this._stopped = true;
        this._fatalError = null;
        this._clearRestartTimer();
        if (this._proc) {
            try {
                this.sendCommand({ cmd: 'quit' });
            } catch {}
        }
        this._cleanupProcess();
    }

    restart() {
        this._restartAttempts = 0;
        this._fatalError = null;
        this._clearRestartTimer();
        this._cleanupProcess();
        if (!this._stopped)
            this._spawn();
    }

    configure(config) {
        this._lastConfig = config;
        this.sendCommand({ cmd: 'configure', config });
    }

    requestStatus() {
        this.sendCommand({ cmd: 'status' });
    }

    setMonitor(enabled) {
        this._monitorEnabled = Boolean(enabled);
        this.sendCommand({ cmd: 'set_monitor', enabled: this._monitorEnabled });
    }

    startRecording(timeoutSec = 15) {
        this.sendCommand({ cmd: 'start_record', timeout: timeoutSec });
    }

    cancelRecording() {
        this.sendCommand({ cmd: 'cancel_record' });
    }

    normalizeStroke(requestId, points) {
        this.sendCommand({ cmd: 'normalize_stroke', requestId, points });
    }

    sendKeyCombo(combo, releaseModifier = true, keycodes = null) {
        const payload = { cmd: 'key_combo', combo, releaseModifier };
        if (Array.isArray(keycodes) && keycodes.length > 0)
            payload.keycodes = keycodes;
        this.sendCommand(payload);
    }

    sendMouseAction(action, amount = 3) {
        this.sendCommand({ cmd: 'mouse_action', action, amount });
    }

    sendCommand(payload) {
        if (!this._stdin)
            return false;
        try {
            const line = `${JSON.stringify(payload)}\n`;
            const bytes = new GLib.Bytes(this._encoder.encode(line));
            this._stdin.write_bytes_async(bytes, GLib.PRIORITY_DEFAULT, null, (stream, res) => {
                try {
                    stream.write_bytes_finish(res);
                } catch {}
            });
            return true;
        } catch {
            return false;
        }
    }

    _spawn() {
        this._cleanupProcess();
        const daemonPath = GLib.build_filenamev([
            this._extensionPath,
            'helper',
            'touchpad_daemon.py',
        ]);

        try {
            this._cancellable = new Gio.Cancellable();
            this._proc = Gio.Subprocess.new(
                ['python3', '-u', daemonPath],
                Gio.SubprocessFlags.STDIN_PIPE |
                Gio.SubprocessFlags.STDOUT_PIPE |
                Gio.SubprocessFlags.STDERR_PIPE
            );
            this._stdin = this._proc.get_stdin_pipe();
            this._stdout = new Gio.DataInputStream({
                base_stream: this._proc.get_stdout_pipe(),
            });

            this._readNextLine();
            this._watchExit();

            if (this._lastConfig)
                this.sendCommand({ cmd: 'configure', config: this._lastConfig });
            if (this._monitorEnabled)
                this.sendCommand({ cmd: 'set_monitor', enabled: true });
        } catch (err) {
            this._updateStatus({
                ok: false,
                error: 'spawn_failed',
                message: `Failed to start daemon: ${err.message}`,
            });
            this._scheduleRestart();
        }
    }

    _readNextLine() {
        if (!this._stdout || !this._cancellable || this._cancellable.is_cancelled())
            return;

        this._stdout.read_line_async(
            GLib.PRIORITY_DEFAULT,
            this._cancellable,
            (stream, res) => {
                try {
                    const [line] = stream.read_line_finish_utf8(res);
                    if (line === null)
                        return;
                    const trimmed = line.trim();
                    if (trimmed)
                        this._handleMessage(trimmed);
                    this._readNextLine();
                } catch (err) {
                    if (!err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        log(`[touchpad-gesture-macros] daemon read error: ${err.message}`);
                }
            }
        );
    }

    _handleMessage(line) {
        let msg;
        try {
            msg = JSON.parse(line);
        } catch {
            return;
        }

        if (msg.type === 'status') {
            this._restartAttempts = 0;
            if (msg.error === 'missing_evdev')
                this._fatalError = 'missing_evdev';
            else
                this._fatalError = null;
            this._updateStatus(msg);
            return;
        }

        this._callbacks.onEvent?.(msg);
    }

    _updateStatus(status) {
        this._lastStatus = { ...this._lastStatus, ...status };
        this._callbacks.onStatus?.(this._lastStatus);
    }

    _watchExit() {
        const proc = this._proc;
        if (!proc)
            return;
        proc.wait_check_async(this._cancellable, () => {
            if (this._proc !== proc)
                return;
            this._cleanupProcess();
            if (!this._stopped && !this._fatalError) {
                this._updateStatus({
                    ok: false,
                    error: 'exited',
                    message: 'Touchpad helper daemon exited; restarting...',
                });
                this._scheduleRestart();
            }
        });
    }

    _scheduleRestart() {
        if (this._stopped || this._restartSourceId)
            return;
        this._restartAttempts = Math.min(this._restartAttempts + 1, 5);
        const delayMs = 1000 * this._restartAttempts;
        this._restartSourceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            this._restartSourceId = 0;
            if (!this._stopped)
                this._spawn();
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearRestartTimer() {
        if (this._restartSourceId) {
            GLib.Source.remove(this._restartSourceId);
            this._restartSourceId = 0;
        }
    }

    _cleanupProcess() {
        if (this._cancellable) {
            this._cancellable.cancel();
            this._cancellable = null;
        }
        if (this._stdin) {
            try {
                this._stdin.close(null);
            } catch {}
            this._stdin = null;
        }
        if (this._stdout) {
            try {
                this._stdout.close(null);
            } catch {}
            this._stdout = null;
        }
        if (this._proc) {
            try {
                this._proc.force_exit();
            } catch {}
            this._proc = null;
        }
    }
}
