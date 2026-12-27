<p align="center">
  <img src="icons/touchpad-gesture-macros.png" width="96" height="96" alt="Touchpad Gesture Macros icon">
</p>

# Touchpad Gesture Macros

GNOME Shell extension for touchpad edge controls, customizable top-edge macro zones, and recordable single-finger interior gestures.

Because Wayland/Clutter does not expose raw single-finger `(x, y)` coordinates on the touchpad to Shell extensions, this extension runs a lightweight local Python helper (using [`evdev`](https://pypi.org/project/evdev/)) that reads your touchpad and modifier key state and performs selective, on-demand cursor freezing while you hold your modifier key and interact with an enabled zone.

## Controls

| Zone | Gesture |
|---|---|
| **Left edge** | Swipe Up / Down |
| **Left edge** | Double-Tap |
| **Right edge** | Swipe Up / Down |
| **Right edge** | Double-Tap |
| **Bottom edge** | Swipe Right / Left |
| **Bottom edge** | Double-Tap |
| **Top edge (1–5 zones)** | Double-Tap (or Single-Tap) |
| **Interior area** | Single-finger stroke |

Every single zone, slot, gesture, direction, modifier key, and thickness is individually enable/disable-able and remappable to:
- **Audio & Media**: Volume, Mute, Mic Mute, Switch Audio Output/Input, Play/Pause, Next/Prev, Seek (MPRIS or Arrow keys)
- **Display & System**: Brightness, Screenshot (UI/Full/Window), Screen Record, Switch Monitor (`Super+P`), Overview, Workspaces, Dark Mode, Night Light, Do Not Disturb, Lock Screen, Suspend, Power Menu
- **Window Management**: Close, Maximize, Minimize, Fullscreen, Tile Left/Right, Always on Top
- **Keyboard Shortcut**: Any key combo (with live key capture and automatic modifier release)
- **Mouse Action**: Left/Right/Middle/Double/Back/Forward clicks & Scroll
- **Open Application**: Searchable picker over installed desktop apps
- **Custom Shell Command**

## Requirements

- `python3` with `python-evdev` installed (`python-evdev` on Arch, `python3-evdev` on Debian/Ubuntu/Fedora)
- User must be able to read `/dev/input/event*` (usually via the `input` group: `sudo usermod -aG input "$USER"`, then re-login)
- Access to `/dev/uinput` for virtual keyboard/mouse actions (usually already granted to the active desktop seat)

## Install

[![Get it on GNOME Extensions](https://img.shields.io/badge/Get%20it%20on-GNOME%20Extensions-4A86CF?logo=gnome&logoColor=white)]() [![Gnome Extensions Version](https://img.shields.io/gnome-extensions/v/touchpad-gesture-macros%40gnpaone.github.io)]() [![Gnome Extensions Downloads](https://img.shields.io/gnome-extensions/dt/touchpad-gesture-macros%40gnpaone.github.io)]()

**Or with Make:**

```bash
make install
```

Then log out and back in on Wayland, and run:

```bash
gnome-extensions enable touchpad-gesture-macros@gnpaone.github.io
gnome-extensions prefs touchpad-gesture-macros@gnpaone.github.io
```

Verify:

```bash
make check
```

## License

GNU General Public License v3.0 or later — see [LICENSE](LICENSE).
