import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {MAX_ENTRIES} from './model.js';

export const MAX_HISTORY_BYTES = 128 * 1024 * 1024;
const MAX_LEGACY_HISTORY_BYTES = 256 * 1024 * 1024;

// Captured entries are immutable; reuse their JSON and byte counts across saves.
const recordCache = new WeakMap();

// Bound the serialized UTF-8 bytes as well as count. Keep the newest records.
export function fitHistory(entries, maxBytes = MAX_HISTORY_BYTES) {
    const encoder = new TextEncoder();
    const prefix = '{"version":1,"entries":[';
    const suffix = ']}';
    const overhead = encoder.encode(prefix + suffix).length;
    const records = entries.slice(-MAX_ENTRIES).map(entry => {
        let record = recordCache.get(entry);
        if (!record) {
            const json = JSON.stringify(entry);
            record = {entry, json, size: encoder.encode(json).length};
            recordCache.set(entry, record);
        }
        return record;
    }).filter(record => record.size + overhead <= maxBytes);
    let size = overhead + records.reduce((sum, r) => sum + r.size, 0) + Math.max(0, records.length - 1);
    let first = 0;
    while (size > maxBytes && first < records.length) {
        size -= records[first++].size + (first < records.length ? 1 : 0);
    }
    const kept = records.slice(first);
    return {
        entries: kept.map(r => r.entry),
        get serialized() { return prefix + kept.map(r => r.json).join(',') + suffix; },
        *chunks() {
            let parts = [prefix];
            let length = prefix.length;
            for (let i = 0; i < kept.length; i++) {
                const part = (i ? ',' : '') + kept[i].json;
                parts.push(part);
                length += part.length;
                if (length >= 65536) {
                    yield parts.join('');
                    parts = [];
                    length = 0;
                }
            }
            yield parts.join('') + suffix;
        },
    };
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
        this.timer = 0;
        this.lastEntries = null;
        this.stopped = false;
    }

    save(entries) {
        this.stopped = false;
        const fitted = fitHistory(entries);
        if (this.lastEntries && fitted.entries.length === this.lastEntries.length &&
            fitted.entries.every((entry, i) => entry === this.lastEntries[i]))
            return fitted.entries;
        this.lastEntries = fitted.entries;
        this.pending = fitted;
        // Bound latency without postponing forever during a notification burst.
        if (!this.timer)
            this.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                this.timer = 0;
                this._flush();
                return GLib.SOURCE_REMOVE;
            });
        return fitted.entries;
    }

    stop() {
        this.stopped = true;
        this.flush();
        if (!this.writing && !this.pending) this.lastEntries = null;
    }

    flush() {
        if (this.timer) GLib.source_remove(this.timer);
        this.timer = 0;
        this._flush();
    }

    _flush() {
        if (this.writing || this.pending === null)
            return;
        const chunks = this.pending.chunks();
        this.pending = null;
        this.writing = true;
        const finish = error => {
            if (error) {
                this.lastEntries = null;
                this.onError(error);
            }
            this.writing = false;
            if (!this.timer) this._flush();
            if (this.stopped && !this.writing && !this.pending) this.lastEntries = null;
        };
        this.file.replace_async(null, false,
            Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION,
            GLib.PRIORITY_DEFAULT, null, (file, result) => {
                let stream;
                try { stream = file.replace_finish(result); }
                catch (error) { finish(error); return; }
                const writeNext = () => {
                    const chunk = chunks.next();
                    if (chunk.done) {
                        stream.close_async(GLib.PRIORITY_DEFAULT, null, (output, result) => {
                            try { output.close_finish(result); finish(); }
                            catch (error) { finish(error); }
                        });
                        return;
                    }
                    const writeChunk = bytes => {
                        stream.write_bytes_async(bytes, GLib.PRIORITY_DEFAULT, null, (output, result) => {
                            try {
                                const written = output.write_bytes_finish(result);
                                if (written <= 0) throw new Error('Incomplete history write');
                                if (written < bytes.get_size()) {
                                    writeChunk(GLib.Bytes.new_from_bytes(bytes, written, bytes.get_size() - written));
                                    return;
                                }
                            } catch (error) {
                                // Cancel close so a partial replacement is not committed.
                                const cancelled = new Gio.Cancellable();
                                cancelled.cancel();
                                output.close_async(GLib.PRIORITY_DEFAULT, cancelled, (output, result) => {
                                    try { output.close_finish(result); } catch { /* Original write error is reported below. */ }
                                    finish(error);
                                });
                                return;
                            }
                            writeNext();
                        });
                    };
                    // GBytes owns its backing memory across the asynchronous call.
                    writeChunk(GLib.Bytes.new(new TextEncoder().encode(chunk.value)));
                };
                writeNext();
            });
    }
}
