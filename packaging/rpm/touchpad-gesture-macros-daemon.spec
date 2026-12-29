Name:           touchpad-gesture-macros-daemon
Version:        1.0.0
Release:        1%{?dist}
Summary:        Linux evdev/uinput Session D-Bus daemon for Touchpad Gesture Macros

License:        GPL-3.0-or-later
URL:            https://github.com/gnpaone/touchpad-gesture-macros
Source0:        %{url}/archive/refs/tags/v%{version}/%{name}-%{version}.tar.gz

BuildRequires:  cargo
BuildRequires:  rust
BuildRequires:  systemd-rpm-macros
BuildRequires:  pkgconfig(gio-2.0)
BuildRequires:  pkgconfig(glib-2.0)
Requires:       glib2

%description
Rust Session D-Bus daemon providing Linux evdev/uinput touchpad edge swipes,
top-edge macro slots, and orientation-aware single-finger gesture matching for
the Touchpad Gesture Macros GNOME Shell extension.

%prep
%autosetup -n touchpad-gesture-macros-%{version}

%build
CARGO_PROFILE_RELEASE_DEBUG=2 CARGO_PROFILE_RELEASE_STRIP=none cargo build --release --locked --bin %{name}

%check
cargo test --locked --bin %{name}

%install
install -Dm755 target/release/%{name} %{buildroot}%{_bindir}/%{name}
install -Dm644 packaging/dbus/io.github.gnpaone.TouchpadGestureMacrosDaemon.service \
  %{buildroot}%{_datadir}/dbus-1/services/io.github.gnpaone.TouchpadGestureMacrosDaemon.service
install -Dm644 packaging/systemd/touchpad-gesture-macros-daemon.service \
  %{buildroot}%{_userunitdir}/touchpad-gesture-macros-daemon.service

%files
%license LICENSE
%doc crates/touchpad-gesture-macros-daemon/README.md
%{_bindir}/%{name}
%{_datadir}/dbus-1/services/io.github.gnpaone.TouchpadGestureMacrosDaemon.service
%{_userunitdir}/touchpad-gesture-macros-daemon.service

%changelog
* Mon Dec 28 2026 gnpaone - 1.0.0-1
- Initial Rust daemon release
