// Le jeu (game.js) execute cote serveur, sans affichage: c'est lui qui fait foi.
// Pour chaque action: on charge la sauvegarde du joueur, on fige l'heure, on tire le hasard
// cote serveur (crypto) en notant chaque tirage, on lance l'action, puis on relit la sauvegarde.
// Le client rejoue la meme action avec les memes tirages -> meme resultat, memes animations.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SAVE_KEY = "tcg-evolutions-save";
const PLAYER_KEY = "tcg-evolutions-player";
const MAX_TIMER_STEPS = 5000;

let script = null;
let dataText = null;

function loadSources() {
  if (!script) {
    const source = fs.readFileSync(path.join(ROOT, "game.js"), "utf8");
    script = new vm.Script(source, { filename: "game.js" });
  }
  if (!dataText) dataText = fs.readFileSync(path.join(ROOT, "app_data", "booster-lite.json"), "utf8");
}

// Faux DOM: tout existe, rien ne fait rien. Les rendus du jeu tournent "dans le vide".
function domStub() {
  const cache = new Map();
  const make = () => {
    const fn = function stub() {};
    return new Proxy(fn, {
      get(target, prop) {
        if (prop === Symbol.toPrimitive) return () => "";
        if (prop === Symbol.iterator) return function* empty() {};
        if (prop === "then") return undefined;
        if (prop === "length" || prop === "scrollTop" || prop === "clientWidth" || prop === "clientHeight" || prop === "offsetWidth" || prop === "offsetHeight") return 0;
        if (prop === "contains" || prop === "matches" || prop === "hasAttribute") return () => false;
        if (prop === "value" || prop === "textContent" || prop === "innerHTML" || prop === "className" || prop === "id") return "";
        if (prop === "dataset" || prop === "style") {
          return new Proxy({}, {
            get: (box, key) => (key === "setProperty" || key === "removeProperty" || key === "getPropertyValue" ? () => "" : ""),
            set: () => true
          });
        }
        if (prop === "querySelectorAll" || prop === "getElementsByClassName" || prop === "getElementsByTagName" || prop === "getAnimations") return () => [];
        if (prop === "closest" || prop === "getAttribute") return () => null;
        if (prop === "getBoundingClientRect") return () => ({ top: 0, left: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0 });
        if (!cache.has(prop)) cache.set(prop, make());
        return cache.get(prop);
      },
      set: () => true,
      apply: () => make(),
      construct: () => make()
    });
  };
  return make();
}

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial).filter(([, value]) => value != null));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    clear: () => map.clear(),
    key: (index) => [...map.keys()][index] ?? null,
    get length() {
      return map.size;
    }
  };
}

/**
 * Lance une action du jeu cote serveur.
 * @param {object} options
 * @param {string|null} options.save sauvegarde actuelle du joueur (JSON du jeu)
 * @param {object|null} options.player identite du joueur ({ id, key, name })
 * @param {(api: object) => any} options.run fonction qui lance l'action via l'API interne du jeu
 * @returns {Promise<{ save: string, rolls: number[], now: number, result: any, digest: string, profile: object, player: object }>}
 */
export async function runSim({ save, player, run, input = null, now = Date.now(), casino = null }) {
  const debug = process.env.SIM_DEBUG ? [] : null;
  let lapAt = Date.now();
  const lap = (label) => {
    if (!debug) return;
    const at = Date.now();
    debug.push(`${label} ${at - lapAt}ms`);
    lapAt = at;
  };
  loadSources();
  const storage = memoryStorage({ [SAVE_KEY]: save || null, [PLAYER_KEY]: player ? JSON.stringify(player) : null });
  // Minuteurs sur une horloge virtuelle: chaque minuteur fait avancer le temps jusqu'a son echeance.
  const timers = [];
  let timerSeq = 0;
  let virtualTime = 0;
  const addTimer = (fn, ms, args, frame) => {
    if (typeof fn !== "function") return 0;
    timerSeq += 1;
    timers.push({ id: timerSeq, at: virtualTime + Math.max(0, Number(ms) || 0), seq: timerSeq, fn, args, frame });
    return timerSeq;
  };
  const schedule = (fn, ms, ...args) => addTimer(fn, ms, args, false);
  const scheduleFrame = (fn) => addTimer(fn, 16, [virtualTime + 16], true);
  const cancel = (id) => {
    const index = timers.findIndex((timer) => timer.id === id);
    if (index >= 0) timers.splice(index, 1);
  };
  const rolls = [];
  let recording = false;
  const document = domStub();
  const context = {
    console,
    document,
    localStorage: storage,
    sessionStorage: memoryStorage(),
    navigator: { userAgent: "tcg-sim", onLine: true, language: "fr-FR" },
    location: { hostname: "sim", href: "https://sim/", origin: "https://sim", pathname: "/", search: "", reload() {} },
    history: { replaceState() {}, pushState() {} },
    setTimeout: schedule,
    clearTimeout: cancel,
    setInterval: () => 0,
    clearInterval() {},
    requestAnimationFrame: scheduleFrame,
    cancelAnimationFrame: cancel,
    requestIdleCallback: (fn) => schedule(fn, 1, { timeRemaining: () => 50, didTimeout: false }),
    cancelIdleCallback: cancel,
    queueMicrotask,
    fetch: async () => ({ ok: true, status: 200, json: async () => contextParse(dataText), text: async () => "" }),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    getComputedStyle: () => new Proxy({}, { get: () => "" }),
    CSS: { escape: (value) => String(value) },
    Image: function Image() {
      return domStub();
    },
    performance: { now: () => virtualTime, mark() {}, measure() {} },
    AbortController,
    Event: class Event { constructor(type) { this.type = type; } },
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    ResizeObserver: class ResizeObserver { observe() {} unobserve() {} disconnect() {} },
    IntersectionObserver: class IntersectionObserver { observe() {} unobserve() {} disconnect() {} },
    MutationObserver: class MutationObserver { observe() {} disconnect() {} },
    HTMLElement: class HTMLElement {},
    Element: class Element {},
    Node: class Node {},
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    Blob,
    Response,
    structuredClone,
    crypto: globalThis.crypto,
    __TCG_SIM__: true
  };
  context.window = context;
  context.self = context;
  context.globalThis = context;
  vm.createContext(context);
  // JSON du "monde" du jeu (sinon les tableaux viennent d'un autre royaume JS).
  const contextParse = vm.runInContext("JSON.parse", context);
  // Hasard du serveur: crypto, note quand une action est en cours.
  vm.runInContext(`Math.random = __rand;`, Object.assign(context, {
    __rand: () => {
      const value = crypto.randomInt(0, 2 ** 47) / 2 ** 47;
      if (recording) rolls.push(value);
      return value;
    }
  }));
  lap("contexte");
  script.runInContext(context);
  lap("script");
  const api = context.__TCG_SIM_API__;
  if (!api) throw new Error("sim: API du jeu introuvable");
  await drain(api.ready);
  await api.ready;
  lap("init+chargement");
  api.freeze(now);
  api.input = input == null ? null : vm.runInContext("JSON.parse", context)(JSON.stringify(input));
  api.casinoImport(casino ? JSON.stringify(casino) : "");
  api.startEffects();
  // Tous les tirages "logiques" passent par gameRandom -> on les note.
  api.setTap(() => {
    const value = crypto.randomInt(0, 2 ** 47) / 2 ** 47;
    rolls.push(value);
    return value;
  });
  recording = false;
  let result;
  let error = null;
  const pending = Promise.resolve().then(() => run(api)).then((value) => {
    result = value;
  }, (failure) => {
    error = failure;
  });
  await drain(pending);
  lap("action");
  api.setTap(null);
  const effects = JSON.parse(api.takeEffects());
  const casinoOut = JSON.parse(api.casinoExport());
  const casinoView = JSON.parse(api.casinoView());
  const exported = api.exportSave();
  const digest = api.digest(exported);
  const profile = JSON.parse(JSON.stringify(api.profile() || null));
  const playerOut = JSON.parse(JSON.stringify(api.player() || null));
  lap("export");
  if (debug) console.log("[sim]", debug.join(" | "));
  api.freeze(null);
  if (error) throw error;
  return { save: exported, rolls, now, effects, casino: casinoOut, casinoView, result: result === undefined ? null : JSON.parse(JSON.stringify(result)), digest, profile, player: playerOut };

  // Fait avancer le temps virtuel: micro-taches puis minuteurs, jusqu'a ce que tout soit fini.
  async function drain(promise) {
    let settled = false;
    promise.then(() => {
      settled = true;
    }, () => {
      settled = true;
    });
    let settledAt = null;
    for (let step = 0; step < MAX_TIMER_STEPS; step += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      // Action finie: les animations (requestAnimationFrame) ne comptent plus, ni les minuteurs lointains
      // (comptes a rebours qui se relancent): seuls ceux des 60 s qui suivent sont joues.
      if (settled) {
        if (settledAt == null) settledAt = virtualTime;
        for (let index = timers.length - 1; index >= 0; index -= 1) if (timers[index].frame || timers[index].at > settledAt + 60000) timers.splice(index, 1);
      }
      if (settled && !timers.length) return;
      if (!timers.length) continue;
      timers.sort((a, b) => a.at - b.at || a.seq - b.seq);
      const timer = timers.shift();
      virtualTime = timer.at;
      try {
        timer.fn(...timer.args);
      } catch (failure) {
        console.warn("[sim] minuteur", failure?.message || failure);
      }
    }
  }
}
