import {showBanner} from "../libs/wuefl-libs/banner/banner.js";
import {busy} from "./busy.js";
import {userDialog} from "./dialog.js";
import {t} from "./i18n.js";
import {infoButton} from "./info.js";
import {CLOUD_TYPES, DATA_FOLDER, TRASH_DAYS, checkCloud, cloudInput, cloudPath, createCloud, createFolder, downloadFile, fileState, isSynced, listCloud, wholeCloud} from "./cloud.js";
import {pickFiles, pickFolder} from "./cloud_browser.js";
import {importFiles} from "./import_files.js";
import {isNative} from "./native.js";
import {pairDevice} from "./pair.js";
import {escapeHtml} from "./utils.js";

/** Statt etwas einzutragen, sollen die Zugänge von einem anderen Gerät kommen */
const PAIR = Symbol("pair");

/** Knopf dafür, schließt den Dialog */
const pairButton = () => `<button type="button" class="button cloud-pair" data-pair><span class="msr">qr_code_2</span>${t("pair.from_other")}</button>`;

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
 * Clouds verwalten und Noten holen. Geschrieben wird nur in den Ordner, der synchronisiert wird (sync.js).
 * @param {import("./music_db.js").MusicDB} db_helper
 * @param {import("./sync_runner.js").SyncRunner} runner
 * @returns {Promise<boolean>} true, wenn Noten dazugekommen sind
 */
export async function openClouds(db_helper, runner){
    const clouds = await prepareClouds(db_helper);
    if(clouds.length == 0) return await useCloud(db_helper, runner, await askCloud(db_helper));

    let edit = null;
    let pair = false;
    const result = await userDialog({
        title:t("cloud.title"),
        content:`
            <div class="cloud-list">
                ${clouds.map((cloud, index) => `
                    <label class="cloud-entry">
                        <input type="radio" name="cloud" value="${cloud.id}" ${index == 0 ? "checked" : ""}>
                        <span class="msr">${isSynced(cloud) ? "sync" : "cloud"}</span>
                        <span>${escapeHtml(cloud.name)}<small>${isSynced(cloud) ? escapeHtml([cloudPath(cloud), runner.status.text].filter(Boolean).join(" · ")) : t("cloud.read_only")}</small></span>
                        <button type="button" class="button" data-shape="round" data-edit="${cloud.id}" aria-label="${escapeHtml(t("common.edit", {name:cloud.name}))}"><span class="msr">edit</span></button>
                        <button type="button" class="button" data-shape="round" data-remove="${cloud.id}" aria-label="${escapeHtml(t("common.remove", {name:cloud.name}))}"><span class="msr">delete</span></button>
                    </label>`).join("")}
                <label class="cloud-entry">
                    <input type="radio" name="cloud" value="new">
                    <span class="msr">add</span>
                    <span>${t("cloud.new")}</span>
                </label>
                <button type="button" class="cloud-entry" data-pair><span class="msr">qr_code_2</span><span>${t("pair.title")}<small>${t("pair.short")}</small></span></button>
            </div>`,
        confirmText:t("common.next"),
        onInsert:(id) => {
            const dialog = document.getElementById(id);
            dialog.addEventListener("click", async (e) => {
                if(e.target.closest("[data-pair]")){
                    pair = true;
                    dialog.querySelector(".dialog_close").click();
                    return;
                }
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
                runner.run();
            });
        }
    });
    if(pair) return await usePairing(db_helper, runner);
    if(edit){
        const changed = await askCloud(db_helper, cloudInput(edit), "", edit);
        if(changed) runner.run({full:true});
        return await openClouds(db_helper, runner);
    }
    if(!result.submit) return false;
    if(result.data.cloud === "new") return await useCloud(db_helper, runner, await askCloud(db_helper));
    let chosen = clouds.find(({id}) => id === Number(result.data.cloud));
    if(chosen && chosen.password === undefined){
        chosen = await askPassword(db_helper, chosen);
        if(chosen === PAIR) return await usePairing(db_helper, runner);
        if(chosen && isSynced(chosen)) return await useCloud(db_helper, runner, chosen);
    }
    return chosen ? await browseCloud(db_helper, chosen) : false;
}

/** Gerade verbunden: synchronisieren oder gleich nach Noten sehen */
async function useCloud(db_helper, runner, cloud){
    if(!cloud) return false;
    if(cloud === PAIR) return await usePairing(db_helper, runner);
    if(!isSynced(cloud)) return await browseCloud(db_helper, cloud);
    runner.run({full:true});
    showBanner(t("cloud.sync_started", {name:escapeHtml(cloud.name)}), "success", 4000);
    return false;
}

/**
 * Zugänge mit einem anderen Gerät austauschen (pair.js) und gleich abgleichen
 * @param {string|null} [invitation]
 */
export async function usePairing(db_helper, runner, invitation=null){
    const received = await pairDevice(db_helper, invitation);
    if(received.some(isSynced)) runner.run({full:true});
    return false;
}

/** Zugänge aus älteren Fassungen kennen die oberste Ebene noch nicht */
async function prepareClouds(db_helper){
    const clouds = await db_helper.getClouds();
    for(const [index, cloud] of clouds.entries()){
        if(cloud.root) continue;
        const {root} = createCloud(cloudInput(cloud));
        clouds[index] = {...cloud, root, mode:"read"};
        await db_helper.updateCloud(clouds[index], cloud.base, cloudPath(clouds[index]));
    }
    return clouds;
}

/** Noten aus einem Ordner holen, den man sich zusammenklickt */
async function browseCloud(db_helper, cloud){
    const sheets = await db_helper.getAllSheetMetadata();
    const label = {new:"", changed:t("cloud.state_changed"), known:t("cloud.state_known")};
    const picked = await pickFiles(cloud, file => label[fileState(file, cloud.id, sheets)]);
    if(!picked) return false;
    if(picked.files) return await fetchFiles(db_helper, cloud, picked.files);
    return await searchCloud(db_helper, cloud, picked.searchIn);
}

/**
 * Nach dem Einspielen von einem Backup fehlt das Passwort, es steht absichtlich nicht in der Datei
 */
async function askPassword(db_helper, cloud, error=""){
    let password = "";
    let pair = false;
    const result = await userDialog({
        title:escapeHtml(cloud.name),
        content:`
            <div class="cloud-form">
                ${error ? `<p class="cloud-error">${escapeHtml(error)}</p>` : ""}
                <p>${t("cloud.password_again")}</p>
                <label for="cloud_password"><span>${t("cloud.password")} ${infoButton("cloud_password")}</span> ${passwordInput(`id="cloud_password" name="password" autocomplete="off" autocapitalize="off" spellcheck="false"`)}</label>
                ${pairButton()}
            </div>`,
        confirmText:t("cloud.connect"),
        onInsert:(id) => {
            const dialog = document.getElementById(id);
            watchPasswords(dialog);
            dialog.querySelector("[data-pair]").addEventListener("click", () => {
                pair = true;
                dialog.querySelector(".dialog_close").click();
            });
        },
        // Direkt aus dem Formular lesen: userDialog macht aus dem Passwort „0123“ sonst die Zahl 123
        onSubmit:(id) => {password = String(new FormData(document.getElementById(id).querySelector("form")).get("password"))}
    });
    if(pair) return PAIR;
    if(!result.submit) return null;
    const complete = {...cloud, password, passwordChanged:Date.now()};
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
async function askCloud(db_helper, previous={type:"nextcloud", mode:"read"}, error="", edit=null){
    const keep = edit?.password ? `placeholder="${t("cloud.password_keep")}"` : "";
    let input = {};
    let pair = false;
    const field = (name, label, attributes="", info="") => {
        const all = `id="cloud_${name}" name="${name}" value="${escapeHtml(previous[name])}" autocomplete="off" autocapitalize="off" spellcheck="false" ${attributes}`;
        return `<label data-field="${name}" for="cloud_${name}"><span>${label} ${info && infoButton(info)}</span> ${/password/i.test(name) ? passwordInput(all) : `<input ${all}>`}</label>`;
    };
    const result = await userDialog({
        title:edit ? t("cloud.edit_title") : t("cloud.connect_title"),
        content:`
            <div class="cloud-form">
                ${error ? `<p class="cloud-error">${escapeHtml(error)}</p>` : ""}
                ${edit ? "" : pairButton()}
                <label for="cloud_type"><span>${t("cloud.provider")} ${infoButton("cloud_type")}</span> <div class="select"><select id="cloud_type" name="type">${Object.entries(CLOUD_TYPES).map(([type, {label}]) => `<option value="${type}" ${type == previous.type ? "selected" : ""}>${label}</option>`).join("")}</select></div></label>
                ${field("server", t("cloud.address"), `type="text" inputmode="url" placeholder="${t("cloud.address_example")}"`, "cloud_server")}
                ${field("link", t("cloud.link"), `type="text" inputmode="url" placeholder="https://${t("cloud.address_example")}/s/…"`)}
                ${field("user", t("cloud.user"), `type="text"`)}
                ${field("password", t("cloud.password"), keep, "cloud_password")}
                ${field("sharePassword", t("cloud.share_password"), keep)}
                <fieldset class="cloud-mode">
                    <legend>${t("cloud.mode")}</legend>
                    ${["sync", "read"].map(mode => `
                        <label><input type="radio" name="mode" value="${mode}" ${mode == (previous.mode ?? "read") ? "checked" : ""}><span class="msr">${mode == "sync" ? "sync" : "lock"}</span><span>${mode == "sync" ? t("cloud.mode_sync") : t("cloud.mode_read")}<small>${mode == "sync" ? t("cloud.mode_sync_text", {n:TRASH_DAYS}) : t("cloud.mode_read_text")}</small></span></label>`).join("")}
                </fieldset>
                <div class="cloud-folder-field" data-field="path">
                    <label for="cloud_path"><span>${t("cloud.path")} ${infoButton("cloud_path")}</span></label>
                    <input id="cloud_path" name="path" type="text" value="${escapeHtml(previous.path)}" placeholder="${t("cloud.path_example")}" autocomplete="off" autocapitalize="off" spellcheck="false">
                    <button type="button" class="button" data-shape="square" data-pick aria-label="${t("cloud.choose_folder")}" title="${t("cloud.choose_folder")}"><span class="msr">folder_open</span></button>
                </div>
                ${field("name", t("cloud.display_name"), `type="text" maxlength="60"`)}
                <p>${t("cloud.privacy")}${isNative ? "" : ` ${t("cloud.privacy_web")}`}</p>
                <p class="cloud-error" data-problem hidden></p>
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
            dialog.querySelector("[data-pair]")?.addEventListener("click", () => {
                pair = true;
                dialog.querySelector(".dialog_close").click();
            });
            dialog.querySelector("[data-pick]").addEventListener("click", async () => {
                const problem = dialog.querySelector("[data-problem]");
                problem.hidden = true;
                const input = Object.fromEntries(new FormData(dialog.querySelector("form")));
                try{
                    const cloud = keepPassword(createCloud({...input, path:""}), edit);
                    const path = await pickFolder(cloud, {sync:input.mode == "sync"});
                    if(path !== null) dialog.querySelector("#cloud_path").value = path;
                }catch(error){
                    problem.textContent = error.message;
                    problem.hidden = false;
                }
            });
        },
        // Direkt aus dem Formular lesen: userDialog macht aus dem Passwort „0123“ sonst die Zahl 123
        onSubmit:(id) => {input = Object.fromEntries(new FormData(document.getElementById(id).querySelector("form")))}
    });
    if(pair) return PAIR;
    if(!result.submit) return null;

    try{
        let cloud = keepPassword(createCloud(input), edit);
        if(isSynced(cloud) && cloudPath(cloud) == "" && cloud.type != "share"){
            // Nie die ganze Cloud: erst den Ordner aussuchen lassen
            await busy(t("cloud.checking"), () => checkCloud(cloud));
            const path = await pickFolder(cloud, {sync:true});
            if(path === null) return await askCloud(db_helper, input, "", edit);
            input.path = path;
            cloud = keepPassword(createCloud(input), edit);
        }
        await busy(t("cloud.checking"), async () => {
            await checkCloud(cloud);
            // Gleich merken, wenn man dort nicht schreiben darf
            if(isSynced(cloud)) await createFolder(cloud, DATA_FOLDER);
        });
        // Nur eine Cloud kann die eigene Sammlung sein
        if(isSynced(cloud)) for(const other of await db_helper.getClouds()){
            if(isSynced(other) && other.id !== edit?.id) await db_helper.updateCloud({...other, mode:"read"}, other.base);
        }
        if(edit){
            if(edit.uid) cloud.uid = edit.uid;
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

/** Leer gelassen heißt beim Bearbeiten: Passwort behalten */
function keepPassword(cloud, edit){
    // passwordChanged: Beim Koppeln zählt das neuere Passwort
    if(edit && !cloud.password && cloud.type == edit.type) return {...cloud, password:edit.password, passwordChanged:edit.passwordChanged};
    return {...cloud, passwordChanged:Date.now()};
}

/**
 * Sucht in einem Ordner und allen darunter und zeigt, was dort liegt
 * @param {string} folder von ganz oben in der Cloud
 */
async function searchCloud(db_helper, cloud, folder){
    const place = {...wholeCloud(cloud)};
    if(folder) place.base += `${folder.split("/").map(encodeURIComponent).join("/")}/`;
    let files, skipped, limited;
    let found = {folders:0, files:0};
    let started = false;
    const cancel = new AbortController();
    try{
        ({files, skipped, limited} = await busy(() => started ? (folder ? t("cloud.searching_folder", {...found, folder}) : t("cloud.searching_count", found)) : t("cloud.searching"), (update) => listCloud(place, {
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
    // Von ganz oben, so wie beim Durchklicken
    files = files.map(file => ({...file, path:[folder, file.path].filter(Boolean).join("/"), folders:[...folder.split("/").filter(Boolean), ...file.folders]}));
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
    return await fetchFiles(db_helper, cloud, chosen.map(index => files[index]));
}

/**
 * Legt Noten aus der Cloud als eigene Stücke ab
 * @param {import("./cloud.js").CloudFile[]} files Pfade von ganz oben in der Cloud
 */
async function fetchFiles(db_helper, cloud, chosen){
    if(chosen.length == 0) return false;
    const whole = wholeCloud(cloud);
    const base = cloudPath(cloud).split("/").filter(Boolean);
    /** Ordner wie in der Cloud ab dem gewählten Ordner. Liegt die Datei woanders, reicht ihr eigener */
    const target = ({folders}) => {
        const isBelow = base.every((name, index) => folders[index] === name);
        return isSynced(cloud) ? folders.slice(-1) : [cloud.name, ...(isBelow ? folders.slice(base.length) : folders.slice(-1))];
    };
    let done = 0;
    const failed = [];
    await busy(() => t("cloud.fetching", {x:done, total:chosen.length}), async (update) => {
        for(const file of chosen){
            try{
                const folderId = await localFolder(db_helper, target(file));
                const source = {cloudId:cloud.id, path:file.path, etag:file.etag};
                const {failed:unreadable} = await importFiles(db_helper, [await downloadFile(whole, file)], {folderId, source});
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
