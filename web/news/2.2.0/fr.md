# MusicTrack 2.2.0

La table de mixage en fait plus, le retour montre chaque mesure et les sons sont nettement plus forts.

## Nouveautés

### Gérer deux voix sur une portée

Si deux voix partagent une portée, tu travailles, affiches et écoutes chacune séparément. Quand on ne sait pas s’il y en a deux, MusicTrack demande maintenant aussi à la première ouverture d’un morceau.

Tu peux le changer dans la table de mixage, sous « Gérer les voix sur une portée ». La voix du haut y est en rouge orangé, celle du bas en bleu.

![Gérer deux voix sur une portée](stimmen.webp)

### Prendre des partitions depuis un lien de partage

Si quelqu’un t’a envoyé le lien vers un dossier, tu prends les partitions directement là. Cela marche avec Nextcloud, Google Drive, HiDrive (Strato, IONOS) et OneDrive, sans compte.

Sous « Cloud », choisis « Lien de partage » et colle le lien. Si un partage Nextcloud ou HiDrive est protégé par un mot de passe, saisis-le en dessous.

![Prendre des partitions depuis un lien de partage](freigabe.webp)

### Les dossiers du cloud toujours avec toi

Garde certains dossiers ou tout le cloud en permanence sur ton appareil. Les nouvelles partitions s’ajoutent toutes seules et se jouent aussi sans connexion.

Le cloud montre maintenant tous les dossiers d’un coup d’œil. « en ligne » signifie qu’un morceau n’est pas encore sur l’appareil. Si quelqu’un modifie un morceau que tu as déjà, MusicTrack prend la nouvelle version. S’il est supprimé dans le cloud, tu le gardes.

![Les dossiers du cloud toujours avec toi](ordner.webp)

### Table de mixage : travailler, afficher, mettre en avant

Dans la table de mixage, tu choisis aussi pour chaque voix si tu la travailles et si elle s’affiche dans la partition.

« Mettre ma voix en avant » règle ta voix sur 75 % et les autres sur 35 %. Tu peux changer ces deux valeurs dans les réglages de la page d’accueil.

![Table de mixage : travailler, afficher, mettre en avant](mischpult.webp)

### Le mode juste à côté de Démarrer

Touche « Tout » en bas et choisis comment tu joues : « En rythme », « À ton tempo », « Écouter » ou « Sur scène ».

Avec « Écouter » et « Sur scène », rien n’est évalué.

![Le mode juste à côté de Démarrer](modus.webp)

### Retour mesure par mesure

Après avoir joué, la barre du bas montre si chaque mesure était réussie. Touche un endroit pour y aller.

« Rejouer » relance la même chose.

![Retour mesure par mesure](feedback.webp)

### Tourner les pages pendant la pause

En pause, tu peux tourner les pages et toucher une note pour choisir où reprendre.

Un double appui affiche ou masque la barre du haut.

### Changer de vue juste au-dessus des notes

Un bouton au-dessus des notes passe de « Automatique » à « Page papier » puis « Une seule ligne ».

Jusqu’ici, c’était possible seulement dans les réglages du morceau.

### Agrandir les notes avec deux doigts

Écarte deux doigts pour agrandir les notes, maintenant aussi sur la page papier.

Pendant le jeu, tu y vois toujours la page entière. Tu peux aussi saisir la taille et le tempo en chiffres.

![Agrandir les notes avec deux doigts](papier.webp)

## Corrections

- **Fix 1:** Les sons étaient faibles même à plein volume, et inégaux d’une note à l’autre. Ils sont maintenant nettement plus forts et plus réguliers.
- **Fix 2:** Sur la page papier, certains morceaux n’affichaient qu’une bande étroite de notes au milieu.
- **Fix 3:** En affichage sombre, la mesure en cours se voyait à peine.
- **Fix 4:** Les paroles se chevauchaient.
- **Fix 5:** Les voix chantées comme soprano et alto sonnaient comme un piano. Elles ont maintenant un son de voix.
- **Fix 6:** Le bouton plein écran s’affichait dans l’application installée, où il ne sert à rien. Il n’apparaît plus que dans le navigateur.
- **Fix 7:** Sur iPhone et iPad, le bord supérieur de l’application était flou. Il y a maintenant plus d’espace en haut.
- **Fix 8:** Sur ordinateur, deux doigts sur le pavé tactile ne tournaient souvent pas la page. Cela marche maintenant dans toutes les vues, de haut en bas comme sur le côté.
- **Fix 9:** Toucher « BPM » ou « % » ouvre maintenant aussi les suggestions. Sur téléphone, le clavier n’apparaît que si tu veux saisir toi-même une valeur.
- **Fix 10:** Les accords d’une partie de basse étaient pris pour deux voix. Seul ce qui contient clairement deux voix est maintenant séparé automatiquement. Tu peux toujours le régler toi-même.
- **Fix 11:** Le menu « Tout » se ferme maintenant aussi quand tu touches à côté.
- **Fix 12:** « Ajouter des partitions » ouvre maintenant directement le choix des fichiers. Tu vois ensuite clairement ce qui sera ajouté et tu peux choisir d’autres fichiers.
