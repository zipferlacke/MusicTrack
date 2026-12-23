import {userDialog} from "./dialog.js";
import {t} from "./i18n.js";
import {DEFAULT_WIDTH} from "./ink.js";

const TOOLS = [
    {tool:"text", icon:"text_fields", label:t("ink.text")},
    {tool:"pen", icon:"stylus", label:t("ink.pen")},
    {tool:"marker", icon:"ink_highlighter", label:t("ink.marker")},
    {tool:"eraser", icon:"ink_eraser", label:t("ink.eraser")},
];
const COLORS = [
    {color:"currentColor", label:t("ink.black")},
    {color:"#d32f2f", label:t("ink.red")},
    {color:"#1976d2", label:t("ink.blue")},
    {color:"#f9a825", label:t("ink.yellow")},
    {color:"#2e7d32", label:t("ink.green")},
];
/** Strichbreiten und Größe vom Radierer in Linienabständen, von „Sehr fein“ bis „Sehr dick“ */
const WIDTHS = {
    pen:[0.14, 0.28, 0.45, 0.7, 1.1],
    marker:[1.2, 2.2, 3.2, 4.5, 6.5],
    eraser:[0.5, 1, 2, 3.5, 6],
};
const WIDTH_LABELS = [1, 2, 3, 4, 5].map(step => t(`ink.width_${step}`));
const STORAGE = "musictrack-ink-tools";

/**
 * Werkzeugleiste für Notizen auf den Noten. Lässt sich verschieben, hochkant stellen und klappt beim Zeichnen von selbst
 * zu einem Punkt zusammen.
 * @param {import("./ink.js").InkLayer} ink
 * @param {HTMLElement} elm
 * @returns {{show:Function, open:Function}} Anzeige aktualisieren, Leiste aufklappen
 */
export function initInkTools(ink, elm){
    // Jedes Werkzeug merkt sich Farbe und Breite. x und y sind Anteile vom freien Platz,
    // so bleibt die Leiste auf jedem Bildschirm sichtbar.
    const settings = {
        colors:{pen:"currentColor", marker:"#f9a825"},
        widths:{...DEFAULT_WIDTH},
        eraserMode:"stroke",
        vertical:false,
        custom:"#8e24aa",
        x:0.5,
        y:1,
        ...load()
    };
    // Einstellungen aus älteren Fassungen kennen den Radierer noch nicht
    settings.widths = {...DEFAULT_WIDTH, ...settings.widths};
    let isCollapsed = false;

    elm.innerHTML = `
        <button class="button ink-dot" type="button" aria-label="${t("ink.open")}"><span class="msr"></span></button>
        <div class="ink-panel">
            <button class="button grip" data-shape="square" type="button" aria-label="${t("ink.move")}" title="${t("common.move")}"><span class="msr">drag_indicator</span></button>
            <div class="tools" role="radiogroup" aria-label="${t("ink.tool")}">
                ${TOOLS.map(({tool, icon, label}) => `<button class="button" data-shape="square" role="radio" data-tool="${tool}" aria-label="${label}" title="${label}"><span class="msr">${icon}</span></button>`).join("")}
            </div>
            <div class="erase" role="radiogroup" aria-label="${t("ink.erase_way")}">
                <button role="radio" data-erase="stroke" aria-label="${t("ink.erase_stroke")}" title="${t("ink.erase_stroke")}"><span class="msr">gesture</span><span class="label">${t("ink.erase_stroke")}</span></button>
                <button role="radio" data-erase="exact" aria-label="${t("ink.erase_exact")}" title="${t("ink.erase_exact")}"><span class="msr">adjust</span><span class="label">${t("ink.erase_exact")}</span></button>
            </div>
            <div class="stroke">
                <div class="colors" role="radiogroup" aria-label="${t("ink.color")}">
                    ${COLORS.map(({color, label}) => `<button role="radio" data-color="${color}" aria-label="${label}" title="${label}" style="--ink:${color}"></button>`).join("")}
                    <label class="custom" title="${t("ink.own_color")}"><span class="msr">colorize</span><input type="color" aria-label="${t("ink.own_color")}"></label>
                </div>
                <div class="widths" role="radiogroup" aria-label="${t("ink.width")}">
                    ${WIDTH_LABELS.map((label, index) => `<button role="radio" data-width="${index}" aria-label="${label}" title="${label}" style="--ink-size:${4 + index*4}px"></button>`).join("")}
                </div>
            </div>
            <div class="actions">
                <button class="button" data-shape="square" data-action="undo" aria-label="${t("ink.undo")}" title="${t("ink.undo")}"><span class="msr">undo</span></button>
                <button class="button" data-shape="square" data-action="clear" aria-label="${t("ink.clear")}" title="${t("ink.clear")}"><span class="msr">delete_sweep</span></button>
                <button class="button" data-shape="square" data-action="turn" aria-label="${t("ink.turn")}" title="${t("ink.turn")}"><span class="msr">rotate_90_degrees_cw</span></button>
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
        if(WIDTHS[ink.tool]){
            // Die nächstgelegene Stufe, falls noch eine frei gewählte Breite gespeichert ist
            const distance = WIDTHS[ink.tool].map(width => Math.abs(width - settings.widths[ink.tool]));
            const step = distance.indexOf(Math.min(...distance));
            const width = settings.widths[ink.tool] = WIDTHS[ink.tool][step];
            if(color){
                ink.color = color;
                ink.width = width;
            }else ink.eraserSize = width;
            elm.style.setProperty("--ink-color", color ?? "currentColor");
            elm.querySelectorAll("[data-width]").forEach(button => button.setAttribute("aria-checked", button.dataset.width == step));
        }
        ink.eraserMode = settings.eraserMode;
        elm.dataset.tool = ink.tool;
        elm.toggleAttribute("data-vertical", settings.vertical);
        elm.toggleAttribute("data-collapsed", isCollapsed);
        elm.querySelectorAll("[data-erase]").forEach(button => button.setAttribute("aria-checked", button.dataset.erase == settings.eraserMode));
        elm.querySelectorAll("[data-tool]").forEach(button => button.setAttribute("aria-checked", button.dataset.tool == ink.tool));
        elm.querySelectorAll("[data-color]").forEach(button => button.setAttribute("aria-checked", button.dataset.color == color));
        elm.querySelector(".custom").toggleAttribute("data-active", Boolean(color) && !COLORS.some(entry => entry.color == color));
        elm.querySelector(".custom").style.setProperty("--ink", settings.custom);
        customColor.value = settings.custom;
        dot.querySelector(".msr").textContent = TOOLS.find(({tool}) => tool == ink.tool).icon;
        dot.style.setProperty("--ink", color ?? "currentColor");
        elm.querySelector(`[data-action="undo"]`).disabled = !ink.canUndo;
        elm.querySelector(`[data-action="clear"]`).disabled = ink.strokes.length == 0;
        place();
    };

    elm.addEventListener("click", async (e) => {
        const {tool, color, width, erase, action} = e.target.closest("button")?.dataset ?? {};
        if(tool) ink.setTool(tool);
        if(color && settings.colors[ink.tool]) settings.colors[ink.tool] = color;
        if(width && settings.widths[ink.tool]) settings.widths[ink.tool] = WIDTHS[ink.tool][width];
        if(erase) settings.eraserMode = erase;
        if(action == "undo") ink.undo();
        if(action == "clear"){
            const result = await userDialog({title:t("ink.clear_title"), content:`<p>${t("ink.clear_text")}</p>`, confirmText:t("common.delete")});
            if(result.submit) ink.clear();
        }
        if(action == "turn"){
            settings.vertical = !settings.vertical;
            // Hochkant an den rechten Rand, quer nach unten in die Mitte
            [settings.x, settings.y] = settings.vertical ? [1, 0.5] : [0.5, 1];
        }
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

    makeMovable(elm, elm.querySelector(".grip"), settings, place, {onTurn:show});
    makeMovable(elm, dot, settings, place, {onTap:() => {
        collapse(false);
    }});
    const collapse = (collapsed) => {
        if(isCollapsed == collapsed) return;
        isCollapsed = collapsed;
        show();
    };
    // Beim Zeichnen und bei jedem Tipp daneben macht die Leiste Platz
    document.addEventListener("pointerdown", (e) => {
        if(ink.active && !elm.contains(e.target) && !e.target.closest("dialog, #sheet_edit")) collapse(true);
    }, true);
    window.addEventListener("resize", place);
    return {show, open:() => collapse(false)};
}

/** So nah am Rand stellt sich die Leiste hochkant, und so weit davon weg wieder quer */
const EDGE_PX = 72;
const LEAVE_PX = 140;

/**
 * Verschiebt die Leiste an einem Griff. Ohne Bewegung zählt es als Tipp.
 * Am linken und rechten Rand stellt sie sich hochkant, beim Wegziehen wieder quer.
 * @param {{onTap?:Function, onTurn?:Function}} param4 onTurn = Leiste wurde gedreht, ohne bleibt sie, wie sie ist
 */
function makeMovable(elm, handle, settings, place, {onTap=()=>{}, onTurn=null}={}){
    const moveTo = (left, top) => {
        const {width, height} = elm.getBoundingClientRect();
        const share = (value, space) => space > 0 ? Math.min(1, Math.max(0, value/space)) : 0;
        settings.x = share(left - 8, innerWidth - width - 16);
        settings.y = share(top - 8, freeHeight() - height - 16);
        place();
    };
    let drag = null;
    /** Dreht die Leiste, wenn sie gegen den Rand geschoben oder davon weggezogen wird */
    const turn = ({clientX, clientY}) => {
        // Es zählt der Finger, nicht die Leiste: quer ist sie so breit, dass sie fast immer an einen Rand stößt
        const distance = Math.min(clientX, innerWidth - clientX);
        if(distance > (settings.vertical ? LEAVE_PX : EDGE_PX)){
            if(!settings.vertical) return;
            settings.vertical = false;
        }else{
            // Auf dem Handy liegt der Griff immer am Rand, da zählt erst ein Schieben zur Seite
            if(!settings.vertical && Math.abs(clientX - drag.startX) < 24) return;
            const side = clientX < innerWidth/2 ? 0 : 1;
            if(settings.vertical && settings.x == side) return;
            settings.vertical = true;
            settings.x = side;
        }
        onTurn();
        // Der Griff liegt jetzt woanders in der Leiste, er soll unter dem Finger bleiben
        const box = elm.getBoundingClientRect();
        const grip = handle.getBoundingClientRect();
        Object.assign(drag, {x:clientX, y:clientY, left:clientX - (grip.left + grip.width/2 - box.left), top:clientY - (grip.top + grip.height/2 - box.top)});
    };
    handle.addEventListener("pointerdown", (e) => {
        if(e.button !== 0) return;
        const box = elm.getBoundingClientRect();
        drag = {id:e.pointerId, x:e.clientX, y:e.clientY, left:box.left, top:box.top, startX:e.clientX, moved:false};
        handle.setPointerCapture(e.pointerId);
    });
    handle.addEventListener("pointermove", (e) => {
        if(e.pointerId !== drag?.id) return;
        if(!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
        drag.moved = true;
        if(onTurn) turn(e);
        const side = settings.x;
        moveTo(drag.left + e.clientX - drag.x, drag.top + e.clientY - drag.y);
        // Hochkant bleibt sie am Rand und lässt sich nur nach oben und unten schieben
        if(onTurn && settings.vertical){
            settings.x = side > 0.5 ? 1 : 0;
            place();
        }
    });
    const end = (e) => {
        if(e.pointerId !== drag?.id) return;
        if(drag.moved){
            // Der Punkt am Rand: die Leiste geht dort hochkant auf
            if(!onTurn) settings.vertical = settings.x < 0.02 || settings.x > 0.98;
            save(settings);
        }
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
