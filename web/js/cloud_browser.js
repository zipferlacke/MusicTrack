import {closeDialog, userDialog} from "./dialog.js";
import {cloudPath, createFolder, downloadFile, fileState, isOwnFolder, isSynced, listCloud, listFolder, toFile, wholeCloud} from "./cloud.js";
import {fetchPiece, isWanted, likeCloud, pinState, setPinned} from "./cloud_local.js";
import {compareNames, formatSize, t} from "./i18n.js";
import {isMusicFile, readFile} from "./import_files.js";
import {openMenu} from "./menu.js";
import {previewPages} from "./piece.js";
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
/** Bis zu so vielen Stücken sind alle Ordner anfangs aufgeklappt */
const OPEN_FILES = 30;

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
    let changed = false;
    /** Wird gerade geholt, oder hat nicht geklappt */
    const loading = new Set();
    const failed = new Map();
    let queue = Promise.resolve();
    let dialog = null;
    let onIndex = () => {};
    const list = loadIndex(cloud, () => onIndex());
    /** Aufgeklappte Ordner, die noch nicht durchsucht waren: Inhalt oder Fehlermeldung */
    const opened = new Map();
    /** Von Hand auf- oder zugeklappt */
    const toggled = new Map();

    const stateOf = (file) => isInSync(file.path) ? {state:"known"} : fileState(sourceFile(cloud, file), cloud.id, sheets);
    const isNew = (file) => stateOf(file).state == "new";
    const filesIn = (folder) => (list.index?.files ?? []).filter(file => folder == "" || file.path.startsWith(`${folder}/`));
    /** Ordner, wie er in cloud.offline steht */
    const pinPath = (folder) => joinPath(cloudPath(cloud), folder);
    const likeNames = (file) => isSynced(cloud) ? file.folders.slice(-1) : likeCloud(cloud, sourceFile(cloud, file));

    /** Holt nacheinander und lässt dabei weiter stöbern */
    const get = (files, target) => {
        files.forEach(file => {
            loading.add(file.path);
            failed.delete(file.path);
        });
        show();
        for(const file of files) queue = queue.then(async () => {
            try{
                if(await fetchPiece(db_helper, cloud, sourceFile(cloud, file), target.like ? likeNames(file) : target.folderId ?? null)) changed = true;
            }catch(error){
                console.warn("Holen:", file.path, error);
                failed.set(file.path, error.code !== undefined ? error.message : t("home.unreadable", {names:file.name}));
            }
            sheets = await db_helper.getAllSheetMetadata();
            loading.delete(file.path);
            show();
            // Fenster schon zu: Die Hauptseite zeigt die Stücke gleich, statt erst am Ende
            if(!dialog) window.dispatchEvent(new Event("musictrack-library"));
        });
    };
    /** Neue Fassungen und alles aus Ordnern, die immer auf dem Gerät sein sollen */
    const getWanted = () => {
        if(isSynced(cloud)) return;
        const files = (list.index?.files ?? []).filter(file => {
            if(loading.has(file.path) || failed.has(file.path)) return false;
            const {state} = stateOf(file);
            return state == "changed" || (state == "new" && isWanted(cloud, sourceFile(cloud, file).path));
        });
        if(files.length > 0) get(files, {like:true});
    };
    const askAndGet = async (files) => {
        // Eine neue Fassung ersetzt die alte dort, wo sie liegt
        const fresh = files.filter(file => stateOf(file).state == "new");
        const like = likeNames(files[0]);
        const target = fresh.length == 0 ? {} : await askTarget(db_helper, files.length == 1 ? escapeHtml(files[0].name) : t("cloud.fetch_new", {n:files.length}), (files.length == 1 ? like : like.slice(0, 1)).join(" / "));
        if(target) get(files, target);
    };

    const rowHtml = (file, {place="", level=0}={}) => {
        const {state} = stateOf(file);
        const info = [place, failed.get(file.path)].filter(Boolean).join(" · ");
        const tag = state == "changed" ? t("cloud.state_changed") : state == "new" ? t("cloud.state_online") : "";
        const label = state == "changed" ? t("cloud.get_update") : t("cloud.download");
        const action = loading.has(file.path) ? `<span class="msr spinning" role="img" aria-label="${t("cloud.loading")}">progress_activity</span>`
            : state == "known" ? `<span class="msr here" role="img" aria-label="${t("cloud.state_known")}" title="${t("cloud.state_known")}">check_circle</span>`
            : `<button type="button" data-get="${escapeHtml(file.path)}" aria-label="${escapeHtml(`${label}: ${file.name}`)}" title="${label}"><span class="msr">download</span></button>`;
        return `
            <div class="cloud-row" data-state="${state}" ${place ? "" : "data-leaf"} style="--level:${level}">
                <button type="button" data-preview="${escapeHtml(file.path)}" title="${t("cloud.preview")}"><span class="msr">music_note</span><span>${escapeHtml(file.name)}${info ? `<small>${escapeHtml(info)}</small>` : ""}</span></button>
                ${tag ? `<span class="cloud-badge">${tag}</span>` : ""}${action}
            </div>`;
    };

    const parentOf = (other) => other.split("/").slice(0, -1).join("/");
    /** @returns {{folders:string[], files:import("./cloud.js").CloudFile[]}|{problem:string}|null} null = noch nicht gelesen */
    const contentOf = (folder) => {
        const {index} = list;
        const content = index?.read.has(folder) ? {folders:index.folders.filter(other => parentOf(other) === folder), files:index.files.filter(file => parentOf(file.path) === folder)} : opened.get(folder);
        content?.folders?.sort(compareNames);
        content?.files?.sort((a, b) => compareNames(a.name, b.name));
        return content ?? null;
    };
    /** Kleine Clouds stehen gleich ganz offen da */
    const isOpen = (folder) => toggled.get(folder) ?? (Boolean(list.index?.done) && list.index.files.length <= OPEN_FILES);

    /** @returns {string} z.B. „1,4 MB“. Google nennt keine Größen, dort steht sie erst da, wenn alles auf dem Gerät ist */
    const sizeOf = (files) => {
        let sum = 0;
        for(const file of files){
            const size = file.size || sheets.find(({id}) => id === stateOf(file).sheetId)?.fileSize;
            if(!size) return "";
            sum += size;
        }
        return sum > 0 ? formatSize(sum) : "";
    };
    const folderHtml = (folder, level) => {
        const files = filesIn(folder);
        const online = files.filter(isNew).length;
        const isShown = isOpen(folder);
        const isLoading = [...loading].some(path => path.startsWith(`${folder}/`));
        const pin = pinState(cloud, pinPath(folder));
        const name = folder.split("/").at(-1);
        const label = pin == "above" ? t("cloud.pinned_above") : t("cloud.pin_choose", {name});
        const isHere = !pin && online == 0 && files.length > 0 && Boolean(list.index?.done);
        const place = folder === synced ? t("cloud.is_synced") : isSynced(cloud) ? "" : pin ? t("cloud.pin_always")
            : isHere ? t("cloud.got_once") : online < files.length ? t("cloud.got_some", {x:files.length - online, n:files.length}) : "";
        const info = [place, list.index?.done ? sizeOf(files) : ""].filter(Boolean).join(" · ");
        return `
            <div class="cloud-row" data-folder style="--level:${level}">
                <button type="button" data-open="${escapeHtml(folder)}" aria-expanded="${isShown}"><span class="msr fold">chevron_right</span><span class="msr">${isShown ? "folder_open" : "folder"}</span><span>${escapeHtml(name)}${info ? `<small>${escapeHtml(info)}</small>` : ""}</span></button>
                ${online > 0 ? `<span class="cloud-badge">${t("cloud.online_count", {n:online})}</span>` : ""}
                ${isSynced(cloud) ? "" : `<button type="button" class="pin" data-pin="${escapeHtml(folder)}" data-from="${pin}" aria-haspopup="menu" data-on="${pin != ""}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}" ${pin == "above" ? "disabled" : ""}><span class="msr ${isLoading ? "spinning" : pin ? "here" : ""}">${isLoading ? "progress_activity" : pin ? "check_circle" : isHere ? "download_done" : "download_for_offline"}</span></button>`}
            </div>${isShown ? treeHtml(folder, level + 1) : ""}`;
    };
    const treeHtml = (folder, level=0) => {
        const content = contentOf(folder);
        const note = (text, type="") => `<p class="${type}" style="--level:${level}">${escapeHtml(text)}</p>`;
        if(!content) return note(t("cloud.loading"));
        if(content.problem) return note(content.problem, "cloud-error");
        return [...content.folders.map(other => folderHtml(other, level)), ...content.files.map(file => rowHtml(file, {level}))].join("") || note(t("cloud.empty_folder"));
    };

    /** Was gerade zu sehen ist */
    let visible = [];
    const show = () => {
        if(!dialog?.isConnected) return;
        const query = dialog.querySelector(".cloud-search input").value;
        const words = searchable(query).split(/\s+/).filter(Boolean);
        const {index} = list;
        const area = dialog.querySelector(".cloud-entries");
        const top = area.scrollTop;
        const focused = area.contains(document.activeElement) ? document.activeElement.dataset : null;
        const hint = !index?.done && !list.failed ? t("cloud.reading", {n:index?.files.length ?? 0}) : list.failed ? t("cloud.search_failed") : index?.limited ? t("cloud.limited") : index?.skipped.length > 0 ? t("cloud.skipped", {folders:index.skipped.join(", ")}) : "";
        if(words.length > 0){
            visible = (index?.files ?? []).filter(file => words.every(word => searchable(file.path).includes(word))).sort((a, b) => compareNames(a.name, b.name));
            area.innerHTML = visible.slice(0, 200).map(file => rowHtml(file, {place:file.folders.join(" / ")})).join("") || (index?.done ? `<p>${t("common.nothing_found")}</p>` : "");
        }else{
            visible = index?.files ?? contentOf("")?.files ?? [];
            area.innerHTML = treeHtml("");
        }
        area.scrollTop = top;
        // Neu gezeichnet: Wer mit der Tastatur bedient, bleibt an derselben Stelle
        for(const key of ["open", "pin"]) if(focused?.[key] !== undefined) [...area.querySelectorAll(`[data-${key}]`)].find(button => button.dataset[key] === focused[key])?.focus();
        const whole = dialog.querySelector(".cloud-whole");
        if(whole){
            const pin = pinState(cloud, pinPath(""));
            whole.hidden = words.length > 0;
            whole.querySelector("input").checked = pin != "";
            const files = index?.files ?? [];
            whole.querySelector("small").textContent = index?.done ? [t("cloud.piece_count", {n:files.length}), sizeOf(files)].filter(Boolean).join(" · ") : t("cloud.pin_whole_text");
            whole.querySelector("input").disabled = pin == "above";
        }
        dialog.querySelector(".cloud-hint").textContent = words.length > 0 || index?.done || list.failed ? hint : "";
        const online = visible.filter(file => isNew(file) && !loading.has(file.path));
        const all = dialog.querySelector("[data-all]");
        all.hidden = online.length < 2;
        all.textContent = t("cloud.fetch_new", {n:online.length});
    };
    /** Liest einen Ordner sofort, statt auf die Suche im Hintergrund zu warten */
    const load = async (folder) => {
        if(contentOf(folder)?.files) return;
        opened.delete(folder);
        show();
        try{
            const {entries} = await listFolder(view, folder);
            opened.set(folder, {
                folders:entries.filter(({isFolder, name}) => isFolder && !isOwnFolder(name)).map(({path}) => path),
                files:entries.filter(({isFolder, name}) => !isFolder && isMusicFile(name)).map(toFile)
            });
        }catch(error){
            opened.set(folder, {problem:error.message});
        }
        show();
    };
    const pin = async (folder, isOn) => {
        await setPinned(db_helper, cloud, pinPath(folder), isOn);
        // Was vorhin nicht geklappt hat, darf es noch einmal versuchen
        if(isOn) failed.clear();
        show();
        getWanted();
    };
    /** Einmal holen oder immer aktuell halten */
    const choosePin = (button) => {
        const folder = button.dataset.pin;
        const isAlways = pinState(cloud, pinPath(folder)) == "own";
        openMenu(button, [
            {icon:"download", label:t("cloud.pin_once"), checked:!isAlways && filesIn(folder).length > 0 && !filesIn(folder).some(isNew), action:async () => {
                if(isAlways) await pin(folder, false);
                const files = filesIn(folder).filter(file => isNew(file) && !loading.has(file.path));
                if(files.length > 0) get(files, {like:true});
                else show();
            }},
            {icon:"check_circle", label:t("cloud.pin_always"), checked:isAlways, action:() => {if(!isAlways) pin(folder, true)}}
        ]);
    };
    const fileAt = (path) => [...(list.index?.files ?? []), ...[...opened.values()].flatMap(({files=[]}) => files)].find(file => file.path === path);

    await userDialog({
        title:escapeHtml(cloud.name),
        footer:false,
        content:`
            <div class="cloud-browser">
                <label class="cloud-search"><span class="msr">search</span><input type="text" inputmode="search" enterkeyhint="search" placeholder="${t("cloud.search")}" aria-label="${t("cloud.search")}" autocomplete="off"></label>
                ${isSynced(cloud) ? "" : `<label class="cloud-whole"><span class="msr">offline_pin</span><span>${t("cloud.pin_whole")}<small>${t("cloud.pin_whole_text")}</small></span><input type="checkbox" data-shape="toggle"></label>`}
                <div class="cloud-entries"></div>
                <p class="cloud-hint" role="status"></p>
                <button type="button" class="button" data-all hidden></button>
            </div>`,
        onInsert:(id) => {
            dialog = document.getElementById(id);
            onIndex = () => {
                show();
                getWanted();
            };
            dialog.querySelector(".cloud-search input").addEventListener("input", () => {
                dialog.querySelector(".cloud-entries").scrollTop = 0;
                show();
            });
            dialog.querySelector(".cloud-whole input")?.addEventListener("change", (e) => pin("", e.target.checked));
            dialog.addEventListener("click", async (e) => {
                const button = e.target.closest("[data-open], [data-pin], [data-get], [data-preview], [data-all]");
                if(!button) return;
                if(button.dataset.open !== undefined){
                    const folder = button.dataset.open;
                    toggled.set(folder, !isOpen(folder));
                    show();
                    if(isOpen(folder)) load(folder);
                    return;
                }
                if(button.dataset.pin !== undefined) return choosePin(button);
                if(button.hasAttribute("data-all")) return askAndGet(visible.filter(file => isNew(file) && !loading.has(file.path)));
                const file = fileAt(button.dataset.get ?? button.dataset.preview);
                if(!file) return;
                if(button.dataset.get !== undefined) return askAndGet([file]);
                const {state} = stateOf(file);
                if(await preview({name:file.name, load:() => downloadFile(view, file), canGet:state != "known" && !loading.has(file.path), isUpdate:state == "changed"})) askAndGet([file]);
            });
            show();
            load("");
            getWanted();
        }
    });
    list.stop();
    dialog = null;
    await queue;
    return changed;
}
