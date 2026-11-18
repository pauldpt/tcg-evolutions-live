"""Genere app_data/booster-lite.json (version allegee chargee par le jeu).

Usage: python3 tools/build_lite_data.py
Ne garde que les champs utilises par game.js et retire l'URL d'image quand
elle est identique a celle calculee automatiquement (assets.tcgdex.net/fr/...).
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "app_data" / "booster-data.json"
DST = ROOT / "app_data" / "booster-lite.json"

CARD_FIELDS = ["id", "localId", "name", "category", "types", "hp", "stage", "rarity",
               "setId", "price", "currency", "image", "pullable", "dropWeight", "slot", "dropRate"]
COLLECTION_DROP = {"pokecardex", "official", "total"}


def set_family(set_id):
    m = re.match(r"^[a-z]+", set_id, re.I)
    return m.group(0) if m else re.split(r"[-.]", set_id)[0] or "sv"


def main():
    data = json.loads(SRC.read_text(encoding="utf-8"))
    cards = []
    for card in data["cards"]:
        lite = {}
        for key in CARD_FIELDS:
            value = card.get(key)
            if value in (None, "", [], False):
                continue
            if key == "currency" and value == "EUR":
                continue
            if key == "image" and card.get("setId") and card.get("localId"):
                auto = f"https://assets.tcgdex.net/fr/{set_family(card['setId'])}/{card['setId']}/{card['localId']}/high.webp"
                if value == auto:
                    continue
            if isinstance(value, float):
                value = round(value, 6)
            lite[key] = value
        cards.append(lite)
    collections = [{k: v for k, v in c.items() if k not in COLLECTION_DROP} for c in data["collections"]]
    out = {
        "generatedAt": data.get("generatedAt"),
        "boosterRules": data.get("boosterRules"),
        "collections": collections,
        "cards": cards,
    }
    DST.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{DST.name}: {DST.stat().st_size / 1e6:.2f} Mo ({len(cards)} cartes)")


if __name__ == "__main__":
    main()
