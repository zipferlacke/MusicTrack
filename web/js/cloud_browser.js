import {userDialog} from "./dialog.js";
import {cloudPath, createFolder, isOwnFolder, isSynced, listFolder, toFile, wholeCloud} from "./cloud.js";
import {compareNames, t} from "./i18n.js";
import {isMusicFile} from "./import_files.js";
import {escapeHtml} from "./utils.js";

/**
 * Durch die Ordner einer Cloud klicken
 * @param {object} param0
 * @param {string} param0.title
 * @param {import("./cloud.js").Cloud} param0.cloud
 * @param {string} param0.start Ordner, der zuerst offen ist
 * @param {(count:number)=>string} param0.confirmText
 * @param {(entries:object[], path:string)=>string} param0.content HTML für Dateien unter den Ordnern
 * @param {(state:{path:string, chosen:Map<string, object>})=>boolean} param0.canConfirm
 * @param {string} param0.actions zusätzliche Knöpfe
 * @param {(action:string, state:object, show:(path:string)=>void, done:()=>void)=>void} param0.onAction
 * @param {(path:string)=>string} [param0.note] Hinweis zu einem Ordner in der Liste
 */
async function browse({title, cloud, start, confirmText, content=() => "", canConfirm, actions, onAction, note=() => ""}){
    const state = {path:start, entries:[], chosen:new Map()};
    const result = await userDialog({
        title,
        content:`
            <div class="cloud-browser">
                <nav class="cloud-path"></nav>
                <div class="cloud-actions">${actions}</div>
                <div class="cloud-entries" role="status"></div>
            </div>`,
        confirmText:confirmText(0),
        onInsert:(id) => {
            const dialog = document.getElementById(id);
            const [pathElm, list] = [dialog.querySelector(".cloud-path"), dialog.querySelector(".cloud-entries")];
            const submit = dialog.querySelector(".dialog_submit");
            const update = () => {
                submit.disabled = !canConfirm(state);
                submit.textContent = confirmText(state.chosen.size);
            };
            let request = 0;
            const show = async (path) => {
                const current = ++request;
                state.path = path;
                state.entries = [];
                const parts = path.split("/").filter(Boolean);
                pathElm.innerHTML = [["", cloud.name], ...parts.map((name, index) => [parts.slice(0, index + 1).join("/"), name])]
                    .map(([target, name], index) => `<button type="button" data-open="${escapeHtml(target)}" ${index == parts.length ? `aria-current="page"` : ""}>${escapeHtml(name)}</button>`)
                    .join(`<span class="msr" aria-hidden="true">chevron_right</span>`);
                list.textContent = t("cloud.loading");
                submit.disabled = true;
                try{
                    const {entries} = await listFolder(cloud, path);
                    // Schon weitergeklickt
                    if(current !== request) return;
                    state.entries = entries.sort((a, b) => compareNames(a.name, b.name));
                    const folders = state.entries.filter(({isFolder, name}) => isFolder && !isOwnFolder(name));
                    list.innerHTML = (folders.map(({path, name}) => `
                        <button type="button" class="cloud-folder" data-open="${escapeHtml(path)}"><span class="msr">folder</span><span>${escapeHtml(name)}${note(path)}</span><span class="msr">chevron_right</span></button>`).join("")
                        + content(state.entries, path, state.chosen)) || `<p>${t("cloud.empty_folder")}</p>`;
                    update();
                }catch(error){
                    if(current === request) list.innerHTML = `<p class="cloud-error">${escapeHtml(error.message)}</p>`;
                }
            };
            dialog.addEventListener("click", (e) => {
                const target = e.target.closest("[data-open]");
                const action = e.target.closest("[data-action]");
                if(target) show(target.dataset.open);
                if(action) onAction(action.dataset.action, state, show, () => dialog.querySelector(".dialog_close").click());
            });
            list.addEventListener("change", (e) => {
                const {path} = e.target.dataset;
                if(e.target.checked) state.chosen.set(path, state.entries.find(entry => entry.path === path));
                else state.chosen.delete(path);
                update();
            });
            show(start);
        }
    });
    return {...state, submit:result.submit};
}

/**
 * Einen Ordner aussuchen
 * @param {import("./cloud.js").Cloud} cloud
 * @param {{sync:boolean, start?:string}} options sync = ganz oben ist nicht erlaubt, sonst landete die ganze Cloud in der App
 * @returns {Promise<string|null>} Pfad von ganz oben, null = abgebrochen
 */
export async function pickFolder(cloud, {sync, start=""}){
    const whole = wholeCloud(cloud);
    const {path, submit} = await browse({
        title:sync ? t("cloud.pick_sync") : t("cloud.pick_read"),
        cloud:whole,
        start,
        confirmText:() => t("cloud.pick"),
        canConfirm:({path}) => !sync || path != "" || cloud.type == "share",
        actions:sync ? `<button type="button" class="button" data-action="create"><span class="msr">create_new_folder</span>${t("home.new_folder")}</button>` : "",
        onAction:async (action, {path}, show) => {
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
    });
    return submit ? path : null;
}

/**
 * Noten in irgendeinem Ordner aussuchen
 * @param {import("./cloud.js").Cloud} cloud
 * @param {(file:import("./cloud.js").CloudFile)=>string} stateOf Text wie „schon da“
 * @returns {Promise<{files?:import("./cloud.js").CloudFile[], searchIn?:string}|null>} searchIn = alles unterhalb durchsuchen
 */
export async function pickFiles(cloud, stateOf){
    const synced = isSynced(cloud) ? cloudPath(cloud) : null;
    const isInSync = (path) => synced !== null && (path === synced || synced === "" || path.startsWith(`${synced}/`));
    let searchIn;
    const {chosen, submit} = await browse({
        title:t("cloud.title"),
        cloud:wholeCloud(cloud),
        // Was im synchronisierten Ordner liegt, ist schon in der App
        start:isSynced(cloud) ? "" : cloudPath(cloud),
        confirmText:(count) => count > 0 ? t("cloud.fetch_count", {n:count}) : t("cloud.fetch"),
        canConfirm:({chosen}) => chosen.size > 0,
        note:(path) => path === synced ? `<small>${t("cloud.is_synced")}</small>` : "",
        content:(entries, path, chosen) => entries.filter(({isFolder, name}) => !isFolder && isMusicFile(name)).map(entry => {
            const inSync = isInSync(path);
            const info = inSync ? t("cloud.is_synced") : stateOf(toFile(entry));
            return `
                <label class="cloud-entry">
                    <input type="checkbox" data-path="${escapeHtml(entry.path)}" ${chosen.has(entry.path) ? "checked" : ""} ${inSync ? "disabled" : ""}>
                    <span>${escapeHtml(entry.name)}${info ? `<small>${info}</small>` : ""}</span>
                </label>`;
        }).join(""),
        actions:`<button type="button" class="button" data-action="search"><span class="msr">manage_search</span>${t("cloud.search_below")}</button>`,
        onAction:(action, {path}, show, done) => {
            searchIn = path;
            done();
        }
    });
    if(searchIn !== undefined) return {searchIn};
    return submit ? {files:[...chosen.values()].map(toFile)} : null;
}
