import {downloadShare, listShare, readShareLink, shareLink, shareProvider} from "./cloud_share.js";
import {compareNames, t, translateError} from "./i18n.js";
import {isMusicFile} from "./import_files.js";
import {callNative, fromBase64, isNative, toBase64} from "./native.js";

/** Tiefer verschachtelte Ordner werden nicht durchsucht */
const MAX_DEPTH = 5;
const MAX_FOLDERS = 200;
/** So viele Ordner hintereinander dürfen ausfallen, danach gilt die ganze Cloud als nicht erreichbar */
const MAX_FAILED = 3;
/** So viele Ordner werden gleichzeitig gelesen */
const PARALLEL = 4;

export const CLOUD_TYPES = {
    nextcloud:{needs:["user", "password"]},
    share:{needs:["sharePassword"]},
    hidrive:{needs:["user", "password"]},
    webdav:{needs:["user", "password"]},
};

/**
 * @typedef {{id?:number, offline?:string[], offlineGot?:string[], name:string, type:string, root?:string, base:string, user:string, password:string, mode?:"read"|"sync"}} Cloud
 *      offline, offlineGot: siehe cloud_local.js, nur auf diesem Gerät
 *      root: ganz oben in der Cloud, base: der gewählte Ordner darin. mode sync = MusicTrack gleicht den Ordner ab und schreibt hinein
 * @typedef {{path:string, name:string, folders:string[], etag:string, size:number}} CloudFile
 * @typedef {{path:string, name:string, isFolder:boolean, etag:string, fileId:string, modified:number, size:number}} CloudEntry
 */

/**
 * Baut aus den Eingaben einen Zugang
 * @param {{type:string, name:string, server?:string, link?:string, user?:string, password?:string, sharePassword?:string, path?:string}} input
 * @returns {Cloud}
 */
export function createCloud(input){
    const text = (value) => String(value ?? "").trim();
    const url = (value) => {
        const address = /^https?:\/\//i.test(value) ? value : `https://${value}`;
        const parsed = new URL(address);
        if(parsed.protocol != "https:") throw new Error(t("cloud.needs_https"));
        return parsed;
    };
    const mode = input.mode === "sync" ? "sync" : "read";
    const folder = encodePath(text(input.path));
    const place = (address) => {
        const root = `${address.replace(/\/+$/, "")}/`;
        return {root, base:folder ? `${root}${folder}/` : root, mode};
    };

    if(input.type == "share"){
        const link = url(text(input.link));
        const other = readShareLink(link);
        // Dort lässt sich nur lesen
        if(other) return {name:text(input.name) || other.label, type:input.type, ...place(other.root), mode:"read", user:other.user, password:other.hasPassword ? text(input.sharePassword) : ""};
        const match = link.pathname.match(/^(.*?)(?:\/index\.php)?\/s\/([A-Za-z0-9]+)/);
        if(!match) throw new Error(t("cloud.no_share_link"));
        return {name:text(input.name) || link.hostname, type:input.type, ...place(`${link.origin}${match[1]}/public.php/webdav/`), user:match[2], password:text(input.sharePassword)};
    }
    const user = text(input.user);
    const password = String(input.password ?? "");
    if(input.type == "hidrive"){
        return {name:text(input.name) || "HiDrive", type:input.type, ...place(`https://webdav.hidrive.${/strato/i.test(input.server) ? "strato" : "ionos"}.com`), user, password};
    }
    const server = url(text(input.server));
    // Wer die Adresse aus dem Browser kopiert, hat oft noch /apps/files dahinter
    const root = `${server.origin}${server.pathname}`.replace(/\/(index\.php\/)?(apps|login)(\/.*)?$/, "");
    const base = input.type == "nextcloud" && !root.includes("/remote.php/") ? `${root.replace(/\/+$/, "")}/remote.php/dav/files/${encodeURIComponent(user)}` : root;
    return {name:text(input.name) || server.hostname, type:input.type, ...place(base), user, password};
}

/**
 * Gegenstück zu createCloud: füllt das Formular zum Bearbeiten. Das Passwort bleibt draußen
 * @param {Cloud} cloud
 */
export function cloudInput(cloud){
    const {name, type, base, user, mode="read"} = cloud;
    // Zugänge aus älteren Fassungen kennen root noch nicht
    const nextcloud = `/remote.php/dav/files/${encodeURIComponent(user)}/`;
    const at = type == "nextcloud" ? base.indexOf(nextcloud) : -1;
    const root = cloud.root ?? (at >= 0 ? base.slice(0, at + nextcloud.length) : type == "hidrive" ? `${new URL(base).origin}/` : base);
    const path = cloudPath({root, base});
    if(shareProvider({type, root})) return {type, name, path, mode, link:shareLink({root, user})};
    if(type == "share") return {type, name, path, mode, link:root.replace(/\/public\.php\/webdav\/$/, `/s/${user}`)};
    return {type, name, user, path, mode, server:at >= 0 ? base.slice(0, at) : root};
}

/** Meldungen von api/webdav.php und der nativen App, auf die reagiert wird. Dort stehen sie fest auf Deutsch */
const CODES = {
    "Zugang abgelehnt":"denied",
    "Ordner oder Datei nicht gefunden":"missing",
    "Gibt es schon":"exists",
    "Der Ordner darüber fehlt":"no_parent",
    "Datei wurde inzwischen geändert":"changed",
};

/** @property {string} code siehe CODES, sonst leer */
export class CloudError extends Error{
    constructor(message){
        super(translateError(message));
        this.code = CODES[message] ?? "";
    }
}

/** Die einzige Cloud, in die MusicTrack schreibt */
export const isSynced = (cloud) => cloud.mode === "sync";

/**
 * Zugriff auf die Cloud. Die native App fragt sie direkt, der Browser über api/webdav.php.
 * @param {"PROPFIND"|"GET"|"PUT"|"MKCOL"|"MOVE"|"DELETE"} method
 * @param {string} url
 * @param {Cloud} cloud
 * @param {{body?:Uint8Array, etag?:string, target?:string}} [options]
 * @returns {Promise<Uint8Array>} bei PUT das neue ETag
 */
async function request(method, url, cloud, {body, etag="", target=""}={}){
    const {user, password} = cloud;
    if(!["PROPFIND", "GET"].includes(method) && !isSynced(cloud)) throw new Error("Diese Cloud ist nur zum Lesen");
    if(isNative){
        const data = await callNative("webdav", {method, url, user, password, body:body && toBase64(body), etag, target}).catch(error => {throw new CloudError(String(error?.message ?? error))});
        return fromBase64(data);
    }

    const response = await fetch("./api/webdav.php", {
        method:"POST",
        headers:{
            "Content-Type":"application/octet-stream",
            "X-Dav-Method":method,
            "X-Dav-Url":url,
            ...(user ? {"X-Dav-Auth":toBase64(new TextEncoder().encode(`${user}:${password}`))} : {}),
            ...(etag ? {"X-Dav-Etag":etag} : {}),
            ...(target ? {"X-Dav-Target":target} : {})
        },
        body
    });
    if(!response.ok){
        const {error} = await response.json().catch(() => ({}));
        throw error ? new CloudError(error) : new Error(t("common.error_code", {code:response.status}));
    }
    return new Uint8Array(await response.arrayBuffer());
}

/** @param {string} path "Ordner/Datei.mxl" */
const encodePath = (path) => path.split("/").filter(Boolean).map(encodeURIComponent).join("/");
/** Adresse von einem Pfad unterhalb vom gewählten Ordner */
const urlOf = (cloud, path) => cloud.base + encodePath(path);

/**
 * Liest die Antwort auf PROPFIND
 * @param {string} xml
 * @param {string} folder Pfad vom abgefragten Ordner
 * @returns {{self:CloudEntry|null, entries:CloudEntry[]}}
 */
export function parseListing(xml, folder=""){
    const document = new DOMParser().parseFromString(xml, "application/xml");
    if(document.querySelector("parsererror")) throw new Error(t("cloud.bad_answer"));
    const text = (element, name) => element.getElementsByTagNameNS("*", name)[0]?.textContent ?? "";
    const all = [...document.getElementsByTagNameNS("DAV:", "response")].map(entry => {
        // Manche Server schreiben „@“ als %40, andere nicht. Verglichen werden deshalb die einzelnen Namen
        const parts = new URL(text(entry, "href").trim(), "https://cloud/").pathname.split("/").filter(Boolean).map(decodeURIComponent);
        return {
            depth:parts.length,
            name:parts.at(-1) ?? "",
            isFolder:entry.getElementsByTagNameNS("DAV:", "collection").length > 0,
            etag:(text(entry, "getetag") || text(entry, "getlastmodified")).replace(/^W\//, "").replaceAll('"', ""),
            fileId:text(entry, "fileid"),
            modified:Date.parse(text(entry, "getlastmodified")) || 0,
            size:Number(text(entry, "getcontentlength")) || 0
        };
    });
    // Der Ordner selbst steht mit in der Liste, eine Ebene höher als sein Inhalt
    const top = Math.min(...all.map(({depth}) => depth));
    const self = all.find(({depth}) => depth == top) ?? null;
    const entries = all.filter(({depth, name}) => depth == top + 1 && name && name != "." && name != "..")
        .map(entry => ({...entry, path:folder ? `${folder}/${entry.name}` : entry.name}));
    return {self, entries};
}

/**
 * Inhalt von einem Ordner
 * @param {Cloud} cloud
 * @param {string} [path]
 */
export async function listFolder(cloud, path=""){
    if(shareProvider(cloud)){
        const start = cloudPath(cloud);
        const entries = await listShare(cloud, fromTop(cloud, path));
        return {self:null, entries:entries.map(entry => ({...entry, path:start ? entry.path.slice(start.length + 1) : entry.path}))};
    }
    const url = path ? `${urlOf(cloud, path)}/` : cloud.base;
    return parseListing(new TextDecoder().decode(await request("PROPFIND", url, cloud)), path);
}

/**
 * Nextcloud und ownCloud verraten sich in status.php, auch ohne Anmeldung
 * @param {URL} url
 * @returns {Promise<boolean|null>} null = der Server antwortet nicht
 */
export async function isNextcloud({origin, pathname}){
    try{
        const answer = await request("GET", `${origin}${pathname.replace(/\/+$/, "")}/status.php`, {user:"", password:""});
        return "versionstring" in JSON.parse(new TextDecoder().decode(answer));
    }catch(error){
        return error instanceof SyntaxError || ["denied", "missing"].includes(error.code) ? false : null;
    }
}

/**
 * Prüft nur, ob der Zugang stimmt. Fragt dafür einmal den gewählten Ordner ab, ohne zu suchen
 * @param {Cloud} cloud
 */
export async function checkCloud(cloud){
    await listFolder(cloud);
}

/** Dieselbe Cloud, aber von ganz oben, um andere Ordner anzusehen. Dort wird nie geschrieben */
export const wholeCloud = (cloud) => ({...cloud, base:cloud.root ?? cloud.base, mode:"read"});

/** @returns {string} gewählter Ordner, von ganz oben gesehen */
export const cloudPath = ({root, base}) => root ? base.slice(root.length).split("/").filter(Boolean).map(decodeURIComponent).join("/") : "";

/** Pfad unterhalb vom gewählten Ordner, von ganz oben gesehen */
const fromTop = (cloud, path) => [cloudPath(cloud), path].filter(Boolean).join("/");

/** Was MusicTrack selbst anlegt. „.mtrack“ ist in den meisten Programmen versteckt */
export const DATA_FOLDER = ".mtrack";
export const TRASH_FOLDER = `${DATA_FOLDER}/Papierkorb`;
/** So lange bleibt Gelöschtes im Papierkorb */
export const TRASH_DAYS = 30;
export const CONCERT_FOLDER = "Konzerte-mtrack";
export const isOwnFolder = (path) => path.startsWith(".") || path === CONCERT_FOLDER;

/**
 * Sucht alle Noten in der Cloud, auch in Unterordnern. Mehrere Ordner werden gleichzeitig gelesen
 * @param {Cloud} cloud
 * @param {{onProgress?:(result:CloudIndex)=>void}} [options] bekommt den bisherigen Stand
 * @returns {Promise<CloudIndex>}
 *
 * @typedef {{files:CloudFile[], folders:string[], read:Set<string>, skipped:string[], limited:boolean, done:boolean}} CloudIndex
 *      read: Ordner, deren Inhalt bekannt ist; skipped: Unterordner, die nicht geantwortet haben; limited: es gab mehr als MAX_FOLDERS
 */
export async function listCloud(cloud, {onProgress}={}){
    const index = {files:[], folders:[], read:new Set(), skipped:[], limited:false, done:false};
    let failed = 0;
    const {limited} = await walk([""], async (path) => {
        let entries;
        try{
            ({entries} = await listFolder(cloud, path));
            failed = 0;
        }catch(error){
            // Ein einzelner Unterordner (z.B. ein externer Speicher) soll nicht alles verhindern
            if(path == "" || ++failed >= MAX_FAILED) throw error;
            index.skipped.push(path);
            return [];
        }
        const folders = entries.filter(({isFolder, path}) => isFolder && !isOwnFolder(path)).map(({path}) => path);
        index.files.push(...entries.filter(({isFolder, name}) => !isFolder && isMusicFile(name)).map(toFile));
        index.folders.push(...folders);
        index.read.add(path);
        onProgress?.(index);
        return folders;
    }, {maxFolders:MAX_FOLDERS, maxDepth:MAX_DEPTH});
    return Object.assign(index, {limited, done:true});
}

/** @param {CloudEntry} entry @returns {CloudFile} */
export const toFile = ({path, name, etag, size}) => ({path, name, folders:path.split("/").slice(0, -1), etag, size});

/**
 * Geht Ordner für Ordner durch, mehrere gleichzeitig
 * @param {string[]} start
 * @param {(path:string)=>Promise<string[]>} visit liefert die Unterordner
 * @param {{signal?:AbortSignal, maxFolders:number, maxDepth:number}} limits
 * @returns {Promise<{limited:boolean}>} limited = es gab mehr, als erlaubt ist
 */
export async function walk(start, visit, {signal, maxFolders, maxDepth}){
    const queue = [...start];
    const running = new Set();
    let count = 0;
    let limited = false;
    while(running.size > 0 || queue.length > 0){
        signal?.throwIfAborted();
        while(queue.length > 0 && running.size < PARALLEL){
            const path = queue.shift();
            if(++count > maxFolders || path.split("/").filter(Boolean).length >= maxDepth){
                limited = true;
                continue;
            }
            const task = visit(path).then(folders => {queue.push(...folders)}).finally(() => running.delete(task));
            task.catch(() => {});
            running.add(task);
        }
        if(running.size > 0) await Promise.race(running);
    }
    return {limited};
}

/**
 * Lädt eine Datei
 * @param {Cloud} cloud
 * @param {{path:string, name:string}} file
 * @returns {Promise<File>}
 */
export async function downloadFile(cloud, file){
    if(shareProvider(cloud)) return new File([await downloadShare(cloud, fromTop(cloud, file.path))], file.name);
    return new File([await request("GET", urlOf(cloud, file.path), cloud)], file.name);
}

/**
 * Schreibt eine Datei. Fehlt der Ordner darüber, wird er angelegt.
 * @param {Cloud} cloud
 * @param {string} path
 * @param {string|ArrayBuffer|Uint8Array} data
 * @param {string} [etag] Fassung, die ersetzt werden darf. Leer = die Datei darf es noch nicht geben
 * @returns {Promise<string>} neues ETag
 */
export async function uploadFile(cloud, path, data, etag=""){
    const body = typeof data == "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
    const answer = await withParent(cloud, path, () => request("PUT", urlOf(cloud, path), cloud, {body, etag}));
    const newEtag = new TextDecoder().decode(answer);
    if(newEtag) return newEtag;
    const parent = path.split("/").slice(0, -1).join("/");
    return (await listFolder(cloud, parent)).entries.find(entry => entry.path === path)?.etag ?? "";
}

/** Verschiebt eine Datei oder einen Ordner. Am Ziel darf noch nichts liegen */
export async function moveEntry(cloud, from, to){
    await withParent(cloud, to, () => request("MOVE", urlOf(cloud, from), cloud, {target:urlOf(cloud, to)}));
}

/** Löscht endgültig. Der Server lässt das nur im Papierkorb zu */
export async function deleteTrashed(cloud, path){
    await request("DELETE", urlOf(cloud, path), cloud);
}

/** Legt einen Ordner samt den Ordnern darüber an. Gibt es ihn schon, ist das auch gut */
export async function createFolder(cloud, path){
    if(!path) return;
    try{
        await withParent(cloud, path, () => request("MKCOL", `${urlOf(cloud, path)}/`, cloud));
    }catch(error){
        if(error.code !== "exists") throw error;
    }
}

async function withParent(cloud, path, action){
    try{
        return await action();
    }catch(error){
        const parent = path.split("/").slice(0, -1).join("/");
        if(!parent || !["no_parent", "missing"].includes(error.code)) throw error;
        await createFolder(cloud, parent);
        return await action();
    }
}

/**
 * Ist eine Datei aus der Cloud schon in der App?
 * @param {CloudFile} file Pfad von ganz oben in der Cloud
 * @param {number} cloudId
 * @param {{id:number, source:object|null, fileName:string, fileSize:number}[]} sheets
 * @returns {{state:"new"|"changed"|"known", sheetId?:number}}
 */
export function fileState(file, cloudId, sheets){
    const versions = sheets.filter(({source}) => source?.cloudId === cloudId && source.path === file.path);
    const current = versions.find(({source}) => source.etag === file.etag);
    if(current) return {state:"known", sheetId:current.id};
    if(versions.length > 0) return {state:"changed", sheetId:versions[0].id};
    // Auf einem anderen Gerät geholt und hierher synchronisiert: gleicher Name und gleiche Größe.
    // Der Name allein reicht nicht, „Flöte.mxl“ gibt es in vielen Ordnern
    const same = sheets.find(({fileName, fileSize}) => fileSize > 0 && fileSize === file.size && fileName === file.name);
    return same ? {state:"known", sheetId:same.id} : {state:"new"};
}
