/** „Meine Stimme hervorheben“ im Mischpult: Lautstärke in Prozent. Gilt für alle Stücke auf diesem Gerät. */
const DEFAULT = {own:75, others:35};
const KEY = "musictrack-emphasis";

const clamp = (value, fallback) => Number.isFinite(value) ? Math.round(Math.min(Math.max(value, 0), 100)) : fallback;

/** @returns {{own:number, others:number}} */
export function getEmphasis(){
    try{
        const {own, others} = JSON.parse(localStorage.getItem(KEY)) ?? {};
        return {own:clamp(own, DEFAULT.own), others:clamp(others, DEFAULT.others)};
    }catch{
        return {...DEFAULT};
    }
}

/** @param {{own?:number, others?:number}} change Leere Felder setzen auf den Standard zurück */
export function setEmphasis(change){
    const {own, others} = {...getEmphasis(), ...change};
    localStorage.setItem(KEY, JSON.stringify({own:clamp(own, DEFAULT.own), others:clamp(others, DEFAULT.others)}));
}
