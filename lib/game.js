// Partie tenue par le serveur: l'etat de chaque joueur (argent, cartes, niveaux...) vit ici,
// et chaque action est jouee par le vrai code du jeu (lib/sim.js). Le client ne fait que rejouer.
import zlib from "node:zlib";
import crypto from "node:crypto";
import { runSim } from "./sim.js";

export class GameError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const keys = {
  state: (id) => `game3:${id}`,
  lock: (id) => `game3lock:${id}`,
  oldSave: (id) => `save:${id}`,
  profile: (id) => `prof:${id}`,
  players: "players",
  rate: (id) => `game3rate:${id}`
};

const LOCK_MS = 15000;
const RATE_PER_MINUTE = 240;

const str = (value, max = 80) => String(value ?? "").slice(0, max);
const int = (value, min, max) => {
  const number = Math.trunc(Number(value));
  if (!Number.isFinite(number) || number < min || number > max) throw new GameError("Paramètre invalide.");
  return number;
};
const oneOf = (value, list) => {
  if (!list.includes(value)) throw new GameError("Paramètre invalide.");
  return value;
};

// Chaque action: validation des parametres (cote Node) + code fixe joue dans le jeu.
// Le code lit ses parametres dans __TCG_SIM_API__.input (jamais de texte du client dans le code).
const ACTIONS = {
  open: {
    input: (raw) => ({ setId: str(raw.setId, 60), times: oneOf(Number(raw.times), [1, 10]) }),
    code: `(async () => {
      const { setId, times } = globalThis.__TCG_SIM_API__.input;
      const set = collectionById(setId);
      if (!set) return { ok: false, reason: "Série inconnue." };
      state.selectedSet = set;
      const before = state.opened;
      await openBooster(times);
      if (state.opened === before) return { ok: false, reason: "Ouverture refusée (attente, argent ou niveau)." };
      closeRevealOverlay();
      return { ok: true, opened: state.opened };
    })()`
  }
};

export function createGame(store, accounts) {
  function decodeOldSave(raw) {
    try {
      const record = JSON.parse(raw);
      const data = String(record?.data || "");
      let json;
      if (data.startsWith("gz:")) json = zlib.gunzipSync(Buffer.from(data.slice(3), "base64")).toString("utf8");
      else if (data.startsWith("raw:")) json = data.slice(4);
      else return null;
      const wrapper = JSON.parse(json);
      return { save: typeof wrapper.save === "string" ? wrapper.save : JSON.stringify(wrapper.save || null), player: wrapper.player || null };
    } catch {
      return null;
    }
  }

  function newPlayer(name) {
    return { id: `p-${crypto.randomBytes(6).toString("hex")}`, key: `k-${crypto.randomBytes(24).toString("hex")}`, name: str(name, 18) };
  }

  // Etat du joueur; la premiere fois, on reprend sa derniere sauvegarde en ligne (import unique).
  async function loadRecord(account) {
    const raw = await store.get(keys.state(account.id));
    if (raw) return JSON.parse(raw);
    const old = decodeOldSave(await store.get(keys.oldSave(account.id)));
    const player = old?.player && typeof old.player.id === "string" ? { ...old.player, name: account.name } : newPlayer(account.name);
    return { save: old?.save && old.save !== "null" ? old.save : null, player, importedAt: Date.now(), version: 0 };
  }

  async function lock(account) {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (await store.setNxPx(keys.lock(account.id), "1", LOCK_MS)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new GameError("Une autre action est en cours, réessaie.", 409);
  }

  async function rateLimit(account) {
    const count = await store.incrEx(keys.rate(account.id), 60);
    if (count > RATE_PER_MINUTE) throw new GameError("Trop d'actions, ralentis un peu.", 429);
  }

  async function withRecord(token, fn) {
    const account = await accounts.authenticate(token);
    await rateLimit(account);
    await lock(account);
    try {
      const record = await loadRecord(account);
      const out = await fn(record, account);
      return out;
    } finally {
      await store.del(keys.lock(account.id));
    }
  }

  async function persist(account, record, sim) {
    record.save = sim.save;
    record.player = sim.player || record.player;
    record.version = (Number(record.version) || 0) + 1;
    record.updatedAt = Date.now();
    await store.set(keys.state(account.id), JSON.stringify(record));
    if (sim.profile) {
      await store.set(keys.profile(account.id), JSON.stringify({ ...sim.profile, name: account.name, season: 2, server: 1, updatedAt: Date.now() }));
      await store.sadd(keys.players, account.id);
    }
  }

  // Etat complet (au chargement du jeu ou pour se resynchroniser).
  async function getState(token) {
    return withRecord(token, async (record, account) => {
      // On passe l'etat dans le jeu une fois (gains hors ligne des incubateurs, etc.) avant de l'envoyer.
      const sim = await runSim({ save: record.save, player: record.player, run: () => null });
      await persist(account, record, sim);
      return { save: sim.save, player: sim.player, digest: sim.digest, version: record.version, now: sim.now };
    });
  }

  async function act(token, action, rawInput) {
    const definition = ACTIONS[action];
    if (!definition) throw new GameError("Action inconnue.", 404);
    const input = definition.input(rawInput && typeof rawInput === "object" ? rawInput : {});
    return withRecord(token, async (record, account) => {
      const sim = await runSim({
        save: record.save,
        player: record.player,
        input,
        run: (api) => api.evaluate(definition.code)
      });
      const result = sim.result || { ok: true };
      if (result.ok === false) {
        // Refus: rien n'est enregistre, le client se resynchronise.
        return { ok: false, reason: result.reason || "Action refusée.", digest: null, version: record.version };
      }
      await persist(account, record, sim);
      return { ok: true, result, rolls: sim.rolls, now: sim.now, digest: sim.digest, version: record.version };
    });
  }

  return { getState, act, actions: Object.keys(ACTIONS) };
}
