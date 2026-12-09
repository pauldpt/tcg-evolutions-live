// Loto gratuit: toutes les 5 min, une carte du jeu est a gagner. Inscription gratuite, un tirage a la roue
// (chance egale pour chaque inscrit). Le serveur ne connait pas les cartes: il tire une graine par manche,
// et chaque client en deduit la meme carte (un booster d'une serie au hasard, avec les vrais taux de drop).
// Le gagnant recoit un courrier "loto" (meme boite que l'hotel des ventes), applique une seule fois.
import crypto from "node:crypto";
import { AhError } from "./ah.js";

export const LOTO_MS = 300 * 1000; // 5 min (3 min avant la v100)
// Les manches de 5 min sont numerotees apres celles de 3 min (~9 982 480), pour que les numeros restent croissants.
const LOTO_ROUND_OFFSET = 4_000_000;
export const LOTO_CLOSE_MS = 6000; // inscriptions fermees juste avant le tirage
const LOTO_MAX_PLAYERS = 300;
const LOCK_MS = 5000;
const MAIL_KEEP = 200;

const keys = {
  cur: "loto2:cur",
  last: "loto2:last",
  hist: "loto2:hist",
  lock: "loto2:lock",
  mail: (pid) => `ah2:mail:${pid}`,
  rate: (pid) => `loto2:rate:${pid}:${Math.floor(Date.now() / 60000)}`
};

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

export const lotoRound = (at) => Math.floor(at / LOTO_MS) + LOTO_ROUND_OFFSET;

export function createLoto(store, now = () => Date.now()) {
  async function withLock(fn) {
    for (let attempt = 0; attempt < 25; attempt += 1) {
      if (await store.setNxPx(keys.lock, "1", LOCK_MS)) {
        try {
          return await fn();
        } finally {
          await store.del(keys.lock);
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 60 + attempt * 20));
    }
    throw new AhError("Serveur occupé, réessaie.", 503);
  }

  function emptyRound(at) {
    const round = lotoRound(at);
    return { round, endsAt: (round - LOTO_ROUND_OFFSET + 1) * LOTO_MS, seed: crypto.randomInt(1, 2 ** 31 - 1), entries: [] };
  }

  async function mail(pid, entry) {
    const message = { id: `m-${crypto.randomUUID()}`, at: now(), ...entry };
    await store.lpush(keys.mail(pid), JSON.stringify(message));
    await store.ltrim(keys.mail(pid), 0, MAIL_KEEP - 1);
  }

  // Tirage paresseux: au premier appel apres la fin de la manche.
  async function settle() {
    const current = parse(await store.get(keys.cur));
    if (current && current.round >= lotoRound(now())) return current;
    return withLock(async () => {
      const cur = parse(await store.get(keys.cur));
      if (cur && cur.round >= lotoRound(now())) return cur;
      if (cur && cur.entries.length) {
        const roll = randomUnit();
        const winner = cur.entries[Math.min(cur.entries.length - 1, Math.floor(roll * cur.entries.length))];
        const result = {
          round: cur.round,
          seed: cur.seed,
          roll,
          settledAt: now(),
          winnerPid: winner.pid,
          winnerName: winner.name,
          entries: cur.entries
        };
        await mail(winner.pid, { kind: "loto", round: cur.round, seed: cur.seed, note: "Loto gagné" });
        await store.set(keys.last, JSON.stringify(result));
        await store.lpush(keys.hist, JSON.stringify({ round: cur.round, seed: cur.seed, winnerName: winner.name, winnerPid: winner.pid, players: cur.entries.length, settledAt: result.settledAt }));
        await store.ltrim(keys.hist, 0, 19);
      }
      const next = emptyRound(now());
      await store.set(keys.cur, JSON.stringify(next));
      return next;
    });
  }

  function publicRound(cur) {
    return { round: cur.round, endsAt: cur.endsAt, seed: cur.seed, closeMs: LOTO_CLOSE_MS, entries: cur.entries };
  }

  async function join(pid, input) {
    const count = await store.incrEx(keys.rate(pid), 70);
    if (count > 30) throw new AhError("Trop d'actions, attends une minute.", 429);
    await settle();
    return withLock(async () => {
      const cur = parse(await store.get(keys.cur)) || emptyRound(now());
      if (cur.round !== lotoRound(now()) || now() > cur.endsAt - LOTO_CLOSE_MS) throw new AhError("Tirage en cours, inscris-toi à la prochaine manche.", 409);
      if (!cur.entries.some((entry) => entry.pid === pid)) {
        if (cur.entries.length >= LOTO_MAX_PLAYERS) throw new AhError("Manche complète.", 409);
        cur.entries.push({ pid, name: cleanName(input?.name) });
        await store.set(keys.cur, JSON.stringify(cur));
      }
      return { loto: publicRound(cur) };
    });
  }

  async function snapshot() {
    const cur = await settle();
    const last = parse(await store.get(keys.last));
    const history = (await store.lrange(keys.hist, 0, 9)).map(parse).filter(Boolean);
    return { now: now(), loto: publicRound(cur), last, history };
  }

  return { join, snapshot, settle };
}
