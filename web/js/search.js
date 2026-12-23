import {t} from "./i18n.js";
import {composerName, searchable} from "./utils.js";

/**
 * Suche über die Stücke. Mitwirkende und Liedtext stehen nur in den Noten selbst. Sie werden einmal
 * herausgelesen und am Stück gespeichert (text), auch bei Stücken, die schon länger in der App sind.
 *
 * @typedef {{version:number, credits:{role:string, text:string}[], lyrics:string[]}} SheetText
 *      credits: alles aus dem Kopf der Noten, z.B. „Satz: …“; lyrics: je Stimme und Strophe ein Text
 */
const VERSION = 1;

const oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
/** Nur Buchstaben und Ziffern: So stören Satzzeichen und Bindestriche im Liedtext nicht */
const plain = (text) => searchable(text).replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Entfernt doppelte Einträge, z.B. wenn alle Stimmen denselben Text singen */
function unique(list, key){
    const seen = new Set();
    return list.filter(entry => {
        const value = plain(key(entry));
        return value && !seen.has(value) && seen.add(value);
    });
}

/**
 * @param {string} mei
 * @returns {SheetText}
 */
export function sheetText(mei){
    const file = new DOMParser().parseFromString(mei, "application/xml");

    const credits = [...file.querySelectorAll("fileDesc title, fileDesc persName, fileDesc corpName, fileDesc distributor, fileDesc composer, fileDesc arranger, fileDesc lyricist")]
        .map(elm => ({role:elm.getAttribute("role") ?? elm.localName, text:oneLine(elm.textContent)}));
    for(const rend of file.querySelectorAll(":is(pgHead, pgHead2, pgFoot, pgFoot2) rend")){
        if(rend.querySelector("rend")) continue;
        const lines = [...rend.childNodes].map(node => node.localName == "lb" ? "\n" : node.localName == "num" ? "" : node.textContent).join("");
        credits.push(...lines.split("\n").map(line => ({role:"", text:oneLine(line)})));
    }

    const verses = new Map();
    for(const syl of file.querySelectorAll("verse syl")){
        const verse = syl.closest("verse");
        const key = [verse.closest("staff")?.getAttribute("n"), verse.closest("layer")?.getAttribute("n"), verse.getAttribute("n")].join("/");
        const goesOn = ["i", "m"].includes(syl.getAttribute("wordpos")) || (!syl.hasAttribute("wordpos") && syl.getAttribute("con") == "d");
        verses.set(key, (verses.get(key) ?? "") + syl.textContent.trim() + (goesOn ? "" : " "));
    }
    return {version:VERSION, credits:unique(credits, ({role, text}) => text && `${role} ${text}`), lyrics:unique([...verses.values()].map(oneLine), text => text)};
}

/**
 * Trägt Mitwirkende und Liedtext bei den Stücken nach, bei denen sie noch fehlen
 * @param {import("./music_db.js").MusicDB} db_helper
 * @param {object[]} sheets aus getAllSheetMetadata(), werden ergänzt
 * @returns {Promise<boolean>} true, wenn etwas dazugekommen ist
 */
export async function completeTexts(db_helper, sheets){
    let changed = false;
    for(const sheet of sheets){
        if(sheet.text?.version === VERSION) continue;
        const {sheetBuffer} = await db_helper.getSheetBuffer(sheet.id) ?? {};
        if(!sheetBuffer) continue;
        const text = sheetText(sheetBuffer);
        sheet.text = text;
        await db_helper.updateSheet(sheet.id, data => {data.text = text});
        changed = true;
        // Zwischendurch Luft lassen, damit bei vielen Stücken nichts ruckelt
        await new Promise(resolve => setTimeout(resolve));
    }
    return changed;
}

const ROLES = {arranger:() => t("home.roles.arranger"), lyricist:() => t("home.roles.lyricist"), poet:() => t("home.roles.lyricist")};
const creditLabel = ({role, text}) => ROLES[role] ? `${ROLES[role]()}: ${text}` : text;

/** Suchbare Fassung vom Liedtext, damit nicht bei jedem Buchstaben alles neu umgewandelt wird */
const prepared = new WeakMap();
function lyricsOf({text}){
    if(!text) return [];
    if(!prepared.has(text)) prepared.set(text, text.lyrics.map(verse => ({verse, plain:` ${plain(verse)}`})));
    return prepared.get(text);
}

/** Die Stelle im Liedtext mit ein paar Wörtern davor und danach */
function snippet(verse, phrase){
    const words = verse.split(" ");
    const parts = words.map(plain);
    const at = parts.findIndex((_, index) => parts.slice(index, index + 12).filter(Boolean).join(" ").startsWith(phrase) && parts[index]);
    if(at < 0) return "";
    const from = Math.max(0, at - 2);
    const to = at + phrase.split(" ").length + 4;
    return `„${from > 0 ? "… " : ""}${words.slice(from, to).join(" ")}${to < words.length ? " …" : ""}“`;
}

/**
 * Bereitet eine Suche vor. Alle Wörter müssen vorkommen. Im Liedtext zählt ein Wort nur von seinem Anfang an
 * und ab drei Buchstaben, sonst fände „in“ jedes Lied. Als zusammenhängende Zeile geht jedes Wort.
 * @param {string} query
 */
export function createSearch(query){
    const words = searchable(query).split(/\s+/).filter(Boolean);
    const phrase = plain(query);

    const matches = (...texts) => {
        const text = searchable(texts.join(" "));
        return words.every(word => text.includes(word));
    };

    /**
     * @param {object} sheet aus getAllSheetMetadata()
     * @param {string[]} [visible] was außer Titel und Komponist noch dazugehört, z.B. Ordner und Konzerte
     * @returns {null|{byLyrics:boolean, reasons:string[]}} reasons: warum das Stück gefunden wurde, soweit man es nicht ohnehin sieht
     */
    const find = (sheet, visible=[]) => {
        const shown = searchable([sheet.title, composerName(sheet.composer), ...visible].join("\n"));
        const credits = (sheet.text?.credits ?? []).map(creditLabel);
        const others = [composerName(sheet.subtitle), ...credits];
        const all = [shown, searchable([sheet.fileName, ...sheet.instruments, ...others].join("\n"))].join("\n");
        const lyrics = lyricsOf(sheet);

        const inLyrics = (text) => lyrics.find(({plain}) => plain.includes(` ${text}`));
        const missing = words.filter(word => !all.includes(word));
        const line = missing.length > 0 && phrase.length >= 3 ? inLyrics(phrase) : null;
        const single = line ? [] : missing.map(plain).map(word => word.length >= 3 && {word, hit:inLyrics(word)});
        if(!line && !single.every(({hit}) => hit)) return null;

        const reasons = sheet.instruments.filter(name => words.some(word => searchable(name).includes(word)));
        if(line) reasons.push(snippet(line.verse, phrase));
        else{
            const hidden = words.filter(word => !shown.includes(word) && !missing.includes(word) && !reasons.some(name => searchable(name).includes(word)));
            for(const word of hidden){
                if(reasons.some(reason => searchable(reason).includes(word))) continue;
                // Der Eintrag, der am besten passt: bei „Satz: Müller“ nicht irgendeiner mit „Satz“
                const fitting = (text) => hidden.filter(word => searchable(text).includes(word)).length;
                const reason = others.filter(text => searchable(text).includes(word)).sort((a, b) => fitting(b) - fitting(a))[0] ?? sheet.fileName;
                reasons.push(reason.length > 80 ? `${reason.slice(0, 80)} …` : reason);
            }
            if(single.length > 0) reasons.push(snippet(single[0].hit.verse, single[0].word));
        }
        return {byLyrics:missing.length > 0, reasons:[...new Set(reasons)].filter(Boolean)};
    };

    /**
     * Gefundene Stücke. Treffer nur im Liedtext stehen hinten
     * @param {object[]} sheets
     * @param {(sheet:object)=>string[]} [visible]
     * @returns {{sheet:object, reasons:string[]}[]}
     */
    const search = (sheets, visible) => sheets
        .map(sheet => ({sheet, ...find(sheet, visible?.(sheet))}))
        .filter(({reasons}) => reasons)
        .sort((a, b) => a.byLyrics - b.byLyrics);

    return {active:words.length > 0, matches, find, search};
}
