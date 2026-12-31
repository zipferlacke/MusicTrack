import createVerovioModule from './libs/node_modules/verovio/dist/verovio-module.mjs';
import { VerovioToolkit } from './libs/node_modules/verovio/dist/verovio.mjs';
import {createBoxes, union} from "./svg_boxes.js";
import {fitLyrics, loadLyricFont} from "./lyrics.js";
import {paperOptions} from "./paper_size.js";
import {getZoom} from "./zoom.js";

const SVG = "http://www.w3.org/2000/svg";
const BASE_SCALE = 45;
/** Höher kann Verovio eine Seite nicht zeichnen */
const MAX_HEIGHT = 60000;

/**
 * Zeile oder Takt, liegt nur auf der Seite, solange man es sieht
 * @typedef {{elm:SVGGElement, slot:Comment}} Part
 */

export class MusicSheet{
    /**
     * @type {{htmlElemts:{sheetElm:HTMLDivElement}}}
     */
    #sheetData = {
        htmlElemts:{sheetElm:null}
    }
    /** Einstellungen, mit denen zuletzt umgebrochen und gezeichnet wurde */
    #laidOut = null;
    #drawn = null;
    #timemap = null;
    /** Wie viel kleiner die Noten auf einer Papierseite sind, damit alles darauf passt */
    paperShrink = 1;
    /** @type {import("./paper_size.js").PaperSize|null} Maße aus der Datei */
    paperSize = null;
    /** Ob die Zeilen genau so umbrechen wie in der Datei, dann passen sie auch in die Breite */
    hasPrintedLines = false;
    /** @type {"auto"|"paper"|"line"} */
    view = "auto";
    /** Verkleinerung, damit auch eine hohe Partitur auf den Bildschirm passt */
    shrink = 1;
    /**
     * Alle Zeilen. shift = so weit ist die Zeile schon nach unten geschoben (siehe #appendPages), parts = was sich einzeln zeigen lässt
     * @type {{elm:SVGGElement, shift:number, measures:SVGGElement[], boxes:import("./svg_boxes.js").Box[], parts:Part[]}[]}
     */
    systems = [];
    /** Alles mit einer Id, auch was gerade nicht auf der Seite ist */
    #elements = new Map();
    #playing = [];

    /**
     * Ein MusicSheet wird erstellt
     * @param {Sting|HTMLElement} elm 
     */
    constructor(elm){
        /** @type {Function|null} Wird nach jedem Rendern aufgerufen */
        this.onRender = null;
        this.#sheetData.htmlElemts.sheetElm=elm;
    }

    /**
     * Lädt eine Datei (mei, mxl, musicxml, xml). Gezeichnet wird mit render().
     * @param {string} xmlContent 
     * @param {number} BPMfactor Tempo im Verhältnis zum Tempo vom Stück
     * @param {boolean} [layout=true] false = nur einlesen, nichts soll gezeichnet werden
     * @returns {Promise<boolean>} true wenn das Stück geladen wurde
     */
    async loadMusic(xmlContent, BPMfactor, layout=true) {
        try {
            /**
             * @type {VerovioToolkit}
             */
            this.verovioToolkit ??= new VerovioToolkit(await createVerovioModule());
            if(layout) await loadLyricFont();
            this.#drawn = null;
            this.#timemap = null;
            // Vor dem Einlesen gesetzt, sonst bricht Verovio die Noten zweimal um
            this.#laidOut = null;
            if(!layout) this.verovioToolkit.setOptions({breaks:"none"});
            else{
                const options = this.#layoutOptions();
                this.verovioToolkit.setOptions({
                    svgAdditionalAttribute:["staff@n", "note@pname"],
                    midiTempoAdjustment: BPMfactor,
                    pageMarginTop: 50,
                    header:"none",
                    footer: "none",
                    ...options
                });
                this.#laidOut = JSON.stringify(options);
            }
            if(this.verovioToolkit.loadData(xmlContent) == 0) throw("Fehler beim Laden der Datei<br>");
            return true;
        } catch (e) {
            console.error("Fehler beim Laden oder Rendern des Stücks:", e);
            this.verovioToolkit = null;
            return false;
        }
    }

    /** Ändert das Tempo. Die Noten bleiben, wie sie sind. */
    setBPMFactor(BPMfactor){
        this.verovioToolkit.setOptions({midiTempoAdjustment:BPMfactor});
        this.#timemap = null;
    }

    /** Wie umgebrochen wird: in einer Zeile, wie auf A4 oder so breit wie der Bildschirm */
    #layoutOptions(){
        const common = {
            adjustPageWidth:false,
            adjustPageHeight:true,
            pageHeight:MAX_HEIGHT,
            // Zeilen in einem System enger als üblich (12), das lässt mehr Platz für die Noten.
            // Wo Töne oder Text im Weg sind, rückt Verovio sie von selbst auseinander.
            spacingStaff:7,
            spacingBraceGroup:7,
            spacingBracketGroup:7,
            spacingSystem:6
        };
        // Verovio merkt sich keine Kommazahlen
        const scale = Math.max(Math.round(BASE_SCALE*getZoom()/100*this.shrink), 5);
        if(this.view == "line") return {...common, breaks:"none", pageMarginLeft:0, pageMarginRight:0, scale};
        if(this.view == "paper") return {
            ...common,
            // Größe und Abstände wie auf dem Papier. Eng bedruckte Seiten haben auch dort kleinere Noten, die Zeilen bleiben so breit wie das Blatt.
            // Wie groß die Seite erscheint, legt page_view.js fest
            ...paperOptions(this.paperSize, this.paperShrink),
            pageHeight:MAX_HEIGHT,
            // Umbruch nach den Zeilen aus paper_pages.js. Stammen sie nicht aus der Datei, auch überall, wo es sonst zu eng wird
            breaks:this.hasPrintedLines ? "encoded" : "smart",
            breaksSmartSb:0
        };
        const {sheetElm} = this.#sheetData.htmlElemts;
        const {paddingLeft, paddingRight} = getComputedStyle(sheetElm);
        const width = sheetElm.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
        return {...common, breaks:"auto", pageMarginLeft:0, pageMarginRight:0, pageWidth:Math.round(Math.max(width, 100)*100/scale), scale};
    }

    /**
     * Zeichnet die Noten. Steht schon alles richtig da, wird nur aufgeräumt.
     * @returns {object[]} Zeitplan vom Stück
     */
    render(){
        const {sheetElm} = this.#sheetData.htmlElemts;
        const options = this.#layoutOptions();
        const key = JSON.stringify(options);
        if(this.#drawn == key && sheetElm.querySelector(":scope > svg")){
            this.highlightNotes([]);
            for(const elm of this.all("[wait]")) elm.removeAttribute("wait");
        }else{
            if(this.#laidOut != key){
                this.verovioToolkit.setOptions(options);
                this.verovioToolkit.redoLayout();
            }
            this.#laidOut = key;
            this.#draw();
            this.#drawn = key;
            this.onRender?.();
        }
        return this.timemap();
    }

    /** @returns {object[]} was wann beginnt und aufhört */
    timemap(){
        this.#timemap ??= this.verovioToolkit.renderToTimemap({includeRests:true});
        return this.#timemap;
    }

    /**
     * Element in den Noten, auch wenn es gerade nicht auf der Seite ist
     * @param {string} id
     * @returns {SVGGElement|undefined}
     */
    byId(id){
        return this.#elements.get(id);
    }

    /**
     * Wie querySelectorAll, aber auch für das, was gerade nicht auf der Seite ist
     * @param {string} selector
     * @returns {SVGElement[]}
     */
    all(selector){
        return this.systems.flatMap(({measures}) => measures.flatMap(measure => [...(measure.matches(selector) ? [measure] : []), ...measure.querySelectorAll(selector)]));
    }

    /**
     * Holt eine Zeile oder einen Takt auf die Seite oder nimmt sie wieder weg
     * @param {Part} part
     * @param {boolean} visible
     */
    show({elm, slot}, visible){
        if(visible == Boolean(elm.parentNode)) return;
        if(visible) slot.after(elm);
        else elm.remove();
    }

    /**
     * Alles wird vorbereitet, bevor es auf die Seite kommt. Dort liegt dann nur, was auf den Bildschirm passt, darum
     * kümmert sich page_view.js. Alles auf einmal anzuordnen dauert bei langen Stücken mehrere Sekunden.
     */
    #draw(){
        const {sheetElm} = this.#sheetData.htmlElemts;
        const draft = document.createElement("div");
        draft.innerHTML = this.verovioToolkit.renderToSVG(1);
        const svg = draft.querySelector("svg");
        this.#appendPages(svg);
        fitLyrics(svg);
        // Die alten Noten müssen vorher weg, sonst ordnet der Browser sie zum Messen noch einmal an
        sheetElm.replaceChildren();
        const boxesOf = createBoxes(svg);

        // Fläche hinter jeder Note und Pause
        const addRect = (elm, {x, y, width, height}) => {
            const rect = document.createElementNS(SVG, "rect");
            for(const [name, value] of Object.entries({class:"bg_note", x, y, width, height})) rect.setAttribute(name, value);
            elm.prepend(rect);
        };
        for(const elm of svg.querySelectorAll(".rest")){
            const box = union(boxesOf(elm));
            if(box) addRect(elm, box);
        }
        for(const elm of svg.querySelectorAll(".note")){
            const head = elm.querySelector(".notehead");
            const box = head && union(boxesOf(head));
            if(box) addRect(elm, {x:box.x-25, y:box.y - box.height, width:box.width+50, height:box.height*3});
        }
        this.#playing = [];
        this.#elements = new Map([...svg.querySelectorAll("g[id]")].map(elm => [elm.id, elm]));
        const partOf = (elm) => {
            const slot = document.createComment("");
            elm.replaceWith(slot);
            return {elm, slot};
        };
        this.systems = [...svg.querySelectorAll("g.system")].map(elm => {
            const measures = [...elm.querySelectorAll("g.measure")];
            const boxes = boxesOf(elm).filter(({width, height}) => width > 0 || height > 0);
            const shift = Number(elm.closest(".page-shift")?.dataset.shift ?? 0);
            // In einer langen Zeile geht es Takt für Takt, sonst zeilenweise
            return {elm, shift, measures, boxes, parts:this.view == "line" ? measures.map(partOf) : [partOf(elm)]};
        });
        sheetElm.append(svg);
    }

    /**
     * Verovio zeichnet nur bis zu einer bestimmten Höhe auf eine Seite. Lange Stücke haben mehrere,
     * die kommen hier untereinander in dasselbe Bild.
     * @param {SVGSVGElement} svg
     */
    #appendPages(svg){
        const amount = this.verovioToolkit.getPageCount();
        if(amount < 2) return;
        const inner = svg.querySelector("svg.definition-scale");
        const margin = svg.querySelector("g.page-margin");
        const height = (elm) => elm.viewBox.baseVal.height;
        const pixels = parseFloat(svg.getAttribute("height"))/height(inner);
        let total = height(inner);
        const template = document.createElement("div");
        for(let page = 2; page <= amount; page++){
            template.innerHTML = this.verovioToolkit.renderToSVG(page);
            const next = template.querySelector("svg");
            const shift = document.createElementNS(SVG, "g");
            shift.setAttribute("class", "page-shift");
            shift.setAttribute("transform", `translate(0 ${total})`);
            shift.dataset.shift = total;
            shift.append(...next.querySelectorAll("g.page-margin > *"));
            svg.prepend(...next.querySelectorAll("defs"));
            margin.append(shift);
            total += height(next.querySelector("svg.definition-scale"));
        }
        const {x, y, width} = inner.viewBox.baseVal;
        inner.setAttribute("viewBox", `${x} ${y} ${width} ${total}`);
        svg.setAttribute("height", `${Math.ceil(total*pixels)}px`);
    }

    /**
     * Gibt die Musiknoten als MEI Format zurück.
     * @returns {string}
     */
    getMEIFile(){
        return this.verovioToolkit.getMEI();
    }


    /**
     * Färbt Noten mit übergebener Id ein
     * @param {string[]} ids 
     * @returns {{list:{duration:number, pitch:number, time:number, id:string, staff:number}[], map:Object<number,{duration:number, pitch:number, time:number, id:string, staff:number}>}}
     */
    highlightNotes(ids){
        // Entferne das Attribut "playing" überall
        for(const elm of this.#playing) elm.classList.remove("playing");
        this.#playing = ids.map(id => this.byId(id)).filter(Boolean);


        // Setze das Attribut "playing" neu
        const activeNotes = {list:[], map:{}}
        for (const id of ids) {
            const noteElement = this.byId(id);
            if (noteElement) noteElement.classList.add("playing");
            const midiValues = this.verovioToolkit.getMIDIValuesForElement(id);
            midiValues.id = id;
            midiValues.staff = this.getStaff(id);
            activeNotes.list.push(midiValues);
            activeNotes.map[midiValues.pitch] = midiValues;
        }
        return activeNotes
    }


    /**
     * Gibt MidiWerte für eine Note Wieder
     * @param {string} id
     * @returns {{id:string, staff:number, duration:number, pitch:number, time:number}}
     */
    getMIDIValuesForElementId(id){
        const midiData = this.verovioToolkit.getMIDIValuesForElement(id);
        midiData.id = id;
        midiData.staff = this.getStaff(id);
        return midiData;
    }
    
    /**
     * Gibt die Staff Nummer für die Note aus
     * @param {string} id 
     * @returns {number} 
     */
    getStaff(id){
        return parseInt(this.byId(id).closest(".staff").getAttribute("data-n"));
    }
}