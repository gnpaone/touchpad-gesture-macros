import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import { checkDaemonAvailable } from './bridge.js';

const SETUP_URL = 'https://github.com/gnpaone/touchpad-gesture-macros/blob/master/README.md#setup';

export function buildMissingDaemonPage({ isClosed, onAvailable }) {
    const page = new Adw.PreferencesPage({
        title: 'Setup Required',
        icon_name: 'dialog-warning-symbolic',
    });

    const statusGroup = new Adw.PreferencesGroup();
    const statusPage = new Adw.StatusPage({
        icon_name: 'dialog-warning-symbolic',
        title: 'Daemon Not Found',
        description: 'This extension requires touchpad-gesture-macros-daemon running over Session D-Bus. Follow the setup guide on GitHub, then click Check Again.',
        vexpand: false,
    });

    const btnBox = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 12,
        halign: Gtk.Align.CENTER,
    });

    const guideBtn = new Gtk.Button({
        label: 'Open Setup Guide',
        css_classes: ['suggested-action', 'pill'],
    });
    guideBtn.connect('clicked', () => {
        Gio.AppInfo.launch_default_for_uri(SETUP_URL, null);
    });

    const recheckBtn = new Gtk.Button({
        label: 'Check Again',
        css_classes: ['pill'],
    });
    btnBox.append(guideBtn);
    btnBox.append(recheckBtn);
    statusPage.set_child(btnBox);
    statusGroup.add(statusPage);
    page.add(statusGroup);

    const linkGroup = new Adw.PreferencesGroup();
    linkGroup.add(new Adw.ActionRow({
        title: 'Setup Instructions',
        subtitle: SETUP_URL,
        subtitle_selectable: true,
    }));
    page.add(linkGroup);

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
