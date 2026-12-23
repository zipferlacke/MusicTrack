/**
 * Stücke und Ordner in Ordner ziehen: mit der Maus sofort, mit Finger oder Stift nach kurzem Halten.
 * Bewusst ohne das Drag-and-drop vom Browser, das gibt es auf Tablets nicht überall.
 *
 * Quelle ist jedes [data-drag="Art"], Ziel jedes [data-folder-id] (leer = oberste Ebene). Konzerte haben ihre eigenen
 * Ordner, dort heißt das Ziel [data-concert-folder].
 */
const HOLD_MS = 350;
const MOVE_PX = 8;
/** So nah am Rand scrollt die Seite von selbst weiter */
const EDGE_PX = 64;

/**
 * @param {HTMLElement} area
 * @param {object} param1
 * @param {string} param1.kind Art der Quellen, z.B. „sheet“
 * @param {string} param1.target Attribut der Ziele, z.B. „data-folder-id“
 * @param {(source:HTMLElement, folder:string)=>boolean} param1.canDrop
 * @param {(source:HTMLElement, folder:string)=>void} param1.onDrop
 */
export function initFolderDrag(area, {kind, target:attribute, canDrop, onDrop}){
    const sources = `[data-drag="${kind}"]`;
    /** @type {{source:HTMLElement, id:number, x:number, y:number, timer:number|null, ghost:HTMLElement|null, target:HTMLElement|null, frame:number}|null} */
    let drag = null;
    const folderOf = (target) => target.getAttribute(attribute);

    const findTarget = () => {
        const target = document.elementFromPoint(drag.x, drag.y)?.closest(`[${attribute}]`);
        return target && area.contains(target) && canDrop(drag.source, folderOf(target)) ? target : null;
    };
    const update = () => {
        drag.ghost.style.translate = `${drag.x + 12}px ${drag.y + 12}px`;
        const target = findTarget();
        if(target === drag.target) return;
        drag.target?.removeAttribute("data-drop");
        target?.setAttribute("data-drop", "");
        drag.target = target;
    };
    const scroll = () => {
        if(!drag?.ghost) return;
        const speed = drag.y < EDGE_PX ? drag.y - EDGE_PX : drag.y > innerHeight - EDGE_PX ? drag.y - innerHeight + EDGE_PX : 0;
        if(speed != 0){
            window.scrollBy(0, speed/4);
            update();
        }
        drag.frame = requestAnimationFrame(scroll);
    };
    const begin = () => {
        clearTimeout(drag.timer);
        const ghost = document.createElement("div");
        ghost.className = "drag-ghost";
        ghost.append(drag.source.querySelector("a .msr").cloneNode(true), drag.source.querySelector("h3").textContent);
        document.body.append(ghost);
        drag.ghost = ghost;
        drag.source.setAttribute("data-dragging", "");
        document.body.toggleAttribute("data-dragging", true);
        navigator.vibrate?.(15);
        update();
        scroll();
    };
    /** @returns {boolean} true = es wurde wirklich gezogen */
    const end = () => {
        if(!drag) return false;
        const {timer, ghost, source, target, frame} = drag;
        clearTimeout(timer);
        cancelAnimationFrame(frame);
        ghost?.remove();
        source.removeAttribute("data-dragging");
        target?.removeAttribute("data-drop");
        document.body.removeAttribute("data-dragging");
        drag = null;
        return Boolean(ghost);
    };

    area.addEventListener("pointerdown", (e) => {
        const source = e.target.closest(sources);
        if(!source || !e.isPrimary || e.button !== 0 || e.target.closest("button") || drag) return;
        drag = {source, id:e.pointerId, x:e.clientX, y:e.clientY, startX:e.clientX, startY:e.clientY, isMouse:e.pointerType == "mouse", timer:null, ghost:null, target:null, frame:0};
        if(!drag.isMouse) drag.timer = setTimeout(begin, HOLD_MS);
    });
    window.addEventListener("pointermove", (e) => {
        if(e.pointerId !== drag?.id) return;
        [drag.x, drag.y] = [e.clientX, e.clientY];
        if(drag.ghost) return update();
        if(Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < MOVE_PX) return;
        // Mit dem Finger ist eine Bewegung vor dem Halten ein Scrollen
        if(drag.isMouse) begin();
        else end();
    });
    window.addEventListener("pointerup", (e) => {
        if(e.pointerId !== drag?.id) return;
        const {source, target} = drag;
        if(!end()) return;
        // Der Klick nach dem Loslassen soll das Stück nicht öffnen
        const block = (event) => {
            event.preventDefault();
            event.stopPropagation();
        };
        window.addEventListener("click", block, {capture:true, once:true});
        setTimeout(() => window.removeEventListener("click", block, {capture:true}), 50);
        if(target) onDrop(source, folderOf(target));
    });
    window.addEventListener("pointercancel", (e) => {if(e.pointerId === drag?.id) end()});
    window.addEventListener("keydown", (e) => {if(e.key == "Escape") end()});
    // Sobald gezogen wird, darf der Finger nicht mehr scrollen
    area.addEventListener("touchmove", (e) => {if(drag?.ghost) e.preventDefault()}, {passive:false});
    // Langes Halten auf einem Link öffnet sonst das Menü vom Browser
    area.addEventListener("contextmenu", (e) => {if(drag && !drag.isMouse) e.preventDefault()});
    area.addEventListener("dragstart", (e) => {if(e.target.closest?.(sources)) e.preventDefault()});
}
