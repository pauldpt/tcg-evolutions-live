// Calcule la valeur moyenne REELLE d'un booster par serie (simulation avec la logique de game.js)
// et l'ecrit dans app_data/booster-lite.json (champ collections[].packValue).
// Le prix d'un booster = packValue x BOOSTER_PRICE_EV_RATIO, donc l'economie reste juste
// meme pour les petites series ou la regle "pas de doublon dans un booster" change les tirages.
// Usage: node tools/simulate_pack_values.mjs [packsParSerie=3000]
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataPath = path.join(root, "app_data", "booster-lite.json");
const packs = Number(process.argv[2]) || 3000;
const data = JSON.parse(fs.readFileSync(dataPath, "utf8"));

const noop = () => {};
const element = new Proxy(function stub() {}, {
  get: (_, key) => (key === Symbol.toPrimitive ? () => "" : key === Symbol.iterator ? [][Symbol.iterator] : element),
  apply: () => element
});
const context = {
  console: { ...console, error: noop, warn: noop },
  Map, Set, WeakMap, Math, JSON, Number, String, Array, Object, Promise, Date, Uint8Array,
  document: { documentElement: element, getElementById: () => element, querySelectorAll: () => [], querySelector: () => null, addEventListener: noop, body: element, createElement: () => element },
  localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
  fetch: () => Promise.reject(new Error("offline")),
  setTimeout: noop, clearTimeout: noop, setInterval: noop, clearInterval: noop,
  requestAnimationFrame: noop, requestIdleCallback: noop,
  addEventListener: noop, matchMedia: () => ({ matches: false }),
  navigator: {}, performance: { now: () => 0 },
  location: { hostname: "simulation", protocol: "http:", search: "", hash: "", href: "http://simulation/", pathname: "/" }, history: { replaceState: noop }, CSS: { escape: (value) => value }, AbortSignal
};
context.window = context;
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(root, "game.js"), "utf8") + "\n;globalThis.__api = { state, generatePack, cardValue, PSA_GRADES };", context);
const { state, generatePack, cardValue, PSA_GRADES } = context.__api;

state.data = data;
for (const card of data.cards) {
  state.cardsById.set(card.id, card);
  if (!state.cardsBySet.has(card.setId)) state.cardsBySet.set(card.setId, []);
  state.cardsBySet.get(card.setId).push(card);
  if (card.pullable) {
    if (!state.pullableCardsBySet.has(card.setId)) state.pullableCardsBySet.set(card.setId, []);
    state.pullableCardsBySet.get(card.setId).push(card);
  }
}

// RNG deterministe pour des prix stables d'une generation a l'autre.
let seed = 20261118;
context.Math = Object.create(Math);
context.Math.random = () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
Math.random = context.Math.random;

const psaTotal = PSA_GRADES.reduce((sum, grade) => sum + grade.dropRate, 0);
const psaAverage = PSA_GRADES.reduce((sum, grade) => sum + grade.dropRate * grade.multiplier, 0) / psaTotal;

let done = 0;
for (const collection of data.collections) {
  const cards = state.pullableCardsBySet.get(collection.id) || [];
  if (cards.length < 4) {
    delete collection.packValue;
    continue;
  }
  let total = 0;
  for (let i = 0; i < packs; i += 1) {
    total += generatePack(collection.id).reduce((sum, item) => sum + cardValue(item.card), 0);
  }
  collection.packValue = Math.round(total / packs * psaAverage * 100) / 100;
  done += 1;
}
fs.writeFileSync(dataPath, JSON.stringify(data, (key, value) => (key.startsWith("_") ? undefined : value)));
console.log(`packValue calcule pour ${done} series (${packs} boosters chacune, PSA moyen x${psaAverage.toFixed(3)}).`);
