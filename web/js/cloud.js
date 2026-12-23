import {compareNames, t, translateError} from "./i18n.js";
import {isMusicFile} from "./import_files.js";
import {callNative, fromBase64, isNative, toBase64} from "./native.js";

/** Tiefer verschachtelte Ordner werden nicht durchsucht */
const MAX_DEPTH = 5;
const MAX_FOLDERS = 200;
/** So viele Ordner hintereinander dürfen ausfallen, danach gilt die ganze Cloud als nicht erreichbar */
const MAX_FAILED = 3;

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
 * Sucht alle Noten in der Cloud, auch in Unterordnern
 * @param {Cloud} cloud
 * @returns {Promise<{files:CloudFile[], skipped:string[]}>} skipped: Unterordner, die nicht geantwortet haben
 */
export async function listCloud(cloud){
    const root = new URL(cloud.base);
    const files = [];
    const queue = [{url:root.href, depth:0}];
    const seen = new Set();
    const skipped = [];
    let failed = 0;
    while(queue.length > 0 && seen.size < MAX_FOLDERS){
        const {url, depth} = queue.shift();
        if(seen.has(url)) continue;
        seen.add(url);
        let entries;
        try{
            entries = parseListing(new TextDecoder().decode(await request("PROPFIND", url, cloud)), url);
            failed = 0;
        }catch(error){
            // Ein einzelner Unterordner (z.B. ein externer Speicher) soll nicht alles verhindern
            if(depth == 0 || ++failed >= MAX_FAILED) throw error;
            skipped.push(url.slice(root.href.length).split("/").filter(Boolean).map(decodeURIComponent).join("/"));
            continue;
        }
        for(const entry of entries){
            // Nur, was wirklich unter dem gewählten Ordner liegt
            if(!entry.url.startsWith(root.href) || entry.url.replace(/\/$/, "") === url.replace(/\/$/, "")) continue;
            const parts = entry.url.slice(root.href.length).split("/").filter(Boolean).map(decodeURIComponent);
            if(entry.isFolder){
                if(depth + 1 < MAX_DEPTH) queue.push({url:entry.url.replace(/\/?$/, "/"), depth:depth+1});
            }else if(isMusicFile(parts.at(-1))){
                files.push({path:parts.join("/"), url:entry.url, name:parts.at(-1), folders:parts.slice(0, -1), etag:entry.etag, size:entry.size});
            }
        }
    }
    return {files:files.sort((a, b) => compareNames(a.path, b.path)), skipped};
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
