import {t} from "./i18n.js";
import {escapeHtml} from "./utils.js";

/**
 * Leiste zum Durchspielen von einem Konzert
 */
export class ConcertBar{
    #elm;
    #onSelect;
    #index = 0;
    #titles = [];

    /**
     * @param {HTMLElement} elm
     * @param {(index:number)=>void} onSelect Stück an dieser Stelle soll geöffnet werden
     */
    constructor(elm, onSelect){
        this.#elm = elm;
        this.#onSelect = onSelect;
        elm.innerHTML = `
            <button class="button" data-shape="square" data-step="-1" aria-label="${t("concert.previous")}"><span class="msr">skip_previous</span></button>
            <label><span class="concert-name"></span><div class="select"><select aria-label="${t("concert.piece")}"></select></div></label>
            <button class="button" data-shape="square" data-step="1" aria-label="${t("concert.next")}"><span class="msr">skip_next</span></button>`;
        elm.addEventListener("click", (e) => {
            const step = Number(e.target.closest("[data-step]")?.dataset.step);
            const index = this.#index + step;
            if(step && this.#titles[index] !== undefined) this.#onSelect(index);
        });
        elm.querySelector("select").addEventListener("change", (e) => this.#onSelect(Number(e.target.value)));
    }

    /**
     * @param {{name:string, titles:string[], index:number}|null} concert null = ausblenden
     */
    show(concert){
        this.#elm.hidden = !concert;
        if(!concert) return;
        this.#index = concert.index;
        this.#titles = concert.titles;
        this.#elm.querySelector(".concert-name").textContent = `${concert.name} · ${t("common.of", {x:concert.index+1, total:concert.titles.length})}`;
        this.#elm.querySelector("select").innerHTML = concert.titles.map((title, index) => `<option value="${index}" ${index == concert.index ? "selected" : ""}>${index+1}. ${escapeHtml(title)}</option>`).join("");
        this.#elm.querySelector(`[data-step="-1"]`).disabled = concert.index == 0;
        this.#elm.querySelector(`[data-step="1"]`).disabled = concert.index == concert.titles.length-1;
    }
}

/**
 * Spielt das aktive Konzert (falls vorhanden) auf diesem Gerät
 * @param {import("./music_engine.js").MusicEngine} engine
 * @param {import("./music_db.js").MusicDB} db_helper
 * @param {HTMLElement} elm
 */
export async function initConcert(engine, db_helper, elm){
    const active = await db_helper.getActiveConcert();
    const concert = active && await db_helper.getConcert(active.id);
    if(!concert || concert.items.length == 0) return;

    const sheets = await db_helper.getAllSheetMetadata();
    const titles = concert.items.map(id => sheets.find(sheet => sheet.id === id)?.title ?? t("common.unknown"));
    let current = Math.min(active.index, titles.length-1);
    const open = async (index) => {
        current = index;
        await db_helper.setActiveConcert({id:concert.id, index});
        bar.show({name:concert.name, titles, index});
        await engine.openSheet(concert.items[index]);
    };
    const bar = new ConcertBar(elm, open);
    bar.show({name:concert.name, titles, index:current});
    engine.inConcert = true;
    // Beim Auftritt liegt gleich das nächste Stück bereit
    engine.addEventListener("finished", () => {if(engine.mode == "perform" && current < titles.length-1) open(current+1)});
}
