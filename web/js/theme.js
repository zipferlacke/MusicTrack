/**
 * Farbe und Hell/Dunkel. Kein Modul und im <head> eingebunden, damit die Seite gleich in der richtigen Farbe erscheint.
 */
(() => {
    /**
     * Alle Abstufungen rechnet css/colors.css aus der Grundfarbe. Bei dunklen Tönen ist
     * die kräftigste Stufe heller (soft), sonst ist die Schrift darauf schlecht lesbar.
     */
    const COLORS = {
        orange:{value:"hsl(38.64 100% 49.2%)"},
        teal:{value:"hsl(172 60% 45%)"},
        blue:{value:"hsl(208 85% 50%)", soft:60},
        violet:{value:"hsl(270 65% 60%)", soft:73},
        pink:{value:"hsl(335 75% 55%)", soft:68},
        gray:{value:"hsl(215 14% 55%)", soft:65},
    };
    const COLOR_KEY = "musictrack-color";
    const SCHEME_KEY = "musictrack-scheme";
    const SCHEMES = ["auto", "light", "dark"];
    const root = document.documentElement;
    const isDark = window.matchMedia("(prefers-color-scheme: dark)");

    const read = (key, allowed) => {
        try{
            const value = localStorage.getItem(key);
            return allowed.includes(value) ? value : allowed[0];
        }catch{
            return allowed[0];
        }
    };
    const theme = {
        colors:COLORS,
        schemes:SCHEMES,
        get color(){return read(COLOR_KEY, Object.keys(COLORS))},
        get scheme(){return read(SCHEME_KEY, SCHEMES)},
        set color(name){localStorage.setItem(COLOR_KEY, name); apply()},
        set scheme(name){localStorage.setItem(SCHEME_KEY, name); apply()}
    };

    function apply(){
        const {value, soft} = COLORS[theme.color];
        const set = (name, content) => content ? root.style.setProperty(name, content) : root.style.removeProperty(name);
        const isDefault = theme.color == "orange";
        set("--clr-primary", isDefault ? null : value);
        set("--clr-primary-500", soft && `hsl(from ${value} h s ${soft}%)`);
        // Immer fest setzen, damit CSS und data-dark auch bei „auto“ nie auseinanderlaufen
        const dark = theme.scheme == "auto" ? isDark.matches : theme.scheme == "dark";
        set("color-scheme", dark ? "dark" : "light");
        root.toggleAttribute("data-dark", dark);
        // Leiste der installierten App oder vom Browser
        let meta = document.querySelector('meta[name="theme-color"]');
        if(!meta){
            meta = document.createElement("meta");
            meta.name = "theme-color";
            document.head.append(meta);
        }
        meta.content = value;
        if(document.readyState == "complete") colorBars();
    }

    /*
     * Android-App: Ab 2.1.1 endet die Seite unter Uhr und Kamera. Den Streifen darüber färbt die App in der Farbe der Seite.
     * In älteren liegt die Seite darunter und meldet den Abstand nicht immer.
     */
    const isAndroidApp = /Android/.test(navigator.userAgent) && Boolean(window.__TAURI__ || window.__TAURI_INTERNALS__);
    const BARS_KEY = "musictrack-bars";
    if(isAndroidApp && read(BARS_KEY, ["", "native"]) != "native" && window.innerHeight >= screen.height - 1) root.style.setProperty("--inset-top", "2.25rem");

    async function colorBars(){
        if(!isAndroidApp || !window.__TAURI__ || !document.body) return;
        const canvas = document.createElement("canvas").getContext("2d", {willReadFrequently:true});
        for(const elm of [root, document.body]){
            canvas.fillStyle = getComputedStyle(elm).backgroundColor;
            canvas.fillRect(0, 0, 1, 1);
        }
        const [red, green, blue, alpha] = canvas.getImageData(0, 0, 1, 1).data;
        if(alpha < 255) return;
        try{
            await window.__TAURI__.core.invoke("plugin:musictrack|set_bars", {
                color:`#${[red, green, blue].map(value => value.toString(16).padStart(2, "0")).join("")}`,
                dark:root.hasAttribute("data-dark")
            });
            localStorage.setItem(BARS_KEY, "native");
            root.style.removeProperty("--inset-top");
        }catch{
            // Ältere App
            localStorage.removeItem(BARS_KEY);
        }
    }

    // iPhone und iPad zeichnen den oberen Rand verschwommen, und zwar weiter hinunter, als sie als Abstand angeben. Das lassen sie nur
    // sein, wenn dort ein fester, deckender Streifen über die ganze Breite liegt, höher als 10 px (css/controll.css). iPads melden sich als Mac.
    if(/iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1)){
        root.style.setProperty("--extra-top", "0.75rem");
        root.toggleAttribute("data-ios", true);
    }

    /*
     * Nach einem Tipp mit Finger oder Stift gilt :hover bis zum nächsten Tipp weiter und verdeckt, ob ein Knopf an oder aus ist.
     * Deshalb wirkt :hover überall, auch in wuefl-libs, nur solange zuletzt die Maus benutzt wurde.
     */
    if(navigator.maxTouchPoints > 0){
        const limitHover = (rules) => {
            for(const rule of rules){
                if(rule.selectorText?.includes(":hover")) rule.selectorText = rule.selectorText.replaceAll(":hover", ":hover:where(:root:not([data-touch]) *)");
                if(rule.styleSheet) limitHover(rule.styleSheet.cssRules);
                else if(rule.cssRules) limitHover(rule.cssRules);
            }
        };
        const setTouch = ({pointerType}) => root.toggleAttribute("data-touch", pointerType != "mouse");
        root.toggleAttribute("data-touch", !window.matchMedia("(hover: hover)").matches);
        for(const type of ["pointerdown", "pointermove"]) window.addEventListener(type, setTouch, {capture:true, passive:true});
        window.addEventListener("load", () => {
            for(const sheet of document.styleSheets){
                try{
                    limitHover(sheet.cssRules);
                }catch{
                    // Von einem fremden Server, nicht lesbar
                }
            }
        });
    }

    apply();
    window.addEventListener("load", colorBars);
    isDark.addEventListener("change", apply);
    // In einem anderen Fenster geändert, oder in der Übersicht über einer laufenden Session
    window.addEventListener("storage", apply);
    // Wechselt das Handy die Farben, während die App im Hintergrund ist, kommt die Meldung oben nicht immer an
    window.addEventListener("pageshow", apply);
    document.addEventListener("visibilitychange", () => {if(!document.hidden) apply()});
    window.musicTrackTheme = theme;
})();
