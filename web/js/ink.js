/**
 * Handschrift auf den Noten.
 *
 * Jeder Strich hängt an Takt und Notenzeile statt an einer festen Stelle auf dem Bildschirm.
 * Maßeinheit ist der Abstand zweier Notenlinien. So wandern die Striche mit, wenn sich
 * Umbruch, Größe oder die sichtbaren Stimmen ändern.
 *
 * @typedef {object} Stroke
 * @property {string} id
 * @property {"pen"|"marker"|"line"} tool line = Unterstreichung aus älteren Fassungen, wird nur noch angezeigt
 * @property {string} color
 * @property {number} width Breite in Linienabständen
 * @property {number} staff Notenzeile in der Originaldatei
 * @property {string} [measure] Nur Stift: Takt, an dem der Strich hängt
 * @property {number} [x] Nur Stift: Ankerpunkt im Takt (0 bis 1)
 * @property {number[][]} [points] Nur Stift: [x, y, Druck] ab dem Ankerpunkt
 * @property {{measure:string, points:number[][]}[]} [parts] Marker und Linie: je Takt [x im Takt, y]
 */

import {pathBox} from "./svg_boxes.js";

const SVG = "http://www.w3.org/2000/svg";
/** Voreingestellte Strichbreite in Linienabständen */
export const DEFAULT_WIDTH = {pen:0.28, marker:3.2, eraser:1};

export class InkLayer{
    #container;
    #systems;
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
    /** @type {"text"|"pen"|"marker"|"eraser"} */
    tool = "text";
    color = "currentColor";
    /** Strichbreite in Linienabständen */
    width = DEFAULT_WIDTH.pen;
    /** Durchmesser vom Radierer in Linienabständen */
    eraserSize = DEFAULT_WIDTH.eraser;
    /** @type {"stroke"|"exact"} ganze Striche oder nur das, was unter dem Radierer liegt */
    eraserMode = "stroke";
    #ring = null;
    active = false;
    /** @type {(clientX:number, clientY:number)=>number[]} Um wie viel die Zeile an dieser Stelle verschoben ist, in Noteneinheiten */
    shiftAt = () => [0, 0];
    /** @type {Function|null} Wird nach dem Zeichnen aufgerufen, dann liegen alle Striche an ihrem unverschobenen Platz */
    onDraw = null;

    /**
     * @param {HTMLElement} container Element, in das die Noten gerendert werden
     * @param {object} param1
     * @param {()=>{measures:Element[], shift:number}[]} param1.measures Zeilen mit ihren Takten, auch die gerade nicht sichtbaren
     * @param {()=>Object<number, number>} param1.staffMap sichtbare Notenzeile => Zeile im Original
     * @param {(strokes:Stroke[])=>void} param1.onChange Striche wurden geändert
     */
    constructor(container, {measures, staffMap, onChange}){
        this.#container = container;
        this.#systems = measures;
        this.#toInternalStaff = staffMap;
        this.#onChange = onChange;

        container.addEventListener("pointerdown", (e) => this.#down(e));
        container.addEventListener("pointermove", (e) => this.#move(e));
        container.addEventListener("pointerup", (e) => this.#up(e));
        container.addEventListener("pointercancel", (e) => this.#cancel(e));
        container.addEventListener("pointerleave", (e) => {if(!this.#current && e.pointerType != "touch") this.#showRing(null)});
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
        if(active && this.#frames.length == 0) this.#measureFrames();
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
        this.#showRing(null);
        this.#container.toggleAttribute("data-drawing", drawing);
        // Wer einen Stift benutzt, scrollt weiter mit dem Finger
        this.#container.style.touchAction = drawing && !this.#penSeen ? "none" : "";
    }

    /* ===== Lage der Takte ===== */

    #measureFrames(){
        const map = this.#toInternalStaff();
        this.#frames = [];
        for(const {measure, down} of this.#systems().flatMap(({measures, shift}) => measures.map(measure => ({measure, down:shift})))){
            for(const staff of measure.querySelectorAll(":scope > g.staff")){
                const lines = staff.querySelectorAll(":scope > path");
                if(lines.length == 0) continue;
                const first = pathBox(lines[0]);
                const last = pathBox(lines[lines.length-1]);
                this.#frames.push({
                    measure:measure.id,
                    staff:map[staff.getAttribute("data-n")],
                    x:first.x,
                    width:first.width,
                    top:first.y + down,
                    bottom:last.y + down,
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
        // Ein Strich gehört ganz zu der Zeile, auf der er begonnen hat
        const [right, down] = this.#current?.shift ?? this.shiftAt(e.clientX, e.clientY);
        return [x - right, y - down, e.pointerType == "pen" ? e.pressure : 0.5];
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
        this.#showRing(null);
        // Die Lage der Takte wird nur für Handschrift gebraucht
        this.#frames = [];
        if(this.strokes.length > 0 || this.active) this.#measureFrames();
        for(const stroke of this.strokes) this.#drawStroke(stroke);
        this.onDraw?.();
    }

    /** Nur die Striche neu zeichnen, die Noten liegen noch an derselben Stelle */
    #redraw(strokes){
        this.#drawn.clear();
        this.#layer.replaceChildren();
        for(const stroke of strokes) this.#drawStroke(stroke);
        this.onDraw?.();
    }

    #drawStroke(stroke){
        const lines = this.#resolve(stroke);
        if(lines.length == 0) return;
        const unit = lines[0].unit;
        const paths = [];
        // Je Notenzeile ein Pfad, weil sich die Zeilen beim Blättern einzeln verschieben
        for(const {points, measure} of lines){
            const path = document.createElementNS(SVG, "path");
            path.classList.add(`ink-${stroke.tool}`);
            path.dataset.measure = measure;
            this.#style(path, stroke.tool, stroke.color, stroke.width*unit);
            path.setAttribute("d", stroke.tool == "pen" ? penOutline(points, stroke.width*unit) : polyline(points));
            this.#layer.append(path);
            paths.push(path);
        }
        this.#drawn.set(stroke.id, {paths, points:lines.flatMap(({points}) => points), radius:stroke.width*unit/2});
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
            return [{unit:frame.unit, measure:stroke.measure, points:stroke.points.map(([dx, dy, pressure]) => [x + dx*frame.unit, frame.top + dy*frame.unit, pressure])}];
        }
        const lines = [];
        for(const {measure, points} of stroke.parts){
            const frame = this.#frame(measure, stroke.staff);
            if(!frame) continue;
            const mapped = points.map(([x, dy]) => [frame.x + x*frame.width, frame.top + dy*frame.unit]);
            // Neue Zeile: Strich unterbrechen statt quer über die Seite ziehen
            const last = lines.at(-1);
            if(last && Math.abs(last.top - frame.top) < frame.unit) last.points.push(...mapped);
            else lines.push({unit:frame.unit, measure, top:frame.top, points:mapped});
        }
        return lines;
    }

    /** Hängt einen gezeichneten Strich an Takt und Notenzeile */
    #anchor(tool, points){
        const middle = points[Math.floor(points.length/2)];
        const home = this.#nearest(middle[0], middle[1]);
        const stroke = {id:crypto.randomUUID(), tool, color:this.color, width:this.width, staff:home.staff};

        if(tool == "pen"){
            const x = points[0][0];
            stroke.measure = home.measure;
            stroke.x = round((x - home.x)/home.width);
            stroke.points = points.map(([px, py, pressure]) => [round((px - x)/home.unit), round((py - home.top)/home.unit), round(pressure)]);
            return stroke;
        }

        stroke.parts = this.#parts(points, home);
        return stroke;
    }

    /** Verteilt Punkte auf die Takte einer Zeile */
    #parts(points, home){
        const parts = [];
        for(const [px, py] of points){
            // Innerhalb der gleichen Zeile bleiben, auch wenn der Strich darüber oder darunter liegt
            const row = this.#frames.filter(frame => frame.staff === home.staff && Math.abs(frame.top - home.top) < home.unit);
            const frame = row.find(({x, width}) => px >= x && px <= x + width) ?? (px < row[0].x ? row[0] : row.at(-1));
            let part = parts.at(-1);
            if(part?.measure !== frame.measure){
                part = {measure:frame.measure, points:[]};
                parts.push(part);
            }
            part.points.push([round((px - frame.x)/frame.width), round((py - frame.top)/frame.unit)]);
        }
        return parts;
    }

    /**
     * Schneidet aus einem Strich heraus, was unter dem Radierer liegt
     * @param {Stroke} stroke
     * @param {number[]} spot [x, y]
     * @param {number} radius
     * @returns {Stroke[]|null} was übrig bleibt, null = nicht getroffen
     */
    #cut(stroke, [ex, ey], radius){
        const lines = this.#resolve(stroke);
        const rest = [];
        let isHit = false;
        for(const line of lines){
            const half = stroke.width*line.unit/2;
            const near = line.points.some((point, index) => distanceToSegment(ex, ey, line.points[index-1] ?? point, point) < radius + half);
            if(!near){
                rest.push(line);
                continue;
            }
            let piece = [];
            const finish = () => {
                // Krümel, die kürzer als breit sind, bleiben nicht stehen
                const length = piece.reduce((sum, [x, y], index) => index ? sum + Math.hypot(x - piece[index-1][0], y - piece[index-1][1]) : 0, 0);
                if(piece.length > 1 && length > Math.min(half, radius/2)) rest.push({...line, points:simplify(piece, half*0.1)});
                piece = [];
            };
            for(const point of densify(line.points, Math.min(radius/3, line.unit/4))){
                const [x, y, , nx, ny] = point;
                // Quer zum Strich zählt die ganze Breite: der Radierer trifft auch den Rand vom Marker
                const across = Math.min(Math.max((ex - x)*nx + (ey - y)*ny, -half), half);
                if(Math.hypot(ex - x - nx*across, ey - y - ny*across) < radius){
                    isHit = true;
                    finish();
                }else piece.push(point.slice(0, 3));
            }
            finish();
        }
        if(!isHit) return null;
        const {tool, color, width, staff, measure} = stroke;
        return rest.map(({points}) => {
            const copy = {id:crypto.randomUUID(), tool, color, width, staff};
            if(tool == "pen"){
                const home = this.#frame(measure, staff);
                const x = points[0][0];
                return {...copy, measure, x:round((x - home.x)/home.width), points:points.map(([px, py, pressure]) => [round((px - x)/home.unit), round((py - home.top)/home.unit), round(pressure)])};
            }
            const middle = points[Math.floor(points.length/2)];
            return {...copy, parts:this.#parts(points, this.#nearest(middle[0], middle[1], staff))};
        });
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
        const shift = this.shiftAt(e.clientX, e.clientY);
        this.#current = {pointerId:e.pointerId, tool, points:[this.#toSheet(e)], strokes:this.strokes, shift};
        if(tool == "eraser"){
            this.#showRing(e);
            this.#erase(this.#current.points);
            return;
        }
        const [x, y] = this.#current.points[0];
        const unit = this.#nearest(x, y).unit;
        this.#current.width = this.width*unit;
        this.#current.path = document.createElementNS(SVG, "path");
        this.#current.path.classList.add(`ink-${tool}`);
        this.#style(this.#current.path, tool, this.color, this.#current.width);
        this.#current.path.setAttribute("transform", `translate(${shift.join(" ")})`);
        this.#layer.append(this.#current.path);
        this.#preview();
    }

    #move(e){
        if(!this.#current && this.active && this.tool == "eraser" && e.pointerType != "touch") this.#showRing(e);
        if(e.pointerId !== this.#current?.pointerId) return;
        e.preventDefault();
        const events = e.getCoalescedEvents?.() ?? [];
        const points = (events.length ? events : [e]).map(event => this.#toSheet(event));
        const from = this.#current.points.at(-1);
        this.#current.points.push(...points);
        if(this.#current.tool == "eraser"){
            this.#showRing(e);
            this.#erase([from, ...points]);
        }else this.#preview();
    }

    #up(e){
        if(e.pointerType == "pen") this.#penDown = false;
        if(e.pointerId !== this.#current?.pointerId) return;
        const {tool, points, strokes, width} = this.#current;
        this.#current = null;

        if(tool == "eraser"){
            // Mit dem Finger bleibt der Kreis an der letzten Stelle stehen, sonst sieht man seine Größe nie
            if(this.tool != "eraser") this.#showRing(null);
            if(strokes !== this.strokes) this.#change(strokes);
            return;
        }
        this.#change([...this.strokes, this.#anchor(tool, simplify(points, width*0.15))]);
    }

    #cancel(e){
        if(e.pointerType == "pen") this.#penDown = false;
        if(e.pointerId !== this.#current?.pointerId) return;
        this.#current = null;
        this.#showRing(null);
        this.draw();
    }

    #preview(){
        const {tool, points, path, width} = this.#current;
        path.setAttribute("d", tool == "pen" ? penOutline(points, width) : polyline(points));
    }

    /**
     * Kreis an der Stelle, an der radiert wird. Liegt über der Seite statt in den Noten, damit er immer zu sehen ist.
     */
    #showRing(e){
        if(!e || !this.#layer || this.#frames.length == 0){
            this.#ring?.remove();
            this.#ring = null;
            return;
        }
        if(!this.#ring){
            this.#ring = document.createElement("div");
            this.#ring.className = "ink-eraser";
            document.body.append(this.#ring);
        }
        const [x, y] = this.#toSheet(e);
        const size = 2*this.#eraserRadius(x, y)*this.#layer.getScreenCTM().a;
        this.#ring.style.width = this.#ring.style.height = `${size}px`;
        this.#ring.style.left = `${e.clientX}px`;
        this.#ring.style.top = `${e.clientY}px`;
    }

    #eraserRadius(x, y){
        return this.eraserSize*this.#nearest(x, y).unit/2;
    }

    /** @param {number[][]} path Weg vom Radierer seit dem letzten Mal */
    #erase(path){
        const radius = this.#eraserRadius(...path.at(-1));
        // Bei schnellen Bewegungen liegen die Punkte weit auseinander
        for(const spot of densify(path, radius/2)) this.#eraseAt(spot, radius);
    }

    #eraseAt([x, y], radius){
        const hits = [...this.#drawn].filter(([, stroke]) =>
            stroke.points.some((point, index) => distanceToSegment(x, y, stroke.points[index-1] ?? point, point) < radius + stroke.radius)).map(([id]) => id);
        if(hits.length == 0) return;
        const {strokes} = this.#current;
        const next = this.eraserMode == "exact"
            ? strokes.flatMap(stroke => hits.includes(stroke.id) ? this.#cut(stroke, [x, y], radius) ?? stroke : stroke)
            : strokes.filter(({id}) => !hits.includes(id));
        if(next.length == strokes.length && next.every((stroke, index) => stroke === strokes[index])) return;
        this.#current.strokes = next;
        this.#redraw(next);
    }
}

/* ===== Geometrie ===== */

const round = (value) => Math.round(value*1000)/1000;

/** Setzt Zwischenpunkte und hängt an jeden Punkt die Richtung quer zum Strich an: [x, y, Druck, nx, ny] */
function densify(points, step){
    const result = [];
    points.forEach(([x, y, pressure=0.5], index) => {
        const [x2, y2, pressure2=0.5] = points[index+1] ?? [];
        if(x2 === undefined){
            const [, , , nx=0, ny=1] = result.at(-1) ?? [];
            result.push([x, y, pressure, nx, ny]);
            return;
        }
        const length = Math.hypot(x2 - x, y2 - y);
        if(length == 0) return;
        const amount = Math.max(1, Math.ceil(length/step));
        for(let i = 0; i < amount; i++){
            const part = i/amount;
            result.push([x + (x2 - x)*part, y + (y2 - y)*part, pressure + (pressure2 - pressure)*part, -(y2 - y)/length, (x2 - x)/length]);
        }
    });
    return result;
}

function polyline(points){
    if(points.length == 1) points = [points[0], [points[0][0] + 1, points[0][1]]];
    return points.map(([x, y], index) => `${index ? "L" : "M"}${x.toFixed(0)} ${y.toFixed(0)}`).join("");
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
