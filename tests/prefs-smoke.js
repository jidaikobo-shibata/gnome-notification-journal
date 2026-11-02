import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
Adw.init();
const project = ARGV[0];
const schemaSource = Gio.SettingsSchemaSource.new_from_directory(`${project}/schemas`,
    Gio.SettingsSchemaSource.get_default(), false);
globalThis.testSettings = new Gio.Settings({
    settings_schema: schemaSource.lookup('org.gnome.shell.extensions.notification-journal', false),
});
const [, bytes] = Gio.File.new_for_path(`${project}/prefs.js`).load_contents(null);
const source = new TextDecoder().decode(bytes).replace(
    /import \{ExtensionPreferences\} from [^;]+;/,
    'class ExtensionPreferences { getSettings() { return globalThis.testSettings; } }');
const temp = GLib.dir_make_tmp('notification-journal-prefs.XXXXXX');
Gio.File.new_for_path(`${temp}/lib`).make_symbolic_link(`${project}/lib`, null);
GLib.file_set_contents(`${temp}/prefs.js`, source);
const {default: Preferences, HistoryRow} = await import(`file://${temp}/prefs.js`);
const window = new Adw.PreferencesWindow();
new Preferences().fillPreferencesWindow(window);
function descendants(widget) {
    const result = [widget];
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling())
        result.push(...descendants(child));
    return result;
}

// Allow the preferences process to discover the Shell's live actions.
const wait = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms,
    () => { resolve(); return GLib.SOURCE_REMOVE; }));
await wait(250);
const navigationRow = descendants(window).find(w => w instanceof HistoryRow &&
    w.title.includes('navigation fixture'));
if (!navigationRow) throw new Error('navigation fixture not present');
const navButtons = descendants(navigationRow).filter(w => w instanceof Gtk.Button);
const appOpen = navButtons.find(w => w.label === 'アプリを開く');
const nativeOpen = navButtons.find(w => w.label === '通知を開く');
if (!appOpen || !nativeOpen) throw new Error('navigation buttons missing');
appOpen.emit('clicked');
nativeOpen.emit('clicked');
for (let i = 0; i < 20; i++) {
    if (GLib.file_test(`${GLib.get_user_state_dir()}/app-opened`, GLib.FileTest.EXISTS) &&
        GLib.file_test(`${GLib.get_user_state_dir()}/notification-opened`, GLib.FileTest.EXISTS)) break;
    await wait(100);
}
if (!GLib.file_test(`${GLib.get_user_state_dir()}/app-opened`, GLib.FileTest.EXISTS) ||
    !GLib.file_test(`${GLib.get_user_state_dir()}/notification-opened`, GLib.FileTest.EXISTS))
    throw new Error('navigation did not reach application/native target');
const {readHistory} = await import(`file://${project}/lib/storage.js`);
if (!readHistory().some(e => e.title === 'navigation fixture')) throw new Error('navigation removed history');
print('PASS: preferences launches application and original notification; history retained');
const findButton = label => descendants(window).find(w => w instanceof Gtk.Button && w.label === label);
const combo = () => descendants(window).find(w => w instanceof Adw.ComboRow);
const phrase = () => descendants(window).find(w => w instanceof Adw.EntryRow);
const savedRules = () => JSON.parse(testSettings.get_string('rules'));
const assert = (ok, text) => { if (!ok) throw new Error(text); };
assert(combo().selected === 0, 'initial placeholder');
assert(!findButton('抑止条件の保存').sensitive && !phrase().visible, 'initial save disabled / phrase hidden');
combo().selected = 2;
assert(savedRules().length === 0, 'selection must not save');
assert(findButton('抑止条件の保存').sensitive && !phrase().visible, 'title selection');
findButton('抑止条件の保存').emit('clicked');
assert(savedRules().length === 1 && savedRules()[0].kind === 'title', 'save title');
const legacyRules = savedRules();
delete legacyRules[0].titleHash;
testSettings.set_string('rules', JSON.stringify(legacyRules));
findButton('抑止条件の保存').emit('clicked');
assert(savedRules().length === 1 && savedRules()[0].titleHash?.length === 64,
    're-saving legacy exact rule upgrades hash without duplicates');
let toggle = descendants(window).find(w => w instanceof Adw.SwitchRow);
toggle.active = false;
assert(savedRules()[0].enabled === false, 'toggle off');
combo().selected = 3;
assert(savedRules().length === 1, 'body selection must not save');
findButton('抑止条件の保存').emit('clicked');
assert(savedRules().some(r => r.kind === 'body'), 'save exact body');
assert(savedRules().find(r => r.kind === 'body').bodyHash?.length === 64, 'exact body rule stores full text hash');
combo().selected = 4;
assert(phrase().visible && !findButton('抑止条件の保存').sensitive, 'substring requires phrase');
phrase().text = '   ';
assert(!findButton('抑止条件の保存').sensitive, 'blank phrase rejected');
phrase().text = '特定の語句';
assert(findButton('抑止条件の保存').sensitive && savedRules().length === 2, 'typing must not save');
const search = descendants(window).find(w => w instanceof Gtk.SearchEntry);
search.emit('search-changed');
assert(combo().selected === 4 && phrase().text === '特定の語句', 'search rerender retains draft');
combo().selected = 1;
assert(!phrase().visible, 'phrase hidden for other kinds');
combo().selected = 4;
findButton('抑止条件の保存').emit('clicked');
assert(savedRules().some(r => r.kind === 'body-contains' && r.body === '特定の語句'), 'save substring');
// Re-saving must not duplicate a rule.
findButton('抑止条件の保存').emit('clicked');
assert(savedRules().length === 3, 'deduplicate save');
combo().selected = 1;
findButton('抑止条件の保存').emit('clicked');
assert(savedRules().some(r => r.kind === 'app'), 'save source rule');
const bodyToggle = descendants(window).find(w => w instanceof Adw.SwitchRow &&
    w.subtitle === '本文に含む語句：特定の語句');
bodyToggle.active = false;
assert(!savedRules().find(r => r.kind === 'body-contains').enabled, 'resume body rule');
print('PASS: dropdown selection/typing never saves; four rule types, validation, draft retention, deduplication, toggles');
search.text = 'NO_MATCH_NOTIFICATION_JOURNAL_TEST';
await wait(300);
assert(!descendants(window).some(w => w instanceof HistoryRow), 'incremental search filters without a button');
search.text = '';
await wait(300);
assert(descendants(window).some(w => w instanceof HistoryRow), 'clearing search restores entries');
assert(!findButton('更新'), 'refresh button removed');
print('PASS: incremental search and clear without refresh button');

const historyPath = `${GLib.get_user_data_dir()}/notification-journal/history.json`;
const [, beforeHistory] = Gio.File.new_for_path(historyPath).load_contents(null);
const oldRules = savedRules();
const disabledRow = descendants(window).find(w => w instanceof Adw.SwitchRow &&
    w.subtitle === '本文に含む語句：特定の語句');
const remove = descendants(disabledRow).find(w => w instanceof Gtk.Button && w.label === '削除');
remove.emit('clicked');
assert(JSON.stringify(savedRules()) === JSON.stringify(oldRules.filter(r => r.kind !== 'body-contains')),
    'delete preserves other rules');
while (savedRules().length)
    findButton('削除').emit('clicked');
assert(descendants(window).some(w => w instanceof Adw.ActionRow && w.title === '保存された抑止条件はありません'),
    'empty state');
const [, afterHistory] = Gio.File.new_for_path(historyPath).load_contents(null);
assert(new TextDecoder().decode(beforeHistory) === new TextDecoder().decode(afterHistory), 'history preserved');
print('PASS: delete enabled/disabled rules, preserve other rules and history, empty state');
// Exercise real ComboRow activation even when no screenshot output is requested.
{
    descendants(window).find(w => w instanceof HistoryRow).expanded = true;
    combo().selected = 4;
    phrase().text = 'バックアップ';
    window.present();
    const loop = new GLib.MainLoop(null, false);
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => { loop.quit(); return GLib.SOURCE_REMOVE; });
    loop.run();
    const paintable = new Gtk.WidgetPaintable({widget: window});
    const snapshot = new Gtk.Snapshot();
    paintable.snapshot(snapshot, window.get_width(), window.get_height());
    const texture = window.get_renderer().render_texture(snapshot.to_node(), null);
    if (GLib.getenv('JOURNAL_TEST_SCREENSHOT'))
        texture.save_to_png(GLib.getenv('JOURNAL_TEST_SCREENSHOT'));
    combo().emit('activate');
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => { loop.quit(); return GLib.SOURCE_REMOVE; });
    loop.run();
    const popup = descendants(combo()).find(w => w instanceof Gtk.Popover && w.visible);
    assert(popup, 'choice popup opened');
    const labels = descendants(popup).filter(w => w instanceof Gtk.Label &&
        w.label.startsWith('同じ発信元'));
    assert(labels.length === 4, 'all popup choices present');
    assert(labels.every(w => !w.get_layout().is_ellipsized()), 'popup choices not ellipsized');
    const popupPaintable = new Gtk.WidgetPaintable({widget: popup});
    const popupSnapshot = new Gtk.Snapshot();
    popupPaintable.snapshot(popupSnapshot, popup.get_width(), popup.get_height());
    const popupTexture = popup.get_native().get_renderer().render_texture(popupSnapshot.to_node(), null);
    if (GLib.getenv('JOURNAL_TEST_SCREENSHOT'))
        popupTexture.save_to_png(GLib.getenv('JOURNAL_TEST_SCREENSHOT') + '.popup.png');
    popup.popdown();
    print('PASS: opened popup shows all four full labels without ellipsis');

}
window.present();
await wait(250);
const copyRow = descendants(window).find(w => w instanceof HistoryRow);
assert(copyRow && !copyRow.activatable && !copyRow.selectable, 'notification header does not activate on text clicks');
const headerLabels = descendants(copyRow).filter(w => w instanceof Gtk.Label && w.selectable);
for (const prefix of ['発信元：', 'タイトル：', '発信元の識別子：', '受信日時：'])
    assert(headerLabels.some(w => w.get_text().startsWith(prefix)), `selectable header field: ${prefix}`);
const dateLabel = headerLabels.find(w => w.get_text().startsWith('受信日時：'));
copyRow.expanded = false;
dateLabel.grab_focus();
dateLabel.select_region('受信日時：'.length, -1);
const dateSelection = dateLabel.get_selection_bounds();
dateLabel.emit('copy-clipboard');
const clipboard = window.get_clipboard();
const copied = await new Promise((resolve, reject) => clipboard.read_text_async(null, (source, result) => {
    try { resolve(source.read_text_finish(result)); } catch (error) { reject(error); }
}));
assert(copied === dateLabel.get_text().slice('受信日時：'.length), 'copy only date/time to clipboard');
assert(!copyRow.expanded, 'copy does not expand notification');
const [, copyBytes] = Gio.File.new_for_path(historyPath).load_contents(null);
const copyHistory = JSON.parse(new TextDecoder().decode(copyBytes));
copyHistory.entries.push({...copyHistory.entries.at(-1), id: 'copy-refresh', title: 'copy refresh', time: Date.now()});
GLib.file_set_contents(historyPath, JSON.stringify(copyHistory));
await wait(4000);
assert(dateLabel.get_root() === window && JSON.stringify(dateLabel.get_selection_bounds()) === JSON.stringify(dateSelection),
    'automatic refresh preserves selected header text');
const disclosure = descendants(copyRow).find(w => w instanceof Gtk.ToggleButton && w.tooltip_text === '通知の詳細を開く');
assert(disclosure, 'dedicated disclosure button exists');
disclosure.grab_focus();
disclosure.emit('clicked');
assert(copyRow.expanded, 'disclosure opens details');
disclosure.emit('clicked');
assert(!copyRow.expanded, 'disclosure closes details');
disclosure.emit('clicked');
print('PASS: selectable header fields, date-only clipboard, selection survives refresh, dedicated disclosure');
combo().selected = 4;
phrase().text = 'audit editing phrase';
phrase().grab_focus();
await wait(100);
const originalInput = phrase();
originalInput.select_region(1, 5);
const beforeSelection = originalInput.get_selection_bounds();
const auditHistoryFile = Gio.File.new_for_path(historyPath);
const [, auditBytes] = auditHistoryFile.load_contents(null);
const auditHistory = JSON.parse(new TextDecoder().decode(auditBytes));
auditHistory.entries.push({...auditHistory.entries.at(-1), id:'audit-refresh', title:'audit refresh notification', time:Date.now()});
GLib.file_set_contents(historyPath, JSON.stringify(auditHistory));
await wait(4000);
const afterFocus = window.get_focus();
assert(phrase() === originalInput, 'automatic refresh preserves actual input widget');
assert(afterFocus === originalInput || afterFocus?.get_ancestor(Adw.EntryRow.$gtype) === originalInput,
    'automatic refresh preserves input focus');
assert(JSON.stringify(originalInput.get_selection_bounds()) === JSON.stringify(beforeSelection),
    'automatic refresh preserves input selection');
assert(!descendants(window).some(w => w instanceof HistoryRow && w.title.includes('audit refresh notification')),
    'defer history redraw while typing');
// Save remains available without requiring the user to re-focus or retype.
findButton('抑止条件の保存').grab_focus();
await wait(4000);
assert(descendants(window).some(w => w instanceof HistoryRow && w.title.includes('audit refresh notification')),
    'apply deferred update after leaving input');
print('PASS: auto refresh preserves input widget, focus and selection; deferred updates applied after editing');
// Exercise multiple pages and frozen past-page views against the whole history.
const paginationNow = Date.now() - 1000;
const paginationEntries = Array.from({length: 230}, (_, i) => ({
    id: `page-${i}`, time: paginationNow - (229 - i) * 1000,
    appKey: 'name:pagination', app: 'pagination', title: `page item ${i}`, body: '',
}));
const storePageEntries = records => GLib.file_set_contents(historyPath,
    JSON.stringify({version: 1, entries: records}));
storePageEntries(paginationEntries);
await wait(4000);
const pageRows = () => descendants(window).filter(w => w instanceof HistoryRow);
assert(pageRows().length === 100 && pageRows()[0].title.includes('page item 229'), 'first page newest 100');
findButton('次へ').emit('clicked');
assert(pageRows().length === 100 && pageRows()[0].title.includes('page item 129'), 'second page correct range');
storePageEntries([...paginationEntries, {...paginationEntries[0], id: 'page-new', time: Date.now(), title: 'page new arrival'}]);
await wait(4000);
assert(pageRows()[0].title.includes('page item 129'), 'new arrivals do not shift past page');
const incoming = findButton('新着1件 — 最新の履歴を表示');
assert(incoming?.visible, 'new arrival count visible');
findButton('次へ').emit('clicked');
assert(pageRows().length === 30 && !findButton('次へ').sensitive, 'last page size and bound');
incoming.emit('clicked');
assert(pageRows()[0].title.includes('page new arrival'), 'new arrival button returns to latest');
findButton('次へ').emit('clicked');
search.text = 'page item 0';
await wait(300);
assert(pageRows().length === 1 && pageRows()[0].title.includes('page item 0'), 'search includes oldest page and resets page');
assert(descendants(window).some(w => w instanceof Gtk.Label && w.label === '1 / 1ページ'), 'search pagination resets');
search.text = '';
await wait(300);
assert(pageRows().length === 100, 'cleared search returns to first page');
print('PASS: pagination ranges, bounds, whole-history search, stable past page and new arrival navigation');
storePageEntries(auditHistory.entries); // Restore recorder fixtures for final persistence assertions.
const closeLoop = new GLib.MainLoop(null, false);
GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => { closeLoop.quit(); return GLib.SOURCE_REMOVE; });
closeLoop.run();
const controllers = window.observe_controllers();
let closeShortcut = null;
for (let i = 0; i < controllers.get_n_items(); i++) {
    const controller = controllers.get_item(i);
    if (!(controller instanceof Gtk.ShortcutController)) continue;
    for (let j = 0; j < controller.get_n_items(); j++) {
        const shortcut = controller.get_item(j);
        if (shortcut.get_trigger().to_string() === '<Control>w')
            closeShortcut = shortcut;
    }
}
assert(closeShortcut, 'Ctrl+W shortcut registered');
let closeRequested = false;
window.connect('close-request', () => { closeRequested = true; return false; });
closeShortcut.get_action().activate(Gtk.ShortcutActionFlags.EXCLUSIVE, window, null);
assert(closeRequested, 'Ctrl+W action closes preferences');
print('PASS: Ctrl+W binding invokes normal window close');
window.destroy();
