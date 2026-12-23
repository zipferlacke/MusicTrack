import {changesHtml} from "./changelog.js";
import {userDialog} from "./dialog.js";
import {t} from "./i18n.js";
import {isNative} from './native.js';
import updateData from '../appdata/messages.json' with { type: 'json'};

/**
 * 
 * @param {{firstTime:boolean, currentVersion:string, autoUpdate:[true], funcUpdateVersion:Function}}  
 * @returns {Promise<void>}
 */
export async function initialServiceWorker({firstTime, currentVersion, autoupdate=true, funcUpdateVersion}){

    if (!('serviceWorker' in navigator)) return;    

    navigator.serviceWorker.register('./sw.js')
        .then(registration => {
            console.log('Service Worker registriert. Scope:', registration.scope);
        })
        .catch(error => {
            console.error('Service Worker Registrierung fehlgeschlagen:', error);
        });

    //Prüfe ob Seite das erstmal angezeigt wird
    if(firstTime){
        const isStandalone = window.matchMedia('(display-mode: standalone)').matches;
        if(!isStandalone && !isNative){
            await userDialog({
                title:t("start.install_title"),
                content:`
                    <p>
                        ${t("start.install_text")}<br>
                        <b>${t("start.install_ios")}</b><br>
                        1. ${t("start.install_step_1")} <span class="msr" style="vertical-align:middle;">ios_share</span><br>
                        2. ${t("start.install_step_2")}
                    </p>`,
                confirmText:t("start.install_confirm"),
                onlyConfirm:true,
            });
        }
        await userDialog({
            title:t("start.welcome"),
            content:`<p>${t("start.welcome_text")}<br>${t("start.welcome_privacy")}<br>${t("start.welcome_go")}</p><p>${t("settings.version")} ${updateData.changelog[0].version}</p>`,
            confirmText:t("start.begin"),
            onlyConfirm:true
        });
        // Sonst kommt nach der Begrüßung noch das Fenster mit den Neuigkeiten
        currentVersion = `v${updateData.changelog[0].version}`;
        await funcUpdateVersion(currentVersion);
    }

    navigator.serviceWorker.addEventListener('message', async(event) => {
        if (event.data && event.data.type === 'APP_VERSION') {
            const newVersion = event.data.data;
            if(currentVersion != newVersion){
                console.log(`[CHANGE]: ${currentVersion} => ${newVersion}`)
                

                const currentVersions = updateData.changelog.filter((v) => compareVersions(parseVersion(v.version), parseVersion(currentVersion)) > 0 && compareVersions(parseVersion(v.version), parseVersion(newVersion)) <= 0)
                let html = ``;
                for(const version of currentVersions){
                    html += `
                        <h2 class="heading-2">${t("settings.version")} ${version.version}</h2>
                        <div class="changes">${changesHtml(version.changes)}</div>
                    `;
                }
                let result;
                if(autoupdate || compareVersions(parseVersion(v.version), parseVersion(updateData.minVersion)) < 0){
                    result = await userDialog({
                        title:t("start.update"),
                        content:html,
                        confirmText:t("start.update_confirm"),
                        onlyConfirm:true
                    });
                }else{
                    result = await userDialog({
                        title:t("start.update"),
                        content:html,
                        confirmText:t("start.update_confirm"),
                        cancelText:t("start.update_later")
                    });
                }
                if(result.submit){
                    await funcUpdateVersion(newVersion);
                    location.reload();
                }
            }
        }
    });
}


function parseVersion(versionStr) {
    if (!versionStr) return [0, 0, 0];
    const numericPart = versionStr.match(/(\d+\.?)+/);
    if (!numericPart) return [0, 0, 0];
    return numericPart[0].split('.').map(Number);
}

function compareVersions(v1, v2) {
    const len = Math.max(v1.length, v2.length);
    for (let i = 0; i < len; i++) {
        const num1 = v1[i] || 0;
        const num2 = v2[i] || 0;

        if (num1 > num2) return 1; // v1 > v2
        if (num1 < num2) return -1; // v1 < v2
    }
    return 0; // v1 == v2
}