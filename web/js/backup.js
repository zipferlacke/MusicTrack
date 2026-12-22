import {busy} from "./busy.js";
import {userDialog} from "./dialog.js";
import {locale, t} from "./i18n.js";
import {completePieces} from "./piece.js";
import {shareFile} from "./share.js";

/**
 * Backup von der ganzen App in einer Datei: JSON, mit gzip gepackt.
 *
 *   {type:"MusicTrack-Backup", format:1, created:Zeitstempel, app:"2.0.0", settings:{…}, data:{sheetMetaData:[…], sheetBuffers:[…], …}}
 *
 * Die Einträge stehen so drin wie in der Datenbank. Kommen dort später Felder dazu, geht das ohne neues Format.
 * Nur wenn eine ältere App die Datei nicht mehr versteht, muss FORMAT hoch.
 *
 * @typedef {{sheetMetaData:object[], sheetBuffers:object[], folders:object[], concerts:object[], clouds:object[]}} BackupData
 */
const TYPE = "MusicTrack-Backup";
const FORMAT = 1;
const EXTENSION = ".mtrackbackup";
const SETTINGS_PREFIX = "musictrack-";
/** Bezieht sich auf Nummern von Ordnern, die beim Einspielen neu vergeben werden können */
const DEVICE_ONLY = ["musictrack-folders-closed"];

const gzip = async (text) => new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());

async function readText(file){
    const [first, second] = new Uint8Array(await file.slice(0, 2).arrayBuffer());
    const isPacked = first === 0x1f && second === 0x8b;
    return await new Response(isPacked ? file.stream().pipeThrough(new DecompressionStream("gzip")) : file).text();
}

/** Kennung aus den Tönen nachtragen, daran erkennt das andere Gerät gleiche Stücke */
const addPieceIds = async (db_helper, title) => busy(title, async () => completePieces(db_helper, await db_helper.getAllSheetMetadata()));

/**
 * Speichert alles in einer Datei
 * @param {import("./music_db.js").MusicDB} db_helper
 * @returns {Promise<"shared"|"downloaded"|"cancelled">}
 */
export async function createBackup(db_helper){
    await addPieceIds(db_helper, t("settings.backup.create"));
    const data = await db_helper.exportData();
    // Die Datei wird verschickt und liegt herum, Passwörter haben darin nichts zu suchen
    data.clouds = data.clouds.map(({password, ...cloud}) => password ? cloud : {...cloud, password});
    const settings = Object.fromEntries(Object.entries({...localStorage}).filter(([key]) => key.startsWith(SETTINGS_PREFIX) && !DEVICE_ONLY.includes(key)));
    const text = JSON.stringify({type:TYPE, format:FORMAT, created:Date.now(), app:await db_helper.getAppVersion(), settings, data});
    // Ältere Safaris können nicht packen, einlesen lässt sich beides
    const packed = "CompressionStream" in window ? await gzip(text) : text;

    const now = new Date();
    const date = [now.getFullYear(), now.getMonth()+1, now.getDate()].map(part => String(part).padStart(2, "0")).join("-");
    return await shareFile({name:`${TYPE} ${date}`, extension:EXTENSION, data:packed, type:"application/octet-stream", download:true});
}

/**
 * @param {File} file
 * @returns {Promise<{created:number, settings:object, data:BackupData}>}
 */
async function readBackup(file){
    let backup;
    try{
        backup = JSON.parse(await readText(file));
    }catch(error){
        console.warn("Backup:", error);
    }
    if(backup?.type !== TYPE || !Array.isArray(backup.data?.sheetMetaData) || !Array.isArray(backup.data?.sheetBuffers)) throw new Error(t("settings.backup.unreadable"));
    if(backup.format > FORMAT) throw new Error(t("settings.backup.too_new"));
    const {data} = backup;
    for(const name of ["folders", "concerts", "clouds"]) data[name] ??= [];
    // Ein Stück ohne Noten ließe sich nicht öffnen
    const complete = new Set(data.sheetBuffers.map(({id}) => id));
    data.sheetMetaData = data.sheetMetaData.filter(({id}) => complete.has(id));
    return backup;
}

/**
 * Nimmt ein Backup zu dem dazu, was schon da ist. Gleiche Stücke werden nicht doppelt, es gilt der zuletzt genutzte Stand.
 * @param {BackupData} current
 * @param {BackupData} backup
 * @returns {BackupData} nur das, was geschrieben werden muss
 */
export function mergeData(current, backup){
    const counter = (entries) => {
        let last = Math.max(0, ...entries.map(({id}) => id));
        return () => ++last;
    };
    const result = {sheetMetaData:[], sheetBuffers:[], folders:[], concerts:[], clouds:[]};

    const cloudIds = new Map();
    const nextCloud = counter(current.clouds);
    for(const cloud of backup.clouds){
        const same = current.clouds.find(({base, user, type}) => base === cloud.base && user === cloud.user && type === cloud.type);
        const id = same?.id ?? nextCloud();
        cloudIds.set(cloud.id, id);
        if(!same) result.clouds.push({...cloud, id});
    }

    // Ordner sind gleich, wenn der ganze Pfad gleich ist. Von oben nach unten, damit der obere schon bekannt ist.
    const folderIds = new Map([[null, null]]);
    const nextFolder = counter(current.folders);
    const addFolders = (parentId) => {
        for(const folder of backup.folders.filter(folder => (folder.parentId ?? null) === parentId)){
            if(folderIds.has(folder.id)) continue;
            const newParent = folderIds.get(parentId);
            const same = current.folders.find(({name, parentId}) => name === folder.name && (parentId ?? null) === newParent);
            const id = same?.id ?? nextFolder();
            folderIds.set(folder.id, id);
            if(!same) result.folders.push({...folder, id, parentId:newParent});
            addFolders(folder.id);
        }
    };
    addFolders(null);

    // Gleiches Stück: dieselbe Datei oder dieselben Töne mit demselben Titel
    const buffers = new Map(current.sheetBuffers.map(({id, sheetBuffer}) => [id, sheetBuffer]));
    const backupBuffers = new Map(backup.sheetBuffers.map(({id, sheetBuffer}) => [id, sheetBuffer]));
    const free = new Set(current.sheetMetaData);
    const sheetIds = new Map();
    const nextSheet = counter(current.sheetMetaData);
    const pairs = backup.sheetMetaData.map(sheet => {
        const buffer = backupBuffers.get(sheet.id);
        const same = [...free].find(({id}) => buffers.get(id) === buffer)
            ?? [...free].find(({title, piece}) => title === sheet.title && piece?.id && piece.id === sheet.piece?.id);
        free.delete(same);
        const id = same?.id ?? nextSheet();
        sheetIds.set(sheet.id, id);
        return {id, sheet, buffer, same};
    });

    // Konzerte: gleicher Name und gleiches Programm ist dasselbe Konzert
    const programme = (id, sheets, mapId=(sheetId) => sheetId) => sheets
        .flatMap(sheet => (sheet.concertTags ?? []).filter(tag => tag.id === id).map(({position}) => ({position, id:mapId(sheet.id)})))
        .sort((a, b) => a.position - b.position).map(({id}) => id).join();
    const concertIds = new Map();
    const nextConcert = counter(current.concerts);
    for(const concert of backup.concerts){
        const items = programme(concert.id, backup.sheetMetaData, (id) => sheetIds.get(id));
        if(current.concerts.some(({id, name}) => name === concert.name && programme(id, current.sheetMetaData) === items)) continue;
        const id = nextConcert();
        concertIds.set(concert.id, id);
        result.concerts.push({...concert, id});
    }

    for(const {id, sheet, buffer, same} of pairs){
        const newTags = (sheet.concertTags ?? []).filter(tag => concertIds.has(tag.id)).map(tag => ({...tag, id:concertIds.get(tag.id)}));
        const concertTags = [...(same?.concertTags ?? []), ...newTags];
        if(same && (same.lastUsed ?? 0) >= (sheet.lastUsed ?? 0)){
            if(newTags.length > 0) result.sheetMetaData.push({...same, concertTags});
            continue;
        }
        const source = sheet.source ? {...sheet.source, cloudId:cloudIds.get(sheet.source.cloudId) ?? null} : sheet.source;
        result.sheetMetaData.push({...sheet, id, concertTags, source, folderId:folderIds.get(sheet.folderId ?? null) ?? null});
        // Notizen und Einstellungen hängen an den Noten, deshalb immer beides zusammen
        result.sheetBuffers.push({id, sheetBuffer:buffer});
    }
    return result;
}

/**
 * Fragt nach und spielt ein Backup ein
 * @param {import("./music_db.js").MusicDB} db_helper
 * @param {File} file
 * @returns {Promise<boolean>} false = abgebrochen
 */
export async function restoreBackup(db_helper, file){
    const {created, settings, data} = await readBackup(file);
    const current = await db_helper.exportData();
    const isEmpty = current.sheetMetaData.length == 0 && current.folders.length == 0 && current.concerts.length == 0;
    const amounts = [
        t("common.pieces", {n:data.sheetMetaData.length}),
        data.folders.length > 0 && t("home.subfolders", {n:data.folders.length}),
        data.concerts.length > 0 && t("settings.backup.concerts", {n:data.concerts.length})
    ].filter(Boolean).join(", ");

    const choice = (value, checked) => `
        <label><input type="radio" name="way" value="${value}" ${checked ? "checked" : ""}><span><b>${t(`settings.backup.${value}`)}</b><small>${t(`settings.backup.${value}_hint`)}</small></span></label>`;
    const result = await userDialog({
        title:t("settings.backup.restore"),
        content:`
            <div class="backup-choice">
                <p>${t("settings.backup.from", {date:new Date(created).toLocaleDateString(locale, {dateStyle:"long"})})}<br>${amounts}</p>
                ${isEmpty ? "" : choice("merge", true) + choice("replace", false)}
            </div>`,
        confirmText:t("settings.backup.restore_confirm")
    });
    if(!result.submit) return false;

    const replace = isEmpty || result.data.way === "replace";
    if(replace){
        await db_helper.importData(data, true);
        for(const key of DEVICE_ONLY) localStorage.removeItem(key);
        for(const [key, value] of Object.entries(settings ?? {})) if(key.startsWith(SETTINGS_PREFIX)) localStorage.setItem(key, value);
    }else{
        await addPieceIds(db_helper, t("settings.backup.restore"));
        await db_helper.importData(mergeData(await db_helper.exportData(), data), false);
    }
    return true;
}
