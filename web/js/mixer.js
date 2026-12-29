import {userDialog, closeDialog} from "./dialog.js";
import {escapeHtml} from "./utils.js";
import {t} from "./i18n.js";
import {voiceName} from "./voice_parts.js";

const BARS = 10;

/**
 * Mischpult: Lautstärke von jeder Stimme, auch von den in den Noten ausgeblendeten
 * @param {import("./music_engine.js").MusicEngine} engine
 * @param {Iterable<HTMLButtonElement>} buttons
 */
export function initMixer(engine, buttons){
    for(const button of buttons){
        const show = () => {
            button.toggleAttribute("data-silent", !engine.options.sound);
            button.querySelector(".badge").textContent = engine.options.sound ? "volume_up" : "volume_off";
        };
        engine.addEventListener("sound", show);
        show();
        button.addEventListener("click", () => openMixer(engine));
    }
}

/** @param {import("./music_engine.js").MusicEngine} engine */
function openMixer(engine){
    // Was man sieht, steht oben
    const voices = [...engine.sheetData.instruments].sort((a, b) => b.visible - a.visible);
    const muteButton = (name) => `<button type="button" class="button mute" data-shape="square" aria-label="${t("mixer.mute", {name})}" title="${t("mixer.mute", {name})}"><span class="msr"></span></button>`;
    const listeners = new AbortController();

    return userDialog({
        title:t("mixer.title"),
        footer:false,
        content:`<div class="mixer">
            <div class="voice all"><strong>${t("mixer.all")}</strong>${muteButton(t("mixer.all"))}</div>
            <button type="button" class="button emphasize"><span class="msr">person_raised_hand</span>${t("mixer.emphasize")}</button>
            ${voices.map(instrument => ({id:instrument.id, visible:instrument.visible, name:voiceName(instrument)})).map(({id, name, visible}) => `
                <div class="voice" data-voice="${id}">
                    <div>
                        <strong>${escapeHtml(name)}</strong>
                        <small><span class="msr" ${visible ? "" : `title="${t("mixer.hidden")}"`}>${visible ? "visibility" : "visibility_off"}</span><output></output></small>
                    </div>
                    <div class="wedge" role="slider" tabindex="0" aria-label="${t("mixer.volume", {name:escapeHtml(name)})}" aria-valuemin="0" aria-valuemax="100">
                        ${Array.from({length:BARS}, (_, index) => `<span style="--bar:${index}"><i></i></span>`).join("")}
                    </div>
                    ${muteButton(escapeHtml(name))}
                </div>`).join("")}
        </div>`,
        onInsert:(dialogId) => {
            const dialog = document.getElementById(dialogId);
            const all = dialog.querySelector(".all .mute");
            const showAll = () => {
                all.setAttribute("aria-pressed", !engine.options.sound);
                dialog.querySelector(".mixer").toggleAttribute("data-silent", !engine.options.sound);
            };
            all.addEventListener("click", () => engine.setSound(!engine.options.sound));
            engine.addEventListener("sound", showAll, {signal:listeners.signal});
            // Im Konzert und in der Probe kann inzwischen das nächste Stück dran sein
            engine.addEventListener("sheet", () => closeDialog(dialog), {signal:listeners.signal});
            showAll();
            const shows = voices.map(voice => initVoice(engine, voice, dialog.querySelector(`[data-voice="${voice.id}"]`)));
            dialog.querySelector(".emphasize").addEventListener("click", () => {
                engine.emphasizePractised();
                shows.forEach(show => show());
            });
        }
    }).finally(() => listeners.abort());
}

/**
 * @param {import("./music_engine.js").MusicEngine} engine
 * @param {import("./types.js").Instrument} voice
 * @param {HTMLElement} elm
 * @returns {Function} zeigt den aktuellen Stand an
 */
function initVoice(engine, voice, elm){
    const wedge = elm.querySelector(".wedge");
    const mute = elm.querySelector(".mute");
    const bars = [...wedge.querySelectorAll("i")];
    const volume = () => voice.volume ?? 100;

    const show = () => {
        const isMuted = !engine.isHeard(voice);
        elm.toggleAttribute("data-muted", isMuted);
        mute.setAttribute("aria-pressed", isMuted);
        const text = isMuted ? t("mixer.muted") : `${volume()} %`;
        elm.querySelector("output").textContent = text;
        wedge.setAttribute("aria-valuenow", volume());
        wedge.setAttribute("aria-valuetext", text);
        const step = 100/BARS;
        bars.forEach((bar, index) => bar.style.width = `${Math.min(Math.max((volume() - index*step)/step, 0), 1)*100}%`);
    };
    // Wer am Regler zieht, will die Stimme auch hören
    const change = (value) => {
        engine.setVoice(voice, {volume:Math.round(Math.min(Math.max(value, 0), 100)), muted:false});
        if(!engine.options.sound) engine.setSound(true);
        show();
    };

    const changeTo = ({clientX}) => {
        const {left, width} = wedge.getBoundingClientRect();
        change((clientX - left)/width*100);
    };
    wedge.addEventListener("pointerdown", (e) => {
        if(e.button !== 0) return;
        wedge.setPointerCapture(e.pointerId);
        changeTo(e);
    });
    wedge.addEventListener("pointermove", (e) => {if(wedge.hasPointerCapture(e.pointerId)) changeTo(e)});
    wedge.addEventListener("lostpointercapture", () => engine.saveVoices());
    wedge.addEventListener("keydown", (e) => {
        const step = {ArrowRight:1, ArrowUp:1, ArrowLeft:-1, ArrowDown:-1, PageUp:10, PageDown:-10, Home:-100, End:100}[e.key];
        if(!step) return;
        e.preventDefault();
        change(volume() + step);
        engine.saveVoices();
    });
    mute.addEventListener("click", () => {
        engine.setVoice(voice, {muted:engine.isHeard(voice)});
        engine.saveVoices();
        show();
    });
    show();
    return show;
}
