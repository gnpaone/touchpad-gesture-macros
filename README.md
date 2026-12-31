<p align="center">
  <img src="icons/touchpad-gesture-macros.png" width="96" height="96" alt="Touchpad Gesture Macros icon">
</p>

# Touchpad Gesture Macros

GNOME Shell extension for modifier-gated touchpad edge controls, customizable top-edge macro zones, and recordable single-finger interior gestures.

Communicates over Session D-Bus with the external Rust daemon [`touchpad-gesture-macros-daemon`](https://crates.io/crates/touchpad-gesture-macros-daemon) (`io.github.gnpaone.TouchpadGestureMacrosDaemon`), which handles Linux `evdev`/`uinput` access outside GNOME Shell.

## Controls

All edge controls, top macro slots, and interior gestures only activate while the **modifier key** is held.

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

- Linux with `evdev` and `/dev/uinput`
- GNOME Shell **46 and above**
- Read access to `/dev/input/event*` (usually via the `input` group) and write access to `/dev/uinput`
- Runtime library: `glib2` (already installed on every GNOME desktop)

## Setup

### 1. Install the Daemon

Choose the method for your distribution. All distro packages install the D-Bus activation file and optional systemd user unit automatically.

#### Debian / Ubuntu / Pop!_OS / Linux Mint / Kali / LMDE (`apt`)

Recommended — signed APT repository with automatic `apt upgrade` updates (`amd64` & `arm64`):

```sh
sudo mkdir -p /etc/apt/keyrings
sudo curl -fsSL https://gnpaone.github.io/apt/KEY.gpg -o /etc/apt/keyrings/gnpaone.gpg
echo "deb [signed-by=/etc/apt/keyrings/gnpaone.gpg] https://gnpaone.github.io/apt stable main" | sudo tee /etc/apt/sources.list.d/gnpaone.list
sudo apt update
sudo apt install touchpad-gesture-macros-daemon
```

Or install a single `.deb` directly from [GitHub Releases](https://github.com/gnpaone/touchpad-gesture-macros/releases):

```sh
sudo apt install ./touchpad-gesture-macros-daemon_*.deb
```

#### Fedora & EPEL 10 (`dnf` via COPR)

Covers Fedora 43, 44, 45, Rawhide, and EPEL 10 (RHEL 10, CentOS Stream 10, Rocky 10, AlmaLinux 10) on `x86_64` & `aarch64`:

```sh
sudo dnf copr enable gnpaone/touchpad-gesture-macros
sudo dnf install touchpad-gesture-macros-daemon
```

Or install a single `.rpm` directly from [GitHub Releases](https://github.com/gnpaone/touchpad-gesture-macros/releases):

```sh
sudo dnf install ./touchpad-gesture-macros-daemon-*.rpm
```

#### openSUSE (`zypper` via COPR)

Add the matching repo from the [COPR project page](https://copr.fedorainfracloud.org/coprs/gnpaone/touchpad-gesture-macros/) and install:

```sh
# Tumbleweed
sudo zypper addrepo https://copr.fedorainfracloud.org/coprs/gnpaone/touchpad-gesture-macros/repo/opensuse-tumbleweed/gnpaone-touchpad-gesture-macros-opensuse-tumbleweed.repo
sudo zypper refresh
sudo zypper install touchpad-gesture-macros-daemon

# Leap 16.0
sudo zypper addrepo https://copr.fedorainfracloud.org/coprs/gnpaone/touchpad-gesture-macros/repo/opensuse-leap-16.0/gnpaone-touchpad-gesture-macros-opensuse-leap-16.0.repo
sudo zypper refresh
sudo zypper install touchpad-gesture-macros-daemon
```

#### Arch Linux / Manjaro / EndeavourOS / CachyOS (`pacman`)

Install the prebuilt package from [GitHub Releases](https://github.com/gnpaone/touchpad-gesture-macros/releases):

```sh
sudo pacman -U ./touchpad-gesture-macros-daemon-*.pkg.tar.zst
```

Or build from source using the included `PKGBUILD`:

```sh
curl -fsSLO https://raw.githubusercontent.com/gnpaone/touchpad-gesture-macros/main/packaging/arch/PKGBUILD
updpkgsums && makepkg -si
```

#### Nix / NixOS

```sh
nix run github:gnpaone/touchpad-gesture-macros
```

Or add `github:gnpaone/touchpad-gesture-macros` as a flake input and include `packages.${system}.touchpad-gesture-macros-daemon`.

#### Any Linux Distro via Cargo (`crates.io`)

Build dependencies: `cargo`, `rustc`, `pkg-config`, and `glib2` dev headers (`libglib2.0-dev` on Debian/Ubuntu, `glib2-devel` on Fedora/openSUSE, `glib2` on Arch).

```sh
cargo install touchpad-gesture-macros-daemon
touchpad-gesture-macros-daemon install-service
```

*(Run `touchpad-gesture-macros-daemon uninstall-service` later if you uninstall the Cargo build.)*

#### Standalone Tarball

Download `touchpad-gesture-macros-daemon-<ver>-linux-<arch>.tar.gz` from [GitHub Releases](https://github.com/gnpaone/touchpad-gesture-macros/releases), extract it, place the binary in `~/.local/bin/` (or `/usr/local/bin/`), and run:

```sh
touchpad-gesture-macros-daemon install-service
```

#### Verify Release Downloads (Optional)

Every GitHub Release includes `SHA256SUMS` and GitHub build provenance attestations:

```sh
sha256sum -c SHA256SUMS --ignore-missing
gh attestation verify <downloaded-file> --repo gnpaone/touchpad-gesture-macros
```

### 2. Grant Input Permissions

Add your user to the `input` group, then **log out and back in**:

```sh
sudo usermod -aG input "$USER"
```

### 3. Install the GNOME Extension

[![Get it on GNOME Extensions](https://img.shields.io/badge/Get%20it%20on-GNOME%20Extensions-4A86CF?logo=gnome&logoColor=white)](https://extensions.gnome.org/extension/12524/touchpad-gesture-macros) [![Gnome Extensions Version](https://img.shields.io/gnome-extensions/v/touchpad-gesture-macros%40gnpaone.github.io)](https://extensions.gnome.org/extension/12524/touchpad-gesture-macros) [![Gnome Extensions Downloads](https://img.shields.io/gnome-extensions/dt/touchpad-gesture-macros%40gnpaone.github.io)](https://extensions.gnome.org/extension/12524/touchpad-gesture-macros)

**Or from source with Make:**

```sh
make install
```

Log out and back in on Wayland, then enable and configure:

```sh
gnome-extensions enable touchpad-gesture-macros@gnpaone.github.io
gnome-extensions prefs touchpad-gesture-macros@gnpaone.github.io
```

### 4. Usage & Quick Tips

- **No manual daemon startup needed:** D-Bus starts `touchpad-gesture-macros-daemon` automatically on demand when the extension enables or Preferences opens.
- **Test live:** Open **Preferences → Overview** to view connected touchpad status, hold your modifier key, and see live finger position on the **Live Touchpad Map**.
- **Customize edges & top slots:** Open **Edges & Macros** to adjust zone thickness, swipe sensitivity/inversion, double-tap actions, and split the top edge into **1–5** independent slots (double-tap or single-tap).
- **Record interior gestures:** Open **Gestures**, add a new gesture, draw a single-finger stroke inside the touchpad area, and assign an action.
- **Check daemon status / CLI:**
  ```sh
  touchpad-gesture-macros-daemon --version
  touchpad-gesture-macros-daemon --help
  ```

## Development

```sh
make check          # Validate metadata, JSON, schemas, and JS syntax
make test-daemon    # Run Rust daemon unit tests
make build-daemon   # Build release binary
make build          # Pack pure-GJS extension zip
make install        # Install extension locally
```

## Versioning & Releases

- Extension releases use `vX.Y` tags.
- Rust daemon releases use `vX.Y.Z` tags.

## License

GNU General Public License v3.0 or later — see [LICENSE](LICENSE).
