/**
 * Kammerton: Frequenz vom A4. Gilt auf diesem Gerät für alle Stücke.
 */
export const DEFAULT_TUNING = 440;
/** Von Barock (415 Hz) bis weit über Orchesterstimmung */
export const TUNING_RANGE = {min:400, max:480};
const KEY = "musictrack-tuning";

/** @param {*} value */
const isValid = (value) => value >= TUNING_RANGE.min && value <= TUNING_RANGE.max;

/** @returns {number} Hz */
export function getTuning(){
    const value = Number(localStorage.getItem(KEY));
    return isValid(value) ? value : DEFAULT_TUNING;
}

/** @param {number} value Hz, alles außerhalb vom Bereich ändert nichts */
export function setTuning(value){
    if(typeof value == "number" && isValid(value)) localStorage.setItem(KEY, value);
}

/** Abstand zu 440 Hz in Cent, für das Vorspielen */
export const tuningCents = () => 1200*Math.log2(getTuning()/DEFAULT_TUNING);
