import {t} from "../i18n.js";
/**
 * Während einer Session bleibt die Notenansicht offen, damit die Verbindung hält. Die Übersicht liegt dann
 * als Rahmen darüber und erreicht die Session über diese Funktionen.
 */

/**
 * @typedef {object} Session Steht als window.musicTrackSession in der Notenansicht, siehe jam.js
 * @property {()=>{title:string, count:number}} info
 * @property {()=>void} show Session-Fenster mit QR-Code
 * @property {()=>void} close Übersicht schließen, zurück zu den Noten
 * @property {(id:number)=>void} openSheet Stück für alle öffnen
 * @property {(id:number)=>void} openConcert Konzert für alle öffnen
 * @property {()=>void} touch Es tut sich etwas, Session läuft weiter
 * @property {Function|null} onChange
 */

/** @returns {Session|null} null = keine Session */
export function activeSession(){
    if(window.parent === window) return null;
    try{
        return window.parent.musicTrackSession ?? null;
    }catch{
        // Fremde Seite außen herum
        return null;
    }
}

/**
 * Zeigt die laufende Session oben auf der Hauptseite an
 * @param {HTMLElement} elm
 * @param {HTMLElement} joinLink Knopf „Gemeinsame Probe“, währenddessen unnötig
 */
export function initSessionBar(elm, joinLink){
    const session = activeSession();
    if(!session) return;
    elm.innerHTML = `
        <button class="button session-info" title="${t("play.session")}"><span class="msr">groups</span><span><strong></strong><small></small></span><span class="msr">qr_code_2</span></button>
        <button class="button session-notes"><span class="msr">music_note</span>${t("jam.show_sheets")}</button>`;
    const show = () => {
        const {title, count} = session.info();
        elm.querySelector("strong").textContent = title;
        elm.querySelector("small").textContent = count == 1 ? t("jam.active_alone") : t("jam.active", {n:count});
    };
    elm.querySelector(".session-info").addEventListener("click", () => session.show());
    elm.querySelector(".session-notes").addEventListener("click", () => session.close());
    session.onChange = show;
    show();
    elm.hidden = false;
    joinLink.hidden = true;
}

/** Meldet Tipps und Tasten, damit die Session nicht wegen Inaktivität endet */
export function reportActivity(report){
    for(const type of ["pointerdown", "keydown"]) document.addEventListener(type, report, {capture:true, passive:true});
}
