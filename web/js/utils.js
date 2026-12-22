/**
 * Macht Text sicher für innerHTML. Titel und Namen kommen aus fremden Dateien.
 * @param {*} text
 * @returns {string}
 */
export function escapeHtml(text){
    return String(text ?? "").replace(/[&<>"']/g, char => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"}[char]));
}

/**
 * Vergleichbare Schreibweise für die Suche (ohne Akzente, klein geschrieben)
 * @param {*} text
 * @returns {string}
 */
export function searchable(text){
    return String(text ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}

/**
 * Prüfsumme von einem Text (SHA-256)
 * @param {string} text
 * @returns {Promise<string>}
 */
export async function hashText(text){
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Fehlt in einer Datei der Komponist, steht in der Datenbank „Unbekannt“. Anzeigen muss man das nicht.
 * @param {string} composer
 * @returns {string}
 */
export const composerName = (composer) => composer == "Unbekannt" ? "" : composer ?? "";
