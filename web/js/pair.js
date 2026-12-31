import {CLOUD_TYPES, isSynced} from "./cloud.js";
import {userDialog} from "./dialog.js";
import {t} from "./i18n.js";
import {infoButton} from "./info.js";
import {askScan} from "./jam/join.js";
import {showQr} from "./jam/qr.js";
import {ServerTransport} from "./jam/server_transport.js";
import {fromBase64, toBase64} from "./native.js";
import {escapeHtml} from "./utils.js";

/**
 * Zugänge zu den Clouds samt Passwort auf ein anderes Gerät bringen, mit einem QR-Code.
 *
 * Wer den Code zeigt und wer ihn scannt, ist egal. Danach tauschen beide aus, was sie haben, und jedes Gerät gibt nach
 * Rückfrage weiter, was dem anderen fehlt.
 *
 * Im QR-Code steht kein Passwort, nur Raum, öffentlicher Schlüssel und ein Einmal-Geheimnis. Beide Geräte berechnen daraus
 * (ECDH, HKDF) einen gemeinsamen Schlüssel. Über den Server (api/jam.php) läuft alles nur verschlüsselt (AES-GCM).
 * Wer sich als das andere Gerät ausgeben will, müsste den Code gesehen haben. Dagegen hilft die Zahl, die auf beiden
 * Geräten gleich sein muss.
 */
const VALID_MS = 2*60_000;
const PARAMETER = "koppeln";
const CURVE = {name:"ECDH", namedCurve:"P-256"};

const encoder = new TextEncoder();
const toUrl = (bytes) => toBase64(new Uint8Array(bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const fromUrl = (text) => fromBase64(text.replaceAll("-", "+").replaceAll("_", "/"));

/** @returns {string|null} Einladung aus einem QR-Code: Raum.Schlüssel.Geheimnis */
export const readInvitation = (text) => text.match(new RegExp(`[?&]${PARAMETER}=1#([A-Z2-9]{6}\\.[\\w-]{80,100}\\.[\\w-]{20,30})$`))?.[1] ?? null;

/** Wer den Code mit der Kamera-App scannt, landet mit der Einladung in der Adresse auf der Hauptseite */
export function takeInvitation(){
    const invitation = readInvitation(location.href);
    // Das Geheimnis soll nicht im Verlauf stehen bleiben
    if(new URLSearchParams(location.search).has(PARAMETER)) history.replaceState({}, document.title, "index.html");
    return invitation;
}

class Pairing{
    #transport;
    #keys;
    #secret;
    #publicKey;
    #aes = null;
    #waiting = [];
    #messages = [];
    /** Nachrichten, die vom anderen Gerät angekommen sind */
    #heard = 0;
    /** Muss auf beiden Geräten gleich sein */
    number = "";
    /** @type {string} nur wer den Code zeigt */
    link = "";

    static async #create(access, secret){
        const pairing = new Pairing();
        pairing.#keys = await crypto.subtle.generateKey(CURVE, false, ["deriveBits"]);
        pairing.#publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pairing.#keys.publicKey));
        pairing.#secret = secret;
        pairing.#transport = new ServerTransport(access);
        pairing.#transport.onMessage = (message) => pairing.#receive(message);
        // War die Verbindung schon da, ist das andere Gerät gegangen
        pairing.#transport.onClose = () => pairing.#fail(new Error(pairing.#heard > 0 ? t("pair.cancelled") : t("pair.expired")));
        return pairing;
    }

    /** Code zeigen */
    static async show(){
        const secret = crypto.getRandomValues(new Uint8Array(16));
        const access = await ServerTransport.request({action:"create"});
        const pairing = await Pairing.#create(access, secret);
        pairing.link = `${new URL(`index.html?${PARAMETER}=1`, location.href).href}#${access.code}.${toUrl(pairing.#publicKey)}.${toUrl(secret)}`;
        await pairing.#transport.open();
        return pairing;
    }

    /** Code gescannt */
    static async join(invitation){
        const [code, key, secret] = invitation.split(".");
        const access = await ServerTransport.request({action:"join", code}).catch(error => {throw error.fatal ? new Error(t("pair.expired")) : error});
        const pairing = await Pairing.#create(access, fromUrl(secret));
        const other = fromUrl(key);
        await pairing.#agree(other, other, pairing.#publicKey);
        await pairing.#transport.open();
        await pairing.#transport.send({type:"hello", key:toUrl(pairing.#publicKey), proof:await pairing.#proof(pairing.#publicKey)});
        return pairing;
    }

    /** Beweist, dass das andere Gerät den QR-Code wirklich gesehen hat */
    async #proof(publicKey){
        const key = await crypto.subtle.importKey("raw", this.#secret, {name:"HMAC", hash:"SHA-256"}, false, ["sign"]);
        return toUrl(await crypto.subtle.sign("HMAC", key, publicKey));
    }

    async #agree(other, shown, scanned){
        const key = await crypto.subtle.importKey("raw", other, CURVE, false, []);
        const shared = await crypto.subtle.deriveBits({name:"ECDH", public:key}, this.#keys.privateKey, 256);
        const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
        const info = new Uint8Array([...encoder.encode("MusicTrack-Koppeln"), ...shown, ...scanned]);
        const bits = new Uint8Array(await crypto.subtle.deriveBits({name:"HKDF", hash:"SHA-256", salt:this.#secret, info}, material, 256 + 32));
        this.#aes = await crypto.subtle.importKey("raw", bits.slice(0, 32), "AES-GCM", false, ["encrypt", "decrypt"]);
        const number = String(new DataView(bits.buffer).getUint32(32) % 10000).padStart(4, "0");
        this.number = `${number.slice(0, 2)} ${number.slice(2)}`;
    }

    /** Nacheinander, das Entschlüsseln läuft nebenher */
    #order = Promise.resolve();
    #receive(message){
        this.#order = this.#order.then(async () => {
            if(message.type == "hello"){
                // Nur das erste Gerät, und nur mit dem Geheimnis aus dem Code
                if(this.#aes || !this.link) return;
                const other = fromUrl(message.key);
                if(message.proof !== await this.#proof(other)) return;
                await this.#agree(other, this.#publicKey, other);
                this.#put({type:"connected"});
            }else if(message.type == "sealed" && this.#aes){
                const data = await crypto.subtle.decrypt({name:"AES-GCM", iv:fromUrl(message.iv)}, this.#aes, fromUrl(message.data));
                this.#heard++;
                const content = JSON.parse(new TextDecoder().decode(data));
                if(content.type == "cancel") this.#fail(new Error(t("pair.cancelled")));
                else this.#put(content);
            }
        }).catch(error => console.warn("Koppeln:", error));
    }

    #put(message){
        const index = this.#waiting.findIndex(({type}) => type === message.type);
        if(index < 0) this.#messages.push(message);
        else this.#waiting.splice(index, 1)[0].resolve(message);
    }

    #failed = null;
    #fail(error){
        this.#failed = error;
        for(const {reject} of this.#waiting.splice(0)) reject(error);
    }

    /** @param {string} type @returns {Promise<object>} nächste Nachricht dieser Art */
    next(type){
        const index = this.#messages.findIndex(message => message.type === type);
        if(index >= 0) return Promise.resolve(this.#messages.splice(index, 1)[0]);
        if(this.#failed) return Promise.reject(this.#failed);
        return new Promise((resolve, reject) => this.#waiting.push({type, resolve, reject}));
    }

    async send(message){
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const data = await crypto.subtle.encrypt({name:"AES-GCM", iv}, this.#aes, encoder.encode(JSON.stringify(message)));
        await this.#transport.send({type:"sealed", iv:toUrl(iv), data:toUrl(data)});
    }

    async close(){
        await this.#transport.close();
        this.#fail(new Error(t("pair.cancelled")));
    }
}

/* ===== Was fehlt wem? ===== */

const FIELDS = ["name", "type", "root", "base", "user", "mode"];
const isSame = (a, b) => (a.uid && a.uid === b.uid) || ["type", "base", "user"].every(field => a[field] === b[field]);
const digest = async (text) => toUrl(await crypto.subtle.digest("SHA-256", encoder.encode(text)));

/** Übersicht für das andere Gerät, noch ohne Passwörter */
const describe = (clouds) => Promise.all(clouds.map(async cloud => ({
    uid:cloud.uid, type:cloud.type, base:cloud.base, user:cloud.user, changed:cloud.passwordChanged ?? 0,
    password:cloud.password === undefined ? null : await digest(cloud.password)
})));

/** Zugänge mit Passwort, die dem anderen Gerät fehlen oder dort ein älteres Passwort haben */
async function missingThere(clouds, there){
    const own = await describe(clouds);
    return clouds.filter((cloud, index) => {
        if(cloud.password === undefined) return false;
        const other = there.find(entry => isSame(entry, cloud));
        if(!other || other.password === null) return true;
        return other.password !== own[index].password && own[index].changed > other.changed;
    });
}

const pack = (cloud) => ({...Object.fromEntries(FIELDS.map(field => [field, cloud[field]])), uid:cloud.uid, password:cloud.password, passwordChanged:cloud.passwordChanged ?? 0});

/** Nur, was wie ein Zugang aussieht */
const isValid = (cloud) => Object.hasOwn(CLOUD_TYPES, cloud?.type)
    && [...FIELDS, "password"].every(field => typeof cloud[field] == "string")
    && cloud.root.startsWith("https://") && cloud.base.startsWith(cloud.root);

/**
 * @param {import("./music_db.js").MusicDB} db_helper
 * @param {object[]} received
 * @returns {Promise<import("./cloud.js").Cloud[]>}
 */
async function saveReceived(db_helper, received){
    const saved = [];
    for(const cloud of received.filter(isValid)){
        const clouds = await db_helper.getClouds();
        const {uid, password, passwordChanged} = cloud;
        const known = clouds.find(other => isSame(other, cloud));
        // Nur eine Cloud kann die eigene Sammlung sein, und das bleibt die, die hier schon eingestellt ist
        const mode = cloud.mode == "sync" && !clouds.some(isSynced) ? "sync" : "read";
        const entry = known ? {...known, password, passwordChanged:Number(passwordChanged) || 0}
            : {...Object.fromEntries(FIELDS.map(field => [field, cloud[field]])), mode, password, passwordChanged:Number(passwordChanged) || 0, ...(uid ? {uid:String(uid)} : {})};
        const id = await db_helper.saveCloud(entry);
        saved.push({...entry, id});
    }
    return saved;
}

/* ===== Fenster ===== */

const cloudRow = (cloud, input="") => `<label class="cloud-entry">${input}<span class="msr">${isSynced(cloud) ? "sync" : "cloud"}</span><span>${escapeHtml(cloud.name)}<small>${isSynced(cloud) ? t("cloud.mode_sync") : t("cloud.mode_read")}</small></span></label>`;
const closeDialog = (id) => document.getElementById(id)?.querySelector(".dialog_close")?.click();

/**
 * QR-Code zeigen, bis ihn jemand scannt, oder selbst scannen
 * @returns {Promise<Pairing|null>}
 */
async function connect(error=""){
    let pairing = null;
    let scan = false;
    let closed = false;
    let problem = "";
    await userDialog({
        title:t("pair.title"),
        content:`
            <div class="pair">
                ${error ? `<p class="cloud-error">${escapeHtml(error)}</p>` : ""}
                <p>${t("pair.show_text")} ${infoButton("pair")}</p>
                <div class="pair-qr"><span class="msr">hourglass_empty</span></div>
                <button type="button" class="button" data-scan><span class="msr">photo_camera</span>${t("pair.scan_instead")}</button>
            </div>`,
        confirmText:t("common.cancel"),
        onlyConfirm:true,
        onInsert:async (id) => {
            const dialog = document.getElementById(id);
            dialog.querySelector("[data-scan]").addEventListener("click", () => {
                scan = true;
                closeDialog(id);
            });
            // Alle zwei Minuten ein neuer Code, der alte ist dann wertlos
            while(!closed){
                let current;
                try{
                    current = await Pairing.show();
                }catch(failure){
                    if(!closed) dialog.querySelector(".pair-qr").textContent = failure.message;
                    return;
                }
                if(closed) return await current.close();
                await showQr(dialog.querySelector(".pair-qr"), current.link);
                const timeout = new Promise(resolve => setTimeout(resolve, VALID_MS, null));
                const stopped = new Promise(resolve => dialog.addEventListener("close", () => resolve(null), {once:true}));
                const connected = await Promise.race([current.next("connected").catch(() => null), timeout, stopped]);
                if(connected && !closed){
                    pairing = current;
                    return closeDialog(id);
                }
                await current.close();
            }
        }
    });
    closed = true;
    if(!scan) return pairing;

    const invitation = await askScan(t("pair.scan_title"), readInvitation);
    if(!invitation) return null;
    try{
        return await Pairing.join(invitation);
    }catch(failure){
        problem = failure.message;
    }
    return await connect(problem);
}

/**
 * Zahl zeigen und fragen, was weitergegeben werden darf
 * @returns {Promise<object[]|null>} null = abgebrochen
 */
async function confirmGive(pairing, clouds){
    let chosen = [];
    const result = await userDialog({
        title:t("pair.give_title"),
        content:`
            <div class="pair cloud-list">
                <p>${t("pair.compare")}</p>
                <p class="pair-number">${pairing.number}</p>
                ${clouds.map((cloud, index) => cloudRow(cloud, `<input type="checkbox" name="cloud" value="${index}" checked>`)).join("")}
                <p>${t("pair.give_text")}</p>
            </div>`,
        confirmText:t("pair.give"),
        onSubmit:(id) => {chosen = [...document.getElementById(id).querySelectorAll(":checked")].map(({value}) => clouds[value])}
    });
    return result.submit ? chosen : null;
}

/** Wartet auf das andere Gerät und zeigt solange die Zahl */
async function waitFor(pairing, promise){
    let answer = null;
    let problem = null;
    let finished = false;
    await userDialog({
        title:t("pair.title"),
        content:`<div class="pair"><p>${t("pair.wait")}</p><p class="pair-number">${pairing.number}</p></div>`,
        confirmText:t("common.cancel"),
        onlyConfirm:true,
        onInsert:(id) => {
            promise.then(message => {answer = message}, failure => {problem = failure}).finally(() => {
                if(!finished) closeDialog(id);
            });
        }
    });
    finished = true;
    if(problem) throw problem;
    return answer;
}

/**
 * @param {import("./music_db.js").MusicDB} db_helper
 * @param {string|null} [invitation] schon gescannt
 * @returns {Promise<import("./cloud.js").Cloud[]>} was dazugekommen ist oder jetzt ein Passwort hat
 */
export async function pairDevice(db_helper, invitation=null){
    let pairing = null;
    let received = [];
    let complete = false;
    try{
        pairing = invitation ? await Pairing.join(invitation) : await connect();
        if(!pairing) return [];
        const clouds = await db_helper.getClouds();
        await pairing.send({type:"have", clouds:await describe(clouds)});
        const {clouds:there} = await waitFor(pairing, pairing.next("have")) ?? {};
        if(!there) return [];

        const offer = await missingThere(clouds, there);
        // Was von drüben kommt, kann schon da sein, während hier noch gefragt wird
        const answer = pairing.next("give");
        answer.catch(() => {});
        let given = [];
        if(offer.length > 0){
            given = await confirmGive(pairing, offer);
            if(!given) return [];
        }
        await pairing.send({type:"give", clouds:given.map(pack)});
        const message = await waitFor(pairing, answer);
        if(!message) return [];
        received = await saveReceived(db_helper, Array.isArray(message.clouds) ? message.clouds : []);
        complete = true;
        // Erst gehen, wenn das andere Gerät alles hat
        await pairing.send({type:"done"});
        await Promise.race([pairing.next("done").catch(() => {}), new Promise(resolve => setTimeout(resolve, 5000))]);

        const nothing = received.length == 0 && given.length == 0;
        await userDialog({
            title:t("pair.done"),
            content:`
                <div class="pair cloud-list">
                    ${nothing ? `<p>${t("pair.nothing")}</p>` : ""}
                    ${received.length > 0 ? `<p>${t("pair.received")}</p>${received.map(cloud => cloudRow(cloud)).join("")}` : ""}
                    ${given.length > 0 ? `<p>${t("pair.given")}</p>${given.map(cloud => cloudRow(cloud)).join("")}` : ""}
                </div>`,
            confirmText:t("common.ok"),
            onlyConfirm:true
        });
    }catch(error){
        console.warn("Koppeln:", error);
        await userDialog({title:t("pair.title"), type:"error", content:`<p>${escapeHtml(error.message)}</p>`, confirmText:t("common.ok"), onlyConfirm:true});
    }finally{
        if(pairing && !complete){
            await pairing.send({type:"cancel"}).catch(() => {});
            // Mit dem Raum verschwinden auch die Nachrichten, das andere Gerät soll die letzte noch abholen
            setTimeout(() => pairing.close(), 3000);
        }else await pairing?.close();
    }
    return received;
}
