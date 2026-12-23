import {pieceId} from "./piece.js";

/**
 * Notizen und Punkte zwischen Geräten übersetzen.
 *
 * In der App hängen sie an den Nummern aus den Noten. Die vergibt Verovio beim Einlesen zufällig, auf jedem Gerät andere.
 * In der Cloud steht deshalb die Stelle im Stück: der wievielte Takt oder die wievielte Note.
 */

/**
 * @param {string} mei
 * @returns {{measures:string[], notes:string[]}} Nummern in der Reihenfolge der Noten
 */
export function readIds(mei){
    const file = new DOMParser().parseFromString(mei, "application/xml");
    const ids = (selector) => [...file.querySelectorAll(selector)].map(elm => elm.getAttribute("xml:id"));
    return {measures:ids("score measure"), notes:ids("score note")};
}

/** @param {string} group siehe SHARED_GROUPS in music_db.js */
export function isEmpty(group, sheet){
    if(group == "ink") return !sheet.ink?.length;
    if(group == "texts") return !sheet.noteAnnotations?.length;
    return !sheet.score && Object.keys(sheet.measureStats ?? {}).length == 0;
}

const mapStroke = (stroke, map) => {
    if(stroke.parts){
        const parts = stroke.parts.map(part => ({...part, measure:map(part.measure)})).filter(({measure}) => measure !== undefined);
        return parts.length > 0 && {...stroke, parts};
    }
    const measure = map(stroke.measure);
    return measure !== undefined && {...stroke, measure};
};

const indexIn = (list) => {
    const map = new Map(list.map((id, index) => [id, index]));
    return (id) => map.get(id);
};

/**
 * @param {string} group
 * @param {object} sheet Metadaten aus der Datenbank
 * @param {{measures:string[], notes:string[]}} ids
 */
export function toShared(group, sheet, ids){
    const measure = indexIn(ids.measures);
    if(group == "ink") return (sheet.ink ?? []).map(stroke => mapStroke(stroke, measure)).filter(Boolean);
    if(group == "texts"){
        const note = indexIn(ids.notes);
        return (sheet.noteAnnotations ?? []).map(({id, text}) => ({note:note(id), text})).filter(({note}) => note !== undefined);
    }
    const stats = Object.entries(sheet.measureStats ?? {}).map(([id, values]) => ({...values, measure:measure(id)})).filter(({measure}) => measure !== undefined);
    return {score:sheet.score ?? 0, measures:stats};
}

/**
 * Was man sich vom letzten Abgleich merken muss, um später zu sehen, was dazukam und was gelöscht wurde
 * @param {string} group
 * @param {*} value aus toShared
 */
export function summarize(group, value){
    if(group == "ink") return value.map(({id}) => id);
    if(group == "texts") return Object.fromEntries(value.map(({note, text}) => [note, text]));
    return Object.fromEntries(value.measures.map(({measure, runs}) => [measure, runs]));
}

/**
 * Führt zwei Stände zusammen, die beide seit dem letzten Abgleich geändert wurden
 * @param {string} group
 * @param {*} last aus summarize, undefined = noch nie abgeglichen
 * @param {*} newer aus toShared, gilt, wo sich beide widersprechen
 * @param {*} older
 */
export function mergeShared(group, last, newer, older){
    if(group == "ink"){
        // Striche ändern sich nie, es kommen nur welche dazu oder verschwinden
        const known = new Set(last ?? []);
        const [inNewer, inOlder] = [newer, older].map(strokes => new Set(strokes.map(({id}) => id)));
        return [...older.filter(({id}) => inNewer.has(id) || !known.has(id)), ...newer.filter(({id}) => !inOlder.has(id) && !known.has(id))];
    }
    if(group == "texts"){
        const merged = new Map(older.map(({note, text}) => [note, text]));
        for(const {note, text} of newer) if(!merged.has(note) || text !== last?.[note]) merged.set(note, text);
        return [...merged].map(([note, text]) => ({note, text}));
    }
    const measures = new Map(older.measures.map(stat => [stat.measure, stat]));
    for(const stat of newer.measures){
        const other = measures.get(stat.measure);
        const before = last?.[stat.measure] ?? 0;
        // Durchgänge, die seit dem letzten Abgleich dazukamen
        const [mine, theirs] = [Math.max(0, stat.runs - before), Math.max(0, (other?.runs ?? 0) - before)];
        if(!other || theirs == 0) measures.set(stat.measure, stat);
        else if(mine > 0) measures.set(stat.measure, {...stat, runs:before + mine + theirs, score:(stat.score*mine + other.score*theirs) / (mine + theirs)});
    }
    return {score:newer.score, measures:[...measures.values()]};
}

/** Gegenstück zu toShared: Felder für die Datenbank */
export function toLocal(group, value, ids){
    if(group == "ink") return {ink:value.map(stroke => mapStroke(stroke, index => ids.measures[index])).filter(Boolean)};
    if(group == "texts") return {noteAnnotations:value.filter(({note}) => ids.notes[note]).map(({note, text}) => ({id:ids.notes[note], text}))};
    return {
        score:value.score,
        measureStats:Object.fromEntries(value.measures.filter(({measure}) => ids.measures[measure]).map(({measure, ...values}) => [ids.measures[measure], values]))
    };
}

/**
 * Setzt eine neue Fassung der Noten ein. Notizen und Punkte bleiben an ihrem Takt
 * @param {import("./music_db.js").MusicDB} db_helper
 * @param {number} sheetId
 * @param {{file:File, mei:string, meta:object}} read aus readFile()
 * @param {object} [more] weitere Felder
 * @returns {Promise<object>} geänderte Felder
 */
export async function replaceSheet(db_helper, sheetId, {file, mei, meta}, more={}){
    const sheet = await db_helper.getSheetMetaData(sheetId);
    const {sheetBuffer} = await db_helper.getSheetBuffer(sheetId);
    const [oldIds, newIds] = [readIds(sheetBuffer), readIds(mei)];
    const shared = Object.assign({}, ...["ink", "texts", "play"].map(group => toLocal(group, toShared(group, sheet, oldIds), newIds)));
    const sameStaves = Object.keys(sheet.staffInstrumentMap ?? {}).length === Object.keys(meta.staffInstrumentMap).length;
    const values = {
        ...shared,
        title:meta.title, subtitle:meta.subtitle, composer:meta.composer, fileName:file.name,
        // Welche Stimmen man sieht und übt, bleibt eingestellt
        ...(sameStaves ? {} : {instruments:meta.instruments, staffInstrumentMap:meta.staffInstrumentMap}),
        options:{...sheet.options, defaultBPM:meta.defaultBPM},
        piece:{version:1, id:await pieceId(mei)}, text:null, hash:null,
        ...more
    };
    await db_helper.applySheet(sheetId, values, mei, file);
    return values;
}
