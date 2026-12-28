# touchpad-gesture-macros-daemon

Rust Session D-Bus daemon (`io.github.gnpaone.TouchpadGestureMacrosDaemon`) providing Linux `evdev`/`uinput` touchpad edge swipes, top-edge macro slots, and orientation-aware single-finger gesture matching for the **Touchpad Gesture Macros** GNOME Shell extension.

## System Dependencies

- Linux kernel with `evdev` and `/dev/uinput`
- `glib2` / `gio` (`libglib2.0-dev` / `glib2-devel` to build from source)

## Usage

```sh
# Install D-Bus activation file and optional systemd user unit
touchpad-gesture-macros-daemon install-service

# Run directly (normally auto-started on demand by D-Bus)
touchpad-gesture-macros-daemon run

# Remove D-Bus activation file and systemd user unit
touchpad-gesture-macros-daemon uninstall-service
```

## Permissions

Add your user to the `input` group and re-login so the daemon can read `/dev/input/event*`:

```sh
sudo usermod -aG input "$USER"
```

## License

GNU General Public License v3.0 or later — see [LICENSE](LICENSE).
