import {infoButton} from "./info.js";

/**
 * Öffnet ein kleines Menü an einem Knopf
 * @param {HTMLElement} button
 * @param {{icon:string, label:string, action:Function, danger?:boolean, checked?:boolean}[]} entries checked = Auswahl, von der eins gilt
 * @param {{title?:string, info?:string, isHeld?:boolean}} [param2] info = Erklärung neben dem Titel (info.js), isHeld = der Finger liegt noch auf, erst der nächste Tipp daneben schließt
 */
export function openMenu(button, entries, {title="", info="", isHeld=false}={}){
    document.querySelector(".popup-menu")?.remove();

    const menu = document.createElement("div");
    menu.className = "popup-menu";
    // Bei „auto“ würde der Browser das Menü schon beim Loslassen wieder schließen
    menu.popover = isHeld ? "manual" : "auto";
    if(title){
        const heading = document.createElement("strong");
        heading.textContent = title;
        if(info) heading.insertAdjacentHTML("beforeend", infoButton(info));
        menu.append(heading);
    }
    for(const {icon, label, action, danger, checked} of entries){
        const entry = document.createElement("button");
        entry.className = "button";
        entry.toggleAttribute("data-danger", Boolean(danger));
        entry.innerHTML = `<span class="msr">${icon}</span><span></span>`;
        entry.lastElementChild.textContent = label;
        if(checked !== undefined) entry.setAttribute("aria-pressed", checked);
        entry.addEventListener("click", () => {menu.hidePopover(); action();});
        menu.append(entry);
    }
    // Hinter einem offenen Dialog ist alles gesperrt, deshalb gehört das Menü dort hinein
    (button.closest("dialog") ?? document.body).append(menu);
    menu.showPopover();

    // Rechtsbündig unter dem Knopf, bei wenig Platz darüber
    const anchor = button.getBoundingClientRect();
    const {width, height} = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(isHeld ? anchor.left - width/2 : anchor.right - width, innerWidth - width - 8))}px`;
    menu.style.top = `${anchor.bottom + height + 8 > innerHeight ? Math.max(8, anchor.top - height - 4) : anchor.bottom + 4}px`;
    const listeners = new AbortController();
    menu.addEventListener("toggle", (e) => {
        if(e.newState != "closed") return;
        listeners.abort();
        menu.remove();
    });
    if(!isHeld) return;
    document.addEventListener("pointerdown", (e) => {if(!menu.contains(e.target)) menu.hidePopover()}, {capture:true, signal:listeners.signal});
    document.addEventListener("keydown", (e) => {if(e.key == "Escape") menu.hidePopover()}, {signal:listeners.signal});
}
