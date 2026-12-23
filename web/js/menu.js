/**
 * Öffnet ein kleines Menü an einem Knopf
 * @param {HTMLElement} button
 * @param {{icon:string, label:string, action:Function, danger?:boolean}[]} entries
 */
export function openMenu(button, entries){
    document.querySelector(".popup-menu")?.remove();

    const menu = document.createElement("div");
    menu.className = "popup-menu";
    menu.popover = "auto";
    for(const {icon, label, action, danger} of entries){
        const entry = document.createElement("button");
        entry.className = "button";
        entry.toggleAttribute("data-danger", Boolean(danger));
        entry.innerHTML = `<span class="msr">${icon}</span><span></span>`;
        entry.lastElementChild.textContent = label;
        entry.addEventListener("click", () => {menu.hidePopover(); action();});
        menu.append(entry);
    }
    // Hinter einem offenen Dialog ist alles gesperrt, deshalb gehört das Menü dort hinein
    (button.closest("dialog") ?? document.body).append(menu);
    menu.showPopover();

    // Rechtsbündig unter dem Knopf, bei wenig Platz darüber
    const anchor = button.getBoundingClientRect();
    const {width, height} = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(anchor.right - width, innerWidth - width - 8))}px`;
    menu.style.top = `${anchor.bottom + height + 8 > innerHeight ? Math.max(8, anchor.top - height - 4) : anchor.bottom + 4}px`;
    menu.addEventListener("toggle", (e) => {if(e.newState == "closed") menu.remove()});
}
