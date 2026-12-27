import Adw from 'gi://Adw';
import GLib from 'gi://GLib';

import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { loadEdgeConfigs } from './shared/actions.js';
import { ensureDefaultsLoadedAsync } from './shared/backup.js';
import { ExtensionBridge, checkEvdevInstalledSync } from './prefs/bridge.js';
import { TouchpadMapWidget } from './prefs/touchpadMap.js';
import { buildMissingEvdevPage } from './prefs/missingEvdevPage.js';
import { buildOverviewPage } from './prefs/overviewPage.js';
import { buildEdgesPage } from './prefs/edgesPage.js';
import { buildGesturesPage } from './prefs/gesturesPage.js';

export default class TouchpadGestureMacrosPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        window.set_default_size(760, 740);
        window.search_enabled = true;

        const settings = this.getSettings();
        const extensionDir = this.path;
        const bridge = new ExtensionBridge();
        const cleanupFns = [];
        let builtPages = [];
        let monitorTimerId = 0;
        let closed = false;

        const isClosed = () => closed;
        const showToast = title => window.add_toast(new Adw.Toast({ title }));

        const clearBuiltPages = () => {
            if (monitorTimerId) {
                GLib.Source.remove(monitorTimerId);
                monitorTimerId = 0;
            }
            for (const fn of cleanupFns)
                fn();
            cleanupFns.length = 0;
            for (const page of builtPages)
                window.remove(page);
            builtPages = [];
        };

        const buildFullUi = () => {
            clearBuiltPages();

            const touchpadMap = new TouchpadMapWidget(loadEdgeConfigs(settings));
            const refreshMap = () => touchpadMap.setEdgeConfigs(loadEdgeConfigs(settings));

            monitorTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
                monitorTimerId = 0;
                bridge.setMonitor(true);
                return GLib.SOURCE_REMOVE;
            });

            const ctx = {
                window,
                settings,
                bridge,
                extensionDir,
                touchpadMap,
                refreshMap,
                cleanupFns,
                isClosed,
                reloadFullUi: buildFullUi,
                showToast,
            };

            const pages = [
                buildOverviewPage(ctx),
                buildEdgesPage(ctx),
                buildGesturesPage(ctx),
            ];
            for (const page of pages) {
                window.add(page);
                builtPages.push(page);
            }
        };

        if (checkEvdevInstalledSync()) {
            buildFullUi();
            ensureDefaultsLoadedAsync(settings, extensionDir)
                .then(seeded => {
                    if (seeded && !closed)
                        buildFullUi();
                })
                .catch(err => log(`[touchpad-gesture-macros] Default load failed: ${err.message}`));
        } else {
            const missingPage = buildMissingEvdevPage({
                isClosed,
                onInstalled: page => {
                    window.remove(page);
                    buildFullUi();
                    bridge.restartDaemon();
                },
            });
            window.add(missingPage);
        }

        window.connect('close-request', () => {
            closed = true;
            clearBuiltPages();
            bridge.destroy();
        });
    }
}
