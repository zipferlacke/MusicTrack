// Neuigkeiten einer Version fertig machen: node tools/news.mjs
// Liest web/news/<Version>/<sprache>.md und erzeugt daraus short.json (Titel und erster Absatz je Neuerung, alle Fixes).
// Prüft auch, ob die Sprachen zusammenpassen, alle Bilder da sind und die Versionsnummer überall gleich ist.
import {existsSync, readdirSync, readFileSync, writeFileSync} from "node:fs";

const root = new URL("../web", import.meta.url).pathname;
const read = (file) => readFileSync(`${root}/${file}`, "utf8").replace(/\r/g, "");
const errors = [];

const {changelog} = JSON.parse(read("appdata/messages.json"));
const latest = changelog[0].version;
const numbers = {"sw.js":read("sw.js").match(/APP_VERSION = 'v([^']+)'/)[1], "js/version.js":read("js/version.js").match(/VERSION = "([^"]+)"/)[1]};
for(const [file, number] of Object.entries(numbers)) if(number != latest) errors.push(`${file} hat Version ${number}, messages.json ${latest}`);

const languages = JSON.parse(read("appdata/lang/languages.json")).map(({code}) => code.slice(0, 2));

/** @returns {{new:{title:string, text:string}[], fix:string[], images:string[]}} */
function parse(text){
    const blocks = text.split(/\n{2,}/).map(block => block.trim());
    const items = [];
    blocks.forEach((block, index) => {
        if(block.startsWith("### ")) items.push({title:block.slice(4), text:blocks[index+1].replace(/\s*\n\s*/g, " ")});
    });
    return {
        new:items,
        fix:[...text.matchAll(/^- \*\*Fix \d+:\*\* (.+)$/gm)].map(match => match[1]),
        images:[...text.matchAll(/!\[[^\]]*\]\(([\w.-]+)\)/g)].map(match => match[1])
    };
}

for(const {version} of changelog.filter(({news}) => news)){
    const folder = `news/${version}`;
    const missing = languages.filter(code => !existsSync(`${root}/${folder}/${code}.md`));
    if(missing.length > 0){
        errors.push(`${folder}: es fehlen ${missing.join(", ")}`);
        continue;
    }
    const texts = Object.fromEntries(languages.map(code => [code, parse(read(`${folder}/${code}.md`))]));
    const {de} = texts;
    for(const code of languages){
        const {new:items, fix, images} = texts[code];
        if(items.length != de.new.length || fix.length != de.fix.length || images.join() != de.images.join()) errors.push(`${folder}/${code}.md passt nicht zu de.md`);
    }
    const files = readdirSync(`${root}/${folder}`);
    for(const image of de.images) if(!files.includes(image)) errors.push(`${folder}/${image} fehlt`);
    const inAll = (get) => Object.fromEntries(languages.map(code => [code, get(texts[code])]));
    writeFileSync(`${root}/${folder}/short.json`, `${JSON.stringify({
        new:de.new.map((_, index) => ({title:inAll(text => text.new[index]?.title), text:inAll(text => text.new[index]?.text)})),
        fix:de.fix.map((_, index) => inAll(text => text.fix[index])),
        // Für unterwegs, siehe cacheNews in sw.js
        files:[...languages.map(code => `${code}.md`), ...de.images]
    }, null, 1)}\n`);
    console.log(`${version}: ${de.new.length} Neuerungen, ${de.fix.length} Fixes, ${de.images.length} Bilder, ${languages.length} Sprachen`);
}

if(errors.length > 0){
    console.error(errors.join("\n"));
    process.exit(1);
}
