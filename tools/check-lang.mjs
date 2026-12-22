// Prüft die Sprachdateien: node tools/check-lang.mjs
import {readdirSync, readFileSync} from "node:fs";

const root = new URL("../web", import.meta.url).pathname;
const SOURCE = "de_DE";
const PLURALS = ["zero", "one", "two", "few", "many", "other"];
const read = (file) => readFileSync(`${root}/${file}`, "utf8");
const lang = (code) => JSON.parse(read(`appdata/lang/${code}.json`));
const errors = [];

const isPlural = (entry) => typeof entry == "object" && "other" in entry;
/** Verschachtelte Einträge → {"home.recent":"…", "common.pieces":{one, other}} */
function flat(data, prefix=""){
    return Object.entries(data).flatMap(([key, entry]) => typeof entry == "string" || isPlural(entry) ? [[prefix + key, entry]] : flat(entry, `${prefix}${key}.`));
}
const placeholders = (text) => [...new Set(text.match(/\{\w+\}/g) ?? [])].sort().join();

const source = new Map(flat(lang(SOURCE)));

// Alle Schlüssel im Code müssen im Deutschen stehen
const files = ["js", "js/jam"].flatMap(folder => readdirSync(`${root}/${folder}`).filter(name => name.endsWith(".js")).map(name => `${folder}/${name}`));
const pages = readdirSync(root).filter(name => name.endsWith(".html"));
const code = [...files, ...pages].map(read).join("\n").replace(/\/\*[\s\S]*?\*\//g, "");
const used = new Set([...code.matchAll(/\bt\("([\w.]+)"/g), ...code.matchAll(/data-i18n(?:-[\w-]+)?="([\w.]+)"/g)].map(([, key]) => key));
// Zusammengesetzte Schlüssel wie t(`practice.${kind}`)
const built = ["server.", "info.", ...[...code.matchAll(/\bt\(`([\w.]+)\$\{/g)].map(([, key]) => key)];
// Erklärungen am (i)
for(const [, key] of code.matchAll(/(?:data-info="|infoButton\(")(\w+)"/g)) used.add(`info.${key}`);
for(const key of used) if(!source.has(key)) errors.push(`${SOURCE}: ${key} fehlt`);
for(const key of source.keys()) if(!used.has(key) && !key.startsWith("_meta") && !built.some(start => key.startsWith(start))) errors.push(`${SOURCE}: ${key} wird nicht benutzt`);

const languages = JSON.parse(read("appdata/lang/languages.json"));
for(const file of readdirSync(`${root}/appdata/lang`)){
    const name = file.replace(".json", "");
    if(name != "languages" && !languages.some(({code}) => code == name)) errors.push(`${name} steht nicht in languages.json`);
}
for(const {code:name} of languages){
    const texts = new Map(flat(lang(name)));
    const forms = new Intl.PluralRules(texts.get("_meta.locale")).resolvedOptions().pluralCategories;
    for(const [key, original] of source){
        const text = texts.get(key);
        if(text === undefined || typeof text != typeof original){
            errors.push(`${name}: ${key} fehlt`);
            continue;
        }
        const wanted = placeholders(isPlural(original) ? original.other : original);
        for(const [form, value] of typeof text == "string" ? [["", text]] : Object.entries(text)){
            if(placeholders(value) != wanted) errors.push(`${name}: ${key} ${form} hat andere Platzhalter`);
            // Texte stehen auch in HTML-Attributen
            if(/["<>]/.test(value) || !value.trim()) errors.push(`${name}: ${key} ${form} ist leer oder enthält ", < oder >`);
        }
        // Bei ganzen Zahlen kommt „many“ außer im Polnischen praktisch nicht vor, dann gilt other
        if(isPlural(original)) for(const form of forms) if(!text[form] && !(form == "many" && !forms.includes("few"))) errors.push(`${name}: ${key} braucht die Form ${form}`);
        if(isPlural(original)) for(const form of Object.keys(text)) if(!PLURALS.includes(form)) errors.push(`${name}: ${key} hat die unbekannte Form ${form}`);
    }
    for(const key of texts.keys()) if(!source.has(key)) errors.push(`${name}: ${key} gibt es im Deutschen nicht`);
}

if(errors.length){
    console.error(errors.join("\n"));
    process.exit(1);
}
console.log(`${languages.length} Sprachen, ${source.size} Texte, alles vollständig.`);
