/**
 * Zerlegt Nachrichten in kleine Pakete für die direkte Verbindung und setzt sie wieder zusammen.
 * Paket: [Kennzeichen, laufende Nummer, Daten …]. Steuerbefehle und Noten laufen auf getrennten
 * Bahnen, damit ein Start nicht auf eine große Datei warten muss.
 */
const START = 1;
const END = 2;
const BULK = 4;

/**
 * @param {object} message
 * @param {number} size Größe von einem Paket in Byte
 * @param {boolean} bulk
 * @param {{value:number}} counter Laufende Nummer dieser Bahn
 * @returns {Uint8Array[]}
 */
export function toFrames(message, size, bulk, counter){
    const data = new TextEncoder().encode(JSON.stringify(message));
    const room = size - 2;
    const amount = Math.max(1, Math.ceil(data.length/room));
    return Array.from({length:amount}, (_, index) => {
        const part = data.subarray(index*room, (index+1)*room);
        const frame = new Uint8Array(part.length + 2);
        frame[0] = (index == 0 ? START : 0) | (index == amount-1 ? END : 0) | (bulk ? BULK : 0);
        frame[1] = counter.value;
        counter.value = (counter.value + 1) & 255;
        frame.set(part, 2);
        return frame;
    });
}

/** Setzt die Pakete von einer Gegenstelle zusammen */
export class FrameReader{
    #lanes = [{parts:null, next:0, size:0}, {parts:null, next:0, size:0}];

    /**
     * @param {Uint8Array} frame
     * @returns {object|null} Nachricht, sobald sie vollständig ist
     */
    push(frame){
        if(frame.length < 2) return null;
        const [flags, number] = frame;
        const lane = this.#lanes[flags & BULK ? 1 : 0];
        if(flags & START){
            lane.parts = [];
            lane.size = 0;
        }else if(!lane.parts || number !== lane.next){
            // Ein Paket fehlt: Nachricht verwerfen, der Absender wird bei Bedarf neu gefragt
            lane.parts = null;
            return null;
        }
        lane.next = (number + 1) & 255;
        lane.parts.push(frame.slice(2));
        lane.size += frame.length - 2;
        if(!(flags & END)) return null;

        const data = new Uint8Array(lane.size);
        let position = 0;
        for(const part of lane.parts){
            data.set(part, position);
            position += part.length;
        }
        lane.parts = null;
        try{
            return JSON.parse(new TextDecoder().decode(data));
        }catch{
            return null;
        }
    }
}

/** Verschickt Pakete der Reihe nach, Steuerbefehle immer zuerst */
export class FrameSender{
    #write;
    #size;
    #queues = [[], []];
    #counters = [{value:0}, {value:0}];
    #running = false;

    /**
     * @param {(frame:Uint8Array)=>Promise<void>} write
     * @param {()=>number} size Aktuelle Paketgröße
     */
    constructor(write, size){
        this.#write = write;
        this.#size = size;
    }

    /** @returns {Promise<void>} fertig, sobald die ganze Nachricht verschickt ist */
    send(message, bulk=false){
        const lane = bulk ? 1 : 0;
        const frames = toFrames(message, this.#size(), bulk, this.#counters[lane]);
        return new Promise((resolve, reject) => {
            frames.forEach((frame, index) => this.#queues[lane].push({frame, reject, resolve:index == frames.length-1 ? resolve : null}));
            this.#run();
        });
    }

    async #run(){
        if(this.#running) return;
        this.#running = true;
        while(this.#queues[0].length + this.#queues[1].length > 0){
            const {frame, resolve, reject} = (this.#queues[0].length ? this.#queues[0] : this.#queues[1]).shift();
            try{
                await this.#write(frame);
                resolve?.();
            }catch(error){
                reject(error);
            }
        }
        this.#running = false;
    }
}
