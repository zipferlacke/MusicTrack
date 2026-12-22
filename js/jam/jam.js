import {userDialog} from "/wuefl-libs/userDialog/userDialog.js";
import {showBanner} from "/wuefl-libs/banner/banner.js";
import {ConcertBar} from "../concert_bar.js";
import {FileHelper} from "../music_metadata_extender.js";
import {escapeHtml, hashText, searchable} from "../utils.js";
import {hasWebRTC} from "./peer.js";
import {scanQr, showQr} from "./qr.js";
import {JamRoom} from "./room.js";
import {ServerTransport} from "./server_transport.js";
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
        this.#room = new JamRoom(transport, {name:localStorage.getItem(NAME_KEY) || "Gast", store:this.#store});
        this.#room.addEventListener("state", () => this.#apply());
        this.#room.addEventListener("status", () => {if(this.#elm.panel.firstElementChild) this.#showPanel()});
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
        return true;
    }

    /* ===== Knöpfe der Notenansicht ===== */

    start(){
        if(!this.#room.current) return this.#choose();
        this.#room.start(this.#engine.beat);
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

        if(!state.play.running && ["running", "waiting", "paused"].includes(engine.options.state)) await engine.stop();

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
        if(changed || (state.play.running && state.play.id !== this.#playId)){
            await engine.stop({review:false});
            engine.closeReview();
            if(bpm !== engine.sheetData.options.bpm) await engine.setBPM(bpm);
            if(JSON.stringify(state.section) !== JSON.stringify(engine.section)) engine.setSection(state.section);
        }
        if(state.play.running && state.play.id !== this.#playId){
            this.#playId = state.play.id;
            engine.start({startAt:this.#room.toLocal(state.play.startAt)});
        }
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
        userDialog({title:"Gemeinsame Probe", content:`<p>${escapeHtml(reason)}</p>`, confirmText:"Zur Übersicht", onlyConfirm:true}).then(() => {window.location.href = "index.html"});
    }

    /* ===== Anzeige ===== */

    #hint(text){
        this.#elm.panel.querySelector(".jam-hint").textContent = text;
    }

    #showPanel(){
        const {panel} = this.#elm;
        if(!panel.firstElementChild){
            panel.innerHTML = `
                <span class="msr">groups</span>
                <p><strong class="jam-title"></strong><span class="jam-members"></span><span class="jam-hint" role="status"></span></p>
                <div class="jam-actions">
                    <button class="button" data-action="choose"><span class="msr">library_music</span>Stück oder Konzert</button>
                    <button class="button" data-action="keep" hidden><span class="msr">playlist_add_check</span>Konzert behalten</button>
                    <button class="button" data-action="invite"><span class="msr">qr_code_2</span>Einladen</button>
                    <button class="button" data-action="leave"><span class="msr">logout</span>Verlassen</button>
                </div>`;
            document.querySelector(".app_content").toggleAttribute("data-empty", !this.#room.current);
        }
        const {state, code, current} = this.#room;
        const ready = state.members.filter(member => current && member.ready === current.hash).length;
        panel.querySelector(".jam-title").textContent = code ? `Probe ${code}` : "Probe ohne Internet";
        panel.querySelector(".jam-members").textContent = `${state.members.map(({name}) => name).join(", ")}${current ? ` · ${ready} von ${state.members.length} bereit` : ""}${this.#connectionText()}`;
        // Ohne Raumcode kann nur der Probenleiter koppeln
        panel.querySelector(`[data-action="invite"]`).hidden = !code && !this.#room.isHost;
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
        if(action == "invite") await this.#invite();
        if(action == "keep") await this.#keepConcert();
        if(action == "leave"){
            const result = await userDialog({title:"Probe verlassen", content:`<p>${this.#room.isHost ? "Damit endet die Probe für alle." : "Die anderen proben weiter."}</p>`, confirmText:"Verlassen"});
            if(!result.submit) return;
            await this.#engine.stop({review:false});
            await this.#room.leave();
            window.location.href = "index.html";
        }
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
        const concert = choice.startsWith("c") ? concerts.find(concert => concert.id === id) : null;
        const items = [];
        for(const sheetId of concert ? concert.items : [id]) items.push(await this.#store.item(sheetId));
        await this.#room.select({name:concert?.name ?? null, items, index:0});
    }

    async #invite(){
        if(!this.#room.code) return await this.#pairNext();
        await userDialog({
            title:"Einladen",
            content:`<div class="jam-invite"><div class="jam-qr"></div><p>Code</p><strong>${this.#room.code}</strong><p>QR-Code scannen oder in MusicTrack unter „Gemeinsame Probe“ den Code eingeben.</p></div>`,
            confirmText:"Fertig",
            onlyConfirm:true,
            onInsert:(id) => showQr(document.getElementById(id).querySelector(".jam-qr"), new URL(`app.html?probe=${this.#room.code}`, location.href).href)
        });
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
            content:`<div class="jam-invite">${error ? `<p class="jam-error">${escapeHtml(error)}</p>` : ""}<div class="jam-qr"></div><p><b>1.</b> Das andere Gerät scannt diesen Code unter „Gemeinsame Probe“, „Beitreten“.</p><p><b>2.</b> Danach zeigt es selbst einen Code. Den scannst du mit „Antwort scannen“.</p></div>`,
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
                        else hint.textContent = "Dieser Code gehört nicht zu dieser Probe.";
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

    async #askTransport(code, error=""){
        const local = hasWebRTC();
        const ways = [
            {value:"host", icon:"add_circle", title:"Probe eröffnen", info:"Die anderen kommen mit Code oder QR-Code dazu"},
            {value:"join", icon:"login", title:"Beitreten", info:"Code eingeben oder QR-Code scannen"},
            {value:"host-local", icon:"wifi_off", title:"Probe eröffnen, ganz ohne Internet", info:local ? "Alle im selben WLAN oder Hotspot, Geräte einzeln per QR-Code koppeln" : "Geht in dieser App nicht, bitte Chrome oder Safari nehmen", off:!local},
        ];
        const checked = code ? "join" : "host";
        let scan = false;
        const result = await userDialog({
            title:"Gemeinsame Probe",
            content:`
                <div class="jam-choose">
                    ${error ? `<p class="jam-error">${escapeHtml(error)}</p>` : ""}
                    <label class="jam-field">Dein Name <input type="text" name="name" maxlength="40" value="${escapeHtml(localStorage.getItem(NAME_KEY))}" placeholder="z. B. Anna, Flöte"></label>
                    ${ways.map(({value, icon, title, info, off}) => `
                        <label><input type="radio" name="way" value="${value}" ${value == checked ? "checked" : ""} ${off ? "disabled" : ""}><span class="msr">${icon}</span><span>${title}<small>${info}</small></span></label>`).join("")}
                    <div class="jam-join">
                        <label class="jam-field">Code <input type="text" name="code" value="${escapeHtml(code.startsWith("o_") ? "" : code)}" maxlength="7" autocapitalize="characters" autocomplete="off" spellcheck="false"></label>
                        <button type="button" class="button jam-scan"><span class="msr">qr_code_scanner</span>QR-Code scannen</button>
                    </div>
                </div>`,
            confirmText:"Weiter",
            onInsert:(id) => {
                const dialog = document.getElementById(id);
                const show = () => {dialog.querySelector(".jam-join").hidden = dialog.querySelector(`[name="way"]:checked`).value != "join"};
                dialog.addEventListener("change", show);
                dialog.querySelector(".jam-scan").addEventListener("click", () => {
                    scan = true;
                    dialog.querySelector(".dialog_submit").click();
                });
                show();
            },
            onSubmit:(id) => {
                // Direkt aus dem Feld: userDialog macht aus dem Code „234567“ sonst eine Zahl
                const form = new FormData(document.getElementById(id).querySelector("form"));
                const typed = String(form.get("code") ?? "").trim();
                if(typed) code = typed;
                localStorage.setItem(NAME_KEY, String(form.get("name") ?? "").trim());
            }
        });
        if(!result.submit) return null;
        try{
            if(result.data.way == "host") return new Transport({server:await ServerTransport.create()});
            if(result.data.way == "host-local") return new Transport();

            if(scan || !code){
                code = await this.#askScan("Einladung scannen", (text) => this.#readInvitation(text)) ?? "";
                if(!code) return await this.#askTransport("");
            }
            const invitation = this.#readInvitation(code);
            if(!invitation) throw new Error("Der Code hat sechs Zeichen, zum Beispiel ABC234.");
            if(!invitation.startsWith("o_")) return new Transport({server:await ServerTransport.join(invitation)});
            return await this.#showAnswer(invitation) ?? await this.#askTransport("");
        }catch(problem){
            // Eine benutzte Einladung ohne Internet gilt nicht noch einmal
            return await this.#askTransport(code.startsWith("o_") ? "" : code, String(problem.message ?? problem));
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
