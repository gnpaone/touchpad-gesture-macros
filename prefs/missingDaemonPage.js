import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';

import { checkDaemonAvailable } from './bridge.js';

const SETUP_STEPS = [
    {
        title: 'Arch / Manjaro / EndeavourOS (AUR)',
        cmd: 'yay -S touchpad-gesture-macros-daemon',
    },
    {
        title: 'Debian / Ubuntu / Pop!_OS (.deb from Releases)',
        cmd: 'sudo apt install ./touchpad-gesture-macros-daemon_*.deb',
    },
    {
        title: 'Fedora / openSUSE (.rpm from Releases)',
        cmd: 'sudo dnf install ./touchpad-gesture-macros-daemon-*.rpm',
    },
    {
        title: 'Any distro via Cargo (crates.io)',
        cmd: 'cargo install touchpad-gesture-macros-daemon',
    },
    {
        title: 'Register D-Bus service (cargo installs only)',
        cmd: 'touchpad-gesture-macros-daemon install-service',
    },
    {
        title: 'Ensure input group access (then re-login)',
        cmd: 'sudo usermod -aG input "$USER"',
    },
];

export function buildMissingDaemonPage({ isClosed, onAvailable }) {
    const page = new Adw.PreferencesPage({
        title: 'Setup Required',
        icon_name: 'dialog-warning-symbolic',
    });

    const statusGroup = new Adw.PreferencesGroup();
    const statusPage = new Adw.StatusPage({
        icon_name: 'dialog-warning-symbolic',
        title: 'Daemon Not Found',
        description: 'This extension talks over Session D-Bus to touchpad-gesture-macros-daemon (installed separately via cargo, AUR, .deb/.rpm, or Nix). Complete the steps below, then click Check Again.',
        vexpand: false,
    });
    const recheckBtn = new Gtk.Button({
        label: 'Check Again',
        halign: Gtk.Align.CENTER,
        css_classes: ['suggested-action', 'pill'],
    });
    statusPage.set_child(recheckBtn);
    statusGroup.add(statusPage);
    page.add(statusGroup);

    const cmdGroup = new Adw.PreferencesGroup({
        title: 'Setup Commands',
        description: 'Select any command below to copy it:',
    });
    for (const item of SETUP_STEPS) {
        cmdGroup.add(new Adw.ActionRow({
            title: item.title,
            subtitle: item.cmd,
            subtitle_selectable: true,
        }));
    }
    page.add(cmdGroup);

    recheckBtn.connect('clicked', () => {
        recheckBtn.sensitive = false;
        recheckBtn.label = 'Checking...';
        checkDaemonAvailable(ok => {
            if (isClosed())
                return;
            if (ok) {
                onAvailable(page);
            } else {
                recheckBtn.sensitive = true;
                recheckBtn.label = 'Not Found — Check Again';
            }
        });
    });

    return page;
}
