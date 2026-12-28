# Changelog

All notable changes to `touchpad-gesture-macros-daemon` are documented in this file.

## [1.0.0] - 2026-12-28

- Initial Rust release replacing the Python daemon with the exact same Session D-Bus API (`apiVersion: 1`).
- Native Linux `evdev`/`uinput` backend using `libc` ioctls and GLib/Gio D-Bus with zero extra runtime dependencies beyond `glib2`.
- Preserves orientation-aware `$1` unistroke recognizer, deferred non-sticky modifier combos, `keyd`-safe live modifier tracking, and `install-service` / `uninstall-service` CLI commands.
