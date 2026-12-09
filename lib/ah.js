// Hotel des ventes facon WoW: annonces persistantes (vendeur hors ligne ok), encheres,
// achat immediat, durees 12/24/48 h, depot, taxe 5 %, courrier, historique des prix.
import crypto from "node:crypto";

export const AH_CUT = 0.05;
export const DURATIONS = [12, 24, 48];
export const MAX_LISTINGS_PER_PLAYER = 20;
export const MAX_ACTIVE_LISTINGS = 3000;
export const BID_STEP = 0.05;
export const PRICE_MIN_RATE = 0.5;
export const PRICE_MAX_RATE = 2;
const DEPOSIT_PER_VALUE = 0.7 * 0.015;
const DEPOSIT_FACTOR = { 12: 1, 24: 2, 48: 4 };
export const MAIL_KEEP = 200;
const LOCK_MS = 4000;
const PSA_IDS = new Set(Array.from({ length: 10 }, (_, index) => `psa${index + 1}`));
// Mutations (prestige): voyagent avec la carte (HDV, combat, echanges).
export const MUTATION_IDS = new Set(["gold", "diamond", "bloodrot", "candy", "lava", "galaxy", "yinyang", "radioactive", "cursed", "rainbow", "divine", "cyber", "phantom", "crystal", "eclipse", "hacker"]);
export const cleanMutation = (value) => (MUTATION_IDS.has(value) ? value : "");

const keys = {
  listing: (id) => `ah2:l:${id}`,
  active: "ah2:active",
  expiry: "ah2:exp",
  seller: (pid) => `ah2:seller:${pid}`,
  bids: (pid) => `ah2:bids:${pid}`,
  mail: (pid) => `ah2:mail:${pid}`,
  auth: (pid) => `ah2:auth:${pid}`,
  history: (cardId, psa) => `ah2:hist:${cardId}:${psa}`,
  recent: "ah2:recent",
  lock: (name) => `ah2:lock:${name}`,
  rate: (pid) => `ah2:rate:${pid}:${Math.floor(Date.now() / 60000)}`
};

export class AhError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const round = (value) => Math.round(Number(value) * 100) / 100;
const cleanName = (name) => String(name || "").replace(/[<>&"'`]/g, "").replace(/\s+/g, " ").trim().slice(0, 18) || "Joueur";
const cleanId = (value, prefix) => {
  const id = String(value || "");
  if (!new RegExp(`^${prefix}[a-z0-9-]{6,60}$`, "i").test(id)) throw new AhError("Identifiant invalide.");
  return id;
};
const parse = (raw) => {
  if (!raw) return null;
  try {
    return typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
};

export function minBid(listing) {
  if (!listing.bid) return round(listing.startBid);
  return round(Math.max(listing.bid + 0.01, listing.bid * (1 + BID_STEP)));
}

export function publicListing(listing) {
  return {
    id: listing.id,
    s: listing.sellerName,
    sid: listing.sellerId,
    c: listing.cardId,
    p: listing.psa,
    f: listing.finish,
    m: listing.mutation || "",
    sb: listing.startBid,
    bo: listing.buyout,
    b: listing.bid,
    bn: listing.bidderName || "",
    bid: listing.bidderId || "",
    n: listing.bidCount,
    e: listing.expiresAt,
    t: listing.createdAt,
    k: listing.nonce || ""
  };
}

export function createAuctionHouse(store, now = () => Date.now()) {
  async function withLock(name, fn) {
    const lockKey = keys.lock(name);
    for (let attempt = 0; attempt < 20; attempt += 1) {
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

  async function authenticate(pid, secret) {
    cleanId(pid, "p-");
    const key = String(secret || "");
    if (key.length < 16 || key.length > 128) throw new AhError("Clé joueur invalide.", 401);
    const hash = crypto.createHash("sha256").update(key).digest("hex");
    const stored = await store.get(keys.auth(pid));
    if (!stored) {
      await store.setNxPx(keys.auth(pid), hash, 1000 * 60 * 60 * 24 * 365 * 5);
      const check = await store.get(keys.auth(pid));
      if (check !== hash) throw new AhError("Identité refusée.", 403);
      return pid;
    }
    if (stored !== hash) throw new AhError("Identité refusée.", 403);
    return pid;
  }

  async function rateLimit(pid, max = 90) {
    const count = await store.incrEx(keys.rate(pid), 70);
    if (count > max) throw new AhError("Trop d'actions, attends une minute.", 429);
  }

  async function getListing(id) {
    return parse(await store.get(keys.listing(id)));
  }

  async function saveListing(listing) {
    await store.set(keys.listing(listing.id), JSON.stringify(listing));
  }

  async function removeListing(listing) {
    await store.srem(keys.active, listing.id);
    await store.zrem(keys.expiry, listing.id);
    await store.srem(keys.seller(listing.sellerId), listing.id);
    if (listing.bidderId) await store.srem(keys.bids(listing.bidderId), listing.id);
    await store.del(keys.listing(listing.id));
  }

  async function mail(pid, entry) {
    const message = { id: `m-${crypto.randomUUID()}`, at: now(), ...entry };
    await store.lpush(keys.mail(pid), JSON.stringify(message));
    await store.ltrim(keys.mail(pid), 0, MAIL_KEEP - 1);
    return message;
  }

  async function recordSale(listing, price, buyerName) {
    const sale = JSON.stringify({ price: round(price), at: now() });
    await store.lpush(keys.history(listing.cardId, listing.psa), sale);
    await store.ltrim(keys.history(listing.cardId, listing.psa), 0, 29);
    await store.lpush(keys.recent, JSON.stringify({ c: listing.cardId, p: listing.psa, price: round(price), s: listing.sellerName, b: buyerName, at: now() }));
    await store.ltrim(keys.recent, 0, 49);
  }

  // Vente conclue (achat immediat ou fin d'encheres): objet au gagnant, or au vendeur.
  async function completeSale(listing, buyerId, buyerName, price, how) {
    const net = round(price * (1 - AH_CUT) + (listing.deposit || 0));
    await mail(buyerId, { kind: "won", listing: listing.id, cardId: listing.cardId, psa: listing.psa, finish: listing.finish, mutation: listing.mutation || "", price: round(price), from: listing.sellerName, how });
    await mail(listing.sellerId, { kind: "sold", cardId: listing.cardId, psa: listing.psa, gold: net, price: round(price), cut: round(price * AH_CUT), deposit: listing.deposit || 0, to: cleanName(buyerName), how });
    await recordSale(listing, price, buyerName);
    await removeListing(listing);
  }

  async function settleExpired(limit = 25) {
    const ids = await store.zrangeByScore(keys.expiry, "-inf", now(), limit);
    for (const id of ids) {
      await withLock(`l:${id}`, async () => {
        const listing = await getListing(id);
        if (!listing) {
          await store.zrem(keys.expiry, id);
          await store.srem(keys.active, id);
          return;
        }
        if (listing.expiresAt > now()) return;
        if (listing.bidderId) {
          await completeSale(listing, listing.bidderId, listing.bidderName, listing.bid, "auction");
        } else {
          await mail(listing.sellerId, { kind: "expired", cardId: listing.cardId, psa: listing.psa, finish: listing.finish, mutation: listing.mutation || "" });
          await removeListing(listing);
        }
      });
    }
  }

  async function browse() {
    await settleExpired();
    const ids = await store.smembers(keys.active);
    const raws = await store.mget(ids.map(keys.listing));
    const listings = raws.map(parse).filter((listing) => listing && listing.expiresAt > now()).map(publicListing);
    const recent = (await store.lrange(keys.recent, 0, 29)).map(parse).filter(Boolean);
    return { now: now(), listings, recent };
  }

  async function history(cardId, psa) {
    const card = String(cardId || "").slice(0, 40);
    const grade = PSA_IDS.has(psa) ? psa : "psa6";
    const sales = (await store.lrange(keys.history(card, grade), 0, 29)).map(parse).filter(Boolean);
    return { sales };
  }

  async function post(pid, input) {
    await rateLimit(pid);
    const cardId = String(input.cardId || "");
    if (!/^[\w.-]{2,40}$/.test(cardId)) throw new AhError("Carte invalide.");
    const psa = PSA_IDS.has(input.psa) ? input.psa : null;
    if (!psa) throw new AhError("Grade PSA invalide.");
    const hours = Number(input.hours);
    if (!DURATIONS.includes(hours)) throw new AhError("Durée invalide.");
    const startBid = round(input.startBid);
    const buyout = round(input.buyout || 0);
    if (!(startBid >= 0.01) || startBid > 1e9) throw new AhError("Mise à prix invalide.");
    if (buyout && (buyout < startBid || buyout > 1e9)) throw new AhError("L'achat immédiat doit être ≥ la mise à prix.");
    const ref = round(input.ref);
    if (!(ref >= 0.01) || ref > 1e9) throw new AhError("Cote de la carte invalide.");
    const deposit = Math.max(0, Math.min(1e7, round(input.deposit || 0)));
    if (deposit >= 1 && ref > (deposit / (DEPOSIT_PER_VALUE * DEPOSIT_FACTOR[hours])) * 1.1) throw new AhError("Cote incohérente avec le dépôt.");
    const lo = Math.max(0.01, round(ref * PRICE_MIN_RATE));
    const hi = Math.max(0.01, round(ref * PRICE_MAX_RATE));
    if (startBid < lo || startBid > hi) throw new AhError(`Mise à prix entre ${lo} € et ${hi} € (50–200 % de la cote).`);
    if (buyout && buyout > hi) throw new AhError(`Achat immédiat max ${hi} € (200 % de la cote).`);
    const mine = await store.scard(keys.seller(pid));
    if (mine >= MAX_LISTINGS_PER_PLAYER) throw new AhError(`Maximum ${MAX_LISTINGS_PER_PLAYER} enchères en cours.`);
    if ((await store.scard(keys.active)) >= MAX_ACTIVE_LISTINGS) throw new AhError("Hôtel des ventes plein, réessaie plus tard.", 503);
    const listing = {
      id: `l-${crypto.randomUUID()}`,
      sellerId: pid,
      sellerName: cleanName(input.name),
      cardId,
      psa,
      finish: input.finish === "reverse" ? "reverse" : "normal",
      mutation: cleanMutation(input.mutation),
      startBid,
      buyout,
      bid: 0,
      bidderId: "",
      bidderName: "",
      bidCount: 0,
      ref,
      deposit,
      hours,
      nonce: String(input.nonce || "").slice(0, 64),
      createdAt: now(),
      expiresAt: now() + hours * 3600 * 1000
    };
    await saveListing(listing);
    await store.sadd(keys.active, listing.id);
    await store.zadd(keys.expiry, listing.expiresAt, listing.id);
    await store.sadd(keys.seller(pid), listing.id);
    return { listing: publicListing(listing) };
  }

  async function bid(pid, input) {
    await rateLimit(pid);
    const id = cleanId(input.id, "l-");
    const amount = round(input.amount);
    return withLock(`l:${id}`, async () => {
      const listing = await getListing(id);
      if (!listing || listing.expiresAt <= now()) throw new AhError("Cette enchère est terminée.", 410);
      if (listing.sellerId === pid) throw new AhError("Tu ne peux pas enchérir sur ta propre carte.");
      if (listing.bidderId === pid) throw new AhError("Tu es déjà le meilleur enchérisseur.");
      if (!(amount >= minBid(listing))) throw new AhError(`Enchère minimum: ${minBid(listing).toFixed(2)} €.`, 409);
      if (listing.buyout && amount >= listing.buyout) throw new AhError("Ce montant atteint l'achat immédiat: utilise Acheter.", 409);
      if (listing.bidderId) {
        await mail(listing.bidderId, { kind: "outbid", listing: listing.id, cardId: listing.cardId, psa: listing.psa, gold: listing.bid });
        await store.srem(keys.bids(listing.bidderId), listing.id);
      }
      listing.bid = amount;
      listing.bidderId = pid;
      listing.bidderName = cleanName(input.name);
      listing.bidCount += 1;
      // Comme dans WoW: une enchere dans les 2 dernieres minutes prolonge un peu la vente.
      if (listing.expiresAt - now() < 120000) {
        listing.expiresAt = now() + 120000;
        await store.zadd(keys.expiry, listing.expiresAt, listing.id);
      }
      await saveListing(listing);
      await store.sadd(keys.bids(pid), listing.id);
      return { listing: publicListing(listing), paid: amount };
    });
  }

  async function buyout(pid, input) {
    await rateLimit(pid);
    const id = cleanId(input.id, "l-");
    return withLock(`l:${id}`, async () => {
      const listing = await getListing(id);
      if (!listing || listing.expiresAt <= now()) throw new AhError("Cette carte n'est plus en vente.", 410);
      if (!listing.buyout) throw new AhError("Pas d'achat immédiat sur cette enchère.");
      if (listing.sellerId === pid) throw new AhError("C'est ta propre annonce.");
      if (round(input.price) !== listing.buyout) throw new AhError("Le prix a changé.", 409);
      if (listing.bidderId) await mail(listing.bidderId, { kind: "outbid", listing: listing.id, cardId: listing.cardId, psa: listing.psa, gold: listing.bid });
      await completeSale(listing, pid, input.name, listing.buyout, "buyout");
      return { paid: listing.buyout };
    });
  }

  async function cancel(pid, input) {
    await rateLimit(pid);
    const id = cleanId(input.id, "l-");
    return withLock(`l:${id}`, async () => {
      const listing = await getListing(id);
      if (!listing) throw new AhError("Annonce introuvable.", 404);
      if (listing.sellerId !== pid) throw new AhError("Ce n'est pas ton annonce.", 403);
      if (listing.bidderId) throw new AhError("Impossible d'annuler: il y a déjà une enchère.", 409);
      await mail(pid, { kind: "cancelled", cardId: listing.cardId, psa: listing.psa, finish: listing.finish, mutation: listing.mutation || "" });
      await removeListing(listing);
      return { ok: true };
    });
  }

  async function mine(pid) {
    await settleExpired();
    const sellingIds = await store.smembers(keys.seller(pid));
    const biddingIds = await store.smembers(keys.bids(pid));
    const load = async (ids) => (await store.mget(ids.map(keys.listing))).map(parse).filter(Boolean).map(publicListing);
    const mailbox = (await store.lrange(keys.mail(pid), 0, MAIL_KEEP - 1)).map(parse).filter(Boolean);
    return { now: now(), selling: await load(sellingIds), bidding: await load(biddingIds), mail: mailbox };
  }

  // Le client applique le courrier, le sauvegarde, puis accuse reception (ack) -> aucun doublon, aucune perte.
  async function ackMail(pid, input) {
    const ids = new Set((Array.isArray(input.ids) ? input.ids : []).slice(0, MAIL_KEEP).map(String));
    if (!ids.size) return { removed: 0 };
    return withLock(`m:${pid}`, async () => {
      const all = await store.lrange(keys.mail(pid), 0, MAIL_KEEP - 1);
      const keep = all.filter((raw) => !ids.has(parse(raw)?.id));
      await store.del(keys.mail(pid));
      for (let index = keep.length - 1; index >= 0; index -= 1) await store.lpush(keys.mail(pid), keep[index]);
      return { removed: all.length - keep.length };
    });
  }

  return { authenticate, browse, history, post, bid, buyout, cancel, mine, ackMail, settleExpired };
}
