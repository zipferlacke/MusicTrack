import {isConcertFile} from "./concert_file.js";
import {closeDialog, userDialog} from "./dialog.js";
import {formatSize, t} from "./i18n.js";
import {isMusicFile, validExtensions, validMimeTypes} from "./import_files.js";
import {escapeHtml} from "./utils.js";

const accept = [...[...validExtensions, "mtrack"].map(extension => `.${extension}`), ...validMimeTypes].join(",");
const isUsable = ({name}) => isMusicFile(name) || isConcertFile(name);

/**
 * Öffnet die Dateiauswahl vom Gerät. Muss direkt beim Antippen laufen, sonst blockt sie der Browser
 * @param {(files:File[])=>void} onChoose nur, wenn etwas gewählt wurde
 */
function openPicker(onChoose){
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = accept;
    input.addEventListener("change", () => {if(input.files.length > 0) onChoose([...input.files])});
    input.click();
}

/**
 * Erst die Dateiauswahl, danach ein Dialog mit dem Gewählten. Dort kommen weitere Dateien dazu oder wieder weg
 * @param {(files:File[])=>void} onConfirm
 */
export function chooseFiles(onConfirm){
    openPicker(async (files) => {
        const chosen = await confirmFiles(files);
        if(chosen.length > 0) onConfirm(chosen);
    });
}

/**
 * @param {File[]} first
 * @returns {Promise<File[]>} leer = abgebrochen
 */
async function confirmFiles(first){
    const files = [];
    const add = (more) => {
        for(const file of more) if(!files.some(({name, size}) => name === file.name && size === file.size)) files.push(file);
    };
    add(first);

    const {submit} = await userDialog({
        title:t("home.add_sheets"),
        confirmText:t("home.add"),
        filled:true,
        content:`
            <div class="add-files"></div>
            <button type="button" class="add-more"><span class="msr">add</span>${t("home.upload.more")}</button>`,
        onInsert:(id) => {
            const dialog = document.getElementById(id);
            const list = dialog.querySelector(".add-files");
            const confirm = dialog.querySelector(".dialog_submit");
            const show = () => {
                list.innerHTML = files.map((file, index) => {
                    const usable = isUsable(file);
                    const [, title, extension] = file.name.match(/^(.+?)((?:\.\w+)?)$/) ?? [null, file.name, ""];
                    const about = usable ? [extension.slice(1), formatSize(file.size)].filter(Boolean).join(" · ") : t("home.upload.unsupported");
                    return `
                        <div class="cloud-row" ${usable ? "" : "data-unusable"}>
                            <span class="msr">${!usable ? "error" : isConcertFile(file.name) ? "queue_music" : "music_note"}</span>
                            <span>${escapeHtml(usable ? title : file.name)}<small>${escapeHtml(about)}</small></span>
                            <button type="button" data-remove="${index}" aria-label="${escapeHtml(t("common.remove", {name:file.name}))}"><span class="msr">close</span></button>
                        </div>`;
                }).join("");
                const count = files.filter(isUsable).length;
                confirm.textContent = count > 1 ? `${t("home.add")} (${count})` : t("home.add");
                confirm.disabled = count == 0;
            };
            list.addEventListener("click", (e) => {
                const button = e.target.closest("[data-remove]");
                if(!button) return;
                files.splice(Number(button.dataset.remove), 1);
                // Nichts mehr da, also gibt es auch nichts zu bestätigen
                if(files.length == 0) return closeDialog(dialog);
                show();
            });
            dialog.querySelector(".add-more").addEventListener("click", () => openPicker(more => {
                add(more);
                show();
                list.lastElementChild.scrollIntoView({block:"nearest"});
            }));
            show();
        }
    });
    return submit ? files.filter(isUsable) : [];
}
