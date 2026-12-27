#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Python + python-evdev is required because GJS/Wayland/Clutter cannot read
# raw single-finger touchpad coordinates, bare held modifiers, or inject uinput.

import atexit
import errno
import json
import math
import os
import select
import signal
import sys
import time

try:
    import evdev
    from evdev import UInput, ecodes
except ImportError:
    sys.stdout.write(json.dumps({
        'type': 'status',
        'ok': False,
        'error': 'missing_evdev',
        'message': 'Python package evdev is not installed.',
    }) + '\n')
    sys.stdout.flush()
    sys.exit(1)

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

import gesture_math

VIRTUAL_DEVICE_NAME = 'Touchpad Gesture Macros Virtual Input'
DEFAULT_MODIFIER_CODES = (ecodes.KEY_LEFTCTRL,)

MOUSE_BUTTONS = {
    'left_click': ecodes.BTN_LEFT,
    'right_click': ecodes.BTN_RIGHT,
    'middle_click': ecodes.BTN_MIDDLE,
    'back': ecodes.BTN_SIDE,
    'forward': ecodes.BTN_EXTRA,
}

SCROLL_AXES = {
    'scroll_up': (ecodes.REL_WHEEL, 1),
    'scroll_down': (ecodes.REL_WHEEL, -1),
    'scroll_right': (ecodes.REL_HWHEEL, 1),
    'scroll_left': (ecodes.REL_HWHEEL, -1),
}

# Only aliases where common human/X11 names differ from Linux kernel KEY_* names.
# Anything matching KEY_<NAME> or a raw integer resolves automatically via ecodes.
KEY_ALIASES = {
    'ctrl': ecodes.KEY_LEFTCTRL,
    'control': ecodes.KEY_LEFTCTRL,
    'primary': ecodes.KEY_LEFTCTRL,
    'lctrl': ecodes.KEY_LEFTCTRL,
    'leftctrl': ecodes.KEY_LEFTCTRL,
    'left_ctrl': ecodes.KEY_LEFTCTRL,
    'rctrl': ecodes.KEY_RIGHTCTRL,
    'rightctrl': ecodes.KEY_RIGHTCTRL,
    'right_ctrl': ecodes.KEY_RIGHTCTRL,
    'alt': ecodes.KEY_LEFTALT,
    'lalt': ecodes.KEY_LEFTALT,
    'leftalt': ecodes.KEY_LEFTALT,
    'left_alt': ecodes.KEY_LEFTALT,
    'ralt': ecodes.KEY_RIGHTALT,
    'rightalt': ecodes.KEY_RIGHTALT,
    'right_alt': ecodes.KEY_RIGHTALT,
    'altgr': ecodes.KEY_RIGHTALT,
    'super': ecodes.KEY_LEFTMETA,
    'meta': ecodes.KEY_LEFTMETA,
    'win': ecodes.KEY_LEFTMETA,
    'lsuper': ecodes.KEY_LEFTMETA,
    'leftsuper': ecodes.KEY_LEFTMETA,
    'left_super': ecodes.KEY_LEFTMETA,
    'rsuper': ecodes.KEY_RIGHTMETA,
    'rightsuper': ecodes.KEY_RIGHTMETA,
    'right_super': ecodes.KEY_RIGHTMETA,
    'shift': ecodes.KEY_LEFTSHIFT,
    'lshift': ecodes.KEY_LEFTSHIFT,
    'leftshift': ecodes.KEY_LEFTSHIFT,
    'left_shift': ecodes.KEY_LEFTSHIFT,
    'rshift': ecodes.KEY_RIGHTSHIFT,
    'rightshift': ecodes.KEY_RIGHTSHIFT,
    'right_shift': ecodes.KEY_RIGHTSHIFT,
    'return': ecodes.KEY_ENTER,
    'escape': ecodes.KEY_ESC,
    'del': ecodes.KEY_DELETE,
    'ins': ecodes.KEY_INSERT,
    'pgup': ecodes.KEY_PAGEUP,
    'pgdn': ecodes.KEY_PAGEDOWN,
    'print': ecodes.KEY_SYSRQ,
    'printscreen': ecodes.KEY_SYSRQ,
    'prtsc': ecodes.KEY_SYSRQ,
    'screenshot': ecodes.KEY_SYSRQ,
    'caps': ecodes.KEY_CAPSLOCK,
    'plus': ecodes.KEY_EQUAL,
    'equals': ecodes.KEY_EQUAL,
    '-': ecodes.KEY_MINUS,
    '=': ecodes.KEY_EQUAL,
    '[': ecodes.KEY_LEFTBRACE,
    ']': ecodes.KEY_RIGHTBRACE,
    ';': ecodes.KEY_SEMICOLON,
    "'": ecodes.KEY_APOSTROPHE,
    ',': ecodes.KEY_COMMA,
    '.': ecodes.KEY_DOT,
    '/': ecodes.KEY_SLASH,
    '\\': ecodes.KEY_BACKSLASH,
    '`': ecodes.KEY_GRAVE,
    'tilde': ecodes.KEY_GRAVE,
    'xf86audioplay': ecodes.KEY_PLAYPAUSE,
    'xf86audiopause': ecodes.KEY_PLAYPAUSE,
    'xf86audiostop': ecodes.KEY_STOPCD,
    'xf86audionext': ecodes.KEY_NEXTSONG,
    'xf86audioprev': ecodes.KEY_PREVIOUSSONG,
    'xf86audiomute': ecodes.KEY_MUTE,
    'xf86audioraisevolume': ecodes.KEY_VOLUMEUP,
    'xf86audiolowervolume': ecodes.KEY_VOLUMEDOWN,
    'xf86audiomicmute': ecodes.KEY_MICMUTE,
    'xf86monbrightnessup': ecodes.KEY_BRIGHTNESSUP,
    'xf86monbrightnessdown': ecodes.KEY_BRIGHTNESSDOWN,
    'xf86calculator': ecodes.KEY_CALC,
    'xf86lock': ecodes.KEY_SCREENLOCK,
}


def build_virtual_keys():
    """Derive all valid Linux KEY_* codes + mouse buttons from kernel headers via ecodes."""
    key_codes = {
        code
        for name, code in ecodes.ecodes.items()
        if name.startswith('KEY_')
        and isinstance(code, int)
        and 0 < code < ecodes.KEY_MAX
        and code != ecodes.KEY_UNKNOWN
    }
    key_codes.update(MOUSE_BUTTONS.values())
    return sorted(key_codes)


VIRTUAL_KEYS = build_virtual_keys()
VALID_KEY_SET = set(VIRTUAL_KEYS)


def emit(obj):
    try:
        sys.stdout.write(json.dumps(obj, separators=(',', ':')) + '\n')
        sys.stdout.flush()
    except BrokenPipeError:
        sys.exit(0)


def parse_key_name(token):
    if isinstance(token, int):
        return token if 0 < token < ecodes.KEY_MAX else None
    t = str(token).strip()
    if not t:
        return None
    if t.isdigit():
        val = int(t)
        return val if 0 < val < ecodes.KEY_MAX else None
    low = t.lower()
    if low in KEY_ALIASES:
        return KEY_ALIASES[low]
    # Direct KEY_* or XF86* stripped fallback against kernel ecodes
    candidates = [t.upper(), f'KEY_{t.upper()}', f'KEY_{t.upper().replace("_", "")}']
    if low.startswith('xf86'):
        stripped = t[4:].upper()
        candidates.extend([f'KEY_{stripped}', f'KEY_{stripped.replace("AUDIO", "")}'])
    for attr in candidates:
        if attr.startswith('KEY_') and hasattr(ecodes, attr):
            val = getattr(ecodes, attr)
            if isinstance(val, int) and 0 < val < ecodes.KEY_MAX:
                return val
    return None


def parse_combo(combo_str):
    if not combo_str:
        return []
    parts = [p.strip() for p in str(combo_str).replace('<', '').replace('>', '+').split('+') if p.strip()]
    codes = []
    for part in parts:
        code = parse_key_name(part)
        if code is not None and code not in codes:
            codes.append(code)
    return codes


def resolve_combo_codes(msg):
    """Accept either direct integer evdev keycodes or a combo string."""
    raw_codes = msg.get('keycodes')
    if isinstance(raw_codes, list) and raw_codes:
        codes = []
        for item in raw_codes:
            if isinstance(item, int) and item in VALID_KEY_SET and item not in codes:
                codes.append(item)
        if codes:
            return codes
    return parse_combo(msg.get('combo', ''))


class VirtualInput:
    def __init__(self):
        self._ui = None
        self.error = None
        self._try_create()

    def _try_create(self):
        try:
            caps = {
                ecodes.EV_KEY: VIRTUAL_KEYS,
                ecodes.EV_REL: [
                    ecodes.REL_X, ecodes.REL_Y,
                    ecodes.REL_WHEEL, ecodes.REL_HWHEEL,
                ],
            }
            self._ui = UInput(caps, name=VIRTUAL_DEVICE_NAME)
            self.error = None
        except Exception as exc:
            self._ui = None
            self.error = str(exc)

    @property
    def available(self):
        return self._ui is not None

    def send_key_combo(self, codes):
        if not self._ui or not codes:
            return False, self.error or 'Virtual input unavailable'
        pressed = []
        try:
            for code in codes:
                self._ui.write(ecodes.EV_KEY, code, 1)
                self._ui.syn()
                pressed.append(code)
                time.sleep(0.006)
            time.sleep(0.015)
            return True, None
        except Exception as exc:
            return False, str(exc)
        finally:
            if pressed:
                try:
                    for code in reversed(pressed):
                        self._ui.write(ecodes.EV_KEY, code, 0)
                        self._ui.syn()
                        time.sleep(0.006)
                except Exception:
                    pass

    def send_mouse_action(self, action, amount=3):
        if not self._ui:
            return False, self.error or 'Virtual input unavailable'
        try:
            if action == 'double_click':
                self._click(ecodes.BTN_LEFT)
                time.sleep(0.06)
                self._click(ecodes.BTN_LEFT)
                return True, None

            btn = MOUSE_BUTTONS.get(action)
            if btn is not None:
                self._click(btn)
                return True, None

            scroll = SCROLL_AXES.get(action)
            if scroll is not None:
                axis, sign = scroll
                amt = max(1, int(amount))
                self._ui.write(ecodes.EV_REL, axis, sign * amt)
                self._ui.syn()
                return True, None

            return False, f'Unknown mouse action: {action}'
        except Exception as exc:
            return False, str(exc)

    def _click(self, btn):
        self._ui.write(ecodes.EV_KEY, btn, 1)
        self._ui.syn()
        time.sleep(0.015)
        self._ui.write(ecodes.EV_KEY, btn, 0)
        self._ui.syn()

    def close(self):
        if self._ui is not None:
            try:
                self._ui.close()
            except Exception:
                pass
            self._ui = None


class TouchpadDaemon:
    def __init__(self):
        self.running = True
        self.config = {
            'enabled': True,
            'modifierKeycodes': list(DEFAULT_MODIFIER_CODES),
            'touchpadPath': '',
            'tapMaxMs': 230,
            'doubleTapMs': 360,
            'tapMaxMove': 0.045,
            'swipeStep': 0.032,
            'grabOnEdge': True,
            'leftEdge': {},
            'rightEdge': {},
            'bottomEdge': {},
            'topEdge': {},
            'gesturesEnabled': True,
            'gestureGrabInterior': True,
            'gestureMinLength': 0.16,
            'gestureMatchThreshold': 0.74,
            'gestures': [],
        }
        self.virtual = VirtualInput()
        self.touchpad = None
        self.touchpad_path = None
        self.tp_min_x = 0
        self.tp_max_x = 1
        self.tp_min_y = 0
        self.tp_max_y = 1
        self.tp_aspect_x = 1.5
        self.use_mt = True
        self.grabbed = False
        self.keyboards = {}
        self.pressed_mods = {}
        self.last_scan_time = 0.0
        self.current_slot = 0
        self.slots = {}  # {'tid': int, 'x': float, 'y': float}
        self.single_x = 0.5
        self.single_y = 0.5
        self.single_down = False
        self.physical_button_down = False
        self.touch_active = False
        self.touch_mode = None  # 'edge', 'interior', 'record', 'passthrough'
        self.touch_zone = None  # 'left', 'right', 'bottom', 'top'
        self.touch_slot = 0
        self.down_x = 0.0
        self.down_y = 0.0
        self.prev_x = 0.0
        self.prev_y = 0.0
        self.down_time = 0.0
        self.is_swiping = False
        self.swipe_accum = 0.0
        self.stroke_points = []
        self.stroke_length = 0.0
        self.last_preview_emit = 0.0
        self.last_tap = {}  # (zone, slot) -> (timestamp, x, y)
        self.monitor_enabled = False
        self.recording = False
        self.record_deadline = 0.0
        self.record_points = []
        self.pending_combos = []
        self.stdin_buf = ''
        atexit.register(self.cleanup)

    def modifier_codes(self):
        raw = self.config.get('modifierKeycodes')
        if isinstance(raw, list) and raw:
            codes = {int(c) for c in raw if isinstance(c, int) and 0 < c < ecodes.KEY_MAX}
            if codes:
                return codes
        return set(DEFAULT_MODIFIER_CODES)

    def held_modifier_codes(self):
        target = self.modifier_codes()
        held = set()
        for codes in self.pressed_mods.values():
            held.update(codes & target)
        return held

    def is_modifier_held(self):
        return bool(self.held_modifier_codes())

    def set_grab(self, want):
        if self.touchpad is None:
            self.grabbed = False
            return
        if want == self.grabbed:
            return
        try:
            if want:
                self.touchpad.grab()
                self.grabbed = True
            else:
                self.touchpad.ungrab()
                self.grabbed = False
        except OSError as exc:
            if not want and exc.errno == errno.EINVAL:
                self.grabbed = False
            elif want:
                self.grabbed = False

    def _close_touchpad(self):
        if self.touchpad is not None:
            self.set_grab(False)
            try:
                self.touchpad.close()
            except Exception:
                pass
            self.touchpad = None
            self.touchpad_path = None
        self.slots.clear()
        self.touch_active = False

    def _close_keyboard(self, path):
        dev = self.keyboards.pop(path, None)
        self.pressed_mods.pop(path, None)
        if dev is not None:
            try:
                dev.close()
            except Exception:
                pass
        if not self.is_modifier_held():
            self._flush_pending_combos()

    def _is_touchpad_device(self, dev):
        if dev.name == VIRTUAL_DEVICE_NAME:
            return False
        caps = dev.capabilities()
        keys = set(caps.get(ecodes.EV_KEY, []))
        abs_codes = {code for code, _ in dev.capabilities(absinfo=True).get(ecodes.EV_ABS, [])}
        if ecodes.BTN_TOOL_FINGER not in keys:
            return False
        has_mt = ecodes.ABS_MT_POSITION_X in abs_codes and ecodes.ABS_MT_POSITION_Y in abs_codes
        has_st = ecodes.ABS_X in abs_codes and ecodes.ABS_Y in abs_codes
        return has_mt or has_st

    def _is_keyboard_device(self, dev):
        if dev.name == VIRTUAL_DEVICE_NAME:
            return False
        caps = dev.capabilities()
        keys = set(caps.get(ecodes.EV_KEY, []))
        if not keys:
            return False
        mod_codes = self.modifier_codes()
        return bool(keys & (mod_codes | {ecodes.KEY_LEFTCTRL, ecodes.KEY_A, ecodes.KEY_ENTER}))

    def scan_devices(self, force=False):
        now = time.monotonic()
        if not force and (now - self.last_scan_time) < 3.0:
            return
        self.last_scan_time = now

        try:
            paths = evdev.list_devices()
        except Exception as exc:
            self._emit_status(False, 'list_failed', str(exc))
            return

        if not paths:
            self._emit_status(
                False,
                'permission_denied',
                'No readable /dev/input/event* devices. Add your user to the "input" group (sudo usermod -aG input $USER) and re-login.'
            )
            return

        preferred = (self.config.get('touchpadPath') or '').strip()
        tp_changed = False

        if self.touchpad is not None and self.touchpad_path not in paths:
            self._close_touchpad()
            tp_changed = True
        if self.touchpad is not None and preferred and self.touchpad_path != preferred:
            self._close_touchpad()
            tp_changed = True

        for kpath in list(self.keyboards.keys()):
            if kpath not in paths:
                self._close_keyboard(kpath)

        for path in paths:
            if path == self.touchpad_path or path in self.keyboards:
                continue
            try:
                dev = evdev.InputDevice(path)
            except (OSError, PermissionError):
                continue

            if dev.name == VIRTUAL_DEVICE_NAME:
                dev.close()
                continue

            want_tp = self.touchpad is None and (not preferred or path == preferred)
            if want_tp and self._is_touchpad_device(dev):
                self._setup_touchpad(dev, path)
                tp_changed = True
                continue

            if path not in self.keyboards and self._is_keyboard_device(dev):
                self.keyboards[path] = dev
                self.pressed_mods[path] = set()
            else:
                dev.close()

        if tp_changed or force:
            if self.touchpad is not None:
                self._emit_status(True, None, f'Connected: {self.touchpad.name}')
            else:
                self._emit_status(
                    False,
                    'no_touchpad',
                    'No multitouch touchpad found in readable /dev/input/event* devices.'
                )

    def _setup_touchpad(self, dev, path):
        self.touchpad = dev
        self.touchpad_path = path
        abs_map = dict(dev.capabilities(absinfo=True).get(ecodes.EV_ABS, []))
        if ecodes.ABS_MT_POSITION_X in abs_map and ecodes.ABS_MT_POSITION_Y in abs_map:
            self.use_mt = True
            ix = abs_map[ecodes.ABS_MT_POSITION_X]
            iy = abs_map[ecodes.ABS_MT_POSITION_Y]
        else:
            self.use_mt = False
            ix = abs_map[ecodes.ABS_X]
            iy = abs_map[ecodes.ABS_Y]

        self.tp_min_x = ix.min
        self.tp_max_x = max(ix.min + 1, ix.max)
        self.tp_min_y = iy.min
        self.tp_max_y = max(iy.min + 1, iy.max)
        span_x = float(self.tp_max_x - self.tp_min_x)
        span_y = float(self.tp_max_y - self.tp_min_y)
        res_x = ix.resolution if getattr(ix, 'resolution', 0) > 0 else 1.0
        res_y = iy.resolution if getattr(iy, 'resolution', 0) > 0 else 1.0
        phys_w = span_x / res_x
        phys_h = span_y / res_y
        self.tp_aspect_x = max(0.5, min(3.5, phys_w / max(1e-3, phys_h)))
        self.slots.clear()

    def _emit_status(self, ok, error, message):
        emit({
            'type': 'status',
            'ok': ok,
            'error': error,
            'message': message,
            'touchpadName': self.touchpad.name if self.touchpad else '',
            'touchpadPath': self.touchpad_path or '',
            'width': self.tp_max_x - self.tp_min_x if self.touchpad else 0,
            'height': self.tp_max_y - self.tp_min_y if self.touchpad else 0,
            'aspectRatio': round(self.tp_aspect_x, 3),
            'keyboardCount': len(self.keyboards),
            'supportedKeyCount': len(VIRTUAL_KEYS),
            'virtualInputOk': self.virtual.available,
            'virtualInputError': self.virtual.error,
        })

    def _norm_x(self, raw):
        return max(0.0, min(1.0, (raw - self.tp_min_x) / float(self.tp_max_x - self.tp_min_x)))

    def _norm_y(self, raw):
        return max(0.0, min(1.0, (raw - self.tp_min_y) / float(self.tp_max_y - self.tp_min_y)))

    def classify_zone(self, x, y):
        """Return (zone_name, slot_index) or (None, 0) for interior."""
        candidates = []

        left = self.config.get('leftEdge', {})
        if left.get('enabled', False):
            sz = max(0.04, min(0.35, float(left.get('size', 0.13))))
            if x <= sz:
                candidates.append((x / sz, 'left', 0))

        right = self.config.get('rightEdge', {})
        if right.get('enabled', False):
            sz = max(0.04, min(0.35, float(right.get('size', 0.13))))
            if x >= 1.0 - sz:
                candidates.append(((1.0 - x) / sz, 'right', 0))

        bottom = self.config.get('bottomEdge', {})
        if bottom.get('enabled', False):
            sz = max(0.04, min(0.35, float(bottom.get('size', 0.15))))
            if y >= 1.0 - sz:
                candidates.append(((1.0 - y) / sz, 'bottom', 0))

        top = self.config.get('topEdge', {})
        if top.get('enabled', False):
            sz = max(0.04, min(0.35, float(top.get('size', 0.15))))
            if y <= sz:
                divisions = max(1, min(5, int(top.get('divisions', 3))))
                slot_idx = min(divisions - 1, max(0, int(x * divisions)))
                candidates.append((y / sz, 'top', slot_idx))

        if not candidates:
            return None, 0
        candidates.sort(key=lambda c: c[0])
        return candidates[0][1], candidates[0][2]

    def _active_fingers(self):
        if self.use_mt:
            return [s for s in self.slots.values() if s.get('tid', -1) >= 0]
        if self.single_down:
            return [{'tid': 1, 'x': self.single_x, 'y': self.single_y}]
        return []

    def _handle_keyboard_event(self, path, ev):
        if ev.type != ecodes.EV_KEY:
            return
        mod_codes = self.modifier_codes()
        if ev.code not in mod_codes:
            return
        held = self.pressed_mods.setdefault(path, set())
        if ev.value in (1, 2):
            held.add(ev.code)
        elif ev.value == 0:
            held.discard(ev.code)
            if not self.is_modifier_held():
                if self.touch_mode in ('edge', 'interior'):
                    self.set_grab(False)
                    self.touch_mode = 'passthrough'
                self._flush_pending_combos()

    def _flush_pending_combos(self):
        if not self.pending_combos:
            return
        now = time.monotonic()
        pending = self.pending_combos
        self.pending_combos = []
        for codes, deadline in pending:
            if now <= deadline:
                ok, err = self.virtual.send_key_combo(codes)
                if not ok:
                    emit({'type': 'error', 'message': f'key_combo failed: {err}'})

    def _handle_touchpad_event(self, ev):
        if ev.type == ecodes.EV_KEY:
            if ev.code in (ecodes.BTN_LEFT, ecodes.BTN_RIGHT, ecodes.BTN_MIDDLE):
                self.physical_button_down = (ev.value != 0)
                if self.physical_button_down and self.touch_mode == 'interior':
                    self.set_grab(False)
                    self.touch_mode = 'passthrough'
            elif not self.use_mt and ev.code == ecodes.BTN_TOUCH:
                self.single_down = (ev.value != 0)
        elif ev.type == ecodes.EV_ABS:
            if self.use_mt:
                if ev.code == ecodes.ABS_MT_SLOT:
                    self.current_slot = ev.value
                    self.slots.setdefault(self.current_slot, {'tid': -1, 'x': 0.5, 'y': 0.5})
                elif ev.code == ecodes.ABS_MT_TRACKING_ID:
                    st = self.slots.setdefault(self.current_slot, {'tid': -1, 'x': 0.5, 'y': 0.5})
                    st['tid'] = ev.value
                elif ev.code == ecodes.ABS_MT_POSITION_X:
                    st = self.slots.setdefault(self.current_slot, {'tid': -1, 'x': 0.5, 'y': 0.5})
                    st['x'] = self._norm_x(ev.value)
                elif ev.code == ecodes.ABS_MT_POSITION_Y:
                    st = self.slots.setdefault(self.current_slot, {'tid': -1, 'x': 0.5, 'y': 0.5})
                    st['y'] = self._norm_y(ev.value)
            else:
                if ev.code == ecodes.ABS_X:
                    self.single_x = self._norm_x(ev.value)
                elif ev.code == ecodes.ABS_Y:
                    self.single_y = self._norm_y(ev.value)
        elif ev.type == ecodes.EV_SYN and ev.code == ecodes.SYN_REPORT:
            self._process_frame()

    def _process_frame(self):
        now = time.monotonic()
        fingers = self._active_fingers()
        count = len(fingers)

        if self.recording and now > self.record_deadline:
            self.recording = False
            self.set_grab(False)
            emit({'type': 'recording_cancelled', 'reason': 'timeout'})

        if self.monitor_enabled:
            if count > 0:
                fx, fy = fingers[0]['x'], fingers[0]['y']
                zone, slot_idx = self.classify_zone(fx, fy)
                emit({
                    'type': 'touch_pos',
                    'active': True,
                    'x': round(fx, 4),
                    'y': round(fy, 4),
                    'zone': zone or 'interior',
                    'slot': slot_idx,
                    'fingers': count,
                    'modifier': self.is_modifier_held(),
                })
            elif self.touch_active:
                emit({
                    'type': 'touch_pos',
                    'active': False,
                    'x': round(self.prev_x, 4),
                    'y': round(self.prev_y, 4),
                    'zone': self.touch_zone or 'interior',
                    'slot': self.touch_slot,
                    'fingers': 0,
                    'modifier': self.is_modifier_held(),
                })

        if count >= 2:
            if self.touch_mode in ('edge', 'interior', 'record'):
                self.set_grab(False)
                if self.touch_mode == 'edge':
                    emit({'type': 'edge_active', 'active': False, 'zone': self.touch_zone, 'slot': self.touch_slot})
                self.touch_mode = 'passthrough'
            return

        if count == 1:
            fx, fy = fingers[0]['x'], fingers[0]['y']
            if not self.touch_active:
                self._on_finger_down(fx, fy, now)
            else:
                self._on_finger_move(fx, fy, now)
        else:
            if self.touch_active:
                self._on_finger_up(now)

    def _on_finger_down(self, x, y, now):
        self.touch_active = True
        self.down_x = x
        self.down_y = y
        self.prev_x = x
        self.prev_y = y
        self.down_time = now
        self.is_swiping = False
        self.swipe_accum = 0.0
        self.stroke_points = [(x, y)]
        self.stroke_length = 0.0
        self.touch_zone, self.touch_slot = self.classify_zone(x, y)

        if self.recording:
            self.touch_mode = 'record'
            self.record_points = [(x, y)]
            self.set_grab(True)
            emit({'type': 'recording_preview', 'points': [[round(x, 4), round(y, 4)]]})
            return

        if not self.config.get('enabled', True) or not self.is_modifier_held():
            self.touch_mode = 'passthrough'
            return

        if self.touch_zone is not None:
            self.touch_mode = 'edge'
            if self.config.get('grabOnEdge', True):
                self.set_grab(True)
            emit({
                'type': 'edge_active',
                'active': True,
                'zone': self.touch_zone,
                'slot': self.touch_slot,
            })
        elif self.config.get('gesturesEnabled', True) and not self.physical_button_down:
            self.touch_mode = 'interior'
            if self.config.get('gestureGrabInterior', True):
                self.set_grab(True)
        else:
            self.touch_mode = 'passthrough'

    def _on_finger_move(self, x, y, now):
        dx = x - self.prev_x
        dy = y - self.prev_y
        self.prev_x = x
        self.prev_y = y

        step_dist = math.hypot(dx, dy)
        if step_dist > 0.002:
            self.stroke_points.append((x, y))
            self.stroke_length += step_dist

        if self.touch_mode == 'record':
            if step_dist > 0.002:
                self.record_points.append((x, y))
            if (now - self.last_preview_emit) >= 0.033 and len(self.record_points) >= 2:
                self.last_preview_emit = now
                preview = self.record_points[-120:]
                emit({
                    'type': 'recording_preview',
                    'points': [[round(px, 4), round(py, 4)] for px, py in preview],
                })
            return

        if self.touch_mode == 'edge':
            if not self.is_modifier_held():
                self.set_grab(False)
                self.touch_mode = 'passthrough'
                return

            travel = math.hypot(x - self.down_x, y - self.down_y)
            tap_max_move = float(self.config.get('tapMaxMove', 0.045))
            swipe_step = max(0.012, float(self.config.get('swipeStep', 0.032)))

            if travel > tap_max_move:
                self.is_swiping = True

            if self.touch_zone in ('left', 'right'):
                cfg = self.config.get(f'{self.touch_zone}Edge', {})
                self.swipe_accum += dy if cfg.get('invertSwipe', False) else -dy
                steps = int(self.swipe_accum / swipe_step)
                if steps != 0:
                    self.is_swiping = True
                    self.swipe_accum -= steps * swipe_step
                    emit({
                        'type': 'edge_swipe',
                        'zone': self.touch_zone,
                        'direction': 'up' if steps > 0 else 'down',
                        'steps': abs(steps),
                        'x': round(x, 4),
                        'y': round(y, 4),
                    })
            elif self.touch_zone == 'bottom':
                cfg = self.config.get('bottomEdge', {})
                self.swipe_accum += -dx if cfg.get('invertSwipe', False) else dx
                steps = int(self.swipe_accum / swipe_step)
                if steps != 0:
                    self.is_swiping = True
                    self.swipe_accum -= steps * swipe_step
                    emit({
                        'type': 'edge_swipe',
                        'zone': 'bottom',
                        'direction': 'right' if steps > 0 else 'left',
                        'steps': abs(steps),
                        'x': round(x, 4),
                        'y': round(y, 4),
                    })

    def _on_finger_up(self, now):
        mode = self.touch_mode
        zone = self.touch_zone
        slot = self.touch_slot
        was_grabbed = self.grabbed
        duration_ms = (now - self.down_time) * 1000.0
        travel = math.hypot(self.prev_x - self.down_x, self.prev_y - self.down_y)

        self.set_grab(False)
        self.touch_active = False
        self.touch_mode = None

        if mode == 'edge':
            emit({'type': 'edge_active', 'active': False, 'zone': zone, 'slot': slot})

        if mode == 'record':
            self.recording = False
            if len(self.record_points) >= 4 and self.stroke_length >= 0.06:
                compact = gesture_math.normalize_for_storage(self.record_points, 64)
                emit({
                    'type': 'recording_finished',
                    'points': compact,
                    'length': round(self.stroke_length, 4),
                })
            else:
                emit({'type': 'recording_cancelled', 'reason': 'too_short'})
            self.record_points = []
            return

        tap_max_ms = float(self.config.get('tapMaxMs', 230))
        tap_max_move = float(self.config.get('tapMaxMove', 0.045))
        double_tap_ms = float(self.config.get('doubleTapMs', 360))
        is_tap = (not self.is_swiping) and duration_ms <= tap_max_ms and travel <= tap_max_move

        if mode == 'edge' and is_tap:
            if zone == 'top':
                top_cfg = self.config.get('topEdge', {})
                if top_cfg.get('triggerMode', 'double_tap') == 'single_tap':
                    emit({
                        'type': 'edge_tap',
                        'zone': 'top',
                        'slot': slot,
                        'x': round(self.prev_x, 4),
                        'y': round(self.prev_y, 4),
                    })
                    return

            key = (zone, slot)
            prev = self.last_tap.get(key)
            if prev is not None and (now - prev[0]) * 1000.0 <= double_tap_ms:
                self.last_tap.pop(key, None)
                emit({
                    'type': 'edge_double_tap',
                    'zone': zone,
                    'slot': slot,
                    'x': round(self.prev_x, 4),
                    'y': round(self.prev_y, 4),
                })
            else:
                self.last_tap[key] = (now, self.prev_x, self.prev_y)
            return

        if mode == 'interior':
            min_len = float(self.config.get('gestureMinLength', 0.16))
            if self.stroke_length < min_len:
                if was_grabbed and is_tap and self.virtual.available:
                    self.virtual.send_mouse_action('left_click', 1)
                return

            threshold = float(self.config.get('gestureMatchThreshold', 0.74))
            gestures = self.config.get('gestures') or []
            matched, score = gesture_math.match_gesture(
                self.stroke_points,
                gestures,
                threshold=threshold,
                aspect_x=self.tp_aspect_x,
            )
            if matched is not None:
                emit({
                    'type': 'gesture_matched',
                    'id': matched.get('id', ''),
                    'name': matched.get('name', 'Gesture'),
                    'score': score,
                })
            else:
                emit({
                    'type': 'gesture_unmatched',
                    'score': score,
                    'length': round(self.stroke_length, 4),
                })

    def _handle_command(self, line):
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            return

        cmd = msg.get('cmd')
        if cmd == 'configure':
            new_cfg = msg.get('config') or {}
            old_path = self.config.get('touchpadPath', '')
            old_mods = self.modifier_codes()
            self.config.update(new_cfg)
            new_mods = self.modifier_codes()
            if not self.config.get('enabled', True):
                self.set_grab(False)
            if new_mods != old_mods:
                self.set_grab(False)
                if self.touch_mode in ('edge', 'interior'):
                    self.touch_mode = 'passthrough'
                self.pending_combos.clear()
                for path in list(self.keyboards.keys()):
                    self.pressed_mods[path] = set()
            if self.config.get('touchpadPath', '') != old_path:
                self.scan_devices(force=True)
        elif cmd == 'status':
            self.scan_devices(force=True)
        elif cmd == 'set_monitor':
            self.monitor_enabled = bool(msg.get('enabled', False))
        elif cmd == 'start_record':
            self.recording = True
            self.record_points = []
            self.record_deadline = time.monotonic() + float(msg.get('timeout', 15.0))
            emit({'type': 'recording_started'})
        elif cmd == 'cancel_record':
            if self.recording:
                self.recording = False
                self.set_grab(False)
                self.record_points = []
                emit({'type': 'recording_cancelled', 'reason': 'user'})
        elif cmd == 'normalize_stroke':
            req_id = str(msg.get('requestId', ''))
            raw_pts = msg.get('points') or []
            if isinstance(raw_pts, list) and len(raw_pts) >= 2:
                compact = gesture_math.normalize_for_storage(raw_pts, 64)
            else:
                compact = []
            emit({'type': 'stroke_normalized', 'requestId': req_id, 'points': compact})
        elif cmd == 'key_combo':
            rel_mod = bool(msg.get('releaseModifier', True))
            codes = resolve_combo_codes(msg)
            if not codes:
                return
            held = self.held_modifier_codes() if rel_mod else set()
            conflicts = held - set(codes)
            if rel_mod and conflicts:
                deadline = time.monotonic() + 4.0
                self.pending_combos.append((codes, deadline))
                if len(self.pending_combos) > 10:
                    self.pending_combos = self.pending_combos[-10:]
            else:
                ok, err = self.virtual.send_key_combo(codes)
                if not ok:
                    emit({'type': 'error', 'message': f'key_combo failed: {err}'})
        elif cmd == 'mouse_action':
            action = msg.get('action', '')
            amount = int(msg.get('amount', 3))
            ok, err = self.virtual.send_mouse_action(action, amount)
            if not ok:
                emit({'type': 'error', 'message': f'mouse_action failed: {err}'})
        elif cmd == 'quit':
            self.running = False

    def _read_stdin(self):
        try:
            chunk = os.read(sys.stdin.fileno(), 65536)
        except OSError:
            self.running = False
            return
        if not chunk:
            self.running = False
            return
        self.stdin_buf += chunk.decode('utf-8', errors='replace')
        while '\n' in self.stdin_buf:
            line, self.stdin_buf = self.stdin_buf.split('\n', 1)
            line = line.strip()
            if line:
                self._handle_command(line)

    def run(self):
        self.scan_devices(force=True)
        stdin_fd = sys.stdin.fileno()

        while self.running:
            self.scan_devices(force=False)
            rlist = [stdin_fd]
            fd_map = {}
            if self.touchpad is not None:
                fd = self.touchpad.fd
                rlist.append(fd)
                fd_map[fd] = ('tp', self.touchpad_path, self.touchpad)
            for kpath, kdev in list(self.keyboards.items()):
                fd = kdev.fd
                rlist.append(fd)
                fd_map[fd] = ('kb', kpath, kdev)

            try:
                ready, _, _ = select.select(rlist, [], [], 1.0)
            except (InterruptedError, OSError):
                continue

            for fd in ready:
                if fd == stdin_fd:
                    self._read_stdin()
                    continue
                entry = fd_map.get(fd)
                if entry is None:
                    continue
                kind, path, dev = entry
                try:
                    for ev in dev.read():
                        if kind == 'tp':
                            self._handle_touchpad_event(ev)
                        else:
                            self._handle_keyboard_event(path, ev)
                except OSError as exc:
                    if exc.errno == errno.EAGAIN:
                        continue
                    if kind == 'tp':
                        self._close_touchpad()
                        self._emit_status(False, 'disconnected', 'Touchpad disconnected; waiting to reconnect...')
                    else:
                        self._close_keyboard(path)

    def cleanup(self):
        self.set_grab(False)
        self._close_touchpad()
        for kpath in list(self.keyboards.keys()):
            self._close_keyboard(kpath)
        self.virtual.close()


def main():
    daemon = TouchpadDaemon()

    def _stop(_signum, _frame):
        daemon.running = False

    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGHUP, _stop)

    try:
        daemon.run()
    finally:
        daemon.cleanup()


if __name__ == '__main__':
    main()
