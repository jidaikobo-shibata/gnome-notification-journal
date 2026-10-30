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
assert(prune(Array.from({length: 2100}, () => entry), 24, now).length === MAX_ENTRIES, 'limit');
assert(parseRules('[]').length === 0, 'rules');
let rejected = false;
try { parseRules('[{}]'); } catch { rejected = true; }
assert(rejected, 'invalid rules rejected');
print('model: 9 checks passed');
