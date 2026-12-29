// Version fertig machen, vor jedem Hochladen und vor git-release: node tools/version.mjs
//   --pruefen   nur prüfen, Rückgabe 1, wenn etwas abweicht (macht git-release vor dem Tag)
//
// Die Nummer kommt aus dem obersten Eintrag in web/appdata/messages.json und wird überall eingetragen. Dazu entsteht
// web/appdata/sw-files.json mit einem Prüfwert je Datei. Der Hashwert über alle (build) steht dort, in web/sw.js und bei der
// Version in messages.json. Geräte übernehmen eine Version nur, wenn alles zusammenpasst (web/sw.js, loadVersion).
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {existsSync, readdirSync, readFileSync, statSync, writeFileSync} from "node:fs";
import {posix} from "node:path";

const root = new URL("..", import.meta.url).pathname;
const web = `${root}web/`;
const isCheck = process.argv.includes("--pruefen");
const LIBS = "libs/wuefl-libs/";
const LIST = "web/appdata/sw-files.json";
const MESSAGES = "web/appdata/messages.json";
const isFile = (file) => Boolean(statSync(file, {throwIfNoEntry:false})?.isFile());
const read = (file) => readFileSync(root + file, "utf8");
const changes = [];

function write(file, text, note){
    if(existsSync(root + file) && read(file) == text) return;
    changes.push(`${file}: ${note}`);
    if(!isCheck) writeFileSync(root + file, text);
}

/** Ersetzt den Teil zwischen den Gruppen 1 und 2 */
function replace(file, pattern, value){
    const text = read(file);
    if(!pattern.test(text)) throw new Error(`${file}: Stelle für ${value} nicht gefunden`);
    write(file, text.replace(pattern, (_, before, after) => before + value + after), value);
}

const {version} = JSON.parse(read(MESSAGES)).changelog[0];
if(!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`${MESSAGES}: oberster Eintrag ohne gültige Version`);

replace("web/sw.js", /(APP_VERSION = 'v)[^']+(')/, version);
replace("web/js/version.js", /(VERSION = ")[^"]+(")/, version);
replace("native/src-tauri/tauri.conf.json", /(\n  "version": ")[^"]+(")/, version);
for(const crate of ["src-tauri", "plugin"]) replace(`native/${crate}/Cargo.toml`, /(\[package\][^[]*?\nversion = ")[^"]+(")/, version);
for(const name of ["musictrack", "tauri-plugin-musictrack"]) replace("native/Cargo.lock", new RegExp(`(\\nname = "${name}"\\nversion = ")[^"]+(")`), version);

if(!isCheck) execFileSync(process.execPath, [`${root}tools/news.mjs`], {stdio:"inherit"});
execFileSync(process.execPath, [`${root}tools/check-offline.mjs`], {stdio:"inherit"});

/** Dateien aus wuefl-libs samt allem, was sie nachladen, wie cacheLibraries in sw.js */
function libraryFiles(queue){
    const seen = new Set();
    while(queue.length > 0){
        const file = queue.shift();
        if(seen.has(file) || !isFile(web + file)) continue;
        seen.add(file);
        if(!/\.(css|m?js)$/.test(file)) continue;
        const text = readFileSync(web + file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
        for(const pattern of [/@import\s+(?:url\()?["']?([^"')\s;]+)/g, /url\(\s*["']?([^"')]+)/g, /(?:from|import)\s*\(?\s*["']([^"']+)["']/g]){
            for(const [, reference] of text.matchAll(pattern)){
                if(/^\.{0,2}\//.test(reference)) queue.push(posix.join(posix.dirname(file), reference.split(/[?#]/)[0]));
            }
        }
    }
    return [...seen];
}

const worker = read("web/sw.js");
const listOf = (name) => [...worker.match(new RegExp(`${name} = \\[([\\s\\S]*?)\\];`))[1].matchAll(/"([^"]+)"/g)].map(match => match[1]);
const news = `news/${version}`;
const files = [
    ...listOf("urlsToCache"),
    ...existsSync(web + news) ? ["news/index.html", ...readdirSync(web + news).map(file => `${news}/${file}`)] : [],
    ...libraryFiles(listOf("librariesToCache").filter(file => file.startsWith(LIBS)))
].sort();

const sha = (data) => createHash("sha256").update(data).digest("hex");
// messages.json trägt den Hashwert selbst und kommt deshalb ohne Prüfwert aus
const hashes = Object.fromEntries([...new Set(files)].map(file => [file, `web/${file}` == MESSAGES ? null : sha(readFileSync(web + (file == "./" ? "index.html" : file))).slice(0, 12)]));

// git-release prüft einen Export ohne wuefl-libs (nur ein Verweis aufs Nachbarprojekt), da gelten die eingetragenen Werte
if(!existsSync(web + LIBS)){
    if(!isCheck) throw new Error(`web/${LIBS} fehlt`);
    Object.assign(hashes, Object.fromEntries(Object.entries(JSON.parse(read(LIST)).files).filter(([file]) => file.startsWith(LIBS))));
}
const sorted = Object.fromEntries(Object.entries(hashes).sort(([a], [b]) => a < b ? -1 : 1));
const build = sha(JSON.stringify(sorted)).slice(0, 10);

write(LIST, `${JSON.stringify({version, build, files:sorted}, null, 0).replace(/([{,])"/g, '$1\n"')}\n`, `Hashwert ${build}`);
replace("web/sw.js", /(APP_BUILD = ')[^']*(')/, build);
const messages = read(MESSAGES);
if(JSON.parse(messages).changelog[0].build) replace(MESSAGES, /("build":\s*")[^"]*(")/, build);
else replace(MESSAGES, /("changelog":\s*\[\s*\{\s*"version":\s*"[^"]+",)()/, `\n            "build":"${build}",`);

if(changes.length == 0) console.log(`Version ${version}, Hashwert ${build}, ${Object.keys(sorted).length} Dateien: alles eingetragen.`);
else console.log(`${isCheck ? "Weicht ab" : `Version ${version} eingetragen`}:\n  ${changes.join("\n  ")}`);
if(isCheck && changes.length > 0) process.exit(1);
