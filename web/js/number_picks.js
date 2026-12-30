import {t} from "./i18n.js";

/**
 * Vorschläge unter einem Zahlenfeld: oben über die ganze Breite der normale Wert, darunter links kleiner, rechts größer.
 * Eintippen geht genauso. Beides löst am Feld „change“ aus. Auf Handy und Tablet kommt die Tastatur erst auf Wunsch,
 * sonst verdeckt sie die Vorschläge.
 * @param {HTMLInputElement} input
 * @param {() => {normal:number, lower:number[], higher:number[], unit:string, min:number, max:number}} getPicks
 */
export function initNumberPicks(input, getPicks){
    let box = null;
    let openedAt = 0;
    /** Feld samt Einheit daneben (BPM, %) */
    const area = input.closest(".value") ?? input;
    const keyboard = input.inputMode;
    const type = () => {
        input.blur();
        input.inputMode = keyboard;
        input.focus();
    };
    const close = () => {
        box?.remove();
        box = null;
    };
    const set = (value) => {
        close();
        input.value = value;
        input.dispatchEvent(new Event("change", {bubbles:true}));
        input.blur();
    };
    const open = () => {
        if(box || input.disabled) return;
        const {normal, lower, higher, unit, min, max} = getPicks();
        const current = Number(input.value);
        const button = (value, column) => {
            const elm = document.createElement("button");
            elm.type = "button";
            elm.className = "button";
            elm.dataset.column = column;
            elm.textContent = `${value} ${unit}`;
            elm.setAttribute("aria-pressed", value == current);
            elm.addEventListener("click", () => set(value));
            return elm;
        };
        const fits = (value) => value >= min && value <= max;
        openedAt = Date.now();
        box = document.createElement("div");
        box.className = "number-picks";
        box.popover = "manual";
        box.append(button(normal, "all"), ...lower.filter(fits).map(value => button(value, "lower")), ...higher.filter(fits).map(value => button(value, "higher")));
        if(input.inputMode == "none"){
            const elm = document.createElement("button");
            elm.type = "button";
            elm.className = "button";
            elm.dataset.column = "all";
            elm.innerHTML = `<span class="msr">keyboard</span>${t("play.type_number")}`;
            elm.addEventListener("click", type);
            box.append(elm);
        }
        // Sonst verliert das Feld beim Tippen auf einen Vorschlag den Fokus und alles schließt sich vorher
        box.addEventListener("pointerdown", (e) => e.preventDefault());
        box.addEventListener("mousedown", (e) => e.preventDefault());
        document.body.append(box);
        box.showPopover();
        const place = input.getBoundingClientRect();
        const {width, height} = box.getBoundingClientRect();
        box.style.left = `${Math.max(8, Math.min(place.left + place.width/2 - width/2, innerWidth - width - 8))}px`;
        box.style.top = `${place.bottom + height + 8 > innerHeight ? Math.max(8, place.top - height - 6) : place.bottom + 6}px`;
    };
    input.addEventListener("focus", () => {
        input.select();
        open();
    });
    area.addEventListener("pointerdown", (e) => {
        if(document.activeElement !== input) input.inputMode = e.pointerType == "touch" ? "none" : keyboard;
        // Die Einheit gehört zum Feld und nimmt ihm nicht den Fokus
        if(e.target !== input) e.preventDefault();
    });
    area.addEventListener("mousedown", (e) => {if(e.target !== input) e.preventDefault()});
    area.addEventListener("click", (e) => {
        if(input.disabled) return;
        if(document.activeElement !== input) return input.focus();
        // Noch einmal auf die Zahl getippt: jetzt soll die Tastatur kommen
        if(box && e.target === input && input.inputMode == "none" && Date.now() - openedAt > 400) return type();
        open();
    });
    input.addEventListener("blur", close);
    input.addEventListener("keydown", (e) => {
        if(e.key == "Escape") close();
        if(e.key == "Enter") input.blur();
    });
}

/** @returns {number[]} `amount` Werte ab `start` in Schritten von `step`, ohne `start` */
export const steps = (start, step, amount) => Array.from({length:amount}, (_, index) => start + step*(index+1));
