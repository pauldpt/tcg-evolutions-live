import { createStore } from "../lib/store.js";
import { createAccounts, AccountError } from "../lib/accounts.js";

const store = createStore();
const accounts = createAccounts(store);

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

export const config = { api: { bodyParser: { sizeLimit: "4mb" } } };

export default async function handler(req, res) {
  if (req.method === "OPTIONS") return send(res, 204, {});
  try {
    if (store.kind === "memory" && process.env.VERCEL_ENV === "production") {
      throw new AccountError("Base de données non configurée.", 503);
    }
    const action = String(req.query?.action || "");
    const ip = String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "").split(",")[0].trim();
    const input = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    if (req.method === "POST" && action === "register") return send(res, 200, await accounts.register(input, ip));
    if (req.method === "POST" && action === "login") return send(res, 200, await accounts.login(input, ip));
    if (req.method === "GET" && action === "me") return send(res, 200, await accounts.me(bearer(req)));
    if (req.method === "GET" && action === "load") return send(res, 200, await accounts.load(bearer(req)));
    if (req.method === "POST" && action === "save") return send(res, 200, await accounts.save(bearer(req), input));
    if (req.method === "GET" && action === "board") return send(res, 200, await accounts.board());
    if (req.method === "GET" && action === "profile") return send(res, 200, await accounts.profile(req.query?.name));
    if (req.method === "POST" && action === "logout") return send(res, 200, await accounts.logout(bearer(req)));
    throw new AccountError("Action inconnue.", 404);
  } catch (error) {
    const known = error instanceof AccountError;
    if (!known) console.error(error);
    return send(res, known ? error.status : 500, { error: known ? error.message : "Erreur serveur.", ...(known ? error.extra || {} : {}) });
  }
}
