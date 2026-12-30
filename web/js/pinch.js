/**
 * Mit zwei Fingern (oder auf dem Trackpad) größer und kleiner ziehen. Währenddessen wird nur das Bild gestreckt,
 * neu gezeichnet wird beim Loslassen. Die Stelle zwischen den Fingern bleibt dabei, wo sie ist.
 * @param {HTMLElement} box
 * @param {{canStart:()=>boolean, onStart:()=>void, getZoom:()=>number, step:()=>number, setZoom:(zoom:number)=>void}} param1
 */
export function initPinch(box, {canStart, onStart, getZoom, step, setZoom}){
    let pinch = null;
    const start = (x, y, distance) => {
        onStart();
        const {left, top} = box.getBoundingClientRect();
        pinch = {distance, factor:1, x:x - left, y:y - top, elms:[...box.children]};
        for(const elm of pinch.elms){
            // Alle Ebenen um denselben Punkt, auch wenn sie nicht oben links anfangen
            const place = elm.getBoundingClientRect();
            elm.style.transformOrigin = `${x - place.left}px ${y - place.top}px`;
        }
    };
    const show = (factor) => {
        pinch.factor = Math.min(Math.max(factor, 0.25), 6);
        for(const elm of pinch.elms) elm.style.scale = pinch.factor;
    };
    const end = () => {
        if(!pinch) return;
        const {factor, x, y, elms} = pinch;
        pinch = null;
        for(const elm of elms) elm.style.scale = elm.style.transformOrigin = "";
        const old = getZoom();
        const place = {left:box.scrollLeft + x, top:box.scrollTop + y};
        // In denselben Schritten wie − und +. Auch eine kleine Geste ändert mindestens einen, nur ein Zittern nicht
        if(Math.abs(factor - 1) < 0.03) return;
        const size = step();
        const wanted = Math.round(old*factor/size)*size;
        setZoom(factor > 1 ? Math.max(wanted, (Math.floor(old/size) + 1)*size) : Math.min(wanted, (Math.ceil(old/size) - 1)*size));
        const real = getZoom()/old;
        if(real != 1) box.scrollTo(place.left*real - x, place.top*real - y);
    };

    const middle = ([a, b]) => [(a.clientX + b.clientX)/2, (a.clientY + b.clientY)/2, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)];
    box.addEventListener("touchstart", (e) => {
        if(e.touches.length != 2 || !canStart()) return end();
        e.preventDefault();
        if(!pinch) start(...middle(e.touches));
    }, {passive:false});
    box.addEventListener("touchmove", (e) => {
        if(!pinch || e.touches.length != 2) return;
        e.preventDefault();
        show(middle(e.touches)[2]/pinch.distance);
    }, {passive:false});
    for(const name of ["touchend", "touchcancel"]) box.addEventListener(name, end);
    // Safari zoomt sonst zusätzlich die ganze Seite
    box.addEventListener("gesturestart", (e) => e.preventDefault());

    // Trackpad und Strg + Mausrad
    let timer = null;
    box.addEventListener("wheel", (e) => {
        if(!e.ctrlKey || !canStart()) return;
        e.preventDefault();
        if(!pinch) start(e.clientX, e.clientY, 1);
        show(pinch.factor*Math.exp(-Math.max(-60, Math.min(e.deltaY, 60))/200));
        clearTimeout(timer);
        timer = setTimeout(end, 200);
    }, {passive:false});
}
