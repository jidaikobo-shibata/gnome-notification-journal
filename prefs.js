import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import GioUnix from 'gi://GioUnix';
import Gdk from 'gi://Gdk';
import Gtk from 'gi://Gtk';
import Pango from 'gi://Pango';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {prune, parseRules, MAX_TEXT} from './lib/model.js';
import {readHistory, historyFile} from './lib/storage.js';
import {desktopIdFor, callLive} from './lib/navigation.js';

// A non-activatable header lets text selection and disclosure remain independent.
export const HistoryRow = GObject.registerClass(class HistoryRow extends Gtk.ListBoxRow {
    _init({title, fields, expanded, onExpanded}) {
        super._init({activatable: false, selectable: false});
        this.title = title;
        const card = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
        this.set_child(card);
        const header = new Gtk.Box({spacing: 12, margin_top: 12, margin_bottom: 12,
            margin_start: 12, margin_end: 12});
        card.append(header);
        this._prefix = new Gtk.Box({spacing: 6});
        header.append(this._prefix);
        const text = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 3, hexpand: true});
        header.append(text);
        for (const field of fields) {
            const label = new Gtk.Label({label: field.markup, use_markup: true, selectable: true,
                xalign: 0, wrap: true, wrap_mode: Pango.WrapMode.WORD_CHAR,
                max_width_chars: 60, css_classes: field.secondary ? ['dim-label', 'caption'] : []});
            text.append(label);
        }
        this._suffix = new Gtk.Box({spacing: 6});
        header.append(this._suffix);
        this._toggle = new Gtk.ToggleButton({valign: Gtk.Align.CENTER, css_classes: ['flat']});
        header.append(this._toggle);
        // Adw.ComboRow actions require a Gtk.ListBox parent.
        this._details = new Gtk.ListBox({selection_mode: Gtk.SelectionMode.NONE});
        this._revealer = new Gtk.Revealer({child: this._details});
        card.append(this._revealer);
        this._toggle.connect('toggled', () => {
            const open = this._toggle.active;
            this._revealer.reveal_child = open;
            this._toggle.icon_name = open ? 'pan-down-symbolic' : 'pan-end-symbolic';
            const label = open ? '通知の詳細を閉じる' : '通知の詳細を開く';
            this._toggle.tooltip_text = label;
            this._toggle.update_property([Gtk.AccessibleProperty.LABEL], [label]);
            onExpanded(open);
        });
        // Initialize the accessible name and icon even when initially collapsed.
        this._toggle.icon_name = 'pan-end-symbolic';
        this._toggle.tooltip_text = '通知の詳細を開く';
        this._toggle.update_property([Gtk.AccessibleProperty.LABEL], ['通知の詳細を開く']);
        this.expanded = expanded;
    }

    get expanded() { return this._toggle.active; }
    set expanded(value) { this._toggle.active = value; }
    add_prefix(widget) { this._prefix.append(widget); }
    add_suffix(widget) { this._suffix.append(widget); }
    add_row(widget) { this._details.append(widget); }
});

export default class JournalPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        window.set_default_size(820, 720);
        const shortcuts = new Gtk.ShortcutController({scope: Gtk.ShortcutScope.MANAGED});
        shortcuts.add_shortcut(new Gtk.Shortcut({
            trigger: Gtk.ShortcutTrigger.parse_string('<Control>w'),
            action: Gtk.CallbackAction.new(() => {
                window.close();
                return true;
            }),
        }));
        window.add_controller(shortcuts);
        const settings = this.getSettings();
        const historyPage = new Adw.PreferencesPage({title: '通知履歴', icon_name: 'document-open-recent-symbolic'});
        const rulesPage = new Adw.PreferencesPage({title: '保存された抑止条件', icon_name: 'notifications-disabled-symbolic'});
        const optionsPage = new Adw.PreferencesPage({title: '保存設定', icon_name: 'preferences-system-symbolic'});
        window.add(historyPage);
        window.add(rulesPage);
        window.add(optionsPage);
        const toolbar = new Adw.PreferencesGroup();
        const search = new Gtk.SearchEntry({placeholder_text: '発信元・タイトル・本文を検索', hexpand: true});
        search.update_property([Gtk.AccessibleProperty.LABEL], ['通知履歴を検索']);
        toolbar.add(search);
        historyPage.add(toolbar);
        let historyGroup = null;
        let rulesGroup = null;
        let lastFileTag = null;
        let page = 0;
        let stagedEntries = null;
        const pageSize = 100;
        const pager = new Gtk.Box({spacing: 12, margin_top: 8});
        const previous = new Gtk.Button({label: '前へ'});
        const pageLabel = new Gtk.Label({hexpand: true});
        const nextPage = new Gtk.Button({label: '次へ'});
        pager.append(previous);
        pager.append(pageLabel);
        pager.append(nextPage);
        const pagination = new Adw.PreferencesGroup();
        pagination.add(pager);
        historyPage.add(pagination);
        const appendHistory = group => {
            historyPage.remove(pagination);
            historyPage.add(group);
            historyPage.add(pagination);
        };
        const newEntries = new Gtk.Button({visible: false});
        toolbar.add(newEntries);
        let pendingHistoryRender = false;
        let entries = [];
        const drafts = new Map();
        let liveIds = new Set();
        let closed = false;
        let checkingLive = false;
        let currentRules = () => parseRules(settings.get_string('rules'));
        const writeRules = rules => settings.set_string('rules', JSON.stringify(rules));
        const addRule = (entry, kind, body = entry.body) => {
            if (kind === 'body-contains' && (!body.trim() || body.length > MAX_TEXT))
                return;
            const rules = currentRules();
            const existing = rules.find(r => {
                if (r.appKey !== entry.appKey || r.kind !== kind)
                    return false;
                if (kind === 'app') return true;
                if (kind === 'title')
                    return r.titleHash && entry.titleHash ? r.titleHash === entry.titleHash :
                        !entry.titleTruncated && r.title === entry.title;
                if (kind === 'body' && r.bodyHash && entry.bodyHash)
                    return r.bodyHash === entry.bodyHash;
                return (kind === 'body-contains' || !entry.bodyTruncated) && r.body === body;
            });
            if (existing) {
                existing.enabled = true;
                if (kind === 'title' && entry.titleHash) existing.titleHash = entry.titleHash;
                if (kind === 'body' && entry.bodyHash) existing.bodyHash = entry.bodyHash;
            }
            else
                rules.push({id: GLib.uuid_string_random(), enabled: true,
                    appKey: entry.appKey, app: entry.app, kind, title: entry.title,
                    ...(['body', 'body-contains'].includes(kind) ? {body} : {}),
                    ...(kind === 'title' && entry.titleHash ? {titleHash: entry.titleHash} : {}),
                    ...(kind === 'body' && entry.bodyHash ? {bodyHash: entry.bodyHash} : {})});
            writeRules(rules);
        };
        const button = (label, action) => {
            const widget = new Gtk.Button({label, valign: Gtk.Align.CENTER});
            widget.connect('clicked', action);
            return widget;
        };
        const renderHistory = () => {
            const focus = window.get_focus();
            // Preserve focused editable fields and selectable notification text.
            // Apply deferred updates after focus leaves the field.
            if (historyGroup && focus?.is_ancestor(historyGroup) &&
                (focus.get_ancestor(Adw.EntryRow.$gtype) ||
                    (focus instanceof Gtk.Label && focus.selectable))) {
                pendingHistoryRender = true;
                return;
            }
            pendingHistoryRender = false;
            if (historyGroup)
                historyPage.remove(historyGroup);
            const query = search.text.toLocaleLowerCase();
            const visible = (query ? entries.filter(e =>
                `${e.app}\n${e.title}\n${e.body}`.toLocaleLowerCase().includes(query)) : entries).slice().reverse();
            const pages = Math.max(1, Math.ceil(visible.length / pageSize));
            page = Math.min(page, pages - 1);
            previous.sensitive = page > 0;
            nextPage.sensitive = page < pages - 1;
            pageLabel.label = `${page + 1} / ${pages}ページ`;
            historyGroup = new Adw.PreferencesGroup({title: `通知 ${visible.length}件`,
                description: visible.length ? `${page * pageSize + 1}〜${Math.min((page + 1) * pageSize, visible.length)}件を表示` : ''});
            appendHistory(historyGroup);
            for (const entry of visible.slice(page * pageSize, (page + 1) * pageSize)) {
                const time = GLib.DateTime.new_from_unix_local(Math.floor(entry.time / 1000)).format('%m/%d %H:%M:%S');
                // Escape notification content before adding our presentation markup.
                const fieldLabel = label => `<span size="small" alpha="65%">${label}：</span>`;
                const draft = drafts.get(entry.id) ?? {choice: 0, phrase: '', expanded: false};
                drafts.set(entry.id, draft);
                const row = new HistoryRow({
                    expanded: draft.expanded,
                    onExpanded: expanded => { draft.expanded = expanded; },
                    title: entry.title,
                    fields: [
                        {markup: `<b>発信元：${GLib.markup_escape_text(entry.app, -1)}</b>`},
                        {markup: fieldLabel('タイトル') + GLib.markup_escape_text(entry.title || '（なし）', -1) +
                            (entry.titleTruncated ? '（末尾省略）' : '')},
                        {markup: GLib.markup_escape_text(`発信元の識別子：${entry.appKey}`, -1), secondary: true},
                        {markup: GLib.markup_escape_text(
                            `${entry.timeEstimated ? '補完日時（受信日時不明）' : '受信日時'}：${time}`, -1), secondary: true},
                    ],
                });
                if (entry.suppressed) {
                    row.add_suffix(new Gtk.Label({label: '受信時に抑止',
                        css_classes: ['accent', 'heading'],
                        valign: Gtk.Align.CENTER, margin_start: 12, margin_end: 6}));
                }
                if (entry.recovered) {
                    row.add_suffix(new Gtk.Label({label: '通知センターから補完',
                        css_classes: ['dim-label', 'caption'], valign: Gtk.Align.CENTER,
                        tooltip_text: '受信時の抑止状態は不明です。通知センターに残っていた通知を取り込みました。'}));
                }
                const body = new Gtk.Label({
                    label: fieldLabel('本文') + GLib.markup_escape_text(entry.body || '（なし）', -1) + (entry.bodyTruncated ? '（末尾省略）' : ''),
                    use_markup: true,
                    wrap: true, wrap_mode: Pango.WrapMode.WORD_CHAR, max_width_chars: 70,
                    selectable: true, xalign: 0, margin_top: 12,
                    margin_bottom: 12, margin_start: 12, margin_end: 12});
                row.add_row(body);
                const desktopId = desktopIdFor(entry);
                let appInfo = null;
                try { appInfo = desktopId ? GioUnix.DesktopAppInfo.new(desktopId) : null; }
                catch { /* The application may have been uninstalled. */ }
                const icon = appInfo?.get_icon();
                const sourceIcon = icon
                    ? new Gtk.Image({gicon: icon, pixel_size: 32})
                    : new Gtk.Image({icon_name: 'dialog-information-symbolic', pixel_size: 32});
                sourceIcon.valign = Gtk.Align.CENTER;
                sourceIcon.accessible_role = Gtk.AccessibleRole.PRESENTATION;
                row.add_prefix(sourceIcon);
                const live = liveIds.has(entry.id);
                if (appInfo || live) {
                    const navigation = new Adw.ActionRow({title: '発信元を開く',
                        subtitle: '開いても、この履歴は消えません。'});
                    if (appInfo) {
                        navigation.add_suffix(button('アプリを開く', () => {
                            try {
                                appInfo.launch([], Gdk.Display.get_default().get_app_launch_context());
                            } catch {
                                window.add_toast(new Adw.Toast({title: 'アプリを開けませんでした。'}));
                            }
                        }));
                    }
                    if (live) {
                        const openNotification = button('通知を開く', async () => {
                            openNotification.sensitive = false;
                            try {
                                const opened = await callLive('ActivateNotification', entry.id);
                                if (!opened && !closed)
                                    window.add_toast(new Adw.Toast({title: '元の通知は利用できなくなりました。'}));
                            } catch {
                                if (!closed)
                                    window.add_toast(new Adw.Toast({title: '元の通知は利用できなくなりました。'}));
                            }
                            liveIds.delete(entry.id);
                            if (!closed)
                                load(true);
                        });
                        openNotification.tooltip_text = '元の通知と同じ動作を実行します。通知が残っている間だけ利用できます。';
                        navigation.add_suffix(openNotification);
                    }
                    row.add_row(navigation);
                }
                const kinds = [null, 'app', 'title', 'body', 'body-contains'];
                const choiceFactory = new Gtk.SignalListItemFactory();
                choiceFactory.connect('setup', (_factory, item) => {
                    item.set_child(new Gtk.Label({xalign: 0, wrap: true,
                        wrap_mode: Pango.WrapMode.WORD_CHAR,
                        ellipsize: Pango.EllipsizeMode.NONE, max_width_chars: 24}));
                });
                choiceFactory.connect('bind', (_factory, item) => {
                    item.get_child().label = item.get_item().string;
                });
                const choice = new Adw.ComboRow({
                    title: '以降のバナーとGNOMEの通知音を抑止', title_lines: 0,
                    use_subtitle: true, subtitle_lines: 0,
                    factory: choiceFactory, list_factory: choiceFactory,
                    model: Gtk.StringList.new(['条件を選択', '同じ発信元',
                        '同じ発信元＋タイトルが完全一致', '同じ発信元＋本文が完全一致',
                        '同じ発信元＋本文に語句を含む']),
                    selected: draft.choice,
                });
                row.add_row(choice);
                const phrase = new Adw.EntryRow({title: '本文に含む語句', text: draft.phrase});
                row.add_row(phrase);
                const confirmation = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL,
                    spacing: 12, margin_top: 12, margin_bottom: 12,
                    margin_start: 12, margin_end: 12});
                const preview = new Gtk.Label({wrap: true, wrap_mode: Pango.WrapMode.WORD_CHAR,
                    max_width_chars: 70, xalign: 0, selectable: true});
                confirmation.append(preview);
                const save = button('抑止条件の保存', () => {
                    const kind = kinds[choice.selected];
                    if (!kind || !save.sensitive)
                        return;
                    addRule(entry, kind, kind === 'body-contains' ? phrase.text : entry.body);
                    window.add_toast(new Adw.Toast({title: '保存しました。以後の通知に適用します。'}));
                });
                save.halign = Gtk.Align.END;
                save.add_css_class('suggested-action');
                confirmation.append(save);
                row.add_row(confirmation);
                const updateDraft = () => {
                    draft.choice = choice.selected;
                    draft.phrase = phrase.text;
                    const kind = kinds[choice.selected];
                    choice.tooltip_text = choice.model.get_string(choice.selected);
                    phrase.visible = kind === 'body-contains';
                    save.sensitive = Boolean(kind) && (kind !== 'body-contains' ||
                        (phrase.text.trim().length > 0 && phrase.text.length <= MAX_TEXT));
                    let detail = '';
                    if (kind === 'title')
                        detail = entry.titleTruncated ? 'タイトル全体がこの通知と完全一致する（表示は末尾省略）' :
                            `タイトルが「${entry.title || '（なし）'}」と完全一致する`;
                    else if (kind === 'body')
                        detail = entry.bodyTruncated ? '本文全体がこの通知と完全一致する（表示は末尾省略）' :
                            `本文が「${entry.body || '（なし）'}」と完全一致する`;
                    else if (kind === 'body-contains')
                        detail = `本文に「${phrase.text}」を含む`;
                    preview.label = kind ?
                        `発信元が「${entry.app}」で、${detail || 'すべての'}通知を抑止します。履歴には残ります。` +
                        (kind === 'body-contains' ? `\n大文字・小文字や空白を区別します。1〜${MAX_TEXT}文字（空白のみは不可）。` : '') :
                        '';
                    preview.visible = Boolean(kind);
                };
                choice.connect('notify::selected', updateDraft);
                phrase.connect('notify::text', updateDraft);
                updateDraft();
                historyGroup.add(row);
            }
            if (!visible.length)
                historyGroup.add(new Adw.ActionRow({title: '記録された通知はありません',
                    subtitle: '拡張を有効にした後に届いた通知から記録します。'}));
        };
        const renderRules = () => {
            if (rulesGroup)
                rulesPage.remove(rulesGroup);
            rulesGroup = new Adw.PreferencesGroup({title: '保存された抑止条件',
                description: '保存された条件のどれかに一致すると抑止します。スイッチをオフにすると、その条件による抑止を解除します。「削除」は条件自体を消します。通知履歴は消えません。標準の通知設定は変更しません。重要な通知も条件に一致すれば対象です。本文の語句は大文字・小文字や空白を区別します。'});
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
                rulesGroup.add(new Adw.ActionRow({title: '保存された抑止条件はありません',
                    subtitle: '通知履歴を開き、対象の通知から追加できます。'}));
        };
        const load = (force = false) => {
            try {
                let tag = null;
                try { tag = historyFile().query_info('etag::value', 0, null).get_attribute_string('etag::value'); }
                catch { /* Missing/corrupt history is handled by readHistory. */ }
                if (!force && tag && tag === lastFileTag &&
                    !(stagedEntries ?? entries).some(e => e.time < Date.now() - settings.get_int('retention-hours') * 3600000))
                    return;
                const next = prune(readHistory(), settings.get_int('retention-hours'));
                lastFileTag = tag;
                if (page > 0) {
                    stagedEntries = next;
                    const known = new Set(entries.map(e => e.id));
                    const count = next.filter(e => !known.has(e.id)).length;
                    newEntries.label = count ? `新着${count}件 — 最新の履歴を表示` : '履歴が更新されました — 最新の履歴を表示';
                    newEntries.visible = true;
                } else {
                    entries = next;
                }
                renderHistory();
            } catch (e) {
                if (historyGroup)
                    historyPage.remove(historyGroup);
                historyGroup = new Adw.PreferencesGroup({title: '履歴を読み込めません', description: e.message});
                appendHistory(historyGroup);
            }
        };
        const updateLive = async () => {
            if (checkingLive || closed)
                return;
            checkingLive = true;
            let next = [];
            try { next = await callLive('ListNotifications'); }
            catch { /* Extension disabled or not available: application launch still works. */ }
            checkingLive = false;
            if (closed)
                return;
            const changed = JSON.stringify([...liveIds].sort()) !== JSON.stringify([...next].sort());
            liveIds = new Set(next);
            if (changed)
                renderHistory();
        };
        const options = new Adw.PreferencesGroup({title: '履歴の保存',
            description: '最大10,000件・128MiB（先に上限に達した場合は古い記録から削除）。保存期間を過ぎた記録は、拡張の動作中に削除します。無効化中は記録・定期削除を行いません。'});
        const hours = new Adw.SpinRow({title: '保存期間（時間）',
            adjustment: new Gtk.Adjustment({lower: 1, upper: 168, step_increment: 1}),
            value: settings.get_int('retention-hours')});
        hours.connect('notify::value', () => settings.set_int('retention-hours', Math.round(hours.value)));
        options.add(hours);
        optionsPage.add(options);
        const applyStaged = () => {
            if (stagedEntries) entries = stagedEntries;
            stagedEntries = null;
            newEntries.visible = false;
        };
        const showPage = () => {
            renderHistory();
            // Reading the next page starts at its first notification.
            const scroller = pagination.get_ancestor(Gtk.ScrolledWindow.$gtype);
            scroller?.get_vadjustment().set_value(0);
        };
        previous.connect('clicked', () => {
            page = Math.max(0, page - 1);
            if (page === 0) applyStaged();
            showPage();
        });
        nextPage.connect('clicked', () => { page++; showPage(); });
        newEntries.connect('clicked', () => { page = 0; applyStaged(); renderHistory(); });
        search.connect('search-changed', () => { page = 0; applyStaged(); renderHistory(); });
        const changed = settings.connect('changed', () => {
            renderRules();
            load(true);
        });
        renderRules();
        load(true);
        updateLive();
        const timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
            load();
            if (pendingHistoryRender)
                renderHistory();
            updateLive();
            return GLib.SOURCE_CONTINUE;
        });
        window.connect('close-request', () => {
            closed = true;
            GLib.source_remove(timer);
            settings.disconnect(changed);
            return false;
        });
    }
}
