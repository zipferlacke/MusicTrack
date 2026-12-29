/**
 * Gesangsstimmen klingen nach Gesang, auch wenn in der Datei nur Klavier oder gar kein Klang steht.
 * „voice_oohs“, weil „choir_aahs“ erst nach 100 bis 200 ms richtig da ist und damit hinter dem Takt herhinkt.
 */
export const SINGING = "voice_oohs";

/** Klaviere und andere Tasteninstrumente, die Notenprogramme als Ersatz eintragen */
const LAST_KEYBOARD = 7;

const word = (list) => new RegExp(`(?<!\\p{L})(?:${list})(?!\\p{L})`, "iu");
/** Heißt eindeutig nach Gesang */
const SINGER = word("sopran\\p{L}*|mezzo\\p{L}*|contralto|alti|tenor\\p{L}*|tenöre|ténors?|chor|choir|ch[oœ]e?ur|chorus|coro|kor|kör|chór|satb|ssa|ssaa|ttbb|gesang|sänger\\p{L}*|singstimme\\p{L}*|vocals?|voice|voix|voce|voci|sang|sång|śpiew|frauen|männer|women|men|kinderchor|cantus|s ?\\d");
/** Kann auch ein Instrument sein, zählt nur neben anderen Gesangsstimmen */
const MAYBE = word("alto?s?|bass|bässe|bassi?|basse|basso|bas|basy|bar[iy]tone?s?|bariton[ei]?|stimme|stemme|stämma|głos|melodie|melody|[satb]{1,4}|[atb] ?\\d|ms");
const INSTRUMENT = /sax|horn|posaun|tromb|puzon|flöt|flut|flût|fløyt|flet|record|klar|clar|git|guit|kontrab|contrab|kontra|tub|tromp|trump|klav|clav|pian|keyb|orgel|organ|orgue|string|streich|viol|brat|cell|gamb|euph|fag|basso ?cont|e-?bas|drum|schlag|harf|harp|akk|acc|dulz|obo/i;

/**
 * @param {import("./types.js").Instrument[]} instruments
 * @param {Document} xml MEI
 * @returns {Set<number>} Ids der Gesangsstimmen, deren Klang ersetzt werden soll
 */
export function findSingers(instruments, xml){
    const withText = new Set([...xml.querySelectorAll("staff:has(verse)")].map(staff => Number(staff.getAttribute("n"))));
    const kinds = instruments.map(({name, midiNumber, staffNumbers}) => {
        // In Klammern steht nur der Klang, weil in der Datei kein Name war
        const label = name?.startsWith("(") ? "" : name ?? "";
        if(midiNumber > LAST_KEYBOARD || staffNumbers.length > 1 || INSTRUMENT.test(label)) return "no";
        if(SINGER.test(label) || staffNumbers.some(staff => withText.has(staff))) return "yes";
        return MAYBE.test(label) ? "maybe" : "no";
    });
    const hasSinger = kinds.includes("yes");
    // Auch „Alt“ und „Bass“ allein ergeben einen Chor
    const isChoir = hasSinger || kinds.filter(kind => kind == "maybe").length > 1;
    return new Set(instruments.filter((_, index) => kinds[index] == "yes" || (isChoir && kinds[index] == "maybe")).map(({id}) => id));
}
