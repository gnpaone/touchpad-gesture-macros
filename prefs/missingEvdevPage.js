import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gtk from 'gi://Gtk';

import { checkEvdevInstalled } from './bridge.js';

const EVDEV_INSTALL_COMMANDS = [
    { distro: 'Arch / Manjaro / EndeavourOS', cmd: 'sudo pacman -S python-evdev' },
    { distro: 'Ubuntu / Debian / Pop!_OS', cmd: 'sudo apt install python3-evdev' },
    { distro: 'Fedora', cmd: 'sudo dnf install python3-evdev' },
    { distro: 'openSUSE', cmd: 'sudo zypper install python3-evdev' },
];

export function buildMissingEvdevPage({ isClosed, onInstalled }) {
    const page = new Adw.PreferencesPage({
        title: 'Setup Required',
        icon_name: 'dialog-warning-symbolic',
    });

    const statusGroup = new Adw.PreferencesGroup();
    const statusPage = new Adw.StatusPage({
        icon_name: 'dialog-warning-symbolic',
        title: 'python-evdev is Required',
        description: 'This extension needs python-evdev to read touchpad coordinates and modifier state on Wayland. Install it for your distribution below, then click Check Again.',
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
        title: 'Install Commands',
        description: 'Copy and run the command matching your system:',
    });
    for (const item of EVDEV_INSTALL_COMMANDS) {
        const row = new Adw.ActionRow({
            title: item.distro,
            subtitle: item.cmd,
        });
        const copyBtn = new Gtk.Button({
            icon_name: 'edit-copy-symbolic',
            tooltip_text: 'Copy command',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
        });
        copyBtn.connect('clicked', () => {
            const display = Gdk.Display.get_default();
            if (display)
                display.get_clipboard().set(item.cmd);
            copyBtn.icon_name = 'emblem-ok-symbolic';
        });
        row.add_suffix(copyBtn);
        cmdGroup.add(row);
    }
    page.add(cmdGroup);

    const hintGroup = new Adw.PreferencesGroup({
        title: 'Input Permissions',
        description: 'Your user also needs read access to /dev/input/event* (typically via the input group: sudo usermod -aG input "$USER", then log out and back in).',
    });
    page.add(hintGroup);

    recheckBtn.connect('clicked', () => {
        recheckBtn.sensitive = false;
        recheckBtn.label = 'Checking...';
        checkEvdevInstalled(ok => {
            if (isClosed())
                return;
            if (ok) {
                onInstalled(page);
            } else {
                recheckBtn.sensitive = true;
                recheckBtn.label = 'Still Missing — Check Again';
            }
        });
    });

    return page;
}
