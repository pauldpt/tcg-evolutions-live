// Comptes joueurs: pseudo + mot de passe (scrypt + sel), jeton de session, sauvegarde cloud.
import crypto from "node:crypto";
import zlib from "node:zlib";

// Anti-triche: nombre de boosters ouverts lu dans la sauvegarde. Un joueur ne peut pas en ouvrir plus vite
// que BOOSTER_MAX_PER_SEC en moyenne (+ une reserve). Sinon la sauvegarde est refusee. Le credit de temps
// n'est PAS remis a zero au refus (avant: chaque nouvel essai du jeu le remettait a zero et le joueur restait
// bloque pour toujours); il continue de grandir, donc un ecart legitime (expeditions, refresh) passe tout seul.
// Le jeu permet "Ouvrir x10" toutes les 0,8 s (= 12,5/s): la limite suit ce rythme (avant 1,5/s, ce qui
// bloquait les joueurs rapides sans triche). La reserve couvre les expeditions recuperees d'un coup.
const BOOSTER_MAX_PER_SEC = 13;
const BOOSTER_BURST = 600;
function statsInSave(data) {
  try {
    let json;
    if (data.startsWith("gz:")) json = zlib.gunzipSync(Buffer.from(data.slice(3), "base64")).toString("utf8");
    else if (data.startsWith("raw:")) json = data.slice(4);
    else return null;
    const wrapper = JSON.parse(json);
    const save = typeof wrapper.save === "string" ? JSON.parse(wrapper.save) : wrapper.save;
    return { opened: Number(save?.opened) || 0, prestige: Number(save?.prestige) || 0 };
  } catch {
    return null;
  }
}

function openedInSave(data) {
  try {
    let json;
    if (data.startsWith("gz:")) json = zlib.gunzipSync(Buffer.from(data.slice(3), "base64")).toString("utf8");
    else if (data.startsWith("raw:")) json = data.slice(4);
    else return null;
    const wrapper = JSON.parse(json);
    const save = typeof wrapper.save === "string" ? JSON.parse(wrapper.save) : wrapper.save;
    const opened = Number(save?.opened);
    return Number.isFinite(opened) && opened >= 0 ? opened : null;
  } catch {
    return null;
  }
}

export class AccountError extends Error {
  constructor(message, status = 400, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

// Saison en cours (v61: tout le monde repart de zero). Les anciennes sauvegardes sont copiees dans save-s<n>:<id>.
export const SEASON = 2;
// Remises a zero individuelles (triche / abus): id du compte -> saison minimale imposee.
// L'ancienne partie est copiee dans save-s<n>:<id> avant d'etre remplacee, jamais effacee.
const FORCED_RESETS = {
  ptitcaillouxd: 3 // Prestiges obtenus avant le cooldown sur les boosters (spam x10)
};
export function accountSeason(id) {
  return Math.max(SEASON, FORCED_RESETS[String(id || "").toLowerCase()] || 0);
}
const SESSION_TTL = 60 * 60 * 24 * 120; // 120 jours
const MAX_SAVE_BYTES = 3_500_000;
const NAME_RE = /^[a-zA-Z0-9_\-.]{3,20}$/;

const keys = {
  account: (name) => `acct:${name}`,
  session: (hash) => `sess:${hash}`,
  save: (name) => `save:${name}`,
  profile: (name) => `prof:${name}`,
  players: "players",
  rate: (what) => `arate:${what}`
};

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString("hex");
}

function tokenHash(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function cleanName(raw) {
  const name = String(raw || "").trim();
  if (!NAME_RE.test(name)) throw new AccountError("Pseudo: 3 à 20 caractères (lettres, chiffres, _ - .).");
  return name;
}

function cleanPassword(raw) {
  const password = String(raw || "");
  if (password.length < 6) throw new AccountError("Mot de passe: 6 caractères minimum.");
  if (password.length > 128) throw new AccountError("Mot de passe trop long.");
  return password;
}

export function createAccounts(store) {
  async function limit(what, max, seconds) {
    const count = await store.incrEx(keys.rate(what), seconds);
    if (count > max) throw new AccountError("Trop de tentatives, réessaie dans quelques minutes.", 429);
  }

  async function openSession(account) {
    const token = crypto.randomBytes(32).toString("hex");
    await store.setEx(keys.session(tokenHash(token)), account.id, SESSION_TTL);
    const save = parse(await store.get(keys.save(account.id)));
    return { token, name: account.name, savedAt: save?.savedAt || 0, hasSave: Boolean(save), season: accountSeason(account.id) };
  }

  async function register({ name, password }, ip = "") {
    const display = cleanName(name);
    const pass = cleanPassword(password);
    await limit(`reg:${ip}`, 8, 3600);
    const id = display.toLowerCase();
    const salt = crypto.randomBytes(16).toString("hex");
    const account = { id, name: display, salt, hash: hashPassword(pass, salt), createdAt: Date.now() };
    const created = await store.setNx(keys.account(id), JSON.stringify(account));
    if (!created) throw new AccountError("Ce pseudo est déjà pris.", 409);
    return openSession(account);
  }

  async function login({ name, password }, ip = "") {
    const display = cleanName(name);
    const pass = cleanPassword(password);
    const id = display.toLowerCase();
    await limit(`login:${id}`, 12, 900);
    await limit(`loginip:${ip}`, 40, 900);
    const account = parse(await store.get(keys.account(id)));
    const expected = account ? Buffer.from(account.hash, "hex") : Buffer.alloc(64);
    const actual = Buffer.from(hashPassword(pass, account?.salt || "x".repeat(32)), "hex");
    if (!account || !crypto.timingSafeEqual(expected, actual)) throw new AccountError("Pseudo ou mot de passe incorrect.", 401);
    if (account.banned) throw new AccountError("Ce compte est suspendu.", 403);
    return openSession(account);
  }

  async function authenticate(token) {
    const value = String(token || "");
    if (!/^[a-f0-9]{64}$/.test(value)) throw new AccountError("Session expirée, reconnecte-toi.", 401);
    const id = await store.get(keys.session(tokenHash(value)));
    if (!id) throw new AccountError("Session expirée, reconnecte-toi.", 401);
    const account = parse(await store.get(keys.account(id)));
    if (!account) throw new AccountError("Compte introuvable.", 401);
    if (account.banned) throw new AccountError("Ce compte est suspendu.", 403);
    return account;
  }

  async function me(token) {
    const account = await authenticate(token);
    const save = parse(await store.get(keys.save(account.id)));
    return { name: account.name, savedAt: save?.savedAt || 0, hasSave: Boolean(save), season: accountSeason(account.id), adminAt: save?.adminAt || 0 };
  }

  async function load(token) {
    const account = await authenticate(token);
    const save = parse(await store.get(keys.save(account.id)));
    return { name: account.name, save: save || null, season: accountSeason(account.id) };
  }

  async function save(token, { data, savedAt, force, profile, season, basedOn }) {
    const account = await authenticate(token);
    await limit(`save:${account.id}`, 30, 60);
    if (typeof data !== "string" || !data) throw new AccountError("Sauvegarde vide.");
    if (data.length > MAX_SAVE_BYTES) throw new AccountError("Sauvegarde trop lourde.", 413);
    const at = Math.min(Date.now() + 60_000, Number(savedAt) || Date.now());
    const current = parse(await store.get(keys.save(account.id)));
    // Un appareil en retard n'ecrase pas une sauvegarde plus recente (sauf choix explicite).
    if (current && current.savedAt > at && !force) {
      throw new AccountError("Une sauvegarde plus récente existe sur ce compte.", 409);
    }
    const required = accountSeason(account.id);
    const saveSeason = Math.max(1, Math.min(required, Number(season) || 1));
    const currentSeason = Number(current?.season) || 1;
    if (current && currentSeason < required) {
      // Copie de securite de la partie de l'ancienne saison (jamais ecrasee).
      await store.setNx(`save-s${currentSeason}:${account.id}`, JSON.stringify(current));
    }
    if (saveSeason < required && (required > SEASON || (current && currentSeason >= SEASON))) {
      throw new AccountError("Mets le jeu à jour (nouvelle saison).", 409);
    }
    // Partie modifiee depuis la page admin: un appareil qui ne l'a pas encore rechargee ne l'ecrase pas.
    if (current?.adminAt && basedOn != null && (Number(basedOn) || 0) < current.adminAt) {
      throw new AccountError("Ta partie a été modifiée sur ton compte : elle va se recharger.", 409, { restored: true });
    }
    // Partie restauree a la main (current.restored): un appareil qui a encore l'ancienne partie vide
    // ne peut pas l'ecraser, meme en forcant. Il doit recharger la partie du compte.
    if (current?.restored) {
      const incoming = statsInSave(data);
      if (incoming && incoming.prestige <= (Number(current.restored.prestige) || 0) && incoming.opened < (Number(current.restored.opened) || 0)) {
        throw new AccountError("Ta partie a été restaurée sur ton compte : elle va se recharger.", 409, { restored: true });
      }
    }
    // Filet de securite pour tout le monde: une partie qui RECULE (moins de boosters ouverts, meme saison,
    // pas de nouveau prestige) n'ecrase jamais celle du compte. C'est une partie vide ou en retard
    // (reinitialisee par erreur, autre appareil pas a jour): l'appareil recharge celle du compte.
    // Seul le choix explicite "Garder ma partie actuelle" (force) passe.
    const incomingStats = statsInSave(data);
    if (!force && current && incomingStats && Number.isFinite(Number(current.opened)) && (Number(current.season) || 1) === saveSeason) {
      let currentPrestige = Number(current.prestige);
      if (!Number.isFinite(currentPrestige)) currentPrestige = statsInSave(current.data || "")?.prestige ?? 0;
      if (incomingStats.prestige <= currentPrestige && incomingStats.opened < Number(current.opened)) {
        console.warn(`[sauvegarde] ${account.id}: partie en retard refusee (${incomingStats.opened} < ${current.opened} boosters)`);
        throw new AccountError("Ton compte a une partie plus avancée : elle va se recharger.", 409, { restored: true });
      }
    }
    const opened = openedInSave(data);
    const sameSeason = current && (Number(current.season) || 1) === saveSeason;
    if (opened != null && sameSeason && Number.isFinite(current.opened)) {
      const since = Math.max(0, Date.now() - (Number(current.checkedAt) || Number(current.savedAt) || Date.now())) / 1000;
      const allowed = current.opened + BOOSTER_BURST + since * BOOSTER_MAX_PER_SEC;
      if (opened > allowed) {
        console.warn(`[anti-triche] ${account.id}: ${opened - current.opened} boosters en ${Math.round(since)} s, sauvegarde refusee`);
        throw new AccountError("Boosters ouverts trop vite : sauvegarde refusée.", 429);
      }
    }
    await store.set(keys.save(account.id), JSON.stringify({ data, savedAt: at, size: data.length, season: saveSeason, opened: opened ?? undefined, prestige: incomingStats?.prestige ?? undefined, checkedAt: Date.now(), restored: current?.restored || undefined, adminAt: current?.adminAt || undefined }));
    if (profile && typeof profile === "object") {
      await store.set(keys.profile(account.id), JSON.stringify({ ...cleanProfile(profile), name: account.name, season: saveSeason, updatedAt: Date.now() }));
      await store.sadd(keys.players, account.id);
    }
    return { ok: true, savedAt: at };
  }

  async function logout(token) {
    const value = String(token || "");
    if (/^[a-f0-9]{64}$/.test(value)) await store.del(keys.session(tokenHash(value)));
    return { ok: true };
  }

  // Comptes admin et de test: jamais dans le classement public (ids en minuscules: "pau1" avec le chiffre 1).
  const HIDDEN_FROM_BOARD = new Set(["paul", "pau1", "admin", "testserveur"]);
  // Classement public: joueurs tries par taux de collection.
  async function board() {
    const ids = (await store.smembers(keys.players)) || [];
    const raws = ids.length ? await store.mget(ids.map((id) => keys.profile(id))) : [];
    const players = raws.map(parse).filter((item, index) => item && !HIDDEN_FROM_BOARD.has(ids[index]) && (Number(item.season) || 1) >= accountSeason(ids[index])).map(({ showcase, ...rest }) => ({ ...rest, showcaseCount: (showcase || []).length }));
    // Classement: prestige (= au-dessus du niveau 75), puis niveau, puis collection (taux, nombre de cartes), puis valeur.
    players.sort((a, b) => (Number(b.prestige) || 0) - (Number(a.prestige) || 0) || (Number(b.level) || 0) - (Number(a.level) || 0) || b.rate - a.rate || b.owned - a.owned || b.value - a.value);
    return { players: players.slice(0, 200), total: players.length };
  }

  async function profile(rawName) {
    const id = String(rawName || "").trim().toLowerCase();
    if (!NAME_RE.test(id)) throw new AccountError("Joueur introuvable.", 404);
    const value = parse(await store.get(keys.profile(id)));
    if (!value || (Number(value.season) || 1) < accountSeason(id)) throw new AccountError("Joueur introuvable.", 404);
    return value;
  }

  return { register, login, me, load, save, logout, board, profile, authenticate };
}

export { keys as accountKeys, hashPassword, parse as parseJson, statsInSave };

const num = (value, max = 1e15) => Math.max(0, Math.min(max, Number(value) || 0));
const text = (value, max) => String(value || "").replace(/[<>]/g, "").slice(0, max);
function cleanProfile(raw) {
  return {
    level: Math.round(num(raw.level, 1000)),
    prestige: Math.round(num(raw.prestige, 1000)),
    owned: Math.round(num(raw.owned, 1e6)),
    total: Math.round(num(raw.total, 1e6)),
    rate: Math.round(num(raw.rate, 100) * 100) / 100,
    value: Math.round(num(raw.value)),
    achievements: Math.round(num(raw.achievements, 1000)),
    avatar: text(raw.avatar, 40),
    showcase: (Array.isArray(raw.showcase) ? raw.showcase : []).slice(0, 10).map((item) => ({
      id: text(item?.id, 40),
      psa: Math.round(num(item?.psa, 10)),
      mutation: text(item?.mutation, 20),
      value: Math.round(num(item?.value) * 100) / 100
    })).filter((item) => item.id)
  };
}

function parse(raw) {
  if (!raw) return null;
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
