import {infoButton} from "./info.js";
import {t} from "./i18n.js";

/** Die Symbolschrift hat kein Metronom */
const METRONOME = `<svg class="metronome" viewBox="0 0 24 24" aria-hidden="true"><path d="M9.2 3h5.6l3.7 18h-13zM6.6 16h10.8M12 16l7-10"/></svg>`;
const icon = (name) => `<span class="msr">${name}</span>`;

/** @returns {Record<"normal"|"learn"|"listen"|"perform", {icon:string, name:string}>} */
const modes = () => ({
    normal:{icon:METRONOME, name:t("play.in_rhythm")},
    learn:{icon:icon("hourglass_top"), name:t("play.waits")},
    listen:{icon:icon("headphones"), name:t("play.listen")},
    perform:{icon:icon("mic_external_on"), name:t("play.perform")}
});

/** Auswahl im Menü bei „Alles“: links Üben mit Bewertung, rechts ohne */
export function modeSwitch(){
    const list = modes();
    const button = (mode) => `<button type="button" role="radio" data-mode="${mode}">${list[mode].icon}<span>${list[mode].name}</span></button>`;
    return `<div class="mode-switch" role="radiogroup" aria-label="${t("play.way")}">
        <div><h3>${t("play.practise")}</h3>${button("normal")}${button("learn")}</div>
        <div><h3>${t("play.not_scored")}${infoButton("mode")}</h3>${button("listen")}${button("perform")}</div>
    </div>`;
}

/**
 * Umschalter: im Rhythmus oder im eigenen Tempo üben, anhören oder auftreten
 * @param {import("./music_engine.js").MusicEngine} engine
 * @param {HTMLElement} elm enthält modeSwitch() und .mode_label
 */
export function initMode(engine, elm){
    const list = modes();
    // Zum Anhören geht der Ton von selbst an und danach wieder aus
    let wasSilent = false;
    let last = null;
    // Alle Namen liegen übereinander, dann ist der Knopf bei jedem Modus gleich breit
    elm.querySelector(".mode_label").innerHTML = Object.entries(list).map(([mode, {icon, name}]) => `<span data-label="${mode}">${icon}<span>${name}</span></span>`).join("");
    const show = () => {
        const {mode} = engine;
        const isListening = mode == "listen";
        if(isListening != wasSilent && isListening != engine.options.sound){
            wasSilent = isListening;
            engine.setSound(isListening);
        }else if(!isListening) wasSilent = false;
        // Beim Auftritt spielt man selbst, da soll das Gerät nicht von allein mitspielen
        if(mode == "perform" && last != "perform" && engine.options.sound) engine.setSound(false);
        last = mode;
        document.body.dataset.way = mode;
        elm.querySelectorAll(".mode_label [data-label]").forEach(label => label.toggleAttribute("data-current", label.dataset.label == mode));
        elm.querySelectorAll("[data-mode]").forEach(button => button.setAttribute("aria-checked", button.dataset.mode == mode));
    };
    elm.addEventListener("click", (e) => {
        const mode = e.target.closest("[data-mode]")?.dataset.mode;
        if(mode) engine.setMode(mode);
    });
    engine.addEventListener("mode", show);
    engine.addEventListener("sheet", show);
}
