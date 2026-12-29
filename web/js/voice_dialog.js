import {userDialog} from "./dialog.js";
import {infoButton} from "./info.js";
import {t} from "./i18n.js";
import {escapeHtml} from "./utils.js";
import {findDoubleStaffs, readParts, markVoices} from "./voice_parts.js";

const SCALES = [20, 25, 30, 35, 40, 50, 60, 75, 90, 110];
const START = 4;

/**
 * Fragt je Zeile, ob dort zwei Stimmen stehen. Die Noten dazu sieht man darunter, die beiden Stimmen sind farbig, sobald geteilt wird.
 * @param {object} param0
 * @param {string} param0.title Name des Stücks
 * @param {string} param0.mei unveränderte Noten
 * @param {import("./types.js").Instrument[]} param0.instruments
 * @param {string} [param0.step] „2 / 5“, wenn mehrere Stücke nacheinander kommen
 * @param {string} [param0.cancelText]
 * @returns {Promise<Map<number, boolean>|null>} Zeile zu „geteilt“, null = abgebrochen
 */
export async function askVoices({title, mei, instruments, step="", cancelText}){
    const xml = new DOMParser().parseFromString(mei, "text/xml");
    const lines = [...findDoubleStaffs(xml)].map(([staff, {split, isUnsure}]) => {
        const instrument = instruments.find(({staffNumbers}) => staffNumbers.includes(staff));
        // Aufgeteilte sind schon entschieden, sonst gilt die eigene Einstellung und zuletzt der Vorschlag
        return {staff, name:instrument?.name ?? "", isOpen:isUnsure && instrument?.split === undefined, split:instrument?.part ? true : instrument?.split ?? split};
    });
    const {parts} = readParts(xml, new Map(lines.map(({staff}) => [staff, true])));
    const places = markVoices(xml, parts, lines.map(({staff}) => staff));

    let preview = null;
    const {submit, data} = await userDialog({
        title:t("voices.title"),
        content:`<div class="two-voices">
            <p>${t("voices.text")}</p>
            <div class="piece"><strong>${escapeHtml(title)}</strong>${step ? `<small>${step}</small>` : ""}${infoButton("two_voices")}</div>
            <div class="lines">${lines.map(({staff, name, split, isOpen}) => `<div ${isOpen ? "data-check" : ""}>
                <label for="split_${staff}">${escapeHtml(name)}${isOpen ? `<small>${t("voices.check")}</small>` : ""}</label>
                <button type="button" class="button" data-shape="square" data-next="${staff}" aria-label="${t("voices.next", {name:escapeHtml(name)})}" title="${t("voices.next", {name:escapeHtml(name)})}"><span class="msr">search</span></button>
                <input type="checkbox" data-shape="toggle" id="split_${staff}" name="split_${staff}" ${split ? "checked" : ""}>
            </div>`).join("")}</div>
            <div class="keys"><span data-voice="upper">${t("voices.upper")}</span><span data-voice="lower">${t("voices.lower")}</span><span>${t("voices.both")}</span></div>
            <div class="preview" tabindex="0"></div>
            <div class="zoom">
                <button type="button" class="button" data-shape="square" data-step="-1" aria-label="${t("play.zoom_out")}" title="${t("play.zoom_out")}"><span class="msr">remove</span></button>
                <button type="button" class="button" data-shape="square" data-step="1" aria-label="${t("play.zoom_in")}" title="${t("play.zoom_in")}"><span class="msr">add</span></button>
            </div>
        </div>`,
        confirmText:t("common.save"),
        ...(cancelText ? {cancelText} : {}),
        onInsert:(id) => {
            const dialog = document.getElementById(id);
            dialog.classList.add("wide");
            const box = dialog.querySelector(".preview");
            const show = () => box.dataset.split = lines.map(({staff}) => staff).filter(staff => dialog.querySelector(`#split_${staff}`).checked).join(" ");
            const style = document.createElement("style");
            style.textContent = lines.flatMap(({staff}) => ["upper", "lower"].map(voice => `.two-voices .preview[data-split~="${staff}"] .${voice}-voice-${staff}{fill:var(--clr-${voice}); color:var(--clr-${voice})}`)).join("\n");
            dialog.append(style);
            dialog.querySelector(".lines").addEventListener("change", show);
            show();

            preview = new Preview(box, xml, lines.map(({staff}) => staff));
            preview.start().catch(error => console.error("Vorschau:", error));
            for(const button of dialog.querySelectorAll("[data-step]")) button.addEventListener("click", () => preview.zoom(Number(button.dataset.step)));
            const next = new Map();
            for(const button of dialog.querySelectorAll("[data-next]")) button.addEventListener("click", () => {
                const staff = Number(button.dataset.next);
                const index = (next.get(staff) ?? -1) + 1;
                next.set(staff, index);
                const list = places.get(staff) ?? [];
                if(list.length > 0) preview.showMeasure(list[index % list.length]);
            });
        }
    });
    preview?.stop();
    if(!submit) return null;
    return new Map(lines.map(({staff}) => [staff, Boolean(data[`split_${staff}`])]));
}

/** Noten untereinander zum Scrollen. Gezeichnet wird nur, was zu sehen ist. */
class Preview{
    #box;
    #mei;
    #toolkit = null;
    #step = START;
    #observer;
    #resize;
    #width = 0;

    /** @param {HTMLElement} box @param {Document} xml @param {number[]} staffs nur diese Zeilen */
    constructor(box, xml, staffs){
        this.#box = box;
        for(const elm of xml.querySelectorAll("staff, staffDef")) if(!staffs.includes(Number(elm.getAttribute("n")))) elm.remove();
        for(const elm of xml.querySelectorAll("measure > [staff]")) if(!elm.getAttribute("staff").split(" ").some(n => staffs.includes(Number(n)))) elm.remove();
        for(let empty = [...xml.querySelectorAll("staffGrp")].filter(elm => !elm.querySelector("staffDef")); empty.length > 0; empty = []) empty.forEach(elm => elm.remove());
        this.#mei = new XMLSerializer().serializeToString(xml);
        this.#observer = new IntersectionObserver((entries) => {
            for(const {target, isIntersecting} of entries) if(isIntersecting && !target.firstChild) this.#draw(target);
        }, {root:box, rootMargin:"300px"});
    }

    async start(){
        this.#box.setAttribute("aria-busy", "true");
        try{
            const [{default:createVerovioModule}, {VerovioToolkit}] = await Promise.all([
                import("./libs/node_modules/verovio/dist/verovio-module.mjs"),
                import("./libs/node_modules/verovio/dist/verovio.mjs")
            ]);
            const toolkit = new VerovioToolkit(await createVerovioModule());
            if(!this.#box.isConnected) return;
            toolkit.setOptions(this.#options());
            if(!toolkit.loadData(this.#mei)) throw new Error("Noten nicht lesbar");
            this.#toolkit = toolkit;
            this.#layout();
            this.#resize = new ResizeObserver(() => {if(this.#box.clientWidth != this.#width) this.#redo()});
            this.#resize.observe(this.#box);
        }finally{
            this.#box.removeAttribute("aria-busy");
        }
    }

    stop(){
        this.#observer.disconnect();
        this.#resize?.disconnect();
    }

    zoom(step){
        const before = this.#step;
        this.#step = Math.min(Math.max(this.#step + step, 0), SCALES.length-1);
        if(this.#toolkit && this.#step != before) this.#redo();
    }

    /** @param {string} id Takt */
    showMeasure(id){
        if(!this.#toolkit) return;
        const page = this.#box.children[this.#toolkit.getPageWithElement(id) - 1];
        if(!page) return;
        if(!page.firstChild) this.#draw(page);
        const measure = page.querySelector(`[id="${id}"]`);
        if(!measure) return;
        const place = measure.getBoundingClientRect();
        const box = this.#box.getBoundingClientRect();
        this.#box.scrollBy({top:place.top - box.top - Math.max((box.height - place.height)/2, 0)});
        for(const elm of this.#box.querySelectorAll(".found")) elm.classList.remove("found");
        measure.classList.add("found");
    }

    #options(){
        this.#width = this.#box.clientWidth;
        const scale = SCALES[this.#step];
        return {
            breaks:"auto", header:"none", footer:"none", scale, adjustPageHeight:true,
            pageWidth:Math.round(Math.max(this.#width - 16, 200)*100/scale), pageHeight:Math.round(900*100/scale),
            pageMarginLeft:40, pageMarginRight:0, pageMarginTop:50, pageMarginBottom:50
        };
    }

    #redo(){
        // Bleibt ungefähr an derselben Stelle
        const place = this.#box.scrollTop/Math.max(this.#box.scrollHeight, 1);
        this.#toolkit.setOptions(this.#options());
        this.#toolkit.redoLayout();
        this.#layout();
        this.#box.scrollTop = place*this.#box.scrollHeight;
    }

    #layout(){
        this.#observer.disconnect();
        this.#box.replaceChildren(...Array.from({length:this.#toolkit.getPageCount()}, () => {
            const page = document.createElement("div");
            page.style.minHeight = "880px";
            return page;
        }));
        for(const page of this.#box.children) this.#observer.observe(page);
        if(this.#box.firstChild) this.#draw(this.#box.firstChild);
    }

    #draw(page){
        page.innerHTML = this.#toolkit.renderToSVG([...this.#box.children].indexOf(page) + 1);
        page.style.minHeight = "";
    }
}
