# Server-authoritative game (branch `server-authority`)

Goal: the server holds each player's game state (money, cards, levels...) and runs every
action that uses randomness or changes the economy. Client edits are useless.

## Core idea: the server runs game.js itself (headless "sim")
- `lib/sim.js` loads game.js into a Node `vm` context with a stub DOM (Proxy), a fake
  localStorage holding the player's save, and the card data (app_data/booster-lite.json).
  `globalThis.__TCG_SIM__ = true` puts game.js in sim mode (no SW, no network, no account sync).
- For each action: load player save -> init -> record Math.random rolls + freeze Date.now ->
  call the action function -> flush timers -> flushSave -> store the new save.
- Response: `{ rolls, now, save }`.
- Client: same game.js. `serverAction(name, args)` calls `/api/game`, then REPLAYS the same
  local function with `Math.random` returning the server's rolls and `Date.now` frozen at
  `now` -> identical outcome + normal animations. Then it adopts the server save in memory
  (`applyServerSave`) to kill any drift (income loop, etc.).
- Server store: `game3:<accountId>` = save JSON string (the same format as the local save).
  Lock per player during an action. Account `save` uploads are disabled
  (the server is the truth).
- Import: the first time, the server takes the account's last cloud save (`save:<id>`,
  gz payload -> inner save) as the starting state. Players without an account must create
  one (or get a guest account) to play.

## Actions to route (game.js functions)
Boosters: openBooster(times) [+ reveal settle], sellCard, sellSummaryPack,
sellFilteredDuplicates, applyAutoSellIfNeeded (inside open), runUpgrade, casino
(spinRoulette, openMine/mines, blackjack bj*, crash solo crashStart/Pay/CashOut, slots?,
payCasino/takeBet), incubators (unlockIncubator, upgradeSleeve, collectIncubator,
put/remove card), mutations (buyMutationLab, startMutation, collect), buyEconomyUpgrade,
payLevelGate, doPrestige, achievements claim (applyAchievementReward), daily/login bonus,
free boosters.
Server features (AH, Combat flip, duel, loto): the server action does the local part
in the sim AND calls lib/ah|flip|duel|loto directly. Mail (`ah2:mail:<pid>`) is applied
by a server action that reads the mailbox itself (never client-supplied).
Prefs (wishlist, favorites, showcase, avatar, selected set...): a "prefs" action with an
allowlist of fields.
P2P (Trystero trades/live trade/battles): disabled in this version (not verifiable).

## Release plan
1. Backup of all accounts done 2026-12-09 (Redis `backup-20261209:*` + local file
   ../backups/tcg-comptes-20261209.json).
2. Build everything on this branch, test locally (dev_server), then release at once
   with the user's OK.

## Etat (2026-12-09) — branche server-authority, pas encore en ligne

Fait et teste en local:
- Compte obligatoire; au demarrage le jeu charge l'etat du serveur (`GET /api/game?action=state`).
- Actions par le serveur (liste blanche `SERVER_CALLS` dans game.js): boosters, ventes, upgrade, machine a sous,
  capture, blackjack et crash (infos cachees: le client ne recoit que ce qui est visible, `crashPeek` annonce le crash),
  incubateurs, mutations (tirage serveur via `resolveMutations`), ameliorations, prestige, succes, preferences.
- Ponts (`BRIDGES` dans lib/game.js): hotel des ventes (post/bid/buyout), jackpot, duels, courrier. Le serveur debite
  la vraie partie puis envoie les vraies donnees au module; `/api/ah` et `/api/flip` n'acceptent plus ces ecritures.
- P2P (echanges/combats directs) et sync cloud coupes.
- Le client verifie l'empreinte quand il est au repos; si elle differe -> il recharge l'etat du serveur.
- Import unique depuis `save:<id>`, sauf sauvegarde d'une saison avant une remise a zero.

Reste: mise en ligne (fusion dans main, version, deploiement) avec l'accord du proprietaire.
Joueurs sans compte: ils devront en creer un (leur partie locale n'est pas reprise: on ne peut pas la verifier).
