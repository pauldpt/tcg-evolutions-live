// Page admin TCG Evolutions: parle a /api/admin avec la session du compte (reserve aux admins cote serveur).
(() => {
  const TOKEN_KEY = "tcg-admin-token";
  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
  const money = (value) => `${Number(value || 0).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
  const int = (value) => Number(value || 0).toLocaleString("fr-FR");
  const date = (ms) => (ms ? new Date(ms).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }) : "—");
  const ago = (ms) => {
    if (!ms) return "jamais";
    const s = Math.round((Date.now() - ms) / 1000);
    if (s < 60) return "à l'instant";
    if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
    if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
    return `il y a ${Math.round(s / 86400)} j`;
  };
  const kb = (n) => `${Math.round((n || 0) / 1024)} Ko`;

  let token = sessionStorage.getItem(TOKEN_KEY) || "";
  let overview = null;
  let currentPlayer = null;
  let filter = "";

  function toast(text, error = false) {
    const el = $("toast");
    el.textContent = text;
    el.className = `show${error ? " err" : ""}`;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { el.className = ""; }, error ? 6000 : 3500);
  }

  async function api(action, input = {}) {
    const response = await fetch(`/api/admin?action=${encodeURIComponent(action)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(input),
      cache: "no-store"
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) { logout(); throw new Error("Session expirée, reconnecte-toi."); }
    if (!response.ok) throw new Error(data.error || `Erreur ${response.status}`);
    return data;
  }

  // Lance une action qui modifie quelque chose: bouton bloque pendant l'appel, message, puis actualisation.
  async function act(button, fn, done) {
    if (button) button.disabled = true;
    try {
      const result = await fn();
      if (done) toast(typeof done === "function" ? done(result) : done);
      await reload();
      return result;
    } catch (error) {
      toast(error.message, true);
      return null;
    } finally {
      if (button) button.disabled = false;
    }
  }

  function showLogin(message = "") {
    $("app").classList.add("hidden");
    $("login").classList.remove("hidden");
    $("loginError").textContent = message;
  }

  function logout() {
    token = "";
    sessionStorage.removeItem(TOKEN_KEY);
    showLogin();
  }

  $("login").addEventListener("submit", async (event) => {
    event.preventDefault();
    $("loginError").textContent = "";
    try {
      const response = await fetch("/api/account?action=login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: $("loginName").value, password: $("loginPass").value })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Connexion impossible.");
      token = data.token;
      sessionStorage.setItem(TOKEN_KEY, token);
      $("loginPass").value = "";
      await start();
    } catch (error) {
      $("loginError").textContent = error.message;
    }
  });

  async function start() {
    try {
      overview = await api("overview");
    } catch (error) {
      token = "";
      sessionStorage.removeItem(TOKEN_KEY);
      return showLogin(error.message);
    }
    $("login").classList.add("hidden");
    $("app").classList.remove("hidden");
    showTab("players");
  }

  function showTab(tab) {
    document.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab || (tab === "player" && b.dataset.tab === "players")));
    ["players", "player", "ah", "deleted", "log"].forEach((name) => $(`tab-${name}`).classList.toggle("hidden", name !== tab));
    showTab.current = tab;
    if (tab === "players") renderPlayers();
    if (tab === "player") renderPlayer();
    if (tab === "ah") loadAh();
    if (tab === "deleted") loadDeleted();
    if (tab === "log") renderLog();
  }

  async function reload() {
    overview = await api("overview").catch(() => overview);
    if (showTab.current === "player" && currentPlayer) currentPlayer = await api("account", { id: currentPlayer.id }).catch(() => currentPlayer);
    showTab(showTab.current || "players");
  }

  /* ---------- Joueurs ---------- */
  function renderPlayers() {
    const list = (overview?.accounts || []).filter((p) => !filter || p.name.toLowerCase().includes(filter));
    const total = overview?.accounts?.length || 0;
    $("tab-players").innerHTML = `
      <div class="card">
        <div class="toolbar">
          <input id="search" placeholder="Chercher un joueur" value="${esc(filter)}" />
          <span class="muted">${total} compte(s) · ${money((overview?.accounts || []).reduce((sum, p) => sum + (Number(p.coins) || 0), 0))} en circulation</span>
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>Joueur</th><th class="num">Niveau</th><th class="num">Prestige</th><th class="num">Argent</th><th class="num">Valeur</th><th class="num">Boosters</th><th>Dernière sauvegarde</th><th class="num">Taille</th><th>État</th></tr></thead>
          <tbody>${list.map((p) => `
            <tr class="click" data-player="${esc(p.id)}">
              <td><b>${esc(p.name)}</b></td>
              <td class="num">${int(p.level)}</td>
              <td class="num">${int(p.prestige)}</td>
              <td class="num">${p.coins == null ? "—" : money(p.coins)}</td>
              <td class="num">${money(p.value)}</td>
              <td class="num">${p.opened == null ? "—" : int(p.opened)}</td>
              <td title="${esc(date(p.savedAt))}">${ago(p.savedAt)}</td>
              <td class="num">${kb(p.size)}</td>
              <td>${p.banned ? '<span class="tag bad">Suspendu</span>' : ""}${p.listed ? "" : '<span class="tag warn">Hors classement</span>'}${p.season > 2 ? `<span class="tag info">Saison ${p.season}</span>` : ""}${p.adminAt ? '<span class="tag good">Modifié admin</span>' : p.restored ? '<span class="tag good">Restauré</span>' : ""}</td>
            </tr>`).join("") || '<tr><td colspan="9" class="muted">Aucun joueur.</td></tr>'}</tbody>
        </table></div>
      </div>`;
    const search = $("search");
    search.addEventListener("input", () => {
      filter = search.value.trim().toLowerCase();
      const pos = search.selectionStart;
      renderPlayers();
      $("search").focus();
      $("search").setSelectionRange(pos, pos);
    });
  }

  $("tab-players").addEventListener("click", async (event) => {
    const row = event.target.closest("[data-player]");
    if (!row) return;
    try {
      currentPlayer = await api("account", { id: row.dataset.player });
      showTab("player");
      window.scrollTo({ top: 0 });
    } catch (error) {
      toast(error.message, true);
    }
  });

  /* ---------- Fiche d'un joueur ---------- */
  function renderPlayer() {
    const p = currentPlayer;
    if (!p) return showTab("players");
    const c = p.current;
    $("tab-player").innerHTML = `
      <button class="back" type="button" data-do="back">‹ Tous les joueurs</button>
      <div class="card">
        <h2>${esc(p.name)} ${p.banned ? '<span class="tag bad">Suspendu</span>' : ""}${p.listed ? "" : '<span class="tag warn">Hors classement</span>'}${p.season > 2 ? `<span class="tag info">Saison ${p.season} imposée</span>` : ""}</h2>
        <div class="grid">
          <div class="stat"><small>Niveau</small><b>${c ? int(c.level) : "—"}</b></div>
          <div class="stat"><small>Argent</small><b>${c ? money(c.coins) : "—"}</b></div>
          <div class="stat"><small>Cartes</small><b>${c ? int(c.cards) : "—"}</b></div>
          <div class="stat"><small>Valeur</small><b>${c ? money(c.value) : "—"}</b></div>
          <div class="stat"><small>Boosters ouverts</small><b>${c ? int(c.opened) : "—"}</b></div>
          <div class="stat"><small>Prestige</small><b>${c ? int(c.prestige) : "—"}</b></div>
          <div class="stat"><small>Sauvegardé</small><b style="font-size:14px">${c ? esc(date(c.savedAt)) : "—"}</b></div>
          <div class="stat"><small>Créé le</small><b style="font-size:14px">${esc(date(p.createdAt))}</b></div>
          <div class="stat"><small>Sessions ouvertes</small><b>${int(p.sessions)}</b></div>
        </div>
      </div>

      ${c ? `<div class="card">
        <h2>Modifier la partie</h2>
        <p class="muted" style="margin-top:-6px">L'ancienne partie est copiée avant chaque modification. Le jeu du joueur se recharge tout seul avec la nouvelle.</p>
        <form class="form" id="editForm">
          <label>Argent (€)<input name="coins" type="number" step="0.01" min="0" value="${esc(c.fields.coins)}" /></label>
          <label>Ajouter / retirer (€)<input name="addCoins" type="number" step="0.01" placeholder="ex: 500 ou -200" /></label>
          <label>Niveau<input name="level" type="number" min="1" value="${esc(c.fields.level)}" /></label>
          <label>XP<input name="xp" type="number" min="0" value="${esc(c.fields.xp)}" /></label>
          <label>Prestige<input name="prestige" type="number" min="0" value="${esc(c.fields.prestige)}" /></label>
          <label>Boosters ouverts<input name="opened" type="number" min="0" value="${esc(c.fields.opened)}" /></label>
          <button class="primary" type="submit">Enregistrer</button>
        </form>
      </div>` : '<div class="card muted">Ce compte n\'a pas encore de partie sur le serveur.</div>'}

      <div class="card">
        <h2>Toutes les sauvegardes</h2>
        <p class="muted" style="margin-top:-6px">Partie actuelle, anciennes saisons, copies de sécurité et copies faites avant chaque action admin. "Restaurer" remet cette partie sur le compte (l'actuelle est copiée d'abord).</p>
        <div class="table-wrap"><table>
          <thead><tr><th>Copie</th><th>Date</th><th class="num">Niveau</th><th class="num">Argent</th><th class="num">Cartes</th><th class="num">Valeur</th><th class="num">Boosters</th><th class="num">Prestige</th><th class="num">Saison</th><th></th></tr></thead>
          <tbody>${p.snapshots.map((s) => s.error ? `<tr><td>${esc(s.key)}</td><td colspan="9" class="muted">illisible: ${esc(s.error)}</td></tr>` : `
            <tr class="${s.key === `save:${p.id}` ? "current" : ""}">
              <td>${s.key === `save:${p.id}` ? "<b>Partie actuelle</b>" : esc(s.key)}</td>
              <td>${esc(date(s.savedAt))}</td>
              <td class="num">${int(s.level)}</td>
              <td class="num">${money(s.coins)}</td>
              <td class="num">${int(s.cards)}</td>
              <td class="num">${money(s.value)}</td>
              <td class="num">${int(s.opened)}</td>
              <td class="num">${int(s.prestige)}</td>
              <td class="num">${int(s.season)}</td>
              <td>${s.key === `save:${p.id}` ? "" : `<button class="small" type="button" data-restore="${esc(s.key)}">Restaurer</button>`}</td>
            </tr>`).join("")}</tbody>
        </table></div>
      </div>

      <div class="card">
        <h2>Compte</h2>
        <div class="actions">
          <button type="button" data-do="password">Nouveau mot de passe</button>
          <button type="button" data-do="logoutAll">Déconnecter partout</button>
          <button type="button" data-do="listed">${p.listed ? "Retirer du classement" : "Remettre dans le classement"}</button>
          <button type="button" class="${p.banned ? "" : "danger"}" data-do="ban">${p.banned ? "Réactiver le compte" : "Suspendre le compte"}</button>
          <button type="button" class="danger" data-do="delete">Supprimer le compte</button>
        </div>
      </div>`;
    const form = $("editForm");
    form?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const fields = Object.fromEntries(new FormData(form).entries());
      const before = c.fields;
      for (const key of Object.keys(before)) if (String(fields[key]) === String(before[key])) delete fields[key];
      if (!fields.addCoins) delete fields.addCoins;
      if (!Object.keys(fields).length) return toast("Rien à changer.");
      const summary = Object.entries(fields).map(([k, v]) => `${k} = ${v}`).join(", ");
      if (!confirm(`Modifier la partie de ${p.name} ?\n${summary}`)) return;
      await act(form.querySelector("button"), () => api("edit", { id: p.id, fields }), "Partie modifiée.");
    });
  }

  $("tab-player").addEventListener("click", async (event) => {
    const p = currentPlayer;
    const restore = event.target.closest("[data-restore]");
    if (restore) {
      const snap = p.snapshots.find((s) => s.key === restore.dataset.restore);
      if (!confirm(`Remettre cette partie sur le compte de ${p.name} ?\n${restore.dataset.restore}\nNiveau ${snap?.level}, ${money(snap?.coins)}, ${int(snap?.cards)} cartes.\n\nLa partie actuelle est copiée avant.`)) return;
      return act(restore, () => api("restore", { id: p.id, key: restore.dataset.restore }), "Partie restaurée. Le joueur la récupère à son prochain chargement.");
    }
    const what = event.target.closest("[data-do]")?.dataset.do;
    const button = event.target.closest("button");
    if (what === "back") return showTab("players");
    if (what === "password") {
      const password = prompt(`Nouveau mot de passe pour ${p.name} (6 caractères minimum) :`);
      if (!password) return;
      return act(button, () => api("setPassword", { id: p.id, password }), (r) => `Mot de passe changé, ${r.closed} session(s) fermée(s).`);
    }
    if (what === "logoutAll") {
      if (!confirm(`Déconnecter ${p.name} sur tous ses appareils ?`)) return;
      return act(button, () => api("logoutAll", { id: p.id }), (r) => `${r.closed} session(s) fermée(s).`);
    }
    if (what === "listed") return act(button, () => api("setListed", { id: p.id, listed: !p.listed }), p.listed ? "Retiré du classement." : "Remis dans le classement.");
    if (what === "ban") {
      if (!p.banned && !confirm(`Suspendre ${p.name} ? Il ne pourra plus se connecter ni sauvegarder.`)) return;
      return act(button, () => api("setBanned", { id: p.id, banned: !p.banned }), p.banned ? "Compte réactivé." : "Compte suspendu.");
    }
    if (what === "delete") {
      const confirmName = prompt(`Supprimer ${p.name} ? Le compte est mis de côté (récupérable dans "Comptes supprimés").\nTape le pseudo pour confirmer :`);
      if (!confirmName) return;
      const result = await act(button, () => api("remove", { id: p.id, confirm: confirmName }), "Compte supprimé (récupérable).");
      if (result) { currentPlayer = null; showTab("players"); }
    }
  });

  /* ---------- Hotel des ventes ---------- */
  async function loadAh() {
    $("tab-ah").innerHTML = '<div class="card muted">Chargement…</div>';
    try {
      const { listings, now } = await api("ahList");
      $("tab-ah").innerHTML = `
        <div class="card">
          <h2>Annonces en cours (${listings.length})</h2>
          <p class="muted" style="margin-top:-6px">"Retirer" renvoie la carte au vendeur et l'enchère éventuelle à l'enchérisseur, par courrier.</p>
          <div class="table-wrap"><table>
            <thead><tr><th>Carte</th><th>PSA</th><th>Vendeur</th><th class="num">Achat immédiat</th><th class="num">Enchère</th><th>Enchérisseur</th><th>Fin</th><th></th></tr></thead>
            <tbody>${listings.map((l) => `
              <tr>
                <td>${esc(l.cardId)}${l.mutation ? ` <span class="tag info">${esc(l.mutation)}</span>` : ""}</td>
                <td>${esc(String(l.psa || "").toUpperCase())}</td>
                <td>${esc(l.sellerName)}</td>
                <td class="num">${l.buyout ? money(l.buyout) : "—"}</td>
                <td class="num">${l.bid ? money(l.bid) : l.startBid ? `<span class="muted">${money(l.startBid)}</span>` : "—"}</td>
                <td>${esc(l.bidderName || "—")}</td>
                <td>${l.expiresAt > now ? `dans ${Math.max(1, Math.round((l.expiresAt - now) / 3600000))} h` : "terminée"}</td>
                <td><button class="small danger" type="button" data-ah-remove="${esc(l.id)}">Retirer</button></td>
              </tr>`).join("") || '<tr><td colspan="8" class="muted">Aucune annonce.</td></tr>'}</tbody>
          </table></div>
        </div>`;
    } catch (error) {
      $("tab-ah").innerHTML = `<div class="card">${esc(error.message)}</div>`;
    }
  }

  $("tab-ah").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-ah-remove]");
    if (!button || !confirm("Retirer cette annonce ?")) return;
    await act(button, () => api("ahRemove", { id: button.dataset.ahRemove }), "Annonce retirée.");
  });

  /* ---------- Comptes supprimes ---------- */
  async function loadDeleted() {
    try {
      const { items } = await api("deleted");
      $("tab-deleted").innerHTML = `
        <div class="card">
          <h2>Comptes supprimés</h2>
          <div class="table-wrap"><table>
            <thead><tr><th>Compte</th><th>Copie</th><th></th></tr></thead>
            <tbody>${items.map((item) => `<tr><td><b>${esc(item.id)}</b></td><td class="muted">${esc(item.prefix)}</td><td><button class="small" type="button" data-undelete="${esc(item.prefix)}">Récupérer</button></td></tr>`).join("") || '<tr><td colspan="3" class="muted">Aucun.</td></tr>'}</tbody>
          </table></div>
        </div>`;
    } catch (error) {
      $("tab-deleted").innerHTML = `<div class="card">${esc(error.message)}</div>`;
    }
  }

  $("tab-deleted").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-undelete]");
    if (!button || !confirm("Récupérer ce compte ?")) return;
    await act(button, () => api("undelete", { prefix: button.dataset.undelete }), "Compte récupéré.");
  });

  /* ---------- Journal ---------- */
  function renderLog() {
    const items = overview?.log || [];
    $("tab-log").innerHTML = `
      <div class="card">
        <h2>Journal des actions admin</h2>
        <ul class="log">${items.map((item) => `<li><span class="muted">${esc(date(item.at))}</span> — ${esc(item.text)}</li>`).join("") || '<li class="muted">Rien pour l\'instant.</li>'}</ul>
      </div>`;
  }

  /* ---------- En-tete ---------- */
  document.querySelectorAll("[data-tab]").forEach((button) => button.addEventListener("click", () => showTab(button.dataset.tab)));
  $("refresh").addEventListener("click", () => act($("refresh"), async () => {}, "Actualisé."));
  $("logout").addEventListener("click", logout);
  $("backupAll").addEventListener("click", async () => {
    if (!confirm("Faire une copie de toutes les parties maintenant (sur le serveur + fichier téléchargé) ?")) return;
    const result = await act($("backupAll"), () => api("backupAll"), (r) => `Copie ${r.name} faite (${r.count} parties).`);
    if (!result) return;
    const blob = new Blob([JSON.stringify(result.dump)], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `tcg-sauvegarde-${result.name}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
  });

  if (token) start();
  else showLogin();
})();
