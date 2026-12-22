import {t} from "../i18n.js";
import {FrameReader, FrameSender} from "./frames.js";
import {decodeSignal, encodeSignal} from "./signal.js";

const FRAME_SIZE = 16000;
const MAX_BUFFERED = 256*1024;
const GATHER_MS = 3000;

/** Linux-App: WebKitGTK bringt WebRTC meist nicht mit, dann läuft alles über den Server */
export const hasWebRTC = () => typeof RTCPeerConnection == "function";

/**
 * Direkte Verbindung zu einem Gerät im selben Netz. Ohne STUN- oder TURN-Server,
 * deshalb verlässt nichts das WLAN.
 */
export class Peer{
    #connection = new RTCPeerConnection({iceServers:[]});
    // Beide Seiten legen den Kanal selbst an, das spart eine Absprache
    #channel = this.#connection.createDataChannel("probe", {negotiated:true, id:0});
    #reader = new FrameReader();
    #sender = new FrameSender((frame) => this.#write(frame), () => FRAME_SIZE);
    #closed = false;

    onOpen = () => {};
    onMessage = () => {};
    onClose = () => {};

    constructor(){
        this.#channel.binaryType = "arraybuffer";
        this.#channel.bufferedAmountLowThreshold = MAX_BUFFERED/4;
        this.#channel.addEventListener("open", () => this.onOpen());
        this.#channel.addEventListener("close", () => this.#lost());
        this.#channel.addEventListener("message", ({data}) => {
            const message = this.#reader.push(new Uint8Array(data));
            if(message) this.onMessage(message);
        });
        this.#connection.addEventListener("connectionstatechange", () => {
            // Vor dem ersten Kontakt kann „failed“ noch gut werden: Beim Koppeln per QR-Code
            // wartet ein Gerät schon, während das andere noch scannt.
            if(this.#connection.connectionState == "failed" && this.#channel.readyState == "open") this.#lost();
        });
    }

    get isOpen(){
        return this.#channel.readyState == "open";
    }

    /** @returns {Promise<string>} Verbindungsdaten für die Gegenseite */
    async createOffer(id){
        await this.#connection.setLocalDescription(await this.#connection.createOffer());
        return await this.#localSignal(id);
    }

    /** @returns {Promise<string>} Antwort für die Gegenseite */
    async createAnswer({description}, id){
        await this.#connection.setRemoteDescription(description);
        await this.#connection.setLocalDescription(await this.#connection.createAnswer());
        return await this.#localSignal(id);
    }

    async acceptAnswer({description}){
        await this.#connection.setRemoteDescription(description);
    }

    async #localSignal(id){
        const connection = this.#connection;
        if(connection.iceGatheringState != "complete"){
            await new Promise(resolve => {
                const timer = setTimeout(resolve, GATHER_MS);
                connection.addEventListener("icegatheringstatechange", () => {
                    if(connection.iceGatheringState != "complete") return;
                    clearTimeout(timer);
                    resolve();
                });
            });
        }
        return encodeSignal(connection.localDescription, id);
    }

    send(message, bulk=false){
        return this.#sender.send(message, bulk);
    }

    async #write(frame){
        const channel = this.#channel;
        if(channel.bufferedAmount > MAX_BUFFERED){
            await new Promise(resolve => {
                channel.addEventListener("bufferedamountlow", resolve, {once:true});
                channel.addEventListener("close", resolve, {once:true});
            });
        }
        if(channel.readyState != "open") throw new Error(t("jam.lost"));
        channel.send(frame);
    }

    #lost(){
        if(this.#closed) return;
        this.close();
        this.onClose();
    }

    close(){
        if(this.#closed) return;
        this.#closed = true;
        this.#channel.close();
        this.#connection.close();
    }

    /** Wartet, bis alles draußen ist, und schließt dann */
    async finish(){
        for(let index = 0; index < 20 && this.isOpen && this.#channel.bufferedAmount > 0; index++) await new Promise(resolve => setTimeout(resolve, 50));
        await new Promise(resolve => setTimeout(resolve, 150));
        this.close();
    }
}

/**
 * Safari und Chrome nennen die echte Adresse im WLAN nur, wenn das Mikrofon erlaubt ist.
 * MusicTrack braucht es ohnehin. Ohne Erlaubnis klappt es nur in einem Teil der Netze.
 * @param {()=>Promise<*>} work
 */
export async function withLocalAddress(work){
    const stream = await navigator.mediaDevices?.getUserMedia({audio:true}).catch(() => null);
    try{
        return await work();
    }finally{
        stream?.getTracks().forEach(track => track.stop());
    }
}

export {decodeSignal};
