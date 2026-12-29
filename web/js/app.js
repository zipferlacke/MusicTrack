import {userDialog} from "./dialog.js";
import {t} from "./i18n.js";
import {MusicEngine} from "./music_engine.js";
import {PageView} from "./page_view.js";
import {initMode} from "./mode.js";
import {initMixer} from "./mixer.js";
import {initZoom} from "./zoom.js";
import {initTempo, initTempoField} from "./tempo.js";
import {initFullscreen} from "./fullscreen.js";
import {initInkTools} from "./ink_tools.js";
import {initPractice} from "./practice.js";
import {Jam} from "./jam/jam.js";
import {takeStart} from "./jam/join.js";
import {initConcert} from "./concert_bar.js";
import {MusicDB} from "./music_db.js";
import {initialServiceWorker} from "./sw-functions.js"
import {SyncRunner} from "./sync_runner.js";

async function start(){
    const isJam = new URLSearchParams(location.search).has("probe");
    const jamStart = isJam && takeStart();
    // Einladungslink oder neu geladen: gefragt wird auf der Hauptseite
    if(isJam && !jamStart) return location.replace(`index.html${location.search}${location.hash}`);
    try{
        const db_helper = new MusicDB();
        await initialServiceWorker({
            firstTime:await db_helper.isFirstTime(), 
            showNews:false,
            funcUpdateVersion:async (version)=>{await db_helper.setAppVersion(version);}
        });

        /**
         * @type {MusicEngine}
        */
        const musicEngine = new MusicEngine(document.querySelector(".notes"), ".scores");

        /** @type {Jam|null} */
        let jam = null;

        
        // In einer Session gelten Start, Pause, Stopp und Zeiger für alle
        new PageView(musicEngine, db_helper, () => jam ?? musicEngine, document.querySelector(".notes"), document.querySelector("#playView"));

        initMixer(musicEngine, document.querySelector("[data-play=mixer]"));
        initMode(musicEngine, document.querySelector("#playView"));
        initZoom(musicEngine, document.querySelector(".zoom"));
        initTempo(musicEngine, () => jam ?? musicEngine, document.querySelector(".tempo.playing"));
        initTempoField(musicEngine, document.querySelector(".tempo.idle"));
        initFullscreen(document.querySelector("#sheet_fullscreen"));
        const inkTools = initInkTools(musicEngine.ink, document.querySelector("#inkTools"));
        for(const event of ["ink", "state", "sheet"]) musicEngine.addEventListener(event, inkTools.show);
        musicEngine.addEventListener("state", ({detail}) => {if(detail == "edit") inkTools.open()});
        initPractice(musicEngine, document.querySelector("#practice"));

        // Beim Spielen, Bewerten und Schreiben nicht stören, danach geht es weiter
        const startSync = () => new SyncRunner(db_helper, {
            isBusy:() => musicEngine.options.state != "idle" || document.body.hasAttribute("data-loading"),
            onChanged:({sheets, content}) => {
                const {sheetId} = musicEngine.sheetData;
                if(content.has(sheetId)) musicEngine.loadSheet();
                else if(sheets.has(sheetId)) musicEngine.loadShared();
            }
        });

        if(jamStart){
            document.querySelector(".app_content").toggleAttribute("data-empty", true);
            await db_helper.setActiveFileId(null);
            await musicEngine.init({allowEmpty:true});
            jam = new Jam(musicEngine, db_helper, {panel:document.querySelector("#jamPanel"), bar:document.querySelector("#concertBar")});
            if(!await jam.open(jamStart)) window.location.replace("index.html");
            startSync();
            return;
        }

        await initConcert(musicEngine, db_helper, document.querySelector("#concertBar"));

        // Steht nicht fest, ob in einer Zeile zwei Stimmen stehen, wird beim ersten Öffnen gefragt. Mitten im Konzert nicht.
        musicEngine.addEventListener("sheet", () => {if(!musicEngine.inConcert) musicEngine.askUnsureVoices()});
        await musicEngine.init();
        startSync();
    } catch (error) {
        // Was passieren soll, wenn ein Fehler auftritt
        console.error("Es ist ein Fehler passiert:", error);
        userDialog({
            title:t("common.error"),
            type:"error",
            content:`<p>
            ${t("common.error_text")}
            ${error}
            </p>
            `,
            confirmText:t("common.ok"),
            onlyConfirm:true
        });
    }
}
start();
