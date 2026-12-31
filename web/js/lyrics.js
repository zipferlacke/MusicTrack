/**
 * Verovio misst Text mit den Maßen von „Times“. Android kennt die Schrift nicht und nimmt eine breitere, dann laufen die
 * Silben ineinander. Deshalb liegt unter dem Namen eine mit genau denselben Maßen bei (css/controll.css, fonts/).
 */
const FONT = "Times";
/** So klein wird eine ganze Zeile höchstens, darunter wird es schlecht lesbar */
const MIN_LINE = 0.8;
/** Reicht das an einer Stelle nicht, werden nur die Silben kleiner, die sich dort berühren */
const MIN = 0.55;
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
 * Er wird dann nur in dieser Zeile etwas kleiner, der Rest vom Stück bleibt, wie er ist.
 * @param {SVGSVGElement} svg von Verovio, noch nicht auf der Seite
 */
export function fitLyrics(svg){
    for(const system of svg.querySelectorAll("g.system")){
        const texts = [];
        let factor = 1;
        const lines = new Map();
        for(const syllable of system.querySelectorAll(".verse > .syl")){
            const text = syllable.querySelector(":scope > text");
            const parts = [...(text?.querySelectorAll("tspan[font-size]") ?? [])];
            const content = parts.map(({textContent}) => textContent).join("");
            if(!content.trim()) continue;
            const size = parseFloat(parts[0].getAttribute("font-size"));
            const entry = {text, parts, needed:1, size, x:Number(text.getAttribute("x")), width:widthOf(content)*size, gap:size*(syllable.querySelector(":scope > rect") ? HYPHEN_GAP : GAP)};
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
                const needed = (2*(next.x - entry.x - entry.gap) - entry.width + next.width)/(entry.width + next.width);
                factor = Math.min(factor, needed);
                for(const syllable of [entry, next]) syllable.needed = Math.min(syllable.needed, needed);
            });
        }
        if(factor == 1) continue;
        const common = Math.max(factor, MIN_LINE);
        for(const {text, parts, x, width, needed} of texts){
            const own = Math.max(Math.min(common, needed), MIN);
            text.setAttribute("x", Math.round(x + width*(1 - own)/2));
            for(const part of parts) part.setAttribute("font-size", `${Math.round(parseFloat(part.getAttribute("font-size"))*own)}px`);
        }
    }
}
