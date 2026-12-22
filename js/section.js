/**
 * Beschriftung für einen Abschnitt
 * @param {{id:string, n:string}[]} measures
 * @param {{from:number, to:number}|null} section
 * @returns {string}
 */
export function sectionLabel(measures, section){
    if(!section) return "Alles";
    const from = measures[section.from]?.n;
    const to = measures[section.to]?.n;
    return from == to ? `Takt ${from}` : `Takt ${from}–${to}`;
}
