"""Complete les images manquantes (sets absents des assets TCGdex) avec les images pokemontcg.io / scrydex.
Usage: python3 tools/patch_ptcg_images.py <setId>=<ptcgJson> ...
Chaque ptcgJson = reponse de https://api.pokemontcg.io/v2/cards?q=set.id:X&pageSize=250&select=id,number,images
La correspondance se fait par numero de carte (zeros de tete ignores)."""
import json, sys

PATH = "app_data/booster-data.json"
data = json.load(open(PATH))
for arg in sys.argv[1:]:
    set_id, file = arg.split("=", 1)
    by_num = {c["number"].lstrip("0") or "0": c["images"]["large"] for c in json.load(open(file))["data"]}
    patched = 0
    for card in data["cards"]:
        if card.get("setId") != set_id:
            continue
        image = by_num.get(card["localId"].lstrip("0") or "0")
        if image:
            card["image"] = image
            patched += 1
    print(set_id, patched, "images")
json.dump(data, open(PATH, "w"), ensure_ascii=False, separators=(",", ":"))
