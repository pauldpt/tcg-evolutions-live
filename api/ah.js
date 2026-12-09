import { createStore } from "../lib/store.js";
import { createAuctionHouse, AhError } from "../lib/ah.js";

const store = createStore();
const ah = createAuctionHouse(store);

const PUBLIC_ACTIONS = new Set(["browse", "history"]);
// Mise en vente, encheres, achats et courrier passent par /api/game (le serveur debite la vraie partie).
// Ici il ne reste que l'annulation (la carte revient par courrier, applique par le serveur).
const WRITE_ACTIONS = { cancel: ah.cancel };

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
    const action = String(req.query?.action || "browse");
    if (req.method === "GET" && PUBLIC_ACTIONS.has(action)) {
      const body = action === "history" ? await ah.history(req.query.cardId, req.query.psa) : await ah.browse();
      return send(res, 200, body, "public, s-maxage=3, stale-while-revalidate=10");
    }
    const pid = await ah.authenticate(req.headers["x-player-id"], req.headers["x-player-key"]);
    if (req.method === "GET" && action === "mine") return send(res, 200, await ah.mine(pid));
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
