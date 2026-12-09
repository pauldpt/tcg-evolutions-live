// Ajoute a app_data/booster-data.json des series jamais sorties en francais:
//  - series anglaises (TCGdex EN + pokemontcg.io pour les prix/images de secours)
//  - series japonaises connues (TCGdex JA, prix Cardmarket), noms de Pokemon traduits en francais via le n° de Pokedex
// Usage: node tools/add_foreign_sets.mjs [dossierCache]
// Ensuite: python3 tools/build_lite_data.py && node tools/simulate_pack_values.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataPath = path.join(root, "app_data", "booster-data.json");
const cacheDir = process.argv[2] || path.join(os.tmpdir(), "tcg-foreign-cache");
fs.mkdirSync(cacheDir, { recursive: true });
const USD_TO_EUR = 0.86;

// [id TCGdex, nom affiche, id pokemontcg.io]
// (Southern Islands volontairement absent: jamais vendu en boosters, 18 cartes a ~50 € -> booster a 600 €)
const EN_SETS = [
  ["base4", "Base Set 2", "base4"], ["gym1", "Gym Heroes", "gym1"], ["gym2", "Gym Challenge", "gym2"],
["lc", "Legendary Collection", "base6"], ["ecard3", "Skyridge", "ecard3"],
  ["ex7", "EX Team Rocket Returns", "ex7"], ["pl4", "Arceus (Platine)", "pl4"], ["bw11", "Legendary Treasures", "bw11"]
];
const JA_SETS = [
  ["PMCG5", "Leaders' Stadium"], ["PMCG6", "Challenge from the Darkness"], ["VS1", "Pokémon Card ★VS"], ["web1", "Pokémon Card ★web"],
  ["CP6", "20th Anniversary"], ["SM8b", "GX Ultra Shiny"], ["SM11b", "Dream League"], ["SM12a", "Tag All Stars"],
  ["S4a", "Shiny Star V"], ["S6a", "Eevee Heroes"], ["S8b", "VMAX Climax"], ["S11a", "Incandescent Arcana"], ["S12a", "VSTAR Universe"],
  ["SV2a", "Pokémon Card 151"], ["SV4a", "Shiny Treasure ex"], ["SV8a", "Terastal Festival ex"], ["SV11B", "Black Bolt"], ["SV11W", "White Flare"]
];

const RARITY_FR = {
  "Common": "Commune", "Uncommon": "Peu Commune", "Rare": "Rare", "Holo Rare": "Rare Holo", "Rare Holo": "Rare Holo",
  "Double rare": "Double rare", "Ultra Rare": "Ultra Rare", "Illustration rare": "Illustration rare",
  "Special illustration rare": "Illustration spéciale rare", "Special Illustration rare": "Illustration spéciale rare",
  "Hyper rare": "Hyper rare", "Shiny rare": "Shiny rare", "Shiny Ultra Rare": "Chromatique ultra rare", "Secret Rare": "Secret Rare",
  "ACE SPEC Rare": "HIGH-TECG rare", "Amazing Rare": "Magnifique rare", "Radiant Rare": "Radieux Rare", "None": "Sans Rareté",
  "Triple Rare": "Ultra Rare", "Mega Hyper Rare": "Méga Hyper Rare"
};
const TYPE_FR = { Grass: "Plante", Fire: "Feu", Water: "Eau", Lightning: "Électrique", Psychic: "Psy", Fighting: "Combat", Darkness: "Obscurité", Metal: "Métal", Dragon: "Dragon", Fairy: "Fée", Colorless: "Incolore" };
const CATEGORY_FR = { Pokemon: "Pokémon", "Pokémon": "Pokémon", Trainer: "Dresseur", Energy: "Énergie" };
const STAGE_FR = { Basic: "Base", Stage1: "Niveau 1", Stage2: "Niveau 2", VMAX: "VMAX", VSTAR: "VSTAR", MEGA: "MÉGA" };
// Prefixes japonais courants -> forme francaise
const JA_PREFIX = [[/^ヒスイ(の)?/, " de Hisui"], [/^ガラル(の)?/, " de Galar"], [/^アローラ(の)?/, " d'Alola"], [/^パルデア(の)?/, " de Paldea"]];

const RARITY_BASE = {
  "Commune": 100, "Peu Commune": 45, "Rare": 16, "Rare Holo": 9, "Double rare": 6, "Ultra Rare": 2.6, "Chromatique ultra rare": 2.4,
  "Illustration rare": 2.2, "Magnifique rare": 2.0, "Illustration spéciale rare": 1.15, "Hyper rare": 0.85, "Secret Rare": 0.75
};
function rarityBase(rarity) {
  if (!rarity) return 20;
  if (RARITY_BASE[rarity]) return RARITY_BASE[rarity];
  const low = rarity.toLowerCase();
  if (low.includes("secret")) return 0.75;
  if (low.includes("hyper")) return 0.85;
  if (low.includes("spéciale") || low.includes("special")) return 1.15;
  if (low.includes("illustration") || low.includes("magnifique")) return 1.7;
  if (low.includes("ultra") || low.includes("full art")) return 2.6;
  if (low.includes("vmax") || low.includes("vstar")) return 3.2;
  if (low.includes("double")) return 6;
  if (low.includes("holo") || low.includes("shiny") || low.includes("radieux")) return 7;
  if (low.includes("rare")) return 14;
  return 18;
}
function slotGroup(rarity) {
  const low = (rarity || "").toLowerCase();
  if (low.includes("commune") && !low.includes("peu")) return "common";
  if (low.includes("peu")) return "uncommon";
  const special = low.includes("special") || low.includes("spéciale");
  if ((low.includes("illustration") || low.includes("magnifique")) && !special) return "illustration";
  if (special || low.includes("secret")) return "special_illustration";
  if (low.includes("hyper")) return "final_hyper";
  if (low.includes("vmax") || low.includes("vstar")) return "final_vmax";
  if (low.includes("ultra")) return "final_ultra";
  if (low.includes("double") || low.includes("rare holo v")) return "final_double";
  return "rare";
}

function cacheFile(url) {
  return path.join(cacheDir, url.replace(/^https?:\/\//, "").replace(/[^a-z0-9._-]+/gi, "_").slice(0, 200) + ".json");
}
async function getJson(url, tries = 6) {
  const file = cacheFile(url);
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
  for (let attempt = 0; attempt < tries; attempt += 1) {
    try {
      const response = await fetch(url, { headers: { "user-agent": "tcg-evolutions-data" } });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json = await response.json();
      fs.writeFileSync(file, JSON.stringify(json));
      return json;
    } catch (error) {
      if (attempt === tries - 1) { console.warn(`echec ${url}: ${error.message}`); return null; }
      await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)));
    }
  }
  return null;
}
async function pool(items, limit, worker) {
  let index = 0;
  await Promise.all(Array.from({ length: limit }, async () => {
    while (index < items.length) await worker(items[index++]);
  }));
}
const median = (values) => { const s = [...values].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

function cardmarketPrice(cm) {
  if (!cm) return 0;
  return Number(cm.trend) || Number(cm.avg30) || Number(cm.avg) || Number(cm.averageSellPrice) || Number(cm.trendPrice) || 0;
}
function tcgplayerUsd(variants) {
  if (!variants) return 0;
  const order = ["normal", "holofoil", "unlimited-holofoil", "unlimited", "unlimitedHolofoil", "reverse-holofoil", "reverseHolofoil", "1st-edition-holofoil", "1stEditionHolofoil"];
  for (const key of order) {
    const v = variants[key];
    const price = Number(v?.marketPrice || v?.market || v?.midPrice || v?.mid);
    if (price > 0) return price;
  }
  return 0;
}

const data = JSON.parse(fs.readFileSync(dataPath, "utf8"));
fs.copyFileSync(dataPath, path.join(cacheDir, `booster-data.backup-${Date.now()}.json`));
const have = new Set(data.collections.map((collection) => collection.id));

// Nom francais par n° de Pokedex (nom le plus frequent parmi les cartes FR "simples")
const frNames = new Map();
for (const card of data.cards) {
  if (card.category !== "Pokémon" || card.dexId?.length !== 1) continue;
  const counts = frNames.get(card.dexId[0]) || new Map();
  counts.set(card.name, (counts.get(card.name) || 0) + 1);
  frNames.set(card.dexId[0], counts);
}
const frName = (dex) => {
  const counts = frNames.get(dex);
  if (!counts) return "";
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0][0];
};
function translateJa(detail) {
  const name = detail.name || "";
  const dex = detail.dexId?.[0];
  if (!dex || CATEGORY_FR[detail.category] !== "Pokémon" || /&|＆/.test(name)) return name;
  const base = frName(dex);
  if (!base) return name;
  let rest = name;
  let region = "";
  for (const [regex, label] of JA_PREFIX) if (regex.test(rest)) { region = label; rest = rest.replace(regex, ""); }
  const radiant = /^かがやく/.test(rest) ? "Radieux " : "";
  const suffix = (rest.match(/(VMAX|VSTAR|V-UNION|V|GX|EX|ex|BREAK|LV\.X|☆|◇|δ)$/) || [""])[0];
  return `${radiant}${base}${region}${suffix ? (suffix === "☆" || suffix === "δ" ? ` ${suffix}` : ` ${suffix}`) : ""}`.trim();
}

const added = [];
async function addSet({ lang, tcgdexId, display, ptcgId }) {
  const id = lang === "ja" ? `jp-${tcgdexId}` : tcgdexId;
  if (have.has(id)) return;
  const set = await getJson(`https://api.tcgdex.net/v2/${lang}/sets/${encodeURIComponent(tcgdexId)}`);
  if (!set?.cards?.length) return console.warn(`serie ${lang}/${tcgdexId} introuvable`);
  const ptcg = new Map();
  if (ptcgId) {
    const res = await getJson(`https://api.pokemontcg.io/v2/cards?q=set.id:${ptcgId}&pageSize=250&select=id,number,images,tcgplayer,cardmarket`);
    for (const card of res?.data || []) ptcg.set(String(card.number).replace(/^0+/, ""), card);
  }
  const ptcgSet = ptcgId ? (await getJson(`https://api.pokemontcg.io/v2/sets/${ptcgId}`))?.data : null;
  const flag = lang === "ja" ? "🇯🇵 " : "🇬🇧 ";
  const collection = {
    id, name: `${flag}${display}`, displayName: `${flag}${display}`,
    logo: set.logo ? `${set.logo}.png` : ptcgSet?.images?.logo || "", symbol: set.symbol ? `${set.symbol}.png` : ptcgSet?.images?.symbol || "",
    official: set.cardCount?.official, total: set.cardCount?.total, release: set.releaseDate || "", language: lang
  };
  const cards = [];
  await pool(set.cards, 12, async (brief) => {
    const detail = await getJson(`https://api.tcgdex.net/v2/${lang}/cards/${encodeURIComponent(brief.id)}`);
    if (!detail) return;
    const p = ptcg.get(String(brief.localId).replace(/^0+/, ""));
    // Deux sources Cardmarket en desaccord (x1,8+): on garde la plus prudente.
    const cmA = cardmarketPrice(detail.pricing?.cardmarket);
    const cmB = cardmarketPrice(p?.cardmarket?.prices);
    const cm = cmA && cmB && Math.max(cmA, cmB) / Math.min(cmA, cmB) > 1.8 ? Math.min(cmA, cmB) : cmA || cmB;
    const tp = tcgplayerUsd(detail.pricing?.tcgplayer) || tcgplayerUsd(p?.tcgplayer?.prices);
    const price = cm || tp * USD_TO_EUR;
    const image = brief.image ? `${brief.image}/high.webp` : p?.images?.large || "";
    cards.push({
      id: `${id}-${brief.localId}`, localId: String(brief.localId), name: lang === "ja" ? translateJa(detail) : detail.name, nameOriginal: detail.name,
      setId: id, setName: collection.name, image, pullable: true,
      category: CATEGORY_FR[detail.category] || detail.category, hp: detail.hp, types: (detail.types || []).map((type) => TYPE_FR[type] || type),
      stage: STAGE_FR[detail.stage] || detail.stage || null, dexId: detail.dexId || [], illustrator: detail.illustrator,
      // Series japonaises "high-class": les cartes de base n'ont pas de symbole de rarete -> Commune pour les boosters.
      rarity: lang === "ja" && (!detail.rarity || detail.rarity === "None") ? "Commune" : RARITY_FR[detail.rarity] || detail.rarity || "Sans Rareté",
      attacks: lang === "ja" ? [] : (detail.attacks || []).map((a) => ({ name: a.name || "", cost: a.cost || [], damage: a.damage ?? "", effect: a.effect || "" })),
      currency: "EUR", imageLocal: false, release: set.releaseDate || "",
      price: Math.round(price * 100) / 100, priceSource: cm ? "cardmarket" : tp ? "tcgplayer" : ""
    });
  });
  // Prix manquants: mediane de la meme rarete dans la serie
  const byRarity = new Map();
  cards.filter((c) => c.price > 0).forEach((c) => byRarity.set(c.rarity, [...(byRarity.get(c.rarity) || []), c.price]));
  const all = cards.filter((c) => c.price > 0).map((c) => c.price);
  for (const card of cards) if (!(card.price > 0)) {
    const poolValues = byRarity.get(card.rarity) || (all.length ? [Math.min(...all)] : [0.1]);
    card.price = Math.round(median(poolValues) * 100) / 100;
    card.priceSource = "estimation (rarete)";
  }
  const withImage = cards.filter((c) => c.image).length;
  const realPrices = cards.filter((c) => c.priceSource && !c.priceSource.startsWith("estimation")).length;
  if (withImage < cards.length * 0.8 || realPrices < cards.length * 0.5) {
    return console.warn(`serie ${lang}/${tcgdexId} ignoree: ${withImage}/${cards.length} images, ${realPrices} prix`);
  }
  cards.sort((a, b) => String(a.localId).localeCompare(String(b.localId), "en", { numeric: true }));
  let total = 0;
  for (const card of cards) {
    card.dropWeight = Math.round(Math.max(0.02, rarityBase(card.rarity) / Math.sqrt(Math.max(card.price || 0, 0.25))) * 1e6) / 1e6;
    card.slot = slotGroup(card.rarity);
    total += card.dropWeight;
  }
  const rarities = {};
  for (const card of cards) {
    card.dropRate = Math.round(card.dropWeight / (total || 1) * 100 * 1e5) / 1e5;
    rarities[card.rarity] = (rarities[card.rarity] || 0) + 1;
  }
  const priced = cards.filter((c) => c.price > 0);
  Object.assign(collection, {
    cards: cards.length, pullable: cards.length, priced: priced.length, images: cards.filter((c) => c.image).length,
    avgPrice: priced.length ? Math.round(priced.reduce((s, c) => s + c.price, 0) / priced.length * 100) / 100 : 0, rarities
  });
  data.collections.push(collection);
  data.cards.push(...cards);
  added.push(`${collection.name}: ${cards.length} cartes, ${collection.images} images, ${cards.filter((c) => c.priceSource && !c.priceSource.startsWith("estimation")).length} prix reels`);
}

for (const [tcgdexId, display, ptcgId] of EN_SETS) await addSet({ lang: "en", tcgdexId, display, ptcgId });
for (const [tcgdexId, display] of JA_SETS) await addSet({ lang: "ja", tcgdexId, display });
fs.writeFileSync(dataPath, JSON.stringify(data));
console.log(added.join("\n"));
console.log(`OK: ${data.collections.length} series, ${data.cards.length} cartes.`);
