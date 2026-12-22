import {userDialog} from "/wuefl-libs/userDialog/userDialog.js";
import {showBanner} from "/wuefl-libs/banner/banner.js";
import {PaperPages} from "./paper_pages.js";
import {escapeHtml} from "./utils.js";

const SVG = "http://www.w3.org/2000/svg";
const VIEW_KEY = "musictrack-view";
/** So lange bleiben die Leisten nach einem Tipp beim Spielen stehen */
const OPEN_MS = 4000;
const SWIPE_PX = 50;
/** Rand über und unter einer Notenzeile in px */
const MARGIN = 6;
/** Platz über einer Zeile für „Seite 4“, in Noteneinheiten */
const MARK_HEIGHT = 320;
const MAX_LABELS = 10;

/** @returns {"auto"|"pages"|"line"} */
export function getView(){
    const view = localStorage.getItem(VIEW_KEY);
    return ["pages", "line"].includes(view) ? view : "auto";
}

/** @param {"auto"|"pages"|"line"} view */
export function setView(view){
    localStorage.setItem(VIEW_KEY, view);
}

/** Auf dem Handy ist für ganze Seiten zu wenig Platz */
function wantedView(){
    const view = getView();
    return view != "auto" ? view : Math.min(innerWidth, innerHeight) >= 600 ? "pages" : "line";
}

/**
 * Zeigt die Noten bildschirmweise zum Blättern, beim Spielen im Vollbild. Dazu die Leiste mit der Stelle
 * im Stück. Gezählt wird in Takten und Papierseiten, denn ein Bildschirm ist auf jedem Gerät anders groß.
 */
export class PageView{
    #engine;
    #db;
    #notes;
    #elm;
    /** @type {{elm:SVGGElement, from:number, to:number, top:number, bottom:number}[]} Zeilen, Takte als Index */
    #systems = [];
    #indexOf = new Map();
    /** Erster Takt jeder Papierseite */
    #pages = [0];
    #paper = null;
    #current = 0;
    /** Erste und letzte Zeile auf dem Bildschirm */
    #visible = [0, 0];
    #backwards = false;
    #layer = null;
    #openTimer = null;
    #shown = "";
    /** Abschnitt, der gerade ausgewählt wird */
    #draft = null;

    /**
     * @param {import("./music_engine.js").MusicEngine} engine
     * @param {import("./music_db.js").MusicDB} db_helper
     * @param {HTMLElement} notes
     * @param {HTMLElement} elm
     */
    constructor(engine, db_helper, notes, elm){
        this.#engine = engine;
        this.#db = db_helper;
        this.#notes = notes;
        this.#elm = elm;
        elm.innerHTML = `
            <div class="play-count" aria-hidden="true"></div>
            <div class="play-top">
                <button class="button" data-shape="square" data-play="back" aria-label="Zurück"><span class="msr">arrow_back_ios_new</span></button>
                <p><strong></strong><small></small></p>
                <button class="button" data-shape="square" data-play="session" aria-label="Session anzeigen"><span class="msr">qr_code_2</span></button>
            </div>
            <div class="play-more">
                <button class="button" data-play="sound"><span class="msr"></span>Ton</button>
                <button class="button" data-play="restart"><span class="msr">replay</span>Von vorn</button>
                <button class="button" data-play="next"><span class="msr">skip_next</span>Nächstes Stück</button>
            </div>
            <div class="play-bar">
                <button class="button play-where" data-play="overview" title="Alle Seiten zeigen"><strong></strong><small></small></button>
                <div class="play-strip"></div>
                <div class="play-turn">
                    <button class="button" data-shape="square" data-play="previous" aria-label="Zurückblättern"><span class="msr">chevron_left</span></button>
                    <button class="button" data-shape="square" data-play="forward" aria-label="Weiterblättern"><span class="msr">chevron_right</span></button>
                </div>
                <div class="play-buttons">
                    <button class="button" data-play="pause" aria-label="Pause"><span class="msr">pause</span></button>
                    <button class="button" data-play="resume" aria-label="Weiterspielen"><span class="msr">play_arrow</span></button>
                    <button class="button" data-play="stop" aria-label="Stopp"><span class="msr">stop</span></button>
                </div>
            </div>
            <form class="play-section" hidden>
                <label>Von Takt <input type="text" name="from" inputmode="numeric" autocomplete="off"></label>
                <label>bis <input type="text" name="to" inputmode="numeric" autocomplete="off"></label>
                <button class="button" type="submit"><span class="msr">exercise</span><span class="section-apply"></span></button>
                <button class="button" type="button" data-play="whole">Ganzes Stück</button>
                <button class="button" type="button" data-play="cancel">Abbrechen</button>
                <small>Ersten und letzten Takt antippen oder die Punkte ziehen</small>
            </form>`;

        this.#applyView();
        engine.addEventListener("render", () => this.#onRender());
        engine.addEventListener("position", ({detail}) => this.#follow(detail));
        engine.addEventListener("sheet", ({detail}) => this.#onSheet(detail));
        engine.addEventListener("state", () => this.#onState());
        engine.addEventListener("section", ({detail}) => {if(detail) this.goTo(detail.from)});
        engine.addEventListener("count", ({detail}) => this.#showCount(detail));
        engine.addEventListener("view", () => this.#applyView());

        elm.addEventListener("click", (e) => this.#click(e));
        elm.querySelector("form").addEventListener("submit", (e) => {
            e.preventDefault();
            this.#applySection(this.#draft);
        });
        elm.querySelector("form").addEventListener("change", () => this.#readInputs());
        this.#initNotes();
        new ResizeObserver(() => this.#layout()).observe(notes);
        window.addEventListener("resize", () => {if(!this.#isPlaying) this.#applyView()});
    }

    get #isPlaying(){
        return ["running", "waiting", "paused"].includes(this.#engine.options.state);
    }

    get #isPaged(){
        return this.#engine.options.view == "pages";
    }

    #applyView(){
        const view = wantedView();
        const changed = this.#engine.options.view != view;
        this.#engine.options.view = view;
        document.body.dataset.view = view;
        if(changed && this.#systems.length > 0){
            this.#notes.scrollTop = 0;
            this.#engine.refresh();
        }
    }

    /* ===== Neues Stück, neu gezeichnete Noten ===== */

    async #onSheet({paperPages}){
        const sheetId = this.#engine.sheetData.sheetId;
        this.#current = 0;
        this.#paper = null;
        this.#pages = paperPages ?? [0];
        this.#markPages();
        this.#layout();
        if(paperPages) return;
        // Das Aufteilen dauert kurz und soll weder das Öffnen noch den Einsatz verzögern
        await new Promise(resolve => setTimeout(resolve, 500));
        while(this.#isPlaying) await new Promise(resolve => setTimeout(resolve, 1000));
        if(sheetId !== this.#engine.sheetData.sheetId) return;
        try{
            const paper = await this.#openPaper();
            const starts = await paper.starts();
            await this.#db.updateSheet(sheetId, sheet => {sheet.paperPages = starts});
            if(sheetId !== this.#engine.sheetData.sheetId) return;
            this.#pages = starts;
            this.#markPages();
            this.#showBar();
        }catch(error){
            console.warn("Seiten nicht ermittelt:", error);
        }
    }

    async #openPaper(){
        this.#paper ??= new PaperPages((await this.#db.getSheetBuffer(this.#engine.sheetData.sheetId)).sheetBuffer);
        return this.#paper;
    }

    #onRender(){
        this.#indexOf = new Map(this.#engine.measures.map(({id}, index) => [id, index]));
        this.#systems = [...this.#notes.querySelectorAll("g.system")].map(elm => {
            const measures = [...elm.querySelectorAll("g.measure")];
            const {y, height} = elm.getBBox();
            measures.forEach((measure, index) => this.#addBackground(measure, index == 0));
            return {elm, from:this.#indexOf.get(measures[0]?.id) ?? 0, to:this.#indexOf.get(measures.at(-1)?.id) ?? 0, top:y-MARK_HEIGHT/2, bottom:y+height};
        });
        // Nach dem Drehen beim Spielen bleibt der aktuelle Takt markiert
        if(this.#isPlaying) this.#notes.querySelector(`g.measure[id="${this.#engine.measures[this.#current]?.id}"]`)?.classList.add("now");
        this.#layer = document.createElement("div");
        this.#layer.className = "page-layer";
        this.#notes.append(this.#layer);
        this.#shown = "";
        this.#markPages();
        this.#layout();
        this.#showDraft();
    }

    /** Fläche hinter einem Takt, zum Hervorheben und Antippen */
    #addBackground(measure, isFirst){
        const boxes = [...measure.querySelectorAll(":scope > g.staff > path")].map(line => line.getBBox());
        if(boxes.length == 0) return;
        const top = Math.min(...boxes.map(({y}) => y));
        const bottom = Math.max(...boxes.map(({y}) => y));
        const rect = document.createElementNS(SVG, "rect");
        const values = {x:boxes[0].x, y:top-400, width:boxes[0].width, height:bottom-top+800};
        for(const [name, value] of Object.entries(values)) rect.setAttribute(name, value);
        rect.classList.add("bg_measure");
        // Am Zeilenanfang steht schon die Taktnummer
        rect.dataset.mark = values.x + (isFirst ? 1100 : 80);
        measure.prepend(rect);
    }

    /** Kennzeichnet den Beginn jeder Papierseite in den Noten */
    #markPages(){
        this.#notes.querySelectorAll(".page_mark").forEach(mark => mark.remove());
        if(this.#pages.length < 2) return;
        this.#pages.forEach((start, page) => {
            if(page == 0) return;
            const id = this.#engine.measures[start]?.id;
            const rect = id && this.#notes.querySelector(`g.measure[id="${id}"] > .bg_measure`);
            if(!rect) return;
            const text = document.createElementNS(SVG, "text");
            text.classList.add("page_mark");
            text.setAttribute("x", rect.dataset.mark);
            text.setAttribute("y", Number(rect.getAttribute("y")) + 60);
            text.textContent = `Seite ${page+1}`;
            rect.after(text);
        });
    }

    /* ===== Aufteilen auf den Bildschirm ===== */

    /** Pixel je Einheit in den Noten und Abstand der Noten vom oberen Rand */
    #scale(){
        const matrix = this.#notes.querySelector("g.page-margin").getScreenCTM();
        return {unit:matrix.a, origin:matrix.f - this.#notes.getBoundingClientRect().top + this.#notes.scrollTop};
    }

    #layout(){
        if(this.#systems.length == 0) return;
        if(this.#isPaged && this.#notes.clientHeight > 0){
            if(this.#isPlaying) this.#layoutPlaying();
            else this.#layoutReading();
        }
        this.#showBar();
    }

    #systemOf(index){
        const position = this.#systems.findIndex(({to}) => index <= to);
        return position == -1 ? this.#systems.length-1 : position;
    }

    /** Lesen: ganze Zeilen von oben nach unten, angeschnittene Zeilen bleiben verdeckt */
    #layoutReading(){
        const {unit, origin} = this.#scale();
        const height = this.#notes.clientHeight;
        for(const {elm} of this.#systems) elm.removeAttribute("transform");
        const px = (system) => ({top:origin + system.top*unit - MARGIN, bottom:origin + system.bottom*unit + MARGIN});

        const fits = (first, last) => px(this.#systems[last]).bottom - px(this.#systems[first]).top <= height;
        let first = this.#systemOf(this.#current);
        let last = first;
        // Beim Zurückblättern steht die gewünschte Zeile unten
        if(this.#backwards) while(first > 0 && fits(first-1, last)) first--;
        while(last < this.#systems.length-1 && fits(first, last+1)) last++;
        // Am Ende auffüllen statt eine halbleere Ansicht zu zeigen
        while(first > 0 && last == this.#systems.length-1 && fits(first-1, last)) first--;
        this.#visible = [first, last];
        const {top} = px(this.#systems[first]);
        const {bottom} = px(this.#systems[last]);
        // Eine große Partitur kann höher sein als der Bildschirm, dann lässt sie sich schieben
        const tooTall = bottom - top > height;
        this.#notes.toggleAttribute("data-tall", tooTall);
        this.#notes.scrollTop = top;
        this.#notes.style.clipPath = tooTall ? "" : `inset(0 0 ${Math.max(0, height - (bottom - top))}px 0)`;
    }

    /**
     * Spielen: Sobald die untere Hälfte dran ist, stehen oben schon die nächsten Zeilen.
     */
    #layoutPlaying(){
        const height = this.#notes.clientHeight;
        this.#notes.scrollTop = 0;
        this.#notes.style.clipPath = "";
        const {unit, origin} = this.#scale();
        const tallest = Math.max(...this.#systems.map(({top, bottom}) => bottom - top))*unit + 2*MARGIN;
        const amount = Math.min(Math.max(1, Math.floor(height/tallest)), this.#systems.length);
        const slot = height/amount;
        const shrink = Math.min(1, slot/tallest);

        const active = this.#systemOf(this.#current);
        const {section} = this.#engine;
        const begin = section ? this.#systemOf(section.from) : 0;
        const end = section ? this.#systemOf(section.to) : this.#systems.length-1;
        const first = begin + Math.floor(Math.max(0, active - begin)/amount)*amount;
        const half = Math.floor(amount/2);
        const ahead = half > 0 && active - first >= half && first + amount <= end;
        const slots = Array.from({length:amount}, (_, index) => ahead && index < half ? first + amount + index : first + index);

        const key = [slots, height, unit].join();
        if(key === this.#shown) return;
        this.#shown = key;
        const width = this.#notes.clientWidth;
        const place = new Map(slots.map((system, index) => [system, index]));
        const transforms = this.#systems.map(({top, bottom}, index) => {
            if(!place.has(index)) return null;
            const y = place.get(index)*slot + (slot - (bottom - top)*unit*shrink)/2 - origin;
            return `translate(${width*(1 - shrink)/2/unit} ${y/unit - top*shrink}) scale(${shrink})`;
        });
        const apply = (elm, transform) => {
            elm.style.visibility = transform ? "" : "hidden";
            if(transform) elm.setAttribute("transform", transform);
        };
        this.#systems.forEach(({elm}, index) => apply(elm, transforms[index]));
        // Handschrift wandert mit ihrer Zeile mit
        for(const path of this.#notes.querySelectorAll("g.ink path")){
            const {y, height:size} = path.getBBox();
            const distance = this.#systems.map(({top, bottom}) => Math.abs((top + bottom)/2 - y - size/2));
            apply(path, transforms[distance.indexOf(Math.min(...distance))]);
        }
        this.#layer.innerHTML = ahead ? `<div class="page-ahead" style="height:${half*slot}px"><span>Weiter ab Takt ${escapeHtml(this.#engine.measures[this.#systems[first+amount].from]?.n)}</span></div>` : "";
    }

    /* ===== Stelle im Stück ===== */

    #follow(noteId){
        const measure = this.#notes.querySelector(`[id="${noteId}"]`)?.closest("g.measure");
        const index = this.#indexOf.get(measure?.id);
        if(index === undefined) return;
        if(!measure.classList.contains("now")){
            this.#notes.querySelectorAll("g.measure.now").forEach(elm => elm.classList.remove("now"));
            measure.classList.add("now");
        }
        this.#current = index;
        this.#layout();
    }

    /**
     * Blättert zu einem Takt
     * @param {number} index
     * @param {boolean} [backwards] Zurückgeblättert, der Takt steht dann unten
     */
    goTo(index, backwards=false){
        if(this.#isPlaying) return;
        this.#backwards = backwards;
        this.#current = Math.min(Math.max(index, 0), this.#engine.measures.length-1);
        this.#layout();
        if(!this.#isPaged) this.#systems[this.#systemOf(this.#current)]?.elm.scrollIntoView({behavior:"smooth", block:"center"});
        this.#showDraft();
    }

    #turn(direction){
        if(!this.#isPaged || this.#isPlaying) return;
        const target = this.#systems[direction > 0 ? this.#visible[1]+1 : this.#visible[0]-1];
        if(!target) return;
        this.goTo(target.from, direction < 0);
        if(direction < 0) this.#anchorTop();
    }

    /** Nach dem Zurückblättern zählt die oberste Zeile als aktuelle Stelle */
    #anchorTop(){
        this.#backwards = false;
        this.#current = this.#systems[this.#visible[0]].from;
        this.#showBar();
    }

    #pageOf(index){
        return Math.max(0, this.#pages.findLastIndex(start => start <= index));
    }

    #showBar(){
        const {measures} = this.#engine;
        if(measures.length == 0) return;
        const playing = this.#isPlaying;
        const reading = this.#isPaged && !playing;
        const from = reading ? this.#systems[this.#visible[0]].from : this.#current;
        const to = reading ? this.#systems[this.#visible[1]].to : this.#current;
        // Der angesteuerte Takt zählt, auch wenn darüber noch das Ende der vorigen Seite steht
        const page = this.#pageOf(Math.min(Math.max(this.#current, from), to));
        const number = (index) => measures[index]?.n ?? "";
        const where = this.#elm.querySelector(".play-where");
        where.querySelector("strong").textContent = from == to ? `Takt ${number(from)}` : `Takt ${number(from)}–${number(to)}`;
        where.querySelector("small").textContent = `von ${measures.at(-1).n} · Seite ${page+1}/${this.#pages.length}`;
        where.disabled = playing;

        const strip = this.#elm.querySelector(".play-strip");
        const key = this.#pages.join();
        if(strip.dataset.pages !== key){
            strip.dataset.pages = key;
            strip.toggleAttribute("data-many", this.#pages.length > MAX_LABELS);
            strip.innerHTML = this.#pages.map((start, index) => `
                <button data-page="${index}" style="flex-grow:${(this.#pages[index+1] ?? measures.length) - start}" aria-label="Seite ${index+1}, ab Takt ${escapeHtml(number(start))}"><i></i><b>${index+1}</b><small>ab Takt ${escapeHtml(number(start))}</small></button>`).join("");
        }
        [...strip.children].forEach((button, index) => {
            const start = this.#pages[index];
            const amount = (this.#pages[index+1] ?? measures.length) - start;
            const done = Math.min(Math.max((to + 1 - start)/amount, 0), 1);
            button.style.setProperty("--done", `${done*100}%`);
            button.toggleAttribute("data-current", index == page);
            button.disabled = playing;
        });
        this.#elm.querySelector(`[data-play="previous"]`).disabled = this.#visible[0] == 0;
        this.#elm.querySelector(`[data-play="forward"]`).disabled = this.#visible[1] >= this.#systems.length-1;
    }

    /** Alle Papierseiten nebeneinander */
    async #showOverview(){
        const {measures} = this.#engine;
        const images = [];
        let closed = false;
        let target = null;
        await userDialog({
            title:"Alle Seiten",
            content:`<div class="paper-pages">${this.#pages.map((start, index) => `
                <button type="button" class="button" data-start="${start}" ${index == this.#pageOf(this.#current) ? "data-current" : ""}>
                    <img alt=""><span><strong>Seite ${index+1}</strong> Takt ${escapeHtml(measures[start]?.n)}–${escapeHtml(measures[(this.#pages[index+1] ?? measures.length)-1]?.n)}</span>
                </button>`).join("")}</div>`,
            confirmText:"Schließen",
            onlyConfirm:true,
            onInsert:async (id) => {
                const dialog = document.getElementById(id);
                dialog.addEventListener("click", (e) => {
                    const button = e.target.closest("[data-start]");
                    if(!button) return;
                    target = Number(button.dataset.start);
                    dialog.querySelector(".dialog_submit").click();
                });
                try{
                    const paper = await this.#openPaper();
                    for(const [index, image] of [...dialog.querySelectorAll("img")].entries()){
                        if(closed) return;
                        images.push(await paper.image(index));
                        image.src = images.at(-1);
                        // Zwischendurch anzeigen, bei langen Stücken dauert es etwas
                        await new Promise(resolve => setTimeout(resolve));
                    }
                }catch(error){
                    console.warn("Seitenbilder:", error);
                }
            }
        });
        closed = true;
        images.forEach(image => URL.revokeObjectURL(image));
        if(target !== null) this.goTo(target);
    }

    /* ===== Abschnitt direkt in den Noten wählen ===== */

    askSection(){
        if(this.#engine.options.state != "idle") return;
        this.#draft = {...(this.#engine.section ?? {from:0, to:this.#engine.measures.length-1}), open:false};
        this.#elm.querySelector(".section-apply").textContent = window.musicTrackSession ? "Für alle üben" : "Üben";
        this.#elm.querySelector("form").hidden = false;
        document.body.toggleAttribute("data-choosing", true);
        this.#showDraft();
    }

    #endSection(){
        if(!this.#draft) return;
        this.#draft = null;
        this.#elm.querySelector("form").hidden = true;
        document.body.toggleAttribute("data-choosing", false);
        this.#showDraft();
    }

    #applySection(section){
        this.#endSection();
        this.#engine.setSection(section && {from:section.from, to:section.to});
    }

    /** Erster Tipp setzt den Anfang, der zweite das Ende */
    #pick(index){
        const draft = this.#draft;
        if(draft.open){
            [draft.from, draft.to] = [draft.from, index].sort((a, b) => a - b);
            draft.open = false;
        }else{
            draft.from = draft.to = index;
            draft.open = true;
        }
        this.#showDraft();
    }

    #readInputs(){
        const {measures} = this.#engine;
        const read = (name, old) => {
            const text = this.#elm.querySelector(`[name="${name}"]`).value.trim();
            const index = measures.findIndex(({n}) => n === text);
            if(index == -1) showBanner(`Takt ${escapeHtml(text) || "?"} gibt es nicht.`, "warning", 3000);
            return index == -1 ? old : index;
        };
        const {from, to} = this.#draft;
        const values = [read("from", from), read("to", to)].sort((a, b) => a - b);
        this.#draft = {from:values[0], to:values[1], open:false};
        if(values[0] !== from) this.goTo(values[0]);
        else if(values[1] !== to) this.goTo(values[1]);
        else this.#showDraft();
    }

    #showDraft(){
        const range = this.#draft;
        this.#layer?.querySelectorAll(".section-handle").forEach(handle => handle.remove());
        this.#notes.querySelectorAll("g.measure").forEach(measure => {
            const index = this.#indexOf.get(measure.id);
            const inside = Boolean(range) && index >= range.from && index <= range.to;
            measure.classList.toggle("chosen", inside);
            const {section} = this.#engine;
            measure.classList.toggle("outside", range ? !inside : Boolean(section) && (index < section.from || index > section.to));
        });
        if(!range) return;
        for(const name of ["from", "to"]){
            this.#elm.querySelector(`[name="${name}"]`).value = this.#engine.measures[range[name]]?.n;
            this.#addHandle(name);
        }
    }

    #addHandle(name){
        const id = this.#engine.measures[this.#draft[name]]?.id;
        const rect = this.#notes.querySelector(`g.measure[id="${id}"] > .bg_measure`)?.getBoundingClientRect();
        if(!rect) return;
        const box = this.#notes.getBoundingClientRect();
        const handle = document.createElement("div");
        handle.className = "section-handle";
        handle.style.left = `${(name == "from" ? rect.left : rect.right) - box.left + this.#notes.scrollLeft}px`;
        handle.style.top = `${rect.top + rect.height/2 - box.top + this.#notes.scrollTop}px`;
        handle.addEventListener("pointerdown", (e) => {
            e.preventDefault();
            e.stopPropagation();
            const move = ({clientX, clientY}) => {
                const measure = document.elementsFromPoint(clientX, clientY).map(elm => elm.closest("g.measure")).find(Boolean);
                const index = this.#indexOf.get(measure?.id);
                if(index === undefined) return;
                const other = name == "from" ? "to" : "from";
                const {[name]:own, [other]:fixed} = this.#draft;
                const next = name == "from" ? Math.min(index, fixed) : Math.max(index, fixed);
                if(next === own) return;
                this.#draft[name] = next;
                this.#draft.open = false;
                this.#showDraft();
            };
            // Der Punkt wird beim Ziehen neu gesetzt, deshalb hängt das Ziehen am Fenster
            const end = () => {
                window.removeEventListener("pointermove", move);
                window.removeEventListener("pointerup", end);
                window.removeEventListener("pointercancel", end);
            };
            window.addEventListener("pointermove", move);
            window.addEventListener("pointerup", end);
            window.addEventListener("pointercancel", end);
        });
        this.#layer.append(handle);
    }

    /* ===== Bedienen ===== */

    #onState(){
        const {state} = this.#engine.options;
        const wasRunning = ["running", "waiting"].includes(this.#elm.dataset.state);
        this.#elm.dataset.state = state;
        // Beim Üben mit Warten wechselt das ständig hin und her
        if(wasRunning && ["running", "waiting"].includes(state)) return;
        if(state != "idle") this.#endSection();
        if(!this.#isPlaying){
            this.#notes.querySelectorAll("g.measure.now").forEach(elm => elm.classList.remove("now"));
        }
        if(state != "running") this.#showCount(null);
        document.body.toggleAttribute("data-playing", this.#isPlaying);
        if(this.#isPlaying) document.body.removeAttribute("data-focus");
        // Bei Pause bleiben die Leisten stehen
        this.#open(state == "paused", false);
        this.#showBar();
    }

    /** @param {number|null} number Schlag beim Vorzählen, null = es geht los */
    #showCount(number){
        const count = this.#elm.querySelector(".play-count");
        count.textContent = number ?? "";
        // Bei jedem Schlag neu aufblitzen
        count.getAnimations().forEach(animation => animation.cancel());
        if(number) count.animate([{scale:1.15, opacity:0.8}, {scale:1, opacity:0.4}], {duration:250, easing:"ease-out"});
    }

    #open(open, close=true){
        clearTimeout(this.#openTimer);
        this.#elm.toggleAttribute("data-open", open);
        if(!open) return;
        if(close) this.#openTimer = setTimeout(() => this.#open(false), OPEN_MS);
        const session = window.musicTrackSession?.info();
        const next = document.querySelector(`#concertBar:not([hidden]) [data-step="1"]`);
        this.#elm.querySelector(".play-top strong").textContent = document.querySelector(".sheet_title").textContent;
        this.#elm.querySelector(".play-top small").textContent = session ? `${session.title} · ${session.count} dabei` : document.querySelector(".sheet_composer").textContent;
        this.#elm.querySelector(`[data-play="session"]`).hidden = !session;
        this.#elm.querySelector(`[data-play="next"]`).hidden = !next || next.disabled;
        this.#elm.querySelector(`[data-play="sound"] .msr`).textContent = this.#engine.options.sound ? "volume_up" : "volume_off";
    }

    async #click(e){
        const page = e.target.closest("[data-page]")?.dataset.page;
        if(page) return this.goTo(this.#pages[page]);
        const press = (selector) => document.querySelector(selector).click();
        switch(e.target.closest("[data-play]")?.dataset.play){
            case "back": return press("header a button");
            case "session": return window.musicTrackSession?.show();
            case "sound":
                press(".playVolume");
                return this.#open(true, this.#engine.options.state != "paused");
            case "next": return press(`#concertBar [data-step="1"]`);
            case "restart":
                // In einer Session fangen alle neu an, das regelt der gemeinsame Start
                if(!window.musicTrackSession) await this.#engine.stop({review:false});
                return press(".playstart");
            case "pause": return press(".playpause");
            case "resume": return press(".playstart");
            case "stop": return press(".playstop");
            case "previous": return this.#turn(-1);
            case "forward": return this.#turn(1);
            case "overview": return await this.#showOverview();
            case "whole": return this.#applySection(null);
            case "cancel": return this.#endSection();
        }
    }

    #initNotes(){
        // Vor der Engine: In der Abschnittswahl soll kein Ton erklingen
        this.#notes.addEventListener("click", (e) => {
            const {state} = this.#engine.options;
            if(this.#draft){
                e.stopImmediatePropagation();
                const index = this.#indexOf.get(e.target.closest("g.measure")?.id);
                if(index !== undefined) this.#pick(index);
            }else if(state == "running" || state == "waiting") this.#open(!this.#elm.hasAttribute("data-open"));
            else if(state == "idle" && this.#isPaged && !e.target.closest(".note")) document.body.toggleAttribute("data-focus");
        }, {capture:true});

        let start = null;
        this.#notes.addEventListener("pointerdown", (e) => {
            // Mit dem Finger wird gerade gezeichnet
            const drawing = this.#notes.hasAttribute("data-drawing") && this.#notes.style.touchAction == "none";
            start = e.pointerType == "touch" && e.isPrimary && !drawing ? {x:e.clientX, y:e.clientY} : null;
        });
        this.#notes.addEventListener("pointerup", (e) => {
            if(!start || e.pointerType != "touch") return;
            const [dx, dy] = [e.clientX - start.x, e.clientY - start.y];
            start = null;
            if(Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(dy)) this.#turn(dx < 0 ? 1 : -1);
        });
        let wheelAt = 0;
        this.#notes.addEventListener("wheel", (e) => {
            if(!this.#isPaged || this.#isPlaying || e.ctrlKey || this.#notes.hasAttribute("data-tall")) return;
            e.preventDefault();
            if(Math.abs(e.deltaY) < 10 || e.timeStamp - wheelAt < 350) return;
            wheelAt = e.timeStamp;
            this.#turn(Math.sign(e.deltaY));
        }, {passive:false});
        // Auch Fußpedale zum Blättern melden sich als Tastatur
        document.addEventListener("keydown", (e) => {
            if(e.target.closest?.("input, select, textarea, dialog, #inkTools, #playstack") || document.querySelector("dialog[open]")) return;
            const direction = {ArrowRight:1, ArrowDown:1, PageDown:1, ArrowLeft:-1, ArrowUp:-1, PageUp:-1}[e.key];
            if(!direction || !this.#isPaged || this.#isPlaying) return;
            e.preventDefault();
            this.#turn(direction);
        });
    }
}
