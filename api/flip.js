import { createStore } from "../lib/store.js";
import { createAuctionHouse, AhError } from "../lib/ah.js";
import { createFlip } from "../lib/flip.js";

const store = createStore();
const ah = createAuctionHouse(store);
const flip = createFlip(store);

const WRITE_ACTIONS = { create: flip.create, join: flip.join, cancel: flip.cancel, jackpot: flip.jackpot };

function send(res, status, body) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Player-Id, X-Player-Key");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Cache-Control", "no-store");
  res.status(status).json(body);
}

export default async function handler(req, res) {
  if (req.method === "OPTIONS") return send(res, 204, {});
  try {
    if (store.kind === "memory" && process.env.VERCEL_ENV === "production") {
      throw new AhError("Base de données non configurée.", 503);
    }
    const action = String(req.query?.action || "state");
    if (req.method === "GET" && action === "state") return send(res, 200, await flip.snapshot());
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
