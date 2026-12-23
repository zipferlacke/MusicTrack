import {userDialog as openDialog} from "../libs/wuefl-libs/userDialog/userDialog.js";
import {userDialogUpload} from "../libs/wuefl-libs/userDialog/userDialogUpload.js";
import {t} from "./i18n.js";

/**
 * userDialog aus den wuefl-libs mit „Abbrechen“ in der Sprache der App. Oben rechts steht ein X, und ein Tipp daneben schließt.
 * @param {object} options wie in den wuefl-libs, dazu
 * @param {boolean} [options.footer] false = ohne Knöpfe unten, z.B. für Listen, in denen man direkt etwas antippt
 * @param {boolean} [options.filled] true = es steht schon etwas Eingetipptes darin, beim Schließen daneben also nachfragen
 */
export function userDialog({footer=true, filled=false, onInsert=() => {}, onlyConfirm=false, ...options}){
    return openDialog({
        cancelText:t("common.cancel"),
        confirmText:t("common.ok"),
        ...options,
        onlyConfirm,
        onInsert:(id) => {
            const dialog = document.getElementById(id);
            dialog.classList.toggle("without-footer", !footer);
            // Enter in einem Suchfeld soll nichts abschicken
            if(!footer) dialog.addEventListener("keydown", (e) => {if(e.key == "Enter" && e.target.matches("input")) e.preventDefault()});
            makeClosable(dialog, onlyConfirm, filled);
            return onInsert(id);
        }
    });
}

/** @param {HTMLDialogElement} dialog */
export const closeDialog = (dialog) => dialog.querySelector(".dialog_close").click();

/**
 * @param {HTMLDialogElement} dialog
 * @param {boolean} onlyConfirm Gibt es nur einen Knopf, ist Schließen dasselbe wie dieser Knopf
 * @param {boolean} [filled]
 */
function makeClosable(dialog, onlyConfirm, filled=false){
    const close = () => onlyConfirm ? dialog.querySelector(".dialog_submit").click() : closeDialog(dialog);

    const button = document.createElement("button");
    button.type = "button";
    button.className = "dialog-x";
    button.setAttribute("aria-label", t("common.close"));
    button.innerHTML = `<span class="msr">close</span>`;
    button.addEventListener("click", close);
    dialog.querySelector("header").append(button);

    // Was beim Hineintippen dort stand. Was die App selbst einträgt, zählt damit nicht als Eingabe, ebenso Suchfelder
    const before = new Map();
    dialog.addEventListener("focusin", ({target}) => {
        if(target.matches("input, textarea") && target.inputMode != "search" && !before.has(target)) before.set(target, target.value);
    });
    const hasInput = () => filled || [...before].some(([elm, value]) => !["checkbox", "radio", "file"].includes(elm.type) && elm.isConnected && elm.value !== value)
        || [...dialog.querySelectorAll("input[type=file]")].some(elm => elm.files.length > 0);

    const isOutside = ({target, clientX:x, clientY:y}) => {
        const {left, right, top, bottom} = dialog.getBoundingClientRect();
        return target === dialog && (x < left || x > right || y < top || y > bottom);
    };
    let pressed = false;
    // Wer drinnen etwas markiert und draußen loslässt, will nicht schließen. Und eine offene Erklärung schließt sich zuerst
    dialog.addEventListener("pointerdown", (e) => {
        pressed = isOutside(e) && !dialog.querySelector(":popover-open");
    }, true);
    dialog.addEventListener("click", async (e) => {
        if(e.target !== dialog || !pressed || !isOutside(e)) return;
        pressed = false;
        if(!hasInput()) return close();
        const {submit} = await userDialog({title:t("common.discard_title"), content:`<p>${t("common.discard_text")}</p>`, confirmText:t("common.discard")});
        if(submit) close();
    });
}

/**
 * userDialogUpload aus den wuefl-libs. Die Texte darin stehen fest auf Deutsch und werden gleich nach dem Öffnen ersetzt.
 * @param {string[]} extensions
 * @param {string[]} mimeTypes
 */
export function uploadDialog(extensions, mimeTypes){
    const result = userDialogUpload(extensions, mimeTypes, true);
    const dialog = [...document.querySelectorAll("dialog.userDialog")].at(-1);
    // Die Bibliothek merkt sich die Dateien vom letzten Mal und würde sie noch einmal hinzufügen
    dialog?.querySelector("input[type=file]")?.dispatchEvent(new Event("change"));
    for(let old; old = dialog?.querySelector(".upload_delete");) old.click();
    const set = (selector, text) => {
        const elm = dialog?.querySelector(selector);
        if(elm) elm.textContent = text;
    };
    set("h2", t("home.upload.title"));
    set(".upload_files__description", t("home.upload.text"));
    set(".dialog_submit", t("home.upload.confirm"));
    set(".dialog_close", t("common.cancel"));
    if(dialog) makeClosable(dialog, false);
    return result;
}
