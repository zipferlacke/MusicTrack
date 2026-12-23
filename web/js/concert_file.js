import {busy} from "./busy.js";
import {userDialog} from "./dialog.js";
import {t} from "./i18n.js";
import {completePieces, formatTime, playTime} from "./piece.js";
import {shareFile} from "./share.js";
import {composerName, escapeHtml} from "./utils.js";

/**
 * Konzerte als Datei weitergeben. Darin stehen nur Name und Reihenfolge, nicht die Noten selbst:
 *
 *   MusicTrack-Konzert
 *
 *   Name:  Adventskonzert
 *   Dauer: 9:34 min (2 Stücke, ohne Pausen)
 *
 *   1. Stille Nacht
 *      Datei:     Stille Nacht.mxl
 *      Komponist: Franz Xaver Gruber
 *      Dauer:     3:05 min bei Tempo 90
 *      ID:        3f9a-07c1-b2e4-55d0
 *
 * Die Wörter sind in jeder Sprache gleich, damit jeder die Datei einlesen kann. Gelesen werden Name, Titel, Datei
 * und ID, der Rest ist zum Gucken. Die ID kommt aus den Tönen, sie ist also auch bei anderen Dateinamen gleich.
 *
 * Von Hand reicht je Stück eine Zeile mit Titel oder Datei. Beim Abgleich mit der Cloud (sync.js) ergänzt
 * MusicTrack den Rest:
 *
 *   1. Stille Nacht
 *   2. Blasorchester/Marsch.mxl
 */
const HEADER = "MusicTrack-Konzert";
const EXTENSION = ".mtrack";
const MAX_SIZE = 1_000_000;

/** Geteilt heißt die Datei teils „Name.mtrack.txt“, siehe shareFile() */
export const isConcertFile = (fileName) => /\.mtrack(\.txt)?$/i.test(fileName);

const oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();

/**
 * Programm mit den Stücken, die nicht in der App sind
 * @param {{items:number[], missing?:import("./music_db.js").MissingPiece[]}} concert
 * @returns {{sheetId?:number, missing?:import("./music_db.js").MissingPiece}[]}
 */
export function programmeOf({items, missing=[]}){
    const rows = [];
    for(let index = 0; index <= items.length; index++){
        rows.push(...missing.filter(({before}) => before === index || (index == items.length && before > index)).map(piece => ({missing:piece})));
        if(index < items.length) rows.push({sheetId:items[index]});
    }
    return rows;
}

/** Gegenstück zu programmeOf */
export function fromProgramme(rows){
    const items = [];
    const missing = [];
    for(const row of rows){
        if(row.sheetId !== undefined) items.push(row.sheetId);
        else missing.push({...row.missing, before:items.length});
    }
    return {items, missing};
}

/**
 * @param {{name:string, items:number[], missing?:object[]}} concert
 * @param {object[]} sheets mit Kennung und Dauer
 * @param {(sheet:object)=>string} [fileOf] welche Datei genannt wird
 * @returns {string}
 */
export function writeConcert(concert, sheets, fileOf=({fileName}) => fileName){
    const rows = programmeOf(concert)
        .map(({sheetId, missing}) => ({missing, sheet:sheets.find(({id}) => id === sheetId)}))
        .filter(({sheet, missing}) => sheet || missing);
    const items = rows.map(({sheet}) => sheet).filter(Boolean);
    const total = items.reduce((sum, sheet) => sum + playTime(sheet), 0);
    return [
        HEADER,
        "",
        `Name:  ${oneLine(concert.name)}`,
        `Dauer: ${formatTime(total)} (${items.length} ${items.length == 1 ? "Stück" : "Stücke"}, ohne Pausen)`,
        ...rows.flatMap(({sheet, missing}, index) => missing ? [
            "",
            `${index+1}. ${oneLine(missing.title)}`,
            ...(missing.file && missing.file !== missing.title ? [`   Datei:     ${oneLine(missing.file)}`] : []),
            ...(missing.id ? [`   ID:        ${missing.id}`] : [])
        ] : [
            "",
            `${index+1}. ${oneLine(sheet.title)}`,
            `   Datei:     ${oneLine(fileOf(sheet))}`,
            composerName(sheet.composer) && `   Komponist: ${oneLine(sheet.composer)}`,
            `   Dauer:     ${formatTime(playTime(sheet))} bei Tempo ${sheet.bpm}`,
            `   ID:        ${sheet.piece?.id ?? "-"}`
        ].filter((line, position) => position == 0 || line))
    ].join("\n") + "\n";
}

/**
 * @param {string} text
 * @param {{byHand?:boolean}} [options] byHand = die Kopfzeile darf fehlen
 * @returns {{name:string, items:{title:string, file:string, id:string}[]}|null} null = keine Konzert-Datei
 */
export function readConcert(text, {byHand=false}={}){
    const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
    const hasHeader = lines[0].trim() == HEADER;
    if(!hasHeader && !byHand) return null;
    let name = "";
    const items = [];
    for(const line of lines.slice(hasHeader ? 1 : 0)){
        const title = line.match(/^\s*(?:\d+[.)]|[-*])\s+(\S.*)$/)?.[1].trim();
        const [, key, value] = line.match(/^\s*(Name|Datei|ID):\s*(.*)$/i) ?? [];
        if(title !== undefined) items.push({title, file:MUSIC_FILE.test(title) ? title : "", id:""});
        else if(key?.toLowerCase() == "name" && items.length == 0) name = value.trim();
        else if(key?.toLowerCase() == "datei" && items.length > 0) items.at(-1).file = value.trim();
        else if(key?.toLowerCase() == "id" && items.length > 0 && value.trim() != "-") items.at(-1).id = value.trim().toLowerCase();
    }
    return hasHeader || items.length > 0 ? {name, items} : null;
}

const MUSIC_FILE = /\.(mxl|musicxml|xml|mei)$/i;
const plain = (text) => oneLine(text).normalize("NFC").toLowerCase();
const baseName = (path) => path.split("/").at(-1);

/**
 * Sucht das Stück zu einem Eintrag. Mit ID zählen nur die Töne, sonst Datei und Titel. Passen mehrere, wird keins genommen.
 * @param {{title:string, file:string, id:string}} item
 * @param {object[]} sheets mit Kennung
 * @param {{fileOf?:(sheet:object)=>string, strict?:boolean}} [options] strict = zur ID muss auch Titel oder Dateiname passen.
 *      Beim Import von anderen darf beides anders sein, in der eigenen Sammlung wäre es ein anderes Lied auf dieselbe Melodie
 * @returns {object|undefined}
 */
export function findPiece({title, file, id}, sheets, {fileOf=({fileName}) => fileName, strict=false}={}){
    const sameFile = (sheet) => file && plain(fileOf(sheet)) === plain(file);
    const sameTitle = (sheet) => plain(sheet.title) === plain(title);
    if(id){
        const matches = sheets.filter(({piece}) => piece?.id === id);
        const sameName = (sheet) => file && plain(baseName(fileOf(sheet))) === plain(baseName(file));
        return matches.find(sameFile) ?? matches.find(sameTitle) ?? matches.find(sameName) ?? (strict ? undefined : matches[0]);
    }
    const name = plain(baseName(file || title)).replace(MUSIC_FILE, "");
    const rules = [
        sameFile,
        (sheet) => file && plain(baseName(fileOf(sheet))) === plain(baseName(file)),
        (sheet) => plain(baseName(fileOf(sheet))).replace(MUSIC_FILE, "") === name,
        sameTitle
    ];
    for(const rule of rules){
        const matches = sheets.filter(rule);
        // Dasselbe Stück mehrmals ist nicht mehrdeutig
        if(matches.length > 0) return new Set(matches.map(({piece}) => piece?.id)).size == 1 ? matches[0] : undefined;
    }
}

/**
 * @param {import("./music_db.js").MusicDB} db_helper
 * @param {{name:string, items:number[]}} concert
 */
export async function shareConcert(db_helper, concert){
    const sheets = (await db_helper.getAllSheetMetadata()).filter(({id}) => concert.items.includes(id));
    await completePieces(db_helper, sheets);
    return await shareFile({name:concert.name, extension:EXTENSION, data:writeConcert(concert, sheets), type:"text/plain"});
}

/**
 * Zeigt, was in der Datei steht und was davon da ist, und legt das Konzert an
 * @param {import("./music_db.js").MusicDB} db_helper
 * @param {File} file
 * @returns {Promise<number|null>} Id vom neuen Konzert, null = abgebrochen
 */
export async function importConcert(db_helper, file){
    const concert = file.size < MAX_SIZE ? readConcert(await file.text()) : null;
    if(!concert || concert.items.length == 0) throw new Error(t("concert.file.unreadable"));

    const sheets = (await db_helper.getAllSheetMetadata()).sort((a, b) => b.lastUsed - a.lastUsed);
    await busy(t("concert.file.import"), () => completePieces(db_helper, sheets));
    const isSame = (sheet, title) => oneLine(sheet.title).toLowerCase() === title.toLowerCase();
    const found = concert.items.map(item => findPiece(item, sheets));
    const missing = found.filter(sheet => !sheet).length;
    const name = concert.name || file.name.replace(/\.mtrack(\.txt)?$/i, "") || t("home.new_concert");

    const state = ({title}, index) => {
        if(found[index]) return "";
        // Gleicher Titel, aber andere Töne: sonst sucht man vergeblich, was denn fehlt
        const isOther = sheets.some(sheet => isSame(sheet, title));
        return `<small>${isOther ? t("concert.file.different") : t("concert.file.missing")}</small>`;
    };
    const result = await userDialog({
        title:t("concert.file.import"),
        content:`
            <div class="concert-import">
                <p><b>${escapeHtml(name)}</b><br>${missing ? t("concert.file.found", {x:found.length - missing, total:found.length}) : t("concert.file.complete")}</p>
                <ol>${concert.items.map((item, index) => `<li ${found[index] ? "" : "data-missing"}><span class="msr">${found[index] ? "check" : "close"}</span><span>${escapeHtml(item.title)}${state(item, index)}</span></li>`).join("")}</ol>
                ${missing ? `<p>${t("concert.file.missing_hint")}</p>` : ""}
            </div>`,
        confirmText:missing == found.length ? t("common.ok") : missing ? t("concert.file.import_partly") : t("concert.file.import_confirm"),
        onlyConfirm:missing == found.length
    });
    if(!result.submit || missing == found.length) return null;
    return await db_helper.saveConcert({name:name.slice(0, 80), items:found.filter(Boolean).map(({id}) => id)});
}
