import {showBanner} from "../../libs/wuefl-libs/banner/banner.js";
import {userDialog} from "../dialog.js";
import {t} from "../i18n.js";
import {ConcertBar} from "../concert_bar.js";
import {FileHelper} from "../music_metadata_extender.js";
import {NAME_KEY} from "../profile.js";
import {completeTexts, createSearch} from "../search.js";
import {composerName, escapeHtml, hashText} from "../utils.js";
import {ScreenWakeLock} from "../wake_lock.js";
import {askScan} from "./join.js";
import {showQr} from "./qr.js";
import {JamRoom} from "./room.js";
import {ServerTransport} from "./server_transport.js";
import {reportActivity} from "./session.js";
import {Transport} from "./transport.js";

const FOLDER = "Proben";

/**
 * Lokale Noten, gefunden über ihre Prüfsumme
 */
class SheetStore{
    #saving = Promise.resolve();
    #db;

    constructor(db_helper){
        this.#db = db_helper;
    }

    /** Prüfsummen für alle Stücke nachtragen, die noch keine haben */
    async #hashes(){
        const sheets = await this.#db.getAllSheetMetadata();
        for(const sheet of sheets){
            if(sheet.hash) continue;
            const {sheetBuffer} = await this.#db.getSheetBuffer(sheet.id) ?? {};
            if(!sheetBuffer) continue;
            sheet.hash = await hashText(sheetBuffer);
            await this.#db.updateSheet(sheet.id, data => {data.hash = sheet.hash});
        }
        return sheets;
    }

    /** @returns {Promise<object|undefined>} zuletzt genutzte Fassung mit dieser Prüfsumme */
    async find(hash){
        return (await this.#hashes()).filter(sheet => sheet.hash === hash).sort((a, b) => b.lastUsed - a.lastUsed)[0];
    }

    async item(sheetId){
        const {hash, title, composer} = (await this.#hashes()).find(({id}) => id === sheetId);
        return {hash, title, composer};
    }

    async load(hash){
        const sheet = await this.find(hash);
        return sheet ? (await this.#db.getSheetBuffer(sheet.id)).sheetBuffer : null;
    }

    /** Nacheinander: Kommen zwei Stücke gleichzeitig an, entstünde der Ordner sonst doppelt */
    save(hash, data){
        const saved = this.#saving.then(() => this.#saveNow(hash, data));
        this.#saving = saved.catch(() => {});
        return saved;
    }

    async #saveNow(hash, data){
        const metaData = new FileHelper().extendMetaDataMEI(data);
        const folder = (await this.#db.getFolders()).find(({name, parentId}) => name === FOLDER && parentId === null);
        const folderId = folder?.id ?? await this.#db.saveFolder({name:FOLDER, parentId:null});
        const id = await this.#db.saveFile(metaData, data, new File([data], `${metaData.title}.mei`, {type:"application/x-mei+xml"}), {folderId});
        await this.#db.updateSheet(id, sheet => {sheet.hash = hash});
    }
}

/**
 * Gemeinsame Probe in der Notenansicht
 */
export class Jam{
    #engine;
    #db;
    #store;
    #elm;
    #bar;
    #room;
    #openHash = null;
    #playId = 0;
    #applying = false;
    #dirty = false;
    #preloading = false;
    #wakeLock = new ScreenWakeLock();
    /** Offenes Session-Fenster, wird bei Änderungen nachgeführt */
    #dialog = null;
    /** Übersicht über den Noten */
    #home = null;

    /**
     * @param {import("../music_engine.js").MusicEngine} engine
     * @param {import("../music_db.js").MusicDB} db_helper
     * @param {{panel:HTMLElement, bar:HTMLElement}} elm
     */
    constructor(engine, db_helper, elm){
        this.#engine = engine;
        this.#db = db_helper;
        this.#store = new SheetStore(db_helper);
        this.#elm = elm;
        this.#bar = new ConcertBar(elm.bar, (index) => this.#room.goTo(index));
    }

    /**
     * Öffnet die Probe, die auf der Hauptseite eröffnet oder gefunden wurde
     * @param {import("./join.js").JamStart} start
     * @returns {Promise<boolean>} false = abgebrochen oder nicht erreichbar
     */
    async open({title="", access, offer}){
        let transport = null;
        try{
            transport = offer ? await this.#showAnswer(offer) : new Transport(access ? {server:new ServerTransport(access)} : {});
            if(!transport) return false;
            this.#room = new JamRoom(transport, {name:localStorage.getItem(NAME_KEY) || t("jam.guest"), title, store:this.#store});
            this.#room.addEventListener("state", () => this.#apply());
            this.#room.addEventListener("status", () => this.#showPanel());
            this.#room.addEventListener("closed", ({detail}) => this.#end(detail));
            await this.#room.open();
        }catch(error){
            console.error(error);
            await transport?.close();
            await userDialog({title:t("jam.title"), content:`<p>${escapeHtml(error.message ?? error)}</p>`, confirmText:t("common.to_overview"), onlyConfirm:true});
            return false;
        }

        this.#engine.options.together = true;
        this.#engine.addEventListener("section", ({detail}) => {
            if(!this.#applying && JSON.stringify(detail) !== JSON.stringify(this.#room.state.section)) this.#room.setSection(detail);
        });
        this.#engine.addEventListener("bpm", ({detail}) => {
            if(!this.#applying) this.#room.setBPM(detail);
        });
        // Beim Auftritt geht es nach dem letzten Takt für alle gleich mit dem nächsten Stück weiter
        this.#engine.addEventListener("finished", () => {
            const {programme} = this.#room.state;
            if(this.#room.isHost && this.#engine.inConcert && this.#engine.mode == "perform" && programme.index < programme.items.length-1) this.#room.goTo(programme.index+1);
        });
        document.body.toggleAttribute("data-jam", true);
        this.#elm.panel.hidden = false;
        this.#elm.panel.addEventListener("click", (e) => this.#click(e.target.closest("[data-action]")?.dataset.action));
        this.#showPanel();
        this.#apply();
        this.#keepAlive();
        const isSilent = await this.#unlockSound();
        if(this.#room.isHost && !this.#room.code) this.#pairNext();
        else if(this.#room.isHost || isSilent) this.#showSession();
        return true;
    }

    /**
     * Safari erlaubt Ton erst nach einem Tipp auf dieser Seite. Beim gemeinsamen Start wäre es dafür zu spät, darum
     * zeigt die Probe dann das Session-Fenster, das man mit einem Tipp schließt.
     * @returns {Promise<boolean>} true = es braucht noch einen Tipp
     */
    async #unlockSound(){
        const {audioCTX} = this.#engine;
        const unlock = () => audioCTX.resume().then(() => document.removeEventListener("click", unlock, true));
        document.addEventListener("click", unlock, true);
        unlock();
        await new Promise(resolve => setTimeout(resolve, 300));
        return audioCTX.state != "running";
    }

    /* ===== Session am Leben halten ===== */

    #keepAlive(){
        const room = this.#room;
        // Geht der Bildschirm aus, reißt auf Tablets die Verbindung ab
        this.#wakeLock.enable();
        reportActivity(() => room.touch());
        window.musicTrackSession = {
            info:() => ({title:room.state.title || t("jam.session"), count:room.state.members.length}),
            show:() => this.#showSession(),
            close:() => this.#hideHome(),
            openSheet:(id) => this.#select({sheetId:id}),
            openConcert:(id) => this.#select({concertId:id}),
            touch:() => room.touch(),
            onChange:null
        };

        // „Zurück“ zeigt die Übersicht, ohne die Seite zu verlassen
        document.querySelector("header a").addEventListener("click", (e) => {
            e.preventDefault();
            this.#showHome();
        });
        const url = room.code && !room.isHost ? `app.html?probe=${room.code}` : "";
        history.pushState(null, "", url);
        window.addEventListener("popstate", this.#onBack);
        window.addEventListener("beforeunload", this.#onUnload);
        window.addEventListener("pagehide", () => room.abandon(), {once:true});
    }

    #onBack = () => {
        history.pushState(null, "");
        this.#showHome();
    };

    /** Nachfragen vom Browser, sonst ist die Session bei einem Neuladen aus Versehen weg */
    #onUnload = (e) => e.preventDefault();

    #showHome(){
        if(this.#home) return;
        this.#home = document.createElement("iframe");
        this.#home.className = "jam-home";
        this.#home.title = t("jam.overview");
        this.#home.src = "index.html";
        document.body.append(this.#home);
    }

    #hideHome(){
        window.musicTrackSession.onChange = null;
        this.#home?.remove();
        this.#home = null;
    }

    /** Zurück zur normalen Hauptseite */
    #exit(){
        window.removeEventListener("popstate", this.#onBack);
        window.removeEventListener("beforeunload", this.#onUnload);
        window.location.replace("index.html");
    }

    /* ===== Knöpfe der Notenansicht ===== */

    start(){
        if(!this.#room.current) return this.#choose();
        this.#room.start(this.#engine.position, this.#countIn);
    }

    get #countIn(){
        return this.#engine.countIn*this.#engine.beat;
    }

    /** Unterbricht bei allen, weiter geht es für alle im selben Takt */
    pause(){
        this.#room.pause(this.#engine.position);
    }

    /**
     * Bewegt den Zeiger bei allen
     * @param {number} measure Index
     */
    seek(measure){
        const running = ["running", "waiting"].includes(this.#engine.options.state);
        this.#room.seek(measure, running ? this.#countIn : null);
    }

    stop(){
        this.#room.stop();
    }

    /** Anderes Tempo für alle. Läuft das Stück, geht es im selben Takt mit neuem Vorzählen weiter. */
    async changeTempo(bpm){
        const engine = this.#engine;
        const {position} = engine;
        const running = ["running", "waiting"].includes(engine.options.state);
        const countIn = this.#countIn*engine.sheetData.options.bpm/bpm;
        await this.#room.setBPM(bpm);
        if(running) await this.#room.start(position, countIn);
    }

    /* ===== Stand vom Raum übernehmen ===== */

    async #apply(){
        this.#showPanel();
        this.#dirty = true;
        if(this.#applying) return;
        this.#applying = true;
        try{
            while(this.#dirty){
                this.#dirty = false;
                await this.#applyOnce();
            }
        }catch(error){
            console.error("Probe:", error);
        }finally{
            this.#applying = false;
        }
        this.#preload();
    }

    async #applyOnce(){
        const {state, current} = this.#room;
        const engine = this.#engine;
        if(!current) return;

        const isPlaying = () => ["running", "waiting"].includes(engine.options.state);
        const isOpen = () => isPlaying() || engine.options.state == "paused";
        if(!state.play.running && isOpen()){
            if(state.play.paused) await engine.pause();
            else await engine.stop();
        }

        if(current.hash !== this.#openHash){
            await engine.stop({review:false});
            this.#hint(t("jam.fetching", {name:current.title}));
            await this.#room.ensure(current.hash);
            // In der Zwischenzeit wurde etwas anderes gewählt
            if(this.#room.current?.hash !== current.hash) return;
            const sheet = await this.#store.find(current.hash);
            await engine.openSheet(sheet.id);
            this.#openHash = current.hash;
            this.#hint("");
            this.#room.setReady(current.hash);
            this.#dirty = true;
            return;
        }

        const bpm = state.bpm ?? engine.sheetData.options.defaultBPM;
        const changed = bpm !== engine.sheetData.options.bpm || JSON.stringify(state.section) !== JSON.stringify(engine.section);
        const starts = state.play.running && state.play.id !== this.#playId;
        // Nach einer Pause und beim Springen läuft derselbe Durchgang weiter
        if(starts && !changed && isPlaying()) await engine.pause();
        if(changed || (starts && !isOpen())){
            await engine.stop({review:false});
            engine.closeReview();
            if(bpm !== engine.sheetData.options.bpm) await engine.setBPM(bpm);
            if(JSON.stringify(state.section) !== JSON.stringify(engine.section)) engine.setSection(state.section);
        }
        if(starts){
            this.#playId = state.play.id;
            this.#hideHome();
            // Das Session-Fenster stünde sonst vor den Noten
            this.#dialog?.close();
            engine.start({startAt:this.#room.toLocal(state.play.startAt), at:state.play.at});
        }else if(!state.play.running && engine.position !== state.play.at) await engine.seek(state.play.at);
    }

    /** Holt die übrigen Stücke vom Konzert schon im Hintergrund */
    async #preload(){
        if(this.#preloading) return;
        this.#preloading = true;
        try{
            for(const {hash} of this.#room.state.programme?.items ?? []) await this.#room.ensure(hash);
        }finally{
            this.#preloading = false;
        }
    }

    #end(reason){
        this.#engine.stop({review:false});
        this.#wakeLock.disable();
        document.querySelectorAll("dialog[open]").forEach(dialog => dialog.remove());
        userDialog({title:t("jam.ended_title"), content:`<p>${escapeHtml(reason)}</p>`, confirmText:t("common.to_overview"), onlyConfirm:true}).then(() => this.#exit());
    }

    /* ===== Anzeige ===== */

    #hint(text){
        this.#elm.panel.querySelector(".jam-hint").textContent = text;
    }

    #showPanel(){
        const {panel} = this.#elm;
        // Die Verbindung meldet sich eventuell schon, bevor alles steht
        if(panel.hidden) return;
        if(!panel.firstElementChild){
            panel.innerHTML = `
                <span class="msr">groups</span>
                <p><strong class="jam-title"></strong><span class="jam-members"></span><span class="jam-hint" role="status"></span></p>
                <div class="jam-actions">
                    <button class="button" data-action="choose"><span class="msr">library_music</span>${t("jam.choose")}</button>
                    <button class="button" data-action="keep" hidden><span class="msr">playlist_add_check</span>${t("jam.keep")}</button>
                    <button class="button" data-action="leave"><span class="msr">logout</span>${t("jam.leave")}</button>
                </div>`;
            document.querySelector(".app_content").toggleAttribute("data-empty", !this.#room.current);
            const button = document.createElement("button");
            button.className = "button";
            button.dataset.shape = "square";
            button.dataset.action = "session";
            button.title = button.ariaLabel = t("jam.session");
            button.innerHTML = `<span class="msr">qr_code_2</span>`;
            button.addEventListener("click", () => this.#showSession());
            document.querySelector("body>header").append(button);
        }
        const {state, code, current} = this.#room;
        const ready = state.members.filter(member => current && member.ready === current.hash).length;
        panel.querySelector(".jam-title").textContent = state.title || t("jam.session");
        panel.querySelector(".jam-members").textContent = [
            code ? t("jam.code_is", {code}) : t("jam.offline"),
            state.members.map(({name}) => name).join(", "),
            current && t("jam.ready", {x:ready, total:state.members.length}),
            this.#connectionText()
        ].filter(Boolean).join(" · ");
        this.#dialog?.show();
        window.musicTrackSession?.onChange?.();
        panel.querySelector(`[data-action="keep"]`).hidden = !state.programme?.name;
        document.querySelector(".app_content").toggleAttribute("data-empty", !current);
        this.#engine.inConcert = Boolean(state.programme?.name);
        this.#bar.show(state.programme?.name ? {name:state.programme.name, titles:state.programme.items.map(({title}) => title), index:state.programme.index} : null);
    }

    #connectionText(){
        const {direct, isHost, state} = this.#room;
        if(!isHost) return direct ? t("jam.direct") : t("jam.via_internet");
        const others = state.members.length - 1;
        return others > 0 ? t("jam.direct_count", {x:Math.min(direct, others), total:others}) : "";
    }

    async #click(action){
        if(action == "choose") await this.#choose();
        if(action == "session") await this.#showSession();
        if(action == "keep") await this.#keepConcert();
        if(action == "leave") await this.#leave();
    }

    async #leave(){
        const {isHost} = this.#room;
        const result = await userDialog({title:isHost ? t("jam.end_title") : t("jam.leave_title"), content:`<p>${isHost ? t("jam.end_text") : t("jam.leave_text")}</p>`, confirmText:isHost ? t("jam.end") : t("jam.leave")});
        if(!result.submit) return;
        this.#wakeLock.disable();
        await this.#engine.stop({review:false});
        await this.#room.leave();
        this.#exit();
    }

    /** Legt das Konzert der Probe auch lokal an */
    async #keepConcert(){
        const {name, items} = this.#room.state.programme;
        const ids = [];
        for(const {hash} of items){
            await this.#room.ensure(hash);
            ids.push((await this.#store.find(hash)).id);
        }
        const old = (await this.#db.getConcerts()).find(concert => concert.name === name);
        await this.#db.saveConcert({...old, name, items:ids});
        showBanner(t("jam.concert_saved", {name:escapeHtml(name)}), "success", 3000);
    }

    async #choose(){
        const [sheets, concerts] = await Promise.all([this.#db.getAllSheetMetadata(), this.#db.getConcerts()]);
        completeTexts(this.#db, sheets);
        const entries = [
            ...concerts.filter(({items}) => items.length > 0).map(({id, name, items}) => ({value:`c${id}`, icon:"queue_music", title:name, info:t("jam.choose_concert", {n:items.length})})),
            ...sheets.sort((a, b) => b.lastUsed - a.lastUsed).map(sheet => ({value:`s${sheet.id}`, icon:"music_note", title:sheet.title, info:composerName(sheet.composer), sheet}))
        ];
        if(entries.length == 0){
            showBanner(t("jam.no_sheets"), "info", 4000);
            return;
        }
        const result = await userDialog({
            title:t("jam.choose_title"),
            content:`
                <div class="jam-choose">
                    <input type="text" inputmode="search" placeholder="${t("common.search")}" aria-label="${t("common.search")}" autocomplete="off">
                    <p>${t("jam.choose_hint")}</p>
                    ${entries.map(({value, icon, title, info}, index) => `
                        <label data-entry="${index}"><input type="radio" name="choice" value="${value}" ${index == 0 ? "checked" : ""}><span class="msr">${icon}</span><span>${escapeHtml(title)}<small>${escapeHtml(info)}</small></span></label>`).join("")}
                </div>`,
            confirmText:t("jam.open_for_all"),
            onInsert:(id) => {
                const dialog = document.getElementById(id);
                dialog.querySelector(`input[type="text"]`).addEventListener("input", (e) => {
                    const {matches, find} = createSearch(e.target.value);
                    dialog.querySelectorAll("[data-entry]").forEach(label => {
                        const {title, sheet} = entries[label.dataset.entry];
                        label.hidden = !(sheet ? find(sheet) : matches(title));
                    });
                });
            }
        });
        if(!result.submit) return;
        const choice = String(result.data.choice);
        const id = Number(choice.slice(1));
        await this.#select(choice.startsWith("c") ? {concertId:id} : {sheetId:id});
    }

    /**
     * Öffnet ein Stück oder Konzert für alle
     * @param {{sheetId?:number, concertId?:number}} param0
     */
    async #select({sheetId, concertId}){
        const concert = concertId === undefined ? null : await this.#db.getConcert(concertId);
        const items = [];
        for(const id of concert?.items ?? [sheetId]) items.push(await this.#store.item(id));
        await this.#room.select({name:concert?.name ?? null, items, index:0});
        this.#hideHome();
    }

    /** Session-Fenster: QR-Code, Code, wer dabei ist und Verlassen */
    async #showSession(){
        if(this.#dialog) return;
        const {code, isHost} = this.#room;
        let next = null;
        await userDialog({
            title:escapeHtml(this.#room.state.title || t("jam.session")),
            content:`
                <div class="jam-invite jam-session">
                    ${code ? `<div class="jam-qr"></div>` : ""}
                    <div class="jam-info">
                    ${code ? `<strong>${code}</strong>` : `<p>${isHost ? t("jam.offline_host") : t("jam.offline_guest")}</p>`}
                    <p class="jam-count" role="status"></p>
                    <div class="jam-session-actions">
                        ${!code && isHost ? `<button type="button" class="button" data-next="pair"><span class="msr">qr_code_2</span>${t("jam.pair")}</button>` : ""}
                        <button type="button" class="button" data-next="leave"><span class="msr">logout</span>${isHost ? t("jam.end_title") : t("jam.leave_title")}</button>
                    </div>
                    </div>
                </div>`,
            confirmText:t("common.done"),
            onlyConfirm:true,
            onInsert:(id) => {
                const dialog = document.getElementById(id);
                this.#dialog = {show:() => {
                    const {members} = this.#room.state;
                    dialog.querySelector(".jam-count").textContent = t("jam.present", {n:members.length, names:members.map(({name}) => name).join(", ")});
                }, close:() => dialog.querySelector(".dialog_submit").click()};
                this.#dialog.show();
                // Mit Escape geschlossen, das meldet userDialog nicht
                dialog.addEventListener("close", () => {this.#dialog = null});
                dialog.addEventListener("click", (e) => {
                    const button = e.target.closest("[data-next]");
                    if(!button) return;
                    next = button.dataset.next;
                    dialog.querySelector(".dialog_submit").click();
                });
                if(code) showQr(dialog.querySelector(".jam-qr"), new URL(`app.html?probe=${code}`, location.href).href, {logo:true});
            }
        });
        this.#dialog = null;
        if(next == "pair") await this.#pairNext();
        if(next == "leave") await this.#leave();
    }

    /**
     * Probenleiter ohne Internet: Code zeigen, Antwort scannen, nächstes Gerät
     */
    async #pairNext(error=""){
        let invite;
        try{
            invite = await this.#room.invite();
        }catch(problem){
            showBanner(escapeHtml(problem.message), "error", 6000);
            return;
        }
        const link = new URL("app.html?probe", location.href);
        link.hash = invite.text;
        const shown = await userDialog({
            title:t("jam.pair"),
            content:`<div class="jam-invite">${error ? `<p class="jam-error">${escapeHtml(error)}</p>` : ""}<p>${t("jam.pair_text")}</p><div class="jam-qr"></div><p><b>1.</b> ${t("jam.pair_step_1")}</p><p><b>2.</b> ${t("jam.pair_step_2")}</p></div>`,
            confirmText:t("jam.scan_answer"),
            onInsert:(id) => showQr(document.getElementById(id).querySelector(".jam-qr"), link.href)
        });
        if(!shown.submit) return invite.cancel();

        const answer = await askScan(t("jam.scan_answer"), (text) => /^a_/.test(text) ? text : null);
        if(!answer) return invite.cancel();
        try{
            await invite.accept(answer);
        }catch(problem){
            invite.cancel();
            return await this.#pairNext(problem.message);
        }
        const next = await userDialog({title:t("jam.paired"), content:`<p>${t("jam.paired_text")}</p>`, confirmText:t("jam.next_device")});
        if(next.submit) await this.#pairNext();
    }

    /**
     * Mitspieler ohne Internet: Antwort zeigen, bis der Probenleiter sie gescannt hat
     * @returns {Promise<Transport|null>} null = abgebrochen
     */
    async #showAnswer(offer){
        const {answer, opened, cancel} = await Transport.answer(offer);
        let transport = null;
        await userDialog({
            title:t("jam.show_answer"),
            content:`<div class="jam-invite"><div class="jam-qr"></div><p>${t("jam.show_answer_text")}</p></div>`,
            confirmText:t("common.cancel"),
            onlyConfirm:true,
            onInsert:(id) => {
                const dialog = document.getElementById(id);
                showQr(dialog.querySelector(".jam-qr"), answer);
                opened.then(result => {
                    transport = result;
                    dialog.querySelector(".dialog_submit").click();
                });
            }
        });
        if(!transport) cancel();
        return transport;
    }
}
