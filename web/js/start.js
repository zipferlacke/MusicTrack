import {loadTexts} from "./i18n.js";

/**
 * Einstieg für jede Seite: erst die Texte, dann das Modul der Seite
 *   <script type="module" src="./js/start.js" data-page="index"></script>
 */
const {page} = document.querySelector("script[data-page]").dataset;
loadTexts().then(() => import(`./${page}.js`));
