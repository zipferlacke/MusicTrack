import {showBanner} from "../libs/wuefl-libs/banner/banner.js";
import {CLOUD_TYPES, cloudInput} from "./cloud.js";
import {userDialog} from "./dialog.js";
import {t} from "./i18n.js";
import {showQr} from "./jam/qr.js";
import {fromBase64, toBase64} from "./native.js";
import {shareFile} from "./share.js";
import {escapeHtml} from "./utils.js";

/**
 * Eine einzelne Cloud mit anderen teilen, als QR-Code oder Link. Alles steht im Code selbst, er läuft nicht ab.
 *
 * Bei Clouds mit Anmeldung stehen nur Adresse und Ordner darin, nie Nutzername oder Passwort. Alle eigenen Zugänge auf ein
 * anderes Gerät bringen macht pair.js.
 */
const PARAMETER = "cloud";
const FIELDS = {type:20, name:60, path:500, address:1000, sharePassword:200};

/** @param {import("./cloud.js").Cloud} cloud */
function inviteLink(cloud, withPassword){
    const {type, name, path, link, server} = cloudInput(cloud);
    const data = {type, name, path, address:link ?? server, ...(withPassword ? {sharePassword:cloud.password} : {})};
    const text = toBase64(new TextEncoder().encode(JSON.stringify(data))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
    return `${new URL(`index.html?${PARAMETER}=1`, location.href).href}#${text}`;
}

/**
 * @param {string} text Inhalt vom QR-Code oder Adresse der Seite
 * @returns {object|null} zum Vorausfüllen vom Dialog „Cloud verbinden“
 */
export function readCloudInvite(text){
    const data = text.match(new RegExp(`[?&]${PARAMETER}=1#([\\w-]{20,4000})$`))?.[1];
    if(!data) return null;
    try{
        const input = JSON.parse(new TextDecoder().decode(fromBase64(data.replaceAll("-", "+").replaceAll("_", "/"))));
        const entries = Object.entries(FIELDS).map(([field, length]) => [field, typeof input[field] == "string" ? input[field].slice(0, length) : ""]);
        const invite = {...Object.fromEntries(entries), mode:"read"};
        return Object.hasOwn(CLOUD_TYPES, invite.type) && invite.address.startsWith("https://") ? invite : null;
    }catch{
        return null;
    }
}

/** Wer den Code mit der Kamera-App scannt oder den Link öffnet, landet damit auf der Hauptseite */
export function takeCloudInvite(){
    const invite = readCloudInvite(location.href);
    // Ein Passwort soll nicht im Verlauf stehen bleiben
    if(new URLSearchParams(location.search).has(PARAMETER)) history.replaceState({}, document.title, "index.html");
    return invite;
}

/** @param {import("./cloud.js").Cloud} cloud */
export async function inviteToCloud(cloud){
    const isShare = cloud.type == "share";
    await userDialog({
        title:escapeHtml(t("cloud.invite_title", {name:cloud.name})),
        footer:false,
        content:`
            <div class="pair">
                <div class="pair-qr"></div>
                <p>${t("cloud.invite_text")}</p>
                ${isShare ? "" : `<p>${t("cloud.invite_login")}</p>`}
                ${isShare && cloud.password ? `<label class="cloud-whole"><span class="msr">key</span><span>${t("cloud.invite_password")}<small>${t("cloud.invite_password_text")}</small></span><input type="checkbox" data-shape="toggle"></label>` : ""}
                <div class="cloud-actions">
                    <button type="button" class="button" data-image><span class="msr">download</span>${t("cloud.invite_image")}</button>
                    <button type="button" class="button" data-link><span class="msr">share</span>${t("cloud.invite_link")}</button>
                </div>
            </div>`,
        onInsert:async (id) => {
            const dialog = document.getElementById(id);
            const code = dialog.querySelector(".pair-qr");
            const toggle = dialog.querySelector("input");
            const link = () => inviteLink(cloud, Boolean(toggle?.checked));
            toggle?.addEventListener("change", () => showQr(code, link(), {logo:true}));
            dialog.querySelector("[data-image]").addEventListener("click", () => {
                const picture = code.querySelector("canvas");
                // Mit weißem Rand, sonst finden ihn manche Kameras nicht
                const canvas = document.createElement("canvas");
                canvas.width = canvas.height = 1000;
                const context = canvas.getContext("2d");
                context.fillStyle = "white";
                context.fillRect(0, 0, 1000, 1000);
                context.drawImage(picture, 80, 80, 840, 840);
                canvas.toBlob(async (blob) => shareFile({name:cloud.name, extension:".png", data:new Uint8Array(await blob.arrayBuffer()), type:"image/png", download:true}));
            });
            dialog.querySelector("[data-link]").addEventListener("click", async () => {
                try{
                    if(navigator.share) return await navigator.share({title:cloud.name, url:link()});
                }catch(error){
                    if(error.name == "AbortError") return;
                }
                await navigator.clipboard.writeText(link());
                showBanner(t("cloud.link_copied"), "success", 3000);
            });
            await showQr(code, link(), {logo:true});
        }
    });
}
