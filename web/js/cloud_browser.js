import {closeDialog, userDialog} from "./dialog.js";
import {cloudPath, createFolder, downloadFile, fileState, isOwnFolder, isSynced, listCloud, listFolder, toFile, wholeCloud} from "./cloud.js";
import {compareNames, t} from "./i18n.js";
import {isMusicFile, readFile} from "./import_files.js";
import {previewPages} from "./piece.js";
import {replaceSheet} from "./sheet_refs.js";
import {escapeHtml, searchable} from "./utils.js";

const joinPath = (...parts) => parts.filter(Boolean).join("/");
const folderIcon = `<span class="msr">folder</span>`;

/** Pfad zum Antippen: Cloud › Ordner › Ordner */
function pathHtml(rootName, path){
    const parts = path.split("/").filter(Boolean);
    return [["", rootName], ...parts.map((name, index) => [parts.slice(0, index + 1).join("/"), name])]
        .map(([target, name], index) => `<button type="button" data-open="${escapeHtml(target)}" ${index == parts.length ? `aria-current="page"` : ""}>${escapeHtml(name)}</button>`)
        .join(`<span class="msr" aria-hidden="true">chevron_right</span>`);
}

/**
 * Einen Ordner aussuchen
 * @param {import("./cloud.js").Cloud} cloud
 * @param {{sync:boolean, start?:string}} options sync = ganz oben ist nicht erlaubt, sonst landete die ganze Cloud in der App
 * @returns {Promise<string|null>} Pfad von ganz oben, null = abgebrochen
 */
export async function pickFolder(cloud, {sync, start=""}){
    const whole = wholeCloud(cloud);
    let path = start;
    const {submit} = await userDialog({
        title:sync ? t("cloud.pick_sync") : t("cloud.pick_read"),
        content:`
            <div class="cloud-browser">
                <nav class="cloud-path"></nav>
                <div class="cloud-entries" role="status"></div>
                ${sync ? `<button type="button" class="button" data-create><span class="msr">create_new_folder</span>${t("home.new_folder")}</button>` : ""}
            </div>`,
        confirmText:t("cloud.pick"),
        onInsert:(id) => {
            const dialog = document.getElementById(id);
            const list = dialog.querySelector(".cloud-entries");
            const show = async (target) => {
                path = target;
                dialog.querySelector(".cloud-path").innerHTML = pathHtml(cloud.name, path);
                dialog.querySelector(".dialog_submit").disabled = true;
                list.textContent = t("cloud.loading");
                try{
                    const {entries} = await listFolder(whole, target);
                    // Schon weitergeklickt
                    if(path !== target) return;
                    list.innerHTML = entries.filter(({isFolder, name}) => isFolder && !isOwnFolder(name)).sort((a, b) => compareNames(a.name, b.name))
                        .map(({path, name}) => `<button type="button" class="cloud-row" data-open="${escapeHtml(path)}">${folderIcon}<span>${escapeHtml(name)}</span><span class="msr">chevron_right</span></button>`).join("") || `<p>${t("cloud.no_subfolders")}</p>`;
                    dialog.querySelector(".dialog_submit").disabled = sync && path == "" && cloud.type != "share";
                }catch(error){
                    if(path === target) list.innerHTML = `<p class="cloud-error">${escapeHtml(error.message)}</p>`;
                }
            };
            dialog.addEventListener("click", (e) => {
                const target = e.target.closest("[data-open]");
                if(target) show(target.dataset.open);
            });
            dialog.querySelector("[data-create]")?.addEventListener("click", () => create(path, show));
            show(start);
        }
    });
    return submit ? path : null;

    async function create(path, show){
        const result = await userDialog({
            title:t("home.new_folder"),
            content:`<label>${t("common.name")} <input type="text" name="name" value="MusicTrack" maxlength="80" required></label>`,
            confirmText:t("common.create")
        });
        const name = String(result.data.name ?? "").replace(/[\\/:*?"<>|]/g, "_").trim();
        if(!result.submit || !name) return;
        const target = [path, name].filter(Boolean).join("/");
        // Hier darf geschrieben werden: Der Ordner wird gerade zum Synchronisieren ausgesucht
        try{
            await createFolder({...whole, mode:"sync"}, target);
            show(target);
        }catch(error){
            console.warn(error);
            show(path);
        }
    }
}

/* ===== Noten in einer Cloud ansehen und holen ===== */

/** Ordnerliste je Cloud, damit Suche und Zahlen beim nächsten Öffnen gleich da sind */
const indexes = new Map();
const FRESH_MS = 5*60_000;

/** Nur-Lesen: ab dem eingestellten Ordner. Sonst alles, der synchronisierte Ordner ist ohnehin schon in der App */
const viewOf = (cloud) => isSynced(cloud) ? wholeCloud(cloud) : cloud;
/** So heißt der Pfad in sheet.source: von ganz oben in der Cloud */
const sourceFile = (cloud, file) => isSynced(cloud) ? file : {...file, path:joinPath(cloudPath(cloud), file.path)};

/**
 * Liest im Hintergrund alle Ordner ein
 * @param {import("./cloud.js").Cloud} cloud
 * @param {()=>void} onProgress
 * @returns {Promise<import("./cloud.js").CloudIndex|null>} null = nicht erreichbar
 */
function loadIndex(cloud, onProgress){
    const key = `${cloud.id} ${cloud.base} ${cloud.mode}`;
    let entry = indexes.get(key);
    if(!entry || (entry.index?.done && Date.now() - entry.time > FRESH_MS) || entry.failed){
        entry = {index:entry?.index ?? null, time:Date.now(), listeners:new Set(), failed:false};
        const old = entry.index;
        entry.work = listCloud(viewOf(cloud), {onProgress:(index) => {
            // Beim Auffrischen bleibt die alte Liste stehen, bis die neue fertig ist
            if(!old) entry.index = index;
            entry.listeners.forEach(listener => listener());
        }}).then(index => entry.index = index, error => {
            console.warn("Cloud durchsuchen:", error);
            entry.failed = true;
            return null;
        }).finally(() => entry.listeners.forEach(listener => listener()));
        indexes.set(key, entry);
    }
    entry.listeners.add(onProgress);
    return {get index(){return entry.index}, get failed(){return entry.failed}, work:entry.work, stop:() => entry.listeners.delete(onProgress)};
}

/** @returns {Promise<number>} wie viele Stücke es noch nicht in der App gibt */
export async function countNew(db_helper, cloud){
    const {work, stop} = loadIndex(cloud, () => {});
    const index = await work;
    stop();
    if(!index) return 0;
    const sheets = await db_helper.getAllSheetMetadata();
    return index.files.filter(file => fileState(sourceFile(cloud, file), cloud.id, sheets).state == "new").length;
}

/** Zuletzt gewählter Ordner, meistens gehört das nächste Stück auch dorthin */
let lastTarget = "cloud";

/**
 * Fragt, in welchen Ordner der App etwas soll
 * @param {import("./music_db.js").MusicDB} db_helper
 * @param {string} title
 * @param {string} like Ordner wie in der Cloud, z.B. „Verein / Weihnachten“
 * @returns {Promise<{like:true}|{folderId:number|null}|null>} null = abgebrochen
 */
async function askTarget(db_helper, title, like){
    const folders = await db_helper.getFolders();
    const pathOf = (id) => {
        const folder = folders.find(folder => folder.id === id);
        return folder ? [...pathOf(folder.parentId ?? null), folder.name] : [];
    };
    const options = folders.map(({id}) => ({value:`f${id}`, label:pathOf(id).join(" / ")})).sort((a, b) => compareNames(a.label, b.label));
    const option = ({value, label}) => `<option value="${value}" ${value === lastTarget ? "selected" : ""}>${escapeHtml(label)}</option>`;
    let name = "";
    let choice = "";
    const {submit} = await userDialog({
        title,
        content:`
            <div class="cloud-target">
                <label>${t("cloud.target")} <div class="select"><select name="target">
                    ${option({value:"cloud", label:t("cloud.target_like", {name:like})})}
                    ${option({value:"root", label:t("home.top_level")})}
                    ${options.map(option).join("")}
                    <option value="new">${t("home.new_folder")} …</option>
                </select></div></label>
                <label data-new hidden>${t("common.name")} <input type="text" name="name" maxlength="80"></label>
            </div>`,
        confirmText:t("cloud.download"),
        onInsert:(id) => {
            const dialog = document.getElementById(id);
            const field = dialog.querySelector("[data-new]");
            dialog.querySelector("select").addEventListener("change", (e) => {
                field.hidden = e.target.value != "new";
                if(!field.hidden) field.querySelector("input").focus();
            });
        },
        onSubmit:(id) => {
            const form = new FormData(document.getElementById(id).querySelector("form"));
            choice = form.get("target");
            name = String(form.get("name") ?? "").trim();
        }
    });
    if(!submit) return null;
    if(choice == "cloud"){
        lastTarget = choice;
        return {like:true};
    }
    const folderId = choice == "root" || (choice == "new" && !name) ? null : choice == "new" ? await db_helper.saveFolder({name, parentId:null}) : Number(choice.slice(1));
    lastTarget = folderId === null ? "root" : `f${folderId}`;
    return {folderId};
}

/** Bildet einen Ordnerpfad in der App nach */
async function localFolder(db_helper, names){
    let parentId = null;
    for(const name of names){
        const folder = (await db_helper.getFolders()).find(folder => (folder.parentId ?? null) === parentId && folder.name === name);
        parentId = folder?.id ?? await db_helper.saveFolder({name, parentId});
    }
    return parentId;
}

/**
 * Noten ansehen, ohne sie zu holen
 * @param {{name:string, load:()=>Promise<File>, canGet:boolean, isUpdate:boolean}} param0
 * @returns {Promise<boolean>} true = soll geholt werden
 */
async function preview({name, load, canGet, isUpdate}){
    const {submit} = await userDialog({
        title:escapeHtml(name),
        content:`
            <div class="cloud-preview">
                <div class="cloud-page" role="status">${t("cloud.loading")}</div>
                <div class="cloud-pages" hidden>
                    <button type="button" class="button" data-shape="round" data-step="-1" aria-label="${t("play.page_back")}"><span class="msr">chevron_left</span></button>
                    <span></span>
                    <button type="button" class="button" data-shape="round" data-step="1" aria-label="${t("play.page_forward")}"><span class="msr">chevron_right</span></button>
                </div>
            </div>`,
        confirmText:!canGet ? t("common.close") : isUpdate ? t("cloud.get_update") : t("cloud.download"),
        onlyConfirm:!canGet,
        onInsert:async (id) => {
            const dialog = document.getElementById(id);
            dialog.classList.add("wide");
            const [sheet, bar] = [dialog.querySelector(".cloud-page"), dialog.querySelector(".cloud-pages")];
            try{
                const {mei} = await readFile(await load());
                const {pages, svg} = await previewPages(mei);
                let page = 1;
                const show = () => {
                    sheet.innerHTML = svg(page);
                    bar.querySelector("span:not(.msr)").textContent = `${page} / ${pages}`;
                    bar.querySelector(`[data-step="-1"]`).disabled = page == 1;
                    bar.querySelector(`[data-step="1"]`).disabled = page == pages;
                };
                bar.hidden = pages == 1;
                bar.addEventListener("click", (e) => {
                    const button = e.target.closest("[data-step]");
                    if(!button) return;
                    page = Math.min(pages, Math.max(1, page + Number(button.dataset.step)));
                    show();
                    sheet.scrollTop = 0;
                });
                show();
            }catch(error){
                console.warn("Vorschau:", name, error);
                sheet.textContent = error.code !== undefined ? error.message : t("home.unreadable", {names:name});
            }
        }
    });
    return submit && canGet;
}

/**
 * Durch eine Cloud blättern, suchen, Stücke ansehen und holen
 * @param {import("./music_db.js").MusicDB} db_helper
 * @param {import("./cloud.js").Cloud} cloud
 * @returns {Promise<boolean>} true, wenn Noten dazugekommen sind
 */
export async function browseCloud(db_helper, cloud){
    const view = viewOf(cloud);
    const synced = isSynced(cloud) ? cloudPath(cloud) : null;
    const isInSync = (path) => synced !== null && (synced === "" || path === synced || path.startsWith(`${synced}/`));
    let sheets = await db_helper.getAllSheetMetadata();
    let path = "";
    let entries = null;
    let problem = "";
    let changed = false;
    /** Wird gerade geholt, oder hat nicht geklappt */
    const loading = new Set();
    const failed = new Map();
    let queue = Promise.resolve();
    let dialog = null;
    let onIndex = () => {};
    const list = loadIndex(cloud, () => onIndex());

    const stateOf = (file) => isInSync(file.path) ? {state:"known"} : fileState(sourceFile(cloud, file), cloud.id, sheets);
    const isNew = (file) => stateOf(file).state == "new";
    const filesIn = (folder) => (list.index?.files ?? []).filter(file => folder == "" || file.path.startsWith(`${folder}/`));

    /** Zielordner „wie in der Cloud“ */
    const likeCloud = (file) => isSynced(cloud) ? file.folders.slice(-1) : [cloud.name, ...file.folders];

    /** Holt nacheinander und lässt dabei weiter blättern */
    const get = (files, target) => {
        files.forEach(file => {
            loading.add(file.path);
            failed.delete(file.path);
        });
        show();
        for(const file of files) queue = queue.then(async () => {
            try{
                const read = await readFile(await downloadFile(view, file));
                const {state, sheetId} = stateOf(file);
                const source = {cloudId:cloud.id, path:sourceFile(cloud, file).path, etag:file.etag};
                if(state == "changed"){
                    await replaceSheet(db_helper, sheetId, read, {source, content:Date.now()});
                    db_helper.onChange?.();
                }
                else{
                    const folderId = target.like ? await localFolder(db_helper, likeCloud(file)) : target.folderId;
                    await db_helper.saveFile(read.meta, read.mei, read.file, {folderId, source});
                }
                changed = true;
                sheets = await db_helper.getAllSheetMetadata();
            }catch(error){
                console.warn("Holen:", file.path, error);
                failed.set(file.path, error.code !== undefined ? error.message : t("home.unreadable", {names:file.name}));
            }
            loading.delete(file.path);
            show();
        });
    };
    const askAndGet = async (files) => {
        // Eine neue Fassung ersetzt die alte dort, wo sie liegt
        const fresh = files.filter(file => stateOf(file).state == "new");
        const like = likeCloud(files[0]);
        const target = fresh.length == 0 ? {} : await askTarget(db_helper, files.length == 1 ? escapeHtml(files[0].name) : t("cloud.fetch_new", {n:files.length}), (files.length == 1 ? like : like.slice(0, 1)).join(" / "));
        if(target) get(files, target);
    };

    const rowHtml = (file, place="") => {
        const {state} = stateOf(file);
        const info = [place, failed.get(file.path) ?? (state == "changed" ? t("cloud.state_changed") : "")].filter(Boolean).join(" · ");
        const action = loading.has(file.path) ? `<span class="msr spinning" role="img" aria-label="${t("cloud.loading")}">progress_activity</span>`
            : state == "known" ? `<span class="msr" role="img" aria-label="${t("cloud.state_known")}" title="${t("cloud.state_known")}">check_circle</span>`
            : `<button type="button" data-get="${escapeHtml(file.path)}" aria-label="${escapeHtml(`${state == "changed" ? t("cloud.get_update") : t("cloud.download")}: ${file.name}`)}" title="${state == "changed" ? t("cloud.get_update") : t("cloud.download")}"><span class="msr">${state == "changed" ? "sync" : "download"}</span></button>`;
        return `
            <div class="cloud-row" data-state="${state}">
                <button type="button" data-preview="${escapeHtml(file.path)}" title="${t("cloud.preview")}"><span class="msr">music_note</span><span>${escapeHtml(file.name)}${info ? `<small>${escapeHtml(info)}</small>` : ""}</span></button>
                ${action}
            </div>`;
    };
    const folderHtml = (folder) => {
        const fresh = filesIn(folder).filter(isNew).length;
        return `
            <button type="button" class="cloud-row" data-open="${escapeHtml(folder)}">${folderIcon}<span>${escapeHtml(folder.split("/").at(-1))}${folder === synced ? `<small>${t("cloud.is_synced")}</small>` : ""}</span>
                ${fresh > 0 ? `<span class="cloud-badge">${t("cloud.new_count", {n:fresh})}</span>` : ""}<span class="msr">chevron_right</span></button>`;
    };

    /** Was gerade zu sehen ist */
    let visible = [];
    const show = () => {
        if(!dialog?.isConnected) return;
        const query = dialog.querySelector("input").value;
        const words = searchable(query).split(/\s+/).filter(Boolean);
        const {index} = list;
        const area = dialog.querySelector(".cloud-entries");
        const top = area.scrollTop;
        const hint = !index?.done && !list.failed ? t("cloud.reading", {n:index?.files.length ?? 0}) : list.failed ? t("cloud.search_failed") : index?.limited ? t("cloud.limited") : index?.skipped.length > 0 ? t("cloud.skipped", {folders:index.skipped.join(", ")}) : "";
        let html = "";
        if(words.length > 0){
            visible = (index?.files ?? []).filter(file => words.every(word => searchable(file.path).includes(word))).sort((a, b) => compareNames(a.name, b.name));
            html = visible.slice(0, 200).map(file => rowHtml(file, file.folders.join(" / "))).join("") || (index?.done ? `<p>${t("common.nothing_found")}</p>` : "");
        }else{
            const known = index?.read.has(path);
            const parentOf = (other) => other.split("/").slice(0, -1).join("/");
            const folders = known ? index.folders.filter(folder => parentOf(folder) === path) : (entries ?? []).filter(({isFolder, name}) => isFolder && !isOwnFolder(name)).map(({path}) => path);
            const files = known ? index.files.filter(file => parentOf(file.path) === path) : (entries ?? []).filter(({isFolder, name}) => !isFolder && isMusicFile(name)).map(toFile);
            visible = known ? filesIn(path) : files;
            if(problem) html = `<p class="cloud-error">${escapeHtml(problem)}</p>`;
            else if(!known && !entries) html = `<p>${t("cloud.loading")}</p>`;
            else html = [...folders.sort(compareNames).map(folderHtml), ...files.sort((a, b) => compareNames(a.name, b.name)).map(file => rowHtml(file))].join("") || `<p>${t("cloud.empty_folder")}</p>`;
        }
        area.innerHTML = html;
        area.scrollTop = top;
        dialog.querySelector(".cloud-path").hidden = words.length > 0;
        dialog.querySelector(".cloud-path").innerHTML = pathHtml(cloud.name, path);
        dialog.querySelector(".cloud-hint").textContent = words.length > 0 || index?.done || list.failed ? hint : "";
        const fresh = visible.filter(file => isNew(file) && !loading.has(file.path));
        const all = dialog.querySelector("[data-all]");
        all.hidden = fresh.length < 2;
        all.textContent = t("cloud.fetch_new", {n:fresh.length});
    };
    const open = async (target) => {
        path = target;
        entries = null;
        problem = "";
        show();
        dialog.querySelector(".cloud-entries").scrollTop = 0;
        if(list.index?.read.has(path)) return;
        try{
            const listing = await listFolder(view, target);
            if(path === target) ({entries} = listing);
        }catch(error){
            if(path === target) problem = error.message;
        }
        show();
    };
    const fileAt = (path) => visible.find(file => file.path === path);

    await userDialog({
        title:escapeHtml(cloud.name),
        footer:false,
        content:`
            <div class="cloud-browser">
                <label class="cloud-search"><span class="msr">search</span><input type="text" inputmode="search" enterkeyhint="search" placeholder="${t("cloud.search")}" aria-label="${t("cloud.search")}" autocomplete="off"></label>
                <nav class="cloud-path"></nav>
                <div class="cloud-entries"></div>
                <p class="cloud-hint" role="status"></p>
                <button type="button" class="button" data-all hidden></button>
            </div>`,
        onInsert:(id) => {
            dialog = document.getElementById(id);
            onIndex = show;
            dialog.querySelector("input").addEventListener("input", () => {
                dialog.querySelector(".cloud-entries").scrollTop = 0;
                show();
            });
            dialog.addEventListener("click", async (e) => {
                const button = e.target.closest("[data-open], [data-get], [data-preview], [data-all]");
                if(!button) return;
                if(button.dataset.open !== undefined) return open(button.dataset.open);
                if(button.hasAttribute("data-all")) return askAndGet(visible.filter(file => isNew(file) && !loading.has(file.path)));
                const file = fileAt(button.dataset.get ?? button.dataset.preview);
                if(button.dataset.get !== undefined) return askAndGet([file]);
                const {state} = stateOf(file);
                if(await preview({name:file.name, load:() => downloadFile(view, file), canGet:state != "known" && !loading.has(file.path), isUpdate:state == "changed"})) askAndGet([file]);
            });
            open("");
        }
    });
    list.stop();
    dialog = null;
    await queue;
    return changed;
}
