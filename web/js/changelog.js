/**
 * Eine Version aus appdata/messages.json als HTML. Zeilen mit „- “ werden zur Liste, der Rest zu Absätzen.
 *
 * Bis 1.0.5 hängt die App die Zeilen nur mit <br> aneinander. Dort zeigt noch der alte Code das Update an,
 * deshalb bleibt „changes“ eine einfache Liste von Zeilen.
 * @param {string[]} lines
 * @returns {string}
 */
export function changesHtml(lines){
    // Ältere Einträge haben keine Striche, da ist jede Zeile ein Punkt
    if(!lines.some(line => line.startsWith("- "))) return `<ul>${lines.map(line => `<li>${line}</li>`).join("")}</ul>`;
    return lines
        .map(line => line.startsWith("- ") ? `<li>${line.slice(2)}</li>` : line && `<p>${line}</p>`)
        .join("")
        .replace(/(<li>.*?<\/li>)+/g, "<ul>$&</ul>");
}
