// Combat de cartes: coinflips entre joueurs (roue a 2) + jackpot global toutes les 2 min 30.
// Les chances sont proportionnelles a la valeur des cartes misees (prix, PSA, rarete).
// Les cartes gagnees partent dans le courrier de l'hotel des ventes (meme systeme ack, sans doublon).
import crypto from "node:crypto";
import { AhError, cleanMutation } from "./ah.js";

export const JACKPOT_MS = 150 * 1000; // 2 min 30
export const JACKPOT_CLOSE_MS = 8000; // plus de mise dans les dernieres secondes
export const JACKPOT_MAX_CARDS = 5;
export const FLIP_MAX_CARDS = 40;
export const FLIP_MAX_OPEN = 3;
export const FLIP_JOIN_MIN = 0.25;
export const FLIP_JOIN_MAX = 4;
const LOCK_MS = 5000;
const MAIL_KEEP = 200;
const PSA_IDS = new Set(Array.from({ length: 10 }, (_, index) => `psa${index + 1}`));

const keys = {
  game: (id) => `flip2:g:${id}`,
  open: "flip2:open",
  recent: "flip2:recent",
  jpCur: "flip2:jp:cur",
  jpLast: "flip2:jp:last",
  jpHist: "flip2:jp:hist",
  mail: (pid) => `ah2:mail:${pid}`,
  lock: (name) => `flip2:lock:${name}`,
  rate: (pid) => `flip2:rate:${pid}:${Math.floor(Date.now() / 60000)}`
};

const round2 = (value) => Math.round(Number(value) * 100) / 100;
const cleanName = (name) => String(name || "").replace(/[<>&"'`]/g, "").replace(/\s+/g, " ").trim().slice(0, 18) || "Joueur";
const parse = (raw) => {
  if (!raw) return null;
  try {
    return typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
};
const randomUnit = () => crypto.randomInt(0, 2 ** 47) / 2 ** 47;

function cleanCards(list, max) {
  if (!Array.isArray(list) || !list.length) throw new AhError("Choisis au moins une carte.");
  if (list.length > max) throw new AhError(`Maximum ${max} cartes.`);
  return list.map((raw) => {
    const cardId = String(raw?.cardId || "");
    if (!/^[\w.-]{2,40}$/.test(cardId)) throw new AhError("Carte invalide.");
    const psa = PSA_IDS.has(raw?.psa) ? raw.psa : null;
    if (!psa) throw new AhError("Grade PSA invalide.");
    const value = round2(raw?.value);
    if (!(value >= 0.01) || value > 1e6) throw new AhError("Valeur de carte invalide.");
    const mutation = cleanMutation(raw?.mutation);
    return { cardId, psa, finish: raw?.finish === "reverse" ? "reverse" : "normal", value, ...(mutation ? { mutation } : {}) };
  });
}

const sumValue = (cards) => round2(cards.reduce((sum, card) => sum + card.value, 0));

export function jackpotRound(at) {
  return Math.floor(at / JACKPOT_MS);
}

export function createFlip(store, now = () => Date.now()) {
  async function withLock(name, fn) {
    const lockKey = keys.lock(name);
    for (let attempt = 0; attempt < 25; attempt += 1) {
      if (await store.setNxPx(lockKey, "1", LOCK_MS)) {
        try {
          return await fn();
        } finally {
          await store.del(lockKey);
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 60 + attempt * 20));
    }
    throw new AhError("Serveur occupé, réessaie.", 503);
  }

  async function rateLimit(pid, max = 40) {
    const count = await store.incrEx(keys.rate(pid), 70);
    if (count > max) throw new AhError("Trop d'actions, attends une minute.", 429);
  }

  async function mail(pid, entry) {
    const message = { id: `m-${crypto.randomUUID()}`, at: now(), ...entry };
    await store.lpush(keys.mail(pid), JSON.stringify(message));
    await store.ltrim(keys.mail(pid), 0, MAIL_KEEP - 1);
  }

  /* ---------- Coinflip ---------- */

  async function create(pid, input) {
    await rateLimit(pid);
    const cards = cleanCards(input.cards, FLIP_MAX_CARDS);
    return withLock("open", async () => {
      const openIds = await store.smembers(keys.open);
      const games = (await store.mget(openIds.map(keys.game))).map(parse).filter(Boolean);
      if (games.filter((game) => game.a.pid === pid).length >= FLIP_MAX_OPEN) throw new AhError(`Maximum ${FLIP_MAX_OPEN} parties ouvertes.`);
      const game = {
        id: `f-${crypto.randomUUID()}`,
        createdAt: now(),
        status: "open",
        a: { pid, name: cleanName(input.name), cards, value: sumValue(cards) }
      };
      await store.set(keys.game(game.id), JSON.stringify(game));
      await store.sadd(keys.open, game.id);
      return { game: publicGame(game) };
    });
  }

  async function join(pid, input) {
    await rateLimit(pid);
    const id = String(input.id || "");
    if (!/^f-[a-z0-9-]{10,60}$/i.test(id)) throw new AhError("Partie invalide.");
    const cards = cleanCards(input.cards, FLIP_MAX_CARDS);
    return withLock(`g:${id}`, async () => {
      const game = parse(await store.get(keys.game(id)));
      if (!game || game.status !== "open") throw new AhError("Cette partie n'est plus disponible.", 410);
      if (game.a.pid === pid) throw new AhError("C'est ta propre partie.");
      const value = sumValue(cards);
      if (value < game.a.value * FLIP_JOIN_MIN || value > game.a.value * FLIP_JOIN_MAX) {
        throw new AhError(`Mise entre ${round2(game.a.value * FLIP_JOIN_MIN)} € et ${round2(game.a.value * FLIP_JOIN_MAX)} €.`, 409);
      }
      game.b = { pid, name: cleanName(input.name), cards, value };
      const total = game.a.value + game.b.value;
      game.roll = randomUnit();
      game.winner = game.roll * total < game.a.value ? "a" : "b";
      game.status = "done";
      game.resolvedAt = now();
      const winner = game[game.winner];
      const loser = game[game.winner === "a" ? "b" : "a"];
      await mail(winner.pid, {
        kind: "flip",
        cards: [...game.a.cards, ...game.b.cards],
        note: `Coinflip gagné contre ${loser.name} • ${round2(total)} €`
      });
      await mail(loser.pid, { kind: "flipinfo", note: `Coinflip perdu contre ${winner.name}` });
      await store.set(keys.game(id), JSON.stringify(game));
      await store.expire(keys.game(id), 3600 * 24);
      await store.srem(keys.open, id);
      await store.lpush(keys.recent, id);
      await store.ltrim(keys.recent, 0, 19);
      return { game: publicGame(game) };
    });
  }

  async function cancel(pid, input) {
    await rateLimit(pid);
    const id = String(input.id || "");
    return withLock(`g:${id}`, async () => {
      const game = parse(await store.get(keys.game(id)));
      if (!game || game.status !== "open") throw new AhError("Partie introuvable.", 404);
      if (game.a.pid !== pid) throw new AhError("Ce n'est pas ta partie.", 403);
      await mail(pid, { kind: "flip", cards: game.a.cards, note: "Partie annulée • cartes rendues" });
      await store.del(keys.game(id));
      await store.srem(keys.open, id);
      return { ok: true };
    });
  }

  function publicSide(side) {
    if (!side) return null;
    return { pid: side.pid, name: side.name, value: side.value, cards: side.cards.map((card) => ({ c: card.cardId, p: card.psa, v: card.value })) };
  }

  function publicGame(game) {
    return {
      id: game.id,
      status: game.status,
      createdAt: game.createdAt,
      resolvedAt: game.resolvedAt || 0,
      a: publicSide(game.a),
      b: publicSide(game.b),
      roll: game.status === "done" ? game.roll : undefined,
      winner: game.winner || ""
    };
  }

  /* ---------- Jackpot global ---------- */

  function emptyRound(at) {
    const id = jackpotRound(at);
    return { round: id, endsAt: (id + 1) * JACKPOT_MS, entries: [] };
  }

  // Tire la manche terminee (paresseux: au premier appel apres la fin), puis ouvre la suivante.
  async function settleJackpot() {
    const current = parse(await store.get(keys.jpCur));
    if (current && current.round >= jackpotRound(now())) return current;
    return withLock("jp", async () => {
      const cur = parse(await store.get(keys.jpCur));
      if (cur && cur.round >= jackpotRound(now())) return cur;
      if (cur && cur.entries.length) {
        const total = round2(cur.entries.reduce((sum, entry) => sum + entry.value, 0));
        const players = new Set(cur.entries.map((entry) => entry.pid));
        const result = { round: cur.round, endsAt: cur.endsAt, settledAt: now(), total, entries: cur.entries.map(publicEntry) };
        if (players.size < 2) {
          result.refunded = true;
          for (const entry of cur.entries) await mail(entry.pid, { kind: "flip", cards: entry.cards, note: "Jackpot: personne d'autre n'a joué • cartes rendues" });
        } else {
          result.roll = randomUnit();
          let cursor = result.roll * total;
          const winner = cur.entries.find((entry) => (cursor -= entry.value) < 0) || cur.entries[cur.entries.length - 1];
          result.winnerPid = winner.pid;
          result.winnerName = winner.name;
          await mail(winner.pid, { kind: "flip", cards: cur.entries.flatMap((entry) => entry.cards), note: `Jackpot gagné • ${total} €` });
          for (const pid of players) if (pid !== winner.pid) await mail(pid, { kind: "flipinfo", note: `Jackpot perdu • gagné par ${winner.name}` });
        }
        await store.set(keys.jpLast, JSON.stringify(result));
        await store.lpush(keys.jpHist, JSON.stringify({
          round: result.round, total, winnerName: result.winnerName || "", winnerPid: result.winnerPid || "",
          players: players.size, refunded: Boolean(result.refunded), settledAt: result.settledAt,
          entries: cur.entries.map((entry) => ({ pid: entry.pid, name: entry.name, value: entry.value }))
        }));
        await store.ltrim(keys.jpHist, 0, 29);
      }
      const next = emptyRound(now());
      await store.set(keys.jpCur, JSON.stringify(next));
      return next;
    });
  }

  function publicEntry(entry) {
    return { pid: entry.pid, name: entry.name, value: entry.value, cards: entry.cards.map((card) => ({ c: card.cardId, p: card.psa, v: card.value })) };
  }

  async function jackpot(pid, input) {
    await rateLimit(pid);
    const cards = cleanCards(input.cards, JACKPOT_MAX_CARDS);
    await settleJackpot();
    return withLock("jp", async () => {
      const cur = parse(await store.get(keys.jpCur)) || emptyRound(now());
      if (cur.round !== jackpotRound(now()) || now() > cur.endsAt - JACKPOT_CLOSE_MS) throw new AhError("Trop tard pour cette manche, attends la suivante.", 409);
      let entry = cur.entries.find((item) => item.pid === pid);
      if ((entry?.cards.length || 0) + cards.length > JACKPOT_MAX_CARDS) throw new AhError(`Maximum ${JACKPOT_MAX_CARDS} cartes par manche.`);
      if (!entry) {
        if (cur.entries.length >= 60) throw new AhError("Manche complète.", 409);
        entry = { pid, name: cleanName(input.name), cards: [], value: 0 };
        cur.entries.push(entry);
      }
      entry.cards.push(...cards);
      entry.value = sumValue(entry.cards);
      await store.set(keys.jpCur, JSON.stringify(cur));
      return { jackpot: publicRound(cur) };
    });
  }

  function publicRound(cur) {
    return { round: cur.round, endsAt: cur.endsAt, closeMs: JACKPOT_CLOSE_MS, entries: cur.entries.map(publicEntry) };
  }

  async function snapshot() {
    const cur = await settleJackpot();
    const openIds = await store.smembers(keys.open);
    const recentIds = await store.lrange(keys.recent, 0, 19);
    const open = (await store.mget(openIds.map(keys.game))).map(parse).filter((game) => game?.status === "open");
    const recent = (await store.mget(recentIds.map(keys.game))).map(parse).filter((game) => game?.status === "done");
    const last = parse(await store.get(keys.jpLast));
    const history = (await store.lrange(keys.jpHist, 0, 29)).map(parse).filter(Boolean);
    return {
      now: now(),
      open: open.sort((a, b) => b.createdAt - a.createdAt).map(publicGame),
      recent: recent.map(publicGame),
      jackpot: publicRound(cur),
      last,
      history
    };
  }

  return { create, join, cancel, jackpot, snapshot, settleJackpot };
}
