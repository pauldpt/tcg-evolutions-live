# APK Android (TWA via Bubblewrap)

Le site est déjà une PWA (manifest + service worker). L'APK l'affiche en plein écran, sans barre Chrome.

## Prérequis
- Node 18+ et Java JDK 17 (Bubblewrap propose d'installer le JDK et le SDK Android tout seul au premier lancement).

## Générer l'APK
```bash
npm i -g @bubblewrap/cli
cd twa
bubblewrap init --manifest https://tcg-evolutions.vercel.app/manifest.webmanifest
```
Quand il pose les questions, reprendre les valeurs de `twa-manifest.json` (package `app.vercel.tcg_evolutions.twa`, affichage `fullscreen`, couleurs `#080C14`). Il crée la clé de signature `android.keystore` : **garde-la précieusement et ne la commit jamais** (sans elle, plus de mise à jour possible).

```bash
bubblewrap build
```
Résultat : `app-release-signed.apk` (à installer sur le tel) et `app-release-bundle.aab` (pour le Play Store).

## Enlever la barre d'adresse (Digital Asset Links)
Sans ça, l'appli marche mais affiche une petite barre d'URL en haut.
1. `bubblewrap fingerprint list` (ou `keytool -list -v -keystore android.keystore`) → copier l'empreinte SHA256.
2. Copier `assetlinks.template.json` vers `../.well-known/assetlinks.json` en remplaçant l'empreinte.
3. Déployer le site, puis vérifier https://tcg-evolutions.vercel.app/.well-known/assetlinks.json
(Si l'appli passe par le Play Store, ajouter aussi l'empreinte « App signing » de la Play Console.)
