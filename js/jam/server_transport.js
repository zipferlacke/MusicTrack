import {RoomClock} from "./clock.js";

const POLL_MS = 700;
/** Bei direkter Verbindung ist der Server nur noch die Reserve */
const SLOW_POLL_MS = 5000;
const MAX_FAILURES = 25;

async function call(data){
    const response = await fetch("./api/jam.php", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(data)});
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
        return new ServerTransport(await call({action:"create"}));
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
        this.#loop(0);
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
        await call({action:"leave", ...this.#access}).catch(() => {});
    }

    #loop(failures){
        this.#timer = setTimeout(async () => {
            try{
                await this.#poll();
                failures = 0;
            }catch(error){
                failures++;
                if(error.fatal || failures > MAX_FAILURES){
                    if(!this.#closed) this.onClose(error.fatal ? "Die Probe wurde beendet." : "Verbindung verloren.");
                    this.#closed = true;
                }
            }
            if(!this.#closed) this.#loop(failures);
        }, this.slow ? SLOW_POLL_MS : POLL_MS);
    }

    async #poll(){
        const sent = performance.now();
        const {messages, since, now} = await call({action:"poll", ...this.#access, since:this.#since});
        this.#clock.add(sent, now);
        this.#since = since;
        for(const {from, message} of messages) this.onMessage(message, from);
    }
}
