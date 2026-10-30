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
window.emit('close-request');
window.destroy();
print('PASS: preferences history action, rule persistence, resume toggle');
