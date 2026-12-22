/**
 * Brücke zur nativen App. Im Browser ist sie nicht vorhanden, dann liefert isNative false.
 */
const tauri = (window.__TAURI__ ?? outerTauri())?.core;

/** Während einer Session liegt die Übersicht in einem Rahmen, dort gibt es die Brücke nur außen */
function outerTauri(){
    try{
        return window.parent.__TAURI__;
    }catch{
        return undefined;
    }
}

export const isNative = Boolean(tauri);

/**
 * Ruft einen Befehl der nativen App auf
 * @param {string} command
 * @param {object} [args]
 * @returns {Promise<*>}
 */
export function callNative(command, args={}){
    if(!tauri) return Promise.reject(new Error("Nur in der nativen App verfügbar"));
    return tauri.invoke(`plugin:musictrack|${command}`, args);
}

/** @param {Uint8Array} bytes */
export function toBase64(bytes){
    let text = "";
    for(let index = 0; index < bytes.length; index += 0x8000) text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    return btoa(text);
}

/** @param {string} text */
export function fromBase64(text){
    return Uint8Array.from(atob(text), char => char.charCodeAt(0));
}
