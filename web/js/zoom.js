import {initNumberPicks, steps} from "./number_picks.js";

/** Größe der Noten. Gilt für alle Stücke auf diesem Gerät. */
const KEY = "musictrack-zoom";
const NOTES = {min:40, max:250, step:10, normal:100};
/** Auf Papier heißt 100 %: Die ganze Seite ist zu sehen. Das gilt nur, bis die App neu geöffnet wird. */
const PAPER = {min:100, max:400, step:25, normal:100};
let paper = PAPER.normal;

const rangeOf = (view) => view == "paper" ? PAPER : NOTES;

/** @param {"auto"|"paper"|"line"} [view] @returns {number} Prozent */
export function getZoom(view){
    if(view == "paper") return paper;
    const zoom = Number(localStorage.getItem(KEY));
    return zoom >= NOTES.min && zoom <= NOTES.max ? zoom : NOTES.normal;
}

/** Um so viel ändern − und + und mindestens auch zwei Finger @param {"auto"|"paper"|"line"} [view] */
export const zoomStep = (view) => rangeOf(view).step;

/** @param {number} zoom Prozent @param {"auto"|"paper"|"line"} [view] */
export function setZoom(zoom, view){
    const {min, max} = rangeOf(view);
    zoom = Math.min(Math.max(zoom, min), max);
    if(view == "paper") paper = zoom;
    else localStorage.setItem(KEY, zoom);
}

/**
 * − und + in der Leiste über den Noten. In das Feld dazwischen lässt sich eine Zahl eintippen, darunter stehen Vorschläge.
 * @param {import("./music_engine.js").MusicEngine} engine
 * @param {HTMLElement} elm
 */
export function initZoom(engine, elm){
    const input = elm.querySelector("input");
    const show = () => {
        const {view} = engine.options;
        const {min, max} = rangeOf(view);
        const zoom = getZoom(view);
        Object.assign(input, {min, max, value:zoom});
        elm.querySelector(`[data-zoom="-1"]`).disabled = zoom <= min;
        elm.querySelector(`[data-zoom="1"]`).disabled = zoom >= max;
    };
    const change = (zoom) => {
        const {view} = engine.options;
        const old = getZoom(view);
        setZoom(zoom, view);
        if(getZoom(view) != old) engine.dispatchEvent(new CustomEvent("zoom"));
        show();
    };
    elm.addEventListener("click", (e) => {
        const {view} = engine.options;
        const direction = e.target.closest("[data-zoom]")?.dataset.zoom;
        if(direction) change(getZoom(view) + direction*rangeOf(view).step);
    });
    input.addEventListener("change", () => change(Math.round(Number(input.value)) || 100));
    initNumberPicks(input, () => {
        const range = rangeOf(engine.options.view);
        return {...range, unit:"%", lower:steps(range.normal, -range.step, 4), higher:steps(range.normal, range.step, 4)};
    });
    for(const event of ["zoom", "view", "sheet"]) engine.addEventListener(event, show);
    show();
}
