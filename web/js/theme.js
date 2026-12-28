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
        set("color-scheme", theme.scheme == "auto" ? null : theme.scheme);
        root.toggleAttribute("data-dark", theme.scheme == "auto" ? isDark.matches : theme.scheme == "dark");
        // Leiste der installierten App oder vom Browser
        let meta = document.querySelector('meta[name="theme-color"]');
        if(!meta){
            meta = document.createElement("meta");
            meta.name = "theme-color";
            document.head.append(meta);
        }
        meta.content = value;
    }

    // In der Android-App liegt die Seite unter Uhr und WLAN-Anzeige, meldet den Abstand dafür aber nicht immer
    const isAndroidApp = /Android/.test(navigator.userAgent) && Boolean(window.__TAURI__ || window.__TAURI_INTERNALS__);
    if(isAndroidApp && window.innerHeight >= screen.height - 1) root.style.setProperty("--inset-top", "2.25rem");

    apply();
    isDark.addEventListener("change", apply);
    // In einem anderen Fenster geändert, oder in der Übersicht über einer laufenden Session
    window.addEventListener("storage", apply);
    window.musicTrackTheme = theme;
})();
