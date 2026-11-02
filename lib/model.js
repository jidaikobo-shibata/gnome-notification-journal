export const MAX_ENTRIES = 10000;
export const MAX_TEXT = 4096;

export function matches(rule, entry) {
    return rule.enabled !== false && rule.appKey === entry.appKey &&
        (rule.kind === 'app' ||
            (rule.kind === 'title' && (rule.titleHash ? rule.titleHash === entry.titleHash : rule.title === entry.title)) ||
            (rule.kind === 'body' && (rule.bodyHash ? rule.bodyHash === entry.bodyHash : rule.body === entry.body)) ||
            (rule.kind === 'body-contains' && typeof rule.body === 'string' &&
                rule.body.trim().length > 0 && entry.body.includes(rule.body)));
}

export function prune(entries, hours, now = Date.now()) {
    return entries.filter(e => Number.isFinite(e.time) &&
        e.time >= now - hours * 3600000 && e.time <= now)
        .sort((a, b) => a.time - b.time)
        .slice(-MAX_ENTRIES);
}

export function parseRules(text) {
    const rules = JSON.parse(text);
    if (!Array.isArray(rules) || rules.some(r =>
        !r || typeof r.id !== 'string' || typeof r.appKey !== 'string' ||
        !['app', 'title', 'body', 'body-contains'].includes(r.kind) ||
        (r.kind === 'title' && typeof r.title !== 'string') ||
        (r.titleHash !== undefined && (typeof r.titleHash !== 'string' || !/^[a-f0-9]{64}$/.test(r.titleHash))) ||
        (r.bodyHash !== undefined && (typeof r.bodyHash !== 'string' || !/^[a-f0-9]{64}$/.test(r.bodyHash))) ||
        (['body', 'body-contains'].includes(r.kind) &&
            (typeof r.body !== 'string' || r.body.length > MAX_TEXT)) ||
        (r.kind === 'body-contains' && !r.body.trim())))
        throw new Error('Invalid suppression rules');
    return rules;
}
