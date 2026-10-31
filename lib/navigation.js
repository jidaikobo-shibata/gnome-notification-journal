import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const LIVE_PATH = '/org/gnome/Shell/Extensions/NotificationJournal';
export const LIVE_INTERFACE = 'org.gnome.Shell.Extensions.NotificationJournal';
export const LIVE_XML = `<node><interface name="${LIVE_INTERFACE}">
  <method name="ListNotifications"><arg direction="out" type="as" name="ids"/></method>
  <method name="ActivateNotification"><arg direction="in" type="s" name="id"/>
    <arg direction="out" type="b" name="opened"/></method>
</interface></node>`;

// Desktop IDs only: never accept a command, URI, or arbitrary filesystem path.
export function desktopIdFor(entry) {
    const id = entry.desktopId ?? (entry.appKey.startsWith('id:') ?
        `${entry.appKey.slice(3).replace(/\.desktop$/, '')}.desktop` : null);
    return typeof id === 'string' && id.endsWith('.desktop') &&
        !/[\/\\\x00]/.test(id) ? id : null;
}

export function callLive(method, id = null) {
    return new Promise((resolve, reject) => {
        Gio.DBus.session.call('org.gnome.Shell', LIVE_PATH, LIVE_INTERFACE, method,
            id === null ? null : new GLib.Variant('(s)', [id]), null,
            Gio.DBusCallFlags.NO_AUTO_START, 1500, null, (connection, result) => {
                try { resolve(connection.call_finish(result).deepUnpack()[0]); }
                catch (e) { reject(e); }
            });
    });
}
