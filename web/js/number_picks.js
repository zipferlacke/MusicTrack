/**
 * Vorschläge unter einem Zahlenfeld: oben über die ganze Breite der normale Wert, darunter links kleiner, rechts größer.
 * Eintippen geht genauso. Beides löst am Feld „change“ aus.
 * @param {HTMLInputElement} input
 * @param {() => {normal:number, lower:number[], higher:number[], unit:string, min:number, max:number}} getPicks
 */
export function initNumberPicks(input, getPicks){
    let box = null;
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
        box = document.createElement("div");
        box.className = "number-picks";
        box.popover = "manual";
        box.append(button(normal, "all"), ...lower.filter(fits).map(value => button(value, "lower")), ...higher.filter(fits).map(value => button(value, "higher")));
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
    input.addEventListener("click", open);
    input.addEventListener("blur", close);
    input.addEventListener("keydown", (e) => {
        if(e.key == "Escape") close();
        if(e.key == "Enter") input.blur();
    });
}

/** @returns {number[]} `amount` Werte ab `start` in Schritten von `step`, ohne `start` */
export const steps = (start, step, amount) => Array.from({length:amount}, (_, index) => start + step*(index+1));
