import {hashText} from "./utils.js";

/**
 * Kennung und Dauer eines Stücks. Beides wird einmal berechnet und am Stück gespeichert (pieceId, length).
 *
 * Die Kennung kommt aus den Tönen selbst. Die gespeicherte Datei taugt dafür nicht: Verovio vergibt beim Einlesen
 * zufällige ids, dieselbe Datei sähe also auf jedem Gerät anders aus. Titel und Layout zählen nicht mit.
 */
const VERSION = 1;

/** Verovio erst laden, wenn wirklich etwas zu berechnen ist */
let toolkit = null;
async function loadToolkit(){
    if(toolkit) return toolkit;
    const [{default:createVerovioModule}, {VerovioToolkit}] = await Promise.all([
        import("./libs/node_modules/verovio/dist/verovio-module.mjs"),
        import("./libs/node_modules/verovio/dist/verovio.mjs")
    ]);
    toolkit = new VerovioToolkit(await createVerovioModule());
    return toolkit;
}

/**
 * @param {string} mei
 * @returns {Promise<string>} z. B. "3f9a-07c1-b2e4-55d0"
 */
export async function pieceId(mei){
    const file = new DOMParser().parseFromString(mei, "application/xml");
    const get = (elm, ...names) => names.map(name => elm.getAttribute(name) ?? "").join(",");
    const content = [...file.querySelectorAll("score note, score rest, score measure, score chord")].map(elm => {
        if(elm.localName == "measure") return `|${get(elm, "n")}`;
        const accid = elm.getAttribute("accid.ges") ?? elm.getAttribute("accid") ?? elm.querySelector("accid")?.getAttribute("accid.ges") ?? elm.querySelector("accid")?.getAttribute("accid") ?? "";
        return `${elm.localName[0]}${elm.closest("staff")?.getAttribute("n")}:${get(elm, "pname", "oct", "dur", "dots", "grace")},${accid}`;
    }).join(" ");
    return (await hashText(content)).slice(0, 16).match(/.{4}/g).join("-");
}

/**
 * @param {string} mei
 * @returns {Promise<number>} Dauer in ms im Tempo der Datei, mit Wiederholungen
 */
async function pieceLength(mei){
    const verovio = await loadToolkit();
    if(!verovio.loadData(mei)) return 0;
    return Math.round(verovio.renderToTimemap().at(-1)?.tstamp ?? 0);
}

/**
 * Noten nur ansehen, ohne sie zu speichern
 * @param {string} mei
 * @returns {Promise<{pages:number, svg:(page:number)=>string}>}
 */
export async function previewPages(mei){
    const verovio = await loadToolkit();
    const options = {pageWidth:2100, pageHeight:2970, scale:40, header:"auto", footer:"none", svgViewBox:true, breaks:"auto"};
    const load = () => {
        verovio.setOptions(options);
        if(!verovio.loadData(mei)) throw new Error("nicht lesbar");
    };
    load();
    const pages = verovio.getPageCount();
    // Dazwischen kann jemand anderes das Werkzeug benutzt haben, deshalb jedes Mal neu laden
    return {pages, svg:(page) => {
        load();
        return verovio.renderToSVG(page);
    }};
}

/** Der Abgleich mit der Cloud trägt nur die Kennung ein, das geht viel schneller */
export const hasLength = ({piece}) => piece?.version === VERSION && piece.length !== undefined;

/**
 * Trägt nur die Kennung nach
 * @param {import("./music_db.js").MusicDB} db_helper
 * @param {object[]} sheets werden ergänzt
 */
export async function completeIds(db_helper, sheets){
    for(const sheet of sheets){
        if(sheet.piece?.version === VERSION) continue;
        const {sheetBuffer} = await db_helper.getSheetBuffer(sheet.id) ?? {};
        if(!sheetBuffer) continue;
        const piece = {version:VERSION, id:await pieceId(sheetBuffer)};
        sheet.piece = piece;
        await db_helper.updateSheet(sheet.id, data => {data.piece = piece});
        await new Promise(resolve => setTimeout(resolve));
    }
}

/**
 * Trägt Kennung und Dauer bei den Stücken nach, die noch keine haben
 * @param {import("./music_db.js").MusicDB} db_helper
 * @param {object[]} sheets aus getAllSheetMetadata(), werden ergänzt
 */
export async function completePieces(db_helper, sheets){
    for(const sheet of sheets){
        if(hasLength(sheet)) continue;
        const {sheetBuffer} = await db_helper.getSheetBuffer(sheet.id) ?? {};
        if(!sheetBuffer) continue;
        try{
            const piece = {version:VERSION, id:await pieceId(sheetBuffer), length:await pieceLength(sheetBuffer)};
            sheet.piece = piece;
            await db_helper.updateSheet(sheet.id, data => {data.piece = piece});
        }catch(error){
            console.warn(`${sheet.title}:`, error);
        }
    }
}

/**
 * Dauer im eingestellten Tempo
 * @param {{piece?:{length:number}, bpm:number, defaultBPM:number}} sheet
 * @returns {number} ms
 */
export const playTime = ({piece, bpm, defaultBPM}) => (piece?.length ?? 0) * defaultBPM / bpm;

/** @param {number} ms @returns {string} "3:05 min", ab einer Stunde "1:02:09 h" */
export function formatTime(ms){
    const seconds = Math.round(ms / 1000);
    const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
    const unit = parts[0] == 0 ? "min" : "h";
    if(parts[0] == 0) parts.shift();
    return `${parts.map((part, index) => index ? String(part).padStart(2, "0") : part).join(":")} ${unit}`;
}
