import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {HistoryWriter, readHistory, fitHistory, MAX_HISTORY_BYTES} from '../lib/storage.js';
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const entries = Array.from({length:6000}, (_,i) => ({id:`large-${i}`,time:Date.now(),appKey:'name:test',app:'test',title:'あ'.repeat(4096),body:'あ'.repeat(4096)}));
const bytes = text => new TextEncoder().encode(text).length;
const original = JSON.stringify({version:1,entries});
assert(bytes(original) > MAX_HISTORY_BYTES, 'reproduce oversized history');
const fitted = fitHistory(entries);
assert(bytes(fitted.serialized) <= MAX_HISTORY_BYTES, 'UTF-8 capacity bound');
assert(fitted.entries.length < entries.length && fitted.entries.at(-1).id === entries.at(-1).id, 'keep newest records');
const directory = GLib.dir_make_tmp('notification-journal-storage-test.XXXXXX');
const file = Gio.File.new_for_path(`${directory}/history.json`);
GLib.file_set_contents(file.get_path(), original);
assert(readHistory(file).length === fitted.entries.length, 'legacy oversized file can be recovered');
const errors = [];
const writer = new HistoryWriter(e=>errors.push(e),file);
const retained = writer.save(entries);
while(writer.writing || writer.timer) await new Promise(resolve=>GLib.timeout_add(GLib.PRIORITY_DEFAULT,10,()=>{resolve();return GLib.SOURCE_REMOVE;}));
assert(!errors.length, 'write succeeds');
assert(file.query_info('standard::size',0,null).get_size() <= MAX_HISTORY_BYTES,'written file can be read at next startup');
assert(readHistory(file).length === retained.length, 'round trip without startup failure');
for (const budget of [26,60,100,200])
    assert(bytes(fitHistory([{id:'one'},{id:'two'}],budget).serialized) <= budget,'boundary byte budget');
print('storage: passed large multibyte history, UTF-8 byte bounds, legacy recovery and round trip');

// Count actual writes: a burst must coalesce, and identical snapshots must not write.
let writes = 0;
const batchFile = Gio.File.new_for_path(`${directory}/batch.json`);
const countedFile = {
    get_parent: () => batchFile.get_parent(),
    replace_async(...args) { writes++; batchFile.replace_async(...args); },
};
const batched = new HistoryWriter(e => errors.push(e), countedFile);
const burst = [];
for (let i = 0; i < 100; i++) {
    burst.push({...entries[0], id: `burst-${i}`, title: 'short', body: ''});
    batched.save(burst);
}
assert(writes === 0, 'burst is deferred');
while (batched.timer || batched.writing)
    await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => { resolve(); return GLib.SOURCE_REMOVE; }));
assert(writes === 1 && readHistory(batchFile).length === 100, '100 captures coalesced into one complete write');
batched.save(burst);
assert(!batched.timer && writes === 1, 'unchanged snapshots do not schedule writes');
batched.save([...burst, {...burst[0], id: 'final'}]);
batched.flush();
assert(!batched.timer && writes === 2, 'stop flush starts pending write');
while (batched.writing)
    await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => { resolve(); return GLib.SOURCE_REMOVE; }));
assert(readHistory(batchFile).length === 101 && !errors.length, 'flush keeps latest entries');
print('storage: passed burst coalescing, unchanged snapshot skip and stop flush');

// Simulate short writes to verify that the remaining bytes are retried.
let shortWrites = 0;
const shortFile = Gio.File.new_for_path(`${directory}/short.json`);
const shortWriter = new HistoryWriter(e => errors.push(e), {
    get_parent: () => shortFile.get_parent(),
    replace_async(...args) {
        const callback = args.pop();
        shortFile.replace_async(...args, (file, result) => callback({
            replace_finish(result) {
                const stream = file.replace_finish(result);
                const original = stream.write_bytes_async.bind(stream);
                stream.write_bytes_async = (bytes, ...rest) => {
                    shortWrites++;
                    original(GLib.Bytes.new_from_bytes(bytes, 0, Math.min(32, bytes.get_size())), ...rest);
                };
                return stream;
            },
        }, result));
    },
});
shortWriter.save([burst[0]]);
shortWriter.flush();
while (shortWriter.writing)
    await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => { resolve(); return GLib.SOURCE_REMOVE; }));
assert(shortWrites > 1 && readHistory(shortFile)[0].id === burst[0].id && !errors.length, `partial writes preserve complete JSON (writes=${shortWrites}, errors=${errors.map(e => e.message)})`);
print('storage: passed partial write continuation');
shortWriter.stop();
assert(shortWriter.lastEntries === null, 'stopped idle writer releases retained entries');

// A failed replacement must preserve the previous complete file and allow retry.
let failWrite = true;
const failureErrors = [];
const retryWriter = new HistoryWriter(e => failureErrors.push(e), {
    get_parent: () => shortFile.get_parent(),
    replace_async(...args) {
        const callback = args.pop();
        shortFile.replace_async(...args, (file, result) => callback({
            replace_finish(result) {
                const stream = file.replace_finish(result);
                if (failWrite) {
                    const original = stream.write_bytes_finish.bind(stream);
                    stream.write_bytes_finish = result => { original(result); throw new Error('Simulated write failure'); };
                }
                return stream;
            },
        }, result));
    },
});
const retryEntries = [{...burst[0], id: 'retry'}];
retryWriter.save(retryEntries);
retryWriter.flush();
while (retryWriter.writing)
    await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => { resolve(); return GLib.SOURCE_REMOVE; }));
assert(failureErrors.length === 1 && readHistory(shortFile)[0].id === burst[0].id, 'failed write preserves old complete file');
failWrite = false;
retryWriter.save(retryEntries);
retryWriter.flush();
while (retryWriter.writing)
    await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => { resolve(); return GLib.SOURCE_REMOVE; }));
assert(readHistory(shortFile)[0].id === 'retry', 'unchanged snapshot can retry after failure');
print('storage: passed failed replacement preservation and retry');
