// Comptes joueurs: pseudo + mot de passe (scrypt + sel), jeton de session, sauvegarde cloud.
import crypto from "node:crypto";

export class AccountError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const SESSION_TTL = 60 * 60 * 24 * 120; // 120 jours
const MAX_SAVE_BYTES = 3_500_000;
const NAME_RE = /^[a-zA-Z0-9_\-.]{3,20}$/;

const keys = {
  account: (name) => `acct:${name}`,
  session: (hash) => `sess:${hash}`,
  save: (name) => `save:${name}`,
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
    return { token, name: account.name, savedAt: save?.savedAt || 0, hasSave: Boolean(save) };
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
    return openSession(account);
  }

  async function authenticate(token) {
    const value = String(token || "");
    if (!/^[a-f0-9]{64}$/.test(value)) throw new AccountError("Session expirée, reconnecte-toi.", 401);
    const id = await store.get(keys.session(tokenHash(value)));
    if (!id) throw new AccountError("Session expirée, reconnecte-toi.", 401);
    const account = parse(await store.get(keys.account(id)));
    if (!account) throw new AccountError("Compte introuvable.", 401);
    return account;
  }

  async function me(token) {
    const account = await authenticate(token);
    const save = parse(await store.get(keys.save(account.id)));
    return { name: account.name, savedAt: save?.savedAt || 0, hasSave: Boolean(save) };
  }

  async function load(token) {
    const account = await authenticate(token);
    const save = parse(await store.get(keys.save(account.id)));
    return { name: account.name, save: save || null };
  }

  async function save(token, { data, savedAt, force }) {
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
    await store.set(keys.save(account.id), JSON.stringify({ data, savedAt: at, size: data.length }));
    return { ok: true, savedAt: at };
  }

  async function logout(token) {
    const value = String(token || "");
    if (/^[a-f0-9]{64}$/.test(value)) await store.del(keys.session(tokenHash(value)));
    return { ok: true };
  }

  return { register, login, me, load, save, logout };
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
