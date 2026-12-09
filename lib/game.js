// Partie tenue par le serveur: l'etat de chaque joueur (argent, cartes, niveaux...) vit ici,
// et chaque action est jouee par le vrai code du jeu (lib/sim.js). Le client ne fait que rejouer.
import zlib from "node:zlib";
import crypto from "node:crypto";
import { runSim } from "./sim.js";
import { accountSeason } from "./accounts.js";
import { createAuctionHouse } from "./ah.js";
import { createFlip } from "./flip.js";
import { createDuel } from "./duel.js";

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
      const before = api.fingerprint();
      const go = api.prepareCall(fn, args, ui);
      if (!go) return { ok: false, reason: "Action invalide." };
      const value = await go();
      if (!api.allowNoop(fn) && api.fingerprint() === before) return { ok: false, reason: "Action refusée." };
      return { ok: true, hidden: api.isHidden(fn), value: typeof value === "number" || typeof value === "string" ? value : null };
    }
  }
};

export function createGame(store, accounts) {
  function decodeOldSave(raw, accountId) {
    try {
      const record = JSON.parse(raw);
      // Compte remis a zero (triche): une sauvegarde d'avant la remise a zero n'est jamais reprise.
      if ((Number(record?.season) || 1) < accountSeason(accountId)) return null;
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
    const old = decodeOldSave(await store.get(keys.oldSave(account.id)), account.id);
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

  /* ----- Ponts vers l'hotel des ventes, le combat et le duel -----
     Le serveur joue la partie "argent/cartes" sur la sauvegarde (action interne), puis envoie au module externe
     les VRAIES donnees (jamais celles du navigateur). Si le module refuse, rien n'est enregistre. */
  const ah = createAuctionHouse(store);
  const flipGame = createFlip(store);
  const duelGame = createDuel(store);

  async function internalStep(state, fn, args, { allowEmpty = false } = {}) {
    const sim = await runSim({
      save: state.save,
      player: state.player,
      casino: state.casino,
      run: async (api) => {
        const go = api.prepareInternal(fn, args);
        if (!go) return { ok: false };
        const value = await go();
        return { ok: allowEmpty || (value !== null && value !== undefined && value !== false && value !== 0), value: value ?? null };
      }
    });
    if (!sim.result?.ok) throw new GameError("Action refusée par le serveur.", 409);
    state.save = sim.save;
    state.player = sim.player || state.player;
    state.casino = sim.casino;
    state.sims.push(sim);
    state.steps.push({ fn, args, rolls: sim.rolls, now: sim.now });
    return sim.result.value;
  }

  const BRIDGES = {
    async ahPost(ctx, input) {
      const uid = str(input.uid, 80);
      const hours = Number(input.hours);
      const item = await internalStep(ctx, "ahPostLocal", [uid, hours]);
      return ah.post(ctx.pid, { ...item, startBid: Number(input.startBid), buyout: Number(input.buyout) || 0, hours, nonce: `n-${crypto.randomBytes(6).toString("hex")}`, name: ctx.name });
    },
    async ahBid(ctx, input) {
      const id = str(input.id, 80);
      const amount = Math.round(Number(input.amount) * 100) / 100;
      await internalStep(ctx, "ahPayLocal", [id, amount]);
      return ah.bid(ctx.pid, { id, amount, name: ctx.name });
    },
    async ahBuyout(ctx, input) {
      const id = str(input.id, 80);
      const listing = (await ah.browse()).listings.find((entry) => entry.id === id);
      if (!listing?.bo) throw new GameError("Cette vente n'est plus disponible.", 409);
      await internalStep(ctx, "ahPayLocal", [id, listing.bo]);
      return ah.buyout(ctx.pid, { id, price: listing.bo, name: ctx.name });
    },
    async flipStake(ctx, input) {
      const uids = Array.isArray(input.uids) ? input.uids.slice(0, 60).map((uid) => str(uid, 80)) : [];
      const mode = ["jackpot", "join", "create"].includes(input.mode) ? input.mode : "";
      if (!mode) throw new GameError("Mode invalide.");
      const { cards } = await internalStep(ctx, "flipStakeLocal", [uids]);
      const body = { name: ctx.name, cards, id: str(input.id, 80) || undefined };
      if (mode === "jackpot") return flipGame.jackpot(ctx.pid, body);
      return mode === "join" ? flipGame.join(ctx.pid, body) : flipGame.create(ctx.pid, body);
    },
    async duelCreate(ctx, input) {
      const packs = Array.isArray(input.packs) ? input.packs.slice(0, 20).map((pack) => ({ set: str(pack?.set, 40), qty: Number(pack?.qty) })) : [];
      const { cost } = await internalStep(ctx, "duelPayLocal", [packs]);
      return duelGame.create(ctx.pid, { packs, cost, name: ctx.name });
    },
    async duelJoin(ctx, input) {
      const id = str(input.id, 80);
      const open = (await duelGame.snapshot()).open.find((duel) => duel.id === id);
      if (!open) throw new GameError("Ce duel n'est plus disponible.", 409);
      const { cost } = await internalStep(ctx, "duelPayLocal", [open.packs]);
      if (Math.round(cost * 100) !== Math.round(open.cost * 100)) throw new GameError("Le prix du duel a changé, recharge.", 409);
      const result = await duelGame.join(ctx.pid, { id, cost, name: ctx.name });
      if (result?.duel) await internalStep(ctx, "settleDuelLocal", [result.duel]);
      return result;
    },
    async duelCancel(ctx, input) {
      const result = await duelGame.cancel(ctx.pid, { id: str(input.id, 80) });
      if (result?.duel?.cost > 0) await internalStep(ctx, "duelRefundLocal", [result.duel.cost]);
      return result;
    },
    // Courrier: ventes, achats, remboursements, gains de combat / loto / duel.
    async mail(ctx) {
      const box = await ah.mine(ctx.pid);
      const mail = (box.mail || []).slice(0, 60);
      if (!mail.length) return { applied: 0 };
      await internalStep(ctx, "applyMailLocal", [mail], { allowEmpty: true });
      await ah.ackMail(ctx.pid, { ids: mail.map((entry) => entry.id) });
      return { applied: mail.length };
    }
  };

  async function bridge(token, action, rawInput) {
    const handler = BRIDGES[action];
    if (!handler) throw new GameError("Action inconnue.", 404);
    const input = rawInput && typeof rawInput === "object" ? rawInput : {};
    return withRecord(token, async (record, account) => {
      const ctx = { save: record.save, player: record.player, casino: record.casino, sims: [], steps: [], pid: record.player?.id, name: account.name };
      if (!ctx.pid) throw new GameError("Joueur introuvable.", 409);
      let external;
      try {
        external = await handler(ctx, input);
      } catch (error) {
        // Si une etape a deja ete jouee mais que le module externe refuse: rien n'est enregistre.
        return { ok: false, reason: error.message || "Action refusée.", version: record.version };
      }
      if (!ctx.sims.length) return { ok: true, steps: [], external: external || null, version: record.version };
      const last = ctx.sims[ctx.sims.length - 1];
      record.casino = ctx.casino;
      await persist(account, record, { ...last, save: ctx.save, player: ctx.player, casino: ctx.casino });
      return { ok: true, steps: ctx.steps, external: external || null, now: last.now, digest: last.digest, version: record.version };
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

  // Reveil: charge le moteur du jeu dans cette instance (sans compte), pour que la 1re vraie action soit rapide.
  let warmed = null;
  async function warm() {
    if (!warmed) warmed = runSim({ save: null, player: { id: "p-warm", key: "k", name: "warm" }, run: () => null }).then(() => Date.now(), (error) => { warmed = null; throw error; });
    return { ok: true, since: await warmed };
  }

  return { getState, act, bridge, crashPeek, warm, bridges: Object.keys(BRIDGES), actions: Object.keys(ACTIONS) };
}
