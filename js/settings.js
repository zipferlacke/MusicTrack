import {showBanner} from "/wuefl-libs/banner/banner.js";
import updateData from "../appdata/messages.json" with {type:"json"};
import {activeSession, reportActivity} from "./jam/session.js";
import {MusicDB} from "./music_db.js";
import {NAME_KEY} from "./profile.js";
import {initialServiceWorker} from "./sw-functions.js";
import {getTuning, setTuning, TUNING_RANGE} from "./tuning.js";

const theme = window.musicTrackTheme;
const COLOR_NAMES = {orange:"Orange", teal:"Türkis", blue:"Blau", violet:"Violett", pink:"Rosa", gray:"Grau"};
const SCHEME_NAMES = {auto:"Automatisch", light:"Hell", dark:"Dunkel"};
const db_helper = new MusicDB();

/** Alles gilt sofort, ein Speichern-Knopf ist nicht nötig */
function initAppearance(){
    const colors = document.querySelector("#set_color");
    colors.innerHTML = Object.entries(theme.colors).map(([name, {value}]) => `
        <label title="${COLOR_NAMES[name]}" style="--swatch:${value}"><input type="radio" name="color" value="${name}" aria-label="${COLOR_NAMES[name]}" ${name == theme.color ? "checked" : ""}></label>`).join("");
    colors.addEventListener("change", (e) => {theme.color = e.target.value});

    const schemes = document.querySelector("#set_scheme");
    schemes.innerHTML = theme.schemes.map(name => `
        <label><input type="radio" name="scheme" value="${name}" ${name == theme.scheme ? "checked" : ""}>${SCHEME_NAMES[name]}</label>`).join("");
    schemes.addEventListener("change", (e) => {theme.scheme = e.target.value});
}

function initProfile(){
    const name = document.querySelector("#set_name");
    name.value = localStorage.getItem(NAME_KEY) ?? "";
    name.addEventListener("change", () => localStorage.setItem(NAME_KEY, name.value.trim()));

    const tuning = document.querySelector("#set_tuning");
    Object.assign(tuning, TUNING_RANGE);
    tuning.value = getTuning();
    tuning.addEventListener("change", () => {
        setTuning(tuning.valueAsNumber);
        if(tuning.valueAsNumber != getTuning()) showBanner(`Möglich sind ${TUNING_RANGE.min} bis ${TUNING_RANGE.max} Hz.`, "warning", 3000);
        tuning.value = getTuning();
    });
}

async function initVersions(){
    const {changelog} = updateData;
    const current = (await db_helper.getAppVersion() ?? changelog[0].version).replace(/^v/, "");
    document.querySelector("#version").textContent = current;
    document.querySelector("#changelog").innerHTML = changelog.map(({version, changes}) => `
        <details ${version == current ? "open" : ""}>
            <summary>${version}${version == current ? "<small>aktuell</small>" : ""}</summary>
            <ul>${changes.map(change => `<li>${change}</li>`).join("")}</ul>
        </details>`).join("");

    const button = document.querySelector("#update");
    button.addEventListener("click", async () => {
        button.disabled = true;
        try{
            const registration = await navigator.serviceWorker?.getRegistration();
            await registration?.update();
            // Ist etwas Neues da, meldet sich danach der Update-Dialog
            const isNew = registration?.installing || registration?.waiting;
            showBanner(isNew ? "Eine neue Version wird geladen …" : "Du hast die neueste Version.", "info", 4000);
        }catch(error){
            console.warn("Update:", error);
            showBanner("Das Update ließ sich nicht prüfen. Bist du online?", "warning", 4000);
        }
        button.disabled = false;
    });
}

initAppearance();
initProfile();
await initVersions();

// Läuft eine Session, kümmert sich die Notenansicht um Updates
const session = activeSession();
if(session){
    reportActivity(() => session.touch());
    document.querySelector("#update").hidden = true;
}else await initialServiceWorker({
    firstTime:await db_helper.isFirstTime(),
    currentVersion:await db_helper.getAppVersion(),
    funcUpdateVersion:(version) => db_helper.setAppVersion(version)
});
