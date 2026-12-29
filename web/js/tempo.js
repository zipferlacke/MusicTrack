import {initNumberPicks, steps} from "./number_picks.js";

/** In der Probe setzt jede Änderung bei allen neu an, deshalb werden mehrere Tipps zusammengefasst */
const WAIT_MS = 700;

/** Vorschläge: oben das Tempo vom Stück, zwei schneller und ein paar langsamer */
const picksOf = (engine) => {
    const normal = Math.round(engine.sheetData.options.defaultBPM);
    const {min, max} = engine.sheetData.htmlElm.sheetBPM;
    return {normal, lower:steps(normal, -5, 5), higher:steps(normal, 5, 2), unit:"BPM", min:Number(min), max:Number(max)};
};

/** Tempo vor dem Start. Übernommen wird es von der Engine, sobald sich das Feld ändert. */
export function initTempoField(engine, elm){
    const input = elm.querySelector("input");
    elm.addEventListener("click", (e) => {
        const step = Number(e.target.closest("[data-tempo]")?.dataset.tempo);
        if(!step) return;
        input.value = Math.min(Math.max(Math.round(Number(input.value)) + step, Math.ceil(input.min)), Math.floor(input.max));
        input.dispatchEvent(new Event("change", {bubbles:true}));
    });
    initNumberPicks(input, () => picksOf(engine));
}

/**
 * − und + für das Tempo, während gespielt wird
 * @param {import("./music_engine.js").MusicEngine} engine
 * @param {()=>{changeTempo:(bpm:number)=>void}} player Wer gerade steuert: Engine oder Session
 * @param {HTMLElement} elm
 */
export function initTempo(engine, player, elm){
    let wanted = null;
    let timer = null;
    const input = elm.querySelector("input");
    const show = () => {input.value = wanted ?? engine.sheetData.options.bpm};
    const change = (value) => {
        const {min, max} = engine.sheetData.htmlElm.sheetBPM;
        wanted = Math.min(Math.max(value, Math.ceil(min)), Math.floor(max));
        show();
        clearTimeout(timer);
        timer = setTimeout(async () => {
            const bpm = wanted;
            wanted = null;
            await player().changeTempo(bpm);
            show();
        }, engine.options.together ? WAIT_MS : 0);
    };
    elm.addEventListener("click", (e) => {
        const step = Number(e.target.closest("[data-tempo]")?.dataset.tempo);
        if(step) change((wanted ?? engine.sheetData.options.bpm) + step);
    });
    input.addEventListener("change", () => change(Math.round(Number(input.value)) || Math.round(engine.sheetData.options.defaultBPM)));
    initNumberPicks(input, () => picksOf(engine));
    for(const event of ["sheet", "bpm", "state"]) engine.addEventListener(event, show);
}
