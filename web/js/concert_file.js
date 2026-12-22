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
 *      Komponist: Franz Xaver Gruber
 *      Dauer:     3:05 min bei Tempo 90
 *      ID:        3f9a-07c1-b2e4-55d0
 *
 * Die Wörter sind in jeder Sprache gleich, damit jeder die Datei einlesen kann. Gelesen werden Name, Titel und ID,
 * der Rest ist zum Gucken.
 */
const HEADER = "MusicTrack-Konzert";
const EXTENSION = ".mtrack";
const MAX_SIZE = 1_000_000;

/** Geteilt heißt die Datei teils „Name.mtrack.txt“, siehe shareFile() */
export const isConcertFile = (fileName) => /\.mtrack(\.txt)?$/i.test(fileName);

const oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();

/**
 * @param {{name:string, items:number[]}} concert
 * @param {object[]} sheets mit Kennung und Dauer
 * @returns {string}
 */
export function writeConcert(concert, sheets){
    const items = concert.items.map(id => sheets.find(sheet => sheet.id === id)).filter(Boolean);
    const total = items.reduce((sum, sheet) => sum + playTime(sheet), 0);
    return [
        HEADER,
        "",
        `Name:  ${oneLine(concert.name)}`,
        `Dauer: ${formatTime(total)} (${items.length} ${items.length == 1 ? "Stück" : "Stücke"}, ohne Pausen)`,
        ...items.flatMap((sheet, index) => [
            "",
            `${index+1}. ${oneLine(sheet.title)}`,
            composerName(sheet.composer) && `   Komponist: ${oneLine(sheet.composer)}`,
            `   Dauer:     ${formatTime(playTime(sheet))} bei Tempo ${sheet.bpm}`,
            `   ID:        ${sheet.piece?.id ?? "-"}`
        ].filter((line, position) => position == 0 || line))
    ].join("\n") + "\n";
}

/**
 * @param {string} text
 * @returns {{name:string, items:{title:string, id:string}[]}|null} null = keine Konzert-Datei
 */
export function readConcert(text){
    const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
    if(lines[0].trim() != HEADER) return null;
    let name = "";
    const items = [];
    for(const line of lines.slice(1)){
        const title = line.match(/^\d+\.\s+(.*)$/)?.[1];
        const [, key, value] = line.match(/^\s*(Name|ID):\s*(.*)$/) ?? [];
        if(title !== undefined) items.push({title:title.trim(), id:""});
        else if(key == "Name" && items.length == 0) name = value.trim();
        else if(key == "ID" && items.length > 0) items.at(-1).id = value.trim().toLowerCase();
    }
    return {name, items};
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
    // Mehrere Stücke mit denselben Tönen: dann das mit dem richtigen Titel
    const found = concert.items.map(({id, title}) => {
        const matches = sheets.filter(({piece}) => piece && piece.id === id);
        return matches.find(sheet => isSame(sheet, title)) ?? matches[0];
    });
    const missing = found.filter(sheet => !sheet).length;
    const name = concert.name || t("home.new_concert");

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
