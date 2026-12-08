// Crash multijoueur: une seule courbe pour tout le monde.
// idle -> (1re mise) betting 30 s -> running (point de crash cache) -> ended (point revele) -> idle.
// La manche s'arrete au crash, ou des que tous les joueurs ont encaisse.
// Monnaie du jeu uniquement: le client retire la mise et credite le gain que le serveur lui valide.
import crypto from "node:crypto";
import { AhError } from "./ah.js";

export const CRASH_BET_MS = 30 * 1000;
export const CRASH_GROWTH = 0.12; // m(t) = e^(0,12 t)
export const CRASH_REVEAL_MS = 6000;
const MAX_PLAYERS = 60;
const LOCK_MS = 5000;
const KEY = "crash:cur";
const HIST = "crash:hist";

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

export const crashMultAt = (ms) => Math.floor(Math.exp(CRASH_GROWTH * Math.max(0, ms) / 1000) * 100) / 100;
export const crashTimeFor = (mult) => Math.log(mult) / CRASH_GROWTH * 1000;

function randomPoint() {
  // 3 % d'avantage maison, 3 % de crash instantane a 1,00x.
  const r = crypto.randomInt(0, 2 ** 47) / 2 ** 47;
  return Math.max(1, Math.min(1000, Math.floor(97 / (1 - r)) / 100));
}

export function createCrash(store, now = () => Date.now()) {
  async function withLock(fn) {
    for (let attempt = 0; attempt < 25; attempt += 1) {
      if (await store.setNxPx("crash:lock", "1", LOCK_MS)) {
        try {
          return await fn();
        } finally {
          await store.del("crash:lock");
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 50 + attempt * 20));
    }
    throw new AhError("Serveur occupé, réessaie.", 503);
  }

  // Moment ou la manche se termine: crash, ou dernier encaissement (manuel ou auto) avant le crash.
  function endTime(round) {
    const crashAt = round.startAt + crashTimeFor(round.point);
    if (!round.bets.length) return crashAt;
    let last = 0;
    for (const bet of round.bets) {
      const out = bet.cashedAt || (bet.auto && bet.auto < round.point ? bet.auto : 0);
      if (!out) return crashAt;
      last = Math.max(last, bet.cashedTime || round.startAt + crashTimeFor(out));
    }
    return Math.min(crashAt, last);
  }

  function phaseOf(round, at = now()) {
    if (!round) return "idle";
    if (at < round.startAt) return "betting";
    const end = endTime(round);
    if (at < end) return "running";
    if (at < end + CRASH_REVEAL_MS) return "ended";
    return "idle";
  }

  function publicRound(round, at = now()) {
    if (!round) return { phase: "idle" };
    const phase = phaseOf(round, at);
    if (phase === "idle") return { phase: "idle" };
    const elapsed = at - round.startAt;
    const current = phase === "running" ? crashMultAt(elapsed) : 1;
    const end = endTime(round);
    const crashed = end >= round.startAt + crashTimeFor(round.point) - 1;
    return {
      id: round.id,
      phase,
      startAt: round.startAt,
      endAt: phase === "ended" ? end : 0,
      // le point de crash n'est revele qu'a la fin
      point: phase === "ended" ? round.point : 0,
      final: phase === "ended" ? (crashed ? round.point : crashMultAt(end - round.startAt)) : 0,
      crashed: phase === "ended" ? crashed : false,
      bets: round.bets.map((bet) => {
        let cashedAt = bet.cashedAt || 0;
        if (!cashedAt && bet.auto && bet.auto < round.point && (phase === "ended" || current >= bet.auto)) cashedAt = bet.auto;
        return { pid: bet.pid, name: bet.name, bet: bet.bet, auto: bet.auto || 0, cashedAt };
      })
    };
  }

  async function archive(round) {
    if (!round || round.archived) return;
    round.archived = true;
    await store.lpush(HIST, JSON.stringify({ id: round.id, point: round.point, at: round.startAt, players: round.bets.length }));
    await store.ltrim(HIST, 0, 19);
  }

  async function current() {
    const round = parse(await store.get(KEY));
    if (round && !round.archived && phaseOf(round) === "idle") {
      await withLock(async () => {
        const fresh = parse(await store.get(KEY));
        if (fresh && !fresh.archived && phaseOf(fresh) === "idle") {
          await archive(fresh);
          await store.set(KEY, JSON.stringify(fresh));
        }
      });
    }
    return round;
  }

  async function bet(pid, input) {
    const amount = round2(input.bet);
    if (!(amount >= 0.1) || amount > 1e9) throw new AhError("Mise invalide.");
    const auto = round2(input.auto);
    await current();
    return withLock(async () => {
      let round = parse(await store.get(KEY));
      const phase = phaseOf(round);
      if (phase === "running") throw new AhError("Manche en cours, attends la suivante.", 409);
      if (phase !== "betting") {
        if (round && !round.archived) await archive(round);
        round = { id: `c-${crypto.randomUUID()}`, createdAt: now(), startAt: now() + CRASH_BET_MS, point: randomPoint(), bets: [] };
      }
      if (round.bets.some((entry) => entry.pid === pid)) throw new AhError("Tu as déjà misé sur cette manche.", 409);
      if (round.bets.length >= MAX_PLAYERS) throw new AhError("Manche complète.", 409);
      round.bets.push({ pid, name: cleanName(input.name), bet: amount, auto: auto >= 1.01 ? Math.min(1000, auto) : 0, cashedAt: 0 });
      await store.set(KEY, JSON.stringify(round));
      return { now: now(), round: publicRound(round), roundId: round.id };
    });
  }

  async function cashout(pid) {
    return withLock(async () => {
      const round = parse(await store.get(KEY));
      if (!round || phaseOf(round) !== "running") throw new AhError("Trop tard: la manche est finie.", 409);
      const entry = round.bets.find((item) => item.pid === pid);
      if (!entry) throw new AhError("Tu n'as pas misé sur cette manche.", 409);
      if (entry.cashedAt) throw new AhError("Déjà encaissé.", 409);
      const at = now();
      const mult = crashMultAt(at - round.startAt);
      if (mult >= round.point) throw new AhError("Crash ! Trop tard.", 409);
      if (entry.auto && entry.auto <= mult) {
        entry.cashedAt = entry.auto;
      } else {
        entry.cashedAt = mult;
        entry.cashedTime = at;
      }
      await store.set(KEY, JSON.stringify(round));
      return { now: at, round: publicRound(round, at), roundId: round.id, cashedAt: entry.cashedAt, win: round2(entry.bet * entry.cashedAt) };
    });
  }

  async function snapshot() {
    const round = await current();
    const history = (await store.lrange(HIST, 0, 19)).map(parse).filter(Boolean).map((item) => item.point);
    return { now: now(), betMs: CRASH_BET_MS, revealMs: CRASH_REVEAL_MS, round: publicRound(round), history };
  }

  return { bet, cashout, snapshot };
}
