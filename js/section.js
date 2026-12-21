import {userDialog} from "/wuefl-libs/userDialog/userDialog.js";
import {escapeHtml} from "./utils.js";

/**
 * Beschriftung für einen Abschnitt
 * @param {{id:string, n:string}[]} measures
 * @param {{from:number, to:number}|null} section
 * @returns {string}
 */
export function sectionLabel(measures, section){
    if(!section) return "Alle Takte";
    const from = measures[section.from]?.n;
    const to = measures[section.to]?.n;
    return from == to ? `Takt ${from}` : `Takt ${from}–${to}`;
}

/**
 * Fragt nach einem Abschnitt
 * @param {{id:string, n:string}[]} measures
 * @param {{from:number, to:number}|null} current
 * @returns {Promise<{from:number, to:number}|null|undefined>} null = ganzes Stück, undefined = abgebrochen
 */
export async function askSection(measures, current){
    const options = (selected) => measures.map((measure, index) => `<option value="${index}" ${index == selected ? "selected" : ""}>${escapeHtml(measure.n)}</option>`).join("");
    const result = await userDialog({
        title:"Abschnitt",
        content:`
            <div class="settings_group">
                <label>Von Takt <div class="select"><select name="from">${options(current?.from ?? 0)}</select></div></label>
                <label>Bis Takt <div class="select"><select name="to">${options(current?.to ?? measures.length-1)}</select></div></label>
            </div>`,
        confirmText:"Übernehmen"
    });
    if(!result.submit) return undefined;
    const [from, to] = [Number(result.data.from), Number(result.data.to)].sort((a, b) => a-b);
    return from == 0 && to == measures.length-1 ? null : {from, to};
}

/**
 * Verbindet den Knopf mit der Engine
 * @param {import("./music_engine.js").MusicEngine} engine
 * @param {HTMLButtonElement} button
 */
export function initSection(engine, button){
    const show = () => {
        button.querySelector(".section_label").textContent = sectionLabel(engine.measures, engine.section);
        button.toggleAttribute("data-limited", Boolean(engine.section));
    };
    button.addEventListener("click", async () => {
        if(engine.options.state != "idle") return;
        const section = await askSection(engine.measures, engine.section);
        if(section !== undefined) engine.setSection(section);
    });
    engine.addEventListener("section", show);
    engine.addEventListener("sheet", show);
}
