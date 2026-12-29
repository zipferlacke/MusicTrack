import {t} from "./i18n.js";
import {richText} from "./info.js";
import {activeSession, reportActivity} from "./jam/session.js";
import {escapeHtml} from "./utils.js";

/*
 * Die Bilder sind aus den Knöpfen der App nachgebaut. So passen sie immer zur gewählten Farbe und Sprache.
 */
const icon = (name) => `<span class="msr">${name}</span>`;
const chip = (name, key) => `<span class="chip">${name && icon(name)}${key ? escapeHtml(t(key)) : ""}</span>`;
const row = (name, title, end="") => `<div class="row">${icon(name)}<span>${escapeHtml(title)}</span>${end}</div>`;
/** @param {string[]} colors Farbe je Note, der Rest bleibt schwarz */
const notes = (...colors) => `<div class="staff" data-colors="${colors.join(" ")}"></div>`;
const PIECES = ["Ode an die Freude", "Stille Nacht", "Tochter Zion"];

/** Themen mit Symbol und Bild, Texte unter help.topics */
const TOPICS = {
    add:["library_add", () => `<div class="line">${chip("add", "home.sheets")}${icon("arrow_forward")}<span class="file">.musicxml</span><span class="file">.mxl</span><span class="file">.mei</span></div>`],
    play:["play_circle", () => notes("green", "green", "yellow", "green", "red", "green", "green")],
    modes:["timer", () => `<div class="switch"><b>${icon("timer")}${escapeHtml(t("play.in_rhythm"))}</b><span>${icon("hourglass_top")}${escapeHtml(t("play.waits"))}</span><span>${icon("headphones")}${escapeHtml(t("play.listen"))}</span><span>${icon("mic_external_on")}${escapeHtml(t("play.perform"))}</span></div>`],
    section:["straighten", () => `<div class="strip"><i></i><u></u><u></u><b>1</b><b>2</b><b>3</b></div><div class="line">${chip("", "play.from")}<span class="file">5</span>${chip("", "play.to")}<span class="file">12</span></div>`],
    tuner:["graphic_eq", () => `<div class="line">${["E", "A", "D", "G", "B", "E"].map(name => `<span class="file">${name}</span>`).join("")}</div>`],
    cents:["speed", () => `<div class="line"><span class="file">A</span>${icon("arrow_forward")}<span class="code">100 Cent</span>${icon("arrow_forward")}<span class="file">B♭</span></div>`],
    folders:["folder", () => row("folder_open", t("home.folder")) + PIECES.slice(0, 2).map(title => `<div class="inside">${row("music_note", title, icon("more_vert"))}</div>`).join("")],
    concerts:["queue_music", () => PIECES.map((title, index) => row("drag_indicator", `${index+1}. ${title}`)).join("")],
    pen:["edit", () => `<div class="line">${["ink_pen", "ink_highlighter", "ink_eraser", "undo"].map(name => chip(name)).join("")}</div><div class="drawn">${notes()}<svg viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><path d="M22 27 q8 -3 16 0 t16 0"/></svg></div>`],
    jam:["groups", () => `<div class="line devices">${icon("tablet")}<span class="code">ABC 234</span>${icon("tablet")}${icon("smartphone")}</div>`],
    cloud:["cloud_download", () => `<div class="line devices">${icon("cloud")}${icon("arrow_forward")}${icon("tablet")}</div>`],
};

const list = document.querySelector(".topics");
list.innerHTML = Object.entries(TOPICS).map(([key, [name, picture]]) => `
    <details name="topic" id="${key}">
        <summary>${icon(name)}<span><b>${escapeHtml(t(`help.topics.${key}.title`))}</b><small>${escapeHtml(t(`help.topics.${key}.short`))}</small></span><span class="msr arrow">expand_more</span></summary>
        <div class="content">
            <div class="picture" aria-hidden="true">${picture()}</div>
            <ol>${t(`help.topics.${key}.steps`).split("\n").map(step => `<li>${richText(step)}</li>`).join("")}</ol>
        </div>
    </details>`).join("");

// Direkt zu einem Thema: help.html#concerts
function openWanted(){
    const wanted = document.getElementById(location.hash.slice(1));
    if(wanted?.parentElement !== list) return;
    wanted.open = true;
    // Damit derselbe Link noch einmal geht
    history.replaceState(null, "", location.pathname);
}
openWanted();
window.addEventListener("hashchange", openWanted);

// Aufgeklapptes im Blick behalten, auch wenn darüber etwas zuklappt
list.addEventListener("toggle", (e) => {if(e.target.open) e.target.scrollIntoView({block:"nearest", behavior:"smooth"})}, true);

const session = activeSession();
if(session) reportActivity(() => session.touch());

const staff = await fetch("./appdata/help-notes.svg").then(response => response.text()).catch(() => "");
document.querySelectorAll(".staff").forEach(elm => {
    elm.innerHTML = staff;
    elm.dataset.colors.split(" ").filter(Boolean).forEach((color, index) => elm.querySelector(`[data-note="${index}"]`)?.setAttribute("data-color", color));
});
