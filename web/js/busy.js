import {t} from "./i18n.js";

/**
 * Hinweis, solange etwas läuft
 * @param {string|(()=>string)} text
 * @param {(update:Function)=>Promise<*>} work
 * @param {AbortController} [cancel] mit Knopf zum Abbrechen. Dann endet busy sofort mit einem AbortError
 */
export async function busy(text, work, cancel){
    const hint = document.createElement("div");
    hint.className = "busy-hint";
    hint.setAttribute("role", "status");
    const label = document.createElement("span");
    hint.append(label);
    const update = () => {label.textContent = typeof text == "function" ? text() : text};
    update();
    const waiting = [];
    if(cancel){
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = t("common.cancel");
        button.addEventListener("click", () => cancel.abort());
        hint.append(button);
        waiting.push(new Promise((_, reject) => cancel.signal.addEventListener("abort", () => reject(cancel.signal.reason))));
    }
    document.body.append(hint);
    try{
        return await Promise.race([work(update), ...waiting]);
    }finally{
        hint.remove();
    }
}
