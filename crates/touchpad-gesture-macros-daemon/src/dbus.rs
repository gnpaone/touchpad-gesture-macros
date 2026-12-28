// SPDX-License-Identifier: GPL-3.0-or-later

//! Session D-Bus server wrapping `TouchpadDaemon` via GLib/Gio.

use std::sync::{Arc, Mutex};

use gio::{
    bus_own_name, bus_unown_name, BusNameOwnerFlags, BusType, DBusConnection, DBusMethodInvocation,
    DBusNodeInfo, OwnerId, RegistrationId,
};
use glib::variant::ToVariant;
use glib::MainLoop;
use serde_json::Value;

use crate::daemon::{DaemonEvent, TouchpadDaemon};

pub const BUS_NAME: &str = "io.github.gnpaone.TouchpadGestureMacrosDaemon";
pub const OBJECT_PATH: &str = "/io/github/gnpaone/TouchpadGestureMacrosDaemon";
pub const INTERFACE_NAME: &str = BUS_NAME;

const INTERFACE_XML: &str = r#"
<node>
  <interface name="io.github.gnpaone.TouchpadGestureMacrosDaemon">
    <method name="Configure">
      <arg type="s" direction="in" name="configJson"/>
    </method>
    <method name="GetStatus">
      <arg type="s" direction="out" name="statusJson"/>
    </method>
    <method name="RefreshStatus"/>
    <method name="SetMonitor">
      <arg type="b" direction="in" name="enabled"/>
    </method>
    <method name="StartRecording">
      <arg type="u" direction="in" name="timeoutSec"/>
    </method>
    <method name="CancelRecording"/>
    <method name="NormalizeStroke">
      <arg type="s" direction="in" name="requestId"/>
      <arg type="s" direction="in" name="pointsJson"/>
    </method>
    <method name="SendKeyCombo">
      <arg type="s" direction="in" name="combo"/>
      <arg type="b" direction="in" name="releaseModifier"/>
      <arg type="ai" direction="in" name="keycodes"/>
    </method>
    <method name="SendMouseAction">
      <arg type="s" direction="in" name="action"/>
      <arg type="i" direction="in" name="amount"/>
    </method>
    <method name="Quit"/>

    <signal name="StatusChanged">
      <arg type="s" name="statusJson"/>
    </signal>
    <signal name="TouchPosition">
      <arg type="s" name="posJson"/>
    </signal>
    <signal name="EdgeActive">
      <arg type="b" name="active"/>
      <arg type="s" name="zone"/>
      <arg type="i" name="slot"/>
    </signal>
    <signal name="EdgeSwipe">
      <arg type="s" name="zone"/>
      <arg type="s" name="direction"/>
      <arg type="i" name="steps"/>
    </signal>
    <signal name="EdgeTap">
      <arg type="s" name="zone"/>
      <arg type="i" name="slot"/>
    </signal>
    <signal name="EdgeDoubleTap">
      <arg type="s" name="zone"/>
      <arg type="i" name="slot"/>
    </signal>
    <signal name="GestureMatched">
      <arg type="s" name="id"/>
      <arg type="s" name="name"/>
      <arg type="d" name="score"/>
    </signal>
    <signal name="GestureUnmatched">
      <arg type="d" name="score"/>
    </signal>
    <signal name="RecordingPreview">
      <arg type="s" name="pointsJson"/>
    </signal>
    <signal name="RecordingFinished">
      <arg type="s" name="pointsJson"/>
    </signal>
    <signal name="RecordingCancelled">
      <arg type="s" name="reason"/>
    </signal>
    <signal name="StrokeNormalized">
      <arg type="s" name="requestId"/>
      <arg type="s" name="pointsJson"/>
    </signal>
    <signal name="ErrorOccurred">
      <arg type="s" name="message"/>
    </signal>
  </interface>
</node>
"#;

pub type EventEmitter = Arc<dyn Fn(DaemonEvent) + Send + Sync>;

pub struct DBusService {
    conn: Arc<Mutex<Option<DBusConnection>>>,
    reg_id: Arc<Mutex<Option<RegistrationId>>>,
    owner_id: Option<OwnerId>,
}

impl DBusService {
    pub fn start(daemon: Arc<Mutex<TouchpadDaemon>>, main_loop: MainLoop) -> (Self, EventEmitter) {
        let conn: Arc<Mutex<Option<DBusConnection>>> = Arc::new(Mutex::new(None));
        let reg_id: Arc<Mutex<Option<RegistrationId>>> = Arc::new(Mutex::new(None));

        let emit_conn = Arc::clone(&conn);
        let emitter: EventEmitter = Arc::new(move |event| {
            let guard = emit_conn.lock().unwrap();
            let Some(connection) = guard.as_ref() else {
                return;
            };
            emit_event(connection, &event);
        });

        let acq_conn = Arc::clone(&conn);
        let acq_reg = Arc::clone(&reg_id);
        let acq_daemon = Arc::clone(&daemon);
        let acq_loop = main_loop.clone();

        let name_daemon = Arc::clone(&daemon);
        let lost_loop = main_loop;

        let owner_id = bus_own_name(
            BusType::Session,
            BUS_NAME,
            BusNameOwnerFlags::ALLOW_REPLACEMENT | BusNameOwnerFlags::REPLACE,
            move |connection, _name| {
                let node_info =
                    DBusNodeInfo::for_xml(INTERFACE_XML).expect("valid D-Bus interface XML");
                let iface_info = node_info
                    .lookup_interface(INTERFACE_NAME)
                    .expect("interface info present");
                let d = Arc::clone(&acq_daemon);
                let l = acq_loop.clone();
                let reg = connection
                    .register_object(
                        OBJECT_PATH,
                        &iface_info,
                        move |_c, _sender, _path, _iface, method, params, invocation| {
                            handle_method_call(&d, &l, method, &params, invocation);
                        },
                        |_c, _sender, _path, _iface, _prop| ().to_variant(),
                        |_c, _sender, _path, _iface, _prop, _val| false,
                    )
                    .expect("register D-Bus object");
                *acq_conn.lock().unwrap() = Some(connection);
                *acq_reg.lock().unwrap() = Some(reg);
            },
            move |_connection, _name| {
                name_daemon.lock().unwrap().scan_devices(true);
            },
            move |_connection, _name| {
                if lost_loop.is_running() {
                    lost_loop.quit();
                }
            },
        );

        let service = Self {
            conn,
            reg_id,
            owner_id: Some(owner_id),
        };
        (service, emitter)
    }

    pub fn stop(&mut self) {
        let reg = self.reg_id.lock().unwrap().take();
        let conn = self.conn.lock().unwrap().take();
        if let (Some(reg), Some(connection)) = (reg, conn) {
            let _ = connection.unregister_object(reg);
        }
        if let Some(owner) = self.owner_id.take() {
            bus_unown_name(owner);
        }
    }
}

impl Drop for DBusService {
    fn drop(&mut self) {
        self.stop();
    }
}

fn handle_method_call(
    daemon: &Arc<Mutex<TouchpadDaemon>>,
    main_loop: &MainLoop,
    method: &str,
    params: &glib::Variant,
    invocation: DBusMethodInvocation,
) {
    let result: Result<Option<glib::Variant>, String> = match method {
        "Configure" => {
            let cfg_str: String = params.child_value(0).get().unwrap_or_default();
            serde_json::from_str::<Value>(&cfg_str)
                .map_err(|e| format!("Invalid config JSON: {e}"))
                .map(|val| {
                    daemon.lock().unwrap().configure(&val);
                    None
                })
        }
        "GetStatus" => {
            let status = daemon.lock().unwrap().get_status();
            let json = serde_json::to_string(&status).unwrap_or_else(|_| "{}".to_string());
            Ok(Some((json,).to_variant()))
        }
        "RefreshStatus" => {
            daemon.lock().unwrap().scan_devices(true);
            Ok(None)
        }
        "SetMonitor" => {
            let enabled: bool = params.child_value(0).get().unwrap_or(false);
            daemon.lock().unwrap().set_monitor(enabled);
            Ok(None)
        }
        "StartRecording" => {
            let timeout: u32 = params.child_value(0).get().unwrap_or(15);
            daemon.lock().unwrap().start_recording(timeout);
            Ok(None)
        }
        "CancelRecording" => {
            daemon.lock().unwrap().cancel_recording();
            Ok(None)
        }
        "NormalizeStroke" => {
            let request_id: String = params.child_value(0).get().unwrap_or_default();
            let pts_str: String = params.child_value(1).get().unwrap_or_default();
            serde_json::from_str::<Vec<[f64; 2]>>(&pts_str)
                .map_err(|e| format!("Invalid points JSON: {e}"))
                .map(|pts| {
                    daemon.lock().unwrap().normalize_stroke(&request_id, &pts);
                    None
                })
        }
        "SendKeyCombo" => {
            let combo: String = params.child_value(0).get().unwrap_or_default();
            let release_mod: bool = params.child_value(1).get().unwrap_or(true);
            let keycodes: Vec<i32> = params.child_value(2).get().unwrap_or_default();
            daemon
                .lock()
                .unwrap()
                .send_key_combo(&combo, release_mod, &keycodes);
            Ok(None)
        }
        "SendMouseAction" => {
            let action: String = params.child_value(0).get().unwrap_or_default();
            let amount: i32 = params.child_value(1).get().unwrap_or(3);
            daemon.lock().unwrap().send_mouse_action(&action, amount);
            Ok(None)
        }
        "Quit" => {
            invocation.return_value(None);
            let l = main_loop.clone();
            glib::idle_add_once(move || l.quit());
            return;
        }
        _ => {
            invocation.return_dbus_error(
                "org.freedesktop.DBus.Error.UnknownMethod",
                &format!("Unknown method: {method}"),
            );
            return;
        }
    };

    match result {
        Ok(value) => invocation.return_value(value.as_ref()),
        Err(msg) => invocation.return_dbus_error(&format!("{INTERFACE_NAME}.Error"), &msg),
    }
}

fn emit_event(connection: &DBusConnection, event: &DaemonEvent) {
    let (name, args): (&str, glib::Variant) = match event {
        DaemonEvent::Status(val) => {
            let s = serde_json::to_string(val).unwrap_or_else(|_| "{}".to_string());
            ("StatusChanged", (s,).to_variant())
        }
        DaemonEvent::TouchPosition(val) => {
            let s = serde_json::to_string(val).unwrap_or_else(|_| "{}".to_string());
            ("TouchPosition", (s,).to_variant())
        }
        DaemonEvent::EdgeActive { active, zone, slot } => {
            ("EdgeActive", (*active, zone.as_str(), *slot).to_variant())
        }
        DaemonEvent::EdgeSwipe {
            zone,
            direction,
            steps,
        } => (
            "EdgeSwipe",
            (zone.as_str(), direction.as_str(), *steps).to_variant(),
        ),
        DaemonEvent::EdgeTap { zone, slot } => ("EdgeTap", (zone.as_str(), *slot).to_variant()),
        DaemonEvent::EdgeDoubleTap { zone, slot } => {
            ("EdgeDoubleTap", (zone.as_str(), *slot).to_variant())
        }
        DaemonEvent::GestureMatched { id, name, score } => (
            "GestureMatched",
            (id.as_str(), name.as_str(), *score).to_variant(),
        ),
        DaemonEvent::GestureUnmatched { score } => ("GestureUnmatched", (*score,).to_variant()),
        DaemonEvent::RecordingPreview(pts) => {
            let s = serde_json::to_string(pts).unwrap_or_else(|_| "[]".to_string());
            ("RecordingPreview", (s,).to_variant())
        }
        DaemonEvent::RecordingFinished(pts) => {
            let s = serde_json::to_string(pts).unwrap_or_else(|_| "[]".to_string());
            ("RecordingFinished", (s,).to_variant())
        }
        DaemonEvent::RecordingCancelled { reason } => {
            ("RecordingCancelled", (reason.as_str(),).to_variant())
        }
        DaemonEvent::StrokeNormalized { request_id, points } => {
            let s = serde_json::to_string(points).unwrap_or_else(|_| "[]".to_string());
            ("StrokeNormalized", (request_id.as_str(), s).to_variant())
        }
        DaemonEvent::Error { message } => ("ErrorOccurred", (message.as_str(),).to_variant()),
    };

    let _ = connection.emit_signal(None, OBJECT_PATH, INTERFACE_NAME, name, Some(&args));
}
