# TCG Evolutions

Application locale de simulation de boosters Pokemon TCG en francais, basee sur l'export TCGdex.

## Lancer

```sh
python3 -m http.server 4173
```

Puis ouvre `http://127.0.0.1:4173/`.

## Jouer avec des potes

Le `localhost` ne marche que sur ton ordinateur. Pour jouer avec des potes loin de chez toi, mets ce dossier sur un hébergement statique rapide, par exemple GitHub Pages, Netlify, Vercel ou Cloudflare Pages. Le site n'a pas besoin de serveur Node: il sert juste `index.html`, `game.js`, `styles.css` et `app_data/`.

Pour le trade direct:

1. Héberge le dossier.
2. Tes potes ouvrent le même lien.
3. Tout le monde va dans Trade.
4. Vous appuyez sur `Rechercher un trade`.

Le lobby utilise Trystero/WebRTC en arrière-plan: les navigateurs se trouvent via un réseau public, puis les offres passent directement entre les deux joueurs.

Si tu veux juste tester sur ta machine, lance la commande Python au-dessus et ouvre `http://localhost:4173/`.

## Donnees

- `app_data/booster-data.json` : donnees compactes utilisees par l'app
- `tcgdex_fr_export/cards_full_fr.csv` : 21 426 cartes detaillees
- `tcgdex_fr_export/prices_fr.csv` : 243 343 lignes de prix
- `tcgdex_fr_export/sets_fr.csv` : 186 collections
- `tcgdex_fr_export/images/high/` : 19 085 images haute qualite

## Drops

TCGdex ne fournit pas de pourcentage officiel de drop. L'app calcule donc un poids par carte :

```txt
poids = base_de_rarete / sqrt(max(prix, 0.25))
```

Le booster contient 10 cartes : 4 communes, 3 peu communes, 2 slots reverse/illustration et 1 slot rare ou plus. Quand une collection n'a pas assez de cartes dans un groupe, l'app pioche dans le reste de la collection.

## Regenerer les donnees

```sh
python3 export_tcgdex_fr.py --out tcgdex_fr_export --download-images high --image-format webp
python3 build_booster_app_data.py
```
