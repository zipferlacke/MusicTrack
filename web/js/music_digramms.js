import {t} from "./i18n.js";

export class MusicDiagrams{
    /**
     * Erstellt ein SVG-Diagramm für Noten, darüber steht der gespielte Ton
     * @param {{id:string, centVarianceAnalyse:number, centVarianceOk:number, centVarianceTop:number, width:number}} param0 
     * @returns {HTMLElement} 
     */
    createNoteDiagram({id, centVarianceAnalyse=75, centVarianceOk=12.5, centVarianceTop=7.5, width=500}){
        const height = centVarianceAnalyse*2;
        const variance = centVarianceAnalyse;
        const parser = new DOMParser();

        const svgHTML = `
        <div class="noteDiagram" id="noteDiagram_${id}">
        <output class="played"></output>
        <svg viewBox="0 ${-variance} ${width} ${height}" width="${width}" height="200px" preserveAspectRatio="none">
            <rect x="0" y="${-variance}" width="${width}" height="${height}" fill="var(--noteDiagram_red)" />
            <rect x="0" y="-${centVarianceOk}" width="${width}" height="${centVarianceOk*2}" fill="var(--noteDiagram_yellow)" />
            <rect x="0" y="-${centVarianceTop}" width="${width}" height="${centVarianceTop*2}" fill="var(--noteDiagram_green)" />
            <line x1="0" y1="0" x2="${width}" y2="0" stroke="var(--noteDiagram_line)" stroke-dasharray="2" stroke-width="1" opacity="0.5" />
            <text id="score_text" x="${width - 10}" y="${-variance + 20}" text-anchor="end" fill="white" pointer-events: none;">0%</text>
            <g id="data_layer"></g>
            <g class="direction" fill="var(--text-color)" display="none">
                <path d="M-46 9 V-1 H-53 L-41 -13 L-29 -1 H-36 V9 Z" />
                <text x="-20" y="0" dominant-baseline="central" font-size="24" font-weight="600"></text>
            </g>
        </svg>
        </div>`;
        return document.createRange().createContextualFragment(svgHTML).firstElementChild;
    }
    
    /**
     * Updatet ein SVG-Diagramm einer Note
     * @param {string} id 
     * @param {number[]} divergations 
     * @param {number} max 
     * @param {HTMLElement} diagram 
     * @param {number} [direction] weit daneben: 1 = höher, -1 = tiefer spielen
     * @param {string} [played] Name vom Ton, der gerade gespielt wird
     */
    updateNoteDiagram(score, divergations, maxPoints, diagram, direction=0, played=""){
        const svg = diagram.querySelector("svg");
        this.#showDirection(svg, direction);
        diagram.querySelector(".played").textContent = played;
        const stepWidth = parseInt(svg.getAttribute("width"))/maxPoints;
        const dataLayer = svg.querySelector(`#data_layer`);
        svg.querySelector(`#score_text`).textContent =  (score*100).toFixed(0) + "%";
        dataLayer.innerHTML = "";

        let lastX = null;
        let lastY = null;

        // 2. Neue Elemente generieren
        let elements = "";
        for (let i=0; i<divergations.length; i++){
            const y =  divergations[i] != null? -divergations[i]:null;
            const x = i * stepWidth;
            if(y != null) elements += `<circle cx="${x}" cy="${y}" r="1" fill="var(--noteDiagram_line)" />`;
            if(y!= null && lastY != null){
                elements += `<line x1="${lastX}" y1="${lastY}" x2="${x}" y2="${y}" stroke="var(--noteDiagram_line)" stroke-width="1" stroke-linecap="round" />`;
            }
            lastX = x;
            lastY = y;
        }
        dataLayer.innerHTML = elements;
    }

    /**
     * Der Pfeil steht dort, wo man gerade ist (zu tief = unten), und zeigt zur Mitte
     * @param {SVGElement} svg
     * @param {number} direction
     */
    #showDirection(svg, direction){
        const group = svg.querySelector(".direction");
        if(direction == 0) return group.setAttribute("display", "none");
        const {width, height, y} = svg.viewBox.baseVal;
        const box = svg.getBoundingClientRect();
        // Das Diagramm wird in die Breite gezogen oder gestaucht, der Pfeil soll das nicht mitmachen
        const stretch = box.width > 0 ? (box.height/height)/(box.width/width) : 1;
        group.setAttribute("transform", `translate(${width/2} ${-direction*y*0.68}) scale(${stretch} 1)`);
        group.querySelector("path").setAttribute("transform", direction < 0 ? "translate(0 -4) scale(1 -1)" : "");
        group.querySelector("text").textContent = direction > 0 ? t("play.higher") : t("play.lower");
        group.removeAttribute("display");
    }
}
