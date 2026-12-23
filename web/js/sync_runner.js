import {showBanner} from "../libs/wuefl-libs/banner/banner.js";
import {userDialog} from "./dialog.js";
import {isSynced} from "./cloud.js";
import {t} from "./i18n.js";
import {ManyMissing, Sync} from "./sync.js";
import {escapeHtml} from "./utils.js";

/** So oft wird nachgesehen, solange die App sichtbar ist */
const INTERVAL = 30_000;
/** Nach einer Änderung kurz warten, meist folgt gleich die nächste */
const DELAY = 3_000;
/** So oft werden alle Ordner neu gelesen, auch wenn die Cloud nichts Neues meldet */
const FULL = 10*60_000;
/** Dauert das Nachsehen lange, wird seltener nachgesehen */
const PAUSE_FACTOR = 10;

/**
 * Hält die App im Hintergrund mit der Cloud gleich: beim Öffnen, kurz nach jeder Änderung und alle 30 Sekunden.
 *
 * Ereignis „status“: {state:"off"|"running"|"ok"|"offline"|"ask"|"error", text:string}
 */
export class SyncRunner extends EventTarget{
    #db;
    #isBusy;
    #onChanged;
    #timer = 0;
    #running = null;
    #again = false;
    #lastFull = 0;
    #shown = "";
    status = {state:"off", text:""};

    /**
     * @param {import("./music_db.js").MusicDB} db_helper
     * @param {object} param1
     * @param {(changed:{library:boolean, language:boolean, sheets:Set<number>, content:Set<number>})=>void} param1.onChanged in der App hat sich etwas geändert
     * @param {()=>boolean} [param1.isBusy] gerade nicht stören, z.B. beim Spielen
     */
    constructor(db_helper, {onChanged, isBusy=() => false}){
        super();
        this.#db = db_helper;
        this.#onChanged = onChanged;
        this.#isBusy = isBusy;
        // In der Übersicht während einer Session läuft der Abgleich schon außen in der Notenansicht
        if(window.parent !== window) return;
        db_helper.onChange = () => {
            if(this.#running) this.#again = true;
            else this.#plan(DELAY);
        };
        document.addEventListener("visibilitychange", () => {if(!document.hidden) this.run()});
        window.addEventListener("online", () => this.run());
        this.run();
    }

    #plan(delay){
        clearTimeout(this.#timer);
        this.#timer = setTimeout(() => this.run(), delay);
    }

    #setStatus(state, text=""){
        this.status = {state, text};
        this.dispatchEvent(new CustomEvent("status", {detail:this.status}));
    }

    async cloud(){
        return (await this.#db.getClouds()).find(cloud => isSynced(cloud) && cloud.password !== undefined);
    }

    /**
     * @param {{full?:boolean, missing?:"ask"|"delete"|"keep"}} [options]
     * @returns {Promise<void>}
     */
    run(options={}){
        this.#running ??= this.#run(options).finally(() => {this.#running = null});
        return this.#running;
    }

    async #run({full=false, missing="ask"}){
        clearTimeout(this.#timer);
        const cloud = await this.cloud();
        if(!cloud) return this.#setStatus("off");
        if(document.hidden) return;
        if(this.#isBusy()) return this.#plan(DELAY);
        if(!navigator.onLine){
            this.#setStatus("offline", t("sync.offline"));
            return;
        }

        const begin = Date.now();
        this.#again = false;
        // Nur ein Fenster auf einmal
        const work = async (lock) => {
            if(!lock) return;
            // Bei jedem Mal „läuft“ anzuzeigen wäre unruhig. Erst, wenn etwas zu tun ist
            const showProgress = (done, total) => this.#setStatus("running", t("sync.progress", {x:done, total}));
            if(this.status.state != "ok") this.#setStatus("running", t("sync.running"));
            const sync = new Sync(this.#db, cloud, showProgress);
            full ||= begin - this.#lastFull > FULL;
            const changed = await sync.run({full, missing});
            if(full) this.#lastFull = begin;
            if(changed.library || changed.language || changed.sheets.size > 0 || changed.content.size > 0) this.#onChanged(changed);
            this.#setStatus("ok", sync.failed.length > 0 ? t("sync.failed", {names:[...new Set(sync.failed)].slice(0, 5).join(", ")}) : t("sync.done"));
        };
        try{
            if(navigator.locks) await navigator.locks.request("musictrack-sync", {ifAvailable:true}, work);
            else await work(true);
            this.#shown = "";
        }catch(error){
            console.warn("Abgleich:", error);
            const isQuestion = error instanceof ManyMissing;
            this.#setStatus(isQuestion ? "ask" : "error", error.message);
            // Denselben Fehler nicht alle 30 Sekunden melden
            if(this.#shown !== error.message) showBanner(`${escapeHtml(cloud.name)}: ${escapeHtml(error.message)}`, isQuestion ? "warning" : "error", 8000);
            this.#shown = error.message;
        }
        const duration = Date.now() - begin;
        this.#plan(this.#again ? DELAY : Math.max(INTERVAL, duration*PAUSE_FACTOR));
    }

    /** In der Cloud fehlt vieles: hier auch löschen oder wieder hochladen? */
    async ask(){
        let choice = "";
        await userDialog({
            title:t("sync.ask_title"),
            content:`<p>${escapeHtml(this.status.text)}</p><p>${t("sync.ask_text")}</p>
                <div class="sync-choice">
                    <button type="button" class="button" data-choice="keep"><span class="msr">cloud_upload</span>${t("sync.keep")}</button>
                    <button type="button" class="button" data-choice="delete"><span class="msr">delete</span>${t("sync.delete")}</button>
                </div>`,
            confirmText:t("sync.later"),
            onlyConfirm:true,
            onInsert:(id) => {
                const dialog = document.getElementById(id);
                dialog.querySelector(".sync-choice").addEventListener("click", (e) => {
                    choice = e.target.closest("[data-choice]")?.dataset.choice ?? "";
                    if(choice) dialog.querySelector(".dialog_submit").click();
                });
            }
        });
        if(choice) await this.run({full:true, missing:choice});
    }
}
