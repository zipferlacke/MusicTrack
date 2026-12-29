// Nach dem Hochladen: node tools/check-live.mjs [Adresse]
// Vergleicht alle Dateien, die die App braucht (web/appdata/sw-files.json von tools/version.mjs), mit dem Server.
// Bricht ein Upload ab, bleibt dort sonst unbemerkt eine halbe Datei liegen.
import {readFileSync} from "node:fs";

const root = new URL("../web", import.meta.url).pathname;
const server = (process.argv[2] ?? "https://app.wuefl.de/musicTrack").replace(/\/$/, "");
const {files:hashes} = JSON.parse(readFileSync(`${root}/appdata/sw-files.json`, "utf8"));
const files = ["sw.js", "appdata/sw-files.json", ...Object.keys(hashes).filter(file => file != "./")];

// Git unter Windows ändert Zeilenenden, das ist kein Fehler
const same = (a, b) => a.equals(b) || a.toString("utf8").replace(/\r/g, "") === b.toString("utf8").replace(/\r/g, "");
const problems = [];
const queue = [...files];
await Promise.all(Array.from({length:6}, async () => {
    for(let file = queue.shift(); file; file = queue.shift()){
        const local = readFileSync(`${root}/${file}`);
        try{
            const response = await fetch(`${server}/${file}`, {cache:"no-store"});
            if(!response.ok){
                problems.push(`${file}: fehlt (${response.status})`);
                continue;
            }
            const remote = Buffer.from(await response.arrayBuffer());
            if(!same(local, remote)) problems.push(`${file}: anders, hier ${local.length} Bytes, auf dem Server ${remote.length}`);
        }catch(error){
            problems.push(`${file}: ${error.message}`);
        }
    }
}));

if(problems.length > 0){
    console.error(problems.sort().join("\n"));
    process.exit(1);
}
console.log(`${files.length} Dateien, auf dem Server alles gleich.`);
