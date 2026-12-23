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
    nextcloud:{label:t("cloud.types.nextcloud"), needs:["server", "user", "password", "path"]},
    share:{label:t("cloud.types.share"), needs:["link", "sharePassword"]},
    hidrive:{label:"IONOS HiDrive", needs:["user", "password", "path"]},
    webdav:{label:t("cloud.types.webdav"), needs:["server", "user", "password", "path"]},
};

/**
 * @typedef {{id?:number, name:string, type:string, base:string, user:string, password:string}} Cloud
 * @typedef {{path:string, name:string, folders:string[], etag:string, size:number}} CloudFile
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
    const folder = text(input.path).split("/").filter(Boolean).map(encodeURIComponent).join("/");
    const join = (base) => `${base.replace(/\/+$/, "")}/${folder ? `${folder}/` : ""}`;

    if(input.type == "share"){
        const link = url(text(input.link));
        const match = link.pathname.match(/^(.*?)(?:\/index\.php)?\/s\/([A-Za-z0-9]+)/);
        if(!match) throw new Error(t("cloud.no_share_link"));
        return {name:text(input.name) || link.hostname, type:input.type, base:`${link.origin}${match[1]}/public.php/webdav/`, user:match[2], password:text(input.sharePassword)};
    }
    const user = text(input.user);
    const password = String(input.password ?? "");
    if(input.type == "hidrive"){
        return {name:text(input.name) || "HiDrive", type:input.type, base:join("https://webdav.hidrive.ionos.com"), user, password};
    }
    const server = url(text(input.server));
    // Wer die Adresse aus dem Browser kopiert, hat oft noch /apps/files dahinter
    const root = `${server.origin}${server.pathname}`.replace(/\/(index\.php\/)?(apps|login)(\/.*)?$/, "");
    const base = input.type == "nextcloud" && !root.includes("/remote.php/") ? `${root.replace(/\/+$/, "")}/remote.php/dav/files/${encodeURIComponent(user)}` : root;
    return {name:text(input.name) || server.hostname, type:input.type, base:join(base), user, password};
}

/**
 * Lesender Zugriff. Die native App fragt die Cloud direkt, der Browser über api/webdav.php.
 * @param {"PROPFIND"|"GET"} method
 * @param {string} url
 * @param {Cloud} cloud
 * @returns {Promise<Uint8Array>}
 */
async function request(method, url, {user, password}){
    if(isNative) {
        const data = await callNative("webdav", {method, url, user, password}).catch(error => {throw new Error(translateError(String(error?.message ?? error)))});
        return fromBase64(data);
    }

    const response = await fetch("./api/webdav.php", {
        method:"POST",
        headers:{
            "X-Dav-Method":method,
            "X-Dav-Url":url,
            ...(user ? {"X-Dav-Auth":toBase64(new TextEncoder().encode(`${user}:${password}`))} : {})
        }
    });
    if(!response.ok){
        const {error} = await response.json().catch(() => ({}));
        throw new Error(error ? translateError(error) : t("common.error_code", {code:response.status}));
    }
    return new Uint8Array(await response.arrayBuffer());
}

/**
 * Liest die Antwort auf PROPFIND
 * @returns {{url:string, isFolder:boolean, etag:string, size:number}[]}
 */
export function parseListing(xml, base){
    const document = new DOMParser().parseFromString(xml, "application/xml");
    if(document.querySelector("parsererror")) throw new Error(t("cloud.bad_answer"));
    const text = (element, name) => element.getElementsByTagNameNS("DAV:", name)[0]?.textContent ?? "";
    return [...document.getElementsByTagNameNS("DAV:", "response")].map(entry => ({
        url:new URL(text(entry, "href").trim(), base).href,
        isFolder:entry.getElementsByTagNameNS("DAV:", "collection").length > 0,
        etag:(text(entry, "getetag") || text(entry, "getlastmodified")).replace(/^W\//, "").replaceAll('"', ""),
        size:Number(text(entry, "getcontentlength")) || 0
    }));
}

/**
 * Gegenstück zu createCloud: füllt das Formular zum Bearbeiten. Das Passwort bleibt draußen
 * @param {Cloud} cloud
 */
export function cloudInput({name, type, base, user}){
    if(type == "share") return {type, name, link:base.replace(/\/public\.php\/webdav\/$/, `/s/${user}`)};
    const folder = (from) => base.slice(from).split("/").filter(Boolean).map(decodeURIComponent).join("/");
    if(type == "hidrive") return {type, name, user, path:folder(new URL(base).origin.length)};
    const root = `/remote.php/dav/files/${encodeURIComponent(user)}/`;
    const at = type == "nextcloud" ? base.indexOf(root) : -1;
    if(at < 0) return {type, name, user, server:base};
    const path = folder(at + root.length);
    return {type, name, user, server:base.slice(0, at), path};
}

const listFolder = async (cloud, url) => parseListing(new TextDecoder().decode(await request("PROPFIND", url, cloud)), url);

/**
 * Prüft nur, ob der Zugang stimmt. Fragt dafür einmal den gewählten Ordner ab, ohne zu suchen
 * @param {Cloud} cloud
 */
export async function checkCloud(cloud){
    await listFolder(cloud, cloud.base);
}

/**
 * Sucht alle Noten in der Cloud, auch in Unterordnern. Mehrere Ordner werden gleichzeitig gelesen
 * @param {Cloud} cloud
 * @param {{signal?:AbortSignal, onProgress?:(folders:number, files:number)=>void}} [options]
 * @returns {Promise<{files:CloudFile[], skipped:string[], limited:boolean}>}
 *      skipped: Unterordner, die nicht geantwortet haben; limited: es gab mehr Ordner als MAX_FOLDERS
 */
export async function listCloud(cloud, {signal, onProgress}={}){
    const root = new URL(cloud.base);
    const files = [];
    const queue = [{url:root.href, depth:0}];
    const seen = new Set();
    const skipped = [];
    const parts = (url) => url.slice(root.href.length).split("/").filter(Boolean).map(decodeURIComponent);
    let failed = 0;
    let read = 0;

    const visit = async ({url, depth}) => {
        let entries;
        try{
            entries = await listFolder(cloud, url);
            failed = 0;
        }catch(error){
            // Ein einzelner Unterordner (z.B. ein externer Speicher) soll nicht alles verhindern
            if(depth == 0 || ++failed >= MAX_FAILED) throw error;
            skipped.push(parts(url).join("/"));
            return;
        }
        for(const entry of entries){
            // Nur, was wirklich unter dem gewählten Ordner liegt
            if(!entry.url.startsWith(root.href) || entry.url.replace(/\/$/, "") === url.replace(/\/$/, "")) continue;
            const names = parts(entry.url);
            if(entry.isFolder){
                const next = entry.url.replace(/\/?$/, "/");
                if(depth + 1 < MAX_DEPTH && !seen.has(next)) queue.push({url:next, depth:depth+1});
            }else if(isMusicFile(names.at(-1))){
                files.push({path:names.join("/"), url:entry.url, name:names.at(-1), folders:names.slice(0, -1), etag:entry.etag, size:entry.size});
            }
        }
        onProgress?.(++read, files.length);
    };

    const running = new Set();
    while(running.size > 0 || (queue.length > 0 && seen.size < MAX_FOLDERS)){
        signal?.throwIfAborted();
        while(queue.length > 0 && running.size < PARALLEL && seen.size < MAX_FOLDERS){
            const folder = queue.shift();
            if(seen.has(folder.url)) continue;
            seen.add(folder.url);
            const task = visit(folder).finally(() => running.delete(task));
            task.catch(() => {});
            running.add(task);
        }
        if(running.size > 0) await Promise.race(running);
    }
    return {files:files.sort((a, b) => compareNames(a.path, b.path)), skipped, limited:queue.length > 0};
}

/**
 * Lädt eine Datei
 * @param {Cloud} cloud
 * @param {CloudFile} file
 * @returns {Promise<File>}
 */
export async function downloadFile(cloud, file){
    return new File([await request("GET", file.url, cloud)], file.name);
}

/**
 * Vergleicht mit den lokalen Stücken
 * @param {CloudFile} file
 * @param {number} cloudId
 * @param {{source:object|null}[]} sheets
 * @returns {"new"|"changed"|"known"}
 */
export function fileState(file, cloudId, sheets){
    const versions = sheets.filter(({source}) => source?.cloudId === cloudId && source.path === file.path);
    if(versions.length == 0) return "new";
    return versions.some(({source}) => source.etag === file.etag) ? "known" : "changed";
}
