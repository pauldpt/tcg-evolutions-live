// Chat global: liste Redis des derniers messages (comptes connectés uniquement pour écrire).
import crypto from "node:crypto";
import { AccountError } from "./accounts.js";

const KEY = "chat:global";
const KEEP = 80;
const MAX_LEN = 200;

function cleanText(value) {
  return String(value || "")
    .replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_LEN);
}

export function createChat(store, accounts) {
  async function list() {
    const raw = await store.lrange(KEY, 0, 49);
    const messages = [];
    for (const item of raw || []) {
      try { messages.push(typeof item === "string" ? JSON.parse(item) : item); } catch {}
    }
    return { messages: messages.reverse(), now: Date.now() };
  }

  async function send(token, input) {
    const account = await accounts.authenticate(token);
    const text = cleanText(input?.text);
    if (!text) throw new AccountError("Message vide.", 400);
    const burst = await store.incrEx(`chat:rate:${account.id}`, 10);
    if (burst > 4) throw new AccountError("Doucement, attends quelques secondes.", 429);
    const minute = await store.incrEx(`chat:rate60:${account.id}`, 60);
    if (minute > 15) throw new AccountError("Trop de messages, pause d'une minute.", 429);
    const last = await store.get(`chat:last:${account.id}`);
    if (last && last === text.toLowerCase()) throw new AccountError("Message déjà envoyé.", 429);
    await store.setEx(`chat:last:${account.id}`, text.toLowerCase(), 30);
    const message = { id: crypto.randomBytes(6).toString("hex"), t: Date.now(), name: account.name, text };
    await store.lpush(KEY, JSON.stringify(message));
    await store.ltrim(KEY, 0, KEEP - 1);
    return { message };
  }

  return { list, send };
}
