/** In der Probe setzt jede Änderung bei allen neu an, deshalb werden mehrere Tipps zusammengefasst */
const WAIT_MS = 700;

/**
 * − und + für das Tempo, während gespielt wird
 * @param {import("./music_engine.js").MusicEngine} engine
 * @param {()=>{changeTempo:(bpm:number)=>void}} player Wer gerade steuert: Engine oder Session
 * @param {HTMLElement} elm
 */
export function initTempo(engine, player, elm){
    let wanted = null;
    let timer = null;
    const show = () => {elm.querySelector("output").textContent = `${wanted ?? engine.sheetData.options.bpm} BPM`};
    elm.addEventListener("click", (e) => {
        const step = Number(e.target.closest("[data-tempo]")?.dataset.tempo);
        if(!step) return;
        const {min, max} = engine.sheetData.htmlElm.sheetBPM;
        wanted = Math.min(Math.max((wanted ?? engine.sheetData.options.bpm) + step, Math.ceil(min)), Math.floor(max));
        show();
        clearTimeout(timer);
        timer = setTimeout(async () => {
            const bpm = wanted;
            wanted = null;
            await player().changeTempo(bpm);
            show();
        }, engine.options.together ? WAIT_MS : 0);
    });
    for(const event of ["sheet", "bpm", "state"]) engine.addEventListener(event, show);
}
