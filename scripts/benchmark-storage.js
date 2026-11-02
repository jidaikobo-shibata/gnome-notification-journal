import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {fitHistory, HistoryWriter} from '../lib/storage.js';
const elapsed = start => ((GLib.get_monotonic_time() - start) / 1000).toFixed(1);
const directory = GLib.dir_make_tmp('notification-journal-benchmark.XXXXXX');
for (const [name, length] of [['typical', 500], ['long', 4096]]) {
    const entries = Array.from({length: 10000}, (_, i) => ({
        id: `bench-${i}`, time: Date.now(), appKey: 'name:benchmark', app: 'benchmark',
        title: 'test notification', body: 'あ'.repeat(length),
    }));
    let start = GLib.get_monotonic_time();
    const fitted = fitHistory(entries);
    const cold = elapsed(start);
    start = GLib.get_monotonic_time();
    for (let i = 0; i < 100; i++) fitHistory(entries);
    const warm = elapsed(start);
    start = GLib.get_monotonic_time();
    const bytes = new TextEncoder().encode(fitted.serialized);
    const serialize = elapsed(start);
    let previousTick = GLib.get_monotonic_time();
    let maxTickGap = 0;
    const heartbeat = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1, () => {
        const now = GLib.get_monotonic_time();
        maxTickGap = Math.max(maxTickGap, (now - previousTick) / 1000);
        previousTick = now;
        return GLib.SOURCE_CONTINUE;
    });
    const writer = new HistoryWriter(e => { throw e; }, Gio.File.new_for_path(`${directory}/${name}.json`));
    writer.save(entries);
    start = GLib.get_monotonic_time();
    writer.flush();
    const flush = elapsed(start);
    while (writer.writing)
        await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => { resolve(); return GLib.SOURCE_REMOVE; }));
    GLib.source_remove(heartbeat);
    print(JSON.stringify({name, retained: fitted.entries.length, MiB: (bytes.length / 1048576).toFixed(1),
        coldFitMs: cold, cachedFit100Ms: warm, serializeEncodeMs: serialize,
        flushDispatchMs: flush, asyncWriteTotalMs: elapsed(start), maxEventLoopGapMs: maxTickGap.toFixed(1)}));
}
print(`Artifacts: ${directory}`);
