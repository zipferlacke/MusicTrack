import {userDialog} from "/wuefl-libs/userDialog/userDialog.js";
import {showBanner} from "/wuefl-libs/banner/banner.js";
import {ConcertBar} from "../concert_bar.js";
import {FileHelper} from "../music_metadata_extender.js";
import {escapeHtml, hashText, searchable} from "../utils.js";
import {ScreenWakeLock} from "../wake_lock.js";
import {hasWebRTC} from "./peer.js";
import {scanQr, showQr} from "./qr.js";
import {JamRoom} from "./room.js";
import {ServerTransport} from "./server_transport.js";
import {reportActivity} from "./session.js";
import {Transport} from "./transport.js";

const NAME_KEY = "musictrack-jam-name";
const FOLDER = "Proben";

/**
 * Lokale Noten, gefunden über ihre Prüfsumme
 */
class SheetStore{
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

    async save(hash, data){
        const metaData = new FileHelper().extendMetaDataMEI(data);
        const folder = (await this.#db.getFolders()).find(({name, parentId}) => name === FOLDER && parentId === null);
        const folderId = folder?.id ?? await this.#db.saveFolder({name:FOLDER, parentId:null});
        const id = await this.#db.saveFile(metaData, data, {name:`${metaData.title}.mei`, type:"application/x-mei+xml"}, {folderId});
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
    /** Name der Session beim Eröffnen */
    #title = "";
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
     * Öffnet eine Probe oder tritt einer bei
     * @param {string} [code] Raumcode aus einem Einladungslink
     * @returns {Promise<boolean>} false = abgebrochen
     */
    async open(code=""){
        const transport = await this.#askTransport(code);
        if(!transport) return false;

        // Der Tipp auf den Knopf erlaubt den Ton. Später, beim gemeinsamen Start, wäre es zu spät.
        await this.#engine.audioCTX.resume();
        this.#room = new JamRoom(transport, {name:localStorage.getItem(NAME_KEY) || "Gast", title:this.#title, store:this.#store});
        this.#room.addEventListener("state", () => this.#apply());
        this.#room.addEventListener("status", () => this.#showPanel());
        this.#room.addEventListener("closed", ({detail}) => this.#end(detail));
        try{
            await this.#room.open();
        }catch(error){
            console.error(error);
            await transport.close();
            showBanner(escapeHtml(error.message ?? error), "error", 6000);
            return await this.open(code);
        }

        this.#engine.options.together = true;
        this.#engine.addEventListener("section", ({detail}) => {
            if(!this.#applying && JSON.stringify(detail) !== JSON.stringify(this.#room.state.section)) this.#room.setSection(detail);
        });
        this.#engine.addEventListener("bpm", ({detail}) => {
            if(!this.#applying) this.#room.setBPM(detail);
        });
        document.body.toggleAttribute("data-jam", true);
        this.#elm.panel.hidden = false;
        this.#elm.panel.addEventListener("click", (e) => this.#click(e.target.closest("[data-action]")?.dataset.action));
        this.#showPanel();
        this.#apply();
        this.#keepAlive();
        if(this.#room.isHost) this.#room.code ? this.#showSession() : this.#pairNext();
        return true;
    }

    /* ===== Session am Leben halten ===== */

    #keepAlive(){
        const room = this.#room;
        // Geht der Bildschirm aus, reißt auf Tablets die Verbindung ab
        this.#wakeLock.enable();
        reportActivity(() => room.touch());
        window.musicTrackSession = {
            info:() => ({title:room.state.title || "Session", count:room.state.members.length}),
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
        this.#home.title = "Übersicht";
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
            this.#hint(`„${current.title}“ wird geholt …`);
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
        userDialog({title:"Session beendet", content:`<p>${escapeHtml(reason)}</p>`, confirmText:"Zur Übersicht", onlyConfirm:true}).then(() => this.#exit());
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
                    <button class="button" data-action="choose"><span class="msr">library_music</span>Stück oder Konzert</button>
                    <button class="button" data-action="keep" hidden><span class="msr">playlist_add_check</span>Konzert behalten</button>
                    <button class="button" data-action="session"><span class="msr">qr_code_2</span>Session</button>
                    <button class="button" data-action="leave"><span class="msr">logout</span>Verlassen</button>
                </div>`;
            document.querySelector(".app_content").toggleAttribute("data-empty", !this.#room.current);
        }
        const {state, code, current} = this.#room;
        const ready = state.members.filter(member => current && member.ready === current.hash).length;
        panel.querySelector(".jam-title").textContent = state.title || "Session";
        panel.querySelector(".jam-members").textContent = `${code ? `Code ${code}` : "Ohne Internet"} · ${state.members.map(({name}) => name).join(", ")}${current ? ` · ${ready} von ${state.members.length} bereit` : ""}${this.#connectionText()}`;
        this.#dialog?.show();
        window.musicTrackSession?.onChange?.();
        panel.querySelector(`[data-action="keep"]`).hidden = !state.programme?.name;
        document.querySelector(".app_content").toggleAttribute("data-empty", !current);
        this.#bar.show(state.programme?.name ? {name:state.programme.name, titles:state.programme.items.map(({title}) => title), index:state.programme.index} : null);
    }

    #connectionText(){
        const {direct, isHost, state} = this.#room;
        if(!isHost) return direct ? " · direkt verbunden" : " · über das Internet";
        const others = state.members.length - 1;
        return others > 0 ? ` · ${Math.min(direct, others)} von ${others} direkt verbunden` : "";
    }

    async #click(action){
        if(action == "choose") await this.#choose();
        if(action == "session") await this.#showSession();
        if(action == "keep") await this.#keepConcert();
        if(action == "leave") await this.#leave();
    }

    async #leave(){
        const {isHost} = this.#room;
        const result = await userDialog({title:isHost ? "Session beenden" : "Session verlassen", content:`<p>${isHost ? "Du hast die Session eröffnet, sie endet damit für alle." : "Die anderen proben weiter."}</p>`, confirmText:isHost ? "Beenden" : "Verlassen"});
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
        showBanner(`Konzert „${escapeHtml(name)}“ gespeichert.`, "success", 3000);
    }

    async #choose(){
        const [sheets, concerts] = await Promise.all([this.#db.getAllSheetMetadata(), this.#db.getConcerts()]);
        const entries = [
            ...concerts.filter(({items}) => items.length > 0).map(({id, name, items}) => ({value:`c${id}`, icon:"queue_music", title:name, info:`Konzert, ${items.length} Stücke`})),
            ...sheets.sort((a, b) => b.lastUsed - a.lastUsed).map(({id, title, composer}) => ({value:`s${id}`, icon:"music_note", title, info:composer}))
        ];
        if(entries.length == 0){
            showBanner("Auf diesem Gerät liegen noch keine Noten.", "info", 4000);
            return;
        }
        const result = await userDialog({
            title:"Was wird geprobt?",
            content:`
                <div class="jam-choose">
                    <input type="text" inputmode="search" placeholder="Suchen" aria-label="Suchen" autocomplete="off">
                    <p>Wer die Noten nicht hat, bekommt sie automatisch.</p>
                    ${entries.map(({value, icon, title, info}, index) => `
                        <label data-search="${escapeHtml(searchable(`${title} ${info}`))}"><input type="radio" name="choice" value="${value}" ${index == 0 ? "checked" : ""}><span class="msr">${icon}</span><span>${escapeHtml(title)}<small>${escapeHtml(info)}</small></span></label>`).join("")}
                </div>`,
            confirmText:"Für alle öffnen",
            onInsert:(id) => {
                const dialog = document.getElementById(id);
                dialog.querySelector(`input[type="text"]`).addEventListener("input", (e) => {
                    const words = searchable(e.target.value).split(/\s+/).filter(Boolean);
                    dialog.querySelectorAll("[data-search]").forEach(label => {label.hidden = !words.every(word => label.dataset.search.includes(word))});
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
            title:escapeHtml(this.#room.state.title || "Session"),
            content:`
                <div class="jam-invite">
                    ${code ? `<div class="jam-qr"></div><strong>${code}</strong>` : `<p>Session ohne Internet. ${isHost ? "Neue Geräte koppelst du einzeln per QR-Code." : "Neue Geräte koppelt, wer die Session eröffnet hat."}</p>`}
                    <p class="jam-count" role="status"></p>
                    <div class="jam-session-actions">
                        ${!code && isHost ? `<button type="button" class="button" data-next="pair"><span class="msr">qr_code_2</span>Gerät koppeln</button>` : ""}
                        <button type="button" class="button" data-next="leave"><span class="msr">logout</span>${isHost ? "Session beenden" : "Session verlassen"}</button>
                    </div>
                </div>`,
            confirmText:"Fertig",
            onlyConfirm:true,
            onInsert:(id) => {
                const dialog = document.getElementById(id);
                this.#dialog = {show:() => {
                    const {members} = this.#room.state;
                    dialog.querySelector(".jam-count").textContent = `${members.length} dabei: ${members.map(({name}) => name).join(", ")}`;
                }};
                this.#dialog.show();
                // Mit Escape geschlossen, das meldet userDialog nicht
                dialog.addEventListener("close", () => {this.#dialog = null});
                dialog.addEventListener("click", (e) => {
                    const button = e.target.closest("[data-next]");
                    if(!button) return;
                    next = button.dataset.next;
                    dialog.querySelector(".dialog_submit").click();
                });
                if(code) showQr(dialog.querySelector(".jam-qr"), new URL(`app.html?probe=${code}`, location.href).href);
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
            title:"Gerät koppeln",
            content:`<div class="jam-invite">${error ? `<p class="jam-error">${escapeHtml(error)}</p>` : ""}<p>Kein Internet: Alle müssen im selben WLAN oder Hotspot sein, jedes Gerät wird einzeln gekoppelt.</p><div class="jam-qr"></div><p><b>1.</b> Das andere Gerät tippt auf „Gemeinsame Probe“, dann auf die Kamera, und scannt diesen Code.</p><p><b>2.</b> Danach zeigt es selbst einen Code. Den scannst du mit „Antwort scannen“.</p></div>`,
            confirmText:"Antwort scannen",
            onInsert:(id) => showQr(document.getElementById(id).querySelector(".jam-qr"), link.href)
        });
        if(!shown.submit) return invite.cancel();

        const answer = await this.#askScan("Antwort scannen", (text) => /^a_/.test(text) ? text : null);
        if(!answer) return invite.cancel();
        try{
            await invite.accept(answer);
        }catch(problem){
            invite.cancel();
            return await this.#pairNext(problem.message);
        }
        const next = await userDialog({title:"Verbunden", content:"<p>Das Gerät ist dabei. Soll noch eins dazukommen?</p>", confirmText:"Nächstes Gerät"});
        if(next.submit) await this.#pairNext();
    }

    /**
     * Kamera öffnen, bis ein passender Code im Bild ist
     * @param {string} title
     * @param {(text:string)=>string|null} pick Holt das Gesuchte aus dem Code, null = passt nicht
     * @returns {Promise<string|null>} null = abgebrochen
     */
    async #askScan(title, pick){
        let found = null;
        let stop = () => {};
        let done = false;
        await userDialog({
            title,
            content:`<div class="jam-invite"><video class="jam-camera" muted playsinline></video><p class="jam-scan-hint" role="status">Kamera auf den QR-Code halten.</p></div>`,
            confirmText:"Abbrechen",
            onlyConfirm:true,
            onInsert:async (id) => {
                const dialog = document.getElementById(id);
                const hint = dialog.querySelector(".jam-scan-hint");
                try{
                    stop = await scanQr(dialog.querySelector("video"), (text) => {
                        found = pick(text);
                        if(found) dialog.querySelector(".dialog_submit").click();
                        else hint.textContent = "Dieser Code passt hier nicht.";
                        return Boolean(found);
                    });
                    // Schon abgebrochen, während die Kamera noch startete
                    if(done) stop();
                }catch(problem){
                    hint.textContent = problem.message;
                }
            }
        });
        done = true;
        stop();
        return found;
    }

    /* ===== Eröffnen und beitreten ===== */

    /**
     * Einladungen erkennen: Link mit Raumcode, Link mit Verbindungsdaten oder der Code allein
     * @param {string} text
     * @returns {string|null}
     */
    #readInvitation(text){
        const direct = text.match(/(?:^|#)(o_[^#\s]+)$/)?.[1];
        if(direct) return direct;
        const code = (text.match(/[?&]probe=([A-Za-z0-9]{6})(?:[&#]|$)/)?.[1] ?? text).toUpperCase().replace(/[^A-Z0-9]/g, "");
        return /^[A-Z2-9]{6}$/.test(code) ? code : null;
    }

    /**
     * @param {string} code
     * @param {string} [error]
     * @param {"join"|"create"} [mode]
     */
    async #askTransport(code, error="", mode="join"){
        let scan = false;
        const result = await userDialog({
            title:"Gemeinsame Probe",
            content:`
                <div class="jam-start">
                    <div class="jam-switch" role="radiogroup" aria-label="Beitreten oder eröffnen">
                        <label><input type="radio" name="mode" value="join" ${mode == "join" ? "checked" : ""}>Beitreten</label>
                        <label><input type="radio" name="mode" value="create" ${mode == "create" ? "checked" : ""}>Eröffnen</label>
                    </div>
                    ${error ? `<p class="jam-error">${escapeHtml(error)}</p>` : ""}
                    <div class="jam-code" data-mode="join">
                        <label>Code <input type="text" name="code" value="${escapeHtml(code.startsWith("o_") ? "" : code)}" maxlength="7" autocapitalize="characters" autocomplete="off" spellcheck="false"></label>
                        <button type="button" class="button jam-scan" data-shape="square" aria-label="QR-Code scannen" title="QR-Code scannen"><span class="msr">photo_camera</span></button>
                    </div>
                    <label data-mode="create">Name der Session <input type="text" name="title" maxlength="60" value="${escapeHtml(this.#title)}" placeholder="Probe" autocomplete="off"></label>
                    <label>Dein Name <input type="text" name="name" maxlength="40" value="${escapeHtml(localStorage.getItem(NAME_KEY))}" placeholder="z. B. Anna, Flöte"></label>
                </div>`,
            confirmText:"Beitreten",
            onInsert:(id) => {
                const dialog = document.getElementById(id);
                const show = () => {
                    mode = dialog.querySelector(`[name="mode"]:checked`).value;
                    dialog.querySelectorAll("[data-mode]").forEach(elm => {elm.hidden = elm.dataset.mode != mode});
                    dialog.querySelector(".dialog_submit").textContent = mode == "join" ? "Beitreten" : "Eröffnen";
                };
                dialog.querySelector(".jam-switch").addEventListener("change", show);
                dialog.querySelector(".jam-scan").addEventListener("click", () => {
                    scan = true;
                    dialog.querySelector(".dialog_submit").click();
                });
                show();
            },
            onSubmit:(id) => {
                // Direkt aus dem Feld: userDialog macht aus dem Code „234567“ sonst eine Zahl
                const form = new FormData(document.getElementById(id).querySelector("form"));
                const text = (name) => String(form.get(name) ?? "").trim();
                if(text("code") || !code.startsWith("o_")) code = text("code");
                this.#title = text("title");
                localStorage.setItem(NAME_KEY, text("name"));
            }
        });
        if(!result.submit) return null;
        try{
            if(mode == "create"){
                this.#title ||= "Probe";
                try{
                    return new Transport({server:await ServerTransport.create()});
                }catch(problem){
                    // Ohne Server gibt es keinen kurzen Code, dann werden die Geräte einzeln per QR-Code gekoppelt
                    if(!hasWebRTC()) throw problem;
                    console.info("Session ohne Internet:", problem);
                    return new Transport();
                }
            }
            if(scan){
                code = await this.#askScan("QR-Code scannen", (text) => this.#readInvitation(text)) ?? "";
                if(!code) return await this.#askTransport("");
            }
            if(!code) throw new Error("Bitte den Code eingeben oder mit der Kamera scannen.");
            const invitation = this.#readInvitation(code);
            if(!invitation) throw new Error("Der Code hat sechs Zeichen, zum Beispiel ABC234.");
            if(!invitation.startsWith("o_")) return new Transport({server:await ServerTransport.join(invitation)});
            return await this.#showAnswer(invitation) ?? await this.#askTransport("");
        }catch(problem){
            // Eine benutzte Einladung ohne Internet gilt nicht noch einmal
            return await this.#askTransport(code.startsWith("o_") ? "" : code, String(problem.message ?? problem), mode);
        }
    }

    /**
     * Mitspieler ohne Internet: Antwort zeigen, bis der Probenleiter sie gescannt hat
     * @returns {Promise<Transport|null>} null = abgebrochen
     */
    async #showAnswer(offer){
        if(!hasWebRTC()) throw new Error("Ohne Internet geht es in dieser App nicht, bitte Chrome oder Safari nehmen.");
        const {answer, opened, cancel} = await Transport.answer(offer);
        let transport = null;
        await userDialog({
            title:"Diesen Code zeigen",
            content:`<div class="jam-invite"><div class="jam-qr"></div><p>Der Probenleiter tippt auf „Antwort scannen“ und hält die Kamera hierauf. Danach geht es von selbst weiter.</p></div>`,
            confirmText:"Abbrechen",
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
