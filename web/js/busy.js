/**
 * Hinweis, solange etwas läuft
 * @param {string|(()=>string)} text
 * @param {(update:Function)=>Promise<*>} work
 */
export async function busy(text, work){
    const hint = document.createElement("div");
    hint.className = "busy-hint";
    hint.setAttribute("role", "status");
    const label = document.createElement("span");
    hint.append(label);
    const update = () => {label.textContent = typeof text == "function" ? text() : text};
    update();
    document.body.append(hint);
    try{
        return await work(update);
    }finally{
        hint.remove();
    }
}
