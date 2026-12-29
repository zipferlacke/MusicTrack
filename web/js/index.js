import {showBanner} from "../libs/wuefl-libs/banner/banner.js";

import {MusicDB} from "./music_db.js";
import {userDialog} from "./dialog.js";
import {compareNames, t} from "./i18n.js";
import {initialServiceWorker} from "./sw-functions.js"
import {importFiles, isMusicFile, validExtensions, validMimeTypes} from "./import_files.js";
import {TRASH_DAYS} from "./cloud.js";
import {openClouds, usePairing} from "./cloud_dialog.js";
import {keepLocal} from "./cloud_local.js";
import {activeSession, initSessionBar, reportActivity} from "./jam/session.js";
import "./info.js";
import {openJam} from "./jam/join.js";
import {initFolderDrag} from "./folder_drag.js";
import {openMenu} from "./menu.js";
import {callNative, fromBase64, isNative} from "./native.js";
import {takeInvitation} from "./pair.js";
import {shareSheet} from "./share.js";
import {SyncRunner} from "./sync_runner.js";
import {importConcert, isConcertFile, shareConcert} from "./concert_file.js";
import {completeTexts, createSearch} from "./search.js";
import {composerName, escapeHtml} from "./utils.js";

const RECENT_VISIBLE = 3;
const RECENT_MORE = 10;

const db_helper = new MusicDB();
const elm = {
    search:document.querySelector(".library-search input"),
    searchClear:document.querySelector(".library-search button"),
    results:document.querySelector(".results"),
    library:document.querySelector(".library"),
    concerts:document.querySelector(".concerts .concert-list"),
    concertTree:document.querySelector(".concert-tree"),
    concertFold:document.querySelector(".concerts details"),
    recent:document.querySelector(".recent"),
    tree:document.querySelector(".folder-tree"),
    breadcrumb:document.querySelector(".breadcrumb"),
    collection:document.querySelector(".collection"),
    sheets:document.querySelector(".collection > .sheets"),
    empty:document.querySelector(".collection .empty"),
};

/** Aktueller Inhalt der Datenbank */
const library = {sheets:[], folders:[], concerts:[], concertFolders:[]};

async function init(){
    // Zuerst: Wer gleich nach dem Laden tippt, soll nicht warten müssen
    listen();

    // Läuft eine Session, kümmert sich die Notenansicht um Updates
    const session = activeSession();
    if(session){
        initSessionBar(document.querySelector(".session-bar"), document.querySelector(".openJam"));
        reportActivity(() => session.touch());
    }else{
        const firstTime = await db_helper.isFirstTime();
        await initialServiceWorker({
            firstTime,
            funcUpdateVersion:async (version)=>{await db_helper.setAppVersion(version);}
        });
        // Beim ersten Mal kurz zeigen, wie es geht. Wer über eine Einladung oder mit geteilten Noten kommt, will gleich los.
        if(firstTime && !location.search){
            window.location.href = "help.html";
            return;
        }
    }

    // Check for PWA Actions
    const urlParams = new URLSearchParams(window.location.search);
    if(urlParams.has('share_upload')){
        const ids = [];
        for (const inboxElm of await db_helper.getInbox()) {
            if(inboxElm.type == "file") ids.push(...await saveFiles([inboxElm.data], null));
            await db_helper.deleteInbox(inboxElm.id);
        }
        window.history.replaceState({}, document.title, "index.html");

        // Ein einzelnes Stück direkt öffnen, mehrere in der Übersicht zeigen
        if(ids.length == 1){
            await openSheet(ids[0]);
            return;
        }
    }

    await refresh();

    // Einladungslink: der Raumcode steht in der Adresse, eine Einladung ohne Internet hinter dem #
    const code = urlParams.get("probe");
    if(code !== null && !session){
        const invitation = code || location.hash.slice(1);
        window.history.replaceState({}, document.title, "index.html");
        openJam(invitation);
    }

    // QR-Code zum Koppeln mit der Kamera-App gescannt
    const pairing = takeInvitation();
    if(pairing && !session) await usePairing(db_helper, runner, pairing);

    // Native App: Noten, die aus anderen Apps an MusicTrack geteilt wurden
    if(isNative){
        takeShared();
        document.addEventListener("visibilitychange", () => {if(document.visibilityState == "visible") takeShared()});
    }
}

/** Knöpfe, Suche und Ziehen */
function listen(){
    document.querySelector("main").addEventListener("click", handleClick);
    document.querySelectorAll(".addFiles").forEach(button => button.addEventListener("click", addFiles));
    initCloud();
    document.querySelector(".openJam").addEventListener("click", () => openJam());
    document.querySelector(".addFolder").addEventListener("click", () => editFolder());
    document.querySelector(".addConcert").addEventListener("click", (e) => openMenu(e.currentTarget, [
        {icon:"playlist_add", label:t("home.new_concert"), action:() => createConcert()},
        {icon:"file_open", label:t("concert.file.import"), action:chooseConcertFile}
    ]));
    document.querySelector(".addConcertFolder").addEventListener("click", () => editConcertFolder());
    initConcertFold();
    elm.search.addEventListener("input", showResults);
    elm.searchClear.addEventListener("click", () => {
        elm.search.value = "";
        elm.search.focus();
        showResults();
    });
    window.addEventListener("hashchange", showLibrary);
    // Nach dem Zurückgehen aus einem Stück sind Punkte und Reihenfolge neu
    window.addEventListener("pageshow", (e) => {if(e.persisted) refresh()});
    initFolderDrop();
}

/** Gleicht mit der Cloud ab. Der Knopf „Cloud“ zeigt, wie es steht */
let runner;
function initCloud(){
    const button = document.querySelector(".openCloud");
    const icons = {off:"cloud_download", running:"cloud_sync", ok:"cloud_done", offline:"cloud_off", ask:"sync_problem", error:"sync_problem"};
    const isBusy = () => document.querySelector("dialog.userDialog[open], [data-dragging], .popup-menu") !== null;
    runner = new SyncRunner(db_helper, {
        // Andere Sprache: Die Texte werden beim Laden der Seite gesetzt
        onChanged:({language}) => language ? location.reload() : refresh(),
        isBusy
    });
    keepLocal(db_helper, {onChanged:refresh, isBusy});
    window.addEventListener("musictrack-library", () => refresh());
    const show = () => {
        const {state, text} = runner.status;
        button.querySelector(".msr").textContent = icons[state];
        button.dataset.sync = state;
        button.title = text;
    };
    runner.addEventListener("status", show);
    show();
    button.addEventListener("click", async () => {
        if(runner.status.state == "ask") return await runner.ask();
        if(await openClouds(db_helper, runner)) await refresh();
    });
}

/** Ergänzung zu „Löschen?“: In der Cloud ist es danach auch weg */
const deleteNote = () => runner.status.state == "off" ? "" : `<p>${t("sync.delete_note", {n:TRASH_DAYS})}</p>`;

/**
 * Liest die Datenbank neu ein und zeigt alles an
 */
async function refresh(){
    [library.sheets, library.folders, library.concerts, library.concertFolders] = await Promise.all([db_helper.getAllSheetMetadata(), db_helper.getFolders(), db_helper.getConcerts(), db_helper.getConcertFolders()]);
    showLibrary();
    showResults();
    // Läuft nebenher und nur beim ersten Mal je Stück
    completeTexts(db_helper, library.sheets).then(changed => {if(changed) showResults()});
}

/**
 * Id vom offenen Ordner (steht in der Adresse, damit „Zurück“ funktioniert)
 * @returns {number|null}
 */
function currentFolderId(){
    const id = Number(new URLSearchParams(location.hash.slice(1)).get("folder"));
    return library.folders.some(folder => folder.id === id) ? id : null;
}

/**
 * Alle Ordner vom obersten bis zum angegebenen
 * @param {number|null} folderId
 */
function folderPath(folderId){
    const path = [];
    let folder = library.folders.find(({id}) => id === folderId);
    while(folder && !path.includes(folder)){
        path.unshift(folder);
        folder = library.folders.find(({id}) => id === folder.parentId);
    }
    return path;
}

const folderLink = (folderId) => folderId === null ? "#" : `#folder=${folderId}`;

/* ===== Anzeige ===== */

/**
 * @param {object} sheet
 * @param {{showFolder?:boolean, showTags?:boolean, extra?:string[]}} [param1] Ordner statt Dateiname anzeigen (Suche, Zuletzt genutzt),
 * Konzert-Tags anzeigen (nicht bei Zuletzt genutzt, das spart Platz)
 */
function sheetHtml(sheet, {showFolder=false, showTags=true, extra=[]}={}){
    const tags = showTags && library.concerts.filter(({id}) => sheet.concertTags.some(tag => tag.id === id)).map(({name}) => `<span>${escapeHtml(name)}</span>`).join("");
    const place = showFolder ? folderPath(sheet.folderId).map(({name}) => name).join(" / ") : sheet.fileName;
    return `
        <article class="file" data-id="${sheet.id}" data-drag="sheet">
            <a class="file-active" href="app.html" draggable="false">
                <span class="msr">music_note</span>
                <h3>${escapeHtml(sheet.title)}</h3>
                <p>${[composerName(sheet.composer), place, extra.join(", ")].filter(Boolean).map(escapeHtml).join(" · ")}</p>
                ${tags ? `<p class="tags">${tags}</p>` : ""}
            </a>
            <div class="file-score"><progress max="1" value="${sheet.score}"></progress><span>${(sheet.score*100).toFixed(0)}/100</span></div>
            <button class="button file-menu" data-shape="round" aria-label="${escapeHtml(t("home.actions", {name:sheet.title}))}"><span class="msr">more_vert</span></button>
        </article>`;
}

const CLOSED_FOLDERS = "musictrack-folders-closed";
/** Zugeklappte Ordner in „Alle Noten“. Bleibt bis zum nächsten Mal so. */
const closedFolders = new Set(JSON.parse(localStorage.getItem(CLOSED_FOLDERS) ?? "[]"));

/** Ordner als Zeile, der Inhalt steht eingerückt darunter */
function folderHtml(folder){
    const content = contentHtml(folder.id);
    const open = !closedFolders.has(folder.id);
    const amount = library.sheets.filter(({folderId}) => folderId === folder.id).length;
    const subfolders = library.folders.filter(({parentId}) => parentId === folder.id).length;
    const info = [t("common.pieces", {n:amount}), subfolders && t("home.subfolders", {n:subfolders})].filter(Boolean).join(", ");
    return `
        <article class="folder" data-folder-id="${folder.id}" data-drag="sheet">
            ${content ? `<button class="button folder-toggle" data-shape="round" aria-expanded="${open}" aria-label="${escapeHtml(t("home.folder_content", {name:folder.name}))}"><span class="msr">chevron_right</span></button>` : "<span></span>"}
            <a href="${folderLink(folder.id)}">
                <span class="msr">folder</span>
                <h3>${escapeHtml(folder.name)}</h3>
                <p>${info}</p>
            </a>
            <button class="button folder-menu" data-shape="round" aria-label="${escapeHtml(t("home.actions", {name:folder.name}))}"><span class="msr">more_vert</span></button>
        </article>
        ${content ? `<div class="folder-content" data-folder-id="${folder.id}" ${open ? "" : "hidden"}>${content}</div>` : ""}`;
}

/**
 * Unterordner und Stücke von einem Ordner, mit allem darunter
 * @param {number|null} folderId
 */
function contentHtml(folderId){
    const folders = library.folders.filter(({parentId}) => parentId === folderId);
    const sheets = library.sheets.filter(sheet => sheet.folderId === folderId).sort((a, b) => compareNames(a.title, b.title));
    return folders.map(folderHtml).join("") + sheets.map(sheet => sheetHtml(sheet)).join("");
}

const CLOSED_CONCERT_FOLDERS = "musictrack-concert-folders-closed";
const closedConcertFolders = new Set(JSON.parse(localStorage.getItem(CLOSED_CONCERT_FOLDERS) ?? "[]"));
const parentOf = (path) => path.split("/").slice(0, -1).join("/");

/** Ordner für Konzerte, sieht aus wie bei den Noten. Tippen klappt ihn auf und zu */
function concertFolderHtml(path){
    const content = concertContentHtml(path);
    const open = !closedConcertFolders.has(path);
    const name = path.split("/").at(-1);
    const amount = library.concerts.filter(({folder}) => folder === path).length;
    const subfolders = library.concertFolders.filter(folder => parentOf(folder) === path).length;
    const info = [t("home.concert_count", {n:amount}), subfolders && t("home.subfolders", {n:subfolders})].filter(Boolean).join(", ");
    return `
        <article class="folder" data-concert-folder="${escapeHtml(path)}" data-drag="concert">
            ${content ? `<button class="button folder-toggle" data-shape="round" aria-expanded="${open}" aria-label="${escapeHtml(t("home.folder_content", {name}))}"><span class="msr">chevron_right</span></button>` : "<span></span>"}
            <a href="#" role="button">
                <span class="msr">folder</span>
                <h3>${escapeHtml(name)}</h3>
                <p>${info}</p>
            </a>
            <button class="button folder-menu" data-shape="round" aria-label="${escapeHtml(t("home.actions", {name}))}"><span class="msr">more_vert</span></button>
        </article>
        ${content ? `<div class="folder-content" data-concert-folder="${escapeHtml(path)}" ${open ? "" : "hidden"}>${content}</div>` : ""}`;
}

/** Unterordner und Konzerte von einem Ordner, mit allem darunter */
function concertContentHtml(path){
    const folders = library.concertFolders.filter(folder => parentOf(folder) === path && folder !== path);
    const concerts = library.concerts.filter(({folder}) => folder === path).sort((a, b) => compareNames(a.name, b.name));
    return folders.map(concertFolderHtml).join("") + concerts.map(concert => concertHtml(concert)).join("");
}

/**
 * @param {object} concert
 * @param {{showFolder?:boolean}} [param1] Ordner dazuschreiben (Suche)
 */
function concertHtml(concert, {showFolder=false}={}){
    return `
        <article class="concert" data-concert-id="${concert.id}" data-drag="concert">
            <a href="concert.html?id=${concert.id}">
                <span class="msr">queue_music</span>
                <h3>${escapeHtml(concert.name)}</h3>
                <p>${[showFolder && concert.folder.split("/").join(" / "), t("common.pieces", {n:concert.items.length}), concert.missing.length > 0 && t("concert.missing_count", {n:concert.missing.length})].filter(Boolean).map(escapeHtml).join(" · ")}</p>
            </a>
            <button class="button concert-menu" data-shape="round" aria-label="${escapeHtml(t("home.actions", {name:concert.name}))}"><span class="msr">more_vert</span></button>
        </article>`;
}

function treeHtml(parentId, activeId){
    const children = library.folders.filter(folder => folder.parentId === parentId);
    if(children.length == 0) return "";
    return `<ul>${children.map(folder => `
        <li>
            <a href="${folderLink(folder.id)}" data-folder-id="${folder.id}" ${folder.id === activeId ? `aria-current="page"` : ""}><span class="msr">folder</span>${escapeHtml(folder.name)}</a>
            ${treeHtml(folder.id, activeId)}
        </li>`).join("")}</ul>`;
}

/** Konzerte in ihren Ordnern, in der linken Leiste */
function concertTreeHtml(path){
    const entries = [
        ...library.concertFolders.filter(folder => parentOf(folder) === path && folder !== path).map(folder => `<li><span class="concert-folder" data-concert-folder="${escapeHtml(folder)}"><span class="msr">folder</span>${escapeHtml(folder.split("/").at(-1))}</span>${concertTreeHtml(folder)}</li>`),
        ...library.concerts.filter(concert => concert.folder === path).sort((a, b) => compareNames(a.name, b.name)).map(({id, name}) => `<li><a href="concert.html?id=${id}"><span class="msr">queue_music</span>${escapeHtml(name)}</a></li>`)
    ];
    return entries.length > 0 ? `<ul>${entries.join("")}</ul>` : "";
}

function showLibrary(){
    const folderId = currentFolderId();

    // Zuletzt genutzt: drei immer sichtbar, die nächsten zehn aufklappbar
    const recent = [...library.sheets].sort((a, b) => b.lastUsed - a.lastUsed);
    const [visible, more] = elm.recent.querySelectorAll(".sheets");
    visible.innerHTML = recent.slice(0, RECENT_VISIBLE).map(sheet => sheetHtml(sheet, {showFolder:true, showTags:false})).join("");
    more.innerHTML = recent.slice(RECENT_VISIBLE, RECENT_VISIBLE + RECENT_MORE).map(sheet => sheetHtml(sheet, {showFolder:true, showTags:false})).join("");
    elm.recent.hidden = recent.length == 0;
    elm.recent.querySelector("details").hidden = recent.length <= RECENT_VISIBLE;

    elm.concerts.innerHTML = concertContentHtml("");
    elm.concertTree.innerHTML = concertTreeHtml("") || `<p>${t("home.no_concerts")}</p>`;

    // Ordner und Stücke
    const root = `<a href="#" data-folder-id="" ${folderId === null ? `aria-current="page"` : ""}><span class="msr">library_music</span>${t("home.all_sheets")}</a>`;
    elm.tree.innerHTML = root + treeHtml(null, folderId);
    elm.breadcrumb.innerHTML = [root, ...folderPath(folderId).map(folder => 
        `<a href="${folderLink(folder.id)}" data-folder-id="${folder.id}" ${folder.id === folderId ? `aria-current="page"` : ""}>${escapeHtml(folder.name)}</a>`
    )].join(`<span class="msr" aria-hidden="true">chevron_right</span>`);

    // Auch die Liste selbst ist ein Ziel: So lässt sich etwas aus einem Ordner herausziehen
    elm.collection.dataset.folderId = folderId ?? "";
    elm.sheets.innerHTML = contentHtml(folderId);
    elm.empty.hidden = elm.sheets.childElementCount > 0;
}

/**
 * Sucht in den Stücken (js/search.js), in ihrem Ordner und Konzert sowie in den Konzerten selbst
 */
function showResults(){
    const {active, matches, search} = createSearch(elm.search.value);
    elm.results.hidden = !active;
    elm.library.hidden = active;
    elm.searchClear.hidden = !active;
    if(!active) return;

    const concertNames = (sheet) => library.concerts.filter(({id}) => sheet.concertTags.some(tag => tag.id === id)).map(({name}) => name);
    const found = search(library.sheets, sheet => [...concertNames(sheet), ...folderPath(sheet.folderId).map(({name}) => name)]);
    const concerts = library.concerts.filter(concert => matches(concert.name));
    elm.results.querySelector(".concert-list").innerHTML = concerts.map(concert => concertHtml(concert, {showFolder:true})).join("");
    // Dazuschreiben, worüber ein Stück gefunden wurde, sonst ist nicht klar, warum es hier steht
    elm.results.querySelector(".sheets").innerHTML = found.map(({sheet, reasons}) => sheetHtml(sheet, {showFolder:true, extra:reasons})).join("") || (concerts.length ? "" : `<p>${t("common.nothing_found")}</p>`);
}

/* ===== Aktionen ===== */

async function handleClick(e){
    const file = e.target.closest(".file");
    const folder = e.target.closest(".folder");
    const concert = e.target.closest(".concert");
    if(file && e.target.closest(".file-menu")){
        const sheet = library.sheets.find(({id}) => id === Number(file.dataset.id));
        openMenu(e.target.closest(".file-menu"), sheetActions(sheet));
    }else if(e.target.closest(".file-active")){
        // Erst speichern, dann die Seite wechseln. Sonst öffnet app.html ggf. das vorherige Stück.
        e.preventDefault();
        await openSheet(Number(file.dataset.id));
    }else if(folder?.dataset.concertFolder){
        const path = folder.dataset.concertFolder;
        if(e.target.closest(".folder-menu")) return openMenu(e.target.closest(".folder-menu"), [
            {icon:"playlist_add", label:t("home.new_concert"), action:() => createConcert([], path)},
            {icon:"create_new_folder", label:t("home.new_folder"), action:() => editConcertFolder(null, path)},
            {icon:"edit", label:t("home.menu.rename"), action:() => editConcertFolder(path)},
            {icon:"drive_file_move", label:t("common.move"), action:() => moveConcertFolder(path)},
            {icon:"delete", label:t("common.delete"), danger:true, action:() => deleteConcertFolder(path)},
        ]);
        e.preventDefault();
        const button = folder.querySelector(".folder-toggle");
        if(!button) return;
        const open = closedConcertFolders.delete(path);
        if(!open) closedConcertFolders.add(path);
        localStorage.setItem(CLOSED_CONCERT_FOLDERS, JSON.stringify([...closedConcertFolders]));
        button.setAttribute("aria-expanded", open);
        folder.nextElementSibling.hidden = !open;
    }else if(folder && e.target.closest(".folder-toggle")){
        const button = e.target.closest(".folder-toggle");
        const id = Number(folder.dataset.folderId);
        const open = closedFolders.delete(id);
        if(!open) closedFolders.add(id);
        localStorage.setItem(CLOSED_FOLDERS, JSON.stringify([...closedFolders]));
        button.setAttribute("aria-expanded", open);
        folder.nextElementSibling.hidden = !open;
    }else if(folder && e.target.closest(".folder-menu")){
        const entry = library.folders.find(({id}) => id === Number(folder.dataset.folderId));
        openMenu(e.target.closest(".folder-menu"), [
            {icon:"edit", label:t("home.menu.rename"), action:() => editFolder(entry)},
            {icon:"drive_file_move", label:t("common.move"), action:() => moveFolder(entry)},
            {icon:"delete", label:t("common.delete"), danger:true, action:() => deleteFolder(entry)},
        ]);
    }else if(concert && e.target.closest(".concert-menu")){
        const entry = library.concerts.find(({id}) => id === Number(concert.dataset.concertId));
        openMenu(e.target.closest(".concert-menu"), [
            {icon:"share", label:t("home.menu.share"), action:async () => {
                if(await shareConcert(db_helper, entry) == "downloaded") showBanner(t("concert.file.downloaded"), "info", 5000);
            }},
            {icon:"drive_file_move", label:t("home.menu.move_to_folder"), action:() => moveConcert(entry)},
            {icon:"delete", label:t("common.delete"), danger:true, action:() => deleteConcert(entry)},
        ]);
    }
}

function sheetActions(sheet){
    return [
        {icon:"share", label:t("home.menu.share"), action:async () => {
            if(await shareSheet(db_helper, sheet) == "downloaded") showBanner(t("home.downloaded"), "info", 5000);
        }},
        {icon:"playlist_add", label:t("home.menu.add_to_concert"), action:() => addToConcert(sheet)},
        {icon:"drive_file_move", label:t("home.menu.move_to_folder"), action:() => moveSheet(sheet)},
        {icon:"delete", label:t("common.delete"), danger:true, action:() => deleteSheet(sheet)},
    ];
}

async function takeShared(){
    const files = (await callNative("take_shared")).files.map(({name, data}) => new File([fromBase64(data)], name));
    if(files.length == 0) return;
    const ids = await saveFiles(files, null);
    if(ids.length == 1 && !activeSession()) await openSheet(ids[0]);
    else await refresh();
}

async function openSheet(id){
    const session = activeSession();
    if(session) return session.openSheet(id);
    await db_helper.setActiveConcert(null);
    await db_helper.setActiveFileId(id);
    window.location.href = "app.html";
}

/** Öffnet gleich die Dateiauswahl vom Gerät, was gewählt ist, wird sofort hinzugefügt */
function addFiles(){
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = [...[...validExtensions, "mtrack"].map(extension => `.${extension}`), ...validMimeTypes].join(",");
    input.addEventListener("change", async () => {
        await saveFiles(input.files, currentFolderId());
        await refresh();
    });
    input.click();
}

/**
 * Speichert Dateien ab und meldet, was nicht lesbar war
 * @returns {Promise<number[]>} Ids der Stücke
 */
async function saveFiles(files, folderId){
    files = [...files];
    const {ids, failed, unsure} = await importFiles(db_helper, files.filter(({name}) => !isConcertFile(name)), {folderId});
    failed.push(...files.map(({name}) => name).filter(name => !isMusicFile(name) && !isConcertFile(name)));
    // Erst die Noten, dann findet das Konzert sie gleich
    for(const file of files.filter(({name}) => isConcertFile(name))) await openConcertFile(file);
    if(failed.length > 0) showBanner(t("home.unreadable", {names:failed.map(escapeHtml).join(", ")}), "error", 6000);
    if(unsure.length > 0) await askTwoVoices(unsure);
    return ids;
}

/**
 * Bei Streichern können zwei Noten übereinander Doppelgriffe sein oder zwei Spieler
 * @param {number[]} ids Stücke
 */
async function askTwoVoices(ids){
    const {askVoices} = await import("./voice_dialog.js");
    for(const [index, id] of ids.entries()){
        const {title, instruments} = await db_helper.getSheetMetaData(id);
        const {sheetBuffer} = await db_helper.getSheetBuffer(id);
        const chosen = await askVoices({title, instruments, mei:sheetBuffer, step:ids.length > 1 ? `${index+1} / ${ids.length}` : "", cancelText:t("start.update_later")});
        // „Später“ gilt auch für die übrigen, dann bleibt es beim Vorschlag
        if(!chosen) return;
        await db_helper.updateSheet(id, sheet => {
            for(const instrument of sheet.instruments) if(chosen.has(instrument.staffNumbers[0])) instrument.split = chosen.get(instrument.staffNumbers[0]);
        });
    }
}

/** Konzert-Datei einlesen und das Konzert öffnen */
async function openConcertFile(file){
    try{
        const id = await importConcert(db_helper, file);
        if(id !== null) window.location.href = `concert.html?id=${id}`;
    }catch(error){
        console.error(error);
        showBanner(escapeHtml(error.message), "error", 6000);
    }
}

/** Ohne Einschränkung auf die Endung: iPads grauen unbekannte Dateien sonst aus */
function chooseConcertFile(){
    const input = document.createElement("input");
    input.type = "file";
    input.addEventListener("change", () => {if(input.files[0]) openConcertFile(input.files[0])});
    input.click();
}

async function deleteSheet(sheet){
    const result = await userDialog({title:t("home.delete_sheet.title"), content:`<p>${t("home.delete_sheet.text", {name:escapeHtml(sheet.title)})}</p>${deleteNote()}`, confirmText:t("common.delete")});
    if(!result.submit) return;
    await db_helper.deleteFile(sheet.id);
    await refresh();
}

/**
 * Auswahl für einen Zielordner
 * @param {string} title
 * @param {number|null} selected
 * @param {number|null} [excluded] Ordner, der samt Inhalt nicht wählbar ist
 * @returns {Promise<number|null|undefined>} undefined = abgebrochen
 */
async function askFolder(title, selected, excluded=null){
    const options = library.folders
        .map(folder => folderPath(folder.id))
        .filter(path => !path.some(({id}) => id === excluded))
        .map(path => ({id:path.at(-1).id, label:path.map(({name}) => name).join(" / ")}))
        .sort((a, b) => compareNames(a.label, b.label));
    return await chooseFolder(title, t("home.top_level"), options, selected);
}

/**
 * @param {{id:number|string, label:string}[]} options
 * @returns {Promise<number|string|null|undefined>} null = oberste Ebene, undefined = abgebrochen
 */
async function chooseFolder(title, topLevel, options, selected){
    const result = await userDialog({
        title,
        content:`<label>${t("home.folder")} <div class="select"><select name="folder">
            <option value="root">${topLevel}</option>
            ${options.map(({id, label}, index) => `<option value="f${index}" ${id === selected ? "selected" : ""}>${escapeHtml(label)}</option>`).join("")}
        </select></div></label>`,
        confirmText:t("common.move")
    });
    if(!result.submit) return undefined;
    return result.data.folder === "root" ? null : options[Number(String(result.data.folder).slice(1))].id;
}

async function moveSheet(sheet){
    const folderId = await askFolder(t("home.move_title", {name:escapeHtml(sheet.title)}), sheet.folderId);
    if(folderId === undefined) return;
    await db_helper.updateSheet(sheet.id, data => {data.folderId = folderId});
    await refresh();
}

async function moveFolder(folder){
    const parentId = await askFolder(t("home.move_title", {name:escapeHtml(folder.name)}), folder.parentId, folder.id);
    if(parentId === undefined) return;
    await db_helper.saveFolder({...folder, parentId});
    await refresh();
}

/**
 * Legt einen Ordner an oder benennt ihn um
 * @param {{id:number, name:string, parentId:number|null}} [folder]
 */
async function editFolder(folder){
    const parentId = currentFolderId();
    const result = await userDialog({
        title:folder ? t("home.rename_folder") : t("home.new_folder"),
        content:`<label>${t("common.name")} <input type="text" name="name" value="${escapeHtml(folder?.name)}" maxlength="80" required></label>`,
        confirmText:folder ? t("common.save") : t("common.create")
    });
    const name = String(result.data.name ?? "").trim();
    if(!result.submit || !name) return;
    await db_helper.saveFolder({parentId, ...folder, name});
    await refresh();
}

/**
 * Legt ein Konzert an und öffnet es zum Zusammenstellen
 * @param {number[]} [items]
 * @param {string} [folder]
 */
async function createConcert(items=[], folder=""){
    const result = await userDialog({
        title:t("home.new_concert"),
        content:`<label>${t("common.name")} <input type="text" name="name" maxlength="80" required></label>`,
        confirmText:t("common.create")
    });
    const name = String(result.data.name ?? "").trim();
    if(!result.submit || !name) return;
    const id = await db_helper.saveConcert({name, items, folder});
    window.location.href = `concert.html?id=${id}`;
}

/**
 * Konzerte in der Hauptspalte zuklappen. Bleibt bis zum nächsten Mal so.
 */
function initConcertFold(){
    const key = "musictrack-concerts-closed";
    const show = () => {elm.concerts.hidden = !elm.concertFold.open};
    elm.concertFold.open = localStorage.getItem(key) !== "1";
    elm.concertFold.addEventListener("toggle", () => {
        localStorage.setItem(key, elm.concertFold.open ? "0" : "1");
        show();
    });
    show();
}

async function addToConcert(sheet){
    if(library.concerts.length == 0) return createConcert([sheet.id]);
    const result = await userDialog({
        title:t("home.menu.add_to_concert"),
        content:`<label>${t("home.concert")} <div class="select"><select name="concert">
            ${library.concerts.map(({id, name}) => `<option value="${id}">${escapeHtml(name)}</option>`).join("")}
            <option value="new">${t("home.new_concert")} …</option>
        </select></div></label>`,
        confirmText:t("home.add")
    });
    if(!result.submit) return;
    if(result.data.concert === "new") return createConcert([sheet.id]);
    const concert = await db_helper.getConcert(Number(result.data.concert));
    await db_helper.saveConcert({...concert, items:[...concert.items, sheet.id]});
    showBanner(t("home.added_to_concert", {sheet:escapeHtml(sheet.title), concert:escapeHtml(concert.name)}), "success", 3000);
    await refresh();
}

/**
 * Auswahl für einen Zielordner
 * @param {string} [excluded] Ordner, der samt Inhalt nicht wählbar ist
 */
async function askConcertFolder(title, selected, excluded){
    const options = library.concertFolders
        .filter(path => path !== excluded && !path.startsWith(`${excluded}/`))
        .map(path => ({id:path, label:path.split("/").join(" / ")}));
    const folder = await chooseFolder(title, t("home.top_level_concerts"), options, selected);
    return folder === null ? "" : folder;
}

async function moveConcert(concert){
    const folder = await askConcertFolder(t("home.move_title", {name:escapeHtml(concert.name)}), concert.folder);
    if(folder === undefined) return;
    await db_helper.saveConcert({...concert, folder}, concert.changed);
    await refresh();
}

/**
 * Legt einen Ordner für Konzerte an oder benennt ihn um
 * @param {string|null} [path] Ordner zum Umbenennen
 * @param {string} [parent] darin wird der neue Ordner angelegt
 */
async function editConcertFolder(path=null, parent=""){
    const result = await userDialog({
        title:path ? t("home.rename_folder") : t("home.new_folder"),
        content:`<label>${t("common.name")} <input type="text" name="name" value="${escapeHtml(path?.split("/").at(-1))}" maxlength="80" required></label>`,
        confirmText:path ? t("common.save") : t("common.create")
    });
    // Der Ordner heißt in der Cloud genauso, dort gehen diese Zeichen nicht überall
    const name = String(result.data.name ?? "").replace(/[\\/:*?"<>|]/g, "_").trim();
    if(!result.submit || !name) return;
    const target = [path ? parentOf(path) : parent, name].filter(Boolean).join("/");
    if(path) await db_helper.moveConcertFolder(path, target);
    else await db_helper.saveConcertFolders([...library.concertFolders, target]);
    await refresh();
}

async function moveConcertFolder(path){
    const name = path.split("/").at(-1);
    const folder = await askConcertFolder(t("home.move_title", {name:escapeHtml(name)}), parentOf(path), path);
    if(folder === undefined) return;
    await db_helper.moveConcertFolder(path, [folder, name].filter(Boolean).join("/"));
    await refresh();
}

async function deleteConcertFolder(path){
    const result = await userDialog({title:t("home.delete_folder.title"), content:`<p>${t("home.delete_folder.text", {name:escapeHtml(path.split("/").at(-1))})}</p>`, confirmText:t("common.delete")});
    if(!result.submit) return;
    await db_helper.moveConcertFolder(path, parentOf(path));
    await refresh();
}

async function deleteConcert(concert){
    const result = await userDialog({title:t("home.delete_concert.title"), content:`<p>${t("home.delete_concert.text", {name:escapeHtml(concert.name)})}</p>${deleteNote()}`, confirmText:t("common.delete")});
    if(!result.submit) return;
    await db_helper.deleteConcert(concert.id);
    await refresh();
}

async function deleteFolder(folder){
    const result = await userDialog({title:t("home.delete_folder.title"), content:`<p>${t("home.delete_folder.text", {name:escapeHtml(folder.name)})}</p>`, confirmText:t("common.delete")});
    if(!result.submit) return;
    await db_helper.deleteFolder(folder.id);
    await refresh();
}

/**
 * Stücke und Ordner lassen sich auf Ordner, Pfad und Ordnerbaum ziehen
 */
function initFolderDrop(){
    const folderOf = (source) => library.folders.find(({id}) => id === Number(source.dataset.folderId));
    const sheetOf = (source) => library.sheets.find(({id}) => id === Number(source.dataset.id));
    const idOf = (folder) => folder === "" ? null : Number(folder);
    initFolderDrag(document.querySelector("main"), {
        kind:"sheet",
        target:"data-folder-id",
        canDrop:(source, target) => {
            const folderId = idOf(target);
            if(source.matches(".file")) return sheetOf(source)?.folderId !== folderId;
            const folder = folderOf(source);
            // Ein Ordner passt nicht in sich selbst oder seine Unterordner
            return folder.parentId !== folderId && !folderPath(folderId).includes(folder);
        },
        onDrop:async (source, target) => {
            const folderId = idOf(target);
            if(source.matches(".file")) await db_helper.updateSheet(Number(source.dataset.id), data => {data.folderId = folderId});
            else await db_helper.saveFolder({...folderOf(source), parentId:folderId});
            await refresh();
        }
    });

    const concertOf = (source) => library.concerts.find(({id}) => id === Number(source.dataset.concertId));
    initFolderDrag(document.querySelector("main"), {
        kind:"concert",
        target:"data-concert-folder",
        canDrop:(source, target) => {
            if(source.matches(".concert")) return concertOf(source)?.folder !== target;
            const path = source.dataset.concertFolder;
            return parentOf(path) !== target && target !== path && !target.startsWith(`${path}/`);
        },
        onDrop:async (source, target) => {
            if(source.matches(".concert")) await db_helper.saveConcert({...concertOf(source), folder:target}, concertOf(source).changed);
            else await db_helper.moveConcertFolder(source.dataset.concertFolder, [target, source.dataset.concertFolder.split("/").at(-1)].filter(Boolean).join("/"));
            await refresh();
        }
    });
}

init();
