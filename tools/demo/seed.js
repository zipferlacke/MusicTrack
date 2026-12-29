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
            // Auch ohne die Frage, ob in einer Zeile zwei Stimmen stehen
            sheet.options = {...sheet.options, firstOpen:false, askedVoices:true};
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
 * und neu laden, statt auf + zu tippen (sonst wächst sie von Bild zu Bild). Mit scrollen=true stehen die
 * Zeilen untereinander, dann lässt sich zu einem Takt rollen.
 *   ["until", "(window.__zoom ??= import('/tools/demo/seed.js').then(m => window.__zoomOk = m.zoom(120))) && window.__zoomOk"]
 */
export function zoom(prozent, scrollen=false){
    const werte = {'musictrack-zoom':String(prozent), 'musictrack-scroll':scrollen ? '1' : '0'};
    if(Object.entries(werte).every(([name, wert]) => localStorage.getItem(name) == wert)) return true;
    for(const [name, wert] of Object.entries(werte)) localStorage.setItem(name, wert);
    location.reload();
    return false;
}

/**
 * Rollt zu einem Takt, seine Zeile steht dann oben. Nur mit zoom(…, true). Auf der Seite liegen bloß die Zeilen in der Nähe,
 * darum in Schritten.
 *   ["until", "(window.__takt ??= import('/tools/demo/seed.js').then(m => m.takt(11)).then(() => window.__taktOk = true)) && window.__taktOk"]
 */
export async function takt(nummer){
    const db = new MusicDB();
    const {sheetBuffer} = await db.getSheetBuffer(await db.getActiveFileId());
    const id = new DOMParser().parseFromString(sheetBuffer, 'application/xml').getElementsByTagName('measure')[nummer - 1].getAttribute('xml:id');
    const noten = document.querySelector('.notes');
    const warten = () => new Promise(fertig => setTimeout(fertig, 150));
    for(let oben = 0; oben <= noten.scrollHeight; oben += 200){
        noten.scrollTo({top:oben, behavior:'instant'});
        await warten();
        const ziel = document.querySelector(`g[id="${id}"], g[data-id="${id}"]`);
        if(!ziel) continue;
        noten.scrollBy({top:ziel.getBoundingClientRect().top - noten.getBoundingClientRect().top, behavior:'instant'});
        return warten();
    }
    throw new Error(`Takt ${nummer} nicht gefunden`);
}

/**
 * Öffnet eine Beispiel-Cloud, ohne Netz: Die Ordnerliste kommt von hier. In den Einstellungen gespeichert wird nichts.
 *   ["until", "(window.__cloud ??= import('/tools/demo/seed.js').then(m => m.cloud())) && document.querySelector('dialog[open] [data-get]')"]
 */
export async function cloud(){
    const ordner = {
        '':['Orchester/', 'Unterricht/', 'Programm Sommer.musicxml'],
        'Orchester':['Bläser/', 'Streicher/', 'Ode an die Freude.musicxml'],
        'Orchester/Bläser':['Trompete 1.musicxml', 'Trompete 2.musicxml', 'Posaune.musicxml'],
        'Orchester/Streicher':['Violine.musicxml', 'Cello.musicxml'],
        'Unterricht':['Bruder Jakob.musicxml', 'Menuett.mxl'],
    };
    const wurzel = 'https://cloud.example/';
    const holen = window.fetch;
    window.fetch = async (adresse, optionen) => {
        if(!String(adresse).endsWith('api/webdav.php')) return holen(adresse, optionen);
        const pfad = decodeURIComponent(optionen.headers['X-Dav-Url'].slice(wurzel.length)).replace(/\/$/, '');
        const eintrag = (name, i) => `<d:response><d:href>${encodeURI(`/${name}`)}</d:href><d:propstat><d:prop><d:resourcetype>${name.endsWith('/') || !name ? '<d:collection/>' : ''}</d:resourcetype><d:getetag>"${name}"</d:getetag><d:getcontentlength>${name.endsWith('/') ? 0 : 180000 + 70000 * i}</d:getcontentlength></d:prop></d:propstat></d:response>`;
        const oben = pfad ? `${pfad}/` : '';
        return new Response(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${eintrag(oben)}${(ordner[pfad] ?? []).map((name, i) => eintrag(oben + name, i)).join('')}</d:multistatus>`);
    };
    const {browseCloud} = await import('/web/js/cloud_browser.js');
    browseCloud(new MusicDB(), {id:1, name:'Orchester-Noten', type:'webdav', root:wurzel, base:wurzel, user:'', password:'', mode:'read'});
}
