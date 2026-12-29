const APP_VERSION = 'v2.1.1';
/** Beim Entwickeln immer die neuen Dateien, der Cache dient nur noch ohne Netz */
const IS_LOCAL = ["localhost", "127.0.0.1", "[::1]"].includes(self.location.hostname);
const networkFirst = ["/sw.js", "/appdata/messages.json", "/appdata/manifest.json", "/news/"];
/** Ab dieser Version fragt die Seite, bevor es weitergeht (js/sw-functions.js). Ältere kennen das noch nicht. */
const ASKS_SINCE = [2, 1, 0];

// Alles, was die App ohne Netz braucht (Probe ohne Internet, native App).
// Neue Dateien hier eintragen, tools/check-offline.mjs prüft die Liste.
// Was hier fehlt, landet beim ersten Aufruf im Cache.
const urlsToCache = [
    "./",
    "index.html",
    "app.html",
    "concert.html",
    "help.html",
    "settings.html",
    "tuner.html",
    "favicon.svg",
    "css/app.css",
    "css/colors.css",
    "css/concert.css",
    "css/controll.css",
    "css/index.css",
    "css/ink.css",
    "css/jam.css",
    "css/library.css",
    "css/play.css",
    "css/help.css",
    "css/settings.css",
    "css/tuner.css",
    "js/app.js",
    "js/busy.js",
    "js/cloud.js",
    "js/cloud_browser.js",
    "js/cloud_dialog.js",
    "js/concert.js",
    "js/concert_bar.js",
    "js/concert_file.js",
    "js/dialog.js",
    "js/drag_sort.js",
    "js/help.js",
    "js/i18n.js",
    "js/import_files.js",
    "js/info.js",
    "js/index.js",
    "js/ink.js",
    "js/ink_tools.js",
    "js/jam/clock.js",
    "js/jam/frames.js",
    "js/jam/jam.js",
    "js/jam/join.js",
    "js/jam/peer.js",
    "js/jam/qr.js",
    "js/jam/room.js",
    "js/jam/server_transport.js",
    "js/jam/session.js",
    "js/jam/signal.js",
    "js/jam/transport.js",
    "js/menu.js",
    "js/mode.js",
    "js/mixer.js",
    "js/background_voices.js",
    "js/voice_parts.js",
    "js/voice_dialog.js",
    "js/music_db.js",
    "js/music_digramms.js",
    "js/wrong_note.js",
    "js/music_engine.js",
    "js/music_metadata_extender.js",
    "js/music_mic_analyser.js",
    "js/music_sheet.js",
    "js/native.js",
    "js/page_view.js",
    "js/pair.js",
    "js/paper_pages.js",
    "js/piece.js",
    "js/search.js",
    "js/sheet_refs.js",
    "js/sync.js",
    "js/sync_runner.js",
    "js/sync_settings.js",
    "js/practice.js",
    "js/profile.js",
    "js/section.js",
    "js/settings.js",
    "js/share.js",
    "js/start.js",
    "js/sw-functions.js",
    "js/types.js",
    "js/theme.js",
    "js/tuner.js",
    "js/tuning.js",
    "js/utils.js",
    "js/wake_lock.js",
    "js/libs/idb.js",
    "js/libs/jsQR.js",
    "js/libs/soundfont-player.min.js",
    "js/libs/node_modules/verovio/dist/verovio.mjs",
    "js/libs/node_modules/verovio/dist/verovio-module.mjs",
    "appdata/lang/languages.json",
    "appdata/lang/da_DK.json",
    "appdata/lang/de_DE.json",
    "appdata/lang/en_GB.json",
    "appdata/lang/fr_FR.json",
    "appdata/lang/nb_NO.json",
    "appdata/lang/pl_PL.json",
    "appdata/lang/sv_SE.json",
    "appdata/help-notes.svg",
    "appdata/manifest.json",
    "appdata/messages.json",
    "js/zoom.js", "js/tempo.js", "js/fullscreen.js", "js/speaker.js", "js/svg_boxes.js",
    "js/folder_drag.js",
    "js/backup.js",
    "js/changelog.js",
    "js/version.js",
    "appdata/mTrack-192.png",
    "appdata/mTrack-512.png"
];

// Bibliotheken von außerhalb. Was sie selbst nachladen (@import, url(), import), wird mitgenommen.
// Klappt etwas davon nicht, wird die App trotzdem installiert.
const librariesToCache = [
    "libs/wuefl-libs/css/import.css",
    "libs/wuefl-libs/userDialog/userDialog.js",
    "libs/wuefl-libs/userDialog/userDialog.css",
    "libs/wuefl-libs/userDialog/userDialogUpload.js",
    "libs/wuefl-libs/userDialog/userDialogUpload_addon.css",
    "libs/wuefl-libs/banner/banner.js",
    "libs/wuefl-libs/banner/banner.css",
    "libs/wuefl-libs/selectpicker/selectpicker.js",
    "libs/wuefl-libs/qrcode/qrcode-min.js",
    "https://cdn.jsdelivr.net/npm/@progress/jszip-esm@1.0.4/+esm"
];

async function cacheLibraries(cache) {
    const queue = librariesToCache.map(url => new URL(url, self.location.href).href);
    const seen = new Set();
    while (queue.length > 0 && seen.size < 150) {
        const url = queue.shift();
        if (seen.has(url)) continue;
        seen.add(url);
        try {
            const response = await fetch(url);
            if (!response.ok) continue;
            await cache.put(url, response.clone());
            if (!/css|javascript/.test(response.headers.get("Content-Type") ?? "")) continue;
            const text = (await response.text()).replace(/\/\*[\s\S]*?\*\//g, "");
            const references = [
                ...text.matchAll(/@import\s+(?:url\()?["']?([^"')\s;]+)/g),
                ...text.matchAll(/url\(\s*["']?([^"')]+)/g),
                ...text.matchAll(/(?:from|import)\s*["']([^"']+)["']/g)
            ].map(match => match[1]).filter(reference => /^(https:|\.{0,2}\/)/.test(reference));
            queue.push(...references.map(reference => new URL(reference, url).href));
        } catch (error) {
            console.warn("[Service Worker] Nicht für offline gespeichert:", url, error);
        }
    }
}

/** Neuigkeiten zu dieser Version samt Bildern, damit sie auch ohne Netz zu lesen sind */
async function cacheNews(cache) {
    const folder = `news/${APP_VERSION.slice(1)}`;
    const load = async (url) => {
        const response = await fetch(url, { cache: "reload" });
        if (!response.ok) throw new Error(url);
        await cache.put(url, response.clone());
        return response;
    };
    try {
        await load("news/index.html");
        const { files } = await (await load(`${folder}/short.json`)).json();
        await Promise.all(files.map(file => load(`${folder}/${file}`)));
    } catch (error) {
        console.warn("[Service Worker] Neuigkeiten nicht für offline gespeichert:", error);
    }
}

/**
 * Sind alle Fenster zu, aktiviert der Browser einen wartenden Service Worker von selbst. Bestätigt hat das niemand, deshalb
 * liefert er dann weiter die Dateien der bisherigen Version, bis jemand auf „Aktualisieren“ tippt (js/sw-functions.js).
 * Welche Version läuft, steht in einem eigenen Cache. Bis 2.1.0 fehlt der Eintrag, da gilt sofort die neue.
 */
const STATE = "musictrack-state";
let running = null;

function runningVersion() {
    running ??= (async () => {
        const stored = await (await (await caches.open(STATE)).match("running"))?.text();
        return stored && await caches.has(stored) ? stored : APP_VERSION;
    })();
    return running;
}

async function setRunning(version) {
    await (await caches.open(STATE)).put("running", new Response(version));
    running = Promise.resolve(version);
}

/** Löscht alles, was zu keiner gebrauchten Version gehört */
async function cleanCaches() {
    const used = [STATE, APP_VERSION, await runningVersion()];
    const names = await caches.keys();
    await Promise.all(names.filter(name => !used.includes(name)).map(name => caches.delete(name)));
}

/** Läuft gerade eine Version, die selbst fragt, ob sie aktualisieren soll? */
async function isAsking() {
    const versions = (await caches.keys()).filter(name => /^v\d+\./.test(name) && name !== APP_VERSION).map(name => name.slice(1).split(".").map(Number));
    return versions.some(version => {
        const index = version.findIndex((number, position) => number !== ASKS_SINCE[position]);
        return index === -1 || version[index] > ASKS_SINCE[index];
    });
}

self.addEventListener('message', event => {
    if (event.data?.type === "VERSION") event.ports[0].postMessage(APP_VERSION);
    if (event.data?.type === "ACTIVATE") event.waitUntil((async () => {
        await setRunning(APP_VERSION);
        await self.skipWaiting();
        await cleanCaches();
        event.ports[0]?.postMessage("done");
    })());
});

async function saveToInboxClassic(file) {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open('MusicAppDB'); // Ohne Version: nimmt die vorhandene aus MusicDB
        request.onsuccess = (e) => {
            const db = e.target.result;
            const tx = db.transaction('inbox', 'readwrite');
            tx.objectStore('inbox').put({ type: "file", data: file, ts: Date.now() });
            tx.oncomplete = () => { db.close(); resolve(); };
        };
        request.onerror = () => reject();
    });
}

/**
 * Bricht das Hochladen auf den Server ab, liegt dort eine halbe Datei. Am ehesten trifft es das große Notenmodul (8 MB).
 * Ohne das geht weder Einlesen noch Anzeigen, deshalb bleibt dann lieber die bisherige Version.
 */
const ENGINE = "js/libs/node_modules/verovio/dist/verovio-module.mjs";
async function loadEngine() {
    const response = await fetch(ENGINE, { cache: "reload" });
    const text = await response.clone().text();
    if (!response.ok || !/export default \w+;?\s*$/.test(text.slice(-200))) throw new Error(`${ENGINE} ist auf dem Server unvollständig`);
    return response;
}

// 1. Install-Event: Caching der statischen Assets
self.addEventListener('install', event => {
    console.log('[Service Worker] Installiere und cache statische Assets...', APP_VERSION);
    event.waitUntil(
        isAsking()
            .then(async asks => {
                const engine = await loadEngine();
                if (!asks) self.skipWaiting();
                const cache = await caches.open(APP_VERSION);
                await cacheLibraries(cache);
                await cacheNews(cache);
                // Fügt alle in urlsToCache definierten Dateien dem Cache hinzu. "reload" umgeht den
                // Browser-Cache, damit nach einem Update keine alten Dateien hineingeraten.
                await cache.addAll(urlsToCache.filter(url => url !== ENGINE).map(url => new Request(url, {cache:"reload"})));
                await cache.put(ENGINE, engine);
            })
            .catch(error => {
                console.error('[Service Worker] Caching der URLs fehlgeschlagen:', error);
                // Weitergeben, sonst gilt die Installation als gelungen und die bisherige Version ist weg
                throw error;
            })
    );
});

// 2. Fetch-Event: Cache-First Strategie
self.addEventListener('fetch', (event) => {
    if (event.request.url.includes('/api/upload') && event.request.method === 'POST') {
        event.respondWith((async () => {
            const formData = await event.request.formData();
            for (const file of formData.getAll('media')) {
                await saveToInboxClassic(file);
            }
            // Datei im Cache oder IndexedDB speichern und App öffnen
            return Response.redirect(new URL('index.html?share_upload=1', self.registration.scope), 303);
        })());
        return;
    }


    if (event.request.method !== 'GET') {
        return;
    }

    const tryNetwork = IS_LOCAL || networkFirst.some(path => event.request.url.includes(path));
    
	event.respondWith((async () => {
        let cachedResponse;
        try {
            const cache = await caches.open(await runningVersion());
            // app.html?probe=… und concert.html?id=… sind dieselbe Datei
            cachedResponse = await cache.match(event.request, {ignoreSearch:event.request.mode === 'navigate'});
            
            if(cachedResponse && !tryNetwork) return cachedResponse;
            
            const networkResponse = await fetch(event.request, { cache: 'no-cache' });

            if (networkResponse.ok) cache.put(event.request, networkResponse.clone());
            return networkResponse?networkResponse:cachedResponse;

        } catch (error) {
            // Falls das Internet weg ist, geben wir eine Fehlermeldung
            // Ohne Netz ist eine ältere Fassung besser als keine
            if (cachedResponse) return cachedResponse;
            console.error("Netzwerkfehler im SW:", error);
            return new Response("Du bist offline und diese Datei ist nicht im Cache.", {
                status: 503,
                statusText: "Service Unavailable"
            });
        }
    })());
});

// 3. Activate-Event: Alte Caches aufräumen
self.addEventListener('activate', event => {
    // Stellt sicher, dass der neue Worker sofort die Kontrolle über alle Clients übernimmt
    event.waitUntil(
        Promise.all([
            self.clients.claim(),


            runningVersion().then(setRunning).then(cleanCaches),

  
        // Alle Clients finden, die dieser Worker kontrolliert
            self.clients.matchAll().then(clients => {
                clients.forEach(client => {
                    // Versionen bis 2.0.0 zeigen darauf ihr Update-Fenster
                    client.postMessage({
                        type: 'APP_VERSION',
                        data: APP_VERSION
                    });
                });
            })
        ])
    );
});