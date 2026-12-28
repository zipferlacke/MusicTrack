import {showBanner} from "../libs/wuefl-libs/banner/banner.js";
import {userDialog} from "./dialog.js";
import {t} from "./i18n.js";
import {PaperPages} from "./paper_pages.js";
import {measureLabel, sectionLabel} from "./section.js";
import {escapeHtml} from "./utils.js";

const SVG = "http://www.w3.org/2000/svg";
const VIEW_KEY = "musictrack-view";
const SCROLL_KEY = "musictrack-scroll";
/** In diesem Abstand steht eine Taktnummer in den Noten */
const NUMBER_EVERY = 5;
/** Zwei Tipps in dieser Zeit und Nähe zählen als Doppeltipp */
const DOUBLE_MS = 350;
const DOUBLE_PX = 30;
/** So lange bleiben die Leisten beim Spielen stehen */
const OPEN_MS = 4000;
const SWIPE_PX = 50;
/** Rand über und unter einer Notenzeile in px */
const MARGIN = 6;
/** Beim Schreiben bleibt über der obersten Zeile Platz für Notizen */
const WRITE_MARGIN = 24;
/** Luft über einer Zeile, in Noteneinheiten */
const SYSTEM_GAP = 160;
/** Abstand der Taktnummern und Seitenzahlen zu allem, was sonst in den Noten steht */
const MARK_GAP = 50;
/** Ab hier fallen die Linien für die Bildschirme weg, dann auch die meisten Seitenzahlen */
const MANY_PAGES = 12;
const CROWDED_PAGES = 30;

/** @returns {"auto"|"pages"|"line"} */
export function getView(){
    const view = localStorage.getItem(VIEW_KEY);
    return ["pages", "line"].includes(view) ? view : "auto";
}

/** @returns {boolean} Seiten untereinander scrollen statt seitlich blättern */
const getScroll = () => localStorage.getItem(SCROLL_KEY) === "1";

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
    #player;
    #notes;
    #elm;
    /** @type {{elm:SVGGElement, from:number, to:number, top:number, bottom:number}[]} Zeilen, Takte als Index */
    #systems = [];
    #indexOf = new Map();
    /** Erster Takt jeder Papierseite */
    #pages = [0];
    #paper = null;
    #current = 0;
    /** Zuletzt angesteuerter Takt beim Durchscrollen */
    #target = 0;
    /** Erste und letzte Zeile auf dem Bildschirm */
    #visible = [0, 0];
    /** Bildschirm, der gerade zur Seite geschoben wird */
    #slide = null;
    #layer = null;
    #openTimer = null;
    /** Erster Takt von jedem Bildschirm */
    #screens = [];
    /** Abschnitt, der gerade ausgewählt wird */
    #draft = null;

    /**
     * @param {import("./music_engine.js").MusicEngine} engine
     * @param {import("./music_db.js").MusicDB} db_helper
     * @param {()=>{start:Function, pause:Function, stop:Function, seek:(measure:number)=>void}} player Wer gerade steuert: Engine oder Session
     * @param {HTMLElement} notes
     * @param {HTMLElement} elm
     */
    constructor(engine, db_helper, player, notes, elm){
        this.#engine = engine;
        this.#player = player;
        this.#db = db_helper;
        this.#notes = notes;
        this.#elm = elm;
        elm.dataset.state = engine.options.state;
        elm.innerHTML = `
            <div class="play-count" aria-hidden="true"></div>
            <div class="play-top">
                <button class="button" data-shape="square" data-play="back" aria-label="${t("common.back")}"><span class="msr">arrow_back_ios_new</span></button>
                <p><strong></strong><small></small></p>
                <button class="button" data-shape="square" data-play="session" aria-label="${t("play.session")}"><span class="msr">qr_code_2</span></button>
            </div>
            <div class="play-more">
                <button class="button" data-play="next"><span class="msr">skip_next</span>${t("concert.next")}</button>
            </div>
            <div class="play-bar">
                <button class="button play-where" data-play="overview" title="${t("play.show_all_pages")}"><strong></strong><small></small></button>
                <div class="play-strip">
                    <div class="strip-pages"></div>
                    <div class="strip-view" hidden></div>
                    <div class="strip-handle" data-mark="from" role="slider" tabindex="0" aria-label="${t("play.start_mark")}"></div>
                    <div class="strip-handle" data-mark="to" role="slider" tabindex="0" aria-label="${t("play.end_mark")}"></div>
                    <div class="strip-cursor" data-mark="cursor" role="slider" tabindex="0" aria-label="${t("play.cursor")}"></div>
                </div>
                <div class="play-turn">
                    <button class="button" data-shape="square" data-play="previous" aria-label="${t("play.page_back")}"><span class="msr">chevron_left</span></button>
                    <button class="button" data-shape="square" data-play="forward" aria-label="${t("play.page_forward")}"><span class="msr">chevron_right</span></button>
                </div>
                <div class="play-set">
                    <button class="button" data-play="section" aria-expanded="false" title="${t("play.change_section")}"><span class="section_label"></span><span class="msr">expand_more</span></button>
                    <button class="button" data-play="start" aria-label="${t("play.play")}"><span class="msr">play_arrow</span></button>
                </div>
                <div class="play-buttons">
                    <button class="button" data-play="mixer" aria-label="${t("mixer.title")}"><span class="msr">instant_mix</span></button>
                    <button class="button" data-play="pause" aria-label="${t("play.pause")}"><span class="msr">pause</span></button>
                    <button class="button" data-play="resume" aria-label="${t("play.resume")}"><span class="msr">play_arrow</span></button>
                    <button class="button" data-play="stop" aria-label="${t("play.stop")}"><span class="msr">stop</span></button>
                </div>
            </div>
            <form class="play-section" hidden>
                <label>${t("play.from")} <input type="text" name="from" inputmode="numeric" autocomplete="off"></label>
                <label>${t("play.to")} <input type="text" name="to" inputmode="numeric" autocomplete="off"></label>
                <button class="button" type="button" data-play="whole">${t("play.everything")}</button>
                <small>${t("play.tap_hint")}</small>
            </form>`;

        this.#applyView();
        engine.addEventListener("render", () => this.#onRender());
        engine.addEventListener("position", ({detail}) => this.#follow(detail));
        engine.addEventListener("sheet", ({detail}) => this.#onSheet(detail));
        engine.addEventListener("state", () => this.#onState());
        engine.addEventListener("section", ({detail}) => this.#onSection(detail));
        engine.addEventListener("cursor", ({detail}) => this.#onCursor(detail));
        // Beim Auftritt bleibt die Ansicht zwischen den Stücken groß
        engine.addEventListener("finished", () => {
            if(engine.inConcert && engine.mode == "listen" && this.#isPaged) document.body.toggleAttribute("data-focus", true);
        });
        engine.addEventListener("count", ({detail}) => this.#showCount(detail));
        engine.addEventListener("view", () => this.#applyView());

        elm.addEventListener("click", (e) => this.#click(e));
        elm.querySelector("form").addEventListener("submit", (e) => e.preventDefault());
        // Bei zwei Feldern ohne Absenden-Knopf schickt der Browser das Formular nicht von selbst ab
        elm.querySelector("form").addEventListener("keydown", (e) => {
            if(e.key != "Enter" || !e.target.matches("input")) return;
            e.preventDefault();
            this.#readInputs();
            this.#endSection();
        });
        elm.querySelector("form").addEventListener("change", () => this.#readInputs());
        const controls = document.querySelector(".controll");
        const scroll = controls.querySelector("#sheet_scroll");
        scroll.setAttribute("aria-pressed", getScroll());
        scroll.addEventListener("click", () => {
            const isOn = !getScroll();
            localStorage.setItem(SCROLL_KEY, isOn ? "1" : "0");
            scroll.setAttribute("aria-pressed", isOn);
            this.#layout();
            if(isOn && this.#isScrolling){
                this.#scrollTo(this.#systemOf(this.#current), "instant");
                this.#layout();
            }
            this.#showDraft();
        });
        controls.querySelector("#sheet_restart").addEventListener("click", () => this.#restart());
        // Solange jemand die Leiste benutzt, bleibt sie beim Spielen stehen
        controls.addEventListener("click", () => {if(this.#isPlaying) this.#open(true, this.#engine.options.state != "paused")});
        this.#initDoubleTap();
        this.#initNotes();
        this.#initStrip();
        const resize = new ResizeObserver(() => this.#layout());
        resize.observe(notes);
        resize.observe(elm.querySelector(".play-strip"));
        window.addEventListener("resize", () => {if(!this.#isPlaying) this.#applyView()});
    }

    get #isPlaying(){
        return ["running", "waiting", "paused"].includes(this.#engine.options.state);
    }

    /** Alle Zeilen untereinander zum Durchscrollen: nach dem Spielen immer, sonst auf Wunsch */
    get #isScrolling(){
        return this.#isPaged && !this.#isPlaying && (this.#engine.options.state == "review" || getScroll());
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
            this.#layout();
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
            return {elm, from:this.#indexOf.get(measures[0]?.id) ?? 0, to:this.#indexOf.get(measures.at(-1)?.id) ?? 0, top:y-SYSTEM_GAP, plainTop:y-SYSTEM_GAP, bottom:y+height, boxes:null};
        });
        // Nach dem Drehen beim Spielen bleibt der aktuelle Takt markiert
        if(this.#isPlaying) this.#notes.querySelector(`g.measure[id="${this.#engine.measures[this.#current]?.id}"]`)?.classList.add("now");
        this.#layer = document.createElement("div");
        this.#layer.className = "page-layer";
        this.#notes.append(this.#layer);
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

    /** Jeder fünfte Takt bekommt seine Nummer, dazu steht am Beginn jeder Papierseite „Seite 2“ */
    #markPages(){
        this.#notes.querySelectorAll(".measure_mark").forEach(mark => mark.remove());
        for(const system of this.#systems){
            system.top = system.plainTop;
            for(let index = system.from; index <= system.to; index++){
                const {id, n} = this.#engine.measures[index] ?? {};
                const page = this.#pages.indexOf(index);
                const texts = [];
                // Am Zeilenanfang steht die Nummer ohnehin
                if(index > system.from && Number(n) % NUMBER_EVERY == 0) texts.push(["measure_number", n]);
                if(page > 0) texts.push(["page_mark", t("play.page", {n:page+1})]);
                const rect = texts.length > 0 && system.elm.querySelector(`g.measure[id="${id}"] > .bg_measure`);
                if(rect) this.#addMark(system, rect, texts);
            }
        }
    }

    /**
     * Schreibt über einen Takt. Stehen dort schon Tonnamen, Text oder hohe Noten, rückt es darüber.
     * @param {object} system
     * @param {SVGRectElement} rect Fläche des Takts
     * @param {[string, string][]} texts Klasse und Text, stehen nebeneinander
     */
    #addMark(system, rect, texts){
        const mark = document.createElementNS(SVG, "g");
        mark.classList.add("measure_mark");
        rect.after(mark);
        let x = Number(rect.dataset.mark);
        for(const [name, content] of texts){
            const text = document.createElementNS(SVG, "text");
            text.classList.add(name);
            text.setAttribute("x", x);
            text.setAttribute("y", Number(rect.getAttribute("y")) + 60);
            text.textContent = content;
            mark.append(text);
            const box = text.getBBox();
            x = box.x + box.width + 150;
        }

        const {x:left, y, width, height} = mark.getBBox();
        system.boxes ??= this.#boxes(system.elm);
        const inWay = system.boxes.filter(box => box.x < left + width + MARK_GAP && box.x + box.width > left - MARK_GAP);
        let top = y;
        for(let hit; hit = inWay.find(box => box.y < top + height + MARK_GAP && box.y + box.height > top - MARK_GAP);) top = hit.y - height - MARK_GAP - 1;
        if(top != y) mark.setAttribute("transform", `translate(0 ${top - y})`);
        system.top = Math.min(system.top, top - MARK_GAP);
    }

    /** Umrisse von allem, was in einer Zeile gezeichnet ist */
    #boxes(system){
        return [...system.querySelectorAll("g:not(.measure_mark), g.beam > polygon")]
            .filter(elm => !elm.querySelector("g"))
            .map(elm => elm.getBBox())
            .filter(({width, height}) => width > 0 || height > 0);
    }

    /* ===== Aufteilen auf den Bildschirm ===== */

    /** Pixel je Einheit in den Noten und Abstand der Noten vom oberen Rand */
    #scale(){
        const matrix = this.#notes.querySelector("g.page-margin").getScreenCTM();
        return {unit:matrix.a, origin:matrix.f - this.#notes.getBoundingClientRect().top + this.#notes.scrollTop};
    }

    #layout(){
        if(this.#systems.length == 0) return;
        this.#finishSlide();
        this.#screens = [];
        this.#notes.toggleAttribute("data-scroll", this.#isScrolling);
        if(this.#isPaged && this.#notes.clientHeight > 0){
            this.#screens = this.#split(0, this.#systems.length-1).map(([first]) => this.#systems[first].from);
            if(this.#isPlaying) this.#layoutPlaying();
            else if(this.#isScrolling) this.#layoutScrolling();
            else this.#layoutReading();
        }
        this.#showBar();
    }

    #systemOf(index){
        const position = this.#systems.findIndex(({to}) => index <= to);
        return position == -1 ? this.#systems.length-1 : position;
    }

    /** Durchscrollen: alle Zeilen untereinander, der Balken folgt der Stelle */
    #layoutScrolling(){
        this.#place(this.#systems.map(() => ""));
        this.#notes.toggleAttribute("data-tall", true);
        const {unit, origin} = this.#scale();
        const top = this.#notes.scrollTop;
        const bottom = top + this.#notes.clientHeight;
        const middle = (system) => origin + (system.top + system.bottom)/2*unit;
        const first = Math.max(0, this.#systems.findIndex(system => middle(system) >= top));
        const last = Math.max(first, this.#systems.findLastIndex(system => middle(system) <= bottom));
        this.#visible = [first, last];
        // Nach einem Sprung zählt der angesteuerte Takt, auch wenn darüber noch die vorige Seite endet
        this.#current = this.#systemOf(this.#target) == first ? this.#target : this.#systems[first].from;
    }

    /** Beim Durchscrollen an eine Zeile springen */
    #scrollTo(system, behavior="smooth"){
        const {unit, origin} = this.#scale();
        this.#notes.scrollTo({top:origin + this.#systems[system].top*unit - MARGIN, behavior});
    }

    /**
     * Lesen: Die Zeilen sind fest auf Bildschirme verteilt, wie beim Spielen. Beim Blättern kommt also keine doppelt vor,
     * auf dem letzten steht nur noch der Rest.
     */
    #layoutReading(){
        const {unit, origin} = this.#scale();
        const active = this.#systemOf(this.#current);
        const [first, last] = this.#split(0, this.#systems.length-1).find(([, last]) => active <= last);
        this.#visible = [first, last];
        this.#place(this.#systems.map((_, system) => system < first || system > last ? null : ""));
        // Eine große Partitur kann höher sein als der Bildschirm, dann lässt sie sich schieben
        const height = (this.#systems[last].bottom - this.#systems[first].top)*unit + this.#above + MARGIN;
        this.#notes.toggleAttribute("data-tall", height > this.#notes.clientHeight + 1);
        this.#notes.scrollTop = origin + this.#systems[first].top*unit - this.#above;
        this.#showHandles();
    }

    /** Rand über der obersten Zeile in px */
    get #above(){
        return this.#engine.options.state == "edit" ? WRITE_MARGIN : MARGIN;
    }

    /**
     * Verschiebt oder versteckt Zeilen samt der Handschrift darauf
     * @param {(string|null)[]} transforms je Zeile, "" = an ihrem Platz, null = verstecken
     */
    #place(transforms){
        const apply = (elm, transform) => {
            elm.style.visibility = transform === null ? "hidden" : "";
            if(transform) elm.setAttribute("transform", transform);
            else elm.removeAttribute("transform");
        };
        this.#systems.forEach(({elm}, system) => apply(elm, transforms[system]));
        for(const path of this.#notes.querySelectorAll("g.ink path")){
            const {y, height} = path.getBBox();
            const distance = this.#systems.map(({top, bottom}) => Math.abs((top + bottom)/2 - y - height/2));
            apply(path, transforms[distance.indexOf(Math.min(...distance))]);
        }
    }

    /**
     * Verteilt Zeilen auf Bildschirme, auf jeden so viele wie möglich
     * @returns {[number, number][]} erste und letzte Zeile je Bildschirm
     */
    #split(begin, end){
        const {unit} = this.#scale();
        const height = this.#notes.clientHeight;
        const screens = [];
        for(let first = begin; first <= end;){
            let last = first;
            while(last < end && (this.#systems[last+1].bottom - this.#systems[first].top)*unit + this.#above + MARGIN <= height) last++;
            screens.push([first, last]);
            first = last+1;
        }
        return screens;
    }

    /**
     * Spielen: Die Noten sind genauso groß wie beim Lesen. Sobald die untere Hälfte dran ist, stehen oben schon
     * die nächsten Zeilen.
     */
    #layoutPlaying(){
        const height = this.#notes.clientHeight;
        const {unit} = this.#scale();
        const active = this.#systemOf(this.#current);
        const {section} = this.#engine;
        const begin = section ? this.#systemOf(section.from) : 0;
        const end = section ? this.#systemOf(section.to) : this.#systems.length-1;
        const screens = this.#split(begin, end);
        const index = Math.max(0, screens.findLastIndex(([first]) => first <= active));
        const [first, last] = screens[index];
        this.#visible = [first, last];
        const next = screens[index+1];
        // Abstand einer Zeile zum oberen Rand ihres Bildschirms in px
        const offset = (system, start) => MARGIN + (this.#systems[system].top - this.#systems[start].top)*unit;

        const place = new Map();
        for(let system = first; system <= last; system++) place.set(system, offset(system, first));
        let ahead = 0;
        const half = first + Math.floor((last - first + 1)/2);
        if(next && half > first && active >= half){
            // Oben hin passt vom nächsten Bildschirm nur so viel, wie dort frei wird
            const free = offset(half, first);
            for(let system = next[0]; system <= next[1]; system++){
                if(offset(system, next[0]) + (this.#systems[system].bottom - this.#systems[system].top)*unit > free) break;
                place.set(system, offset(system, next[0]));
                ahead = free;
            }
            if(ahead > 0) for(let system = first; system < half; system++) place.delete(system);
        }

        // Eine große Partitur kann höher sein als der Bildschirm, dann lässt sie sich schieben
        const tooTall = (this.#systems[last].bottom - this.#systems[first].top)*unit + 2*MARGIN > height + 1;
        this.#notes.toggleAttribute("data-tall", tooTall);
        const key = [...place, height, unit].join();
        if(key === this.#layer.dataset.shown) return;
        this.#layer.dataset.shown = key;
        this.#notes.scrollTop = 0;
        const start = this.#scale().origin;
        const transforms = this.#systems.map(({top}, system) => place.has(system) ? `translate(0 ${(place.get(system) - start)/unit - top})` : null);
        this.#place(transforms);
        this.#layer.innerHTML = ahead > 0 ? `<div class="page-ahead" style="height:${ahead}px"><span>${escapeHtml(t("play.continues", {n:this.#engine.measures[this.#systems[next[0]].from]?.n}))}</span></div>` : "";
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
     */
    goTo(index){
        if(this.#isPlaying) return;
        if(this.#isScrolling){
            this.#target = index;
            return this.#scrollTo(this.#systemOf(index));
        }
        this.#current = Math.min(Math.max(index, 0), this.#engine.measures.length-1);
        this.#layout();
        if(!this.#isPaged) this.#systems[this.#systemOf(this.#current)]?.elm.scrollIntoView({behavior:"smooth", block:"center"});
        this.#showDraft();
    }

    #turn(direction){
        if(!this.#isPaged || this.#isPlaying) return;
        this.#finishSlide();
        const target = this.#systems[direction > 0 ? this.#visible[1]+1 : this.#visible[0]-1];
        // Im Konzert geht es am Ende mit dem nächsten Stück weiter
        if(!target) return this.#neighbour(direction)?.click();
        if(this.#isScrolling && direction < 0){
            // Eine Bildschirmhöhe nach oben, die bisher oberste Zeile steht dann unten
            const {unit, origin} = this.#scale();
            return this.#notes.scrollTo({top:origin + target.bottom*unit + MARGIN - this.#notes.clientHeight, behavior:"smooth"});
        }
        if(this.#isScrolling) return this.goTo(target.from);
        this.#beginSlide();
        this.#endSlide(direction);
    }

    /* ===== Zur Seite schieben ===== */

    /** Legt die Bildschirme davor und danach links und rechts daneben */
    #beginSlide(){
        const {unit, origin} = this.#scale();
        const width = this.#notes.clientWidth;
        const screens = this.#split(0, this.#systems.length-1);
        const index = screens.findIndex(([first]) => first == this.#visible[0]);
        const transforms = this.#systems.map(() => null);
        // Oberkante der Noten auf dem Bildschirm, damit die Nachbarn auf gleicher Höhe stehen
        const top = (this.#notes.scrollTop + this.#above - origin)/unit;
        for(const direction of [-1, 1]){
            const [first, last] = screens[index + direction] ?? [0, -1];
            for(let system = first; system <= last; system++) transforms[system] = `translate(${direction*width/unit} ${top - this.#systems[first].top})`;
        }
        for(let system = this.#visible[0]; system <= this.#visible[1]; system++) transforms[system] = "";
        this.#place(transforms);
        this.#slide = {
            width,
            elms:[this.#notes.querySelector(":scope > svg"), this.#layer],
            // Wohin es in jede Richtung geht, undefined = dort ist Schluss
            targets:{[-1]:screens[index-1], 1:screens[index+1]},
            x:0,
            animations:[],
            target:null
        };
    }

    #moveSlide(x){
        const slide = this.#slide;
        // Wo nichts mehr kommt, gibt es nur etwas nach
        slide.x = slide.targets[x < 0 ? 1 : -1] ? x : x*0.25;
        for(const elm of slide.elms) elm.style.translate = `${slide.x}px 0`;
    }

    /** @param {-1|0|1} direction 0 = zurück an den alten Platz */
    #endSlide(direction){
        const slide = this.#slide;
        slide.target = slide.targets[direction] ?? null;
        const to = slide.target ? -direction*slide.width : 0;
        const duration = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 60 + 200*Math.abs(to - slide.x)/slide.width;
        slide.animations = slide.elms.map(elm => elm.animate([{translate:`${slide.x}px 0`}, {translate:`${to}px 0`}], {duration, easing:"ease-out", fill:"forwards"}));
        slide.animations[0].finished.then(() => {if(this.#slide === slide) this.#finishSlide()}, () => {});
    }

    /** Schließt ein laufendes Schieben sofort ab */
    #finishSlide(){
        const slide = this.#slide;
        if(!slide) return;
        this.#slide = null;
        slide.animations.forEach(animation => animation.cancel());
        for(const elm of slide.elms) elm.style.translate = "";
        if(slide.target) this.#current = this.#systems[slide.target[0]].from;
        this.#layout();
        this.#showDraft();
    }

    /**
     * Knopf für das Stück davor oder danach im Konzert. In einer Session blättert jeder für sich, da wechselt nur der Knopf selbst.
     * @returns {HTMLButtonElement|null}
     */
    #neighbour(direction){
        if(this.#engine.options.together) return null;
        return document.querySelector(`#concertBar:not([hidden]) [data-step="${direction}"]:not(:disabled)`);
    }

    #pageOf(index){
        return Math.max(0, this.#pages.findLastIndex(start => start <= index));
    }

    /** „Seite 2/5“ */
    #pageText(page){
        return t("play.page", {n:`${page+1}/${this.#pages.length}`});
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
        where.querySelector("strong").textContent = measureLabel(number(from), number(to));
        where.querySelector("small").textContent = `${t("play.of_measures", {n:measures.at(-1).n})} · ${this.#pageText(page)}`;
        where.disabled = playing;

        const strip = this.#elm.querySelector(".strip-pages");
        const key = this.#pages.join();
        if(strip.dataset.pages !== key){
            strip.dataset.pages = key;
            strip.toggleAttribute("data-many", this.#pages.length > MANY_PAGES);
            strip.toggleAttribute("data-crowded", this.#pages.length > CROWDED_PAGES);
            strip.innerHTML = this.#pages.map((start, index) => `
                <button data-page="${index}" style="flex-grow:${(this.#pages[index+1] ?? measures.length) - start}" aria-label="${escapeHtml(t("play.page_from", {n:index+1, measure:number(start)}))}"><i></i><b>${index+1}</b></button>`).join("");
        }
        this.#showScreens(strip);
        const view = this.#elm.querySelector(".strip-view");
        view.hidden = !this.#isPaged || this.#systems.length == 0;
        if(!view.hidden){
            const left = this.#stripX(this.#systems[this.#visible[0]].from);
            view.style.left = `${left - 3}px`;
            view.style.width = `${this.#stripX(this.#systems[this.#visible[1]].to, true) - left + 6}px`;
        }
        [...strip.children].forEach((button, index) => {
            button.toggleAttribute("data-current", index == page);
            button.disabled = playing;
        });
        this.#showMarks();
        this.#elm.querySelector(`[data-play="previous"]`).disabled = this.#visible[0] == 0 && !this.#neighbour(-1);
        this.#elm.querySelector(`[data-play="forward"]`).disabled = this.#visible[1] >= this.#systems.length-1 && !this.#neighbour(1);
    }

    /** Gestrichelte Linien im Balken: hier fängt ein neuer Bildschirm an */
    #showScreens(strip){
        const {measures} = this.#engine;
        const key = `${strip.dataset.pages}|${this.#screens.join()}`;
        if(strip.dataset.screens === key) return;
        strip.dataset.screens = key;
        strip.querySelectorAll("u").forEach(line => line.remove());
        for(const start of this.#screens){
            const page = this.#pageOf(start);
            const first = this.#pages[page];
            // Am Anfang einer Seite ist ohnehin eine Lücke
            if(start == first) continue;
            const line = document.createElement("u");
            line.style.left = `${(start - first)/((this.#pages[page+1] ?? measures.length) - first)*100}%`;
            strip.children[page].querySelector("i").append(line);
        }
    }

    /* ===== Balken: was gespielt wird und wo der Zeiger steht ===== */

    get #range(){
        return this.#draft ?? this.#engine.section ?? {from:0, to:this.#engine.measures.length-1};
    }

    /** Waagerechte Stelle im Balken, wo ein Takt anfängt oder aufhört */
    #stripX(index, atEnd=false){
        const page = this.#pageOf(index);
        const tile = this.#elm.querySelectorAll("[data-page]")[page];
        const amount = (this.#pages[page+1] ?? this.#engine.measures.length) - this.#pages[page];
        return tile.offsetLeft + tile.offsetWidth*(index - this.#pages[page] + (atEnd ? 1 : 0))/amount;
    }

    /** Takt an einer Stelle vom Balken (Bildschirmkoordinate) */
    #stripMeasure(clientX){
        const tiles = [...this.#elm.querySelectorAll("[data-page]")];
        const page = Math.max(0, tiles.findLastIndex(tile => tile.getBoundingClientRect().left <= clientX));
        const {left, width} = tiles[page].getBoundingClientRect();
        const amount = (this.#pages[page+1] ?? this.#engine.measures.length) - this.#pages[page];
        return this.#pages[page] + Math.min(Math.max(Math.floor((clientX - left)/width*amount), 0), amount-1);
    }

    /** @param {number} [cursor] Zeiger, während er gezogen wird */
    #showMarks(cursor=this.#engine.position){
        const {measures} = this.#engine;
        const tiles = [...this.#elm.querySelectorAll("[data-page]")];
        if(tiles.length == 0) return;
        const {from, to} = this.#range;
        tiles.forEach((tile, page) => {
            const start = this.#pages[page];
            const amount = (this.#pages[page+1] ?? measures.length) - start;
            const part = (index) => `${Math.min(Math.max((index - start)/amount, 0), 1)*100}%`;
            tile.style.setProperty("--from", part(from));
            tile.style.setProperty("--to", part(to + 1));
        });
        for(const [name, index] of Object.entries({from, to, cursor})){
            const mark = this.#elm.querySelector(`[data-mark="${name}"]`);
            mark.style.left = `${this.#stripX(index, name == "to")}px`;
            mark.setAttribute("aria-valuemin", 1);
            mark.setAttribute("aria-valuemax", measures.length);
            mark.setAttribute("aria-valuenow", index+1);
            mark.setAttribute("aria-valuetext", t("play.measure", {n:measures[index]?.n}));
        }
        const isWhole = from == 0 && to == measures.length-1;
        this.#elm.querySelector(".section_label").textContent = sectionLabel(measures, isWhole ? null : {from, to});
    }

    #initStrip(){
        const strip = this.#elm.querySelector(".play-strip");
        const canMove = (name) => name == "cursor" ? this.#engine.options.state != "edit" : this.#engine.options.state == "idle";
        const place = (name, index) => {
            const range = this.#range;
            if(name == "cursor") return Math.min(Math.max(index, range.from), range.to);
            return name == "from" ? Math.min(index, range.to) : Math.max(index, range.from);
        };
        strip.addEventListener("pointerdown", (e) => {
            const name = e.target.closest("[data-mark]")?.dataset.mark;
            if(!name || !canMove(name)) return;
            e.preventDefault();
            const wasChoosing = Boolean(this.#draft);
            let target = null;
            const move = ({clientX}) => {
                target = place(name, this.#stripMeasure(clientX));
                if(name == "cursor") this.#showMarks(target);
                else{
                    this.#draft = {...this.#range, [name]:target};
                    this.#showDraft();
                    this.#showMarks();
                }
                this.#showHint(target);
            };
            const end = ({type}) => {
                window.removeEventListener("pointermove", move);
                window.removeEventListener("pointerup", end);
                window.removeEventListener("pointercancel", end);
                this.#showHint(null);
                if(name == "cursor"){
                    if(type == "pointerup" && target !== null) this.#player().seek(target);
                    else this.#showMarks();
                    return;
                }
                const draft = this.#draft;
                if(!wasChoosing) this.#draft = null;
                if(type == "pointerup" && target !== null) this.#commit(draft, target);
            };
            window.addEventListener("pointermove", move);
            window.addEventListener("pointerup", end);
            window.addEventListener("pointercancel", end);
        });
        strip.addEventListener("keydown", (e) => {
            const name = e.target.closest("[data-mark]")?.dataset.mark;
            const step = {ArrowRight:1, ArrowUp:1, ArrowLeft:-1, ArrowDown:-1}[e.key];
            if(!name || !step || !canMove(name)) return;
            e.preventDefault();
            e.stopPropagation();
            const current = name == "cursor" ? this.#engine.position : this.#range[name];
            const target = place(name, Math.min(Math.max(current + step, 0), this.#engine.measures.length-1));
            if(name == "cursor") this.#player().seek(target);
            else this.#commit({...this.#range, [name]:target}, target);
        });
    }

    /** Taktzahl groß anzeigen, solange etwas gezogen wird */
    #showHint(index){
        if(index === null) return this.#showBar();
        this.#elm.querySelector(".play-where strong").textContent = t("play.measure", {n:this.#engine.measures[index].n});
        this.#elm.querySelector(".play-where small").textContent = this.#pageText(this.#pageOf(index));
    }

    #onCursor(index){
        const id = this.#engine.measures[index]?.id;
        this.#notes.querySelectorAll("g.measure.now").forEach(elm => elm.classList.remove("now"));
        // Am Anfang versteht sich der Zeiger von selbst
        if(this.#isPlaying || index != this.#range.from) this.#notes.querySelector(`g.measure[id="${id}"]`)?.classList.add("now");
        if(this.#isPlaying) this.#current = index;
        else if(!this.#isVisible(index)) return this.goTo(index);
        this.#layout();
    }

    #isVisible(index){
        return this.#isPaged && this.#systems.length > 0 && index >= this.#systems[this.#visible[0]].from && index <= this.#systems[this.#visible[1]].to;
    }

    #onSection(section){
        // Beim Auswählen bleibt die Ansicht stehen, sonst springt sie bei jedem Tipp
        if(this.#draft) this.#draft = section ?? {from:0, to:this.#engine.measures.length-1};
        this.#showDraft();
        this.#showBar();
    }

    /** Alle Papierseiten nebeneinander */
    async #showOverview(){
        const {measures} = this.#engine;
        const images = [];
        let closed = false;
        let target = null;
        await userDialog({
            title:t("play.all_pages"),
            content:`<div class="paper-pages">${this.#pages.map((start, index) => `
                <button type="button" class="button" data-start="${start}" ${index == this.#pageOf(this.#current) ? "data-current" : ""}>
                    <img alt=""><span><strong>${t("play.page", {n:index+1})}</strong> ${escapeHtml(measureLabel(measures[start]?.n, measures[(this.#pages[index+1] ?? measures.length)-1]?.n))}</span>
                </button>`).join("")}</div>`,
            confirmText:t("common.close"),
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

    #askSection(){
        if(this.#draft) return this.#endSection();
        if(this.#engine.options.state != "idle") return;
        this.#draft = {...this.#range};
        this.#toggleForm(true);
        this.#showDraft();
    }

    #endSection(){
        if(!this.#draft) return;
        this.#draft = null;
        this.#toggleForm(false);
        this.#showDraft();
        this.#showBar();
    }

    #toggleForm(open){
        this.#elm.querySelector("form").hidden = !open;
        this.#elm.querySelector(`[data-play="section"]`).setAttribute("aria-expanded", open);
        document.body.toggleAttribute("data-choosing", open);
    }

    /**
     * Übernimmt die Auswahl, in einer Session für alle
     * @param {{from:number, to:number}} range
     * @param {number} [show] Takt, der danach zu sehen sein soll
     */
    #commit({from, to}, show=from){
        this.#engine.setSection({from, to});
        if(!this.#isVisible(show)) this.goTo(show);
    }

    #readInputs(){
        // Beim Schließen verliert das Feld den Fokus und meldet sich noch einmal
        if(!this.#draft) return;
        const {measures} = this.#engine;
        const read = (name, old) => {
            const text = this.#elm.querySelector(`[name="${name}"]`).value.trim();
            const index = measures.findIndex(({n}) => n === text);
            if(index == -1) showBanner(t("play.no_measure", {n:escapeHtml(text) || "?"}), "warning", 3000);
            return index == -1 ? old : index;
        };
        const {from, to} = this.#draft;
        const values = [read("from", from), read("to", to)].sort((a, b) => a - b);
        if(values[0] === from && values[1] === to) return this.#showDraft();
        this.#commit({from:values[0], to:values[1]}, values[0] !== from ? values[0] : values[1]);
    }

    #showDraft(){
        const {measures, section} = this.#engine;
        const range = this.#draft;
        // Was gespielt wird, ist immer hinterlegt. Beim ganzen Stück wäre das alles, also nur beim Auswählen.
        const shown = range ?? section;
        this.#notes.querySelectorAll("g.measure").forEach(measure => {
            const index = this.#indexOf.get(measure.id);
            const inside = Boolean(shown) && index >= shown.from && index <= shown.to;
            measure.classList.toggle("chosen", inside);
            measure.classList.toggle("outside", Boolean(shown) && !inside);
        });
        if(range) for(const name of ["from", "to"]) this.#elm.querySelector(`[name="${name}"]`).value = measures[range[name]]?.n;
        this.#showHandles();
    }

    /** Punkte am Anfang und Ende der Auswahl, zum Ziehen direkt in den Noten */
    #showHandles(){
        this.#layer?.querySelectorAll(".section-handle").forEach(handle => handle.remove());
        if(!this.#layer || this.#engine.options.state != "idle") return;
        for(const name of ["from", "to"]) if(!this.#isPaged || this.#isScrolling || this.#isVisible(this.#range[name])) this.#addHandle(name);
    }

    #addHandle(name){
        const id = this.#engine.measures[this.#range[name]]?.id;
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
            const wasChoosing = Boolean(this.#draft);
            this.#draft = {...this.#range};
            const move = ({clientX, clientY}) => {
                const measure = document.elementsFromPoint(clientX, clientY).map(elm => elm.closest("g.measure")).find(Boolean);
                const index = this.#indexOf.get(measure?.id);
                if(index === undefined) return;
                const other = name == "from" ? "to" : "from";
                const {[name]:own, [other]:fixed} = this.#draft;
                const next = name == "from" ? Math.min(index, fixed) : Math.max(index, fixed);
                if(next === own) return;
                this.#draft[name] = next;
                this.#showDraft();
                this.#showMarks();
            };
            // Der Punkt wird beim Ziehen neu gesetzt, deshalb hängt das Ziehen am Fenster
            const end = () => {
                window.removeEventListener("pointermove", move);
                window.removeEventListener("pointerup", end);
                window.removeEventListener("pointercancel", end);
                const draft = this.#draft;
                if(!wasChoosing) this.#draft = null;
                this.#commit(draft, draft[name]);
            };
            window.addEventListener("pointermove", move);
            window.addEventListener("pointerup", end);
            window.addEventListener("pointercancel", end);
        });
        // Der Tipp auf den Punkt soll nicht noch die Note darunter treffen
        handle.addEventListener("click", (e) => e.stopPropagation());
        this.#layer.append(handle);
    }

    /* ===== Bedienen ===== */

    #onState(){
        const {state} = this.#engine.options;
        const wasRunning = ["running", "waiting"].includes(this.#elm.dataset.state);
        const wasOpen = wasRunning || this.#elm.dataset.state == "paused";
        this.#elm.dataset.state = state;
        // Beim Üben mit Warten wechselt das ständig hin und her
        if(wasRunning && ["running", "waiting"].includes(state)) return;
        if(state != "idle") this.#endSection();
        if(!this.#isPlaying){
            this.#notes.querySelectorAll("g.measure.now").forEach(elm => elm.classList.remove("now"));
            // Stopp springt zurück an den Anfang
            if(wasOpen) this.#current = this.#engine.position;
        }
        if(state != "running") this.#showCount(null);
        document.body.toggleAttribute("data-playing", this.#isPlaying);
        if(this.#isPlaying) document.body.removeAttribute("data-focus");
        // Bei Pause bleiben die Leisten stehen
        this.#open(state == "paused", false);
        this.#layout();
        this.#showHandles();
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
        document.body.toggleAttribute("data-open", open);
        if(!open) return;
        if(close) this.#openTimer = setTimeout(() => this.#open(false), OPEN_MS);
        const session = window.musicTrackSession?.info();
        const next = document.querySelector(`#concertBar:not([hidden]) [data-step="1"]`);
        this.#elm.querySelector(".play-top strong").textContent = document.querySelector(".sheet_title").textContent;
        this.#elm.querySelector(".play-top small").textContent = session ? `${session.title} · ${session.count} dabei` : document.querySelector(".sheet_composer").textContent;
        this.#elm.querySelector(`[data-play="session"]`).hidden = !session;
        this.#elm.querySelector(`[data-play="next"]`).hidden = !next || next.disabled;
    }

    /** Zurück an den Anfang der Auswahl. Lief das Stück gerade, geht es dort gleich weiter. */
    async #restart(){
        if(this.#engine.options.state == "review") this.#engine.closeReview();
        const wasPaused = this.#engine.options.state == "paused";
        await this.#player().seek(this.#range.from);
        if(wasPaused) await this.#player().start();
    }

    async #click(e){
        const page = e.target.closest("[data-page]")?.dataset.page;
        if(page) return this.goTo(this.#pages[page]);
        const press = (selector) => document.querySelector(selector).click();
        const player = this.#player();
        switch(e.target.closest("[data-play]")?.dataset.play){
            case "back": return press("header a button");
            case "session": return window.musicTrackSession?.show();
            case "next": return press(`#concertBar [data-step="1"]`);
            case "section": return this.#askSection();
            case "start":
                this.#endSection();
                return await player.start();
            case "resume": return await player.start();
            case "pause": return await player.pause();
            case "stop": return await player.stop();
            case "previous": return this.#turn(-1);
            case "forward": return this.#turn(1);
            case "overview": return await this.#showOverview();
            case "whole": return this.#commit({from:0, to:this.#engine.measures.length-1});
        }
    }

    /** Doppeltipp irgendwo auf den Bildschirm: Leisten ein- und ausblenden. Vor allen anderen, damit der zweite Tipp sonst nichts auslöst. */
    #initDoubleTap(){
        let last = null;
        document.addEventListener("click", (e) => {
            const {state} = this.#engine.options;
            if(state == "edit" || e.target.closest("button, a, input, select, label, dialog, .section-handle, #inkTools, #playView, [popover]")){
                last = null;
                return;
            }
            const isDouble = last && e.timeStamp - last.time < DOUBLE_MS && Math.hypot(e.clientX - last.x, e.clientY - last.y) < DOUBLE_PX;
            last = isDouble ? null : {time:e.timeStamp, x:e.clientX, y:e.clientY};
            if(!isDouble) return;
            e.stopPropagation();
            if(this.#isPlaying) this.#open(!this.#elm.hasAttribute("data-open"), state != "paused");
            else if(this.#isPaged) document.body.toggleAttribute("data-focus");
        }, {capture:true});
    }

    /** Wischen: der nächste Bildschirm kommt schon beim Ziehen mit ins Bild */
    #initSwipe(){
        let start = null;
        const reset = () => {
            if(start?.isSliding && this.#slide) this.#endSlide(0);
            start = null;
        };
        this.#notes.addEventListener("pointerdown", (e) => {
            if(!e.isPrimary) return reset();
            // Beim Zeichnen blättert nur noch der Finger, und auch der nur, wenn ein Stift benutzt wird
            const drawing = this.#notes.hasAttribute("data-drawing") && (e.pointerType != "touch" || this.#notes.style.touchAction == "none");
            if(e.button !== 0 || drawing || !this.#isPaged || this.#isPlaying || this.#isScrolling) return;
            start = {id:e.pointerId, x:e.clientX, y:e.clientY, isSliding:false, lastX:e.clientX, lastTime:e.timeStamp, speed:0};
        });
        // Am Fenster, damit das Wischen auch neben den Noten weitergeht
        window.addEventListener("pointermove", (e) => {
            if(e.pointerId !== start?.id) return;
            const [dx, dy] = [e.clientX - start.x, e.clientY - start.y];
            if(!start.isSliding){
                if(Math.hypot(dx, dy) < 10) return;
                if(Math.abs(dx) < Math.abs(dy)) return reset();
                this.#finishSlide();
                this.#beginSlide();
                start.isSliding = true;
            }
            // Zwischendurch wurde neu umgebrochen, etwa weil sich das Fenster geändert hat
            if(!this.#slide) return reset();
            const time = e.timeStamp - start.lastTime;
            if(time > 0) start.speed = 0.6*start.speed + 0.4*(e.clientX - start.lastX)/time;
            [start.lastX, start.lastTime] = [e.clientX, e.timeStamp];
            this.#moveSlide(dx);
        });
        window.addEventListener("pointerup", (e) => {
            if(e.pointerId !== start?.id) return;
            const {isSliding, x, speed} = start;
            start = null;
            if(!isSliding || !this.#slide) return;
            // Der Klick nach dem Loslassen soll keine Note treffen
            const block = (event) => {if(event.isTrusted) event.stopPropagation()};
            window.addEventListener("click", block, {capture:true, once:true});
            setTimeout(() => window.removeEventListener("click", block, {capture:true}), 50);
            const dx = e.clientX - x;
            const direction = dx < 0 ? 1 : -1;
            // Weit genug gezogen oder kurz und schnell gewischt
            const isFar = Math.abs(dx) > this.#slide.width/3 || (Math.abs(dx) > SWIPE_PX && speed*dx > 0 && Math.abs(speed) > 0.3);
            const isEnd = !this.#slide.targets[direction];
            this.#endSlide(isFar ? direction : 0);
            if(isFar && isEnd) this.#neighbour(direction)?.click();
        });
        window.addEventListener("pointercancel", (e) => {if(e.pointerId === start?.id) reset()});
    }

    #initNotes(){
        this.#notes.addEventListener("click", (e) => {
            const {state} = this.#engine.options;
            if((state == "idle" || state == "paused") && e.target.closest(".note, .rest")){
                // Ein Tipp auf eine Note setzt den Zeiger auf ihren Takt, die Engine spielt sie kurz an
                const {from, to} = this.#range;
                const index = this.#indexOf.get(e.target.closest("g.measure")?.id);
                if(index >= from && index <= to) this.#player().seek(index);
            }
        }, {capture:true});

        let isWaiting = false;
        this.#notes.addEventListener("scroll", () => {
            if(!this.#isScrolling || isWaiting) return;
            isWaiting = true;
            requestAnimationFrame(() => {
                isWaiting = false;
                if(this.#isScrolling) this.#layout();
            });
        });

        this.#initSwipe();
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
            if(e.target.closest?.("input, select, textarea, dialog, #inkTools, [data-mark]") || document.querySelector("dialog[open]")) return;
            const direction = {ArrowRight:1, ArrowDown:1, PageDown:1, ArrowLeft:-1, ArrowUp:-1, PageUp:-1}[e.key];
            if(!direction || !this.#isPaged || this.#isPlaying) return;
            e.preventDefault();
            this.#turn(direction);
        });
    }
}
