import {matches, prune, parseRules, MAX_ENTRIES} from '../lib/model.js';
function assert(value, message) { if (!value) throw new Error(message); }
const now = Date.now();
const entry = {appKey: 'id:printer', title: 'Complete', time: now};
assert(matches({appKey: entry.appKey, kind: 'app'}, entry), 'app match');
assert(!matches({appKey: 'id:other', kind: 'app'}, entry), 'isolate sources');
assert(matches({appKey: entry.appKey, kind: 'title', title: 'Complete'}, entry), 'title match');
assert(!matches({appKey: entry.appKey, kind: 'title', title: 'Error'}, entry), 'keep other titles');
assert(!matches({appKey: entry.appKey, kind: 'app', enabled: false}, entry), 'resume');
assert(prune([{time: now - 25 * 3600000}, entry], 24, now).length === 1, 'expiry');
assert(prune(Array.from({length: 10100}, () => entry), 24, now).length === MAX_ENTRIES, 'limit');
assert(parseRules('[]').length === 0, 'rules');
let rejected = false;
try { parseRules('[{}]'); } catch { rejected = true; }
assert(rejected, 'invalid rules rejected');
print('model: 9 checks passed');
const bodyEntry = {...entry, body: 'バックアップ完了\nFiles: 123'};
for (const kind of ['body', 'body-contains']) {
    const rule = {id: kind, appKey: entry.appKey, kind,
        body: kind === 'body' ? bodyEntry.body : 'バックアップ完了'};
    assert(matches(rule, bodyEntry), `${kind} matches`);
    assert(!matches(rule, {...bodyEntry, appKey: 'id:other'}), `${kind} source isolation`);
    assert(!matches({...rule, enabled: false}, bodyEntry), `${kind} resume`);
    assert(parseRules(JSON.stringify([rule])).length === 1, `${kind} parses`);
}
assert(!matches({appKey: entry.appKey, kind: 'body', body: 'バックアップ完了'}, bodyEntry), 'exact is not substring');
assert(!matches({appKey: entry.appKey, kind: 'body-contains', body: 'files'}, bodyEntry), 'case sensitive');
assert(matches({appKey: entry.appKey, kind: 'body-contains', body: 'Files: 123'}, bodyEntry), 'literal punctuation');
for (const body of ['', '   ', '\n', 'x'.repeat(4097)]) {
    let invalid = false;
    try { parseRules(JSON.stringify([{id: 'invalid', appKey: entry.appKey, kind: 'body-contains', body}])); }
    catch { invalid = true; }
    assert(invalid, 'reject empty/oversized substring');
}
print('body rules: passed matching, source isolation, resume, validation');

const {desktopIdFor} = await import('../lib/navigation.js');
assert(desktopIdFor({appKey: 'id:sample'}) === 'sample.desktop', 'old application entry fallback');
assert(desktopIdFor({appKey: 'name:sample'}) === null, 'do not guess from display name');
assert(desktopIdFor({appKey: 'id:sample', desktopId: '/tmp/sample.desktop'}) === null, 'reject absolute desktop path');
assert(desktopIdFor({appKey: 'id:sample', desktopId: '../sample.desktop'}) === null, 'reject traversal');
assert(desktopIdFor({appKey: 'id:sample', desktopId: 'sample.desktop'}) === 'sample.desktop', 'persisted application id');
print('navigation ids: passed persistence, fallback and path validation');

assert(prune([{time: now}, {time: now - 1000}], 24, now)[0].time === now - 1000, 'backfilled history is chronological');

const {contentHash} = await import('../lib/content.js');
const longBody = 'x'.repeat(4096) + 'tail';
const full = {appKey:'id:long', title:'title', body:longBody, bodyHash:contentHash(longBody)};
assert(!matches({appKey:full.appKey,kind:'body',body:longBody.slice(0,4096)}, full), 'old prefix rule is not full equality');
assert(matches({appKey:full.appKey,kind:'body',body:longBody.slice(0,4096),bodyHash:contentHash(longBody)}, full), 'hash rule matches full body');
assert(!matches({appKey:full.appKey,kind:'body',body:longBody.slice(0,4096),bodyHash:contentHash(longBody+'changed')}, full), 'hash rule distinguishes hidden suffix');
assert(matches({appKey:full.appKey,kind:'body-contains',body:'tail'}, full), 'partial match includes omitted suffix');
print('full text matching: passed exact hashes, legacy exact rules and suffix substrings');
