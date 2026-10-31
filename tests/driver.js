import Gio from 'gi://Gio';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
export default class TestDriver extends Extension {
    enable() {
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 4, () => {
            this._timer = 0;
            this.run().catch(e => this.result(`FAIL: ${e.message}\n${e.stack}`));
            return GLib.SOURCE_REMOVE;
        });
    }
    result(text) {
        GLib.file_set_contents(GLib.build_filenamev([GLib.get_user_state_dir(), 'result']), text);
    }
    async run() {
        const uuid = 'gnome-notification-journal@jidaikobo.shibata';
        const extension = Main.extensionManager.lookup(uuid).stateObj;
        if (!extension?._settings)
            throw new Error('journal not enabled');
        const settings = extension._settings;
        const source = new MessageTray.Source({title: 'JournalTest'});
        Main.messageTray.add(source);
        const send = (title, body) => {
            const n = new MessageTray.Notification({source, title, body});
            source.addNotification(n);
            return n;
        };
        const assert = (ok, message) => { if (!ok) throw new Error(message); };
        const openPreferences = extension.openPreferences;
        let openCount = 0;
        try {
            extension.openPreferences = () => { openCount++; };
            extension._clickGesture.emit('recognize');
            assert(openCount === 1, 'click directly opens preferences');
            for (const key of [Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space])
                assert(extension._onPanelKeyPress({get_key_symbol: () => key}) === Clutter.EVENT_STOP,
                    'activation key handled');
            assert(openCount === 4, 'keyboard opens preferences');
            assert(extension._onPanelKeyPress({get_key_symbol: () => Clutter.KEY_Right}) === Clutter.EVENT_PROPAGATE,
                'keep panel keyboard navigation');
            assert(!extension._button.menu.isOpen, 'no intermediate popup');
        } finally {
            extension.openPreferences = openPreferences;
        }
        const queued = n => Main.messageTray._notification === n || Main.messageTray._notificationQueue.includes(n);
        // Keep the source alive after activating its other notification.
        const anchor = new MessageTray.Notification({source, title: 'anchor', acknowledged: true});
        source.addNotification(anchor);
        const visible = send('visible', 'first');
        assert(queued(visible), 'normal notification requests banner');
        visible.activate();
        assert(extension._entries.some(e => e.title === 'visible'), 'click retains history');
        settings.set_string('rules', JSON.stringify([{id: 'test', kind: 'title',
            appKey: 'name:JournalTest', title: 'quiet', enabled: true}]));
        const hidden = send('quiet', 'suppressed');
        assert(!queued(hidden), 'suppressed notification never queued');
        assert(extension._entries.at(-1).suppressed, 'suppressed notification recorded');
        assert(source.notifications.includes(hidden), 'suppression preserves standard center');
        const other = send('different', 'allowed');
        assert(queued(other), 'other title unaffected');
        other.destroy();
        settings.set_string('rules', '[]');
        const resumed = send('quiet', 'resumed');
        assert(queued(resumed), 'resume restores banner');
        assert(!extension._entries.at(-1).suppressed, 'resume recorded');
        resumed.destroy();
        // Same-object notification updates must be captured too.
        hidden.body = 'updated';
        hidden.acknowledged = true;
        hidden.acknowledged = false;
        assert(extension._entries.at(-1).body === 'updated', 'update captured');
        settings.set_string('rules', JSON.stringify([{id: 'body', kind: 'body',
            appKey: 'name:JournalTest', body: 'exact body', enabled: true}]));
        const exact = send('new title', 'exact body');
        assert(!queued(exact) && extension._entries.at(-1).suppressed, 'exact body suppressed and recorded');
        const different = send('new title', 'exact body extended');
        assert(queued(different), 'exact body does not match partial');
        different.destroy();
        settings.set_string('rules', JSON.stringify([{id: 'phrase', kind: 'body-contains',
            appKey: 'name:JournalTest', body: 'バックアップ', enabled: true}]));
        const phrase = send('phrase', 'ローカルバックアップが完了しました');
        assert(!queued(phrase) && extension._entries.at(-1).suppressed, 'phrase suppressed and recorded');
        const otherSource = new MessageTray.Source({title: 'OtherSource'});
        Main.messageTray.add(otherSource);
        const unrelated = new MessageTray.Notification({source: otherSource,
            title: 'phrase', body: 'ローカルバックアップが完了しました'});
        otherSource.addNotification(unrelated);
        assert(queued(unrelated), 'body rule isolates sources');
        unrelated.destroy();
        settings.set_string('rules', '[]');
        const bodyResumed = send('phrase', 'ローカルバックアップが完了しました');
        assert(queued(bodyResumed) && !extension._entries.at(-1).suppressed, 'body rule resume');
        bodyResumed.destroy();
        const navigationSource = new MessageTray.Source({title: 'Journal navigation test'});
        navigationSource.app = {get_id: () => 'journal-navigation-test.desktop'};
        Main.messageTray.add(navigationSource);
        const navAnchor = new MessageTray.Notification({source: navigationSource, title: 'nav anchor', acknowledged: true});
        navigationSource.addNotification(navAnchor);
        let activated = 0;
        const target = new MessageTray.Notification({source: navigationSource, title: 'navigation target', body: 'first'});
        target.connect('activated', () => { activated++; });
        navigationSource.addNotification(target);
        const oldId = extension._entries.at(-1).id;
        assert(extension._entries.at(-1).desktopId === 'journal-navigation-test.desktop', 'persist desktop id');
        assert(extension._live.has(oldId), 'native action available');
        target.body = 'updated target';
        target.acknowledged = true;
        target.acknowledged = false;
        const newId = extension._entries.at(-1).id;
        assert(newId !== oldId && !extension._live.has(oldId), 'old update cannot activate changed target');
        const liveCall = (method, id = null) => new Promise((resolve, reject) => {
            Gio.DBus.session.call('org.gnome.Shell', '/org/gnome/Shell/Extensions/NotificationJournal',
                'org.gnome.Shell.Extensions.NotificationJournal', method,
                id === null ? null : new GLib.Variant('(s)', [id]), null,
                Gio.DBusCallFlags.NO_AUTO_START, 1500, null, (connection, result) => {
                    try { resolve(connection.call_finish(result).deepUnpack()[0]); }
                    catch (e) { reject(e); }
                });
        });
        assert((await liveCall('ListNotifications')).includes(newId), 'live action IPC list');
        assert(!(await liveCall('ActivateNotification', oldId)), 'stale action refused');
        assert(await liveCall('ActivateNotification', newId), 'activate native action over IPC');
        assert(activated === 1 && !extension._live.has(newId), 'native action called and invalidated');
        assert(extension._entries.some(e => e.id === newId), 'activation preserves journal');
        settings.set_string('rules', JSON.stringify([{id: 'nav-suppress', kind: 'app',
            appKey: 'id:journal-navigation-test', enabled: true}]));
        const fixture = new MessageTray.Notification({source: navigationSource, title: 'navigation fixture', body: 'Open me'});
        fixture.connect('activated', () => GLib.file_set_contents(
            GLib.build_filenamev([GLib.get_user_state_dir(), 'notification-opened']), 'opened'));
        navigationSource.addNotification(fixture);
        assert(extension._entries.at(-1).suppressed, 'suppressed notification retains native action');
        settings.set_string('rules', '[]');
        this.result('PASS: application id persistence, IPC action, stale action refusal, history retention;  direct panel activation by click/keyboard; body exact/substring suppression, history, source isolation, resume;  banner, click retention, suppressed history, title isolation, resume, updates');
    }
    disable() {
        if (this._timer) GLib.source_remove(this._timer);
    }
}
