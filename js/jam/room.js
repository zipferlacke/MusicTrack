import {fromBase64, toBase64} from "../native.js";
import {hashText} from "../utils.js";

const HELLO_MS = 8000;
const GONE_MS = 30000;
/** Ohne Antwort auf so viele Lebenszeichen gilt die Verbindung als abgerissen */
const MAX_UNANSWERED = 7;
/** Ohne eine Aktion auf irgendeinem Gerät endet die Session */
const IDLE_MS = 60*60*1000;
const LEAVE_MS = 1500;
const REASONS = {ended:"Die Session wurde beendet.", idle:"Eine Stunde lang ist nichts passiert, deshalb wurde die Session beendet.", lost:"Die Verbindung ist abgerissen."};
const RETRY_MS = 12000;
const COLLECT_MS = 400;
const MAX_SHEET_CHARS = 60_000_000;

/**
 * @typedef {{hash:string, title:string, composer:string}} JamItem
 * @typedef {object} JamState
 * @property {number} rev
 * @property {string} title Name der Session
 * @property {{id:string, name:string, ready:string|null}[]} members ready = Stück, das dieses Gerät offen hat
 * @property {{name:string|null, items:JamItem[], index:number}|null} programme name = Konzert, null = einzelnes Stück
 * @property {{from:number, to:number}|null} section
 * @property {number|null} bpm
 * @property {{id:number, running:boolean, paused:boolean, at:number, startAt:number}} play at = Takt vom Zeiger (Index), startAt in Raumzeit
 */

/**
 * Eine gemeinsame Probe. Der Probenleiter hält den Stand, alle anderen schicken Wünsche an ihn.
 * Bedienen darf jeder. Meldet "state", "status" (Art der Verbindung) und "closed".
 */
export class JamRoom extends EventTarget{
    #transport;
    #store;
    #name;
    #ready = null;
    #seen = new Map();
    #providers = new Map();
    #waiting = new Map();
    #requests = new Map();
    #timer;
    #title;
    #unanswered = 0;
    #active = false;
    #lastAction = Date.now();

    /** @type {JamState} */
    state = {rev:0, title:"", members:[], programme:null, section:null, bpm:null, play:{id:0, running:false, paused:false, at:0, startAt:0}};

    /**
     * @param {object} transport siehe transport.js
     * @param {object} param1
     * @param {string} param1.name Name, den die anderen sehen
     * @param {string} [param1.title] Name der Session, nur beim Eröffnen
     * @param {{load:(hash:string)=>Promise<string|null>, save:(hash:string, data:string)=>Promise<void>}} param1.store Lokale Noten
     */
    constructor(transport, {name, title="", store}){
        super();
        this.#transport = transport;
        this.#name = name;
        this.#title = title;
        this.#store = store;
        transport.onMessage = (message, from) => this.#receive(message, from).catch(error => console.error("Probe:", error));
        transport.onClose = (reason) => this.#closed(reason);
        transport.onStatus = () => this.dispatchEvent(new CustomEvent("status"));
        transport.onLeft = (id) => this.#update(state => {state.members = state.members.filter(member => member.id !== id)});
    }

    get isHost(){
        return this.#transport.isHost;
    }

    get code(){
        return this.#transport.code;
    }

    /** Anzahl der direkten Verbindungen im selben Netz */
    get direct(){
        return this.#transport.direct;
    }

    /** Einladung per QR-Code ohne Internet, siehe Transport.invite */
    invite(){
        return this.#transport.invite();
    }

    get current(){
        const {programme} = this.state;
        return programme?.items[programme.index] ?? null;
    }

    async open(){
        await this.#transport.open();
        if(this.isHost) this.#update(state => {
            state.title = this.#title;
            state.members = [{id:this.#transport.id, name:this.#name, ready:null}];
        });
        const beat = () => {
            if(this.isHost){
                this.#removeGone();
                if(Date.now() - this.#lastAction > IDLE_MS) this.#finish("idle");
                return;
            }
            if(this.#unanswered++ >= MAX_UNANSWERED) return this.#finish("lost");
            this.#send({type:"hello", name:this.#name, ready:this.#ready, active:this.#active});
            this.#active = false;
        };
        beat();
        this.#timer = setInterval(beat, HELLO_MS);
    }

    async leave(reason="ended"){
        clearInterval(this.#timer);
        // Bei abgerissener Verbindung nicht ewig warten
        const sent = this.#send(this.isHost ? {type:"end", reason} : {type:"bye"});
        await Promise.race([sent, new Promise(resolve => setTimeout(resolve, LEAVE_MS))]);
        await this.#transport.close();
    }

    /** Die Seite geht zu */
    abandon(){
        clearInterval(this.#timer);
        this.#transport.abandon();
    }

    /** Von selbst beenden */
    async #finish(reason){
        const left = this.leave(reason);
        this.#closed(REASONS[reason]);
        await left;
    }

    /** Jemand benutzt das Gerät, die Session ist also nicht verlassen */
    touch(){
        this.#active = true;
        if(this.isHost) this.#lastAction = Date.now();
    }

    /** Rechnet Raumzeit in performance.now um */
    toLocal(time){
        return this.#transport.toLocal(time);
    }

    /** Meldet, welches Stück auf diesem Gerät offen ist */
    setReady(hash){
        this.#ready = hash;
        if(this.isHost) this.#member(this.#transport.id, this.#name, hash);
        else this.#send({type:"hello", name:this.#name, ready:hash});
    }

    /* ===== Bedienen (darf jeder) ===== */

    /** @param {{name:string|null, items:JamItem[], index:number}} programme */
    select(programme){
        return this.#command({name:"select", programme});
    }

    goTo(index){
        return this.#command({name:"index", index});
    }

    setSection(section){
        return this.#command({name:"section", section});
    }

    setBPM(bpm){
        return this.#command({name:"bpm", bpm});
    }

    /**
     * @param {number} at Takt, ab dem gespielt wird (Index)
     * @param {number} countIn Dauer vom Vorzählen in ms
     */
    start(at, countIn){
        return this.#command({name:"start", at, countIn});
    }

    /** @param {number} at Takt, in dem unterbrochen wurde (Index) */
    pause(at){
        return this.#command({name:"pause", at});
    }

    /**
     * Zeiger für alle bewegen
     * @param {number} at Takt (Index)
     * @param {number|null} countIn Dauer vom Vorzählen in ms, wenn es dort gleich weitergehen soll
     */
    seek(at, countIn=null){
        return this.#command({name:"seek", at, countIn});
    }

    stop(){
        return this.#command({name:"stop"});
    }

    async #command(command){
        if(this.isHost) this.#apply(command, this.#transport.id);
        else await this.#send({type:"command", command}, [this.#transport.hostId]);
    }

    /** Nur beim Probenleiter */
    #apply(command, from){
        const isItem = (item) => typeof item?.hash == "string" && /^[0-9a-f]{64}$/.test(item.hash);
        const isMeasure = (at) => Number.isInteger(at) && at >= 0 && at < 100_000;
        const stop = (state) => {state.play = {...state.play, running:false, paused:false, at:state.section?.from ?? 0}};
        const start = (state, at, duration) => {
            const countIn = Math.min(Math.max(Number(duration) || 2000, 300), 20_000);
            const lead = Math.max(countIn + 700, this.#transport.minLead);
            state.play = {id:state.play.id + 1, running:true, paused:false, at, startAt:this.#transport.now() + lead};
        };
        this.#update(state => {
            switch(command.name){
                case "select": {
                    const {name, items, index} = command.programme ?? {};
                    if(!Array.isArray(items) || items.length == 0 || !items.every(isItem)) return;
                    for(const {hash} of items) this.#providers.set(hash, from);
                    state.programme = {
                        name:name ? String(name).slice(0, 80) : null,
                        items:items.slice(0, 200).map(({hash, title, composer}) => ({hash, title:String(title ?? "").slice(0, 200), composer:String(composer ?? "").slice(0, 200)})),
                        index:items[index] ? index : 0
                    };
                    state.section = null;
                    state.bpm = null;
                    stop(state);
                    break;
                }
                case "index":
                    if(!state.programme?.items[command.index]) return;
                    state.programme = {...state.programme, index:command.index};
                    state.section = null;
                    state.bpm = null;
                    stop(state);
                    break;
                case "section": {
                    const {from:first, to:last} = command.section ?? {};
                    state.section = Number.isInteger(first) && Number.isInteger(last) && first >= 0 && last >= first ? {from:first, to:last} : null;
                    stop(state);
                    break;
                }
                case "bpm":
                    if(!(command.bpm > 0 && command.bpm < 1000)) return;
                    state.bpm = command.bpm;
                    stop(state);
                    break;
                case "start":
                    if(!state.programme || !isMeasure(command.at)) return;
                    start(state, command.at, command.countIn);
                    break;
                case "pause":
                    if(!state.play.running || !isMeasure(command.at)) return;
                    state.play = {...state.play, running:false, paused:true, at:command.at};
                    break;
                case "seek":
                    if(!state.programme || !isMeasure(command.at)) return;
                    if(command.countIn) start(state, command.at, command.countIn);
                    else state.play = {...state.play, running:false, at:command.at};
                    break;
                case "stop":
                    stop(state);
                    break;
            }
        });
    }

    #update(change){
        const state = structuredClone(this.state);
        change(state);
        state.rev++;
        this.state = state;
        this.#send({type:"state", state});
        this.dispatchEvent(new CustomEvent("state", {detail:state}));
    }

    #member(id, name, ready){
        this.#seen.set(id, performance.now());
        const entry = {id, name:String(name ?? "").slice(0, 40) || "Gast", ready:ready ?? null};
        const old = this.state.members.find(member => member.id === id);
        if(old && old.name === entry.name && old.ready === entry.ready) return;
        this.#update(state => {state.members = old ? state.members.map(member => member.id === id ? entry : member) : [...state.members, entry]});
    }

    #removeGone(){
        const limit = performance.now() - GONE_MS;
        const gone = this.state.members.filter(({id}) => id !== this.#transport.id && (this.#seen.get(id) ?? 0) < limit).map(({id}) => id);
        if(gone.length > 0) this.#update(state => {state.members = state.members.filter(({id}) => !gone.includes(id))});
    }

    /* ===== Nachrichten ===== */

    #send(message, only=null){
        return this.#transport.send(message, only).catch(error => console.warn("Probe, nicht gesendet:", message.type, error));
    }

    #closed(reason){
        clearInterval(this.#timer);
        this.dispatchEvent(new CustomEvent("closed", {detail:reason}));
    }

    async #receive(message, from){
        if(message.type == "need") return await this.#serve(message.hash, from);
        if(message.type == "sheet") return await this.#acceptSheet(message);

        if(this.isHost){
            if(message.type != "hello" || message.active) this.#lastAction = Date.now();
            if(message.type == "hello") {
                const known = this.state.members.some(({id}) => id === from);
                this.#member(from, message.name, message.ready);
                // Wer wieder da ist, braucht den Stand auch dann, wenn sich nichts geändert hat
                if(known) this.#send({type:"state", state:this.state}, [from]);
            }
            if(message.type == "command") this.#apply(message.command ?? {}, from);
            if(message.type == "bye") this.#update(state => {state.members = state.members.filter(({id}) => id !== from)});
            return;
        }
        if(from !== this.#transport.hostId) return;
        this.#unanswered = 0;
        if(message.type == "state" && message.state.rev >= this.state.rev){
            const changed = message.state.rev > this.state.rev;
            this.state = message.state;
            if(changed) this.dispatchEvent(new CustomEvent("state", {detail:this.state}));
        }
        if(message.type == "end"){
            await this.#transport.close();
            this.#closed(REASONS[message.reason] ?? REASONS.ended);
        }
    }

    /* ===== Noten austeilen ===== */

    /**
     * Sorgt dafür, dass ein Stück lokal vorhanden ist
     * @param {string} hash
     * @returns {Promise<void>}
     */
    async ensure(hash){
        if(await this.#store.load(hash)) return;
        if(!this.#waiting.has(hash)){
            let resolve;
            const promise = new Promise(done => {resolve = done});
            const ask = () => {
                const provider = this.isHost ? this.#providers.get(hash) : this.#transport.hostId;
                if(provider && provider !== this.#transport.id) this.#send({type:"need", hash}, [provider]);
            };
            this.#waiting.set(hash, {promise, resolve, timer:setInterval(ask, RETRY_MS)});
            ask();
        }
        await this.#waiting.get(hash).promise;
    }

    /** Sammelt Anfragen kurz, damit eine Datei nur einmal für alle rausgeht */
    async #serve(hash, from){
        if(typeof hash != "string") return;
        if(this.#requests.has(hash)){
            this.#requests.get(hash).add(from);
            return;
        }
        this.#requests.set(hash, new Set([from]));
        await new Promise(resolve => setTimeout(resolve, COLLECT_MS));
        if(this.isHost && this.state.programme?.items.some(item => item.hash === hash)) await this.ensure(hash);
        const data = await this.#store.load(hash);
        const only = [...this.#requests.get(hash)];
        this.#requests.delete(hash);
        if(data) await this.#send({type:"sheet", hash, data:await pack(data)}, only);
    }

    async #acceptSheet({hash, data}){
        const waiting = this.#waiting.get(hash);
        if(!waiting) return;
        const text = await unpack(data);
        // Nur annehmen, was wirklich angefragt wurde
        if(await hashText(text) !== hash) return;
        if(!this.#waiting.delete(hash)) return;
        clearInterval(waiting.timer);
        await this.#store.save(hash, text);
        waiting.resolve();
    }
}

async function pack(text){
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
    return toBase64(new Uint8Array(await new Response(stream).arrayBuffer()));
}

async function unpack(data){
    const reader = new Blob([fromBase64(data)]).stream().pipeThrough(new DecompressionStream("gzip")).pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    for(;;){
        const {done, value} = await reader.read();
        if(done) return text;
        text += value;
        if(text.length > MAX_SHEET_CHARS){
            await reader.cancel();
            throw new Error("Datei ist zu groß");
        }
    }
}
