import Gio from 'gi://Gio';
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
        this.result('PASS: banner, click retention, suppressed history, title isolation, resume, updates');
    }
    disable() {
        if (this._timer) GLib.source_remove(this._timer);
    }
}
