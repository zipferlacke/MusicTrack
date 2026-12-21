import {userDialog} from "/wuefl-libs/userDialog/userDialog.js";
import {showBanner} from "/wuefl-libs/banner/banner.js";
import {CLOUD_TYPES, createCloud, downloadFile, fileState, listCloud} from "./cloud.js";
import {importFiles} from "./import_files.js";
import {isNative} from "./native.js";
import {escapeHtml} from "./utils.js";

/**
 * Noten aus einer Cloud holen. Es wird nur gelesen, nie etwas in der Cloud geändert.
 * @param {import("./music_db.js").MusicDB} db_helper
 * @returns {Promise<boolean>} true, wenn Noten dazugekommen sind
 */
export async function openClouds(db_helper){
    const clouds = await db_helper.getClouds();
    if(clouds.length == 0){
        const cloud = await askCloud(db_helper);
        return cloud ? await fetchFrom(db_helper, cloud) : false;
    }
    let chosen = null;
    const result = await userDialog({
        title:"Noten aus der Cloud",
        content:`
            <div class="cloud-list">
                ${clouds.map(({id, name, type}, index) => `
                    <label class="cloud-entry">
                        <input type="radio" name="cloud" value="${id}" ${index == 0 ? "checked" : ""}>
                        <span class="msr">cloud</span>
                        <span>${escapeHtml(name)}<small>${CLOUD_TYPES[type]?.label ?? ""}</small></span>
                        <button type="button" class="button" data-shape="round" data-remove="${id}" aria-label="${escapeHtml(name)} entfernen"><span class="msr">delete</span></button>
                    </label>`).join("")}
                <label class="cloud-entry">
                    <input type="radio" name="cloud" value="new">
                    <span class="msr">add</span>
                    <span>Neue Cloud verbinden</span>
                </label>
            </div>`,
        confirmText:"Weiter",
        onInsert:(id) => {
            document.getElementById(id).addEventListener("click", async (e) => {
                const button = e.target.closest("[data-remove]");
                if(!button) return;
                e.preventDefault();
                await db_helper.deleteCloud(Number(button.dataset.remove));
                button.closest(".cloud-entry").remove();
            });
        }
    });
    if(!result.submit) return false;
    if(result.data.cloud === "new") chosen = await askCloud(db_helper);
    else chosen = (await db_helper.getClouds()).find(({id}) => id === Number(result.data.cloud));
    return chosen ? await fetchFrom(db_helper, chosen) : false;
}

/**
 * Fragt nach einem neuen Zugang und prüft ihn gleich
 */
async function askCloud(db_helper, previous={type:"nextcloud"}, error=""){
    let input = {};
    const field = (name, label, attributes="") => `<label data-field="${name}">${label} <input name="${name}" value="${escapeHtml(previous[name])}" autocomplete="off" autocapitalize="off" spellcheck="false" ${attributes}></label>`;
    const result = await userDialog({
        title:"Cloud verbinden",
        content:`
            <div class="cloud-form">
                ${error ? `<p class="cloud-error">${escapeHtml(error)}</p>` : ""}
                <label>Anbieter <div class="select"><select name="type">${Object.entries(CLOUD_TYPES).map(([type, {label}]) => `<option value="${type}" ${type == previous.type ? "selected" : ""}>${label}</option>`).join("")}</select></div></label>
                ${field("server", "Adresse", `type="text" inputmode="url" placeholder="cloud.beispiel.de"`)}
                ${field("link", "Freigabe-Link", `type="text" inputmode="url" placeholder="https://cloud.beispiel.de/s/…"`)}
                ${field("user", "Nutzername", `type="text"`)}
                ${field("password", "Passwort (am besten ein App-Passwort)", `type="password"`)}
                ${field("sharePassword", "Passwort der Freigabe (falls nötig)", `type="password"`)}
                ${field("path", "Ordner (leer = alles)", `type="text" placeholder="Noten/Orchester"`)}
                ${field("name", "Anzeigename (freiwillig)", `type="text" maxlength="60"`)}
                <p>Aus der Cloud wird nur gelesen. Der Zugang wird auf diesem Gerät gespeichert.${isNative ? "" : " In der Web-Version laufen Anfragen über den MusicTrack-Server, der nichts davon speichert."}</p>
            </div>`,
        confirmText:"Verbinden",
        onInsert:(id) => {
            const dialog = document.getElementById(id);
            const select = dialog.querySelector("select");
            const show = () => dialog.querySelectorAll("[data-field]").forEach(label => {
                label.hidden = label.dataset.field != "name" && !CLOUD_TYPES[select.value].needs.includes(label.dataset.field);
            });
            select.addEventListener("change", show);
            show();
        },
        // Direkt aus dem Formular lesen: userDialog macht aus dem Passwort „0123“ sonst die Zahl 123
        onSubmit:(id) => {input = Object.fromEntries(new FormData(document.getElementById(id).querySelector("form")))}
    });
    if(!result.submit) return null;

    try{
        const cloud = createCloud(input);
        await busy("Verbindung wird geprüft …", () => listCloud(cloud));
        cloud.id = await db_helper.saveCloud(cloud);
        return cloud;
    }catch(problem){
        return await askCloud(db_helper, input, problem.message);
    }
}

/**
 * Zeigt, was in der Cloud liegt, und legt die Auswahl als eigene lokale Dateien ab
 */
async function fetchFrom(db_helper, cloud){
    let files;
    try{
        files = await busy("Cloud wird durchsucht …", () => listCloud(cloud));
    }catch(problem){
        showBanner(`${escapeHtml(cloud.name)}: ${escapeHtml(problem.message)}`, "error", 6000);
        return false;
    }
    if(files.length == 0){
        showBanner("In diesem Ordner liegen keine Noten (.mxl, .musicxml, .xml, .mei).", "info", 5000);
        return false;
    }
    const sheets = await db_helper.getAllSheetMetadata();
    const states = files.map(file => fileState(file, cloud.id, sheets));
    const label = {new:"neu", changed:"neue Fassung", known:"schon da"};
    const result = await userDialog({
        title:escapeHtml(cloud.name),
        content:`
            <div class="cloud-files">
                <label class="cloud-entry"><input type="checkbox" class="all"><span>Alle auswählen</span></label>
                ${files.map((file, index) => `
                    <label class="cloud-entry">
                        <input type="checkbox" name="file[]" value="i${index}" ${states[index] == "known" ? "" : "checked"}>
                        <span>${escapeHtml(file.name)}<small>${escapeHtml([file.folders.join(" / "), label[states[index]]].filter(Boolean).join(" · "))}</small></span>
                    </label>`).join("")}
            </div>`,
        confirmText:"Holen",
        onInsert:(id) => {
            const dialog = document.getElementById(id);
            const all = dialog.querySelector(".all");
            const boxes = [...dialog.querySelectorAll(`[name="file[]"]`)];
            const show = () => {all.checked = boxes.every(box => box.checked)};
            all.addEventListener("change", () => boxes.forEach(box => {box.checked = all.checked}));
            boxes.forEach(box => box.addEventListener("change", show));
            show();
        }
    });
    if(!result.submit) return false;
    const chosen = [result.data.file ?? []].flat().map(value => Number(String(value).slice(1)));
    if(chosen.length == 0) return false;

    let done = 0;
    const failed = [];
    await busy(() => `Noten werden geholt … ${done} von ${chosen.length}`, async (update) => {
        for(const index of chosen){
            const file = files[index];
            try{
                const folderId = await localFolder(db_helper, [cloud.name, ...file.folders]);
                const source = {cloudId:cloud.id, path:file.path, etag:file.etag};
                const {failed:unreadable} = await importFiles(db_helper, [await downloadFile(cloud, file)], {folderId, source});
                failed.push(...unreadable);
            }catch(problem){
                console.error(file.path, problem);
                failed.push(file.name);
            }
            done++;
            update();
        }
    });
    const amount = chosen.length - failed.length;
    if(amount > 0) showBanner(amount == 1 ? "1 Stück geholt." : `${amount} Stücke geholt.`, "success", 4000);
    if(failed.length > 0) showBanner(`Nicht geholt: ${failed.map(escapeHtml).join(", ")}`, "error", 8000);
    return amount > 0;
}

/**
 * Bildet den Ordnerpfad aus der Cloud lokal nach
 * @param {string[]} names
 * @returns {Promise<number>} Id vom innersten Ordner
 */
async function localFolder(db_helper, names){
    let parentId = null;
    for(const name of names){
        const folder = (await db_helper.getFolders()).find(folder => folder.parentId === parentId && folder.name === name);
        parentId = folder?.id ?? await db_helper.saveFolder({name, parentId});
    }
    return parentId;
}

/**
 * Hinweis, solange etwas läuft
 * @param {string|(()=>string)} text
 * @param {(update:Function)=>Promise<*>} work
 */
async function busy(text, work){
    const hint = document.createElement("div");
    hint.className = "busy-hint";
    hint.setAttribute("role", "status");
    const update = () => {hint.textContent = typeof text == "function" ? text() : text};
    update();
    document.body.append(hint);
    try{
        return await work(update);
    }finally{
        hint.remove();
    }
}
