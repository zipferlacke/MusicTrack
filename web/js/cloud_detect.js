import {isNextcloud} from "./cloud.js";
import {shareHost} from "./cloud_share.js";
import {t} from "./i18n.js";

/**
 * Welche Cloud gehört zu einem Link oder einer Adresse? Das Ergebnis ist ein Vorschlag, im Dialog lässt es sich ändern.
 *
 * type: siehe CLOUD_TYPES, readOnly: dort lässt sich nur lesen, hasPassword: die Freigabe kann ein Passwort haben
 */
export const KINDS = {
    nextcloud:{type:"nextcloud", name:"Nextcloud"},
    nextcloud_share:{type:"share", name:"Nextcloud", hasPassword:true},
    hidrive:{type:"hidrive", name:"HiDrive"},
    hidrive_share:{type:"share", name:"HiDrive", hasPassword:true, readOnly:true},
    google:{type:"share", name:"Google Drive", readOnly:true},
    onedrive:{type:"share", name:"OneDrive", readOnly:true},
    webdav:{type:"webdav", name:t("cloud.webdav")},
};

/** @param {string} kind @returns {string} „Nextcloud (Anmeldung)“ */
export const kindLabel = (kind) => kind == "webdav" ? KINDS.webdav.name : `${KINDS[kind].name} (${KINDS[kind].type == "share" ? t("cloud.by_link") : t("cloud.by_login")})`;

/** @returns {URL|null} null = noch keine vollständige Adresse */
function readAddress(text){
    const address = String(text ?? "").trim();
    try{
        const url = new URL(/^https?:\/\//i.test(address) ? address : `https://${address}`);
        return /\.[a-z]{2,}$/i.test(url.hostname) ? url : null;
    }catch{
        return null;
    }
}

export const isDropbox = (text) => /(^|\.)(dropbox\.com|db\.tt)$/.test(readAddress(text)?.hostname ?? "");

/**
 * Was sich allein an der Adresse sehen lässt
 * @param {string} text
 * @returns {string|null} Schlüssel aus KINDS
 */
export function kindOf(text){
    const url = readAddress(text);
    if(!url || isDropbox(text)) return null;
    const {hostname, pathname} = url;
    const isShare = /^\/(share|lnk)\//.test(pathname);
    if(!isShare && /(^|\.)hidrive\.(ionos|strato)\.com$|^my\.hidrive\.com$/.test(hostname)) return "hidrive";
    const provider = shareHost(hostname);
    if(provider) return provider == "hidrive" ? "hidrive_share" : provider;
    if(/\/s\/[A-Za-z0-9]+/.test(pathname)) return "nextcloud_share";
    if(/\/(remote\.php|index\.php|apps)(\/|$)/.test(pathname)) return "nextcloud";
    return null;
}

/**
 * Fragt nach, wenn die Adresse allein nichts sagt
 * @param {string} text
 * @returns {Promise<string|null>} null = nicht zu erkennen
 */
export async function askKind(text){
    const url = readAddress(text);
    if(!url || isDropbox(text)) return null;
    const known = kindOf(text);
    if(known) return known;
    const answer = await isNextcloud(url);
    return answer === null ? null : answer ? "nextcloud" : "webdav";
}
