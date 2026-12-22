/**
 * Handschrift auf den Noten.
 *
 * Jeder Strich hängt an Takt und Notenzeile statt an einer festen Stelle auf dem Bildschirm.
 * Maßeinheit ist der Abstand zweier Notenlinien. So wandern die Striche mit, wenn sich
 * Umbruch, Größe oder die sichtbaren Stimmen ändern.
 *
 * @typedef {object} Stroke
 * @property {string} id
 * @property {"pen"|"marker"|"line"} tool
 * @property {string} color
 * @property {number} width Breite in Linienabständen
 * @property {number} staff Notenzeile in der Originaldatei
 * @property {string} [measure] Nur Stift: Takt, an dem der Strich hängt
 * @property {number} [x] Nur Stift: Ankerpunkt im Takt (0 bis 1)
 * @property {number[][]} [points] Nur Stift: [x, y, Druck] ab dem Ankerpunkt
 * @property {{measure:string, points:number[][]}[]} [parts] Marker und Linie: je Takt [x im Takt, y]
 */

const SVG = "http://www.w3.org/2000/svg";
/** Voreingestellte Strichbreite in Linienabständen */
export const DEFAULT_WIDTH = {pen:0.28, marker:3.2, line:0.24};

export class InkLayer{
    #container;
    #toInternalStaff;
    #onChange;
    #frames = [];
    #layer = null;
    #drawn = new Map();
    #current = null;
    #undo = [];
    #penSeen = false;
    #penDown = false;

    /** @type {Stroke[]} */
    strokes = [];
    /** @type {"text"|"pen"|"marker"|"line"|"eraser"} */
    tool = "text";
    color = "currentColor";
    /** Strichbreite in Linienabständen */
    width = DEFAULT_WIDTH.pen;
    active = false;

    /**
     * @param {HTMLElement} container Element, in das die Noten gerendert werden
     * @param {object} param1
     * @param {()=>Object<number, number>} param1.staffMap sichtbare Notenzeile => Zeile im Original
     * @param {(strokes:Stroke[])=>void} param1.onChange Striche wurden geändert
     */
    constructor(container, {staffMap, onChange}){
        this.#container = container;
        this.#toInternalStaff = staffMap;
        this.#onChange = onChange;

        container.addEventListener("pointerdown", (e) => this.#down(e));
        container.addEventListener("pointermove", (e) => this.#move(e));
        container.addEventListener("pointerup", (e) => this.#up(e));
        container.addEventListener("pointercancel", (e) => this.#cancel(e));
        // Der Stift würde sonst die Seite verschieben, sobald Scrollen mit dem Finger erlaubt ist
        const block = (e) => {if(this.#penDown || this.#current) e.preventDefault()};
        container.addEventListener("touchstart", block, {passive:false});
        container.addEventListener("touchmove", block, {passive:false});
    }

    /** Setzt die Striche von einem neu geladenen Stück */
    load(strokes){
        this.strokes = strokes ?? [];
        this.#undo = [];
        this.draw();
    }

    setActive(active){
        this.active = active;
        this.#updateMode();
    }

    setTool(tool){
        this.tool = tool;
        this.#updateMode();
    }

    get canUndo(){
        return this.#undo.length > 0;
    }

    undo(){
        if(!this.canUndo) return;
        this.strokes = this.#undo.pop();
        this.draw();
        this.#onChange(this.strokes);
    }

    clear(){
        if(this.strokes.length > 0) this.#change([]);
    }

    #change(strokes){
        this.#undo.push(this.strokes);
        if(this.#undo.length > 50) this.#undo.shift();
        this.strokes = strokes;
        this.draw();
        this.#onChange(strokes);
    }

    #updateMode(){
        const drawing = this.active && this.tool != "text";
        this.#container.toggleAttribute("data-drawing", drawing);
        // Wer einen Stift benutzt, scrollt weiter mit dem Finger
        this.#container.style.touchAction = drawing && !this.#penSeen ? "none" : "";
    }

    /* ===== Lage der Takte ===== */

    #measureFrames(){
        const map = this.#toInternalStaff();
        this.#frames = [];
        for(const measure of this.#container.querySelectorAll("g.measure")){
            for(const staff of measure.querySelectorAll(":scope > g.staff")){
                const lines = staff.querySelectorAll(":scope > path");
                if(lines.length == 0) continue;
                const first = lines[0].getBBox();
                const last = lines[lines.length-1].getBBox();
                this.#frames.push({
                    measure:measure.id,
                    staff:map[staff.getAttribute("data-n")],
                    x:first.x,
                    width:first.width,
                    top:first.y,
                    bottom:last.y,
                    unit:lines.length > 1 ? (last.y - first.y)/(lines.length-1) : 180
                });
            }
        }
    }

    #frame(measure, staff){
        return this.#frames.find(frame => frame.measure === measure && frame.staff === staff);
    }

    /** Nächste Notenzeile zu einem Punkt */
    #nearest(x, y, staff=null){
        let best = null;
        let distance = Infinity;
        for(const frame of this.#frames){
            if(staff !== null && frame.staff !== staff) continue;
            const dx = Math.max(frame.x - x, 0, x - frame.x - frame.width);
            const dy = Math.max(frame.top - y, 0, y - frame.bottom);
            // Die Zeile zählt mehr als der Takt, sonst springt man am Zeilenende
            const current = dx + dy*3;
            if(current < distance){
                distance = current;
                best = frame;
            }
        }
        return best;
    }

    #toSheet(e){
        const matrix = this.#layer.getScreenCTM().inverse();
        const {x, y} = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix);
        return [x, y, e.pointerType == "pen" ? e.pressure : 0.5];
    }

    /* ===== Zeichnen ===== */

    /** Nach jedem Rendern der Noten aufrufen */
    draw(){
        const page = this.#container.querySelector("g.page-margin");
        this.#drawn.clear();
        if(!page) return;
        this.#container.querySelector("g.ink")?.remove();
        this.#layer = document.createElementNS(SVG, "g");
        this.#layer.classList.add("ink");
        page.append(this.#layer);
        this.#measureFrames();
        for(const stroke of this.strokes) this.#drawStroke(stroke);
    }

    #drawStroke(stroke){
        const lines = this.#resolve(stroke);
        if(lines.length == 0) return;
        const unit = lines[0].unit;
        // Je Notenzeile ein Pfad, weil sich die Zeilen beim Blättern einzeln verschieben
        for(const {points} of lines){
            const path = document.createElementNS(SVG, "path");
            path.classList.add(`ink-${stroke.tool}`);
            this.#style(path, stroke.tool, stroke.color, stroke.width*unit);
            path.setAttribute("d", stroke.tool == "pen" ? penOutline(points, stroke.width*unit) : polyline(points));
            this.#layer.append(path);
        }
        this.#drawn.set(stroke.id, {points:lines.flatMap(({points}) => points), radius:Math.max(unit, stroke.width*unit/2)});
    }

    #style(path, tool, color, width){
        if(tool == "pen"){
            path.style.fill = color;
            path.style.stroke = "none";
        }else{
            path.style.fill = "none";
            path.style.stroke = color;
            path.style.strokeWidth = `${width}px`;
        }
    }

    /** Rechnet einen Strich auf die aktuelle Lage der Takte um */
    #resolve(stroke){
        if(stroke.tool == "pen"){
            const frame = this.#frame(stroke.measure, stroke.staff);
            if(!frame) return [];
            const x = frame.x + stroke.x*frame.width;
            return [{unit:frame.unit, points:stroke.points.map(([dx, dy, pressure]) => [x + dx*frame.unit, frame.top + dy*frame.unit, pressure])}];
        }
        const lines = [];
        for(const {measure, points} of stroke.parts){
            const frame = this.#frame(measure, stroke.staff);
            if(!frame) continue;
            const mapped = points.map(([x, dy]) => [frame.x + x*frame.width, frame.top + dy*frame.unit]);
            // Neue Zeile: Strich unterbrechen statt quer über die Seite ziehen
            const last = lines.at(-1);
            if(last && Math.abs(last.top - frame.top) < frame.unit) last.points.push(...mapped);
            else lines.push({unit:frame.unit, top:frame.top, points:mapped});
        }
        return lines;
    }

    /** Hängt einen gezeichneten Strich an Takt und Notenzeile */
    #anchor(tool, points){
        const middle = points[Math.floor(points.length/2)];
        const home = this.#nearest(middle[0], middle[1]);
        const round = (value) => Math.round(value*1000)/1000;
        const stroke = {id:crypto.randomUUID(), tool, color:this.color, width:this.width, staff:home.staff};

        if(tool == "pen"){
            const x = points[0][0];
            stroke.measure = home.measure;
            stroke.x = round((x - home.x)/home.width);
            stroke.points = points.map(([px, py, pressure]) => [round((px - x)/home.unit), round((py - home.top)/home.unit), round(pressure)]);
            return stroke;
        }

        stroke.parts = [];
        for(const [px, py] of points){
            // Innerhalb der gleichen Zeile bleiben, auch wenn der Strich darüber oder darunter liegt
            const row = this.#frames.filter(frame => frame.staff === home.staff && Math.abs(frame.top - home.top) < home.unit);
            const frame = row.find(({x, width}) => px >= x && px <= x + width) ?? (px < row[0].x ? row[0] : row.at(-1));
            let part = stroke.parts.at(-1);
            if(part?.measure !== frame.measure){
                part = {measure:frame.measure, points:[]};
                stroke.parts.push(part);
            }
            part.points.push([round((px - frame.x)/frame.width), round((py - frame.top)/frame.unit)]);
        }
        return stroke;
    }

    /* ===== Eingabe ===== */

    #down(e){
        if(!this.active || this.tool == "text" || !this.#layer || this.#current || this.#frames.length == 0) return;
        if(e.pointerType == "pen"){
            this.#penDown = true;
            if(!this.#penSeen){
                this.#penSeen = true;
                this.#updateMode();
            }
        }else if(this.#penSeen && e.pointerType == "touch"){
            // Handballen und Finger zeichnen nicht mit
            return;
        }
        if(e.pointerType == "mouse" && e.button !== 0) return;
        e.preventDefault();
        this.#container.setPointerCapture(e.pointerId);

        // Radierer-Ende bzw. Seitentaste vom Stift
        const tool = e.button === 5 || (e.buttons & 32) || (e.pointerType == "pen" && e.button === 2) ? "eraser" : this.tool;
        this.#current = {pointerId:e.pointerId, tool, points:[this.#toSheet(e)], removed:new Set()};
        if(tool == "eraser"){
            this.#erase();
            return;
        }
        const [x, y] = this.#current.points[0];
        const unit = this.#nearest(x, y).unit;
        this.#current.width = this.width*unit;
        this.#current.path = document.createElementNS(SVG, "path");
        this.#current.path.classList.add(`ink-${tool}`);
        this.#style(this.#current.path, tool, this.color, this.#current.width);
        this.#layer.append(this.#current.path);
        this.#preview();
    }

    #move(e){
        if(e.pointerId !== this.#current?.pointerId) return;
        e.preventDefault();
        const events = e.getCoalescedEvents?.() ?? [];
        const points = (events.length ? events : [e]).map(event => this.#toSheet(event));
        this.#current.points.push(...points);
        if(this.#current.tool == "eraser") this.#erase();
        else this.#preview();
    }

    #up(e){
        if(e.pointerType == "pen") this.#penDown = false;
        if(e.pointerId !== this.#current?.pointerId) return;
        const {tool, points, removed, width} = this.#current;
        this.#current = null;

        if(tool == "eraser"){
            if(removed.size > 0) this.#change(this.strokes.filter(({id}) => !removed.has(id)));
            return;
        }
        const final = tool == "line" ? straight(points, width) : simplify(points, width*0.15);
        this.#change([...this.strokes, this.#anchor(tool, final)]);
    }

    #cancel(e){
        if(e.pointerType == "pen") this.#penDown = false;
        if(e.pointerId !== this.#current?.pointerId) return;
        this.#current = null;
        this.draw();
    }

    #preview(){
        const {tool, points, path, width} = this.#current;
        path.setAttribute("d", tool == "pen" ? penOutline(points, width) : polyline(tool == "line" ? straight(points, width) : points));
    }

    #erase(){
        const [x, y] = this.#current.points.at(-1);
        for(const [id, {points, radius}] of this.#drawn){
            if(this.#current.removed.has(id)) continue;
            const hit = points.some((point, index) => distanceToSegment(x, y, points[index-1] ?? point, point) < radius);
            if(!hit) continue;
            this.#current.removed.add(id);
            this.#layer.children[[...this.#drawn.keys()].indexOf(id)].style.opacity = 0.15;
        }
    }
}

/* ===== Geometrie ===== */

function polyline(points){
    if(points.length == 1) points = [points[0], [points[0][0] + 1, points[0][1]]];
    return points.map(([x, y], index) => `${index ? "L" : "M"}${x.toFixed(0)} ${y.toFixed(0)}`).join("");
}

/** Unterstreichung: gerade Linie, auf mehrere Punkte verteilt, damit sie an jedem Takt hängt */
function straight(points, width){
    const [x1, y1] = points[0];
    let [x2, y2] = points.at(-1);
    // Fast waagerecht gezogene Linien werden waagerecht
    if(Math.abs(y2 - y1) < Math.abs(x2 - x1)*0.12) y2 = y1;
    const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1)/(width*4)));
    return Array.from({length:steps+1}, (_, index) => [x1 + (x2 - x1)*index/steps, y1 + (y2 - y1)*index/steps]);
}

/** Lässt Punkte weg, die kaum etwas zur Form beitragen (Ramer-Douglas-Peucker) */
function simplify(points, tolerance){
    if(points.length < 3) return points;
    const keep = new Uint8Array(points.length);
    keep[0] = keep[points.length-1] = 1;
    const stack = [[0, points.length-1]];
    while(stack.length){
        const [first, last] = stack.pop();
        let index = 0;
        let distance = 0;
        for(let i = first+1; i < last; i++){
            const current = distanceToSegment(points[i][0], points[i][1], points[first], points[last]);
            if(current > distance){
                distance = current;
                index = i;
            }
        }
        if(distance > tolerance){
            keep[index] = 1;
            stack.push([first, index], [index, last]);
        }
    }
    return points.filter((_, index) => keep[index]);
}

function distanceToSegment(x, y, [x1, y1], [x2, y2]){
    const [dx, dy] = [x2 - x1, y2 - y1];
    const length = dx*dx + dy*dy;
    const t = length ? Math.min(1, Math.max(0, ((x - x1)*dx + (y - y1)*dy)/length)) : 0;
    return Math.hypot(x - x1 - t*dx, y - y1 - t*dy);
}

/** Umriss vom Stiftstrich, je nach Druck dicker oder dünner */
function penOutline(points, width){
    const radius = ([, , pressure]) => width*(0.35 + pressure*1.3)/2;
    const dot = ([x, y], r) => `M${(x - r).toFixed(0)} ${y.toFixed(0)}a${r.toFixed(1)} ${r.toFixed(1)} 0 1 1 ${(2*r).toFixed(1)} 0a${r.toFixed(1)} ${r.toFixed(1)} 0 1 1 ${(-2*r).toFixed(1)} 0Z`;
    // Kreise an den Punkten, dazwischen passende Vierecke: bleibt auch bei engen Kurven sauber.
    // Alle Teile laufen im Uhrzeigersinn, sonst löschen sich Überlappungen gegenseitig aus.
    let path = dot(points[0], radius(points[0]));
    for(let index = 1; index < points.length; index++){
        const [a, b] = [points[index-1], points[index]];
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if(length < 1) continue;
        const [nx, ny] = [-(b[1] - a[1])/length, (b[0] - a[0])/length];
        const [ra, rb] = [radius(a), radius(b)];
        const corner = ([x, y], r) => `${(x + nx*r).toFixed(0)} ${(y + ny*r).toFixed(0)}`;
        path += `M${corner(a, ra)}L${corner(a, -ra)}L${corner(b, -rb)}L${corner(b, rb)}Z` + dot(b, rb);
    }
    return path;
}
