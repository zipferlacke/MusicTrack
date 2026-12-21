import {MusicSheet} from "./music_sheet.js"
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

/**
 * Wandelt Dateien um und speichert sie lokal ab
 * @param {import("./music_db.js").MusicDB} db_helper
 * @param {Iterable<File>} files
 * @param {{folderId?:number|null, source?:object|null}} [target]
 * @returns {Promise<{ids:number[], failed:string[]}>} Ids der gespeicherten Stücke und Namen der nicht lesbaren Dateien
 */
export async function importFiles(db_helper, files, target={}){
    const fileHelper = new FileHelper();
    const musicSheet = new MusicSheet(null);
    const ids = [];
    const failed = [];
    for(const original of files){
        if(!isMusicFile(original.name)) continue;
        const file = new File([original], musicFileName(original.name), {type:original.type});
        try{
            const fileString = await fileHelper.convertFiletoSting(file.name, await file.arrayBuffer());
            if(!await musicSheet.loadMusic(fileString, 1, false)) throw new Error("nicht lesbar");
            const mei = musicSheet.getMEIFile();
            ids.push(await db_helper.saveFile(fileHelper.extendMetaDataMEI(mei), mei, file, target));
        }catch(error){
            console.error(`${file.name}:`, error);
            failed.push(file.name);
        }
    }
    return {ids, failed};
}
