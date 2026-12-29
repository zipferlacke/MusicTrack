import createVerovioModule from './libs/node_modules/verovio/dist/verovio-module.mjs';
import { VerovioToolkit } from './libs/node_modules/verovio/dist/verovio.mjs';

/**
 * Kennt die Töne aller Stimmen, auch der in den Noten ausgeblendeten. So sind die trotzdem zu hören.
 * Gerechnet wird in Viertelnoten ab Beginn, denn die stimmen mit den angezeigten Noten überein, egal bei welchem Tempo.
 */
export class BackgroundVoices{
    /** Noten, zu denen die Töne gehören */
    #mei = null;
    /** @type {{id:string, staff:number, pitch:number, from:number, to:number}[]} nach Beginn sortiert */
    #notes = [];
    /** @type {Promise<void>} Erledigt, sobald die Töne bereitliegen */
    ready = Promise.resolve();

    /**
     * @param {string} mei unveränderte Noten vom Stück
     * @returns {Promise<void>}
     */
    load(mei){
        if(this.#mei === mei) return this.ready;
        this.#mei = mei;
        this.#notes = [];
        this.ready = this.#read(mei).then(
            (notes) => {if(this.#mei === mei) this.#notes = notes},
            (error) => {
                console.warn("Ausgeblendete Stimmen nicht gelesen:", error);
                if(this.#mei === mei) this.#mei = null;
            }
        );
        return this.ready;
    }

    async #read(mei){
        const staffs = new Map();
        const xml = new DOMParser().parseFromString(mei, "text/xml");
        for(const staff of xml.querySelectorAll("staff")){
            for(const note of staff.querySelectorAll("note")) staffs.set(note.getAttribute("xml:id"), Number(staff.getAttribute("n")));
        }

        const toolkit = new VerovioToolkit(await createVerovioModule());
        if(!toolkit.loadData(mei)) throw new Error("Noten nicht lesbar");
        const started = new Map();
        const notes = [];
        for(const {on, off, qstamp} of toolkit.renderToTimemap()){
            for(const id of off ?? []){
                if(started.has(id)) started.get(id).to = qstamp;
                started.delete(id);
            }
            for(const id of on ?? []){
                // Bei Wiederholungen hängt Verovio etwas an die Id an
                const staff = staffs.get(id) ?? staffs.get(id.replace(/-rend\d+$/, ""));
                if(staff === undefined) continue;
                const note = {id, staff, pitch:toolkit.getMIDIValuesForElement(id).pitch, from:qstamp, to:qstamp};
                started.set(id, note);
                notes.push(note);
            }
        }
        return notes;
    }

    /**
     * Töne, die in diesem Stück Zeit beginnen
     * @param {number} from
     * @param {number} to selbst nicht mehr dabei
     */
    between(from, to){
        return this.#notes.filter(note => note.from >= from && note.from < to);
    }
}
