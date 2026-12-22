/**
 * Schätzt die Uhr vom Probenleiter bzw. Server.
 * Die Messung mit der kürzesten Laufzeit ist die genaueste, weil Hin- und Rückweg dann kaum warten mussten.
 */
export class RoomClock{
    #samples = [];

    /**
     * @param {number} sent Lokale Zeit beim Absenden (performance.now)
     * @param {number} remote Zeit der Gegenseite
     * @param {number} [received] Lokale Zeit beim Empfang
     */
    add(sent, remote, received=performance.now()){
        this.#samples.push({trip:received - sent, offset:remote - (sent + received)/2});
        if(this.#samples.length > 30) this.#samples.shift();
    }

    get ready(){
        return this.#samples.length > 0;
    }

    get #offset(){
        return this.#samples.reduce((best, sample) => sample.trip < best.trip ? sample : best, {trip:Infinity, offset:0}).offset;
    }

    /** Aktuelle Zeit im Raum */
    now(){
        return performance.now() + this.#offset;
    }

    /** Rechnet Raumzeit in performance.now um */
    toLocal(time){
        return time - this.#offset;
    }
}
