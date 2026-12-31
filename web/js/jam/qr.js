import {t} from "../i18n.js";

const LOGO = new URL("../../appdata/mTrack-192.png", import.meta.url).href;

const MAX_WITH_LOGO = 400;

/**
 * QR-Codes anzeigen und mit der Kamera lesen
 */

/**
 * @param {HTMLElement} elm
 * @param {string} content
 * @param {{logo?:boolean}} [param2] Logo in der Mitte. Bei langen Inhalten bleibt es weg, die sind so schon schwer zu lesen.
 */
export async function showQr(elm, content, {logo=false}={}){
    elm.replaceChildren();
    elm.dataset.content = content;
    try{
        const {default:QRCodes} = await import("../../libs/wuefl-libs/qrcode/qrcode-min.js");
        // qrcode-min.js liest „obj“ statt „qrcodeObj“. Kann weg, sobald das in den wuefl-libs behoben ist.
        globalThis.obj = elm;
        // Das Logo verdeckt einen Teil, das gleicht die höchste Fehlerkorrektur aus
        if(logo && content.length <= MAX_WITH_LOGO) QRCodes([elm], LOGO, undefined, undefined, {errorCorrection:"H"});
        else QRCodes([elm]);
    }catch(error){
        console.warn("QR-Code nicht verfügbar:", error);
        elm.textContent = t("jam.no_qr");
    }
}

/**
 * Sucht im Kamerabild nach einem QR-Code
 * @param {HTMLVideoElement} video
 * @param {(text:string)=>boolean} onCode true = passt, Kamera aus
 * @returns {Promise<Function>} Kamera ausschalten
 */
export async function scanQr(video, onCode){
    let stream;
    try{
        [stream] = await Promise.all([
            navigator.mediaDevices.getUserMedia({video:{facingMode:"environment", width:{ideal:1280}}}),
            import("../libs/jsQR.js")
        ]);
    }catch(error){
        console.warn("Kamera:", error);
        throw new Error(t("jam.no_camera"));
    }
    video.srcObject = stream;
    video.muted = true;
    // Safari zeigt das Bild sonst im Vollbild
    video.playsInline = true;
    await video.play().catch(() => {});

    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", {willReadFrequently:true});
    let timer = null;
    const stop = () => {
        clearTimeout(timer);
        timer = null;
        stream.getTracks().forEach(track => track.stop());
        video.srcObject = null;
    };
    const look = () => {
        if(video.videoWidth > 0){
            const scale = Math.min(1, 800/Math.max(video.videoWidth, video.videoHeight));
            canvas.width = Math.round(video.videoWidth*scale);
            canvas.height = Math.round(video.videoHeight*scale);
            context.drawImage(video, 0, 0, canvas.width, canvas.height);
            const {data, width, height} = context.getImageData(0, 0, canvas.width, canvas.height);
            const text = self.jsQR(data, width, height, {inversionAttempts:"dontInvert"})?.data;
            if(text && onCode(text)){
                stop();
                return;
            }
        }
        timer = setTimeout(look, 120);
    };
    look();
    return stop;
}
