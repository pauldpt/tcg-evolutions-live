// Rafraichit app_data/booster-data.json a partir de deux API:
//  - TCGdex (FR): cartes, images, prix Cardmarket + TCGPlayer
//  - pokemontcg.io: deuxieme source de prix (Cardmarket + TCGPlayer) et images de secours
// Corrige les prix aberrants (meme produit Cardmarket rattache a plusieurs cartes, variantes
// reverse/1st edition prises a la place de la carte normale...), compte les images (FR, puis EN,
// puis pokemontcg.io) et ajoute les nouvelles series.
// Usage: node tools/refresh_card_data.mjs [dossierCache]
// Ensuite: python3 tools/build_lite_data.py && node tools/simulate_pack_values.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataPath = path.join(root, "app_data", "booster-data.json");
const cacheDir = process.argv[2] || path.join(os.tmpdir(), "tcg-refresh-cache");
fs.mkdirSync(cacheDir, { recursive: true });
const USD_TO_EUR = 0.86;
// Series a ajouter (absentes des donnees). Les sous-series deja incluses dans leur serie mere
// (Galerie de dresseurs, Coffre etincelant, Radiant Collection...) et les series TCG Pocket
// (cartes numeriques, sans prix reel) sont volontairement ignorees.
const NEW_SETS = ["wp", "me05", "me06", "30th", "30th-c"];
const POCKET = /^(A\d|B\d|P-A)/;

const RARITY_BASE = {
  "Commune": 100, "Peu Commune": 45, "Rare": 16, "Rare Holo": 9, "Holo Rare": 9, "Double rare": 6,
  "Rare Holo EX": 5, "Rare Holo GX": 5, "Rare Holo V": 5, "Holo Rare V": 5,
  "Rare Holo VMAX": 3.2, "Rare Holo VSTAR": 3.2, "Holo Rare VMAX": 3.2, "Holo Rare VSTAR": 3.2,
  "Ultra Rare": 2.6, "Chromatique ultra rare": 2.4, "Illustration Rare": 2.2, "Illustration rare": 2.2,
  "Magnifique rare": 2.0, "Special Illustration Rare": 1.15, "Illustration spéciale rare": 1.15,
  "Hyper Rare": 0.85, "Hyper rare": 0.85, "Secret Rare": 0.75, "Couronne": 0.45
};

function rarityBase(rarity) {
  if (!rarity) return 20;
  if (RARITY_BASE[rarity]) return RARITY_BASE[rarity];
  const low = rarity.toLowerCase();
  if (low.includes("commune") && !low.includes("peu")) return 100;
  if (low.includes("peu")) return 45;
  if (low.includes("couronne")) return 0.45;
  if (low.includes("secret")) return 0.75;
  if (low.includes("hyper") || low.includes("méga") || low.includes("mega")) return 0.85;
  if (low.includes("spéciale") || low.includes("speciale")) return 1.15;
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
  const special = low.includes("special") || low.includes("spéciale") || low.includes("speciale");
  if ((low.includes("illustration") || low.includes("magnifique")) && !special) return "illustration";
  if (special || low.includes("secret")) return "special_illustration";
  if (low.includes("hyper") || low.includes("gold") || low.includes("dor")) return "final_hyper";
  if (low.includes("ace")) return "final_ace";
  if (low.includes("vmax") || low.includes("vstar") || low.includes("rainbow") || low.includes("arc-en-ciel")) return "final_vmax";
  if (low.includes("ultra") || low.includes("full art")) return "final_ultra";
  if (low.includes("double") || low.includes(" ex") || low.endsWith(" ex") || low.includes("rare holo v") || low.includes("rare holo ex") || low.includes("rare holo gx")) return "final_double";
  return "rare";
}

// ---------- HTTP avec cache disque + retries ----------
function cacheFile(url) {
  return path.join(cacheDir, url.replace(/^https?:\/\//, "").replace(/[^a-z0-9._-]+/gi, "_").slice(0, 200) + ".json");
}

async function getJson(url, { tries = 5 } = {}) {
  const file = cacheFile(url);
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(45000), headers: { "User-Agent": "tcg-evolutions-data-refresh" } });
      if (response.status === 404) {
        fs.writeFileSync(file, "null");
        return null;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      fs.writeFileSync(file, JSON.stringify(data));
      return data;
    } catch (error) {
      if (attempt === tries) {
        console.warn(`  echec ${url}: ${error.message}`);
        return undefined;
      }
      await new Promise((resolve) => setTimeout(resolve, 800 * attempt));
    }
  }
}

async function pool(items, limit, worker) {
  let next = 0;
  let done = 0;
  const run = async () => {
    while (next < items.length) {
      const index = next++;
      await worker(items[index], index);
      done += 1;
      if (done % 1000 === 0) console.log(`  ${done}/${items.length}`);
    }
  };
  await Promise.all(Array.from({ length: limit }, run));
}

// ---------- Prix ----------
const num = (value) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);
const TP_ORDER = ["holofoil", "normal", "unlimitedHolofoil", "unlimited", "1stEditionHolofoil", "1stEdition", "1stEditionNormal", "reverse-holofoil", "reverseHolofoil"];

function tcgdexCardmarket(pricing) {
  const cm = pricing?.cardmarket;
  if (!cm) return 0;
  return num(cm.avg30) || num(cm.trend) || num(cm.avg) || num(cm.avg7) || num(cm["avg30-holo"]) || num(cm["trend-holo"]) || num(cm["avg-holo"]);
}

function tcgplayerPrice(variants) {
  if (!variants || typeof variants !== "object") return 0;
  for (const key of TP_ORDER) {
    const variant = variants[key];
    if (!variant || typeof variant !== "object") continue;
    const value = num(variant.marketPrice) || num(variant.market) || num(variant.midPrice) || num(variant.mid);
    if (value) return value * USD_TO_EUR;
  }
  return 0;
}

function ptcgCardmarket(card) {
  const prices = card?.cardmarket?.prices;
  if (!prices) return 0;
  return num(prices.avg30) || num(prices.trendPrice) || num(prices.averageSellPrice) || num(prices.avg7);
}

const logDist = (a, b) => Math.abs(Math.log(a / b));
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.sqrt(sorted[mid - 1] * sorted[mid]);
};

// Cardmarket (EUR) en priorite. Si les deux Cardmarket ne sont pas d'accord (x3), on garde
// celui qui colle le mieux a TCGPlayer. TCGPlayer seul seulement s'il n'y a aucun Cardmarket.
function choosePrice({ cmA, cmB, tpA, tpB }) {
  const cms = [cmA, cmB].filter(Boolean);
  const tps = [tpA, tpB].filter(Boolean);
  if (!cms.length && !tps.length) return { price: 0, how: "aucun" };
  if (!cms.length) return { price: median(tps), how: "tcgplayer" };
  if (cms.length === 1) {
    const only = cms[0];
    // Un seul Cardmarket tres loin de TCGPlayer (x8): rattachement douteux, on prend TCGPlayer.
    // (seulement si Cardmarket est plus HAUT: un produit mal rattache gonfle le prix, l'inverse est rare)
    if (tps.length && only > median(tps) && logDist(only, median(tps)) > Math.log(8)) return { price: median(tps), how: "tcgplayer (cardmarket douteux)" };
    return { price: only, how: "cardmarket" };
  }
  if (logDist(cmA, cmB) <= Math.log(3)) return { price: cmA, how: "cardmarket" };
  const ref = tps.length ? median(tps) : Math.min(cmA, cmB);
  const best = logDist(cmA, ref) <= logDist(cmB, ref) ? cmA : cmB;
  return { price: best, how: "cardmarket (arbitrage)" };
}

// ---------- pokemontcg.io ----------
function ptcgSetCandidates(id) {
  const out = new Set([id]);
  const stripped = id.replace(/^([a-z]+)0+(\d)/i, "$1$2");
  for (const base of [id, stripped]) {
    out.add(base.replace(/\.5$/, "pt5"));
    out.add(base.replace(".", ""));
  }
  const extra = {
    hgssp: "hsp", "2011bw": "mcd11", "2012bw": "mcd12", "2013bw": "mcd13", "2014xy": "mcd14", "2015xy": "mcd15",
    "2016xy": "mcd16", "2017sm": "mcd17", "2018sm-fr": "mcd18", "2019sm-fr": "mcd19", "2021swsh": "mcd21",
    "2022swsh": "mcd22", "2023sv": "mcd23", "2024sv": "mcd24", wp: "wp"
  };
  if (extra[id]) out.add(extra[id]);
  return [...out];
}

const normNumber = (value) => String(value || "").toUpperCase().replace(/^0+(?=\d)/, "");

async function ptcgCardsForSet(ptcgId) {
  const cards = [];
  for (let page = 1; page <= 6; page += 1) {
    const data = await getJson(`https://api.pokemontcg.io/v2/cards?q=set.id:${ptcgId}&page=${page}&pageSize=250&select=id,name,number,nationalPokedexNumbers,images,tcgplayer,cardmarket`);
    if (!data?.data) break;
    cards.push(...data.data);
    if (cards.length >= (data.totalCount || 0)) break;
  }
  return cards;
}

function cleanAttacks(card) {
  return (card.attacks || []).map((attack) => ({ name: attack.name || "", cost: attack.cost || [], damage: attack.damage ?? "", effect: attack.effect || "" }));
}

// ---------- Programme ----------
const data = JSON.parse(fs.readFileSync(dataPath, "utf8"));
fs.copyFileSync(dataPath, path.join(cacheDir, `booster-data.backup-${Date.now()}.json`));
const ptcgSets = (await getJson("https://api.pokemontcg.io/v2/sets?pageSize=250&select=id,name,total"))?.data || [];
const ptcgSetIds = new Set(ptcgSets.map((set) => set.id));
console.log(`pokemontcg.io: ${ptcgSets.length} series`);

// 1) Nouvelles series
for (const setId of NEW_SETS) {
  if (data.collections.some((collection) => collection.id === setId)) continue;
  const set = await getJson(`https://api.tcgdex.net/v2/fr/sets/${setId}`);
  if (!set?.cards?.length) {
    console.warn(`serie ${setId} introuvable`);
    continue;
  }
  data.collections.push({
    id: set.id, name: set.name, displayName: set.name,
    logo: set.logo ? `${set.logo}.png` : "", symbol: set.symbol ? `${set.symbol}.png` : "",
    official: set.cardCount?.official, total: set.cardCount?.total,
    cards: 0, pullable: 0, priced: 0, images: 0, avgPrice: 0, rarities: {}, release: set.releaseDate || ""
  });
  for (const brief of set.cards) {
    data.cards.push({ id: brief.id, localId: brief.localId, name: brief.name, setId: set.id, setName: set.name, image: brief.image ? `${brief.image}/high.webp` : "", pullable: true, _new: true });
  }
  console.log(`+ serie ${set.name} (${set.cards.length} cartes)`);
}

const setIds = [...new Set(data.cards.map((card) => card.setId))];
// Sous-series dont les cartes sont rangees dans la serie mere (ex: swsh4.5-SV001).
const SUBSETS = {
  "swsh4.5": { tcgdex: "swsh4.5sv", ptcg: "swsh45sv" }, swsh9: { tcgdex: "swsh9tg", ptcg: "swsh9tg" },
  swsh10: { tcgdex: "swsh10tg", ptcg: "swsh10tg" }, swsh11: { tcgdex: "swsh11tg", ptcg: "swsh11tg" },
  swsh12: { tcgdex: "swsh12tg", ptcg: "swsh12tg" }, "swsh12.5": { tcgdex: "swsh12.5gg", ptcg: "swsh12pt5gg" },
  cel25: { tcgdex: "cel25cc", ptcg: "cel25c" }, sm115: { ptcg: "sma" }, sma: { ptcg: "sma" }
};
// 2) Briefs EN par serie (pour savoir quelles cartes ont une image anglaise)
const enImage = new Map();
await pool(setIds, 8, async (setId) => {
  const set = await getJson(`https://api.tcgdex.net/v2/en/sets/${encodeURIComponent(setId)}`);
  for (const brief of set?.cards || []) if (brief.image) enImage.set(brief.id, `${brief.image}/high.webp`);
  const sub = SUBSETS[setId]?.tcgdex;
  if (sub) {
    for (const lang of ["fr", "en"]) {
      const subset = await getJson(`https://api.tcgdex.net/v2/${lang}/sets/${encodeURIComponent(sub)}`);
      for (const brief of subset?.cards || []) {
        const key = `${setId}-${brief.localId}`;
        if (brief.image && !enImage.has(key)) enImage.set(key, `${brief.image}/high.webp`);
      }
    }
  }
});
// 3) Cartes pokemontcg.io par serie
const ptcgByCard = new Map();
const ptcgMapped = {};
for (const setId of setIds) {
  if (POCKET.test(setId)) continue;
  const candidate = ptcgSetCandidates(setId).find((id) => ptcgSetIds.has(id));
  if (!candidate) continue;
  const cards = await ptcgCardsForSet(candidate);
  ptcgMapped[setId] = candidate;
  for (const card of cards) ptcgByCard.set(`${setId}|${normNumber(card.number)}`, card);
}
for (const [setId, sub] of Object.entries(SUBSETS)) {
  if (!sub.ptcg || !ptcgSetIds.has(sub.ptcg) || !setIds.includes(setId)) continue;
  for (const card of await ptcgCardsForSet(sub.ptcg)) {
    const key = `${setId}|${normNumber(card.number)}`;
    if (!ptcgByCard.has(key)) ptcgByCard.set(key, card);
  }
}
console.log(`pokemontcg.io: ${Object.keys(ptcgMapped).length} series associees`);

// 4) Detail FR de chaque carte (prix TCGdex + champs des nouvelles cartes)
const details = new Map();
await pool(data.cards, 24, async (card) => {
  const detail = await getJson(`https://api.tcgdex.net/v2/fr/cards/${encodeURIComponent(card.id)}`);
  if (detail) details.set(card.id, detail);
});

// 5) Produits Cardmarket / TCGPlayer partages par plusieurs cartes differentes = rattachement faux
const productOwners = new Map();
for (const [id, detail] of details) {
  const cmId = detail.pricing?.cardmarket?.idProduct;
  if (cmId) productOwners.set(`cm${cmId}`, [...(productOwners.get(`cm${cmId}`) || []), id]);
  for (const variant of Object.values(detail.pricing?.tcgplayer || {})) {
    if (variant?.productId) {
      const key = `tp${variant.productId}`;
      const owners = productOwners.get(key) || [];
      if (!owners.includes(id)) productOwners.set(key, [...owners, id]);
    }
  }
}
const shared = (key) => (productOwners.get(key) || []).length > 1;

const report = { changed: [], estimated: [], newCards: 0, sharedProducts: 0 };
for (const card of data.cards) {
  const detail = details.get(card.id);
  if (card._new && detail) {
    Object.assign(card, {
      category: detail.category, suffix: detail.suffix ?? null, hp: detail.hp, types: detail.types || [], stage: detail.stage,
      evolveFrom: detail.evolveFrom ?? null, retreat: detail.retreat, weaknesses: detail.weaknesses || [], resistances: detail.resistances || [],
      dexId: detail.dexId || [], illustrator: detail.illustrator, rarity: detail.rarity || "Sans rareté", attacks: cleanAttacks(detail),
      currency: "EUR", imageLocal: false, release: detail.updated || ""
    });
    report.newCards += 1;
  }
  delete card._new;
  if (POCKET.test(card.setId)) continue;
  const ptcg = ptcgByCard.get(`${card.setId}|${normNumber(card.localId)}`);
  const ptcgOk = ptcg && !(card.dexId?.length && ptcg.nationalPokedexNumbers?.length && card.dexId[0] !== ptcg.nationalPokedexNumbers[0]);
  const pricing = detail?.pricing || {};
  const cmShared = pricing.cardmarket?.idProduct && shared(`cm${pricing.cardmarket.idProduct}`);
  const tpShared = Object.values(pricing.tcgplayer || {}).some((variant) => variant?.productId && shared(`tp${variant.productId}`));
  if (cmShared || tpShared) report.sharedProducts += 1;
  const sources = {
    cmA: cmShared ? 0 : tcgdexCardmarket(pricing),
    cmB: ptcgOk ? ptcgCardmarket(ptcg) : 0,
    tpA: tpShared ? 0 : tcgplayerPrice(pricing.tcgplayer),
    tpB: ptcgOk ? tcgplayerPrice(ptcg.tcgplayer?.prices) : 0
  };
  const { price, how } = choosePrice(sources);
  const before = Number(card.price) || 0;
  card.price = Math.round(price * 100) / 100;
  card.priceSource = how;
  if (before && card.price && logDist(before, card.price) > Math.log(2.5)) report.changed.push({ id: card.id, name: card.name, before, after: card.price, how });
  // Image: FR (TCGdex) > EN (TCGdex) > pokemontcg.io
  const frImage = detail?.image ? `${detail.image}/high.webp` : "";
  card.image = frImage || enImage.get(card.id) || (ptcgOk ? ptcg.images?.large || ptcg.images?.small : "") || (card.image && !card.image.includes("/fr/") ? card.image : "");
}

// 6) Prix manquants: estimation = mediane de la meme rarete dans la serie (sinon toutes series)
const byKey = new Map();
const push = (key, value) => byKey.set(key, [...(byKey.get(key) || []), value]);
for (const card of data.cards) if (card.price > 0) {
  push(`${card.setId}|${card.rarity}`, card.price);
  push(`*|${card.rarity}`, card.price);
}
for (const card of data.cards) {
  if (card.price > 0 || POCKET.test(card.setId)) continue;
  const pool = byKey.get(`${card.setId}|${card.rarity}`) || byKey.get(`*|${card.rarity}`);
  if (!pool?.length) continue;
  card.price = Math.round(median(pool) * 100) / 100;
  card.priceSource = "estimation (rarete)";
  report.estimated.push(card.id);
}

// 7) Poids de tirage, slots et stats des series
const bySet = new Map();
for (const card of data.cards) {
  card.dropWeight = Math.round(Math.max(0.02, rarityBase(card.rarity) / Math.sqrt(Math.max(card.price || 0, 0.25))) * 1e6) / 1e6;
  card.slot = slotGroup(card.rarity);
  if (!bySet.has(card.setId)) bySet.set(card.setId, []);
  bySet.get(card.setId).push(card);
}
for (const collection of data.collections) {
  const cards = bySet.get(collection.id) || [];
  const total = cards.reduce((sum, card) => sum + card.dropWeight, 0) || 1;
  cards.forEach((card) => { card.dropRate = Math.round(card.dropWeight / total * 100 * 1e5) / 1e5; });
  const priced = cards.filter((card) => card.price > 0);
  const rarities = {};
  cards.forEach((card) => { rarities[card.rarity] = (rarities[card.rarity] || 0) + 1; });
  Object.assign(collection, {
    cards: cards.length,
    pullable: cards.filter((card) => card.pullable).length,
    priced: priced.length,
    images: cards.filter((card) => card.image).length,
    avgPrice: priced.length ? Math.round(priced.reduce((sum, card) => sum + card.price, 0) / priced.length * 100) / 100 : 0,
    rarities
  });
}

data.generatedAt = new Date().toISOString().slice(0, 10);
data.source = "TCGdex API FR + pokemontcg.io (prix Cardmarket EUR en priorite, TCGPlayer converti en secours) + images FR/EN";
data.boosterRules.pricePolicy = "Cardmarket EUR (TCGdex ou pokemontcg.io, arbitrage via TCGPlayer si desaccord x3); produits partages ecartes; sinon TCGPlayer x0.86; sinon mediane de la rarete";
fs.writeFileSync(dataPath, JSON.stringify(data));
report.changed.sort((a, b) => b.before - a.before);
fs.writeFileSync(path.join(root, "tools", "price-report.json"), JSON.stringify(report, null, 1));
console.log(`OK: ${data.collections.length} series, ${data.cards.length} cartes, ${report.newCards} nouvelles, ${report.changed.length} prix corriges (x2,5+), ${report.estimated.length} prix estimes, ${report.sharedProducts} cartes avec produit partage.`);
