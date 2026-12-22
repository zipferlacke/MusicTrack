// Prüft, ob alle Dateien der App im Service Worker stehen: node tools/check-offline.mjs
import {existsSync, readdirSync, readFileSync} from "node:fs";

const root = new URL("../web", import.meta.url).pathname;
const list = readFileSync(`${root}/sw.js`, "utf8").match(/const urlsToCache = \[([^\]]*)\]/)[1].match(/"[^"]+"/g).map(text => text.slice(1, -1));
const files = (folder, ending) => readdirSync(`${root}/${folder}`).filter(name => name.endsWith(ending)).map(name => folder == "." ? name : `${folder}/${name}`);
const unused = ["js/midiSound.js"];

const needed = [...files(".", ".html"), ...files("css", ".css"), ...files("js", ".js"), ...files("js/jam", ".js"), ...files("appdata/lang", ".json")].filter(file => !unused.includes(file));
const missing = needed.filter(file => !list.includes(file));
const gone = list.filter(file => file != "./" && !existsSync(`${root}/${file}`));

if(missing.length) console.error("Fehlt in sw.js:", missing.join(", "));
if(gone.length) console.error("Steht in sw.js, gibt es aber nicht:", gone.join(", "));
if(missing.length || gone.length) process.exit(1);
console.log(`${list.length} Dateien, alles vollständig.`);
