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

// Une seule action generique: "lance la fonction X du jeu" (liste blanche SERVER_CALLS dans game.js,
// parametres verifies la-bas aussi). Le code joue est celui du serveur: le client ne peut rien y injecter.
const ACTIONS = {
  call: {
    input: (raw) => ({
      fn: str(raw.fn, 40),
      args: Array.isArray(raw.args) ? raw.args.slice(0, 6) : [],
      ui: raw.ui && typeof raw.ui === "object" && !Array.isArray(raw.ui) ? raw.ui : {}
    }),
    run: async (api) => {
      const { fn, args, ui } = api.input;
      const before = api.currentDigest() + api.casinoExport();
      const go = api.prepareCall(fn, args, ui);
      if (!go) return { ok: false, reason: "Action invalide." };
      const value = await go();
      if (api.currentDigest() + api.casinoExport() === before) return { ok: false, reason: "Action refusée." };
      return { ok: true, hidden: api.isHidden(fn), value: typeof value === "number" || typeof value === "string" ? value : null };
    }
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
    if (sim.casino) record.casino = sim.casino;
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
      const sim = await runSim({ save: record.save, player: record.player, casino: record.casino, run: () => null });
      await persist(account, record, sim);
      return { save: sim.save, player: sim.player, digest: sim.digest, version: record.version, now: sim.now, casino: sim.casinoView };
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
        casino: record.casino,
        run: (api) => definition.run(api)
      });
      const result = sim.result || { ok: true };
      if (result.ok === false) {
        // Refus: rien n'est enregistre, le client se resynchronise.
        return { ok: false, reason: result.reason || "Action refusée.", digest: null, version: record.version };
      }
      await persist(account, record, sim);
      // Jeux a info cachee: jamais les tirages (ils devoileraient le sabot / le point de crash).
      if (result.hidden) return { ok: true, hidden: true, result, effects: sim.effects, view: sim.casinoView, now: sim.now, digest: sim.digest, version: record.version };
      return { ok: true, result, rolls: sim.rolls, now: sim.now, digest: sim.digest, version: record.version, casino: sim.casinoView };
    });
  }

  // Crash: la fusee a-t-elle explose ? Lecture seule, sans lancer le jeu (appele souvent pendant une manche).
  const CRASH_GROWTH = 0.12;
  async function crashPeek(token) {
    const account = await accounts.authenticate(token);
    const count = await store.incrEx(`game3peek:${account.id}`, 60);
    if (count > 400) throw new GameError("Trop de requêtes.", 429);
    const raw = await store.get(keys.state(account.id));
    const round = raw ? JSON.parse(raw).casino?.crash : null;
    if (!round || round.phase !== "running") return { crashed: false };
    const multiplier = Math.floor(Math.exp(CRASH_GROWTH * (Date.now() - round.startAt) / 1000) * 100) / 100;
    if (multiplier < round.point) return { crashed: false, id: round.id };
    // L'encaissement automatique passe avant le crash s'il etait plus bas: c'est au client de le reclamer.
    if (round.bets?.[0]?.auto && round.bets[0].auto < round.point) return { crashed: false, id: round.id };
    return { crashed: true, id: round.id, point: round.point };
  }

  return { getState, act, crashPeek, actions: Object.keys(ACTIONS) };
}
