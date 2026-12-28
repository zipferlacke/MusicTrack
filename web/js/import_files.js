import {FileHelper} from "./music_metadata_extender.js"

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

/**
 * Wandelt Dateien um und speichert sie lokal ab
 * @param {import("./music_db.js").MusicDB} db_helper
 * @param {Iterable<File>} files
 * @param {{folderId?:number|null, source?:object|null}} [target]
 * @returns {Promise<{ids:number[], failed:string[]}>} Ids der gespeicherten Stücke und Namen der nicht lesbaren Dateien
 */
export async function importFiles(db_helper, files, target={}){
    const ids = [];
    const failed = [];
    for(const original of files){
        if(!isMusicFile(original.name)) continue;
        try{
            const {file, mei, meta} = await readFile(original);
            ids.push(await db_helper.saveFile(meta, mei, file, target));
        }catch(error){
            console.error(`${original.name}:`, error);
            failed.push(original.name);
        }
    }
    return {ids, failed};
}
