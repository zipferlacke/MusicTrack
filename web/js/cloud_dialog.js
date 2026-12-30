import {showBanner} from "../libs/wuefl-libs/banner/banner.js";
import {busy} from "./busy.js";
import {closeDialog, userDialog} from "./dialog.js";
import {t} from "./i18n.js";
import {infoButton} from "./info.js";
import {CLOUD_TYPES, DATA_FOLDER, TRASH_DAYS, checkCloud, cloudInput, cloudPath, createCloud, createFolder, isSynced} from "./cloud.js";
import {readShareLink} from "./cloud_share.js";
import {browseCloud, countNew, pickFolder} from "./cloud_browser.js";
import {openMenu} from "./menu.js";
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

    /** Was nach dem Schließen passiert */
    let next = () => false;
    await userDialog({
        title:t("cloud.list_title"),
        footer:false,
        content:`
            <div class="cloud-list">
                ${clouds.map(cloud => `
                    <div class="cloud-row">
                        <button type="button" data-cloud="${cloud.id}"><span class="msr">${isSynced(cloud) ? "sync" : "cloud"}</span><span>${escapeHtml(cloud.name)}<small>${isSynced(cloud) ? escapeHtml([cloudPath(cloud), runner.status.text].filter(Boolean).join(" · ")) : t("cloud.read_only")}</small></span></button>
                        <span class="cloud-badge" hidden></span>
                        <button type="button" data-menu="${cloud.id}" aria-label="${escapeHtml(t("home.actions", {name:cloud.name}))}"><span class="msr">more_vert</span></button>
                    </div>`).join("")}
            </div>
            <div class="cloud-actions">
                <button type="button" class="button" data-new><span class="msr">add</span>${t("cloud.connect_title")}</button>
                <button type="button" class="button" data-pair><span class="msr">qr_code_2</span>${t("pair.title")}</button>
            </div>`,
        onInsert:(id) => {
            const dialog = document.getElementById(id);
            const then = (action) => {
                next = action;
                closeDialog(dialog);
            };
            const find = (cloudId) => clouds.find(({id}) => id === Number(cloudId));
            dialog.addEventListener("click", (e) => {
                const button = e.target.closest("button");
                if(!button) return;
                if(button.hasAttribute("data-pair")) then(() => usePairing(db_helper, runner));
                if(button.hasAttribute("data-new")) then(async () => {
                    const cloud = await askCloud(db_helper);
                    return cloud ? await useCloud(db_helper, runner, cloud) : await openClouds(db_helper, runner);
                });
                if(button.dataset.cloud) then(() => openCloud(db_helper, runner, find(button.dataset.cloud)));
                if(button.dataset.menu){
                    const cloud = find(button.dataset.menu);
                    openMenu(button, [
                        {icon:"edit", label:t("cloud.edit"), action:() => then(async () => {
                            if(await askCloud(db_helper, cloudInput(cloud), "", cloud)) runner.run({full:true});
                            return await openClouds(db_helper, runner);
                        })},
                        {icon:"delete", label:t("cloud.remove"), danger:true, action:() => then(async () => {
                            const {submit} = await userDialog({title:t("cloud.remove_title"), content:`<p>${t("cloud.remove_text", {name:escapeHtml(cloud.name)})}</p>`, confirmText:t("cloud.remove")});
                            if(submit){
                                await db_helper.deleteCloud(cloud.id);
                                runner.run();
                            }
                            return (await db_helper.getClouds()).length > 0 ? await openClouds(db_helper, runner) : false;
                        })}
                    ]);
                }
            });
            // Wie viel Neues es gibt, kommt nach, sobald die Ordner gelesen sind
            clouds.forEach((cloud, index) => {
                if(isSynced(cloud) || cloud.password === undefined) return;
                countNew(db_helper, cloud).then(amount => {
                    const badge = dialog.querySelectorAll(".cloud-badge")[index];
                    badge.textContent = t("cloud.online_count", {n:amount});
                    badge.hidden = amount == 0;
                });
            });
        }
    });
    return await next();
}

/** Durchsehen, vorher ggf. nach dem Passwort fragen */
async function openCloud(db_helper, runner, cloud){
    if(cloud.password === undefined){
        cloud = await askPassword(db_helper, cloud);
        if(!cloud || cloud === PAIR || isSynced(cloud)) return await useCloud(db_helper, runner, cloud);
    }
    return await browseCloud(db_helper, cloud);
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
                ${field("link", t("cloud.link"), `type="text" inputmode="url" placeholder="https://…"`)}
                <p class="cloud-found" hidden></p>
                ${field("user", t("cloud.user"), `type="text"`)}
                ${field("password", t("cloud.password"), keep, "cloud_password")}
                ${field("sharePassword", t("cloud.share_password"), keep)}
                <fieldset class="cloud-mode">
                    <legend>${t("cloud.mode")}</legend>
                    ${["sync", "read"].map(mode => `
                        <label data-mode="${mode}"><input type="radio" name="mode" value="${mode}" ${mode == (previous.mode ?? "read") ? "checked" : ""}><span class="msr">${mode == "sync" ? "sync" : "lock"}</span><span>${mode == "sync" ? t("cloud.mode_sync") : t("cloud.mode_read")}<small>${mode == "sync" ? t("cloud.mode_sync_text", {n:TRASH_DAYS}) : t("cloud.mode_read_text")}</small></span></label>`).join("")}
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
        // Nach einem Fehler steht noch da, was man eingetippt hat
        filled:Boolean(error),
        onInsert:(id) => {
            const dialog = document.getElementById(id);
            const select = dialog.querySelector("select");
            const show = () => dialog.querySelectorAll("[data-field]").forEach(label => {
                label.hidden = label.dataset.field != "name" && !CLOUD_TYPES[select.value].needs.includes(label.dataset.field);
            });
            // Beim Freigabe-Link hängt es vom Dienst ab, ob es ein Passwort gibt und ob man schreiben kann
            const link = dialog.querySelector("#cloud_link");
            const showProvider = () => {
                let other = null;
                if(select.value == "share") try{
                    other = readShareLink(new URL(/^https?:/i.test(link.value.trim()) ? link.value.trim() : `https://${link.value.trim()}`));
                }catch{
                    // Noch nicht fertig eingetippt. Was am Link nicht stimmt, sagt createCloud
                }
                const found = dialog.querySelector(".cloud-found");
                found.hidden = !other;
                if(other) found.textContent = `${t("cloud.share_found", {name:other.label})}${isNative ? ` ${t("cloud.share_server")}` : ""}`;
                // Bleibt nur eins übrig, steht es allein da
                dialog.querySelector(`[data-mode="sync"]`).hidden = Boolean(other);
                if(other) dialog.querySelector(`[data-mode="read"] input`).checked = true;
                dialog.querySelector(`[data-field="sharePassword"]`).hidden = select.value != "share" || other?.hasPassword === false;
            };
            select.addEventListener("change", show);
            select.addEventListener("change", showProvider);
            link.addEventListener("input", showProvider);
            show();
            showProvider();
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
            // Welche Ordner immer auf dem Gerät sind, bleibt, solange es dieselbe Cloud ist
            if(edit.offline && !isSynced(cloud) && cloud.root === edit.root) Object.assign(cloud, {offline:edit.offline, offlineGot:edit.offlineGot});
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
