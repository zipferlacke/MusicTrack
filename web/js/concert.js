import {MusicDB} from "./music_db.js";
import {showBanner} from "../libs/wuefl-libs/banner/banner.js";
import {userDialog} from "./dialog.js";
import {fromProgramme, programmeOf, shareConcert} from "./concert_file.js";
import {DragSort} from "./drag_sort.js";
import {compareNames, t} from "./i18n.js";
import "./info.js";
import {activeSession, reportActivity} from "./jam/session.js";
import {completePieces, formatTime, hasLength, playTime} from "./piece.js";
import {completeTexts, createSearch} from "./search.js";
import {SyncRunner} from "./sync_runner.js";
import {composerName, escapeHtml} from "./utils.js";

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
        if(e.target.closest(".add")) insert(e.target.closest("[data-id]").dataset.id, elm.list.children.length);
    });
    elm.list.addEventListener("click", async (e) => {
        const index = [...elm.list.children].indexOf(e.target.closest("li"));
        if(e.target.closest(".remove")) await change(rows => rows.splice(index, 1));
        if(e.target.closest(".assign")) await assign(index);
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
            await change(rows => rows.splice(to, 0, ...rows.splice(from, 1)));
        },
        onInsert:insert
    });

    elm.share.addEventListener("click", async () => {
        if(await shareConcert(db_helper, concert) == "downloaded") showBanner(t("concert.file.downloaded"), "info", 5000);
    });

    new SyncRunner(db_helper, {
        onChanged:reload,
        isBusy:() => document.querySelector("dialog.userDialog[open], [data-dragging], .drag-marker") !== null || document.activeElement === elm.name
    });

    show();
    await showTimes();
    if(await completeTexts(db_helper, sheets)) showPool();
}
init();

/** Dauer nachtragen. Beim ersten Mal wird sie berechnet, das dauert einen Moment. */
async function showTimes(){
    const missing = sheets.filter(sheet => !hasLength(sheet) && concert.items.includes(sheet.id));
    if(missing.length == 0) return;
    await completePieces(db_helper, missing);
    show();
}

/** Aus der Cloud kam etwas Neues */
async function reload(){
    const fresh = await db_helper.getConcert(concert.id);
    if(!fresh) return window.location.replace("index.html");
    concert = fresh;
    elm.name.value = concert.name;
    sheets = (await db_helper.getAllSheetMetadata()).sort((a, b) => compareNames(a.title, b.title));
    show();
}

/** Ändert das Programm, darin stehen auch die Stücke, die noch fehlen */
async function change(edit){
    const rows = programmeOf(concert);
    edit(rows);
    Object.assign(concert, fromProgramme(rows));
    await save();
}

async function insert(id, index){
    await change(rows => rows.splice(index, 0, {sheetId:Number(id)}));
}

/** Ein fehlendes Stück selbst zuordnen */
async function assign(index){
    const {missing} = programmeOf(concert)[index];
    const result = await userDialog({
        title:t("concert.assign_title", {name:escapeHtml(missing.title)}),
        content:`<label>${t("concert.piece")} <div class="select"><select name="sheet">${sheets.map(({id, title, fileName}) => `<option value="${id}">${escapeHtml(`${title} (${fileName})`)}</option>`).join("")}</select></div></label>`,
        confirmText:t("concert.assign")
    });
    if(result.submit) await change(rows => {rows[index] = {sheetId:Number(result.data.sheet)}});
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

    elm.list.innerHTML = programmeOf(concert).map(({sheetId:id, missing}) => {
        if(missing) return `
            <li data-id="" data-missing>
                <button class="button drag-handle" data-shape="no-background" aria-label="${escapeHtml(t("concert.move", {name:missing.title}))}"><span class="msr">drag_indicator</span></button>
                <div><h3>${escapeHtml(missing.title)}</h3><p>${escapeHtml([t("concert.file.missing"), missing.file !== missing.title && missing.file].filter(Boolean).join(" · "))}</p></div>
                <span>
                    <button class="button assign" data-shape="no-background" title="${t("concert.assign")}" aria-label="${escapeHtml(t("concert.assign_title", {name:missing.title}))}"><span class="msr">link</span></button>
                    <button class="button remove" data-shape="no-background" aria-label="${escapeHtml(t("common.remove", {name:missing.title}))}"><span class="msr">close</span></button>
                </span>
            </li>`;
        const sheet = sheets.find(sheet => sheet.id === id);
        return `
            <li data-id="${id}">
                <button class="button drag-handle" data-shape="no-background" aria-label="${escapeHtml(t("concert.move", {name:sheet.title}))}"><span class="msr">drag_indicator</span></button>
                <div><h3>${escapeHtml(sheet.title)}</h3><p>${[composerName(sheet.composer), hasLength(sheet) && t("concert.duration", {time:formatTime(playTime(sheet)), bpm:sheet.bpm})].filter(Boolean).map(escapeHtml).join(" · ")}</p></div>
                <button class="button remove" data-shape="no-background" aria-label="${escapeHtml(t("common.remove", {name:sheet.title}))}"><span class="msr">close</span></button>
            </li>`;
    }).join("");
    elm.list.children[index]?.querySelector(".drag-handle").focus();
    elm.empty.hidden = elm.list.childElementCount > 0;
    elm.start.disabled = elm.share.disabled = concert.items.length == 0;
    const items = concert.items.map(id => sheets.find(sheet => sheet.id === id));
    elm.total.hidden = items.length == 0;
    elm.total.textContent = [
        t("common.pieces", {n:items.length}),
        items.every(hasLength) && t("concert.total", {time:formatTime(items.reduce((sum, sheet) => sum + playTime(sheet), 0))})
    ].filter(Boolean).join(" · ");
    showPool();
}

function showPool(){
    elm.pool.innerHTML = createSearch(elm.search.value).search(sheets).map(({sheet, reasons}) => {
        const amount = concert.items.filter(id => id === sheet.id).length;
        return `
            <li data-id="${sheet.id}">
                <button class="button drag-handle" data-shape="no-background" tabindex="-1" aria-hidden="true"><span class="msr">drag_indicator</span></button>
                <div><h3>${escapeHtml(sheet.title)}</h3><p>${[composerName(sheet.composer), ...reasons, amount && t("concert.in_programme")].filter(Boolean).map(escapeHtml).join(" · ")}</p></div>
                <button class="button add" data-shape="no-background" aria-label="${escapeHtml(t("concert.add", {name:sheet.title}))}"><span class="msr">add</span></button>
            </li>`;
    }).join("") || `<li>${t("common.nothing_found")}</li>`;
}
