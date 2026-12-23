import {busy} from "../busy.js";
import {userDialog} from "../dialog.js";
import {t} from "../i18n.js";
import {infoButton} from "../info.js";
import {NAME_KEY} from "../profile.js";
import {escapeHtml} from "../utils.js";
import {hasWebRTC} from "./peer.js";
import {scanQr} from "./qr.js";
import {ServerTransport} from "./server_transport.js";

/**
 * Eröffnen und beitreten auf der Hauptseite. Erst wenn das geklappt hat, geht es zur Notenansicht (js/jam/jam.js).
 * Den Zugang bekommt sie über den sessionStorage.
 */
const START = "musictrack-jam-start";

/**
 * access = Zugang zum Raum auf dem Server, offer = Einladung ohne Internet, keins von beiden = ohne Internet eröffnen
 * @typedef {{title?:string, access?:object, offer?:string}} JamStart
 */

/** Name der Session beim Eröffnen */
let title = "";

/**
 * Fragt nach Beitreten oder Eröffnen. Abbrechen lässt alles, wie es ist.
 * @param {string} [invitation] Raumcode oder Einladung aus einem Link
 */
export async function openJam(invitation=""){
    const start = await ask(invitation);
    if(!start) return;
    sessionStorage.setItem(START, JSON.stringify(start));
    location.href = "app.html?probe";
}

/** @returns {JamStart|null} gilt nur einmal, nach einem Neuladen ist der Zugang verbraucht */
export function takeStart(){
    const start = sessionStorage.getItem(START);
    sessionStorage.removeItem(START);
    return start && JSON.parse(start);
}

/**
 * @param {string} code
 * @param {string} [error]
 * @param {"join"|"create"} [mode]
 */
async function ask(code, error="", mode="join"){
    let scan = false;
    const result = await userDialog({
        title:t("jam.title"),
        content:`
            <div class="jam-start">
                <div class="jam-way">
                    <div class="jam-switch" role="radiogroup" aria-label="${t("jam.switch")}">
                        <label><input type="radio" name="mode" value="join" ${mode == "join" ? "checked" : ""}>${t("jam.join")}</label>
                        <label><input type="radio" name="mode" value="create" ${mode == "create" ? "checked" : ""}>${t("jam.create")}</label>
                    </div>
                    ${infoButton("jam")}
                </div>
                ${error ? `<p class="jam-error">${escapeHtml(error)}</p>` : ""}
                <div class="jam-code" data-mode="join">
                    <label>${t("jam.code")} <input type="text" name="code" value="${escapeHtml(code.startsWith("o_") ? "" : code)}" maxlength="7" autocapitalize="characters" autocomplete="off" spellcheck="false"></label>
                    <button type="button" class="button jam-scan" data-shape="square" aria-label="${t("jam.scan")}" title="${t("jam.scan")}"><span class="msr">photo_camera</span></button>
                </div>
                <label data-mode="create">${t("jam.session_name")} <input type="text" name="title" maxlength="60" value="${escapeHtml(title)}" placeholder="${t("jam.default_name")}" autocomplete="off"></label>
                <label>${t("jam.your_name")} <input type="text" name="name" maxlength="40" value="${escapeHtml(localStorage.getItem(NAME_KEY))}" placeholder="${t("jam.name_example")}"></label>
            </div>`,
        confirmText:t("jam.join"),
        onInsert:(id) => {
            const dialog = document.getElementById(id);
            const show = () => {
                mode = dialog.querySelector(`[name="mode"]:checked`).value;
                dialog.querySelectorAll("[data-mode]").forEach(elm => {elm.hidden = elm.dataset.mode != mode});
                dialog.querySelector(".dialog_submit").textContent = mode == "join" ? t("jam.join") : t("jam.create");
            };
            dialog.querySelector(".jam-switch").addEventListener("change", show);
            dialog.querySelector(".jam-scan").addEventListener("click", () => {
                scan = true;
                dialog.querySelector(".dialog_submit").click();
            });
            show();
        },
        onSubmit:(id) => {
            // Direkt aus dem Feld: userDialog macht aus dem Code „234567“ sonst eine Zahl
            const form = new FormData(document.getElementById(id).querySelector("form"));
            const text = (name) => String(form.get(name) ?? "").trim();
            if(text("code") || !code.startsWith("o_")) code = text("code");
            title = text("title");
            localStorage.setItem(NAME_KEY, text("name"));
        }
    });
    if(!result.submit) return null;
    try{
        if(mode == "create"){
            title ||= t("jam.default_name");
            try{
                return {title, access:await busy(t("cloud.checking"), () => ServerTransport.request({action:"create"}))};
            }catch(problem){
                // Ohne Server gibt es keinen kurzen Code, dann werden die Geräte einzeln per QR-Code gekoppelt
                if(!hasWebRTC()) throw problem;
                console.info("Session ohne Internet:", problem);
                return {title};
            }
        }
        if(scan){
            code = await askScan(t("jam.scan"), (text) => readInvitation(text)) ?? "";
            if(!code) return await ask("");
        }
        if(!code) throw new Error(t("jam.code_missing"));
        const invitation = readInvitation(code);
        if(!invitation) throw new Error(t("jam.code_wrong"));
        if(!invitation.startsWith("o_")) return {access:await busy(t("cloud.checking"), () => ServerTransport.request({action:"join", code:invitation}))};
        if(!hasWebRTC()) throw new Error(t("jam.no_webrtc"));
        return {offer:invitation};
    }catch(problem){
        // Eine benutzte Einladung ohne Internet gilt nicht noch einmal
        return await ask(code.startsWith("o_") ? "" : code, String(problem.message ?? problem), mode);
    }
}

/**
 * Einladungen erkennen: Link mit Raumcode, Link mit Verbindungsdaten oder der Code allein
 * @param {string} text
 * @returns {string|null}
 */
function readInvitation(text){
    const direct = text.match(/(?:^|#)(o_[^#\s]+)$/)?.[1];
    if(direct) return direct;
    const code = (text.match(/[?&]probe=([A-Za-z0-9]{6})(?:[&#]|$)/)?.[1] ?? text).toUpperCase().replace(/[^A-Z0-9]/g, "");
    return /^[A-Z2-9]{6}$/.test(code) ? code : null;
}

/**
 * Kamera öffnen, bis ein passender Code im Bild ist
 * @param {string} title
 * @param {(text:string)=>string|null} pick Holt das Gesuchte aus dem Code, null = passt nicht
 * @returns {Promise<string|null>} null = abgebrochen
 */
export async function askScan(title, pick){
    let found = null;
    let stop = () => {};
    let done = false;
    await userDialog({
        title,
        content:`<div class="jam-invite"><video class="jam-camera" muted playsinline></video><p class="jam-scan-hint" role="status">${t("jam.scan_hint")}</p></div>`,
        confirmText:t("common.cancel"),
        onlyConfirm:true,
        onInsert:async (id) => {
            const dialog = document.getElementById(id);
            const hint = dialog.querySelector(".jam-scan-hint");
            try{
                stop = await scanQr(dialog.querySelector("video"), (text) => {
                    found = pick(text);
                    if(found) dialog.querySelector(".dialog_submit").click();
                    else hint.textContent = t("jam.scan_wrong");
                    return Boolean(found);
                });
                // Schon abgebrochen, während die Kamera noch startete
                if(done) stop();
            }catch(problem){
                hint.textContent = problem.message;
            }
        }
    });
    done = true;
    stop();
    return found;
}
