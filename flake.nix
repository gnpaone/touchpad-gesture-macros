# SPDX-License-Identifier: GPL-3.0-or-later

{
  description = "Touchpad Gesture Macros - GNOME Shell extension and Rust evdev/uinput daemon";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs =
    { self, nixpkgs }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      overlays.default = final: _prev: {
        touchpad-gesture-macros-daemon = final.callPackage ./packaging/nix/touchpad-gesture-macros-daemon.nix { };
      };

      packages = forAllSystems (pkgs: rec {
        touchpad-gesture-macros-daemon = pkgs.callPackage ./packaging/nix/touchpad-gesture-macros-daemon.nix { };
        default = touchpad-gesture-macros-daemon;
      });

      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell {
          inputsFrom = [
            self.packages.${pkgs.stdenv.hostPlatform.system}.touchpad-gesture-macros-daemon
          ];
          packages = with pkgs; [
            cargo
            rustc
            clippy
            rustfmt
            gnome-shell
            glib
            nodejs
            unzip
          ];
        };
      });
    };
}
