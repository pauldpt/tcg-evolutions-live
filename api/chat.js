import { createStore } from "../lib/store.js";
import { createAccounts, AccountError } from "../lib/accounts.js";
import { createChat } from "../lib/chat.js";

const store = createStore();
const chat = createChat(store, createAccounts(store));

function send(res, status, body, cache = "no-store") {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Cache-Control", cache);
  res.status(status).json(body);
}

function bearer(req) {
  const header = String(req.headers.authorization || "");
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
}

export default async function handler(req, res) {
  if (req.method === "OPTIONS") return send(res, 204, {});
  try {
    if (store.kind === "memory" && process.env.VERCEL_ENV === "production") {
      throw new AccountError("Base de données non configurée.", 503);
    }
    const action = String(req.query?.action || "list");
    const input = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    // Lecture: petit cache CDN pour que les sondages de tous les joueurs ne frappent Redis qu'une fois toutes les 2 s.
    if (req.method === "GET" && action === "list") return send(res, 200, await chat.list(), "public, max-age=0, s-maxage=2, stale-while-revalidate=2");
    if (req.method === "POST" && action === "send") return send(res, 200, await chat.send(bearer(req), input));
    throw new AccountError("Action inconnue.", 404);
  } catch (error) {
    const known = error instanceof AccountError;
    if (!known) console.error(error);
    return send(res, known ? error.status : 500, { error: known ? error.message : "Erreur serveur." });
  }
}
