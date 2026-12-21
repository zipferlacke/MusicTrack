/**
 * Hält den Bildschirm an, solange gespielt wird.
 */
export class ScreenWakeLock{
    #lock = null;
    #wanted = false;

    constructor(){
        // Der Browser gibt die Sperre beim Tab-Wechsel frei, danach neu anfordern
        document.addEventListener("visibilitychange", ()=>{
            if(this.#wanted && document.visibilityState == "visible") this.#request();
        });
    }

    async enable(){
        this.#wanted = true;
        await this.#request();
    }

    async disable(){
        this.#wanted = false;
        const lock = this.#lock;
        this.#lock = null;
        await lock?.release();
    }

    async #request(){
        if(!("wakeLock" in navigator)) return;
        if(this.#lock && !this.#lock.released) return;
        try{
            const lock = await navigator.wakeLock.request("screen");
            if(this.#wanted) this.#lock = lock;
            else await lock.release();
        }catch(error){
            // z.B. im Energiesparmodus nicht erlaubt, Spielen geht trotzdem
            console.warn("Bildschirm kann nicht angehalten werden:", error);
        }
    }
}
