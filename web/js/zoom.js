/** Größe der Noten. Gilt für alle Stücke auf diesem Gerät. */
const KEY = "musictrack-zoom";
export const ZOOM = {min:60, max:160, step:10, normal:100};

/** @returns {number} Prozent */
export function getZoom(){
    const zoom = Number(localStorage.getItem(KEY));
    return zoom >= ZOOM.min && zoom <= ZOOM.max ? zoom : ZOOM.normal;
}

/** @param {number} zoom Prozent */
export function setZoom(zoom){
    localStorage.setItem(KEY, Math.min(Math.max(zoom, ZOOM.min), ZOOM.max));
}

/**
 * − und + in der Leiste über den Noten. Ein Tipp auf die Zahl stellt die normale Größe wieder her.
 * @param {import("./music_engine.js").MusicEngine} engine
 * @param {HTMLElement} elm
 */
export function initZoom(engine, elm){
    const show = () => {
        const zoom = getZoom();
        elm.querySelector("output").textContent = `${zoom} %`;
        elm.querySelector(`[data-zoom="-1"]`).disabled = zoom <= ZOOM.min;
        elm.querySelector(`[data-zoom="1"]`).disabled = zoom >= ZOOM.max;
    };
    elm.addEventListener("click", (e) => {
        const direction = e.target.closest("[data-zoom]")?.dataset.zoom;
        if(direction === undefined) return;
        setZoom(direction == 0 ? ZOOM.normal : getZoom() + direction*ZOOM.step);
        show();
        engine.refresh();
    });
    show();
}
