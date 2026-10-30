import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export function historyFile() {
    return Gio.File.new_for_path(GLib.build_filenamev([
        GLib.get_user_data_dir(), 'notification-journal', 'history.json',
    ]));
}

export function readHistory(file = historyFile()) {
    try {
        const size = file.query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null).get_size();
        if (size > 24 * 1024 * 1024)
            throw new Error('History exceeds size limit');
        const [, bytes] = file.load_contents(null);
        const data = JSON.parse(new TextDecoder().decode(bytes));
        if (data.version !== 1 || !Array.isArray(data.entries) || data.entries.some(e =>
            !e || typeof e.appKey !== 'string' || typeof e.app !== 'string' ||
            typeof e.title !== 'string' || typeof e.body !== 'string' ||
            !Number.isFinite(e.time)))
            throw new Error('Invalid notification history');
        return data.entries;
    } catch (e) {
        if (e.matches?.(Gio.io_error_quark(), Gio.IOErrorEnum.NOT_FOUND))
            return [];
        throw e;
    }
}

// One write at a time; newer snapshots replace pending snapshots. No Shell-blocking I/O.
export class HistoryWriter {
    constructor(onError) {
        this.file = historyFile();
        const directory = this.file.get_parent().get_path();
        if (GLib.mkdir_with_parents(directory, 0o700) !== 0)
            throw new Error('Cannot create notification history directory');
        this.onError = onError;
        this.pending = null;
        this.writing = false;
    }

    save(entries) {
        this.pending = JSON.stringify({version: 1, entries});
        this._flush();
    }

    _flush() {
        if (this.writing || this.pending === null)
            return;
        const bytes = new TextEncoder().encode(this.pending);
        this.pending = null;
        this.writing = true;
        this.file.replace_contents_async(bytes, null, false,
            Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION,
            null, (file, result) => {
                try {
                    file.replace_contents_finish(result);
                } catch (e) {
                    this.onError(e);
                } finally {
                    this.writing = false;
                    this._flush();
                }
            });
    }
}
