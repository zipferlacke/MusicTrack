import {isSynced, uploadFile, downloadFile, DATA_FOLDER} from "./cloud.js";
import {chosenLanguage, setLanguage} from "./i18n.js";

/**
 * Sprache und Cloud-Verbindungen auf allen Geräten gleich halten (.mtrack/einstellungen.json).
 *
 * Passwörter stehen absichtlich nicht darin: Die Datei liegt offen in der Cloud, auch für alle, mit denen der Ordner
 * geteilt ist. Auf dem anderen Gerät wird beim ersten Öffnen einmal danach gefragt.
 */
const PATH = `${DATA_FOLDER}/einstellungen.json`;
const FIELDS = ["name", "type", "root", "base", "user"];

/** Nur einer hat etwas geändert: der gilt. Beide: das Gerät */
const choose = (last, here, there) => JSON.stringify(here) === JSON.stringify(last) ? there : here;

/**
 * @param {import("./music_db.js").MusicDB} db_helper
 * @param {import("./cloud.js").Cloud} cloud
 * @param {import("./sync.js").SyncState} state
 * @param {{etag:string}|null} entry Datei in der Cloud
 * @returns {Promise<{language:boolean, clouds:boolean}>} was sich in der App geändert hat
 */
export async function syncSettings(db_helper, cloud, state, entry){
    const last = state.settings ?? {etag:"", language:null, clouds:[]};
    const own = (await db_helper.getClouds()).filter(other => !isSynced(other));
    for(const other of own) if(!other.uid){
        other.uid = crypto.randomUUID();
        await db_helper.saveCloud(other);
    }
    // Ohne Passwort heißt bei einem Freigabe-Link: Er braucht keins
    const strip = (other) => ({uid:other.uid, ...Object.fromEntries(FIELDS.map(field => [field, other[field]])), ...(other.password === "" ? {open:true} : {})});
    const language = chosenLanguage;
    const isSameHere = language === last.language && JSON.stringify(own.map(strip)) === JSON.stringify(last.clouds);
    if(isSameHere && (entry?.etag ?? "") === last.etag) return {language:false, clouds:false};

    const doc = entry ? JSON.parse(await (await downloadFile(cloud, {path:PATH, name:PATH})).text()) : {language:null, clouds:[]};
    const result = {language:false, clouds:false};
    const next = {language:choose(last.language, language, doc.language ?? null), clouds:[]};
    if(next.language !== language){
        setLanguage(next.language);
        result.language = true;
    }

    const isSamePlace = (a, b) => a.type === b.type && a.base === b.base && a.user === b.user;
    for(const there of doc.clouds){
        const before = last.clouds.find(({uid}) => uid === there.uid);
        // Beim ersten Mal kann dieselbe Verbindung schon auf beiden Geräten stehen
        const here = own.find(({uid}) => uid === there.uid) ?? (before ? undefined : own.find(other => isSamePlace(other, there) && !doc.clouds.some(({uid}) => uid === other.uid)));
        if(!here){
            if(before) continue; // hier gelöscht
            await db_helper.saveCloud({...Object.fromEntries(FIELDS.map(field => [field, there[field]])), uid:there.uid, mode:"read", ...(there.open ? {password:""} : {})});
            next.clouds.push(there);
            result.clouds = true;
            continue;
        }
        const merged = Object.fromEntries(FIELDS.map(field => [field, choose(before?.[field], here[field], there[field])]));
        const updated = {...here, ...merged, uid:there.uid};
        if(JSON.stringify(updated) !== JSON.stringify(here)){
            await db_helper.saveCloud(updated);
            result.clouds = true;
        }
        next.clouds.push(strip(updated));
    }
    for(const here of own){
        if(next.clouds.some(({uid}) => uid === here.uid) || doc.clouds.some(other => isSamePlace(other, here))) continue;
        if(last.clouds.some(({uid}) => uid === here.uid)){
            // Auf einem anderen Gerät gelöscht
            await db_helper.deleteCloud(here.id);
            result.clouds = true;
        }else next.clouds.push(strip(here));
    }
    next.clouds.sort((a, b) => a.uid < b.uid ? -1 : 1);

    const isSameThere = next.language === (doc.language ?? null) && JSON.stringify(next.clouds) === JSON.stringify(doc.clouds);
    const etag = isSameThere ? entry?.etag ?? "" : await uploadFile(cloud, PATH, JSON.stringify(next, null, 2), entry?.etag ?? "");
    state.settings = {etag, ...next};
    return result;
}
