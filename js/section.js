/**
 * Beschriftung für einen Abschnitt
 * @param {{id:string, n:string}[]} measures
 * @param {{from:number, to:number}|null} section
 * @returns {string}
 */
export function sectionLabel(measures, section){
    if(!section) return "Ganzes Stück";
    const from = measures[section.from]?.n;
    const to = measures[section.to]?.n;
    return from == to ? `Takt ${from}` : `Takt ${from}–${to}`;
}

/**
 * Verbindet den Knopf mit der Engine
 * @param {import("./music_engine.js").MusicEngine} engine
 * @param {import("./page_view.js").PageView} pageView
 * @param {HTMLButtonElement} button
 */
export function initSection(engine, pageView, button){
    const show = () => {
        button.querySelector(".section_label").textContent = sectionLabel(engine.measures, engine.section);
        button.toggleAttribute("data-limited", Boolean(engine.section));
    };
    button.addEventListener("click", () => pageView.askSection());
    engine.addEventListener("section", show);
    engine.addEventListener("sheet", show);
}
