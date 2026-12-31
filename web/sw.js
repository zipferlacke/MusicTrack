const APP_VERSION = 'v2.2.1';
/** Hashwert über alle Dateien dieser Version, trägt tools/version.mjs ein */
const APP_BUILD = '605136606a';
/** Jede Fassung hat ihren eigenen Speicher, auch eine Korrektur mit derselben Nummer */
const CACHE = `${APP_VERSION}-${APP_BUILD}`;
const LIST = "appdata/sw-files.json";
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
    "fonts/noten-text-bold.woff2",
    "fonts/noten-text-italic.woff2",
    "fonts/noten-text-regular.woff2",
    "css/app.css",
    "css/colors.css",
    "css/concert.css",
    "css/controll.css",
    "css/cloud.css",
    "css/index.css",
    "css/ink.css",
    "css/jam.css",
    "css/library.css",
    "css/play.css",
    "css/help.css",
    "css/settings.css",
    "css/tuner.css",
    "js/add_files.js",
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
    "js/emphasis.js",
    "js/singing.js",
    "js/cloud_detect.js",
    "js/cloud_invite.js",
    "js/cloud_share.js",
    "js/cloud_local.js",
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
    "js/lyrics.js",
    "js/number_picks.js",
    "js/pinch.js",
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
    "js/paper_size.js",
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
    "libs/wuefl-libs/banner/banner.js",
    "libs/wuefl-libs/banner/banner.css",
    "libs/wuefl-libs/selectpicker/selectpicker.js",
    "libs/wuefl-libs/qrcode/qrcode-min.js",
    "https://cdn.jsdelivr.net/npm/@progress/jszip-esm@1.0.4/+esm"
];

async function cacheLibraries(cache, libraries) {
    const queue = libraries.map(url => new URL(url, self.location.href).href);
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

/**
 * Sind alle Fenster zu, aktiviert der Browser einen wartenden Service Worker von selbst. Bestätigt hat das niemand, deshalb
 * liefert er dann weiter die Dateien der bisherigen Version, bis jemand auf „Aktualisieren“ tippt (js/sw-functions.js).
 * Welcher Speicher gerade gilt, steht in einem eigenen Cache. Bis 2.1.0 fehlt der Eintrag, da gilt sofort die neue.
 */
const STATE = "musictrack-state";
let running = null;

function runningVersion() {
    running ??= (async () => {
        const stored = await (await (await caches.open(STATE)).match("running"))?.text();
        // Korrektur mit gleicher Nummer: braucht keine Bestätigung
        if (stored?.startsWith(`${APP_VERSION}-`)) return CACHE;
        return stored && await caches.has(stored) ? stored : CACHE;
    })();
    return running;
}

async function setRunning(name) {
    await (await caches.open(STATE)).put("running", new Response(name));
    running = Promise.resolve(name);
}

/** Löscht alles, was zu keiner gebrauchten Version gehört */
async function cleanCaches() {
    const used = [STATE, CACHE, await runningVersion()];
    const names = await caches.keys();
    await Promise.all(names.filter(name => !used.includes(name)).map(name => caches.delete(name)));
}

/** Läuft gerade eine Version, die selbst fragt, ob sie aktualisieren soll? */
async function isAsking() {
    const versions = (await caches.keys()).filter(name => name !== CACHE).map(name => name.match(/^v(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number)).filter(Boolean);
    return versions.some(version => {
        const index = version.findIndex((number, position) => number !== ASKS_SINCE[position]);
        return index === -1 || version[index] > ASKS_SINCE[index];
    });
}

self.addEventListener('message', event => {
    if (event.data?.type === "VERSION") event.ports[0].postMessage(APP_VERSION);
    if (event.data?.type === "ACTIVATE") event.waitUntil((async () => {
        await setRunning(CACHE);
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

async function sha(response) {
    const digest = await crypto.subtle.digest("SHA-256", await response.clone().arrayBuffer());
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("").slice(0, 12);
}

/**
 * Lädt alle Dateien dieser Version und vergleicht jede mit ihrem Prüfwert (appdata/sw-files.json). Läuft das Hochladen auf den
 * Server noch oder brach es ab, passt etwas nicht: Dann bleibt die bisherige Version, beim nächsten Öffnen kommt ein neuer Versuch.
 * Was schon da ist und passt, wird nicht noch einmal geladen.
 */
async function loadVersion(cache) {
    const [list, messages] = await Promise.all([LIST, "appdata/messages.json"].map(async url => {
        const response = await fetch(url, { cache: "no-store" });
        if (!response.ok) throw new Error(`${url} fehlt auf dem Server`);
        return response.json();
    }));
    const latest = messages.changelog[0];
    for (const [name, { version, build }] of Object.entries({ [LIST]: list, "messages.json": latest })) {
        if (`v${version}` !== APP_VERSION || build !== APP_BUILD) throw new Error(`${name} gehört zu ${version} (${build}), sw.js zu ${APP_VERSION} (${APP_BUILD})`);
    }

    const stored = await Promise.all((await caches.keys()).map(name => caches.open(name)));
    const load = async (url, hash) => {
        if (hash) for (const old of stored) {
            const hit = await old.match(url);
            if (hit && await sha(hit) === hash) return cache.put(url, hit);
        }
        const response = await fetch(url, { cache: "reload" });
        if (!response.ok) throw new Error(`${url} fehlt auf dem Server (${response.status})`);
        if (hash && await sha(response) !== hash) throw new Error(`${url} ist auf dem Server unvollständig oder von einer anderen Version`);
        await cache.put(url, response);
    };
    const queue = Object.entries(list.files);
    await Promise.all(Array.from({ length: 6 }, async () => {
        while (queue.length > 0) await load(...queue.shift());
    }));
}

// 1. Install-Event: Caching der statischen Assets
self.addEventListener('install', event => {
    event.waitUntil((async () => {
        const asks = await isAsking();
        const cache = await caches.open(CACHE);
        // Beim Entwickeln ändern sich die Dateien ständig, da wird nichts verglichen
        if (IS_LOCAL) await cache.addAll(urlsToCache.map(url => new Request(url, { cache: "reload" })));
        else await loadVersion(cache);
        await cacheLibraries(cache, IS_LOCAL ? librariesToCache : librariesToCache.filter(url => url.startsWith("https:")));
        // Erst jetzt, vorher ist nicht sicher, dass alles da ist
        if (!asks) self.skipWaiting();
    })().catch(error => {
        console.error('[Service Worker] Bisherige Version bleibt:', error.message);
        // Weitergeben, sonst gilt die Installation als gelungen und die bisherige Version ist weg
        throw error;
    }));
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
            // Fehlt die Datei auf dem Server gerade, etwa beim Hochladen, lieber die gespeicherte
            return networkResponse.ok ? networkResponse : cachedResponse ?? networkResponse;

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