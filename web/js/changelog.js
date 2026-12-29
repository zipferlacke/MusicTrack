import {locale, t} from "./i18n.js";
import {VERSION} from "./version.js";
import {compareVersions, escapeHtml} from "./utils.js";

/**
 * Was in den Versionen neu ist. Die Liste steht in appdata/messages.json. Mit „news“ kommen die Texte aus
 * news/<Version>/short.json (alle Sprachen, erzeugt von tools/news.mjs), ohne aus „changes“ (nur Deutsch).
 * „changes“ zeigen auch noch die Versionen bis 2.0.0 an, dort steht deshalb eine Kurzfassung.
 *
 * @typedef {{version:string, date?:string, news?:boolean, changes:string[]}} Version
 * @typedef {{new:{title:string, text:string}[], fix:string[]}} News
 */

/** So viele Überschriften stehen im Hinweis auf eine neue Version, der Rest zum Aufklappen */
const TOP = 3;

const language = () => locale.slice(0, 2);

/** Sprache der App, sonst Englisch, sonst Deutsch */
const inLanguage = (texts) => texts?.[language()] ?? texts?.en ?? texts?.de ?? "";

/** Liste vom Server, ohne Netz die gespeicherte */
export async function readMessages(){
    const response = await fetch("./appdata/messages.json");
    return response.json();
}

/** @param {Version} param0 @returns {Promise<News|null>} */
async function readNews({version, news}){
    if(!news) return null;
    try{
        const response = await fetch(`./news/${version}/short.json`);
        if(!response.ok) return null;
        const content = await response.json();
        return {new:content.new.map(({title, text}) => ({title:inLanguage(title), text:inLanguage(text)})), fix:content.fix.map(inLanguage)};
    }catch{
        return null;
    }
}

/**
 * Zeilen mit „- “ werden zur Liste, der Rest zu Absätzen
 * @param {string[]} lines
 */
function changesHtml(lines){
    // Ältere Einträge haben keine Striche, da ist jede Zeile ein Punkt
    if(!lines.some(line => line.startsWith("- "))) return `<ul>${lines.map(line => `<li>${line}</li>`).join("")}</ul>`;
    return lines
        .map(line => line.startsWith("- ") ? `<li>${line.slice(2)}</li>` : line && `<p>${line}</p>`)
        .join("")
        .replace(/(<li>.*?<\/li>)+/g, "<ul>$&</ul>");
}

/**
 * Alles, was in einer Version neu ist: erst die Neuerungen, das Wichtigste zuerst, dann die behobenen Fehler
 * @param {Version} version
 */
export async function releaseHtml(version){
    const news = await readNews(version);
    if(!news) return `<div class="changes">${changesHtml(version.changes)}</div>`;
    return `<div class="changes">
        <a class="news-page" href="./news/index.html?v=${version.version}&amp;lang=${language()}"><span class="msr">article</span>${t("news.page")}</a>
        <h3>${t("news.new")}</h3>
        <ul>${news.new.map(({title, text}) => `<li><strong>${escapeHtml(title)}</strong> ${escapeHtml(text)}</li>`).join("")}</ul>
        ${news.fix.length ? `<h3>${t("news.fixed")}</h3><ul>${news.fix.map((text, index) => `<li><strong>Fix ${index+1}:</strong> ${escapeHtml(text)}</li>`).join("")}</ul>` : ""}
    </div>`;
}

/**
 * Kurz für den Hinweis vor dem Aktualisieren: aus jeder Version reihum die wichtigste Überschrift
 * @param {Version[]} versions
 */
export async function headlinesHtml(versions){
    const all = (await Promise.all(versions.map(readNews))).filter(Boolean);
    const lines = [];
    for(let index = 0; index < Math.max(0, ...all.map(news => news.new.length)); index++){
        for(const news of all) if(news.new[index]) lines.push(news.new[index].title);
    }
    lines.push(...all.flatMap(news => news.fix));
    if(lines.length == 0) return "";
    const list = (texts) => `<ul>${texts.map(text => `<li>${escapeHtml(text)}</li>`).join("")}</ul>`;
    return `<div class="changes">
        ${list(lines.slice(0, TOP))}
        ${lines.length > TOP ? `<details><summary>${t("news.more", {n:lines.length - TOP})}</summary>${list(lines.slice(TOP))}</details>` : ""}
        <p class="news-later">${t("news.details")}</p>
    </div>`;
}

/**
 * Versionen nach einer bis zu einer anderen, die neueste zuerst
 * @param {Version[]} changelog
 */
export const versionsBetween = (changelog, after, upTo=VERSION) => changelog.filter(({version}) => compareVersions(version, after) > 0 && compareVersions(version, upTo) <= 0);
