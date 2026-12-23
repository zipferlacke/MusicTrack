import {showBanner} from "../libs/wuefl-libs/banner/banner.js";
import {t} from "./i18n.js";
import {activeSession, reportActivity} from "./jam/session.js";
import {MusicDiagrams} from "./music_digramms.js";
import {MicAnalyser} from "./music_mic_analyser.js";
import {getTuning} from "./tuning.js";
import {ScreenWakeLock} from "./wake_lock.js";

/** Leere Saiten als Midi-Werte, so angeordnet wie auf dem Instrument. Ohne Saiten zählt jeder Ton. */
const INSTRUMENTS = {
    guitar:[40, 45, 50, 55, 59, 64],
    bass:[28, 33, 38, 43],
    bass5:[23, 28, 33, 38, 43],
    ukulele:[67, 60, 64, 69],
    violin:[55, 62, 69, 76],
    viola:[48, 55, 62, 69],
    cello:[36, 43, 50, 57],
    doublebass:[28, 33, 38, 43],
    mandolin:[55, 62, 69, 76],
    any:[],
};
const NAMES = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];
const KEY = "musictrack-tuner";

/** Abstand der Messungen in ms */
const INTERVAL = 50;
/** So viele Messungen passen in das Diagramm */
const POINTS = 100;
/** Cent: Höhe vom Diagramm, gelber und grüner Bereich */
const RANGE = 75, NEAR = 20, IN_TUNE = 5;
/** So viele Messungen muss eine Saite stimmen, bis sie als fertig gilt */
const DONE_AFTER = 12;

const nameOf = (midi) => NAMES[midi % 12];
const elm = (id) => document.getElementById(id);

const context = new AudioContext();
// Doppelt so lang wie beim Mitspielen, das macht tiefe Saiten genauer
const mic = new MicAnalyser(context, null, {fftSize:8192, lowestFrequency:23});
const wakeLock = new ScreenWakeLock();
const diagrams = new MusicDiagrams();
const diagram = diagrams.createNoteDiagram({id:"tuner", centVarianceAnalyse:RANGE, centVarianceOk:NEAR, centVarianceTop:IN_TUNE});

let instrument = null;
let timer = null;
/** Von Hand gewählte Saite (Index), null = die App erkennt sie */
let fixed = null;
/** Ziel, das gerade gilt: Midi-Wert und Index der Saite */
let target = null;
/** Anderes Ziel, das sich erst ein paar Messungen lang bestätigen muss */
let next = {midi:null, count:0};
let recent = [];
let curve = [];
let inTune = 0;
let silence = 0;

function showInstruments(){
    elm("instruments").innerHTML = Object.keys(INSTRUMENTS).map(name => `<label><input type="radio" name="instrument" value="${name}">${t(`tuner.instruments.${name}`)}</label>`).join("");
    // click statt change: so geht es auch mit dem schon gewählten Instrument los
    elm("instruments").addEventListener("click", (e) => {if(e.target.matches("input")) choose(e.target.value)});
}

function choose(name){
    instrument = name;
    localStorage.setItem(KEY, name);
    fixed = null;
    elm("strings").replaceChildren(...INSTRUMENTS[name].map((midi, index) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = nameOf(midi);
        button.setAttribute("aria-pressed", false);
        button.addEventListener("click", () => {
            fixed = fixed === index ? null : index;
            [...elm("strings").children].forEach((other, i) => other.setAttribute("aria-pressed", i === fixed));
            reset();
        });
        return button;
    }));
    reset();
    listen();
}

/** Fängt mit einer neuen Saite an */
function reset(){
    target = fixed === null ? null : {midi:INSTRUMENTS[instrument][fixed], index:fixed};
    next = {midi:null, count:0};
    recent = [];
    curve = [];
    inTune = 0;
    silence = 0;
    draw(null);
}

async function listen(){
    if(timer) return;
    // Ohne Fingertipp darf die Seite je nach Browser noch nicht zuhören
    if(context.state != "running") elm("status").textContent = t("tuner.tap");
    try{
        if(!await mic.startListinig()) return;
    }catch(error){
        console.warn("Mikrofon nicht verfügbar:", error);
        elm("status").textContent = t("tuner.tap");
        return showBanner(t("play.no_microphone"), "warning", 5000);
    }
    clearInterval(timer);
    timer = setInterval(measure, INTERVAL);
    wakeLock.enable();
    draw(null);
}

function pause(){
    clearInterval(timer);
    timer = null;
    mic.stopListinig();
    wakeLock.disable();
}

function measure(){
    const heard = mic.listenPitch();
    if(heard === null){
        silence++;
        inTune = 0;
        if(silence == 4) recent = [];
        // Kurze Aussetzer nicht gleich als Stille zeigen
        return silence >= 10 ? draw(null) : undefined;
    }
    silence = 0;
    const pitch = 69 + 12*Math.log2(heard/getTuning());
    // Neuer Anschlag auf einer anderen Saite: alte Werte zählen nicht mehr
    if(recent.length && Math.abs(pitch - recent.at(-1)) > 0.8) recent = [];
    recent = [...recent, pitch].slice(-5);
    // Der mittlere Wert, einzelne Ausreißer fallen so heraus
    const steady = recent.toSorted((a, b) => a - b)[recent.length >> 1];
    if(recent.length < 3 || !aim(steady)) return;

    const cents = (steady - target.midi)*100;
    curve = [...curve, Math.max(-RANGE, Math.min(RANGE, cents))].slice(-POINTS);
    inTune = Math.abs(cents) <= IN_TUNE ? inTune + 1 : 0;
    const string = elm("strings").children[target.index];
    if(inTune == DONE_AFTER) string?.toggleAttribute("data-done", true);
    // Beim Nachstimmen wieder verstimmt
    else if(Math.abs(cents) > NEAR) string?.removeAttribute("data-done");
    draw(cents, steady);
}

/**
 * Sucht die Saite, die am nächsten liegt
 * @param {number} pitch Midi-Wert mit Nachkommastellen
 * @returns {boolean} false = noch nicht sicher
 */
function aim(pitch){
    if(fixed !== null) return true;
    const strings = INSTRUMENTS[instrument];
    const midi = strings.length ? strings.reduce((best, string) => Math.abs(string - pitch) < Math.abs(best - pitch) ? string : best) : Math.round(pitch);
    if(midi === target?.midi){
        next.count = 0;
        return true;
    }
    next = {midi, count:midi === next.midi ? next.count + 1 : 1};
    if(next.count < 3) return false;
    target = {midi, index:strings.indexOf(midi)};
    curve = [];
    inTune = 0;
    return true;
}

/**
 * @param {number|null} cents Abstand zum Ziel, null = es klingt nichts
 * @param {number} [pitch] was klingt
 */
function draw(cents, pitch){
    const direction = cents === null || Math.abs(cents) <= IN_TUNE ? 0 : -Math.sign(cents);
    diagrams.updateNoteDiagram(0, curve, POINTS, diagram, direction, cents === null ? "" : nameOf(Math.round(pitch)));
    [...elm("strings").children].forEach((button, index) => button.toggleAttribute("data-active", index === target?.index && (cents !== null || fixed !== null)));

    const strings = [...elm("strings").children];
    let text;
    if(!instrument) text = t("tuner.choose");
    else if(!timer) text = t("tuner.tap");
    else if(cents === null) text = strings.length && strings.every(button => button.hasAttribute("data-done")) ? t("tuner.all_done") : strings.length ? t("tuner.play_string") : t("tuner.play_any");
    else if(direction == 0) text = t("tuner.in_tune");
    // Weit weg sind Cent nur noch eine große Zahl
    else if(cents <= -100) text = t("tuner.far_low", {name:nameOf(target.midi)});
    else if(cents >= 100) text = t("tuner.far_high", {name:nameOf(target.midi)});
    else if(cents < 0) text = t("tuner.low", {n:Math.round(-cents)});
    else text = t("tuner.high", {n:Math.round(cents)});
    elm("status").textContent = text;
}

showInstruments();
elm("diagram").append(diagram);
elm("pitch").textContent = `A4 = ${getTuning()} Hz`;

const last = localStorage.getItem(KEY);
if(last in INSTRUMENTS){
    document.querySelector(`#instruments [value="${last}"]`).checked = true;
    choose(last);
}else draw(null);

document.addEventListener("pointerdown", () => {if(context.state != "running") context.resume()});
document.addEventListener("visibilitychange", () => {
    if(document.hidden) pause();
    else if(instrument) listen();
});

const session = activeSession();
if(session) reportActivity(() => session.touch());
