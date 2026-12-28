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
import {ScreenWakeLock} from "./wake_lock.js";
import {composerName, escapeHtml} from "./utils.js";
import { mergeRun } from "./practice.js";
import { InkLayer } from "./ink.js";
import * as Types from "./types.js";
// import { AudioContext } from 'https://jspm.dev/standardized-audio-context';
// import { Soundfont } from 'https://cdn.jsdelivr.net/npm/smplr@0.16.3/+esm'




/**
 * Meldet Änderungen als Events: "sheet" (Stück geladen), "state" (Zustand),
 * "section" (Abschnitt), "bpm" (Tempo von Hand geändert), "sound" (Vorspielen an oder aus), "stats" (Ergebnis je Takt) und "finished" (Durchgang beendet).
 */
export class MusicEngine extends EventTarget{
    /**
     * @type {{sound:Boolean, analyse:Boolean, state:"idle"|"running"|"paused"|"waiting"|"review"|"edit", playIndex:number, edit:boolean, load:boolean, listinigQualityMs:number, centOptions:{analyseRadius:number,yellowRadius:number, greenRadius:number}}}
     */
    options = {sound:false, analyse:true, together:false, state:"idle", view:"line", playIndex:0, edit:false, load:true, loadingScreen:[], centOptions:{analyseRadius:75, yellowRadius:25, greenRadius:10}, listinigQualityMs:25}
    /** Hält beim Spielen den Bildschirm an */
    #wakeLock = new ScreenWakeLock();

    #defaultOptions = {mode:"normal", bpm:120, defaultBPM:120, firstOpen:true, skipRest:"auto", noteAnalyse:"declining", showNoteNames:[], showNoteDiagramsOnAnalyse:false, showNoteDiagramOnTab:false, showReview:true};

    /** Bereits geladene Klänge nach Name */
    #sounds = {};

    /** @type {Map<number, GainNode>} Regler von jeder Stimme (Instrument-Id) */
    #voiceGains = new Map();
    /** Ausgeblendete Stimmen, die man trotzdem hört */
    #background = new BackgroundVoices();
    /** Deren Töne bis zum nächsten Schritt */
    #backgroundTimers = new Set();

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
            staffMap:() => this.sheetData.staffInstrumentMap.internal,
            onChange:(strokes) => {
                this.db_helper.updateSheet(this.sheetData.sheetId, sheet => {sheet.ink = strokes});
                this.dispatchEvent(new CustomEvent("ink"));
            }
        });
        this.musicSheet.onRender = () => {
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

        this.audioCTX = new AudioContext();

        this.micAnalyser = new MicAnalyser(this.audioCTX, this.sheetData.htmlElm.micGraphElm, {listinigQualityMs:this.options.listinigQualityMs, centVarianceAnalyse:this.options.centOptions.analyseRadius});
        this.diagramHelper = new MusicDiagrams();
        this.wrongNote = new WrongNote();

        if (navigator.maxTouchPoints > 1 && (/iPad|iPhone|iPod|MacIntel/.test(navigator.userAgent)||/iPad|iPhone|iPod|MacIntel/.test(navigator.platform))) {
            showBanner(t("play.apple_sound"), "warning", 5000);
        }

        this.sheetData.htmlElm.legend.innerHTML = `
            ${t("play.legend")}
            <li><span data-color="green"></span><span>${t("play.legend_cents", {n:this.options.centOptions.greenRadius})}</span></li>
            <li><span data-color="yellow"></span><span>${t("play.legend_cents", {n:this.options.centOptions.yellowRadius})}</span></li>
            <li><span data-color="red"></span><span>${t("play.legend_cents", {n:this.options.centOptions.analyseRadius})}</span></li>
        `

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
                // Beim Spielen in einer Zeile spielt die Breite keine Rolle
                if(this.#isPlaying && this.options.view != "pages") return;
                width = current;
                this.refresh();
            }, 200);
        }).observe(this.sheetData.htmlElm.sheetNotes);
    }

    get #isPlaying(){
        return ["running", "waiting", "paused"].includes(this.options.state);
    }

    /** Bricht die Noten neu um, auch mitten im Spielen */
    refresh(){
        if(!this.musicSheet.verovioToolkit) return;
        const inLine = this.#isPlaying && this.options.view != "pages";
        this.musicData.timestamps = inLine ? this.musicSheet.renderPlay() : this.musicSheet.renderOverview();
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
            this.section = null;
            this.#position = 0;

            this.sheetData.htmlElm.sheetTitle.textContent = rawSheetMataData.title;
            this.sheetData.htmlElm.sheetComposer.textContent = composerName(rawSheetMataData.composer);
            this.#showScore();

            this.sheetData.htmlElm.sheetBPM.value = this.sheetData.options.bpm;
            this.sheetData.htmlElm.sheetBPM.max = this.sheetData.options.defaultBPM*4;
            this.sheetData.htmlElm.sheetBPM.min = this.sheetData.options.defaultBPM*0.2;

            await this.#loadInstrumentSounds();
            this.#loadVoiceGains();

            //Initial Zustand für Visible/Analyse Select wird gesetzt
            await this.setInstrumentVisibility();
            this.ink.load(rawSheetMataData.ink);
            this.dispatchEvent(new CustomEvent("sheet", {detail:rawSheetMataData}));
        }finally{
            this.#showLoadingAnimation(false);
        }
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
        this.musicData.instrumentFontByStaff = {};
        try{
            for (const staffId of Object.keys(this.sheetData.staffInstrumentMap)){
                if(staffId == "internal") continue;
                const soundName = midiInstumentTable[this.sheetData.staffInstrumentMap[staffId].midiNumber];
                this.#sounds[soundName] ??= await Soundfont.instrument(this.audioCTX, soundName, {
                    format: 'mp3',
                    soundfont: 'MusyngKite' // Oder 'FluidR3_GM'
                });
                this.musicData.instrumentFontByStaff[staffId] = this.#sounds[soundName];
            }
        }catch(error){
            console.warn("Instrumentenklänge nicht geladen:", error);
            showBanner(t("play.no_instruments"), "warning", 5000);
        }
    }

    /**
     * Ändert das Tempo, ohne es zu speichern
     * @param {number} bpm
     */
    async setBPM(bpm){
        const {min, max} = this.sheetData.htmlElm.sheetBPM;
        this.sheetData.options.bpm = Math.min(Math.max(bpm, Math.ceil(min)), Math.floor(max));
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
        this.sheetData.htmlElm.sheetNotes.querySelectorAll("g.measure").forEach((measure, index) => {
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
     * @param {[]} array 
     */
    async #changeVisibleInstruments(array){
        for (const instrument of this.sheetData.instruments){
            if(array.includes(instrument.id)){
                instrument.analyse = instrument.analyse || instrument.visible == false;
                instrument.visible = true;
            }else{
                instrument.visible = false;
            }
        }
        await this.setInstrumentVisibility(this.sheetData.instruments);
        this.db_helper.updateSheetInstruments(this.sheetData.sheetId, this.sheetData);
    }

    #changeVisibleAnalyse(array){
        for (const instrument of this.sheetData.instruments){
            instrument.analyse = array.includes(instrument.id);                
        }
        this.setInstrumentVisibility(this.sheetData.instruments);
        this.db_helper.updateSheetInstruments(this.sheetData.sheetId, this.sheetData)
    }

    /**
     * @param {"normal"|"learn"|"listen"} mode normal = im Rhythmus, learn = es geht erst weiter, wenn der Ton stimmt,
     * listen = nur anhören, ohne Mikrofon und Punkte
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

    /** @returns {"normal"|"learn"|"listen"} */
    get mode(){
        return this.#concertMode ?? this.sheetData.options.mode;
    }

    get inConcert(){
        return this.#concertMode !== null;
    }

    /** Im Konzert geht es ohne Mikrofon und Punkte durch die Stücke, bis jemand etwas anderes wählt */
    set inConcert(active){
        if(active == this.inConcert) return;
        this.#concertMode = active ? "listen" : null;
        document.body.toggleAttribute("data-concert", active);
        this.dispatchEvent(new CustomEvent("mode", {detail:this.mode}));
    }

    /** In der gemeinsamen Probe spielen alle im Rhythmus, nur im Konzert geht es auch da ohne Bewertung */
    get #isListening(){
        return this.mode == "listen" && (!this.options.together || this.inConcert);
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
            this.#setState("running");
            this.musicData.timestamps = this.options.view == "pages" ? this.musicSheet.renderOverview() : this.musicSheet.renderPlay();
            [...this.sheetData.htmlElm.sheetNotes.querySelectorAll(`.note`)].map(noteElm => noteElm?.style.removeProperty('--note-color'));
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
        // Zusammen geht es pünktlich los, da setzen ausgeblendete Stimmen notfalls etwas später ein
        if(this.#hasBackground && !this.options.together) await this.#background.ready;
        const notesAtTime = this.musicData.timestamps[this.options.playIndex];

        if(notesAtTime.on) this.#scrollToNote(notesAtTime.on[0]);
        if(notesAtTime.restsOn) this.#scrollToNote(notesAtTime.restsOn[0]);

        this.#showLoadingAnimation(false);
        this.#wakeLock.enable();

        const beat = this.beat;
        const countTone = this.#findCountTone();

        // Alle Zeitpunkte hängen am Start. So summieren sich kleine Verzögerungen nicht auf
        // und bei der gemeinsamen Probe bleiben alle Geräte zusammen.
        const total = this.countIn;
        this.#nextStepAt = startAt ?? performance.now() + total*beat;
        const late = performance.now() - this.#nextStepAt;
        if(late > 0) this.#skipTime(late);

        const countdown = (number) => {
            if(this.options.state != "running") return;
            // Wie beim Dirigieren aufwärts: 1, 2, 3, 4
            this.dispatchEvent(new CustomEvent("count", {detail:number < 1 || total < 2 ? null : total - number + 1}));
            if(number < 1) return this.step();
            if(countTone) this.playSound(countTone.staff, countTone.pitch, beat);
            this.#schedule(()=>countdown(number-1), this.#nextStepAt - (number-1)*beat);
        }

        // Bei wenig Zeit bis zum Start nur noch die restlichen Schläge zählen
        const beatsLeft = Math.min(total, Math.max(0, Math.floor((this.#nextStepAt - performance.now())/beat + 0.05)));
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
        return 60000/(this.sheetData.options.bpm * (instruments.at(-1)?.rhythm[1] ?? 4)/4);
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
                if(!practising || instrument.analyse) return {staff, pitch:midi.pitch + instrument.transSemi};
            }
        }
        return null;
    }

    /**
     * Ordnet jedem Zeitpunkt seinen Takt zu und setzt das Ende vom gewählten Abschnitt
     */
    #limitToSection(){
        this.#measureOf = new Map();
        const elements = new Map([...this.sheetData.htmlElm.sheetNotes.querySelectorAll("g.measure")].map(elm => [elm.id, elm]));
        this.measures.forEach(({id}, index) => {
            for(const elm of elements.get(id)?.querySelectorAll("[id]") ?? []) this.#measureOf.set(elm.id, index);
        });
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
            clearTimeout(this.#stepTimer);
            this.#stopBackground();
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
        clearTimeout(this.#stepTimer);
        this.#stopBackground();
        this.#wakeLock.disable();

        this.wrongNote.clear();
        if(wasPlaying){
            this.sheetData.htmlElm.noteDiagrams.innerHTML = "";
            if(review && this.sheetData.options.showReview && !this.#isListening) this.#setState("review");
            else this.closeReview();
        }
        
        if(wasPlaying) this.#saveRun();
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
        if(Object.keys(run).length == 0) return;
        const stats = mergeRun(this.sheetData.measureStats, run, this.measures);
        this.sheetData.measureStats = stats;
        this.db_helper.updateSheet(this.sheetData.sheetId, sheet => {sheet.measureStats = stats});
        this.dispatchEvent(new CustomEvent("stats", {detail:stats}));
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
        if(skipToTime && !this.section && !this.options.together){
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
                        document.querySelector(`[id="${id}"]`)?.setAttribute("wait", "");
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
                
                if(this.sheetData.staffInstrumentMap[realStaff].analyse && !this.#isListening){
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

                if(this.options.sound){
                    this.playSound(realStaff, midi.pitch, midi.duration, this.#gainOf(realStaff));
                }
            }
        }
        if(onRestEvents){
            this.musicData.activeRests = this.musicData.activeRests.concat(onRestEvents);
        }
        

        if(!isEnd) this.#playBackground();

        const allActiveCompontents = this.musicData.activeRests.concat(Object.keys(this.musicData.activeNotesMap), this.musicData.previewNotes);
        this.#scrollToNote(allActiveCompontents[allActiveCompontents.length-1]);
        this.musicSheet.highlightNotes(allActiveCompontents);
        
        this.options.playIndex ++;
        if(!isEnd && this.options.playIndex < this.musicData.timestamps.length){
            this.#nextStepAt += this.musicData.timestamps[this.options.playIndex].tstamp - currentTimeStamp.tstamp;
            this.#schedule(()=>this.step(), this.#nextStepAt);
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
     * @param {AudioNode} [output] Regler der Stimme, sonst in voller Lautstärke
     */
    async playSound(staff, pitch, pitchDuration, output) {
        if (this.audioCTX.state === 'suspended' || this.audioCTX.state === 'interrupted') {
            await this.audioCTX.resume();
        }
        const node = this.musicData.instrumentFontByStaff[staff]?.play(pitch, this.audioCTX.currentTime, {
            gain: 100 / 127,      // Velocity umrechnen (0 bis 1)
            duration: pitchDuration / 1000,
            cents: tuningCents()
        });
        // Stimmen mit demselben Klang teilen sich den Spieler, haben aber jede einen eigenen Regler
        if(node && output){
            node.disconnect();
            node.connect(output);
        }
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
        this.#voiceGains = new Map(this.sheetData.instruments.map(({id}) => {
            const gain = this.audioCTX.createGain();
            gain.gain.value = 0;
            gain.connect(this.audioCTX.destination);
            return [id, gain];
        }));
        this.#applyVolumes();
    }

    #applyVolumes(){
        for(const instrument of this.sheetData.instruments){
            // Das Ohr hört nicht linear, im Quadrat klingt 50 % etwa halb so laut
            const level = this.options.sound && this.isHeard(instrument) ? ((instrument.volume ?? 100)/100)**2 : 0;
            this.#voiceGains.get(instrument.id)?.gain.setTargetAtTime(level, this.audioCTX.currentTime, 0.02);
        }
    }

    #gainOf(staff){
        return this.#voiceGains.get(this.sheetData.staffInstrumentMap[staff].id);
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
        return this.#background.between(from, to).filter(({staff}) => {
            const instrument = this.sheetData.staffInstrumentMap[staff];
            return instrument && !instrument.visible && this.isHeard(instrument);
        });
    }

    /** Spielt die ausgeblendeten Stimmen bis zum nächsten Schritt */
    #playBackground(){
        const {timestamps} = this.musicData;
        const {qstamp, tstamp} = timestamps[this.options.playIndex];
        const next = timestamps[this.options.playIndex+1]?.qstamp ?? Infinity;
        for(const {staff, pitch, from, to} of this.#backgroundNotes(qstamp, next)){
            const start = this.#timeAt(from);
            const play = () => this.playSound(staff, pitch + this.sheetData.staffInstrumentMap[staff].transSemi, this.#timeAt(to) - start, this.#gainOf(staff));
            if(start <= tstamp){
                play();
                continue;
            }
            const timer = setTimeout(() => {
                this.#backgroundTimers.delete(timer);
                play();
            }, start - tstamp);
            this.#backgroundTimers.add(timer);
        }
    }

    #stopBackground(){
        for(const timer of this.#backgroundTimers) clearTimeout(timer);
        this.#backgroundTimers.clear();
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
    // playSound(staff, pitch, pitchDuration){
    //     this.musicData.instrumentFontByStaff[staff].start({
    //         note: pitch, // Die MIDI Note Number
    //         velocity: 100, // Die Anschlagstärke (0-127)
    //         duration: pitchDuration/1000
    //     });
    // }

    
    #scrollToNote(noteId) {
        this.#position = this.#measureOf.get(noteId) ?? this.#position;
        this.dispatchEvent(new CustomEvent("position", {detail:noteId}));
        if(this.options.view == "pages") return;
        const noteElement = this.sheetData.htmlElm.sheetNotes.querySelector(`[id="${noteId}"]`);
        
        if (noteElement) {
            noteElement.scrollIntoView({
                behavior: 'smooth',   // Animiertes Scrollen
                block: 'nearest',      // Die Note wird vertikal in die Mitte des Containers geschoben
                inline: 'center'      // Die Note wird horizontal in die Mitte geschoben
            });
        }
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
        const noteElm = document.querySelector(`[id="${note.id}"]`);
        if (score > 1-(this.options.centOptions.greenRadius/this.options.centOptions.analyseRadius)) {
            color = 'green';
        } else if (score > 1-(this.options.centOptions.yellowRadius/this.options.centOptions.analyseRadius)) {
            color = 'yellow';
        } else {
            flagAllpassed = false;
            color = 'red';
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
        let hiddenInstruments = [];
        let cssSelectors = [];
        this.sheetData.staffInstrumentMap.internal = {};
        for (let i = 0; i < this.sheetData.instruments.length; i++) {
            const instrument = this.sheetData.instruments[i];
            if(!instrument.visible){hiddenInstruments.push(instrument.staffNumbers)}

            if(!instrument.analyse){
                cssSelectors.push(instrument.staffNumbers)
            }
        }

        
        
        const rawSheetString = await this.db_helper.getActiveSheetBuffer();
        const parser = new DOMParser();
        const xml = parser.parseFromString(rawSheetString.sheetBuffer, "text/xml");
        this.measures = [...xml.querySelectorAll("measure")].map((measure, index) => ({id:measure.getAttribute("xml:id"), n:measure.getAttribute("n") || String(index+1)}));
        
        // Plaziere ggf. Notennamen
        const instrumentsWithNoteNames = this.sheetData.instruments.filter((e)=> this.sheetData.options.showNoteNames.includes(e.id));
        for(const instrument of instrumentsWithNoteNames){
            for(const staffNumber of instrument.staffNumbers){
                for(const note of xml.querySelectorAll(`staff[n="${staffNumber}"] note`)){
                    const text = `<dir startid="#${note.getAttribute("xml:id")}" place="above">${note.getAttribute("pname")}</dir>`;
                    note.closest("measure").insertAdjacentHTML("beforeend",text);
                }
            }
        }

        // Lösche temporär alle Instrumnte die ausgeblendet werden aus mei-Datei
        hiddenInstruments = hiddenInstruments.flat();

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
            measureObj.insertAdjacentHTML("beforeend", text);
        }
    
        const serializer = new XMLSerializer();

        // Färbe  Noten von nicht analysierten Instrumenten
        cssSelectors = cssSelectors.flat();
        const staffInstrumentMapRev = Object.entries(this.sheetData.staffInstrumentMap.internal).reduce((acc, [mapStaff, realStaff]) => {
            acc[realStaff] = mapStaff;
            return acc;
        }, {});

        cssSelectors = cssSelectors.map(e => `[data-n="${staffInstrumentMapRev[e]}"]`).join(", ")
        this.sheetData.style.noAnalyseCSS.textContent = cssSelectors!= ''?`${cssSelectors}{fill:rgb(120 120 120)}`:"";

        await this.musicSheet.loadMusic(serializer.serializeToString(xml), this.sheetData.options.bpm/this.sheetData.options.defaultBPM, false);
        await this.stop({review:false});
        this.#loadPayerData();
        this.#applyVolumes();
        this.#loadBackground();
        this.#showLoadingAnimation(false);
    }

    async settings(){
        const instruments = this.sheetData.instruments; 
        const html = `
            <div class="settings_group">
                <h2 class="heading-2">${t("sheet.instruments")}</h2>
                <label for="visible_instuments">
                    <h3 class="heading-3">${t("sheet.visible")} ${infoButton("visible")}</h3>
                    <select id="visible_instuments" multiple name="visible_instuments" data-defaults='${JSON.stringify(instruments.map(instrument => instrument.id))}'>
                    ${instruments.map(instrument => `
                        <option value="${instrument.id}" ${instrument.visible?"selected": ""}>
                            ${instrument.name}
                        </option>
                    `).join(" ")}
                    </select>
                </label>
                <label for="analyse_instuments">
                    <h3 class="heading-3">${t("sheet.practise")} ${infoButton("practise")}</h3>
                    <select id="analyse_instuments" multiple name="analyse_instuments">
                    ${instruments.map(instrument => `
                        <option value="${instrument.id}" ${instrument.analyse?"selected": ""}>
                            ${instrument.name}
                    </option>
                    `).join(" ")}
                    </select>
                </label>
            </div>
            <div class="settings_group">
                <h2 class="heading-2">${t("sheet.diagrams")}</h2>
                <label for="sheet_diagrams_practise">
                    <h3>${t("sheet.while_practising")} ${infoButton("diagram_practise")}</h3>
                    <input type="checkbox" id="sheet_diagrams_practise" name="showNoteDiagramsOnAnalyse" data-shape="toggle" ${this.sheetData.options.showNoteDiagramsOnAnalyse?"checked":""}>
                </label>
                <label for="sheet_diagrams_tap">
                    <h3>${t("sheet.on_tap")} ${infoButton("diagram_tap")}</h3>
                    <input type="checkbox" id="sheet_diagrams_tap" name="showNoteDiagramOnTab" data-shape="toggle" ${this.sheetData.options.showNoteDiagramOnTab?"checked":""}>
                </label>
            </div>
            <label for="sheet_feedback">
                <h3>${t("sheet.show_feedback")} ${infoButton("feedback")}</h3>
                <input type="checkbox" id="sheet_feedback" name="showReview" data-shape="toggle" ${this.sheetData.options.showReview?"checked":""}>
            </label>
            <label for="sheet_view">
                <h3 class="heading-3">${t("sheet.view")} ${infoButton("view")}</h3>
                <select id="sheet_view" name="view"><option value="auto">${t("sheet.view_auto")}</option><option value="pages">${t("sheet.view_pages")}</option><option value="line">${t("sheet.view_line")}</option></select>
            </label>
            <div class="settings_group">
                <h2 class="heading-2">${t("sheet.more")}</h2>
                <label for="sheet_skipRest_method">
                    <h3 class="heading-3">${t("sheet.skip_rests")} ${infoButton("skip_rests")}</h3>
                    ${this.options.together ? `<p id="sheet_skipRest_together">${t("sheet.skip_never")}</p>` : `<select id="sheet_skipRest_method" name="skipRest"><option value="auto">${t("sheet.skip_auto")}</option><option value="ask">${t("sheet.skip_ask")}</option><option value="never">${t("sheet.skip_never")}</option></select>`}
                </label>
                <label for="sheet_showNoteNames_method">
                    <h3 class="heading-3">${t("sheet.note_names")} ${infoButton("note_names")}</h3>
                    <select id="sheet_showNoteNames_method" name="showNoteNames" multiple>
                        ${instruments.map(instrument => `
                        <option value="${instrument.id}" ${this.sheetData.options.showNoteNames.includes(instrument.id)?"selected": ""}>
                            ${instrument.name}
                        </option>
                    `).join(" ")}
                    </select>
                </label>
                <div>
                    <h3 class="heading-3">${t("sheet.transpose")} ${infoButton("transpose")}</h3>
                    ${instruments.map(instrument => `
                        <label>
                            <h4 class="heading-4">${instrument.name}</h4>
                            <input type="number" name="transSemi[][transSemi]" value="${instrument.transSemi}">
                        </label>
                        <input type="hidden" name="transSemi[][id]" value="${instrument.id}">

                    `).join(" ")}
                </div>
                <label for="sheet_noteanalyse_method">
                    <h3 class="heading-3">${t("sheet.tone")} ${infoButton("tone")}</h3>
                    <select id="sheet_noteanalyse_method" name="noteAnalyse"><option value="holding">${t("sheet.tone_holding")}</option><option value="declining">${t("sheet.tone_declining")}</option></select>
                </label>
            </div>
        `;
        const onInsertFunc = () =>{
            document.querySelector('#sheet_view').value = getView();
            document.querySelector('#sheet_noteanalyse_method').value = this.sheetData.options.noteAnalyse;
            // In der gemeinsamen Probe wird nie gesprungen, da steht nur „nie“
            const skipRest = document.querySelector('#sheet_skipRest_method');
            if(skipRest) skipRest.value = this.sheetData.options.skipRest;
    

            const selctpicker = new SelectPicker({
                lang:"app",
                translations:{app:{save:t("common.save"), cancel:t("common.cancel"), search:t("common.search"), search_nodata:t("common.no_data"), reset:t("common.reset"), empty:t("common.nothing_selected")}},
                options:{saveButton:true, search:false}
            });
            selctpicker.create(document.querySelector("#visible_instuments"), {
                title:t("sheet.pick_visible"),
            });
            selctpicker.create(document.querySelector("#analyse_instuments"), {
                title:t("sheet.pick_practise"),
            });
            
            selctpicker.create(document.querySelector("#sheet_view"), {
                title:t("sheet.view"),
            });
            selctpicker.create(document.querySelector("#sheet_noteanalyse_method"), {
                title:t("sheet.tone"),
            });
            if(skipRest) selctpicker.create(skipRest, {
                title:t("sheet.skip_rests"),
            });

            selctpicker.create(document.querySelector("#sheet_showNoteNames_method"), {
                title:t("sheet.note_names"),
            });

            
            document.querySelector("#visible_instuments").addEventListener("change", (e)=>{
                const source = e.currentTarget;
                const dest = document.querySelector("#analyse_instuments");
                Array.from(source.options).forEach(opt => {
                    const existing = Array.from(dest.options).find(d => d.value === opt.value);
                    if (opt.selected && !existing) {
                        const option = opt.cloneNode(true);
                        option.selected = true;
                        dest.appendChild(option);
                    }else if (opt.selected && existing) {
                        dest.appendChild(existing);
                    } else if (!opt.selected && existing) {
                        existing.remove();
                    }
                });
            });
        };

        const dialogContent = await userDialog({
            title:t("common.settings"),
            content: html,
            type:"normal",
            confirmText:t("common.save"),
            onInsert: onInsertFunc.bind(this),
        });

        
        if(dialogContent.submit){
            const data = dialogContent.data;
            console.log(data);

            setView(data.view);
            this.dispatchEvent(new CustomEvent("view"));
            if(!this.options.together) this.sheetData.options.skipRest = data.skipRest;
            this.sheetData.options.noteAnalyse = data.noteAnalyse;
            this.sheetData.options.showNoteNames = data.showNoteNames? data.showNoteNames.map(Number):[];
            this.sheetData.options.showNoteDiagramsOnAnalyse = data.showNoteDiagramsOnAnalyse;
            this.sheetData.options.showNoteDiagramOnTab = data.showNoteDiagramOnTab;
            this.sheetData.options.showReview = data.showReview;
            await this.db_helper.setSheetOptions(this.sheetData.sheetId, this.sheetData.options);

            for(const transSemi of data.transSemi){
                this.sheetData.instruments[transSemi.id].transSemi = transSemi.transSemi; 
            }
            this.db_helper.updateSheetInstruments(this.sheetData.sheetId, this.sheetData);
            
            this.#changeVisibleInstruments(data.visible_instuments);
            this.#changeVisibleAnalyse(data.analyse_instuments);

        };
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