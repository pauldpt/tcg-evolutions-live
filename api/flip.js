import { createStore } from "../lib/store.js";
import { createAuctionHouse, AhError } from "../lib/ah.js";
import { createFlip } from "../lib/flip.js";
import { createDuel } from "../lib/duel.js";
import { createCrash } from "../lib/crash.js";
import { createLoto } from "../lib/loto.js";

const store = createStore();
const ah = createAuctionHouse(store);
const flip = createFlip(store);
const duel = createDuel(store);
const crash = createCrash(store);
const loto = createLoto(store);

// Le coinflip est remplace par le duel de boosters: on garde seulement "cancel" pour rendre les cartes des anciennes parties.
const WRITE_ACTIONS = {
  cancel: flip.cancel,
  jackpot: flip.jackpot,
  duel_create: duel.create,
  duel_join: duel.join,
  duel_cancel: duel.cancel,
  crash_bet: crash.bet,
  crash_cashout: crash.cashout,
  loto_join: loto.join
};

async function combatState() {
  const [base, duels] = await Promise.all([flip.snapshot(), duel.snapshot()]);
  return { ...base, duels };
}

function send(res, status, body, cache = "no-store") {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Player-Id, X-Player-Key");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Cache-Control", cache);
  res.status(status).json(body);
}

export default async function handler(req, res) {
  if (req.method === "OPTIONS") return send(res, 204, {});
  try {
    if (store.kind === "memory" && process.env.VERCEL_ENV === "production") {
      throw new AhError("Base de données non configurée.", 503);
    }
    const action = String(req.query?.action || "state");
    // Etat identique pour tous: cache CDN 2 s -> Redis n'est interroge qu'une fois toutes les ~2 s, quel que soit le nombre de joueurs.
    if (req.method === "GET" && action === "state") return send(res, 200, await combatState(), "public, s-maxage=2, stale-while-revalidate=4");
    // Crash: cache 1 s seulement (la courbe est calculee cote client a partir de startAt).
    if (req.method === "GET" && action === "crash") return send(res, 200, await crash.snapshot(), "public, s-maxage=1, stale-while-revalidate=2");
    // Loto: meme cache court que le combat.
    if (req.method === "GET" && action === "loto") return send(res, 200, await loto.snapshot(), "public, s-maxage=2, stale-while-revalidate=4");
    const pid = await ah.authenticate(req.headers["x-player-id"], req.headers["x-player-key"]);
    if (req.method === "POST" && WRITE_ACTIONS[action]) {
      const input = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
      return send(res, 200, await WRITE_ACTIONS[action](pid, input));
    }
    throw new AhError("Action inconnue.", 404);
  } catch (error) {
    const status = error instanceof AhError ? error.status : 500;
    if (status >= 500 && !(error instanceof AhError)) console.error(error);
    return send(res, status, { error: error instanceof AhError ? error.message : "Erreur serveur." });
  }
}
