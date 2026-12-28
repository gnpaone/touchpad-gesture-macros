# SPDX-License-Identifier: GPL-3.0-or-later

{
  lib,
  rustPlatform,
  pkg-config,
  glib,
}:

rustPlatform.buildRustPackage {
  pname = "touchpad-gesture-macros-daemon";
  version = "1.0.0";

  src = ../..;
  cargoLock.lockFile = ../../Cargo.lock;

  nativeBuildInputs = [ pkg-config ];
  buildInputs = [ glib ];

  postInstall = ''
    install -Dm644 packaging/dbus/io.github.gnpaone.TouchpadGestureMacrosDaemon.service \
      "$out/share/dbus-1/services/io.github.gnpaone.TouchpadGestureMacrosDaemon.service"
    install -Dm644 packaging/systemd/touchpad-gesture-macros-daemon.service \
      "$out/lib/systemd/user/touchpad-gesture-macros-daemon.service"
  '';

  meta = with lib; {
    description = "Linux evdev/uinput Session D-Bus daemon for Touchpad Gesture Macros";
    homepage = "https://github.com/gnpaone/touchpad-gesture-macros";
    license = licenses.gpl3Plus;
    platforms = platforms.linux;
    mainProgram = "touchpad-gesture-macros-daemon";
  };
}
