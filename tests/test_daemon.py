import json
import math
import os
import subprocess
import sys
import types
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'helper'))

from evdev import ecodes
import gesture_math as gm
import touchpad_daemon as td


class FakeUI:
    def __init__(self):
        self.events = []
        self.state = {}

    def write(self, ev_type, code, value):
        self.events.append((ev_type, code, value))
        if ev_type == ecodes.EV_KEY:
            self.state[code] = value

    def syn(self):
        pass

    def close(self):
        pass


class GrabbedFakeKb:
    def __init__(self, stuck_codes):
        self._stuck_codes = stuck_codes

    def active_keys(self):
        return list(self._stuck_codes)

    def close(self):
        pass


def _line(x0, y0, x1, y1, count=25):
    return [(x0 + (x1 - x0) * i / (count - 1), y0 + (y1 - y0) * i / (count - 1)) for i in range(count)]


def _circle(clockwise=True, count=48, noise=0.0):
    sign = 1 if clockwise else -1
    return [
        (
            0.5 + (0.35 + (noise if i % 2 else -noise)) * math.cos(-math.pi / 2 + sign * 2 * math.pi * i / (count - 1)),
            0.5 + (0.35 + (noise if i % 2 else -noise)) * math.sin(-math.pi / 2 + sign * 2 * math.pi * i / (count - 1)),
        )
        for i in range(count)
    ]


def _poly(vertices):
    pts = []
    for a, b in zip(vertices, vertices[1:]):
        pts.extend(_line(a[0], a[1], b[0], b[1], 16)[:-1])
    pts.append(vertices[-1])
    return pts


class TestGestureMath(unittest.TestCase):
    def test_orientation_and_winding(self):
        templates = [
            {'id': 'right', 'enabled': True, 'points': gm.normalize_for_storage(_line(0.1, 0.5, 0.9, 0.5))},
            {'id': 'left', 'enabled': True, 'points': gm.normalize_for_storage(_line(0.9, 0.5, 0.1, 0.5))},
            {'id': 'up', 'enabled': True, 'points': gm.normalize_for_storage(_line(0.5, 0.9, 0.5, 0.1))},
            {'id': 'down', 'enabled': True, 'points': gm.normalize_for_storage(_line(0.5, 0.1, 0.5, 0.9))},
            {'id': 'cw', 'enabled': True, 'points': gm.normalize_for_storage(_circle(True))},
            {'id': 'ccw', 'enabled': True, 'points': gm.normalize_for_storage(_circle(False))},
            {'id': 'v', 'enabled': True, 'points': gm.normalize_for_storage(_poly([(0.15, 0.2), (0.5, 0.85), (0.85, 0.2)]))},
            {'id': 'caret', 'enabled': True, 'points': gm.normalize_for_storage(_poly([(0.15, 0.85), (0.5, 0.2), (0.85, 0.85)]))},
        ]
        cases = [
            ('right', _line(0.25, 0.5, 0.72, 0.54)),
            ('left', _line(0.75, 0.52, 0.22, 0.49)),
            ('up', _line(0.5, 0.80, 0.52, 0.22)),
            ('down', _line(0.5, 0.20, 0.48, 0.78)),
            ('cw', _circle(True, noise=0.015)),
            ('ccw', _circle(False, noise=0.015)),
            ('v', _poly([(0.3, 0.3), (0.5, 0.7), (0.72, 0.32)])),
            ('caret', _poly([(0.28, 0.72), (0.51, 0.3), (0.7, 0.7)])),
        ]
        for expected, stroke in cases:
            matched, score = gm.match_gesture(stroke, templates, threshold=0.74, aspect_x=1.55)
            self.assertIsNotNone(matched, f'{expected} did not match (best={score})')
            self.assertEqual(matched['id'], expected, f'Expected {expected}, got {matched["id"]} ({score})')


class TestTouchpadDaemon(unittest.TestCase):
    def setUp(self):
        self.orig_emit = td.emit
        self.emitted = []
        td.emit = self.emitted.append
        self.daemon = td.TouchpadDaemon()
        self.fake_ui = FakeUI()
        self.daemon.virtual._ui = self.fake_ui
        self.daemon.virtual.error = None

    def tearDown(self):
        self.daemon.cleanup()
        td.emit = self.orig_emit

    def test_derived_virtual_keys(self):
        self.assertGreater(len(td.VIRTUAL_KEYS), 400)
        for code in (
            ecodes.KEY_LEFTCTRL,
            ecodes.KEY_LEFTMETA,
            ecodes.KEY_SYSRQ,
            ecodes.KEY_VOLUMEUP,
            ecodes.KEY_BRIGHTNESSUP,
            ecodes.KEY_PLAYPAUSE,
            ecodes.KEY_TOUCHPAD_TOGGLE,
            ecodes.BTN_LEFT,
            ecodes.BTN_EXTRA,
        ):
            self.assertIn(code, td.VALID_KEY_SET)

    def test_combo_resolution(self):
        self.assertEqual(td.resolve_combo_codes({'keycodes': [ecodes.KEY_LEFTMETA, ecodes.KEY_P]}), [ecodes.KEY_LEFTMETA, ecodes.KEY_P])
        self.assertEqual(td.resolve_combo_codes({'combo': 'Ctrl+Shift+T'}), [ecodes.KEY_LEFTCTRL, ecodes.KEY_LEFTSHIFT, ecodes.KEY_T])
        self.assertEqual(td.resolve_combo_codes({'combo': 'KEY_TOUCHPAD_TOGGLE'}), [ecodes.KEY_TOUCHPAD_TOGGLE])
        self.assertEqual(td.resolve_combo_codes({'combo': 'XF86AudioPlay'}), [ecodes.KEY_PLAYPAUSE])
        self.assertEqual(td.resolve_combo_codes({'combo': 'Print'}), [ecodes.KEY_SYSRQ])

    def test_zone_classification(self):
        self.daemon.config.update({
            'leftEdge': {'enabled': True, 'size': 0.13},
            'rightEdge': {'enabled': True, 'size': 0.13},
            'bottomEdge': {'enabled': True, 'size': 0.15},
            'topEdge': {'enabled': True, 'size': 0.15, 'divisions': 5},
        })
        self.assertEqual(self.daemon.classify_zone(0.05, 0.5), ('left', 0))
        self.assertEqual(self.daemon.classify_zone(0.95, 0.5), ('right', 0))
        self.assertEqual(self.daemon.classify_zone(0.5, 0.95), ('bottom', 0))
        self.assertEqual(self.daemon.classify_zone(0.5, 0.5), (None, 0))
        self.assertEqual(
            [self.daemon.classify_zone(x, 0.05) for x in (0.1, 0.3, 0.5, 0.7, 0.9)],
            [('top', i) for i in range(5)],
        )

    def test_deferred_combo_never_sticks_modifier(self):
        self.daemon.config['modifierKeycodes'] = [ecodes.KEY_LEFTCTRL]
        self.daemon.pressed_mods['/dev/input/event4'] = {ecodes.KEY_LEFTCTRL}

        self.daemon._handle_command(json.dumps({
            'cmd': 'key_combo',
            'keycodes': [ecodes.KEY_LEFTMETA, ecodes.KEY_P],
            'releaseModifier': True,
        }))
        self.assertEqual(self.fake_ui.events, [])
        self.assertEqual(len(self.daemon.pending_combos), 1)

        ev = types.SimpleNamespace(type=ecodes.EV_KEY, code=ecodes.KEY_LEFTCTRL, value=0)
        self.daemon._handle_keyboard_event('/dev/input/event4', ev)
        self.assertEqual(self.daemon.pending_combos, [])
        self.assertEqual(self.fake_ui.state, {ecodes.KEY_LEFTMETA: 0, ecodes.KEY_P: 0})
        self.assertNotIn(ecodes.KEY_LEFTCTRL, self.fake_ui.state)

    def test_grabbed_keyboard_active_keys_not_stuck(self):
        self.daemon.keyboards['/dev/input/event4'] = GrabbedFakeKb([58])
        self.daemon.pressed_mods['/dev/input/event4'] = {29}
        self.daemon.keyboards['/dev/input/event24'] = GrabbedFakeKb([58])
        self.daemon.pressed_mods['/dev/input/event24'] = set()

        self.daemon._handle_command(json.dumps({
            'cmd': 'configure',
            'config': {'modifierKeycodes': [58]},
        }))
        self.assertFalse(self.daemon.is_modifier_held())

        self.daemon._handle_keyboard_event('/dev/input/event24', types.SimpleNamespace(type=ecodes.EV_KEY, code=58, value=1))
        self.assertTrue(self.daemon.is_modifier_held())
        self.daemon._handle_keyboard_event('/dev/input/event24', types.SimpleNamespace(type=ecodes.EV_KEY, code=58, value=0))
        self.assertFalse(self.daemon.is_modifier_held())

    def test_mouse_actions(self):
        for act in (
            'left_click', 'right_click', 'middle_click', 'back', 'forward',
            'double_click', 'scroll_up', 'scroll_down', 'scroll_left', 'scroll_right',
        ):
            ok, err = self.daemon.virtual.send_mouse_action(act, 2)
            self.assertTrue(ok, f'{act}: {err}')
        ok, _ = self.daemon.virtual.send_mouse_action('bogus', 1)
        self.assertFalse(ok)

    def test_normalize_stroke_command(self):
        self.daemon._handle_command(json.dumps({
            'cmd': 'normalize_stroke',
            'requestId': 'req-1',
            'points': [[0, 0], [0.5, 0], [1, 0]],
        }))
        self.assertEqual(len(self.emitted), 1)
        self.assertEqual(self.emitted[0]['type'], 'stroke_normalized')
        self.assertEqual(self.emitted[0]['requestId'], 'req-1')
        self.assertEqual(len(self.emitted[0]['points']), 64)

    def test_missing_evdev_exit_payload(self):
        daemon_path = os.path.join(ROOT, 'helper', 'touchpad_daemon.py')
        code = f'import sys; sys.modules["evdev"] = None; exec(open({daemon_path!r}).read())'
        proc = subprocess.run([sys.executable, '-c', code], capture_output=True, text=True)
        self.assertEqual(proc.returncode, 1)
        msg = json.loads(proc.stdout.strip())
        self.assertEqual(msg['type'], 'status')
        self.assertFalse(msg['ok'])
        self.assertEqual(msg['error'], 'missing_evdev')


if __name__ == '__main__':
    unittest.main()
