/**
 * Umrisse von gezeichneten Noten, ausgerechnet statt gemessen. Zum Messen müsste der Browser erst alles anordnen,
 * das dauert bei langen Stücken mehrere Sekunden.
 *
 * @typedef {{x:number, y:number, width:number, height:number}} Box
 */
const SVG = "http://www.w3.org/2000/svg";
/** Ungefähre Breite von einem Buchstaben, im Verhältnis zur Schriftgröße */
const LETTER = 0.55;
/** So viele Stellen auf einem Bogen werden ausgerechnet */
const CURVE_STEPS = 6;

const numbers = (text) => (text.match(/-?\d*\.?\d+/g) ?? []).map(Number);

/** @returns {Box|null} */
function around(xs, ys){
    if(xs.length == 0) return null;
    const [x, y] = [Math.min(...xs), Math.min(...ys)];
    return {x, y, width:Math.max(...xs) - x, height:Math.max(...ys) - y};
}

/** @param {(Box|null)[]} boxes */
export function union(boxes){
    // Bei langen Stücken sind es über hunderttausend, das ist zu viel für Math.min(...)
    let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
    for(const box of boxes){
        if(!box) continue;
        left = Math.min(left, box.x);
        top = Math.min(top, box.y);
        right = Math.max(right, box.x + box.width);
        bottom = Math.max(bottom, box.y + box.height);
    }
    return left > right ? null : {x:left, y:top, width:right - left, height:bottom - top};
}

/**
 * Linie, Hals oder Bogen. Verovio benutzt dafür nur M, L und C mit festen Koordinaten.
 * @param {SVGPathElement} path
 */
export function pathBox(path){
    const xs = [];
    const ys = [];
    let last = [0, 0];
    for(const [, command, content] of path.getAttribute("d").matchAll(/([A-Za-z])([^A-Za-z]*)/g)){
        const values = numbers(content);
        if(command == "C") for(let index = 0; index + 5 < values.length; index += 6){
            const [x1, y1, x2, y2, x3, y3] = values.slice(index, index+6);
            for(let step = 1; step <= CURVE_STEPS; step++){
                const s = step/CURVE_STEPS;
                const r = 1 - s;
                const at = (a, b, c, d) => r*r*r*a + 3*r*r*s*b + 3*r*s*s*c + s*s*s*d;
                xs.push(at(last[0], x1, x2, x3));
                ys.push(at(last[1], y1, y2, y3));
            }
            last = [x3, y3];
        }else for(let index = 0; index + 1 < values.length; index += 2){
            last = [values[index], values[index+1]];
            xs.push(last[0]);
            ys.push(last[1]);
        }
    }
    return around(xs, ys);
}

/** Bei Text reicht es ungefähr, die Schrift kennt nur der Browser */
function textBox(text){
    const boxes = [];
    const parts = [...text.querySelectorAll("tspan")].filter(part => !part.querySelector("tspan") && part.textContent.trim());
    let x = null;
    let run = [];
    let anchor = null;
    // Mittig oder rechtsbündig gilt für alles, was zusammen in einer Zeile steht
    const finish = () => {
        const width = run.reduce((sum, box) => sum + box.width, 0);
        const shift = {middle:width/2, end:width}[anchor] ?? 0;
        for(const box of run) boxes.push({...box, x:box.x - shift});
        run = [];
    };
    let place = null;
    let y = 0;
    for(const part of parts){
        const holder = part.closest("[x]") ?? text;
        if(holder !== place){
            finish();
            place = holder;
            x = Number(holder.getAttribute("x")) || 0;
            y = Number((part.closest("[y]") ?? text).getAttribute("y")) || 0;
            anchor = part.closest("[text-anchor]")?.getAttribute("text-anchor");
        }
        const size = parseFloat(part.closest("[font-size]")?.getAttribute("font-size")) || 405;
        const width = part.textContent.trim().length*size*LETTER;
        run.push({x, y:y - size*0.8, width, height:size});
        x += width;
    }
    finish();
    return union(boxes);
}

/**
 * @param {SVGSVGElement} svg Von Verovio gezeichnet
 * @returns {(elm:Element)=>Box[]} Umrisse von allem, was in einem Element gezeichnet ist
 */
export function createBoxes(svg){
    // Jedes Notenzeichen einmal messen, in einem eigenen kleinen Bild
    const probe = document.createElementNS(SVG, "svg");
    probe.style.cssText = "position:absolute; width:0; height:0; visibility:hidden;";
    const signs = [...svg.querySelectorAll("defs > [id]")].map(elm => {
        const copy = document.createElementNS(SVG, "g");
        copy.append(...[...elm.childNodes].map(child => child.cloneNode(true)));
        probe.append(copy);
        return [`#${elm.id}`, copy];
    });
    document.body.append(probe);
    const signBoxes = new Map(signs.map(([id, copy]) => [id, copy.getBBox()]));
    probe.remove();

    const boxOf = {
        use(elm){
            const sign = signBoxes.get(elm.getAttribute("xlink:href") ?? elm.getAttribute("href"));
            if(!sign) return null;
            const [x = 0, y = 0, scale = 1] = numbers(elm.getAttribute("transform") ?? "");
            return {x:x + sign.x*scale, y:y + sign.y*scale, width:sign.width*scale, height:sign.height*scale};
        },
        path:pathBox,
        polygon(elm){
            const values = numbers(elm.getAttribute("points"));
            return around(values.filter((_, index) => index%2 == 0), values.filter((_, index) => index%2 == 1));
        },
        polyline:(elm) => boxOf.polygon(elm),
        rect(elm){
            const [x, y, width, height] = ["x", "y", "width", "height"].map(name => Number(elm.getAttribute(name)));
            return {x, y, width, height};
        },
        ellipse(elm){
            const [x, y, rx, ry] = ["cx", "cy", "rx", "ry"].map(name => Number(elm.getAttribute(name)));
            return {x:x - rx, y:y - ry, width:2*rx, height:2*ry};
        },
        text:textBox
    };
    return (elm) => [...elm.querySelectorAll("use, path, polygon, polyline, rect, ellipse, text")].map(part => boxOf[part.localName](part)).filter(Boolean);
}
