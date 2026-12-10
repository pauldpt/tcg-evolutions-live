// Duel de boosters: le createur choisit des boosters (et quantites) et paie; l'adversaire rejoint en payant pareil.
// Le serveur fixe une graine: les deux clients ouvrent exactement les memes boosters (generation deterministe).
// Le plus gros total remporte toutes les cartes des deux ouvertures. Les deux joueurs recoivent le duel par courrier.
import crypto from "node:crypto";
import { AhError } from "./ah.js";

export const DUEL_MAX_PACKS = 50;
const DUEL_MAX_OPEN = 3;
const LOCK_MS = 5000;
const MAIL_KEEP = 200;

const keys = {
  duel: (id) => `duel2:g:${id}`,
  open: "duel2:open",
  recent: "duel2:recent",
  mail: (pid) => `ah2:mail:${pid}`,
  lock: "duel2:lock",
  rate: (pid) => `duel2:rate:${pid}:${Math.floor(Date.now() / 60000)}`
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

function cleanPacks(list) {
  if (!Array.isArray(list) || !list.length) throw new AhError("Choisis au moins un booster.");
  const merged = new Map();
  for (const raw of list) {
    const set = String(raw?.set || "");
    if (!/^[\w.-]{1,40}$/.test(set)) throw new AhError("Booster invalide.");
    const qty = Math.floor(Number(raw?.qty) || 0);
    if (qty < 1) continue;
    merged.set(set, (merged.get(set) || 0) + qty);
  }
  const packs = [...merged].map(([set, qty]) => ({ set, qty }));
  const total = packs.reduce((sum, pack) => sum + pack.qty, 0);
  if (!total) throw new AhError("Choisis au moins un booster.");
  if (total > DUEL_MAX_PACKS) throw new AhError(`Maximum ${DUEL_MAX_PACKS} boosters par duel.`);
  return packs;
}

export function createDuel(store, now = () => Date.now()) {
  async function withLock(fn) {
    for (let attempt = 0; attempt < 25; attempt += 1) {
      if (await store.setNxPx(keys.lock, "1", LOCK_MS)) {
        try {
          return await fn();
        } finally {
          await store.del(keys.lock);
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 50 + attempt * 20));
    }
    throw new AhError("Serveur occupé, réessaie.", 503);
  }

  async function rateLimit(pid, max = 30) {
    const count = await store.incrEx(keys.rate(pid), 70);
    if (count > max) throw new AhError("Trop d'actions, attends une minute.", 429);
  }

  async function mail(pid, entry) {
    const message = { id: `m-${crypto.randomUUID()}`, at: now(), ...entry };
    await store.lpush(keys.mail(pid), JSON.stringify(message));
    await store.ltrim(keys.mail(pid), 0, MAIL_KEEP - 1);
  }

  async function openDuels() {
    const ids = await store.smembers(keys.open);
    return (await store.mget(ids.map(keys.duel))).map(parse).filter((duel) => duel?.status === "open");
  }

  async function create(pid, input) {
    await rateLimit(pid);
    const packs = cleanPacks(input.packs);
    const cost = round2(input.cost);
    if (!(cost >= 0.1) || cost > 1e9) throw new AhError("Prix invalide.");
    return withLock(async () => {
      if ((await openDuels()).filter((duel) => duel.a.pid === pid).length >= DUEL_MAX_OPEN) throw new AhError(`Maximum ${DUEL_MAX_OPEN} duels ouverts.`);
      const duel = { id: `d-${crypto.randomUUID()}`, createdAt: now(), status: "open", packs, cost, a: { pid, name: cleanName(input.name) } };
      await store.set(keys.duel(duel.id), JSON.stringify(duel));
      await store.expire(keys.duel(duel.id), 7 * 24 * 3600);
      await store.sadd(keys.open, duel.id);
      return { duel };
    });
  }

  async function join(pid, input) {
    await rateLimit(pid);
    const id = String(input.id || "");
    return withLock(async () => {
      const duel = parse(await store.get(keys.duel(id)));
      if (!duel || duel.status !== "open") throw new AhError("Ce duel n'est plus disponible.", 409);
      if (duel.a.pid === pid) throw new AhError("Tu ne peux pas rejoindre ton propre duel.", 409);
      if (round2(input.cost) !== duel.cost) throw new AhError("Le prix du duel a changé, recharge.", 409);
      duel.status = "done";
      duel.b = { pid, name: cleanName(input.name) };
      duel.seed = crypto.randomInt(1, 2 ** 31 - 1);
      duel.doneAt = now();
      await store.set(keys.duel(id), JSON.stringify(duel));
      await store.srem(keys.open, id);
      await store.lpush(keys.recent, id);
      await store.ltrim(keys.recent, 0, 19);
      await mail(duel.a.pid, { kind: "duel", duel });
      await mail(pid, { kind: "duel", duel });
      return { duel };
    });
  }

  async function cancel(pid, input) {
    const id = String(input.id || "");
    return withLock(async () => {
      const duel = parse(await store.get(keys.duel(id)));
      if (!duel || duel.status !== "open") throw new AhError("Ce duel n'est plus annulable.", 409);
      if (duel.a.pid !== pid) throw new AhError("Ce n'est pas ton duel.", 403);
      duel.status = "cancelled";
      await store.set(keys.duel(id), JSON.stringify(duel));
      await store.srem(keys.open, id);
      return { duel };
    });
  }

  async function snapshot() {
    const open = await openDuels();
    const recentIds = await store.lrange(keys.recent, 0, 19);
    const recent = (await store.mget(recentIds.map(keys.duel))).map(parse).filter((duel) => duel?.status === "done");
    return { open: open.sort((a, b) => b.createdAt - a.createdAt), recent };
  }

  return { create, join, cancel, snapshot };
}
