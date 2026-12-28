// SPDX-License-Identifier: GPL-3.0-or-later

//! CLI entry point and GLib main loop integration for touchpad-gesture-macros-daemon.

mod daemon;
mod dbus;
mod evdev_uinput;
mod gesture_math;
mod keycodes;

use std::env;
use std::fs;
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use glib::{ControlFlow, IOCondition, MainLoop, SourceId};

use daemon::TouchpadDaemon;
use dbus::{DBusService, EventEmitter, BUS_NAME};

static STOP_REQUESTED: AtomicBool = AtomicBool::new(false);

extern "C" fn handle_signal(_sig: libc::c_int) {
    STOP_REQUESTED.store(true, Ordering::Relaxed);
}

fn dbus_service_path() -> PathBuf {
    let base = env::var_os("XDG_DATA_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let home = env::var_os("HOME").unwrap_or_default();
            PathBuf::from(home).join(".local/share")
        });
    base.join("dbus-1/services")
        .join(format!("{BUS_NAME}.service"))
}

fn systemd_service_path() -> PathBuf {
    let base = env::var_os("XDG_CONFIG_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let home = env::var_os("HOME").unwrap_or_default();
            PathBuf::from(home).join(".config")
        });
    base.join("systemd/user")
        .join("touchpad-gesture-macros-daemon.service")
}

fn find_exec_path() -> String {
    env::current_exe()
        .ok()
        .and_then(|p| p.to_str().map(str::to_string))
        .unwrap_or_else(|| "touchpad-gesture-macros-daemon".to_string())
}

fn cmd_install_service() -> Result<(), String> {
    let exec_path = find_exec_path();

    let dbus_path = dbus_service_path();
    if let Some(parent) = dbus_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create {}: {e}", parent.display()))?;
    }
    let dbus_contents = format!("[D-BUS Service]\nName={BUS_NAME}\nExec={exec_path}\n");
    fs::write(&dbus_path, dbus_contents)
        .map_err(|e| format!("write {}: {e}", dbus_path.display()))?;
    println!("Installed D-Bus activation file: {}", dbus_path.display());

    let unit_path = systemd_service_path();
    if let Some(parent) = unit_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create {}: {e}", parent.display()))?;
    }
    let unit_contents = format!(
        "[Unit]\n\
         Description=Touchpad Gesture Macros evdev/uinput daemon\n\
         PartOf=graphical-session.target\n\
         \n\
         [Service]\n\
         ExecStart={exec_path}\n\
         Restart=on-failure\n\
         RestartSec=2\n\
         \n\
         [Install]\n\
         WantedBy=graphical-session.target\n"
    );
    fs::write(&unit_path, unit_contents)
        .map_err(|e| format!("write {}: {e}", unit_path.display()))?;
    println!(
        "Installed optional systemd user unit: {}",
        unit_path.display()
    );
    println!("D-Bus will now auto-start the daemon on demand when the GNOME extension enables.");
    Ok(())
}

fn cmd_uninstall_service() -> Result<(), String> {
    for path in [dbus_service_path(), systemd_service_path()] {
        if path.exists() {
            fs::remove_file(&path).map_err(|e| format!("remove {}: {e}", path.display()))?;
            println!("Removed: {}", path.display());
        } else {
            println!("Not present: {}", path.display());
        }
    }
    Ok(())
}

fn install_signal_handlers() {
    unsafe {
        libc::signal(
            libc::SIGTERM,
            handle_signal as *const () as libc::sighandler_t,
        );
        libc::signal(
            libc::SIGINT,
            handle_signal as *const () as libc::sighandler_t,
        );
        libc::signal(
            libc::SIGHUP,
            handle_signal as *const () as libc::sighandler_t,
        );
    }
}

fn cmd_run() -> ExitCode {
    install_signal_handlers();

    let main_loop = MainLoop::new(None, false);
    let emitter_slot: Arc<Mutex<Option<EventEmitter>>> = Arc::new(Mutex::new(None));

    let emit_slot_cb = Arc::clone(&emitter_slot);
    let daemon = Arc::new(Mutex::new(TouchpadDaemon::new(Box::new(move |ev| {
        let emitter = emit_slot_cb.lock().unwrap().clone();
        if let Some(emit) = emitter {
            emit(ev);
        }
    }))));

    let (mut service, emitter) = DBusService::start(Arc::clone(&daemon), main_loop.clone());
    *emitter_slot.lock().unwrap() = Some(emitter);

    let watch_ids: Arc<Mutex<Vec<(String, SourceId)>>> = Arc::new(Mutex::new(Vec::new()));
    let sync_pending: Arc<AtomicBool> = Arc::new(AtomicBool::new(false));

    let sync_watches = {
        let daemon = Arc::clone(&daemon);
        let watch_ids = Arc::clone(&watch_ids);
        let sync_pending = Arc::clone(&sync_pending);
        Arc::new(move || {
            sync_pending.store(false, Ordering::SeqCst);
            for (_key, sid) in watch_ids.lock().unwrap().drain(..) {
                sid.remove();
            }

            let (tp_fd, kb_fds) = daemon.lock().unwrap().watch_fds();
            let cond = IOCondition::IN | IOCondition::ERR | IOCondition::HUP;

            if let Some((fd, path)) = tp_fd {
                let d = Arc::clone(&daemon);
                let w = Arc::clone(&watch_ids);
                let key = format!("tp:{path}");
                let key_cb = key.clone();
                let sid = glib::unix_fd_add_local(fd, cond, move |_fd, _c| {
                    let keep = d.lock().unwrap().handle_device_readable("tp", &path);
                    if keep {
                        ControlFlow::Continue
                    } else {
                        w.lock().unwrap().retain(|(k, _)| k != &key_cb);
                        ControlFlow::Break
                    }
                });
                watch_ids.lock().unwrap().push((key, sid));
            }

            for (fd, path) in kb_fds {
                let d = Arc::clone(&daemon);
                let w = Arc::clone(&watch_ids);
                let p = path.clone();
                let key = format!("kb:{path}");
                let key_cb = key.clone();
                let sid = glib::unix_fd_add_local(fd, cond, move |_fd, _c| {
                    let keep = d.lock().unwrap().handle_device_readable("kb", &p);
                    if keep {
                        ControlFlow::Continue
                    } else {
                        w.lock().unwrap().retain(|(k, _)| k != &key_cb);
                        ControlFlow::Break
                    }
                });
                watch_ids.lock().unwrap().push((key, sid));
            }
        })
    };

    let sync_cb = Arc::clone(&sync_watches);
    let pending_cb = Arc::clone(&sync_pending);
    daemon
        .lock()
        .unwrap()
        .set_devices_changed_callback(Box::new(move || {
            if !pending_cb.swap(true, Ordering::SeqCst) {
                let run_sync = Arc::clone(&sync_cb);
                glib::idle_add_once(move || run_sync());
            }
        }));

    let rescan_daemon = Arc::clone(&daemon);
    let rescan_id = glib::timeout_add_seconds_local(3, move || {
        rescan_daemon.lock().unwrap().scan_devices(false);
        ControlFlow::Continue
    });

    let sig_loop = main_loop.clone();
    let sig_id = glib::timeout_add_local(Duration::from_millis(150), move || {
        if STOP_REQUESTED.load(Ordering::Relaxed) {
            sig_loop.quit();
            ControlFlow::Break
        } else {
            ControlFlow::Continue
        }
    });

    main_loop.run();

    rescan_id.remove();
    sig_id.remove();
    for (_key, sid) in watch_ids.lock().unwrap().drain(..) {
        sid.remove();
    }
    service.stop();
    daemon.lock().unwrap().cleanup();
    ExitCode::SUCCESS
}

fn print_help() {
    println!(
        "touchpad-gesture-macros-daemon {}\n\
         \n\
         USAGE:\n\
           touchpad-gesture-macros-daemon [COMMAND]\n\
         \n\
         COMMANDS:\n\
           run                Run the D-Bus daemon (default)\n\
           install-service    Install D-Bus activation file and optional systemd user unit\n\
           uninstall-service  Remove D-Bus activation file and systemd user unit\n\
           --version, -V      Print version\n\
           --help, -h         Print this help message",
        env!("CARGO_PKG_VERSION")
    );
}

fn main() -> ExitCode {
    let arg = env::args().nth(1);
    match arg.as_deref() {
        None | Some("run") => cmd_run(),
        Some("install-service") => match cmd_install_service() {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("Error: {err}");
                ExitCode::FAILURE
            }
        },
        Some("uninstall-service") => match cmd_uninstall_service() {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("Error: {err}");
                ExitCode::FAILURE
            }
        },
        Some("--version") | Some("-V") => {
            println!(
                "touchpad-gesture-macros-daemon {}",
                env!("CARGO_PKG_VERSION")
            );
            ExitCode::SUCCESS
        }
        Some("--help") | Some("-h") => {
            print_help();
            ExitCode::SUCCESS
        }
        Some(other) => {
            eprintln!("Unknown command: {other}\nRun with --help for usage.");
            ExitCode::FAILURE
        }
    }
}
