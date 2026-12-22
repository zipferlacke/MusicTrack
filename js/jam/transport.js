import {RoomClock} from "./clock.js";
import {Peer, decodeSignal, hasWebRTC, withLocalAddress} from "./peer.js";

const CONNECT_MS = 12000;
const RETRY_MS = 30000;
/** Danach steht fest, dass die Geräte in verschiedenen Netzen sind */
const MAX_TRIES = 3;
const SILENT_MS = 60000;
/** Vorlauf vor dem Start, damit die Nachricht überall rechtzeitig ankommt */
const LEAD_DIRECT = 1200;
const LEAD_SERVER = 3500;

const randomId = () => crypto.randomUUID().replaceAll("-", "").slice(0, 12);

/**
 * Verbindet alle Geräte einer Probe mit dem Probenleiter, im selben Netz direkt über WebRTC.
 *
 * Mit Raumcode hilft der Server beim Verbinden und springt ein, wo es direkt nicht geht
 * (anderes Netz, gesperrtes WLAN). Ohne Server koppelt man die Geräte per QR-Code.
 */
export class Transport{
    #server;
    /** Bleibt, auch wenn der Server ausfällt, sonst springt die Zeit */
    #serverClock;
    #closed = false;
    /** Direkte Verbindungen. Beim Probenleiter eine je Mitspieler, sonst nur eine. @type {Map<string, Peer>} */
    #peers = new Map();
    /** Nur Probenleiter: Mitspieler, die über den Server laufen, mit letztem Lebenszeichen */
    #viaServer = new Map();
    #clock = new RoomClock();
    #pingTimer = null;
    #retryTimer = null;
    #tries = 0;

    onMessage = () => {};
    onClose = () => {};
    /** Ein Mitspieler ist weg */
    onLeft = () => {};
    /** Art der Verbindung hat sich geändert */
    onStatus = () => {};

    /**
     * @param {{server?:object|null, id?:string, hostId?:string}} param0 Ohne hostId ist dieses Gerät der Probenleiter
     */
    constructor({server=null, id=server?.id ?? randomId(), hostId=server?.hostId ?? id}={}){
        this.#server = server;
        this.#serverClock = server;
        this.id = id;
        this.hostId = hostId;
    }

    get isHost(){
        return this.id === this.hostId;
    }

    /** @returns {string|null} Raumcode, null ohne Internet */
    get code(){
        return this.#server?.code ?? null;
    }

    /** Anzahl der direkten Verbindungen */
    get direct(){
        return this.#openPeers().length;
    }

    get minLead(){
        return this.#server && this.#serverMembers().length > 0 ? LEAD_SERVER : LEAD_DIRECT;
    }

    async open(){
        if(!this.#server) return;
        this.#server.onMessage = (message, from) => this.#fromServer(message, from);
        this.#server.onClose = (reason) => {
            // Direkt verbundene Geräte proben ohne Internet weiter
            if(this.#openPeers().length > 0){
                this.#server = null;
                this.onStatus();
            }
            else this.#lost(reason);
        };
        await this.#server.open();
        if(!this.isHost && hasWebRTC()) this.#connectDirect();
    }

    #openPeers(){
        return [...this.#peers].filter(([, peer]) => peer.isOpen);
    }

    #serverMembers(){
        const limit = performance.now() - SILENT_MS;
        return [...this.#viaServer].filter(([id, seen]) => seen > limit && !this.#peers.get(id)?.isOpen).map(([id]) => id);
    }

    /* ===== Nachrichten ===== */

    /**
     * @param {object} message
     * @param {string[]|null} [only] null = an alle
     */
    async send(message, only=null){
        if(this.#closed) return;
        const wanted = (id) => !only || only.includes(id);
        const direct = this.#openPeers().filter(([id]) => wanted(id));
        const jobs = direct.map(([, peer]) => peer.send({message}, message.type == "sheet"));
        if(this.#server){
            if(this.isHost){
                const members = this.#serverMembers().filter(wanted);
                if(members.length > 0) jobs.push(this.#server.send(message, members));
            }else if(direct.length == 0) jobs.push(this.#server.send(message, only));
        }
        // Eine abgerissene Verbindung darf die anderen nicht aufhalten
        const failed = (await Promise.allSettled(jobs)).find(({status}) => status == "rejected");
        if(failed) throw failed.reason;
    }

    #fromServer(message, from){
        if(message.type == "signal"){
            this.#signal(message.text, from).catch(error => console.warn("Direkte Verbindung nicht möglich:", error));
            return;
        }
        if(this.isHost) this.#viaServer.set(from, performance.now());
        if(message.type == "bye") this.#viaServer.delete(from);
        this.onMessage(message, from);
    }

    #addPeer(id, peer){
        this.#peers.get(id)?.close();
        this.#peers.set(id, peer);
        peer.onOpen = () => {
            this.#tries = 0;
            if(!this.isHost) this.#measure(0);
            if(this.#server && !this.isHost) this.#server.slow = true;
            this.onStatus();
        };
        peer.onMessage = ({message, ping, pong, now}) => {
            if(ping !== undefined) peer.send({pong:ping, now:this.now()}).catch(() => {});
            else if(pong !== undefined) this.#clock.add(pong, now);
            else if(message) this.onMessage(message, id);
        };
        peer.onClose = () => {
            if(this.#peers.get(id) !== peer) return;
            this.#peers.delete(id);
            this.onStatus();
            if(this.#closed) return;
            if(!this.#server){
                if(this.isHost) this.onLeft(id);
                else this.#lost("Die Verbindung ist abgerissen.");
            }else if(!this.isHost){
                this.#server.slow = false;
                this.#retryDirect();
            }
        };
        return peer;
    }

    /* ===== Direkt verbinden, der Server reicht nur die Verbindungsdaten weiter ===== */

    async #connectDirect(){
        this.#tries++;
        const peer = this.#addPeer(this.hostId, new Peer());
        try{
            const text = await withLocalAddress(() => peer.createOffer(this.id));
            await this.#server?.send({type:"signal", text}, [this.hostId]);
        }catch(error){
            console.warn("Direkte Verbindung nicht möglich:", error);
        }
        setTimeout(() => {
            if(peer.isOpen || this.#closed || this.#peers.get(this.hostId) !== peer) return;
            peer.close();
            this.#peers.delete(this.hostId);
            this.#retryDirect();
        }, CONNECT_MS);
    }

    /** Vielleicht kommt das Gerät später noch ins gleiche WLAN */
    #retryDirect(){
        clearTimeout(this.#retryTimer);
        if(this.#tries >= MAX_TRIES) return;
        this.#retryTimer = setTimeout(() => {if(!this.#closed && this.#server) this.#connectDirect()}, RETRY_MS);
    }

    async #signal(text, from){
        const signal = decodeSignal(text);
        if(!signal || !hasWebRTC()) return;
        if(this.isHost && signal.description.type == "offer"){
            const peer = this.#addPeer(from, new Peer());
            const answer = await withLocalAddress(() => peer.createAnswer(signal, this.id));
            await this.#server?.send({type:"signal", text:answer}, [from]);
        }else if(!this.isHost && from === this.hostId && signal.description.type == "answer"){
            await this.#peers.get(from)?.acceptAnswer(signal);
        }
    }

    /* ===== Koppeln per QR-Code, ganz ohne Internet ===== */

    /**
     * Probenleiter: Einladung für genau einen Mitspieler
     * @returns {Promise<{text:string, accept:(answer:string)=>Promise<void>, cancel:Function}>}
     */
    async invite(){
        const peer = new Peer();
        const text = await withLocalAddress(() => peer.createOffer(this.id));
        return {
            text,
            accept:async (answer) => {
                const signal = decodeSignal(answer);
                if(signal?.description.type != "answer") throw new Error("Das ist kein Antwort-Code. Er steht auf dem Gerät, das gerade beitritt.");
                const opened = new Promise((resolve, reject) => {
                    const timer = setTimeout(() => reject(new Error("Keine Verbindung. Sind beide Geräte im selben WLAN oder Hotspot?")), CONNECT_MS);
                    this.#addPeer(signal.id, peer);
                    const {onOpen} = peer;
                    peer.onOpen = () => {
                        clearTimeout(timer);
                        onOpen();
                        resolve();
                    };
                });
                await peer.acceptAnswer(signal);
                try{
                    await opened;
                }catch(error){
                    this.#peers.delete(signal.id);
                    peer.close();
                    throw error;
                }
            },
            cancel:() => {if(!peer.isOpen) peer.close()}
        };
    }

    /**
     * Mitspieler: Antwort auf eine gescannte Einladung
     * @param {string} offer
     * @returns {Promise<{answer:string, opened:Promise<Transport>, cancel:Function}>}
     */
    static async answer(offer){
        const signal = decodeSignal(offer);
        if(signal?.description.type != "offer") throw new Error("Das ist keine Einladung zu einer Probe.");
        const transport = new Transport({id:randomId(), hostId:signal.id});
        const peer = transport.#addPeer(signal.id, new Peer());
        const opened = new Promise(resolve => {
            const {onOpen} = peer;
            peer.onOpen = () => {
                onOpen();
                resolve(transport);
            };
        });
        const answer = await withLocalAddress(() => peer.createAnswer(signal, transport.id));
        return {answer, opened, cancel:() => transport.close()};
    }

    /* ===== Gemeinsame Uhr ===== */

    /** Am Anfang schnell messen, danach reicht es ab und zu (Quarze laufen leicht auseinander) */
    #measure(count){
        clearTimeout(this.#pingTimer);
        const peer = this.#peers.get(this.hostId);
        if(this.#closed || !peer?.isOpen) return;
        peer.send({ping:performance.now()}).catch(() => {});
        this.#pingTimer = setTimeout(() => this.#measure(count+1), count < 12 ? 100 : 3000);
    }

    /** Der Probenleiter gibt die Zeit vor. Mit Raumcode ist es die vom Server, damit sie für alle passt. */
    get #time(){
        return !this.isHost && this.direct > 0 && this.#clock.ready ? this.#clock : this.#serverClock;
    }

    now(){
        return this.#time?.now() ?? performance.now();
    }

    toLocal(time){
        return this.#time?.toLocal(time) ?? time;
    }

    /* ===== Ende ===== */

    #lost(reason){
        if(this.#closed) return;
        this.close();
        this.onClose(reason);
    }

    async close(){
        if(this.#closed) return;
        this.#closed = true;
        clearTimeout(this.#pingTimer);
        clearTimeout(this.#retryTimer);
        await Promise.all([...this.#peers.values()].map(peer => peer.finish()));
        await this.#server?.close();
    }

    /** Sofort weg, wenn die Seite zugeht */
    abandon(){
        if(this.#closed) return;
        this.#closed = true;
        this.#peers.forEach(peer => peer.close());
        this.#server?.close();
    }
}
