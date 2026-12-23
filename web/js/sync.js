import {CONCERT_FOLDER, DATA_FOLDER, TRASH_DAYS, TRASH_FOLDER, createFolder, deleteTrashed, downloadFile, isOwnFolder, isSynced, listFolder, moveEntry, uploadFile, walk} from "./cloud.js";
import {findPiece, fromProgramme, programmeOf, readConcert, writeConcert} from "./concert_file.js";
import {t} from "./i18n.js";
import {isMusicFile, readFile} from "./import_files.js";
import {SHARED_GROUPS} from "./music_db.js";
import {completeIds, completePieces, pieceId} from "./piece.js";
import {isEmpty, mergeShared, readIds, summarize, toLocal, toShared} from "./sheet_refs.js";
import {syncSettings} from "./sync_settings.js";
import {hashText} from "./utils.js";

/**
 * Gleicht die App mit einem Ordner in der Cloud ab. Der Ordner sieht danach so aus:
 *
 *   Blasorchester/Marsch.mxl             Ordner und Noten wie in der App
 *   Konzerte-mtrack/2026/Advent.mtrack   Konzerte, der Dateiname ist der Name (concert_file.js)
 *   .mtrack/stuecke/<Töne>-<Titel>.json Notizen und Punkte je Stück
 *   .mtrack/einstellungen.json           Sprache und Cloud-Verbindungen (sync_settings.js)
 *   .mtrack/Papierkorb/                  Gelöschtes, nach 30 Tagen endgültig weg
 *
 * Verglichen werden immer drei Stände: hier, in der Cloud und der vom letzten Abgleich (db.getSync). Nur so lässt sich
 * „hier gelöscht“ von „dort neu“ unterscheiden. Fehlt der letzte Stand, wird beides zusammengeführt und nichts gelöscht.
 * Wird ein Abgleich unterbrochen, ist das nicht schlimm: Der nächste erkennt gleiche Stücke an den Tönen wieder.
 *
 * Gelöscht wird in der Cloud nur im Papierkorb, alles andere wird dorthin verschoben. Was zwei Geräte gleichzeitig
 * ändern, wird zusammengeführt. Überschrieben wird nur eine Fassung, deren ETag
 * bekannt ist. Andere Dateien im Ordner (PDF usw.) bleiben, wie sie sind.
 *
 * @typedef {object} SyncState
 * @property {number} cloudId
 * @property {Object<string, {etag:string, fileId:string, sheetId:number}>} files
 * @property {Object<string, number>} folders Pfad => Ordner in der App
 * @property {Object<string, true>} ignored Ordner in der Cloud, die in der App gelöscht wurden, aber noch anderes enthalten
 * @property {Object<string, {etag:string, fileId:string, concertId:number, plan:string}>} concerts
 * @property {Object<string, {etag:string, stamps:Object<string, number>, last:object}>} data last = Inhalt in Kurzform, siehe summarize()
 * @property {string[]} concertFolders Ordner für Konzerte, auch leere
 * @property {object} settings siehe sync_settings.js
 * @property {number} emptied wann zuletzt im Papierkorb aufgeräumt wurde
 * @property {Object<string, string>} unreadable Pfad => ETag von Dateien, die sich nicht lesen lassen
 * @property {Object<string, {etag:string, entries:object[]}>} cache Inhalt der Ordner, nur wo sich deren ETag mit dem Inhalt ändert
 * @property {number} last
 */

const PIECES = `${DATA_FOLDER}/stuecke`;
const EXTENSION = ".mtrack";
const MAX_FOLDERS = 5000;
const MAX_DEPTH = 30;
/** Fehlen in der Cloud auf einmal so viele Stücke, wird erst gefragt */
const MANY = 10;
const PARALLEL = 4;

const dirOf = (path) => path.split("/").slice(0, -1).join("/");
const nameOf = (path) => path.split("/").at(-1);
const join = (...parts) => parts.filter(Boolean).join("/");
const isInside = (path, folder) => path.startsWith(`${folder}/`);
/** Name, den jeder Server und auch Windows annimmt */
const safeName = (name) => String(name).normalize("NFC").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^[\s.]+/, "_").replace(/[\s.]+$/, "") || "_";

/**
 * Führt zwei Programme zusammen
 * @param {string[][]} last Stand vom letzten Abgleich
 * @param {{key:string[]}[]} newer
 * @param {{key:string[]}[]} older
 */
export function mergeLists(last, newer, older){
    // Ein Stück kann mehrmals vorkommen, jedes Mal zählt für sich
    const numbered = (keys) => {
        const count = new Map();
        return keys.map(key => {
            const name = JSON.stringify(key);
            count.set(name, (count.get(name) ?? 0) + 1);
            return `${name}#${count.get(name)}`;
        });
    };
    const known = new Set(numbered(last));
    const [newKeys, oldKeys] = [newer, older].map(list => numbered(list.map(({key}) => key)));
    const result = newer.map((entry, index) => ({entry, id:newKeys[index]})).filter(({id}) => oldKeys.includes(id) || !known.has(id));
    older.forEach((entry, index) => {
        const id = oldKeys[index];
        if(newKeys.includes(id) || known.has(id)) return;
        // Hinter das Stück, hinter dem es dort steht
        const before = oldKeys.slice(0, index).findLast(other => result.some(({id}) => id === other));
        result.splice(before === undefined ? 0 : result.findIndex(({id}) => id === before) + 1, 0, {entry, id});
    });
    return result.map(({entry}) => entry);
}

/** Titel, den die App einsetzt, wenn in der Datei keiner steht (common.unknown), je nach Sprache ein anderer */
const NO_TITLE = ["Inconnu", "Nieznane", "Okänt", "Ukendt", "Ukjent", "Unbekannt", "Unknown"];

/** Kennung für Notizen und Punkte: Töne und Titel. Zwei Lieder auf dieselbe Melodie bleiben so getrennt */
async function dataKey({piece, title}){
    if(!piece?.id) return "";
    return NO_TITLE.includes(title) ? piece.id : `${piece.id}-${(await hashText(title.normalize("NFC"))).slice(0, 8)}`;
}

/** In der Cloud fehlt auf einmal vieles. Vielleicht ist nur der Ordner verschoben */
export class ManyMissing extends Error{
    constructor(amount){
        super(t("sync.many_missing", {n:amount}));
        this.amount = amount;
    }
}

export class Sync{
    #db;
    #cloud;
    #state;
    #onProgress;
    #saved = 0;
    #remote;
    #sheets;
    #folders;
    #changed = {library:false, language:false, sheets:new Set(), content:new Set()};
    /** Dateien, bei denen es nicht geklappt hat */
    failed = [];

    /**
     * @param {import("./music_db.js").MusicDB} db_helper
     * @param {import("./cloud.js").Cloud} cloud
     * @param {(done:number, total:number)=>void} [onProgress]
     */
    constructor(db_helper, cloud, onProgress){
        if(!isSynced(cloud)) throw new Error("Diese Cloud ist nur zum Lesen");
        this.#db = db_helper;
        this.#cloud = cloud;
        this.#onProgress = onProgress ?? (() => {});
    }

    /**
     * @param {{full?:boolean, missing?:"ask"|"delete"|"keep"}} [options]
     *      full = alle Ordner neu lesen, missing = was mit Stücken passiert, wenn in der Cloud sehr viele fehlen
     * @returns {Promise<{library:boolean, sheets:Set<number>, content:Set<number>}>} was sich in der App geändert hat:
     *      sheets = Notizen oder Punkte, content = die Noten selbst
     */
    async run({full=true, missing="ask"}={}){
        const db = this.#db;
        this.#state = {files:{}, folders:{}, ignored:{}, concerts:{}, data:{}, unreadable:{}, cache:{}, ...await db.getSync(this.#cloud.id), cloudId:this.#cloud.id};
        try{
            this.#remote = await this.#readCloud(full);
            this.#folders = new Map((await db.getFolders()).map(folder => [folder.id, folder]));
            const sheets = await db.getRawSheets();
            await completeIds(db, sheets);
            this.#sheets = new Map(sheets.map(sheet => [sheet.id, sheet]));

            await this.#moveFolders();
            const gone = await this.#pullFiles();
            await this.#syncData();
            await this.#removeGone(gone, missing);
            await this.#pushFiles();
            await this.#finishFolders();
            await this.#syncConcerts();
            await this.#attempt("einstellungen.json", async () => {
                const {language, clouds} = await syncSettings(this.#db, this.#cloud, this.#state, this.#remote.settings);
                this.#changed.language = language;
                this.#changed.library ||= clouds;
            });
            if(full) await this.#emptyTrash();
            this.#state.last = Date.now();
        }finally{
            await this.#save(true);
        }
        return this.#changed;
    }

    async #save(now=false){
        if(!now && Date.now() - this.#saved < 1000) return;
        await this.#db.saveSync(this.#state);
        this.#saved = Date.now();
    }

    /* ===== Cloud lesen ===== */

    async #readCloud(full){
        // Nextcloud ändert das ETag von einem Ordner, wenn sich irgendwo darin etwas tut. Dann reicht es, dort nachzusehen
        const canSkip = ["nextcloud", "share"].includes(this.#cloud.type) && !full;
        const etags = new Map();
        const cache = {};
        const remote = {files:new Map(), dirs:new Set(), all:new Set(), concerts:new Map(), concertDirs:new Set(), concertAll:new Set(), data:new Map(), settings:null};
        const {limited} = await walk([""], async (path) => {
            const old = this.#state.cache[path];
            let entries;
            if(canSkip && path && old && old.etag && old.etag === etags.get(path)) entries = old.entries;
            else{
                const listing = await listFolder(this.#cloud, path);
                entries = listing.entries;
                etags.set(path, listing.self?.etag ?? "");
            }
            cache[path] = {etag:etags.get(path), entries};
            const folders = [];
            for(const entry of entries){
                const {path} = entry;
                if(entry.isFolder) etags.set(path, entry.etag);
                const inConcerts = isInside(path, CONCERT_FOLDER);
                if(isInside(path, DATA_FOLDER)){
                    if(entry.isFolder && path === PIECES) folders.push(path);
                    if(path === `${DATA_FOLDER}/einstellungen.json`) remote.settings = entry;
                    if(dirOf(path) === PIECES && path.endsWith(".json")) remote.data.set(nameOf(path).slice(0, -5), entry);
                }else if(inConcerts || path === CONCERT_FOLDER || path === DATA_FOLDER){
                    if(inConcerts) remote.concertAll.add(path);
                    if(inConcerts && entry.isFolder) remote.concertDirs.add(path.slice(CONCERT_FOLDER.length + 1));
                    if(entry.isFolder) folders.push(path);
                    else if(path.toLowerCase().endsWith(EXTENSION)) remote.concerts.set(path, entry);
                }else if(!entry.name.startsWith(".")){
                    remote.all.add(path);
                    if(entry.isFolder){
                        remote.dirs.add(path);
                        folders.push(path);
                    }else if(isMusicFile(entry.name)) remote.files.set(path, entry);
                }
            }
            return folders;
        }, {maxFolders:MAX_FOLDERS, maxDepth:MAX_DEPTH});
        // Mit halbem Wissen ginge Vorhandenes als gelöscht durch
        if(limited) throw new Error(t("sync.too_many_folders"));
        this.#state.cache = cache;
        return remote;
    }

    /** Führt mit, was sich durch eigene Änderungen in der Cloud verschoben hat */
    #relocate(from, to){
        const {files, dirs, all} = this.#remote;
        const rename = (path) => path === from ? to : isInside(path, from) ? to + path.slice(from.length) : path;
        for(const set of [dirs, all]){
            const paths = [...set].map(rename);
            set.clear();
            paths.forEach(path => set.add(path));
        }
        const entries = [...files].map(([path, entry]) => [rename(path), {...entry, path:rename(path)}]);
        files.clear();
        entries.forEach(([path, entry]) => files.set(path, entry));
        for(const name of ["files", "folders"]) this.#state[name] = Object.fromEntries(Object.entries(this.#state[name]).map(([path, value]) => [rename(path), value]));
        this.#addDirs(to);
    }

    #addDirs(path){
        for(let dir = dirOf(path); dir; dir = dirOf(dir)){
            this.#remote.dirs.add(dir);
            this.#remote.all.add(dir);
        }
    }

    async #trash(path){
        const stamp = new Date().toISOString().slice(0, 19).replace("T", " ").replaceAll(":", "-");
        await moveEntry(this.#cloud, path, `${TRASH_FOLDER}/${stamp} ${nameOf(path)}`);
    }

    /** Einmal am Tag: Was lange genug im Papierkorb lag, wird endgültig gelöscht. Vorn im Namen steht, seit wann */
    async #emptyTrash(){
        const DAY = 24*60*60_000;
        if(Date.now() - (this.#state.emptied ?? 0) < DAY) return;
        await this.#attempt(TRASH_FOLDER, async () => {
            const {entries} = await listFolder(this.#cloud, TRASH_FOLDER).catch(error => {
                if(error.code === "missing") return {entries:[]};
                throw error;
            });
            for(const {path, name} of entries){
                const since = Date.parse(name.match(/^(\d{4}-\d{2}-\d{2}) \d{2}-\d{2}-\d{2} /)?.[1]);
                if(Date.now() - since > (TRASH_DAYS + 1)*DAY) await deleteTrashed(this.#cloud, path);
            }
            this.#state.emptied = Date.now();
        });
    }

    /** Freier Name: „Marsch (2).mxl“ */
    #freePath(path, taken){
        const [, base, extension] = path.match(/^(.*?)(\.[^./]*)?$/);
        let free = path;
        for(let number = 2; taken(free); number++) free = `${base} (${number})${extension ?? ""}`;
        return free;
    }

    /**
     * Ein Fehler bei einer Datei hält den Rest nicht auf. Ist die Cloud weg oder der Zugang falsch, ist Schluss.
     */
    async #attempt(path, action){
        try{
            await action();
            this.#inARow = 0;
        }catch(error){
            if(error.code === "denied" || ++this.#inARow >= 3) throw error;
            console.warn("Abgleich:", path, error);
            this.failed.push(nameOf(path));
        }
        await this.#save();
    }
    #inARow = 0;

    /* ===== Ordner ===== */

    /** Pfad von einem Ordner der App in der Cloud. Heißt er dort schon genauso, bleibt das so, auch mit Sonderzeichen */
    #pathOf(folderId){
        const folder = this.#folders.get(folderId);
        if(!folder) return "";
        const parent = this.#pathOf(folder.parentId ?? null);
        const known = Object.keys(this.#state.folders).find(path => this.#state.folders[path] === folderId);
        const exact = join(parent, folder.name);
        const isThere = !folder.name.includes("/") && ((known && nameOf(known) === folder.name) || this.#remote.dirs.has(exact));
        const path = isThere ? exact : join(parent, safeName(folder.name));
        return isOwnFolder(path) ? `_${path}` : path;
    }

    /** Ordner, die in der App umbenannt oder verschoben wurden, wandern als Ganzes, auch mit PDFs darin */
    async #moveFolders(){
        const {dirs} = this.#remote;
        const ids = Object.entries(this.#state.folders).sort(([a], [b]) => a.length - b.length).map(([, id]) => id);
        for(const id of ids){
            const old = Object.keys(this.#state.folders).find(path => this.#state.folders[path] === id);
            if(!this.#folders.has(id) || !dirs.has(old)) continue;
            const path = this.#pathOf(id);
            if(path === old) continue;
            // Gibt es das Ziel schon, ziehen die Noten einzeln um
            if(dirs.has(path) || isInside(path, old)) delete this.#state.folders[old];
            else await this.#attempt(old, async () => {
                await moveEntry(this.#cloud, old, path);
                this.#relocate(old, path);
            });
        }
    }

    /** Ordner in der App zu einem Pfad in der Cloud, wird bei Bedarf angelegt */
    async #localFolder(path){
        if(!path) return null;
        const known = this.#state.folders[path];
        if(this.#folders.has(known)) return known;
        const parentId = await this.#localFolder(dirOf(path));
        const name = nameOf(path);
        const taken = new Set(Object.values(this.#state.folders));
        const same = [...this.#folders.values()].find(folder => (folder.parentId ?? null) === parentId && !taken.has(folder.id) && (folder.name === name || safeName(folder.name) === name));
        const id = same?.id ?? await this.#db.saveFolder({name, parentId});
        if(!same){
            this.#folders.set(id, {id, name, parentId});
            this.#changed.library = true;
        }
        this.#state.folders[path] = id;
        return id;
    }

    async #finishFolders(){
        const {dirs, all} = this.#remote;
        const state = this.#state;
        const hasContent = (path) => [...all].some(other => isInside(other, path));
        const hasMusic = (path) => [...this.#remote.files.keys()].some(file => isInside(file, path));

        // Tiefste zuerst, damit leere Ordner in leeren Ordnern mit verschwinden
        for(const [path, id] of Object.entries(state.folders).sort(([a], [b]) => b.length - a.length)){
            const isHere = this.#folders.has(id);
            const isThere = dirs.has(path);
            if(isHere && isThere) continue;
            if(isHere){
                const isUsed = [...this.#sheets.values()].some(({folderId}) => folderId === id) || [...this.#folders.values()].some(({parentId}) => parentId === id);
                delete state.folders[path];
                if(isUsed) continue;
                await this.#db.deleteFolder(id);
                this.#folders.delete(id);
                this.#changed.library = true;
            }else{
                delete state.folders[path];
                if(!isThere) continue;
                if(hasContent(path)) state.ignored[path] = true;
                else await this.#attempt(path, async () => {
                    await this.#trash(path);
                    dirs.delete(path);
                    all.delete(path);
                });
            }
        }
        for(const id of this.#folders.keys()){
            const path = this.#pathOf(id);
            if(!dirs.has(path)) await this.#attempt(path, async () => {
                await createFolder(this.#cloud, path);
                dirs.add(path);
                all.add(path);
                this.#addDirs(path);
            });
            if(dirs.has(path)) state.folders[path] ??= id;
            delete state.ignored[path];
        }
        // Ordner ohne Noten, in denen anderes liegt, braucht in der App niemand
        for(const path of [...dirs].sort()){
            if(!state.folders[path] && !state.ignored[path] && (hasMusic(path) || !hasContent(path))) await this.#localFolder(path);
        }
        for(const path of Object.keys(state.ignored)) if(!dirs.has(path)) delete state.ignored[path];
    }

    /* ===== Noten ===== */

    /**
     * Holt Neues und Geändertes
     * @returns {Promise<string[]>} Pfade, die in der Cloud fehlen, hier aber noch da sind
     */
    async #pullFiles(){
        const {files} = this.#remote;
        const state = this.#state;
        const gone = new Set();
        const updates = [];
        for(const [path, entry] of Object.entries(state.files)){
            const sheet = this.#sheets.get(entry.sheetId);
            const there = files.get(path);
            if(!sheet){
                // Hier gelöscht. Wurde die Datei inzwischen geändert, kommt sie als neues Stück wieder
                delete state.files[path];
                if(there?.etag === entry.etag) await this.#attempt(path, async () => {
                    await this.#trash(path);
                    files.delete(path);
                    this.#remote.all.delete(path);
                });
            }else if(!there) gone.add(path);
            else{
                if(there.etag !== entry.etag) updates.push(path);
                const wanted = join(this.#pathOf(sheet.folderId ?? null), nameOf(path));
                if(wanted !== path) await this.#attempt(path, async () => {
                    const free = this.#freePath(wanted, other => this.#remote.all.has(other));
                    await moveEntry(this.#cloud, path, free);
                    this.#relocate(path, free);
                    if(updates.includes(path)) updates.splice(updates.indexOf(path), 1, free);
                });
            }
        }

        // In der Cloud verschoben oder umbenannt: gleiche Nummer oder gleiches ETag
        const isNew = (path) => !this.#state.files[path] && state.unreadable[path] !== files.get(path).etag;
        for(const [path, entry] of files){
            if(!isNew(path)) continue;
            const from = [...gone].find(old => {
                const {fileId, etag} = this.#state.files[old];
                return (fileId && fileId === entry.fileId) || (etag && etag === entry.etag);
            });
            if(!from) continue;
            const sameContent = this.#state.files[from].etag === entry.etag;
            await this.#followMove(from, path);
            gone.delete(from);
            if(!sameContent) updates.push(path);
        }

        const fresh = [...files.keys()].filter(isNew);
        const total = fresh.length + updates.length;
        let done = 0;
        const step = () => this.#onProgress(++done, total);
        if(total > 0) this.#onProgress(0, total);
        await this.#download([...updates, ...fresh], async (path, file) => {
            if(updates.includes(path)) await this.#update(path, file);
            else await this.#add(path, file, gone);
            step();
        }, step);
        return [...gone];
    }

    /** Lädt mehrere Dateien gleichzeitig, verarbeitet sie aber nacheinander */
    async #download(paths, use, skip){
        const waiting = new Map();
        const start = (index) => {
            if(index >= paths.length || waiting.has(index)) return;
            const path = paths[index];
            const load = downloadFile(this.#cloud, {path, name:nameOf(path)});
            load.catch(() => {});
            waiting.set(index, load);
        };
        for(let index = 0; index < paths.length; index++){
            for(let ahead = 0; ahead < PARALLEL; ahead++) start(index + ahead);
            const load = waiting.get(index);
            waiting.delete(index);
            const before = this.failed.length;
            await this.#attempt(paths[index], async () => use(paths[index], await load));
            if(this.failed.length > before) skip();
        }
    }

    async #read(path, file){
        try{
            return await readFile(file);
        }catch(error){
            console.warn("Abgleich: nicht lesbar:", path, error);
            this.#state.unreadable[path] = this.#remote.files.get(path).etag;
            this.failed.push(nameOf(path));
            return null;
        }
    }

    #link(path, sheetId){
        const {etag, fileId} = this.#remote.files.get(path);
        this.#state.files[path] = {etag, fileId, sheetId};
        delete this.#state.unreadable[path];
    }

    async #setSheet(sheetId, values, ...content){
        await this.#db.applySheet(sheetId, values, ...content);
        this.#sheets.set(sheetId, {...this.#sheets.get(sheetId), ...values});
        this.#changed.library = true;
    }

    async #followMove(from, path){
        const {sheetId} = this.#state.files[from];
        delete this.#state.files[from];
        await this.#setSheet(sheetId, {folderId:await this.#localFolder(dirOf(path)), fileName:nameOf(path)});
        this.#link(path, sheetId);
    }

    /** Neue Datei in der Cloud. Dasselbe Stück (gleiche Töne und gleicher Titel oder Dateiname) wird nicht noch einmal angelegt */
    async #add(path, original, gone){
        const read = await this.#read(path, original);
        if(!read) return;
        const {file, mei, meta} = read;
        const id = await pieceId(mei);
        const moved = [...gone].find(old => {
            const sheet = this.#sheets.get(this.#state.files[old].sheetId);
            return sheet.piece?.id === id && (sheet.title === meta.title || nameOf(old) === file.name);
        });
        if(moved){
            gone.delete(moved);
            return await this.#followMove(moved, path);
        }
        const linked = new Set(Object.values(this.#state.files).map(({sheetId}) => sheetId));
        const same = [...this.#sheets.values()].filter(sheet => !linked.has(sheet.id) && sheet.piece?.id === id);
        const here = same.find(sheet => join(this.#pathOf(sheet.folderId ?? null), sheet.fileName) === path) ?? same.find(({title, fileName}) => title === meta.title || fileName === file.name);
        const folderId = await this.#localFolder(dirOf(path));
        if(here) await this.#setSheet(here.id, {folderId, fileName:file.name}, undefined, file);
        else{
            const sheetId = await this.#db.saveFile(meta, mei, file, {folderId});
            this.#sheets.set(sheetId, await this.#db.getSheetMetaData(sheetId));
            await this.#db.applySheet(sheetId, {piece:{version:1, id}, lastUsed:0});
            this.#sheets.get(sheetId).piece = {version:1, id};
            this.#changed.library = true;
        }
        this.#link(path, here?.id ?? [...this.#sheets.keys()].at(-1));
    }

    /** Die Datei wurde woanders bearbeitet. Notizen und Punkte bleiben an ihrem Takt */
    async #update(path, original){
        const {sheetId} = this.#state.files[path];
        const read = await this.#read(path, original);
        this.#link(path, sheetId);
        if(!read) return;
        const {file, mei, meta} = read;
        const sheet = await this.#db.getSheetMetaData(sheetId);
        const {sheetBuffer} = await this.#db.getSheetBuffer(sheetId);
        const [oldIds, newIds] = [readIds(sheetBuffer), readIds(mei)];
        const shared = Object.assign({}, ...Object.keys(SHARED_GROUPS).map(group => toLocal(group, toShared(group, sheet, oldIds), newIds)));
        const sameStaves = Object.keys(sheet.staffInstrumentMap ?? {}).length === Object.keys(meta.staffInstrumentMap).length;
        await this.#setSheet(sheetId, {
            ...shared,
            title:meta.title, subtitle:meta.subtitle, composer:meta.composer, fileName:file.name,
            // Welche Stimmen man sieht und übt, bleibt eingestellt
            ...(sameStaves ? {} : {instruments:meta.instruments, staffInstrumentMap:meta.staffInstrumentMap}),
            options:{...sheet.options, defaultBPM:meta.defaultBPM},
            piece:{version:1, id:await pieceId(mei)}, text:null, hash:null
        }, mei, file);
        this.#changed.content.add(sheetId);
    }

    /** In der Cloud gelöscht: dann auch hier. In Konzerten bleibt der Platz als „fehlt“ stehen */
    async #removeGone(gone, missing){
        if(gone.length == 0) return;
        const isMany = gone.length >= MANY && gone.length > Object.keys(this.#state.files).length / 2;
        if(isMany && missing == "ask") throw new ManyMissing(gone.length);
        for(const path of gone){
            const {sheetId} = this.#state.files[path];
            delete this.#state.files[path];
            // Behalten heißt: gleich wieder hochladen
            if(isMany && missing == "keep") continue;
            const sheet = this.#sheets.get(sheetId);
            for(const concert of await this.#db.getConcerts()){
                if(!concert.items.includes(sheetId)) continue;
                const rows = programmeOf(concert).map(row => row.sheetId === sheetId ? {missing:{title:sheet.title, file:path, id:sheet.piece?.id ?? ""}} : row);
                await this.#db.saveConcert({...concert, ...fromProgramme(rows)}, concert.changed);
            }
            await this.#db.deleteFile(sheetId);
            this.#sheets.delete(sheetId);
            this.#changed.library = true;
        }
    }

    async #pushFiles(){
        const linked = new Set(Object.values(this.#state.files).map(({sheetId}) => sheetId));
        const fresh = [...this.#sheets.values()].filter(({id}) => !linked.has(id));
        let done = 0;
        for(const sheet of fresh){
            this.#onProgress(done++, fresh.length);
            await this.#attempt(sheet.fileName, async () => {
                // Von Stücken aus älteren Fassungen gibt es nur noch die umgewandelten Noten
                const original = await this.#db.getOriginal(sheet.id);
                const {sheetBuffer} = await this.#db.getSheetBuffer(sheet.id) ?? {};
                if(!original && !sheetBuffer) return;
                const name = safeName(original?.name ?? `${sheet.fileName.replace(/\.[^.]*$/, "")}.mei`);
                const path = this.#freePath(join(this.#pathOf(sheet.folderId ?? null), name), other => this.#remote.all.has(other));
                const etag = await uploadFile(this.#cloud, path, original?.data ?? sheetBuffer);
                this.#remote.files.set(path, {path, name:nameOf(path), etag, fileId:""});
                this.#remote.all.add(path);
                this.#addDirs(path);
                this.#link(path, sheet.id);
                if(nameOf(path) !== sheet.fileName) await this.#setSheet(sheet.id, {fileName:nameOf(path)});
            });
        }
        // Die Nummer vergibt erst der Server. Sie kommt beim nächsten Abgleich dazu
        for(const [path, entry] of Object.entries(this.#state.files)) entry.fileId ||= this.#remote.files.get(path)?.fileId ?? "";
    }

    /* ===== Notizen und Punkte ===== */

    /**
     * Je Stück eine Datei. Striche hängen in der App an zufälligen Nummern, dort stehen sie deshalb als „Takt 5“ (sheet_refs.js).
     * Dasselbe Stück in mehreren Ordnern hat gemeinsame Notizen und Punkte. Haben zwei Geräte etwas dazugeschrieben, bleibt beides.
     */
    async #syncData(){
        const groups = Object.keys(SHARED_GROUPS);
        const byPiece = new Map();
        for(const sheet of this.#sheets.values()){
            const id = await dataKey(sheet);
            byPiece.set(id, [...byPiece.get(id) ?? [], sheet]);
        }
        const stampOf = (sheet, group) => sheet.stamps?.[group] ?? (isEmpty(group, sheet) ? 0 : 1);

        for(const [id, sheets] of byPiece){
            if(!id) continue;
            const base = this.#state.data[id] ?? {etag:"", stamps:{}};
            const there = this.#remote.data.get(id);
            const isBehind = groups.some(group => sheets.some(sheet => stampOf(sheet, group) !== (base.stamps[group] ?? 0)));
            if(!isBehind && (there?.etag ?? "") === base.etag) continue;

            await this.#attempt(sheets[0].title, async () => {
                const path = `${PIECES}/${id}.json`;
                const doc = there ? JSON.parse(await (await downloadFile(this.#cloud, {path, name:path})).text()) : {};
                const ids = new Map();
                const idsOf = async (sheet) => {
                    if(!ids.has(sheet.id)) ids.set(sheet.id, readIds((await this.#db.getSheetBuffer(sheet.id)).sheetBuffer));
                    return ids.get(sheet.id);
                };
                const stamps = {};
                const last = {};
                let upload = false;
                for(const group of groups){
                    const known = base.stamps[group] ?? 0;
                    const cloud = doc[group]?.changed ?? 0;
                    // Alles, was seit dem letzten Abgleich dazukam: hier, in der Cloud, und wenn das Stück mehrmals da ist
                    const versions = cloud !== known ? [doc[group]] : [];
                    let isNew = false;
                    for(const sheet of sheets){
                        const changed = stampOf(sheet, group);
                        if(changed <= known || versions.some(version => version.changed === changed)) continue;
                        versions.push({changed, value:toShared(group, sheet, await idsOf(sheet))});
                        isNew = true;
                    }
                    if(isNew){
                        versions.sort((a, b) => a.changed - b.changed);
                        doc[group] = versions.reduce((older, newer) => ({changed:newer.changed + 1, value:mergeShared(group, base.last?.[group], newer.value, older.value)}));
                        upload = true;
                    }
                    stamps[group] = doc[group]?.changed ?? 0;
                    if(!doc[group]) continue;
                    last[group] = summarize(group, doc[group].value);
                    for(const sheet of sheets){
                        if(stampOf(sheet, group) === stamps[group]) continue;
                        const values = toLocal(group, doc[group].value, await idsOf(sheet));
                        await this.#db.applyGroup(sheet.id, group, values, stamps[group], sheet.stamps?.[group]);
                        Object.assign(sheet, values, {stamps:{...sheet.stamps, [group]:stamps[group]}});
                        this.#changed.sheets.add(sheet.id);
                        this.#changed.library = true;
                    }
                }
                const etag = upload ? await uploadFile(this.#cloud, path, JSON.stringify({title:sheets[0].title, ...doc}), there?.etag ?? "") : there?.etag ?? "";
                this.#state.data[id] = {etag, stamps, last};
            });
        }
    }

    /* ===== Konzerte ===== */

    async #syncConcerts(){
        const state = this.#state;
        const {concerts:remote} = this.#remote;
        const sheets = (await this.#db.getAllSheetMetadata());
        const paths = new Map(Object.entries(state.files).map(([path, {sheetId}]) => [sheetId, path]));
        const fileOf = (sheet) => paths.get(sheet.id) ?? sheet.fileName;
        const local = new Map((await this.#db.getConcerts()).map(concert => [concert.id, concert]));

        const key = ({id, file, title}) => id || file ? [id, file] : ["", "", title];
        /** Woran man erkennt, ob sich das Programm geändert hat. Dauer und Tempo gehören nicht dazu */
        const planOf = (concert) => JSON.stringify(programmeOf(concert).map(({sheetId, missing}) => {
            if(missing) return key(missing);
            const sheet = sheets.find(({id}) => id === sheetId);
            return sheet ? [sheet.piece?.id ?? "", fileOf(sheet)] : null;
        }).filter(Boolean));
        const wantedPath = (concert, old) => {
            const file = old && nameOf(old).slice(0, -EXTENSION.length) === concert.name ? concert.name : safeName(concert.name);
            const folder = this.#remote.concertDirs.has(concert.folder) ? concert.folder : concert.folder.split("/").filter(Boolean).map(safeName).join("/");
            return join(CONCERT_FOLDER, folder, `${file}${EXTENSION}`);
        };
        const placeOf = (path) => ({name:nameOf(path).slice(0, -EXTENSION.length), folder:dirOf(path).slice(CONCERT_FOLDER.length + 1)});
        const textOf = async (concert) => {
            const own = sheets.filter(({id}) => concert.items.includes(id));
            await completePieces(this.#db, own);
            return writeConcert(concert, own, fileOf);
        };
        const write = async (path, concert, etag) => {
            const plan = planOf(concert);
            const newEtag = await uploadFile(this.#cloud, path, await textOf(concert), etag);
            state.concerts[path] = {etag:newEtag, fileId:remote.get(path)?.fileId ?? "", concertId:concert.id, plan};
            remote.set(path, {...remote.get(path), path, etag:newEtag});
        };
        const save = async (concert, changed) => {
            const id = await this.#db.saveConcert(concert, changed);
            local.set(id, {missing:[], folder:"", ...concert, id});
            this.#changed.library = true;
            return local.get(id);
        };
        const resolve = (items) => fromProgramme(items.map(item => {
            const sheet = findPiece(item, sheets, {fileOf, strict:true});
            return sheet ? {sheetId:sheet.id} : {missing:item};
        }));
        /** Liest die Datei ein und ergänzt darin, was von Hand nicht dabeistand */
        const pull = async (path, concert) => {
            const entry = remote.get(path);
            const text = await (await downloadFile(this.#cloud, {path, name:nameOf(path)})).text();
            const parsed = readConcert(text, {byHand:true});
            if(!parsed){
                state.unreadable[path] = entry.etag;
                this.failed.push(nameOf(path));
                return;
            }
            delete state.unreadable[path];
            const written = JSON.stringify(parsed.items.map(key));
            const saved = await save({...concert, ...placeOf(path), ...resolve(parsed.items)}, entry.modified || Date.now());
            const plan = planOf(saved);
            state.concerts[path] = {etag:entry.etag, fileId:entry.fileId, concertId:saved.id, plan};
            if(plan !== written) await write(path, saved, entry.etag);
        };
        /** Beide geändert: Hinzugefügtes und Entferntes von beiden gilt, die Reihenfolge von der neueren Fassung */
        const settle = async (path, concert, last="[]") => {
            const entry = remote.get(path);
            const parsed = readConcert(await (await downloadFile(this.#cloud, {path, name:nameOf(path)})).text(), {byHand:true});
            if(!parsed) return await pull(path, concert);
            const here = programmeOf(concert).map(row => {
                const sheet = sheets.find(({id}) => id === row.sheetId);
                return {row, key:sheet ? [sheet.piece?.id ?? "", fileOf(sheet)] : key(row.missing ?? {})};
            });
            const there = parsed.items.map(item => {
                const sheet = findPiece(item, sheets, {fileOf, strict:true});
                return sheet ? {row:{sheetId:sheet.id}, key:[sheet.piece?.id ?? "", fileOf(sheet)]} : {row:{missing:item}, key:key(item)};
            });
            const isHereNewer = (concert.changed ?? 0) >= entry.modified;
            const merged = mergeLists(JSON.parse(last), ...isHereNewer ? [here, there] : [there, here]);
            const saved = await save({...concert, ...fromProgramme(merged.map(({row}) => row))}, Math.max(concert.changed ?? 0, entry.modified));
            await write(path, saved, entry.etag);
        };

        // Fehlende Stücke, die inzwischen da sind, rücken an ihren Platz
        for(const concert of [...local.values()]){
            if(concert.missing.length == 0) continue;
            const rows = programmeOf(concert).map(row => {
                const sheet = row.missing && findPiece(row.missing, sheets, {fileOf, strict:true});
                return sheet ? {sheetId:sheet.id} : row;
            });
            const next = fromProgramme(rows);
            if(next.missing.length < concert.missing.length) await save({...concert, ...next}, concert.changed);
        }

        const gone = new Set();
        for(const [path, entry] of Object.entries(state.concerts)){
            const concert = local.get(entry.concertId);
            const there = remote.get(path);
            if(!concert){
                delete state.concerts[path];
                if(there?.etag === entry.etag) await this.#attempt(path, async () => {
                    await this.#trash(path);
                    remote.delete(path);
                });
            }else if(!there) gone.add(path);
            else await this.#attempt(path, async () => {
                const changedHere = planOf(concert) !== entry.plan;
                const changedThere = there.etag !== entry.etag;
                if(changedHere && changedThere) await settle(path, concert, entry.plan);
                else if(changedThere) await pull(path, concert);
                else if(changedHere) await write(path, concert, there.etag);

                const wanted = wantedPath(concert, path);
                if(wanted === path || changedThere) return;
                const free = this.#freePath(wanted, other => remote.has(other));
                await moveEntry(this.#cloud, path, free);
                remote.set(free, {...remote.get(path), path:free});
                remote.delete(path);
                state.concerts[free] = state.concerts[path];
                delete state.concerts[path];
            });
        }

        for(const [path, entry] of [...remote]){
            if(state.concerts[path] || state.unreadable[path] === entry.etag) continue;
            await this.#attempt(path, async () => {
                const from = [...gone].find(old => (entry.fileId && state.concerts[old].fileId === entry.fileId) || state.concerts[old].etag === entry.etag);
                if(from){
                    gone.delete(from);
                    const known = state.concerts[from];
                    delete state.concerts[from];
                    const concert = local.get(known.concertId);
                    if(known.etag !== entry.etag) return await pull(path, concert);
                    await save({...concert, ...placeOf(path)}, concert.changed);
                    state.concerts[path] = {...known, fileId:entry.fileId};
                    return;
                }
                const linked = new Set(Object.values(state.concerts).map(({concertId}) => concertId));
                const same = [...local.values()].find(concert => !linked.has(concert.id) && wantedPath(concert, path) === path);
                if(same) await settle(path, same);
                else await pull(path, undefined);
            });
        }
        for(const path of gone){
            await this.#db.deleteConcert(state.concerts[path].concertId);
            local.delete(state.concerts[path].concertId);
            delete state.concerts[path];
            this.#changed.library = true;
        }
        const linked = new Set(Object.values(state.concerts).map(({concertId}) => concertId));
        for(const concert of local.values()){
            if(linked.has(concert.id)) continue;
            const path = this.#freePath(wantedPath(concert), other => remote.has(other));
            await this.#attempt(path, () => write(path, concert, ""));
        }
        await this.#syncConcertFolders();
    }

    /** Auch leere Ordner sollen überall gleich sein */
    async #syncConcertFolders(){
        const state = this.#state;
        const known = new Set(state.concertFolders ?? []);
        const here = new Set(await this.#db.getConcertFolders());
        const files = Object.keys(state.concerts);
        const there = new Set(this.#remote.concertDirs);
        for(const file of files) for(let dir = dirOf(file); isInside(dir, CONCERT_FOLDER); dir = dirOf(dir)) there.add(dir.slice(CONCERT_FOLDER.length + 1));
        const isUsed = (folder) => files.some(file => isInside(file, `${CONCERT_FOLDER}/${folder}`));
        const before = here.size;
        let changed = false;

        // Tiefste zuerst, damit leere Ordner in leeren Ordnern mit verschwinden
        for(const folder of [...there].sort((a, b) => b.length - a.length)){
            if(here.has(folder)) continue;
            const path = `${CONCERT_FOLDER}/${folder}`;
            if(!known.has(folder)){
                here.add(folder);
                changed = true;
            }else if(!isUsed(folder) && ![...this.#remote.concertAll].some(other => isInside(other, path) && !this.#remote.concerts.has(other) && !other.toLowerCase().endsWith(EXTENSION))) await this.#attempt(path, async () => {
                await this.#trash(path);
                for(const other of [...this.#remote.concertAll]) if(other === path || isInside(other, path)) this.#remote.concertAll.delete(other);
                there.delete(folder);
            });
        }
        for(const folder of [...here].sort((a, b) => b.length - a.length)){
            if(there.has(folder)) continue;
            if(known.has(folder) && !isUsed(folder)){
                here.delete(folder);
                changed = true;
            }else await this.#attempt(folder, () => createFolder(this.#cloud, `${CONCERT_FOLDER}/${folder}`));
        }
        if(changed || here.size !== before){
            await this.#db.saveConcertFolders([...here]);
            this.#changed.library = true;
        }
        state.concertFolders = [...here];
    }
}
