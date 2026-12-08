// Serveur local: fichiers statiques + /api/ah (base memoire si pas de variables Upstash).
// Usage: node tools/dev_server.mjs [port]
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import handler from "../api/ah.js";
import accountHandler from "../api/account.js";
import footballHandler from "../api/football.js";
import flipHandler from "../api/flip.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.argv[2]) || 4181;
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".webp": "image/webp" };

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === "/api/ah" || url.pathname === "/api/account" || url.pathname === "/api/football" || url.pathname === "/api/flip") {
    let body = "";
    for await (const chunk of req) body += chunk;
    req.query = Object.fromEntries(url.searchParams);
    req.body = body ? JSON.parse(body) : {};
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (data) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(data)); };
    if (url.pathname === "/api/football") return footballHandler(req, res);
    if (url.pathname === "/api/flip") return flipHandler(req, res);
    return (url.pathname === "/api/account" ? accountHandler : handler)(req, res);
  }
  const file = path.join(root, decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname));
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.statusCode = 404;
    return res.end("404");
  }
  res.setHeader("Content-Type", types[path.extname(file)] || "application/octet-stream");
  fs.createReadStream(file).pipe(res);
}).listen(port, "127.0.0.1", () => console.log(`http://localhost:${port}`));
