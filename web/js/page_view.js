import {showBanner} from "../libs/wuefl-libs/banner/banner.js";
import {userDialog} from "./dialog.js";
import {t} from "./i18n.js";
import {openMenu} from "./menu.js";
import {modeSwitch} from "./mode.js";
import {measureLabel, sectionLabel} from "./section.js";
import {pathBox, union} from "./svg_boxes.js";
import {escapeHtml} from "./utils.js";
import {getZoom, setZoom, zoomStep} from "./zoom.js";
import {initPinch} from "./pinch.js";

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
/** Schriftgröße der Taktnummern (play.css), in Noteneinheiten */
const NUMBER_SIZE = 320;
/** Luft über einer Zeile, in Noteneinheiten */
const SYSTEM_GAP = 160;
/** Abstand der Taktnummern und Seitenzahlen zu allem, was sonst in den Noten steht */
const MARK_GAP = 50;
/** Ab hier fallen im Balken die Linien für die Bildschirme weg, danach ist es ein durchgehender Balken */
const MANY_PAGES = 12;
const LONG_PAGES = 15;
/** Platz für eine Zahl unter dem durchgehenden Balken in px */
const LABEL_PX = 44;
/** A4 */
const PAPER_RATIO = 297/210;
const PAPER_GAP = 16;
/** Rand oben und unten auf einer Papierseite, Anteil der Höhe */
const PAPER_MARGIN = 0.03;
/** Kleiner wird eine hohe Partitur nicht, dann lässt sie sich schieben */
const MIN_SHRINK = 0.35;
/** So lange drücken für das Menü an einem Takt */
const HOLD_MS = 500;
/** So nah am Rand und so lange halten, dann blättert es beim Ziehen weiter */
const EDGE_PX = 36;
const EDGE_MS = 600;

/** Höhe über einer Notenlinie in Noteneinheiten: oberste und unterste Linie einer Partiturzeile */
function staffLines(elm){
    const heights = [...elm.querySelectorAll("g.measure")].slice(0, 1).flatMap(measure => [...measure.querySelectorAll("g.staff > path")])
        .map(path => Number(path.getAttribute("d")?.match(/^M[\d.-]+[ ,]([\d.-]+)/)?.[1])).filter(Number.isFinite);
    return heights.length > 0 ? {first:Math.min(...heights), last:Math.max(...heights)} : null;
}

/** @returns {"auto"|"paper"|"line"} */
export function getView(){
    const view = localStorage.getItem(VIEW_KEY);
    return ["paper", "line"].includes(view) ? view : "auto";
}

/** Reihenfolge und Symbole im Menü für die Ansicht */
const VIEWS = {auto:"view_agenda", paper:"description", line:"view_day"};

const viewName = (view) => ({auto:t("sheet.view_auto"), paper:t("sheet.view_paper"), line:t("sheet.view_line")})[view];

/** @returns {boolean} Seiten untereinander scrollen statt seitlich blättern */
const getScroll = () => localStorage.getItem(SCROLL_KEY) === "1";

/** @param {"auto"|"paper"|"line"} view */
export function setView(view){
    localStorage.setItem(VIEW_KEY, view);
}

/**
 * @typedef {{from:number, to:number, height:number, lines:{system:number, x:number, y:number}[], sheets:{x:number, y:number, page:number}[]}} Screen
 *  Was auf einmal zu sehen ist: Takte als Index, dazu je Zeile und Papierseite der Platz in px
 */

/**
 * Zeigt die Noten bildschirmweise zum Blättern, als Papierseiten oder in einer Zeile, beim Spielen im Vollbild.
 * Dazu die Leiste mit der Stelle im Stück. Gezählt wird in Takten und Papierseiten, denn ein Bildschirm ist auf jedem Gerät anders groß.
 */
export class PageView{
    #engine;
    #db;
    #player;
    #notes;
    #elm;
    /**
     * Zeilen, Takte als Index. top und bottom in Noteneinheiten, shift = so weit nach unten schiebt sie music_sheet.js
     * @type {{elm:SVGGElement, from:number, to:number, top:number, plainTop:number, bottom:number, shift:number, boxes:object[], placed:string|undefined}[]}
     */
    #systems = [];
    #indexOf = new Map();
    /** Erster Takt jeder Papierseite */
    #pages = [0];
    #current = 0;
    /** Zuletzt angesteuerter Takt beim Durchscrollen */
    #target = 0;
    /** Erster und letzter Takt auf dem Bildschirm */
    #shown = {from:0, to:0};
    /** @type {Screen[]} */
    #screens = [];
    #screensKey = "";
    /** Bildschirm, der gerade zu sehen ist (Index) */
    #screen = 0;
    /** Bildschirm, bis zu dem zuletzt geblättert wurde */
    #read = 0;
    /** Pixel je Noteneinheit und Platz der Noten im Rahmen */
    #unit = 1;
    #origin = {x:0, y:0};
    /** Zählt mit, wie oft gezeichnet oder beschriftet wurde */
    #drawn = 0;
    /** Papierseiten hinter den Noten */
    #sheets = null;
    /** Platz der Zeilen (px) und Bildschirme beim Durchscrollen */
    #lineTops = new Map();
    #stack = [];
    /** Taktnummern und Seitenzahlen in den Noten */
    #marks = [];
    /** Hervorgehobener Takt */
    #now = null;
    #rects = {drawn:-1, list:[]};
    #fitting = 0;
    /** Bildschirm, der gerade zur Seite geschoben wird */
    #slide = null;
    #layer = null;
    #openTimer = null;
    /** Bei Pause wurde geblättert, der Zeiger bleibt solange, wo er war */
    #isBrowsing = false;
    /** Tipp bei Pause, der noch ein Doppeltipp werden kann */
    #tapTimer = null;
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
                    <div class="strip-labels" aria-hidden="true"></div>
                    <output class="strip-hint" hidden></output>
                    <div class="strip-view" hidden></div>
                    <div class="strip-handle" data-mark="from" role="slider" tabindex="0" aria-label="${t("play.start_mark")}"></div>
                    <div class="strip-handle" data-mark="to" role="slider" tabindex="0" aria-label="${t("play.end_mark")}"></div>
                    <div class="strip-cursor" data-mark="cursor" role="slider" tabindex="0" aria-label="${t("play.cursor")}"></div>
                </div>
                <div class="play-set">
                    <button class="button" data-play="section" aria-expanded="false" title="${t("play.change_section")}"><span class="what"><span class="section_label"></span><small class="mode_label"></small></span><span class="msr">expand_more</span></button>
                    <button class="button" data-play="start" aria-label="${t("play.play")}"><span class="msr">play_arrow</span></button>
                </div>
                <div class="play-buttons">
                    <button class="button" data-play="pause" aria-label="${t("play.pause")}"><span class="msr">pause</span></button>
                    <button class="button" data-play="resume" aria-label="${t("play.resume")}"><span class="msr">play_arrow</span></button>
                    <button class="button" data-play="stop" aria-label="${t("play.stop")}"><span class="msr">stop</span></button>
                </div>
                <button class="button" data-play="mixer" aria-label="${t("mixer.title")}" title="${t("mixer.title")}"><span class="msr">instant_mix</span><span class="msr badge">volume_up</span></button>
            </div>
            <form class="play-section" hidden>
                ${modeSwitch()}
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
            if(engine.inConcert && engine.mode == "perform") document.body.toggleAttribute("data-focus", true);
        });
        engine.addEventListener("count", ({detail}) => this.#showCount(detail));
        engine.addEventListener("view", () => this.#applyView());
        // Auf Papier wird nur das Blatt größer, sonst werden die Noten neu umgebrochen
        engine.addEventListener("zoom", () => this.#view == "paper" ? this.#layout() : engine.refresh());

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
            this.#target = this.#current;
            this.#layout();
            if(isOn && this.#isScrolling){
                this.#scrollTo(this.#current, "instant");
                this.#layout();
            }
            this.#showDraft();
        });
        controls.querySelector("#sheet_view_next").addEventListener("click", () => {
            // Erst fertig zeichnen, sonst überholen sich zwei Ansichten
            if(this.#isPlaying || document.body.hasAttribute("data-loading")) return;
            openMenu(controls.querySelector("#sheet_view_next"), Object.keys(VIEWS).map(view => ({
                icon:VIEWS[view], label:viewName(view), checked:view == getView(),
                action:() => {
                    if(view == getView() || this.#isPlaying) return;
                    setView(view);
                    engine.dispatchEvent(new CustomEvent("view"));
                    engine.setInstrumentVisibility();
                }
            })), {title:t("sheet.view"), info:"view"});
        });
        // Daneben getippt: Auswahl schließen. Die Punkte in den Noten gehören dazu
        document.addEventListener("click", (e) => {
            if(this.#draft && !e.target.closest(`.play-section, [data-play="section"], [data-play="start"], .section-handle, .info-popup, .number-picks, dialog`)) this.#endSection();
        }, {capture:true});
        controls.querySelector("#sheet_restart").addEventListener("click", () => this.#restart());
        document.querySelector("#sheet_again").addEventListener("click", () => this.#player().start());
        // Solange jemand die Leiste benutzt, bleibt sie beim Spielen stehen
        const keepOpen = () => {if(this.#isPlaying) this.#open(true, this.#engine.options.state != "paused" && !controls.querySelector("input:focus"))};
        for(const event of ["click", "focusin", "focusout"]) controls.addEventListener(event, () => setTimeout(keepOpen));
        this.#initDoubleTap();
        this.#initNotes();
        this.#initHold();
        this.#initStrip();
        const resize = new ResizeObserver(() => this.#layout());
        resize.observe(notes);
        resize.observe(elm.querySelector(".play-strip"));
        engine.ink.shiftAt = (x, y) => this.#shiftAt(x, y);
        engine.ink.onDraw = () => this.#placeInk();
    }

    get #isPlaying(){
        return ["running", "waiting", "paused"].includes(this.#engine.options.state);
    }

    /** Es läuft gerade, dann blättert nur die Musik. Bei Pause geht es wieder von Hand. */
    get #isMoving(){
        return this.#isPlaying && this.#engine.options.state != "paused";
    }

    get #view(){
        return this.#engine.options.view;
    }

    /** Alles untereinander zum Durchscrollen: nach dem Spielen immer, sonst auf Wunsch */
    get #isScrolling(){
        return this.#isPaged && !this.#isPlaying && (this.#engine.options.state == "review" || getScroll());
    }

    /** Bildschirmweise, also nicht in einer langen Zeile */
    get #isPaged(){
        return this.#view != "line";
    }

    /** Neu gezeichnet wird danach von der Engine */
    #applyView(){
        const view = this.#engine.options.view = document.body.dataset.view = getView();
        const button = document.querySelector("#sheet_view_next");
        button.querySelector(".msr").textContent = VIEWS[view];
        button.title = button.ariaLabel = `${t("sheet.view")}: ${viewName(view)}`;
    }

    /* ===== Neues Stück, neu gezeichnete Noten ===== */

    async #onSheet(){
        const {sheetId, paperPages} = this.#engine.sheetData;
        this.#current = this.#target = 0;
        this.#pages = paperPages ?? [0];
        this.#markPages();
        this.#layout();
        if(paperPages) return;
        // Das Aufteilen dauert kurz und soll weder das Öffnen noch den Einsatz verzögern
        const isBusy = () => this.#isPlaying || document.body.hasAttribute("data-loading");
        do await new Promise(resolve => setTimeout(resolve, 1000)); while(isBusy());
        if(sheetId !== this.#engine.sheetData.sheetId) return;
        try{
            const {pages} = await this.#engine.paperLayout();
            if(sheetId !== this.#engine.sheetData.sheetId) return;
            this.#pages = pages;
            this.#markPages();
            this.#layout();
        }catch(error){
            console.warn("Seiten nicht ermittelt:", error);
        }
    }

    #onRender(){
        const {measures, musicSheet, sheetData} = this.#engine;
        this.#indexOf = new Map(measures.map(({id}, index) => [id, index]));
        this.#pages = sheetData.paperPages ?? this.#pages;
        this.#systems = musicSheet.systems.map(({elm, measures:list, boxes, shift, parts}) => {
            const {y, height} = union(boxes) ?? {y:0, height:0};
            list.forEach((measure, index) => this.#addBackground(measure, index == 0));
            const top = y + shift - SYSTEM_GAP;
            return {elm, from:this.#indexOf.get(list[0]?.id) ?? 0, to:this.#indexOf.get(list.at(-1)?.id) ?? 0, top, plainTop:top, bottom:y + shift + height, shift, boxes, parts, measures:list, placed:undefined, move:null};
        });
        // Nach dem Drehen beim Spielen bleibt der aktuelle Takt markiert
        this.#markNow(this.#isBrowsing ? this.#engine.position : this.#isPlaying ? this.#current : null);
        this.#sheets = document.createElement("div");
        this.#sheets.className = "paper-sheets";
        this.#notes.prepend(this.#sheets);
        this.#layer = document.createElement("div");
        this.#layer.className = "page-layer";
        this.#notes.append(this.#layer);
        this.#markPages();
        this.#layout();
        this.#showDraft();
    }

    /** @returns {SVGRectElement|undefined} */
    #rectOf(id){
        return this.#engine.musicSheet.byId(id)?.querySelector(":scope > .bg_measure");
    }

    /** Hebt den Takt hervor, bei dem der Zeiger steht, null = keinen */
    #markNow(index){
        this.#now?.classList.remove("now");
        this.#now = index === null ? null : this.#engine.musicSheet.byId(this.#engine.measures[index]?.id);
        this.#now?.classList.add("now");
    }

    /** Fläche hinter einem Takt, zum Hervorheben und Antippen */
    #addBackground(measure, isFirst){
        const boxes = [...measure.querySelectorAll(":scope > g.staff > path")].map(pathBox);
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
        this.#drawn++;
        for(const mark of this.#marks) mark.remove();
        this.#marks = [];
        for(const system of this.#systems){
            system.top = system.plainTop;
            for(let index = system.from; index <= system.to; index++){
                const {id, n} = this.#engine.measures[index] ?? {};
                const page = this.#pages.indexOf(index);
                const texts = [];
                // Am Zeilenanfang steht die Nummer ohnehin
                if(index > system.from && Number(n) % NUMBER_EVERY == 0) texts.push(["measure_number", n]);
                if(page > 0 && this.#view != "paper") texts.push(["page_mark", t("play.page", {n:page+1})]);
                const rect = texts.length > 0 && this.#rectOf(id);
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
        this.#marks.push(mark);
        rect.after(mark);
        let x = Number(rect.dataset.mark);
        for(const [name, content] of texts){
            const text = document.createElementNS(SVG, "text");
            text.classList.add(name);
            text.setAttribute("x", x);
            text.setAttribute("y", Number(rect.getAttribute("y")) + 60);
            text.textContent = content;
            mark.append(text);
            x += content.length*NUMBER_SIZE*0.56 + 150;
        }

        const left = Number(rect.dataset.mark);
        const width = x - 150 - left;
        const height = NUMBER_SIZE;
        const y = Number(rect.getAttribute("y")) + 60 - height*0.8;
        const inWay = system.boxes.filter(box => box.x < left + width + MARK_GAP && box.x + box.width > left - MARK_GAP);
        let top = y;
        for(let hit; hit = inWay.find(box => box.y < top + height + MARK_GAP && box.y + box.height > top - MARK_GAP);) top = hit.y - height - MARK_GAP - 1;
        if(top != y) mark.setAttribute("transform", `translate(0 ${top - y})`);
        system.top = Math.min(system.top, top + system.shift - MARK_GAP);
    }

    /* ===== Aufteilen auf den Bildschirm ===== */

    #layout(){
        if(this.#systems.length == 0 || this.#notes.clientHeight == 0) return;
        this.#finishSlide();
        const paper = this.#measure();
        if(this.#fit()) return;
        this.#notes.toggleAttribute("data-scroll", this.#isScrolling);
        const key = [this.#drawn, this.#view, this.#unit, this.#notes.clientWidth, this.#notes.clientHeight, this.#above].join();
        if(key != this.#screensKey) this.#screens = this.#view == "paper" ? this.#paperScreens(paper) : this.#split(0, this.#systems.length-1);
        this.#screensKey = key;

        if(!this.#isPaged) this.#layoutLine();
        else if(this.#isPlaying && !this.#isBrowsing) this.#layoutPlaying(paper);
        else if(this.#isScrolling) this.#layoutScrolling();
        else this.#layoutReading();
        this.#showBar();
    }

    /**
     * Legt fest, wie groß die Noten erscheinen
     * @returns {{columns:number, width:number, height:number, left:number}|null} Papierseiten in px
     */
    #measure(){
        const svg = this.#notes.querySelector(":scope > svg");
        const inner = svg.querySelector("svg");
        const {width, height} = inner.viewBox.baseVal;
        const style = getComputedStyle(this.#notes);
        const padding = parseFloat(style.paddingLeft);
        const space = this.#notes.clientWidth - padding - parseFloat(style.paddingRight);
        let paper = null;
        if(this.#view == "paper"){
            const full = this.#notes.clientHeight - 2*MARGIN;
            const fit = (columns) => Math.min((space - (columns-1)*PAPER_GAP)/columns, full/this.#ratio);
            // Zwei Seiten nebeneinander, wenn sie dabei kaum kleiner werden
            const columns = fit(2) > fit(1)*0.85 ? 2 : 1;
            // Beim Spielen ist immer die ganze Seite zu sehen
            const page = Math.floor(fit(columns)*(this.#isPlaying ? 1 : getZoom("paper")/100));
            const wide = columns*page + (columns-1)*PAPER_GAP;
            paper = {columns, width:page, height:page*this.#ratio, left:Math.max((space - wide)/2, 0), wide:Math.max(wide, space)};
            // Ausgeblendete Tonnamen oder Notizen können eine Seite höher machen als das Papier
            const tallest = Math.max(...this.#paperGroups().map(([first, last]) => this.#systems[last].bottom - this.#systems[first].top));
            const room = width*this.#ratio*this.#usable;
            this.#unit = page/width*Math.min(1, room/tallest);
        }else this.#unit = parseFloat(svg.getAttribute("width"))/width;
        inner.setAttribute("width", width*this.#unit);
        inner.setAttribute("height", height*this.#unit);
        svg.style.width = this.#view == "line" ? `${width*this.#unit}px` : paper ? `${paper.wide}px` : "100%";
        this.#notes.toggleAttribute("data-wide", Boolean(paper) && paper.wide > space + 1);
        const [x = 0, y = 0] = (svg.querySelector("g.page-margin").getAttribute("transform").match(/-?[\d.]+/g) ?? []).map(Number);
        this.#origin = {x:x*this.#unit, y:y*this.#unit};
        return paper;
    }

    /**
     * Ist eine einzige Partiturzeile höher als der Bildschirm, werden die Noten kleiner, bis sie ganz zu sehen ist
     * @returns {boolean} true = es wird neu gezeichnet
     */
    #fit(){
        const {musicSheet, options} = this.#engine;
        if(options.state != "idle") return false;
        if(this.#view == "paper") return this.#fitPaper();
        const zoom = getZoom()/100;
        const tallest = Math.max(...this.#systems.map(({top, bottom}) => bottom - top))*this.#unit/zoom/musicSheet.shrink;
        const wanted = Math.min(1, Math.max((this.#notes.clientHeight - this.#above - MARGIN)/tallest*0.98, MIN_SHRINK));
        // Kleine Unterschiede lohnen kein neues Umbrechen, zu groß darf es aber nicht sein
        if(wanted >= musicSheet.shrink*0.99 && wanted < musicSheet.shrink*1.06 || wanted == musicSheet.shrink) return false;
        if(this.#fitting > 2) return false;
        this.#fitting++;
        musicSheet.shrink = wanted;
        this.#engine.refresh();
        this.#fitting--;
        return true;
    }

    #systemOf(index){
        const position = this.#systems.findIndex(({to}) => index <= to);
        return position == -1 ? this.#systems.length-1 : position;
    }

    #screenOf(index){
        const position = this.#screens.findIndex(({to}) => index <= to);
        return position == -1 ? this.#screens.length-1 : position;
    }

    /** Rand über der obersten Zeile in px */
    get #above(){
        return this.#engine.options.state == "edit" ? WRITE_MARGIN : MARGIN;
    }

    /**
     * Verteilt Zeilen auf Bildschirme, auf jeden so viele wie möglich
     * @returns {Screen[]}
     */
    #split(begin, end){
        const height = this.#notes.clientHeight;
        const screens = [];
        for(let first = begin; first <= end;){
            const {top, from} = this.#systems[first];
            const bottomOf = (system) => (this.#systems[system].bottom - top)*this.#unit + this.#above + MARGIN;
            let last = first;
            while(last < end && bottomOf(last+1) <= height) last++;
            const lines = [];
            for(let system = first; system <= last; system++) lines.push({system, x:this.#origin.x, y:this.#above + (this.#systems[system].top - top)*this.#unit});
            screens.push({from, to:this.#systems[last].to, height:bottomOf(last), lines, sheets:[]});
            first = last+1;
        }
        return screens;
    }

    /** @returns {[number, number][]} erste und letzte Zeile von jeder Papierseite */
    #fitPaper(){
        const {musicSheet} = this.#engine;
        const {width} = this.#notes.querySelector(":scope > svg > svg").viewBox.baseVal;
        const tallest = Math.max(...this.#paperGroups().map(([first, last]) => this.#systems[last].bottom - this.#systems[first].top));
        const room = width*this.#ratio*this.#usable*musicSheet.paperShrink;
        const wanted = Math.min(1, Math.max(room/tallest, MIN_SHRINK));
        // Etwas zu hohe Seiten verkleinert #measure
        if(wanted >= musicSheet.paperShrink*0.97 || this.#fitting > 2) return false;
        this.#fitting++;
        musicSheet.paperShrink = wanted;
        this.#engine.refresh();
        this.#fitting--;
        return true;
    }

    #paperGroups(){
        const groups = this.#pages.map(() => []);
        this.#systems.forEach(({from}, system) => groups[this.#pageOf(from)].push(system));
        return groups.map(group => [group[0] ?? 0, group.at(-1) ?? 0]);
    }

    /** Maße der Seite aus der Datei, sonst A4 */
    get #paperSize(){
        return this.#engine.musicSheet.paperSize;
    }

    get #ratio(){
        return this.#paperSize ? this.#paperSize.height/this.#paperSize.width : PAPER_RATIO;
    }

    /** Anteil der Höhe zwischen den Rändern */
    get #usable(){
        const size = this.#paperSize;
        return size ? 1 - (size.top + size.bottom)/size.height : 1 - 2*PAPER_MARGIN;
    }

    /**
     * Höhe der Zeilen auf einer Papierseite in px. Stehen die Abstände in der Datei, gelten sie. Fehlen Stimmen oder
     * passt es so nicht, stehen die Zeilen so eng, wie Verovio sie setzt.
     */
    #paperLines([begin, last], width){
        const size = this.#paperSize;
        const height = width*this.#ratio;
        const stacked = [];
        for(let system = begin; system <= last; system++) stacked.push((size ? size.top/size.height : PAPER_MARGIN)*height + (this.#systems[system].top - this.#systems[begin].top)*this.#unit);
        if(!size || this.#engine.sheetData.instruments.some(({visible}) => !visible)) return stacked;

        const tenth = width/size.width;
        const gaps = new Map(size.systems);
        const placed = [];
        let end = size.top*tenth;
        let free = 0;
        for(let system = begin; system <= last; system++){
            const {elm, from, shift, top, bottom} = this.#systems[system];
            const lines = staffLines(elm);
            const gap = gaps.get(from);
            if(!lines || gap === undefined) return stacked;
            const above = (lines.first + shift - top)*this.#unit;
            // Hohe Noten und Text dürfen nicht in die Zeile darüber ragen
            const y = Math.max(end + gap*tenth - above, free);
            placed.push(y);
            end = y + (lines.last + shift - top)*this.#unit;
            free = y + (bottom - top)*this.#unit;
        }
        return free <= height ? placed : stacked;
    }

    /** @returns {Screen[]} je Bildschirm eine oder zwei ganze Papierseiten */
    #paperScreens({columns, width, height, left}){
        const groups = this.#paperGroups();
        const inset = (width - (this.#notes.querySelector(":scope > svg > svg").viewBox.baseVal.width)*this.#unit)/2;
        const screens = [];
        for(let first = 0; first < groups.length; first += columns){
            const lines = [];
            const sheets = [];
            const end = Math.min(first + columns, groups.length);
            for(let page = first; page < end; page++){
                const x = left + (page - first)*(width + PAPER_GAP);
                const heights = this.#paperLines(groups[page], width);
                // Über der ersten Zeile steht auf Papier der Titel
                sheets.push({x, y:MARGIN, page, title:page == 0 && heights[0] > height*0.07 ? heights[0] : 0});
                heights.forEach((y, index) => lines.push({system:groups[page][0] + index, x:x + inset + this.#origin.x, y:MARGIN + y}));
            }
            screens.push({from:this.#pages[first], to:(this.#pages[end] ?? this.#engine.measures.length) - 1, height:height + 2*MARGIN, lines, sheets, paper:{width, height}});
        }
        return screens;
    }

    /**
     * Zeigt Zeilen an ihrem Platz, alle anderen sind ausgeblendet und kosten den Browser keine Zeit
     * @param {{system:number, x:number, y:number}[]} lines
     * @param {number} height
     */
    #place(lines, height){
        const space = this.#notes.clientHeight;
        const places = new Map(lines.map(line => [line.system, line]));
        this.#systems.forEach((entry, system) => {
            const line = places.get(system);
            const [x, y] = line ? [(line.x - this.#origin.x)/this.#unit, (line.y - this.#origin.y)/this.#unit - entry.top] : [];
            // In der langen Zeile kommen die Takte einzeln, siehe #layoutLine
            if(this.#isPaged) this.#engine.musicSheet.show(entry.parts[0], Boolean(line));
            const placed = line ? `${x} ${y}` : "";
            if(placed === entry.placed) return;
            entry.placed = placed;
            entry.move = line ? [x, y] : null;
            if(line) entry.elm.setAttribute("transform", `translate(${placed})`);
        });
        this.#notes.querySelector(":scope > svg").style.height = `${Math.max(height, space)}px`;
        this.#placeInk();
    }

    /** Die Handschrift wandert mit ihrer Zeile */
    #placeInk(){
        for(const path of this.#notes.querySelectorAll("g.ink path")){
            const index = this.#indexOf.get(path.dataset.measure);
            const move = index === undefined ? null : this.#systems[this.#systemOf(index)]?.move;
            path.style.display = move ? "" : "none";
            if(move) path.setAttribute("transform", `translate(${move.join(" ")})`);
        }
    }

    /** Um wie viel die Zeile an einer Stelle auf dem Bildschirm verschoben ist, in Noteneinheiten */
    #shiftAt(clientX, clientY){
        const {left, top} = this.#notes.querySelector(":scope > svg").getBoundingClientRect();
        const [px, py] = [(clientX - left - this.#origin.x)/this.#unit, (clientY - top - this.#origin.y)/this.#unit];
        const width = this.#notes.querySelector(":scope > svg > svg").viewBox.baseVal.width;
        let best = [0, 0];
        let distance = Infinity;
        for(const {move, top, bottom} of this.#systems){
            if(!move) continue;
            const x = px - move[0];
            const y = py - move[1];
            // Zwei Seiten nebeneinander: Die Spalte zählt mehr als die Höhe
            const current = Math.max(-x, 0, x - width)*10 + Math.max(top - y, 0, y - bottom);
            if(current < distance){
                distance = current;
                best = move;
            }
        }
        return best;
    }

    /** @param {{x:number, y:number, page:number}[]} sheets */
    #showSheets(sheets){
        const key = sheets.map(({x, y, page}) => [x, y, page].join()).join("|") + this.#screens[0]?.paper?.width;
        if(this.#sheets.dataset.shown === key) return;
        this.#sheets.dataset.shown = key;
        const {width, height} = this.#screens[0]?.paper ?? {};
        const {sheetTitle, sheetComposer} = this.#engine.sheetData.htmlElm;
        const head = (space) => `<header style="height:${space}px; font-size:${width/50}px"><b>${escapeHtml(sheetTitle.textContent)}</b><small>${escapeHtml(sheetComposer.textContent)}</small></header>`;
        this.#sheets.innerHTML = sheets.map(({x, y, page, title}) => `<div style="left:${x}px; top:${y}px; width:${width}px; height:${height}px">${title ? head(title) : ""}<span>${page+1}</span></div>`).join("");
    }

    /** Eine lange Zeile, in der Höhe mittig. Beim Spielen schiebt die Engine sie weiter. */
    #layoutLine(){
        const {top, bottom} = this.#systems[0];
        const height = (bottom - top)*this.#unit;
        const space = this.#notes.clientHeight;
        this.#notes.toggleAttribute("data-tall", height > space);
        this.#place(this.#systems.map((_, system) => ({system, x:this.#origin.x, y:Math.max(MARGIN, (space - height)/2)})), height + 2*MARGIN);
        const key = `line ${this.#drawn} ${this.#unit} ${space}`;
        if(this.#layer.dataset.shown !== key){
            this.#layer.dataset.shown = key;
            this.#layer.innerHTML = "";
            this.#showHandles();
        }
        const {scrollLeft, clientWidth} = this.#notes;
        const rects = this.#measureRects();
        const middle = ({x, width}) => (x + width/2)*this.#unit;
        const from = Math.max(0, rects.findIndex(rect => middle(rect) >= scrollLeft));
        const last = rects.findLastIndex(rect => middle(rect) <= scrollLeft + clientWidth);
        // Auf der Seite liegen nur die Takte in der Nähe
        this.#systems[0].parts.forEach((part, index) => {
            const left = rects[index].x*this.#unit;
            this.#engine.musicSheet.show(part, left + rects[index].width*this.#unit > scrollLeft - clientWidth && left < scrollLeft + 2*clientWidth);
        });
        this.#shown = {from, to:Math.max(from, last)};
        if(!this.#isPlaying) this.#current = this.#target >= from && this.#target <= this.#shown.to ? this.#target : from;
    }

    /** Flächen der Takte in der langen Zeile, in Noteneinheiten */
    #measureRects(){
        if(this.#rects.drawn !== this.#drawn){
            const list = this.#engine.musicSheet.all(".bg_measure").map(rect => ({x:Number(rect.getAttribute("x")), width:Number(rect.getAttribute("width"))}));
            this.#rects = {drawn:this.#drawn, list};
        }
        return this.#rects.list;
    }

    /** Durchscrollen: alles untereinander, der Balken folgt der Stelle */
    #layoutScrolling(){
        const isPaper = this.#view == "paper";
        const lines = [];
        const sheets = [];
        let down = 0;
        this.#stack = this.#screens.map(screen => {
            const start = down;
            for(const line of screen.lines) lines.push({...line, y:line.y + start});
            for(const sheet of screen.sheets) sheets.push({...sheet, y:sheet.y + start});
            // Zeilen schließen direkt aneinander an, zwischen Papierseiten bleibt eine Lücke
            down += screen.height - (isPaper ? 0 : this.#above + MARGIN);
            return start;
        });
        this.#notes.toggleAttribute("data-tall", true);
        this.#lineTops = new Map(lines.map(({system, y}) => [system, y]));
        const space = this.#notes.clientHeight;
        const top = Math.min(this.#notes.scrollTop, Math.max(down + 2*MARGIN - space, 0));
        const bottom = top + space;
        // Auf der Seite liegen nur die Zeilen in der Nähe
        const near = lines.filter(({system, y}) => y < bottom + space && y + (this.#systems[system].bottom - this.#systems[system].top)*this.#unit > top - space);
        this.#place(near, down + 2*MARGIN);
        this.#showSheets(sheets);
        const key = `scroll ${near[0]?.system} ${near.at(-1)?.system} ${this.#screensKey}`;
        if(this.#layer.dataset.shown !== key){
            this.#layer.dataset.shown = key;
            this.#layer.innerHTML = "";
            this.#showHandles();
        }
        const middle = (system) => this.#lineTops.get(system) + (this.#systems[system].bottom - this.#systems[system].top)/2*this.#unit;
        const visible = this.#systems.map((_, system) => system).filter(system => middle(system) >= top && middle(system) <= bottom);
        const first = visible[0] ?? 0;
        const last = visible.at(-1) ?? first;
        this.#shown = {from:this.#systems[first].from, to:this.#systems[last].to};
        this.#screen = this.#screenOf(this.#shown.from);
        // Nach einem Sprung zählt der angesteuerte Takt, auch wenn darüber noch die vorige Seite endet
        this.#current = this.#target >= this.#shown.from && this.#target <= this.#shown.to ? this.#target : this.#shown.from;
    }

    /** Beim Durchscrollen an einen Takt springen, auf Papier an den Anfang seiner Seite */
    #scrollTo(index, behavior="smooth"){
        const top = this.#view == "paper" ? this.#stack[this.#screenOf(index)] : this.#lineTops.get(this.#systemOf(index)) - MARGIN;
        this.#notes.scrollTo({top, behavior});
    }

    /**
     * Lesen: Die Zeilen sind fest auf Bildschirme verteilt, wie beim Spielen. Beim Blättern kommt also keine doppelt vor,
     * auf dem letzten steht nur noch der Rest.
     */
    #layoutReading(){
        this.#screen = this.#screenOf(this.#current);
        const {from, to, lines, sheets, height} = this.#screens[this.#screen];
        this.#shown = {from, to};
        // Nur wenn eine einzelne Zeile nicht ganz auf den Bildschirm passt
        this.#notes.toggleAttribute("data-tall", height > this.#notes.clientHeight + 1);
        this.#place(lines, height);
        this.#showSheets(sheets);
        this.#layer.querySelector(".page-ahead")?.remove();
        this.#layer.dataset.shown = "";
        // Beim Blättern oben links anfangen
        if(!this.#notes.hasAttribute("data-tall") || this.#screen != this.#read) this.#notes.scrollTo(0, 0);
        this.#read = this.#screen;
        this.#showHandles();
    }

    /**
     * Spielen: Die Noten sind genauso groß wie beim Lesen. Sobald die untere Hälfte dran ist, stehen oben schon
     * die nächsten Zeilen. Bei zwei Papierseiten steht links die nächste, sobald rechts die untere Hälfte dran ist.
     */
    #layoutPlaying(paper){
        const active = this.#systemOf(this.#current);
        const {section} = this.#engine;
        // Auf Papier bleiben die Seiten ganz, sonst beginnt der erste Bildschirm mit dem gewählten Abschnitt
        const screens = !paper && section ? this.#split(this.#systemOf(section.from), this.#systemOf(section.to)) : this.#screens;
        const index = Math.max(0, screens.findLastIndex(({from}) => from <= this.#current));
        const {from, to, lines, sheets, height} = screens[index];
        const next = screens[index+1];
        this.#screen = index;
        this.#shown = {from, to};

        let shownLines = lines;
        let shownSheets = sheets;
        let ahead = null;
        const heightOf = (system) => (this.#systems[system].bottom - this.#systems[system].top)*this.#unit;
        if(next && paper?.columns == 2){
            const right = lines.filter(({x}) => x > lines[0].x);
            if(right.length > 0 && active >= right[Math.floor(right.length/2)].system){
                const newLines = next.lines.filter(({x}) => x == next.lines[0].x);
                shownLines = [...right, ...newLines];
                shownSheets = [next.sheets[0], sheets[1]];
                ahead = {left:sheets[0].x, top:sheets[0].y, width:paper.width, height:paper.height, system:newLines[0].system};
            }
        }else if(next && lines.length > 1){
            const half = lines[Math.floor(lines.length/2)];
            if(active >= half.system){
                // Oben hin passt vom nächsten Bildschirm nur so viel, wie dort frei wird
                const newLines = [];
                for(const line of next.lines){
                    if(line.y + heightOf(line.system) > half.y) break;
                    newLines.push(line);
                }
                if(newLines.length > 0){
                    shownLines = [...lines.filter(({system}) => system >= half.system), ...newLines];
                    const top = sheets[0]?.y ?? 0;
                    ahead = {left:sheets[0]?.x ?? 0, top, width:paper?.width, height:half.y - top, system:newLines[0].system};
                }
            }
        }

        this.#notes.toggleAttribute("data-tall", height > this.#notes.clientHeight + 1);
        const key = [...shownLines.map(({system, x, y}) => [system, x, y].join()), this.#unit, height, Boolean(ahead)].join("|");
        if(key === this.#layer.dataset.shown) return;
        this.#place(shownLines, height);
        this.#showSheets(shownSheets);
        this.#notes.scrollTop = 0;
        this.#layer.dataset.shown = key;
        this.#layer.innerHTML = ahead ? `<div class="page-ahead" style="left:${ahead.left}px; top:${ahead.top}px; width:${ahead.width ? `${ahead.width}px` : "100%"}; height:${ahead.height}px"><span>${escapeHtml(t("play.continues", {n:this.#engine.measures[this.#systems[ahead.system].from]?.n}))}</span></div>` : "";
    }

    /* ===== Stelle im Stück ===== */

    #follow(noteId){
        const note = this.#engine.musicSheet.byId(noteId);
        const measure = note?.closest("g.measure");
        const index = this.#indexOf.get(measure?.id);
        if(index === undefined) return;
        if(measure !== this.#now) this.#markNow(index);
        if(!this.#isPaged){
            // Die Note, die gerade dran ist, bleibt in der Mitte
            const x = Number(note.querySelector(".bg_note")?.getAttribute("x") ?? this.#measureRects()[index].x);
            this.#notes.scrollTo({left:this.#origin.x + x*this.#unit - this.#notes.clientWidth/2, behavior:"smooth"});
        }
        const isSame = this.#current == index;
        this.#current = index;
        if(!isSame || !this.#layer.dataset.shown) this.#layout();
    }

    /**
     * Blättert zu einem Takt
     * @param {number} index
     */
    goTo(index){
        if(this.#isMoving) return;
        this.#isBrowsing = this.#isPlaying;
        index = Math.min(Math.max(index, 0), this.#engine.measures.length-1);
        this.#target = index;
        if(!this.#isPaged) return this.#notes.scrollTo({left:this.#measureRects()[index].x*this.#unit - 24, behavior:"smooth"});
        if(this.#isScrolling) return this.#scrollTo(index);
        this.#current = index;
        this.#layout();
        this.#showDraft();
    }

    #turn(direction){
        if(this.#isMoving) return;
        this.#finishSlide();
        this.#browseWhilePaused();
        const {from, to} = this.#shown;
        const target = direction > 0 ? to + 1 : from - 1;
        // Im Konzert geht es am Ende mit dem nächsten Stück weiter
        if(target < 0 || target >= this.#engine.measures.length) return this.#isPlaying ? undefined : this.#neighbour(direction)?.click();
        if(!this.#isPaged || (this.#isScrolling && direction < 0 && this.#view != "paper")){
            const {clientWidth, clientHeight} = this.#notes;
            return this.#notes.scrollBy({[this.#isPaged ? "top" : "left"]:direction*0.85*(this.#isPaged ? clientHeight : clientWidth), behavior:"smooth"});
        }
        if(this.#isScrolling) return this.goTo(target);
        this.#beginSlide();
        this.#endSlide(direction);
    }

    /** Mausrad und zwei Finger auf dem Trackpad, egal ob hoch und runter oder zur Seite */
    #initWheel(){
        /** Strecke der laufenden Bewegung. Nach dem Blättern rollt das Trackpad noch nach, das zählt nicht noch einmal */
        const gesture = {last:0, way:0, turnedAt:-Infinity, isDone:false};
        this.#notes.addEventListener("wheel", (e) => {
            if(this.#isMoving || e.ctrlKey) return;
            const isSideways = Math.abs(e.deltaX) > Math.abs(e.deltaY);
            const delta = (isSideways ? e.deltaX : e.deltaY)*(e.deltaMode == 1 ? 16 : 1);
            if(!this.#isPaged){
                // Eine lange Zeile: zur Seite scrollt der Browser selbst
                if(isSideways) return;
                e.preventDefault();
                this.#notes.scrollLeft += delta;
                return;
            }
            if(this.#notes.hasAttribute("data-wide") || (this.#notes.hasAttribute("data-tall") && (!isSideways || this.#isScrolling))) return;
            e.preventDefault();
            // Ein Mausrad rastet in festen Stufen ein und rollt nicht nach
            const isWheel = !isSideways && Math.abs(e.deltaY) >= 40 && e.wheelDeltaY % 120 == 0;
            if(e.timeStamp - gesture.last > 150 || (isWheel && gesture.isDone && e.timeStamp - gesture.turnedAt > 350)) Object.assign(gesture, {way:0, isDone:false});
            gesture.last = e.timeStamp;
            if(gesture.isDone) return;
            gesture.way += delta;
            if(Math.abs(gesture.way) < 40) return;
            Object.assign(gesture, {isDone:true, turnedAt:e.timeStamp});
            this.#turn(Math.sign(gesture.way));
        }, {passive:false});
    }

    /** Beim Spielen stehen oben oft schon die nächsten Zeilen, zum Blättern liegen sie wieder wie beim Lesen */
    #browseWhilePaused(){
        if(!this.#isPlaying || this.#isBrowsing) return;
        this.#isBrowsing = true;
        this.#layout();
    }

    /* ===== Zur Seite schieben ===== */

    /** Legt die Bildschirme davor und danach links und rechts daneben */
    #beginSlide(){
        const width = this.#notes.clientWidth;
        const lines = [];
        const sheets = [];
        for(const direction of [-1, 0, 1]){
            const screen = this.#screens[this.#screen + direction];
            for(const line of screen?.lines ?? []) lines.push({...line, x:line.x + direction*width});
            for(const sheet of screen?.sheets ?? []) sheets.push({...sheet, x:sheet.x + direction*width});
        }
        this.#place(lines, this.#notes.clientHeight);
        this.#showSheets(sheets);
        this.#slide = {
            width,
            elms:[this.#notes.querySelector(":scope > svg"), this.#layer, this.#sheets],
            // Wohin es in jede Richtung geht, undefined = dort ist Schluss
            targets:{[-1]:this.#screens[this.#screen-1], 1:this.#screens[this.#screen+1]},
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
        if(slide.target) this.#current = this.#target = slide.target.from;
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

    #showBar(){
        const {measures} = this.#engine;
        if(measures.length == 0) return;
        // Vor dem Start und bei Pause der Takt, bei dem es losgeht
        this.#showWhere(this.#isMoving ? this.#current : this.#engine.position);
        this.#elm.querySelector(".play-where").disabled = this.#isPlaying;

        const strip = this.#elm.querySelector(".strip-pages");
        const key = this.#pages.join();
        if(strip.dataset.pages !== key){
            strip.dataset.pages = key;
            strip.toggleAttribute("data-many", this.#pages.length > MANY_PAGES);
            this.#elm.querySelector(".play-strip").toggleAttribute("data-long", this.#isLong);
            strip.innerHTML = this.#pages.map((start, index) => `
                <button data-page="${index}" style="flex-grow:${(this.#pages[index+1] ?? measures.length) - start}" aria-label="${escapeHtml(t("play.page_from", {n:index+1, measure:measures[start]?.n ?? ""}))}"><i></i><b>${index+1}</b></button>`).join("");
        }
        this.#showLabels(strip);
        this.#showScreens(strip);
        const view = this.#elm.querySelector(".strip-view");
        view.hidden = this.#systems.length == 0;
        if(!view.hidden){
            const left = this.#stripX(this.#shown.from);
            view.style.left = `${left - 3}px`;
            view.style.width = `${this.#stripX(this.#shown.to, true) - left + 6}px`;
        }
        const page = this.#pageOf(this.#current);
        [...strip.children].forEach((button, index) => {
            button.toggleAttribute("data-current", index == page);
            button.disabled = this.#isMoving;
        });
        this.#showMarks();
        this.#showScores(strip);
    }

    /** Im Feedback bekommt jeder Takt im Balken die Farbe seiner Bewertung */
    #showScores(strip){
        const isReview = this.#engine.options.state == "review";
        [...strip.children].forEach((button, page) => {
            const tile = button.querySelector("i");
            if(!isReview) return tile.style.removeProperty("background");
            const list = this.#engine.measures.slice(this.#pages[page], this.#pages[page+1]);
            const stops = list.map(({id}, index) => `var(--score-${this.#engine.scoreOf(id) ?? "none"}) ${index/list.length*100}% ${(index + 1)/list.length*100}%`);
            tile.style.background = `linear-gradient(to right, ${stops.join(", ")})`;
        });
    }

    /** „Takt 5“ und darunter „Seite 2“ */
    #showWhere(index){
        const where = this.#elm.querySelector(".play-where");
        where.querySelector("strong").textContent = t("play.measure", {n:this.#engine.measures[index]?.n ?? ""});
        where.querySelector("small").textContent = t("play.page", {n:this.#pageOf(index)+1});
    }

    /** Bei vielen Seiten ein durchgehender Balken statt einzelner Kästchen */
    get #isLong(){
        return this.#pages.length > LONG_PAGES;
    }

    /** Einzelne Seitenzahlen unter dem durchgehenden Balken: 1, 25, 50 … */
    #showLabels(strip){
        const labels = this.#elm.querySelector(".strip-labels");
        const amount = this.#pages.length;
        const key = this.#isLong ? `${strip.dataset.pages} ${strip.clientWidth}` : "";
        if(labels.dataset.shown === key) return;
        labels.dataset.shown = key;
        if(!this.#isLong) return labels.replaceChildren();
        const step = [5, 10, 20, 25, 50, 100, 200, 500].find(step => amount/step*LABEL_PX <= strip.clientWidth) ?? 1000;
        const pages = [1];
        for(let page = step; page <= amount; page += step) if(page > 1 + step/3) pages.push(page);
        labels.innerHTML = pages.map(page => `<span style="left:${this.#stripX(this.#pages[page-1])}px">${page}</span>`).join("");
    }

    /** Gestrichelte Linien im Balken: hier fängt ein neuer Bildschirm an */
    #showScreens(strip){
        const {measures} = this.#engine;
        const starts = this.#view == "auto" ? this.#screens.map(({from}) => from) : [];
        const key = `${strip.dataset.pages}|${starts.join()}`;
        if(strip.dataset.screens === key) return;
        strip.dataset.screens = key;
        strip.querySelectorAll("u").forEach(line => line.remove());
        if(this.#pages.length > MANY_PAGES) return;
        for(const start of starts){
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
        if(this.#isLong){
            const strip = this.#elm.querySelector(".strip-pages");
            return strip.offsetLeft + strip.clientWidth*(index + (atEnd ? 1 : 0))/this.#engine.measures.length;
        }
        const page = this.#pageOf(index);
        const tile = this.#elm.querySelectorAll("[data-page]")[page];
        const amount = (this.#pages[page+1] ?? this.#engine.measures.length) - this.#pages[page];
        return tile.offsetLeft + tile.offsetWidth*(index - this.#pages[page] + (atEnd ? 1 : 0))/amount;
    }

    /** Takt an einer Stelle vom Balken (Bildschirmkoordinate) */
    #stripMeasure(clientX){
        if(this.#isLong){
            const {left, width} = this.#elm.querySelector(".strip-pages").getBoundingClientRect();
            const {length} = this.#engine.measures;
            return Math.min(Math.max(Math.floor((clientX - left)/width*length), 0), length-1);
        }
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
            if(!name && this.#isLong && !this.#isMoving) return this.#browse(e);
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

    /** Im langen Balken lässt sich die Stelle ziehen, ein Tipp auf eine einzelne Seite wäre zu fummelig */
    #browse(e){
        e.preventDefault();
        let target = this.#stripMeasure(e.clientX);
        this.#showHint(target);
        const move = ({clientX}) => {
            target = this.#stripMeasure(clientX);
            this.#showHint(target);
        };
        const end = ({type}) => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", end);
            window.removeEventListener("pointercancel", end);
            this.#showHint(null);
            if(type == "pointerup") this.goTo(target);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", end);
        window.addEventListener("pointercancel", end);
    }

    /** Taktzahl anzeigen, solange etwas gezogen wird, im langen Balken direkt über dem Finger */
    #showHint(index){
        const hint = this.#elm.querySelector(".strip-hint");
        hint.hidden = index === null || !this.#isLong;
        if(index === null) return this.#showBar();
        this.#showWhere(index);
        if(hint.hidden) return;
        hint.textContent = `${t("play.page", {n:this.#pageOf(index)+1})}, ${t("play.measure", {n:this.#engine.measures[index].n})}`;
        const half = hint.offsetWidth/2;
        const {left} = this.#elm.querySelector(".play-strip").getBoundingClientRect();
        hint.style.left = `${Math.min(Math.max(this.#stripX(index), half + 8 - left), innerWidth - left - half - 8)}px`;
    }

    #onCursor(index){
        // Am Anfang versteht sich der Zeiger von selbst
        this.#markNow(this.#isPlaying || index != this.#range.from ? index : null);
        this.#isBrowsing = false;
        if(this.#isPlaying) this.#current = index;
        else if(!this.#isVisible(index)) return this.goTo(index);
        this.#layout();
    }

    #isVisible(index){
        return index >= this.#shown.from && index <= this.#shown.to;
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
                    const paper = await this.#engine.openPaper();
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
        this.#systems.flatMap(({measures}) => measures).forEach(measure => {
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
        const area = this.#rectOf(id);
        if(!area?.isConnected) return;
        const rect = area.getBoundingClientRect();
        const box = this.#notes.getBoundingClientRect();
        const handle = document.createElement("div");
        handle.className = "section-handle";
        handle.style.left = `${(name == "from" ? rect.left : rect.right) - box.left + this.#notes.scrollLeft}px`;
        handle.style.top = `${rect.top + rect.height/2 - box.top + this.#notes.scrollTop}px`;
        handle.addEventListener("pointerdown", (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.#dragHandle(name, e);
        });
        // Der Tipp auf den Punkt soll nicht noch die Note darunter treffen
        handle.addEventListener("click", (e) => e.stopPropagation());
        this.#layer.append(handle);
    }

    /**
     * Zieht den Punkt am Anfang oder Ende. Am Rand gehalten, blättert es von selbst weiter.
     * @param {"from"|"to"} name
     * @param {PointerEvent} start
     */
    #dragHandle(name, {clientX, clientY}){
        const wasChoosing = Boolean(this.#draft);
        this.#draft = {...this.#range};
        const other = name == "from" ? "to" : "from";
        let point = {clientX, clientY};
        let edgeSince = null;
        let timer = null;

        const update = () => {
            const measure = document.elementsFromPoint(point.clientX, point.clientY).map(elm => elm.closest("g.measure")).find(Boolean);
            const index = this.#indexOf.get(measure?.id);
            if(index === undefined) return;
            const {[name]:own, [other]:fixed} = this.#draft;
            const next = name == "from" ? Math.min(index, fixed) : Math.max(index, fixed);
            if(next === own) return;
            this.#draft[name] = next;
            this.#showDraft();
            this.#showMarks();
        };
        const edge = () => {
            const {left, right, top, bottom} = this.#notes.getBoundingClientRect();
            const down = point.clientY > bottom - EDGE_PX ? 1 : point.clientY < top + EDGE_PX/2 ? -1 : 0;
            if(this.#isScrolling) return down;
            return point.clientX > Math.min(right, innerWidth) - EDGE_PX ? 1 : point.clientX < Math.max(left, 0) + EDGE_PX/2 ? -1 : this.#isPaged ? down : 0;
        };
        const watch = () => {
            const direction = edge();
            if(!direction){
                edgeSince = null;
                return;
            }
            if(this.#isScrolling || !this.#isPaged){
                this.#notes.scrollBy({[this.#isPaged ? "top" : "left"]:direction*12});
                update();
                return;
            }
            const now = performance.now();
            edgeSince ??= now;
            if(now - edgeSince < EDGE_MS || !this.#screens[this.#screen + direction]) return;
            // Danach gleich noch einmal warten, so geht es Seite für Seite weiter
            edgeSince = now + 200;
            this.#turn(direction);
            setTimeout(update, 320);
        };
        const move = (e) => {
            point = {clientX:e.clientX, clientY:e.clientY};
            update();
        };
        // Der Punkt wird beim Ziehen neu gesetzt, deshalb hängt das Ziehen am Fenster
        const end = () => {
            clearInterval(timer);
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", end);
            window.removeEventListener("pointercancel", end);
            this.#finishSlide();
            const draft = this.#draft;
            if(!wasChoosing) this.#draft = null;
            this.#commit(draft, draft[name]);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", end);
        window.addEventListener("pointercancel", end);
        timer = setInterval(watch, 30);
    }

    /** Lange auf einen Takt drücken, am Rechner die rechte Maustaste: Menü für Anfang und Ende */
    #initHold(){
        let timer = null;
        let start = null;
        // Das Loslassen nach dem Halten zählt nicht als Tipp
        let isHeld = false;
        const cancel = () => clearTimeout(timer);
        const open = (target, x, y) => {
            cancel();
            const index = this.#indexOf.get(target.closest?.("g.measure")?.id);
            if(index === undefined || this.#engine.options.state != "idle" || document.querySelector(".popup-menu")) return;
            const {from, to} = this.#range;
            const last = this.#engine.measures.length-1;
            const anchor = {closest:() => null, getBoundingClientRect:() => new DOMRect(x, y, 0, 0)};
            openMenu(anchor, [
                {icon:"start", label:t("play.from_here"), action:() => this.#commit({from:index, to:to < index ? last : to}, index)},
                {icon:"keyboard_tab", label:t("play.until_here"), action:() => this.#commit({from:from > index ? 0 : from, to:index}, index)},
                {icon:"crop_free", label:t("play.only_here"), action:() => this.#commit({from:index, to:index}, index)}
            ], {title:t("play.measure", {n:this.#engine.measures[index].n}), isHeld:true});
        };
        this.#notes.addEventListener("pointerdown", (e) => {
            cancel();
            isHeld = false;
            if(!e.isPrimary || e.button !== 0 || this.#engine.options.state != "idle" || e.target.closest(".section-handle")) return;
            start = {x:e.clientX, y:e.clientY};
            timer = setTimeout(() => {
                isHeld = true;
                open(e.target, e.clientX, e.clientY);
            }, HOLD_MS);
        });
        window.addEventListener("pointermove", (e) => {if(start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancel()});
        window.addEventListener("pointerup", cancel);
        window.addEventListener("pointercancel", cancel);
        this.#notes.addEventListener("scroll", cancel);
        this.#notes.addEventListener("contextmenu", (e) => {
            if(this.#engine.options.state != "idle") return;
            e.preventDefault();
            open(e.target, e.clientX, e.clientY);
        });
        // Beim Loslassen soll nicht noch die Note darunter angespielt werden
        document.addEventListener("click", (e) => {
            if(isHeld && this.#notes.contains(e.target)) e.stopPropagation();
        }, {capture:true});
    }

    /* ===== Bedienen ===== */

    #onState(){
        const {state} = this.#engine.options;
        const wasRunning = ["running", "waiting"].includes(this.#elm.dataset.state);
        const wasOpen = wasRunning || this.#elm.dataset.state == "paused";
        this.#elm.dataset.state = state;
        // Beim Üben mit Warten wechselt das ständig hin und her
        if(wasRunning && ["running", "waiting"].includes(state)) return;
        this.#isBrowsing = false;
        clearTimeout(this.#tapTimer);
        if(state != "idle") this.#endSection();
        if(!this.#isPlaying){
            this.#markNow(null);
            // Stopp springt zurück an den Anfang
            if(wasOpen) this.#current = this.#target = this.#engine.position;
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
        // Der Titel bleibt einzeilig, darunter steht nur in der Probe etwas
        this.#elm.querySelector(".play-top small").textContent = session ? t("play.session_with", {title:session.title, n:session.count}) : "";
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
        // Im Feedback direkt zum angetippten Takt, sonst zum Anfang der Seite
        if(page && !this.#isLong) return this.goTo(this.#engine.options.state == "review" ? this.#stripMeasure(e.clientX) : this.#pages[page]);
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
            clearTimeout(this.#tapTimer);
            e.stopPropagation();
            if(this.#isPlaying) this.#open(!this.#elm.hasAttribute("data-open"), state != "paused");
            else document.body.toggleAttribute("data-focus");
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
            if(e.button !== 0 || drawing || !this.#isPaged || this.#notes.hasAttribute("data-wide") || this.#isMoving || this.#isScrolling) return;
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
                this.#browseWhilePaused();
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
            if(isFar && isEnd && !this.#isPlaying) this.#neighbour(direction)?.click();
        });
        window.addEventListener("pointercancel", (e) => {if(e.pointerId === start?.id) reset()});
    }

    #initNotes(){
        this.#notes.addEventListener("click", (e) => {
            const {state} = this.#engine.options;
            if(state != "idle" && state != "paused") return;
            const {from, to} = this.#range;
            const index = this.#indexOf.get(e.target.closest("g.measure")?.id);
            if(index === undefined || index < from || index > to) return;
            if(state == "paused"){
                // Ein Doppeltipp blendet nur die Leiste oben ein und aus, deshalb erst kurz abwarten
                e.stopPropagation();
                clearTimeout(this.#tapTimer);
                this.#tapTimer = setTimeout(() => {if(this.#engine.options.state == "paused") this.#player().seek(index)}, DOUBLE_MS);
            // Ein Tipp auf eine Note setzt den Zeiger auf ihren Takt, die Engine spielt sie kurz an
            }else if(e.target.closest(".note, .rest")) this.#player().seek(index);
        }, {capture:true});

        let isWaiting = false;
        this.#notes.addEventListener("scroll", () => {
            if((!this.#isScrolling && this.#isPaged) || isWaiting) return;
            isWaiting = true;
            requestAnimationFrame(() => {
                isWaiting = false;
                if(this.#isScrolling || !this.#isPaged) this.#layout();
            });
        });

        this.#initSwipe();
        initPinch(this.#notes, {
            canStart:() => this.#engine.options.state != "edit" && !(this.#isPlaying && this.#view == "paper"),
            onStart:() => {
                if(this.#slide) this.#endSlide(0);
            },
            getZoom:() => getZoom(this.#view),
            step:() => zoomStep(this.#view),
            setZoom:(zoom) => {
                setZoom(zoom, this.#view);
                this.#engine.dispatchEvent(new CustomEvent("zoom"));
            }
        });
        this.#initWheel();
        // Auch Fußpedale zum Blättern melden sich als Tastatur
        document.addEventListener("keydown", (e) => {
            if(e.target.closest?.("input, select, textarea, dialog, #inkTools, [data-mark]") || document.querySelector("dialog[open]:not(#notification_wrapper)")) return;
            const direction = {ArrowRight:1, ArrowDown:1, PageDown:1, ArrowLeft:-1, ArrowUp:-1, PageUp:-1}[e.key];
            if(!direction || this.#isMoving) return;
            e.preventDefault();
            this.#turn(direction);
        });
    }
}
