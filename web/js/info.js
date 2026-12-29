import {t} from "./i18n.js";
import {escapeHtml} from "./utils.js";

/**
 * Kleines (i), das beim Antippen eine Erklärung direkt am Knopf öffnet. Die Texte stehen in den Sprachdateien unter „info“.
 *   infoButton("tone")                          in Dialogen
 *   <button class="info" data-info="concerts">  fest im HTML
 *
 * Steht der Knopf in einem label, braucht es ein for, sonst gehört das label zum Knopf statt zur Eingabe.
 * @param {string} key
 */
export const infoButton = (key) => `<button type="button" class="info" data-info="${key}" aria-label="${t("info.label")}">${ICON}</button>`;

const ICON = `<span class="msr">info</span>`;

/**
 * Absätze und **fett** aus den Sprachdateien
 * @param {string} text
 */
export const richText = (text) => escapeHtml(text).split("\n").map(line => `<p>${line.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")}</p>`).join("");

/**
 * Stellt etwas an einen Knopf: darunter, bei wenig Platz darüber
 * @param {HTMLElement} elm
 * @param {HTMLElement} button
 */
function placeAt(elm, button){
    const anchor = button.getBoundingClientRect();
    const {width, height} = elm.getBoundingClientRect();
    const left = anchor.left + anchor.width/2 - width/2;
    elm.style.left = `${Math.max(8, Math.min(left, innerWidth - width - 8))}px`;
    elm.style.top = `${anchor.bottom + height + 12 > innerHeight ? Math.max(8, anchor.top - height - 6) : anchor.bottom + 6}px`;
}

document.querySelectorAll(".info:empty").forEach(button => {
    button.innerHTML = ICON;
    button.setAttribute("aria-label", t("info.label"));
});

/** Knopf, dessen Erklärung beim Drücken schon offen war. Der Browser schließt sie dann von selbst. */
let openAt = null;
let pressed = null;
document.addEventListener("pointerdown", () => {pressed = openAt}, true);
document.addEventListener("click", (e) => {
    const button = e.target.closest?.(".info");
    if(!button) return;
    e.preventDefault();
    const wasOpen = pressed === button;
    pressed = null;
    if(wasOpen) return;

    const popup = document.createElement("div");
    popup.className = "info-popup";
    popup.popover = "auto";
    popup.setAttribute("role", "status");
    popup.innerHTML = richText(t(`info.${button.dataset.info}`));
    // In einem Menü bliebe das sonst nicht offen. Im Dialog selbst, sonst ist die Erklärung für Screenreader nicht erreichbar
    (button.closest(".popup-menu, dialog") ?? document.body).append(popup);
    popup.showPopover();
    placeAt(popup, button);
    openAt = button;
    button.setAttribute("aria-expanded", "true");
    popup.addEventListener("toggle", ({newState}) => {
        if(newState != "closed") return;
        popup.remove();
        button.removeAttribute("aria-expanded");
        if(openAt === button) openAt = null;
    });
});
