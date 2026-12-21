/**
 * Sortieren per Ziehen. Läuft über Pointer-Events und damit auch per Finger und Stift.
 * Gezogen wird am Griff (.drag-handle), auf der Tastatur mit den Pfeiltasten.
 */
export class DragSort{
    #list;
    #onMove;
    #onInsert;
    #drag = null;

    /**
     * @param {object} param0
     * @param {HTMLElement} param0.list Liste, die sortiert wird. Einträge sind die direkten Kinder.
     * @param {HTMLElement} [param0.source] Liste, aus der neue Einträge hinein gezogen werden
     * @param {(from:number, to:number)=>void} param0.onMove Eintrag wurde verschoben
     * @param {(id:string, to:number)=>void} [param0.onInsert] Eintrag (data-id) kam aus der Quelle dazu
     */
    constructor({list, source=null, onMove, onInsert=()=>{}}){
        this.#list = list;
        this.#onMove = onMove;
        this.#onInsert = onInsert;
        for(const container of [list, source]){
            container?.addEventListener("pointerdown", (e) => this.#start(e, container));
        }
        list.addEventListener("keydown", (e) => this.#key(e));
    }

    #items(){
        return [...this.#list.children].filter(child => child.matches("[data-id]"));
    }

    #start(e, container){
        const handle = e.target.closest(".drag-handle");
        if(!handle || e.button !== 0 || this.#drag) return;
        e.preventDefault();
        const item = handle.closest("[data-id]");
        const box = item.getBoundingClientRect();

        const ghost = item.cloneNode(true);
        ghost.classList.add("drag-ghost");
        ghost.style.width = `${box.width}px`;
        document.body.append(ghost);

        const marker = document.createElement("li");
        marker.className = "drag-marker";

        this.#drag = {
            item, ghost, marker,
            from:container === this.#list ? this.#items().indexOf(item) : null,
            to:null,
            offsetX:e.clientX - box.left,
            offsetY:e.clientY - box.top,
            x:e.clientX,
            y:e.clientY,
        };
        item.classList.add("dragging");

        const move = (event) => {
            if(event.pointerId !== e.pointerId) return;
            this.#drag.x = event.clientX;
            this.#drag.y = event.clientY;
            this.#update();
        };
        const end = (event) => {
            if(event.pointerId !== e.pointerId) return;
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", end);
            window.removeEventListener("pointercancel", end);
            clearInterval(this.#drag.scroll);
            this.#finish(event.type == "pointerup");
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", end);
        window.addEventListener("pointercancel", end);

        // Am Rand der Seite mitscrollen
        this.#drag.scroll = setInterval(() => {
            const edge = 60;
            const {y} = this.#drag;
            const step = y < edge ? y - edge : y > innerHeight - edge ? y - innerHeight + edge : 0;
            if(step){
                window.scrollBy(0, step / 4);
                this.#update();
            }
        }, 16);
        this.#update();
    }

    #update(){
        const {ghost, marker, x, y, offsetX, offsetY} = this.#drag;
        ghost.style.transform = `translate(${x - offsetX}px, ${y - offsetY}px)`;

        const box = this.#list.getBoundingClientRect();
        const inside = x >= box.left - 20 && x <= box.right + 20 && y >= box.top - 60 && y <= box.bottom + 80;
        if(!inside){
            this.#drag.to = null;
            marker.remove();
            return;
        }
        const items = this.#items();
        const next = items.findIndex(item => {
            const {top, height} = item.getBoundingClientRect();
            return y < top + height/2;
        });
        this.#drag.to = next == -1 ? items.length : next;
        const before = items[next] ?? null;
        if(marker.parentElement !== this.#list || marker.nextElementSibling !== before) this.#list.insertBefore(marker, before);
    }

    #finish(dropped){
        const {item, ghost, marker, from, to} = this.#drag;
        ghost.remove();
        marker.remove();
        item.classList.remove("dragging");
        this.#drag = null;
        if(!dropped || to === null) return;
        if(from === null) this.#onInsert(item.dataset.id, to);
        // Der Eintrag selbst fällt aus der Liste, danach rücken alle folgenden auf
        else if(to !== from && to !== from+1) this.#onMove(from, to > from ? to-1 : to);
    }

    #key(e){
        const handle = e.target.closest(".drag-handle");
        const step = {ArrowUp:-1, ArrowDown:1}[e.key];
        if(!handle || !step) return;
        e.preventDefault();
        const items = this.#items();
        const from = items.indexOf(handle.closest("[data-id]"));
        const to = from + step;
        if(to < 0 || to >= items.length) return;
        this.#onMove(from, to);
        this.#items()[to]?.querySelector(".drag-handle")?.focus();
    }
}
