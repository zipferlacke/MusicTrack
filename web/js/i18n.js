/**
 * Texte der App: appdata/lang/<sprache>.json, Aufbau wie in WMap. Fehlt in einer Sprache etwas, gilt Deutsch.
 *
 *   t("home.recent")                       Text
 *   t("play.measure", {n:5})               mit Platzhalter {n}
 *   t("common.pieces", {n:3})              Einzahl/Mehrzahl nach n
 *   <h2 data-i18n="home.recent">           fest im HTML, auch data-i18n-placeholder, -title, -aria-label
 *
 * Neue Sprache: Datei dazulegen, in languages.json und sw.js eintragen, node tools/check-lang.mjs prüft sie.
 *
 * js/start.js lädt erst die Texte und dann die Seite, so haben alle Module gleich ihre Texte. Ein await direkt in diesem
 * Modul (wie in WMap) geht nicht: Safari und GNOME Web starten dann Module, bevor die Texte da sind.
 */
const KEY = "musictrack-lang";
const SOURCE = "de_DE";
/** Wenn es die Sprache vom Gerät nicht gibt */
const DEFAULT = "en_GB";

async function read(file){
    try{
        const response = await fetch(new URL(`../appdata/lang/${file}.json`, import.meta.url));
        return response.ok ? await response.json() : null;
    }catch{
        return null;
    }
}

/** @type {{code:string, name:string}[]} */
export let languages = [];

/**
 * Passende Sprache zu denen vom Gerät: erst genau (en-GB), dann dieselbe Sprache (en-US → en_GB)
 * @param {string[]} codes
 * @param {readonly string[]} device
 */
export function matchLanguage(codes, device){
    // Norwegisch meldet sich je nach Gerät als no, nb oder nn
    const base = (code) => code.split(/[-_]/)[0].replace(/^(no|nn)$/, "nb");
    for(const wanted of device){
        const hit = codes.find(code => code === wanted.replace("-", "_")) ?? codes.find(code => base(code) === base(wanted));
        if(hit) return hit;
    }
    return DEFAULT;
}

/** Sprache vom Gerät */
export let deviceLanguage = SOURCE;
/** Gewählte Sprache, null = automatisch */
export let chosenLanguage = null;

/** @param {string|null} code null = automatisch */
export function setLanguage(code){
    if(code) localStorage.setItem(KEY, code);
    else localStorage.removeItem(KEY);
    chosenLanguage = code;
}

let own = null;
let base = null;
/** Für Sortierung und Zahlen, z. B. "de-DE" */
export let locale = "de-DE";
let plurals = new Intl.PluralRules(locale);

/** Lädt die Texte und übersetzt die Seite */
export async function loadTexts(){
    languages = await read("languages") ?? [];
    const codes = languages.map(({code}) => code);
    deviceLanguage = matchLanguage(codes, navigator.languages ?? [navigator.language]);
    chosenLanguage = codes.find(code => code === localStorage.getItem(KEY)) ?? null;

    const wanted = chosenLanguage ?? deviceLanguage;
    const [texts, source] = await Promise.all([read(wanted), wanted == SOURCE ? null : read(SOURCE)]);
    own = texts;
    base = source ?? texts;
    locale = own?._meta.locale ?? "de-DE";
    plurals = new Intl.PluralRules(locale);
    translatePage();
}

const find = (data, key) => key.split(".").reduce((entry, part) => entry?.[part], data);

/**
 * @param {string} key
 * @param {Object<string, *>} [values]
 * @returns {string}
 */
export function t(key, values){
    let text = find(own, key) ?? find(base, key);
    if(text && typeof text == "object") text = text[plurals.select(values?.n ?? 0)] ?? text.other;
    if(typeof text != "string") return key;
    return values ? text.replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all) : text;
}

/**
 * Fehlertexte vom Server und aus der nativen App kommen auf Deutsch
 * @param {string} message
 * @returns {string}
 */
export function translateError(message){
    for(const [key, text] of Object.entries(base?.server ?? {})){
        const [before, after] = text.split("{code}");
        if(message === text) return t(`server.${key}`);
        if(after !== undefined && message.startsWith(before)) return t(`server.${key}`, {code:message.slice(before.length)});
    }
    return message;
}

/** @param {number} bytes @returns {string} z.B. „1,4 MB“ */
export function formatSize(bytes){
    const [value, unit] = bytes < 1e6 ? [Math.max(1, Math.round(bytes/1e3)), "kilobyte"] : bytes < 1e9 ? [bytes/1e6, "megabyte"] : [bytes/1e9, "gigabyte"];
    return new Intl.NumberFormat(locale, {style:"unit", unit, maximumFractionDigits:value < 10 && unit != "kilobyte" ? 1 : 0}).format(value);
}

/** Vergleich für die Sortierung von Namen */
export const compareNames = (a, b) => a.localeCompare(b, locale, {numeric:true});

/** Übersetzt die festen Texte im HTML */
function translatePage(){
    for(const elm of document.querySelectorAll("[data-i18n]")) elm.textContent = t(elm.dataset.i18n);
    for(const name of ["placeholder", "title", "aria-label"]){
        for(const elm of document.querySelectorAll(`[data-i18n-${name}]`)) elm.setAttribute(name, t(elm.getAttribute(`data-i18n-${name}`)));
    }
    document.documentElement.lang = locale.split("-")[0];
    // Bis hierhin sind die Texte unsichtbar (css/controll.css), sonst blitzt kurz Deutsch auf
    document.documentElement.toggleAttribute("data-translated", true);
}
