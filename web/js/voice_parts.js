import {t} from "./i18n.js";

/**
 * Zwei Stimmen in einer Notenzeile, z. B. 1. und 2. Trompete. Jede davon ist ein eigenes Instrument mit denselben
 * staffNumbers und part = "upper" oder "lower".
 *
 * Zu wem eine Note gehört:
 * - Spielt gleichzeitig nur eine Stimme und ist für die andere keine Pause notiert, gehört sie beiden.
 * - Von mehreren Noten an einem Hals gehört die höchste der oberen, die tiefste der unteren Stimme.
 * - Sonst gehört sie der Stimme, in der sie in der Datei steht.
 *
 * @typedef {{voices:"upper"|"lower"|"both", inner:boolean}} Part inner = Note zwischen der höchsten und der tiefsten.
 *  Sie klingt mit ihrer Stimme, wird aber nur bewertet, wenn man beide übt.
 */

/** Hier spielt eine Person mehrere Töne: Tasten, Stabspiele, Orgel, Akkordeon, Gitarren, Bass, Harfe, Schlagwerk (Midi-Nummern) */
const CHORD_INSTRUMENTS = [[0, 39], [46, 47], [104, 108], [112, 127]];
/** Dasselbe am Namen, denn viele Dateien nennen keinen Klang */
const CHORD_NAMES = /e-? ?bass|bass ?git|bass ?guit|elektrobass|electric bass|git|guit|kitar|ukul|klav|piano|fortepian|keyb|orgel|organ|orgue|harf|harp|akk|accord/i;
/** Kann nur einen Ton auf einmal. Mehrere Noten an einem Hals sind also mehrere Spieler */
const WINDS = [[56, 79], [109, 109], [111, 111]];
const WIND_NAMES = /tromp|trump|horn|cor(?!d|o)|posaun|tromb|puzon|basun|tub|euph|bariton|kornett|cornet|flöt|flut|flût|fløjt|fløyt|flöjt|flet|obo|hautb|klar|clar|sax|fag|basson|bassoon/i;
/** Bei Streichern geht beides: Doppelgriffe oder zwei Spieler */
const STRINGS = [[40, 45], [48, 51], [110, 110]];
const OTHER = "other-voice";
/** Liedtext, der auch für die eigene Stimme gilt */
const SHARED_TEXT = "shared-text";
const STEPS = "cdefgab";

const idOf = (elm) => elm.getAttribute("xml:id");
const numberOf = (elm) => Number(elm.getAttribute("n"));
const heightOf = (note) => Number(note.getAttribute("oct"))*7 + STEPS.indexOf(note.getAttribute("pname"));

/** Name der Stimme, wie er überall in der App steht */
export function voiceName({name, part}){
    if(part == "upper") return t("sheet.voice_upper", {name});
    if(part == "lower") return t("sheet.voice_lower", {name});
    return name;
}

/** Dauer in Viertelnoten, wie sie dasteht (ohne Triolen) */
function durationOf(elm){
    const dur = elm.getAttribute("dur");
    const base = {breve:8, long:16, maxima:32}[dur] ?? 4/Number(dur);
    return Number.isFinite(base) ? base*(2 - 0.5**(Number(elm.getAttribute("dots")) || 0)) : 0;
}

/**
 * Alles, was in einer Stimme nacheinander kommt. Lücken (space) fehlen.
 * @returns {{elm:Element, from:number, to:number}[]}
 */
function readLayer(layer){
    const events = [];
    let time = 0;
    const read = (parent, factor) => {
        for(const elm of parent.children){
            switch(elm.localName){
                case "note": case "chord": case "rest": case "space": {
                    const isGrace = elm.hasAttribute("grace") || elm.closest("graceGrp");
                    const length = isGrace ? 0 : durationOf(elm)*factor;
                    // Unsichtbare Pausen sind nur Platzhalter
                    if(elm.localName != "space" && elm.getAttribute("visible") != "false") events.push({elm, from:time, to:time + length});
                    time += length;
                    break;
                }
                case "mRest": case "multiRest":
                    if(elm.getAttribute("visible") != "false") events.push({elm, from:0, to:Infinity});
                    break;
                case "tuplet":
                    read(elm, factor*(Number(elm.getAttribute("numbase")) || 1)/(Number(elm.getAttribute("num")) || 1));
                    break;
                case "fTrem":
                    read(elm, factor/2);
                    break;
                default:
                    read(elm, factor);
            }
        }
    };
    read(layer, 1);
    return events;
}

const overlaps = (a, b) => a.from < b.to - 0.001 && b.from < a.to - 0.001 || Math.abs(a.from - b.from) < 0.001;

/**
 * Zeilen, in denen mehrere Noten gleichzeitig stehen. Die lassen sich in zwei Stimmen teilen.
 * Klavier und alles andere mit zwei Zeilen gehört nicht dazu. Von selbst geteilt wird nur, was klar ist: zwei getrennt notierte
 * Stimmen, oder Akkorde bei Bläsern. Akkorde auf dem Bass oder bei einem unbekannten Instrument spielt meist eine Person.
 * @param {Document} xml Noten (MEI)
 * @returns {Map<number, {split:boolean, isUnsure:boolean}>} split = Vorschlag, isUnsure = lieber nachfragen
 */
export function findDoubleStaffs(xml){
    const programs = new Map();
    const names = new Map();
    for(const staffDef of xml.querySelectorAll("scoreDef staffDef")){
        if(staffDef.closest("staffGrp:has(> grpSym[symbol='brace'])")) continue;
        names.set(numberOf(staffDef), staffDef.querySelector("label")?.textContent ?? "");
        programs.set(numberOf(staffDef), staffDef.querySelector("instrDef")?.getAttribute("midi.instrnum") ?? null);
    }
    const [withLayers, withChords] = [new Set(), new Set()];
    for(const staff of xml.querySelectorAll("measure > staff")){
        const n = numberOf(staff);
        if(!programs.has(n) || withLayers.has(n)) continue;
        if([...staff.children].filter(layer => layer.querySelector("note")).length > 1) withLayers.add(n);
        else if(!withChords.has(n) && staff.querySelector("chord > note ~ note")) withChords.add(n);
    }
    const found = new Map();
    for(const n of [...new Set([...withLayers, ...withChords])].sort((a, b) => a - b)){
        const program = programs.get(n);
        const isIn = (ranges) => program !== null && ranges.some(([from, to]) => program >= from && program <= to);
        const isUnsure = isIn(STRINGS);
        const isWind = isIn(WINDS) || (program === null && WIND_NAMES.test(names.get(n)));
        const isChordal = isIn(CHORD_INSTRUMENTS) || (program === null && CHORD_NAMES.test(names.get(n)));
        found.set(n, {split:!isChordal && (withLayers.has(n) || (isWind && !isUnsure)), isUnsure});
    }
    return found;
}

/**
 * @param {Document} xml Noten (MEI)
 * @param {Map<number, boolean>} choices was je Zeile eingestellt ist, sonst gilt der Vorschlag
 * @returns {{lines:number[], unsure:Set<number>, staffs:Set<number>, parts:Map<string, Part>}} lines = Zeilen, die sich teilen lassen,
 *  unsure = davon noch zu prüfen, staffs = davon geteilt, parts = zu wem dort jede Note und Pause gehört
 */
export function readParts(xml, choices){
    const found = findDoubleStaffs(xml);
    const lines = [...found.keys()];
    const staffs = new Set(lines.filter(n => choices.get(n) ?? found.get(n).split));
    const parts = new Map();
    const unsure = new Set(lines.filter(n => found.get(n).isUnsure && !choices.has(n)));
    if(staffs.size == 0) return {lines, unsure, staffs, parts};
    for(const staff of xml.querySelectorAll("measure > staff")){
        if(!staffs.has(numberOf(staff))) continue;
        const layers = [...staff.children].filter(({localName}) => localName == "layer").sort((a, b) => numberOf(a) - numberOf(b)).map(readLayer).filter(events => events.length > 0);
        layers.forEach((events, index) => {
            const own = index == 0 ? "upper" : "lower";
            const others = layers.filter(other => other !== events).flat();
            for(const event of events){
                const isAlone = !others.some(other => overlaps(event, other));
                const notes = event.elm.localName == "chord" ? [...event.elm.querySelectorAll("note")].sort((a, b) => heightOf(b) - heightOf(a)) : [event.elm];
                notes.forEach((note, place) => {
                    const isTop = place == 0;
                    const isBottom = place == notes.length-1;
                    if(isAlone && notes.length > 1) parts.set(idOf(note), {voices:isBottom ? "lower" : "upper", inner:!isTop && !isBottom});
                    else if(isAlone) parts.set(idOf(note), {voices:"both", inner:false});
                    else parts.set(idOf(note), {voices:own, inner:own == "upper" ? !isTop : !isBottom || index < layers.length-1});
                });
            }
        });
    }
    return {lines, unsure, staffs, parts};
}

/**
 * Teilt Instrumente mit zwei Stimmen auf und führt sie wieder zusammen
 * @param {import("./types.js").Instrument[]} instruments
 * @param {Set<number>} staffs
 * @returns {{instruments:import("./types.js").Instrument[], ids:Map<number, number[]>}|null} ids = bisherige zu neuen Ids, null = alles passt schon
 */
export function splitInstruments(instruments, staffs){
    const isDouble = ({staffNumbers}) => staffNumbers.length == 1 && staffs.has(staffNumbers[0]);
    if(instruments.every(instrument => isDouble(instrument) == Boolean(instrument.part))) return null;
    const result = [];
    const ids = new Map();
    const add = (instrument, old) => {
        ids.set(old, [...(ids.get(old) ?? []), result.length]);
        instrument.id = result.length;
        result.push(instrument);
    };
    for(const instrument of instruments){
        const old = instrument.id;
        if(isDouble(instrument) && !instrument.part){
            const lower = {...instrument, part:"lower"};
            instrument.part = "upper";
            add(instrument, old);
            add(lower, old);
        }else if(!isDouble(instrument) && instrument.part){
            const upper = result.at(-1);
            if(instrument.part == "lower" && upper?.staffNumbers[0] == instrument.staffNumbers[0]){
                upper.visible ||= instrument.visible;
                upper.analyse ||= instrument.analyse;
                ids.set(old, [upper.id]);
                continue;
            }
            delete instrument.part;
            add(instrument, old);
        }else add(instrument, old);
    }
    return {instruments:result, ids};
}

/** Ersetzt eine Note oder Pause durch eine Lücke derselben Länge */
function replaceBySpace(elm){
    if(elm.hasAttribute("grace") || elm.closest("graceGrp")) return elm.remove();
    const isMeasure = ["mRest", "multiRest"].includes(elm.localName);
    const space = elm.ownerDocument.createElementNS(elm.namespaceURI, isMeasure ? "mSpace" : "space");
    for(const name of ["dur", "dots", "dur.ppq"]) if(!isMeasure && elm.hasAttribute(name)) space.setAttribute(name, elm.getAttribute(name));
    elm.replaceWith(space);
}

/**
 * Nimmt eine der beiden Stimmen aus den Noten. Was beiden gehört, bleibt stehen.
 * @param {Document} xml wird geändert
 * @param {Map<string, Part>} parts
 * @param {Map<number, "upper"|"lower">} hidden ausgeblendete Stimme je Zeile
 */
export function hideVoices(xml, parts, hidden){
    if(hidden.size == 0) return;
    const removed = new Set();
    for(const staff of xml.querySelectorAll("measure > staff")){
        const voice = hidden.get(numberOf(staff));
        if(!voice) continue;
        const gone = [...staff.querySelectorAll("note, rest, mRest, multiRest")].filter(elm => parts.get(idOf(elm))?.voices == voice);
        if(gone.length == 0) continue;
        // Der Liedtext steht meist nur an der oberen Stimme
        const texts = [];
        for(const layer of staff.children) for(const {elm, from} of readLayer(layer)){
            const isGone = (elm.localName == "chord" ? [...elm.querySelectorAll("note")] : [elm]).every(note => gone.includes(note));
            texts.push({elm, from, isGone, verses:[...elm.querySelectorAll("verse")]});
        }
        for(const {from, isGone, verses} of texts){
            if(!isGone || verses.length == 0) continue;
            texts.find(other => !other.isGone && other.elm.matches("note, chord") && Math.abs(other.from - from) < 0.001 && other.verses.length == 0)?.elm.append(...verses);
        }

        for(const elm of gone){
            removed.add(idOf(elm));
            const chord = elm.parentElement.closest("chord");
            if(!chord){
                replaceBySpace(elm);
                continue;
            }
            // Text und Zeichen an der Note gelten weiter für den Rest vom Akkord
            chord.append(...elm.querySelectorAll("verse"));
            elm.remove();
            if(!chord.querySelector("note")){
                removed.add(idOf(chord));
                replaceBySpace(chord);
            }
        }
        for(const beam of staff.querySelectorAll("beam, bTrem, fTrem")) if(!beam.querySelector("note")) beam.replaceWith(...beam.childNodes);
        for(const tuplet of staff.querySelectorAll("tuplet")){
            if(tuplet.querySelector("note, rest")) continue;
            tuplet.setAttribute("num.visible", "false");
            tuplet.setAttribute("bracket.visible", "false");
        }
        const isEmpty = (layer) => !layer.querySelector("note, rest, mRest, multiRest");
        const layers = [...staff.children].filter(({localName}) => localName == "layer");
        const filled = layers.filter(layer => !isEmpty(layer));
        if(filled.length == 0) continue;
        for(const layer of layers) if(isEmpty(layer)) layer.remove();
        // Eine Stimme allein braucht keine festen Halsrichtungen mehr
        if(filled.length == 1) for(const elm of filled[0].querySelectorAll("[stem\\.dir]")) elm.removeAttribute("stem.dir");
    }
    // Bögen und Zeichen an Noten, die es nicht mehr gibt
    for(const elm of xml.querySelectorAll("measure > [startid], measure > [endid]")){
        if(["startid", "endid"].some(name => removed.has(elm.getAttribute(name)?.slice(1)))) elm.remove();
    }
}

/** Wird im Bild zur Klasse */
const addType = (elm, name) => elm.setAttribute("type", `${elm.getAttribute("type") ?? ""} ${name}`.trim());

/**
 * Markiert Noten und Pausen, die man nicht übt. Sie erscheinen grau.
 * @param {Document} xml wird geändert
 * @param {Map<string, Part>} parts
 * @param {Set<number>} staffs Zeilen, um die es geht
 * @param {(id:string, staff:number) => boolean} isOther
 */
export function markOthers(xml, parts, staffs, isOther){
    const mark = (elm) => addType(elm, OTHER);
    for(const staff of xml.querySelectorAll("measure > staff")){
        const n = numberOf(staff);
        if(!staffs.has(n)) continue;
        const others = new Set([...staff.querySelectorAll("note, rest, mRest, multiRest")].filter(elm => parts.has(idOf(elm)) && isOther(idOf(elm), n)));
        others.forEach(mark);
        // Hälse und Balken nur, wenn alles daran grau ist
        for(const group of staff.querySelectorAll("chord, beam, tuplet, bTrem, fTrem")){
            const notes = [...group.querySelectorAll("note")];
            if(notes.length > 0 && notes.every(note => others.has(note))) mark(group);
        }
        // Der Liedtext steht meist nur an einer Stimme und gilt dann für beide
        const verses = [...staff.querySelectorAll("verse")];
        if(verses.every(verse => others.has(verse.closest("note")) || [...(verse.closest("chord")?.querySelectorAll("note") ?? [])].some(note => others.has(note)))) verses.forEach(verse => addType(verse, SHARED_TEXT));
    }
}

/** Gilt für alle oder für die ganze Zeile */
const SHARED = "staff, harm, tempo, reh, mNum";

/**
 * Bögen, Lautstärke, Triller und Ähnliches stehen neben den Noten im Takt und nicht darin. Gehören sie zu einer anderen
 * Stimme, werden sie auch grau. Nach markOthers()
 * @param {Document} xml wird geändert
 * @param {number[]} otherStaffs Zeilen, die ganz grau sind
 */
export function markOtherSigns(xml, otherStaffs){
    const byId = new Map([...xml.querySelectorAll("note, chord, rest, mRest, multiRest")].map(elm => [idOf(elm), elm]));
    const isOther = (elm) => otherStaffs.includes(numberOf(elm.closest("staff"))) || elm.getAttribute("type")?.split(" ").includes(OTHER);
    for(const sign of xml.querySelectorAll(`measure > :not(${SHARED})`)){
        const note = byId.get((sign.getAttribute("startid") ?? sign.getAttribute("endid"))?.slice(1));
        const staffs = (sign.getAttribute("staff") ?? "").split(" ").filter(Boolean).map(Number);
        if(note ? isOther(note) : staffs.length > 0 && staffs.every(staff => otherStaffs.includes(staff))) addType(sign, OTHER);
    }
}

/**
 * Gibt beiden Stimmen jeder Zeile eine eigene Klasse (upper-voice-<Zeile>, lower-voice-<Zeile>), damit man sie farbig zeigen kann
 * @param {Document} xml wird geändert
 * @param {Map<string, Part>} parts
 * @param {number[]} staffs
 * @returns {Map<number, string[]>} je Zeile die Takte, in denen mehrere Noten gleichzeitig stehen
 */
export function markVoices(xml, parts, staffs){
    const places = new Map(staffs.map(staff => [staff, []]));
    for(const staff of xml.querySelectorAll("measure > staff")){
        const n = numberOf(staff);
        if(!places.has(n)) continue;
        for(const voice of ["upper", "lower"]){
            const isIn = (elm) => parts.get(idOf(elm))?.voices == voice;
            const own = [...staff.querySelectorAll("note, rest, mRest")].filter(isIn);
            if(voice == "lower" && own.some(({localName}) => localName == "note")) places.get(n).push(idOf(staff.closest("measure")));
            const groups = [...staff.querySelectorAll("chord, beam, tuplet")].filter(group => group.querySelector("note") && [...group.querySelectorAll("note")].every(isIn));
            for(const elm of [...own, ...groups]) addType(elm, `${voice}-voice-${n}`);
        }
    }
    return places;
}
