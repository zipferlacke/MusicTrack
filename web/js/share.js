import {t} from "./i18n.js";
import {callNative, isNative, toBase64} from "./native.js";

/**
 * Gibt ein Stück an andere Geräte weiter
 * @param {import("./music_db.js").MusicDB} db_helper
 * @param {{id:number, title:string}} sheet
 */
export async function shareSheet(db_helper, sheet){
    const {sheetBuffer} = await db_helper.getSheetBuffer(sheet.id);
    return await shareFile({name:sheet.title, extension:".mei", data:sheetBuffer, type:"application/xml"});
}

/**
 * Teilt eine Datei (Quick Share, AirDrop, Messenger …).
 * Kann der Browser keine Dateien teilen, wird sie heruntergeladen.
 * @param {{name:string, extension:string, data:string|Uint8Array, type:string, download?:boolean}} file download = im Browser gleich herunterladen
 * @returns {Promise<"shared"|"downloaded"|"cancelled">}
 */
export async function shareFile({name:title, extension, data, type, download=false}){
    const name = `${title.replace(/[^\p{L}\p{N} ._-]+/gu, " ").trim().slice(0, 80) || t("home.download_name")}${extension}`;

    if(isNative){
        try{
            // Auf Android öffnet sich das Teilen-Menü (Quick Share), auf dem PC landet es in den Downloads
            return await callNative("share_file", {name, data:toBase64(typeof data == "string" ? new TextEncoder().encode(data) : data)});
        }catch(error){
            console.warn("Teilen über das System nicht möglich:", error);
        }
    }

    // Chrome teilt nur bekannte Endungen. Mit .txt am Ende geht es, MusicTrack erkennt die Datei trotzdem.
    for(const fileName of download ? [] : [name, `${name}.txt`]){
        const files = [new File([data], fileName, {type:fileName.endsWith(".txt") ? "text/plain" : type})];
        if(!navigator.canShare?.({files})) continue;
        try{
            await navigator.share({files, title});
            return "shared";
        }catch(error){
            if(error.name == "AbortError") return "cancelled";
        }
    }

    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([data], {type}));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    return "downloaded";
}
