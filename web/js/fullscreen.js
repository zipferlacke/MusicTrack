import {isNative} from "./native.js";
import {t} from "./i18n.js";

/**
 * Knopf für das Vollbild. Nur im Browser: Als installierte App ist ohnehin keine Adressleiste da.
 * @param {HTMLButtonElement} button
 */
export function initFullscreen(button){
    // „browser“ gilt nur in einem normalen Tab, in keiner Form der installierten App (iPad: navigator.standalone)
    const isInstalled = !matchMedia("(display-mode: browser)").matches || navigator.standalone;
    // Safari auf dem iPhone kann das nicht, da fehlt der Knopf
    button.hidden = isNative || isInstalled || !document.fullscreenEnabled;
    if(button.hidden) return;
    const show = () => {
        const isOn = Boolean(document.fullscreenElement);
        button.querySelector(".msr").textContent = isOn ? "fullscreen_exit" : "fullscreen";
        button.title = button.ariaLabel = isOn ? t("play.fullscreen_off") : t("play.fullscreen");
    };
    button.addEventListener("click", () => {
        if(document.fullscreenElement) document.exitFullscreen();
        else document.documentElement.requestFullscreen({navigationUI:"hide"}).catch(error => console.warn("Vollbild:", error));
    });
    document.addEventListener("fullscreenchange", show);
    show();
}
