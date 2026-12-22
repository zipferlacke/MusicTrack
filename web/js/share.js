import {t} from "./i18n.js";
import {callNative, isNative, toBase64} from "./native.js";

/**
 * Gibt ein Stück an andere Geräte weiter (Quick Share, AirDrop, Messenger …).
 * Kann der Browser keine Dateien teilen, wird es heruntergeladen.
 * @param {import("./music_db.js").MusicDB} db_helper
 * @param {{id:number, title:string}} sheet
 * @returns {Promise<"shared"|"downloaded"|"cancelled">}
 */
export async function shareSheet(db_helper, sheet){
    const {sheetBuffer} = await db_helper.getSheetBuffer(sheet.id);
    const name = `${sheet.title.replace(/[^\p{L}\p{N} ._-]+/gu, " ").trim().slice(0, 80) || t("home.download_name")}.mei`;

    if(isNative){
        try{
            // Auf Android öffnet sich das Teilen-Menü (Quick Share), auf dem PC landet es in den Downloads
            return await callNative("share_file", {name, data:toBase64(new TextEncoder().encode(sheetBuffer))});
        }catch(error){
            console.warn("Teilen über das System nicht möglich:", error);
        }
    }

    // Chrome teilt nur bekannte Endungen. Mit .txt am Ende geht es, MusicTrack erkennt die Datei trotzdem.
    for(const fileName of [name, `${name}.txt`]){
        const files = [new File([sheetBuffer], fileName, {type:fileName.endsWith(".txt") ? "text/plain" : "application/xml"})];
        if(!navigator.canShare?.({files})) continue;
        try{
            await navigator.share({files, title:sheet.title});
            return "shared";
        }catch(error){
            if(error.name == "AbortError") return "cancelled";
        }
    }

    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([sheetBuffer], {type:"application/xml"}));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    return "downloaded";
}
