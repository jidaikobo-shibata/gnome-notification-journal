import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {matches, prune, parseRules, MAX_TEXT} from './lib/model.js';
import {readHistory} from './lib/storage.js';

export default class JournalPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        window.set_default_size(820, 720);
        const settings = this.getSettings();
        const historyPage = new Adw.PreferencesPage({title: '通知履歴', icon_name: 'document-open-recent-symbolic'});
        const rulesPage = new Adw.PreferencesPage({title: 'サプレス', icon_name: 'notifications-disabled-symbolic'});
        const optionsPage = new Adw.PreferencesPage({title: '保存設定', icon_name: 'preferences-system-symbolic'});
        window.add(historyPage);
        window.add(rulesPage);
        window.add(optionsPage);
        const toolbar = new Adw.PreferencesGroup({
            description: 'クリックしても記録は消えません。サプレス中も保存します。履歴の本文はローカルに平文で保存されます。',
        });
        const search = new Gtk.SearchEntry({placeholder_text: '発信元・タイトル・本文を検索', hexpand: true});
        search.update_property([Gtk.AccessibleProperty.LABEL], ['通知履歴を検索']);
        toolbar.add(search);
        const refresh = new Gtk.Button({label: '更新', halign: Gtk.Align.END});
        toolbar.add(refresh);
        historyPage.add(toolbar);
        let historyGroup = null;
        let rulesGroup = null;
        let lastSnapshot = '';
        let entries = [];
        let currentRules = () => parseRules(settings.get_string('rules'));
        const writeRules = rules => settings.set_string('rules', JSON.stringify(rules));
        const addRule = (entry, kind, body = entry.body) => {
            if (kind === 'body-contains' && (!body.trim() || body.length > MAX_TEXT))
                return;
            const rules = currentRules();
            const existing = rules.find(r => r.appKey === entry.appKey && r.kind === kind &&
                (kind === 'app' || (kind === 'title' ? r.title === entry.title : r.body === body)));
            if (existing)
                existing.enabled = true;
            else
                rules.push({id: GLib.uuid_string_random(), enabled: true,
                    appKey: entry.appKey, app: entry.app, kind, title: entry.title,
                    ...(['body', 'body-contains'].includes(kind) ? {body} : {})});
            writeRules(rules);
        };
        const button = (label, action) => {
            const widget = new Gtk.Button({label, valign: Gtk.Align.CENTER});
            widget.connect('clicked', action);
            return widget;
        };
        const renderHistory = () => {
            if (historyGroup)
                historyPage.remove(historyGroup);
            const query = search.text.toLocaleLowerCase();
            const visible = entries.filter(e =>
                `${e.app}\n${e.title}\n${e.body}`.toLocaleLowerCase().includes(query)).reverse();
            historyGroup = new Adw.PreferencesGroup({title: `通知 ${visible.length}件`,
                description: visible.length > 100 ? '最新100件を表示しています。検索で絞り込めます。' : ''});
            historyPage.add(historyGroup);
            const rules = currentRules();
            for (const entry of visible.slice(0, 100)) {
                const time = GLib.DateTime.new_from_unix_local(Math.floor(entry.time / 1000)).format('%m/%d %H:%M:%S');
                // Only our field labels use markup; notification content stays literal.
                const fieldLabel = label => `<span size="small" alpha="65%">${label}：</span>`;
                const row = new Adw.ExpanderRow({
                    title: fieldLabel('タイトル') + GLib.markup_escape_text(entry.title || '（なし）', -1),
                    subtitle: GLib.markup_escape_text(
                        `発信元：${entry.app} · 受信日時：${time}${entry.suppressed ? ' · 受信時サプレス' : ''}`, -1),
                    use_markup: true,
                });
                const body = new Gtk.Label({
                    label: fieldLabel('本文') + GLib.markup_escape_text(entry.body || '（なし）', -1),
                    use_markup: true,
                    wrap: true, selectable: true, xalign: 0, margin_top: 12,
                    margin_bottom: 12, margin_start: 12, margin_end: 12});
                row.add_row(body);
                const actions = new Adw.ActionRow({title: '以後のバナーと通知音を抑える',
                    subtitle: rules.some(r => matches(r, entry)) ? '現在サプレス対象です。解除は「サプレス」タブから。' : `発信元の識別子：${entry.appKey}`,
                    use_markup: false});
                actions.add_suffix(button('同じタイトル', () => addRule(entry, 'title')));
                actions.add_suffix(button('発信元すべて', () => addRule(entry, 'app')));
                row.add_row(actions);
                const exactBody = new Adw.ActionRow({title: '本文の完全一致',
                    subtitle: '同じ発信元で、上の本文全体が一致する通知を抑えます。'});
                exactBody.add_suffix(button('同じ本文', () => addRule(entry, 'body')));
                row.add_row(exactBody);
                const phrase = new Adw.EntryRow({title: '本文に含む語句（同じ発信元）'});
                const addPhrase = button('語句を追加', () => addRule(entry, 'body-contains', phrase.text));
                addPhrase.sensitive = false;
                addPhrase.tooltip_text = `1〜${MAX_TEXT}文字の語句を入力してください（空白のみは不可）`;
                phrase.connect('notify::text', () => {
                    addPhrase.sensitive = phrase.text.trim().length > 0 && phrase.text.length <= MAX_TEXT;
                });
                phrase.add_suffix(addPhrase);
                row.add_row(phrase);
                historyGroup.add(row);
            }
            if (!visible.length)
                historyGroup.add(new Adw.ActionRow({title: '記録された通知はありません',
                    subtitle: '拡張を有効にした後に届いた通知から記録します。'}));
        };
        const renderRules = () => {
            if (rulesGroup)
                rulesPage.remove(rulesGroup);
            rulesGroup = new Adw.PreferencesGroup({title: 'サプレス条件',
                description: 'スイッチをオフにすると、以後の表示を再開します。「削除」は条件自体を消します。通知履歴は消えません。標準の通知設定は変更しません。重要な通知も条件に一致すれば対象です。本文の語句は大文字・小文字や空白を区別します。'});
            rulesPage.add(rulesGroup);
            const rules = currentRules();
            for (const rule of rules) {
                const row = new Adw.SwitchRow({title: `発信元：${rule.app || rule.appKey}`,
                    subtitle: rule.kind === 'app' ? 'この発信元のすべての通知' :
                        rule.kind === 'title' ? `タイトル完全一致：${rule.title}` :
                            rule.kind === 'body' ? `本文完全一致：${rule.body || '（本文なし）'}` :
                                `本文に含む語句：${rule.body}`,
                    subtitle_lines: 0,
                    active: rule.enabled !== false, use_markup: false});
                row.connect('notify::active', () => {
                    const updated = currentRules();
                    const target = updated.find(r => r.id === rule.id);
                    if (target) {
                        target.enabled = row.active;
                        writeRules(updated);
                    }
                });
                const remove = button('削除', () => {
                    writeRules(currentRules().filter(r => r.id !== rule.id));
                });
                remove.add_css_class('destructive-action');
                remove.update_property([Gtk.AccessibleProperty.LABEL],
                    [`${row.title}、${row.subtitle}の条件を削除`]);
                row.add_suffix(remove);
                rulesGroup.add(row);
            }
            if (!rules.length)
                rulesGroup.add(new Adw.ActionRow({title: 'サプレス条件はありません',
                    subtitle: '通知履歴を開き、対象の通知から追加できます。'}));
        };
        const load = (force = false) => {
            try {
                const next = prune(readHistory(), settings.get_int('retention-hours'));
                const snapshot = JSON.stringify(next);
                if (force || snapshot !== lastSnapshot) {
                    lastSnapshot = snapshot;
                    entries = next;
                    renderHistory();
                }
            } catch (e) {
                if (historyGroup)
                    historyPage.remove(historyGroup);
                historyGroup = new Adw.PreferencesGroup({title: '履歴を読み込めません', description: e.message});
                historyPage.add(historyGroup);
            }
        };
        const options = new Adw.PreferencesGroup({title: '履歴の保存',
            description: '最大2,000件。保存期間を過ぎた記録は、拡張の動作中に削除します。無効化中は記録・定期削除を行いません。'});
        const hours = new Adw.SpinRow({title: '保存期間（時間）',
            adjustment: new Gtk.Adjustment({lower: 1, upper: 168, step_increment: 1}),
            value: settings.get_int('retention-hours')});
        hours.connect('notify::value', () => settings.set_int('retention-hours', Math.round(hours.value)));
        options.add(hours);
        optionsPage.add(options);
        search.connect('search-changed', renderHistory);
        refresh.connect('clicked', () => load(true));
        const changed = settings.connect('changed', () => {
            renderRules();
            load(true);
        });
        renderRules();
        load(true);
        const timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
            load();
            return GLib.SOURCE_CONTINUE;
        });
        window.connect('close-request', () => {
            GLib.source_remove(timer);
            settings.disconnect(changed);
            return false;
        });
    }
}
