import {FileHelper} from "./music_metadata_extender.js"
import {findDoubleStaffs} from "./voice_parts.js";

export const validExtensions = ['mxl', 'musicxml', 'xml', 'mei'];
export const validMimeTypes = ["application/x-mei+xml","application/octet-stream","application/vnd.recordare.musicxml+xml","application/vnd.recordare.musicxml","text/xml"];

/**
 * Prüft die Dateiendung
 * @param {string} fileName
 * @returns {boolean}
 */
export function isMusicFile(fileName){
    return validExtensions.includes(musicFileName(fileName).split('.').pop().toLowerCase());
}

/**
 * Geteilte Noten heißen teils „Titel.mei.txt“, weil Chrome .mei nicht teilt
 * @param {string} fileName
 * @returns {string}
 */
function musicFileName(fileName){
    return fileName.replace(/\.(mei|musicxml|xml)\.txt$/i, ".$1");
}

let reader = null;

/**
 * Liest eine Notendatei
 * @param {File} original
 * @returns {Promise<{file:File, mei:string, meta:object}>}
 */
export async function readFile(original){
    if(!reader){
        // Das Notenmodul ist groß und wird erst gebraucht, wenn wirklich etwas eingelesen wird
        const {MusicSheet} = await import("./music_sheet.js");
        reader ??= {fileHelper:new FileHelper(), musicSheet:new MusicSheet(null)};
    }
    const file = new File([original], musicFileName(original.name), {type:original.type});
    const fileString = await reader.fileHelper.convertFiletoSting(file.name, await file.arrayBuffer());
    if(!await reader.musicSheet.loadMusic(fileString, 1, false)) throw new Error("nicht lesbar");
    const mei = reader.musicSheet.getMEIFile();
    return {file, mei, meta:reader.fileHelper.extendMetaDataMEI(mei)};
}

/** Ob nicht klar ist, ob in einer Zeile zwei Stimmen stehen */
function isUnsure(mei){
    // Meistens steht nirgends mehr als eine Note
    if(!/<chord|<layer [^>]*n="[2-9]"/.test(mei)) return false;
    return [...findDoubleStaffs(new DOMParser().parseFromString(mei, "text/xml")).values()].some(({isUnsure}) => isUnsure);
}

/**
 * Wandelt Dateien um und speichert sie lokal ab
 * @param {import("./music_db.js").MusicDB} db_helper
 * @param {Iterable<File>} files
 * @param {{folderId?:number|null, source?:object|null}} [target]
 * @returns {Promise<{ids:number[], failed:string[], unsure:number[]}>} Ids der gespeicherten Stücke, Namen der nicht lesbaren Dateien
 *  und Ids der Stücke, bei denen nicht klar ist, ob irgendwo zwei Stimmen in einer Zeile stehen
 */
export async function importFiles(db_helper, files, target={}){
    const ids = [];
    const failed = [];
    const unsure = [];
    for(const original of files){
        if(!isMusicFile(original.name)) continue;
        try{
            const {file, mei, meta} = await readFile(original);
            const sheetId = await db_helper.saveFile(meta, mei, file, target);
            ids.push(sheetId);
            if(isUnsure(mei)) unsure.push(sheetId);
        }catch(error){
            console.error(`${original.name}:`, error);
            failed.push(original.name);
        }
    }
    return {ids, failed, unsure};
}
