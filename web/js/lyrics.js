/**
 * Verovio misst Text mit den Maßen von „Times“. Android kennt die Schrift nicht und nimmt eine breitere, dann laufen die
 * Silben ineinander. Deshalb liegt unter dem Namen eine mit genau denselben Maßen bei (css/controll.css, fonts/).
 */
const FONT = "Times";
/** Kleiner wird der Liedtext nie */
const MIN = 0.5;
/** Platz bis zur nächsten Silbe, im Verhältnis zur Schriftgröße */
const GAP = 0.2;
const HYPHEN_GAP = 0.45;

let context = null;

/** Muss vor fitLyrics() fertig sein, sonst misst der Browser mit einer anderen Schrift */
export async function loadLyricFont(){
    await Promise.all(["", "italic ", "bold "].map(style => document.fonts.load(`${style}20px ${FONT}`))).catch(error => console.warn("Schrift für den Liedtext:", error));
}

/** @param {string} text @returns {number} Breite im Verhältnis zur Schriftgröße */
function widthOf(text){
    context ??= document.createElement("canvas").getContext("2d");
    context.font = `100px ${FONT}, serif`;
    return context.measureText(text).width/100;
}

/**
 * Passt ein Takt nicht in die Breite, schiebt Verovio die Noten zusammen und der Liedtext überlappt.
 * Er wird dann im ganzen Stück gleichmäßig so viel kleiner, dass jede Silbe Platz hat.
 * @param {SVGSVGElement} svg von Verovio, noch nicht auf der Seite
 */
export function fitLyrics(svg){
    const texts = [];
    let factor = 1;
    for(const system of svg.querySelectorAll("g.system")){
        const lines = new Map();
        for(const syllable of system.querySelectorAll(".verse > .syl")){
            const text = syllable.querySelector(":scope > text");
            const parts = [...(text?.querySelectorAll("tspan[font-size]") ?? [])];
            const content = parts.map(({textContent}) => textContent).join("");
            if(!content.trim()) continue;
            const size = parseFloat(parts[0].getAttribute("font-size"));
            const entry = {text, parts, size, x:Number(text.getAttribute("x")), width:widthOf(content)*size, gap:size*(syllable.querySelector(":scope > rect") ? HYPHEN_GAP : GAP)};
            texts.push(entry);
            const y = text.getAttribute("y");
            lines.set(y, [...(lines.get(y) ?? []), entry]);
        }
        for(const line of lines.values()){
            line.sort((a, b) => a.x - b.x);
            line.forEach((entry, index) => {
                const next = line[index+1];
                if(!next || entry.x + entry.width <= next.x) return;
                // Beide werden um ihre Mitte kleiner
                factor = Math.min(factor, (2*(next.x - entry.x - entry.gap) - entry.width + next.width)/(entry.width + next.width));
            });
        }
    }
    if(factor == 1) return;
    factor = Math.max(factor, MIN);
    for(const {text, parts, x, width} of texts){
        text.setAttribute("x", Math.round(x + width*(1 - factor)/2));
        for(const part of parts) part.setAttribute("font-size", `${Math.round(parseFloat(part.getAttribute("font-size"))*factor)}px`);
    }
}
