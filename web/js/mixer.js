import {userDialog, closeDialog} from "./dialog.js";
import {escapeHtml} from "./utils.js";
import {t} from "./i18n.js";
import {voiceName} from "./voice_parts.js";

const BARS = 10;

/**
 * Mischpult: was geübt und angezeigt wird und wie laut jede Stimme ist, auch die in den Noten ausgeblendeten
 * @param {import("./music_engine.js").MusicEngine} engine
 * @param {HTMLButtonElement} button
 */
export function initMixer(engine, button){
    const show = () => {
        button.toggleAttribute("data-silent", !engine.options.sound);
        button.querySelector(".badge").textContent = engine.options.sound ? "volume_up" : "volume_off";
    };
    engine.addEventListener("sound", show);
    show();
    button.addEventListener("click", () => openMixer(engine));
}

/** @param {import("./music_engine.js").MusicEngine} engine */
async function openMixer(engine){
    const {instruments} = engine.sheetData;
    // Was man sieht, steht oben
    const voices = [...instruments].sort((a, b) => b.visible - a.visible);
    // Neu gezeichnet wird nicht mitten im Spielen
    const isIdle = engine.options.state == "idle";
    const usage = () => instruments.map(({visible, analyse}) => `${visible}${analyse}`).join();
    const before = usage();
    let isManaging = false;
    const muteButton = (name) => `<button type="button" class="button mute" data-shape="square" aria-label="${t("mixer.mute", {name})}" title="${t("mixer.mute", {name})}"><span class="msr"></span></button>`;
    const listeners = new AbortController();

    await userDialog({
        title:t("mixer.title"),
        footer:false,
        content:`<div class="mixer">
            <div class="for-all">
                <button type="button" class="button emphasize"><span class="msr">person</span>${t("mixer.emphasize")}</button>
                <button type="button" class="button mute">${t("mixer.mute_all")}<span class="msr"></span></button>
            </div>
            <div class="no-own" role="status" hidden><p>${t("mixer.no_own")}</p>${isIdle ? `<button type="button" class="button" data-listen><span class="msr">headphones</span>${t("mixer.only_listen")}</button>` : ""}</div>
            ${voices.map(instrument => ({id:instrument.id, name:escapeHtml(voiceName(instrument))})).map(({id, name}) => `
                <div class="voice" data-voice="${id}">
                    <div class="name"><strong>${name}</strong><output></output></div>
                    <div class="use">
                        <button type="button" class="button" data-use="analyse" aria-label="${t("mixer.practise", {name})}" title="${t("mixer.practise", {name})}" ${isIdle ? "" : "disabled"}><span class="msr">person</span><span>${t("mixer.own")}</span></button>
                        <button type="button" class="button" data-use="visible" aria-label="${t("mixer.show", {name})}" title="${t("mixer.show", {name})}" ${isIdle ? "" : "disabled"}><span class="msr"></span></button>
                    </div>
                    <div class="wedge" role="slider" tabindex="0" aria-label="${t("mixer.volume", {name})}" aria-valuemin="0" aria-valuemax="100">
                        ${Array.from({length:BARS}, (_, index) => `<span style="--bar:${index}"><i></i></span>`).join("")}
                    </div>
                    ${muteButton(name)}
                </div>`).join("")}
            ${engine.hasDoubleLines && isIdle ? `<button type="button" class="button manage"><span>${t("voices.manage")}</span><span class="msr">chevron_right</span></button>` : ""}
        </div>`,
        onInsert:(dialogId) => {
            const dialog = document.getElementById(dialogId);
            const all = dialog.querySelector(".for-all .mute");
            const emphasize = dialog.querySelector(".emphasize");
            const shows = voices.map(voice => initVoice(engine, voice, dialog.querySelector(`[data-voice="${voice.id}"]`)));
            // Ist alles stumm, ruht alles, was mit dem Ton zu tun hat. Üben und Zeigen geht weiter
            const showAll = () => {
                const isSilent = !engine.options.sound;
                all.setAttribute("aria-pressed", isSilent);
                dialog.querySelector(".mixer").toggleAttribute("data-silent", isSilent);
                for(const elm of dialog.querySelectorAll(".emphasize, .wedge, .voice .mute")) elm.inert = isSilent;
                shows.forEach(show => show());
            };
            const showEmphasis = () => emphasize.setAttribute("aria-pressed", engine.isEmphasized);
            all.addEventListener("click", () => engine.setSound(!engine.options.sound));
            engine.addEventListener("sound", showAll, {signal:listeners.signal});
            // Im Konzert und in der Probe kann inzwischen das nächste Stück dran sein
            engine.addEventListener("sheet", () => closeDialog(dialog), {signal:listeners.signal});
            // Ohne eigene Stimme gibt es beim Üben nichts zu bewerten
            const hint = dialog.querySelector(".no-own");
            const showHint = () => {hint.hidden = !engine.missesOwnVoice};
            engine.addEventListener("mode", showHint, {signal:listeners.signal});
            dialog.querySelector("[data-listen]")?.addEventListener("click", () => engine.setMode("listen"));
            showHint();
            showAll();
            showEmphasis();
            emphasize.addEventListener("click", () => {
                engine.emphasizePractised(!engine.isEmphasized);
                shows.forEach(show => show());
                showEmphasis();
            });
            // Mindestens eine Stimme bleibt zu sehen
            const showEyes = () => {
                const isLast = instruments.filter(({visible}) => visible).length == 1;
                for(const voice of voices) dialog.querySelector(`[data-voice="${voice.id}"] [data-use="visible"]`).disabled = !isIdle || (isLast && voice.visible);
            };
            showEyes();
            dialog.querySelector(".mixer").addEventListener("click", (e) => {
                const use = e.target.closest("[data-use]")?.dataset.use;
                if(!use) return;
                const voice = voices.find(({id}) => id == e.target.closest("[data-voice]").dataset.voice);
                engine.setVoiceUse(voice, {[use]:!voice[use]});
                shows.forEach(show => show());
                showEyes();
                showHint();
            });
            dialog.querySelector(".manage")?.addEventListener("click", () => {
                isManaging = true;
                closeDialog(dialog);
            });
        }
    });
    listeners.abort();
    if(engine.sheetData.instruments !== instruments) return;
    if(usage() != before) await engine.setInstrumentVisibility();
    if(!isManaging) return;
    await engine.manageVoices();
    return openMixer(engine);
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
        const text = isMuted || !engine.options.sound ? t("mixer.muted") : `${volume()} %`;
        elm.querySelector("output").textContent = text;
        elm.querySelector(`[data-use="analyse"]`).setAttribute("aria-pressed", Boolean(voice.analyse && voice.visible));
        const eye = elm.querySelector(`[data-use="visible"]`);
        eye.setAttribute("aria-pressed", Boolean(voice.visible));
        eye.querySelector(".msr").textContent = voice.visible ? "visibility" : "visibility_off";
        wedge.setAttribute("aria-valuenow", volume());
        wedge.setAttribute("aria-valuetext", text);
        const step = 100/BARS;
        bars.forEach((bar, index) => bar.style.width = `${Math.min(Math.max((volume() - index*step)/step, 0), 1)*100}%`);
    };
    // Wer am Regler zieht, will die Stimme auch hören
    const change = (value) => {
        engine.setVoice(voice, {volume:Math.round(Math.min(Math.max(value, 0), 100)), muted:false});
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
