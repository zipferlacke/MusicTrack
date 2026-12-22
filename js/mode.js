/**
 * Umschalter: im Rhythmus mitspielen oder warten, bis der Ton stimmt
 * @param {import("./music_engine.js").MusicEngine} engine
 * @param {HTMLElement} elm
 */
export function initMode(engine, elm){
    const show = () => {
        elm.querySelectorAll("[data-mode]").forEach(button => button.setAttribute("aria-checked", button.dataset.mode == engine.sheetData.options.mode));
    };
    elm.addEventListener("click", (e) => {
        const mode = e.target.closest("[data-mode]")?.dataset.mode;
        if(mode) engine.setMode(mode);
    });
    engine.addEventListener("mode", show);
    engine.addEventListener("sheet", show);
}
