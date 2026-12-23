import {compareNames} from "./i18n.js";
import {openDB} from './libs/idb.js'
import * as Types from "./types.js";

const DB_NAME = 'MusicAppDB';
const DB_VERSION = 3;
/** Inbox und settings gehören nur zu diesem Gerät */
const BACKUP_STORES = ['sheetMetaData', 'sheetBuffers', 'folders', 'concerts', 'clouds'];

export class MusicDB {
    constructor() {
        this.dbPromise = openDB(DB_NAME, DB_VERSION, {
            upgrade(db, oldVersion, newVersion, transaction) {
                if (oldVersion < 2) { 
                    if (db.objectStoreNames.contains('sheetData')) {
                        db.deleteObjectStore('sheetData'); // Löscht den alten Store
                        console.log("Alte Tabelle: 'sheetData' wurde gelöscht.");
                    }
                }

                if (!db.objectStoreNames.contains('inbox')) {
                    db.createObjectStore('inbox', { keyPath: 'id', autoIncrement: true });
                }
                
                // 2. Erstellen/Aktualisieren der neuen Stores
                
                // Überprüfen und Erstellen von 'sheetMetaData'
                if (!db.objectStoreNames.contains('sheetMetaData')) {
                    const filesStore = db.createObjectStore('sheetMetaData', { keyPath: 'id', autoIncrement: true });
                    filesStore.createIndex('title', 'title', { unique: false });
                }

                // Überprüfen und Erstellen von 'sheetBuffers'
                if (!db.objectStoreNames.contains('sheetBuffers')) {
                    db.createObjectStore('sheetBuffers', { keyPath: 'id' });
                }

                // Überprüfen und Erstellen von 'settings' (wenn es noch nicht existiert)
                if (!db.objectStoreNames.contains('settings')) {
                    db.createObjectStore('settings', { keyPath: 'setting_name' });
                }

                // Ordner, Konzerte und Cloud-Zugänge (ab Version 3)
                for (const name of ['folders', 'concerts', 'clouds']) {
                    if (!db.objectStoreNames.contains(name)) {
                        db.createObjectStore(name, { keyPath: 'id', autoIncrement: true });
                    }
                }
            },
            blocked() {
                console.warn("Datenbank-Update wartet: MusicTrack ist noch in einem anderen Tab offen.");
            },
            blocking(currentVersion, blockedVersion, event) {
                event.target.close();
            },
        });
    }
    

    /**
     * Speichert eine neue Musikdatei und ihre Metadaten
     * @param {{title:string, subtitle:string, composer:string, instruments:Types.Instrument[], staffInstrumentMap:{<number>:Types.Instrument ,internal:{<number>:number}}}} fileMetaData
     * @param {string} fileString
     * @param {File} file
     * @param {{folderId?:number|null, source?:object|null}} [param3] Zielordner und ggf. Herkunft (Cloud)
     * @returns {Promise<number>} Die ID der neuen Datei
     */
    async saveFile(fileMetaData, fileString, file, {folderId=null, source=null}={}) {
        const db = await this.dbPromise;
		
        //Metadaten werden geschriben
        const tx = db.transaction('sheetMetaData', 'readwrite');
        /**@type {Types.SheetMetaData} */
        const sheetMetaData = {
            title: fileMetaData.title,
            subtitle: fileMetaData.subtitle,
            composer: fileMetaData.composer,
            instruments: fileMetaData.instruments,
            staffInstrumentMap: fileMetaData.staffInstrumentMap,
            fileName: file.name,
            mimeType: file.type,
            noteAnnotations:[],
            ink:[],
            measureStats:{},
            folderId,
            source,
            score: 0,
            creationTime: Date.now(),
            lastUsed: Date.now(),
            options:{mode:"normal", defaultBPM:fileMetaData.defaultBPM, bpm:fileMetaData.currentBPM, firstOpen:true, skipRest:"auto", noteAnalyse:"holding", showNoteNames:[], drawNoteDiagrams:true}
        }
        const sheetId = await tx.store.add(sheetMetaData);await tx.done;

        //Buffer wird geschrieben
        const tx2 = db.transaction('sheetBuffers', 'readwrite');
        tx2.store.put({
            id: sheetId,
            sheetBuffer: fileString,
        });await tx2.done;
        return sheetId;
    }
    
    /**
     * Setzt die ID der aktuell aktiven Musikdatei in den Settings Store
     * @param {number} sheetId
     */
    async setActiveFileId(sheetId) {
        const db = await this.dbPromise;
        const tx = db.transaction('settings', 'readwrite');
        
        await tx.store.put({
            setting_name: 'activeFileId',
            value: sheetId
        });
        
        await tx.done;
    }

    /**
     * Setzt eine neue Version
     * @param {string} version
     */
    async setAppVersion(version) {
        const db = await this.dbPromise;
        const tx = db.transaction('settings', 'readwrite');

        await tx.store.put({
            setting_name: 'version',
            value: version
        });
        
        await tx.done;
    }

    /**
     * Ruft die ID der aktuell aktiven Datei ab
     * @returns {Promise<string|null>}
     */
    async getAppVersion() {
        const db = await this.dbPromise;
        const setting = await db.get('settings', 'version');
        
        return setting ? setting.value : null;
    }

    /**
     * Setzt eine neue Version
     * @param {string} version
     */
    async setServiceVersion(version) {
        const db = await this.dbPromise;
        const tx = db.transaction('settings', 'readwrite');

        await tx.store.put({
            setting_name: 'serviceVersion',
            value: version
        });
        
        await tx.done;
    }

    /**
     * Ruft die ID der aktuell aktiven Datei ab
     * @returns {Promise<string|null>}
     */
    async getServiceVersion() {
        const db = await this.dbPromise;
        const setting = await db.get('settings', 'serviceVersion');
        
        return setting ? setting.value : null;
    }

    /**
     * Ändert Metadaten von einem Stück. Lesen und Schreiben laufen in einer Transaktion,
     * damit sich gleichzeitige Änderungen nicht überschreiben.
     * @param {number} sheetId
     * @param {(sheet:Types.SheetMetaData)=>void} change
     */
    async updateSheet(sheetId, change) {
        const db = await this.dbPromise;
        const tx = db.transaction('sheetMetaData', 'readwrite');
        const sheetMetaData = await tx.store.get(sheetId);
        if (sheetMetaData) {
            change(sheetMetaData);
            await tx.store.put(sheetMetaData);
        }
        await tx.done;
    }

    /**
     * Updatet zu Timestamp: lastUsed für Sheet
     */
    async updateLastUsed() {
        await this.updateSheet(await this.getActiveFileId(), sheet => {sheet.lastUsed = Date.now()});
    }

    /**
     * Setzt einen neuen sheetScore für das Sheet
     * @param {number} sheetId
     * @param {number} sheetScore
     */
    async setSheetScore(sheetId, sheetScore) {
        await this.updateSheet(sheetId, sheet => {sheet.score = sheetScore});
    }

    /**
     * Speichert die Textanmerkungen vom Sheet
     * @param {number} sheetId
     * @param {{id:string, text:string}[]} noteAnnotations
     */
    async setSheetNoteAnnotations(sheetId, noteAnnotations) {
        await this.updateSheet(sheetId, sheet => {sheet.noteAnnotations = noteAnnotations});
    }

    /**
     * Setzt neue Einstellungen für das Sheet
     * @param {number} sheetId
     * @param {Types.SheetMetaData.options} sheetOptions
     */
    async setSheetOptions(sheetId, sheetOptions) {
        await this.updateSheet(sheetId, sheet => {sheet.options = {...sheet.options, ...sheetOptions}});
    }

    /**
     * Aktualisiert die Sichtbarkeit/Anaylse von den Instrumenten
     * @param {number} sheetId
     * @param {Types.SheetMetaData} sheetData
     */
    async updateSheetInstruments(sheetId, sheetData) {
        await this.updateSheet(sheetId, sheet => {
            sheet.instruments = sheetData.instruments;
            sheet.staffInstrumentMap = sheetData.staffInstrumentMap;
        });
    }

    /**
     * Ruft die ID der aktuell aktiven Datei ab
     * @returns {Promise<number|null>}
     */
    async getActiveFileId() {
        const db = await this.dbPromise;
        const setting = await db.get('settings', 'activeFileId');
        
        return setting ? setting.value : null;
    }

    /**
     * Ruft die MetaDaten der übergebenden Datei ab.
     * @returns {Promise<Types.SheetMetaData|null>}
     */
    async getSheetMetaData(sheetId) {
        if (sheetId === null) return null;
        const db = await this.dbPromise;
        return await db.get('sheetMetaData', sheetId);
    }
    
    /**
     * Ruft den Buffer der übergebenden Datei ab.
     * @returns {Promise<ArrayBuffer|null>}
     */
    async getSheetBuffer(sheetId) {
        if (sheetId === null) return null;
        const db = await this.dbPromise;
        return await db.get('sheetBuffers', sheetId);
    }

    

    /**
     * Gibt an ob der Nutzer das erstmal da ist
     * @returns {Promise<boolean>}
     */
    async isFirstTime() {
        const db = await this.dbPromise;
        let isFirstTime = await db.get('settings', "isFirstTime");
        if(isFirstTime == null) {
            isFirstTime = true;
            const tx = db.transaction('settings', 'readwrite');
        
            await tx.store.put({
                setting_name: 'isFirstTime',
                value: false
            });
        
            await tx.done;
        }else{
            
            isFirstTime = isFirstTime.value
        }
        return isFirstTime;
    }


    /**
     * Ruft die MetaDaten der aktiven Datei ab
     * @returns {Promise<Types.SheetMetaData|null>}
     */
    async getActiveSheetMetaData() {
        const activeId = await this.getActiveFileId();
        return await this.getSheetMetaData(activeId);
    }

    /**
     * Ruft den Buffer der aktiven Datei ab
     * @returns {Promise<ArrayBuffer|null>}
     */
    async getActiveSheetBuffer() {
        const activeId = await this.getActiveFileId();
        return await this.getSheetBuffer(activeId);
    }
    
    /**
     * Ruft die ID, den Titel und den Score aller gespeicherten Musikstücke ab.
     * @returns {Promise<Array<{id: number,fileName:string, title: string, subtitle:string, composer:string, instruments:string[], score: number, lastUsed:number, folderId:number|null, source:object|null, measureStats:object}>>}
     */
    async getAllSheetMetadata() {
        const db = await this.dbPromise;
        
        // Ruft alle Objekte aus dem 'files' Store ab
        const allFiles = await db.getAll('sheetMetaData');
        
        // Mappt die Ergebnisse, um nur ID, Titel und Score zurückzugeben
        return allFiles.map(file => ({
            id: file.id,
            fileName: file.fileName,
            title: file.title,
            subtitle: file.subtitle,
            composer: file.composer,
            instruments: Object.values(file.instruments ?? {}).map(({name}) => name).filter(Boolean),
            score: file.score,
            lastUsed: file.lastUsed,
            folderId: file.folderId ?? null,
            source: file.source ?? null,
            concertTags: file.concertTags ?? [],
            hash: file.hash ?? null,
            piece: file.piece ?? null,
            text: file.text ?? null,
            bpm: file.options?.bpm ?? 120,
            defaultBPM: file.options?.defaultBPM ?? 120,
            measureStats: file.measureStats ?? {}
        }));
    }

    /**
     * Gibt alle Ordner nach Namen sortiert aus
     * @returns {Promise<{id:number, name:string, parentId:number|null}[]>}
     */
    async getFolders() {
        const db = await this.dbPromise;
        const folders = await db.getAll('folders');
        return folders.sort((a, b) => compareNames(a.name, b.name));
    }

    /**
     * Legt einen Ordner an oder ändert ihn
     * @param {{id?:number, name:string, parentId:number|null}} folder
     * @returns {Promise<number>} Id vom Ordner
     */
    async saveFolder(folder) {
        const db = await this.dbPromise;
        return await db.put('folders', folder);
    }

    /**
     * Löscht einen Ordner. Der Inhalt rutscht eine Ebene nach oben, Stücke gehen nie verloren.
     * @param {number} folderId
     */
    async deleteFolder(folderId) {
        const db = await this.dbPromise;
        const tx = db.transaction(['folders', 'sheetMetaData'], 'readwrite');
        const folderStore = tx.objectStore('folders');
        const sheetStore = tx.objectStore('sheetMetaData');
        const folder = await folderStore.get(folderId);
        const parentId = folder?.parentId ?? null;

        for (const child of await folderStore.getAll()) {
            if (child.parentId === folderId) await folderStore.put({...child, parentId});
        }
        for (const sheet of await sheetStore.getAll()) {
            if (sheet.folderId === folderId) await sheetStore.put({...sheet, folderId:parentId});
        }
        await folderStore.delete(folderId);
        await tx.done;
    }

    /**
     * Gibt alle Konzerte aus, das zuletzt genutzte zuerst.
     * Ein Konzert ist ein Tag an den Stücken: concertTags = [{id:Konzert, position:Platz im Programm}].
     * @returns {Promise<{id:number, name:string, items:number[], lastUsed:number}[]>}
     */
    async getConcerts() {
        const db = await this.dbPromise;
        const [concerts, sheets] = await Promise.all([db.getAll('concerts'), db.getAll('sheetMetaData')]);
        return concerts
            .map(concert => ({...concert, items:this.#concertItems(concert.id, sheets)}))
            .sort((a, b) => b.lastUsed - a.lastUsed);
    }

    /**
     * @param {number} concertId
     * @returns {Promise<{id:number, name:string, items:number[], lastUsed:number}|undefined>}
     */
    async getConcert(concertId) {
        return (await this.getConcerts()).find(({id}) => id === concertId);
    }

    /**
     * Ids der Stücke mit diesem Konzert-Tag in Spielreihenfolge
     */
    #concertItems(concertId, sheets) {
        return sheets
            .flatMap(sheet => (sheet.concertTags ?? []).filter(({id}) => id === concertId).map(({position}) => ({position, sheetId:sheet.id})))
            .sort((a, b) => a.position - b.position)
            .map(({sheetId}) => sheetId);
    }

    /**
     * Legt ein Konzert an oder ändert es. Name und Tags werden zusammen gespeichert.
     * @param {{id?:number, name:string, items:number[]}} concert items = Ids der Stücke in Spielreihenfolge
     * @returns {Promise<number>} Id vom Konzert
     */
    async saveConcert({items, ...concert}) {
        const db = await this.dbPromise;
        const tx = db.transaction(['concerts', 'sheetMetaData'], 'readwrite');
        const concertId = await tx.objectStore('concerts').put({...concert, lastUsed:Date.now()});
        await this.#tagSheets(tx.objectStore('sheetMetaData'), concertId, items);
        await tx.done;
        return concertId;
    }

    /**
     * Löscht ein Konzert samt Tags. Die Stücke bleiben erhalten.
     * @param {number} concertId
     */
    async deleteConcert(concertId) {
        const db = await this.dbPromise;
        const tx = db.transaction(['concerts', 'sheetMetaData'], 'readwrite');
        await tx.objectStore('concerts').delete(concertId);
        await this.#tagSheets(tx.objectStore('sheetMetaData'), concertId, []);
        await tx.done;
    }

    async #tagSheets(store, concertId, items) {
        for (const sheet of await store.getAll()) {
            const old = sheet.concertTags ?? [];
            const other = old.filter(({id}) => id !== concertId);
            const own = items.flatMap((sheetId, position) => sheetId === sheet.id ? [{id:concertId, position}] : []);
            if (own.length > 0 || other.length !== old.length) await store.put({...sheet, concertTags:[...other, ...own]});
        }
    }

    /**
     * Merkt sich, welches Konzert gerade an welcher Stelle gespielt wird
     * @param {{id:number, index:number}|null} active null = einzelnes Stück
     */
    async setActiveConcert(active) {
        const db = await this.dbPromise;
        await db.put('settings', {setting_name:'activeConcert', value:active});
    }

    /**
     * @returns {Promise<{id:number, index:number}|null>}
     */
    async getActiveConcert() {
        const db = await this.dbPromise;
        return (await db.get('settings', 'activeConcert'))?.value ?? null;
    }

    /**
     * Gibt alle Cloud-Zugänge aus
     * @returns {Promise<import("./cloud.js").Cloud[]>}
     */
    async getClouds() {
        const db = await this.dbPromise;
        return await db.getAll('clouds');
    }

    /**
     * @param {import("./cloud.js").Cloud} cloud
     * @returns {Promise<number>} Id vom Zugang
     */
    async saveCloud(cloud) {
        const db = await this.dbPromise;
        return await db.put('clouds', cloud);
    }

    /**
     * Ändert einen Zugang. Zeigt er danach auf einen anderen Ordner, werden die Pfade der schon geholten
     * Stücke angepasst, sonst gälten sie alle wieder als neu
     * @param {import("./cloud.js").Cloud} cloud
     * @param {string} oldBase
     */
    async updateCloud(cloud, oldBase) {
        const db = await this.dbPromise;
        const folder = (base) => decodeURIComponent(new URL(base).pathname);
        const [from, to] = [folder(oldBase), folder(cloud.base)];
        const tx = db.transaction(['clouds', 'sheetMetaData'], 'readwrite');
        tx.objectStore('clouds').put(cloud);
        if (from !== to) {
            const store = tx.objectStore('sheetMetaData');
            for (const sheet of await store.getAll()) {
                if (sheet.source?.cloudId !== cloud.id || !(from + sheet.source.path).startsWith(to)) continue;
                await store.put({...sheet, source:{...sheet.source, path:(from + sheet.source.path).slice(to.length)}});
            }
        }
        await tx.done;
    }

    /**
     * Entfernt einen Zugang. Bereits geholte Stücke bleiben.
     * @param {number} cloudId
     */
    async deleteCloud(cloudId) {
        const db = await this.dbPromise;
        await db.delete('clouds', cloudId);
    }

    /**
     * Löscht ein Musikstück anhand seiner ID aus der Datenbank.
     * @param {number} id - Die ID des zu löschenden Musikstücks.
     * @returns {Promise<void>}
     */
    async deleteFile(id) {
        const db = await this.dbPromise;
        
        const tx = db.transaction('sheetMetaData', 'readwrite');
        await tx.store.delete(id); await tx.done;
        const tx2 = db.transaction('sheetBuffers', 'readwrite');
        await tx2.store.delete(id); await tx2.done;
        
        console.log(`Musikstück mit ID ${id} erfolgreich gelöscht.`);
    }

    /**
     * Alles, was zu einem Backup gehört, so wie es in der Datenbank steht
     * @returns {Promise<import("./backup.js").BackupData>}
     */
    async exportData() {
        const db = await this.dbPromise;
        const tx = db.transaction(BACKUP_STORES);
        return Object.fromEntries(await Promise.all(BACKUP_STORES.map(async name => [name, await tx.objectStore(name).getAll()])));
    }

    /**
     * Schreibt ein Backup in einem Rutsch. Geht etwas schief, bleibt alles, wie es war.
     * @param {import("./backup.js").BackupData} data
     * @param {boolean} replace vorher alles löschen
     */
    async importData(data, replace) {
        const db = await this.dbPromise;
        const tx = db.transaction([...BACKUP_STORES, 'settings'], 'readwrite');
        const writes = BACKUP_STORES.flatMap(name => {
            const store = tx.objectStore(name);
            return [replace && store.clear(), ...data[name].map(entry => store.put(entry))];
        });
        if (replace) {
            // Die Nummern der Stücke stimmen nicht mehr
            for (const name of ['activeFileId', 'activeConcert']) writes.push(tx.objectStore('settings').delete(name));
        }
        await Promise.all([...writes, tx.done]);
    }

    /**
     * Speichert ein File in die Inbox
     * @param {*} file 
     * @return {Promise<void>}
     */
    async saveToInbox(file) {
        const db = await this.dbPromise;
        const tx = db.transaction('inbox', 'readwrite');
        await tx.store.put({type:"file", data:file});
        await tx.done;
    };

    /**
     * Gibt die gesammte Inbox aus
     * @return {Promise<{type:"file", data:obj}[]>}
     */
    async getInbox() {
        const db = await this.dbPromise;
        return await db.getAll('inbox');
    };
    /**
     * Löscht ein InboxElemnt anhand seiner ID aus der Datenbank.
     * @param {number} id - Die ID des zu löschenden Musikstücks.
     * @returns {Promise<void>}
     */
    async deleteInbox(id) {
        const db = await this.dbPromise;
        
        const tx = db.transaction('inbox', 'readwrite');
        await tx.store.delete(id); await tx.done;        
        console.log(`Inbox mit ID ${id} erfolgreich gelöscht.`);
    }
}
