import { createStore } from "../lib/store.js";
import { AccountError } from "../lib/accounts.js";
import { createAdmin } from "../lib/admin.js";

const store = createStore();
const admin = createAdmin(store);

function send(res, status, body) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex");
  res.status(status).json(body);
}

export const config = { api: { bodyParser: { sizeLimit: "1mb" } } };

export default async function handler(req, res) {
  try {
    if (req.method !== "POST") throw new AccountError("Méthode refusée.", 405);
    if (store.kind === "memory" && process.env.VERCEL_ENV === "production") throw new AccountError("Base de données non configurée.", 503);
    const header = String(req.headers.authorization || "");
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const input = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    return send(res, 200, await admin.run(token, String(req.query?.action || ""), input));
  } catch (error) {
    const known = error instanceof AccountError;
    if (!known) console.error(error);
    return send(res, known ? error.status : 500, { error: known ? error.message : "Erreur serveur." });
  }
}
