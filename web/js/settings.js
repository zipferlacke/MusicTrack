import {showBanner} from "../libs/wuefl-libs/banner/banner.js";
import updateData from "../appdata/messages.json" with {type:"json"};
import {createBackup, restoreBackup} from "./backup.js";
import {changesHtml} from "./changelog.js";
import {activeSession, reportActivity} from "./jam/session.js";
import {chosenLanguage, deviceLanguage, languages, setLanguage, t} from "./i18n.js";
import {MusicDB} from "./music_db.js";
import "./info.js";
import {NAME_KEY} from "./profile.js";
import {initialServiceWorker} from "./sw-functions.js";
import {getTuning, setTuning, TUNING_RANGE} from "./tuning.js";
import {escapeHtml} from "./utils.js";

const theme = window.musicTrackTheme;
const db_helper = new MusicDB();

/** Alles gilt sofort, ein Speichern-Knopf ist nicht nötig */
function initAppearance(){
    const colors = document.querySelector("#set_color");
    colors.innerHTML = Object.entries(theme.colors).map(([name, {value}]) => `
        <label title="${t(`settings.colors.${name}`)}" style="--swatch:${value}"><input type="radio" name="color" value="${name}" aria-label="${t(`settings.colors.${name}`)}" ${name == theme.color ? "checked" : ""}></label>`).join("");
    colors.addEventListener("change", (e) => {theme.color = e.target.value});

    const schemes = document.querySelector("#set_scheme");
    schemes.innerHTML = theme.schemes.map(name => `
        <label><input type="radio" name="scheme" value="${name}" ${name == theme.scheme ? "checked" : ""}>${t(`settings.schemes.${name}`)}</label>`).join("");
    schemes.addEventListener("change", (e) => {theme.scheme = e.target.value});
}

function initProfile(){
    const nameOf = (wanted) => languages.find(({code}) => code == wanted)?.name;
    const language = document.querySelector("#set_language");
    language.append(new Option(t("settings.language_auto", {name:nameOf(deviceLanguage)}), ""), ...languages.map(({code, name}) => new Option(name, code)));
    language.value = chosenLanguage ?? "";
    language.addEventListener("change", () => {
        setLanguage(language.value || null);
        location.reload();
    });

    const name = document.querySelector("#set_name");
    name.value = localStorage.getItem(NAME_KEY) ?? "";
    name.addEventListener("change", () => localStorage.setItem(NAME_KEY, name.value.trim()));

    const tuning = document.querySelector("#set_tuning");
    Object.assign(tuning, TUNING_RANGE);
    tuning.value = getTuning();
    tuning.addEventListener("change", () => {
        setTuning(tuning.valueAsNumber);
        if(tuning.valueAsNumber != getTuning()) showBanner(t("settings.tuning_range", TUNING_RANGE), "warning", 3000);
        tuning.value = getTuning();
    });
}

function initBackup(){
    const create = document.querySelector("#backup_create");
    create.addEventListener("click", async () => {
        create.disabled = true;
        try{
            if(await createBackup(db_helper) == "downloaded") showBanner(t("settings.backup.created"), "success", 5000);
        }catch(error){
            console.error(error);
            showBanner(t("settings.backup.failed"), "error", 6000);
        }
        create.disabled = false;
    });

    document.querySelector("#backup_restore").addEventListener("click", () => {
        // Ohne Einschränkung auf die Endung: iPads grauen unbekannte Dateien sonst aus
        const input = document.createElement("input");
        input.type = "file";
        input.addEventListener("change", async () => {
            if(!input.files[0]) return;
            try{
                if(await restoreBackup(db_helper, input.files[0])) location.href = "index.html";
            }catch(error){
                console.error(error);
                showBanner(escapeHtml(error.message), "error", 6000);
            }
        });
        input.click();
    });
}

async function initVersions(){
    const {changelog} = updateData;
    const current = (await db_helper.getAppVersion() ?? changelog[0].version).replace(/^v/, "");
    document.querySelector("#version").textContent = current;
    document.querySelector("#changelog").innerHTML = changelog.map(({version, changes}) => `
        <details ${version == current ? "open" : ""}>
            <summary>${version}${version == current ? `<small>${t("settings.current")}</small>` : ""}</summary>
            <div class="changes">${changesHtml(changes)}</div>
        </details>`).join("");

    const button = document.querySelector("#update");
    button.addEventListener("click", async () => {
        button.disabled = true;
        try{
            const registration = await navigator.serviceWorker?.getRegistration();
            await registration?.update();
            // Ist etwas Neues da, meldet sich danach der Update-Dialog
            const isNew = registration?.installing || registration?.waiting;
            showBanner(isNew ? t("settings.update_found") : t("settings.up_to_date"), "info", 4000);
        }catch(error){
            console.warn("Update:", error);
            showBanner(t("settings.update_failed"), "warning", 4000);
        }
        button.disabled = false;
    });
}

initAppearance();
initProfile();
initBackup();
await initVersions();

// Läuft eine Session, kümmert sich die Notenansicht um Updates
const session = activeSession();
if(session){
    reportActivity(() => session.touch());
    document.querySelector("#update").hidden = true;
    // Die Probe merkt sich Stücke über ihre Nummer, die ändert sich beim Einspielen
    document.querySelector("#backup_restore").disabled = true;
}else await initialServiceWorker({
    firstTime:await db_helper.isFirstTime(),
    currentVersion:await db_helper.getAppVersion(),
    funcUpdateVersion:(version) => db_helper.setAppVersion(version)
});
