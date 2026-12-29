import {initNumberPicks, steps} from "./number_picks.js";

/** Größe der Noten. Gilt für alle Stücke auf diesem Gerät. */
const KEY = "musictrack-zoom";
export const ZOOM = {min:40, max:250, step:10, normal:100};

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
 * − und + in der Leiste über den Noten. In das Feld dazwischen lässt sich eine Zahl eintippen, darunter stehen Vorschläge.
 * @param {import("./music_engine.js").MusicEngine} engine
 * @param {HTMLElement} elm
 */
export function initZoom(engine, elm){
    const input = elm.querySelector("input");
    Object.assign(input, {min:ZOOM.min, max:ZOOM.max});
    const show = () => {
        const zoom = getZoom();
        input.value = zoom;
        elm.querySelector(`[data-zoom="-1"]`).disabled = zoom <= ZOOM.min;
        elm.querySelector(`[data-zoom="1"]`).disabled = zoom >= ZOOM.max;
    };
    const change = (zoom) => {
        const old = getZoom();
        setZoom(zoom);
        show();
        if(getZoom() != old) engine.refresh();
    };
    elm.addEventListener("click", (e) => {
        const direction = e.target.closest("[data-zoom]")?.dataset.zoom;
        if(direction) change(getZoom() + direction*ZOOM.step);
    });
    input.addEventListener("change", () => change(Math.round(Number(input.value)) || ZOOM.normal));
    initNumberPicks(input, () => ({...ZOOM, unit:"%", lower:steps(ZOOM.normal, -ZOOM.step, 4), higher:steps(ZOOM.normal, ZOOM.step, 4)}));
    show();
}
