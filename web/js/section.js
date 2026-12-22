import {t} from "./i18n.js";

/**
 * „Takt 5“ oder „Takt 5–8“
 * @param {string} from Taktnummer
 * @param {string} to
 */
export const measureLabel = (from, to) => from == to ? t("play.measure", {n:from}) : t("play.measures", {from, to});

/**
 * Beschriftung für einen Abschnitt
 * @param {{id:string, n:string}[]} measures
 * @param {{from:number, to:number}|null} section
 * @returns {string}
 */
export function sectionLabel(measures, section){
    if(!section) return t("play.everything");
    const from = measures[section.from]?.n;
    const to = measures[section.to]?.n;
    return measureLabel(from, to);
}
