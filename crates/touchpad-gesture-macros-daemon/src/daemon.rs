// SPDX-License-Identifier: GPL-3.0-or-later

//! Core touchpad edge, top-macro, and single-finger gesture daemon state machine.

use std::collections::{HashMap, HashSet};
use std::os::unix::io::RawFd;
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::evdev_uinput::{list_event_devices, EvdevDevice, InputEvent, UinputDevice};
use crate::gesture_math::{self, round4, GestureTemplate};
use crate::keycodes::{
    build_virtual_keys, lookup_kernel_key, ABS_MT_POSITION_X, ABS_MT_POSITION_Y, ABS_MT_SLOT,
    ABS_MT_TRACKING_ID, ABS_X, ABS_Y, BTN_EXTRA, BTN_LEFT, BTN_MIDDLE, BTN_RIGHT, BTN_SIDE,
    BTN_TOOL_FINGER, BTN_TOUCH, EV_ABS, EV_KEY, EV_REL, EV_SYN, KEY_A, KEY_APOSTROPHE,
    KEY_BACKSLASH, KEY_BRIGHTNESSDOWN, KEY_BRIGHTNESSUP, KEY_CALC, KEY_CAPSLOCK, KEY_COMMA,
    KEY_DELETE, KEY_DOT, KEY_ENTER, KEY_EQUAL, KEY_ESC, KEY_GRAVE, KEY_INSERT, KEY_LEFTALT,
    KEY_LEFTBRACE, KEY_LEFTCTRL, KEY_LEFTMETA, KEY_LEFTSHIFT, KEY_MAX, KEY_MICMUTE, KEY_MINUS,
    KEY_MUTE, KEY_NEXTSONG, KEY_PAGEDOWN, KEY_PAGEUP, KEY_PLAYPAUSE, KEY_PREVIOUSSONG,
    KEY_RIGHTALT, KEY_RIGHTBRACE, KEY_RIGHTCTRL, KEY_RIGHTMETA, KEY_RIGHTSHIFT, KEY_SCREENLOCK,
    KEY_SEMICOLON, KEY_SLASH, KEY_STOPCD, KEY_SYSRQ, KEY_VOLUMEDOWN, KEY_VOLUMEUP, REL_HWHEEL,
    REL_WHEEL, SYN_REPORT,
};

pub const API_VERSION: u32 = 1;
pub const VIRTUAL_DEVICE_NAME: &str = "Touchpad Gesture Macros Virtual Input";

pub enum DaemonEvent {
    Status(Value),
    TouchPosition(Value),
    EdgeActive {
        active: bool,
        zone: String,
        slot: i32,
    },
    EdgeSwipe {
        zone: String,
        direction: String,
        steps: i32,
    },
    EdgeTap {
        zone: String,
        slot: i32,
    },
    EdgeDoubleTap {
        zone: String,
        slot: i32,
    },
    GestureMatched {
        id: String,
        name: String,
        score: f64,
    },
    GestureUnmatched {
        score: f64,
    },
    RecordingPreview(Vec<[f64; 2]>),
    RecordingFinished(Vec<[f64; 2]>),
    RecordingCancelled {
        reason: String,
    },
    StrokeNormalized {
        request_id: String,
        points: Vec<[f64; 2]>,
    },
    Error {
        message: String,
    },
}

/// Abstract virtual input sink so unit tests can verify exact emitted events.
pub trait VirtualSink: Send {
    fn is_available(&self) -> bool;
    fn error(&self) -> Option<&str>;
    fn write_ev(&mut self, kind: u16, code: u16, value: i32) -> Result<(), String>;
    fn syn(&mut self) -> Result<(), String>;
    fn close(&mut self);
}

pub struct UinputSink {
    dev: Option<UinputDevice>,
    err: Option<String>,
}

impl UinputSink {
    pub fn new() -> Self {
        match UinputDevice::create(VIRTUAL_DEVICE_NAME) {
            Ok(dev) => Self {
                dev: Some(dev),
                err: None,
            },
            Err(e) => Self {
                dev: None,
                err: Some(e.to_string()),
            },
        }
    }
}

impl VirtualSink for UinputSink {
    fn is_available(&self) -> bool {
        self.dev.is_some()
    }

    fn error(&self) -> Option<&str> {
        self.err.as_deref()
    }

    fn write_ev(&mut self, kind: u16, code: u16, value: i32) -> Result<(), String> {
        let dev = self.dev.as_mut().ok_or_else(|| {
            self.err
                .clone()
                .unwrap_or_else(|| "Virtual input unavailable".into())
        })?;
        dev.write_event(kind, code, value)
            .map_err(|e| e.to_string())
    }

    fn syn(&mut self) -> Result<(), String> {
        let dev = self.dev.as_mut().ok_or_else(|| {
            self.err
                .clone()
                .unwrap_or_else(|| "Virtual input unavailable".into())
        })?;
        dev.syn().map_err(|e| e.to_string())
    }

    fn close(&mut self) {
        self.dev = None;
    }
}

fn mouse_button_for(action: &str) -> Option<u16> {
    match action {
        "left_click" => Some(BTN_LEFT),
        "right_click" => Some(BTN_RIGHT),
        "middle_click" => Some(BTN_MIDDLE),
        "back" => Some(BTN_SIDE),
        "forward" => Some(BTN_EXTRA),
        _ => None,
    }
}

fn scroll_axis_for(action: &str) -> Option<(u16, i32)> {
    match action {
        "scroll_up" => Some((REL_WHEEL, 1)),
        "scroll_down" => Some((REL_WHEEL, -1)),
        "scroll_right" => Some((REL_HWHEEL, 1)),
        "scroll_left" => Some((REL_HWHEEL, -1)),
        _ => None,
    }
}

fn alias_keycode(low: &str) -> Option<u16> {
    match low {
        "ctrl" | "control" | "primary" | "lctrl" | "leftctrl" | "left_ctrl" => Some(KEY_LEFTCTRL),
        "rctrl" | "rightctrl" | "right_ctrl" => Some(KEY_RIGHTCTRL),
        "alt" | "lalt" | "leftalt" | "left_alt" => Some(KEY_LEFTALT),
        "ralt" | "rightalt" | "right_alt" | "altgr" => Some(KEY_RIGHTALT),
        "super" | "meta" | "win" | "lsuper" | "leftsuper" | "left_super" => Some(KEY_LEFTMETA),
        "rsuper" | "rightsuper" | "right_super" => Some(KEY_RIGHTMETA),
        "shift" | "lshift" | "leftshift" | "left_shift" => Some(KEY_LEFTSHIFT),
        "rshift" | "rightshift" | "right_shift" => Some(KEY_RIGHTSHIFT),
        "return" => Some(KEY_ENTER),
        "escape" => Some(KEY_ESC),
        "del" => Some(KEY_DELETE),
        "ins" => Some(KEY_INSERT),
        "pgup" => Some(KEY_PAGEUP),
        "pgdn" => Some(KEY_PAGEDOWN),
        "print" | "printscreen" | "prtsc" | "screenshot" => Some(KEY_SYSRQ),
        "caps" => Some(KEY_CAPSLOCK),
        "plus" | "equals" | "=" => Some(KEY_EQUAL),
        "-" => Some(KEY_MINUS),
        "[" => Some(KEY_LEFTBRACE),
        "]" => Some(KEY_RIGHTBRACE),
        ";" => Some(KEY_SEMICOLON),
        "'" => Some(KEY_APOSTROPHE),
        "," => Some(KEY_COMMA),
        "." => Some(KEY_DOT),
        "/" => Some(KEY_SLASH),
        "\\" => Some(KEY_BACKSLASH),
        "`" | "tilde" => Some(KEY_GRAVE),
        "xf86audioplay" | "xf86audiopause" => Some(KEY_PLAYPAUSE),
        "xf86audiostop" => Some(KEY_STOPCD),
        "xf86audionext" => Some(KEY_NEXTSONG),
        "xf86audioprev" => Some(KEY_PREVIOUSSONG),
        "xf86audiomute" => Some(KEY_MUTE),
        "xf86audioraisevolume" => Some(KEY_VOLUMEUP),
        "xf86audiolowervolume" => Some(KEY_VOLUMEDOWN),
        "xf86audiomicmute" => Some(KEY_MICMUTE),
        "xf86monbrightnessup" => Some(KEY_BRIGHTNESSUP),
        "xf86monbrightnessdown" => Some(KEY_BRIGHTNESSDOWN),
        "xf86calculator" => Some(KEY_CALC),
        "xf86lock" => Some(KEY_SCREENLOCK),
        _ => None,
    }
}

pub fn parse_key_name(token: &str) -> Option<u16> {
    let t = token.trim();
    if t.is_empty() {
        return None;
    }
    if let Ok(val) = t.parse::<u16>() {
        return (val > 0 && val < KEY_MAX).then_some(val);
    }
    let low = t.to_ascii_lowercase();
    if let Some(code) = alias_keycode(&low) {
        return Some(code);
    }
    let upper = t.to_ascii_uppercase();
    let mut candidates = vec![
        upper.clone(),
        format!("KEY_{upper}"),
        format!("KEY_{}", upper.replace('_', "")),
    ];
    if let Some(stripped) = low.strip_prefix("xf86") {
        let up = stripped.to_ascii_uppercase();
        candidates.push(format!("KEY_{up}"));
        candidates.push(format!("KEY_{}", up.replace("AUDIO", "")));
    }
    for cand in candidates {
        if cand.starts_with("KEY_") {
            if let Some(code) = lookup_kernel_key(&cand) {
                return Some(code);
            }
        }
    }
    None
}

pub fn parse_combo(combo_str: &str) -> Vec<u16> {
    if combo_str.is_empty() {
        return Vec::new();
    }
    let normalized = combo_str.replace('<', "").replace('>', "+");
    let mut codes = Vec::new();
    for part in normalized
        .split('+')
        .map(str::trim)
        .filter(|p| !p.is_empty())
    {
        if let Some(code) = parse_key_name(part) {
            if !codes.contains(&code) {
                codes.push(code);
            }
        }
    }
    codes
}

pub fn resolve_combo_codes(combo: &str, keycodes: &[i32], valid_set: &HashSet<u16>) -> Vec<u16> {
    if !keycodes.is_empty() {
        let mut codes = Vec::new();
        for &raw in keycodes {
            if let Ok(code) = u16::try_from(raw) {
                if valid_set.contains(&code) && !codes.contains(&code) {
                    codes.push(code);
                }
            }
        }
        if !codes.is_empty() {
            return codes;
        }
    }
    parse_combo(combo)
}

#[derive(Debug, Clone)]
pub struct EdgeCfg {
    pub enabled: bool,
    pub size: f64,
    pub invert_swipe: bool,
    pub divisions: i32,
    pub trigger_mode: String,
}

impl Default for EdgeCfg {
    fn default() -> Self {
        Self {
            enabled: false,
            size: 0.14,
            invert_swipe: false,
            divisions: 3,
            trigger_mode: "double_tap".to_string(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct DaemonConfig {
    pub enabled: bool,
    pub modifier_keycodes: Vec<u16>,
    pub touchpad_path: String,
    pub tap_max_ms: f64,
    pub double_tap_ms: f64,
    pub tap_max_move: f64,
    pub swipe_step: f64,
    pub grab_on_edge: bool,
    pub left_edge: EdgeCfg,
    pub right_edge: EdgeCfg,
    pub bottom_edge: EdgeCfg,
    pub top_edge: EdgeCfg,
    pub gestures_enabled: bool,
    pub gesture_grab_interior: bool,
    pub gesture_min_length: f64,
    pub gesture_match_threshold: f64,
    pub gestures: Vec<GestureTemplate>,
}

impl Default for DaemonConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            modifier_keycodes: vec![KEY_LEFTCTRL],
            touchpad_path: String::new(),
            tap_max_ms: 230.0,
            double_tap_ms: 360.0,
            tap_max_move: 0.045,
            swipe_step: 0.032,
            grab_on_edge: true,
            left_edge: EdgeCfg {
                size: 0.13,
                ..EdgeCfg::default()
            },
            right_edge: EdgeCfg {
                size: 0.13,
                ..EdgeCfg::default()
            },
            bottom_edge: EdgeCfg {
                size: 0.15,
                ..EdgeCfg::default()
            },
            top_edge: EdgeCfg {
                size: 0.15,
                divisions: 3,
                ..EdgeCfg::default()
            },
            gestures_enabled: true,
            gesture_grab_interior: true,
            gesture_min_length: 0.16,
            gesture_match_threshold: 0.74,
            gestures: Vec::new(),
        }
    }
}

fn update_edge(target: &mut EdgeCfg, val: &Value) {
    let Some(obj) = val.as_object() else {
        return;
    };
    if let Some(v) = obj.get("enabled").and_then(Value::as_bool) {
        target.enabled = v;
    }
    if let Some(v) = obj.get("size").and_then(Value::as_f64) {
        target.size = v;
    }
    if let Some(v) = obj.get("invertSwipe").and_then(Value::as_bool) {
        target.invert_swipe = v;
    }
    if let Some(v) = obj.get("divisions").and_then(Value::as_i64) {
        target.divisions = v as i32;
    }
    if let Some(v) = obj.get("triggerMode").and_then(Value::as_str) {
        target.trigger_mode = v.to_string();
    }
}

fn parse_points_array(val: &Value) -> Vec<[f64; 2]> {
    let Some(arr) = val.as_array() else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len());
    for pt in arr {
        if let Some(pair) = pt.as_array() {
            if let (Some(x), Some(y)) = (
                pair.first().and_then(Value::as_f64),
                pair.get(1).and_then(Value::as_f64),
            ) {
                out.push([x, y]);
            }
        }
    }
    out
}

fn parse_gestures(val: &Value) -> Vec<GestureTemplate> {
    let Some(arr) = val.as_array() else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let id = obj
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let name = obj
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("Gesture")
            .to_string();
        let enabled = obj.get("enabled").and_then(Value::as_bool).unwrap_or(true);
        let mut samples = Vec::new();
        if let Some(raw_samples) = obj.get("samples").and_then(Value::as_array) {
            for s in raw_samples {
                let pts = parse_points_array(s);
                if pts.len() >= 2 {
                    samples.push(pts);
                }
            }
        }
        if samples.is_empty() {
            if let Some(pts_val) = obj.get("points") {
                let pts = parse_points_array(pts_val);
                if pts.len() >= 2 {
                    samples.push(pts);
                }
            }
        }
        out.push(GestureTemplate {
            id,
            name,
            enabled,
            samples,
        });
    }
    out
}

#[derive(Debug, Clone, Copy)]
struct SlotState {
    tid: i32,
    x: f64,
    y: f64,
}

impl Default for SlotState {
    fn default() -> Self {
        Self {
            tid: -1,
            x: 0.5,
            y: 0.5,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TouchMode {
    Passthrough,
    Edge,
    Interior,
    Record,
}

pub struct TouchpadDaemon {
    emit: Box<dyn Fn(DaemonEvent) + Send>,
    on_devices_changed: Option<Box<dyn Fn() + Send>>,
    pub config: DaemonConfig,
    virtual_keys: Vec<u16>,
    valid_key_set: HashSet<u16>,
    pub virtual_sink: Box<dyn VirtualSink>,

    touchpad: Option<EvdevDevice>,
    touchpad_path: Option<String>,
    tp_min_x: i32,
    tp_max_x: i32,
    tp_min_y: i32,
    tp_max_y: i32,
    tp_aspect_x: f64,
    use_mt: bool,
    grabbed: bool,

    keyboards: HashMap<String, EvdevDevice>,
    pub pressed_mods: HashMap<String, HashSet<u16>>,
    last_scan_time: Option<Instant>,
    last_status: Value,

    current_slot: i32,
    slots: HashMap<i32, SlotState>,
    single_x: f64,
    single_y: f64,
    single_down: bool,
    physical_button_down: bool,

    touch_active: bool,
    touch_mode: Option<TouchMode>,
    touch_zone: Option<String>,
    touch_slot: i32,
    down_x: f64,
    down_y: f64,
    prev_x: f64,
    prev_y: f64,
    down_time: Instant,
    is_swiping: bool,
    swipe_accum: f64,
    stroke_points: Vec<(f64, f64)>,
    stroke_length: f64,
    last_preview_emit: Option<Instant>,

    last_tap: HashMap<(String, i32), Instant>,
    monitor_enabled: bool,
    recording: bool,
    record_deadline: Instant,
    record_points: Vec<(f64, f64)>,
    pending_combos: Vec<(Vec<u16>, Instant)>,
}

pub type WatchFdList = (Option<(RawFd, String)>, Vec<(RawFd, String)>);

impl TouchpadDaemon {
    pub fn new(emit: Box<dyn Fn(DaemonEvent) + Send>) -> Self {
        let sink = Box::new(UinputSink::new());
        Self::with_sink(emit, sink)
    }

    pub fn with_sink(
        emit: Box<dyn Fn(DaemonEvent) + Send>,
        virtual_sink: Box<dyn VirtualSink>,
    ) -> Self {
        let virtual_keys = build_virtual_keys();
        let valid_key_set: HashSet<u16> = virtual_keys.iter().copied().collect();
        let now = Instant::now();
        let last_status = json!({
            "type": "status",
            "apiVersion": API_VERSION,
            "ok": false,
            "error": "starting",
            "message": "Initializing touchpad daemon...",
            "touchpadName": "",
            "touchpadPath": "",
            "width": 0,
            "height": 0,
            "aspectRatio": 1.5,
            "keyboardCount": 0,
            "supportedKeyCount": virtual_keys.len(),
            "virtualInputOk": virtual_sink.is_available(),
            "virtualInputError": virtual_sink.error().unwrap_or(""),
        });

        Self {
            emit,
            on_devices_changed: None,
            config: DaemonConfig::default(),
            virtual_keys,
            valid_key_set,
            virtual_sink,
            touchpad: None,
            touchpad_path: None,
            tp_min_x: 0,
            tp_max_x: 1,
            tp_min_y: 0,
            tp_max_y: 1,
            tp_aspect_x: 1.5,
            use_mt: true,
            grabbed: false,
            keyboards: HashMap::new(),
            pressed_mods: HashMap::new(),
            last_scan_time: None,
            last_status,
            current_slot: 0,
            slots: HashMap::new(),
            single_x: 0.5,
            single_y: 0.5,
            single_down: false,
            physical_button_down: false,
            touch_active: false,
            touch_mode: None,
            touch_zone: None,
            touch_slot: 0,
            down_x: 0.0,
            down_y: 0.0,
            prev_x: 0.0,
            prev_y: 0.0,
            down_time: now,
            is_swiping: false,
            swipe_accum: 0.0,
            stroke_points: Vec::new(),
            stroke_length: 0.0,
            last_preview_emit: None,
            last_tap: HashMap::new(),
            monitor_enabled: false,
            recording: false,
            record_deadline: now,
            record_points: Vec::new(),
            pending_combos: Vec::new(),
        }
    }

    pub fn set_devices_changed_callback(&mut self, cb: Box<dyn Fn() + Send>) {
        self.on_devices_changed = Some(cb);
    }

    pub fn watch_fds(&self) -> WatchFdList {
        let tp = self.touchpad.as_ref().map(|d| (d.raw_fd(), d.path.clone()));
        let kbs = self
            .keyboards
            .iter()
            .map(|(p, d)| (d.raw_fd(), p.clone()))
            .collect();
        (tp, kbs)
    }

    pub fn get_status(&self) -> Value {
        self.last_status.clone()
    }

    pub fn modifier_codes(&self) -> HashSet<u16> {
        let set: HashSet<u16> = self
            .config
            .modifier_keycodes
            .iter()
            .copied()
            .filter(|&c| c > 0 && c < KEY_MAX)
            .collect();
        if set.is_empty() {
            HashSet::from([KEY_LEFTCTRL])
        } else {
            set
        }
    }

    pub fn held_modifier_codes(&self) -> HashSet<u16> {
        let target = self.modifier_codes();
        let mut held = HashSet::new();
        for codes in self.pressed_mods.values() {
            for &c in codes {
                if target.contains(&c) {
                    held.insert(c);
                }
            }
        }
        held
    }

    pub fn is_modifier_held(&self) -> bool {
        !self.held_modifier_codes().is_empty()
    }

    fn set_grab(&mut self, want: bool) {
        let Some(dev) = self.touchpad.as_ref() else {
            self.grabbed = false;
            return;
        };
        if want == self.grabbed {
            return;
        }
        match dev.set_grab(want) {
            Ok(()) => self.grabbed = want,
            Err(err) => {
                if want || err.raw_os_error() == Some(libc::EINVAL) {
                    self.grabbed = false;
                }
            }
        }
    }

    fn close_touchpad(&mut self) {
        if self.touchpad.is_some() {
            self.set_grab(false);
            self.touchpad = None;
            self.touchpad_path = None;
        }
        self.slots.clear();
        self.touch_active = false;
    }

    fn close_keyboard(&mut self, path: &str) {
        self.keyboards.remove(path);
        self.pressed_mods.remove(path);
        if !self.is_modifier_held() {
            self.flush_pending_combos();
        }
    }

    fn is_touchpad_device(&self, dev: &EvdevDevice) -> bool {
        if dev.name == VIRTUAL_DEVICE_NAME {
            return false;
        }
        let keys = dev.key_bits();
        if !keys.contains(&BTN_TOOL_FINGER) {
            return false;
        }
        let has_mt =
            dev.abs_info(ABS_MT_POSITION_X).is_some() && dev.abs_info(ABS_MT_POSITION_Y).is_some();
        let has_st = dev.abs_info(ABS_X).is_some() && dev.abs_info(ABS_Y).is_some();
        has_mt || has_st
    }

    fn is_keyboard_device(&self, dev: &EvdevDevice) -> bool {
        if dev.name == VIRTUAL_DEVICE_NAME {
            return false;
        }
        let keys = dev.key_bits();
        if keys.is_empty() {
            return false;
        }
        let mods = self.modifier_codes();
        keys.iter()
            .any(|c| mods.contains(c) || *c == KEY_LEFTCTRL || *c == KEY_A || *c == KEY_ENTER)
    }

    pub fn scan_devices(&mut self, force: bool) -> bool {
        let now = Instant::now();
        if !force {
            if let Some(last) = self.last_scan_time {
                if now.duration_since(last) < Duration::from_secs(3) {
                    return false;
                }
            }
        }
        self.last_scan_time = Some(now);

        let paths = match list_event_devices() {
            Ok(p) => p,
            Err(err) => {
                self.emit_status(false, "list_failed", &err.to_string());
                return false;
            }
        };

        if paths.is_empty() {
            self.emit_status(
                false,
                "permission_denied",
                "No readable /dev/input/event* devices. Add your user to the \"input\" group (sudo usermod -aG input $USER) and re-login.",
            );
            return false;
        }

        let preferred = self.config.touchpad_path.trim().to_string();
        let path_set: HashSet<&str> = paths.iter().map(String::as_str).collect();
        let mut tp_changed = false;
        let mut kb_changed = false;

        if let Some(tp_path) = self.touchpad_path.clone() {
            if !path_set.contains(tp_path.as_str())
                || (!preferred.is_empty() && tp_path != preferred)
            {
                self.close_touchpad();
                tp_changed = true;
            }
        }

        let stale_kbs: Vec<String> = self
            .keyboards
            .keys()
            .filter(|k| !path_set.contains(k.as_str()))
            .cloned()
            .collect();
        for kpath in stale_kbs {
            self.close_keyboard(&kpath);
            kb_changed = true;
        }

        for path in &paths {
            if self.touchpad_path.as_deref() == Some(path.as_str())
                || self.keyboards.contains_key(path)
            {
                continue;
            }
            let Ok(dev) = EvdevDevice::open(path) else {
                continue;
            };
            if dev.name == VIRTUAL_DEVICE_NAME {
                continue;
            }
            let want_tp = self.touchpad.is_none() && (preferred.is_empty() || path == &preferred);
            if want_tp && self.is_touchpad_device(&dev) {
                self.setup_touchpad(dev, path.clone());
                tp_changed = true;
                continue;
            }
            if !self.keyboards.contains_key(path) && self.is_keyboard_device(&dev) {
                // Never seed from EVIOCGKEY: grabbed keyboards (e.g. keyd) report
                // held bits without delivering release events.
                self.keyboards.insert(path.clone(), dev);
                self.pressed_mods.insert(path.clone(), HashSet::new());
                kb_changed = true;
            }
        }

        if tp_changed || force {
            if let Some(tp) = self.touchpad.as_ref() {
                let msg = format!("Connected: {}", tp.name);
                self.emit_status(true, "", &msg);
            } else {
                self.emit_status(
                    false,
                    "no_touchpad",
                    "No multitouch touchpad found in readable /dev/input/event* devices.",
                );
            }
        }

        if (tp_changed || kb_changed) && self.on_devices_changed.is_some() {
            if let Some(cb) = self.on_devices_changed.as_ref() {
                cb();
            }
        }
        tp_changed || kb_changed
    }

    fn setup_touchpad(&mut self, dev: EvdevDevice, path: String) {
        let (use_mt, ix, iy) = match (
            dev.abs_info(ABS_MT_POSITION_X),
            dev.abs_info(ABS_MT_POSITION_Y),
        ) {
            (Some(x), Some(y)) => (true, x, y),
            _ => (
                false,
                dev.abs_info(ABS_X).unwrap_or_default(),
                dev.abs_info(ABS_Y).unwrap_or_default(),
            ),
        };
        self.use_mt = use_mt;
        self.tp_min_x = ix.minimum;
        self.tp_max_x = (ix.minimum + 1).max(ix.maximum);
        self.tp_min_y = iy.minimum;
        self.tp_max_y = (iy.minimum + 1).max(iy.maximum);
        let span_x = (self.tp_max_x - self.tp_min_x) as f64;
        let span_y = (self.tp_max_y - self.tp_min_y) as f64;
        let res_x = if ix.resolution > 0 {
            ix.resolution as f64
        } else {
            1.0
        };
        let res_y = if iy.resolution > 0 {
            iy.resolution as f64
        } else {
            1.0
        };
        self.tp_aspect_x = ((span_x / res_x) / (span_y / res_y).max(1e-3)).clamp(0.5, 3.5);
        self.touchpad = Some(dev);
        self.touchpad_path = Some(path);
        self.slots.clear();
    }

    fn emit_status(&mut self, ok: bool, error: &str, message: &str) {
        let tp_name = self
            .touchpad
            .as_ref()
            .map(|d| d.name.as_str())
            .unwrap_or("");
        let tp_path = self.touchpad_path.as_deref().unwrap_or("");
        let width = if self.touchpad.is_some() {
            self.tp_max_x - self.tp_min_x
        } else {
            0
        };
        let height = if self.touchpad.is_some() {
            self.tp_max_y - self.tp_min_y
        } else {
            0
        };
        self.last_status = json!({
            "type": "status",
            "apiVersion": API_VERSION,
            "ok": ok,
            "error": error,
            "message": message,
            "touchpadName": tp_name,
            "touchpadPath": tp_path,
            "width": width,
            "height": height,
            "aspectRatio": (self.tp_aspect_x * 1000.0).round() / 1000.0,
            "keyboardCount": self.keyboards.len(),
            "supportedKeyCount": self.virtual_keys.len(),
            "virtualInputOk": self.virtual_sink.is_available(),
            "virtualInputError": self.virtual_sink.error().unwrap_or(""),
        });
        (self.emit)(DaemonEvent::Status(self.last_status.clone()));
    }

    fn norm_x(&self, raw: i32) -> f64 {
        ((raw - self.tp_min_x) as f64 / (self.tp_max_x - self.tp_min_x) as f64).clamp(0.0, 1.0)
    }

    fn norm_y(&self, raw: i32) -> f64 {
        ((raw - self.tp_min_y) as f64 / (self.tp_max_y - self.tp_min_y) as f64).clamp(0.0, 1.0)
    }

    pub fn classify_zone(&self, x: f64, y: f64) -> (Option<&'static str>, i32) {
        let mut candidates: Vec<(f64, &'static str, i32)> = Vec::new();

        if self.config.left_edge.enabled {
            let sz = self.config.left_edge.size.clamp(0.04, 0.35);
            if x <= sz {
                candidates.push((x / sz, "left", 0));
            }
        }
        if self.config.right_edge.enabled {
            let sz = self.config.right_edge.size.clamp(0.04, 0.35);
            if x >= 1.0 - sz {
                candidates.push(((1.0 - x) / sz, "right", 0));
            }
        }
        if self.config.bottom_edge.enabled {
            let sz = self.config.bottom_edge.size.clamp(0.04, 0.35);
            if y >= 1.0 - sz {
                candidates.push(((1.0 - y) / sz, "bottom", 0));
            }
        }
        if self.config.top_edge.enabled {
            let sz = self.config.top_edge.size.clamp(0.04, 0.35);
            if y <= sz {
                let divisions = self.config.top_edge.divisions.clamp(1, 5);
                let slot_idx = ((x * divisions as f64).floor() as i32).clamp(0, divisions - 1);
                candidates.push((y / sz, "top", slot_idx));
            }
        }

        if candidates.is_empty() {
            return (None, 0);
        }
        candidates.sort_by(|a, b| a.0.total_cmp(&b.0));
        (Some(candidates[0].1), candidates[0].2)
    }

    fn active_fingers(&self) -> Vec<(f64, f64)> {
        if self.use_mt {
            self.slots
                .values()
                .filter(|s| s.tid >= 0)
                .map(|s| (s.x, s.y))
                .collect()
        } else if self.single_down {
            vec![(self.single_x, self.single_y)]
        } else {
            Vec::new()
        }
    }

    pub fn handle_device_readable(&mut self, kind: &str, path: &str) -> bool {
        let events = if kind == "tp" {
            let Some(dev) = self.touchpad.as_mut() else {
                return false;
            };
            dev.read_events()
        } else {
            let Some(dev) = self.keyboards.get_mut(path) else {
                return false;
            };
            dev.read_events()
        };

        match events {
            Ok(evs) => {
                for ev in evs {
                    if kind == "tp" {
                        self.handle_touchpad_event(&ev);
                    } else {
                        self.handle_keyboard_event(path, ev.kind, ev.code, ev.value);
                    }
                }
                true
            }
            Err(err) => {
                if err.raw_os_error() == Some(libc::EAGAIN) {
                    return true;
                }
                if kind == "tp" {
                    self.close_touchpad();
                    self.emit_status(
                        false,
                        "disconnected",
                        "Touchpad disconnected; waiting to reconnect...",
                    );
                } else {
                    self.close_keyboard(path);
                }
                if let Some(cb) = self.on_devices_changed.as_ref() {
                    cb();
                }
                false
            }
        }
    }

    pub fn handle_keyboard_event(&mut self, path: &str, kind: u16, code: u16, value: i32) {
        if kind != EV_KEY || !self.modifier_codes().contains(&code) {
            return;
        }
        let held = self.pressed_mods.entry(path.to_string()).or_default();
        if value == 1 || value == 2 {
            held.insert(code);
        } else if value == 0 {
            held.remove(&code);
            if !self.is_modifier_held() {
                if matches!(self.touch_mode, Some(TouchMode::Edge | TouchMode::Interior)) {
                    self.set_grab(false);
                    self.touch_mode = Some(TouchMode::Passthrough);
                }
                self.flush_pending_combos();
            }
        }
    }

    fn flush_pending_combos(&mut self) {
        if self.pending_combos.is_empty() {
            return;
        }
        let now = Instant::now();
        let pending = std::mem::take(&mut self.pending_combos);
        for (codes, deadline) in pending {
            if now <= deadline {
                if let Err(err) = self.send_combo_now(&codes) {
                    (self.emit)(DaemonEvent::Error {
                        message: format!("key_combo failed: {err}"),
                    });
                }
            }
        }
    }

    /// Press and release a combo without ever leaving virtual modifiers stuck.
    fn send_combo_now(&mut self, codes: &[u16]) -> Result<(), String> {
        if !self.virtual_sink.is_available() || codes.is_empty() {
            return Err(self
                .virtual_sink
                .error()
                .unwrap_or("Virtual input unavailable")
                .to_string());
        }
        let mut pressed = Vec::with_capacity(codes.len());
        let mut result = Ok(());
        for &code in codes {
            if let Err(e) = self
                .virtual_sink
                .write_ev(EV_KEY, code, 1)
                .and_then(|()| self.virtual_sink.syn())
            {
                result = Err(e);
                break;
            }
            pressed.push(code);
            thread::sleep(Duration::from_millis(6));
        }
        if result.is_ok() {
            thread::sleep(Duration::from_millis(15));
        }
        for &code in pressed.iter().rev() {
            let _ = self
                .virtual_sink
                .write_ev(EV_KEY, code, 0)
                .and_then(|()| self.virtual_sink.syn());
            thread::sleep(Duration::from_millis(6));
        }
        result
    }

    fn click_button(&mut self, btn: u16) -> Result<(), String> {
        self.virtual_sink.write_ev(EV_KEY, btn, 1)?;
        self.virtual_sink.syn()?;
        thread::sleep(Duration::from_millis(15));
        self.virtual_sink.write_ev(EV_KEY, btn, 0)?;
        self.virtual_sink.syn()
    }

    fn handle_touchpad_event(&mut self, ev: &InputEvent) {
        match ev.kind {
            EV_KEY => {
                if ev.code == BTN_LEFT || ev.code == BTN_RIGHT || ev.code == BTN_MIDDLE {
                    self.physical_button_down = ev.value != 0;
                    if self.physical_button_down && self.touch_mode == Some(TouchMode::Interior) {
                        self.set_grab(false);
                        self.touch_mode = Some(TouchMode::Passthrough);
                    }
                } else if !self.use_mt && ev.code == BTN_TOUCH {
                    self.single_down = ev.value != 0;
                }
            }
            EV_ABS => {
                if self.use_mt {
                    match ev.code {
                        ABS_MT_SLOT => {
                            self.current_slot = ev.value;
                            self.slots.entry(self.current_slot).or_default();
                        }
                        ABS_MT_TRACKING_ID => {
                            self.slots.entry(self.current_slot).or_default().tid = ev.value;
                        }
                        ABS_MT_POSITION_X => {
                            let nx = self.norm_x(ev.value);
                            self.slots.entry(self.current_slot).or_default().x = nx;
                        }
                        ABS_MT_POSITION_Y => {
                            let ny = self.norm_y(ev.value);
                            self.slots.entry(self.current_slot).or_default().y = ny;
                        }
                        _ => {}
                    }
                } else if ev.code == ABS_X {
                    self.single_x = self.norm_x(ev.value);
                } else if ev.code == ABS_Y {
                    self.single_y = self.norm_y(ev.value);
                }
            }
            EV_SYN if ev.code == SYN_REPORT => self.process_frame(),
            _ => {}
        }
    }

    fn process_frame(&mut self) {
        let now = Instant::now();
        let fingers = self.active_fingers();
        let count = fingers.len();

        if self.recording && now > self.record_deadline {
            self.recording = false;
            self.set_grab(false);
            (self.emit)(DaemonEvent::RecordingCancelled {
                reason: "timeout".to_string(),
            });
        }

        if self.monitor_enabled {
            if count > 0 {
                let (fx, fy) = fingers[0];
                let (zone, slot_idx) = self.classify_zone(fx, fy);
                (self.emit)(DaemonEvent::TouchPosition(json!({
                    "type": "touch_pos",
                    "active": true,
                    "x": round4(fx),
                    "y": round4(fy),
                    "zone": zone.unwrap_or("interior"),
                    "slot": slot_idx,
                    "fingers": count,
                    "modifier": self.is_modifier_held(),
                })));
            } else if self.touch_active {
                (self.emit)(DaemonEvent::TouchPosition(json!({
                    "type": "touch_pos",
                    "active": false,
                    "x": round4(self.prev_x),
                    "y": round4(self.prev_y),
                    "zone": self.touch_zone.as_deref().unwrap_or("interior"),
                    "slot": self.touch_slot,
                    "fingers": 0,
                    "modifier": self.is_modifier_held(),
                })));
            }
        }

        if count >= 2 {
            if matches!(
                self.touch_mode,
                Some(TouchMode::Edge | TouchMode::Interior | TouchMode::Record)
            ) {
                self.set_grab(false);
                if self.touch_mode == Some(TouchMode::Edge) {
                    (self.emit)(DaemonEvent::EdgeActive {
                        active: false,
                        zone: self.touch_zone.clone().unwrap_or_default(),
                        slot: self.touch_slot,
                    });
                }
                self.touch_mode = Some(TouchMode::Passthrough);
            }
            return;
        }

        if count == 1 {
            let (fx, fy) = fingers[0];
            if !self.touch_active {
                self.on_finger_down(fx, fy, now);
            } else {
                self.on_finger_move(fx, fy, now);
            }
        } else if self.touch_active {
            self.on_finger_up(now);
        }
    }

    fn on_finger_down(&mut self, x: f64, y: f64, now: Instant) {
        self.touch_active = true;
        self.down_x = x;
        self.down_y = y;
        self.prev_x = x;
        self.prev_y = y;
        self.down_time = now;
        self.is_swiping = false;
        self.swipe_accum = 0.0;
        self.stroke_points = vec![(x, y)];
        self.stroke_length = 0.0;
        let (zone, slot) = self.classify_zone(x, y);
        self.touch_zone = zone.map(str::to_string);
        self.touch_slot = slot;

        if self.recording {
            self.touch_mode = Some(TouchMode::Record);
            self.record_points = vec![(x, y)];
            self.set_grab(true);
            (self.emit)(DaemonEvent::RecordingPreview(vec![[round4(x), round4(y)]]));
            return;
        }

        if !self.config.enabled || !self.is_modifier_held() {
            self.touch_mode = Some(TouchMode::Passthrough);
            return;
        }

        if self.touch_zone.is_some() {
            self.touch_mode = Some(TouchMode::Edge);
            if self.config.grab_on_edge {
                self.set_grab(true);
            }
            (self.emit)(DaemonEvent::EdgeActive {
                active: true,
                zone: self.touch_zone.clone().unwrap_or_default(),
                slot: self.touch_slot,
            });
        } else if self.config.gestures_enabled && !self.physical_button_down {
            self.touch_mode = Some(TouchMode::Interior);
            if self.config.gesture_grab_interior {
                self.set_grab(true);
            }
        } else {
            self.touch_mode = Some(TouchMode::Passthrough);
        }
    }

    fn on_finger_move(&mut self, x: f64, y: f64, now: Instant) {
        let dx = x - self.prev_x;
        let dy = y - self.prev_y;
        self.prev_x = x;
        self.prev_y = y;

        let step_dist = dx.hypot(dy);
        if step_dist > 0.002 {
            self.stroke_points.push((x, y));
            self.stroke_length += step_dist;
        }

        if self.touch_mode == Some(TouchMode::Record) {
            if step_dist > 0.002 {
                self.record_points.push((x, y));
            }
            let due = self
                .last_preview_emit
                .is_none_or(|t| now.duration_since(t) >= Duration::from_millis(33));
            if due && self.record_points.len() >= 2 {
                self.last_preview_emit = Some(now);
                let start = self.record_points.len().saturating_sub(120);
                let preview = self.record_points[start..]
                    .iter()
                    .map(|&(px, py)| [round4(px), round4(py)])
                    .collect();
                (self.emit)(DaemonEvent::RecordingPreview(preview));
            }
            return;
        }

        if self.touch_mode == Some(TouchMode::Edge) {
            if !self.is_modifier_held() {
                self.set_grab(false);
                self.touch_mode = Some(TouchMode::Passthrough);
                return;
            }
            let travel = (x - self.down_x).hypot(y - self.down_y);
            let swipe_step = self.config.swipe_step.max(0.012);
            if travel > self.config.tap_max_move {
                self.is_swiping = true;
            }
            match self.touch_zone.as_deref() {
                Some("left") | Some("right") => {
                    let invert = if self.touch_zone.as_deref() == Some("left") {
                        self.config.left_edge.invert_swipe
                    } else {
                        self.config.right_edge.invert_swipe
                    };
                    self.swipe_accum += if invert { dy } else { -dy };
                    let steps = (self.swipe_accum / swipe_step).trunc() as i32;
                    if steps != 0 {
                        self.is_swiping = true;
                        self.swipe_accum -= steps as f64 * swipe_step;
                        (self.emit)(DaemonEvent::EdgeSwipe {
                            zone: self.touch_zone.clone().unwrap_or_default(),
                            direction: if steps > 0 { "up" } else { "down" }.to_string(),
                            steps: steps.abs(),
                        });
                    }
                }
                Some("bottom") => {
                    self.swipe_accum += if self.config.bottom_edge.invert_swipe {
                        -dx
                    } else {
                        dx
                    };
                    let steps = (self.swipe_accum / swipe_step).trunc() as i32;
                    if steps != 0 {
                        self.is_swiping = true;
                        self.swipe_accum -= steps as f64 * swipe_step;
                        (self.emit)(DaemonEvent::EdgeSwipe {
                            zone: "bottom".to_string(),
                            direction: if steps > 0 { "right" } else { "left" }.to_string(),
                            steps: steps.abs(),
                        });
                    }
                }
                _ => {}
            }
        }
    }

    fn on_finger_up(&mut self, now: Instant) {
        let mode = self.touch_mode;
        let zone = self.touch_zone.clone().unwrap_or_default();
        let slot = self.touch_slot;
        let was_grabbed = self.grabbed;
        let duration_ms = now.duration_since(self.down_time).as_secs_f64() * 1000.0;
        let travel = (self.prev_x - self.down_x).hypot(self.prev_y - self.down_y);

        self.set_grab(false);
        self.touch_active = false;
        self.touch_mode = None;

        if mode == Some(TouchMode::Edge) {
            (self.emit)(DaemonEvent::EdgeActive {
                active: false,
                zone: zone.clone(),
                slot,
            });
        }

        if mode == Some(TouchMode::Record) {
            self.recording = false;
            if self.record_points.len() >= 4 && self.stroke_length >= 0.06 {
                let compact = gesture_math::normalize_for_storage(
                    &self.record_points,
                    gesture_math::NUM_POINTS,
                );
                (self.emit)(DaemonEvent::RecordingFinished(compact));
            } else {
                (self.emit)(DaemonEvent::RecordingCancelled {
                    reason: "too_short".to_string(),
                });
            }
            self.record_points.clear();
            return;
        }

        let is_tap = !self.is_swiping
            && duration_ms <= self.config.tap_max_ms
            && travel <= self.config.tap_max_move;

        if mode == Some(TouchMode::Edge) && is_tap {
            if zone == "top" && self.config.top_edge.trigger_mode == "single_tap" {
                (self.emit)(DaemonEvent::EdgeTap { zone, slot });
                return;
            }
            let key = (zone.clone(), slot);
            let is_double = self.last_tap.get(&key).is_some_and(|prev| {
                now.duration_since(*prev).as_secs_f64() * 1000.0 <= self.config.double_tap_ms
            });
            if is_double {
                self.last_tap.remove(&key);
                (self.emit)(DaemonEvent::EdgeDoubleTap { zone, slot });
            } else {
                self.last_tap.insert(key, now);
            }
            return;
        }

        if mode == Some(TouchMode::Interior) {
            if self.stroke_length < self.config.gesture_min_length {
                if was_grabbed && is_tap && self.virtual_sink.is_available() {
                    let _ = self.click_button(BTN_LEFT);
                }
                return;
            }
            let (matched, score) = gesture_math::match_gesture(
                &self.stroke_points,
                &self.config.gestures,
                self.config.gesture_match_threshold,
                self.tp_aspect_x,
            );
            if let Some(g) = matched {
                (self.emit)(DaemonEvent::GestureMatched {
                    id: g.id.clone(),
                    name: g.name.clone(),
                    score,
                });
            } else {
                (self.emit)(DaemonEvent::GestureUnmatched { score });
            }
        }
    }

    // Public D-Bus command handlers
    pub fn configure(&mut self, cfg: &Value) {
        let Some(obj) = cfg.as_object() else {
            return;
        };
        let old_path = self.config.touchpad_path.clone();
        let old_mods = self.modifier_codes();

        if let Some(v) = obj.get("enabled").and_then(Value::as_bool) {
            self.config.enabled = v;
        }
        if let Some(arr) = obj.get("modifierKeycodes").and_then(Value::as_array) {
            let codes: Vec<u16> = arr
                .iter()
                .filter_map(Value::as_u64)
                .filter_map(|v| u16::try_from(v).ok())
                .filter(|&c| c > 0 && c < KEY_MAX)
                .collect();
            if !codes.is_empty() {
                self.config.modifier_keycodes = codes;
            }
        }
        if let Some(v) = obj.get("touchpadPath").and_then(Value::as_str) {
            self.config.touchpad_path = v.to_string();
        }
        if let Some(v) = obj.get("tapMaxMs").and_then(Value::as_f64) {
            self.config.tap_max_ms = v;
        }
        if let Some(v) = obj.get("doubleTapMs").and_then(Value::as_f64) {
            self.config.double_tap_ms = v;
        }
        if let Some(v) = obj.get("tapMaxMove").and_then(Value::as_f64) {
            self.config.tap_max_move = v;
        }
        if let Some(v) = obj.get("swipeStep").and_then(Value::as_f64) {
            self.config.swipe_step = v;
        }
        if let Some(v) = obj.get("grabOnEdge").and_then(Value::as_bool) {
            self.config.grab_on_edge = v;
        }
        if let Some(v) = obj.get("leftEdge") {
            update_edge(&mut self.config.left_edge, v);
        }
        if let Some(v) = obj.get("rightEdge") {
            update_edge(&mut self.config.right_edge, v);
        }
        if let Some(v) = obj.get("bottomEdge") {
            update_edge(&mut self.config.bottom_edge, v);
        }
        if let Some(v) = obj.get("topEdge") {
            update_edge(&mut self.config.top_edge, v);
        }
        if let Some(v) = obj.get("gesturesEnabled").and_then(Value::as_bool) {
            self.config.gestures_enabled = v;
        }
        if let Some(v) = obj.get("gestureGrabInterior").and_then(Value::as_bool) {
            self.config.gesture_grab_interior = v;
        }
        if let Some(v) = obj.get("gestureMinLength").and_then(Value::as_f64) {
            self.config.gesture_min_length = v;
        }
        if let Some(v) = obj.get("gestureMatchThreshold").and_then(Value::as_f64) {
            self.config.gesture_match_threshold = v;
        }
        if let Some(v) = obj.get("gestures") {
            self.config.gestures = parse_gestures(v);
        }

        let new_mods = self.modifier_codes();
        if !self.config.enabled {
            self.set_grab(false);
        }
        if new_mods != old_mods {
            self.set_grab(false);
            if matches!(self.touch_mode, Some(TouchMode::Edge | TouchMode::Interior)) {
                self.touch_mode = Some(TouchMode::Passthrough);
            }
            self.pending_combos.clear();
            for codes in self.pressed_mods.values_mut() {
                codes.clear();
            }
        }
        if self.config.touchpad_path != old_path {
            self.scan_devices(true);
        }
    }

    pub fn set_monitor(&mut self, enabled: bool) {
        self.monitor_enabled = enabled;
    }

    pub fn start_recording(&mut self, timeout_sec: u32) {
        let secs = if timeout_sec == 0 { 15 } else { timeout_sec };
        self.recording = true;
        self.record_points.clear();
        self.record_deadline = Instant::now() + Duration::from_secs(secs as u64);
    }

    pub fn cancel_recording(&mut self) {
        if self.recording {
            self.recording = false;
            self.set_grab(false);
            self.record_points.clear();
            (self.emit)(DaemonEvent::RecordingCancelled {
                reason: "user".to_string(),
            });
        }
    }

    pub fn normalize_stroke(&self, request_id: &str, raw_pts: &[[f64; 2]]) {
        let compact = if raw_pts.len() >= 2 {
            let tuples: Vec<(f64, f64)> = raw_pts.iter().map(|p| (p[0], p[1])).collect();
            gesture_math::normalize_for_storage(&tuples, gesture_math::NUM_POINTS)
        } else {
            Vec::new()
        };
        (self.emit)(DaemonEvent::StrokeNormalized {
            request_id: request_id.to_string(),
            points: compact,
        });
    }

    pub fn send_key_combo(&mut self, combo: &str, release_modifier: bool, keycodes: &[i32]) {
        let codes = resolve_combo_codes(combo, keycodes, &self.valid_key_set);
        if codes.is_empty() {
            return;
        }
        let target_set: HashSet<u16> = codes.iter().copied().collect();
        let held = if release_modifier {
            self.held_modifier_codes()
        } else {
            HashSet::new()
        };
        let conflict = release_modifier && held.iter().any(|c| !target_set.contains(c));
        if conflict {
            let deadline = Instant::now() + Duration::from_secs(4);
            self.pending_combos.push((codes, deadline));
            if self.pending_combos.len() > 10 {
                let start = self.pending_combos.len() - 10;
                self.pending_combos = self.pending_combos.split_off(start);
            }
        } else if let Err(err) = self.send_combo_now(&codes) {
            (self.emit)(DaemonEvent::Error {
                message: format!("key_combo failed: {err}"),
            });
        }
    }

    pub fn send_mouse_action(&mut self, action: &str, amount: i32) {
        if !self.virtual_sink.is_available() {
            (self.emit)(DaemonEvent::Error {
                message: format!(
                    "mouse_action failed: {}",
                    self.virtual_sink
                        .error()
                        .unwrap_or("Virtual input unavailable")
                ),
            });
            return;
        }

        let res = if action == "double_click" {
            self.click_button(BTN_LEFT).and_then(|()| {
                thread::sleep(Duration::from_millis(60));
                self.click_button(BTN_LEFT)
            })
        } else if let Some(btn) = mouse_button_for(action) {
            self.click_button(btn)
        } else if let Some((axis, sign)) = scroll_axis_for(action) {
            self.virtual_sink
                .write_ev(EV_REL, axis, sign * amount.max(1))
                .and_then(|()| self.virtual_sink.syn())
        } else {
            Err(format!("Unknown mouse action: {action}"))
        };

        if let Err(err) = res {
            (self.emit)(DaemonEvent::Error {
                message: format!("mouse_action failed: {err}"),
            });
        }
    }

    pub fn cleanup(&mut self) {
        self.set_grab(false);
        self.close_touchpad();
        let kb_paths: Vec<String> = self.keyboards.keys().cloned().collect();
        for p in kb_paths {
            self.close_keyboard(&p);
        }
        self.virtual_sink.close();
    }
}

impl Drop for TouchpadDaemon {
    fn drop(&mut self) {
        self.cleanup();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::PI;
    use std::sync::{Arc, Mutex};

    #[derive(Default)]
    struct FakeState {
        events: Vec<(u16, u16, i32)>,
        key_state: HashMap<u16, i32>,
    }

    struct FakeSink {
        state: Arc<Mutex<FakeState>>,
    }

    impl VirtualSink for FakeSink {
        fn is_available(&self) -> bool {
            true
        }
        fn error(&self) -> Option<&str> {
            None
        }
        fn write_ev(&mut self, kind: u16, code: u16, value: i32) -> Result<(), String> {
            let mut st = self.state.lock().unwrap();
            st.events.push((kind, code, value));
            if kind == EV_KEY {
                st.key_state.insert(code, value);
            }
            Ok(())
        }
        fn syn(&mut self) -> Result<(), String> {
            Ok(())
        }
        fn close(&mut self) {}
    }

    type EventLog = Arc<Mutex<Vec<DaemonEvent>>>;

    fn make_daemon() -> (TouchpadDaemon, Arc<Mutex<FakeState>>, EventLog) {
        let fake_state = Arc::new(Mutex::new(FakeState::default()));
        let emitted = Arc::new(Mutex::new(Vec::new()));
        let emit_ref = Arc::clone(&emitted);
        let sink = FakeSink {
            state: Arc::clone(&fake_state),
        };
        let daemon = TouchpadDaemon::with_sink(
            Box::new(move |ev| emit_ref.lock().unwrap().push(ev)),
            Box::new(sink),
        );
        (daemon, fake_state, emitted)
    }

    fn line(x0: f64, y0: f64, x1: f64, y1: f64, count: usize) -> Vec<(f64, f64)> {
        (0..count)
            .map(|i| {
                let t = i as f64 / (count - 1) as f64;
                (x0 + (x1 - x0) * t, y0 + (y1 - y0) * t)
            })
            .collect()
    }

    fn circle(clockwise: bool, count: usize, noise: f64) -> Vec<(f64, f64)> {
        let sign = if clockwise { 1.0 } else { -1.0 };
        (0..count)
            .map(|i| {
                let r = 0.35 + if i % 2 == 1 { noise } else { -noise };
                let theta = -PI / 2.0 + sign * 2.0 * PI * (i as f64 / (count - 1) as f64);
                (0.5 + r * theta.cos(), 0.5 + r * theta.sin())
            })
            .collect()
    }

    #[test]
    fn orientation_and_winding() {
        let templates = vec![
            GestureTemplate {
                id: "right".into(),
                name: "Right".into(),
                enabled: true,
                samples: vec![gesture_math::normalize_for_storage(
                    &line(0.1, 0.5, 0.9, 0.5, 25),
                    64,
                )],
            },
            GestureTemplate {
                id: "left".into(),
                name: "Left".into(),
                enabled: true,
                samples: vec![gesture_math::normalize_for_storage(
                    &line(0.9, 0.5, 0.1, 0.5, 25),
                    64,
                )],
            },
            GestureTemplate {
                id: "cw".into(),
                name: "CW".into(),
                enabled: true,
                samples: vec![gesture_math::normalize_for_storage(
                    &circle(true, 48, 0.0),
                    64,
                )],
            },
            GestureTemplate {
                id: "ccw".into(),
                name: "CCW".into(),
                enabled: true,
                samples: vec![gesture_math::normalize_for_storage(
                    &circle(false, 48, 0.0),
                    64,
                )],
            },
        ];

        for (expected, stroke) in [
            ("right", line(0.25, 0.5, 0.72, 0.54, 25)),
            ("left", line(0.75, 0.52, 0.22, 0.49, 25)),
            ("cw", circle(true, 48, 0.015)),
            ("ccw", circle(false, 48, 0.015)),
        ] {
            let (matched, score) = gesture_math::match_gesture(&stroke, &templates, 0.74, 1.55);
            let m = matched.unwrap_or_else(|| panic!("{expected} did not match ({score})"));
            assert_eq!(m.id, expected);
        }
    }

    #[test]
    fn api_version_in_status() {
        let (daemon, _, _) = make_daemon();
        assert_eq!(daemon.get_status()["apiVersion"], API_VERSION);
    }

    #[test]
    fn derived_virtual_keys() {
        let keys = build_virtual_keys();
        assert!(keys.len() > 380);
        for code in [KEY_LEFTCTRL, KEY_LEFTMETA, KEY_SYSRQ, BTN_LEFT] {
            assert!(keys.contains(&code));
        }
        assert!(!keys.contains(&BTN_TOUCH));
        assert!(!keys.contains(&BTN_TOOL_FINGER));
    }

    #[test]
    fn combo_resolution() {
        let valid: HashSet<u16> = build_virtual_keys().into_iter().collect();
        let key_p = lookup_kernel_key("KEY_P").unwrap();
        let key_t = lookup_kernel_key("KEY_T").unwrap();
        assert_eq!(
            resolve_combo_codes("", &[KEY_LEFTMETA as i32, key_p as i32], &valid),
            vec![KEY_LEFTMETA, key_p]
        );
        assert_eq!(
            resolve_combo_codes("<Shift>Print", &[], &valid),
            vec![KEY_LEFTSHIFT, KEY_SYSRQ]
        );
        assert_eq!(
            resolve_combo_codes("<Primary>T", &[], &valid),
            vec![KEY_LEFTCTRL, key_t]
        );
    }

    #[test]
    fn zone_classification() {
        let (mut daemon, _, _) = make_daemon();
        daemon.configure(&json!({
            "leftEdge": { "enabled": true, "size": 0.13 },
            "rightEdge": { "enabled": true, "size": 0.13 },
            "bottomEdge": { "enabled": true, "size": 0.15 },
            "topEdge": { "enabled": true, "size": 0.15, "divisions": 5 }
        }));
        assert_eq!(daemon.classify_zone(0.05, 0.5), (Some("left"), 0));
        assert_eq!(daemon.classify_zone(0.95, 0.5), (Some("right"), 0));
        assert_eq!(daemon.classify_zone(0.5, 0.95), (Some("bottom"), 0));
        assert_eq!(daemon.classify_zone(0.5, 0.5), (None, 0));
        let top_slots: Vec<(Option<&str>, i32)> = [0.1, 0.3, 0.5, 0.7, 0.9]
            .into_iter()
            .map(|x| daemon.classify_zone(x, 0.05))
            .collect();
        assert_eq!(
            top_slots,
            (0..5).map(|i| (Some("top"), i)).collect::<Vec<_>>()
        );
    }

    #[test]
    fn deferred_combo_never_sticks_modifier() {
        let (mut daemon, state, _) = make_daemon();
        let key_p = lookup_kernel_key("KEY_P").unwrap();
        daemon.configure(&json!({ "modifierKeycodes": [KEY_LEFTCTRL] }));
        daemon
            .pressed_mods
            .insert("/dev/input/event4".into(), HashSet::from([KEY_LEFTCTRL]));
        daemon.send_key_combo("", true, &[KEY_LEFTMETA as i32, key_p as i32]);
        assert!(state.lock().unwrap().events.is_empty());

        daemon.handle_keyboard_event("/dev/input/event4", EV_KEY, KEY_LEFTCTRL, 0);
        let st = state.lock().unwrap();
        assert_eq!(st.key_state.get(&KEY_LEFTMETA), Some(&0));
        assert_eq!(st.key_state.get(&key_p), Some(&0));
        assert!(!st.key_state.contains_key(&KEY_LEFTCTRL));
    }

    #[test]
    fn modifier_change_clears_pressed_mods() {
        let (mut daemon, _, _) = make_daemon();
        daemon
            .pressed_mods
            .insert("/dev/input/event4".into(), HashSet::from([KEY_LEFTCTRL]));
        daemon.configure(&json!({ "modifierKeycodes": [KEY_CAPSLOCK] }));
        assert!(!daemon.is_modifier_held());
    }

    #[test]
    fn mouse_actions_emit_no_errors() {
        let (mut daemon, _, emitted) = make_daemon();
        for act in [
            "left_click",
            "right_click",
            "middle_click",
            "back",
            "forward",
            "double_click",
            "scroll_up",
            "scroll_down",
            "scroll_left",
            "scroll_right",
        ] {
            daemon.send_mouse_action(act, 2);
        }
        assert!(emitted.lock().unwrap().is_empty());
    }

    #[test]
    fn normalize_stroke_emits_64_points() {
        let (daemon, _, emitted) = make_daemon();
        daemon.normalize_stroke("r1", &[[0.0, 0.0], [0.5, 0.0], [1.0, 0.0]]);
        let evs = emitted.lock().unwrap();
        assert_eq!(evs.len(), 1);
        match &evs[0] {
            DaemonEvent::StrokeNormalized { request_id, points } => {
                assert_eq!(request_id, "r1");
                assert_eq!(points.len(), 64);
            }
            _ => panic!("expected StrokeNormalized"),
        }
    }
}
