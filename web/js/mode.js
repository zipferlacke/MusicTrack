/**
 * Umschalter: im Rhythmus mitspielen, im eigenen Tempo üben oder nur anhören
 * @param {import("./music_engine.js").MusicEngine} engine
 * @param {HTMLElement} elm
 */
export function initMode(engine, elm){
    // Zum Anhören geht der Ton von selbst an und danach wieder aus
    let wasSilent = false;
    const show = () => {
        const isListening = engine.sheetData.options.mode == "listen";
        if(isListening != wasSilent && isListening != engine.options.sound){
            wasSilent = isListening;
            document.querySelector(".playVolume").click();
        }else if(!isListening) wasSilent = false;
        elm.querySelectorAll("[data-mode]").forEach(button => button.setAttribute("aria-checked", button.dataset.mode == engine.sheetData.options.mode));
    };
    elm.addEventListener("click", (e) => {
        const mode = e.target.closest("[data-mode]")?.dataset.mode;
        if(mode) engine.setMode(mode);
    });
    engine.addEventListener("mode", show);
    engine.addEventListener("sheet", show);
}
