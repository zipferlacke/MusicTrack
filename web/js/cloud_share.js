import {CloudError} from "./cloud.js";
import {t} from "./i18n.js";

/**
 * Öffentliche Freigabe-Links von Google Drive, HiDrive und OneDrive. Die lassen sich nur lesen, die Anfragen macht api/share.php.
 * Links von Nextcloud sind normales WebDAV und stehen in cloud.js.
 *
 * In der Datenbank liegt so ein Zugang wie jeder andere: root ist der Link mit „/“ am Ende, base der gewählte Ordner darin.
 */
const PROVIDERS = {
    google:{label:"Google Drive", hosts:["drive.google.com"], hasPassword:false},
    hidrive:{label:"HiDrive", hosts:["my.hidrive.com", "hidrive.strato.com", "www.hidrive.strato.com", "hidrive.ionos.com", "www.hidrive.ionos.com"], hasPassword:true},
    onedrive:{label:"OneDrive", hosts:["1drv.ms", "onedrive.live.com"], hasPassword:false},
};

/** @param {string} host @returns {string|undefined} Dienst mit eigenen Freigabe-Links */
export const shareHost = (host) => providerAt(host);
const providerAt = (host) => Object.keys(PROVIDERS).find(name => PROVIDERS[name].hosts.includes(host));

/**
 * Erkennt am Link, von welchem Dienst er ist
 * @param {URL} link
 * @returns {{provider:string, label:string, hasPassword:boolean, root:string, user:string}|null} null = keiner von diesen, vielleicht Nextcloud
 */
export function readShareLink(link){
    if(link.hostname.endsWith(".sharepoint.com")) throw new Error(t("cloud.share_business"));
    const provider = providerAt(link.hostname);
    if(!provider) return null;
    const result = {provider, ...PROVIDERS[provider], user:""};
    const path = link.pathname;
    if(provider == "google"){
        if(/\/file\/|^\/uc$/.test(path)) throw new Error(t("cloud.share_only_file"));
        const id = path.match(/\/folders\/([\w-]{10,})/)?.[1] ?? link.searchParams.get("id");
        if(!/^[\w-]{10,}$/.test(id ?? "")) throw new Error(t("cloud.no_share_link"));
        // Ältere Ordner öffnet Google nur mit diesem Zusatz
        return {...result, root:`https://drive.google.com/drive/folders/${id}/`, user:link.searchParams.get("resourcekey") ?? ""};
    }
    if(provider == "hidrive"){
        if(path.startsWith("/lnk/")) throw new Error(t("cloud.share_only_file"));
        const id = path.match(/^\/share\/([\w.-]+)/)?.[1];
        if(!id) throw new Error(t("cloud.no_share_link"));
        return {...result, root:`https://my.hidrive.com/share/${id}/`};
    }
    // Die lange Adresse aus der Adresszeile enthält die Freigabe nicht immer
    if(link.hostname != "1drv.ms") throw new Error(t("cloud.share_short_link"));
    if(!/^\/f\/|^\/[a-z]\/[cs]\//.test(path)) throw new Error(t("cloud.no_share_link"));
    if(!path.startsWith("/f/")) throw new Error(t("cloud.share_only_file"));
    return {...result, root:`https://1drv.ms${path.replace(/\/+$/, "")}/`};
}

/** @param {import("./cloud.js").Cloud} cloud @returns {string|undefined} undefined = WebDAV */
export const shareProvider = ({type, root}) => type == "share" && root ? providerAt(new URL(root).hostname) : undefined;

/** @returns {string} Link, wie man ihn einfügen würde */
export const shareLink = ({root, user}) => root.replace(/\/$/, "") + (user ? `?resourcekey=${user}` : "");

/**
 * Was von einer Freigabe schon bekannt ist. Die Dienste arbeiten mit Ids, die App mit Pfaden.
 * @type {Map<string, {token:string, ids:Map<string, string>}>}
 */
const known = new Map();
function memoryOf({root, password=""}){
    const key = `${root} ${password}`;
    if(!known.has(key)) known.set(key, {token:"", ids:new Map([["", ""]])});
    return known.get(key);
}

async function request(cloud, action, id){
    const provider = shareProvider(cloud);
    const memory = memoryOf(cloud);
    const link = shareLink(cloud);
    const response = await fetch("./api/share.php", {
        method:"POST",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({provider, action, id, token:memory.token, key:cloud.user, password:cloud.password ?? "", share:provider == "onedrive" ? link : new URL(cloud.root).pathname.split("/").filter(Boolean).at(-1)})
    });
    if(response.ok) return response;
    const {error} = await response.json().catch(() => ({}));
    if(!error) throw new Error(t("common.error_code", {code:response.status}));
    const problem = new CloudError(error);
    if(problem.code == "denied") problem.message = PROVIDERS[provider].hasPassword ? t("cloud.share_password_wrong") : t("cloud.share_private");
    throw problem;
}

/** Merkt sich die Ids. Mancher Dienst erlaubt „/“ im Namen und zwei gleiche Namen in einem Ordner */
async function readFolder(cloud, path){
    const memory = memoryOf(cloud);
    const {entries, token} = await (await request(cloud, "list", await idOf(cloud, path))).json();
    memory.token = token;
    const names = new Set();
    return entries.map(entry => {
        const clean = entry.name.replaceAll("/", "-");
        const [, start, end] = entry.isFolder ? [null, clean, ""] : clean.match(/^(.*?)(\.[^.]*)?$/s);
        let name = clean;
        for(let number = 2; names.has(name); number++) name = `${start} (${number})${end ?? ""}`;
        names.add(name);
        const full = path ? `${path}/${name}` : name;
        memory.ids.set(full, entry.id);
        return {...entry, name, path:full, fileId:entry.id};
    });
}

/** Id zu einem Pfad von ganz oben. Nach einem Neustart geht es dafür von oben Ordner für Ordner hinunter */
async function idOf(cloud, path){
    const {ids} = memoryOf(cloud);
    if(!ids.has(path)) await readFolder(cloud, path.split("/").slice(0, -1).join("/"));
    if(!ids.has(path)) throw new CloudError("Ordner oder Datei nicht gefunden");
    return ids.get(path);
}

/**
 * @param {import("./cloud.js").Cloud} cloud
 * @param {string} path von ganz oben
 * @returns {Promise<import("./cloud.js").CloudEntry[]>}
 */
export const listShare = readFolder;

/** @param {string} path von ganz oben @returns {Promise<ArrayBuffer>} */
export async function downloadShare(cloud, path){
    return await (await request(cloud, "file", await idOf(cloud, path))).arrayBuffer();
}
