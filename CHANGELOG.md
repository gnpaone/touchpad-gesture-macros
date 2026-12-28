# Changelog

All notable changes to `touchpad-gesture-macros` are documented in this file.

## [1.2] - 2026-12-28

- Switched extension setup to the external Rust `touchpad-gesture-macros-daemon`.
- Fixed `DaemonClient` to cleanly disconnect on daemon exit, restart via `QuitRemote` + `StartServiceByName`, and always re-send `Configure` and `GetStatus` when a new daemon instance starts.
- Updated Preferences `ExtensionBridge` to watch the D-Bus name, preserve `SetMonitor` across reconnects, show status during restarts, and surface stopped-daemon warnings immediately.

## [1.0.0] - 2026-12-28

- Initial Rust release replacing the Python daemon with the exact same Session D-Bus API.
- Native Linux `evdev`/`uinput` backend using `libc` ioctls and GLib/Gio D-Bus with zero extra runtime dependencies beyond `glib2`.
- Preserves orientation-aware `$1` unistroke recognizer, deferred non-sticky modifier combos, live modifier tracking, and CLI commands.
