import {userDialog} from "/wuefl-libs/userDialog/userDialog.js";
import {DEFAULT_WIDTH} from "./ink.js";

const TOOLS = [
    {tool:"text", icon:"text_fields", label:"Text an eine Note schreiben"},
    {tool:"pen", icon:"stylus", label:"Stift"},
    {tool:"marker", icon:"ink_highlighter", label:"Hervorheben"},
    {tool:"line", icon:"format_underlined", label:"Unterstreichen"},
    {tool:"eraser", icon:"ink_eraser", label:"Radierer"},
];
const COLORS = [
    {color:"currentColor", label:"Schwarz"},
    {color:"#d32f2f", label:"Rot"},
    {color:"#1976d2", label:"Blau"},
    {color:"#f9a825", label:"Gelb"},
    {color:"#2e7d32", label:"Grün"},
];
/** Strichbreiten in Linienabständen, von „Sehr fein“ bis „Sehr dick“ */
const WIDTHS = {
    pen:[0.14, 0.28, 0.45, 0.7, 1.1],
    marker:[1.2, 2.2, 3.2, 4.5, 6.5],
    line:[0.12, 0.24, 0.4, 0.65, 1],
};
const WIDTH_LABELS = ["Sehr fein", "Fein", "Mittel", "Dick", "Sehr dick"];
const STORAGE = "musictrack-ink-tools";

/**
 * Werkzeugleiste für Notizen auf den Noten. Lässt sich verschieben und zu einem Punkt zuklappen.
 * @param {import("./ink.js").InkLayer} ink
 * @param {HTMLElement} elm
 * @returns {Function} Anzeige aktualisieren
 */
export function initInkTools(ink, elm){
    // Jedes Werkzeug merkt sich Farbe und Breite. x und y sind Anteile vom freien Platz,
    // so bleibt die Leiste auf jedem Bildschirm sichtbar.
    const settings = {
        colors:{pen:"currentColor", marker:"#f9a825", line:"#d32f2f"},
        widths:{...DEFAULT_WIDTH},
        custom:"#8e24aa",
        x:0.5,
        y:1,
        collapsed:false,
        ...load()
    };

    elm.innerHTML = `
        <button class="button ink-dot" type="button" aria-label="Werkzeugleiste aufklappen"><span class="msr"></span></button>
        <div class="ink-panel">
            <button class="button grip" data-shape="square" type="button" aria-label="Leiste verschieben (auch mit Pfeiltasten)" title="Verschieben"><span class="msr">drag_indicator</span></button>
            <div class="tools" role="radiogroup" aria-label="Werkzeug">
                ${TOOLS.map(({tool, icon, label}) => `<button class="button" data-shape="square" role="radio" data-tool="${tool}" aria-label="${label}" title="${label}"><span class="msr">${icon}</span></button>`).join("")}
            </div>
            <div class="stroke">
                <div class="colors" role="radiogroup" aria-label="Farbe">
                    ${COLORS.map(({color, label}) => `<button role="radio" data-color="${color}" aria-label="${label}" title="${label}" style="--ink:${color}"></button>`).join("")}
                    <label class="custom" title="Eigene Farbe"><span class="msr">colorize</span><input type="color" aria-label="Eigene Farbe"></label>
                </div>
                <div class="widths" role="radiogroup" aria-label="Strichbreite">
                    ${WIDTH_LABELS.map((label, index) => `<button role="radio" data-width="${index}" aria-label="${label}" title="${label}" style="--ink-size:${4 + index*4}px"></button>`).join("")}
                </div>
            </div>
            <div class="actions">
                <button class="button" data-shape="square" data-action="undo" aria-label="Rückgängig" title="Rückgängig"><span class="msr">undo</span></button>
                <button class="button" data-shape="square" data-action="clear" aria-label="Alles Gezeichnete löschen" title="Alles Gezeichnete löschen"><span class="msr">delete_sweep</span></button>
                <button class="button" data-shape="square" data-action="collapse" aria-label="Leiste zuklappen" title="Zuklappen"><span class="msr">close_fullscreen</span></button>
                <button class="button" data-shape="square" data-action="done" aria-label="Fertig" title="Fertig"><span class="msr">check</span></button>
            </div>
        </div>`;
    const dot = elm.querySelector(".ink-dot");
    const customColor = elm.querySelector(".custom input");

    const place = () => {
        const {width, height} = elm.getBoundingClientRect();
        const margin = 8;
        elm.style.left = `${margin + settings.x*Math.max(0, innerWidth - width - 2*margin)}px`;
        elm.style.top = `${margin + settings.y*Math.max(0, freeHeight() - height - 2*margin)}px`;
    };

    const show = () => {
        const color = settings.colors[ink.tool];
        if(color){
            // Die nächstgelegene Stufe, falls noch eine frei gewählte Breite gespeichert ist
            const distance = WIDTHS[ink.tool].map(width => Math.abs(width - settings.widths[ink.tool]));
            const step = distance.indexOf(Math.min(...distance));
            ink.color = color;
            ink.width = settings.widths[ink.tool] = WIDTHS[ink.tool][step];
            elm.style.setProperty("--ink-color", color);
            elm.querySelectorAll("[data-width]").forEach(button => button.setAttribute("aria-checked", button.dataset.width == step));
        }
        elm.toggleAttribute("data-collapsed", settings.collapsed);
        elm.querySelectorAll("[data-tool]").forEach(button => button.setAttribute("aria-checked", button.dataset.tool == ink.tool));
        elm.querySelectorAll("[data-color]").forEach(button => button.setAttribute("aria-checked", button.dataset.color == color));
        elm.querySelector(".custom").toggleAttribute("data-active", Boolean(color) && !COLORS.some(entry => entry.color == color));
        elm.querySelector(".custom").style.setProperty("--ink", settings.custom);
        customColor.value = settings.custom;
        elm.querySelector(".stroke").toggleAttribute("data-off", !color);
        dot.querySelector(".msr").textContent = TOOLS.find(({tool}) => tool == ink.tool).icon;
        dot.style.setProperty("--ink", color ?? "currentColor");
        elm.querySelector(`[data-action="undo"]`).disabled = !ink.canUndo;
        elm.querySelector(`[data-action="clear"]`).disabled = ink.strokes.length == 0;
        place();
    };

    elm.addEventListener("click", async (e) => {
        const {tool, color, width, action} = e.target.closest("button")?.dataset ?? {};
        if(tool) ink.setTool(tool);
        if(color && settings.colors[ink.tool]) settings.colors[ink.tool] = color;
        if(width && settings.widths[ink.tool]) settings.widths[ink.tool] = WIDTHS[ink.tool][width];
        if(action == "undo") ink.undo();
        if(action == "clear"){
            const result = await userDialog({title:"Alles löschen", content:"<p>Soll alles Gezeichnete in diesem Stück gelöscht werden? Texte an Noten bleiben erhalten.</p>", confirmText:"Löschen"});
            if(result.submit) ink.clear();
        }
        if(action == "collapse") settings.collapsed = true;
        if(action == "done") document.querySelector("#sheet_edit").click();
        save(settings);
        show();
    });
    customColor.addEventListener("input", () => {
        settings.custom = customColor.value;
        if(settings.colors[ink.tool]) settings.colors[ink.tool] = settings.custom;
        save(settings);
        show();
    });
    // Ein Tipp auf die eigene Farbe wählt sie auch dann, wenn sie gleich bleibt
    customColor.addEventListener("click", () => {
        if(settings.colors[ink.tool]) settings.colors[ink.tool] = settings.custom;
        show();
    });

    makeMovable(elm, elm.querySelector(".grip"), settings, place);
    makeMovable(elm, dot, settings, place, () => {
        settings.collapsed = false;
        save(settings);
        show();
    });
    window.addEventListener("resize", place);
    return show;
}

/**
 * Verschiebt die Leiste an einem Griff. Ohne Bewegung zählt es als Tipp.
 */
function makeMovable(elm, handle, settings, place, onTap=()=>{}){
    const moveTo = (left, top) => {
        const {width, height} = elm.getBoundingClientRect();
        const share = (value, space) => space > 0 ? Math.min(1, Math.max(0, value/space)) : 0;
        settings.x = share(left - 8, innerWidth - width - 16);
        settings.y = share(top - 8, freeHeight() - height - 16);
        place();
    };
    let drag = null;
    handle.addEventListener("pointerdown", (e) => {
        if(e.button !== 0) return;
        const box = elm.getBoundingClientRect();
        drag = {id:e.pointerId, x:e.clientX, y:e.clientY, left:box.left, top:box.top, moved:false};
        handle.setPointerCapture(e.pointerId);
    });
    handle.addEventListener("pointermove", (e) => {
        if(e.pointerId !== drag?.id) return;
        const [dx, dy] = [e.clientX - drag.x, e.clientY - drag.y];
        if(!drag.moved && Math.hypot(dx, dy) < 6) return;
        drag.moved = true;
        moveTo(drag.left + dx, drag.top + dy);
    });
    const end = (e) => {
        if(e.pointerId !== drag?.id) return;
        if(drag.moved) save(settings);
        handle.toggleAttribute("data-moved", drag.moved);
        drag = null;
    };
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
    handle.addEventListener("click", () => {
        if(!handle.hasAttribute("data-moved")) onTap();
        handle.removeAttribute("data-moved");
    });
    handle.addEventListener("keydown", (e) => {
        const step = {ArrowLeft:[-24, 0], ArrowRight:[24, 0], ArrowUp:[0, -24], ArrowDown:[0, 24]}[e.key];
        if(!step) return;
        e.preventDefault();
        const {left, top} = elm.getBoundingClientRect();
        moveTo(left + step[0], top + step[1]);
        save(settings);
    });
}

/** Die Leiste zum Blättern bleibt frei */
function freeHeight(){
    return innerHeight - (document.querySelector("#playView .play-bar")?.offsetHeight ?? 0);
}

function load(){
    try{
        return JSON.parse(localStorage.getItem(STORAGE)) ?? {};
    }catch{
        return {};
    }
}

function save(settings){
    try{
        localStorage.setItem(STORAGE, JSON.stringify(settings));
    }catch{
        // Ohne Speicher gelten die Einstellungen eben nur bis zum Schließen
    }
}
