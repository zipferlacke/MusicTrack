import {showBanner} from "../libs/wuefl-libs/banner/banner.js";

import {MusicDB} from "./music_db.js";
import {uploadDialog, userDialog} from "./dialog.js";
import {compareNames, t} from "./i18n.js";
import {initialServiceWorker} from "./sw-functions.js"
import {importFiles, validExtensions, validMimeTypes} from "./import_files.js";
import {openClouds} from "./cloud_dialog.js";
import {activeSession, initSessionBar, reportActivity} from "./jam/session.js";
import "./info.js";
import {openJam} from "./jam/join.js";
import {openMenu} from "./menu.js";
import {callNative, fromBase64, isNative} from "./native.js";
import {shareSheet} from "./share.js";
import {importConcert, isConcertFile, shareConcert} from "./concert_file.js";
import {composerName, escapeHtml, searchable} from "./utils.js";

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
    sheets:document.querySelector(".collection > .sheets"),
    empty:document.querySelector(".collection .empty"),
};

/** Aktueller Inhalt der Datenbank */
const library = {sheets:[], folders:[], concerts:[]};

async function init(){
    // Läuft eine Session, kümmert sich die Notenansicht um Updates
    const session = activeSession();
    if(session){
        initSessionBar(document.querySelector(".session-bar"), document.querySelector(".openJam"));
        reportActivity(() => session.touch());
    }else{
        const firstTime = await db_helper.isFirstTime();
        await initialServiceWorker({
            firstTime,
            currentVersion:await db_helper.getAppVersion(),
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

    // Start App
    document.querySelector("main").addEventListener("click", handleClick);
    document.querySelectorAll(".addFiles").forEach(button => button.addEventListener("click", addFiles));
    document.querySelector(".openCloud").addEventListener("click", async () => {
        if(await openClouds(db_helper)) await refresh();
    });
    document.querySelector(".openJam").addEventListener("click", () => openJam());
    document.querySelector(".addFolder").addEventListener("click", () => editFolder());
    document.querySelector(".addConcert").addEventListener("click", () => createConcert());
    document.querySelector(".importConcert").addEventListener("click", chooseConcertFile);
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

    await refresh();

    // Einladungslink: der Raumcode steht in der Adresse, eine Einladung ohne Internet hinter dem #
    const code = urlParams.get("probe");
    if(code !== null && !session){
        const invitation = code || location.hash.slice(1);
        window.history.replaceState({}, document.title, "index.html");
        openJam(invitation);
    }

    // Native App: Noten, die aus anderen Apps an MusicTrack geteilt wurden
    if(isNative){
        takeShared();
        document.addEventListener("visibilitychange", () => {if(document.visibilityState == "visible") takeShared()});
    }
}
init();

/**
 * Liest die Datenbank neu ein und zeigt alles an
 */
async function refresh(){
    [library.sheets, library.folders, library.concerts] = await Promise.all([db_helper.getAllSheetMetadata(), db_helper.getFolders(), db_helper.getConcerts()]);
    showLibrary();
    showResults();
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
        <article class="file" data-id="${sheet.id}" draggable="true">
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
        <article class="folder" data-folder-id="${folder.id}">
            ${content ? `<button class="button folder-toggle" data-shape="round" aria-expanded="${open}" aria-label="${escapeHtml(t("home.folder_content", {name:folder.name}))}"><span class="msr">chevron_right</span></button>` : "<span></span>"}
            <a href="${folderLink(folder.id)}">
                <span class="msr">folder</span>
                <h3>${escapeHtml(folder.name)}</h3>
                <p>${info}</p>
            </a>
            <button class="button folder-menu" data-shape="round" aria-label="${escapeHtml(t("home.actions", {name:folder.name}))}"><span class="msr">more_vert</span></button>
        </article>
        ${content ? `<div class="folder-content" ${open ? "" : "hidden"}>${content}</div>` : ""}`;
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

function concertHtml(concert){
    return `
        <article class="concert" data-concert-id="${concert.id}">
            <a href="concert.html?id=${concert.id}">
                <span class="msr">queue_music</span>
                <h3>${escapeHtml(concert.name)}</h3>
                <p>${t("common.pieces", {n:concert.items.length})}</p>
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

function showLibrary(){
    const folderId = currentFolderId();

    // Zuletzt genutzt: drei immer sichtbar, die nächsten zehn aufklappbar
    const recent = [...library.sheets].sort((a, b) => b.lastUsed - a.lastUsed);
    const [visible, more] = elm.recent.querySelectorAll(".sheets");
    visible.innerHTML = recent.slice(0, RECENT_VISIBLE).map(sheet => sheetHtml(sheet, {showFolder:true, showTags:false})).join("");
    more.innerHTML = recent.slice(RECENT_VISIBLE, RECENT_VISIBLE + RECENT_MORE).map(sheet => sheetHtml(sheet, {showFolder:true, showTags:false})).join("");
    elm.recent.hidden = recent.length == 0;
    elm.recent.querySelector("details").hidden = recent.length <= RECENT_VISIBLE;

    elm.concerts.innerHTML = library.concerts.map(concertHtml).join("");
    elm.concertTree.innerHTML = library.concerts.map(({id, name}) => `<a href="concert.html?id=${id}"><span class="msr">queue_music</span>${escapeHtml(name)}</a>`).join("") || `<p>${t("home.no_concerts")}</p>`;

    // Ordner und Stücke
    const root = `<a href="#" data-folder-id="" ${folderId === null ? `aria-current="page"` : ""}><span class="msr">library_music</span>${t("home.all_sheets")}</a>`;
    elm.tree.innerHTML = root + treeHtml(null, folderId);
    elm.breadcrumb.innerHTML = [root, ...folderPath(folderId).map(folder => 
        `<a href="${folderLink(folder.id)}" data-folder-id="${folder.id}" ${folder.id === folderId ? `aria-current="page"` : ""}>${escapeHtml(folder.name)}</a>`
    )].join(`<span class="msr" aria-hidden="true">chevron_right</span>`);

    elm.sheets.innerHTML = contentHtml(folderId);
    elm.empty.hidden = elm.sheets.childElementCount > 0;
}

/**
 * Sucht in Titel, Komponist, Instrumenten, Dateiname, Ordner und Konzert sowie in den Konzerten selbst. Alle Wörter müssen vorkommen.
 */
function showResults(){
    const words = searchable(elm.search.value).split(/\s+/).filter(Boolean);
    const active = words.length > 0;
    elm.results.hidden = !active;
    elm.library.hidden = active;
    elm.searchClear.hidden = !active;
    if(!active) return;

    const matches = (...texts) => {
        const text = searchable(texts.join(" "));
        return words.every(word => text.includes(word));
    };
    const concertNames = (sheet) => library.concerts.filter(({id}) => sheet.concertTags.some(tag => tag.id === id)).map(({name}) => name);
    const sheets = library.sheets.filter(sheet => 
        matches(sheet.title, sheet.subtitle, composerName(sheet.composer), sheet.fileName, ...sheet.instruments, ...concertNames(sheet), ...folderPath(sheet.folderId).map(({name}) => name)));
    // Über ein Instrument gefunden: dazuschreiben, sonst ist nicht klar, warum es hier steht
    const foundInstruments = (sheet) => sheet.instruments.filter(name => words.some(word => searchable(name).includes(word)));
    const concerts = library.concerts.filter(concert => matches(concert.name));
    elm.results.querySelector(".concert-list").innerHTML = concerts.map(concertHtml).join("");
    elm.results.querySelector(".sheets").innerHTML = sheets.map(sheet => sheetHtml(sheet, {showFolder:true, extra:foundInstruments(sheet)})).join("") || (concerts.length ? "" : `<p>${t("common.nothing_found")}</p>`);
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

async function addFiles(){
    const formData = await uploadDialog([...validExtensions, "mtrack"], validMimeTypes);
    if(!formData.files) return;
    await saveFiles(formData.files, currentFolderId());
    await refresh();
}

/**
 * Speichert Dateien ab und meldet, was nicht lesbar war
 * @returns {Promise<number[]>} Ids der Stücke
 */
async function saveFiles(files, folderId){
    files = [...files];
    const {ids, failed} = await importFiles(db_helper, files.filter(({name}) => !isConcertFile(name)), {folderId});
    // Erst die Noten, dann findet das Konzert sie gleich
    for(const file of files.filter(({name}) => isConcertFile(name))) await openConcertFile(file);
    if(failed.length > 0) showBanner(t("home.unreadable", {names:failed.map(escapeHtml).join(", ")}), "error", 6000);
    return ids;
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
    const result = await userDialog({title:t("home.delete_sheet.title"), content:`<p>${t("home.delete_sheet.text", {name:escapeHtml(sheet.title)})}</p>`, confirmText:t("common.delete")});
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
    const result = await userDialog({
        title,
        content:`<label>${t("home.folder")} <div class="select"><select name="folder">
            <option value="root">${t("home.top_level")}</option>
            ${options.map(({id, label}) => `<option value="${id}" ${id === selected ? "selected" : ""}>${escapeHtml(label)}</option>`).join("")}
        </select></div></label>`,
        confirmText:t("common.move")
    });
    if(!result.submit) return undefined;
    return result.data.folder === "root" ? null : Number(result.data.folder);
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
 */
async function createConcert(items=[]){
    const result = await userDialog({
        title:t("home.new_concert"),
        content:`<label>${t("common.name")} <input type="text" name="name" maxlength="80" required></label>`,
        confirmText:t("common.create")
    });
    const name = String(result.data.name ?? "").trim();
    if(!result.submit || !name) return;
    const id = await db_helper.saveConcert({name, items});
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

async function deleteConcert(concert){
    const result = await userDialog({title:t("home.delete_concert.title"), content:`<p>${t("home.delete_concert.text", {name:escapeHtml(concert.name)})}</p>`, confirmText:t("common.delete")});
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
 * Stücke lassen sich auf Ordner, Pfad und Ordnerbaum ziehen
 */
function initFolderDrop(){
    const type = "application/x-musictrack-sheet";
    const main = document.querySelector("main");
    const targetOf = (e) => e.dataTransfer?.types.includes(type) ? e.target.closest("[data-folder-id]") : null;
    const clear = () => main.querySelectorAll("[data-drop]").forEach(target => target.removeAttribute("data-drop"));

    main.addEventListener("dragstart", (e) => {
        const file = e.target.closest?.(".file");
        if(!file) return;
        e.dataTransfer.setData(type, file.dataset.id);
        e.dataTransfer.effectAllowed = "move";
    });
    main.addEventListener("dragover", (e) => {
        clear();
        const target = targetOf(e);
        if(!target) return;
        e.preventDefault();
        target.setAttribute("data-drop", "");
    });
    main.addEventListener("dragend", clear);
    main.addEventListener("drop", async (e) => {
        const target = targetOf(e);
        clear();
        if(!target) return;
        e.preventDefault();
        const folderId = target.dataset.folderId === "" ? null : Number(target.dataset.folderId);
        await db_helper.updateSheet(Number(e.dataTransfer.getData(type)), data => {data.folderId = folderId});
        await refresh();
    });
}
