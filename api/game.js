// Partie tenue par le serveur (voir lib/game.js et docs/server-authority.md).
import { createStore } from "../lib/store.js";
import { createAccounts, AccountError } from "../lib/accounts.js";
import { createGame, GameError } from "../lib/game.js";

const store = createStore();
const accounts = createAccounts(store);
const game = createGame(store, accounts);

function send(res, status, body) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Cache-Control", "no-store");
  res.status(status).json(body);
}

function bearer(req) {
  const header = String(req.headers.authorization || "");
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
}

export const config = { api: { bodyParser: { sizeLimit: "64kb" } } };

export default async function handler(req, res) {
  if (req.method === "OPTIONS") return send(res, 204, {});
  try {
    if (store.kind === "memory" && process.env.VERCEL_ENV === "production") throw new GameError("Base de données non configurée.", 503);
    const action = String(req.query?.action || "");
    if (req.method === "GET" && action === "warm") return send(res, 200, await game.warm());
    if (req.method === "GET" && action === "state") return send(res, 200, await game.getState(bearer(req)));
    if (req.method === "GET" && action === "crashPeek") return send(res, 200, await game.crashPeek(bearer(req)));
    if (req.method === "POST") {
      const input = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
      if (game.bridges.includes(action)) return send(res, 200, await game.bridge(bearer(req), action, input));
      return send(res, 200, await game.act(bearer(req), action, input));
    }
    throw new GameError("Action inconnue.", 404);
  } catch (error) {
    const known = error instanceof GameError || error instanceof AccountError;
    if (!known) console.error(error);
    return send(res, known ? error.status : 500, { error: known ? error.message : "Erreur serveur." });
  }
}
