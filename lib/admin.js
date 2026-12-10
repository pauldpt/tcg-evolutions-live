// Page admin: gestion des comptes, des parties, des sauvegardes et de l'hotel des ventes.
// Acces reserve aux comptes de ADMIN_IDS (connexion normale du jeu, mot de passe du compte).
import crypto from "node:crypto";
import zlib from "node:zlib";
import { AccountError, accountKeys as keys, hashPassword, parseJson as parse, createAccounts, accountSeason } from "./accounts.js";

const ADMIN_IDS = new Set(["paul"]);
// En local (base memoire), le compte de test "admin" du serveur de dev a aussi acces.
const DEV_ADMIN_IDS = new Set(["admin"]);
const NAME_RE = /^[a-z0-9_\-.]{3,20}$/;
// Prefixes des copies d'une partie: save:<id>, save-s2:<id>, backup-20261209:save:<id>, admin-snap-...:save:<id>...
const SNAPSHOT_PATTERNS = (id) => [`save:${id}`, `save-s*:${id}`, `*:save:${id}`, `game3:${id}`];

const cleanId = (raw) => {
  const id = String(raw || "").trim().toLowerCase();
  if (!NAME_RE.test(id)) throw new AccountError("Pseudo invalide.");
  return id;
};
const stamp = () => new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
const round2 = (value) => Math.round(Number(value) * 100) / 100;

function decodeData(data) {
  let json = String(data || "");
  if (json.startsWith("gz:")) json = zlib.gunzipSync(Buffer.from(json.slice(3), "base64")).toString("utf8");
  else if (json.startsWith("raw:")) json = json.slice(4);
  const wrapper = JSON.parse(json);
  const save = typeof wrapper.save === "string" ? JSON.parse(wrapper.save) : wrapper.save;
  return { wrapper, save };
}
function encodeData(wrapper, save) {
  const json = JSON.stringify({ ...wrapper, save: JSON.stringify(save) });
  return `gz:${zlib.gzipSync(json).toString("base64")}`;
}
function saveStats(save) {
  const binder = Array.isArray(save?.binder) ? save.binder : [];
  return {
    season: Number(save?.season) || 1,
    level: Number(save?.level) || 1,
    xp: Number(save?.xp) || 0,
    coins: round2(save?.coins || 0),
    opened: Number(save?.opened) || 0,
    prestige: Number(save?.prestige) || 0,
    value: Math.round(Number(save?.totalValue) || 0),
    cards: binder.reduce((sum, entry) => sum + (entry.items?.length || entry.count || 0), 0),
    unique: binder.length
  };
}
// Une copie (cle Redis) -> { meta, wrapper, save } quel que soit son format (sauvegarde du compte ou partie "game3" de la v75).
function readSnapshot(key, raw) {
  const value = parse(raw);
  if (!value) return null;
  if (key.startsWith("game3:")) {
    if (!value.save) return null;
    const save = typeof value.save === "string" ? JSON.parse(value.save) : value.save;
    return { meta: { savedAt: value.updatedAt || value.importedAt || 0, season: save.season }, wrapper: { v: 1, player: value.player }, save };
  }
  if (!value.data) return null;
  const { wrapper, save } = decodeData(value.data);
  return { meta: value, wrapper, save };
}

export function createAdmin(store) {
  const accounts = createAccounts(store);

  async function requireAdmin(token) {
    const account = await accounts.authenticate(token);
    const ok = ADMIN_IDS.has(account.id) || (store.kind === "memory" && DEV_ADMIN_IDS.has(account.id));
    if (!ok) throw new AccountError("Accès réservé à l'admin.", 403);
    return account;
  }

  async function getAccount(id) {
    const account = parse(await store.get(keys.account(id)));
    if (!account) throw new AccountError("Compte introuvable.", 404);
    return account;
  }

  async function sessionsOf(id) {
    const sessionKeys = await store.scan("sess:*");
    if (!sessionKeys.length) return [];
    const owners = await store.mget(sessionKeys);
    return sessionKeys.filter((_, index) => owners[index] === id);
  }

  // Ecrit une nouvelle partie pour le compte: copie de l'ancienne d'abord, puis marque "modifiee par l'admin"
  // (les appareils du joueur la rechargent au lieu de l'ecraser).
  async function writeSave(id, wrapper, save, note) {
    const current = await store.get(keys.save(id));
    const backupKey = current ? `admin-snap-${stamp()}:save:${id}` : null;
    if (current) await store.set(backupKey, current);
    const data = encodeData(wrapper, save);
    const now = Date.now();
    const stats = saveStats(save);
    const meta = {
      data,
      savedAt: now,
      size: data.length,
      season: Math.min(accountSeason(id), stats.season),
      opened: stats.opened,
      checkedAt: now,
      adminAt: now,
      restored: { at: now, opened: stats.opened, prestige: stats.prestige, note }
    };
    await store.set(keys.save(id), JSON.stringify(meta));
    // Classement: on met a jour les chiffres visibles tout de suite.
    const profile = parse(await store.get(keys.profile(id)));
    if (profile) {
      await store.set(keys.profile(id), JSON.stringify({ ...profile, level: stats.level, prestige: stats.prestige, value: stats.value, season: meta.season, updatedAt: now }));
    }
    await log(`${note} (${id})`, { id, backupKey });
    return { ok: true, backupKey, stats };
  }

  async function log(text, extra = {}) {
    await store.lpush("admin:log", JSON.stringify({ at: Date.now(), text, ...extra }));
    await store.ltrim("admin:log", 0, 199);
  }

  async function overview() {
    const accountKeys = (await store.scan("acct:*")).sort();
    const ids = accountKeys.map((key) => key.slice(5));
    const [accts, saves, profiles, players] = await Promise.all([
      store.mget(accountKeys),
      store.mget(ids.map((id) => keys.save(id))),
      store.mget(ids.map((id) => keys.profile(id))),
      store.smembers(keys.players)
    ]);
    const listed = new Set(players || []);
    const list = ids.map((id, index) => {
      const account = parse(accts[index]) || {};
      const save = parse(saves[index]);
      const profile = parse(profiles[index]) || {};
      // Argent actuel du joueur (lu dans sa sauvegarde, jamais dans le profil public).
      let coins = null;
      try { if (save?.data) coins = round2(decodeData(save.data).save?.coins || 0); } catch { coins = null; }
      return {
        id,
        name: account.name || id,
        createdAt: account.createdAt || 0,
        banned: Boolean(account.banned),
        listed: listed.has(id),
        season: accountSeason(id),
        savedAt: save?.savedAt || 0,
        size: save?.size || 0,
        opened: save?.opened ?? null,
        restored: Boolean(save?.restored),
        adminAt: save?.adminAt || 0,
        level: profile.level || 0,
        prestige: profile.prestige || 0,
        coins,
        value: profile.value || 0,
        rate: profile.rate || 0
      };
    });
    list.sort((a, b) => b.savedAt - a.savedAt);
    const recentLog = ((await store.lrange("admin:log", 0, 29)) || []).map(parse).filter(Boolean);
    return { accounts: list, log: recentLog, now: Date.now() };
  }

  async function account({ id: rawId } = {}) {
    const id = cleanId(rawId);
    const acct = await getAccount(id);
    const found = new Set();
    for (const pattern of SNAPSHOT_PATTERNS(id)) (await store.scan(pattern)).forEach((key) => found.add(key));
    const snapshotKeys = [...found];
    const raws = snapshotKeys.length ? await store.mget(snapshotKeys) : [];
    const snapshots = [];
    let current = null;
    snapshotKeys.forEach((key, index) => {
      try {
        const snap = readSnapshot(key, raws[index]);
        if (!snap) return;
        const item = { key, savedAt: snap.meta.savedAt || 0, size: String(raws[index] || "").length, ...saveStats(snap.save), adminAt: snap.meta.adminAt || 0, restored: Boolean(snap.meta.restored) };
        snapshots.push(item);
        if (key === keys.save(id)) current = { ...item, fields: { coins: item.coins, level: item.level, xp: item.xp, prestige: item.prestige, opened: item.opened } };
      } catch (error) {
        snapshots.push({ key, error: error.message });
      }
    });
    snapshots.sort((a, b) => (b.key === keys.save(id)) - (a.key === keys.save(id)) || (b.savedAt || 0) - (a.savedAt || 0));
    const sessions = await sessionsOf(id);
    const profile = parse(await store.get(keys.profile(id)));
    const listed = (await store.smembers(keys.players) || []).includes(id);
    return {
      id,
      name: acct.name,
      createdAt: acct.createdAt || 0,
      banned: Boolean(acct.banned),
      listed,
      season: accountSeason(id),
      sessions: sessions.length,
      profile,
      current,
      snapshots
    };
  }

  async function restore({ id: rawId, key }) {
    const id = cleanId(rawId);
    await getAccount(id);
    const snapKey = String(key || "");
    const allowed = snapKey === `game3:${id}` || snapKey.endsWith(`:${id}`) && /(^|:)save(-s\d+)?:/.test(snapKey);
    if (!allowed || snapKey === keys.save(id)) throw new AccountError("Copie invalide.");
    const snap = readSnapshot(snapKey, await store.get(snapKey));
    if (!snap) throw new AccountError("Copie illisible.", 404);
    const save = { ...snap.save, season: Math.max(Number(snap.save.season) || 1, accountSeason(id)) };
    return writeSave(id, snap.wrapper, save, `Restauration de ${snapKey}`);
  }

  async function edit({ id: rawId, fields = {} }) {
    const id = cleanId(rawId);
    await getAccount(id);
    const snap = readSnapshot(keys.save(id), await store.get(keys.save(id)));
    if (!snap) throw new AccountError("Ce compte n'a pas de partie.", 404);
    const save = { ...snap.save };
    const changes = [];
    const setNum = (field, min, max, decimals = 0) => {
      if (fields[field] === undefined || fields[field] === "" || fields[field] === null) return;
      const value = Number(fields[field]);
      if (!Number.isFinite(value)) throw new AccountError(`Valeur invalide pour ${field}.`);
      const next = Math.max(min, Math.min(max, decimals ? round2(value) : Math.round(value)));
      if (next !== save[field]) changes.push(`${field}: ${save[field]} -> ${next}`);
      save[field] = next;
    };
    setNum("coins", 0, 1e12, 2);
    setNum("level", 1, 1000);
    setNum("xp", 0, 1e12);
    setNum("prestige", 0, 100);
    setNum("opened", 0, 1e9);
    if (fields.addCoins !== undefined && fields.addCoins !== "") {
      const delta = Number(fields.addCoins);
      if (!Number.isFinite(delta)) throw new AccountError("Montant invalide.");
      save.coins = Math.max(0, round2((Number(save.coins) || 0) + delta));
      changes.push(`argent ${delta >= 0 ? "+" : ""}${delta}`);
    }
    if (!changes.length) throw new AccountError("Rien à changer.");
    return writeSave(id, snap.wrapper, save, `Modification: ${changes.join(", ")}`);
  }

  async function setPassword({ id: rawId, password }) {
    const id = cleanId(rawId);
    const acct = await getAccount(id);
    const pass = String(password || "");
    if (pass.length < 6 || pass.length > 128) throw new AccountError("Mot de passe: 6 caractères minimum.");
    const salt = crypto.randomBytes(16).toString("hex");
    await store.set(keys.account(id), JSON.stringify({ ...acct, salt, hash: hashPassword(pass, salt) }));
    const sessions = await sessionsOf(id);
    if (sessions.length) await store.del(...sessions);
    await log(`Nouveau mot de passe (${id}), ${sessions.length} session(s) fermée(s)`, { id });
    return { ok: true, closed: sessions.length };
  }

  async function logoutAll({ id: rawId }) {
    const id = cleanId(rawId);
    await getAccount(id);
    const sessions = await sessionsOf(id);
    if (sessions.length) await store.del(...sessions);
    await log(`Déconnexion partout (${id}): ${sessions.length} session(s)`, { id });
    return { ok: true, closed: sessions.length };
  }

  async function setBanned({ id: rawId, banned }) {
    const id = cleanId(rawId);
    if (ADMIN_IDS.has(id)) throw new AccountError("Impossible de suspendre un admin.");
    const acct = await getAccount(id);
    await store.set(keys.account(id), JSON.stringify({ ...acct, banned: Boolean(banned) }));
    if (banned) {
      const sessions = await sessionsOf(id);
      if (sessions.length) await store.del(...sessions);
    }
    await log(`${banned ? "Suspension" : "Fin de suspension"} (${id})`, { id });
    return { ok: true };
  }

  async function setListed({ id: rawId, listed }) {
    const id = cleanId(rawId);
    await getAccount(id);
    if (listed) await store.sadd(keys.players, id);
    else await store.srem(keys.players, id);
    await log(`${listed ? "Affiché dans" : "Retiré du"} classement (${id})`, { id });
    return { ok: true };
  }

  // Suppression reversible: toutes les cles du compte sont renommees en deleted-<date>:...
  async function remove({ id: rawId, confirm }) {
    const id = cleanId(rawId);
    if (ADMIN_IDS.has(id)) throw new AccountError("Impossible de supprimer un admin.");
    if (String(confirm || "").toLowerCase() !== id) throw new AccountError("Tape le pseudo exact pour confirmer.");
    await getAccount(id);
    const prefix = `deleted-${stamp()}`;
    const moved = [];
    for (const key of [keys.account(id), keys.save(id), keys.profile(id)]) {
      const value = await store.get(key);
      if (value == null) continue;
      await store.set(`${prefix}:${key}`, value);
      await store.del(key);
      moved.push(key);
    }
    await store.srem(keys.players, id);
    const sessions = await sessionsOf(id);
    if (sessions.length) await store.del(...sessions);
    await log(`Compte supprimé (${id}), copie: ${prefix}:*`, { id });
    return { ok: true, prefix, moved };
  }

  async function undelete({ prefix }) {
    const clean = String(prefix || "");
    if (!/^deleted-\d{8}-\d{6}$/.test(clean)) throw new AccountError("Copie invalide.");
    const found = await store.scan(`${clean}:*`);
    let id = "";
    for (const key of found) {
      const original = key.slice(clean.length + 1);
      if (await store.get(original)) throw new AccountError(`${original} existe déjà.`, 409);
      await store.set(original, await store.get(key));
      await store.del(key);
      if (original.startsWith("prof:")) id = original.slice(5);
    }
    if (id) await store.sadd(keys.players, id);
    await log(`Compte récupéré depuis ${clean}`, { id });
    return { ok: true, restored: found.length };
  }

  async function deleted() {
    const found = await store.scan("deleted-*:acct:*");
    return { items: found.map((key) => ({ prefix: key.split(":acct:")[0], id: key.split(":acct:")[1] })) };
  }

  // Copie de toutes les parties et profils (dans Redis) + donnees a telecharger (sans mots de passe).
  async function backupAll() {
    const name = `backup-${stamp()}`;
    const saveKeys = await store.scan("save:*");
    const profileKeys = await store.scan("prof:*");
    const all = [...saveKeys, ...profileKeys];
    const values = all.length ? await store.mget(all) : [];
    const dump = {};
    for (let i = 0; i < all.length; i += 1) {
      if (values[i] == null) continue;
      await store.set(`${name}:${all[i]}`, values[i]);
      dump[all[i]] = values[i];
    }
    await log(`Sauvegarde complète: ${name} (${saveKeys.length} parties)`);
    return { ok: true, name, count: saveKeys.length, dump };
  }

  // ----- Hotel des ventes -----
  async function ahList() {
    const ids = (await store.smembers("ah2:active")) || [];
    const raws = ids.length ? await store.mget(ids.map((id) => `ah2:l:${id}`)) : [];
    const listings = raws.map(parse).filter(Boolean).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    return { listings, now: Date.now() };
  }

  // Retire une annonce: la carte (et l'enchere eventuelle) reviennent par courrier, comme une annulation.
  async function ahRemove({ id }) {
    const listingId = String(id || "");
    if (!/^l-[a-zA-Z0-9-]{4,80}$/.test(listingId)) throw new AccountError("Annonce invalide.");
    const listing = parse(await store.get(`ah2:l:${listingId}`));
    if (!listing) throw new AccountError("Annonce introuvable.", 404);
    const mail = async (pid, entry) => {
      await store.lpush(`ah2:mail:${pid}`, JSON.stringify({ id: `m-${crypto.randomUUID()}`, at: Date.now(), ...entry }));
      await store.ltrim(`ah2:mail:${pid}`, 0, 199);
    };
    await mail(listing.sellerId, { kind: "cancelled", cardId: listing.cardId, psa: listing.psa, finish: listing.finish, mutation: listing.mutation || "" });
    if (listing.bidderId && listing.bid) await mail(listing.bidderId, { kind: "outbid", listing: listing.id, cardId: listing.cardId, psa: listing.psa, gold: listing.bid });
    await store.srem("ah2:active", listing.id);
    await store.zrem("ah2:exp", listing.id);
    await store.srem(`ah2:seller:${listing.sellerId}`, listing.id);
    if (listing.bidderId) await store.srem(`ah2:bids:${listing.bidderId}`, listing.id);
    await store.del(`ah2:l:${listing.id}`);
    await log(`Annonce retirée: ${listing.cardId} de ${listing.sellerName}`);
    return { ok: true };
  }

  const actions = { overview, account, restore, edit, setPassword, logoutAll, setBanned, setListed, remove, undelete, deleted, backupAll, ahList, ahRemove };

  async function run(token, action, input = {}) {
    const admin = await requireAdmin(token);
    const fn = actions[action];
    if (!fn) throw new AccountError("Action inconnue.", 404);
    const result = await fn(input);
    if (!["overview", "account", "deleted", "ahList"].includes(action)) console.warn(`[admin] ${admin.id}: ${action} ${JSON.stringify({ ...input, password: input.password ? "***" : undefined }).slice(0, 200)}`);
    return result;
  }

  return { run };
}
