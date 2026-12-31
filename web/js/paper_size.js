/**
 * Papiermaße aus einer MusicXML-Datei. Beim Umwandeln in MEI gehen sie verloren, mit ihnen sieht die Papierseite aber dem Druck
 * viel ähnlicher. Alle Längen in „tenths“: 1/10 vom Abstand zweier Notenlinien, eine Notenzeile ist also 40 hoch.
 *
 * @typedef {object} PaperSize
 * @property {number} width Seite
 * @property {number} height
 * @property {number} left Ränder
 * @property {number} right
 * @property {number} top
 * @property {number} bottom
 * @property {number|null} staff Abstand zwischen den Zeilen, von der untersten Linie zur obersten der nächsten
 * @property {number|null} brace dasselbe bei Zeilen eines Instruments, z. B. beim Klavier
 * @property {number} measures Anzahl der Takte
 * @property {number[]} pages erster Takt jeder Seite, wie in der Datei umgebrochen
 * @property {number[]} lines erster Takt jeder Partiturzeile
 * @property {[number, number][]} systems erster Takt jeder Partiturzeile und der Abstand darüber. Oben auf einer Seite zählt er ab dem Rand
 */

const median = (list) => list.length == 0 ? null : list.toSorted((a, b) => a - b)[Math.floor(list.length/2)];

/** @param {Element|null|undefined} elm @param {string} selector @returns {number|null} */
function numberIn(elm, selector){
    const value = parseFloat(elm?.querySelector(selector)?.textContent);
    return Number.isFinite(value) ? value : null;
}

/**
 * @param {string} content Inhalt der Datei
 * @returns {PaperSize|null} null = steht nicht darin
 */
export function readPaperSize(content){
    if(!content?.includes("<page-width")) return null;
    const xml = new DOMParser().parseFromString(content, "text/xml");
    const defaults = xml.querySelector("score-partwise > defaults");
    const page = defaults?.querySelector("page-layout");
    const [width, height] = [numberIn(page, "page-width"), numberIn(page, "page-height")];
    // So groß wie eine Briefmarke oder ein Poster ist nur, was falsch gespeichert wurde
    if(!width || !height || width < 400 || width > 6000 || height/width < 0.4 || height/width > 2.5) return null;
    const margins = page.querySelector("page-margins");
    const margin = (side) => Math.min(Math.max(numberIn(margins, `${side}-margin`) ?? width*0.05, 0), width*0.2);

    const parts = [...xml.querySelectorAll("score-partwise > part")];
    const layoutOf = (measure) => [...measure.children].find(({localName}) => localName == "print");
    const distances = {staff:[], brace:[]};
    parts.forEach((part, index) => {
        for(const measure of part.children) for(const layout of layoutOf(measure)?.querySelectorAll("staff-layout") ?? []){
            const isInner = Number(layout.getAttribute("number") ?? 1) > 1;
            const distance = numberIn(layout, "staff-distance");
            // Über der obersten Zeile zählt der Abstand der Partiturzeilen
            if(distance !== null && (isInner || index > 0)) distances[isInner ? "brace" : "staff"].push(distance);
        }
    });
    const common = numberIn(defaults, "staff-layout > staff-distance");

    const usual = {top:numberIn(defaults, "system-layout > top-system-distance"), gap:numberIn(defaults, "system-layout > system-distance")};
    const systems = [];
    const pages = [];
    const lines = [];
    const measures = [...(parts[0]?.children ?? [])].filter(({localName}) => localName == "measure");
    measures.forEach((measure, index) => {
        const print = layoutOf(measure);
        const isPage = index == 0 || print?.getAttribute("new-page") == "yes";
        if(!isPage && print?.getAttribute("new-system") != "yes") return;
        lines.push(index);
        if(isPage) pages.push(index);
        const gap = isPage ? numberIn(print, "system-layout > top-system-distance") ?? usual.top : numberIn(print, "system-layout > system-distance") ?? usual.gap;
        if(gap !== null) systems.push([index, gap]);
    });
    return {width, height, left:margin("left"), right:margin("right"), top:margin("top"), bottom:margin("bottom"), staff:median(distances.staff) ?? common, brace:median(distances.brace) ?? common, measures:measures.length, pages, lines, systems};
}

/** Eine Notenzeile ist in Verovio 72 hoch, auf A4 sind das gut 7 mm */
const PER_TENTH = 1.8;

/**
 * Einstellungen für Verovio
 * @param {PaperSize|null} size null = A4 mit üblichen Abständen
 * @param {number} [shrink=1] so viel kleiner werden die Noten
 */
export function paperOptions(size, shrink=1){
    const length = (tenths) => Math.round(tenths*PER_TENTH/shrink);
    // Verovio rechnet Abstände in halben Zwischenräumen
    const spacing = (tenths) => tenths === null ? 12 : Math.round(Math.min(Math.max(tenths/5, 4), 30));
    const {width, height, left, right, staff, brace} = size ?? {width:2100/PER_TENTH, height:2970/PER_TENTH, left:50/PER_TENTH, right:50/PER_TENTH, staff:null, brace:null};
    return {
        pageWidth:length(width),
        pageHeight:length(height),
        pageMarginLeft:Math.min(length(left), 500),
        pageMarginRight:Math.min(length(right), 500),
        spacingStaff:spacing(staff),
        spacingBraceGroup:spacing(brace),
        spacingBracketGroup:spacing(staff),
        scale:40
    };
}
