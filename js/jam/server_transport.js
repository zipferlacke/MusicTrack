import {RoomClock} from "./clock.js";

const POLL_MS = 700;
/** Bei direkter Verbindung ist der Server nur noch die Reserve */
const SLOW_POLL_MS = 5000;
/** So lange darf der Server weg sein, zum Beispiel bei einem Funkloch */
const MAX_OFFLINE_MS = 60_000;

/**
 * @param {object} data
 * @param {RequestInit} [options]
 */
async function call(data, options={}){
    const response = await fetch("./api/jam.php", {...options, method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(data)}).catch(() => {throw new Error("Kein Internet. Bitte den QR-Code der Session mit der Kamera scannen.")});
    const answer = await response.json().catch(() => ({error:"Der Server für gemeinsame Proben antwortet nicht."}));
    if(!response.ok || answer.error){
        const error = new Error(answer.error ?? `Fehler ${response.status}`);
        error.fatal = [403, 404].includes(response.status);
        throw error;
    }
    return answer;
}

/**
 * Verbindung über das Internet. Alle fragen den Server regelmäßig nach neuen Nachrichten.
 */
export class ServerTransport{
    /** Seltener nachfragen */
    slow = false;
    onMessage = () => {};
    onClose = () => {};
    #access;
    #since;
    #clock = new RoomClock();
    #closed = false;
    #timer = null;

    static async create(){
        return new ServerTransport(await call({action:"create"}, {signal:AbortSignal.timeout(6000)}));
    }

    /** @param {string} code */
    static async join(code){
        return new ServerTransport(await call({action:"join", code:code.toUpperCase().replace(/[^A-Z0-9]/g, "")}));
    }

    constructor({code, id, token, host, since}){
        this.code = code;
        this.id = id;
        this.hostId = host;
        this.#access = {code, id, token};
        this.#since = since;
    }

    get isHost(){
        return this.id === this.hostId;
    }

    async open(){
        // Erst die Uhr stellen, dann loslegen
        for(let index = 0; index < 4; index++) await this.#poll();
        this.#loop();
    }

    now(){
        return this.#clock.now();
    }

    toLocal(time){
        return this.#clock.toLocal(time);
    }

    async send(message, only=null){
        if(this.#closed) return;
        await call({action:"send", ...this.#access, message, only});
    }

    async close(){
        if(this.#closed) return;
        this.#closed = true;
        clearTimeout(this.#timer);
        // keepalive: kommt auch noch an, wenn die Seite gerade zugeht
        await call({action:"leave", ...this.#access}, {keepalive:true, signal:AbortSignal.timeout(3000)}).catch(() => {});
    }

    /** @param {number|null} offlineSince */
    #loop(offlineSince=null){
        this.#timer = setTimeout(async () => {
            try{
                await this.#poll();
                offlineSince = null;
            }catch(error){
                offlineSince ??= performance.now();
                if(error.fatal || performance.now() - offlineSince > MAX_OFFLINE_MS){
                    if(!this.#closed) this.onClose(error.fatal ? "Die Session wurde beendet." : "Die Verbindung ist abgerissen.");
                    this.#closed = true;
                }
            }
            if(!this.#closed) this.#loop(offlineSince);
        }, this.slow ? SLOW_POLL_MS : POLL_MS);
    }

    async #poll(){
        const sent = performance.now();
        const {messages, since, now} = await call({action:"poll", ...this.#access, since:this.#since}, {signal:AbortSignal.timeout(15_000)});
        this.#clock.add(sent, now);
        this.#since = since;
        for(const {from, message} of messages) this.onMessage(message, from);
    }
}
