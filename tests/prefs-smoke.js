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
const {default: Preferences} = await import(`file://${temp}/prefs.js`);
const window = new Adw.PreferencesWindow();
new Preferences().fillPreferencesWindow(window);
function descendants(widget) {
    const result = [widget];
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling())
        result.push(...descendants(child));
    return result;
}
let widgets = descendants(window);
const action = widgets.find(w => w instanceof Gtk.Button && w.label === '同じタイトル');
if (!action) throw new Error('history action not found');
action.emit('clicked');
if (JSON.parse(testSettings.get_string('rules')).length !== 1)
    throw new Error('rule not saved from history');
widgets = descendants(window);
const toggle = widgets.find(w => w instanceof Adw.SwitchRow);
if (!toggle) throw new Error('rule toggle not found');
toggle.active = false;
if (JSON.parse(testSettings.get_string('rules'))[0].enabled !== false)
    throw new Error('rule not disabled');
const findButton = label => descendants(window).find(w => w instanceof Gtk.Button && w.label === label);
findButton('同じ本文').emit('clicked');
let rules = JSON.parse(testSettings.get_string('rules'));
if (!rules.some(r => r.kind === 'body' && typeof r.body === 'string'))
    throw new Error('exact body rule not saved');
let phrase = descendants(window).find(w => w instanceof Adw.EntryRow);
if (findButton('語句を追加').sensitive) throw new Error('empty phrase enabled');
phrase.text = '   ';
if (findButton('語句を追加').sensitive) throw new Error('blank phrase enabled');
phrase.text = '特定の語句';
findButton('語句を追加').emit('clicked');
rules = JSON.parse(testSettings.get_string('rules'));
if (!rules.some(r => r.kind === 'body-contains' && r.body === '特定の語句'))
    throw new Error('phrase not saved');
const bodyToggle = descendants(window).find(w => w instanceof Adw.SwitchRow &&
    w.subtitle === '本文に含む語句：特定の語句');
bodyToggle.active = false;
if (JSON.parse(testSettings.get_string('rules')).find(r => r.kind === 'body-contains').enabled)
    throw new Error('body rule resume failed');
print('PASS: preferences exact body, phrase input validation, saved rules and resume');
const historyPath = `${GLib.get_user_data_dir()}/notification-journal/history.json`;
const [, beforeHistory] = Gio.File.new_for_path(historyPath).load_contents(null);
const oldRules = JSON.parse(testSettings.get_string('rules'));
// Delete a disabled rule and retain the others, including their enabled states.
const disabledRow = descendants(window).find(w => w instanceof Adw.SwitchRow &&
    w.subtitle === '本文に含む語句：特定の語句');
const remove = descendants(disabledRow).find(w => w instanceof Gtk.Button && w.label === '削除');
remove.emit('clicked');
let remaining = JSON.parse(testSettings.get_string('rules'));
if (JSON.stringify(remaining) !== JSON.stringify(oldRules.filter(r => r.kind !== 'body-contains')))
    throw new Error('delete modified unrelated rules');
// Delete all remaining rules (including an enabled rule).
while ((remaining = JSON.parse(testSettings.get_string('rules'))).length)
    findButton('削除').emit('clicked');
if (!descendants(window).some(w => w instanceof Adw.ActionRow && w.title === 'サプレス条件はありません'))
    throw new Error('empty rules state missing');
const [, afterHistory] = Gio.File.new_for_path(historyPath).load_contents(null);
if (new TextDecoder().decode(beforeHistory) !== new TextDecoder().decode(afterHistory))
    throw new Error('deleting rules altered notification history');
print('PASS: delete disabled/enabled rules, preserve other rules and history, empty state');
window.emit('close-request');
window.destroy();
print('PASS: preferences history action, rule persistence, resume toggle');
