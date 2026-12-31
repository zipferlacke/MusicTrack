import createVerovioModule from "./libs/node_modules/verovio/dist/verovio-module.mjs";
import {VerovioToolkit} from "./libs/node_modules/verovio/dist/verovio.mjs";
import {paperOptions} from "./paper_size.js";

/** Kommen auf eine Seite aus der Datei so viel mehr Takte als auf A4 passen, stimmen die Umbrüche nicht */
const MAX_FULL = 3;

/**
 * Seiten wie auf Papier. Sie hängen an den Takten der ganzen Partitur und nicht am Bildschirm,
 * deshalb ist „Seite 4“ auf jedem Gerät dieselbe Stelle. Ohne Maße aus der Datei gilt A4.
 *
 * Stehen brauchbare Seitenumbrüche in den Noten, gelten diese. Sonst wird auf A4 aufgeteilt.
 */
export class PaperPages{
    #mei;
    #size;
    #toolkit = null;
    #amount;
    #encoded;
    #hasLines;

    /**
     * @param {string} mei Noten mit allen Stimmen
     * @param {import("./paper_size.js").PaperSize|null} size
     */
    constructor(mei, size){
        this.#mei = mei;
        this.#size = size;
        const xml = new DOMParser().parseFromString(mei, "text/xml");
        const measures = xml.querySelectorAll("measure");
        if(size?.lines.length > 1 && size.measures == measures.length){
            // Verovio verschiebt beim Umwandeln Umbrüche, die in einer Wiederholungsklammer stehen
            xml.querySelectorAll("sb, pb").forEach(elm => elm.remove());
            for(const index of size.lines) if(index > 0) measures[index].before(xml.createElementNS("http://www.music-encoding.org/ns/mei", size.pages.includes(index) ? "pb" : "sb"));
            this.#mei = new XMLSerializer().serializeToString(xml);
        }
        this.#encoded = [];
        this.#hasLines = xml.querySelector("sb") !== null;
        this.#amount = 0;
        let isNew = true;
        for(const elm of xml.querySelectorAll("pb, measure")){
            if(elm.localName == "pb"){
                isNew = true;
                continue;
            }
            if(isNew) this.#encoded.push(this.#amount);
            isNew = false;
            this.#amount++;
        }
        this.ids = [...xml.querySelectorAll("measure")].map(measure => measure.getAttribute("xml:id"));
    }

    get #fromFile(){
        return this.#encoded.length > 1;
    }

    async #load(){
        if(this.#toolkit) return this.#toolkit;
        this.#toolkit = new VerovioToolkit(await createVerovioModule());
        this.#toolkit.setOptions({...paperOptions(this.#size), breaks:"auto", header:"none", footer:"none"});
        if(!this.#toolkit.loadData(this.#mei)) throw new Error("Noten nicht lesbar");
        if(this.#fromFile){
            // Manche Dateien haben nur einen einzigen Umbruch mittendrin
            const fullest = Math.max(...this.#encoded.map((start, page) => (this.#encoded[page+1] ?? this.#amount) - start));
            if(fullest > MAX_FULL*this.#amount/this.#toolkit.getPageCount()) this.#encoded = [0];
            else if(this.#hasLines){
                this.#toolkit.setOptions({breaks:"encoded"});
                this.#toolkit.redoLayout();
            }
        }
        return this.#toolkit;
    }

    /** @returns {Promise<{pages:number[], lines:number[]}>} Index vom ersten Takt jeder Seite und jeder Zeile */
    async layout(){
        const toolkit = await this.#load();
        // Nur Seiten, aber keine Zeilen in der Datei: umgebrochen wird erst beim Anzeigen
        if(this.#fromFile && !this.#hasLines) return {pages:this.#encoded, lines:this.#encoded};
        const lines = [];
        let measure = 0;
        for(const [, name] of toolkit.getMEI({scoreBased:false}).matchAll(/<(system|measure)[ >]/g)){
            if(name == "measure") measure++;
            else lines.push(measure);
        }
        if(this.#fromFile) return {pages:this.#encoded, lines};
        const pages = this.ids.map(id => toolkit.getPageWithElement(id));
        return {pages:pages.flatMap((page, index) => page !== pages[index-1] ? [index] : []), lines};
    }

    /**
     * Zeichnet eine Seite für die Übersicht
     * @param {number} page Index
     * @returns {Promise<string>} Adresse vom Bild, danach mit URL.revokeObjectURL freigeben
     */
    async image(page){
        const toolkit = await this.#load();
        let svg;
        if(this.#fromFile && !this.#hasLines){
            // Nur Seiten, aber keine Zeilen in der Datei: jede Seite einzeln umbrechen
            toolkit.select({measureRange:`${this.#encoded[page]+1}-${this.#encoded[page+1] ?? this.#amount}`});
            toolkit.redoLayout();
            svg = toolkit.renderToSVG(1);
        }else svg = toolkit.renderToSVG(page+1);
        return URL.createObjectURL(new Blob([svg], {type:"image/svg+xml"}));
    }
}
