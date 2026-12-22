/** Ab dieser Quote gilt ein Takt als sicher (entspricht „gelb“) */
const WEAK_BELOW = 1 - 25/75;
/** Ab diesem Anteil unsicherer Takte lohnt sich das Üben einzelner Stellen nicht mehr */
const WHOLE_FROM = 0.5;
const MAX_SPOTS = 3;

/**
 * @typedef {{score:number, runs:number, index:number, n:string}} MeasureStat
 * @typedef {{from:number, to:number, label:string, score:number}} Spot
 */

/**
 * Verrechnet einen Durchgang mit den bisherigen Werten. Neuere Durchgänge zählen mehr.
 * @param {Object<string, MeasureStat>} stats
 * @param {Object<string, {sum:number, count:number}>} run Ergebnis je Takt-Id
 * @param {{id:string, n:string}[]} measures
 * @returns {Object<string, MeasureStat>}
 */
export function mergeRun(stats, run, measures){
    const merged = {...stats};
    measures.forEach(({id, n}, index) => {
        if(!run[id]) return;
        const score = run[id].sum / run[id].count;
        const old = merged[id];
        merged[id] = {index, n, runs:(old?.runs ?? 0) + 1, score:old ? old.score*0.4 + score*0.6 : score};
    });
    return merged;
}

/**
 * Was sollte als Nächstes geübt werden?
 * - noch nie gespielt: einmal ganz durchspielen
 * - mindestens die Hälfte unsicher: das ganze Stück
 * - sonst: die höchstens drei schwächsten Stellen, danach einmal ganz
 * @param {Object<string, MeasureStat>} stats
 * @returns {{kind:"new"|"whole"|"spots"|"good", spots:Spot[]}}
 */
export function recommend(stats){
    const played = Object.values(stats ?? {}).sort((a, b) => a.index - b.index);
    if(played.length == 0) return {kind:"new", spots:[]};

    const weak = played.filter(({score}) => score < WEAK_BELOW);
    if(weak.length == 0) return {kind:"good", spots:[]};
    if(weak.length / played.length >= WHOLE_FROM) return {kind:"whole", spots:[]};

    // Benachbarte Takte zu einer Stelle zusammenfassen
    const groups = [];
    for(const measure of weak){
        const last = groups.at(-1);
        if(last && last.at(-1).index == measure.index-1) last.push(measure);
        else groups.push([measure]);
    }
    const spots = groups.map(group => {
        const [first, last] = [group[0], group.at(-1)];
        return {
            from:first.index,
            to:last.index,
            label:first === last ? `Takt ${first.n}` : `Takt ${first.n}–${last.n}`,
            score:group.reduce((sum, {score}) => sum + score, 0) / group.length
        };
    });
    return {kind:"spots", spots:spots.sort((a, b) => a.score - b.score).slice(0, MAX_SPOTS)};
}

/**
 * Zeigt die Übe-Empfehlung in der Notenansicht
 * @param {import("./music_engine.js").MusicEngine} engine
 * @param {HTMLElement} elm
 */
export function initPractice(engine, elm){
    const show = () => {
        const {kind, spots} = recommend(engine.sheetData.measureStats);
        const text = {
            new:"Einmal ganz durchspielen, danach stehen hier die Stellen zum Üben.",
            whole:"Viele Takte sitzen noch nicht. Am besten das ganze Stück langsam üben.",
            spots:"Diese Stellen zuerst, danach einmal das ganze Stück:",
            good:"Alles sitzt. Zum Festigen einmal ganz durchspielen."
        }[kind];
        elm.innerHTML = `<p><span class="msr">exercise</span><span></span></p><div class="spots"></div>`;
        elm.querySelector("p span:last-child").textContent = text;

        // Zurück zum ganzen Stück braucht es nur, wenn gerade ein Teil eingestellt ist
        for(const spot of [...spots, ...(engine.section ? [{label:"Ganzes Stück"}] : [])]){
            const button = document.createElement("button");
            button.className = "button";
            const section = spot.from === undefined ? null : {from:spot.from, to:spot.to};
            const isActive = section ? engine.section?.from == section.from && engine.section?.to == section.to : !engine.section;
            button.setAttribute("aria-pressed", isActive);
            button.textContent = section ? `${spot.label} · ${(spot.score*100).toFixed(0)} %` : spot.label;
            button.addEventListener("click", () => {
                engine.setSection(section);
                engine.sheetData.htmlElm.sheetNotes.querySelectorAll("g.measure")[section?.from ?? 0]?.scrollIntoView({behavior:"smooth", block:"center"});
            });
            elm.querySelector(".spots").append(button);
        }
    };
    for(const event of ["sheet", "section", "stats"]) engine.addEventListener(event, show);
}
