/** Halbtöne der Stammtöne ab C */
const STEPS = {c:0, d:2, e:4, f:5, g:7, a:9, b:11};
const NAMES = Object.keys(STEPS);
/** Vorzeichen als Striche, Maße in Notenlinien-Abständen */
const SIGNS = {
    "1":"M-.18 -1.2V1.3M.18 -1.3V1.2M-.45 -.3L.45 -.6M-.45 .6L.45 .3",
    "-1":"M-.28 -1.7V.65C.25 .35 .5 -.05 .3 -.35S-.1 -.4 -.28 -.1",
    "0":"M-.25 -1.4V.6L.25 .4M.25 1.4V-.6L-.25 -.4"
};
/** Weiter weg läge die Note schon in der nächsten Zeile, dann zeigt nur noch das Diagramm die Richtung */
const MAX_STEPS = 14;

/** Rest wie auf der Uhr, auch bei negativen Zahlen */
const mod = (value, size) => ((value % size) + size) % size;

/**
 * Zeichnet blass in die Noten, was statt der richtigen Note gerade gespielt wurde
 */
export class WrongNote{
    /** @type {SVGGElement|null} */
    #elm = null;
    #shown = "";
    /** Wird bei jeder Messung gefragt, ändert sich aber selten */
    #named = {key:"", name:""};

    /**
     * @param {string} id Note, die gespielt werden soll
     * @param {number} pitch ihr geschriebener Midi-Wert
     * @param {number} semitones so viele Halbtöne liegt der gespielte Ton daneben
     */
    show(id, pitch, semitones){
        const shown = `${id} ${semitones}`;
        if(this.#shown == shown && this.#elm?.isConnected) return;
        this.clear();
        this.#shown = shown;

        const note = document.querySelector(`.notes [id="${id}"]`);
        const staff = note?.closest(".staff");
        const head = note?.querySelector(".notehead");
        const wanted = NAMES.indexOf(note?.dataset.pname);
        const lines = [...staff?.querySelectorAll(":scope > path") ?? []].map(line => line.getBBox().y).sort((a, b) => a - b);
        if(!head || wanted < 0 || lines.length < 2) return;

        const {step, alter, sign} = this.#spell(note, staff, wanted, pitch, semitones);
        if(Math.abs(step) > MAX_STEPS) return;

        const space = (lines.at(-1) - lines[0])/(lines.length - 1);
        const box = head.getBBox();
        const y = box.y + box.height/2 - step*space/2;
        // In der Nähe würde sie auf der farbigen Markierung untergehen, dann steht sie rechts daneben
        const close = Math.abs(step) < 4;
        const x = box.x + box.width/2 + (close ? box.width*(sign ? 1.9 : 1.3) : 0);

        const elm = document.createElementNS("http://www.w3.org/2000/svg", "g");
        elm.setAttribute("class", "wrong-note");
        const ledger = [];
        for(let line = lines[0] - space; line > y - space*0.25; line -= space) ledger.push(line);
        for(let line = lines.at(-1) + space; line < y + space*0.25; line += space) ledger.push(line);
        elm.innerHTML = `
            ${ledger.map(line => `<path d="M${x - box.width*0.8} ${line}H${x + box.width*0.8}" stroke-width="${space*0.12}" />`).join("")}
            <ellipse cx="${x}" cy="${y}" rx="${box.width*0.5}" ry="${space*0.42}" transform="rotate(-20 ${x} ${y})" />
            ${sign ? `<path class="sign" d="${SIGNS[alter]}" stroke-width="0.16" transform="translate(${x - box.width*1.05} ${y}) scale(${space})" />` : ""}`;
        staff.append(elm);
        this.#elm = elm;
    }

    clear(){
        this.#elm?.remove();
        this.#elm = null;
        this.#shown = "";
    }

    /**
     * Name vom gespielten Ton, so wie er in den Noten steht: "F♯"
     * @param {string} id Note, die gespielt werden soll
     * @param {number} pitch ihr geschriebener Midi-Wert
     * @param {number} semitones so viele Halbtöne liegt der gespielte Ton daneben
     * @returns {string}
     */
    nameOf(id, pitch, semitones){
        const key = `${id} ${semitones}`;
        if(this.#named.key == key) return this.#named.name;
        const note = document.querySelector(`.notes [id="${id}"]`);
        const staff = note?.closest(".staff");
        const wanted = NAMES.indexOf(note?.dataset.pname);
        if(!staff || wanted < 0) return "";
        const {name, alter} = semitones == 0
            ? {name:NAMES[wanted], alter:mod(pitch - STEPS[NAMES[wanted]] + 6, 12) - 6}
            : this.#spell(note, staff, wanted, pitch, semitones);
        const written = name.toUpperCase() + (alter < 0 ? "♭" : "♯").repeat(Math.abs(alter));
        this.#named = {key, name:written};
        return written;
    }

    /**
     * Welche Note auf welcher Linie das ist
     * @returns {{name:string, step:number, alter:number, sign:boolean}} step = Linien und Zwischenräume bis dorthin, alter = -1, 0 oder 1, sign = braucht ein Vorzeichen
     */
    #spell(note, staff, wanted, pitch, semitones){
        const wantedAlter = mod(pitch - STEPS[NAMES[wanted]] + 6, 12) - 6;
        const key = this.#keySignature(note, staff);
        const flats = wantedAlter < 0 || (wantedAlter == 0 && key < 0);

        const played = pitch + semitones;
        let alter = 0;
        let name = Object.values(STEPS).indexOf(mod(played, 12));
        if(name < 0){
            alter = flats ? -1 : 1;
            name = Object.values(STEPS).indexOf(mod(played - alter, 12));
        }
        const octaves = (played - alter - STEPS[NAMES[name]] - (pitch - wantedAlter - STEPS[NAMES[wanted]]))/12;
        const step = octaves*7 + name - wanted;

        // Quintenzirkel: fis, cis, gis … und b, es, as …
        const changed = key > 0 ? "fcgdaeb".slice(0, key) : "beadgcf".slice(0, -key);
        const inKey = changed.includes(NAMES[name]) ? Math.sign(key) : 0;
        return {name:NAMES[name], step, alter, sign:alter != inKey || (step == 0 && alter != wantedAlter)};
    }

    /** Vorzeichen der Tonart, die an dieser Stelle gilt: 2 = zwei Kreuze, -1 = ein b */
    #keySignature(note, staff){
        const signatures = [...document.querySelectorAll(`.notes .staff[data-n="${staff.dataset.n}"] .keySig`)];
        const last = signatures.filter(elm => elm.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1);
        const signs = [...last?.querySelectorAll("use") ?? []].map(use => use.getAttribute("href") ?? use.getAttribute("xlink:href") ?? "");
        const count = (code) => signs.filter(sign => sign.startsWith(`#${code}`)).length;
        return count("E262") - count("E260");
    }
}
