import { MusicSheet } from "./music_sheet.js";
import { MicAnalyser } from "./music_mic_analyser.js";
import { MusicDB } from "./music_db.js";
import { showBanner } from "../libs/wuefl-libs/banner/banner.js";
import {userDialog} from "./dialog.js";
import { SelectPicker } from "../libs/wuefl-libs/selectpicker/selectpicker.js"
import { midiInstumentTable } from "./music_metadata_extender.js";
import Soundfont from "./libs/soundfont-player.min.js"
import {getView, setView} from "./page_view.js";
import {t} from "./i18n.js";
import {infoButton} from "./info.js";
import {getTuning, tuningCents} from "./tuning.js";
import {MusicDiagrams} from "./music_digramms.js";
import {WrongNote} from "./wrong_note.js";
import {BackgroundVoices} from "./background_voices.js";
import {readParts, splitInstruments, hideVoices, markOthers, markOtherSigns, voiceName} from "./voice_parts.js";
import {FileHelper} from "./music_metadata_extender.js";
import {readPaperSize} from "./paper_size.js";
import {PaperPages} from "./paper_pages.js";
import {Speaker} from "./speaker.js";
import {getEmphasis} from "./emphasis.js";
import {findSingers, SINGING} from "./singing.js";
import {ScreenWakeLock} from "./wake_lock.js";
import {composerName, escapeHtml} from "./utils.js";
import { mergeRun } from "./practice.js";
import { InkLayer } from "./ink.js";
import * as Types from "./types.js";

/** So viel früher als sie erklingen, werden Töne an das Audiosystem übergeben */
const AHEAD_MS = 500;
/** Zählt hoch, wenn sich die Aufteilung auf Papierseiten ändert */
const PAPER_VERSION = 3;
/** Größe der Zeilen in %, die in den Einstellungen vom Stück als kleiner gewählt sind */
const SMALL_STAFF = 70;
const STAFF_LIMITS = [40, 100];
/** Mehr Verzögerung wird nicht ausgeglichen, dann ist die Angabe vom Browser unglaubwürdig */
const MAX_LATENCY_MS = 350;
/** Länger wartet der Start nicht auf die Klänge */
const SOUNDS_MS = 8000;

/**
 * Meldet Änderungen als Events: "sheet" (Stück geladen), "state" (Zustand),
 * "section" (Abschnitt), "bpm" (Tempo von Hand geändert), "sound" (Vorspielen an oder aus), "stats" (Ergebnis je Takt) und "finished" (Durchgang beendet).
 */
export class MusicEngine extends EventTarget{
    /**
     * @type {{sound:Boolean, analyse:Boolean, state:"idle"|"running"|"paused"|"waiting"|"review"|"edit", playIndex:number, edit:boolean, load:boolean, listinigQualityMs:number, centOptions:{analyseRadius:number,yellowRadius:number, greenRadius:number}}}
     */
    options = {sound:false, analyse:true, together:false, state:"idle", view:"auto", playIndex:0, edit:false, load:true, loadingScreen:[], centOptions:{analyseRadius:75, yellowRadius:25, greenRadius:10}, listinigQualityMs:25}
    /** Hält beim Spielen den Bildschirm an */
    #wakeLock = new ScreenWakeLock();

    #defaultOptions = {mode:"normal", bpm:120, defaultBPM:120, firstOpen:true, skipRest:"auto", noteAnalyse:"declining", showNoteNames:[], showNoteDiagramsOnAnalyse:false, showNoteDiagramOnTab:false, showReview:true, showStageNotes:false};

    /** Bereits geladene Klänge nach Name */
    #sounds = {};
    /** @type {Set<number>} Stimmen, die nach Gesang statt nach Klavier klingen */
    #singers = new Set();

    /** @type {Map<string, number>} Ergebnis je Takt vom letzten Durchgang */
    lastRun = new Map();
    /** Zwei Stimmen in einer Zeile: zu wem welche Note gehört. source = Noten, aus denen das gelesen wurde */
    #voiceParts = {source:null, lines:[], unsure:new Set(), staffs:new Set(), parts:new Map()};
    /** @type {Map<number|string, GainNode>} Regler von jeder Stimme (Instrument-Id), dazu je Zeile mit zwei Stimmen einer für gemeinsame Noten */
    #voiceGains = new Map();
    /** Ausgeblendete Stimmen, die man trotzdem hört */
    #background = new BackgroundVoices();
    /** Ausgabe mit fester Uhr, siehe speaker.js */
    #speaker = null;
    /** @type {Promise<void>} Erledigt, sobald die Klänge geladen sind */
    #soundsReady = Promise.resolve();
    /** Zeitstempel-Index, dessen Töne schon übergeben sind */
    #prepared = null;
    #prepareTimer = null;
    /** Unterschied zwischen Audio-Uhr und performance.now in ms */
    #clock = null;
    #isCounting = false;
    /** @type {PaperPages|null} */
    #paper = null;

    /** Zeitpunkt (performance.now), an dem der nächste Schritt fällig ist */
    #nextStepAt = 0;

    /** @type {Object<string, {sum:number, count:number}>} Ergebnis vom laufenden Durchgang je Takt-Id */
    #run = {};
    /** Schon bewertete Noten in diesem Durchgang: Id → Punkte */
    #scored = new Map();
    /** Ton, der zuletzt dran war, er darf noch nachklingen */
    #lastPitch = null;

    /** @type {number|null} Zeitstempel-Index, an dem der Abschnitt endet */
    /** Takt vom Zeiger (Index) */
    #position = 0;
    /** Takt zu jeder Note und Pause */
    #measureOf = new Map();
    #endIndex = null;

    /** @type {{from:number, to:number}|null} Gewählter Abschnitt (Taktindex) */
    section = null;

    /** @type {{id:string, n:string}[]} Alle Takte vom aktiven Stück */
    measures = [];

    /** Modus, solange ein Konzert läuft, sonst null */
    #concertMode = null;
    /** Laufender Timer für Vorzählen bzw. nächsten Schritt */
    #stepTimer = null;

    /**
     * @type {{
     *  htmlElm: {appContent:HTMLElement, sheetNotes:HTMLElement, sheetScore:HTMLElement, sheetTitle:HTMLElement, sheetComposer:HTMLElement, sheetBPM:HTMLInputElement, sheetSettings:HTMLInputElement, micGraphElm:HTMLCanvasElement, sheetEdit:HTMLElement, noteDiagrams:HTMLElement, legend:HTMLElement, sheetCloseReview:HTMLElement}, 
     *  style: {noAnalyseCSS:HTMLElement, notesValidationCss: HTMLElement},
     *  score:{value:number, scoresSum:number, scoresAmount:number}, 
     *  finished:boolean, 
     *  sheetId:number,
     *  options:Types.UserOptions,
     *  instruments: Types.Instrument[],
     *  staffInstrumentMap: {<number>:Types.Instrument, internal:{<number>:number}},
     *  noteAnnotations:{id:string, text:string}[],
     *  pageLoaded:boolean,
     *  intervallAnalyse: string|null,
     *  skipOptions:{{skipStart:skipEnd}},
     * }}
     */
    sheetData = {
        htmlElm:{
            appContent:document.querySelector(".app_content"),
            sheetScore:document.querySelector(".sheet_score"),
            sheetTitle:document.querySelector(".sheet_title"),
            sheetComposer:document.querySelector(".sheet_composer"),
            sheetBPM:document.querySelector("#sheet_bpm"),
            sheetSettings:document.querySelector("#sheet_settings"),
            sheetEdit:document.querySelector("#sheet_edit"),
            micGraphElm:null,
            noteDiagrams:document.querySelector("#noteDiagrams"),
            legend:document.querySelector("#legend"),
            sheetCloseReview: document.querySelector("#sheet_close_review")
        },
        style:{
            noAnalyseCSS:document.querySelector(".no_analyse_css"),
            notesValidationCss:document.querySelector(".notes_validation_css"),
        }, 
        score:{scoresSum:0, scoresAmount:0, value:0},
        finished:false, 
        sheetId:null,
        options:{...this.#defaultOptions},
        instruments: [],
        noteAnnotations:[],
        staffInstrumentMap : {},
        pageLoaded: false,
        skipOptions: [],
        intervallAnalyse:null
    };

    /**
     * @type {{
     *  activeNotes: Types.Note[],
     *  activeNotesMap:Object<number,Types.Note>,
     *  timestamps: {on:string[]|null, off:string[]|null, tstamp:number}[],
     *  activeRests:string[],
     *  previewNotes:string[],
     *  skipRests:Object<number, number>,
     *  instrumentFontByStaff: Object<string, Soundfont>,
     *  noteDiagramMap: Object<string, SVGElement>
     * }}
     */
    musicData = {activeNotes:[], activeNotesMap:{}, timestamps:[], activeRests:[], previewNotes:[], skipRests:[], instrumentFontByStaff:{}, noteDiagramMap:{}};

    /**
     * Eine MusicEngine wird erstellt.
     * @param {String|HTMLElement} sheetElm 
     * @param {String} micGraphElm
     * @param {*} options
     */
    constructor(sheetElm, micGraphElm, options){
        super();

        /**
         * @type {MusicSheet}
         */
        this.musicSheet = new MusicSheet(sheetElm);
        this.sheetData.htmlElm.sheetNotes = sheetElm;
        this.sheetData.htmlElm.micGraphElm= micGraphElm;
        
        this.db_helper = new MusicDB();

        /** Handschrift auf den Noten */
        this.ink = new InkLayer(sheetElm, {
            measures:() => this.musicSheet.systems,
            staffMap:() => this.sheetData.staffInstrumentMap.internal,
            onChange:(strokes) => {
                this.db_helper.updateSheet(this.sheetData.sheetId, sheet => {sheet.ink = strokes});
                this.dispatchEvent(new CustomEvent("ink"));
            }
        });
        this.musicSheet.onRender = () => {
            this.#measureOf = new Map();
            this.ink.draw();
            this.dispatchEvent(new CustomEvent("render"));
        };
	}

    /**
     * Richtet Ton, Mikrofon und Bedienelemente ein und lädt das aktive Stück.
     * @param {{allowEmpty?:boolean}} [param0] Ohne Stück starten (Gemeinsame Probe)
     */
	async init({allowEmpty=false}={}){
        // Ohne ausgewähltes Stück (z.B. app.html direkt geöffnet) zurück zur Übersicht
        const hasSheet = Boolean(await this.db_helper.getActiveSheetMetaData());
        if(!hasSheet && !allowEmpty){
            window.location.replace("index.html");
            return;
        }

        // Mit großem Puffer reißt der Ton nicht ab, wenn das Gerät kurz beschäftigt ist. Die Verzögerung gleicht #audioTime aus.
        this.audioCTX = new AudioContext({latencyHint:"playback"});
        this.#speaker = new Speaker(this.audioCTX);

        this.micAnalyser = new MicAnalyser(this.audioCTX, this.sheetData.htmlElm.micGraphElm, {listinigQualityMs:this.options.listinigQualityMs, centVarianceAnalyse:this.options.centOptions.analyseRadius});
        this.diagramHelper = new MusicDiagrams();
        this.wrongNote = new WrongNote();

        if (navigator.maxTouchPoints > 1 && (/iPad|iPhone|iPod|MacIntel/.test(navigator.userAgent)||/iPad|iPhone|iPod|MacIntel/.test(navigator.platform))) {
            showBanner(t("play.apple_sound"), "warning", 5000);
        }

        this.sheetData.htmlElm.legend.innerHTML = `
            <li data-score="good">${t("play.score_good")}</li>
            <li data-score="okay">${t("play.score_okay")}</li>
            <li data-score="bad">${t("play.score_bad")}</li>
            ${infoButton("legend")}`;

		this.sheetData.htmlElm.sheetBPM.addEventListener("change", async(e)=>{
            await this.setBPM(parseInt(this.sheetData.htmlElm.sheetBPM.value) || this.sheetData.options.defaultBPM);
            await this.db_helper.setSheetOptions(this.sheetData.sheetId, this.sheetData.options);
            this.dispatchEvent(new CustomEvent("bpm", {detail:this.sheetData.options.bpm}));
        });
        this.sheetData.htmlElm.sheetSettings.addEventListener("click", ()=>{this.settings()});

		this.sheetData.htmlElm.sheetNotes.addEventListener("click", this.#noteTab.bind(this));
		this.sheetData.htmlElm.sheetEdit.addEventListener("click", () => {
            if(this.options.state != "edit"){
                this.#setState("edit");
                showBanner(t("play.edit_on"), "info", 3000);
            }else{
                this.#setState("idle");
                showBanner(t("play.edit_off"), "info", 3000);
            }
        });

        this.sheetData.htmlElm.sheetCloseReview.addEventListener("click", () => {
            this.closeReview();
        })

        this.#fitToWidth();
        if(hasSheet) await this.loadSheet();
    }

    /**
     * Bricht die Noten neu um, wenn sich die Breite ändert (Drehen, Fenster, Werkzeugleiste)
     */
    #fitToWidth(){
        let width = this.sheetData.htmlElm.sheetNotes.clientWidth;
        let timer = null;
        new ResizeObserver(() => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                const current = this.sheetData.htmlElm.sheetNotes.clientWidth;
                if(current == width || !this.musicSheet.verovioToolkit) return;
                width = current;
                // In einer Zeile und auf Papierseiten hängt der Umbruch nicht am Bildschirm
                if(this.options.view == "auto") this.refresh();
            }, 200);
        }).observe(this.sheetData.htmlElm.sheetNotes);
    }

    get #isPlaying(){
        return ["running", "waiting", "paused"].includes(this.options.state);
    }

    /** Bricht die Noten neu um, wenn sich an der Größe etwas geändert hat, auch mitten im Spielen */
    refresh(){
        if(!this.musicSheet.verovioToolkit) return;
        this.musicSheet.view = this.options.view;
        this.musicData.timestamps = this.musicSheet.render();
        this.#markSection();
    }

    /**
     * Öffnet ein anderes Stück, ohne die Seite neu zu laden
     * @param {number} sheetId
     */
    async openSheet(sheetId){
        await this.stop({review:false});
        this.#setState("idle");
        await this.db_helper.setActiveFileId(sheetId);
        await this.loadSheet();
    }

    /**
     * Lädt das aktive Stück aus der Datenbank
     */
    async loadSheet(){
        this.#showLoadingAnimation(true);
        try{
            await this.db_helper.updateLastUsed()

            const rawSheetMataData = await this.db_helper.getActiveSheetMetaData();
            const rawSheetString = await this.db_helper.getActiveSheetBuffer();

            if(rawSheetString?.sheetBuffer == null){
                userDialog({
                    type:"error",
                    title:t("common.error"),
                    content:`<p>${t("play.no_data")}</p>`,
                    confirmText:t("common.ok"),
                    onlyConfirm:true
                });
                return;
            }

            this.sheetData.sheetId = rawSheetMataData.id;
            this.sheetData.score.value = rawSheetMataData.score;
            this.sheetData.options = {...this.#defaultOptions, ...rawSheetMataData.options}
            this.sheetData.noteAnnotations = rawSheetMataData.noteAnnotations;
            this.sheetData.instruments = rawSheetMataData.instruments;
            this.sheetData.staffInstrumentMap = rawSheetMataData.staffInstrumentMap;
            this.sheetData.measureStats = rawSheetMataData.measureStats ?? {};
            this.ink.strokes = [];
            // Früher wurden auch unbrauchbare Umbrüche aus der Datei übernommen
            const isCurrent = rawSheetMataData.paperVersion === PAPER_VERSION;
            this.sheetData.paperPages = isCurrent ? rawSheetMataData.paperPages ?? null : null;
            this.sheetData.paperLines = isCurrent ? rawSheetMataData.paperLines ?? null : null;
            this.musicSheet.paperSize = isCurrent ? rawSheetMataData.paperSize ?? null : null;
            this.musicSheet.paperShrink = 1;
            this.#paper = null;
            this.section = null;
            this.#position = 0;

            this.sheetData.htmlElm.sheetTitle.textContent = rawSheetMataData.title;
            this.sheetData.htmlElm.sheetComposer.textContent = composerName(rawSheetMataData.composer);
            this.#showScore();

            this.sheetData.htmlElm.sheetBPM.value = this.sheetData.options.bpm;
            this.sheetData.htmlElm.sheetBPM.max = this.sheetData.options.defaultBPM*4;
            this.sheetData.htmlElm.sheetBPM.min = this.sheetData.options.defaultBPM*0.2;

            this.#voiceParts.source = null;
            this.#loadVoiceGains();

            //Initial Zustand für Visible/Analyse Select wird gesetzt
            await this.setInstrumentVisibility();
            await this.#correctTempo();
            this.ink.load(rawSheetMataData.ink);
            this.dispatchEvent(new CustomEvent("sheet", {detail:rawSheetMataData}));
            // Die Noten sind schon zu sehen, die Klänge kommen nach
            this.#soundsReady = this.#loadInstrumentSounds();
        }finally{
            this.#showLoadingAnimation(false);
        }
    }

    /**
     * Früher wurde das Tempo aus der Datei oft nicht erkannt und mit 120 gespeichert. Dann lief das Stück anders als angezeigt
     * und als vorgezählt. Es zählt, womit Verovio wirklich rechnet.
     */
    async #correctTempo(){
        const {options, sheetId, htmlElm} = this.sheetData;
        const tempo = this.musicData.timestamps.find(({tempo}) => tempo)?.tempo;
        const real = Math.round(tempo*options.defaultBPM/options.bpm);
        if(!(real > 0) || Math.abs(real - options.defaultBPM) <= 1) return;
        // Wer das Tempo selbst eingestellt hat, bekommt jetzt wirklich diese Zahl
        if(options.bpm == options.defaultBPM) options.bpm = real;
        options.defaultBPM = real;
        htmlElm.sheetBPM.max = real*4;
        htmlElm.sheetBPM.min = real*0.2;
        htmlElm.sheetBPM.value = options.bpm = this.#clampBPM(options.bpm);
        this.musicSheet.setBPMFactor(options.bpm/real);
        this.refresh();
        this.#loadPayerData();
        await this.db_helper.setSheetOptions(sheetId, options);
    }

    /** Notizen und Punkte wurden woanders geändert (sync.js) */
    async loadShared(){
        const raw = await this.db_helper.getSheetMetaData(this.sheetData.sheetId);
        if(!raw || this.options.state != "idle") return;
        this.sheetData.noteAnnotations = raw.noteAnnotations;
        this.sheetData.measureStats = raw.measureStats ?? {};
        this.sheetData.score.value = raw.score;
        this.#showScore();
        await this.setInstrumentVisibility();
        this.ink.load(raw.ink);
        this.dispatchEvent(new CustomEvent("stats"));
    }

    /**
     * Lädt die Klänge. Ohne Netz bleibt die App nutzbar, nur eben ohne Vorspielen.
     */
    async #loadInstrumentSounds(){
        const fonts = this.musicData.instrumentFontByStaff = {};
        const {staffInstrumentMap} = this.sheetData;
        try{
            await Promise.all(Object.keys(staffInstrumentMap).filter(staffId => staffId != "internal").map(async (staffId) => {
                const {id, midiNumber} = staffInstrumentMap[staffId];
                const soundName = this.#singers.has(id) ? SINGING : midiInstumentTable[midiNumber];
                // Mehrere Stimmen mit demselben Klang warten auf dasselbe Laden
                this.#sounds[soundName] ??= Soundfont.instrument(this.audioCTX, soundName, {
                    format: 'mp3',
                    soundfont: 'MusyngKite' // Oder 'FluidR3_GM'
                });
                try{
                    fonts[staffId] = await this.#sounds[soundName];
                }catch(error){
                    delete this.#sounds[soundName];
                    throw error;
                }
            }));
        }catch(error){
            console.warn("Instrumentenklänge nicht geladen:", error);
            showBanner(t("play.no_instruments"), "warning", 5000);
        }
    }

    /** Papierseiten vom aktuellen Stück, mit allen Stimmen */
    async openPaper(){
        const {sheetId} = this.sheetData;
        this.#paper ??= new PaperPages((await this.db_helper.getSheetBuffer(sheetId)).sheetBuffer, this.musicSheet.paperSize);
        return this.#paper;
    }

    /**
     * Wo auf Papier Seiten und Zeilen anfangen. Beim ersten Mal wird dafür einmal auf A4 umgebrochen.
     * @returns {Promise<{pages:number[], lines:number[]}>} Taktindex
     */
    async paperLayout(){
        const {sheetId} = this.sheetData;
        if(!this.sheetData.paperPages || !this.sheetData.paperLines){
            const size = await this.#readPaperSize(sheetId);
            const {pages, lines} = await new PaperPages((await this.db_helper.getSheetBuffer(sheetId)).sheetBuffer, size).layout();
            await this.db_helper.updateSheet(sheetId, sheet => {sheet.paperPages = pages; sheet.paperLines = lines; sheet.paperSize = size; sheet.paperVersion = PAPER_VERSION});
            if(sheetId === this.sheetData.sheetId){
                Object.assign(this.sheetData, {paperPages:pages, paperLines:lines});
                this.musicSheet.paperSize = size;
                this.#paper = null;
            }
            return {pages, lines};
        }
        return {pages:this.sheetData.paperPages, lines:this.sheetData.paperLines};
    }

    /** Die Maße stehen nur in der ursprünglichen Datei */
    async #readPaperSize(sheetId){
        try{
            const original = await this.db_helper.getOriginal(sheetId);
            return original ? readPaperSize(await new FileHelper().convertFiletoSting(original.name, original.data)) : null;
        }catch(error){
            console.warn("Papiermaße nicht gelesen:", error);
            return null;
        }
    }

    #clampBPM(bpm){
        const {min, max} = this.sheetData.htmlElm.sheetBPM;
        return Math.min(Math.max(bpm, Math.ceil(min)), Math.floor(max));
    }

    /**
     * Ändert das Tempo mitten im Spielen, ohne zu unterbrechen, und merkt es sich
     * @param {number} bpm
     */
    async changeTempo(bpm){
        const old = this.sheetData.options.bpm;
        bpm = this.#clampBPM(bpm);
        if(bpm == old) return;
        if(!this.#isPlaying) await this.setBPM(bpm);
        else{
            this.sheetData.options.bpm = bpm;
            this.sheetData.htmlElm.sheetBPM.value = bpm;
            this.musicSheet.setBPMFactor(bpm/this.sheetData.options.defaultBPM);
            this.musicData.timestamps = this.musicSheet.timemap();
            this.#loadPayerData();
            if(this.options.state == "running" && this.#isCounting){
                await this.pause();
                await this.start();
            }else if(this.options.state == "running"){
                const now = performance.now();
                this.#nextStepAt = now + Math.max(this.#nextStepAt - now, 0)*old/bpm;
                this.#speaker.dropPlanned();
                this.#prepared = null;
                this.#schedule(()=>this.step(), this.#nextStepAt);
                this.#prepareNext();
            }
        }
        await this.db_helper.setSheetOptions(this.sheetData.sheetId, this.sheetData.options);
        this.dispatchEvent(new CustomEvent("bpm", {detail:bpm}));
    }

    /**
     * Ändert das Tempo, ohne es zu speichern
     * @param {number} bpm
     */
    async setBPM(bpm){
        this.sheetData.options.bpm = this.#clampBPM(bpm);
        this.sheetData.htmlElm.sheetBPM.value = this.sheetData.options.bpm;
        this.musicSheet.setBPMFactor(this.sheetData.options.bpm/this.sheetData.options.defaultBPM);
        await this.stop({review:false});
        this.#setState("idle");
        this.#loadPayerData();
    }

    /**
     * Beschränkt Spielen und Üben auf einen Abschnitt
     * @param {{from:number, to:number}|null} section Index vom ersten und letzten Takt, null = ganzes Stück
     */
    setSection(section){
        const last = this.measures.length-1;
        if(section){
            const from = Math.min(Math.max(section.from, 0), last);
            section = {from, to:Math.min(Math.max(section.to, from), last)};
            if(section.from == 0 && section.to == last) section = null;
        }
        this.section = section;
        this.options.playIndex = 0;
        this.#position = section?.from ?? 0;
        this.#markSection();
        this.dispatchEvent(new CustomEvent("section", {detail:section}));
        this.dispatchEvent(new CustomEvent("cursor", {detail:this.#position}));
    }

    #markSection(){
        this.musicSheet.all("g.measure").forEach((measure, index) => {
            const inside = Boolean(this.section) && index >= this.section.from && index <= this.section.to;
            measure.classList.toggle("chosen", inside);
            measure.classList.toggle("outside", Boolean(this.section) && !inside);
        });
    }

    #setState(state){
        this.options.state = state;
        this.sheetData.htmlElm.appContent.dataset.state = state;
        this.sheetData.htmlElm.sheetEdit.dataset.state = state;
        this.ink.setActive(state == "edit");
        this.dispatchEvent(new CustomEvent("state", {detail:state}));
    }

    #showScore(){
        this.sheetData.htmlElm.sheetScore.innerHTML = `<progress max="1" value="${this.sheetData.score.value}"></progress><span>${(this.sheetData.score.value*100).toFixed(0)}/100</span>`;
    }

    /**
     * @param {"normal"|"learn"|"listen"|"perform"} mode normal = im Rhythmus, learn = es geht erst weiter, wenn der Ton stimmt,
     * listen = anhören, perform = Auftritt. Bei beiden gibt es kein Mikrofon und keine Punkte
     */
    async setMode(mode){
        if(this.#isPlaying) return;
        if(this.#concertMode){
            // Gilt für das ganze Konzert und ändert nichts an den Einstellungen der Stücke
            this.#concertMode = mode;
            this.dispatchEvent(new CustomEvent("mode", {detail:mode}));
            return;
        }
        this.sheetData.options.mode = mode;
        this.dispatchEvent(new CustomEvent("mode", {detail:mode}));
        await this.db_helper.setSheetOptions(this.sheetData.sheetId, this.sheetData.options);
    }

    /** @returns {"normal"|"learn"|"listen"|"perform"} */
    get mode(){
        return this.#concertMode ?? this.sheetData.options.mode;
    }

    get inConcert(){
        return this.#concertMode !== null;
    }

    /** Beim Auftritt wird nur der Takt hervorgehoben, einzelne Noten lenken ab */
    get #marksNotes(){
        return this.mode != "perform" || this.sheetData.options.showStageNotes;
    }

    /** Im Konzert geht es ohne Ton, Mikrofon und Punkte durch die Stücke, bis jemand etwas anderes wählt */
    set inConcert(active){
        if(active == this.inConcert) return;
        this.#concertMode = active ? "perform" : null;
        document.body.toggleAttribute("data-concert", active);
        if(active) this.setSound(false);
        this.dispatchEvent(new CustomEvent("mode", {detail:this.mode}));
    }

    /** In der gemeinsamen Probe spielen alle im Rhythmus, nur im Konzert geht es auch da ohne Bewertung */
    get #isListening(){
        return ["listen", "perform"].includes(this.mode) && (!this.options.together || this.inConcert);
    }

    /**
     * Im Lernmodus wartet jeder auf seinen Ton. Das geht nicht, wenn alle zusammen spielen.
     * @returns {boolean}
     */
    #isLearning(){
        return this.mode == "learn" && !this.options.together;
    }

    /**
     * Gibt an, ob mindestens eine sichtbare Stimme geübt wird
     * @returns {boolean}
     */
    #isPractising(){
        return !this.#isListening && this.sheetData.instruments.some(instrument => instrument.visible && instrument.analyse);
    }

    /** Es soll geübt werden, aber keine Stimme ist als eigene markiert */
    get missesOwnVoice(){
        return ["normal", "learn"].includes(this.mode) && !this.#isPractising();
    }

    /**
     * Musik Stück wird gestartet
     * @param {{startAt?:number, at?:number}} [param0]
     *  startAt = Zeitpunkt (performance.now) der ersten Note, sonst direkt nach dem Vorzählen,
     *  at = Index vom ersten Takt, sonst ab dem Zeiger
     */
    async start({startAt=null, at=null}={}){
        if(this.options.state == "review") this.closeReview();
        if(at !== null) this.#position = this.#clampPosition(at);
        this.#showLoadingAnimation(true);
        // Das Live-Diagramm kann noch offen sein
        this.#stopLive();
        this.musicData.activeRests = [];
        this.musicData.previewNotes = [];
        // Nach einer Pause beginnt der Takt von vorn, seine Noten bekommen dann neue Diagramme
        this.sheetData.htmlElm.noteDiagrams.innerHTML = "";
        this.#lastPitch = null;

        this.sheetData.htmlElm.sheetNotes.dataset.playing = true;
        if(this.options.state == "idle"){
            if(this.missesOwnVoice) showBanner(t("mixer.no_own"), "info", 5000);
            this.#setState("running");
            this.refresh();
            this.musicSheet.all(".note").forEach(noteElm => noteElm.style.removeProperty('--note-color'));
            this.sheetData.style.notesValidationCss.textContent = "";
            this.sheetData.score.scoresSum = 0;
            this.sheetData.score.scoresAmount = 0;
            this.#run = {};
            this.#scored.clear();
            this.#limitToSection();
        }
        this.options.playIndex = this.#indexAt(this.#position);
        this.#setState("running");

        if(this.options.analyse && !this.#isListening) {
            const listening = this.#listen();
            // In der gemeinsamen Probe geht es für alle zur selben Zeit los. Wer das Mikrofon noch nicht erlaubt hat,
            // spielt trotzdem mit und wird bewertet, sobald es an ist.
            if(!this.options.together) await listening;
            // Während der Mikrofon-Abfrage gestoppt
            if(this.options.state != "running"){
                this.#showLoadingAnimation(false);
                return;
            }
        }
        // Zusammen geht es pünktlich los, da setzen Klänge und ausgeblendete Stimmen notfalls etwas später ein
        if(!this.options.together){
            if(this.#hasBackground) await this.#background.ready;
            await Promise.race([this.#soundsReady, new Promise(resolve => setTimeout(resolve, SOUNDS_MS))]);
            if(this.options.state != "running"){
                this.#showLoadingAnimation(false);
                return;
            }
        }
        // Klingt noch etwas vom letzten Mal, soll es nicht in den Anfang hineinlaufen
        this.#speaker.silence();
        this.#clock = null;
        this.#prepared = null;
        const notesAtTime = this.musicData.timestamps[this.options.playIndex];

        if(notesAtTime.on) this.#scrollToNote(notesAtTime.on[0]);
        if(notesAtTime.restsOn) this.#scrollToNote(notesAtTime.restsOn[0]);

        this.#showLoadingAnimation(false);
        this.#wakeLock.enable();

        const beat = this.beat;
        // Beim Auftritt und in der Probe soll kein Gerät von allein klingen
        const isSilent = !this.options.sound && (this.inConcert || this.mode == "perform" || this.options.together);
        const countTone = isSilent ? null : this.#findCountTone();

        // Alle Zeitpunkte hängen am Start. So summieren sich kleine Verzögerungen nicht auf
        // und bei der gemeinsamen Probe bleiben alle Geräte zusammen.
        const total = this.countIn;
        this.#nextStepAt = startAt ?? performance.now() + this.#latency + total*beat;
        const late = performance.now() - this.#nextStepAt;
        if(late > 0) this.#skipTime(late);

        const countdown = (number) => {
            if(this.options.state != "running") return;
            // Wie beim Dirigieren aufwärts: 1, 2, 3, 4
            this.dispatchEvent(new CustomEvent("count", {detail:number < 1 || total < 2 ? null : total - number + 1}));
            this.#isCounting = number >= 1;
            if(number < 1) return this.step();
            if(number == 1) this.#prepareNext();
            this.#schedule(()=>countdown(number-1), this.#nextStepAt - (number-1)*beat);
        }

        // Bei wenig Zeit bis zum Start nur noch die restlichen Schläge zählen
        const beatsLeft = Math.min(total, Math.max(0, Math.floor((this.#nextStepAt - performance.now())/beat + 0.05)));
        if(countTone) for(let number = beatsLeft; number >= 1; number--){
            this.playSound(countTone.staff, countTone.pitch, beat*0.8, {at:this.#nextStepAt - number*beat});
        }
        this.#schedule(()=>countdown(beatsLeft), this.#nextStepAt - beatsLeft*beat);
    }

    /** Schaltet das Mikrofon ein und wertet ab dann die laufenden Noten aus */
    async #listen(){
        try{
            if(!await this.micAnalyser.startListinig({echoCancellation:this.options.sound})) return;
        }catch(error){
            console.warn("Mikrofon nicht verfügbar:", error);
            showBanner(t("play.no_microphone"), "warning", 5000);
        }
        if(!["running", "waiting"].includes(this.options.state)) return await this.micAnalyser.stopListinig();
        clearInterval(this.sheetData.intervallAnalyse);
        this.sheetData.intervallAnalyse = setInterval(() => {this.#processActiveNotes()}, this.options.listinigQualityMs);
    }

    /**
     * Dauer von einem Schlag beim Vorzählen in ms
     * @returns {number}
     */
    get beat(){
        // Beim gemeinsamen Spielen zählen alle gleich, egal welche Stimme sie üben
        const instruments = this.options.together ? this.sheetData.instruments : this.sheetData.instruments.filter(({analyse}) => analyse);
        return 60000/(this.#tempoAt(this.#position) * (instruments.at(-1)?.rhythm[1] ?? 4)/4);
    }

    /** Tempo in einem Takt, denn es kann sich mitten im Stück ändern */
    #tempoAt(measure){
        if(this.#measureOf.size == 0) this.#mapMeasures();
        let {bpm} = this.sheetData.options;
        for(const timestamp of this.musicData.timestamps){
            if(timestamp.tempo) bpm = timestamp.tempo;
            if(this.#measureAt(timestamp) >= measure) break;
        }
        return bpm;
    }

    /**
     * Schläge zum Vorzählen: ein ganzer Takt. Wartet das Stück auf den Ton, reicht einer.
     * @returns {number}
     */
    get countIn(){
        if(this.#isLearning()) return 1;
        const instruments = this.options.together ? this.sheetData.instruments : this.sheetData.instruments.filter(({analyse}) => analyse);
        return Math.min(Math.max(Number(instruments.at(-1)?.rhythm[0]) || 4, 2), 12);
    }

    /**
     * Führt eine Funktion zu einem festen Zeitpunkt (performance.now) aus
     */
    #schedule(callback, at){
        clearTimeout(this.#stepTimer);
        this.#stepTimer = setTimeout(callback, Math.max(0, at - performance.now()));
    }

    /**
     * Erste Note ab der aktuellen Stelle, die geübt wird (oder überhaupt klingt)
     * @returns {{staff:number, pitch:number}|null}
     */
    #findCountTone(){
        const practising = this.#isPractising();
        for(let index = this.options.playIndex; index < this.musicData.timestamps.length; index++){
            for(const id of this.musicData.timestamps[index].on ?? []){
                const midi = this.musicSheet.getMIDIValuesForElementId(id);
                const staff = this.sheetData.staffInstrumentMap.internal[midi.staff];
                const instrument = this.sheetData.staffInstrumentMap[staff];
                if(!practising || this.#isPractised(id, staff)) return {staff, pitch:midi.pitch + instrument.transSemi};
            }
        }
        return null;
    }

    /** Ordnet jeder Note und Pause ihren Takt zu */
    #mapMeasures(){
        this.#measureOf = new Map();
        const elements = new Map(this.musicSheet.all("g.measure").map(elm => [elm.id, elm]));
        this.measures.forEach(({id}, index) => {
            for(const elm of elements.get(id)?.querySelectorAll("[id]") ?? []) this.#measureOf.set(elm.id, index);
        });
    }

    /** Setzt das Ende vom gewählten Abschnitt */
    #limitToSection(){
        this.#mapMeasures();
        this.#endIndex = null;
        if(!this.section) return;
        const start = this.#indexAt(this.section.from);
        const end = this.musicData.timestamps.findIndex((timestamp, position) => position > start && this.#measureAt(timestamp) > this.section.to);
        this.#endIndex = end == -1 ? null : end;
        this.#markSection();
    }

    /** @returns {number|undefined} Index vom Takt, in dem zu diesem Zeitpunkt etwas beginnt */
    #measureAt(timestamp){
        return this.#measureOf.get(timestamp.on?.[0] ?? timestamp.restsOn?.[0]);
    }

    /** Erster Zeitpunkt in einem Takt */
    #indexAt(measure){
        if(measure <= 0) return 0;
        return Math.max(0, this.musicData.timestamps.findIndex(timestamp => this.#measureAt(timestamp) >= measure));
    }

    #clampPosition(measure){
        const {from, to} = this.section ?? {from:0, to:this.measures.length-1};
        return Math.min(Math.max(measure, from), to);
    }

    /** Takt, an dem der Zeiger steht (Index) */
    get position(){
        return this.#position;
    }

    /**
     * Setzt den Zeiger auf einen Takt. Läuft das Stück, geht es von dort weiter.
     * @param {number} measure Index
     */
    async seek(measure){
        const wasRunning = ["running", "waiting"].includes(this.options.state);
        if(wasRunning) await this.pause();
        this.#position = this.#clampPosition(measure);
        this.dispatchEvent(new CustomEvent("cursor", {detail:this.#position}));
        if(wasRunning) await this.start();
    }

    /**
     * Überspringt bereits vergangene Zeit, wenn das Gerät zu spät dran ist
     * @param {number} milliseconds
     */
    #skipTime(milliseconds){
        const {timestamps} = this.musicData;
        const begin = timestamps[this.options.playIndex].tstamp;
        const last = this.#endIndex ?? timestamps.length-1;
        let index = this.options.playIndex;
        while(index < last && timestamps[index].tstamp - begin < milliseconds) index++;
        this.#nextStepAt += timestamps[index].tstamp - begin;
        this.options.playIndex = index;
    }

    /**
     * Musikstück wird unterbrochen. Weiter geht es am Anfang vom aktuellen Takt.
     */
    async pause(){
        if(["running", "waiting"].includes(this.options.state)){
            this.#setState("paused");
            this.#stopSound();
            this.#wakeLock.disable();
            await this.micAnalyser.stopListinig();
            clearInterval(this.sheetData.intervallAnalyse);
        }
    }

    /**
     * Musikstück wird beendet
     * @param {{review?:boolean}} [param0] Feedback danach anzeigen
     */
    async stop({review=true}={}){
        const wasPlaying = ["running", "waiting", "paused"].includes(this.options.state);
        this.options.playIndex = 0;
        // Stopp springt zurück an den Anfang
        this.#position = this.section?.from ?? 0;
        this.#stopSound();
        this.#wakeLock.disable();

        this.wrongNote.clear();
        if(wasPlaying){
            this.#saveRun();
            this.sheetData.htmlElm.noteDiagrams.innerHTML = "";
            if(review && this.sheetData.options.showReview && !this.#isListening) this.#setState("review");
            else this.closeReview();
        }
        
        if(this.options.analyse) await this.micAnalyser?.stopListinig();
        clearInterval(this.sheetData.intervallAnalyse);
        if(!this.musicSheet.verovioToolkit) return;
        this.sheetData.htmlElm.sheetNotes.dataset.playing = false;
        this.refresh();
    }

    /**
     * Speichert das Ergebnis je Takt für die Übe-Empfehlung
     */
    #saveRun(){
        const run = this.#run;
        this.#run = {};
        this.lastRun = new Map(Object.entries(run).map(([id, {sum, count}]) => [id, sum/count]));
        if(Object.keys(run).length == 0) return;
        const stats = mergeRun(this.sheetData.measureStats, run, this.measures);
        this.sheetData.measureStats = stats;
        this.db_helper.updateSheet(this.sheetData.sheetId, sheet => {sheet.measureStats = stats});
        this.dispatchEvent(new CustomEvent("stats", {detail:stats}));
    }

    /**
     * Wie gut ein Takt beim letzten Mal war
     * @param {string} id
     * @returns {"good"|"okay"|"bad"|null} null = nicht gespielt
     */
    scoreOf(id){
        const score = this.lastRun.get(id);
        if(score === undefined) return null;
        const {greenRadius, yellowRadius, analyseRadius} = this.options.centOptions;
        return score > 1 - greenRadius/analyseRadius ? "good" : score > 1 - yellowRadius/analyseRadius ? "okay" : "bad";
    }

    closeReview(){
        this.#setState("idle");
        this.sheetData.style.notesValidationCss.textContent = "";
        this.musicData.activeNotes = [];
        this.musicData.activeNotesMap = {};
        this.musicData.activeRests = [];
    }

    async step(first=true){
        if(this.options.state != "running") return;
        
        const skipToTime = this.musicData.skipRests[this.musicData.timestamps[this.options.playIndex].tstamp] 
        // Beim Auftritt spielen andere weiter, da läuft jede Pause ganz durch
        if(skipToTime && !this.section && !this.options.together && this.mode != "perform"){
            let i = this.options.playIndex+1; 
            for(i; i<this.musicData.timestamps.length; i++){
                if(this.musicData.timestamps[i].tstamp > skipToTime) break;
            }
            // Spielt dort eine ausgeblendete Stimme, die man hören will, läuft die Pause durch
            const {qstamp:from} = this.musicData.timestamps[this.options.playIndex];
            const to = this.musicData.timestamps[i]?.qstamp ?? Infinity;
            if(this.#backgroundNotes(from, to).length > 0){
                i = this.options.playIndex;
            }else if(this.sheetData.options.skipRest == "auto"){
                this.options.playIndex = i;
            }else if(this.sheetData.options.skipRest == "ask"){
                window.applySkip = () => {
                    this.options.playIndex = i;
                };
                showBanner(`${t("play.skip_rest")}<button class="button" onclick="applySkip()">${t("play.yes")}</button>`, "info", 2000);
            }
        }

        const currentTimeStamp = this.musicData.timestamps[this.options.playIndex]; 

        // Am Ende vom Abschnitt werden nur noch die laufenden Noten abgeschlossen
        const isEnd = this.#endIndex !== null && this.options.playIndex >= this.#endIndex;

        const onEvents = isEnd ? null : currentTimeStamp.on;
        const onRestEvents = isEnd ? null : currentTimeStamp.restsOn;
        const offEvents = currentTimeStamp.off;
        const offRestEvents = currentTimeStamp.restsOff;
        
        if(offRestEvents){
            this.musicData.activeRests = this.musicData.activeRests.filter(itemA => !offRestEvents.some(itemB => itemB === itemA));
        }

        if(offEvents){
            this.musicData.previewNotes = this.musicData.previewNotes.filter(id => !offEvents.includes(id));

            if(this.#isLearning()){
                let allNotesPassed = true;
                for(const id of offEvents){
                    if(this.musicData.activeNotesMap[id] && !this.#validateNote(id, first).valid){
                        this.musicSheet.byId(id)?.setAttribute("wait", "");
                        allNotesPassed = false;
                    }
                }

                if(!allNotesPassed){
                    this.#setState("waiting");
                    return
                }
            }
            for(const id of offEvents){
                if(this.musicData.activeNotesMap[id]){
                    if(!this.#isLearning()) this.#validateNote(id, first).valid;
                    for(let i=0; i< this.musicData.activeNotes.length; i++){
                        if(this.musicData.activeNotes[i].id == id){
                            this.musicData.activeNotes.splice(i, 1);
                            break;
                        }
                    }
                    this.musicData.noteDiagramMap[id].remove();
                }
                delete this.musicData.activeNotesMap[id];
            }
        }

        if(onEvents){
            const practising = this.#isPractising();
            for(const id of onEvents){
                const midi = this.musicSheet.getMIDIValuesForElementId(id);
                const realStaff = this.sheetData.staffInstrumentMap.internal[midi.staff];
                const written = midi.pitch;
                midi.pitch += this.sheetData.staffInstrumentMap[realStaff].transSemi;
                
                if(this.#isPractised(id, realStaff) && !this.#isListening){
                    /** 
                     * @type {Types.Note}
                     */
                    const note = {id:midi.id, midi:midi.pitch, written, ringing:this.#lastPitch === null ? undefined : this.#lastPitch - midi.pitch, frequency:this.#midiToFrequency(midi.pitch), duration:midi.duration, score:[], centDeviations:[], maxCountDeviations:Math.floor(midi.duration/this.options.listinigQualityMs)}
                    this.#lastPitch = midi.pitch;
                    this.musicData.activeNotes.push(note);
                    this.musicData.activeNotesMap[note.id] = note;
                    this.musicData.noteDiagramMap[note.id] = this.diagramHelper.createNoteDiagram({id:note.id, centVarianceAnalyse:this.options.centOptions.analyseRadius, centVarianceOk:this.options.centOptions.yellowRadius, centVarianceTop:this.options.centOptions.greenRadius})
                    if(this.sheetData.options.showNoteDiagramsOnAnalyse) this.sheetData.htmlElm.noteDiagrams.insertAdjacentElement("beforeend", this.musicData.noteDiagramMap[note.id]);
                }

                // Reines Vorspielen: Noten nur markieren, nicht bewerten
                if(!practising) this.musicData.previewNotes.push(id);
            }
        }
        if(onRestEvents){
            this.musicData.activeRests = this.musicData.activeRests.concat(onRestEvents);
        }
        

        if(!isEnd && this.#prepared !== this.options.playIndex) this.#playStep(this.options.playIndex, performance.now());

        const allActiveCompontents = this.musicData.activeRests.concat(Object.keys(this.musicData.activeNotesMap), this.musicData.previewNotes);
        this.#scrollToNote(allActiveCompontents[allActiveCompontents.length-1]);
        this.musicSheet.highlightNotes(this.#marksNotes ? allActiveCompontents : []);
        
        this.options.playIndex ++;
        if(!isEnd && this.options.playIndex < this.musicData.timestamps.length){
            this.#nextStepAt += this.musicData.timestamps[this.options.playIndex].tstamp - currentTimeStamp.tstamp;
            this.#schedule(()=>this.step(), this.#nextStepAt);
            this.#prepareNext();
        }else{
            // Ohne bewertete Noten (nur Vorspielen) bleibt die bisherige Punktzahl erhalten
            // und ein einzelner Abschnitt zählt nicht als ganzes Stück
            if(this.sheetData.score.scoresAmount > 0 && !this.section){
                this.sheetData.score.value = this.sheetData.score.scoresSum / this.sheetData.score.scoresAmount;
                this.#showScore();
                this.db_helper.setSheetScore(this.sheetData.sheetId, this.sheetData.score.value);
            }
            await this.stop();
            this.dispatchEvent(new CustomEvent("finished"));
        } 
    }

    async #loadPayerData(){
        this.musicData.skipRests = {};
        let lastTime = 0;
        for(const elm of this.musicData.timestamps){

            if(elm.off){
                lastTime = elm.tstamp;
            }

            if(elm.on){
                for( const noteId of elm.on){
                    const staff = this.musicSheet.getStaff(noteId);
                    if(this.sheetData.staffInstrumentMap[this.sheetData.staffInstrumentMap.internal[staff]].visible){
                        if(elm.tstamp - lastTime > 60000/this.sheetData.options.bpm*6){
                            this.musicData.skipRests[lastTime] = elm.tstamp - 60000/this.sheetData.options.bpm*6;
                        }
                    }
                }
            }
        }
    }

    /** Beendet das Live-Diagramm und schaltet das Mikrofon aus */
    #stopLive(){
        clearInterval(this.sheetData.intervallAnalyse);
        this.micAnalyser.stopListinig();
        this.wrongNote.clear();
        this.musicData.activeNotes = [];
        this.musicData.activeNotesMap = {};
    }

    async #noteTab(e){
        /**@type {HTMLElement} */
        const note = e.target.closest(".note")
        if(note && !["running", "waiting"].includes(this.options.state)){    
            const dialog = (header, cleanup)=>{
                const html = `
                        <div class="dialog" popover id="noteDetailInfo">
                            <header>
                                <h2 class="heading-2">${header}</h2>
                                <button class="button" data-shape="square"><span class="msr">close</span></button> 
                            </header>
                        </div>
                    `;
                    const noteDetailInfo = document.createRange().createContextualFragment(html).firstElementChild;
                    document.body.insertAdjacentElement("beforeend", noteDetailInfo);

                    noteDetailInfo.insertAdjacentElement("beforeend", this.musicData.noteDiagramMap[midiValue.id])
                    noteDetailInfo.showPopover();

                    const closeBtn = noteDetailInfo.querySelector("button");
                    closeBtn.addEventListener("click", ()=>{noteDetailInfo.remove(); cleanup()});
                    noteDetailInfo.addEventListener("toggle", (e) => {
                        if (e.newState === "closed") {noteDetailInfo.remove(); cleanup()};
                    });
            }
            // Beim Zeichnen öffnet ein Tipp auf die Note kein Textfeld
            if(this.options.state == "edit" && this.ink.tool != "text") return;
            const midiValue = this.musicSheet.highlightNotes([note.getAttribute("id")]).list[0];
            if(this.options.state == "idle"){
                const realStaff = this.sheetData.staffInstrumentMap.internal[midiValue.staff];
                const written = midiValue.pitch;
                midiValue.pitch += this.sheetData.staffInstrumentMap[realStaff].transSemi;
                this.playSound(realStaff, midiValue.pitch, midiValue.duration);

                if(this.sheetData.options.showNoteDiagramOnTab){
                    const note = {id:midiValue.id, midi:midiValue.pitch, written, frequency:this.#midiToFrequency(midiValue.pitch), duration:midiValue.duration, score:[], centDeviations:[], maxCountDeviations:Math.floor(midiValue.duration/this.options.listinigQualityMs)}
                    this.#stopLive();
                    this.musicData.activeNotes = [note];
                    this.musicData.activeNotesMap = {[note.id]:note};
                    this.musicData.noteDiagramMap[note.id] = this.diagramHelper.createNoteDiagram({id:note.id, centVarianceAnalyse:this.options.centOptions.analyseRadius, centVarianceOk:this.options.centOptions.yellowRadius, centVarianceTop:this.options.centOptions.greenRadius})
                    this.sheetData.htmlElm.noteDiagrams.insertAdjacentElement("beforeend", this.musicData.noteDiagramMap[note.id]);
                    
                    // Bis das Mikrofon an ist, kann schon die nächste Note angetippt sein
                    if(!await this.micAnalyser.startListinig()) return;
                    this.sheetData.intervallAnalyse = setInterval(
                        ()=>{this.#processActiveNotes()},
                        this.options.listinigQualityMs
                    );
                    dialog(t("play.live_diagram"), ()=>{
                        // Das Fenster meldet sich verspätet ab, dann gehört alles vielleicht schon der nächsten Note
                        if(this.musicData.activeNotesMap[note.id] === note) this.#stopLive();
                    });        
                }
            }else if(this.options.state == "review"){
                if(this.musicData.noteDiagramMap[midiValue.id])
                    dialog(t("play.diagram"), ()=>{});

            }else if(this.options.state == "edit"){
                const item = this.sheetData.noteAnnotations.find(e => e.id === note.id);
                const html = `<input type="text" value="${escapeHtml(item?.text)}" name="text">`;
                const dialogContent = await userDialog({
                    title:t("play.annotation"),
                    content: html,
                    type:"normal",
                    confirmText:t("common.save"),
                });

                if(dialogContent.submit){
                    const data = dialogContent.data;
                    if(item){
                        item.text = data.text;
                    }else{
                        this.sheetData.noteAnnotations.push({id:note.id, text:data.text});
                    }
                    await this.db_helper.setSheetNoteAnnotations(this.sheetData.sheetId, this.sheetData.noteAnnotations);
                    this.setInstrumentVisibility();
                }
            }
        }
    }

    /**
     * Spielt ein Ton für den jeweiligen Staff ab 
     * @param {string} staff 
     * @param {number} pitch 
     * @param {number} pitchDuration - ms
     * @param {{output?:AudioNode, at?:number}} [param3] output = Regler der Stimme, sonst in voller Lautstärke,
     *  at = Zeitpunkt (performance.now), sonst sofort
     */
    async playSound(staff, pitch, pitchDuration, {output, at}={}) {
        if (this.audioCTX.state === 'suspended' || this.audioCTX.state === 'interrupted') {
            await this.audioCTX.resume();
        }
        const buffer = this.musicData.instrumentFontByStaff[staff]?.buffers?.[pitch];
        if(!buffer) return;
        this.#speaker.play(buffer, {at:at === undefined ? 0 : this.#audioTime(at), seconds:pitchDuration/1000, cents:tuningCents(), output});
    }

    /** So lange braucht ein Ton bis zum Lautsprecher, in ms */
    get #latency(){
        const {outputLatency, baseLatency} = this.audioCTX;
        return Math.min((outputLatency || baseLatency || 0)*1000, MAX_LATENCY_MS);
    }

    /**
     * Rechnet performance.now in die Audio-Uhr um, so dass der Ton dann auch wirklich zu hören ist. Der Abstand bleibt gleich, solange die Uhren nicht auseinanderlaufen,
     * sonst schwankt der Rhythmus um ein paar Millisekunden.
     */
    #audioTime(at){
        const clock = this.audioCTX.currentTime*1000 - performance.now();
        // Die Verzögerung schwankt, deshalb gilt sie jeweils bis zum nächsten Start
        if(this.#clock === null) this.#clock = {offset:clock, latency:this.#latency};
        else if(Math.abs(clock - this.#clock.offset) > 60) this.#clock.offset = clock;
        return (at + this.#clock.offset - this.#clock.latency)/1000;
    }

    /** Übergibt die Töne vom nächsten Schritt schon etwas früher. Wartet das Stück auf den Ton, steht der Zeitpunkt nicht fest. */
    #prepareNext(){
        clearTimeout(this.#prepareTimer);
        if(this.#isLearning()) return;
        const index = this.options.playIndex;
        this.#prepareTimer = setTimeout(() => {
            if(this.options.state != "running" || this.options.playIndex != index || index === this.#endIndex) return;
            this.#prepared = index;
            this.#playStep(index, this.#nextStepAt);
        }, Math.max(0, this.#nextStepAt - performance.now() - AHEAD_MS));
    }

    /**
     * Spielt alles, was bis zum nächsten Schritt beginnt
     * @param {number} index Zeitstempel
     * @param {number} at Zeitpunkt (performance.now)
     */
    #playStep(index, at){
        if(!this.options.sound) return;
        const {timestamps} = this.musicData;
        const {on, qstamp, tstamp} = timestamps[index];
        for(const id of on ?? []){
            const midi = this.musicSheet.getMIDIValuesForElementId(id);
            const staff = this.sheetData.staffInstrumentMap.internal[midi.staff];
            this.playSound(staff, midi.pitch + this.sheetData.staffInstrumentMap[staff].transSemi, midi.duration, {output:this.#gainOf(id, staff), at});
        }
        const next = timestamps[index+1]?.qstamp ?? Infinity;
        for(const {id, staff, pitch, from, to} of this.#backgroundNotes(qstamp, next)){
            const start = this.#timeAt(from);
            this.playSound(staff, pitch + this.sheetData.staffInstrumentMap[staff].transSemi, this.#timeAt(to) - start, {output:this.#gainOf(id, staff), at:at + Math.max(start - tstamp, 0)});
        }
    }

    #stopSound(){
        clearTimeout(this.#stepTimer);
        clearTimeout(this.#prepareTimer);
        this.#isCounting = false;
        this.#prepared = null;
        this.#speaker?.silence();
    }

    /* ===== Lautstärke der Stimmen ===== */

    /**
     * Ob man eine Stimme hört. Ausgeblendete sind stumm, bis man sie im Mischpult einschaltet.
     * @param {Types.Instrument} instrument
     */
    isHeard(instrument){
        return instrument.visible ? !instrument.muted : Boolean(instrument.heardHidden);
    }

    /**
     * Wirkt sofort, auch auf Töne, die gerade klingen
     * @param {Types.Instrument} instrument
     * @param {{volume?:number, muted?:boolean}} change Lautstärke von 0 bis 100
     */
    setVoice(instrument, {volume, muted}){
        if(volume !== undefined) instrument.volume = volume;
        if(muted !== undefined){
            if(instrument.visible) instrument.muted = muted;
            else instrument.heardHidden = !muted;
        }
        this.#applyVolumes();
        this.#loadBackground();
    }

    /** Ob die geübten Stimmen lauter gestellt sind als die anderen */
    get isEmphasized(){
        const {instruments, options} = this.sheetData;
        if(options.emphasize !== undefined) return options.emphasize;
        // Bis 2.2.0 wurden nur die Lautstärken gesetzt
        const {own, others} = getEmphasis();
        return own != others && instruments.some(({analyse}) => analyse) && instruments.every(({analyse, volume}) => volume === (analyse ? own : others));
    }

    /**
     * An: die geübten Stimmen lauter als die anderen, wie in den Einstellungen der App gewählt. Aus: alle so laut wie die geübte.
     * Was stumm ist, bleibt stumm.
     */
    async emphasizePractised(isOn){
        const {sheetId, options} = this.sheetData;
        options.emphasize = isOn;
        this.#setEmphasis(isOn);
        this.#applyVolumes();
        await this.db_helper.setSheetOptions(sheetId, options);
        return this.saveVoices();
    }

    /** Ist keine Stimme die eigene, gibt es nichts hervorzuheben */
    #setEmphasis(isOn){
        const {own, others} = getEmphasis();
        const {instruments} = this.sheetData;
        const hasOwn = instruments.some(({analyse}) => analyse);
        for(const instrument of instruments) instrument.volume = instrument.analyse || !isOn || !hasOwn ? own : others;
    }

    saveVoices(){
        return this.db_helper.updateSheetInstruments(this.sheetData.sheetId, this.sheetData);
    }

    /** Vorspielen an oder aus */
    setSound(sound){
        if(this.options.sound == sound) return;
        this.options.sound = sound;
        this.#applyVolumes();
        this.dispatchEvent(new CustomEvent("sound", {detail:sound}));
    }

    #loadVoiceGains(){
        for(const gain of this.#voiceGains.values()) gain.disconnect();
        const shared = [...this.#voiceParts.staffs].map(staff => ({id:`shared-${staff}`}));
        this.#voiceGains = new Map([...this.sheetData.instruments, ...shared].map(({id}) => {
            const gain = this.audioCTX.createGain();
            gain.gain.value = 0;
            gain.connect(this.#speaker.input);
            return [id, gain];
        }));
        this.#applyVolumes();
    }

    #applyVolumes(){
        const levelOf = (instrument) => this.options.sound && this.isHeard(instrument) ? (instrument.volume ?? 100)/100 : 0;
        const set = (id, level) => this.#voiceGains.get(id)?.gain.setTargetAtTime(level, this.audioCTX.currentTime, 0.02);
        for(const instrument of this.sheetData.instruments) set(instrument.id, levelOf(instrument));
        // Gemeinsame Noten klingen einmal, so laut wie die lautere der beiden Stimmen
        for(const staff of this.#voiceParts.staffs) set(`shared-${staff}`, Math.max(...this.#instrumentsOn(staff).map(levelOf)));
    }

    #gainOf(id, staff){
        const owners = this.#ownersOf(id, staff);
        return this.#voiceGains.get(owners.length > 1 ? `shared-${staff}` : owners[0].id);
    }

    /* ===== Zwei Stimmen in einer Zeile ===== */

    /** @param {number|string} staff Zeile, wie sie in der Datei steht */
    #instrumentsOn(staff){
        return this.sheetData.instruments.filter(({staffNumbers}) => staffNumbers.includes(Number(staff)));
    }

    /** @returns {import("./voice_parts.js").Part|undefined} */
    #partOf(id){
        // Bei Wiederholungen hängt Verovio etwas an die Id an
        return this.#voiceParts.parts.get(id) ?? this.#voiceParts.parts.get(id.replace(/-rend\d+$/, ""));
    }

    /**
     * Stimmen, zu denen eine Note gehört
     * @param {string} id
     * @param {number|string} staff
     * @returns {Types.Instrument[]}
     */
    #ownersOf(id, staff){
        const part = this.#partOf(id);
        if(!part) return [this.sheetData.staffInstrumentMap[staff]];
        const instruments = this.#instrumentsOn(staff);
        return part.voices == "both" ? instruments : instruments.filter(instrument => instrument.part == part.voices);
    }

    #isPractised(id, staff){
        if(this.#partOf(id)?.inner) return this.#instrumentsOn(staff).every(({visible, analyse}) => visible && analyse);
        return this.#ownersOf(id, staff).some(({visible, analyse}) => visible && analyse);
    }

    /** Ob es Zeilen gibt, in denen zwei Stimmen stehen könnten */
    get hasDoubleLines(){
        return this.#voiceParts.lines.length > 0;
    }

    /**
     * Fragt je Zeile, ob sie in zwei Stimmen geteilt wird
     * @returns {Promise<boolean>} false = abgebrochen
     */
    async manageVoices(){
        const {sheetData} = this;
        const {askVoices} = await import("./voice_dialog.js");
        const {sheetBuffer} = await this.db_helper.getActiveSheetBuffer();
        const chosen = await askVoices({title:sheetData.htmlElm.sheetTitle.textContent, mei:sheetBuffer, instruments:sheetData.instruments});
        // Inzwischen kann ein anderes Stück offen sein oder schon gespielt werden
        if(!chosen || this.#isPlaying || !sheetData.instruments.some(({staffNumbers}) => chosen.has(staffNumbers[0]))) return false;
        let isChanged = false;
        for(const instrument of sheetData.instruments){
            const split = chosen.get(instrument.staffNumbers[0]);
            if(split === undefined) continue;
            instrument.split = split;
            isChanged ||= split != Boolean(instrument.part);
        }
        this.#voiceParts.unsure.clear();
        await this.saveVoices();
        if(isChanged){
            this.#voiceParts.source = null;
            await this.setInstrumentVisibility();
        }
        return true;
    }

    /** Beim ersten Öffnen, wenn nicht klar ist, ob irgendwo zwei Stimmen stehen. Wer schließt, wird nicht noch einmal gefragt. */
    async askUnsureVoices(){
        const {sheetId, options} = this.sheetData;
        if(this.#voiceParts.unsure.size == 0 || options.askedVoices || this.options.state != "idle") return;
        await this.manageVoices();
        if(this.sheetData.sheetId !== sheetId) return;
        this.sheetData.options.askedVoices = true;
        await this.db_helper.setSheetOptions(sheetId, this.sheetData.options);
    }

    /**
     * Zeigt oder übt eine Stimme. Neu gezeichnet wird erst mit setInstrumentVisibility().
     * @param {Types.Instrument} instrument
     * @param {{visible?:boolean, analyse?:boolean}} param1
     */
    setVoiceUse(instrument, {visible, analyse}){
        const {isEmphasized} = this;
        const before = instrument.analyse;
        // Üben lässt sich nur, was zu sehen ist
        if(visible !== undefined){
            instrument.visible = visible;
            if(!visible) instrument.analyse = false;
        }
        if(analyse !== undefined){
            instrument.analyse = analyse;
            if(analyse) instrument.visible = true;
        }
        if(isEmphasized && instrument.analyse != before){
            // Kommt die erste eigene dazu oder fällt die letzte weg, ändern sich auch die anderen
            if(this.sheetData.instruments.filter(({analyse}) => analyse).length <= 1) this.#setEmphasis(true);
            else instrument.volume = getEmphasis()[instrument.analyse ? "own" : "others"];
        }
        this.#applyVolumes();
        return this.saveVoices();
    }

    /**
     * Stehen in einer Zeile zwei Stimmen, werden daraus zwei Instrumente. Auch bei Stücken von früher.
     * @param {string} source
     * @param {Document} xml dieselben Noten, eingelesen
     */
    async #loadVoiceParts(source, xml){
        if(this.#voiceParts.source === source) return;
        const {sheetData} = this;
        const choices = new Map(sheetData.instruments.filter(({split}) => split !== undefined).map(({staffNumbers, split}) => [staffNumbers[0], split]));
        this.#voiceParts = {source, ...readParts(xml, choices)};
        const split = splitInstruments(sheetData.instruments, this.#voiceParts.staffs);
        if(split){
            sheetData.instruments = split.instruments;
            sheetData.options.showNoteNames = sheetData.options.showNoteNames.flatMap(id => split.ids.get(id) ?? []);
        }
        this.#loadVoiceGains();
        if(!split) return;
        await this.db_helper.updateSheetInstruments(sheetData.sheetId, sheetData);
        await this.db_helper.setSheetOptions(sheetData.sheetId, sheetData.options);
    }

    /** Ob eine ausgeblendete Stimme zu hören ist */
    get #hasBackground(){
        return this.sheetData.instruments.some(instrument => !instrument.visible && this.isHeard(instrument));
    }

    /** Liest die ausgeblendeten Stimmen ein, sobald man eine davon hören will */
    async #loadBackground(){
        if(!this.#hasBackground) return;
        const {sheetId} = this.sheetData;
        const raw = await this.db_helper.getActiveSheetBuffer();
        if(raw?.sheetBuffer && sheetId == this.sheetData.sheetId) await this.#background.load(raw.sheetBuffer);
    }

    #backgroundNotes(from, to){
        if(!this.options.sound || !this.#hasBackground) return [];
        return this.#background.between(from, to).filter(({id, staff}) => {
            if(!this.sheetData.staffInstrumentMap[staff]) return false;
            const owners = this.#ownersOf(id, staff);
            return owners.every(({visible}) => !visible) && owners.some(instrument => this.isHeard(instrument));
        });
    }

    /**
     * Zeitpunkt (ms ab Beginn) zu einer Stelle in Viertelnoten
     * @param {number} quarters
     */
    #timeAt(quarters){
        const {timestamps} = this.musicData;
        const index = timestamps.findIndex(({qstamp}) => qstamp > quarters);
        const after = Math.max(index == -1 ? timestamps.length-1 : index, 1);
        const [a, b] = [timestamps[after-1], timestamps[after]];
        if(!b || b.qstamp == a.qstamp) return a.tstamp;
        return a.tstamp + (quarters - a.qstamp)/(b.qstamp - a.qstamp)*(b.tstamp - a.tstamp);
    }

    #processActiveNotes() {
        this.micAnalyser.analyseMic(this.musicData.activeNotes);
        for (const noteObj of this.musicData.activeNotes){
            const {valid, score} = this.#validateNote(noteObj.id, false);
            const played = noteObj.playing == null ? "" : this.wrongNote.nameOf(noteObj.id, noteObj.written, noteObj.playing);
            this.diagramHelper.updateNoteDiagram(score, noteObj.centDeviations, noteObj.maxCountDeviations, this.musicData.noteDiagramMap[noteObj.id], -Math.sign(noteObj.wrong ?? 0), played);
            // Verschwindet erst, wenn der richtige oder ein anderer Ton kommt
            if(noteObj.wrong) this.wrongNote.show(noteObj.id, noteObj.written, noteObj.wrong);
            else if(noteObj.wrong === 0) this.wrongNote.clear();
            if (this.#isLearning()){
                const now = Date.now();
                if((noteObj.score[noteObj.score.length-1] || 0) < 0.1){
                    noteObj.startTime = now;
                }

                if(this.options.state == "waiting"){
                    this.#setState("running");
                    this.#nextStepAt = performance.now() + (noteObj.startTime+noteObj.duration)-now;
                    this.#schedule(()=> {this.step(false)}, this.#nextStepAt);
                }
            }
        }
    }  

    #scrollToNote(noteId) {
        this.#position = this.#measureOf.get(noteId) ?? this.#position;
        this.dispatchEvent(new CustomEvent("position", {detail:noteId}));
    }
    
    /**
     * Rechnet eine midinumer zu einer frequnz um.
     * @param {number} midiNoteNumber 
     * @returns {number}
     */
    #midiToFrequency(midiNoteNumber) {
        const A4_MIDI = 69;
        return getTuning() * Math.pow(2, (midiNoteNumber - A4_MIDI) / 12);
    }

    /**
     * Überprüft gespielte Note
     * @param {string} id
     * @param {boolean} [isFinalCheck] Wenn true wird der Score in die finale Statistik gepackt.
     * @returns {{valid:boolean, score:number}} Wert ob akzeptabel war.
     */
    #validateNote(id, isFinalCheck = false) {
        const note = this.musicData.activeNotesMap[id];
        if (!note) {
            // Bei nicht laufendem Zustand sofort auflösen/abbrechen
            console.warn("No note")
        }

        let score;
        if(this.sheetData.options.noteAnalyse == "declining"){
            score = note.score.length === 0 
            ? 0 
            : note.score.reduce((res, curr, i) => res + (curr * (note.score.length - i)), 0) / ((note.score.length * (note.score.length + 1)) / 2);
        }else{
            score = note.score.length === 0 ? 0:note.score.reduce((res, curr) => res + curr)/note.score.length;
        }

        // Logik zum Färben und Prüfen (unverändert, außer Intervall-Logik)
        let flagAllpassed = true;
        let color ="";
        const noteElm = this.musicSheet.byId(note.id);
        if (score > 1-(this.options.centOptions.greenRadius/this.options.centOptions.analyseRadius)) {
            color = 'var(--score-good)';
        } else if (score > 1-(this.options.centOptions.yellowRadius/this.options.centOptions.analyseRadius)) {
            color = 'var(--score-okay)';
        } else {
            flagAllpassed = false;
            color = 'var(--score-bad)';
        }

        noteElm?.style.setProperty('--note-color', color);
        if (isFinalCheck) {
            // Nach einer Pause kommt der Takt noch einmal, dann zählt der neue Versuch statt beider
            const previous = this.#scored.get(note.id);
            this.#scored.set(note.id, score);
            this.sheetData.score.scoresSum += score - (previous ?? 0);
            this.sheetData.score.scoresAmount += previous === undefined ? 1 : 0;

            // Im Lernmodus wird gewartet, bis der Ton stimmt. Das sagt nichts über schwache Takte.
            const measureId = noteElm?.closest("g.measure")?.id;
            if(measureId && !this.#isLearning()){
                this.#run[measureId] ??= {sum:0, count:0};
                this.#run[measureId].sum += score - (previous ?? 0);
                this.#run[measureId].count += previous === undefined ? 1 : 0;
            }
            this.sheetData.style.notesValidationCss.textContent += `[id="${note.id}"]{--note-color:${color}}`
        }

        return {valid:flagAllpassed,score:score};
    }

    /**
     * Setzt Musik Sichbarkeit 
     */
    async setInstrumentVisibility(){
        this.#showLoadingAnimation(true);
        const rawSheetString = await this.db_helper.getActiveSheetBuffer();
        const parser = new DOMParser();
        const xml = parser.parseFromString(rawSheetString.sheetBuffer, "text/xml");
        await this.#loadVoiceParts(rawSheetString.sheetBuffer, xml);
        this.#singers = findSingers(this.sheetData.instruments, xml);

        this.sheetData.staffInstrumentMap.internal = {};
        const staffs = [...new Set(this.sheetData.instruments.flatMap(({staffNumbers}) => staffNumbers))];
        // Eine Zeile verschwindet oder wird grau, wenn das für alle Stimmen darin gilt
        const hiddenInstruments = staffs.filter(staff => this.#instrumentsOn(staff).every(({visible}) => !visible));
        // Ist keine Stimme die eigene, bleiben alle kräftig
        const hasOwn = this.sheetData.instruments.some(({visible, analyse}) => visible && analyse);
        const otherStaffs = !hasOwn ? [] : staffs.filter(staff => this.#instrumentsOn(staff).every(({visible, analyse}) => !visible || !analyse));
        this.measures = [...xml.querySelectorAll("measure")].map((measure, index) => ({id:measure.getAttribute("xml:id"), n:measure.getAttribute("n") || String(index+1)}));
        
        // Plaziere ggf. Notennamen
        const instrumentsWithNoteNames = this.sheetData.instruments.filter((e)=> this.sheetData.options.showNoteNames.includes(e.id));
        for(const instrument of instrumentsWithNoteNames){
            for(const staffNumber of instrument.staffNumbers){
                const isLower = instrument.part == "lower";
                const hasBoth = instrumentsWithNoteNames.some(other => other !== instrument && other.staffNumbers.includes(staffNumber));
                for(const note of xml.querySelectorAll(`staff[n="${staffNumber}"] note`)){
                    const owners = this.#ownersOf(note.getAttribute("xml:id"), staffNumber);
                    // Gemeinsame Noten nur einmal beschriften
                    if(!owners.includes(instrument) || (isLower && hasBoth && owners.length > 1)) continue;
                    const text = `<dir startid="#${note.getAttribute("xml:id")}" place="${isLower && hasBoth ? "below" : "above"}">${note.getAttribute("pname")}</dir>`;
                    note.closest("measure").insertAdjacentHTML("beforeend",text);
                }
            }
        }

        // Zwei Stimmen in einer Zeile: eine ausblenden oder grau zeigen, solange die Zeile noch ihre Nummer aus der Datei hat
        const {parts} = this.#voiceParts;
        const hiddenVoices = new Map();
        const mixedStaffs = new Set();
        for(const staff of this.#voiceParts.staffs){
            if(hiddenInstruments.includes(staff)) continue;
            const hidden = this.#instrumentsOn(staff).find(({visible}) => !visible);
            if(hidden) hiddenVoices.set(staff, hidden.part);
            if(hasOwn && !otherStaffs.includes(staff)) mixedStaffs.add(staff);
        }
        hideVoices(xml, parts, hiddenVoices);
        if(mixedStaffs.size > 0) markOthers(xml, parts, mixedStaffs, (id, staff) => !this.#isPractised(id, staff));
        if(hasOwn) markOtherSigns(xml, otherStaffs);
        // Manche Dateien drucken einzelne Zeilen kleiner. Am Bildschirm wären sie schlecht zu lesen, auf der Papierseite bleibt es wie gedruckt
        if(this.options.view != "paper") xml.querySelectorAll("staffDef[scale]").forEach(elm => elm.removeAttribute("scale"));
        // Selbst gewählt gilt es überall
        const staffSizes = new Map(this.sheetData.instruments.flatMap(({id, staffNumbers}) => staffNumbers.map(staff => [staff, this.sheetData.options.staffSizes?.[id]])).filter(([, size]) => size));
        for(const elm of xml.querySelectorAll("staffDef")){
            const size = staffSizes.get(Number(elm.getAttribute("n")));
            if(size) elm.setAttribute("scale", `${size}%`);
        }

        // Lösche temporär alle Instrumnte die ausgeblendet werden aus mei-Datei

        const reorderElemts = (elms, att) => {
            for(const elm of elms){
                const staffNumber = parseInt(elm.getAttribute(att));
                let newStaffNumber = staffNumber;
                if(hiddenInstruments.includes(staffNumber)){
                    elm.remove();
                } else{
                    hiddenInstruments.map(e => {if(staffNumber > e ) newStaffNumber--});
                    elm.setAttribute(att, newStaffNumber);

                    this.sheetData.staffInstrumentMap.internal[newStaffNumber] = staffNumber;
                }
            }
        }
        reorderElemts(xml.querySelectorAll(`staff, staffDef`), "n");
        reorderElemts(xml.querySelectorAll(`[staff]`), "staff");

        
        for(const elm of xml.querySelectorAll(`staffGrp:not(:has(staffDef))`)){
            elm.remove();
        }

        

        //Render ggf eigenen Text
        for(const obj of this.sheetData.noteAnnotations){
            const measureObj = xml.querySelector(`measure:has(note[*|id="${obj.id}"])`);
            const text = `<dir startid="#${obj.id}" place="above">${escapeHtml(obj.text)}</dir>`;
            // Die Note kann gerade ausgeblendet sein
            measureObj?.insertAdjacentHTML("beforeend", text);
        }
    
        // Auf Papierseiten stehen dieselben Takte in einer Zeile wie auf Papier
        if(this.options.view == "paper"){
            const {lines} = await this.paperLayout();
            this.musicSheet.hasPrintedLines = lines.length > 1 && this.musicSheet.paperSize?.lines.join() === lines.join();
            const measures = xml.querySelectorAll("measure");
            xml.querySelectorAll("sb, pb").forEach(elm => elm.remove());
            for(const index of lines) if(index > 0) measures[index]?.before(xml.createElementNS("http://www.music-encoding.org/ns/mei", "sb"));
        }

        const serializer = new XMLSerializer();

        // Färbe  Noten von nicht analysierten Instrumenten
        const staffInstrumentMapRev = Object.entries(this.sheetData.staffInstrumentMap.internal).reduce((acc, [mapStaff, realStaff]) => {
            acc[realStaff] = mapStaff;
            return acc;
        }, {});

        // Die eigenen Noten bekommen dazu einen dünnen Rand. Halbe und ganze sind innen hohl und fallen sonst kaum auf
        const others = [...otherStaffs.filter(e => staffInstrumentMapRev[e]).map(e => `[data-n="${staffInstrumentMapRev[e]}"]`), ".other-voice"];
        const hasOthers = otherStaffs.some(staff => staffInstrumentMapRev[staff]) || [...mixedStaffs].some(staff => this.#instrumentsOn(staff).some(({visible, analyse}) => visible && !analyse));
        this.sheetData.style.noAnalyseCSS.textContent = !hasOthers ? "" : `
            ${others.join(", ")}{fill:var(--other-voice)}
            ${others.map(selector => selector == ".other-voice" ? selector : `${selector} :is(.note, .chord, .rest, .beam, .tuplet)`).join(", ")}{color:var(--other-voice)}
            .shared-text{fill:var(--text-color); color:var(--text-color)}
            :is(g.note, g.chord):not(${others.flatMap(selector => [selector, `${selector} *`]).join(", ")}) :is(.notehead use, .stem path, .stem rect){color:var(--note-color, var(--text-clr)); stroke:currentColor; stroke-width:40px}`;

        this.musicSheet.view = this.options.view;
        await this.musicSheet.loadMusic(serializer.serializeToString(xml), this.sheetData.options.bpm/this.sheetData.options.defaultBPM);
        await this.stop({review:false});
        this.#loadPayerData();
        this.#applyVolumes();
        this.#loadBackground();
        this.#showLoadingAnimation(false);
    }

    async settings(){
        const {instruments, options} = this.sheetData;
        const all = instruments.length;
        const field = (name, info, content, type="") => `<div class="field ${type}"><h3>${name}${infoButton(info)}</h3>${content}</div>`;
        const toggle = (key, name, info) => field(name, info, `<input type="checkbox" name="${key}" aria-label="${name}" data-shape="toggle" ${options[key] ? "checked" : ""}>`, "switch");
        const select = (id, name, values, selected) => `<select id="${id}" name="${name}">${Object.entries(values).map(([value, text]) => `<option value="${value}" ${value == selected ? "selected" : ""}>${text}</option>`).join("")}</select>`;
        const voices = (id, isSelected) => `<select id="${id}" name="${id}" multiple>${instruments.map(instrument => `<option value="${instrument.id}" ${isSelected(instrument) ? "selected" : ""}>${escapeHtml(voiceName(instrument))}</option>`).join("")}</select>`;
        const staffs = instruments.filter(({part}) => part != "lower");
        const html = `<div class="sheet-settings">
            <section>
                <h2>${t("sheet.instruments")}</h2>
                ${field(t("sheet.note_names"), "note_names", voices("showNoteNames", ({id}) => options.showNoteNames.includes(id)))}
                ${field(t("sheet.tone"), "tone", select("sheet_tone", "noteAnalyse", {holding:t("sheet.tone_holding"), declining:t("sheet.tone_declining")}, options.noteAnalyse))}
                ${field(t("sheet.transpose"), "transpose", `<div class="transpose">${instruments.filter(({part}) => part != "lower").map(({id, name, transSemi}) => `
                    <div><span>${escapeHtml(name)}</span><input type="number" name="transSemi[][transSemi]" value="${transSemi}" aria-label="${escapeHtml(name)}"><input type="hidden" name="transSemi[][id]" value="${id}"></div>`).join("")}</div>`, "wide")}
            </section>
            <section>
                <h2>${t("sheet.display")}</h2>
                ${field(t("sheet.view"), "view", select("sheet_view", "view", {auto:t("sheet.view_auto"), paper:t("sheet.view_paper"), line:t("sheet.view_line")}, getView()))}
                ${all > 1 ? field(t("sheet.small_staffs"), "small_staffs", `<select id="smallStaffs" name="smallStaffs" multiple>${staffs.map(({id, name}) => `<option value="${id}" ${options.staffSizes?.[id] ? "selected" : ""}>${escapeHtml(name)}</option>`).join("")}</select>`) : ""}
                ${all > 1 ? `<div class="transpose wide staff-sizes">${staffs.map(({id, name}) => `
                    <div data-staff="${id}"><span>${escapeHtml(name)} (%)</span><input type="number" name="staffSizes[][size]" value="${options.staffSizes?.[id] ?? SMALL_STAFF}" min="${STAFF_LIMITS[0]}" max="${STAFF_LIMITS[1]}" step="5" aria-label="${escapeHtml(name)} (%)"><input type="hidden" name="staffSizes[][id]" value="${id}"></div>`).join("")}</div>` : ""}
                ${field(t("sheet.rests"), "skip_rests", this.options.together ? `<p id="sheet_skipRest_together">${t("sheet.skip_never")}</p>` : select("sheet_rests", "skipRest", {auto:t("sheet.skip_auto"), ask:t("sheet.skip_ask"), never:t("sheet.skip_never")}, options.skipRest))}
                ${toggle("showReview", t("sheet.show_feedback"), "feedback")}
                ${toggle("showStageNotes", t("sheet.stage_notes"), "stage_notes")}
            </section>
            <section>
                <h2>${t("sheet.diagrams")}</h2>
                ${toggle("showNoteDiagramsOnAnalyse", t("sheet.while_practising"), "diagram_practise")}
                ${toggle("showNoteDiagramOnTab", t("sheet.on_tap"), "diagram_tap")}
            </section>
        </div>`;

        const onInsert = (dialogId) => {
            const dialog = document.getElementById(dialogId);
            const picker = new SelectPicker({
                lang:"app",
                translations:{app:{save:t("common.save"), cancel:t("common.cancel"), search:t("common.search"), search_nodata:t("common.no_data"), reset:t("common.reset"), empty:t("common.nothing_selected")}},
                options:{saveButton:true, search:false}
            });
            // Bei vielen Stimmen passen nicht alle Namen ins Feld
            const summary = (amount, chosen) => {
                if(amount == 0) return t("common.nothing_selected");
                if(amount == all && amount > 2) return t("sheet.all_voices", {n:amount});
                const names = chosen.map(option => option.textContent.trim());
                return names.length > 2 ? `${names.slice(0, 2).join(", ")} +${names.length - 2}` : names.join(", ");
            };
            const titles = {showNoteNames:t("sheet.note_names"), smallStaffs:t("sheet.small_staffs"), sheet_tone:t("sheet.tone"), sheet_view:t("sheet.view"), sheet_rests:t("sheet.rests")};
            for(const select of dialog.querySelectorAll("select")) picker.create(select, {title:titles[select.id], ...(select.multiple ? {summary} : {})});

            // Nur die gewählten Zeilen haben eine Größe
            const small = dialog.querySelector("#smallStaffs");
            const showSizes = () => {
                const chosen = [...small.selectedOptions].map(({value}) => value);
                for(const elm of dialog.querySelectorAll("[data-staff]")) elm.hidden = !chosen.includes(elm.dataset.staff);
            };
            small?.addEventListener("change", showSizes);
            if(small) showSizes();
        };

        const {submit, data} = await userDialog({
            title:t("common.settings"),
            content:html,
            type:"normal",
            confirmText:t("common.save"),
            onInsert,
        });
        if(!submit) return;

        setView(data.view);
        this.dispatchEvent(new CustomEvent("view"));
        if(!this.options.together) options.skipRest = data.skipRest;
        options.noteAnalyse = data.noteAnalyse;
        options.showNoteNames = (data.showNoteNames ?? []).map(Number);
        const small = (data.smallStaffs ?? []).map(Number);
        options.staffSizes = Object.fromEntries((data.staffSizes ?? []).filter(({id}) => small.includes(Number(id)))
            .map(({id, size}) => [id, Math.min(Math.max(Math.round(Number(size)) || SMALL_STAFF, STAFF_LIMITS[0]), STAFF_LIMITS[1])]));
        for(const key of ["showNoteDiagramsOnAnalyse", "showNoteDiagramOnTab", "showReview", "showStageNotes"]) options[key] = data[key];
        // Zwei Stimmen in einer Zeile spielen in derselben Stimmung
        for(const {id, transSemi} of data.transSemi) for(const instrument of this.#instrumentsOn(instruments[id].staffNumbers[0])) instrument.transSemi = Number(transSemi) || 0;
        await this.db_helper.setSheetOptions(this.sheetData.sheetId, options);
        await this.db_helper.updateSheetInstruments(this.sheetData.sheetId, this.sheetData);
        await this.setInstrumentVisibility();
    }

    /**
     * Verwaltet den Ladebildschirm
     * @param {boolean} loading 
     */
    #showLoadingAnimation(loading){
        if(loading){
            this.options.loadingScreen.push(1);
            document.body.setAttribute("data-loading", "");
        }else{
            this.options.loadingScreen.pop();
            if(this.options.loadingScreen.length == 0){
                document.body.removeAttribute("data-loading");
            }
        }
        
    }
}