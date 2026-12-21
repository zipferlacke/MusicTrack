import {callNative, fromBase64, isNative, nativeChannel, toBase64} from "../native.js";
import {RoomClock} from "./clock.js";
import {FrameReader, FrameSender} from "./frames.js";

/** Muss zu den Werten in der nativen App passen */
export const SERVICE = "6d757369-6374-7261-636b-000000000001";
const TO_HOST = "6d757369-6374-7261-636b-000000000002";
const FROM_HOST = "6d757369-6374-7261-636b-000000000003";
const FRAME_SIZE = 180;

/** Eine Probe eröffnen kann nur die native App, ein Browser darf sich nicht als Gerät anbieten */
export const canHostBluetooth = () => isNative;
export const canJoinBluetooth = () => isNative || Boolean(navigator.bluetooth);

const randomId = () => crypto.randomUUID().replaceAll("-", "").slice(0, 12);

class BluetoothTransport{
    minLead = 1500;
    onMessage = () => {};
    onClose = () => {};
    closed = false;
    id = randomId();

    /** Alle bekommen alles, wer nicht gemeint ist, hört weg */
    async send(message, only=null){
        if(this.closed) return;
        await this.sender.send({from:this.id, only, message}, message.type == "sheet");
    }

    receive(envelope, peer){
        if(!envelope || typeof envelope.from != "string" || !envelope.message) return;
        if(envelope.only && !envelope.only.includes(this.id)) return;
        this.handle(envelope, peer);
    }

    lost(reason){
        if(this.closed) return;
        this.closed = true;
        this.onClose(reason);
    }
}

/** Probenleiter: bietet die Probe per Bluetooth an. Nur in der nativen App. */
export class BluetoothHost extends BluetoothTransport{
    #readers = new Map();
    #frameSize = FRAME_SIZE;
    isHost = true;
    code = null;

    static async create(){
        return new BluetoothHost();
    }

    get hostId(){
        return this.id;
    }

    async open(){
        this.sender = new FrameSender((frame) => callNative("host_send", {data:toBase64(frame)}), () => this.#frameSize);
        await callNative("host_start", {channel:nativeChannel((event) => {
            if(event.type == "data"){
                if(!this.#readers.has(event.peer)) this.#readers.set(event.peer, new FrameReader());
                this.receive(this.#readers.get(event.peer).push(fromBase64(event.data)), event.peer);
            }
            if(event.type == "left") this.#readers.delete(event.peer);
            if(event.type == "size") this.#frameSize = Math.min(FRAME_SIZE, Math.max(20, event.size));
            if(event.type == "stopped") this.lost("Bluetooth wurde ausgeschaltet.");
        })});
    }

    handle({from, message}){
        // Uhrabgleich sofort beantworten, das darf nicht in der Warteschlange der App hängen
        if(message.type == "ping") this.send({type:"pong", sent:message.sent, now:this.now()}, [from]);
        else this.onMessage(message, from);
    }

    now(){
        return performance.now();
    }

    toLocal(time){
        return time;
    }

    async close(){
        if(this.closed) return;
        this.closed = true;
        await callNative("bluetooth_stop").catch(() => {});
    }
}

/** Mitspieler: verbindet sich mit dem Probenleiter */
export class BluetoothClient extends BluetoothTransport{
    #reader = new FrameReader();
    #clock = new RoomClock();
    #connect;
    #disconnect = async () => {};
    #timer = null;
    isHost = false;
    hostId = null;
    code = null;

    /**
     * Im Browser wählt man das Gerät im Fenster vom Browser aus
     */
    static async fromBrowser(){
        const device = await navigator.bluetooth.requestDevice({filters:[{services:[SERVICE]}]});
        return new BluetoothClient(async (transport) => {
            device.addEventListener("gattserverdisconnected", () => transport.lost("Bluetooth-Verbindung verloren."));
            const server = await device.gatt.connect();
            const service = await server.getPrimaryService(SERVICE);
            const [input, output] = await Promise.all([service.getCharacteristic(TO_HOST), service.getCharacteristic(FROM_HOST)]);
            output.addEventListener("characteristicvaluechanged", ({target}) => transport.#receiveFrame(new Uint8Array(target.value.buffer.slice(target.value.byteOffset, target.value.byteOffset + target.value.byteLength))));
            await output.startNotifications();
            transport.#disconnect = async () => device.gatt.disconnect();
            return (frame) => input.writeValueWithResponse(frame);
        });
    }

    /**
     * @param {string} deviceId Gerät aus der Suche der nativen App
     */
    static fromNative(deviceId){
        return new BluetoothClient(async (transport) => {
            await callNative("client_connect", {device:deviceId, channel:nativeChannel((event) => {
                if(event.type == "data") transport.#receiveFrame(fromBase64(event.data));
                if(event.type == "stopped") transport.lost("Bluetooth-Verbindung verloren.");
            })});
            transport.#disconnect = () => callNative("bluetooth_stop");
            return (frame) => callNative("client_send", {data:toBase64(frame)});
        });
    }

    constructor(connect){
        super();
        this.#connect = connect;
    }

    async open(){
        this.sender = new FrameSender(await this.#connect(this), () => FRAME_SIZE);
        // Am Anfang schnell messen, danach reicht es ab und zu (Quarze laufen leicht auseinander)
        const measure = (count) => {
            if(this.closed) return;
            this.send({type:"ping", sent:performance.now()}).catch(() => {});
            this.#timer = setTimeout(() => measure(count+1), count < 12 ? 150 : 3000);
        };
        measure(0);
        const limit = performance.now() + 10000;
        while(!this.#clock.ready){
            if(performance.now() > limit || this.closed) throw new Error("Der Probenleiter antwortet nicht.");
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    }

    #receiveFrame(frame){
        this.receive(this.#reader.push(frame));
    }

    handle({from, message}){
        this.hostId = from;
        if(message.type == "pong") this.#clock.add(message.sent, message.now);
        else this.onMessage(message, from);
    }

    now(){
        return this.#clock.now();
    }

    toLocal(time){
        return this.#clock.toLocal(time);
    }

    async close(){
        if(this.closed) return;
        this.closed = true;
        clearTimeout(this.#timer);
        await this.#disconnect().catch?.(() => {});
    }
}

/**
 * Sucht Proben in der Nähe (native App)
 * @param {(devices:{id:string, name:string}[])=>void} onChange
 * @returns {Promise<Function>} Suche beenden
 */
export async function scanForHosts(onChange){
    const devices = new Map();
    await callNative("scan_start", {channel:nativeChannel(({id, name}) => {
        devices.set(id, {id, name:name || "MusicTrack-Probe"});
        onChange([...devices.values()]);
    })});
    return () => callNative("scan_stop").catch(() => {});
}
