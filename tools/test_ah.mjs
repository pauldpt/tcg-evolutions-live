// Test rapide de la logique de l'Hotel des ventes (base memoire): node tools/test_ah.mjs
import assert from "node:assert/strict";
import { createMemoryStore } from "../lib/store.js";
import { createAuctionHouse } from "../lib/ah.js";

let clock = 1_000_000;
const ah = createAuctionHouse(createMemoryStore(), () => clock);
const A = "p-aaaaaaaaaaaa", B = "p-bbbbbbbbbbbb", C = "p-cccccccccccc";
for (const pid of [A, B, C]) await ah.authenticate(pid, `${pid}-secret-key-123456`);
await assert.rejects(ah.authenticate(A, "mauvaise-cle-123456789"), /refusée/);

const { listing } = await ah.post(A, { cardId: "sv03.5-006", psa: "psa10", startBid: 10, buyout: 40, hours: 12, name: "Alice", deposit: 1, ref: 20 });
// Prix bornés à 50–200 % de la cote.
await assert.rejects(ah.post(A, { cardId: "sv03.5-009", psa: "psa9", startBid: 500, hours: 12, name: "Alice", ref: 20 }), /Mise à prix entre/);
await assert.rejects(ah.post(A, { cardId: "sv03.5-009", psa: "psa9", startBid: 5, hours: 12, name: "Alice", ref: 20 }), /Mise à prix entre/);
await assert.rejects(ah.post(A, { cardId: "sv03.5-009", psa: "psa9", startBid: 20, buyout: 41, hours: 12, name: "Alice", ref: 20 }), /Achat immédiat max/);
await assert.rejects(ah.post(A, { cardId: "sv03.5-009", psa: "psa9", startBid: 10, hours: 12, name: "Alice" }), /Cote/);
await assert.rejects(ah.post(A, { cardId: "sv03.5-009", psa: "psa9", startBid: 5000, hours: 12, name: "Alice", ref: 5000, deposit: 1 }), /incohérente/);
await assert.rejects(ah.bid(A, { id: listing.id, amount: 20 }), /propre/);
await ah.bid(B, { id: listing.id, amount: 10, name: "Bob" });
await assert.rejects(ah.bid(C, { id: listing.id, amount: 10.2 }), /minimum/);
await ah.bid(C, { id: listing.id, amount: 11, name: "Carl" });
let mine = await ah.mine(B);
assert.equal(mine.mail[0].kind, "outbid");
assert.equal(mine.mail[0].gold, 10);
await assert.rejects(ah.cancel(A, { id: listing.id }), /enchère/);

// Fin des encheres: Carl gagne, Alice touche 11 - 5 % + depot.
clock += 13 * 3600e3;
const view = await ah.browse();
assert.equal(view.listings.length, 0);
assert.equal(view.recent[0].price, 11);
mine = await ah.mine(C);
assert.equal(mine.mail[0].kind, "won");
mine = await ah.mine(A);
assert.equal(mine.mail[0].kind, "sold");
assert.equal(mine.mail[0].gold, 11.45);

// Achat immediat + ack du courrier.
const second = (await ah.post(A, { cardId: "sv03.5-007", psa: "psa6", startBid: 2, buyout: 5, hours: 24, name: "Alice", ref: 4 })).listing;
await assert.rejects(ah.buyout(B, { id: second.id, price: 4 }), /prix/);
await ah.buyout(B, { id: second.id, price: 5, name: "Bob" });
await assert.rejects(ah.buyout(C, { id: second.id, price: 5 }), /plus en vente/);
mine = await ah.mine(B);
const won = mine.mail.find((m) => m.kind === "won");
assert.ok(won);
await ah.ackMail(B, { ids: mine.mail.map((m) => m.id) });
assert.equal((await ah.mine(B)).mail.length, 0);

// Expiration sans enchere -> carte rendue au vendeur.
const third = (await ah.post(A, { cardId: "sv03.5-008", psa: "psa3", startBid: 1, hours: 12, name: "Alice", ref: 2 })).listing;
clock += 13 * 3600e3;
await ah.browse();
assert.ok((await ah.mine(A)).mail.some((m) => m.kind === "expired" && m.cardId === "sv03.5-008"));
assert.ok(third);
console.log("HDV: tous les tests passent");
