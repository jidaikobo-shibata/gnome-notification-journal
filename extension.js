import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';
import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {matches, prune, parseRules, MAX_TEXT} from './lib/model.js';
import {HistoryWriter, readHistory} from './lib/storage.js';
import {LIVE_PATH, LIVE_XML} from './lib/navigation.js';

export default class NotificationJournal extends Extension {
    enable() {
        try {
            this._settings = this.getSettings();
            this._rules = parseRules(this._settings.get_string('rules'));
            this._entries = prune(readHistory(), this._settings.get_int('retention-hours'));
            this._seen = new WeakMap();
            this._live = new Map();
            this._tracked = new Map();
            this._dbus = Gio.DBusExportedObject.wrapJSObject(LIVE_XML, {
                ListNotificationsAsync: (_params, invocation) => {
                    invocation.return_value(new GLib.Variant('(as)', [[...this._live.keys()]]));
                },
                ActivateNotificationAsync: ([id], invocation) => {
                    let opened = false;
                    const notification = this._live.get(id);
                    if (notification) {
                        try {
                            notification.activate();
                            opened = true;
                        } catch (e) {
                            console.error(`Notification Journal navigation: ${e.message}`);
                        }
                    }
                    invocation.return_value(new GLib.Variant('(b)', [opened]));
                },
            });
            this._dbus.export(Gio.DBus.session, LIVE_PATH);
            this._writer = new HistoryWriter(e => console.error(`Notification Journal: ${e.message}`));
            this._settingsId = this._settings.connect('changed', () => {
                try {
                    this._rules = parseRules(this._settings.get_string('rules'));
                    this._save();
                } catch (e) {
                    console.error(`Notification Journal: ${e.message}`);
                }
            });
            this._injections = new InjectionManager();
            const journal = this;
            // Capture before GNOME can dismiss or expire a notification.
            this._injections.overrideMethod(MessageTray.Source.prototype, 'addNotification', original =>
                function (notification) {
                    journal._capture(this, notification);
                    return original.call(this, notification);
                });
            // Banner requests also cover updates of existing FDO notifications.
            this._injections.overrideMethod(MessageTray.MessageTray.prototype,
                '_onNotificationRequestBanner', original => function (source, notification) {
                    const suppressed = journal._capture(source, notification);
                    if (suppressed)
                        return;
                    return original.call(this, source, notification);
                });
            this._button = new PanelMenu.Button(0.0, 'Notification Journalを開く', true);
            this._button.accessible_role = Atk.Role.PUSH_BUTTON;
            this._button.add_child(new St.Icon({
                icon_name: 'document-open-recent-symbolic', style_class: 'system-status-icon',
            }));
            this._clickGesture = new Clutter.ClickGesture();
            this._clickGesture.connect('recognize', () => this.openPreferences());
            this._button.add_action(this._clickGesture);
            this._button.connect('key-press-event', (_button, event) => this._onPanelKeyPress(event));
            Main.panel.addToStatusArea(this.uuid, this._button);
            this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 60, () => {
                this._save();
                return GLib.SOURCE_CONTINUE;
            });
            this._save();
        } catch (e) {
            this.disable();
            throw e;
        }
    }

    _onPanelKeyPress(event) {
        if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(event.get_key_symbol())) {
            this.openPreferences();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _capture(source, notification) {
        try {
            const appId = source.app?.get_id?.() ?? source._appId ?? '';
            const app = String(source.title || '不明な発信元').slice(0, MAX_TEXT);
            const entry = {
                id: GLib.uuid_string_random(), time: Date.now(),
                appKey: appId ? `id:${appId.replace(/\.desktop$/, '')}` : `name:${app}`,
                ...(appId ? {desktopId: `${appId.replace(/\.desktop$/, '')}.desktop`} : {}),
                app, title: String(notification.title ?? '').slice(0, MAX_TEXT),
                body: String(notification.body ?? '').slice(0, MAX_TEXT),
                urgency: notification.urgency,
            };
            const suppressed = this._rules.some(r => matches(r, entry));
            const signature = JSON.stringify([entry.appKey, entry.title, entry.body, entry.urgency]);
            if (this._seen.get(notification) !== signature) {
                this._seen.set(notification, signature);
                entry.suppressed = suppressed;
                this._entries.push(entry);
                this._trackNotification(entry, notification);
                this._save();
            }
            return suppressed;
        } catch (e) {
            console.error(`Notification Journal: ${e.message}`);
            return false; // Recording failure must not swallow notifications.
        }
    }

    _forgetNotification(notification) {
        const tracked = this._tracked.get(notification);
        if (!tracked)
            return;
        this._live.delete(tracked.id);
        notification.disconnect(tracked.signal);
        this._tracked.delete(notification);
    }

    _trackNotification(entry, notification) {
        // An update can change the native target; old history entries must not
        // activate the latest target under an outdated title/body.
        this._forgetNotification(notification);
        if (!notification.source?.app && !notification.source?._appId && !notification._defaultAction)
            return;
        const signal = notification.connect('destroy', () => this._forgetNotification(notification));
        this._tracked.set(notification, {id: entry.id, signal});
        this._live.set(entry.id, notification);
    }

    _save() {
        this._entries = prune(this._entries, this._settings.get_int('retention-hours'));
        const retained = new Set(this._entries.map(e => e.id));
        for (const [notification, tracked] of this._tracked) {
            if (!retained.has(tracked.id))
                this._forgetNotification(notification);
        }
        this._writer.save(this._entries);
    }

    disable() {
        this._dbus?.unexport();
        this._dbus = null;
        if (this._tracked) {
            for (const notification of [...this._tracked.keys()])
                this._forgetNotification(notification);
        }
        this._tracked = null;
        this._live = null;
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        this._injections?.clear();
        this._injections = null;
        this._button?.destroy();
        this._button = null;
        this._clickGesture = null;
        if (this._settingsId)
            this._settings.disconnect(this._settingsId);
        this._settingsId = 0;
        this._settings = null;
        this._writer = null;
        this._entries = null;
        this._seen = null;
    }
}
