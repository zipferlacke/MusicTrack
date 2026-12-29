/**
 * Beispieldaten für die Screenshots (tools/takeshots.json): Stücke, Ordner, ein Konzert, Punkte.
 *
 * Aufnehmen (der Server zeigt nur web/ und tools/demo/, nicht das ganze Projekt):
 *   mkdir -p /tmp/mt-shots/tools && ln -sfn "$PWD/web" /tmp/mt-shots/web && ln -sfn "$PWD/tools/demo" /tmp/mt-shots/tools/demo
 *   (cd /tmp/mt-shots && python3 -m http.server 8765 --bind 127.0.0.1) &
 *   gjs ../takeShots/takeShots.js all tools/takeshots.json
 *
 * takeShots kennt kein „Skript ausführen“ – darum läuft das als Bedingung eines until-Schritts:
 *   ["until", "(window.__demo ??= import('/tools/demo/seed.js').then(m => m.seed())) && window.__demoFertig"]
 * Beim ersten Mal wird eingespielt und die Seite neu geladen; danach ist alles da und es geht weiter.
 *
 * Die Noten selbst (*.mxl, *.musicxml) liegen nur lokal in tools/demo/ und stehen nicht im
 * Repository – „Stubs, der kleine Osterhase“ ist urheberrechtlich geschützt.
 */
import {MusicDB} from '/web/js/music_db.js';
import {importFiles} from '/web/js/import_files.js';

const STUECKE = [
    {datei:'osterhase.musicxml',           ordner:'Ostern', punkte:0.82, vor:1},
    {datei:'schwerstarbeit-bass.musicxml', ordner:'Band',   punkte:0.76, vor:3,  titel:'SchwerstArbeit (Bass)'},
    {datei:'schwerstarbeit.musicxml',      ordner:'Band',   punkte:0.54, vor:26, titel:'SchwerstArbeit'},
    {datei:'bruder-jakob.musicxml',        ordner:null,     punkte:0.93, vor:50},
];
const STUNDE = 3600 * 1000;

export async function seed(){
    const fehler = console.error;
    window.__demoLog = [];
    console.error = (...a) => { window.__demoLog.push(a.map(x => x?.stack ?? String(x)).join(' ')); fehler(...a); };
    const db = new MusicDB();
    const raw = await db.dbPromise;
    // Kein Willkommen, keine Neuigkeiten-Meldung
    const version = (await (await fetch('/web/appdata/messages.json')).json()).changelog[0].version;
    await raw.put('settings', {setting_name:'isFirstTime', value:false});
    await db.setAppVersion(version);
    localStorage.setItem('musictrack-news', version);

    if((await db.getAllSheetMetadata()).length > 0){
        window.__demoFertig = true;
        return true;
    }

    const ordner = {};
    for(const name of ['Band', 'Ostern']) ordner[name] = await db.saveFolder({name, parentId:null});

    const ids = {};
    for(const s of STUECKE){
        const antwort = await fetch(`/tools/demo/${s.datei}`);
        const datei = new File([await antwort.blob()], s.datei, {type:'application/octet-stream'});
        const {ids:[id], failed} = await importFiles(db, [datei], {folderId:s.ordner ? ordner[s.ordner] : null});
        if(failed.length) throw new Error(`nicht lesbar: ${failed} – ${window.__demoLog?.join(' | ')}`);
        ids[s.datei] = id;
        await db.updateSheet(id, sheet => {
            sheet.score = s.punkte;
            if(s.titel) sheet.title = s.titel;
            if(s.untertitel) sheet.subtitle = s.untertitel;
            sheet.lastUsed = Date.now() - s.vor * STUNDE;
            sheet.options = {...sheet.options, firstOpen:false};
        });
    }

    await anmerkungen(db, ids['osterhase.musicxml']);
    await db.saveConcert({name:'Frühlingskonzert', items:[ids['bruder-jakob.musicxml'], ids['osterhase.musicxml'], ids['schwerstarbeit-bass.musicxml']]});
    await db.setActiveFileId(ids['osterhase.musicxml']);

    location.reload();
    return false;
}

/**
 * Handschrift und eine Textnotiz auf dem Osterhasen – so wie man sie in der App mit Stift und
 * Fingertipp setzt. Takte und Noten werden über ihre Ids in der gespeicherten Datei gefunden.
 */
async function anmerkungen(db, id){
    const {sheetBuffer} = await db.getSheetBuffer(id);
    const mei = new DOMParser().parseFromString(sheetBuffer, 'application/xml');
    const xmlId = elm => elm.getAttribute('xml:id');
    const takte = [...mei.getElementsByTagName('measure')];
    // Violine = erste Notenzeile
    const noten = takt => [...takt.getElementsByTagName('staff')].find(st => st.getAttribute('n') == '1')?.getElementsByTagName('note') ?? [];

    // Gelb markiert: der Anfang vom Refrain (Takt 11 und 12)
    const marker = {id:'demo-marker', tool:'marker', color:'#f9a825', width:3.2, staff:1,
        parts:[takte[10], takte[11]].map(t => ({measure:xmlId(t), points:[[0.04, 2], [0.96, 2]]}))};
    // Roter Kreis um die Stelle in Takt 13
    const kreis = {id:'demo-kreis', tool:'pen', color:'#d32f2f', width:0.28, staff:1, measure:xmlId(takte[12]), x:0.72,
        points:Array.from({length:37}, (_, i) => {
            const w = i / 36 * 2 * Math.PI * 1.05;
            return [2.1 * Math.cos(w), 2 + 3.1 * Math.sin(w), 0.6];
        })};
    const notiz = noten(takte[12])[0];

    await db.updateSheet(id, sheet => {
        sheet.ink = [marker, kreis];
        if(notiz) sheet.noteAnnotations = [{id:xmlId(notiz), text:'Luft holen!'}];
    });
}

/**
 * Feste Notengröße für eine Aufnahme. Die App merkt sich die Größe im Browser – darum setzen
 * und neu laden, statt auf + zu tippen (sonst wächst sie von Bild zu Bild).
 *   ["until", "(window.__zoom ??= import('/tools/demo/seed.js').then(m => window.__zoomOk = m.zoom(120))) && window.__zoomOk"]
 */
export function zoom(prozent){
    if(localStorage.getItem('musictrack-zoom') == String(prozent)) return true;
    localStorage.setItem('musictrack-zoom', String(prozent));
    location.reload();
    return false;
}
