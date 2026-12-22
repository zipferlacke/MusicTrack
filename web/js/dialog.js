import {userDialog as openDialog} from "../libs/wuefl-libs/userDialog/userDialog.js";
import {userDialogUpload} from "../libs/wuefl-libs/userDialog/userDialogUpload.js";
import {t} from "./i18n.js";

/** userDialog aus den wuefl-libs mit „Abbrechen“ in der Sprache der App */
export const userDialog = (options) => openDialog({cancelText:t("common.cancel"), ...options});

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
    return result;
}
