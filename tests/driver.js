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
        const prefix = 'x'.repeat(4096);
        settings.set_string('rules', JSON.stringify([{id:'legacy-exact', appKey:'name:JournalTest',kind:'body',body:prefix}]));
        const longFirst = send('long full text', prefix + 'A');
        assert(!extension._entries.at(-1).suppressed, 'do not suppress a different omitted suffix');
        const longEntry = extension._entries.at(-1);
        assert(longEntry.bodyTruncated && longEntry.body.length === 4096, 'display remains bounded');
        settings.set_string('rules', JSON.stringify([{id:'hash-exact', appKey:'name:JournalTest',kind:'body',body:longEntry.body,bodyHash:longEntry.bodyHash}]));
        longFirst.body = prefix + 'B';
        longFirst.acknowledged = true;
        longFirst.acknowledged = false;
        assert(extension._entries.at(-1).bodyHash !== longEntry.bodyHash && !extension._entries.at(-1).suppressed,
            'suffix-only update recorded and not suppressed by full exact rule');
        const exactLong = send('long full text', prefix + 'A');
        assert(!queued(exactLong) && extension._entries.at(-1).suppressed, 'full exact hash suppresses correct notification');
        const otherLong = send('long full text', prefix + 'C');
        assert(!extension._entries.at(-1).suppressed, 'same prefix does not suppress different full body');
        settings.set_string('rules', JSON.stringify([{id:'suffix', appKey:'name:JournalTest',kind:'body-contains',body:'hidden phrase'}]));
        const suffix = send('long partial', prefix + 'hidden phrase');
        assert(!queued(suffix) && extension._entries.at(-1).suppressed, 'substring in omitted suffix suppresses');
        settings.set_string('rules', '[]');
        const delay = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            resolve(); return GLib.SOURCE_REMOVE;
        }));
        const notify = async title => {
            const process = Gio.Subprocess.new(['/usr/bin/notify-send', title, 'restic-style notify-send'],
                Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_PIPE);
            await new Promise((resolve, reject) => process.wait_check_async(null, (child, result) => {
                try { child.wait_check_finish(result); resolve(); } catch (e) { reject(e); }
            }));
            await delay(100);
        };
        await notify('restic normal probe');
        assert(extension._entries.some(e => e.title === 'restic normal probe'), 'real notify-send capture');
        settings.set_string('rules', JSON.stringify([{id: 'locked', appKey: 'name:notify-send',
            kind: 'title', title: 'restic locked probe', enabled: true}]));
        Main.sessionMode.pushMode('unlock-dialog');
        await delay(300);
        assert(extension._settings && !extension._button.visible, 'keep recorder alive, hide panel icon while locked');
        let lockedOpenCount = 0;
        extension.openPreferences = () => { lockedOpenCount++; };
        extension._clickGesture.emit('recognize');
        extension._onPanelKeyPress({get_key_symbol: () => Clutter.KEY_Return});
        extension.openPreferences = openPreferences;
        assert(lockedOpenCount === 0, 'cannot open preferences while locked');
        assert((await liveCall('ListNotifications')).length === 0, 'do not expose native actions while locked');
        const fixtureId = extension._entries.find(e => e.title === 'navigation fixture').id;
        assert(!(await liveCall('ActivateNotification', fixtureId)), 'cannot activate notification while locked');
        await notify('restic locked probe');
        const locked = extension._entries.find(e => e.title === 'restic locked probe');
        assert(locked && locked.suppressed === true && !locked.recovered, 'record and suppress real notify-send during lock');
        Main.sessionMode.popMode('unlock-dialog');
        await delay(300);
        assert(extension._button.visible, 'restore panel icon after unlock');
        assert(extension._entries.filter(e => e.title === 'restic locked probe').length === 1, 'unlock does not duplicate captured notification');
        settings.set_string('rules', '[]');
        await delay(200); // Finish asynchronous storage writes before simulated restart.
        const clockSource = new MessageTray.Source({title: 'DelayedClock'});
        Main.messageTray.add(clockSource);
        const clockNotification = new MessageTray.Notification({source: clockSource,
            title: 'updated native clock probe', body: 'initial',
            datetime: GLib.DateTime.new_from_unix_local(Math.floor(Date.now() / 1000) - 1800)});
        clockSource.addNotification(clockNotification);
        clockNotification.body = 'updated';
        clockNotification.acknowledged = true;
        clockNotification.acknowledged = false;
        await delay(200);
        const replacementSource = new MessageTray.Source({title: 'RecoveryReplacement'});
        Main.messageTray.add(replacementSource);
        const replacementTime = GLib.DateTime.new_from_unix_local(Math.floor(Date.now() / 1000) - 60);
        const replaced = new MessageTray.Notification({source: replacementSource,
            title: 'same content new occurrence', body: 'identical', datetime: replacementTime});
        replacementSource.addNotification(replaced);
        await delay(150);
        const knownIds = new Set(extension._entries.map(e => e.id));
        extension.disable();
        replaced.destroy();
        const newReplacementSource = new MessageTray.Source({title: 'RecoveryReplacement'});
        Main.messageTray.add(newReplacementSource);
        newReplacementSource.addNotification(new MessageTray.Notification({source: newReplacementSource,
            title: 'same content new occurrence', body: 'identical', datetime: replacementTime}));
        await notify('restic paused probe');
        const recoverySource = new MessageTray.Source({title: 'RecoveryRepeat'});
        Main.messageTray.add(recoverySource);
        const oldTime = Math.floor(Date.now() / 1000) - 300;
        for (let i = 0; i < 2; i++) {
            recoverySource.addNotification(new MessageTray.Notification({source: recoverySource,
                title: 'identical repeated notification', body: 'same body',
                datetime: GLib.DateTime.new_from_unix_local(oldTime)}));
        }
        settings.set_string('rules', JSON.stringify([{id: 'paused', appKey: 'name:notify-send',
            kind: 'title', title: 'restic paused probe', enabled: true}]));
        extension.enable();
        await delay(200);
        const recovered = extension._entries.find(e => e.title === 'restic paused probe');
        assert(recovered?.recovered && recovered.suppressed === null, 'backfill does not invent suppression state');
        assert(recovered.nativeTime !== null && recovered.time === Math.floor(recovered.nativeTime), 'preserve native receive time');
        assert(extension._entries.filter(e => e.title === 'identical repeated notification').length === 2,
            'keep separate identical notifications during backfill');
        assert(extension._entries.filter(e => e.title === 'identical repeated notification').every(e => e.time === oldTime * 1000),
            'preserve old receive time and chronology');
        for (const id of knownIds)
            assert(extension._entries.some(e => e.id === id), 'retain known history ids');
        assert(extension._entries.filter(e => e.title === 'same content new occurrence').length === 2,
            'new object during pause is not merged with removed notification');
        const count = extension._entries.length;
        extension._backfill();
        assert(extension._entries.length === count, 'repeated backfill idempotent');
        await delay(200);
        extension.disable();
        while (extension._writer.writing || extension._writer.timer) await delay(20);
        extension._writer = null;
        extension._notificationIds = null; // Simulate a fresh Shell with no in-memory identities.
        extension.enable();
        await delay(200);
        assert(extension._entries.length === count, 'persisted timestamp matching prevents duplicates');
        const recoveryRows = extension._entries.filter(e => e.title === 'identical repeated notification');
        assert(recoveryRows.length === 2, 'one-to-one matching preserves repeated notifications after restart');
        settings.set_string('rules', '[]');
        this.result('PASS: real notify-send during lock, recording/suppression, hidden locked UI and blocked IPC; backfill with timestamps/unknown suppression, duplicate prevention and repeated notifications; original navigation, history and suppression tests');
        this.testPreferencesFocus(extension).catch(e => this.focusResult(`FAIL: ${e.message}\n${e.stack}`));
    }

    focusResult(text) {
        GLib.file_set_contents(GLib.build_filenamev([GLib.get_user_state_dir(), 'focus-result']), text);
    }

    async testPreferencesFocus(extension) {
        const delay = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms,
            () => { resolve(); return GLib.SOURCE_REMOVE; }));
        let preferences = null;
        for (let i = 0; i < 150; i++) {
            preferences = global.get_window_actors().map(actor => actor.meta_window)
                .find(window => window.get_title() === 'Notification Journal');
            if (preferences) break;
            await delay(100);
        }
        if (!preferences) throw new Error('preferences window did not appear');
        if (extension._findPreferencesWindow() !== preferences)
            throw new Error(`preferences identity mismatch: ${preferences.get_gtk_application_id()} / ${preferences.get_wm_class()} / ${preferences.get_wm_class_instance()}`);
        const count = () => global.get_window_actors().filter(actor =>
            actor.meta_window.get_title() === 'Notification Journal').length;
        const initialCount = count();
        for (let i = 0; i < 80; i++) {
            if (preferences.get_compositor_private()?.mapped && preferences.can_minimize()) break;
            await delay(100);
        }
        if (!preferences.can_minimize()) throw new Error(`preferences did not finish mapping: mapped=${preferences.get_compositor_private()?.mapped}, type=${preferences.get_window_type()}, rect=${JSON.stringify(preferences.get_frame_rect())}, focus=${global.display.focus_window?.get_title()}, minimized=${preferences.minimized}`);
        preferences.minimize();
        await delay(100);
        await extension._openPreferencesSafely();
        await delay(500);
        if (preferences.minimized || global.display.focus_window !== preferences)
            throw new Error(`existing preferences not restored and focused: minimized=${preferences.minimized}, focus=${global.display.focus_window?.get_title()}`);
        const manager = global.workspace_manager;
        const initialWorkspace = preferences.get_workspace();
        const target = manager.get_workspace_by_index(initialWorkspace.index() === 0 ? 1 : 0);
        preferences.change_workspace(target);
        await delay(100);
        await extension._openPreferencesSafely();
        await delay(200);
        if (manager.get_active_workspace() !== target || global.display.focus_window !== preferences)
            throw new Error('preferences on another workspace not focused');
        if (count() !== initialCount) throw new Error('duplicate preferences window created');
        preferences.change_workspace(initialWorkspace);
        Main.activateWindow(preferences, global.display.get_current_time_roundtrip());
        this.focusResult('PASS: existing preferences restored, focused, workspace switched, no duplicate window');

    }
    disable() {
        if (this._timer) GLib.source_remove(this._timer);
    }
}
