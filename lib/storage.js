import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {MAX_ENTRIES} from './model.js';

export const MAX_HISTORY_BYTES = 24 * 1024 * 1024;
const MAX_LEGACY_HISTORY_BYTES = 128 * 1024 * 1024;

// Bound the serialized UTF-8 bytes as well as count. Keep the newest records.
export function fitHistory(entries, maxBytes = MAX_HISTORY_BYTES) {
    const encoder = new TextEncoder();
    const prefix = '{"version":1,"entries":[';
    const suffix = ']}';
    const overhead = encoder.encode(prefix + suffix).length;
    const records = entries.slice(-MAX_ENTRIES).map(entry => {
        const json = JSON.stringify(entry);
        return {entry, json, size: encoder.encode(json).length};
    }).filter(record => record.size + overhead <= maxBytes);
    let size = overhead + records.reduce((sum, r) => sum + r.size, 0) + Math.max(0, records.length - 1);
    let first = 0;
    while (size > maxBytes && first < records.length) {
        size -= records[first++].size + (first < records.length ? 1 : 0);
    }
    const kept = records.slice(first);
    return {entries: kept.map(r => r.entry), serialized: prefix + kept.map(r => r.json).join(',') + suffix};
}

export function historyFile() {
    return Gio.File.new_for_path(GLib.build_filenamev([
        GLib.get_user_data_dir(), 'notification-journal', 'history.json',
    ]));
}

export function readHistory(file = historyFile()) {
    try {
        const size = file.query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null).get_size();
        if (size > MAX_LEGACY_HISTORY_BYTES)
            throw new Error('History exceeds size limit');
        const [, bytes] = file.load_contents(null);
        const data = JSON.parse(new TextDecoder().decode(bytes));
        if (data.version !== 1 || !Array.isArray(data.entries) || data.entries.some(e =>
            !e || typeof e.appKey !== 'string' || typeof e.app !== 'string' ||
            typeof e.title !== 'string' || typeof e.body !== 'string' ||
            !Number.isFinite(e.time)))
            throw new Error('Invalid notification history');
        return size > MAX_HISTORY_BYTES ? fitHistory(data.entries).entries : data.entries.slice(-MAX_ENTRIES);
    } catch (e) {
        if (e.matches?.(Gio.io_error_quark(), Gio.IOErrorEnum.NOT_FOUND))
            return [];
        throw e;
    }
}

// One write at a time; newer snapshots replace pending snapshots. No Shell-blocking I/O.
export class HistoryWriter {
    constructor(onError, file = historyFile()) {
        this.file = file;
        const directory = this.file.get_parent().get_path();
        if (GLib.mkdir_with_parents(directory, 0o700) !== 0)
            throw new Error('Cannot create notification history directory');
        this.onError = onError;
        this.pending = null;
        this.writing = false;
    }

    save(entries) {
        const fitted = fitHistory(entries);
        this.pending = fitted.serialized;
        this._flush();
        return fitted.entries;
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
