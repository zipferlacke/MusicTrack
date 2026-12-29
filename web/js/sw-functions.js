import {headlinesHtml, readMessages, releaseHtml, versionsBetween} from "./changelog.js";
import {userDialog} from "./dialog.js";
import {t} from "./i18n.js";
import {isNative} from "./native.js";
import {compareVersions} from "./utils.js";
import {VERSION} from "./version.js";

/** Zuletzt gezeigte Neuigkeiten (localStorage). Bis 2.0.0 gab es das noch nicht. */
const SEEN_KEY = "musictrack-news";
const SEEN_BEFORE = "2.0.0";
/** „Später“ gilt bis zum nächsten Start (sessionStorage) */
const LATER_KEY = "musictrack-update-later";

/*
 * Ablauf bei einer neuen Version:
 *   1. Der Browser holt den neuen Service Worker, der lädt alle Dateien und wartet (sw.js)
 *   2. Hinweis mit den wichtigsten Neuerungen: „Aktualisieren“ oder „Später“
 *   3. Nach dem Aktualisieren die ganze Liste mit dem Verweis auf die Seite mit Bildern
 * Ohne „Aktualisieren“ bleibt es bei der bisherigen Version, auch wenn man die App schließt und wieder öffnet. Der Browser
 * aktiviert den neuen Service Worker dann zwar, der liefert aber weiter die alten Dateien (sw.js, runningVersion).
 */

/**
 * @param {object} param0
 * @param {boolean} param0.firstTime
 * @param {(version:string)=>Promise<void>} param0.funcUpdateVersion merkt sich die Version, die läuft
 * @param {boolean} [param0.showNews=true] false = hier stört ein Fenster, etwa beim Spielen
 * @returns {Promise<void>}
 */
export async function initialServiceWorker({firstTime, funcUpdateVersion, showNews=true}){
    if(firstTime){
        await welcome();
        localStorage.setItem(SEEN_KEY, VERSION);
    }
    await funcUpdateVersion(`v${VERSION}`);

    // Beides braucht nicht abgewartet zu werden, die Seite läuft schon
    (async () => {
        if(showNews) await showChanges();
        await watchUpdates(showNews);
    })().catch(error => console.warn("Update:", error));
}

async function welcome(){
    const isStandalone = window.matchMedia("(display-mode: standalone)").matches;
    if(!isStandalone && !isNative){
        await userDialog({
            title:t("start.install_title"),
            content:`
                <p>
                    ${t("start.install_text")}<br>
                    <b>${t("start.install_ios")}</b><br>
                    1. ${t("start.install_step_1")} <span class="msr" style="vertical-align:middle;">ios_share</span><br>
                    2. ${t("start.install_step_2")}
                </p>`,
            confirmText:t("start.install_confirm"),
            onlyConfirm:true,
        });
    }
    await userDialog({
        title:t("start.welcome"),
        content:`<p>${t("start.welcome_text")}<br>${t("start.welcome_privacy")}<br>${t("start.welcome_go")}</p><p>${t("settings.version")} ${VERSION}</p>`,
        confirmText:t("start.begin"),
        onlyConfirm:true
    });
}

/** Nach dem Aktualisieren: alles, was seit der zuletzt gezeigten Version neu ist */
async function showChanges(){
    const seen = localStorage.getItem(SEEN_KEY) ?? SEEN_BEFORE;
    if(compareVersions(seen, VERSION) >= 0) return;
    const versions = versionsBetween((await readMessages()).changelog, seen);
    if(versions.length > 0){
        const parts = await Promise.all(versions.map(releaseHtml));
        await userDialog({
            title:versions.length == 1 ? t("news.title", {version:versions[0].version}) : t("news.since", {version:seen}),
            content:versions.map(({version}, index) => `${versions.length > 1 ? `<h2 class="heading-2">${t("settings.version")} ${version}</h2>` : ""}${parts[index]}`).join(""),
            confirmText:t("common.ok"),
            onlyConfirm:true,
            // Auch wer von hier zur Seite mit Bildern geht, hat die Liste gesehen
            onInsert:() => localStorage.setItem(SEEN_KEY, VERSION)
        });
    }
    localStorage.setItem(SEEN_KEY, VERSION);
}

/** Meldet sich, sobald eine neue Version bereitliegt */
async function watchUpdates(showNews){
    if(!("serviceWorker" in navigator)) return;
    const registration = await navigator.serviceWorker.register("./sw.js");
    const offer = async () => {
        const worker = await newWorker(registration);
        if(worker) await offerUpdate(worker, showNews);
    };
    registration.addEventListener("updatefound", () => {
        const worker = registration.installing;
        worker?.addEventListener("statechange", () => {if(worker.state == "installed") offer()});
    });
    await offer();
}

/** @returns {Promise<ServiceWorker|null>} hat eine neuere Version bereit, ob er noch wartet oder schon aktiv ist */
async function newWorker({waiting, active}){
    if(waiting) return waiting;
    return active && compareVersions(await versionOf(active), VERSION) > 0 ? active : null;
}

/** Für „Nach Update suchen“: fragt auch nach einem „Später“ noch einmal */
export async function searchUpdate(){
    sessionStorage.removeItem(LATER_KEY);
    const registration = await navigator.serviceWorker?.getRegistration();
    await registration?.update();
    if(!registration) return false;
    const worker = await newWorker(registration);
    if(worker) offerUpdate(worker, true);
    return Boolean(registration.installing || worker);
}

/** @returns {Promise<string>} Version von einem Service Worker */
function versionOf(worker){
    return new Promise(resolve => {
        const {port1, port2} = new MessageChannel();
        port1.onmessage = ({data}) => resolve(data.replace(/^v/, ""));
        worker.postMessage({type:"VERSION"}, [port2]);
    });
}

let isOpen = false;

/**
 * @param {ServiceWorker} worker wartet mit der neuen Version
 * @param {boolean} mayAsk
 */
async function offerUpdate(worker, mayAsk){
    const version = await versionOf(worker);
    // Kleine Korrektur ohne neue Nummer: gilt still ab dem nächsten Laden
    if(version == VERSION) return worker.postMessage({type:"ACTIVATE"});

    const {changelog, minVersion} = await readMessages();
    const isForced = compareVersions(VERSION, minVersion) < 0;
    if(!isForced && (!mayAsk || sessionStorage.getItem(LATER_KEY) == version)) return;
    if(isOpen) return;
    isOpen = true;
    const news = await headlinesHtml(versionsBetween(changelog, VERSION, version));
    const {submit} = await userDialog({
        title:isForced ? t("news.forced_title") : t("news.available"),
        content:`<p>${isForced ? t("news.forced_text", {version:VERSION}) : t("news.available_text", {version})}</p>${news}`,
        confirmText:t("start.update_confirm"),
        cancelText:t("start.update_later"),
        onlyConfirm:isForced,
        onInsert:(id) => document.getElementById(id).classList.add("update-dialog")
    });
    isOpen = false;
    if(!submit) return sessionStorage.setItem(LATER_KEY, version);
    const wasActive = worker.state == "activated";
    navigator.serviceWorker.addEventListener("controllerchange", () => location.reload(), {once:true});
    const {port1, port2} = new MessageChannel();
    // Ein schon aktiver Service Worker wechselt nicht mehr, der meldet sich nur zurück
    port1.onmessage = () => {if(wasActive) location.reload()};
    worker.postMessage({type:"ACTIVATE"}, [port2]);
}
