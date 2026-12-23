import {showBanner} from "../libs/wuefl-libs/banner/banner.js";
import {busy} from "./busy.js";
import {userDialog} from "./dialog.js";
import {t} from "./i18n.js";
import {infoButton} from "./info.js";
import {CLOUD_TYPES, checkCloud, cloudInput, createCloud, downloadFile, fileState, listCloud} from "./cloud.js";
import {importFiles} from "./import_files.js";
import {isNative} from "./native.js";
import {escapeHtml} from "./utils.js";

/** Eingabefeld für ein Passwort, das sich mit dem Auge anzeigen lässt */
const passwordInput = (attributes) => `<span class="password"><input type="password" ${attributes}><button type="button" aria-pressed="false" aria-label="${t("cloud.show_password")}" title="${t("cloud.show_password")}"><span class="msr">visibility</span></button></span>`;

/** Schaltet die Augen in einem Dialog scharf */
function watchPasswords(dialog){
    for(const button of dialog.querySelectorAll(".password button")){
        button.addEventListener("click", () => {
            const input = button.parentElement.querySelector("input");
            const visible = input.type == "password";
            input.type = visible ? "text" : "password";
            button.setAttribute("aria-pressed", visible);
            button.querySelector(".msr").textContent = visible ? "visibility_off" : "visibility";
        });
    }
}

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
    let edit = null;
    const result = await userDialog({
        title:t("cloud.title"),
        content:`
            <div class="cloud-list">
                ${clouds.map(({id, name, type}, index) => `
                    <label class="cloud-entry">
                        <input type="radio" name="cloud" value="${id}" ${index == 0 ? "checked" : ""}>
                        <span class="msr">cloud</span>
                        <span>${escapeHtml(name)}<small>${CLOUD_TYPES[type]?.label ?? ""}</small></span>
                        <button type="button" class="button" data-shape="round" data-edit="${id}" aria-label="${escapeHtml(t("common.edit", {name}))}"><span class="msr">edit</span></button>
                        <button type="button" class="button" data-shape="round" data-remove="${id}" aria-label="${escapeHtml(t("common.remove", {name}))}"><span class="msr">delete</span></button>
                    </label>`).join("")}
                <label class="cloud-entry">
                    <input type="radio" name="cloud" value="new">
                    <span class="msr">add</span>
                    <span>${t("cloud.new")}</span>
                </label>
            </div>`,
        confirmText:t("common.next"),
        onInsert:(id) => {
            const dialog = document.getElementById(id);
            dialog.addEventListener("click", async (e) => {
                const pencil = e.target.closest("[data-edit]");
                if(pencil){
                    e.preventDefault();
                    edit = clouds.find(({id}) => id === Number(pencil.dataset.edit));
                    dialog.querySelector(".dialog_close").click();
                    return;
                }
                const button = e.target.closest("[data-remove]");
                if(!button) return;
                e.preventDefault();
                await db_helper.deleteCloud(Number(button.dataset.remove));
                button.closest(".cloud-entry").remove();
            });
        }
    });
    if(edit){
        await askCloud(db_helper, cloudInput(edit), "", edit);
        return await openClouds(db_helper);
    }
    if(!result.submit) return false;
    if(result.data.cloud === "new") chosen = await askCloud(db_helper);
    else chosen = (await db_helper.getClouds()).find(({id}) => id === Number(result.data.cloud));
    if(chosen && chosen.password === undefined) chosen = await askPassword(db_helper, chosen);
    return chosen ? await fetchFrom(db_helper, chosen) : false;
}

/**
 * Nach dem Einspielen von einem Backup fehlt das Passwort, es steht absichtlich nicht in der Datei
 */
async function askPassword(db_helper, cloud, error=""){
    let password = "";
    const result = await userDialog({
        title:escapeHtml(cloud.name),
        content:`
            <div class="cloud-form">
                ${error ? `<p class="cloud-error">${escapeHtml(error)}</p>` : ""}
                <p>${t("cloud.password_again")}</p>
                <label for="cloud_password"><span>${t("cloud.password")} ${infoButton("cloud_password")}</span> ${passwordInput(`id="cloud_password" name="password" autocomplete="off" autocapitalize="off" spellcheck="false"`)}</label>
            </div>`,
        confirmText:t("cloud.connect"),
        onInsert:(id) => watchPasswords(document.getElementById(id)),
        // Direkt aus dem Formular lesen: userDialog macht aus dem Passwort „0123“ sonst die Zahl 123
        onSubmit:(id) => {password = String(new FormData(document.getElementById(id).querySelector("form")).get("password"))}
    });
    if(!result.submit) return null;
    const complete = {...cloud, password};
    try{
        await busy(t("cloud.checking"), () => checkCloud(complete));
        await db_helper.saveCloud(complete);
        return complete;
    }catch(problem){
        return await askPassword(db_helper, cloud, problem.message);
    }
}

/**
 * Fragt nach einem Zugang und prüft ihn gleich
 * @param {object} previous was schon im Formular steht
 * @param {import("./cloud.js").Cloud} [edit] dieser Zugang wird geändert statt ein neuer angelegt
 */
async function askCloud(db_helper, previous={type:"nextcloud"}, error="", edit=null){
    const keep = edit?.password ? `placeholder="${t("cloud.password_keep")}"` : "";
    let input = {};
    const field = (name, label, attributes="", info="") => {
        const all = `id="cloud_${name}" name="${name}" value="${escapeHtml(previous[name])}" autocomplete="off" autocapitalize="off" spellcheck="false" ${attributes}`;
        return `<label data-field="${name}" for="cloud_${name}"><span>${label} ${info && infoButton(info)}</span> ${/password/i.test(name) ? passwordInput(all) : `<input ${all}>`}</label>`;
    };
    const result = await userDialog({
        title:edit ? t("cloud.edit_title") : t("cloud.connect_title"),
        content:`
            <div class="cloud-form">
                ${error ? `<p class="cloud-error">${escapeHtml(error)}</p>` : ""}
                <label for="cloud_type"><span>${t("cloud.provider")} ${infoButton("cloud_type")}</span> <div class="select"><select id="cloud_type" name="type">${Object.entries(CLOUD_TYPES).map(([type, {label}]) => `<option value="${type}" ${type == previous.type ? "selected" : ""}>${label}</option>`).join("")}</select></div></label>
                ${field("server", t("cloud.address"), `type="text" inputmode="url" placeholder="${t("cloud.address_example")}"`, "cloud_server")}
                ${field("link", t("cloud.link"), `type="text" inputmode="url" placeholder="https://${t("cloud.address_example")}/s/…"`)}
                ${field("user", t("cloud.user"), `type="text"`)}
                ${field("password", t("cloud.password"), keep, "cloud_password")}
                ${field("sharePassword", t("cloud.share_password"), keep)}
                ${field("path", t("cloud.path"), `type="text" placeholder="${t("cloud.path_example")}"`, "cloud_path")}
                ${field("name", t("cloud.display_name"), `type="text" maxlength="60"`)}
                <p>${t("cloud.privacy")}${isNative ? "" : ` ${t("cloud.privacy_web")}`}</p>
            </div>`,
        confirmText:t(edit ? "common.save" : "cloud.connect"),
        onInsert:(id) => {
            const dialog = document.getElementById(id);
            const select = dialog.querySelector("select");
            const show = () => dialog.querySelectorAll("[data-field]").forEach(label => {
                label.hidden = label.dataset.field != "name" && !CLOUD_TYPES[select.value].needs.includes(label.dataset.field);
            });
            select.addEventListener("change", show);
            show();
            watchPasswords(dialog);
        },
        // Direkt aus dem Formular lesen: userDialog macht aus dem Passwort „0123“ sonst die Zahl 123
        onSubmit:(id) => {input = Object.fromEntries(new FormData(document.getElementById(id).querySelector("form")))}
    });
    if(!result.submit) return null;

    try{
        const cloud = createCloud(input);
        // Leer gelassen heißt: Passwort behalten
        if(edit && !cloud.password && cloud.type == edit.type) cloud.password = edit.password;
        await busy(t("cloud.checking"), () => checkCloud(cloud));
        if(edit){
            cloud.id = edit.id;
            await db_helper.updateCloud(cloud, edit.base);
        }else{
            cloud.id = await db_helper.saveCloud(cloud);
        }
        return cloud;
    }catch(problem){
        return await askCloud(db_helper, input, problem.message, edit);
    }
}

/**
 * Zeigt, was in der Cloud liegt, und legt die Auswahl als eigene lokale Dateien ab
 */
async function fetchFrom(db_helper, cloud){
    let files, skipped, limited;
    let found = {folders:0, files:0};
    let started = false;
    const {path:folder} = cloudInput(cloud);
    const cancel = new AbortController();
    try{
        ({files, skipped, limited} = await busy(() => started ? (folder ? t("cloud.searching_folder", {...found, folder}) : t("cloud.searching_count", found)) : t("cloud.searching"), (update) => listCloud(cloud, {
            signal:cancel.signal,
            onProgress:(folders, files) => {
                // Der gewählte Ordner selbst zählt nicht als Unterordner
                found = {folders:folders - 1, files};
                started = true;
                update();
            }
        }), cancel));
    }catch(problem){
        if(cancel.signal.aborted) return false;
        showBanner(`${escapeHtml(cloud.name)}: ${escapeHtml(problem.message)}`, "error", 6000);
        return false;
    }
    if(skipped.length > 0) showBanner(escapeHtml(t("cloud.skipped", {folders:skipped.join(", ")})), "info", 8000);
    if(limited) showBanner(t("cloud.limited"), "info", 8000);
    if(files.length == 0){
        showBanner(t("cloud.no_sheets"), "info", 5000);
        return false;
    }
    const sheets = await db_helper.getAllSheetMetadata();
    const states = files.map(file => fileState(file, cloud.id, sheets));
    const label = {new:t("cloud.state_new"), changed:t("cloud.state_changed"), known:t("cloud.state_known")};
    const result = await userDialog({
        title:escapeHtml(cloud.name),
        content:`
            <div class="cloud-files">
                <label class="cloud-entry"><input type="checkbox" class="all"><span>${t("cloud.select_all")}</span></label>
                ${files.map((file, index) => `
                    <label class="cloud-entry">
                        <input type="checkbox" name="file[]" value="i${index}" ${states[index] == "known" ? "" : "checked"}>
                        <span>${escapeHtml(file.name)}<small>${escapeHtml([file.folders.join(" / "), label[states[index]]].filter(Boolean).join(" · "))}</small></span>
                    </label>`).join("")}
            </div>`,
        confirmText:t("cloud.fetch"),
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
    await busy(() => t("cloud.fetching", {x:done, total:chosen.length}), async (update) => {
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
    if(amount > 0) showBanner(t("cloud.fetched", {n:amount}), "success", 4000);
    if(failed.length > 0) showBanner(t("cloud.not_fetched", {names:failed.map(escapeHtml).join(", ")}), "error", 8000);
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
