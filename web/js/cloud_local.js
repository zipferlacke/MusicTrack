import {showBanner} from "../libs/wuefl-libs/banner/banner.js";
import {cloudPath, downloadFile, fileState, isOwnFolder, isSynced, listFolder, toFile, walk, wholeCloud} from "./cloud.js";
import {isMusicFile, readFile} from "./import_files.js";
import {t} from "./i18n.js";
import {replaceSheet} from "./sheet_refs.js";
import {escapeHtml} from "./utils.js";

/**
 * Noten aus Clouds, die nur gelesen werden, auf dem Gerät aktuell halten.
 *
 * Geholte Stücke bekommen jede neue Fassung von selbst. In Ordnern, die immer auf dem Gerät sein sollen (cloud.offline), kommen
 * auch neue Stücke dazu. Gelöscht wird hier nie etwas, egal was in der Cloud passiert.
 *
 * Alle Pfade gehen von ganz oben in der Cloud aus, so stehen sie auch in sheet.source.
 */

/** So oft wird nachgesehen */
const INTERVAL = 10*60_000;
const MAX_FOLDERS = 500;
const MAX_DEPTH = 12;
/** So viele Ordner hintereinander dürfen ausfallen, danach gilt die Cloud als nicht erreichbar */
const MAX_FAILED = 3;

const isBelow = (path, folder) => folder === "" || path === folder || path.startsWith(`${folder}/`);

/** @returns {"own"|"above"|""} above = ein Ordner darüber ist gewählt */
export function pinState({offline=[]}, folder){
    if(offline.includes(folder)) return "own";
    return offline.some(other => isBelow(folder, other)) ? "above" : "";
}
const isPinned = ({offline=[]}, path) => offline.some(folder => isBelow(path, folder));

/** Soll ein Stück von selbst geholt werden? Was man hier gelöscht hat, kommt nicht zurück */
export const isWanted = (cloud, path) => isPinned(cloud, path) && !(cloud.offlineGot ?? []).includes(path);

/** Ändert nur einzelne Felder, inzwischen kann der Zugang woanders bearbeitet worden sein */
async function patchCloud(db_helper, cloud, change){
    const stored = (await db_helper.getClouds()).find(({id}) => id === cloud.id);
    if(!stored) return;
    const fields = change(stored);
    await db_helper.saveCloud({...stored, ...fields});
    Object.assign(cloud, fields);
}

/** Ordner immer auf dem Gerät haben oder nicht mehr. Beim Ausschalten bleibt alles da, es kommt nur nichts mehr dazu */
export async function setPinned(db_helper, cloud, folder, isOn){
    await patchCloud(db_helper, cloud, ({offline=[], offlineGot=[]}) => ({
        offline:isOn ? [...offline.filter(other => !isBelow(other, folder)), folder] : offline.filter(other => other !== folder),
        offlineGot:offlineGot.filter(path => !isBelow(path, folder))
    }));
}

/** Merkt sich, was aus diesen Ordnern schon da war */
async function remember(db_helper, cloud, paths){
    const got = new Set(cloud.offlineGot ?? []);
    if(paths.every(path => got.has(path))) return;
    await patchCloud(db_helper, cloud, ({offlineGot=[]}) => ({offlineGot:[...new Set([...offlineGot, ...paths])]}));
}

/** Zielordner „wie in der Cloud“ */
export const likeCloud = (cloud, {path}) => [cloud.name, ...path.split("/").slice(cloudPath(cloud).split("/").filter(Boolean).length, -1)];

/** Bildet einen Ordnerpfad in der App nach */
async function localFolder(db_helper, names){
    let parentId = null;
    for(const name of names){
        const folder = (await db_helper.getFolders()).find(folder => (folder.parentId ?? null) === parentId && folder.name === name);
        parentId = folder?.id ?? await db_helper.saveFolder({name, parentId});
    }
    return parentId;
}

function isSameData(a, b){
    const [one, other] = [new Uint8Array(a), new Uint8Array(b)];
    return one.length === other.length && one.every((value, index) => value === other[index]);
}

/** Nacheinander, sonst entstünden Ordner oder Stücke doppelt */
let queue = Promise.resolve();

/**
 * Holt ein Stück oder seine neue Fassung
 * @param {import("./music_db.js").MusicDB} db_helper
 * @param {import("./cloud.js").Cloud} cloud
 * @param {import("./cloud.js").CloudFile} file Pfad von ganz oben
 * @param {string[]|number|null} target Ordner in der App: Namen oder Id
 * @returns {Promise<"new"|"changed"|"">} leer = war schon da
 */
export function fetchPiece(db_helper, cloud, file, target){
    const work = queue.then(async () => {
        const find = async () => fileState(file, cloud.id, await db_helper.getAllSheetMetadata());
        const {state, sheetId} = await find();
        if(state == "known") return "";
        const source = {cloudId:cloud.id, path:file.path, etag:file.etag};
        const download = await downloadFile(wholeCloud(cloud), file);
        if(state == "changed"){
            // Google verrät nur das Datum. Ob sich wirklich etwas geändert hat, zeigt erst der Vergleich
            const original = await db_helper.getOriginal(sheetId);
            if(original?.data && isSameData(original.data, await download.arrayBuffer())){
                await db_helper.updateSheet(sheetId, sheet => {sheet.source = source});
                return "";
            }
        }
        const read = await readFile(download);
        if(state == "changed"){
            await replaceSheet(db_helper, sheetId, read, {source, content:Date.now()});
            db_helper.onChange?.();
        }else await db_helper.saveFile(read.meta, read.mei, read.file, {folderId:Array.isArray(target) ? await localFolder(db_helper, target) : target, source});
        if(isPinned(cloud, file.path)) await remember(db_helper, cloud, [file.path]);
        return state;
    });
    queue = work.catch(() => {});
    return work;
}

/** Was sich nicht lesen ließ, wird erst bei einer neuen Fassung wieder versucht */
const broken = new Set();

/** @returns {Promise<{added:number, updated:number}>} */
async function refreshCloud(db_helper, cloud, isBusy){
    const whole = wholeCloud(cloud);
    const files = new Map();
    const read = new Set();
    let failed = 0;
    const readFolder = async (path) => {
        if(read.has(path)) return [];
        read.add(path);
        try{
            const {entries} = await listFolder(whole, path);
            failed = 0;
            for(const entry of entries) if(!entry.isFolder && isMusicFile(entry.name)) files.set(entry.path, toFile(entry));
            return entries.filter(({isFolder, name}) => isFolder && !isOwnFolder(name)).map(({path}) => path);
        }catch(error){
            // Ein Ordner darf fehlen, die Stücke daraus bleiben hier
            if(error.code != "missing" && ++failed >= MAX_FAILED) throw error;
            return [];
        }
    };
    const mine = (await db_helper.getAllSheetMetadata()).filter(({source}) => source?.cloudId === cloud.id && typeof source.path == "string");
    await walk(cloud.offline ?? [], readFolder, {maxFolders:MAX_FOLDERS, maxDepth:MAX_DEPTH});
    await walk([...new Set(mine.map(({source}) => source.path.split("/").slice(0, -1).join("/")))], async (path) => {
        await readFolder(path);
        return [];
    }, {maxFolders:MAX_FOLDERS, maxDepth:MAX_DEPTH + 1});

    const result = {added:0, updated:0};
    const sheets = await db_helper.getAllSheetMetadata();
    const stateOf = (file) => fileState(file, cloud.id, sheets).state;
    await remember(db_helper, cloud, [...files.values()].filter(file => isPinned(cloud, file.path) && stateOf(file) != "new").map(({path}) => path));
    for(const file of files.values()){
        const state = stateOf(file);
        const key = `${cloud.id} ${file.path} ${file.etag}`;
        if(state == "known" || broken.has(key) || (state == "new" && !isWanted(cloud, file.path))) continue;
        // Gerade ist ein Fenster offen, beim nächsten Mal geht es weiter
        if(isBusy()) return {...result, stopped:true};
        try{
            const done = await fetchPiece(db_helper, cloud, file, likeCloud(cloud, file));
            if(done == "new") result.added++;
            if(done == "changed") result.updated++;
        }catch(error){
            console.warn("Aktuell halten:", file.path, error);
            // Ohne Netz ist es ein TypeError, das geht beim nächsten Mal wieder
            if(error.code === undefined && !(error instanceof TypeError)) broken.add(key);
        }
    }
    return result;
}

/**
 * Sieht beim Öffnen und danach alle zehn Minuten nach
 * @param {import("./music_db.js").MusicDB} db_helper
 * @param {{onChanged:()=>void, isBusy:()=>boolean}} param1
 */
export function keepLocal(db_helper, {onChanged, isBusy}){
    if(window.parent !== window) return;
    let last = 0;
    let running = false;
    const run = async () => {
        if(running || document.hidden || !navigator.onLine || isBusy() || Date.now() - last < INTERVAL) return;
        running = true;
        last = Date.now();
        const work = async (lock) => {
            if(!lock) return;
            for(const cloud of await db_helper.getClouds()){
                if(isSynced(cloud) || cloud.password === undefined) continue;
                try{
                    const {added, updated, stopped} = await refreshCloud(db_helper, cloud, isBusy);
                    if(added + updated > 0){
                        onChanged();
                        const text = [added > 0 ? t("cloud.local_added", {n:added}) : "", updated > 0 ? t("cloud.local_updated", {n:updated}) : ""].filter(Boolean).join(", ");
                        showBanner(`${escapeHtml(cloud.name)}: ${text}`, "success", 5000);
                    }
                    if(stopped) last = 0;
                }catch(error){
                    console.warn("Cloud nachsehen:", cloud.name, error);
                }
            }
        };
        if(navigator.locks) await navigator.locks.request("musictrack-local", {ifAvailable:true}, work);
        else await work(true);
        running = false;
    };
    document.addEventListener("visibilitychange", run);
    window.addEventListener("online", run);
    // Erst soll die Seite in Ruhe laden
    setTimeout(run, 3000);
    setInterval(run, 60_000);
}
