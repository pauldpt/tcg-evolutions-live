// Serveur local: fichiers statiques + /api/ah (base memoire si pas de variables Upstash).
// Usage: node tools/dev_server.mjs [port]
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import handler from "../api/ah.js";
import accountHandler from "../api/account.js";
import flipHandler from "../api/flip.js";
import adminHandler from "../api/admin.js";
import chatHandler from "../api/chat.js";
import { createStore } from "../lib/store.js";
import { createAccounts } from "../lib/accounts.js";

// Compte admin de test, cree au demarrage dans la base memoire locale (jamais sur Upstash / en ligne).
// Une fois connecte avec ce compte sur localhost, la partie est maxee et un panneau "Admin" apparait.
const DEV_ADMIN = { name: "admin", password: "noel-admin-2026" };

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.argv[2]) || 4181;
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".webp": "image/webp" };

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === "/api/ah" || url.pathname === "/api/account" || url.pathname === "/api/flip" || url.pathname === "/api/admin" || url.pathname === "/api/chat") {
    let body = "";
    for await (const chunk of req) body += chunk;
    req.query = Object.fromEntries(url.searchParams);
    req.body = body ? JSON.parse(body) : {};
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (data) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(data)); };
    if (url.pathname === "/api/flip") return flipHandler(req, res);
    if (url.pathname === "/api/admin") return adminHandler(req, res);
    if (url.pathname === "/api/chat") return chatHandler(req, res);
    return (url.pathname === "/api/account" ? accountHandler : handler)(req, res);
  }
  const file = path.join(root, decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname));
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.statusCode = 404;
    return res.end("404");
  }
  res.setHeader("Content-Type", types[path.extname(file)] || "application/octet-stream");
  fs.createReadStream(file).pipe(res);
}).listen(port, "127.0.0.1", async () => {
  console.log(`http://localhost:${port}`);
  const store = createStore();
  if (store.kind === "upstash") return;
  try {
    await createAccounts(store).register(DEV_ADMIN, "dev-seed");
    console.log(`Compte admin local pret: ${DEV_ADMIN.name} (mot de passe dans tools/dev_server.mjs)`);
  } catch (error) {
    console.log(`Compte admin: ${error.message}`);
  }
});
