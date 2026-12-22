import {MusicDB} from "./music_db.js";
import {showBanner} from "../libs/wuefl-libs/banner/banner.js";
import {shareConcert} from "./concert_file.js";
import {DragSort} from "./drag_sort.js";
import {compareNames, t} from "./i18n.js";
import "./info.js";
import {activeSession, reportActivity} from "./jam/session.js";
import {completePieces, formatTime, playTime} from "./piece.js";
import {composerName, escapeHtml, searchable} from "./utils.js";

const db_helper = new MusicDB();
const elm = {
    name:document.querySelector("#concert_name"),
    start:document.querySelector("#concert_start"),
    list:document.querySelector(".programme-list"),
    empty:document.querySelector(".programme-empty"),
    share:document.querySelector("#concert_share"),
    total:document.querySelector(".programme-total"),
    search:document.querySelector("#pool_search"),
    pool:document.querySelector(".pool-list"),
};

let concert;
let sheets = [];

async function init(){
    concert = await db_helper.getConcert(Number(new URLSearchParams(location.search).get("id")));
    if(!concert){
        window.location.replace("index.html");
        return;
    }
    sheets = (await db_helper.getAllSheetMetadata()).sort((a, b) => compareNames(a.title, b.title));
    elm.name.value = concert.name;

    elm.name.addEventListener("change", async () => {
        concert.name = elm.name.value.trim() || concert.name;
        elm.name.value = concert.name;
        await save();
    });
    elm.search.addEventListener("input", showPool);
    elm.pool.addEventListener("click", (e) => {
        if(e.target.closest(".add")) insert(e.target.closest("[data-id]").dataset.id, concert.items.length);
    });
    elm.list.addEventListener("click", async (e) => {
        if(!e.target.closest(".remove")) return;
        concert.items.splice([...elm.list.children].indexOf(e.target.closest("li")), 1);
        await save();
    });
    const session = activeSession();
    if(session) reportActivity(() => session.touch());
    elm.start.addEventListener("click", async () => {
        if(session) return session.openConcert(concert.id);
        await db_helper.setActiveConcert({id:concert.id, index:0});
        await db_helper.setActiveFileId(concert.items[0]);
        window.location.href = "app.html";
    });
    new DragSort({
        list:elm.list,
        source:elm.pool,
        onMove:async (from, to) => {
            concert.items.splice(to, 0, ...concert.items.splice(from, 1));
            await save();
        },
        onInsert:insert
    });

    elm.share.addEventListener("click", async () => {
        if(await shareConcert(db_helper, concert) == "downloaded") showBanner(t("concert.file.downloaded"), "info", 5000);
    });

    show();
    await showTimes();
}
init();

/** Dauer nachtragen. Beim ersten Mal wird sie berechnet, das dauert einen Moment. */
async function showTimes(){
    const missing = sheets.filter(({id, piece}) => !piece && concert.items.includes(id));
    if(missing.length == 0) return;
    await completePieces(db_helper, missing);
    show();
}

async function insert(id, index){
    concert.items.splice(index, 0, Number(id));
    await save();
}

/** Zeigt sofort an und speichert danach */
async function save(){
    show();
    await db_helper.saveConcert(concert);
    await showTimes();
}

function show(){
    const position = document.activeElement?.closest(".programme-list li");
    const index = position ? [...elm.list.children].indexOf(position) : -1;

    elm.list.innerHTML = concert.items.map(id => {
        const sheet = sheets.find(sheet => sheet.id === id);
        return `
            <li data-id="${id}">
                <button class="button drag-handle" data-shape="no-background" aria-label="${escapeHtml(t("concert.move", {name:sheet.title}))}"><span class="msr">drag_indicator</span></button>
                <div><h3>${escapeHtml(sheet.title)}</h3><p>${[composerName(sheet.composer), sheet.piece && t("concert.duration", {time:formatTime(playTime(sheet)), bpm:sheet.bpm})].filter(Boolean).map(escapeHtml).join(" · ")}</p></div>
                <button class="button remove" data-shape="no-background" aria-label="${escapeHtml(t("common.remove", {name:sheet.title}))}"><span class="msr">close</span></button>
            </li>`;
    }).join("");
    elm.list.children[index]?.querySelector(".drag-handle").focus();
    elm.empty.hidden = concert.items.length > 0;
    elm.start.disabled = elm.share.disabled = concert.items.length == 0;
    const items = concert.items.map(id => sheets.find(sheet => sheet.id === id));
    elm.total.hidden = items.length == 0;
    elm.total.textContent = [
        t("common.pieces", {n:items.length}),
        items.every(({piece}) => piece) && t("concert.total", {time:formatTime(items.reduce((sum, sheet) => sum + playTime(sheet), 0))})
    ].filter(Boolean).join(" · ");
    showPool();
}

function showPool(){
    const words = searchable(elm.search.value).split(/\s+/).filter(Boolean);
    const found = sheets.filter(sheet => {
        const text = searchable([sheet.title, composerName(sheet.composer), ...sheet.instruments, sheet.fileName].join(" "));
        return words.every(word => text.includes(word));
    });
    elm.pool.innerHTML = found.map(sheet => {
        const amount = concert.items.filter(id => id === sheet.id).length;
        return `
            <li data-id="${sheet.id}">
                <button class="button drag-handle" data-shape="no-background" tabindex="-1" aria-hidden="true"><span class="msr">drag_indicator</span></button>
                <div><h3>${escapeHtml(sheet.title)}</h3><p>${[composerName(sheet.composer), amount && t("concert.in_programme")].filter(Boolean).map(escapeHtml).join(" · ")}</p></div>
                <button class="button add" data-shape="no-background" aria-label="${escapeHtml(t("concert.add", {name:sheet.title}))}"><span class="msr">add</span></button>
            </li>`;
    }).join("") || `<li>${t("common.nothing_found")}</li>`;
}
