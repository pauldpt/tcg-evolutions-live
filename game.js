// Code du jeu enferme dans une fonction: rien n'est accessible depuis la console du navigateur
// (state, cooldown, ouverture des boosters...). Sur localhost seulement, un acces de debug pour les tests.
(() => {
// Anti-triche: le hasard et l'horloge du jeu sont copies des le chargement. Remplacer Math.random ou
// Date.now depuis la console / une extension (pour forcer les drops ou sauter les cooldowns) n'a plus d'effet.
const Math = Object.create(globalThis.Math);
Math.random = globalThis.Math.random.bind(globalThis.Math);
const nativeNow = globalThis.Date.now.bind(globalThis.Date);
const Date = class extends globalThis.Date {
  static now() {
    return nativeNow();
  }
};
// Anti-macro: bloque les clics simules par script et repere les agents IA (extensions qui pilotent le
// navigateur). Un agent clique en "teleportant" la souris (aucun trajet avant le clic) et met plusieurs
// secondes entre deux actions. Au-dela d'un seuil de suspicion, le jeu se fige jusqu'a un test de reflexe
// (cliquer quand le rond passe au vert) impossible a reussir avec plusieurs secondes de latence.
const antiMacro = (() => {
  const LOCK_KEY = "tcg-evolutions-am-lock";
  const THRESHOLD = 8;
  const DECAY_PER_SEC = 1 / 20;
  const BLOCKED = ["click", "dblclick", "auxclick", "pointerdown", "pointerup", "mousedown", "mouseup", "touchstart", "touchend", "keydown", "keyup", "keypress", "input", "change", "submit", "beforeinput", "wheel"];
  let score = 0;
  let scoreAt = performance.now();
  let locked = false;
  let overlay = null;
  const moves = [];
  let lastPos = null;
  let lastDownAt = 0;

  function decayed() {
    const now = performance.now();
    score = Math.max(0, score - (now - scoreAt) / 1000 * DECAY_PER_SEC);
    scoreAt = now;
    return score;
  }
  function flag(points) {
    if (decayed() + points >= THRESHOLD) lock();
    else score += points;
  }
  function inOverlay(target) {
    return overlay && target instanceof Node && overlay.contains(target);
  }

  function onMove(event) {
    if (!event.isTrusted || event.pointerType === "touch") return;
    const now = performance.now();
    const tail = moves[moves.length - 1];
    if (tail && tail.x === event.clientX && tail.y === event.clientY) return; // meme point: on garde le vrai trajet
    moves.push({ t: now, x: event.clientX, y: event.clientY });
    if (moves.length > 40) moves.shift();
    lastPos = { x: event.clientX, y: event.clientY };
  }

  // Clic d'un vrai pointeur souris: un humain bouge la souris avant de cliquer ailleurs. Un agent envoie
  // un seul deplacement directement sur la cible (ou aucun) puis appuie/relache en quelques ms.
  function inspectClick(event) {
    if (event.pointerType === "touch" || event.pointerType === "pen") return;
    if (event.detail === 0) return; // clavier (Entree / Espace sur un bouton)
    const last = moves[moves.length - 1];
    const prev = moves[moves.length - 2];
    let teleport;
    if (!last) teleport = true; // aucun mouvement de souris enregistre
    else if (Math.hypot(event.clientX - last.x, event.clientY - last.y) > 40) teleport = true; // clic loin du dernier point
    else teleport = !prev || Math.hypot(last.x - prev.x, last.y - prev.y) > 40; // arrivee sur la cible en un seul saut
    if (!teleport) return;
    const now = performance.now();
    const quickPress = now - lastDownAt < 25;
    flag(quickPress ? 3 : 2);
  }

  function guard(event) {
    if (inOverlay(event.target)) {
      if (!event.isTrusted) {
        event.stopImmediatePropagation();
        event.preventDefault();
      }
      return;
    }
    if (!event.isTrusted) {
      // Le jeu ne simule jamais de clic: tout evenement synthetique vient d'un script ou d'une extension.
      event.stopImmediatePropagation();
      event.preventDefault();
      if (event.type === "click" || event.type === "input" || event.type === "change") flag(4);
      return;
    }
    if (locked) {
      if (event.type === "wheel" || event.type === "touchstart" || event.type === "touchend") return; // on peut encore defiler
      event.stopImmediatePropagation();
      event.preventDefault();
      return;
    }
    if (event.type === "pointerdown") lastDownAt = performance.now();
    if (event.type === "click") inspectClick(event);
  }

  function lock() {
    locked = true;
    score = 0;
    try { localStorage.setItem(LOCK_KEY, "1"); } catch {}
    showChallenge();
  }
  function unlock() {
    locked = false;
    score = 0;
    scoreAt = performance.now();
    try { localStorage.removeItem(LOCK_KEY); } catch {}
    overlay?.remove();
    overlay = null;
  }

  function showChallenge() {
    if (overlay) return;
    injectStyle();
    overlay = document.createElement("div");
    overlay.className = "am-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.innerHTML = `
      <div class="am-card">
        <h3>Vérification anti-macro</h3>
        <p class="am-text">Activité automatique détectée. Clique sur le rond <b>dès qu'il devient vert</b> (pas avant).</p>
        <div class="am-zone"></div>
        <p class="am-status">Réussites : 0 / 2</p>
      </div>`;
    document.body.appendChild(overlay);
    const zone = overlay.querySelector(".am-zone");
    const status = overlay.querySelector(".am-status");
    let wins = 0;
    let fails = 0;
    let greenAt = 0;
    let timer = 0;
    let busy = false;
    let spot = { x: 0, y: 0 };

    // Le rond vert est un NOUVEL element, a un NOUVEL endroit: impossible de preparer le clic a l'avance.
    const placeDot = (green) => {
      zone.replaceChildren();
      const dot = document.createElement("button");
      dot.type = "button";
      dot.className = green ? "am-dot is-green" : "am-dot";
      dot.setAttribute("aria-label", "Rond");
      spot = { x: Math.random(), y: Math.random() };
      dot.style.left = `calc((100% - 64px) * ${spot.x})`;
      dot.style.top = `calc((100% - 64px) * ${spot.y})`;
      zone.appendChild(dot);
    };
    // Si un script a retreci / deplace la zone ou le rond (pour rendre la position previsible), l'essai ne compte pas.
    const geometryOk = (dot) => {
      const z = zone.getBoundingClientRect();
      const d = dot.getBoundingClientRect();
      if (z.width < 200 || z.height < 180 || d.width < 56 || d.width > 72 || d.height < 56 || d.height > 72) return false;
      if (z.left < 0 || z.top < 0 || z.right > innerWidth + 1 || z.bottom > innerHeight + 1) return false;
      const ex = z.left + (z.width - 64) * spot.x;
      const ey = z.top + (z.height - 64) * spot.y;
      return Math.abs(d.left - ex) < 4 && Math.abs(d.top - ey) < 4;
    };
    const round = () => {
      greenAt = 0;
      placeDot(false);
      clearTimeout(timer);
      timer = setTimeout(() => {
        placeDot(true);
        greenAt = performance.now();
        timer = setTimeout(() => miss("Trop lent."), 1000);
      }, 1200 + Math.random() * 2600);
    };
    const miss = (why) => {
      clearTimeout(timer);
      fails += 1;
      wins = 0;
      if (fails >= 3) {
        fails = 0;
        busy = true;
        greenAt = 0;
        zone.replaceChildren();
        let left = 20;
        status.textContent = `${why} Trop d'échecs : réessaie dans ${left} s.`;
        const tick = setInterval(() => {
          left -= 1;
          if (!overlay) return clearInterval(tick);
          status.textContent = `Réessaie dans ${left} s.`;
          if (left <= 0) {
            clearInterval(tick);
            busy = false;
            status.textContent = "Réussites : 0 / 2";
            round();
          }
        }, 1000);
        return;
      }
      status.textContent = `${why} Réussites : 0 / 2`;
      round();
    };
    zone.addEventListener("click", (event) => {
      if (busy || !event.isTrusted || !event.target.closest?.(".am-dot")) return;
      if (!greenAt) return miss("Trop tôt !");
      if (!geometryOk(event.target.closest(".am-dot"))) return miss("Essai invalide.");
      const reaction = performance.now() - greenAt;
      clearTimeout(timer);
      if (reaction < 90) return miss("Trop tôt !");
      wins += 1;
      if (wins >= 2) {
        status.textContent = "Vérifié, bon jeu !";
        busy = true;
        zone.replaceChildren();
        setTimeout(unlock, 500);
        return;
      }
      status.textContent = `Bien ! Réussites : ${wins} / 2`;
      round();
    });
    requestAnimationFrame(round);
  }

  function injectStyle() {
    if (document.getElementById("am-style")) return;
    const style = document.createElement("style");
    style.id = "am-style";
    style.textContent = `
      .am-overlay{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;padding:16px;background:rgba(6,8,20,.82);backdrop-filter:blur(6px)}
      .am-card{width:min(420px,100%);padding:20px;border-radius:18px;background:#141a33;color:#f4f6ff;border:1px solid rgba(255,255,255,.14);box-shadow:0 20px 60px rgba(0,0,0,.5);text-align:center;font:inherit}
      .am-card h3{margin:0 0 8px;font-size:1.2rem}
      .am-text{margin:0 0 12px;opacity:.9;line-height:1.4}
      .am-zone{position:relative;height:220px;border-radius:14px;background:rgba(255,255,255,.05);border:1px dashed rgba(255,255,255,.18);overflow:hidden}
      .am-dot{position:absolute;width:64px;height:64px;border-radius:50%;border:0;padding:0;cursor:pointer;background:#e0344a;box-shadow:0 0 0 4px rgba(224,52,74,.25)}
      .am-dot.is-green{background:#22c55e;box-shadow:0 0 0 6px rgba(34,197,94,.35)}
      .am-dot:disabled{opacity:.4;cursor:default}
      .am-status{margin:12px 0 0;font-weight:700}
    `;
    document.head.appendChild(style);
  }

  // Sur telephone / tablette (ecran tactile sans souris, ou appli installee), l'anti-macro est coupe:
  // les evenements tactiles le declenchaient a tort.
  const touchDevice = (() => {
    try {
      const coarse = matchMedia("(hover: none) and (pointer: coarse)").matches;
      const mobileUa = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "") || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent || ""));
      return (coarse && navigator.maxTouchPoints > 0) || mobileUa;
    } catch { return false; }
  })();
  if (touchDevice) {
    try { localStorage.removeItem(LOCK_KEY); } catch {}
    return { debug: () => ({ score: 0, locked: false, disabled: "mobile" }) };
  }

  for (const type of BLOCKED) window.addEventListener(type, guard, { capture: true, passive: false });
  window.addEventListener("pointermove", onMove, { capture: true, passive: true });

  // Recharger la page ne fait pas sauter la verification.
  let pending = false;
  try { pending = localStorage.getItem(LOCK_KEY) === "1"; } catch {}
  if (pending) {
    locked = true;
    if (document.body) showChallenge();
    else document.addEventListener("DOMContentLoaded", showChallenge, { once: true });
  }
  // Si le panneau est retire a la main (console / extension), il revient tout de suite.
  setInterval(() => {
    if (locked && (!overlay || !overlay.isConnected)) {
      overlay = null;
      showChallenge();
    }
  }, 500);

  return { debug: () => ({ score: decayed(), locked }) };
})();
const DATA_URL = "app_data/booster-lite.json?v=20261209f";
const SAVE_KEY = "tcg-evolutions-save";
const LEGACY_SAVE_KEY = "unite-booster-arena-save";
const CLOUD_CONFIG_KEY = "tcg-evolutions-cloud-config";
const LEGACY_CLOUD_CONFIG_KEY = "unite-booster-cloud-config";
const CLOUD_BOOTSTRAP = window.TCG_EVOLUTIONS_CLOUD || {};
const P2P_IMPORT_URL = "https://esm.run/@trystero-p2p/torrent@0.27.0";
const P2P_APP_ID = "tcg-evolutions-live-trade-2026";
const P2P_ROOM_ID = "public-trade-lobby-v1";
const SAVE_VERSION = 5;
// Saison 2 (v61): remise a zero de tous les joueurs. Une sauvegarde d'une saison precedente est mise de cote puis ignoree.
const SAVE_SEASON = 2;
// Remise a zero d'un compte precis (decidee par le serveur): saison minimale imposee a ce compte.
const FORCED_SEASON_KEY = "tcg-evolutions-forced-season";
// La saison imposee est rangee PAR COMPTE: avant, elle valait pour tout le navigateur et effacait
// la partie des autres comptes connectes sur le meme appareil.
function forcedSeasonKey() {
  try {
    const account = JSON.parse(window.localStorage.getItem("tcg-evolutions-account") || "null");
    const name = String(account?.name || "").trim().toLowerCase();
    return name ? `${FORCED_SEASON_KEY}:${name}` : "";
  } catch {
    return "";
  }
}
function requiredSeason() {
  let forced = 0;
  try {
    window.localStorage.removeItem(FORCED_SEASON_KEY); // ancienne cle commune a tout le navigateur
    const key = forcedSeasonKey();
    forced = key ? Number(window.localStorage.getItem(key)) || 0 : 0;
  } catch { forced = 0; }
  return Math.max(SAVE_SEASON, forced);
}
// Anti-spam: petite attente obligatoire apres chaque ouverture (x1 comme x10).
const BOOSTER_COOLDOWN_MS = 800;
const STARTING_CREDITS = 250;
// Economie: un booster coute un peu moins que sa valeur marche moyenne,
// mais la revente instantanee au shop ne rend que QUICK_SELL_RATE de la valeur.
// => ouvrir + tout revendre = perte (~20%), garder/collectionner/sleeves/marche = gain.
const BOOSTER_PRICE_EV_RATIO = 1; // v113: prix = 100 % de la valeur moyenne du booster (avant 0,85)
const QUICK_SELL_RATE = 0.7;
const TEN_BOOSTER_DISCOUNT = 0.95;
const FULL_COLLECTION_BOOSTER_DISCOUNT = 0.8;
const SELL_DUPLICATE_BONUS = QUICK_SELL_RATE;
const FREE_BOOSTER_COOLDOWN_MS = 10 * 60 * 1000;
const UPGRADE_HOUSE_EDGE = 0.9;
const UPGRADE_MAX_CHANCE = 0.8;
const SLEEVE_HOURLY_RATE = 0.05; // v127: x2 -> 5 %/h de la valeur de la carte (avant 2,5 %)
const BASE_INCUBATORS = 4;
const MAX_INCUBATORS = 50; // v151: 50 (avant 20)
const INCUBATOR_UNLOCK_BASE = 1000; // v151: 1 000 € -> ~6,7 M€ le 50e (avant 150 €)
const INCUBATOR_UNLOCK_GROWTH = 1.6;
const SLEEVE_LEVEL_STEP = 0.5; // +0,5 par niveau jusqu'au niveau 10 (x5,5)
const SLEEVE_LATE_LEVEL = 10;
const SLEEVE_LATE_STEP = 0.25; // v117: +0,25 par niveau apres le niveau 10
const SLEEVE_UPGRADE_BASE_COST = 20;
const SLEEVE_UPGRADE_COST_MULT = 3; // v151: ameliorations des incubateurs x3
const OFFLINE_CAP_HOURS = 24;
const INCOME_TICK_MS = 1000;
const SAVE_DEBOUNCE_MS = 400;
const MARKET_TAX = 0.05;
const MARKET_MAX_LISTINGS = 12;
const MARKET_BUY_TIMEOUT_MS = 12000;
const PLAYER_KEY = "tcg-evolutions-player";
const TAB_CHANNEL = "tcg-evolutions-tabs";
const BATTLE_PACKS_PER_PLAYER = 10;
const PSA_GRADES = [
  { id: "psa1", grade: 1, label: "PSA 1", multiplier: 0.3, dropRate: 1.5, color: "slate", animation: "Carte terne, petites rayures visibles" },
  { id: "psa2", grade: 2, label: "PSA 2", multiplier: 0.4, dropRate: 4, color: "white", animation: "Léger reflet quand on bouge la carte" },
  { id: "psa3", grade: 3, label: "PSA 3", multiplier: 0.5, dropRate: 8, color: "blue", animation: "Petit scintillement occasionnel" },
  { id: "psa4", grade: 4, label: "PSA 4", multiplier: 0.65, dropRate: 13, color: "cyan", animation: "Reflet brillant qui traverse lentement" },
  { id: "psa5", grade: 5, label: "PSA 5", multiplier: 0.8, dropRate: 19, color: "green", animation: "Particules lumineuses discretes" },
  { id: "psa6", grade: 6, label: "PSA 6", multiplier: 1, dropRate: 24, color: "yellow", animation: "Halo leger autour de la carte" },
  { id: "psa7", grade: 7, label: "PSA 7", multiplier: 2, dropRate: 16, color: "purple", animation: "Effet holographique dynamique par zones" },
  { id: "psa8", grade: 8, label: "PSA 8", multiplier: 2.5, dropRate: 9, color: "pink", animation: "Particules + contour lumineux anime" },
  { id: "psa9", grade: 9, label: "PSA 9", multiplier: 3.5, dropRate: 4, color: "rainbow", animation: "Holo complet + eclairs au reveal" },
  { id: "psa10", grade: 10, label: "PSA 10", multiplier: 5, dropRate: 1.5, color: "gold", animation: "Contour dore anime, particules premium, holo permanent" }
];
// v100: les ameliorations Economie (reduction boosters, bonus XP) sont supprimees.
const ECONOMY_UPGRADES = [];
// Labos de mutation: chacun s'ameliore separement, 10 min au niveau 1 -> 2 min au niveau 9.
const LAB_LEVEL_MAX = 9; // niveau 1 = 10 min ... niveau 9 = 2 min (minimum, v151)
const BASE_SLEEVE_SLOTS = 20;
const MAX_SLEEVE_LEVEL = 50; // v116: max 50 (avant 10)
// Toutes les series sont debloquees au niveau 75: le Prestige s'ouvre la (v61).
const SETS_UNLOCK_MAX_LEVEL = 75;
const MAX_LEVEL_BEFORE_PRESTIGE = SETS_UNLOCK_MAX_LEVEL;
const MAX_PRESTIGE = 100;
const SLEEVE_GAIN_DIVISOR = 24;
// v155: a partir du Prestige 6, il faut le niveau 100 (au lieu de 75) pour passer le prestige suivant.
const PRESTIGE_HIGH_FROM = 6;
const PRESTIGE_HIGH_LEVEL = 100;
function maxLevelCap(prestige = state?.prestige) {
  return (Number(prestige) || 0) >= PRESTIGE_HIGH_FROM ? PRESTIGE_HIGH_LEVEL : SETS_UNLOCK_MAX_LEVEL;
}
const ACHIEVEMENT_DEFINITIONS = [
  { id: "first_booster", tier: "Débutant", medal: "bronze", title: "Premier Booster", description: "Ouvrir 1 booster", reward: "100€" },
  { id: "novice_collector", tier: "Débutant", medal: "bronze", title: "Collectionneur Novice", description: "Posséder 25 cartes différentes", reward: "500€ + Booster x10" },
  { id: "first_trade", tier: "Débutant", medal: "bronze", title: "Premier deal", description: "Vendre ou acheter une carte à l'Hôtel des ventes", reward: "200€" },
  { id: "first_duplicate", tier: "Débutant", medal: "bronze", title: "Premier Doublon", description: "Obtenir une carte déjà possédée", reward: "50€" },
  { id: "collector_100", tier: "Collection", medal: "silver", title: "Collectionneur", description: "100 cartes différentes", reward: "300€" },
  { id: "archivist_250", tier: "Collection", medal: "silver", title: "Archiviste", description: "250 cartes différentes", reward: "800€" },
  { id: "museum_500", tier: "Collection", medal: "silver", title: "Musée Pokémon", description: "500 cartes différentes", reward: "2 000€" },
  { id: "master_collector_1000", tier: "Collection", medal: "gold", title: "Maître Collectionneur", description: "1000 cartes différentes", reward: "5 000€" },
  { id: "catch_them_all", tier: "Collection", medal: "trophy", title: "Attrapez-les toutes", description: "Débloquer toutes les cartes du jeu", reward: "200 000€" },
  { id: "series_complete", tier: "Séries", medal: "silver", title: "Série Terminée", description: "Compléter une série à 100%", reward: "2 000€ + Booster x10 gratuit + badge de série" },
  { id: "series_legend", tier: "Séries", medal: "trophy", title: "Légende de la Série", description: "Série complétée à 100% avec uniquement PSA 10", reward: "50 000€" },
  { id: "first_psa10", tier: "PSA", medal: "bronze", title: "Premier PSA 10", description: "Obtenir un PSA 10", reward: "200€" },
  { id: "psa10_10", tier: "PSA", medal: "silver", title: "Amateur de PSA", description: "10 PSA 10", reward: "1 000€" },
  { id: "psa10_100", tier: "PSA", medal: "gold", title: "Expert PSA", description: "100 PSA 10", reward: "5 000€" },
  { id: "psa10_1000", tier: "PSA", medal: "trophy", title: "Dieu du Grading", description: "1000 PSA 10", reward: "50 000€" },
  { id: "money_10k", tier: "Argent", medal: "bronze", title: "Premiers gains", description: "Posséder 10 000€", reward: "300€" },
  { id: "money_100k", tier: "Argent", medal: "silver", title: "Investisseur", description: "Posséder 100 000€", reward: "2 000€" },
  { id: "money_1m", tier: "Argent", medal: "gold", title: "Millionnaire", description: "Posséder 1M€", reward: "10 000€" },
  { id: "money_1b", tier: "Argent", medal: "trophy", title: "Milliardaire", description: "Posséder 1B€", reward: "100 000€" },
  { id: "first_sleeve", tier: "Sleeve", medal: "bronze", title: "Premier incubateur", description: "Poser une carte dans un incubateur", reward: "100€" },
  { id: "sleeve_full_20", tier: "Sleeve", medal: "silver", title: "Salle d'exposition", description: "Remplir 20 incubateurs", reward: "2 000€" },
  { id: "lucky_500", tier: "Chance", medal: "luck", title: "Chanceux", description: "Ouvrir une carte à plus de 500€", reward: "1 000€" },
  { id: "lucky_2000", tier: "Chance", medal: "luck", title: "Très Chanceux", description: "Ouvrir une carte à plus de 2 000€", reward: "3 000€" },
  { id: "jackpot_10000", tier: "Chance", medal: "luck", title: "Jackpot", description: "Ouvrir une carte à plus de 10 000€", reward: "10 000€" },
  { id: "miracle", tier: "Chance", medal: "diamond", title: "Miracle", description: "Drop inférieur à 0,001%", reward: "5 000€" },
  { id: "addict_1000", tier: "Secrets", medal: "cards", title: "Addict", description: "Ouvrir 1000 boosters", reward: "4 000€" },
  { id: "no_life_30", tier: "Secrets", medal: "moon", title: "No Life", description: "Se connecter 30 jours de suite", reward: "5 000€" },
  { id: "sleeve_1m", tier: "Secrets", medal: "chart", title: "Investissement Rentable", description: "Récupérer 1M€ grâce aux incubateurs", reward: "20 000€" },
  { id: "boosters_10", tier: "Boosters", medal: "bronze", title: "Ça s'ouvre tout seul", description: "Ouvrir 10 boosters", reward: "100€" },
  { id: "boosters_100", tier: "Boosters", medal: "silver", title: "Déchireur de papier", description: "Ouvrir 100 boosters", reward: "500€" },
  { id: "boosters_500", tier: "Boosters", medal: "gold", title: "Usine à boosters", description: "Ouvrir 500 boosters", reward: "2 000€" },
  { id: "boosters_5000", tier: "Boosters", medal: "trophy", title: "Montagne de papier", description: "Ouvrir 5 000 boosters", reward: "15 000€" },
  { id: "boosters_10000", tier: "Boosters", medal: "crown", title: "Légende des boosters", description: "Ouvrir 10 000 boosters", reward: "40 000€" },
  { id: "collector_2500", tier: "Collection", medal: "gold", title: "Encyclopédie", description: "2 500 cartes différentes", reward: "10 000€" },
  { id: "collector_5000", tier: "Collection", medal: "trophy", title: "Bibliothèque nationale", description: "5 000 cartes différentes", reward: "30 000€" },
  { id: "collector_10000", tier: "Collection", medal: "crown", title: "Pokédex vivant", description: "10 000 cartes différentes", reward: "100 000€" },
  { id: "value_10k", tier: "Collection", medal: "bronze", title: "Petit trésor", description: "Collection d'une valeur de 10 000€", reward: "500€" },
  { id: "value_100k", tier: "Collection", medal: "silver", title: "Coffre-fort", description: "Collection d'une valeur de 100 000€", reward: "3 000€" },
  { id: "value_1m", tier: "Collection", medal: "gold", title: "Musée privé", description: "Collection d'une valeur de 1M€", reward: "20 000€" },
  { id: "sets_5", tier: "Séries", medal: "gold", title: "Complétiste", description: "Compléter 5 séries", reward: "5 000€" },
  { id: "sets_15", tier: "Séries", medal: "trophy", title: "Archiviste des séries", description: "Compléter 15 séries", reward: "20 000€" },
  { id: "foreign_jp", tier: "Séries", medal: "bronze", title: "Konnichiwa", description: "Obtenir une carte d'une série japonaise", reward: "200€" },
  { id: "foreign_en", tier: "Séries", medal: "bronze", title: "Import US", description: "Obtenir une carte d'une série anglaise", reward: "200€" },
  { id: "vintage", tier: "Séries", medal: "silver", title: "Vintage", description: "Obtenir une carte du Set de Base", reward: "500€" },
  { id: "psa10_50", tier: "PSA", medal: "silver", title: "Collection de diamants", description: "50 PSA 10", reward: "3 000€" },
  { id: "level_10", tier: "Niveaux", medal: "bronze", title: "Dresseur confirmé", description: "Atteindre le niveau 10", reward: "200€" },
  { id: "level_25", tier: "Niveaux", medal: "silver", title: "Champion d'arène", description: "Atteindre le niveau 25", reward: "1 000€" },
  { id: "level_50", tier: "Niveaux", medal: "gold", title: "Membre du Conseil 4", description: "Atteindre le niveau 50", reward: "3 000€" },
  { id: "level_100", tier: "Niveaux", medal: "trophy", title: "Maître Pokémon", description: "Atteindre le niveau 75 (toutes les séries)", reward: "10 000€" },
  { id: "prestige_1", tier: "Prestige", medal: "silver", title: "Renaissance", description: "Faire un premier Prestige", reward: "5 000€" },
  { id: "prestige_3", tier: "Prestige", medal: "gold", title: "Phénix", description: "Atteindre le Prestige 3", reward: "15 000€" },
  { id: "prestige_5", tier: "Prestige", medal: "trophy", title: "Immortel", description: "Atteindre le Prestige 5", reward: "40 000€" },
  { id: "prestige_max", tier: "Prestige", medal: "crown", title: "Au sommet", description: "Atteindre le Prestige maximum", reward: "100 000€" },
  { id: "first_mutation", tier: "Mutations", medal: "bronze", title: "Expérience réussie", description: "Posséder une carte mutée", reward: "500€" },
  { id: "mutations_10", tier: "Mutations", medal: "silver", title: "Savant fou", description: "Posséder 10 cartes mutées", reward: "3 000€" },
  { id: "mutation_top", tier: "Mutations", medal: "trophy", title: "Mutation ultime", description: "Posséder une carte Hacker", reward: "20 000€" },
  { id: "labs_5", tier: "Mutations", medal: "silver", title: "Complexe scientifique", description: "Avoir 5 laboratoires de mutation", reward: "3 000€" },
  { id: "incubators_10", tier: "Sleeve", medal: "silver", title: "Couveuse", description: "Débloquer 10 incubateurs", reward: "2 000€" },
  { id: "sleeve_10k", tier: "Sleeve", medal: "bronze", title: "Rentier", description: "Récupérer 10 000€ grâce aux incubateurs", reward: "1 000€" },
  { id: "trades_10", tier: "Social", medal: "silver", title: "Marchand", description: "10 ventes ou achats à l'Hôtel des ventes", reward: "1 000€" },
  { id: "showcase_full", tier: "Social", medal: "silver", title: "Vitrine complète", description: "Remplir les 10 places de ta vitrine", reward: "500€" },
  { id: "streak_7", tier: "Social", medal: "bronze", title: "Fidèle", description: "Se connecter 7 jours de suite", reward: "1 000€" },
  { id: "tcg_king", tier: "Secrets", medal: "crown", title: "Roi du TCG", description: "Obtenir tous les autres succès", reward: "250 000€" },
  { id: "ultimate_collector", tier: "Ultime", medal: "crown", title: "Le Collectionneur Ultime", description: "Toutes les cartes, toutes les séries, Prestige 100, 1000 PSA 10, 1000 victoires Booster Battle", reward: "500 000€ + nom en or, cadre arc-en-ciel, titre exclusif" }
];

// Ajuste globalement les taux de drop (pondérations) :
// - < 1 => plus rare (hard mode)
// - > 1 => plus généreux
// Note: n'affecte pas l'ordre des raretés, uniquement la pondération dans chaque pool.
const DROP_RATE_MULTIPLIER = 1.5;
const MIN_COLLECTION_IMAGE_COVERAGE = 0.5;
const THUMB_IMAGE_SIZE = "low";
const DETAIL_IMAGE_SIZE = "high";
const POSSIBLE_CARDS_LIMIT = 36;
const INVENTORY_RENDER_LIMIT = 160;
const TRADE_RENDER_LIMIT = 96;
const COLLECTION_CARD_RENDER_LIMIT = 240;
const INITIAL_CARD_PRELOAD_LIMIT = 120;
const PACK_CRACK_MS = 700;
const CHASE_POOL_TARGETS = {
  illustration: 25,
  special_illustration: 25,
  final_double: 25,
  final_ultra: 25,
  final_ace: 25,
  final_vmax: 25,
  final_hyper: 30
};
const SLOT_FALLBACK_GROUP = {
  slot_b: "reverse",
  slot_c: "rare"
};
const UPGRADE_BASE_CHANCE = {
  1.5: 0.7,
  2: 0.45,
  5: 0.22,
  10: 0.12
};
const UPGRADE_RENDER_LIMIT = 80;
const UPGRADE_ANIMATION_MS = 3600;
const UPGRADE_RESULT_HOLD_MS = 2400;
const PACK_COLOR_ORDER = ["slate", "white", "blue", "cyan", "green", "yellow", "purple", "pink", "rainbow", "gold"];

const ui = {
  marketBody: document.getElementById("marketBody"),
  marketStatus: document.getElementById("marketStatus"),
  marketMessage: document.getElementById("marketMessage"),
  marketBalance: document.getElementById("marketBalance"),
  marketTabs: document.querySelectorAll("[data-market-tab]"),
  playerNameInput: document.getElementById("playerNameInput"),
  sleeveEarned: document.getElementById("sleeveEarned"),
  loading: document.getElementById("loading"),
  collectionSearch: document.getElementById("collectionSearch"),
  sortCollections: document.getElementById("sortCollections"),
  collectionList: document.getElementById("collectionList"),
  profileAvatar: document.getElementById("profileAvatar"),
  playerLevel: document.getElementById("playerLevel"),
  playerXp: document.getElementById("playerXp"),
  nextXp: document.getElementById("nextXp"),
  coins: document.getElementById("coins"),
  collectionProgress: document.getElementById("collectionProgress"),
  setMeta: document.getElementById("setMeta"),
  setTitle: document.getElementById("setTitle"),
  packsOpened: document.getElementById("packsOpened"),
  totalValue: document.getElementById("totalValue"),
  bestPull: document.getElementById("bestPull"),
  packPrice: document.getElementById("packPrice"),
  packPriceNote: document.getElementById("packPriceNote"),
  moneyError: document.getElementById("moneyError"),
  packSet: document.getElementById("packSet"),
  packArt: document.getElementById("packArt"),
  packLogo: document.getElementById("packLogo"),
  openPack: document.getElementById("openPack"),
  openTen: document.getElementById("openTen"),
  clearSession: document.getElementById("clearSession"),
  rarityRates: document.getElementById("rarityRates"),
  packValue: document.getElementById("packValue"),
  packResults: document.getElementById("packResults"),
  cardSearch: document.getElementById("cardSearch"),
  cardSort: document.getElementById("cardSort"),
  cardTypeFilter: document.getElementById("cardTypeFilter"),
  cardRarityFilter: document.getElementById("cardRarityFilter"),
  cardDuplicateFilter: document.getElementById("cardDuplicateFilter"),
  cardMutationFilter: document.getElementById("cardMutationFilter"),
  sellFilteredDupes: document.getElementById("sellFilteredDupes"),
  binderGrid: document.getElementById("binderGrid"),
  fullCollectionSearch: document.getElementById("fullCollectionSearch"),
  fullCollectionSort: document.getElementById("fullCollectionSort"),
  fullCollectionTitle: document.getElementById("fullCollectionTitle"),
  collectionBack: document.getElementById("collectionBack"),
  fullCollectionGrid: document.getElementById("fullCollectionGrid"),
  fullCollectionProgress: document.getElementById("fullCollectionProgress"),
  tradeStatus: document.getElementById("tradeStatus"),
  cloudPanel: document.getElementById("cloudPanel"),
  cloudStatus: document.getElementById("cloudStatus"),
  cloudFriendCode: document.getElementById("cloudFriendCode"),
  supabaseUrl: document.getElementById("supabaseUrl"),
  supabaseKey: document.getElementById("supabaseKey"),
  playerName: document.getElementById("playerName"),
  connectCloud: document.getElementById("connectCloud"),
  liveTradeTitle: document.getElementById("liveTradeTitle"),
  liveTradeStatus: document.getElementById("liveTradeStatus"),
  findLiveTrade: document.getElementById("findLiveTrade"),
  cancelLiveTrade: document.getElementById("cancelLiveTrade"),
  liveTradeControls: document.getElementById("liveTradeControls"),
  pushLiveOffer: document.getElementById("pushLiveOffer"),
  confirmLiveTrade: document.getElementById("confirmLiveTrade"),
  editLiveTrade: document.getElementById("editLiveTrade"),
  liveTradeRoom: document.getElementById("liveTradeRoom"),
  battleStatus: document.getElementById("battleStatus"),
  battleSet: document.getElementById("battleSet"),
  battlePlayers: document.getElementById("battlePlayers"),
  battleCost: document.getElementById("battleCost"),
  createBattle: document.getElementById("createBattle"),
  battleRooms: document.getElementById("battleRooms"),
  battleArena: document.getElementById("battleArena"),
  battleTitle: document.getElementById("battleTitle"),
  battleTicker: document.getElementById("battleTicker"),
  battlePlayersGrid: document.getElementById("battlePlayersGrid"),
  battleRoulette: document.getElementById("battleRoulette"),
  tradeFriendCode: document.getElementById("tradeFriendCode"),
  tradeCoins: document.getElementById("tradeCoins"),
  tradeSelected: document.getElementById("tradeSelected"),
  tradeSearch: document.getElementById("tradeSearch"),
  tradeCards: document.getElementById("tradeCards"),
  upgradeStatus: document.getElementById("upgradeStatus"),
  upgradeSourceGrid: document.getElementById("upgradeSourceGrid"),
  upgradeTargetGrid: document.getElementById("upgradeTargetGrid"),
  upgradePreview: document.getElementById("upgradePreview"),
  upgradeButton: document.getElementById("upgradeButton"),
  upgradeSearch: document.getElementById("upgradeSearch"),
  upgradeMultiplierButtons: document.querySelectorAll("[data-upgrade-range]"),
  rarityLabStatus: document.getElementById("rarityLabStatus"),
  variantUpgradeGrid: document.getElementById("variantUpgradeGrid"),
  economyUpgradeGrid: document.getElementById("economyUpgradeGrid"),
  sleeveStatus: document.getElementById("sleeveStatus"),
  sleeveIncome: document.getElementById("sleeveIncome"),
  sleeveOffline: document.getElementById("sleeveOffline"),
  sleevePrestige: document.getElementById("sleevePrestige"),
  sleeveGate: document.getElementById("sleeveGate"),
  prestigeStatus: document.getElementById("prestigeStatus"),
  prestigeLock: document.getElementById("prestigeLock"),
  prestigeTitle: document.getElementById("prestigeTitle"),
  prestigeDescription: document.getElementById("prestigeDescription"),
  prestigeCurrent: document.getElementById("prestigeCurrent"),
  prestigeBonus: document.getElementById("prestigeBonus"),
  prestigeNextBonus: document.getElementById("prestigeNextBonus"),
  prestigeButton: document.getElementById("prestigeButton"),
  sleeveGrid: document.getElementById("sleeveGrid"),
  sleevePicker: document.getElementById("sleevePicker"),
  sleevePickerTitle: document.getElementById("sleevePickerTitle"),
  sleevePickerGrid: document.getElementById("sleevePickerGrid"),
  closeSleevePicker: document.getElementById("closeSleevePicker"),
  sleeveCollectAll: document.getElementById("sleeveCollectAll"),
  achievementsStatus: document.getElementById("achievementsStatus"),
  achievementsGrid: document.getElementById("achievementsGrid"),
  claimAllAchievements: document.getElementById("claimAllAchievements"),
  createTrade: document.getElementById("createTrade"),
  tradeCode: document.getElementById("tradeCode"),
  tradePreview: document.getElementById("tradePreview"),
  incomingTrades: document.getElementById("incomingTrades"),
  acceptTrade: document.getElementById("acceptTrade"),
  cardModal: document.getElementById("cardModal"),
  modalContent: document.getElementById("modalContent"),
  closeModal: document.getElementById("closeModal"),
  closeReveal: document.getElementById("closeReveal"),
  revealOverlay: document.getElementById("revealOverlay"),
  revealStage: document.getElementById("revealStage"),
  revealCounter: document.getElementById("revealCounter"),
  upgradeOverlay: document.getElementById("upgradeOverlay"),
  upgradeOverlayStage: document.getElementById("upgradeOverlayStage"),
  tabs: document.querySelectorAll("[data-view]"),
  panels: document.querySelectorAll("[data-panel]"),
  binderProgress: document.getElementById("binderProgress"),
  historyCount: document.getElementById("historyCount"),
  historyGrid: document.getElementById("historyGrid"),
  setCount: document.getElementById("setCount"),
  casinoBalance: document.getElementById("casinoBalance"),
  casinoStake: document.getElementById("casinoStake"),
  crashMultiplier: document.getElementById("crashMultiplier"),
  crashButton: document.getElementById("crashButton"),
  crashStatus: document.getElementById("crashStatus"),
  rouletteWheel: document.getElementById("rouletteWheel"),
  rouletteStatus: document.getElementById("rouletteStatus"),
  miniGameTabs: document.querySelectorAll("[data-game]"),
  miniGamePanels: document.querySelectorAll("[data-game-panel]"),
  minesGrid: document.getElementById("minesGrid"),
  minesButton: document.getElementById("minesButton"),
  minesStatus: document.getElementById("minesStatus")
};

const state = {
  data: null,
  cardsBySet: new Map(),
  cardsById: new Map(),
  pullableCardsBySet: new Map(),
  selectedSet: null,
  collectionFilter: "",
  cardFilter: "",
  cardSort: "rarity",
  cardTypeFilter: "",
  cardRarityFilter: "",
  cardDuplicateFilter: "",
  cardMutationFilter: "",
  fullCollectionFilter: "",
  fullCollectionSort: "level",
  collectionSetId: "",
  tradeFilter: "",
  upgradeFilter: "",
  upgradeMode: "normal",
  upgradeMultiplier: 1.5,
  upgradeRange: "all",
  upgradeTargetQuery: "",
  upgradeMinPrice: "",
  upgradeMaxPrice: "",
  upgradeSourceUids: [],
  upgradeTargetId: "",
  upgradeAnimating: false,
  upgradeMessage: "",
  modalCardId: "",
  modalItemIndex: 0,
  variantUpgradeLevels: new Map(),
  economyUpgradeLevels: new Map(),
  sleeves: [],
  incubatorSlots: 4,
  sleevePickerSlot: -1,
  sleeveLifetimeEarned: 0,
  wishlist: [],
  flipHistory: [],
  duelDone: [],
  crashPaid: [],
  slotJackpot: 1000,
  favorites: [],
  topMode: "top",
  lastConnection: Date.now(),
  lastIncomeAt: Date.now(),
  lastFreeBoosterAt: 0,
  offlineReport: null,
  dormant: false,
  saveTimer: null,
  binderVersion: 0,
  memo: new Map(),
  player: { id: "", name: "", key: "" },
  ah: {
    tab: "browse",
    filter: "",
    sort: "ending",
    psaFilter: "",
    listings: [],
    recent: [],
    serverOffset: 0,
    selling: [],
    bidding: [],
    mail: [],
    appliedMail: [],
    paid: {},
    pendingPosts: [],
    sellUid: "",
    sellHours: 24,
    history: new Map(),
    message: "",
    loading: false,
    lastBrowse: 0,
    lastMine: 0,
    online: true
  },
  levelCap: MAX_LEVEL_BEFORE_PRESTIGE,
  prestige: 0,
  mutationLabs: [],
  mutationLabCount: 1,
  mutationLabLevels: [],
  mutationPicker: null,
  mutationQuery: "",
  prestigeKeep: [],
  prestigeQuery: "",
  loginStreak: 1,
  lastLoginDate: "",
  tradesCompleted: 0,
  battleWins: 0,
  tradeSelected: [],
  tradeMessage: "",
  cloud: {
    client: null,
    userId: "",
    friendCode: "",
    connected: false,
    incoming: [],
    channel: null,
    liveChannel: null,
    syncTimer: null
  },
  liveTrade: {
    session: null,
    role: "",
    status: "idle",
    applied: new Set(),
    syncTimer: null
  },
  p2p: {
    room: null,
    actions: null,
    selfId: "",
    peerId: "",
    peerName: "",
    searching: false,
    peers: new Set(),
    peerNames: new Map(),
    searchingPeers: new Set(),
    proposedTo: ""
  },
  battle: {
    clientId: `battle-client-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    broadcast: null,
    rooms: new Map(),
    localRoomId: "",
    active: null,
    status: "",
    revealStep: 0,
    timer: null,
    roomPingTimer: null
  },
  redeemedTrades: new Set(),
  claimedAchievements: new Set(),
  showcase: [],
  freeBoosters: new Map(),
  opened: 0,
  level: 1,
  xp: 0,
  coins: STARTING_CREDITS,
  totalValue: 0,
  best: null,
  binder: new Map(),
  lastPack: [],
  historyBest: new Map(),
  revealQueue: [],
  livePriceCache: new Map(),
  livePriceErrors: new Map(),
  revealPack: [],
  revealIndex: -1,
  awaitingPackOpen: false,
  packRarityRevealed: false,
  packRarityStep: -1,
  packOpeningBusy: false,
  revealReadyPromise: null,
  suspenseItem: null,
  suspenseClicksRemaining: 0,
  suspenseClicksTotal: 0,
  pendingPacks: [],
  packSession: null,
  summaryMode: false,
  profileAvatar: "letter",
  crashRunning: false,
  crashTimer: null,
  crashPoint: 1,
  crashCurrent: 1,
  crashStake: 0,
  activeMiniGame: "roulette",
  mines: []
};

const rarityRank = {
  "Sans Rareté": 0,
  "Commune": 1,
  "Un Diamant": 1,
  "Peu Commune": 2,
  "Deux Diamants": 2,
  "Rare": 3,
  "Trois Diamants": 3,
  "Rare Holo": 4,
  "Holo Rare": 4,
  "Double rare": 5,
  "Quatre Diamants": 5,
  "Rare Holo EX": 6,
  "Rare Holo GX": 6,
  "Rare Holo V": 6,
  "Holo Rare V": 6,
  "Radieux Rare": 6,
  "Rare Prime": 6,
  "Shiny rare": 6,
  "Rare Holo VMAX": 7,
  "Rare Holo VSTAR": 7,
  "Holo Rare VMAX": 7,
  "Holo Rare VSTAR": 7,
  "Ultra Rare": 8,
  "Chromatique ultra rare": 8,
  "Dresseur Full Art": 8,
  "Illustration Rare": 9,
  "Illustration rare": 9,
  "Magnifique rare": 9,
  "Special Illustration Rare": 10,
  "Illustration spéciale rare": 10,
  "Hyper Rare": 11,
  "Hyper rare": 11,
  "Méga Hyper Rare": 11,
  "Secret Rare": 12,
  "Couronne": 13
};

// requestAnimationFrame peut etre gele (onglet en arriere-plan): filet de securite par timer.
function nextFrame(callback) {
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    callback();
  };
  window.requestAnimationFrame(run);
  window.setTimeout(run, 120);
}

/* Icones vectorielles (style SF Symbols) a la place des emojis */
const ICON_PATHS = {
  check: '<path d="M5 12.5l4.2 4.2L19 7"/>',
  cross: '<path d="M7 7l10 10M17 7L7 17"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.6"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
  unlock: '<rect x="5" y="10.5" width="14" height="10" rx="2.6"/><path d="M8 10.5V8a4 4 0 0 1 7.6-1.7"/>',
  medal: '<circle cx="12" cy="14.5" r="5.5"/><path d="M8.5 3.5L10.5 9M15.5 3.5L13.5 9"/><path d="M12 12.3l.8 1.6 1.7.2-1.3 1.2.4 1.7-1.6-.9-1.6.9.4-1.7-1.3-1.2 1.7-.2z" fill="currentColor" stroke="none"/>',
  trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8.5 20h7M10 17h4"/>',
  luck: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
  diamond: '<path d="M7 4h10l4 5-9 11L3 9z"/><path d="M3 9h18M9.5 4L8 9l4 11 4-11-1.5-5"/>',
  cards: '<rect x="4" y="6" width="11" height="15" rx="2"/><path d="M9 3.5h9a2 2 0 0 1 2 2V17"/>',
  moon: '<path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z"/>',
  chart: '<path d="M4 19h16"/><path d="M5 15l4.5-4.5 3.5 3L19 7"/><path d="M15 7h4v4"/>',
  crown: '<path d="M4 8l4 4 4-7 4 7 4-4-1.5 10h-13z"/><path d="M6 20h12"/>',
  user: '<circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  save: '<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>',
  bolt: '<path d="M13 2.5L4.5 13.5H11l-1 8 8.5-11H12z"/>',
  tag: '<path d="M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7l8.3 8.3a1.4 1.4 0 0 1 0 2l-6.7 6.7a1.4 1.4 0 0 1-2 0z"/><circle cx="8" cy="8" r="1.6"/>',
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/>',
  star: '<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z" fill="currentColor"/>'
};
const MEDAL_ICON = { bronze: "medal", silver: "medal", gold: "medal" };

function icon(name, extraClass = "") {
  const path = ICON_PATHS[name] || ICON_PATHS.star;
  return `<svg class="ui-icon icon-${name} ${extraClass}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

function medalIcon(medal) {
  return `<span class="medal-badge medal-${medal}">${icon(MEDAL_ICON[medal] || medal)}</span>`;
}

const staticMemo = new Map();
const binderMemo = new Map();

function memoStatic(key, compute) {
  if (!staticMemo.has(key)) staticMemo.set(key, compute());
  return staticMemo.get(key);
}

function memoBinder(key, compute) {
  const hit = binderMemo.get(key);
  if (hit && hit.v === state.binderVersion) return hit.value;
  const value = compute();
  binderMemo.set(key, { v: state.binderVersion, value });
  return value;
}

function touchBinder() {
  state.binderVersion += 1;
}

function money(value, currency = "EUR") {
  if (!Number.isFinite(value) || value <= 0) return "--";
  const symbol = currency === "USD" ? "$" : "€";
  const formatted = value.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency === "USD" ? `${symbol}${formatted}` : `${formatted} ${symbol}`;
}

function creditMoney(value) {
  const safe = Number.isFinite(value) ? Math.max(0, value) : 0;
  return safe.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
}

function compactCreditMoney(value) {
  const safe = Number.isFinite(value) ? Math.max(0, value) : 0;
  if (safe < 100000) return creditMoney(safe);
  const units = [[1e12, " T €"], [1e9, " Md €"], [1e6, " M €"], [1e3, " k €"]];
  const [div, suffix] = units.find(([d]) => safe >= d);
  const n = safe / div;
  return n.toLocaleString("fr-FR", { maximumFractionDigits: n < 100 ? 2 : 1 }) + suffix;
}

function setCoinsText(value) {
  ui.coins.textContent = compactCreditMoney(value);
  ui.coins.title = creditMoney(value);
}

function cardValue(card) {
  return Number(card.price) || 0;
}

// (Ancien Bonus XP: ECONOMY_UPGRADES est vide, plus utilise.)
function economyMaxLevel(upgradeId) {
  return upgradeId === "xpBoost" ? 10 + 5 * Math.max(0, state.prestige || 0) : 10;
}

function economyLevel(upgradeId) {
  return Math.max(1, Math.min(economyMaxLevel(upgradeId), Number(state.economyUpgradeLevels.get(upgradeId)) || 1));
}

// Multiplicateur d'XP par prestige: +0,5 a chaque prestige jusqu'au P6 (x4), plus rien ensuite.
function prestigeXpMultiplier(p = state.prestige || 0) {
  return 1 + 0.5 * Math.max(0, Math.min(PRESTIGE_MAX_XP, p));
}
const PRESTIGE_MAX_XP = 6;

function economyBonus(upgradeId) {
  const upgrade = ECONOMY_UPGRADES.find((item) => item.id === upgradeId);
  if (!upgrade) return 0;
  return (economyLevel(upgradeId) - 1) / 9 * upgrade.maxBonus;
}

function psaById(id) {
  if (Number.isFinite(Number(id))) return PSA_GRADES.find((item) => item.grade === Number(id)) || PSA_GRADES[5];
  return PSA_GRADES.find((item) => item.id === id) || PSA_GRADES[5];
}

function psaLabel(item) {
  return psaById(item?.psa).label;
}

function psaColor(itemOrPsaId) {
  const id = typeof itemOrPsaId === "string" ? itemOrPsaId : itemOrPsaId?.psa;
  return psaById(id).color;
}

function psaDropRate(psaId) {
  return psaById(psaId).dropRate;
}

function psaCompletionForCard(cardId) {
  const entry = state.binder.get(cardId);
  const owned = new Set((entry?.items || []).map((item) => psaById(item.psa).grade));
  return PSA_GRADES.map((grade) => ({ ...grade, owned: owned.has(grade.grade) }));
}

function legacyItemToPsa(item = {}) {
  if (item.psa) return psaById(item.psa).id;
  const conditionMap = {
    very_damaged: 1,
    damaged: 2,
    medium: 4,
    good: 5,
    very_good: 6,
    excellent: 8,
    perfect: 10
  };
  const variantBoost = {
    normal: 0,
    rare: 1,
    epic: 2,
    mythic: 3,
    legendary: 4,
    chromatic: 4
  };
  const base = conditionMap[item.condition] || 6;
  const grade = Math.max(1, Math.min(10, base + (variantBoost[item.variant] || 0)));
  return psaById(grade).id;
}

function itemFinalValue(itemOrCard) {
  const card = itemOrCard?.card || itemOrCard;
  const psa = psaById(itemOrCard?.psa);
  const mutation = itemOrCard?.mutation ? mutationMultiplier(itemOrCard.mutation) : 1;
  return Math.round(cardValue(card) * psa.multiplier * mutation * 100) / 100;
}

function generateItemUid() {
  return `item-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function ensureInventoryItem(item, fallbackCard = null) {
  const card = item?.card || fallbackCard;
  return {
    ...item,
    card,
    psa: legacyItemToPsa(item),
    finish: item?.finish === "reverse" ? "reverse" : "normal",
    mutation: validMutation(item?.mutation),
    uid: item?.uid || generateItemUid()
  };
}

function psaVisualClass(itemOrPsaId) {
  const psa = psaById(typeof itemOrPsaId === "string" || Number.isFinite(Number(itemOrPsaId)) ? itemOrPsaId : itemOrPsaId?.psa);
  const shine = psa.grade >= 7 ? ` shine-${psa.grade === 10 ? "rainbow" : psa.color}` : "";
  return `card-psa-${psa.grade}${shine}`;
}

function bestInventoryItem(entry) {
  if (!entry) return null;
  const items = Array.isArray(entry.items) ? entry.items : [];
  if (!items.length) return { card: entry.card, psa: "psa6" };
  return [...items].sort((a, b) => itemFinalValue(b) - itemFinalValue(a))[0];
}

function sortedInventoryItems(entry) {
  if (!entry) return [];
  const items = Array.isArray(entry.items) && entry.items.length
    ? entry.items.map((item) => ensureInventoryItem(item, entry.card))
    : Array.from({ length: entry.count || 0 }, () => ensureInventoryItem({ card: entry.card, psa: "psa6", finish: "normal" }, entry.card));
  return items.sort((a, b) => itemFinalValue(b) - itemFinalValue(a));
}

function worstInventoryItem(entry) {
  const items = sortedInventoryItems(entry);
  return items[items.length - 1] || null;
}

function removeInventoryItem(entry, itemToRemove) {
  if (!entry || !itemToRemove) return false;
  if (Array.isArray(entry.items)) {
    const index = entry.items.findIndex((item) => item?.uid === itemToRemove?.uid);
    if (index >= 0) entry.items.splice(index, 1);
    else entry.items.pop();
  }
  entry.count = Math.max(0, entry.count - 1);
  if (entry.count <= 0) state.binder.delete(entry.card.id);
  else state.binder.set(entry.card.id, entry);
  touchBinder();
  return true;
}

function enrichPullItem(item) {
  return {
    ...item,
    psa: item.psa || rollPsaGrade().id
  };
}

function rollPsaGrade() {
  const total = PSA_GRADES.reduce((sum, item) => sum + item.dropRate, 0);
  let roll = Math.random() * total;
  for (const grade of PSA_GRADES) {
    roll -= grade.dropRate;
    if (roll <= 0) return grade;
  }
  return PSA_GRADES[5];
}

function maxPotentialValue(card) {
  return Math.round(cardValue(card) * PSA_GRADES[PSA_GRADES.length - 1].multiplier * 100) / 100;
}

function setFamily(setId = "") {
  return String(setId).match(/^[a-z]+/i)?.[0] || String(setId).split(/[-.]/)[0] || "sv";
}

const CARD_IMAGE_LANGS = ["fr", "en", "de", "es", "it", "pt"];

function remoteCardImage(card, lang = "fr", size = DETAIL_IMAGE_SIZE) {
  if (!card?.setId || !card?.localId) return "";
  return `https://assets.tcgdex.net/${lang}/${setFamily(card.setId)}/${card.setId}/${card.localId}/${size}.webp`;
}

function cardImageCandidates(card, size = DETAIL_IMAGE_SIZE) {
  if (!card) return [];
  const urls = [];
  // Image explicite (anglaise ou pokemontcg.io quand la version FR n'existe pas): on l'essaie en premier.
  // Image d'une autre serie (reimpression meme illustration) ou d'un autre site: essayee en premier aussi.
  if (card.image && (!card.image.includes("/fr/") || !card.image.includes(`/${card.setId}/`))) urls.push(card.image.includes("assets.tcgdex.net") ? card.image.replace(/\/(high|low)\.webp$/, `/${size}.webp`) : card.image);
  if (card.setId && card.localId) {
    CARD_IMAGE_LANGS.forEach((lang) => urls.push(remoteCardImage(card, lang, size)));
    if (size !== DETAIL_IMAGE_SIZE) CARD_IMAGE_LANGS.forEach((lang) => urls.push(remoteCardImage(card, lang, DETAIL_IMAGE_SIZE)));
  }
  if (card.image) urls.push(card.image);
  return [...new Set(urls.filter(Boolean))];
}

function cardImage(card, size = DETAIL_IMAGE_SIZE) {
  return cardImageCandidates(card, size).find((url) => !brokenImageUrls.has(url)) || "";
}

function imageTag(card, attrs = "", size = DETAIL_IMAGE_SIZE) {
  const src = cardImage(card, size);
  if (!src) return `<span>${escapeAttr(card?.name || "Image manquante")}</span>`;
  return `<img src="${escapeAttr(src)}" alt="${escapeAttr(card.name)}" ${attrs} data-cid="${escapeAttr(card.id)}" data-size="${size}" onerror="nextCardImage(this)" />`;
}

function thumbImageTag(card, attrs = "loading=\"lazy\" decoding=\"async\"") {
  return imageTag(card, attrs, THUMB_IMAGE_SIZE);
}

function escapeAttr(text) {
  return String(text || "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[char]));
}

const brokenImageUrls = new Set();

window.nextCardImage = function nextCardImage(img) {
  const card = state.cardsById.get(img.dataset.cid);
  const failed = img.currentSrc || img.src;
  if (failed) brokenImageUrls.add(failed);
  const next = card && cardImageCandidates(card, img.dataset.size || DETAIL_IMAGE_SIZE).find((url) => !brokenImageUrls.has(url));
  if (next) {
    img.src = next;
    return;
  }
  // Le serveur d'images renvoie parfois des 503 passageres: on reessaie 2 fois avant d'abandonner.
  const tries = Number(img.dataset.retry || 0);
  if (card && tries < 2) {
    img.dataset.retry = String(tries + 1);
    const candidates = cardImageCandidates(card, img.dataset.size || DETAIL_IMAGE_SIZE);
    window.setTimeout(() => {
      if (!img.isConnected) return;
      candidates.forEach((url) => brokenImageUrls.delete(url));
      const first = candidates[0];
      if (first) img.src = `${first}${first.includes("?") ? "&" : "?"}r=${tries + 1}`;
    }, 1200 * (tries + 1) + Math.random() * 1500);
    return;
  }
  img.onerror = null;
  img.replaceWith(Object.assign(document.createElement("span"), { textContent: img.alt || "Image manquante" }));
};

function normalize(text) {
  return String(text || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function rarityScore(rarity) {
  if (rarityRank[rarity] !== undefined) return rarityRank[rarity];
  const low = normalize(rarity);
  if (!low || low.includes("sans")) return 0;
  if (low.includes("couronne")) return 13;
  if (low.includes("secret")) return 12;
  if (low.includes("hyper") || low.includes("mega")) return 11;
  if (low.includes("special") || low.includes("speciale") || low.includes("deux etoiles")) return 10;
  if (low.includes("illustration") || low.includes("magnifique")) return 9;
  if (low.includes("ultra") || low.includes("full art")) return 8;
  if (low.includes("vmax") || low.includes("vstar")) return 7;
  if (low.includes("holo") || low.includes("shiny") || low.includes("radieux") || low.includes("prime")) return 6;
  if (low.includes("double") || low.includes("quatre diamants")) return 5;
  if (low.includes("rare") || low.includes("trois diamants")) return 4;
  if (low.includes("peu") || low.includes("deux diamants")) return 2;
  if (low.includes("commune") || low.includes("un diamant")) return 1;
  return 3;
}

function priceRarityScore(card) {
  const value = cardValue(card);
  if (value >= 100) return 12;
  if (value >= 50) return 10;
  if (value >= 25) return 9;
  if (value >= 12) return 8;
  if (value >= 6) return 6;
  if (value >= 3) return 4;
  if (value >= 1.5) return 3;
  return 0;
}

function effectiveRarityScore(card) {
  if (!card) return 0;
  if (card._ers === undefined) card._ers = Math.max(rarityScore(card.rarity), priceRarityScore(card));
  return card._ers;
}

async function init() {
  ui.loading.textContent = "Chargement des données...";
  const response = await fetch(DATA_URL);
  if (!response.ok) throw new Error(`Dataset introuvable: ${response.status}`);
  state.data = await response.json();
  const setNames = new Map(state.data.collections.map((collection) => [collection.id, collection.displayName || collection.name]));
  state.data.cards.forEach((card) => {
    if (!card.setName) card.setName = setNames.get(card.setId) || card.setId;
    if (!card.currency) card.currency = "EUR";
    if (!card.category) card.category = "";
    state.cardsById.set(card.id, card);
    if (!state.cardsBySet.has(card.setId)) state.cardsBySet.set(card.setId, []);
    state.cardsBySet.get(card.setId).push(card);
    if (card.pullable) {
      if (!state.pullableCardsBySet.has(card.setId)) state.pullableCardsBySet.set(card.setId, []);
      state.pullableCardsBySet.get(card.setId).push(card);
    }
  });

  loadPlayerIdentity();
  await setupTabGuard();
  loadSave();
  state.selectedSet = pickDefaultCollection();
  renderInitialView();
  ui.loading.classList.add("hidden");
  window.requestAnimationFrame(() => renderBoosterRing());
  ui.openPack.disabled = false;
  ui.openTen.disabled = false;
  startIncomeLoop();
  showOfflineReport();
  if (state.recoveredCards) {
    showToast(`<strong>Ouverture récupérée</strong><span>${state.recoveredCards} carte(s) d'un booster pas fini ajoutée(s) à ton inventaire.</span>`);
    state.recoveredCards = 0;
    flushSave();
  }
  preloadInitialAssets();
  preloadRemainingAssets();
  registerServiceWorker();
  setupInstallPrompt();
  initAccount();
  runWhenIdle(() => refreshAh({ mine: true, browse: activeView() === "market" }), 1500);
  runWhenIdle(() => refreshFlip(), 2500);
}

function pickDefaultCollection() {
  return pricedCollections().filter((item) => isSetUnlocked(item)).sort((a, b) => {
    const scoreA = (a.pullable || a.images) * 3 + a.priced + a.cards;
    const scoreB = (b.pullable || b.images) * 3 + b.priced + b.cards;
    return scoreB - scoreA;
  })[0] || pricedCollections()[0] || state.data.collections[0];
}

function renderAll() {
  renderAdminPanel();
  renderPlayer();
  if (activeView() === "opener") window.requestAnimationFrame(() => renderBoosterRing());
  renderCollections();
  renderSelectedCollection();
  renderPack();
  renderBinder();
  renderFullCollection();
  renderUpgrade();
  renderRarityLab();
  renderTrade();
  renderSleeves();
  renderPrestige();
  renderAchievements({ force: activeView() === "achievements" });
  renderHistory();
  renderCasino();
}

function renderInitialView() {
  renderPlayer();
  renderCollections();
  renderSelectedCollection();
  renderPack({ skipHidden: true });
  runWhenIdle(() => {
    renderBinder();
    renderFullCollection();
    renderUpgrade();
    renderRarityLab();
    renderTrade();
    renderSleeves();
    renderPrestige();
    renderAchievements({ force: activeView() === "achievements" });
    renderHistory();
    renderCasino();
  }, 120);
}

function runWhenIdle(callback, delay = 90) {
  if (window.requestIdleCallback) {
    window.requestIdleCallback(callback, { timeout: 650 });
    return;
  }
  window.setTimeout(callback, delay);
}

function refreshHeavyViews(options = {}) {
  touchBinder();
  saveGame();
  if (state.heavyRefreshQueued) {
    if (!options.skipSelectedCollection) state.heavyRefreshSelected = true;
    return;
  }
  state.heavyRefreshQueued = true;
  state.heavyRefreshSelected = !options.skipSelectedCollection;
  runWhenIdle(() => {
    state.heavyRefreshQueued = false;
    renderActiveView();
    if (state.heavyRefreshSelected) renderSelectedCollection({ skipPossibleCards: true });
    state.heavyRefreshSelected = false;
  });
}

function renderActiveView(view = activeView()) {
  if (view === "opener") renderBoosterRing();
  if (view === "history") renderHistory();
  if (view === "inventory") renderBinder();
  if (view === "collection") renderFullCollection();
  if (view === "upgrade") renderUpgrade();
  if (view === "rarityLab") renderRarityLab();
  if (view === "trade") renderTrade();
  if (view === "market") {
    renderAh();
    refreshAh({ browse: true, mine: true });
  }
  if (view === "sleeve") {
    renderSleeves();

  }
  if (view === "mutation") renderMutations();
  if (view === "prestige") renderPrestigeView();
  if (view === "dungeon") renderDungeons();
  if (view === "events") renderEvents();
  if (view === "achievements") renderAchievements({ force: true });
  if (view === "profile") renderProfile();
  if (view === "leaderboard") loadBoard();
  if (view === "sets") renderCollections();
  if (view === "casino") renderCasino();
  if (view === "top") renderTop();
  if (view === "flip") {
    renderFlip();
    refreshFlip();
  }
  if (view === "loto") {
    document.querySelector('[data-view="loto"]')?.classList.remove("has-news");
    renderLoto();
    refreshLoto();
  }
}

function renderPlayer() {
  const next = xpForLevel(state.level + 1) - xpForLevel(state.level);
  const current = state.xp - xpForLevel(state.level);
  ui.playerLevel.textContent = state.level;
  const atMax = state.level >= maxLevelCap();
  ui.playerXp.textContent = atMax ? next : Math.min(next, Math.max(0, current));
  ui.nextXp.textContent = next;
  renderCoins();
  const avatarKey = `${state.profileAvatar}:${state.profileAvatar === "set" ? state.selectedSet?.id : ""}`;
  if (ui.profileAvatar && ui.profileAvatar.dataset.key !== avatarKey) {
    ui.profileAvatar.dataset.key = avatarKey;
    const setLogo = state.selectedSet?.logo || state.selectedSet?.symbol || "";
    const usingImage = state.profileAvatar === "brand" || (state.profileAvatar === "set" && Boolean(setLogo));
    ui.profileAvatar.classList.toggle("avatar-image", usingImage);
    if (state.profileAvatar === "brand") {
      ui.profileAvatar.innerHTML = `<img src="brand-logo.png" alt="Avatar logo TCG" />`;
    } else if (state.profileAvatar === "set" && setLogo) {
      ui.profileAvatar.innerHTML = `<img src="${escapeAttr(setLogo)}" alt="Avatar série" />`;
    } else {
      ui.profileAvatar.textContent = "P";
    }
  }
  renderPrestigeTab();
}

function renderPrestigeTab() {
  updatePrestigeTabs();
}

function legacyRenderPrestigeTab() {
  const tab = [...ui.tabs].find((item) => item.dataset.view === "prestige");
  if (!tab) return;
  const unlocked = state.level >= maxLevelCap();
  tab.disabled = !unlocked;
  tab.classList.toggle("locked", !unlocked);
  tab.textContent = "Prestige";
  tab.title = unlocked ? "Prestige disponible" : "Niveau 50 requis";
}

function renderCollections() {
  const query = normalize(state.collectionFilter);
  let collections = pricedCollections().filter((item) => normalize(item.displayName || item.name).includes(query) || normalize(item.id).includes(query));
  if (ui.setCount) ui.setCount.textContent = `${unlockedCollectionsCount()}/${pricedCollections().length}`;
  const sort = ui.sortCollections.value || "unlocked";
  collections.sort((a, b) => {
    const priceA = boosterCost(a);
    const priceB = boosterCost(b);
    if (sort === "priceAsc") return priceA - priceB || a.name.localeCompare(b.name, "fr");
    if (sort === "priceDesc") return priceB - priceA || a.name.localeCompare(b.name, "fr");
    if (sort === "owned") return ownedInSet(b.id) / Math.max(1, b.cards) - ownedInSet(a.id) / Math.max(1, a.cards);
    if (sort === "unlocked") return unlockRank(a) - unlockRank(b) || a.name.localeCompare(b.name, "fr");
    if (sort === "cards") return b.cards - a.cards;
    return a.name.localeCompare(b.name, "fr");
  });

  ui.collectionList.innerHTML = collections.map((item) => {
    const active = item.id === state.selectedSet?.id ? "active" : "";
    const logo = item.logo || item.symbol || "";
    const locked = !isSetUnlocked(item);
    return `
      <button class="collection-card ${active} ${locked ? "locked" : ""}" type="button" data-set="${item.id}" ${locked ? "aria-disabled=\"true\"" : ""}>
        <span class="set-mark">${logo ? `<img src="${logo}" alt="" loading="lazy" />` : item.id.slice(0, 3).toUpperCase()}</span>
        <span class="set-copy">
          <strong>${item.displayName || item.name}</strong>
          <small>${locked ? `Débloqué : ${unlockLabel(item)}` : `${ownedInSet(item.id)}/${item.cards} obtenues`}</small>
        </span>
        <em>${locked ? unlockLabel(item) : boosterPriceLabel(item)}</em>
      </button>
    `;
  }).join("");
}

function renderSelectedCollection(options = {}) {
  ringRefreshSoon();
  const set = state.selectedSet;
  const cards = state.cardsBySet.get(set.id) || [];
  const pullable = state.pullableCardsBySet.get(set.id) || [];
  const cost = effectiveBoosterCost(set);
  const setStats = statsForSet(set.id);
  ui.setMeta.textContent = `${ownedInSet(set.id)}/${cards.length} collection • ${unlockLabel(set)} • booster ${boosterPriceLabel(set)}`;
  ui.setTitle.textContent = set.displayName || set.name;
  ui.packSet.textContent = "";
  ui.packArt.style.setProperty("--pack-hue", `${hashHue(set.id)}deg`);
  const logo = set.logo || set.symbol || "";
  ui.packArt.dataset.hasLogo = logo ? "true" : "false";
  ui.packArt.style.setProperty("--set-logo", logo ? `url("${logo}")` : "none");
  if (ui.packLogo) {
    ui.packLogo.src = logo || "";
    ui.packLogo.hidden = !logo;
  }
  ui.packsOpened.textContent = `${setStats.opened}/${cards.length}`;
  ui.totalValue.textContent = money(setStats.value);
  ui.bestPull.textContent = setStats.best ? setStats.best.card?.name || setStats.best.name : "--";
  if (ui.packPrice) ui.packPrice.textContent = logo ? "" : boosterPriceLabel(set);
  if (ui.moneyError) ui.moneyError.textContent = "";
  renderSelectedCollectionButtons();

  if (ui.collectionProgress) ui.collectionProgress.textContent = `${ownedInSet(set.id)}/${cards.length}`;
  if (!options.skipPossibleCards) renderPossibleCards(pullable);
  else refreshPossibleOwned();
}

function renderPossibleCards(cards) {
  const sorted = (cards === state.pullableCardsBySet.get(state.selectedSet?.id) ? sortedPullableCards(state.selectedSet?.id) : [...cards]
    .sort((a, b) => maxPotentialValue(b) - maxPotentialValue(a) || effectiveRarityScore(b) - effectiveRarityScore(a))).slice(0, POSSIBLE_CARDS_LIMIT);
  ui.rarityRates.innerHTML = sorted.map((card) => `
    <div class="possible-cell">
    <button class="possible-card ${ownedCount(card.id) ? "" : "not-owned"}" type="button" data-card="${card.id}">
      <span class="possible-thumb">${thumbImageTag(card, "loading=\"eager\" decoding=\"async\"")}</span>
      <b>${ownedCount(card.id) || ""}</b>
      <em>${money(maxPotentialValue(card), card.currency)}</em>
    </button>
    ${wishButton(card.id)}
    </div>
  `).join("");
}

// Met a jour "possedee / grisee" et le nombre d'exemplaires sans recharger les images.
function refreshPossibleOwned() {
  ui.rarityRates?.querySelectorAll(".possible-card[data-card]").forEach((button) => {
    const count = ownedCount(button.dataset.card);
    button.classList.toggle("not-owned", !count);
    const badge = button.querySelector("b");
    if (badge) badge.textContent = count ? String(count) : "";
  });
}

const preloadedImages = new Set();

function preloadImage(url) {
  if (!url || preloadedImages.has(url)) return Promise.resolve();
  preloadedImages.add(url);
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = resolve;
    image.onerror = resolve;
    image.decoding = "async";
    image.src = url;
  });
}

const PERF_KEY = "tcg-evolutions-perf";
function isLowPerf() {
  return document.documentElement.classList.contains("low-perf");
}
function readPerfChoice() {
  try { return localStorage.getItem(PERF_KEY) || ""; } catch { return ""; }
}
function applyPerfMode(mode) {
  try { localStorage.setItem(PERF_KEY, mode); } catch {}
  document.documentElement.classList.toggle("low-perf", mode === "low");
  tilts.forEach((entry, el) => {
    el.style.removeProperty("transform");
    if (entry.glare) entry.glare.style.opacity = "0";
  });
  tilts.clear();
  renderPerfChip();
}
function renderPerfChip() {
  const chip = document.getElementById("perfButton");
  if (!chip) return;
  const low = isLowPerf();
  chip.classList.toggle("is-low", low);
  chip.title = "Changer le mode d'affichage";
  chip.innerHTML = `${icon("bolt")}<span>${low ? "Mode low perf" : "Mode normal"}</span>`;
}
function openPerfModal(firstLaunch = false) {
  const modal = document.getElementById("perfModal");
  if (!modal) return;
  const current = readPerfChoice() || "normal";
  modal.querySelector(".perf-intro").textContent = firstLaunch
    ? "Choisis comment le jeu tourne sur ton appareil. Tu pourras changer à tout moment avec le bouton sous ton profil."
    : "Change le mode d'affichage. Le choix est gardé sur cet appareil.";
  modal.querySelectorAll("[data-perf]").forEach((button) => button.classList.toggle("is-current", !firstLaunch && button.dataset.perf === current));
  modal.classList.remove("hidden");
}
function setupPerfMode() {
  const modal = document.getElementById("perfModal");
  document.getElementById("perfButton")?.addEventListener("click", () => openPerfModal(false));
  modal?.querySelectorAll("[data-perf]").forEach((button) => button.addEventListener("click", () => {
    applyPerfMode(button.dataset.perf);
    modal.classList.add("hidden");
  }));
  modal?.addEventListener("click", (event) => {
    if (event.target === modal) modal.classList.add("hidden");
  });
  renderPerfChip();
  if (!readPerfChoice()) openPerfModal(true);
}

function wait(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function preloadImages(urls, onProgress, concurrency = 12, pauseMs = 0) {
  const queue = [...new Set(urls.filter(Boolean))];
  let done = 0;
  let index = 0;
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (index < queue.length) {
      const url = queue[index++];
      await preloadImage(url);
      done += 1;
      if (done % 8 === 0 || done === queue.length) onProgress?.(done, queue.length);
      if (pauseMs > 0) await new Promise((resolve) => window.setTimeout(resolve, pauseMs));
    }
  });
  await Promise.all(workers);
}

function bestCardsForPreload(set) {
  return sortedPullableCards(set?.id);
}

function sortedPullableCards(setId) {
  if (!setId) return [];
  if (!state.sortedPullableCache) state.sortedPullableCache = new Map();
  if (!state.sortedPullableCache.has(setId)) {
    const pullable = state.pullableCardsBySet.get(setId) || [];
    state.sortedPullableCache.set(setId, [...pullable]
      .sort((a, b) => maxPotentialValue(b) - maxPotentialValue(a) || effectiveRarityScore(b) - effectiveRarityScore(a)));
  }
  return state.sortedPullableCache.get(setId);
}

function globalCardsForPreload() {
  const selectedId = state.selectedSet?.id;
  return [...state.data.cards].sort((a, b) => {
    const setBoost = (b.setId === selectedId ? 2 : 0) - (a.setId === selectedId ? 2 : 0);
    return setBoost || effectiveRarityScore(b) - effectiveRarityScore(a) || cardValue(b) - cardValue(a);
  });
}

function neighborSetsForPreload(set, radius = 3) {
  if (!set) return [];
  const collections = pricedCollections();
  const index = collections.findIndex((item) => item.id === set.id);
  if (index < 0) return [];
  return collections.slice(Math.max(0, index - radius), index + radius + 1).filter((item) => item.id !== set.id);
}

async function preloadInitialAssets() {
  const set = state.selectedSet;
  const logoUrls = state.data.collections.flatMap((item) => [item.logo, item.symbol]).filter(Boolean);
  const selectedCards = bestCardsForPreload(set).slice(0, INITIAL_CARD_PRELOAD_LIMIT);
  const neighborCards = neighborSetsForPreload(set)
    .flatMap((item) => bestCardsForPreload(item).slice(0, 24));
  const globalCards = globalCardsForPreload().filter((card) => card.setId !== set?.id).slice(0, INITIAL_CARD_PRELOAD_LIMIT);
  const cardUrls = [...selectedCards, ...neighborCards, ...globalCards].map((card) => cardImage(card, THUMB_IMAGE_SIZE)).filter(Boolean);
  const urls = [...logoUrls, ...cardUrls];
  ui.loading.textContent = "Préchargement intensif des cartes...";
  const preload = preloadImages(urls, (done, total) => {
    ui.loading.textContent = `Préchargement des cartes ${done}/${total}`;
  }, 16);
  await Promise.race([
    preload,
    new Promise((resolve) => window.setTimeout(resolve, 4000))
  ]);
}

function preloadSetCards(set) {
  runWhenIdle(() => {
    const cards = [
      ...bestCardsForPreload(set),
      ...neighborSetsForPreload(set, 2).flatMap((item) => bestCardsForPreload(item).slice(0, 48))
    ];
    preloadImages(cards.map((card) => cardImage(card, THUMB_IMAGE_SIZE)).filter(Boolean), null, 3, 10);
  }, 30);
}

function preloadRevealPack(pack) {
  const urls = pack.flatMap((item) => [
    cardImage(item.card, DETAIL_IMAGE_SIZE),
    cardImage(item.card, THUMB_IMAGE_SIZE)
  ]).filter(Boolean);
  return preloadImages(urls, null, 8);
}

function preloadRemainingAssets() {
  runWhenIdle(() => {
    preloadImages(globalCardsForPreload().slice(0, 300).map((card) => cardImage(card, THUMB_IMAGE_SIZE)).filter(Boolean), null, 1, 160);
  }, 30000);
}

// Installation en appli (PWA) : bouton "Installer" sur Android/Chrome, mini-guide sur iPhone (Safari).
// Proposé une fois par semaine maximum, uniquement sur téléphone et hors mode appli.
function setupInstallPrompt() {
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true;
  if (standalone) return;
  const KEY = "tcg-evolutions-install-later";
  const snoozed = () => {
    try { return Date.now() - Number(localStorage.getItem(KEY) || 0) < 7 * 86400000; } catch { return false; }
  };
  const isPhone = window.matchMedia?.("(max-width: 760px)").matches || /Android|iPhone|iPad/i.test(navigator.userAgent);
  const isIos = /iPhone|iPad|iPod/i.test(navigator.userAgent) && !/CriOS|FxiOS/i.test(navigator.userAgent);
  let deferred = null;
  const show = (ios) => {
    if (snoozed() || !isPhone || document.querySelector(".install-banner")) return;
    const bar = document.createElement("div");
    bar.className = "install-banner";
    bar.setAttribute("role", "dialog");
    bar.setAttribute("aria-label", "Installer l'appli");
    bar.innerHTML = `<img src="icons/icon-192.png" alt="" width="40" height="40" />
      <div><strong>Installe TCG Evolutions</strong><span>${ios ? "Touche <b>Partager</b> puis <b>Sur l'écran d'accueil</b>." : "Plein écran, plus rapide, comme une vraie appli."}</span></div>
      ${ios ? "" : '<button type="button" data-install-go>Installer</button>'}
      <button type="button" data-install-later aria-label="Plus tard">✕</button>`;
    document.body.appendChild(bar);
    bar.addEventListener("click", async (event) => {
      if (event.target.closest("[data-install-later]")) {
        try { localStorage.setItem(KEY, String(Date.now())); } catch {}
        bar.remove();
      } else if (event.target.closest("[data-install-go]") && deferred) {
        deferred.prompt();
        const choice = await deferred.userChoice.catch(() => null);
        deferred = null;
        if (choice?.outcome !== "accepted") try { localStorage.setItem(KEY, String(Date.now())); } catch {}
        bar.remove();
      }
    });
  };
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferred = event;
    window.setTimeout(() => show(false), 4000);
  });
  window.addEventListener("appinstalled", () => document.querySelector(".install-banner")?.remove());
  if (isIos) window.setTimeout(() => show(true), 8000);
}

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  // Plus de rechargement automatique quand une nouvelle version sort: la partie se sauvegarde toute seule,
  // la nouvelle version s'applique simplement a la prochaine ouverture du jeu. On previent juste le joueur.
  navigator.serviceWorker.register("sw.js").then((registration) => {
    window.setInterval(() => registration.update().catch(() => {}), 120000);
    registration.addEventListener("updatefound", () => {
      const worker = registration.installing;
      if (!worker || !navigator.serviceWorker.controller) return;
      worker.addEventListener("statechange", () => {
        if (worker.state !== "installed" && worker.state !== "activated") return;
        if (state.updateNoticeShown) return;
        state.updateNoticeShown = true;
        showToast("<strong>Nouvelle version disponible</strong><span>Elle s'appliquera à ta prochaine ouverture du jeu. Ta partie est sauvegardée.</span>", { duration: 7000 });
      });
    });
  }).catch((error) => console.warn("Cache offline indisponible", error));
}

function dynamicDropRate(card) {
  const cards = state.pullableCardsBySet.get(card.setId) || [];
  const slots = boosterSlots(cards).filter((slot) => slotChanceForCard(card, cards, slot) > 0);
  if (!slots.length) return chanceInPool(card, slotFallbackPool(cards, "rare"));
  const missChance = slots.reduce((chance, slot) => {
    const single = Math.min(99.9, slotChanceForCard(card, cards, slot)) / 100;
    return chance * Math.pow(Math.max(0, 1 - single), slot.count);
  }, 1);
  return (1 - missChance) * 100;
}

function slotChanceForCard(card, cards, slot) {
  if (slot.choices) {
    return effectiveSlotChoices(slot, cards).reduce((sum, choice) => {
      const activePool = strictPoolForSlotGroup(cards, choice.group);
      if (!activePool.some((item) => item.id === card.id)) return sum;
      return sum + choice.rate * chanceInPool(card, activePool);
    }, 0);
  }
  const activePool = poolForSlotGroup(cards, slot.group);
  return activePool.some((item) => item.id === card.id) ? chanceInPool(card, activePool) : 0;
}

function boosterCost(set) {
  if (!set?.id) return 0;
  return memoStatic(`cost:${set.id}`, () => {
    const cards = state.pullableCardsBySet.get(set.id) || [];
    if (!cards.length) return 0;
    // packValue = valeur moyenne simulee (tools/simulate_pack_values.mjs), plus fiable que l'estimation.
    const simulated = Number(collectionById(set.id)?.packValue);
    const expected = simulated > 0 ? simulated : estimatePackValue(set.id);
    if (!Number.isFinite(expected) || expected <= 0) return 0;
    return Math.max(1, Math.round((expected * BOOSTER_PRICE_EV_RATIO) * 100) / 100);
  });
}

function pricedCollections() {
  if (!state.data) return [];
  return memoStatic("priced", () => state.data.collections.filter((collection) => boosterCost(collection) > 0 && hasEnoughImages(collection)));
}

function unlockedCollectionsCount() {
  return pricedCollections().filter((collection) => isSetUnlocked(collection)).length;
}

function playableCards() {
  if (!state.data) return [];
  return memoStatic("playable", () => {
    const setIds = new Set(pricedCollections().map((collection) => collection.id));
    return state.data.cards.filter((card) => card.pullable && setIds.has(card.setId));
  });
}

function playableIds() {
  return memoStatic("playableIds", () => new Set(playableCards().map((card) => card.id)));
}

function playableCardsCount() {
  return playableCards().length;
}

function ownedPlayableCardsCount() {
  return memoBinder("ownedPlayable", () => {
    const ids = playableIds();
    let count = 0;
    for (const id of state.binder.keys()) {
      if (ids.has(id)) count += 1;
    }
    return count;
  });
}

function hasEnoughImages(collection) {
  const total = Number(collection.cards) || (state.cardsBySet.get(collection.id) || []).length;
  if (!total) return false;
  const declaredImages = Number(collection.images);
  if (Number.isFinite(declaredImages)) return declaredImages / total >= MIN_COLLECTION_IMAGE_COVERAGE;
  const cards = state.cardsBySet.get(collection.id) || [];
  const imageCount = cards.filter((card) => card.image || (card.setId && card.localId)).length;
  return imageCount / total >= MIN_COLLECTION_IMAGE_COVERAGE;
}

function cheapestCollection() {
  return pricedCollections()
    .filter((collection) => isSetUnlocked(collection))
    .sort((a, b) => boosterCost(a) - boosterCost(b) || a.name.localeCompare(b.name, "fr"))[0] || null;
}

function isCheapestCollection(set) {
  const cheapest = cheapestCollection();
  return Boolean(cheapest && set?.id === cheapest.id);
}

function freeBoosterReadyIn() {
  return Math.max(0, (Number(state.lastFreeBoosterAt) || 0) + FREE_BOOSTER_COOLDOWN_MS - Date.now());
}

// Booster gratuit de secours sur la serie la moins chere: toujours gratuit quand on n'a plus
// de quoi le payer (on n'est jamais bloque), sinon 1 offert toutes les 10 min.
function isBroke() {
  const cheapest = cheapestCollection();
  return Boolean(cheapest) && state.coins < boosterCost(cheapest);
}

function isEmergencyFreeBooster(set) {
  return isCheapestCollection(set) && (isBroke() || freeBoosterReadyIn() === 0);
}

function formatCountdown(ms) {
  const total = Math.ceil(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function effectiveBoosterCost(set, times = 1) {
  if (!set) return 0;
  const freeCount = Math.min(times, freeBoosterCount(set.id));
  const emergencyCount = isEmergencyFreeBooster(set) ? Math.min(1, times - freeCount) : 0;
  const paidCount = Math.max(0, times - freeCount - emergencyCount);
  const discount = times >= 10 ? TEN_BOOSTER_DISCOUNT : 1;
  const permanentDiscount = 1 - economyBonus("boosterDiscount") / 100;
  const collectionDiscount = hasFullCollection() ? FULL_COLLECTION_BOOSTER_DISCOUNT : 1;
  return Math.round(boosterCost(set) * paidCount * discount * permanentDiscount * collectionDiscount * 100) / 100;
}

function boosterPriceLabel(set) {
  if (freeBoosterCount(set?.id) > 0) return `Gratuit x${freeBoosterCount(set.id)}`;
  return isEmergencyFreeBooster(set) ? "Gratuit" : money(effectiveBoosterCost(set));
}

function freeBoosterCount(setId) {
  return Number(state.freeBoosters.get(setId)) || 0;
}

function hasFullCollection() {
  const total = playableCardsCount();
  return total > 0 && ownedPlayableCardsCount() >= total;
}

function estimatePackValue(setId) {
  const cards = state.pullableCardsBySet.get(setId) || [];
  const slots = boosterSlots(cards);
  return slots.reduce((sum, slot) => {
    if (slot.choices) {
      const expected = effectiveSlotChoices(slot, cards).reduce((choiceSum, choice) => {
        const activePool = poolForSlotGroup(cards, choice.group);
        if (!activePool.length) return choiceSum;
        return choiceSum + (choice.rate || 0) * expectedValueForPool(activePool);
      }, 0);
      return sum + expected * slot.count;
    }
    const activePool = poolForSlotGroup(cards, slot.group);
    return sum + expectedValueForPool(activePool) * slot.count;
  }, 0);
}

function expectedValueForPool(pool) {
  const totalWeight = pool.reduce((total, card) => total + adjustedDropWeight(card), 0) || 1;
  return pool.reduce((total, card) => total + cardValue(card) * adjustedDropWeight(card) / totalWeight, 0);
}

function statsForSet(setId) {
  let opened = 0;
  let value = 0;
  let best = null;
  for (const entry of state.binder.values()) {
    if (entry.card.setId !== setId) continue;
    opened += 1;
    const bestItem = bestInventoryItem(entry);
    value += (entry.items || []).reduce((sum, item) => sum + itemFinalValue(item), 0) || itemFinalValue(bestItem) * entry.count;
    if (!best || itemFinalValue(bestItem) > itemFinalValue(best)) best = bestItem;
  }
  return { opened, value, best };
}

function recomputeSessionStats() {
  let value = 0;
  let best = null;
  for (const entry of state.binder.values()) {
    const bestItem = bestInventoryItem(entry);
    value += (entry.items || []).reduce((sum, item) => sum + itemFinalValue(item), 0) || itemFinalValue(bestItem) * entry.count;
    if (!best || itemFinalValue(bestItem) > itemFinalValue(best)) best = bestItem;
  }
  state.totalValue = value;
  state.best = best;
}

function renderSelectedCollectionButtons() {
  const set = state.selectedSet;
  if (!set) return;
  const pullable = state.pullableCardsBySet.get(set.id) || [];
  const cost = effectiveBoosterCost(set);
  const tenCost = effectiveBoosterCost(set, 10);
  const locked = !isSetUnlocked(set);
  const freeCount = freeBoosterCount(set.id);
  const waitMs = Math.max(0, (state.boosterCooldownUntil || 0) - Date.now());
  ui.openPack.disabled = pullable.length < 4 || locked;
  ui.openTen.disabled = pullable.length < 4 || state.revealQueue.length > 0 || locked;
  const emergency = isEmergencyFreeBooster(set);
  const cooldown = isCheapestCollection(set) && !emergency ? freeBoosterReadyIn() : 0;
  ui.openPack.textContent = locked
    ? unlockLabel(set, { long: true })
    : freeCount > 0 || emergency
      ? "Ouvrir gratuit"
      : `Ouvrir • ${money(cost)}`;
  if (ui.packPriceNote) {
    const parts = [`x10: ${tenCost === 0 ? "Gratuit" : money(tenCost)} (-${Math.round((1 - TEN_BOOSTER_DISCOUNT) * 100)}%)`];
    if (cooldown > 0) parts.push(`gratuit dans ${formatCountdown(cooldown)}`);
    ui.packPriceNote.textContent = parts.join(" • ");
  }
  // Pendant l'attente, les boutons restent cliquables quand un booster est en cours de revelation (ils font avancer).
  const revealing = state.revealPack.length > 0 || state.summaryMode;
  if (waitMs > 0 && !locked && !revealing) {
    ui.openPack.disabled = true;
    ui.openTen.disabled = true;
    ui.openPack.textContent = "Patiente…";
    ui.openTen.textContent = "x10 • patiente…";
    window.clearTimeout(state.boosterCooldownTimer);
    state.boosterCooldownTimer = window.setTimeout(renderSelectedCollectionButtons, Math.min(1000, waitMs));
    return;
  }
  ui.openTen.textContent = locked ? "x10 verrouillé" : tenCost === 0 ? "Ouvrir x10 gratuit" : freeCount > 0 ? `Ouvrir x10 (${freeCount} gratuit${freeCount > 1 ? "s" : ""})` : "Ouvrir x10";
}

function estimateRarityRate(cards, rarity) {
  const total = cards.reduce((sum, card) => sum + card.dropWeight, 0) || 1;
  const rarityTotal = cards.filter((card) => card.rarity === rarity).reduce((sum, card) => sum + card.dropWeight, 0);
  return rarityTotal / total * 100;
}

function renderPack(options = {}) {
  const opening = state.lastPack.length > 0 || state.revealPack.length > 0 || state.summaryMode;
  if (!opening) recomputeSessionStats();
  document.body.classList.toggle("is-opening", opening);
  const revealed = state.lastPack.map((item, index) => renderPullCard(item, {
    count: item.count,
    pullRate: item.pullRate,
    index
  })).join("");
  const hidden = state.revealQueue.map((_, index) => `
    <article class="pack-slot" aria-label="Carte ${state.lastPack.length + index + 1} cachée">
      <span>${state.lastPack.length + index + 1}</span>
    </article>
  `).join("");
  ui.packResults.innerHTML = revealed || hidden ? revealed + hidden : `<p class="empty">Ton dernier tirage ira dans l'historique.</p>`;
  const packTotal = state.lastPack.reduce((sum, item) => sum + itemFinalValue(item), 0);
  ui.packValue.textContent = money(packTotal);
  const setStats = statsForSet(state.selectedSet.id);
  ui.packsOpened.textContent = `${setStats.opened}/${(state.cardsBySet.get(state.selectedSet.id) || []).length}`;
  ui.totalValue.textContent = money(packTotal);
  ui.bestPull.textContent = setStats.best ? setStats.best.card?.name || setStats.best.name : "--";
  ui.openTen.disabled = state.revealQueue.length > 0;
  renderSelectedCollectionButtons();
  if (!opening && !options.skipHidden) {
    renderHistory();
    renderBinder();
  }
}

function renderBinder() {
  if (!ui.binderGrid || (activeView() !== "inventory" && ui.binderGrid.childElementCount)) {
    state.binderDirty = true;
    return;
  }
  state.binderDirty = false;
  const filtered = filteredBinderEntries().sort((a, b) => Number(isFav(b.card.id)) - Number(isFav(a.card.id)) || compareBinderEntries(a, b));
  const sellable = filtered.reduce((sum, entry) => sum + sellableInventoryItems(entry).length, 0);
  const sellableValue = filtered.reduce((sum, entry) => sum + duplicateSellValueForEntry(entry), 0);
  if (ui.binderProgress) ui.binderProgress.textContent = `${ownedPlayableCardsCount()}/${playableCardsCount()} cartes`;
  if (ui.sellFilteredDupes) {
    ui.sellFilteredDupes.disabled = sellable <= 0;
    ui.sellFilteredDupes.textContent = sellable > 0 ? `Vendre ${sellable} doublon${sellable > 1 ? "s" : ""} • ${money(sellableValue)}` : "Aucun doublon filtré";
  }
  if (!ui.binderGrid) return;
  const visible = filtered.slice(0, INVENTORY_RENDER_LIMIT);
  const more = filtered.length > visible.length ? `<p class="empty grid-note">${filtered.length - visible.length} cartes masquées par optimisation. Affine les filtres.</p>` : "";
  ui.binderGrid.innerHTML = visible.length ? visible.map((entry) => renderOwnedCard(entry.card, entry.count)).join("") + more : `<p class="empty">Ouvre des boosters pour remplir ta collection.</p>`;
}

function compareBinderEntries(a, b) {
  const sort = state.cardSort || "rarity";
  if (sort === "duplicates") return b.count - a.count || effectiveRarityScore(b.card) - effectiveRarityScore(a.card) || a.card.name.localeCompare(b.card.name, "fr");
  if (sort === "priceAsc") return itemFinalValue(bestInventoryItem(a)) - itemFinalValue(bestInventoryItem(b)) || a.card.name.localeCompare(b.card.name, "fr");
  if (sort === "priceDesc") return itemFinalValue(bestInventoryItem(b)) - itemFinalValue(bestInventoryItem(a)) || a.card.name.localeCompare(b.card.name, "fr");
  if (sort === "type") return cardTypeLabel(a.card).localeCompare(cardTypeLabel(b.card), "fr") || a.card.name.localeCompare(b.card.name, "fr");
  if (sort === "name") return a.card.name.localeCompare(b.card.name, "fr");
  if (sort === "mutation") return entryMutationRank(b) - entryMutationRank(a) || itemFinalValue(bestInventoryItem(b)) - itemFinalValue(bestInventoryItem(a)) || a.card.name.localeCompare(b.card.name, "fr");
  return effectiveRarityScore(b.card) - effectiveRarityScore(a.card) || itemFinalValue(bestInventoryItem(b)) - itemFinalValue(bestInventoryItem(a));
}

function matchesCardTypeFilter(card) {
  const filter = state.cardTypeFilter;
  if (!filter) return true;
  const haystack = normalize([card.category, ...(card.types || [])].join(" "));
  if (filter === "dresseur") return normalize(card.category).includes("dresseur");
  if (filter === "energie") return normalize(card.category).includes("energie") || normalize(card.category).includes("energy");
  if (filter === "combat") return haystack.includes("combat") || haystack.includes("terre") || haystack.includes("fighting");
  if (filter === "electrique") return haystack.includes("electrique") || haystack.includes("lightning");
  if (filter === "obscurite") return haystack.includes("obscurite") || haystack.includes("dark");
  if (filter === "metal") return haystack.includes("metal");
  return haystack.includes(filter);
}

function matchesCardRarityFilter(card) {
  const filter = state.cardRarityFilter;
  if (!filter) return true;
  const rarity = normalize(card.rarity);
  if (filter === "common") return rarity.includes("commune") || rarity.includes("diamant");
  if (filter === "holo") return rarity.includes("holo") || rarity === "rare";
  if (filter === "v") return /\b(v|ex|gx)\b/.test(rarity) || rarity.includes("double");
  if (filter === "vmax") return rarity.includes("vmax") || rarity.includes("vstar");
  if (filter === "illustration") return rarity.includes("illustration") || rarity.includes("magnifique");
  if (filter === "rainbow") return rarity.includes("rainbow") || rarity.includes("arc") || rarity.includes("secret");
  if (filter === "hyper") return rarity.includes("hyper") || rarity.includes("gold") || rarity.includes("couronne");
  return true;
}

// Meilleure mutation possedee pour cette carte (-1 = aucune).
function entryMutationRank(entry) {
  const items = Array.isArray(entry?.items) ? entry.items : [];
  return items.reduce((best, item) => (item?.mutation && MUTATION_INDEX.has(item.mutation) ? Math.max(best, MUTATION_INDEX.get(item.mutation)) : best), -1);
}

function matchesMutationFilter(entry) {
  const filter = state.cardMutationFilter;
  if (!filter) return true;
  const hasMutation = (Array.isArray(entry.items) ? entry.items : []).some((item) => item?.mutation);
  if (filter === "any") return hasMutation;
  if (filter === "none") return !hasMutation;
  return (Array.isArray(entry.items) ? entry.items : []).some((item) => item?.mutation === filter);
}

function matchesDuplicateFilter(entry) {
  if (state.cardDuplicateFilter === "dupes") return entry.count > 1;
  if (state.cardDuplicateFilter === "single") return entry.count === 1;
  return true;
}

function cardTypeLabel(card) {
  if (Array.isArray(card.types) && card.types.length) return card.types.join(" / ");
  return card.category || "Autre";
}

// Dans la grille: juste l'etiquette de mutation (l'animation n'apparait qu'en ouvrant la carte, sinon ca rame).
function renderOwnedCard(card, count) {
  const entry = state.binder.get(card.id);
  const best = bestInventoryItem(entry);
  const fav = isFav(card.id);
  return `
    <button class="owned-card ${fav ? "is-fav" : ""}${best?.mutation ? ` has-tag mutc-${best.mutation}` : ""}" type="button" data-card="${card.id}">
      ${fav ? `<i class="fav-star" aria-label="Favori">★</i>` : ""}
      ${thumbImageTag(card)}
      ${best?.mutation ? mutationBadge(best, { short: true }) : ""}
      <b>x${count}</b>
    </button>
  `;
}

function renderDexCard(card) {
  const count = ownedCount(card.id);
  return `
    <button class="owned-card dex-card ${count ? "owned" : "missing"} ${isFav(card.id) ? "is-fav" : ""}" type="button" data-card="${card.id}">
      ${isFav(card.id) ? `<i class="fav-star" aria-label="Favori">★</i>` : ""}
      ${thumbImageTag(card)}
      <b>${count ? `x${count}` : ""}</b>
    </button>
  `;
}

function renderFullCollection() {
  if (!ui.fullCollectionGrid) return;
  if (!state.collectionSetId) return renderCollectionSeries();
  return renderCollectionSetCards();
}

function renderCollectionSeries() {
  const query = normalize(state.fullCollectionFilter);
  const matchingCards = query.length >= 2
    ? playableCards()
      .filter((card) => normalize(card.name).includes(query))
      .sort((a, b) => Number(isFav(b.id)) - Number(isFav(a.id)) || compareDexCards(a, b))
      .slice(0, COLLECTION_CARD_RENDER_LIMIT)
    : [];
  if (matchingCards.length) {
    if (ui.fullCollectionTitle) ui.fullCollectionTitle.textContent = "Recherche cartes";
    if (ui.fullCollectionProgress) ui.fullCollectionProgress.textContent = `${matchingCards.length} résultat${matchingCards.length > 1 ? "s" : ""}`;
    if (ui.collectionBack) ui.collectionBack.classList.add("hidden");
    if (ui.fullCollectionSearch) ui.fullCollectionSearch.placeholder = "Chercher une série ou une carte";
    ui.fullCollectionGrid.classList.remove("series-dex-grid");
    ui.fullCollectionGrid.classList.add("collection-card-grid");
    ui.fullCollectionGrid.innerHTML = matchingCards.map(renderDexCard).join("");
    return;
  }
  let collections = pricedCollections()
    .filter((set) => normalize(set.displayName || set.name).includes(query) || normalize(set.id).includes(query));
  collections.sort(compareCollectionDexSets);
  if (ui.fullCollectionTitle) ui.fullCollectionTitle.textContent = "Cartes à débloquer";
  if (ui.fullCollectionProgress) ui.fullCollectionProgress.textContent = `${ownedPlayableCardsCount()}/${playableCardsCount()}`;
  if (ui.collectionBack) ui.collectionBack.classList.add("hidden");
  if (ui.fullCollectionSearch) ui.fullCollectionSearch.placeholder = "Chercher une série ou une carte";
  ui.fullCollectionGrid.classList.remove("collection-card-grid");
  ui.fullCollectionGrid.classList.add("series-dex-grid");
  ui.fullCollectionGrid.innerHTML = collections.length ? collections.map(renderCollectionDexSet).join("") : `<p class="empty">Aucune série trouvée.</p>`;
}

function renderCollectionDexSet(set) {
  const cards = state.cardsBySet.get(set.id) || [];
  const logo = set.logo || set.symbol || "";
  const locked = !isSetUnlocked(set);
  return `
    <button class="collection-card dex-set-card ${locked ? "locked" : ""}" type="button" data-dex-set="${set.id}">
      <span class="set-mark">${logo ? `<img src="${logo}" alt="" loading="lazy" />` : set.id.slice(0, 3).toUpperCase()}</span>
      <span class="set-copy">
        <strong>${set.displayName || set.name}</strong>
        <small>${locked ? `Débloqué : ${unlockLabel(set)}` : `${ownedInSet(set.id)}/${cards.length} obtenues`}</small>
      </span>
      <em>${locked ? unlockLabel(set) : ""}</em>
    </button>
  `;
}

function compareCollectionDexSets(a, b) {
  const sort = state.fullCollectionSort || "level";
  if (sort === "owned") return ownedInSet(b.id) / Math.max(1, b.cards) - ownedInSet(a.id) / Math.max(1, a.cards);
  if (sort === "cards") return b.cards - a.cards;
  if (sort === "level") return unlockRank(a) - unlockRank(b) || a.name.localeCompare(b.name, "fr");
  return (a.displayName || a.name).localeCompare(b.displayName || b.name, "fr");
}

function renderCollectionSetCards() {
  const set = state.data.collections.find((collection) => collection.id === state.collectionSetId);
  if (!set) {
    state.collectionSetId = "";
    return renderCollectionSeries();
  }
  const query = normalize(state.fullCollectionFilter);
  const cards = (state.cardsBySet.get(set.id) || [])
    .filter((card) => normalize(card.name).includes(query) || normalize(card.rarity).includes(query))
    .sort((a, b) => Number(isFav(b.id)) - Number(isFav(a.id)) || compareDexCards(a, b));
  if (ui.fullCollectionTitle) ui.fullCollectionTitle.textContent = set.displayName || set.name;
  if (ui.fullCollectionProgress) ui.fullCollectionProgress.textContent = `${ownedInSet(set.id)}/${(state.cardsBySet.get(set.id) || []).length}`;
  if (ui.collectionBack) ui.collectionBack.classList.remove("hidden");
  if (ui.fullCollectionSearch) ui.fullCollectionSearch.placeholder = "Chercher une carte";
  ui.fullCollectionGrid.classList.remove("series-dex-grid");
  ui.fullCollectionGrid.classList.add("collection-card-grid");
  const visible = cards.slice(0, COLLECTION_CARD_RENDER_LIMIT);
  const more = cards.length > visible.length ? `<p class="empty grid-note">${cards.length - visible.length} cartes masquées par optimisation. Affine la recherche.</p>` : "";
  ui.fullCollectionGrid.innerHTML = visible.length ? visible.map(renderDexCard).join("") + more : `<p class="empty">Aucune carte trouvée.</p>`;
}

function compareDexCards(a, b) {
  const sort = state.fullCollectionSort || "rarity";
  if (sort === "missing") return Boolean(ownedCount(a.id)) - Boolean(ownedCount(b.id)) || compareRarity(b, a);
  if (sort === "owned") return Boolean(ownedCount(b.id)) - Boolean(ownedCount(a.id)) || compareRarity(b, a);
  if (sort === "type") return cardTypeLabel(a).localeCompare(cardTypeLabel(b), "fr") || a.name.localeCompare(b.name, "fr");
  if (sort === "priceDesc") return cardValue(b) - cardValue(a) || a.name.localeCompare(b.name, "fr");
  if (sort === "name") return a.name.localeCompare(b.name, "fr");
  return effectiveRarityScore(b) - effectiveRarityScore(a) || cardValue(b) - cardValue(a);
}

/* ----- v100 Effets au tap sur une carte (encre, lames, eclat, particules par rarete). WAAPI: marche en basse perf. ----- */
const CFX_THEMES = {
  ink: { colors: ["#7fb6ff", "#ffffff", "#2f6bff"], shape: "spark", ink: "#0a1440" },
  violet: { colors: ["#c99bff", "#ffffff", "#7b3fe4"], shape: "spark", ink: "#1a0638" },
  diamond: { colors: ["#e9fbff", "#8fe8ff", "#5fb8ff", "#ffffff"], shape: "diamond", ink: "#062a44" },
  gold: { colors: ["#fff3b0", "#ffd84d", "#f0a020", "#ffffff"], shape: "coin", ink: "#3a2200" },
  ember: { colors: ["#ffe08a", "#ff8a2a", "#ff3b1f", "#b3120a"], shape: "ember", ink: "#2a0400" },
  cosmic: { colors: ["#ffffff", "#c9a6ff", "#6b8cff", "#ff8ae2"], shape: "star", ink: "#05021a" },
  prism: { colors: ["#ff5a7a", "#ffd84d", "#59f0a0", "#5ac8ff", "#b07bff"], shape: "shard", ink: "#120024" },
  toxic: { colors: ["#c8ff5a", "#59f0a0", "#1fd16b", "#ffffff"], shape: "square", ink: "#021a0a" },
  holy: { colors: ["#ffffff", "#fff6c2", "#ffd84d"], shape: "star", ink: "#2a2000" },
  blood: { colors: ["#ff3355", "#b3001e", "#5a0010", "#ffb3c0"], shape: "ember", ink: "#1a0006" }
};
const CFX_MUTATION_THEME = {
  diamond: "diamond", crystal: "diamond", gold: "gold", lava: "ember", bloodrot: "blood", candy: "prism", rainbow: "prism",
  galaxy: "cosmic", eclipse: "cosmic", phantom: "cosmic", cursed: "blood", yinyang: "cosmic", radioactive: "toxic",
  hacker: "toxic", cyber: "toxic", divine: "holy"
};

function cardFxTheme(card, item) {
  if (item?.mutation && CFX_MUTATION_THEME[item.mutation]) return item.mutation === "diamond" || item.mutation === "crystal" ? "diamond" : CFX_MUTATION_THEME[item.mutation];
  const rarity = normalize(card?.rarity);
  if (rarity.includes("diamant")) return "diamond";
  if (rarity.includes("couronne")) return "gold";
  const tier = effectiveRarityScore(card);
  if (tier >= 11) return "prism";
  if (tier >= 8) return "gold";
  if (tier >= 6) return "cosmic";
  if (tier >= 4) return "violet";
  return "ink";
}

function cfxShape(shape, color) {
  const el = document.createElement("i");
  el.className = `cfx-p cfx-${shape}`;
  el.style.setProperty("--c", color);
  return el;
}

function cardTapFx(art, event, options = {}) {
  if (!art || !document.body.contains(art)) return;
  const card = state.cardsById.get(state.modalCardId);
  const items = sortedInventoryItems(state.binder.get(state.modalCardId));
  const item = items[state.modalItemIndex] || null;
  if (!item?.mutation) return; // effets reserves aux cartes mutees
  const themeId = cardFxTheme(card, item);
  const theme = CFX_THEMES[themeId];
  const tier = Math.max(effectiveRarityScore(card), item?.mutation ? 9 : 0);
  const power = Math.min(1, 0.35 + tier / 14);
  const low = isLowPerf();
  const rect = art.getBoundingClientRect();
  const x = event?.clientX ?? rect.left + rect.width / 2;
  const y = event?.clientY ?? rect.top + rect.height * 0.45;
  const lx = x - rect.left;
  const ly = y - rect.top;
  document.querySelectorAll(".cfx").forEach((old, i, all) => { if (all.length - i > 1) old.remove(); });

  // 1) La carte encaisse le coup: s'incline vers le point touche, s'ecrase puis rebondit.
  const tiltX = ((ly / rect.height) - 0.5) * -22;
  const tiltY = ((lx / rect.width) - 0.5) * 22;
  art.animate([
    { transform: "perspective(900px) rotateX(0) rotateY(0) scale(1)", filter: "brightness(1)" },
    { transform: `perspective(900px) rotateX(${tiltX}deg) rotateY(${tiltY}deg) scale(.93)`, filter: "brightness(1.6) contrast(1.15)", offset: 0.14 },
    { transform: `perspective(900px) rotateX(${-tiltX * 0.4}deg) rotateY(${-tiltY * 0.4}deg) scale(1.05)`, filter: "brightness(1.15)", offset: 0.42 },
    { transform: `perspective(900px) rotateX(${tiltX * 0.12}deg) rotateY(${tiltY * 0.12}deg) scale(.995)`, offset: 0.7 },
    { transform: "perspective(900px) rotateX(0) rotateY(0) scale(1)", filter: "brightness(1)" }
  ], { duration: options.intro ? 900 : 760, easing: "cubic-bezier(.2,.8,.2,1)" });

  const layer = document.createElement("div");
  layer.className = `cfx cfx-theme-${themeId}`;
  layer.style.cssText = `--ink:${theme.ink};--c1:${theme.colors[0]};--c2:${theme.colors[1]};--c3:${theme.colors[2]};left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px`;
  const add = (cls, css = "") => {
    const el = document.createElement("div");
    el.className = cls;
    if (css) el.style.cssText = css;
    layer.append(el);
    return el;
  };

  // 2) Reflet qui balaie la carte (clippe a la carte)
  const clip = add("cfx-clip");
  const shine = document.createElement("div");
  shine.className = "cfx-shine";
  clip.append(shine);
  shine.animate([{ transform: "translateX(-120%) skewX(-18deg)", opacity: 0 }, { opacity: 1, offset: 0.2 }, { transform: "translateX(220%) skewX(-18deg)", opacity: 0 }], { duration: 750, delay: 90, easing: "cubic-bezier(.3,.6,.2,1)", fill: "both" });
  const tint = document.createElement("div");
  tint.className = "cfx-tint";
  tint.style.background = `radial-gradient(circle at ${lx}px ${ly}px, rgba(255,255,255,.85), ${theme.colors[1]}66 18%, transparent 55%)`;
  clip.append(tint);
  tint.animate([{ opacity: 0 }, { opacity: 1, offset: 0.12 }, { opacity: 0 }], { duration: 520, easing: "ease-out", fill: "both" });

  // 3) Eclaboussure d'encre au point d'impact
  const ink = add("cfx-ink", `left:${lx}px;top:${ly}px`);
  ink.animate([
    { transform: "translate(-50%,-50%) scale(.1) rotate(0deg)", opacity: 0.95 },
    { transform: "translate(-50%,-50%) scale(1) rotate(25deg)", opacity: 0.75, offset: 0.35 },
    { transform: "translate(-50%,-50%) scale(1.25) rotate(35deg)", opacity: 0 }
  ], { duration: 900, easing: "cubic-bezier(.1,.8,.2,1)", fill: "both" });

  // 4) Coups de lame: traits fins qui traversent le point, avec trainee d'encre
  const slashCount = tier >= 8 ? 3 : 2;
  const base = -35 + Math.random() * 20;
  for (let i = 0; i < slashCount; i += 1) {
    const angle = base + (i === 0 ? 0 : i === 1 ? 72 + Math.random() * 16 : -60 + Math.random() * 10);
    const len = Math.hypot(rect.width, rect.height) * (1.05 + power * 0.35);
    const wrap = add("cfx-slash-wrap", `left:${lx}px;top:${ly}px;width:${len}px;transform:translate(-50%,-50%) rotate(${angle}deg)`);
    const trail = document.createElement("div");
    trail.className = "cfx-slash-ink";
    const blade = document.createElement("div");
    blade.className = "cfx-slash";
    wrap.append(trail, blade);
    const delay = 40 + i * 110;
    const kf = [
      { clipPath: "inset(0 100% 0 0)", opacity: 1 },
      { clipPath: "inset(0 0 0 0)", opacity: 1, offset: 0.28 },
      { clipPath: "inset(0 0 0 100%)", opacity: 0.2 }
    ];
    blade.animate(kf, { duration: 520, delay, easing: "cubic-bezier(.7,0,.2,1)", fill: "both" });
    trail.animate([
      { clipPath: "inset(0 100% 0 0)", opacity: 0.9, transform: "scaleY(.4)" },
      { clipPath: "inset(0 0 0 0)", opacity: 0.85, transform: "scaleY(1)", offset: 0.25 },
      { clipPath: "inset(0 0 0 0)", opacity: 0, transform: "scaleY(2.2)" }
    ], { duration: 820, delay: delay + 30, easing: "ease-out", fill: "both" });
  }

  // 5) Onde de choc + flash
  const ring = add("cfx-ring", `left:${lx}px;top:${ly}px`);
  ring.animate([{ transform: "translate(-50%,-50%) scale(.05)", opacity: 1, borderWidth: "10px" }, { transform: "translate(-50%,-50%) scale(1)", opacity: 0, borderWidth: "1px" }], { duration: 650, delay: 60, easing: "cubic-bezier(.1,.7,.3,1)", fill: "both" });
  if (tier >= 6) {
    const ring2 = add("cfx-ring is-second", `left:${lx}px;top:${ly}px`);
    ring2.animate([{ transform: "translate(-50%,-50%) scale(.05)", opacity: 0.9 }, { transform: "translate(-50%,-50%) scale(1.45)", opacity: 0 }], { duration: 850, delay: 200, easing: "cubic-bezier(.1,.7,.3,1)", fill: "both" });
  }

  // 6) Particules selon la rarete (diamants, pieces, braises, etoiles, eclats...)
  const count = Math.round((low ? 10 : 16) + power * (low ? 10 : 22));
  for (let i = 0; i < count; i += 1) {
    const p = cfxShape(theme.shape, theme.colors[i % theme.colors.length]);
    const size = (theme.shape === "diamond" || theme.shape === "shard" ? 10 : 7) + Math.random() * (8 + power * 10);
    p.style.cssText += `;left:${lx}px;top:${ly}px;width:${size}px;height:${theme.shape === "diamond" ? size * 1.35 : size}px`;
    layer.append(p);
    const a = Math.random() * Math.PI * 2;
    const dist = 70 + Math.random() * (110 + power * 150);
    const dx = Math.cos(a) * dist;
    const dy = Math.sin(a) * dist;
    const spin = (Math.random() - 0.5) * 720;
    const gravity = theme.shape === "ember" ? -60 - Math.random() * 60 : 40 + Math.random() * 70;
    p.animate([
      { transform: "translate(-50%,-50%) scale(0) rotate(0deg)", opacity: 1 },
      { transform: `translate(calc(-50% + ${dx * 0.7}px), calc(-50% + ${dy * 0.7}px)) scale(1.15) rotate(${spin * 0.6}deg)`, opacity: 1, offset: 0.4 },
      { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy + gravity}px)) scale(.2) rotate(${spin}deg)`, opacity: 0 }
    ], { duration: 700 + Math.random() * 650, delay: 60 + Math.random() * 140, easing: "cubic-bezier(.15,.75,.3,1)", fill: "both" });
  }

  document.body.append(layer);
  window.setTimeout(() => layer.remove(), 2000);
}

function showCardInfo(card, options = {}) {
  if (!ui.modalContent || !ui.cardModal) return;
  const count = ownedCount(card.id);
  const entry = state.binder.get(card.id);
  const items = sortedInventoryItems(entry);
  if (state.modalCardId !== card.id) {
    state.modalCardId = card.id;
    state.modalItemIndex = 0;
  }
  state.modalItemIndex = Math.max(0, Math.min(items.length - 1, state.modalItemIndex || 0));
  const selectedItem = items[state.modalItemIndex] || bestInventoryItem(entry) || { card, psa: "psa6" };
  const sellableItems = sellableInventoryItems(entry);
  const sellValue = entry ? duplicateSellValueForEntry(entry, 1) || duplicateSellValue(card) : duplicateSellValue(card);
  const selectedPsa = psaById(selectedItem.psa);
  const foil = selectedPsa.grade >= 7;
  const allowSell = options.allowSell !== false;
  const tradeAction = Boolean(options.tradeAction);
  const selectedUid = selectedItem.uid || "";
  const alreadyOffered = state.tradeSelected.includes(selectedUid);
  const canTrade = count > 0 && selectedUid && !alreadyOffered && state.tradeSelected.length < 3 && !isItemLocked(selectedUid);
  // Chance de tirer CETTE carte dans CE grade, par booster (5 decimales).
  const cardDrop = quickDropRate(card);
  const psaTotalWeight = PSA_GRADES.reduce((sum, grade) => sum + grade.dropRate, 0) || 1;
  const formatPsaDrop = (grade) => {
    const value = cardDrop * grade.dropRate / psaTotalWeight;
    if (!(value > 0)) return "--";
    return value < 0.00001 ? "<0,00001 %" : `${value.toLocaleString("fr-FR", { minimumFractionDigits: 5, maximumFractionDigits: 5 })} %`;
  };
  const psaRows = psaCompletionForCard(card.id).map((grade) => `
    <tr>
      <td>${grade.label}</td>
      <td class="psa-drop-cell" title="${grade.dropRate} % des cartes sortent en ${grade.label}">${formatPsaDrop(grade)}</td>
      <td><span class="psa-owned ${grade.owned ? "yes" : "no"}">${icon(grade.owned ? "check" : "cross")}</span></td>
    </tr>
  `).join("");
  const psaOwned = totalOwnedPsa();
  const psaTotal = totalPsaSlots();
  ui.modalContent.innerHTML = `
    <div class="modal-art detail-card-frame ${psaVisualClass(selectedItem)} ${foil ? "foil-card" : ""}${mutationClass(selectedItem)}">
      ${mutationFx(selectedItem)}
      ${items.length > 1 ? `<button class="card-copy-nav prev" type="button" data-card-copy-dir="-1" aria-label="Exemplaire précédent">‹</button>` : ""}
      ${imageTag(card)}
      ${items.length > 1 ? `<button class="card-copy-nav next" type="button" data-card-copy-dir="1" aria-label="Exemplaire suivant">›</button>` : ""}
    </div>
    <div class="modal-info">
      <h3>${card.name}</h3>
      <p>${card.rarity} • ${card.setName} #${card.localId || ""}</p>
      <div class="card-like-row">${favButton(card.id, { big: true })}${wishButton(card.id, { big: true })}</div>
      <strong>${money(itemFinalValue(selectedItem), card.currency)}</strong>
      <div class="card-modal-badges">
        <span>${selectedPsa.label}</span>
        ${selectedItem.mutation ? mutationBadge(selectedItem) : ""}
        <span>Potentiel Max ${money(maxPotentialValue(card), card.currency)}</span>
        ${items.length > 1 ? `<span>${state.modalItemIndex + 1}/${items.length} • tri prix ↓</span>` : ""}
      </div>
      ${tradeAction ? `
        <div class="sell-panel modal-sell-panel">
          <span>${count > 0 ? `Disponible: x${count}` : "Carte indisponible"}</span>
          <div class="sell-actions">
            <button type="button" data-add-trade-card="${escapeAttr(selectedUid)}" ${canTrade ? "" : "disabled"}>
              <b>${alreadyOffered ? "Déjà dans l'offre" : `Envoyer ${selectedPsa.label} en trade`}</b>
              <em>${canTrade ? "Ajouter à l'offre" : isItemLocked(selectedUid) ? "Carte en incubateur" : "Indisponible"}</em>
            </button>
          </div>
        </div>
      ` : count && allowSell ? `
        <div class="sell-panel modal-sell-panel">
          <span>Possédées: x${count}</span>
          ${sellableItems.length ? `
            <div class="sell-actions">
              <button type="button" data-sell-card="${card.id}" data-sell-count="1">
                <b>Vendre 1 double</b>
                <em>${money(sellValue)}</em>
              </button>
              <button type="button" data-sell-card="${card.id}" data-sell-count="all">
                <b>Vendre les doubles</b>
                <em>${money(entry ? duplicateSellValueForEntry(entry) : sellValue * (count - 1))}</em>
              </button>
            </div>
          ` : ""}
          ${selectedUid && count > 1 ? (() => {
            const busy = itemBusyInfo(selectedUid);
            const notes = [busy ? `${busy.label} : ${busy.warn}` : ""].filter(Boolean);
            return `
            <div class="sell-actions sell-one">
              <button type="button" class="sell-copy ${busy ? "is-risky" : ""}" data-sell-uid="${escapeAttr(selectedUid)}">
                <b>Vendre cet exemplaire (${selectedPsa.label})</b>
                <em>${money(quickSellValue(selectedItem))}</em>
              </button>
            </div>
            ${notes.length ? `<small class="sell-note">${notes.join(" ")}</small>` : ""}`;
          })() : count <= 1 ? `<small class="locked-sale">Exemplaire unique invendable</small>` : ""}
        </div>
      ` : count ? `
        <div class="sell-panel modal-sell-panel">
          <span>Possédées: x${count}</span>
          <small class="locked-sale">Carte consultable seulement</small>
        </div>
      ` : ""}
    </div>
    <aside class="psa-card-sheet">
      <div class="psa-sheet-head">
        <strong>Table PSA</strong>
        <span class="psa-wordmark" aria-hidden="true">PSA</span>
      </div>
      <table>
        <thead><tr><th>PSA</th><th>Drop / booster</th><th>Possédé</th></tr></thead>
        <tbody>${psaRows}</tbody>
      </table>
      <small>Collection ${psaOwned}/${psaTotal} PSA</small>
    </aside>
  `;
  const wasHidden = ui.cardModal.classList.contains("hidden");
  ui.cardModal.classList.remove("hidden");
  if (wasHidden) window.setTimeout(() => cardTapFx(ui.modalContent.querySelector(".modal-art"), null, { intro: true }), 140);
}

function quickDropRate(card) {
  const dynamic = dynamicDropRate(card);
  if (Number.isFinite(dynamic) && dynamic > 0) return dynamic;
  const stored = Number(card?.dropRate);
  return Number.isFinite(stored) && stored > 0 ? stored : 0;
}

function formatDropRate(value) {
  const safe = Number.isFinite(value) ? Math.max(0, value) : 0;
  return safe.toFixed(5);
}

function duplicateSellValue(card) {
  return Math.round(cardValue(card) * SELL_DUPLICATE_BONUS * 100) / 100;
}

function lockedItemUids() {
  const locked = new Set();
  (state.sleeves || []).forEach((slot) => {
    if (slot?.itemUid) locked.add(slot.itemUid);
  });
  (state.mutationLabs || []).forEach((lab) => {
    if (lab?.itemUid) locked.add(lab.itemUid);
  });
  (state.dungeons || []).forEach((run) => (run?.team || []).forEach((uid) => locked.add(uid)));
  return locked;
}

// Cartes occupees ailleurs qu'en incubateur (labo de mutation, expédition): interdites dans les incubateurs.
function busyOutsideSleeves() {
  const busy = new Set();
  (state.mutationLabs || []).forEach((lab) => {
    if (lab?.itemUid) busy.add(lab.itemUid);
  });
  (state.dungeons || []).forEach((run) => (run?.team || []).forEach((uid) => busy.add(uid)));
  return busy;
}

function isItemLocked(uid) {
  return Boolean(uid) && lockedItemUids().has(uid);
}

function quickSellValue(item) {
  return Math.round(itemFinalValue(item) * QUICK_SELL_RATE * 100) / 100;
}

function sellableInventoryItems(entry) {
  if (!entry || entry.count <= 1) return [];
  const locked = lockedItemUids();
  const items = sortedInventoryItems(entry);
  const byPsa = new Map();
  items.forEach((item) => {
    const psaId = psaById(item.psa).id;
    if (!byPsa.has(psaId)) byPsa.set(psaId, []);
    byPsa.get(psaId).push(item);
  });
  const sellable = [];
  byPsa.forEach((group) => {
    sellable.push(...group.slice(1).filter((item) => !locked.has(item.uid)));
  });
  return sellable.sort((a, b) => itemFinalValue(a) - itemFinalValue(b));
}

function duplicateSellValueForEntry(entry, amount = Infinity) {
  return sellableInventoryItems(entry).slice(0, amount).reduce((sum, item) => sum + quickSellValue(item), 0);
}

function removeItemsByUid(entry, uids) {
  if (!entry || !uids.size) return 0;
  if (!Array.isArray(entry.items) || !entry.items.length) entry.items = sortedInventoryItems(entry);
  const before = entry.items.length;
  entry.items = entry.items.filter((item) => !uids.has(item.uid));
  const removed = before - entry.items.length;
  entry.count = entry.items.length;
  if (entry.count <= 0) state.binder.delete(entry.card.id);
  else state.binder.set(entry.card.id, entry);
  touchBinder();
  return removed;
}

function sellCard(cardId, amount = 1) {
  const entry = state.binder.get(cardId);
  if (!entry) return;
  const sellable = sellableInventoryItems(entry);
  const count = amount === "all" ? sellable.length : Math.min(sellable.length, Number(amount) || 1);
  if (count <= 0) return;
  const saleItems = sellable.slice(0, count);
  const saleValue = saleItems.reduce((sum, item) => sum + quickSellValue(item), 0);
  removeItemsByUid(entry, new Set(saleItems.map((item) => item.uid)));
  addCoins(saleValue);
  renderPlayer();
  if (state.binder.has(cardId)) showCardInfo(entry.card);
  else ui.cardModal.classList.add("hidden");
  refreshHeavyViews();
}

// ---------- Vente d'un exemplaire precis (meme unique / occupe) ----------
// Economie: toujours QUICK_SELL_RATE (70 %) de la valeur, comme les doublons.
// Carte occupee: incubateur -> argent stocke encaisse avant; labo en cours -> mutation (et ses frais) perdue;
// expedition -> la carte quitte l'equipe et le bonus de l'expedition est recalcule sans elle.
function itemBusyInfo(uid) {
  if (!uid) return null;
  const sleeve = (state.sleeves || []).findIndex((slot) => slot?.itemUid === uid);
  if (sleeve >= 0) return { kind: "incubator", index: sleeve, label: `Incubateur ${sleeve + 1}`, warn: "L'argent stocké sera encaissé." };
  const lab = (state.mutationLabs || []).findIndex((entry) => entry?.itemUid === uid);
  if (lab >= 0) {
    const done = Boolean(state.mutationLabs[lab].result);
    return { kind: "lab", index: lab, label: `Labo ${lab + 1}`, warn: done ? "Le labo sera libéré." : "La mutation en cours sera perdue (frais non remboursés)." };
  }
  const run = (state.dungeons || []).findIndex((entry) => entry?.team?.includes(uid));
  if (run >= 0) return { kind: "expedition", index: run, label: `Expédition ${run + 1}`, warn: "L'expédition continue sans elle (bonus recalculé)." };
  if (state.tradeSelected.includes(uid)) return { kind: "trade", label: "Offre de trade", warn: "Elle sera retirée de l'offre." };
  return null;
}

function releaseBusyItem(uid) {
  const busy = itemBusyInfo(uid);
  if (!busy) return true;
  if (busy.kind === "trade") {
    if (localLiveConfirmed()) {
      showToast("<strong>Vente impossible</strong><span>Annule ta confirmation de trade avant de vendre cette carte.</span>");
      return false;
    }
    state.tradeSelected = state.tradeSelected.filter((entry) => entry !== uid);
    scheduleLiveOfferSync();
    return true;
  }
  if (busy.kind === "incubator") {
    accrueSleeveIncome(Date.now());
    const slot = state.sleeves[busy.index];
    const amount = Math.floor((Number(slot.stored) || 0) * 100) / 100;
    if (amount >= 0.01) {
      slot.stored = Math.max(0, slot.stored - amount);
      state.sleeveLifetimeEarned += amount;
      addCoins(amount);
    }
    slot.cardId = "";
    slot.itemUid = "";
    return true;
  }
  if (busy.kind === "lab") {
    Object.assign(state.mutationLabs[busy.index], { itemUid: "", target: "", endsAt: 0, result: null });
    return true;
  }
  if (busy.kind === "expedition") {
    const run = state.dungeons[busy.index];
    run.team = run.team.filter((entry) => entry !== uid);
    const set = collectionById(run.setId);
    const team = run.team.map(findInventoryItem).filter(Boolean);
    if (set) run.bonus = Math.min(Number(run.bonus) || 0, dungeonBonus(team, set, run.boosters));
    run.power = Math.round(dungeonTeamPower(team) * 100) / 100;
    return true;
  }
  return true;
}

function sellInventoryItem(uid) {
  const item = findInventoryItem(uid);
  if (!item) return 0;
  const entry = state.binder.get(item.card.id);
  if (!entry || entry.count <= 1) return 0; // le dernier exemplaire reste invendable
  if (!releaseBusyItem(uid)) return 0;
  const value = quickSellValue(item);
  removeItemsByUid(entry, new Set([uid]));
  addCoins(value);
  touchBinder();
  saveGame();
  renderPlayer();
  showToast(`<strong>Carte vendue</strong><span>${escapeAttr(item.card.name)} (${psaLabel(item)}) : <b>+${money(value)}</b></span>`, { kind: "income" });
  refreshHeavyViews();
  const view = activeView();
  if (view === "sleeves") renderSleeves();
  if (view === "mutation") renderMutations();
  if (view === "dungeon") renderDungeons();
  return value;
}

// Vente sensible (dernier exemplaire, favori, carte occupee): 2e clic pour confirmer.
function needsSellConfirm(item) {
  return Boolean(itemBusyInfo(item.uid)) || isFav(item.card.id);
}

function filteredBinderEntries() {
  const query = normalize(state.cardFilter);
  return [...state.binder.values()]
    .filter((entry) => !query || normalize(entry.card.name).includes(query) || normalize(entry.card.setName).includes(query))
    .filter((entry) => matchesCardTypeFilter(entry.card))
    .filter((entry) => matchesCardRarityFilter(entry.card))
    .filter((entry) => matchesDuplicateFilter(entry))
    .filter((entry) => matchesMutationFilter(entry));
}

function sellFilteredDuplicates() {
  let sold = 0;
  let total = 0;
  filteredBinderEntries().forEach((entry) => {
    const saleItems = sellableInventoryItems(entry);
    if (!saleItems.length) return;
    sold += saleItems.length;
    total += saleItems.reduce((sum, item) => sum + quickSellValue(item), 0);
    removeItemsByUid(entry, new Set(saleItems.map((item) => item.uid)));
  });
  if (!sold) return;
  addCoins(total);
  renderPlayer();
  if (ui.moneyError) ui.moneyError.textContent = `Vendu ${sold} doublon${sold > 1 ? "s" : ""}: +${money(total)}.`;
  refreshHeavyViews();
}

function addCoins(amount) {
  const value = Math.round((Number(amount) || 0) * 100) / 100;
  if (!Number.isFinite(value) || value === 0) return;
  state.coins = Math.max(0, Math.round((state.coins + value) * 100) / 100);
  queueCoinBurst(value);
}

function queueCoinBurst(value) {
  if (!state.data) return;
  state.coinBurstPending = (state.coinBurstPending || 0) + value;
  if (state.coinBurstQueued) return;
  state.coinBurstQueued = true;
  nextFrame(() => {
    state.coinBurstQueued = false;
    const total = state.coinBurstPending;
    state.coinBurstPending = 0;
    coinBurst(total);
    renderCoins();
  });
}

function renderBattle() {
  if (!ui.battleSet) return;
  const sets = pricedCollections().filter((set) => isSetUnlocked(set));
  const current = ui.battleSet.value || state.selectedSet?.id || sets[0]?.id || "";
  ui.battleSet.innerHTML = sets.map((set) => `
    <option value="${set.id}" ${set.id === current ? "selected" : ""}>${set.displayName || set.name}</option>
  `).join("");
  if (!ui.battleSet.value && sets[0]) ui.battleSet.value = sets[0].id;
  const set = state.data?.collections?.find((item) => item.id === ui.battleSet.value) || sets[0] || state.selectedSet;
  const cost = battleCost(set);
  if (ui.battleCost) ui.battleCost.textContent = set ? `Prix par joueur: ${money(cost)} pour 10 boosters` : "Prix: --";
  if (ui.battleStatus) ui.battleStatus.textContent = state.battle.status || `${state.battle.rooms.size} room${state.battle.rooms.size > 1 ? "s" : ""} visible${state.battle.rooms.size > 1 ? "s" : ""}`;
  if (ui.createBattle) ui.createBattle.disabled = !set || state.coins < cost || Boolean(state.battle.active);
  renderBattleRooms();
  renderBattleArena();
}

function ensureBattleBroadcast() {
  if (!("BroadcastChannel" in window) || state.battle.broadcast) return;
  const channel = new BroadcastChannel("tcg-booster-battle-local-v1");
  state.battle.broadcast = channel;
  channel.onmessage = (event) => {
    const message = event.data || {};
    if (message.clientId === state.battle.clientId) return;
    if (message.type === "room") receiveBattleRoom({ ...message.room, localBroadcast: true }, message.room?.hostId || "");
    if (message.type === "cancel" && message.roomId) {
      state.battle.rooms.delete(message.roomId);
      renderBattle();
    }
  };
  state.battle.roomPingTimer = window.setInterval(() => {
    const room = state.battle.rooms.get(state.battle.localRoomId);
    if (room?.status === "waiting") broadcastBattleLocal("room", { room });
  }, 2000);
}

function broadcastBattleLocal(type, payload) {
  ensureBattleBroadcast();
  state.battle.broadcast?.postMessage({ type, clientId: state.battle.clientId, ...payload });
}

function battleCost(set) {
  if (!set) return 0;
  return Math.round(boosterCost(set) * BATTLE_PACKS_PER_PLAYER * TEN_BOOSTER_DISCOUNT * 100) / 100;
}

function renderRarityLab() {
  if (!ui.variantUpgradeGrid) return;
  if (ui.rarityLabStatus) ui.rarityLabStatus.textContent = "Notes de 1 à 10";
  const maxDrop = Math.max(...PSA_GRADES.map((grade) => grade.dropRate));
  const exampleValue = 10;
  ui.variantUpgradeGrid.innerHTML = `
    <div class="psa-explain">
      <div class="psa-explain-head">
        <span class="psa-wordmark">PSA</span>
        <div>
          <strong>C'est quoi le PSA ?</strong>
          <p>Chaque carte que tu tires reçoit une <b>note d'état de 1 à 10</b>, comme les vraies cartes gradées. Plus la note est haute, plus la carte vaut cher.</p>
        </div>
      </div>
      <div class="psa-explain-example">
        <span>Exemple : une carte à <b>${creditMoney(exampleValue)}</b></span>
        <span>PSA 1 → <b>${creditMoney(exampleValue * psaById("psa1").multiplier)}</b></span>
        <span>PSA 6 → <b>${creditMoney(exampleValue)}</b></span>
        <span>PSA 10 → <b>${creditMoney(exampleValue * psaById("psa10").multiplier)}</b></span>
      </div>
    </div>
    <div class="psa-table" role="table" aria-label="Table des grades PSA">
      <div class="psa-table-head" role="row">
        <span role="columnheader">Note</span>
        <span role="columnheader">Valeur de la carte</span>
        <span role="columnheader">Chance de l'obtenir</span>
      </div>
      ${PSA_GRADES.map((grade) => `
        <div class="psa-table-row" role="row">
          <span class="psa-grade-chip psa-chip-${grade.color}" role="cell">${grade.label}</span>
          <span class="psa-bar-cell" role="cell">
            <span class="psa-bar psa-bar-value"><i style="width:${(grade.multiplier / 1.4 * 100).toFixed(0)}%"></i></span>
            <b>x${grade.multiplier.toLocaleString("fr-FR")}</b>
          </span>
          <span class="psa-bar-cell" role="cell">
            <span class="psa-bar psa-bar-drop"><i style="width:${(grade.dropRate / maxDrop * 100).toFixed(0)}%"></i></span>
            <b>${grade.dropRate} %</b>
          </span>
        </div>
      `).join("")}
    </div>
    <p class="psa-footnote">En Upgrade, la nouvelle carte garde la note PSA de la carte sacrifiée. À l'Hôtel des ventes, la note est affichée sur chaque annonce.</p>
  `;
}

function economyUpgradeCost(upgradeId) {
  const upgrade = ECONOMY_UPGRADES.find((item) => item.id === upgradeId);
  const level = economyLevel(upgradeId);
  return Math.round((upgrade?.baseCost || 50) * (level ** 1.66));
}

function buyEconomyUpgrade(upgradeId) {
  const level = economyLevel(upgradeId);
  if (level >= economyMaxLevel(upgradeId)) return;
  const cost = economyUpgradeCost(upgradeId);
  if (state.coins < cost) return pulseNoMoney();
  state.coins -= cost;
  state.economyUpgradeLevels.set(upgradeId, level + 1);
  renderPlayer();
  renderRarityLab();
  renderSelectedCollection({ skipPossibleCards: true });
  renderSelectedCollectionButtons();
  runWhenIdle(saveGame, 0);
}

function renderBattleRooms() {
  if (!ui.battleRooms) return;
  const rooms = [...state.battle.rooms.values()]
    .filter((room) => room.status === "waiting" && room.hostClientId !== state.battle.clientId)
    .sort((a, b) => b.createdAt - a.createdAt);
  ui.battleRooms.innerHTML = rooms.length ? rooms.map((room) => {
    const set = state.data.collections.find((item) => item.id === room.setId);
    const joined = room.players?.length || 1;
    const cost = battleCost(set);
    const canJoin = state.coins >= cost && joined < room.maxPlayers && !state.battle.active;
    return `
      <article class="battle-room-card">
        <div>
          <strong>${set?.displayName || set?.name || "Série inconnue"}</strong>
          <span>${room.hostName || "Joueur"} • ${joined}/${room.maxPlayers} joueurs • ${money(cost)}</span>
        </div>
        <button type="button" class="primary-button" data-join-battle="${room.id}" ${canJoin ? "" : "disabled"}>${canJoin ? "Rejoindre" : "Indispo"}</button>
      </article>
    `;
  }).join("") : `<p class="empty">Aucune room pour l'instant. Crée une battle et laisse l'onglet ouvert.</p>`;
}

function renderBattleArena() {
  if (!ui.battleArena || !ui.battlePlayersGrid) return;
  const battle = state.battle.active;
  ui.battleArena.classList.toggle("hidden", !battle);
  if (!battle) return;
  const set = state.data.collections.find((item) => item.id === battle.setId);
  if (ui.battleTitle) ui.battleTitle.textContent = `${set?.displayName || set?.name || "Booster Battle"} • ${battle.players.length} joueurs`;
  const step = Math.min(state.battle.revealStep, BATTLE_PACKS_PER_PLAYER);
  if (ui.battleTicker) {
    ui.battleTicker.textContent = battle.status === "finished"
      ? `${battle.winnerName} gagne toutes les cartes`
      : `Booster ${Math.max(1, step)}/${BATTLE_PACKS_PER_PLAYER}`;
  }
  ui.battlePlayersGrid.innerHTML = battle.players.map((player, index) => {
    const opened = battle.packs[player.id]?.slice(0, step).flat() || [];
    const latest = opened[opened.length - 1]?.card;
    const value = opened.reduce((sum, item) => sum + itemFinalValue(item), 0);
    const finalValue = (battle.packs[player.id] || []).flat().reduce((sum, item) => sum + itemFinalValue(item), 0);
    return `
      <article class="battle-player ${battle.winnerId === player.id ? "winner" : ""}" style="--battle-delay:${index}">
        <header>
          <strong>${player.name}</strong>
          <span>${battle.status === "finished" ? money(finalValue) : money(value)}</span>
        </header>
        <div class="battle-live-card">
          ${latest ? thumbImageTag(latest, "loading=\"eager\" decoding=\"async\"") : `<b>Prêt</b>`}
        </div>
        <div class="battle-mini-strip">
          ${opened.slice(-8).map((item) => thumbImageTag(item.card)).join("")}
        </div>
      </article>
    `;
  }).join("");
  if (ui.battleRoulette) {
    ui.battleRoulette.innerHTML = battle.players.map((player) => {
      const value = (battle.packs[player.id] || []).flat().reduce((sum, item) => sum + itemFinalValue(item), 0);
      return `<span class="${battle.winnerId === player.id ? "winner" : ""}">${player.name}: ${money(value)}</span>`;
    }).join("");
  }
}

async function createBattleRoom() {
  await ensureP2PTrade();
  const set = state.data.collections.find((item) => item.id === ui.battleSet?.value);
  if (!set) return setBattleStatus("Choisis une série valide.");
  const cost = battleCost(set);
  if (state.coins < cost) return setBattleStatus(`Il manque ${creditMoney(cost - state.coins)} pour lancer cette battle.`);
  const maxPlayers = clamp(Math.floor(Number(ui.battlePlayers?.value) || 2), 2, 4);
  const room = {
    id: `battle-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    hostId: state.p2p.selfId,
    hostClientId: state.battle.clientId,
    hostName: "Toi",
    setId: set.id,
    maxPlayers,
    status: "waiting",
    createdAt: Date.now(),
    players: [{ id: state.p2p.selfId, name: "Toi" }]
  };
  state.battle.localRoomId = room.id;
  state.battle.rooms.set(room.id, room);
  setBattleStatus(`Room créée: ${set.displayName || set.name}. En attente de joueurs.`);
  broadcastLocalBattleRoom();
  broadcastBattleLocal("room", { room });
  renderBattle();
}

function broadcastLocalBattleRoom(target) {
  const room = state.battle.rooms.get(state.battle.localRoomId);
  if (!room || room.status !== "waiting" || !state.p2p.actions?.battleRoom) return;
  const publicRoom = {
    ...room,
    hostName: "Dresseur",
    players: room.players.map((player) => ({
      ...player,
      name: player.id === state.p2p.selfId ? "Dresseur" : player.name
    }))
  };
  if (target) state.p2p.actions.battleRoom.send(publicRoom, { target }).catch(() => {});
  else state.p2p.actions.battleRoom.send(publicRoom).catch(() => {});
  broadcastBattleLocal("room", { room: publicRoom });
}

function receiveBattleRoom(payload, peerId) {
  if (!payload?.id || payload.status !== "waiting") return;
  const stale = Date.now() - Number(payload.createdAt || 0) > 12 * 60 * 1000;
  if (stale) return state.battle.rooms.delete(payload.id);
  state.battle.rooms.set(payload.id, { ...payload, hostId: payload.hostId || peerId });
  renderBattle();
}

async function joinBattleRoom(roomId) {
  await ensureP2PTrade();
  const room = state.battle.rooms.get(roomId);
  const set = room ? state.data.collections.find((item) => item.id === room.setId) : null;
  if (!room || !set) return setBattleStatus("Room introuvable.");
  const cost = battleCost(set);
  if (state.coins < cost) return setBattleStatus(`Il manque ${creditMoney(cost - state.coins)} pour rejoindre.`);
  if ((room.players || []).length >= room.maxPlayers) return setBattleStatus("La room est déjà pleine.");
  state.battle.active = {
    ...room,
    status: "waiting",
    players: [...room.players, { id: state.p2p.selfId, name: "Toi" }],
    packs: {}
  };
  setBattleStatus("Demande envoyée. La battle démarre quand la room est pleine.");
  await state.p2p.actions.battleJoin.send({ roomId, name: "Dresseur" }, { target: room.hostId }).catch(() => {});
  renderBattle();
}

function receiveBattleJoin(payload, peerId) {
  const room = state.battle.rooms.get(payload?.roomId);
  if (!room || room.hostId !== state.p2p.selfId || room.status !== "waiting") return;
  if (!room.players.some((player) => player.id === peerId)) {
    room.players.push({ id: peerId, name: payload?.name || `Joueur ${room.players.length + 1}` });
  }
  state.battle.rooms.set(room.id, room);
  broadcastLocalBattleRoom();
  if (room.players.length >= room.maxPlayers) startHostedBattle(room);
  renderBattle();
}

function startHostedBattle(room) {
  const set = state.data.collections.find((item) => item.id === room.setId);
  const cost = battleCost(set);
  if (state.coins < cost) return setBattleStatus("Solde insuffisant au moment de lancer la battle.");
  state.coins -= cost;
  const packs = {};
  room.players.forEach((player) => {
    packs[player.id] = Array.from({ length: BATTLE_PACKS_PER_PLAYER }, () => generatePack(room.setId));
  });
  const totals = room.players.map((player) => ({
    id: player.id,
    value: packs[player.id].flat().reduce((sum, item) => sum + itemFinalValue(item), 0)
  }));
  totals.sort((a, b) => b.value - a.value || String(a.id).localeCompare(String(b.id)));
  const winnerId = totals[0]?.id;
  const battle = {
    ...room,
    status: "running",
    packs,
    winnerId,
    winnerName: room.players.find((player) => player.id === winnerId)?.name || "Joueur"
  };
  state.battle.active = battle;
  state.battle.rooms.delete(room.id);
  state.p2p.actions.battleStart.send(serializeBattleForWire(battle)).catch(() => {});
  runBattleReveal(battle);
  renderPlayer();
  saveGame();
}

function serializeBattleForWire(battle) {
  const packs = {};
  Object.entries(battle.packs || {}).forEach(([playerId, playerPacks]) => {
    packs[playerId] = playerPacks.map((pack) => pack.map((item) => ({
      id: item.card.id,
      psa: item.psa
    })));
  });
  return { ...battle, packs };
}

function receiveBattleStart(payload, peerId) {
  const active = state.battle.active;
  if (!payload?.id || active?.id !== payload.id || payload.hostId !== peerId) return;
  const set = state.data.collections.find((item) => item.id === payload.setId);
  const cost = battleCost(set);
  if (state.coins < cost) {
    setBattleStatus("Battle reçue mais solde insuffisant pour payer.");
    return;
  }
  state.coins -= cost;
  const packs = {};
  Object.entries(payload.packs || {}).forEach(([playerId, playerPacks]) => {
    packs[playerId] = playerPacks.map((pack) => pack.map((wireItem) => {
      const id = typeof wireItem === "string" ? wireItem : wireItem?.id;
      const card = state.cardsById.get(id);
      return card ? { card, pullRate: quickDropRate(card), count: 1, lane: 1, psa: legacyItemToPsa(wireItem) } : null;
    }).filter(Boolean));
  });
  const players = (payload.players || []).map((player) => ({
    ...player,
    name: player.id === state.p2p.selfId ? "Toi" : player.name === "Toi" ? "Dresseur" : player.name
  }));
  const battle = { ...payload, players, status: "running", packs };
  state.battle.active = battle;
  state.battle.rooms.delete(payload.id);
  runBattleReveal(battle);
  renderPlayer();
  saveGame();
}

function runBattleReveal(battle) {
  window.clearInterval(state.battle.timer);
  state.battle.revealStep = 0;
  setBattleStatus("Battle lancée. Les cartes sont verrouillées jusqu'au verdict.");
  renderBattle();
  state.battle.timer = window.setInterval(() => {
    state.battle.revealStep += 1;
    renderBattle();
    if (state.battle.revealStep >= BATTLE_PACKS_PER_PLAYER) {
      window.clearInterval(state.battle.timer);
      finishBattle(battle);
    }
  }, 850);
}

function finishBattle(battle) {
  const winner = battle.players.find((player) => player.id === battle.winnerId);
  battle.status = "finished";
  battle.winnerName = winner?.id === state.p2p.selfId ? "Toi" : winner?.name || "Joueur";
  state.battle.active = battle;
  if (battle.winnerId === state.p2p.selfId) {
    Object.values(battle.packs).flat(2).forEach((item) => addToBinder(item));
    setBattleStatus("Victoire: toutes les cartes de la battle sont dans ton inventaire.");
  } else {
    setBattleStatus(`${battle.winnerName} gagne. Tes cartes de battle ne vont pas dans l'inventaire.`);
  }
  renderPlayer();
  refreshHeavyViews();
  renderBattle();
  saveGame();
}

function setBattleStatus(text) {
  state.battle.status = text;
  if (ui.battleStatus) ui.battleStatus.textContent = text;
}

function renderHistory() {
  const packs = [...state.historyBest.values()].sort((a, b) => b.value - a.value);
  if (ui.historyCount) ui.historyCount.textContent = `${packs.length} série${packs.length > 1 ? "s" : ""}`;
  if (!ui.historyGrid) return;
  ui.historyGrid.innerHTML = packs.length ? packs.map((record) => {
    const best = record.best;
    return `
      <article class="history-pack">
        <div>
          <strong>${record.setName}</strong>
          <span>${money(record.value)}</span>
        </div>
        <div class="history-strip">
          ${record.pack.map((item) => thumbImageTag(item.card)).join("")}
        </div>
      </article>
    `;
  }).join("") : `<p class="empty">Aucun booster ouvert pour l'instant.</p>`;
}

function renderTrade() {
  if (!ui.tradeCards) return;
  const query = normalize(state.tradeFilter);
  const entries = [...state.binder.values()]
    .filter((entry) => entry.count > 0)
    .filter((entry) => normalize(entry.card.name).includes(query) || normalize(entry.card.setName).includes(query))
    .sort(compareBinderEntries)
    .slice(0, TRADE_RENDER_LIMIT);
  if (ui.tradeStatus) ui.tradeStatus.textContent = state.tradeMessage || `${state.tradeSelected.length}/3 cartes`;
  if (ui.tradeSelected) {
    ui.tradeSelected.innerHTML = state.tradeSelected.length
      ? state.tradeSelected.map((uid) => {
        const item = findInventoryItem(uid);
        return `<span class="trade-chip" role="button" tabindex="0" data-remove-trade="${escapeAttr(uid)}">${escapeAttr(item?.card.name || "Carte")} • ${psaLabel(item)} ×</span>`;
      }).join("")
      : `<span>Ajoute 1 à 3 cartes, ou mets des crédits.</span>`;
  }
  const totalMatches = [...state.binder.values()]
    .filter((entry) => entry.count > 0)
    .filter((entry) => normalize(entry.card.name).includes(query) || normalize(entry.card.setName).includes(query)).length;
  ui.tradeCards.innerHTML = entries.length ? entries.map((entry) => `
    <button class="owned-card trade-pick ${entry.items?.some((item) => state.tradeSelected.includes(item.uid)) ? "selected" : ""}" type="button" data-trade-card="${entry.card.id}" aria-disabled="${localLiveConfirmed() ? "true" : "false"}">
      ${thumbImageTag(entry.card)}
      <b>x${entry.count}</b>
    </button>
  `).join("") + (totalMatches > entries.length ? `<p class="grid-note trade-limit-note">${entries.length}/${totalMatches} affichées, utilise la recherche pour filtrer.</p>` : "") : `<p class="empty">Aucune carte disponible pour trade.</p>`;
  renderTradePreview();
  renderIncomingTrades();
  renderLiveTrade();
}

function renderUpgrade() {
  if (!ui.upgradeSourceGrid || !ui.upgradeTargetGrid) return;
  const sourceItems = upgradeSourceEntries();
  const selectedItems = upgradeSelection(sourceItems);
  const sourceItem = combinedUpgradeSource(selectedItems);
  const sourceCard = sourceItem?.card || null;
  const selectedSet = new Set(state.upgradeSourceUids);
  const extraCount = selectedItems.length - 1;
  const targets = sourceItem ? upgradeTargetCandidates(sourceItem) : [];
  const targetCard = state.cardsById.get(state.upgradeTargetId);
  if (!targetCard || !targets.some((card) => card.id === targetCard.id)) {
    // Cible par defaut (et quand on ajoute/retire des cartes): la plus proche de 50 % de chance, la plus rare a egalite,
    // au lieu de la toute premiere de la liste (une carte quasi sans valeur a 80 %, qui changeait a chaque clic).
    let best = null;
    let bestScore = Infinity;
    for (const card of targets) {
      const score = Math.abs(upgradeChance(sourceItem, card) - 0.5) * 100 - effectiveRarityScore(card) * 0.3;
      if (score < bestScore) {
        best = card;
        bestScore = score;
      }
    }
    state.upgradeTargetId = best?.id || "";
  }
  const selectedTarget = state.cardsById.get(state.upgradeTargetId) || null;
  const chance = sourceItem && selectedTarget ? upgradeChance(sourceItem, selectedTarget, state.upgradeMultiplier) : 0;
  const baseChance = sourceItem && selectedTarget ? upgradeBaseChance(sourceItem, selectedTarget) : 0;
  const mutation = mutationById(sourceItem?.mutation);
  const keptLabel = `${psaLabel(sourceItem)}${mutation ? ` • ${mutation.label}` : ""}`;

  ui.upgradeMultiplierButtons.forEach((button) => {
    button.classList.toggle("active", button.dataset.upgradeRange === state.upgradeRange);
  });
  const locked = lockedItemUids();
  const modeCounts = { normal: 0, mutation: 0 };
  state.binder.forEach((entry) => sortedInventoryItems(entry).forEach((item) => {
    if (locked.has(item.uid) || !(itemFinalValue(item) > 0)) return;
    modeCounts[mutationById(item.mutation) ? "mutation" : "normal"] += 1;
  }));
  document.querySelectorAll("[data-upgrade-mode]").forEach((button) => {
    const on = button.dataset.upgradeMode === state.upgradeMode;
    button.classList.toggle("active", on);
    button.setAttribute("aria-selected", String(on));
    button.dataset.count = String(modeCounts[button.dataset.upgradeMode] ?? 0);
  });
  const targetCount = document.getElementById("upgradeTargetCount");
  if (targetCount) targetCount.textContent = sourceItem ? `${state.upgradeTargetTotal || 0} possibles` : "";
  if (ui.upgradeStatus) {
    ui.upgradeStatus.textContent = state.upgradeMessage || (sourceItem
      ? `${selectedItems.length > 1 ? `${selectedItems.length} cartes • ` : ""}${money(upgradeSourceValue(sourceItem))} ${selectedTarget ? ` → ${money(upgradeTargetValue(sourceItem, selectedTarget))} • chance ${formatPercent(baseChance)}${chance > baseChance ? ` + ${formatPercent(chance - baseChance)}` : ""}` : ""}`
      : "Choisis une carte à upgrader");
  }
  ui.upgradeSourceGrid.innerHTML = !sourceItems.length && state.upgradeDupesOnly ? `<p class="empty">Aucun doublon disponible.</p>` : sourceItems.length ? sourceItems.map((item) => `
    <button class="upgrade-card ${selectedSet.has(item.uid) ? "selected" : ""}" type="button" data-upgrade-source="${item.uid}">
      ${selectedSet.has(item.uid) ? `<i class="upg-check">${state.upgradeSourceUids.indexOf(item.uid) + 1}</i>` : ""}
      ${thumbImageTag(item.card)}
      <strong>${item.card.name}</strong>
      ${mutationBadge(item, { short: true })}
      <span>${psaLabel(item)} • ${money(itemFinalValue(item), item.card.currency)}</span>
    </button>
  `).join("") : `<p class="empty">${state.upgradeMode === "mutation" ? "Aucune carte mutée. Va dans l'onglet Mutations pour en créer." : "Aucune carte disponible."}</p>`;
  ui.upgradeTargetGrid.innerHTML = targets.length ? targets.map((card) => {
    const cardChance = sourceItem ? upgradeChance(sourceItem, card, state.upgradeMultiplier) : 0;
    return `
      <button class="upgrade-card ${card.id === state.upgradeTargetId ? "selected" : ""}" type="button" data-upgrade-target="${card.id}">
        ${thumbImageTag(card)}
        <strong>${card.name}</strong>
        ${mutation ? mutationBadge(sourceItem, { short: true }) : ""}
        <span>${money(upgradeTargetValue(sourceItem, card), card.currency)} • ${upgradeChanceHtml(upgradeBaseChance(sourceItem, card), cardChance)}</span>
        <em class="upgrade-psa-kept">Garde ${keptLabel}</em>
      </button>
    `;
  }).join("") : `<p class="empty">Aucune cible proche trouvée.</p>`;
  if (ui.upgradePreview) {
    ui.upgradePreview.innerHTML = sourceItem ? `
      <div class="upg-pair">
        <article class="upg-slot is-source">
          <span class="upg-tag">Tu sacrifies${extraCount ? ` ${selectedItems.length} cartes` : ""}</span>
          <div class="upg-thumb ${psaVisualClass(sourceItem)}">${thumbImageTag(sourceItem.card)}${extraCount ? `<em class="upg-more">+${extraCount}</em>` : ""}</div>
          <strong>${extraCount ? `${sourceItem.card.name} + ${extraCount}` : sourceItem.card.name}</strong>
          <small>${extraCount ? "Total" : psaLabel(sourceItem)} • ${money(upgradeSourceValue(sourceItem), sourceItem.card.currency)}</small>
        </article>
        <div class="upg-arrow"><i aria-hidden="true"></i><b>${selectedTarget ? `×${(upgradeTargetValue(sourceItem, selectedTarget) / Math.max(0.01, upgradeSourceValue(sourceItem))).toLocaleString("fr-FR", { maximumFractionDigits: 1 })}` : "—"}</b><i aria-hidden="true"></i></div>
        <article class="upg-slot is-target ${selectedTarget ? "" : "is-empty"}">
          <span class="upg-tag">Tu peux gagner</span>
          <div class="upg-thumb">${selectedTarget ? thumbImageTag(selectedTarget) : ""}</div>
          <strong>${selectedTarget?.name || "Choisis une cible"}</strong>
          <small>${selectedTarget ? `${keptLabel} • ${money(upgradeTargetValue(sourceItem, selectedTarget), selectedTarget.currency)}` : "→ colonne de droite"}</small>
        </article>
      </div>
      <div class="upg-ring" style="--p:${chance.toFixed(4)};--b:${Math.max(0, chance - baseChance).toFixed(4)}">
        <div class="upg-ring-center">
          <b>${selectedTarget ? upgradeChanceHtml(baseChance, chance) : "—"}</b>
          <span>de réussite</span>
        </div>
      </div>
      <ul class="upg-note">
        <li>${extraCount ? `${selectedItems.length} / ${UPGRADE_MAX_SOURCES} cartes misées` : `Mise jusqu'à ${UPGRADE_MAX_SOURCES} cartes pour viser plus haut`}</li>
        <li>Gagné : la cible garde ${keptLabel}</li>
        <li>Raté : ${extraCount ? "toutes les cartes misées sont perdues" : "ta carte est perdue"}</li>
        ${mutation ? `<li>Mutation : ${mutation.label} seulement avec ${mutation.label}</li>` : ""}
        ${chance > baseChance ? `<li class="is-bonus">Event Upgrade : +5 %</li>` : ""}
      </ul>
    ` : `<p class="empty">Sélectionne une carte de ta collection.</p>`;
  }
  if (ui.upgradeButton) {
    ui.upgradeButton.disabled = !sourceCard || !selectedTarget || state.upgradeAnimating;
    ui.upgradeButton.textContent = state.upgradeAnimating ? "Upgrade..." : "Upgrade";
  }
}

function upgradeSourceEntries() {
  const query = normalize(state.upgradeFilter);
  const locked = lockedItemUids();
  return [...state.binder.values()]
    .filter((entry) => !query || normalize(entry.card.name).includes(query) || normalize(entry.card.setName).includes(query))
    // "Doublons seulement": on garde toujours le meilleur exemplaire de chaque carte, on ne propose que les autres.
    .flatMap((entry) => state.upgradeDupesOnly ? sortedInventoryItems(entry).slice(1) : sortedInventoryItems(entry))
    .filter((item) => itemFinalValue(item) > 0 && !locked.has(item.uid))
    // Onglet "Normales" / "Mutations": les cartes mutées s'upgradent entre elles, jamais avec des normales.
    .filter((item) => (state.upgradeMode === "mutation") === Boolean(mutationById(item.mutation)))
    .filter((item) => !query || normalize(item.card.name).includes(query) || normalize(item.card.setName).includes(query))
    .sort((a, b) => itemFinalValue(b) - itemFinalValue(a) || a.card.name.localeCompare(b.card.name, "fr"))
    .slice(0, UPGRADE_RENDER_LIMIT);
}

const UPGRADE_MAX_SOURCES = 8;

// Cartes choisies pour l'upgrade (plusieurs possibles); la plus chere donne son PSA a la cible.
function upgradeSelection(sourceItems) {
  const visible = new Map(sourceItems.map((item) => [item.uid, item]));
  const locked = lockedItemUids();
  let items = state.upgradeSourceUids
    .map((uid) => visible.get(uid) || findInventoryItem(uid))
    .filter((item) => item && !locked.has(item.uid) && itemFinalValue(item) > 0);
  if (items.length) items = items.filter((item) => sameUpgradeMutation(item, items[0]));
  if (!items.length && sourceItems[0]) items = [sourceItems[0]];
  state.upgradeSourceUids = items.map((item) => item.uid);
  return items;
}

function combinedUpgradeSource(items) {
  if (!items.length) return null;
  const primary = [...items].sort((a, b) => itemFinalValue(b) - itemFinalValue(a))[0];
  return {
    ...primary,
    upgradeItems: items,
    upgradeValue: Math.round(items.reduce((sum, item) => sum + itemFinalValue(item), 0) * 100) / 100
  };
}

function upgradeSourceValue(source) {
  return source?.upgradeValue ?? itemFinalValue(source);
}

function upgradeTargetValue(sourceItem, targetCard) {
  return Math.round(cardValue(targetCard) * psaById(sourceItem?.psa).multiplier * mutationMultiplier(sourceItem?.mutation) * 100) / 100;
}

// Fourchettes de chance (comme les upgrades des serveurs Minecraft gambling).
const UPGRADE_RANGES = {
  all: [0.01, UPGRADE_MAX_CHANCE],
  r60: [0.6, UPGRADE_MAX_CHANCE],
  r30: [0.3, 0.6],
  r10: [0.1, 0.3],
  r3: [0.03, 0.1],
  r1: [0.01, 0.03]
};

function upgradeRawChance(sourceValue, targetValue) {
  return UPGRADE_HOUSE_EDGE * sourceValue / Math.max(0.01, targetValue);
}

// N'importe quelle carte du jeu peut etre visee, tant que la chance reste entre 1 % et le maximum
// (en dessous de 1 % la chance serait arrondie a la hausse et l'upgrade deviendrait rentable a coup sur).
function upgradeTargetCandidates(sourceItem) {
  const sourceValue = Math.max(0.01, upgradeSourceValue(sourceItem));
  const excluded = new Set((sourceItem.upgradeItems || [sourceItem]).map((item) => item.card.id));
  const [low, high] = UPGRADE_RANGES[state.upgradeRange] || UPGRADE_RANGES.all;
  const query = normalize(state.upgradeTargetQuery || "");
  const min = Number(String(state.upgradeMinPrice || "").replace(",", ".")) || 0;
  const max = Number(String(state.upgradeMaxPrice || "").replace(",", ".")) || Infinity;
  const list = [];
  for (const card of playableCards()) {
    if (excluded.has(card.id)) continue;
    const value = upgradeTargetValue(sourceItem, card);
    if (value < min || value > max) continue;
    const chance = upgradeRawChance(sourceValue, value);
    if (chance < low || chance > high || chance < 0.01 || chance > UPGRADE_MAX_CHANCE) continue;
    if (query && !normalize(`${card.name} ${card.setName}`).includes(query)) continue;
    list.push({ card, value });
  }
  state.upgradeTargetTotal = list.length;
  list.sort((a, b) => a.value - b.value || effectiveRarityScore(b.card) - effectiveRarityScore(a.card));
  if (list.length <= UPGRADE_RENDER_LIMIT) return list.map((entry) => entry.card);
  // Trop de cibles: on en montre un echantillon reparti sur toute la fourchette (de ~80 % a ~1 %),
  // et plus seulement les moins cheres (qui etaient toutes a ~80 %).
  const picked = [];
  const step = (list.length - 1) / (UPGRADE_RENDER_LIMIT - 1);
  for (let i = 0; i < UPGRADE_RENDER_LIMIT; i += 1) picked.push(list[Math.round(i * step)].card);
  return [...new Set(picked)];
}

function upgradeCandidateScore(sourceItem, card, targetValue) {
  return Math.abs(Math.log(Math.max(0.01, upgradeTargetValue(sourceItem, card)) / Math.max(0.01, targetValue))) * 100
    - effectiveRarityScore(card) * 0.4;
}

// Chance equitable: esperance = UPGRADE_HOUSE_EDGE x valeur sacrifiee (jamais rentable a coup sur).
function upgradeBaseChance(sourceItem, targetCard) {
  const sourceValue = Math.max(0.01, upgradeSourceValue(sourceItem));
  const targetValue = Math.max(0.01, upgradeTargetValue(sourceItem, targetCard));
  return clamp(UPGRADE_HOUSE_EDGE * sourceValue / targetValue, 0.01, UPGRADE_MAX_CHANCE);
}

// Événement "Upgrade boosté": +5 points de chance, affichés en orange dans la roue.
function upgradeChance(sourceItem, targetCard) {
  return Math.min(0.99, upgradeBaseChance(sourceItem, targetCard) + eventUpgradeBonus());
}

// "40 % + 5 %" quand l'événement Upgrade est actif.
function upgradeChanceHtml(base, total) {
  const bonus = Math.max(0, total - base);
  return bonus > 0.0001 ? `${formatPercent(base)}<small class="upg-bonus">+${formatPercent(bonus)}</small>` : formatPercent(total);
}

// Les cartes mutées s'upgradent entre elles: même mutation obligatoire, et la cible garde cette mutation.
function sameUpgradeMutation(a, b) {
  return (a?.mutation || "") === (b?.mutation || "");
}

function formatPercent(value) {
  return `${(value * 100).toLocaleString("fr-FR", { maximumFractionDigits: 1 })}%`;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function serializeTradeItem(itemOrCardId) {
  if (typeof itemOrCardId === "string") {
    const entry = state.binder.get(itemOrCardId);
    const item = bestInventoryItem(entry);
    if (!item) return itemOrCardId;
    return { id: item.card.id, psa: item.psa, finish: item.finish || "normal", ...(item.mutation ? { mutation: item.mutation } : {}) };
  }
  return {
    id: itemOrCardId?.card?.id || itemOrCardId?.id,
    psa: legacyItemToPsa(itemOrCardId),
    finish: itemOrCardId?.finish || "normal",
    ...(itemOrCardId?.mutation ? { mutation: itemOrCardId.mutation } : {})
  };
}

function findInventoryItem(uid) {
  if (!uid) return null;
  for (const entry of state.binder.values()) {
    const item = entry.items?.find((owned) => owned.uid === uid);
    if (item) return item;
  }
  return null;
}

function tradeWireItems() {
  return state.tradeSelected
    .map((uid) => findInventoryItem(uid))
    .filter(Boolean)
    .map((item) => ({ ...serializeTradeItem(item), uid: item.uid }));
}

function sanitizeWireItems(list, max = 3) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, max).map((raw) => {
    const id = tradeWireCardId(raw);
    if (!state.cardsById.has(id)) return null;
    return {
      id,
      psa: psaById(typeof raw === "string" ? "psa6" : raw.psa).id,
      finish: raw?.finish === "reverse" ? "reverse" : "normal",
      mutation: validMutation(raw?.mutation),
      uid: typeof raw?.uid === "string" ? raw.uid.slice(0, 64) : ""
    };
  }).filter(Boolean);
}

function tradeWireCardId(item) {
  return typeof item === "string" ? item : item?.id || "";
}

function showUpgradeOverlay(sourceItem, target, success, chance) {
  if (!ui.upgradeOverlay || !ui.upgradeOverlayStage) return;
  const source = sourceItem?.card || sourceItem;
  const mutation = mutationById(sourceItem?.mutation);
  const keptPsa = `${psaLabel(sourceItem)}${mutation ? ` ${mutation.label}` : ""}`;
  const extra = (sourceItem?.upgradeItems?.length || 1) - 1;
  const baseChance = Math.min(chance, upgradeBaseChance(sourceItem, target));
  const arc = chance * 360;
  // La roue s'arrete dans la zone verte si c'est reussi, dans la zone sombre sinon (marge pour ne pas tomber pile sur le bord).
  const margin = Math.min(6, arc * 0.15, (360 - arc) * 0.15);
  const end = success
    ? margin + Math.random() * Math.max(0.5, arc - margin * 2)
    : arc + margin + Math.random() * Math.max(0.5, 360 - arc - margin * 2);
  ui.upgradeOverlay.classList.remove("hidden", "is-success", "is-fail");
  ui.upgradeOverlay.classList.add(success ? "is-success" : "is-fail");
  ui.upgradeOverlayStage.innerHTML = `
    <div class="upg-cine ${success ? "is-success" : "is-fail"}" style="--p:${chance.toFixed(4)};--b:${(chance - baseChance).toFixed(4)};--end:${(1440 + end).toFixed(1)}deg">
      <div class="upg-cine-cards">
        <article class="upg-cine-card is-source">
          <div class="upg-cine-thumb ${psaVisualClass(sourceItem)}">${thumbImageTag(source)}${extra ? `<em class="upg-more">+${extra}</em>` : ""}</div>
          <strong>${extra ? `${source.name} + ${extra}` : source.name}</strong>
          <small>${extra ? "Total" : keptPsa} • ${money(upgradeSourceValue(sourceItem), source.currency)}</small>
        </article>
        <div class="upg-cine-ring">
          <div class="upg-cine-needle"><i></i></div>
          <div class="upg-cine-center">
            <b>${upgradeChanceHtml(baseChance, chance)}</b>
            <span>de chance</span>
          </div>
        </div>
        <article class="upg-cine-card is-target">
          <div class="upg-cine-thumb">${thumbImageTag(target)}</div>
          <strong>${target.name}</strong>
          <small>${keptPsa} • ${money(upgradeTargetValue(sourceItem, target), target.currency)}</small>
        </article>
      </div>
      <div class="upg-cine-result">
        <b>${success ? "UPGRADE RÉUSSI" : "UPGRADE RATÉ"}</b>
        <span>${success ? `${escapeAttr(target.name)} rejoint ta collection en ${keptPsa}` : extra ? `Tes ${extra + 1} cartes sont perdues` : `${escapeAttr(source.name)} est perdue`}</span>
      </div>
    </div>
  `;
  if (success) {
    nextFrame(() => nextFrame(() => window.setTimeout(() => packBurst(ui.upgradeOverlayStage.querySelector(".upg-cine-card.is-target"), true), 3100)));
  }
}

function hideUpgradeOverlay() {
  if (!ui.upgradeOverlay || !ui.upgradeOverlayStage) return;
  ui.upgradeOverlay.classList.add("hidden");
  ui.upgradeOverlay.classList.remove("is-success", "is-fail");
  ui.upgradeOverlayStage.innerHTML = "";
}

function runUpgrade() {
  if (state.upgradeAnimating) return;
  const items = upgradeSelection(upgradeSourceEntries());
  if (!items.length || items.some((item) => isItemLocked(item.uid))) return;
  const sourceItem = combinedUpgradeSource(items);
  const source = sourceItem.card;
  const target = state.cardsById.get(state.upgradeTargetId);
  if (!source || !target) return;
  if (upgradeRawChance(upgradeSourceValue(sourceItem), upgradeTargetValue(sourceItem, target)) < 0.01) return;
  const chance = upgradeChance(sourceItem, target, state.upgradeMultiplier);
  const success = Math.random() < chance;
  const label = items.length > 1 ? `${items.length} cartes (${money(upgradeSourceValue(sourceItem))})` : `${source.name} ${psaLabel(sourceItem)}`;
  state.upgradeAnimating = true;
  state.upgradeMessage = `Upgrade en cours • ${formatPercent(chance)}`;
  showUpgradeOverlay(sourceItem, target, success, chance);
  renderUpgrade();
  // On retire les cartes tout de suite et on sauvegarde: recharger pendant l'animation ne les duplique plus.
  items.forEach((item) => removeItemsByUid(state.binder.get(item.card.id), new Set([item.uid])));
  if (success) addToBinder({ card: target, psa: sourceItem.psa, finish: sourceItem.finish, ...(sourceItem.mutation ? { mutation: sourceItem.mutation } : {}) });
  state.upgradeSourceUids = [];
  flushSave();
  // Les minuteurs demarrent apres le premier affichage de l'animation: le rendu ci-dessus peut
  // bloquer un moment, et sinon le resultat s'afficherait trop tard puis la fenetre se fermerait.
  nextFrame(() => nextFrame(() => window.setTimeout(() => {
    state.upgradeSourceUids = [];
    state.upgradeTargetId = "";
    state.upgradeMessage = success
      ? `Réussi: ${label} devient ${target.name}.`
      : `Raté: ${label} ${items.length > 1 ? "sont perdues" : "est perdue"}.`;
    state.upgradeAnimating = false;
    renderPlayer();
    refreshHeavyViews({ skipSelectedCollection: true });
    renderUpgrade();
    saveGame();
    window.setTimeout(hideUpgradeOverlay, UPGRADE_RESULT_HOLD_MS);
  }, UPGRADE_ANIMATION_MS)));
}

async function createTradeOffer() {
  const coins = Math.max(0, Math.floor(Number(ui.tradeCoins?.value) || 0));
  if (!state.tradeSelected.length && coins <= 0) return setTradeMessage("Dépose au moins une carte ou des crédits.");
  if (state.tradeSelected.length > 3) return setTradeMessage("Maximum 3 cartes.");
  if (coins > state.coins) return setTradeMessage("Tu n'as pas assez de crédits.");
  if (state.cloud.connected && ui.tradeFriendCode?.value.trim()) return createCloudTradeOffer(coins);

  const tradeItems = [];
  for (const id of state.tradeSelected) {
    const entry = state.binder.get(id);
    if (!entry || entry.count <= 0) return setTradeMessage("Carte indisponible.");
    const item = bestInventoryItem(entry);
    if (!item) return setTradeMessage("Carte indisponible.");
    removeInventoryItem(entry, item);
    tradeItems.push(serializeTradeItem(item));
  }
  state.coins -= coins;
  const offer = {
    id: `trade-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    cards: tradeItems,
    coins,
    createdAt: Date.now()
  };
  const code = btoa(unescape(encodeURIComponent(JSON.stringify(offer))));
  ui.tradeCode.value = code;
  state.tradeSelected = [];
  if (ui.tradeCoins) ui.tradeCoins.value = 0;
  setTradeMessage("Offre créée. Envoie ce code à ton pote.");
  renderAll();
  saveGame();
}

async function createCloudTradeOffer(coins) {
  const receiverCode = normalizeFriendCode(ui.tradeFriendCode.value);
  if (!receiverCode) return setTradeMessage("Mets le code ami de ton pote.");
  const cardIds = withdrawTradeItems(coins);
  if (!cardIds) return;
  const { error } = await state.cloud.client.from("trade_offers").insert({
    sender_id: state.cloud.userId,
    sender_code: state.cloud.friendCode,
    sender_name: ui.playerName?.value?.trim() || "Dresseur",
    receiver_code: receiverCode,
    cards: cardIds,
    coins,
    status: "pending"
  });
  if (error) {
    refundTradeItems(cardIds, coins);
    setTradeMessage(`Erreur cloud: ${error.message}`);
    renderAll();
    saveGame();
    return;
  }
  state.tradeSelected = [];
  if (ui.tradeCoins) ui.tradeCoins.value = 0;
  setTradeMessage("Offre envoyée en cloud.");
  await syncCloudState();
  renderAll();
  saveGame();
}

function withdrawTradeItems(coins) {
  const tradeItems = [];
  for (const id of state.tradeSelected) {
    const entry = state.binder.get(id);
    if (!entry || entry.count <= 0) {
      setTradeMessage("Carte indisponible.");
      return null;
    }
    const item = bestInventoryItem(entry);
    if (!item) {
      setTradeMessage("Carte indisponible.");
      return null;
    }
    removeInventoryItem(entry, item);
    tradeItems.push(serializeTradeItem(item));
  }
  state.coins -= coins;
  return tradeItems;
}

function refundTradeItems(cardIds, coins) {
  cardIds.forEach((item) => {
    const card = state.cardsById.get(tradeWireCardId(item));
    if (card) addToBinder({ card, psa: typeof item === "string" ? "psa6" : item.psa, finish: typeof item === "string" ? "normal" : item.finish, mutation: typeof item === "string" ? undefined : item.mutation });
  });
  state.coins += coins;
}

function parseTradeCode() {
  const raw = ui.tradeCode?.value?.trim();
  if (!raw) return null;
  try {
    const offer = JSON.parse(decodeURIComponent(escape(atob(raw))));
    if (!offer || !Array.isArray(offer.cards) || !Number.isFinite(Number(offer.coins))) return null;
    return offer;
  } catch {
    return null;
  }
}

function renderTradePreview() {
  if (!ui.tradePreview) return;
  const offer = parseTradeCode();
  if (!offer) {
    ui.tradePreview.innerHTML = `<p>Colle un code pour voir l'offre.</p>`;
    return;
  }
  const cards = offer.cards.map((item) => {
    const card = state.cardsById.get(tradeWireCardId(item));
    return card ? { card, item } : null;
  }).filter(Boolean);
  ui.tradePreview.innerHTML = `
    <strong>${money(Number(offer.coins) || 0)} proposés</strong>
    <div class="trade-preview-cards">
      ${cards.map(({ card, item }) => `<button class="owned-card" type="button" data-card="${card.id}">${thumbImageTag(card)}<b>${typeof item === "string" ? "PSA 6" : psaById(item.psa).label}</b></button>`).join("")}
    </div>
  `;
}

function acceptTradeOffer() {
  const offer = parseTradeCode();
  if (!offer) return setTradeMessage("Code invalide.");
  if (state.redeemedTrades.has(offer.id)) return setTradeMessage("Offre déjà récupérée sur cette sauvegarde.");
  offer.cards.forEach((item) => {
    const card = state.cardsById.get(tradeWireCardId(item));
    if (card) addToBinder({ card, psa: typeof item === "string" ? "psa6" : item.psa, finish: typeof item === "string" ? "normal" : item.finish, mutation: typeof item === "string" ? undefined : item.mutation });
  });
  state.coins += Math.max(0, Number(offer.coins) || 0);
  state.redeemedTrades.add(offer.id);
  state.tradesCompleted += 1;
  setTradeMessage("Offre acceptée.");
  renderAll();
  saveGame();
}

async function acceptCloudTradeOffer(offerId) {
  const offer = state.cloud.incoming.find((item) => item.id === offerId);
  if (!offer || offer.status !== "pending") return;
  offer.cards.forEach((item) => {
    const card = state.cardsById.get(tradeWireCardId(item));
    if (card) addToBinder({ card, psa: typeof item === "string" ? "psa6" : item.psa, finish: typeof item === "string" ? "normal" : item.finish, mutation: typeof item === "string" ? undefined : item.mutation });
  });
  state.coins += Math.max(0, Number(offer.coins) || 0);
  state.tradesCompleted += 1;
  const { data, error } = await state.cloud.client
    .from("trade_offers")
    .update({ status: "accepted", accepted_by: state.cloud.userId, accepted_at: new Date().toISOString() })
    .eq("id", offer.id)
    .eq("status", "pending")
    .select("id")
    .single();
  if (error || !data) {
    offer.cards.forEach((id) => sellCloudRollbackCard(id));
    state.coins -= Math.max(0, Number(offer.coins) || 0);
    return setTradeMessage(`Erreur cloud: ${error?.message || "offre déjà prise"}`);
  }
  setTradeMessage("Offre cloud acceptée.");
  await syncCloudState();
  await fetchIncomingTrades();
  renderAll();
  saveGame();
}

function sellCloudRollbackCard(cardId) {
  const entry = state.binder.get(cardId);
  if (!entry) return;
  removeInventoryItem(entry, bestInventoryItem(entry));
}

function setTradeMessage(text) {
  state.tradeMessage = text;
  if (ui.tradeStatus) ui.tradeStatus.textContent = text;
}

function renderCloudStatus() {
  if (!ui.cloudStatus) return;
  const saved = loadCloudConfig();
  if (saved && ui.supabaseUrl && !ui.supabaseUrl.value) {
    ui.supabaseUrl.value = saved.url || "";
    ui.supabaseKey.value = saved.key || "";
    ui.playerName.value = saved.name || "";
  }
  ui.cloudPanel?.classList.toggle("cloud-ready", Boolean(saved?.url && saved?.key) || state.cloud.connected);
  ui.cloudStatus.textContent = state.cloud.connected ? "Cloud connecté" : "Cloud non connecté";
  if (ui.cloudFriendCode) {
    ui.cloudFriendCode.textContent = state.cloud.connected
      ? `Serveur prêt • ${state.cloud.friendCode || "--"}`
      : saved?.url && saved?.key
        ? "Serveur configuré, appuie sur Rechercher."
        : "Colle la config Supabase une seule fois.";
  }
}

function loadCloudConfig() {
  try {
    const raw = window.localStorage.getItem(CLOUD_CONFIG_KEY) || window.localStorage.getItem(LEGACY_CLOUD_CONFIG_KEY);
    const saved = JSON.parse(raw || "null");
    if (saved?.url && saved?.key) return saved;
    if (CLOUD_BOOTSTRAP.url && CLOUD_BOOTSTRAP.key) {
      return {
        url: CLOUD_BOOTSTRAP.url,
        key: CLOUD_BOOTSTRAP.key,
        name: CLOUD_BOOTSTRAP.name || ""
      };
    }
    return null;
  } catch {
    return null;
  }
}

function saveCloudConfig(config) {
  window.localStorage.setItem(CLOUD_CONFIG_KEY, JSON.stringify(config));
}

async function connectCloud() {
  if (!window.supabase?.createClient) return setTradeMessage("Supabase JS n'est pas chargé.");
  const saved = loadCloudConfig();
  const url = ui.supabaseUrl?.value.trim() || saved?.url || "";
  const key = ui.supabaseKey?.value.trim() || saved?.key || "";
  const name = ui.playerName?.value.trim() || saved?.name || "Dresseur";
  if (!url || !key) return setTradeMessage("Colle l'URL Supabase et la anon key.");
  if (ui.supabaseUrl) ui.supabaseUrl.value = url;
  if (ui.supabaseKey) ui.supabaseKey.value = key;
  if (ui.playerName && !ui.playerName.value) ui.playerName.value = name;
  saveCloudConfig({ url, key, name });
  const client = window.supabase.createClient(url, key);
  state.cloud.client = client;
  const { data: sessionData } = await client.auth.getSession();
  if (!sessionData.session) {
    const { error } = await client.auth.signInAnonymously();
    if (error) return setTradeMessage(`Auth Supabase: ${error.message}`);
  }
  const { data: userData, error: userError } = await client.auth.getUser();
  if (userError || !userData.user) return setTradeMessage("Connexion Supabase impossible.");
  state.cloud.userId = userData.user.id;
  state.cloud.friendCode = friendCodeFromUserId(userData.user.id);
  state.cloud.connected = true;
  await mergeCloudState(name);
  await subscribeIncomingTrades();
  await fetchIncomingTrades();
  setTradeMessage("Cloud connecté.");
  renderAll();
  saveGame();
}

function friendCodeFromUserId(userId) {
  return userId.replace(/-/g, "").slice(0, 8).toUpperCase();
}

function normalizeFriendCode(code) {
  return String(code || "").replace(/[^a-z0-9]/gi, "").slice(0, 8).toUpperCase();
}

async function mergeCloudState(name) {
  const client = state.cloud.client;
  await client.from("cloud_players").upsert({
    user_id: state.cloud.userId,
    friend_code: state.cloud.friendCode,
    display_name: name,
    coins: state.coins,
    xp: state.xp,
    level: state.level,
    opened: state.opened,
    updated_at: new Date().toISOString()
  }, { onConflict: "user_id" });

  const { data: remoteProfile } = await client.from("cloud_players").select("*").eq("user_id", state.cloud.userId).single();
  if (remoteProfile) {
    state.coins = Math.max(state.coins, Number(remoteProfile.coins) || 0);
    state.xp = Math.max(state.xp, Number(remoteProfile.xp) || 0);
    state.opened = Math.max(state.opened, Number(remoteProfile.opened) || 0);
    syncLevelFromXp();
  }
  const { data: remoteCards } = await client.from("cloud_inventory").select("card_id,count").eq("user_id", state.cloud.userId);
  (remoteCards || []).forEach((row) => {
    const card = state.cardsById.get(row.card_id);
    if (!card) return;
    const current = ownedCount(card.id);
    state.binder.set(card.id, { card, count: Math.max(current, Number(row.count) || 0) });
  });
  await syncCloudState();
}

async function syncCloudState() {
  if (!state.cloud.connected) return;
  const client = state.cloud.client;
  await client.from("cloud_players").upsert({
    user_id: state.cloud.userId,
    friend_code: state.cloud.friendCode,
    display_name: ui.playerName?.value?.trim() || "Dresseur",
    coins: state.coins,
    xp: state.xp,
    level: state.level,
    opened: state.opened,
    updated_at: new Date().toISOString()
  }, { onConflict: "user_id" });
  await client.from("cloud_inventory").delete().eq("user_id", state.cloud.userId);
  const rows = [...state.binder.values()]
    .filter((entry) => entry.count > 0)
    .map((entry) => ({ user_id: state.cloud.userId, card_id: entry.card.id, count: entry.count }));
  if (rows.length) await client.from("cloud_inventory").insert(rows);
}

async function subscribeIncomingTrades() {
  if (state.cloud.channel) await state.cloud.client.removeChannel(state.cloud.channel);
  state.cloud.channel = state.cloud.client
    .channel(`trades-${state.cloud.friendCode}`)
    .on("postgres_changes", {
      event: "*",
      schema: "public",
      table: "trade_offers",
      filter: `receiver_code=eq.${state.cloud.friendCode}`
    }, () => fetchIncomingTrades())
    .subscribe();
}

async function fetchIncomingTrades() {
  if (!state.cloud.connected) return;
  const { data, error } = await state.cloud.client
    .from("trade_offers")
    .select("*")
    .eq("receiver_code", state.cloud.friendCode)
    .eq("status", "pending")
    .order("created_at", { ascending: false });
  if (!error) state.cloud.incoming = data || [];
  renderIncomingTrades();
}

function renderIncomingTrades() {
  if (!ui.incomingTrades) return;
  if (!state.cloud.connected) {
    ui.incomingTrades.innerHTML = `<p>Connecte Supabase pour voir les offres en direct.</p>`;
    return;
  }
  ui.incomingTrades.innerHTML = state.cloud.incoming.length ? state.cloud.incoming.map((offer) => {
    const cards = (offer.cards || []).map((id) => state.cardsById.get(id)).filter(Boolean);
    return `
      <article class="incoming-trade">
        <strong>${offer.sender_name || offer.sender_code || "Dresseur"}</strong>
        <span>${money(Number(offer.coins) || 0)}</span>
        <div class="trade-preview-cards">
          ${cards.map((card) => `<button class="owned-card" type="button" data-card="${card.id}">${thumbImageTag(card)}</button>`).join("")}
        </div>
        <button type="button" class="primary-button" data-accept-cloud-trade="${offer.id}">Accepter</button>
      </article>
    `;
  }).join("") : `<p>Aucune offre entrante.</p>`;
}

function liveRole() {
  const session = state.liveTrade.session;
  const userId = session?.p2p ? state.p2p.selfId : state.cloud.userId;
  if (!session || !userId) return "";
  if (session.player_a_id === userId) return "a";
  if (session.player_b_id === userId) return "b";
  return state.liveTrade.role || "";
}

function otherLiveRole() {
  return liveRole() === "a" ? "b" : liveRole() === "b" ? "a" : "";
}

function liveField(role, suffix) {
  return `player_${role}_${suffix}`;
}

function liveCards(session, role) {
  const cards = session?.[liveField(role, "cards")];
  return Array.isArray(cards) ? cards : [];
}

function liveCoins(session, role) {
  return Math.max(0, Math.floor(Number(session?.[liveField(role, "coins")]) || 0));
}

function liveConfirmed(session, role) {
  return Boolean(session?.[liveField(role, "confirmed")]);
}

function localLiveConfirmed() {
  const role = liveRole();
  return Boolean(role && state.liveTrade.session && liveConfirmed(state.liveTrade.session, role));
}

function renderLiveTrade() {
  const session = state.liveTrade.session;
  const role = liveRole();
  const other = otherLiveRole();
  const active = Boolean(session && role && ["waiting", "active", "completed"].includes(session.status));
  if (ui.tradeCoins) ui.tradeCoins.disabled = localLiveConfirmed();
  if (ui.findLiveTrade) {
    ui.findLiveTrade.disabled = false;
    ui.findLiveTrade.textContent = liveTradeActionLabel();
  }

  if (!session) {
    if (ui.liveTradeTitle) ui.liveTradeTitle.textContent = "Trade direct";
    if (ui.liveTradeStatus) ui.liveTradeStatus.textContent = "Appuie sur Rechercher pour rejoindre le lobby.";
    if (ui.liveTradeRoom) ui.liveTradeRoom.innerHTML = `<p>Aucune session active.</p>`;
    return;
  }

  const opponentName = other ? (session[liveField(other, "name")] || "Joueur") : "En attente";
  const statusText = session.status === "waiting"
    ? "Recherche en cours..."
    : session.status === "completed"
      ? "Trade terminé."
      : session.status === "cancelled"
        ? "Trade annulé."
        : `Connecté avec ${opponentName}.`;
  if (ui.liveTradeTitle) ui.liveTradeTitle.textContent = session.status === "waiting" ? "Recherche de trade" : `Trade avec ${opponentName}`;
  if (ui.liveTradeStatus) ui.liveTradeStatus.textContent = statusText;

  if (!ui.liveTradeRoom) return;
  if (session.status === "waiting") {
    ui.liveTradeRoom.innerHTML = `<p>On attend un autre joueur. Laisse cet onglet ouvert.</p>`;
    return;
  }
  const mine = role ? renderLiveOffer(session, role, "Toi") : "";
  const theirs = other ? renderLiveOffer(session, other, opponentName) : `<p>Ton pote arrive...</p>`;
  ui.liveTradeRoom.innerHTML = `
    <div class="live-offer-grid">
      ${mine}
      ${theirs}
    </div>
  `;
}

function liveTradeActionLabel() {
  const session = state.liveTrade.session;
  if (!session || session.status === "completed" || session.status === "cancelled") return "Rechercher un trade";
  if (session.status === "waiting") return "Annuler la recherche";
  if (session.status === "active" && localLiveConfirmed()) return "Modifier l'offre";
  if (session.status === "active") return "Confirmer l'offre";
  return "Rechercher un trade";
}

function renderLiveOffer(session, role, title) {
  const cards = sanitizeWireItems(liveCards(session, role)).map((wire) => ({ card: state.cardsById.get(wire.id), psa: wire.psa })).filter((item) => item.card);
  const confirmed = liveConfirmed(session, role);
  return `
    <article class="live-offer ${confirmed ? "confirmed" : ""}">
      <header>
        <strong>${title}</strong>
        <span>${confirmed ? "Confirmé" : "Modifiable"}</span>
      </header>
      <b>${creditMoney(liveCoins(session, role))}</b>
      <div class="trade-preview-cards">
        ${cards.length ? cards.map((item) => `<article class="owned-card ${psaVisualClass(item)}" data-card="${item.card.id}">${thumbImageTag(item.card)}<b>${psaLabel(item)}</b></article>`).join("") : `<p>Aucune carte</p>`}
      </div>
    </article>
  `;
}

async function findLiveTrade() {
  return findP2PTrade();
}

async function ensureP2PTrade() {
  if (state.p2p.room && state.p2p.actions) return true;
  if (state.dormant) return false;
  if (state.p2p.connecting) return state.p2p.connecting;
  state.p2p.connecting = connectP2P().finally(() => {
    state.p2p.connecting = null;
  });
  return state.p2p.connecting;
}

// Trystero >= 0.22: les ecouteurs s'enregistrent par appel (room.onPeerJoin(fn), action.onMessage(fn))
// et l'id local vient de room.getSelf(). L'ancienne syntaxe "room.onPeerJoin = fn" plantait (trade casse).
function listen(target, eventName, handler) {
  if (typeof target?.[eventName] === "function") target[eventName](handler);
  else if (target) target[eventName] = handler;
}

function contextPeerId(context) {
  return typeof context === "string" ? context : context?.peerId || "";
}

async function connectP2P() {
  const lib = await import(P2P_IMPORT_URL);
  const room = lib.joinRoom({ appId: P2P_APP_ID }, P2P_ROOM_ID);
  const self = await room.getSelf?.().catch(() => null);
  state.p2p.selfId = self?.peerId || lib.selfId || randomId("peer-");
  const actions = {
    hello: room.makeAction("tcg-hello-v1"),
    match: room.makeAction("tcg-match-v1"),
    offer: room.makeAction("tcg-offer-v1"),
    cancel: room.makeAction("tcg-cancel-v1"),
    complete: room.makeAction("tcg-complete-v1")
  };
  state.p2p.room = room;
  state.p2p.actions = actions;

  listen(room, "onPeerJoin", (context) => {
    const peerId = contextPeerId(context);
    if (!peerId) return;
    state.p2p.peers.add(peerId);
    actions.hello.send(p2pPresencePayload(), { target: peerId }).catch(() => {});
    maybeProposeP2PMatch(peerId);
  });

  listen(room, "onPeerLeave", (context) => {
    const peerId = contextPeerId(context);
    state.p2p.peers.delete(peerId);
    state.p2p.peerNames.delete(peerId);
    state.p2p.searchingPeers.delete(peerId);
    if (state.p2p.proposedTo === peerId) state.p2p.proposedTo = "";
    if (state.p2p.peerId === peerId && state.liveTrade.session?.status === "active") {
      state.liveTrade.session.status = "cancelled";
      state.p2p.peerId = "";
      state.p2p.peerName = "";
      state.p2p.searching = false;
      setTradeMessage("Joueur déconnecté.");
      renderTrade();
    }
  });

  listen(actions.hello, "onMessage", (payload, context) => {
    const peerId = contextPeerId(context);
    state.p2p.peers.add(peerId);
    if (payload?.name) state.p2p.peerNames.set(peerId, sanitizeName(payload.name));
    if (payload?.searching) state.p2p.searchingPeers.add(peerId);
    else state.p2p.searchingPeers.delete(peerId);
    if (payload?.searching) maybeProposeP2PMatch(peerId);
  });

  listen(actions.match, "onMessage", (payload, context) => receiveP2PMatch(payload, contextPeerId(context)));

  listen(actions.offer, "onMessage", (payload, context) => {
    if (contextPeerId(context) !== state.p2p.peerId || !state.liveTrade.session) return;
    applyP2PPeerOffer(payload);
  });

  listen(actions.cancel, "onMessage", (_, context) => {
    if (contextPeerId(context) !== state.p2p.peerId) return;
    state.liveTrade.session = null;
    state.liveTrade.role = "";
    state.p2p.peerId = "";
    state.p2p.peerName = "";
    state.p2p.searching = false;
    setTradeMessage("Trade annulé par l'autre joueur.");
    renderTrade();
  });

  listen(actions.complete, "onMessage", (payload, context) => {
    if (contextPeerId(context) !== state.p2p.peerId || !payload?.session) return;
    if (payload.session.id !== state.liveTrade.session?.id || state.liveTrade.applied.has(payload.session.id)) return;
    setLiveSession({ ...payload.session, status: "completed", p2p: true });
    applyCompletedLiveTrade(state.liveTrade.session).catch((error) => setTradeMessage(`Trade direct: ${error.message}`));
  });

  return true;
}

function p2pPresencePayload() {
  return {
    name: playerName(),
    id: state.player.id,
    searching: state.p2p.searching && !state.p2p.peerId
  };
}

async function findP2PTrade() {
  await ensureP2PTrade();
  if (state.liveTrade.session && !["completed", "cancelled"].includes(state.liveTrade.session.status)) {
    return setTradeMessage("Tu as déjà une session de trade active.");
  }
  state.p2p.searching = true;
  state.p2p.peerId = "";
  state.p2p.peerName = "";
  setLiveSession({
    id: `p2p-wait-${Date.now()}`,
    p2p: true,
    status: "waiting",
    player_a_id: state.p2p.selfId,
    player_a_name: "Toi",
    player_a_cards: [],
    player_b_cards: [],
    player_a_coins: 0,
    player_b_coins: 0,
    player_a_confirmed: false,
    player_b_confirmed: false
  });
  state.p2p.actions.hello.send(p2pPresencePayload()).catch(() => {});
  state.p2p.peers.forEach((peerId) => maybeProposeP2PMatch(peerId));
  setTradeMessage("Recherche lancée.");
  renderTrade();
}

// Poignee de main: on ne propose qu'a un joueur qui cherche aussi, et la session ne demarre
// qu'apres son accuse de reception (avant, un joueur pouvait "matcher" seul).
function maybeProposeP2PMatch(peerId) {
  if (!state.p2p.searching || state.p2p.peerId || state.p2p.proposedTo || !peerId || peerId === state.p2p.selfId) return;
  if (!state.p2p.searchingPeers.has(peerId)) return;
  if (state.p2p.selfId && String(state.p2p.selfId) > String(peerId)) return;
  state.p2p.proposedTo = peerId;
  state.p2p.matchNonce = randomId("m-");
  state.p2p.actions?.match.send({ name: playerName(), nonce: state.p2p.matchNonce }, { target: peerId }).catch(() => {});
  window.setTimeout(() => {
    if (state.p2p.proposedTo !== peerId) return;
    state.p2p.proposedTo = "";
    state.p2p.peers.forEach((id) => maybeProposeP2PMatch(id));
  }, 5000);
}

function receiveP2PMatch(payload, peerId) {
  if (payload?.ack) {
    if (state.p2p.proposedTo !== peerId || payload.nonce !== state.p2p.matchNonce) return;
    state.p2p.proposedTo = "";
    acceptP2PMatch(peerId, payload);
    return;
  }
  if (!state.p2p.searching || state.p2p.peerId || typeof payload?.nonce !== "string") return;
  acceptP2PMatch(peerId, payload);
  state.p2p.actions?.match.send({ ack: true, name: playerName(), nonce: payload.nonce }, { target: peerId }).catch(() => {});
}

function acceptP2PMatch(peerId, payload = {}) {
  if (!state.p2p.searching || state.p2p.peerId) return;
  const selfId = state.p2p.selfId;
  const peerName = payload.name || state.p2p.peerNames.get(peerId) || "Joueur";
  const selfIsA = String(selfId) < String(peerId);
  const session = {
    id: `p2p-${[selfId, peerId].sort().join("-")}-${String(payload.nonce || Date.now()).slice(0, 40)}`,
    p2p: true,
    status: "active",
    player_a_id: selfIsA ? selfId : peerId,
    player_b_id: selfIsA ? peerId : selfId,
    player_a_name: selfIsA ? "Toi" : peerName,
    player_b_name: selfIsA ? peerName : "Toi",
    player_a_cards: [],
    player_b_cards: [],
    player_a_coins: 0,
    player_b_coins: 0,
    player_a_confirmed: false,
    player_b_confirmed: false
  };
  state.p2p.searching = false;
  state.p2p.peerId = peerId;
  state.p2p.peerName = peerName;
  setLiveSession(session);
  state.p2p.actions?.hello.send(p2pPresencePayload()).catch(() => {});
  setTradeMessage("Joueur trouvé.");
  scheduleLiveOfferSync();
  renderTrade();
}

async function updateP2POffer(confirmed = false) {
  const session = state.liveTrade.session;
  const role = liveRole();
  if (!session || session.status !== "active" || !role || !state.p2p.peerId) return setTradeMessage("Aucune session live active.");
  const coins = Math.max(0, Math.floor(Number(ui.tradeCoins?.value) || 0));
  const wire = tradeWireItems();
  if (!validateLiveOffer(wire, coins, { requireValue: confirmed })) return;
  session[liveField(role, "cards")] = wire;
  session[liveField(role, "coins")] = coins;
  session[liveField(role, "confirmed")] = confirmed;
  session.updated_at = new Date().toISOString();
  await state.p2p.actions.offer.send({
    cards: wire,
    coins,
    confirmed,
    name: playerName()
  }, { target: state.p2p.peerId }).catch(() => {});
  setTradeMessage(confirmed ? "Offre confirmée." : "Offre mise à jour.");
  await maybeCompleteLiveTrade(session);
  renderTrade();
}

function applyP2PPeerOffer(payload) {
  const session = state.liveTrade.session;
  const other = otherLiveRole();
  if (!session || session.status !== "active" || !other) return;
  session[liveField(other, "cards")] = sanitizeWireItems(payload.cards);
  session[liveField(other, "coins")] = Math.max(0, Math.floor(Number(payload.coins) || 0));
  session[liveField(other, "confirmed")] = Boolean(payload.confirmed);
  if (payload.name) session[liveField(other, "name")] = payload.name;
  maybeCompleteLiveTrade(session).catch((error) => setTradeMessage(`Trade direct: ${error.message}`));
  renderTrade();
}

/* Legacy Supabase trade path kept below for old local saves. */
async function findCloudLiveTrade() {
  if (!state.cloud.connected) {
    await connectCloud();
    if (!state.cloud.connected) return;
  }
  if (state.liveTrade.session && !["completed", "cancelled"].includes(state.liveTrade.session.status)) {
    return setTradeMessage("Tu as déjà une session de trade active.");
  }
  setTradeMessage("Recherche d'un joueur...");
  const client = state.cloud.client;
  const name = ui.playerName?.value?.trim() || "Dresseur";
  const freshSince = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  await client
    .from("live_trade_sessions")
    .update({ status: "cancelled", updated_at: new Date().toISOString() })
    .eq("player_a_id", state.cloud.userId)
    .eq("status", "waiting");
  const { data: waiting } = await client
    .from("live_trade_sessions")
    .select("*")
    .eq("status", "waiting")
    .neq("player_a_id", state.cloud.userId)
    .gte("created_at", freshSince)
    .order("created_at", { ascending: true })
    .limit(1);

  if (waiting?.length) {
    const candidate = waiting[0];
    const { data, error } = await client
      .from("live_trade_sessions")
      .update({
        player_b_id: state.cloud.userId,
        player_b_code: state.cloud.friendCode,
        player_b_name: name,
        status: "active",
        updated_at: new Date().toISOString()
      })
      .eq("id", candidate.id)
      .eq("status", "waiting")
      .is("player_b_id", null)
      .select("*")
      .single();
    if (!error && data) {
      setLiveSession(data);
      setTradeMessage("Joueur trouvé.");
      await subscribeLiveTradeSession(data.id);
      scheduleLiveOfferSync();
      renderTrade();
      return;
    }
  }

  const { data, error } = await client
    .from("live_trade_sessions")
    .insert({
      player_a_id: state.cloud.userId,
      player_a_code: state.cloud.friendCode,
      player_a_name: name,
      status: "waiting"
    })
    .select("*")
    .single();
  if (error) return setTradeMessage(`Trade direct: ${error.message}`);
  setLiveSession(data);
  await subscribeLiveTradeSession(data.id);
  setTradeMessage("Recherche lancée.");
  renderTrade();
}

async function handleLiveTradeAction() {
  const session = state.liveTrade.session;
  if (!session || session.status === "completed" || session.status === "cancelled") return findLiveTrade();
  if (session.status === "waiting") return cancelLiveTrade();
  if (session.status === "active" && localLiveConfirmed()) return editLiveTrade();
  if (session.status === "active") return updateLiveOffer(true);
}

function setLiveSession(session) {
  state.liveTrade.session = session;
  const userId = session.p2p ? state.p2p.selfId : state.cloud.userId;
  state.liveTrade.role = session.player_a_id === userId ? "a" : session.player_b_id === userId ? "b" : "";
  state.liveTrade.status = session.status || "idle";
}

async function subscribeLiveTradeSession(sessionId) {
  if (state.cloud.liveChannel) await state.cloud.client.removeChannel(state.cloud.liveChannel);
  state.cloud.liveChannel = state.cloud.client
    .channel(`live-trade-${sessionId}`)
    .on("postgres_changes", {
      event: "*",
      schema: "public",
      table: "live_trade_sessions",
      filter: `id=eq.${sessionId}`
    }, (payload) => handleLiveTradeUpdate(payload.new))
    .subscribe();
}

function handleLiveTradeUpdate(session) {
  if (!session?.id) return;
  setLiveSession(session);
  if (session.status === "active") maybeCompleteLiveTrade(session).catch((error) => setTradeMessage(`Trade direct: ${error.message}`));
  if (session.status === "completed") applyCompletedLiveTrade(session).catch((error) => setTradeMessage(`Trade direct: ${error.message}`));
  renderTrade();
}

async function updateLiveOffer(confirmed = false) {
  const session = state.liveTrade.session;
  if (session?.p2p) return updateP2POffer(confirmed);
  const role = liveRole();
  if (!state.cloud.connected || !session || session.status !== "active" || !role) return setTradeMessage("Aucune session live active.");
  const coins = Math.max(0, Math.floor(Number(ui.tradeCoins?.value) || 0));
  if (!validateLiveOffer(state.tradeSelected, coins, { requireValue: confirmed })) return;
  const patch = {
    [liveField(role, "cards")]: [...state.tradeSelected],
    [liveField(role, "coins")]: coins,
    [liveField(role, "confirmed")]: confirmed,
    updated_at: new Date().toISOString()
  };
  const { data, error } = await state.cloud.client
    .from("live_trade_sessions")
    .update(patch)
    .eq("id", session.id)
    .eq("status", "active")
    .select("*")
    .single();
  if (error) return setTradeMessage(`Trade direct: ${error.message}`);
  setLiveSession(data);
  setTradeMessage(confirmed ? "Offre confirmée." : "Offre mise à jour.");
  await maybeCompleteLiveTrade(data);
  renderTrade();
}

function validateLiveOffer(cardIds, coins, options = {}) {
  const requireValue = options.requireValue !== false;
  if (cardIds.length > 3) {
    setTradeMessage("Maximum 3 cartes.");
    return false;
  }
  if (requireValue && !cardIds.length && coins <= 0) {
    setTradeMessage("Dépose au moins une carte ou des crédits.");
    return false;
  }
  if (coins > state.coins) {
    setTradeMessage("Tu n'as pas assez de crédits.");
    return false;
  }
  for (const wire of cardIds) {
    const item = typeof wire === "object" && wire?.uid ? findInventoryItem(wire.uid) : null;
    const entry = state.binder.get(tradeWireCardId(wire));
    if ((wire?.uid && !item) || !entry || entry.count <= 0 || (item && isItemLocked(item.uid))) {
      setTradeMessage("Carte indisponible.");
      return false;
    }
  }
  return true;
}

function scheduleLiveOfferSync() {
  const session = state.liveTrade.session;
  if (!session || session.status !== "active" || localLiveConfirmed()) return;
  if (!session.p2p && !state.cloud.connected) return;
  window.clearTimeout(state.liveTrade.syncTimer);
  state.liveTrade.syncTimer = window.setTimeout(() => {
    updateLiveOffer(false).catch((error) => setTradeMessage(`Trade direct: ${error.message}`));
  }, 250);
}

async function editLiveTrade() {
  const session = state.liveTrade.session;
  const role = liveRole();
  if (!session || session.status !== "active" || !role) return;
  if (session.p2p) {
    session[liveField(role, "confirmed")] = false;
    await state.p2p.actions.offer.send({
      cards: liveCards(session, role),
      coins: liveCoins(session, role),
      confirmed: false,
      name: playerName()
    }, { target: state.p2p.peerId }).catch(() => {});
    setTradeMessage("Confirmation annulée, tu peux modifier.");
    renderTrade();
    return;
  }
  const { data, error } = await state.cloud.client
    .from("live_trade_sessions")
    .update({ [liveField(role, "confirmed")]: false, updated_at: new Date().toISOString() })
    .eq("id", session.id)
    .eq("status", "active")
    .select("*")
    .single();
  if (error) return setTradeMessage(`Trade direct: ${error.message}`);
  setLiveSession(data);
  setTradeMessage("Confirmation annulée, tu peux modifier.");
  renderTrade();
}

async function maybeCompleteLiveTrade(session) {
  if (!session || session.status !== "active" || !liveConfirmed(session, "a") || !liveConfirmed(session, "b")) return;
  if (session.p2p) {
    session.status = "completed";
    await state.p2p.actions?.complete.send({ session }, { target: state.p2p.peerId }).catch(() => {});
    setLiveSession(session);
    await applyCompletedLiveTrade(session);
    return;
  }
  const { data, error } = await state.cloud.client
    .from("live_trade_sessions")
    .update({ status: "completed", updated_at: new Date().toISOString() })
    .eq("id", session.id)
    .eq("status", "active")
    .eq("player_a_confirmed", true)
    .eq("player_b_confirmed", true)
    .select("*")
    .single();
  if (!error && data) {
    setLiveSession(data);
    await applyCompletedLiveTrade(data);
  }
}

async function applyCompletedLiveTrade(session) {
  const role = liveRole();
  const other = otherLiveRole();
  if (!role || !other || state.liveTrade.applied.has(session.id)) return;
  const myCards = liveCards(session, role);
  const theirCards = liveCards(session, other);
  const myCoins = liveCoins(session, role);
  const theirCoins = liveCoins(session, other);
  if (!validateLiveOffer(myCards, myCoins)) return;
  myCards.forEach((wire) => {
    const item = wire?.uid ? findInventoryItem(wire.uid) : null;
    if (item) removeItemsByUid(state.binder.get(item.card.id), new Set([item.uid]));
    else removeOneTradeDuplicate(tradeWireCardId(wire));
  });
  sanitizeWireItems(theirCards).forEach((wire) => {
    const card = state.cardsById.get(wire.id);
    if (card) addToBinder({ card, psa: wire.psa, finish: wire.finish, mutation: wire.mutation });
  });
  state.coins = Math.max(0, Math.round((state.coins - myCoins + theirCoins) * 100) / 100);
  state.tradeSelected = [];
  if (ui.tradeCoins) ui.tradeCoins.value = 0;
  state.liveTrade.applied.add(session.id);
  state.tradesCompleted += 1;
  window.clearTimeout(state.liveTrade.syncTimer);
  setTradeMessage("Trade direct terminé.");
  renderAll();
  saveGame();
  await syncCloudState();
}

function removeOneTradeDuplicate(cardId) {
  const entry = state.binder.get(cardId);
  if (!entry || entry.count <= 0) return;
  removeInventoryItem(entry, worstInventoryItem(entry));
}

async function cancelLiveTrade() {
  const session = state.liveTrade.session;
  if (session?.p2p) {
    if (state.p2p.peerId) {
      await state.p2p.actions?.cancel.send({ id: session.id }, { target: state.p2p.peerId }).catch(() => {});
    }
    state.liveTrade.session = null;
    state.liveTrade.role = "";
    state.p2p.searching = false;
    state.p2p.peerId = "";
    state.p2p.peerName = "";
    state.p2p.proposedTo = "";
    state.p2p.actions?.hello.send(p2pPresencePayload()).catch(() => {});
    window.clearTimeout(state.liveTrade.syncTimer);
    setTradeMessage("Recherche annulée.");
    renderTrade();
    return;
  }
  if (!session || ["completed", "cancelled"].includes(session.status)) {
    state.liveTrade.session = null;
    state.liveTrade.role = "";
    window.clearTimeout(state.liveTrade.syncTimer);
    renderTrade();
    return;
  }
  const { error } = await state.cloud.client
    .from("live_trade_sessions")
    .update({ status: "cancelled", updated_at: new Date().toISOString() })
    .eq("id", session.id);
  if (error) return setTradeMessage(`Trade direct: ${error.message}`);
  state.liveTrade.session = null;
  state.liveTrade.role = "";
  window.clearTimeout(state.liveTrade.syncTimer);
  setTradeMessage("Trade direct annulé.");
  renderTrade();
}

function rememberBestPack(pack) {
  if (!pack.length) return;
  const setId = pack[0].card.setId;
  const value = pack.reduce((sum, item) => sum + itemFinalValue(item), 0);
  const best = [...pack].sort((a, b) => itemFinalValue(b) - itemFinalValue(a) || rarityScore(b.card.rarity) - rarityScore(a.card.rarity))[0]?.card || null;
  const current = state.historyBest.get(setId);
  if (!current || value > current.value) {
    state.historyBest.set(setId, {
      setId,
      setName: pack[0].card.setName,
      value,
      best,
      pack: [...pack]
    });
  }
}

function renderCasino() {
  const balance = document.getElementById("casinoBalance");
  if (balance) balance.textContent = creditMoney(state.coins);
  document.querySelectorAll("[data-casino-game]").forEach((tab) => tab.classList.toggle("active", tab.dataset.casinoGame === state.casinoGame));
  document.querySelectorAll("[data-casino-panel]").forEach((panel) => panel.classList.toggle("active", panel.dataset.casinoPanel === state.casinoGame));
  renderBlackjack();
  renderCrash();
  renderSlots();
  renderRoulette();
  renderCapture();
}

function stakeAmount() {
  const value = Number(ui.casinoStake?.value);
  return Math.max(1, Math.min(Math.max(1, state.coins), Number.isFinite(value) ? value : 5));
}

function canSpend(amount) {
  return state.coins >= amount;
}

function startCrashRound() {
  if (!ui.crashButton || state.crashRunning) return;
  const stake = stakeAmount();
  if (!canSpend(stake)) return pulseNoMoney();
  state.coins -= stake;
  state.crashStake = stake;
  state.crashRunning = true;
  const crashCard = document.querySelector(".crash-card");
  crashCard?.classList.add("running");
  crashCard?.style.setProperty("--crash-progress", "0");
  state.crashCurrent = 1;
  state.crashPoint = randomCrashPoint();
  ui.crashButton.textContent = "Cash out";
  ui.crashStatus.textContent = "Ça monte...";
  state.crashTimer = window.setInterval(() => {
    state.crashCurrent += Math.max(0.01, state.crashCurrent * 0.035);
    const progress = Math.min(100, Math.max(0, Math.log(state.crashCurrent) / Math.log(10) * 100));
    crashCard?.style.setProperty("--crash-progress", progress.toFixed(2));
    ui.crashMultiplier.textContent = `${state.crashCurrent.toFixed(2)}x`;
    if (state.crashCurrent >= state.crashPoint) finishCrash(false);
  }, 90);
  renderCasino();
}

function finishCrash(cashedOut) {
  if (state.crashTimer) window.clearInterval(state.crashTimer);
  state.crashTimer = null;
  state.crashRunning = false;
  document.querySelector(".crash-card")?.classList.remove("running");
  if (cashedOut) {
    const win = Math.round(state.crashStake * state.crashCurrent * 100) / 100;
    state.coins += win;
    ui.crashStatus.textContent = `Cash out à ${state.crashCurrent.toFixed(2)}x • +${creditMoney(win)}`;
  } else {
    ui.crashStatus.textContent = `Crash à ${state.crashPoint.toFixed(2)}x`;
    ui.crashMultiplier.textContent = "Crash";
  }
  state.crashStake = 0;
  ui.crashButton.textContent = `Lancer ${creditMoney(stakeAmount())}`;
  saveGame();
  renderCasino();
}

function randomCrashPoint() {
  const r = Math.max(0.001, Math.random());
  return Math.min(40, Math.max(1.01, 0.99 / r));
}

function spinRoulette(choice) {
  if (ui.rouletteWheel.classList.contains("spinning")) return;
  const stake = stakeAmount();
  if (!canSpend(stake)) return pulseNoMoney();
  const wheel = [0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10, 5, 24, 16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26];
  const redNumbers = new Set([1,3,5,7,9,12,14,16,18,19,21,23,25,27,30,32,34,36]);
  const number = wheel[Math.floor(Math.random() * wheel.length)];
  const result = number === 0 ? "gold" : redNumbers.has(number) ? "red" : "black";
  const labels = { red: "Rouge", black: "Noir", gold: "Zéro" };
  const payout = result === "gold" ? 18 : 2;
  state.coins -= stake;
  ui.rouletteWheel.dataset.result = "";
  ui.rouletteWheel.style.setProperty("--wheel-spin", `${1320 + Math.floor(Math.random() * 360)}deg`);
  ui.rouletteWheel.style.setProperty("--ball-spin", `${-1880 - Math.floor(Math.random() * 540)}deg`);
  ui.rouletteWheel.innerHTML = `<i class="roulette-ball"></i><b class="roulette-number">?</b>`;
  ui.rouletteWheel.classList.add("spinning");
  ui.rouletteStatus.textContent = "La bille tourne...";
  window.setTimeout(() => {
    ui.rouletteWheel.classList.remove("spinning");
    ui.rouletteWheel.innerHTML = `<i class="roulette-ball"></i><b class="roulette-number">${number}</b>`;
    ui.rouletteWheel.dataset.result = result;
    if (choice === result) {
      const win = stake * payout;
      state.coins += win;
      ui.rouletteStatus.textContent = `${labels[result]} ${number} • gagné +${creditMoney(win)}`;
    } else {
      ui.rouletteStatus.textContent = `${labels[result]} ${number} • perdu ${creditMoney(stake)}`;
    }
    saveGame();
    renderCasino();
  }, 1600);
  saveGame();
  renderCasino();
}

function switchMiniGame(game) {
  state.activeMiniGame = game;
  if (game === "mines" && !state.mines.length) newMinesRound();
  renderCasino();
}

function newMinesRound() {
  const bombs = new Set();
  while (bombs.size < 4) bombs.add(Math.floor(Math.random() * 16));
  state.mines = Array.from({ length: 16 }, (_, index) => ({
    bomb: bombs.has(index),
    open: false
  }));
  if (ui.minesStatus) ui.minesStatus.textContent = "Trouve les cases sans bombe.";
  renderMines();
}

function renderMines() {
  if (!ui.minesGrid) return;
  if (!state.mines.length) newMinesRound();
  ui.minesGrid.innerHTML = state.mines.map((cell, index) => `
    <button class="mine-cell ${cell.open ? "open" : ""} ${cell.open && cell.bomb ? "bomb" : ""}" type="button" data-mine="${index}">
      ${cell.open ? (cell.bomb ? "×" : "+") : ""}
    </button>
  `).join("");
}

function openMine(index) {
  const cell = state.mines[index];
  if (!cell || cell.open) return;
  const stake = stakeAmount();
  if (!canSpend(stake)) return pulseNoMoney();
  cell.open = true;
  if (cell.bomb) {
    ui.minesStatus.textContent = "Bombe. Nouvelle grille.";
    state.coins -= stake;
    state.mines.forEach((item) => item.open = true);
  } else {
    const win = Math.round(stake * 0.35 * 100) / 100;
    state.coins += win;
    ui.minesStatus.textContent = `+${creditMoney(win)}`;
  }
  saveGame();
  renderCasino();
}

function pulseNoMoney() {
  document.body.classList.add("no-money");
  window.setTimeout(() => document.body.classList.remove("no-money"), 520);
  renderPlayer();
  renderCasino();
}

function renderPullCard(itemOrCard, options = {}) {
  const item = itemOrCard?.card ? itemOrCard : { card: itemOrCard, psa: "psa6" };
  const card = item.card;
  const count = options.count ? `<b>x${options.count}</b>` : "";
  const psa = psaById(item.psa);

  return `
    <article class="pull-card rarity-${slug(card.rarity)} ${psaVisualClass(item)}">
      <div class="pull-art">
        ${thumbImageTag(card)}
      </div>
      <div class="pull-info">
        <strong>${card.name}</strong>
        <span>${psa.label}${count ? ` • ${count}` : ""}</span>
        <small>${card.setName} #${card.localId || ""}</small>
        <em>${money(itemFinalValue(item), card.currency)}</em>
      </div>
    </article>
  `;
}

function renderCard(card, options = {}) {
  const type = card.types?.[0] || card.category || "Carte";
  const count = options.count ? `<b>x${options.count}</b>` : "";
  const rate = options.pullRate || quickDropRate(card);
  const pullRate = rate ? `<small>Drop ${formatDropRate(rate)}%</small>` : `<small>--%</small>`;
  const attacks = card.attacks?.slice(0, 2).map((attack) => `
    <li>
      <strong>${attack.name || "Attaque"}</strong>
      <span>${attack.cost?.join(" / ") || ""}</span>
      <em>${attack.damage || ""}</em>
    </li>
  `).join("") || `<li><strong>${card.category || "Carte"}</strong><span>${card.stage || ""}</span></li>`;

  return `
    <article class="tcg-card rarity-${slug(card.rarity)}" style="--card-hue:${hashHue(card.id)}deg">
      <div class="foil"></div>
      <header>
        <strong>${card.name}</strong>
        <span>${card.hp ? `${card.hp} PV` : type}</span>
      </header>
      <div class="art">
        ${thumbImageTag(card)}
      </div>
      <div class="card-name-under">${card.name}</div>
      <div class="meta-line">
        <span>${card.rarity}</span>
        ${count}
      </div>
      <ul class="attacks">${attacks}</ul>
      <footer>
        <span>${card.setName} #${card.localId || ""}</span>
        <strong>${money(cardValue(card), card.currency)}</strong>
      </footer>
      <div class="odds">${pullRate}</div>
    </article>
  `;
}

function slug(text) {
  return normalize(text).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "unknown";
}

function hashHue(text) {
  let hash = 0;
  for (const char of String(text)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % 360;
}

async function openBooster(times = 1) {
  if (state.revealPack.length || state.summaryMode) {
    revealNextFullScreen();
    return;
  }

  if (!isSetUnlocked(state.selectedSet)) return;
  const waitMs = (state.boosterCooldownUntil || 0) - Date.now();
  if (waitMs > 0) {
    showToast(`<strong>Doucement !</strong><span>Prochain booster dans ${Math.ceil(waitMs / 1000)} s.</span>`);
    renderSelectedCollectionButtons();
    return;
  }
  const cost = effectiveBoosterCost(state.selectedSet, times);
  if (state.coins < cost) {
    pulseNoMoney();
    if (ui.moneyError) {
      ui.moneyError.textContent = `Pas assez de crédits: il manque ${creditMoney(cost - state.coins)}.`;
    }
    renderSelectedCollectionButtons();
    return;
  }
  if (ui.moneyError) ui.moneyError.textContent = "";
  const freeUsed = Math.min(times, freeBoosterCount(state.selectedSet.id));
  if (freeUsed > 0) {
    state.freeBoosters.set(state.selectedSet.id, Math.max(0, freeBoosterCount(state.selectedSet.id) - freeUsed));
  }
  if (times - freeUsed > 0 && isEmergencyFreeBooster(state.selectedSet)) state.lastFreeBoosterAt = Date.now();
  state.coins = Math.max(0, Math.round((state.coins - cost) * 100) / 100);
  if (cost > 0) queueCoinBurst(-cost);
  state.boosterCooldownUntil = Date.now() + BOOSTER_COOLDOWN_MS;
  const packs = [];
  for (let i = 0; i < times; i += 1) {
    const pack = generatePack(state.selectedSet.id);
    packs.push(pack);
    state.opened += 1;
  }

  // Les cartes payees sont sauvegardees tout de suite (pendingReveal):
  // fermer l'onglet pendant l'ouverture ne fait plus perdre les cartes.
  state.packSession = times > 1 ? { items: [], packs: 0, total: times, cost, setId: state.selectedSet.id, shown: false } : null;
  state.pendingPacks = packs.slice(1);
  state.revealPack = packs[0];
  state.revealIndex = -1;
  state.summaryMode = false;
  renderPlayer();
  flushSave();
  state.packOpeningBusy = true;
  await Promise.race([preloadRevealPack(packs[0]), wait(1800)]);
  state.packOpeningBusy = false;
  startPackReveal(packs[0]);
  runWhenIdle(() => renderPack(), 0);
}

function startPackReveal(pack) {
  state.lastPack = [];
  state.revealPack = pack;
  state.revealIndex = -1;
  state.awaitingPackOpen = true;
  state.packRarityRevealed = false;
  state.packRarityStep = -1;
  state.packOpeningBusy = false;
  state.revealReadyPromise = null;
  state.suspenseItem = null;
  state.suspenseClicksRemaining = 0;
  state.suspenseClicksTotal = 0;
  state.summaryMode = false;
  ui.revealOverlay.classList.remove("is-summary");
  ui.revealOverlay.classList.remove("hidden");
  ui.revealCounter.textContent = "Booster";
  ui.revealStage.innerHTML = renderPackOpening(pack, false);
}

function revealNextFullScreen(options = {}) {
  // La grosse animation ne se saute jamais (ni clic, ni Espace maintenu): c'est le moment fort.
  if (state.walkoutPlaying) return;
  if (Date.now() < (state.revealLockUntil || 0)) return;
  if (state.packOpeningBusy) return;
  ui.revealOverlay.classList.remove("is-walkout");

  if (!state.revealPack.length && !state.summaryMode) {
    closeRevealOverlay();
    return;
  }

  if (state.awaitingPackOpen) {
    state.awaitingPackOpen = false;
    state.packOpeningBusy = true;
    ui.revealCounter.textContent = "Ouverture";
    ui.revealStage.innerHTML = renderPackOpening(state.revealPack, true);
    const crackMs = isLowPerf() ? 0 : PACK_CRACK_MS;
    if (crackMs) window.setTimeout(() => packBurst(ui.revealStage.querySelector(".open-pack")), crackMs - 160);
    window.setTimeout(() => {
      state.packOpeningBusy = false;
      prepareWalkout(state.revealPack);
      revealNextFullScreen();
    }, crackMs);
    return;
  }

  if (state.suspenseItem) {
    advanceSuspenseItem();
    return;
  }

  if (state.summaryMode) {
    if (state.packSession?.shown && !options.fromButton) return;
    if (state.pendingPacks.length) {
      startPackReveal(state.pendingPacks.shift());
      return;
    }
    if (state.packSession && state.packSession.packs > 1 && !state.packSession.shown) {
      renderSessionRecap(state.packSession);
      return;
    }
    closeRevealOverlay();
    return;
  }

  state.revealIndex += 1;
  if (state.revealIndex >= state.revealPack.length) {
    if (state.packSession) {
      state.packSession.items.push(...state.lastPack);
      state.packSession.packs += 1;
    }
    renderPackSummary(state.lastPack);
    rememberBestPack(state.lastPack);
    addXp(packXp(state.lastPack));
    runWhenIdle(() => {
      renderPlayer();
      renderPack();
      saveGame();
    }, 0);
    return;
  }

  const item = state.revealPack[state.revealIndex];
  if (needsSuspense(item.card)) {
    state.suspenseItem = item;
    state.suspenseClicksTotal = suspenseClicksForCard(item.card);
    state.suspenseClicksRemaining = state.suspenseClicksTotal;
    ui.revealCounter.textContent = `${state.revealIndex + 1}/${state.revealPack.length}`;
    ui.revealStage.innerHTML = renderSuspenseCard(item.card);
    return;
  }

  resolvePulledItem(item);
  state.lastPack.push(item);
  ui.revealCounter.textContent = `${state.revealIndex + 1}/${state.revealPack.length}`;
  if (state.walkout?.item === item) {
    playWalkout(item, state.walkout.level);
    state.walkout = null;
    return;
  }
  ui.revealStage.innerHTML = renderRevealCard(item, state.revealIndex === state.revealPack.length - 1);
}

/* ===================== Walkout facon FIFA: la grosse carte arrive en premier ===================== */

function walkoutLevel(item) {
  if (!item?.card) return "";
  const value = itemFinalValue(item);
  const cost = Math.max(1, boosterCost(collectionById(item.card.setId) || state.selectedSet) || 1);
  const grade = psaById(item.psa).grade;
  const hype = cardHypeScore(item.card);
  if (value >= Math.max(cost * 25, 40) || (grade >= 10 && hype >= 10)) return "icon";
  if (value >= Math.max(cost * 8, 12) || hype >= 12 || (grade >= 9 && hype >= 9)) return "gold";
  return "";
}

function prepareWalkout(pack) {
  state.walkout = null;
  if (!Array.isArray(pack) || pack.length < 2) {
    const level = walkoutLevel(pack?.[0]);
    if (level) state.walkout = { item: pack[0], level };
    return;
  }
  let best = null;
  let bestValue = -1;
  pack.forEach((item) => {
    if (!walkoutLevel(item)) return;
    const value = itemFinalValue(item);
    if (value > bestValue) {
      best = item;
      bestValue = value;
    }
  });
  if (!best) return;
  const index = pack.indexOf(best);
  if (index > 0) {
    pack.splice(index, 1);
    pack.unshift(best);
  }
  state.walkout = { item: best, level: walkoutLevel(best) };
}

function renderWalkout(item, level) {
  const card = item.card;
  const set = collectionById(card.setId) || state.selectedSet;
  const logo = set?.logo || set?.symbol || "";
  const psa = psaById(item.psa);
  const stars = Math.max(1, Math.min(5, Math.ceil(effectiveRarityScore(card) / 3)));
  return `
    <div class="walkout walkout-${level}" style="--k:${level === "icon" ? 1.25 : 1}">
      <div class="wo-bg" aria-hidden="true"></div>
      <div class="wo-beams" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
      <div class="wo-rays" aria-hidden="true"></div>
      <div class="wo-flash" aria-hidden="true"></div>
      <div class="wo-clues">
        <div class="wo-clue wo-clue-1">
          ${logo ? `<img src="${escapeAttr(logo)}" alt="" />` : `<b>${escapeAttr(set?.displayName || set?.name || "")}</b>`}
          <small>Série</small>
        </div>
        <div class="wo-clue wo-clue-2 psa-${psa.color}">
          <b>${psa.label}</b>
          <small>Grade</small>
        </div>
        <div class="wo-clue wo-clue-3">
          <span class="wo-stars">${icon("star").repeat(stars)}</span>
          <small>${escapeAttr(card.rarity || "Rareté")}</small>
        </div>
      </div>
      <div class="wo-title">${level === "icon" ? "CARTE LÉGENDAIRE" : "GROS PULL"}</div>
      <div class="wo-card">${renderRevealCard(item, state.revealIndex === state.revealPack.length - 1)}</div>
    </div>
  `;
}

function playWalkout(item, level) {
  ui.revealOverlay.classList.add("is-walkout");
  ui.revealStage.innerHTML = renderWalkout(item, level);
  state.walkoutPlaying = true;
  state.walkoutHoldBlock = true;
  const k = level === "icon" ? 1.25 : 1;
  // Toujours l'animation complete (meme en mode basse performance) et impossible a passer.
  const landAt = Math.round(3200 * k);
  window.clearTimeout(state.walkoutTimer);
  window.clearTimeout(state.walkoutBurstTimer);
  state.walkoutBurstTimer = window.setTimeout(() => {
    const root = ui.revealStage.querySelector(".walkout");
    if (root) root.dataset.burst = "1";
    packBurst(root?.querySelector(".wo-card"), true);
  }, landAt);
  state.walkoutTimer = window.setTimeout(finishWalkout, landAt + 900);
}

function skipWalkout() {
  const root = ui.revealStage.querySelector(".walkout");
  root?.classList.add("skip");
  window.clearTimeout(state.walkoutBurstTimer);
  if (root && !root.dataset.burst) packBurst(root.querySelector(".wo-card"));
  finishWalkout();
}

function finishWalkout() {
  window.clearTimeout(state.walkoutTimer);
  state.walkoutPlaying = false;
  // La carte reste a l'ecran au moins un moment avant de pouvoir passer.
  state.revealLockUntil = Date.now() + 1400;
  ui.revealStage.querySelector(".walkout")?.classList.add("landed");
}

function advanceSuspenseItem() {
  if (!state.suspenseItem) return;
  if (state.suspenseClicksRemaining > 0) {
    state.suspenseClicksRemaining -= 1;
    if (state.suspenseClicksRemaining > 0) {
      ui.revealStage.innerHTML = renderSuspenseCard(state.suspenseItem.card);
      return;
    }
  }
  revealSuspenseItem();
}

function revealSuspenseItem() {
  const item = state.suspenseItem;
  state.suspenseItem = null;
  state.suspenseClicksRemaining = 0;
  state.suspenseClicksTotal = 0;
  resolvePulledItem(item);
  state.lastPack.push(item);
  ui.revealCounter.textContent = `${state.revealIndex + 1}/${state.revealPack.length}`;
  ui.revealStage.innerHTML = renderRevealCard(item, state.revealIndex === state.revealPack.length - 1);
}

function applyAutoSellIfNeeded(item) {
  if (!item || item.isNew || item.wished) return;
  if (shouldAutoSellPull(item)) {
    item.autoSold = true;
    item.autoSoldValue = quickSellValue(item);
    addCoins(item.autoSoldValue);
  }
}

function resolvePulledItem(item) {
  if (!item || item.resolved) return item;
  item.resolved = true;
  item.isNew = ownedCount(item.card.id) === 0;
  if (isWished(item.card.id)) {
    // Carte de la wishlist packee: notification (une par carte et par ouverture).
    item.wished = true;
    showToast(`<strong>💖 Wishlist !</strong><span>Tu as packé ${escapeAttr(item.card.name)} (${psaById(item.psa).label}) • ${money(itemFinalValue(item))}</span>`, { kind: "income" });
  }
  applyAutoSellIfNeeded(item);
  if (!item.autoSold && !item.replacedWorst) {
    const stored = addToBinder(item);
    if (stored?.uid) item.uid = stored.uid;
  }
  return item;
}

function settlePack(remaining, fullPack) {
  remaining.forEach(resolvePulledItem);
  rememberBestPack(fullPack);
  addXp(packXp(fullPack));
}

function settleUnrevealedPacks() {
  let settled = 0;
  if (state.revealPack.length && !state.summaryMode) {
    const rest = state.revealPack.slice(state.revealIndex + 1);
    if (state.suspenseItem) rest.unshift(state.suspenseItem);
    rest.forEach((item) => {
      resolvePulledItem(item);
      state.lastPack.push(item);
    });
    settled += rest.length;
    rememberBestPack(state.lastPack);
    addXp(packXp(state.lastPack));
  }
  state.pendingPacks.forEach((pack) => {
    settlePack(pack, pack);
    settled += pack.length;
  });
  state.pendingPacks = [];
  return settled;
}

function shouldAutoSellPull(item) {
  const entry = state.binder.get(item.card.id);
  if (!entry) return false;
  const samePsaOwned = sortedInventoryItems(entry).some((ownedItem) => psaById(ownedItem.psa).id === psaById(item.psa).id);
  if (!samePsaOwned) return false;
  const grade = psaById(item.psa).grade;
  const rarity = effectiveRarityScore(item.card);
  if (rarity <= 2) return grade < 10;
  if (rarity >= 3) return grade < 6;
  return false;
}

function needsSuspense(card) {
  return false;
}

function suspenseClicksForCard(card) {
  return cardHypeScore(card) >= 12 ? 2 : 1;
}

function renderSuspenseCard(card) {
  const legendary = cardHypeScore(card) >= 12;
  const total = Math.max(1, state.suspenseClicksTotal || suspenseClicksForCard(card));
  const done = Math.max(0, total - state.suspenseClicksRemaining);
  const phase = Math.min(total, done + 1);
  return `
    <div class="rare-suspense ${legendary ? "legendary" : "epic"} phase-${phase}" style="--suspense-progress:${done / total}">
      <div class="suspense-ring"></div>
      <div class="suspense-card-back"></div>
      <strong>!?!?!?!?</strong>
      <span>${state.suspenseClicksRemaining > 1 ? `${state.suspenseClicksRemaining} charges restantes` : "Appuie pour révéler"}</span>
    </div>
  `;
}

function renderPackOpening(pack = [], opening = false) {
  const set = state.selectedSet;
  const logo = set?.logo || set?.symbol || "";
  const best = [...pack].sort((a, b) => cardHypeScore(b.card) - cardHypeScore(a.card))[0]?.card;
  const currentColor = currentPackColorTier();
  const tier = currentColor ? packHypeTier(best) : "normal";
  const rarityClass = currentColor ? `pack-rarity-${currentColor}` : "pack-rarity-hidden";
  const targetReached = state.packRarityStep >= packColorStepForPack(pack);
  return `
    <div class="open-pack-scene">
      <div class="open-pack pack-tier-${tier} ${rarityClass} ${opening ? "is-cracking" : ""}" style="--pack-hue:${hashHue(set?.id || "pack")}deg;${logo ? `--set-logo:url('${logo}')` : ""}">
        <div class="pack-seal"></div>
        ${logo ? `<img class="open-pack-logo" src="${escapeAttr(logo)}" alt="${escapeAttr(set?.displayName || set?.name || "Logo série")}" />` : ""}
        <strong>${set?.displayName || set?.name || "Booster"}</strong>
        <span>${opening ? "Ouverture..." : targetReached && currentColor ? "Appuie encore pour ouvrir" : "Appuie pour ouvrir"}</span>
      </div>
    </div>
  `;
}

function packColorStepForPack(pack = []) {
  const best = [...pack].sort((a, b) => psaById(b.psa).grade - psaById(a.psa).grade || cardHypeScore(b.card) - cardHypeScore(a.card))[0];
  const color = packColorTier(best);
  return Math.max(0, PACK_COLOR_ORDER.indexOf(color));
}

function currentPackColorTier() {
  if (state.packRarityStep < 0) return "";
  return PACK_COLOR_ORDER[Math.min(state.packRarityStep, PACK_COLOR_ORDER.length - 1)] || "";
}

function packHypeTier(card) {
  const score = card ? cardHypeScore(card) : 0;
  if (score >= 13) return "legendary";
  if (score >= 10) return "epic";
  if (score >= 7) return "rare";
  return "normal";
}

function packColorTier(cardOrItem) {
  const grade = cardOrItem?.psa ? psaById(cardOrItem.psa).grade : 6;
  return psaById(grade).color;
}

function cardHypeScore(card) {
  const set = collectionById(card.setId);
  const cost = boosterCost(set || { id: card.setId }) || 1;
  const valueRatio = cardValue(card) / Math.max(1, cost);
  return effectiveRarityScore(card) + Math.min(5, valueRatio * 2);
}

function renderRevealCard(itemOrCard, finalCard) {
  const item = itemOrCard?.card ? itemOrCard : { card: itemOrCard, psa: "psa6" };
  const card = item.card;
  const finish = item.finish === "reverse" ? "reverse" : "normal";
  const psa = psaById(item.psa);
  const foil = psa.grade >= 7;
  const stars = Math.max(1, Math.min(5, Math.ceil(effectiveRarityScore(card) / 3)));
  const score = cardHypeScore(card);
  const tier = score >= 12 ? "legendary" : score >= 9 ? "epic" : score >= 6 ? "rare" : "normal";
  return `
    <div class="big-reveal tier-${tier} variant-${finish} ${psaVisualClass(item)} ${foil ? "foil-card" : ""} ${finalCard ? "final" : ""}">
      <div class="reveal-pills">
        <span class="new-pill ${item.isNew ? "is-new" : ""}">${item.isNew ? "NOUVEAU" : item.autoSold ? "VENDU" : `x${ownedCount(card.id)}`}</span>
      </div>
      <div class="price-badge">${money(itemFinalValue(item), card.currency)}</div>
      <div class="big-card-frame">
        ${cardImage(card) ? imageTag(card) : `<div class="big-missing">${card.name}</div>`}
      </div>
      <div class="stars">${icon("star").repeat(stars)}</div>
      <div class="variant-badge">${item.replacedWorst ? `Meilleur exemplaire gardé • ancien vendu +${money(item.autoSoldValue)}` : item.autoSold ? `Doublon vendu auto +${money(item.autoSoldValue)}` : `${card.rarity} • ${psa.label}`}</div>
    </div>
  `;
}

function renderPackSummary(pack) {
  const value = pack.reduce((sum, item) => sum + itemFinalValue(item), 0);
  const best = [...pack].sort((a, b) => itemFinalValue(b) - itemFinalValue(a) || rarityScore(b.card.rarity) - rarityScore(a.card.rarity))[0]?.card;
  state.summaryMode = true;
  if (state.pendingPacks[0]) preloadRevealPack(state.pendingPacks[0]);
  ui.revealOverlay.classList.add("is-summary");
  ui.revealCounter.textContent = state.pendingPacks.length ? `Encore ${state.pendingPacks.length}` : "Résumé";
  const sorted = [...pack].sort((a, b) => itemFinalValue(b) - itemFinalValue(a));
  const bestItem = sorted[0];
  const set = collectionById(pack[0]?.card?.setId) || state.selectedSet;
  const price = boosterCost(set) || 0;
  const diff = value - price;
  const sellable = summarySellableValue(pack);
  ui.revealStage.innerHTML = `
    <div class="pack-recap">
      <header class="ps-head">
        <div>
          <span class="ps-kicker">${escapeAttr(set?.displayName || set?.name || "Booster")} • ${pack.length} cartes</span>
          <strong>Résumé du booster</strong>
        </div>
        <div class="ps-total">
          <b>${creditMoney(value)}</b>
          ${price ? `<small class="${diff >= 0 ? "is-up" : "is-down"}">${diff >= 0 ? "+" : "−"}${creditMoney(Math.abs(diff))} vs prix du booster</small>` : ""}
        </div>
      </header>
      <div class="ps-body">
        ${bestItem ? `
          <article class="ps-best">
            <span class="ps-tag">Meilleur pull</span>
            <button type="button" class="ps-best-card ${psaVisualClass(bestItem)}" data-card="${bestItem.card.id}">${thumbImageTag(bestItem.card, "loading=\"eager\" decoding=\"async\"")}</button>
            <strong>${escapeAttr(bestItem.card.name)}</strong>
            <small>${psaLabel(bestItem)} • ${creditMoney(itemFinalValue(bestItem))}</small>
          </article>
        ` : ""}
        <div class="ps-grid">
          ${pack.map((item, index) => `
            <div class="ps-cell" style="--i:${index}">
            <button class="ps-card ${item === bestItem ? "is-best" : ""}" type="button" data-card="${item.card.id}" style="--i:${index}">
              ${thumbImageTag(item.card, "loading=\"eager\" decoding=\"async\"")}
              ${item.isNew ? `<i class="ps-new">NEW</i>` : ""}
              <span>${item.autoSold ? "Vendu" : psaLabel(item)} • ${creditMoney(itemFinalValue(item))}</span>
            </button>
            ${wishButton(item.card.id)}
            </div>
          `).join("")}
        </div>
      </div>
      <footer class="ps-actions">
        ${sellable > 0 ? `<button class="ps-sell" type="button" data-sell-summary>Vendre les doublons <b>+${creditMoney(sellable)}</b></button>` : ""}
        <button class="ps-next" type="button">${state.pendingPacks.length ? `Booster suivant (${state.pendingPacks.length})` : state.packSession?.packs > 1 ? "Résumé total" : "Continuer"}</button>
      </footer>
    </div>
  `;
}

// Resume de toutes les ouvertures d'un coup (x10): total, rentabilite, meilleurs pulls.
function renderSessionRecap(session) {
  session.shown = true;
  const items = session.items;
  // La vente des doublons du resume total porte sur toutes les cartes de la session.
  state.lastPack = items;
  const value = items.reduce((sum, item) => sum + itemFinalValue(item), 0);
  const diff = value - session.cost;
  const sorted = [...items].sort((a, b) => itemFinalValue(b) - itemFinalValue(a));
  const top = sorted.slice(0, 12);
  const newCount = items.filter((item) => item.isNew).length;
  const set = collectionById(session.setId);
  const rarities = new Map();
  items.forEach((item) => {
    const key = item.card.rarity || "Autre";
    rarities.set(key, (rarities.get(key) || 0) + 1);
  });
  const rarityList = [...rarities.entries()].sort((a, b) => rarityScore(b[0]) - rarityScore(a[0])).slice(0, 6);
  const sellable = summarySellableValue(items);
  ui.revealOverlay.classList.add("is-summary");
  ui.revealCounter.textContent = "Résumé total";
  ui.revealStage.innerHTML = `
    <div class="pack-recap is-session">
      <header class="ps-head">
        <div>
          <span class="ps-kicker">${escapeAttr(set?.displayName || set?.name || "Boosters")} • ${session.packs} boosters • ${items.length} cartes</span>
          <strong>Résumé total</strong>
        </div>
        <div class="ps-total">
          <b>${creditMoney(value)}</b>
          <small class="${diff >= 0 ? "is-up" : "is-down"}">${diff >= 0 ? "+" : "−"}${creditMoney(Math.abs(diff))} vs ${creditMoney(session.cost)} dépensés</small>
        </div>
      </header>
      <div class="ps-stats">
        <div><b>${creditMoney(value / Math.max(1, session.packs))}</b><span>moyenne par booster</span></div>
        <div><b>${newCount}</b><span>nouvelle${newCount > 1 ? "s" : ""} carte${newCount > 1 ? "s" : ""}</span></div>
        <div><b>${sorted[0] ? creditMoney(itemFinalValue(sorted[0])) : "—"}</b><span>meilleur pull</span></div>
        ${rarityList.map(([rarity, count]) => `<div><b>${count}</b><span>${escapeAttr(rarity)}</span></div>`).join("")}
      </div>
      <div class="ps-grid is-top">
        ${top.map((item, index) => `
          <div class="ps-cell" style="--i:${index}">
          <button class="ps-card ${index === 0 ? "is-best" : ""}" type="button" data-card="${item.card.id}" style="--i:${index}">
            ${thumbImageTag(item.card, "loading=\"eager\" decoding=\"async\"")}
            ${item.isNew ? `<i class="ps-new">NEW</i>` : ""}
            <span>${item.autoSold ? "Vendu" : psaLabel(item)} • ${creditMoney(itemFinalValue(item))}</span>
          </button>
          ${wishButton(item.card.id)}
          </div>
        `).join("")}
      </div>
      <footer class="ps-actions">
        ${sellable > 0 ? `<button class="ps-sell" type="button" data-sell-summary>Vendre tous les doublons <b>+${creditMoney(sellable)}</b></button>` : ""}
        <button class="ps-next" type="button">Terminer</button>
      </footer>
    </div>
  `;
}

function summarySaleItems(pack) {
  const locked = lockedItemUids();
  const remaining = new Map();
  const sale = [];
  for (const item of pack) {
    if (item.autoSold || !item.uid || locked.has(item.uid)) continue;
    const entry = state.binder.get(item.card.id);
    if (!entry || !entry.items?.some((owned) => owned.uid === item.uid)) continue;
    const left = remaining.has(item.card.id) ? remaining.get(item.card.id) : entry.count;
    if (left <= 1) continue;
    remaining.set(item.card.id, left - 1);
    sale.push(item);
  }
  return sale;
}

function summarySellableValue(pack) {
  return summarySaleItems(pack).reduce((sum, item) => sum + quickSellValue(item), 0);
}

function sellSummaryPack() {
  if (!state.summaryMode || !state.lastPack.length) return;
  const sale = summarySaleItems(state.lastPack);
  if (!sale.length) return;
  let total = 0;
  sale.forEach((item) => {
    const entry = state.binder.get(item.card.id);
    if (removeItemsByUid(entry, new Set([item.uid]))) {
      total += quickSellValue(item);
      item.autoSold = true;
    }
  });
  if (total <= 0) return;
  const button = ui.revealStage?.querySelector("[data-sell-summary]");
  if (button) {
    button.textContent = `Vendu • +${money(total)}`;
    button.disabled = true;
  }
  addCoins(total);
  renderPlayer();
  refreshHeavyViews();
}

function closeRevealOverlay() {
  const settled = settleUnrevealedPacks();
  if (settled > 0) showToast(`<strong>Cartes ajoutées</strong><span>${settled} carte${settled > 1 ? "s" : ""} non révélée${settled > 1 ? "s" : ""} rangée${settled > 1 ? "s" : ""} dans ton inventaire.</span>`);
  window.clearTimeout(state.walkoutTimer);
  window.clearTimeout(state.walkoutBurstTimer);
  state.walkoutPlaying = false;
  state.walkout = null;
  state.packSession = null;
  // Le cooldown repart a la fermeture du resume: 1,5 s avant de pouvoir relancer.
  state.boosterCooldownUntil = Math.max(state.boosterCooldownUntil || 0, Date.now() + BOOSTER_COOLDOWN_MS);
  ui.revealOverlay.classList.add("hidden");
  ui.revealOverlay.classList.remove("is-summary", "is-walkout");
  state.summaryMode = false;
  state.revealPack = [];
  state.revealIndex = -1;
  state.awaitingPackOpen = false;
  state.packRarityRevealed = false;
  state.packRarityStep = -1;
  state.packOpeningBusy = false;
  state.revealReadyPromise = null;
  state.suspenseItem = null;
  state.suspenseClicksRemaining = 0;
  state.suspenseClicksTotal = 0;
  state.pendingPacks = [];
  window.setTimeout(() => {
    renderPlayer();
    renderSelectedCollection({ skipPossibleCards: true });
    renderSelectedCollectionButtons();
    renderPack();
    saveGame();
    window.requestIdleCallback?.(() => {
      renderBinder();
      renderFullCollection();
      renderHistory();
    }) || window.setTimeout(() => {
      renderBinder();
      renderFullCollection();
      renderHistory();
    }, 120);
  }, 0);
}

async function refreshVisiblePrices() {
  return Promise.resolve();
}

function generatePack(setId) {
  const cards = state.pullableCardsBySet.get(setId) || [];
  const pack = [];
  const slots = boosterSlots(cards);
  const usedNormalIds = new Set();
  const usedReverseIds = new Set();

  for (const slot of slots) {
    for (let i = 0; i < slot.count; i += 1) {
      const group = chooseSlotGroup(cards, slot, [...usedNormalIds, ...usedReverseIds]);
      const slotPool = poolForSlotGroup(cards, group);
      if (!slotPool.length && slot.optional) continue;
      const variant = group === "reverse" ? "reverse" : "normal";
      const alreadyUsed = variant === "reverse" ? usedReverseIds : usedNormalIds;
      const pool = slotPool.filter((card) => !alreadyUsed.has(card.id));
      const fallbackPool = slotFallbackPool(cards, group).filter((card) => !alreadyUsed.has(card.id));
      const selected = weightedPick(pool.length ? pool : fallbackPool);
      if (!selected) continue;
      alreadyUsed.add(selected.id);
      pack.push(enrichPullItem({
        card: selected,
        pullRate: chanceInPool(selected, pool.length ? pool : fallbackPool),
        count: 1,
        lane: slot.lane,
        finish: variant
      }));
    }
  }
  return orderPack(pack);
}

function boosterSlots(cards = []) {
  return [
    { group: "common", count: 4, lane: 1 },
    { group: "uncommon", count: 3, lane: 2 },
    {
      group: "slot_b",
      count: 2,
      lane: 3,
      choices: [
        { group: "reverse", rate: 0.911 },
        { group: "illustration", rate: 0.077 },
        { group: "special_illustration", rate: 0.012 }
      ]
    },
    {
      group: "slot_c",
      count: 1,
      lane: 4,
      choices: [
        { group: "rare", rate: 0.679 },
        { group: "final_double", rate: 0.167 },
        { group: "final_ultra", rate: 0.067 },
        { group: "final_ace", rate: 0.05 },
        { group: "final_vmax", rate: 0.03 },
        { group: "final_hyper", rate: 0.007 }
      ]
    }
  ];
}

function chooseSlotGroup(cards, slot, usedIds = []) {
  if (!slot.choices) return slot.group;
  const used = new Set(usedIds);
  const availableChoices = effectiveSlotChoices(slot, cards).filter((choice) => {
    return strictPoolForSlotGroup(cards, choice.group).some((card) => !used.has(card.id));
  });
  const choices = availableChoices.length ? availableChoices : effectiveSlotChoices(slot, cards);
  const total = choices.reduce((sum, choice) => sum + choice.rate, 0) || 1;
  let roll = Math.random() * total;
  for (const choice of choices) {
    roll -= choice.rate;
    if (roll <= 0) return choice.group;
  }
  return choices[choices.length - 1]?.group || slot.group;
}

function effectiveSlotChoices(slot, cards) {
  if (!slot.choices) return [];
  return cachedPool(cards, `choices:${slot.group}`, () => computeEffectiveSlotChoices(slot, cards));
}

function computeEffectiveSlotChoices(slot, cards) {
  const choices = slot.choices.map((choice) => ({
    ...choice,
    rate: adjustedChoiceRate(choice, cards)
  }));
  const originalTotal = slot.choices.reduce((sum, choice) => sum + (choice.rate || 0), 0);
  const adjustedTotal = choices.reduce((sum, choice) => sum + (choice.rate || 0), 0);
  const fallbackGroup = SLOT_FALLBACK_GROUP[slot.group];
  const remainder = Math.max(0, originalTotal - adjustedTotal);
  if (fallbackGroup && remainder > 0) {
    const fallback = choices.find((choice) => choice.group === fallbackGroup);
    if (fallback) fallback.rate += remainder;
    else choices.push({ group: fallbackGroup, rate: remainder });
  }
  return choices.filter((choice) => choice.rate > 0);
}

function adjustedChoiceRate(choice, cards) {
  const target = CHASE_POOL_TARGETS[choice.group];
  if (!target) return choice.rate || 0;
  const poolSize = strictPoolForSlotGroup(cards, choice.group).length;
  if (!poolSize) return 0;
  return (choice.rate || 0) * Math.min(1, poolSize / target);
}

function poolForSlotGroup(cards, group) {
  const pool = strictPoolForSlotGroup(cards, group);
  return pool.length ? pool : slotFallbackPool(cards, group);
}

const poolCache = new WeakMap();

function cachedPool(cards, key, compute) {
  let byKey = poolCache.get(cards);
  if (!byKey) {
    byKey = new Map();
    poolCache.set(cards, byKey);
  }
  if (!byKey.has(key)) byKey.set(key, compute());
  return byKey.get(key);
}

function strictPoolForSlotGroup(cards, group) {
  return cachedPool(cards, `strict:${group}`, () => cards.filter((card) => matchesSlot(card, group)));
}

function matchesSlot(card, group) {
  if (isEnergy(card)) return false;
  const effective = effectiveRarityScore(card);
  if (group === "reverse") return card.slot === "common" || card.slot === "uncommon" || card.slot === "rare";
  if (group === "illustration") return card.slot === "illustration" || (effective === 9 && (normalize(card.rarity).includes("illustration") || normalize(card.rarity).includes("magnifique")));
  if (group === "special_illustration") return card.slot === "special_illustration" || effective >= 10 && (normalize(card.rarity).includes("special") || normalize(card.rarity).includes("speciale") || normalize(card.rarity).includes("secret"));
  if (group === "final_double") return card.slot === "final_double" || normalize(card.rarity).includes("double") || /rare holo (v|ex|gx)/.test(normalize(card.rarity));
  if (group === "final_ultra") return card.slot === "final_ultra" || normalize(card.rarity).includes("ultra") || normalize(card.rarity).includes("full art");
  if (group === "final_ace") return card.slot === "final_ace" || normalize(card.rarity).includes("ace");
  if (group === "final_vmax") return card.slot === "final_vmax" || /vmax|vstar|rainbow|arc en ciel/.test(normalize(card.rarity));
  if (group === "final_hyper") return card.slot === "final_hyper" || normalize(card.rarity).includes("hyper") || normalize(card.rarity).includes("gold");
  if (group === "rare") return card.slot === "rare";
  if (group === "uncommon") return card.slot === "uncommon" && effective <= 5;
  if (group === "common") return card.slot === "common" && effective <= 3;
  return card.slot === group;
}

function slotFallbackPool(cards, group) {
  return cachedPool(cards, `fallback:${group}`, () => computeSlotFallbackPool(cards, group));
}

function computeSlotFallbackPool(cards, group) {
  const nonEnergy = cards.filter((card) => !isEnergy(card));
  if (group === "common") {
    return nonEnergy.filter((card) => effectiveRarityScore(card) <= 4).length
      ? nonEnergy.filter((card) => effectiveRarityScore(card) <= 4)
      : nonEnergy;
  }
  if (group === "uncommon") {
    return nonEnergy.filter((card) => effectiveRarityScore(card) <= 6).length
      ? nonEnergy.filter((card) => effectiveRarityScore(card) <= 6)
      : nonEnergy;
  }
  if (group === "reverse") {
    return nonEnergy.filter((card) => effectiveRarityScore(card) <= 4).length
      ? nonEnergy.filter((card) => effectiveRarityScore(card) <= 4)
      : nonEnergy;
  }
  if (group === "illustration") {
    return nonEnergy.filter((card) => effectiveRarityScore(card) >= 8 && effectiveRarityScore(card) <= 10).length
      ? nonEnergy.filter((card) => effectiveRarityScore(card) >= 8 && effectiveRarityScore(card) <= 10)
      : slotFallbackPool(cards, "rare");
  }
  if (group === "special_illustration" || group === "final_hyper") {
    return nonEnergy.filter((card) => effectiveRarityScore(card) >= 10).length
      ? nonEnergy.filter((card) => effectiveRarityScore(card) >= 10)
      : slotFallbackPool(cards, "rare");
  }
  if (group.startsWith("final_")) {
    return slotFallbackPool(cards, "rare");
  }
  return nonEnergy;
}

function isEnergy(card) {
  const category = normalize(card.category);
  const name = normalize(card.name);
  return (category === "energie" || category === "energy") && name.includes("de base") && rarityScore(card.rarity) <= 1;
}

function isHolo(card) {
  const low = normalize(card.rarity);
  return low.includes("holo") || low.includes("ultra") || low.includes("illustration") || low.includes("secret") || low.includes("hyper");
}

function orderPack(pack) {
  return [...pack].sort((a, b) => a.lane - b.lane || compareRarity(a.card, b.card));
}

function compareRarity(a, b) {
  return effectiveRarityScore(a) - effectiveRarityScore(b) || cardValue(a) - cardValue(b);
}

function weightedPick(pool) {
  const total = pool.reduce((sum, card) => sum + adjustedDropWeight(card), 0);
  if (!pool.length || total <= 0) return null;

  let roll = Math.random() * total;
  for (const card of pool) {
    roll -= adjustedDropWeight(card);
    if (roll <= 0) return card;
  }
  return pool[pool.length - 1];
}

function chanceInPool(card, pool) {
  const total = pool.reduce((sum, item) => sum + adjustedDropWeight(item), 0) || 1;
  return adjustedDropWeight(card) / total * 100;
}

function adjustedDropWeight(card) {
  if (card._weight === undefined) card._weight = computeAdjustedDropWeight(card);
  return card._weight;
}

function computeAdjustedDropWeight(card) {
  const base = Number(card.dropWeight);
  if (!Number.isFinite(base) || base <= 0) return 0;
  const multiplier = Number.isFinite(DROP_RATE_MULTIPLIER) ? DROP_RATE_MULTIPLIER : 1;
  const score = effectiveRarityScore(card);
  const value = Math.max(0, cardValue(card));
  const rarityPenalty = Math.pow(0.94, score);
  // v61: plus une carte vaut cher, plus elle est dure a sortir (les ☆ et vieilles holos etaient beaucoup trop faciles).
  const pricePenalty = 1 / Math.pow(1 + value / 15, 0.5);
  const trophyPenalty = value >= 1000 ? 0.35 : value >= 500 ? 0.5 : value >= 200 ? 0.7 : value >= 100 ? 0.85 : 1;
  const hitBoost = score >= 4 ? multiplier : 1;
  return base * hitBoost * rarityPenalty * pricePenalty * trophyPenalty;
}

function addToBinder(cardOrItem) {
  const item = ensureInventoryItem(cardOrItem?.card ? cardOrItem : { card: cardOrItem, psa: "psa6" });
  const card = item.card;
  const entry = state.binder.get(card.id) || { card, count: 0, items: [] };
  entry.count += 1;
  if (!Array.isArray(entry.items)) entry.items = [];
  entry.items.push(item);
  state.binder.set(card.id, entry);
  touchBinder();
  return item;
}

function addPackToBinder(pack = []) {
  pack.forEach((item) => addToBinder(item));
}

function ownedCount(cardId) {
  return state.binder.get(cardId)?.count || 0;
}

function ownedInSet(setId) {
  const bySet = memoBinder("ownedBySet", () => {
    const map = new Map();
    for (const entry of state.binder.values()) map.set(entry.card.setId, (map.get(entry.card.setId) || 0) + 1);
    return map;
  });
  return bySet.get(setId) || 0;
}

function totalPsaSlots() {
  return playableCardsCount() * PSA_GRADES.length;
}

function totalOwnedPsa() {
  return memoBinder("totalOwnedPsa", computeTotalOwnedPsa);
}

function computeTotalOwnedPsa() {
  let total = 0;
  for (const entry of state.binder.values()) {
    total += new Set((entry.items || []).map((item) => psaById(item.psa).grade)).size;
  }
  return total;
}

function psa10Count() {
  return memoBinder("psa10", computePsa10Count);
}

function computePsa10Count() {
  let total = 0;
  for (const entry of state.binder.values()) {
    total += (entry.items || []).filter((item) => psaById(item.psa).grade === 10).length;
  }
  return total;
}

// Deblocage des series dans l'ordre croissant du prix du booster:
// les moins cheres s'etalent du niveau 1 au niveau 75, les plus cheres se debloquent
// avec les Prestiges 3 a 8 (SETS_PER_PRESTIGE series a chaque prestige).
const PRESTIGE_SET_FIRST = 3;
const PRESTIGE_SET_LAST = 8; // les series s'arretent au Prestige 8 (P9/P10 n'en ajoutent pas)
const SETS_PER_PRESTIGE = 8;
function setUnlockPlan() {
  if (!state.data) return { rank: new Map(), levelCount: 1 };
  return memoStatic("setUnlockPlan", () => {
    const sorted = pricedCollections().slice().sort((a, b) => boosterCost(a) - boosterCost(b) || a.name.localeCompare(b.name, "fr"));
    const prestigeSlots = (PRESTIGE_SET_LAST - PRESTIGE_SET_FIRST + 1) * SETS_PER_PRESTIGE;
    const levelCount = Math.max(2, sorted.length - prestigeSlots);
    return { rank: new Map(sorted.map((item, index) => [item.id, index])), levelCount };
  });
}
function unlockRank(collection) {
  return setUnlockPlan().rank.get(collection?.id) ?? 1e6;
}
function unlockPrestige(collection) {
  const { levelCount } = setUnlockPlan();
  const rank = unlockRank(collection);
  if (rank === 1e6 || rank < levelCount) return 0;
  return Math.min(PRESTIGE_SET_LAST, PRESTIGE_SET_FIRST + Math.floor((rank - levelCount) / SETS_PER_PRESTIGE));
}
function unlockLevel(collection) {
  const { levelCount } = setUnlockPlan();
  const rank = unlockRank(collection);
  if (rank >= levelCount) return SETS_UNLOCK_MAX_LEVEL;
  return Math.max(1, Math.min(SETS_UNLOCK_MAX_LEVEL, 1 + Math.round(rank / (levelCount - 1) * (SETS_UNLOCK_MAX_LEVEL - 1))));
}
function isSetUnlocked(collection) {
  const prestige = unlockPrestige(collection);
  if (prestige) return (state.prestige || 0) >= prestige;
  return unlockLevel(collection) <= state.level;
}
function unlockLabel(collection, { long = false } = {}) {
  const prestige = unlockPrestige(collection);
  if (prestige) return long ? `Prestige ${prestige} requis` : `Prestige ${prestige}`;
  return long ? `Niveau ${unlockLevel(collection)} requis` : `Niv. ${unlockLevel(collection)}`;
}

function collectionById(setId) {
  const map = memoStatic("collectionById", () => new Map((state.data?.collections || []).map((item) => [item.id, item])));
  return map.get(setId) || null;
}

// Courbe polynomiale: niv. 10 ~ 190 boosters, niv. 24 (toutes les series) ~ 1 200, niv. 50 ~ 5 500.
// (l'ancienne courbe exponentielle rendait le niveau 50 / Prestige inatteignable)
function xpForLevel(level) {
  if (level <= 1) return 0;
  return Math.round(60 * (level - 1) ** 2);
}

function levelUpReward(level) {
  // Primes faibles: niv 10 ~ 28 €, niv 50 ~ 180 €, niv 100 ~ 400 €.
  return Math.round(2 * level ** 1.15);
}

// XP deux fois plus facile (v55) + bonus pour les cartes rares (sans exploser).
const XP_GAIN_MULTIPLIER = 2;

function cardXp(card) {
  const score = effectiveRarityScore(card);
  const rareBonus = score >= 9 ? (score - 8) ** 1.5 * 1.6 : 0;
  return Math.max(1, Math.round(1 + score * 0.75 + rareBonus + Math.min(12, Math.log2(cardValue(card) + 1) * 1.4)));
}

// Bonus d'XP global (boosters, casino, combats): x1,5 pour tout le monde (divisé par 2 le 10/12/2026).
const GLOBAL_XP_BOOST = 1.5;
function xpMultipliers() {
  return XP_GAIN_MULTIPLIER * GLOBAL_XP_BOOST * (1 + economyBonus("xpBoost") / 100) * prestigeXpMultiplier() * eventXpMultiplier();
}

function packXp(pack) {
  return Math.max(6, Math.round(pack.reduce((sum, item) => sum + cardXp(item.card), 0) * 0.88 * xpMultipliers()));
}

// Casino: XP selon le multiplicateur atteint (jamais selon la somme gagnee). Mise mini 10 € pour eviter le spam a 0,10 €.
const CASINO_XP_MIN_BET = 10;
function casinoXp(mult, bet, anchor = null) {
  if (!(mult > 0) || !(bet >= CASINO_XP_MIN_BET)) return 0;
  const xp = Math.max(1, Math.round(6 * Math.log2(1 + Math.min(mult, 1000)) * xpMultipliers() / XP_GAIN_MULTIPLIER));
  addXp(xp);
  xpBurst(xp, anchor);
  return xp;
}

// Combats: XP fixe (victoire > defaite), pas lie a la valeur des cartes.
function combatXp(won, anchor = null) {
  const xp = Math.round((won ? 40 : 10) * xpMultipliers() / XP_GAIN_MULTIPLIER);
  addXp(xp);
  xpBurst(xp, anchor);
  return xp;
}

function xpBurst(xp, anchor = null) {
  if (isLowPerf() || !(xp > 0)) return;
  const target = anchor || document.querySelector(".level-meta, .player-card, #levelValue") || ui.coins;
  if (!target) return;
  const rect = target.getBoundingClientRect();
  const float = document.createElement("span");
  float.className = "coin-float gain xp-float";
  float.textContent = `+${xp} XP`;
  float.style.left = `${rect.left + rect.width / 2}px`;
  float.style.top = `${rect.top - 18}px`;
  document.body.appendChild(float);
  window.setTimeout(() => float.remove(), 1300);
}

function packValue(pack) {
  return pack.reduce((sum, item) => sum + itemFinalValue(item), 0);
}

function addXp(amount) {
  const before = state.level;
  state.xp += amount;
  syncLevelFromXp();
  if (state.level > before) {
    let reward = 0;
    for (let level = Math.max(before, state.rewardedLevel || 1) + 1; level <= state.level; level += 1) reward += levelUpReward(level);
    state.rewardedLevel = Math.max(state.rewardedLevel || 1, state.level);
    if (reward > 0) {
      addCoins(reward);
      showToast(`<strong>Niveau ${state.level} !</strong><span>Récompense +${creditMoney(reward)}${unlockedCollectionsCount() ? ` • ${unlockedCollectionsCount()} séries débloquées` : ""}</span>`, { kind: "level" });
    }
  }
  renderPlayer();
}

function syncLevelFromXp() {
  state.level = 1;
  const cap = maxLevelCap();
  while (state.level < cap && state.xp >= xpForLevel(state.level + 1)) state.level += 1;
  state.levelCap = maxLevelCap();
}

function nextLevelCapForLevel(level) {
  return Math.min(maxLevelCap(), Math.max(10, Math.ceil(Math.max(1, level) / 10) * 10));
}

function normalizeSleeves(raw = []) {
  const count = sleeveSlotCount();
  const sleeves = Array.from({ length: count }, (_, index) => {
    const existing = raw[index] || {};
    return {
      cardId: existing.cardId || "",
      itemUid: existing.itemUid || "",
      level: Math.max(1, Math.min(MAX_SLEEVE_LEVEL, Number(existing.level) || 1)),
      stored: Math.max(0, Number(existing.stored) || 0)
    };
  });
  return sleeves;
}

function sleeveSlotCount() {
  let count = clamp(Math.round(Number(state.incubatorSlots) || BASE_INCUBATORS), BASE_INCUBATORS, MAX_INCUBATORS);
  if (state.prestige >= 25) count += 1;
  if (state.prestige >= 50) count += 5;
  return count;
}

// v152: le bonus de revenus s'arrete au Prestige 8 (x3). P9/P10 = XP seulement (+ artefacts plus tard).
const PRESTIGE_INCOME_LAST = 8;
function prestigeIncomeMultiplierAt(prestige) {
  return 1 + Math.min(Math.max(0, Number(prestige) || 0), PRESTIGE_INCOME_LAST) * 0.25;
}
function prestigePassiveMultiplier() {
  return prestigeIncomeMultiplierAt(state.prestige);
}

function sleeveItem(slot) {
  const card = state.cardsById.get(slot?.cardId);
  const entry = card ? state.binder.get(card.id) : null;
  if (!entry) return null;
  const items = sortedInventoryItems(entry);
  const item = slot?.itemUid
    ? items.find((ownedItem) => ownedItem.uid === slot.itemUid)
    : items.find((ownedItem) => !busyOutsideSleeves().has(ownedItem.uid) && !state.sleeves.some((other) => other !== slot && other?.itemUid === ownedItem.uid)) || null;
  if (!item) return null;
  if (slot.itemUid !== item.uid) {
    slot.itemUid = item.uid;
    slot.cardId = item.card.id;
  }
  return item;
}

function sleeveLevelMultiplier(slot) {
  const level = Math.max(1, Math.min(MAX_SLEEVE_LEVEL, Number(slot?.level) || 1));
  return sleeveMultiplierAt(level);
}
function sleeveMultiplierAt(level) {
  const early = Math.min(level, SLEEVE_LATE_LEVEL) - 1;
  const late = Math.max(0, level - SLEEVE_LATE_LEVEL);
  return 1 + early * SLEEVE_LEVEL_STEP + late * SLEEVE_LATE_STEP;
}

function sleeveHourlyGain(slot) {
  const item = sleeveItem(slot);
  if (!item) return 0;
  return itemFinalValue(item) * SLEEVE_HOURLY_RATE * sleeveLevelMultiplier(slot) * prestigePassiveMultiplier();
}

function totalSleeveHourlyGain() {
  return memoBinder("sleeveHourly", () => {
    ensureSleeves();
    return state.sleeves.reduce((sum, slot) => sum + sleeveHourlyGain(slot), 0);
  });
}

function ensureSleeves() {
  const count = sleeveSlotCount();
  if (state.sleeves.length !== count) state.sleeves = normalizeSleeves(state.sleeves);
  const busy = busyOutsideSleeves();
  state.sleeves.forEach((slot) => {
    if (!slot?.cardId) return;
    // Carte deja dans un labo de mutation / une expédition: elle sort de l'incubateur (pas de double usage).
    if (slot.itemUid && busy.has(slot.itemUid)) {
      slot.cardId = "";
      slot.itemUid = "";
      return;
    }
    if (!sleeveItem(slot)) {
      slot.cardId = "";
      slot.itemUid = "";
    }
  });
}

// Revenus passifs: un seul horodatage (lastIncomeAt) sert pour le jeu ouvert ET hors ligne.
// - jeu ouvert: tick chaque seconde, credite le temps ecoule depuis lastIncomeAt
// - jeu ferme: au retour, on credite le temps ecoule (plafonne a OFFLINE_CAP_HOURS)
// - horloge reculee: on repart de maintenant sans rien crediter
function accrueSleeveIncome(now = Date.now(), options = {}) {
  if (state.dormant) return 0;
  const last = Number(state.lastIncomeAt) || now;
  if (now < last) {
    state.lastIncomeAt = now;
    return 0;
  }
  // Événement "Double revenus": le temps passé pendant l'événement compte double (même hors ligne).
  const elapsedMs = now - last + eventOverlapMs("income", last, now);
  state.lastIncomeAt = now;
  if (elapsedMs <= 0) return 0;
  ensureSleeves();
  let produced = 0;
  let capped = false;
  state.sleeves.forEach((slot) => {
    const hourly = sleeveHourlyGain(slot);
    if (hourly <= 0) return;
    const cap = incubatorCapacity(slot, hourly);
    const before = Number(slot.stored) || 0;
    // Deja au-dessus du plafond (ancien plafond 24 h): on ne retire rien, on arrete juste de produire.
    const next = before >= cap ? before : Math.min(cap, before + hourly * elapsedMs / 36e5);
    if (next >= cap && before + hourly * elapsedMs / 36e5 > cap) capped = true;
    slot.stored = next;
    produced += Math.max(0, next - before);
  });
  if (options.report && elapsedMs >= 5 * 60 * 1000 && produced >= 0.01) {
    state.offlineReport = { gain: produced, hours: elapsedMs / 36e5, capped };
  }
  return produced;
}

// v152: un incubateur non recolte s'arrete apres 3 h de revenus stockes.
const INCUBATOR_CAP_HOURS = 3;
function incubatorCapacity(slot, hourly = sleeveHourlyGain(slot)) {
  return hourly * INCUBATOR_CAP_HOURS;
}
function incubatorFullLabel(slot) {
  const hourly = sleeveHourlyGain(slot);
  if (!slot?.cardId || hourly <= 0) return "";
  const left = (incubatorCapacity(slot, hourly) - (Number(slot.stored) || 0)) / hourly * 3600;
  if (left <= 0.5) return "Plein";
  const h = Math.floor(left / 3600), m = Math.floor(left % 3600 / 60), sec = Math.floor(left % 60);
  return `Plein dans ${h ? `${h} h ${String(m).padStart(2, "0")}` : m ? `${m} min ${String(sec).padStart(2, "0")}` : `${sec} s`}`;
}

function totalIncubatorStored() {
  return (state.sleeves || []).reduce((sum, slot) => sum + (Number(slot?.stored) || 0), 0);
}

// Recolte a tout moment (des qu'il y a au moins 1 centime).
const INCUBATOR_MIN_COLLECT_MIN = 0;
function incubatorCollectMin(slot) {
  return sleeveHourlyGain(slot) * INCUBATOR_MIN_COLLECT_MIN / 60;
}
function incubatorReady(slot) {
  const stored = Number(slot?.stored) || 0;
  return stored >= 0.01 && (stored >= incubatorCollectMin(slot) - 0.005 || !slot?.cardId);
}

function collectIncubator(index, anchor = null) {
  accrueSleeveIncome(Date.now());
  const slot = state.sleeves[index];
  const amount = Math.floor((Number(slot?.stored) || 0) * 100) / 100;
  if (!slot || amount < 0.01 || !incubatorReady(slot)) return 0;
  slot.stored = Math.max(0, slot.stored - amount);
  state.coins = Math.round((state.coins + amount) * 100) / 100;
  state.sleeveLifetimeEarned += amount;
  coinBurst(amount, anchor || ui.coins);
  renderCoins();
  return amount;
}

function collectAllIncubators() {
  accrueSleeveIncome(Date.now());
  let total = 0;
  state.sleeves.forEach((slot, index) => {
    const el = ui.sleeveGrid?.querySelector(`[data-incubator="${index}"] .inc-dome`);
    const got = collectIncubator(index, el);
    if (got > 0) {
      total += got;
      el?.closest(".incubator")?.classList.remove("is-collected");
      void el?.offsetWidth;
      el?.closest(".incubator")?.classList.add("is-collected");
    }
  });
  if (total > 0) {
    renderSleeves();
    saveGame();
  }
}

function incubatorUnlockCost() {
  const extra = Math.max(0, sleeveSlotCount() - BASE_INCUBATORS);
  // Courbe polynomiale (avant exponentielle 1.6^n: hors de prix a partir des 2/3).
  return Math.round(INCUBATOR_UNLOCK_BASE * ((extra + 1) ** 2.3));
}

function unlockIncubator() {
  if (sleeveSlotCount() >= MAX_INCUBATORS) return;
  const cost = incubatorUnlockCost();
  if (state.coins < cost) return pulseNoMoney();
  accrueSleeveIncome(Date.now());
  state.coins = Math.round((state.coins - cost) * 100) / 100;
  queueCoinBurst(-cost);
  state.incubatorSlots = sleeveSlotCount() + 1;
  state.sleeves = normalizeSleeves(state.sleeves);
  renderPlayer();
  renderSleeves();
  const fresh = ui.sleeveGrid?.querySelector(`[data-incubator="${state.sleeves.length - 1}"]`);
  fresh?.classList.add("is-new");
  saveGame();
}

// Pose automatiquement les cartes qui rapportent le plus dans les incubateurs disponibles.
function autoEquipIncubators() {
  ensureSleeves();
  accrueSleeveIncome(Date.now());
  const busy = busyOutsideSleeves();
  const candidates = [...state.binder.values()]
    .flatMap((entry) => sortedInventoryItems(entry))
    .filter((item) => itemFinalValue(item) > 0 && !busy.has(item.uid))
    .sort((a, b) => itemFinalValue(b) - itemFinalValue(a));
  const used = new Set();
  const picked = [];
  for (const item of candidates) {
    if (used.has(item.uid)) continue;
    used.add(item.uid);
    picked.push(item);
    if (picked.length >= state.sleeves.length) break;
  }
  const before = state.sleeves.map((slot) => slot.itemUid).join("|");
  // Les incubateurs gardent leur niveau: la meilleure carte va dans le meilleur niveau.
  const order = state.sleeves.map((slot, index) => index).sort((a, b) => state.sleeves[b].level - state.sleeves[a].level || a - b);
  order.forEach((slotIndex, rank) => {
    const slot = state.sleeves[slotIndex];
    const item = picked[rank];
    slot.cardId = item ? item.card.id : "";
    slot.itemUid = item ? item.uid : "";
  });
  const changed = before !== state.sleeves.map((slot) => slot.itemUid).join("|");
  state.tradeSelected = state.tradeSelected.filter((uid) => !state.sleeves.some((slot) => slot.itemUid === uid));
  touchBinder();
  renderSleeves();
  if (changed) {
    ui.sleeveGrid?.querySelectorAll(".incubator.filled").forEach((box) => {
      box.classList.remove("is-collected");
      void box.offsetWidth;
      box.classList.add("is-collected");
    });
    showToast(`<strong>Incubateurs optimisés</strong><span>Tes meilleures cartes produisent maintenant <b>${incubatorRate(totalSleeveHourlyGain())}</b>.</span>`, { kind: "income" });
    saveGame();
  } else {
    showToast("<strong>Déjà optimal</strong><span>Tes meilleures cartes sont déjà posées.</span>");
  }
}

function removeFromIncubator(index) {
  const slot = state.sleeves[index];
  if (!slot?.cardId) return;
  accrueSleeveIncome(Date.now());
  slot.cardId = "";
  slot.itemUid = "";
  touchBinder();
  renderSleeves();
  saveGame();
}

function updateIncubatorCounters() {
  const total = totalIncubatorStored();
  const badge = document.querySelector('.tab-button[data-view="sleeve"]');
  if (badge) {
    if (total >= 0.01) badge.dataset.badge = creditMoney(total);
    else delete badge.dataset.badge;
  }
  if (activeView() !== "sleeve" || !ui.sleeveGrid) return;
  ui.sleeveGrid.querySelectorAll("[data-inc-stored]").forEach((el) => {
    const slot = state.sleeves[Number(el.dataset.incStored)];
    const stored = Number(slot?.stored) || 0;
    el.textContent = incubatorStoredLabel(stored);
    const capEl = ui.sleeveGrid.querySelector(`[data-inc-cap="${el.dataset.incStored}"]`);
    if (capEl) capEl.textContent = incubatorFullLabel(slot);
    const box = el.closest(".incubator");
    if (box) {
      const full = stored >= incubatorCapacity(slot) - 0.005 && stored > 0;
      box.classList.toggle("is-full", full);
      box.classList.toggle("is-waiting", !incubatorReady(slot) && stored > 0);
      box.style.setProperty("--fill", Math.min(1, stored / Math.max(0.01, incubatorCapacity(slot))).toFixed(3));
    }
  });
  if (ui.sleeveCollectAll) {
    const ready = (state.sleeves || []).reduce((sum, slot) => sum + (incubatorReady(slot) ? Number(slot.stored) || 0 : 0), 0);
    ui.sleeveCollectAll.disabled = ready < 0.01;
    ui.sleeveCollectAll.textContent = ready >= 0.01 ? `Tout récupérer +${creditMoney(Math.floor(ready * 100) / 100)}` : "Rien à récupérer";
  }
}

function collectOfflineSleeveGains(lastIncomeAt) {
  ensureSleeves();
  state.lastIncomeAt = Number(lastIncomeAt) || Date.now();
  state.lastConnection = Date.now();
  return accrueSleeveIncome(Date.now(), { report: true, force: true });
}

function startIncomeLoop() {
  if (state.incomeTimer) return;
  state.incomeTimer = window.setInterval(() => {
    if (state.dormant) return;
    if (activeView() === "opener" && isCheapestCollection(state.selectedSet) && (freeBoosterReadyIn() > 0 || state.freeCountdownShown)) {
      state.freeCountdownShown = freeBoosterReadyIn() > 0;
      renderSelectedCollectionButtons();
    }
    const gain = accrueSleeveIncome(Date.now(), { report: true });
    if (gain > 0) {
      updateIncubatorCounters();
      if (state.offlineReport) showOfflineReport();
      scheduleSave(15000);
    }
  }, INCOME_TICK_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      const gain = accrueSleeveIncome(Date.now(), { report: true });
      if (gain > 0) {
        updateIncubatorCounters();
        showOfflineReport();
      }
    } else {
      flushSave();
    }
  });
  window.addEventListener("pagehide", flushSave);
}

function renderCoins() {
  animateCoins(state.coins);
  if (ui.marketBalance) ui.marketBalance.textContent = creditMoney(state.coins);
  if (ui.sleeveEarned) ui.sleeveEarned.textContent = money(state.sleeveLifetimeEarned) === "--" ? "0,00 €" : money(state.sleeveLifetimeEarned);
}

function showToast(html, options = {}) {
  let host = document.getElementById("toastHost");
  if (!host) {
    host = Object.assign(document.createElement("div"), { id: "toastHost", className: "toast-host" });
    document.body.appendChild(host);
  }
  const toast = document.createElement("div");
  toast.className = `toast ${options.kind || ""}`;
  toast.innerHTML = html;
  host.appendChild(toast);
  window.requestAnimationFrame(() => toast.classList.add("visible"));
  window.setTimeout(() => {
    toast.classList.remove("visible");
    window.setTimeout(() => toast.remove(), 400);
  }, options.duration || 4200);
}

function showOfflineReport() {
  const report = state.offlineReport;
  state.offlineReport = null;
  if (!report || report.gain <= 0) return;
  const hours = report.hours >= 1
    ? `${Math.floor(report.hours)} h ${String(Math.round((report.hours % 1) * 60)).padStart(2, "0")}`
    : `${Math.max(1, Math.round(report.hours * 60))} min`;
  showToast(`<strong>Bon retour !</strong><span>Tes incubateurs ont produit <b>+${creditMoney(report.gain)}</b> en ${hours}${report.capped ? " (certains sont pleins)" : ""}. Va les récupérer !</span>`, { kind: "income", duration: 6500 });
}

function sleeveUpgradeCost(slot) {
  // Prix fixe: ne depend que du niveau de l'incubateur, jamais de la carte posee dedans.
  // v119: meme prix qu'avant jusqu'au niveau 20, puis +15 % de plus par niveau pour freiner l'inflation.
  const level = slot.level || 1;
  const late = level >= 20 ? 1.15 ** (level - 19) : 1;
  return Math.round(SLEEVE_UPGRADE_BASE_COST * SLEEVE_UPGRADE_COST_MULT * (level ** 1.6) * late * 100) / 100;
}

function levelGateCost() {
  return prestigeCost();
}

function prestigeCost() {
  return Math.round(150000 * ((state.prestige + 1) ** 1.82));
}

function payLevelGate() {
  if (state.level < maxLevelCap() || state.prestige >= MAX_PRESTIGE) return;
  const cost = levelGateCost();
  if (state.coins < cost) return pulseNoMoney();
  state.coins -= cost;
  accrueSleeveIncome(Date.now(), { force: true });
  state.prestige += 1;
  state.opened = 0;
  state.level = 1;
  state.rewardedLevel = 1;
  state.xp = 0;
  state.levelCap = maxLevelCap();
  state.binder = new Map();
  {
    const stored = Math.floor(totalIncubatorStored() * 100) / 100;
    if (stored > 0) {
      state.coins = Math.round((state.coins + stored) * 100) / 100;
      state.sleeveLifetimeEarned += stored;
    }
  }
  state.sleeves = normalizeSleeves([]);
  state.historyBest = new Map();
  state.tradeSelected = [];
  touchBinder();
  renderAll();
  flushSave();
}

function equipSleeve(slotIndex, itemUid) {
  ensureSleeves();
  const slot = state.sleeves[slotIndex];
  if (!slot || !itemUid) return;
  const selectedItem = [...state.binder.values()]
    .flatMap((entry) => sortedInventoryItems(entry))
    .find((item) => item.uid === itemUid);
  if (!selectedItem) return;
  if (busyOutsideSleeves().has(selectedItem.uid)) return showToast("<strong>Carte occupée</strong><span>Elle est dans un labo de mutation ou en expédition.</span>");
  // Un exemplaire ne peut etre que dans un incubateur; ses doublons (meme carte, meme PSA) peuvent aller ailleurs.
  const sameItemElsewhere = state.sleeves.some((otherSlot, index) => index !== slotIndex && sleeveItem(otherSlot)?.uid === selectedItem.uid);
  if (sameItemElsewhere) return showToast("<strong>Déjà posée</strong><span>Cet exemplaire est déjà dans un autre incubateur.</span>");
  accrueSleeveIncome(Date.now(), { force: true });
  slot.cardId = selectedItem.card.id;
  slot.itemUid = selectedItem.uid;
  state.tradeSelected = state.tradeSelected.filter((uid) => uid !== selectedItem.uid);
  touchBinder();
  state.sleevePickerSlot = -1;
  ui.sleevePicker?.classList.add("hidden");
  renderSleeves();
  saveGame();
}

function upgradeSleeve(slotIndex) {
  ensureSleeves();
  const slot = state.sleeves[slotIndex];
  if (!slot || slot.level >= MAX_SLEEVE_LEVEL) return;
  const cost = sleeveUpgradeCost(slot);
  if (state.coins < cost) return pulseNoMoney();
  accrueSleeveIncome(Date.now(), { force: true });
  state.coins -= cost;
  slot.level += 1;
  touchBinder();
  renderPlayer();
  renderSleeves();
  saveGame();
}

function incubatorStoredLabel(stored) {
  const value = Math.max(0, Number(stored) || 0);
  if (value < 1) return `+${value.toLocaleString("fr-FR", { minimumFractionDigits: 3, maximumFractionDigits: 3 })} €`;
  return `+${creditMoney(Math.floor(value * 100) / 100)}`;
}

function incubatorRate(hourly) {
  if (hourly / 60 >= 0.01) return `${creditMoney(hourly / 60)}/min`;
  return `${creditMoney(hourly)}/h`;
}

function incubatorTier(item) {
  const score = cardHypeScore(item.card);
  const grade = psaById(item.psa).grade;
  if (score >= 12 || grade >= 10) return "legendary";
  if (score >= 9 || grade >= 9) return "epic";
  if (score >= 6 || grade >= 7) return "rare";
  return "common";
}

function renderSleeves() {
  if (!ui.sleeveGrid) return;
  ensureSleeves();
  accrueSleeveIncome(Date.now());
  const hourly = totalSleeveHourlyGain();
  if (ui.sleeveStatus) ui.sleeveStatus.textContent = `${state.sleeves.filter((slot) => slot.cardId).length}/${sleeveSlotCount()} occupés`;
  if (ui.sleeveIncome) ui.sleeveIncome.textContent = incubatorRate(hourly);
  if (ui.sleevePrestige) {
    ui.sleevePrestige.textContent = `${sleeveSlotCount()}/${MAX_INCUBATORS}`;
  }
  const slots = state.sleeves.map((slot, index) => {
    const item = sleeveItem(slot);
    const card = item?.card;
    const stored = Number(slot.stored) || 0;
    const cap = incubatorCapacity(slot);
    const full = card && stored > 0 && stored >= cap - 0.005;
    const tier = item ? incubatorTier(item) : "empty";
    const canUpgrade = card && slot.level < MAX_SLEEVE_LEVEL;
    return `
      <article class="incubator tier-${tier} ${card ? "filled" : "empty"} ${full ? "is-full" : ""}" data-incubator="${index}" style="--fill:${card ? Math.min(1, stored / Math.max(0.01, cap)).toFixed(3) : 0};--i:${index}">
        <div class="inc-bubble" ${card || stored > 0 ? "" : "hidden"}><b data-inc-stored="${index}">${incubatorStoredLabel(stored)}</b><span class="inc-full-tag">PLEIN</span></div>
        <button type="button" class="inc-dome" data-inc-${card || stored >= 0.01 ? "collect" : "pick"}="${index}" aria-label="${card ? `Récupérer l'argent de ${escapeAttr(card.name)}` : "Poser une carte"}">
          <span class="inc-glow" aria-hidden="true"></span>
          <span class="inc-beam" aria-hidden="true"></span>
          ${card ? `<span class="inc-card ${psaVisualClass(item)}${mutationClass(item)}">${thumbImageTag(card)}${mutationFx(item)}</span>` : `<span class="inc-empty">${icon("plus")}<b>Poser une carte</b></span>`}
          <span class="inc-pad" aria-hidden="true"><i></i></span>
        </button>
        <div class="inc-info">
          <strong>${card ? card.name : `Incubateur ${index + 1}`}</strong>
          <span>${card ? incubatorRate(sleeveHourlyGain(slot)) : "Vide"}</span>
          ${card ? `<em class="inc-cap" data-inc-cap="${index}">${incubatorFullLabel(slot)}</em>` : ""}
          <small>${card ? `${psaLabel(item)} • Niv. ${slot.level}/${MAX_SLEEVE_LEVEL}` : `Niv. ${slot.level}/${MAX_SLEEVE_LEVEL}`}</small>
          ${card && item.mutation ? mutationBadge(item) : ""}
        </div>
        <div class="inc-actions">
          <button type="button" class="ghost-button" data-inc-pick="${index}">${card ? "Changer" : "Choisir"}</button>
          ${card ? `<button type="button" class="ghost-button inc-remove" data-inc-remove="${index}" aria-label="Retirer la carte" title="Retirer">${icon("cross")}</button>` : ""}
        </div>
        ${card ? `<button type="button" class="inc-level-button" data-inc-upgrade="${index}" ${!canUpgrade || state.coins < sleeveUpgradeCost(slot) ? "disabled" : ""}>
          ${icon("bolt")}<span>${slot.level >= MAX_SLEEVE_LEVEL ? "Niveau max" : `Niv. ${slot.level + 1}<em>x${sleeveMultiplierAt(slot.level + 1).toLocaleString("fr-FR")}</em>`}</span>${slot.level >= MAX_SLEEVE_LEVEL ? "" : `<b>${money(sleeveUpgradeCost(slot))}</b>`}
        </button>` : ""}
        <div hidden>
        </div>
      </article>
    `;
  });
  if (sleeveSlotCount() < MAX_INCUBATORS) {
    const cost = incubatorUnlockCost();
    slots.push(`
      <article class="incubator locked">
        <button type="button" class="inc-dome" data-inc-unlock ${state.coins < cost ? "disabled" : ""}>
          <span class="inc-empty">${icon("lock")}<b>Nouvel incubateur</b><em>${money(cost)}</em></span>
          <span class="inc-pad" aria-hidden="true"><i></i></span>
        </button>
        <div class="inc-info"><strong>${sleeveSlotCount()}/${MAX_INCUBATORS}</strong><span>Débloque un emplacement</span></div>
      </article>
    `);
  }
  ui.sleeveGrid.innerHTML = slots.join("");
  updateIncubatorCounters();
}

function renderPrestige() {
  const ready = state.level >= maxLevelCap();
  const maxed = state.prestige >= MAX_PRESTIGE;
  const cost = prestigeCost();
  const nextMultiplier = maxed ? prestigePassiveMultiplier() : prestigeIncomeMultiplierAt(state.prestige + 1);
  if (ui.prestigeStatus) ui.prestigeStatus.textContent = ready ? `Prestige ${state.prestige}/${MAX_PRESTIGE}` : `Niveau ${maxLevelCap()} requis`;
  if (ui.prestigeLock) ui.prestigeLock.innerHTML = icon(ready ? "unlock" : "lock");
  if (ui.prestigeTitle) ui.prestigeTitle.textContent = ready ? "Prestige prêt" : `Prestige disponible au niveau ${maxLevelCap()}`;
  if (ui.prestigeDescription) {
    ui.prestigeDescription.textContent = ready
      ? "Le Prestige te remet au niveau 1, mais tu gardes tes cartes, ton argent, tes incubateurs et tes labos. En échange, tes incubateurs produisent plus et tu gagnes plus d'XP, pour toujours."
      : `Monte niveau ${maxLevelCap()} pour débloquer le Prestige. Il sert à relancer la progression avec un meilleur multiplicateur permanent sur tes incubateurs.`;
  }
  if (ui.prestigeCurrent) ui.prestigeCurrent.textContent = state.prestige;
  if (ui.prestigeBonus) ui.prestigeBonus.textContent = `x${prestigePassiveMultiplier().toLocaleString("fr-FR", { maximumFractionDigits: 2 })}`;
  if (ui.prestigeNextBonus) ui.prestigeNextBonus.textContent = `x${nextMultiplier.toLocaleString("fr-FR", { maximumFractionDigits: 2 })}`;
  if (ui.prestigeButton) {
    ui.prestigeButton.disabled = !ready || maxed || state.coins < cost;
    ui.prestigeButton.textContent = !ready
      ? `Niveau ${maxLevelCap()} requis`
      : maxed
        ? "Prestige max"
        : `Prestige ${state.prestige + 1} • ${money(cost)}`;
  }
}

function renderSleevePicker() {
  if (!ui.sleevePickerGrid) return;
  const index = state.sleevePickerSlot;
  if (ui.sleevePickerTitle) ui.sleevePickerTitle.textContent = `Poser une carte dans l'incubateur ${index + 1}`;
  const busy = busyOutsideSleeves();
  const slottedUids = new Set(
    state.sleeves
      .map((slot, slotIndex) => slotIndex === index ? null : sleeveItem(slot))
      .filter(Boolean)
      .map((item) => item.uid)
  );
  const items = [...state.binder.values()]
    .flatMap((entry) => sortedInventoryItems(entry))
    .filter((item) => !slottedUids.has(item.uid) && !busy.has(item.uid))
    .sort((a, b) => itemFinalValue(b) - itemFinalValue(a) || a.card.name.localeCompare(b.card.name, "fr"))
    .slice(0, 180);
  ui.sleevePickerGrid.innerHTML = items.length ? items.map((item) => {
    return `
      <button class="owned-card sleeve-picker-item ${psaVisualClass(item)}" type="button" data-sleeve-card="${item.uid}">
        ${thumbImageTag(item.card)}
        <b>x1</b>
        <small>${item.card.name}</small>
      </button>
    `;
  }).join("") : `<p class="empty">Aucune carte disponible.</p>`;
  ui.sleevePicker?.classList.remove("hidden");
}

function achievementStats() {
  const owned = ownedPlayableCardsCount();
  const total = playableCardsCount();
  const completeSets = pricedCollections().filter((set) => ownedInSet(set.id) >= (state.cardsBySet.get(set.id) || []).length && (state.cardsBySet.get(set.id) || []).length > 0);
  const psa10Sets = completeSets.filter((set) => {
    const cards = state.cardsBySet.get(set.id) || [];
    return cards.every((card) => psaCompletionForCard(card.id).some((grade) => grade.grade === 10 && grade.owned));
  });
  const allItems = [...state.binder.values()].flatMap((entry) => entry.items || []);
  const maxPull = Math.max(0, ...allItems.map(itemFinalValue));
  const value = allItems.reduce((sum, item) => sum + itemFinalValue(item), 0);
  const mutated = allItems.filter((item) => item.mutation).length;
  const hacker = allItems.some((item) => item.mutation === "hacker");
  const setIds = new Set([...state.binder.values()].map((entry) => entry.card.setId));
  const foreignJp = [...setIds].some((id) => String(id).startsWith("jp-"));
  const foreignEn = [...setIds].some((id) => collectionById(id)?.language === "en" || String(collectionById(id)?.name || "").startsWith("🇬🇧"));
  const minDrop = Math.min(Infinity, ...[...state.binder.values()].map((entry) => quickDropRate(entry.card)).filter((value) => value > 0));
  return { owned, total, completeSets: completeSets.length, psa10Sets: psa10Sets.length, psa10: psa10Count(), maxPull, minDrop, value, mutated, hacker, foreignJp, foreignEn, vintage: setIds.has("base1") };
}

function achievementUnlocked(id, stats = achievementStats()) {
  const filledSleeves = state.sleeves.filter((slot) => slot.cardId).length;
  switch (id) {
    case "first_booster": return state.opened >= 1;
    case "novice_collector": return stats.owned >= 25;
    case "first_trade": return state.tradesCompleted >= 1;
    case "first_duplicate": return [...state.binder.values()].some((entry) => entry.count > 1);
    case "collector_100": return stats.owned >= 100;
    case "archivist_250": return stats.owned >= 250;
    case "museum_500": return stats.owned >= 500;
    case "master_collector_1000": return stats.owned >= 1000;
    case "catch_them_all": return stats.total > 0 && stats.owned >= stats.total;
    case "series_complete": return stats.completeSets >= 1;
    case "series_legend": return stats.psa10Sets >= 1;
    case "first_psa10": return stats.psa10 >= 1;
    case "psa10_10": return stats.psa10 >= 10;
    case "psa10_100": return stats.psa10 >= 100;
    case "psa10_1000": return stats.psa10 >= 1000;
    case "money_10k": return state.coins >= 10000;
    case "money_100k": return state.coins >= 100000;
    case "money_1m": return state.coins >= 1000000;
    case "money_1b": return state.coins >= 1000000000;
    case "first_sleeve": return filledSleeves >= 1;
    case "sleeve_full_20": return filledSleeves >= BASE_SLEEVE_SLOTS;
    case "prestige_1": return state.prestige >= 1;
    case "prestige_10": return state.prestige >= 10;
    case "prestige_100": return state.prestige >= 100;
    case "lucky_500": return stats.maxPull >= 500;
    case "lucky_2000": return stats.maxPull >= 2000;
    case "jackpot_10000": return stats.maxPull >= 10000;
    case "miracle": return stats.minDrop < 0.001;
    case "addict_1000": return state.opened >= 1000;
    case "no_life_30": return state.loginStreak >= 30;
    case "sleeve_1m": return state.sleeveLifetimeEarned >= 1000000;
    case "boosters_10": return state.opened >= 10;
    case "boosters_100": return state.opened >= 100;
    case "boosters_500": return state.opened >= 500;
    case "boosters_5000": return state.opened >= 5000;
    case "boosters_10000": return state.opened >= 10000;
    case "collector_2500": return stats.owned >= 2500;
    case "collector_5000": return stats.owned >= 5000;
    case "collector_10000": return stats.owned >= 10000;
    case "value_10k": return stats.value >= 10000;
    case "value_100k": return stats.value >= 100000;
    case "value_1m": return stats.value >= 1000000;
    case "sets_5": return stats.completeSets >= 5;
    case "sets_15": return stats.completeSets >= 15;
    case "foreign_jp": return stats.foreignJp;
    case "foreign_en": return stats.foreignEn;
    case "vintage": return stats.vintage;
    case "psa10_50": return stats.psa10 >= 50;
    case "level_10": return state.level >= 10;
    case "level_25": return state.level >= 25;
    case "level_50": return state.level >= 50;
    case "level_100": return state.level >= SETS_UNLOCK_MAX_LEVEL;
    case "prestige_3": return state.prestige >= 3;
    case "prestige_5": return state.prestige >= 5;
    case "prestige_max": return state.prestige >= PRESTIGE_MAX;
    case "first_mutation": return stats.mutated >= 1;
    case "mutations_10": return stats.mutated >= 10;
    case "mutation_top": return stats.hacker;
    case "labs_5": return mutationLabCount() >= 5;
    case "incubators_10": return sleeveSlotCount() >= 10;
    case "sleeve_10k": return state.sleeveLifetimeEarned >= 10000;
    case "trades_10": return state.tradesCompleted >= 10;
    case "showcase_full": return showcaseItems().length >= SHOWCASE_SIZE;
    case "streak_7": return state.loginStreak >= 7;
    case "tcg_king": return ACHIEVEMENT_DEFINITIONS.filter((item) => !["tcg_king", "ultimate_collector"].includes(item.id)).every((item) => state.claimedAchievements.has(item.id) || achievementUnlocked(item.id, stats));
    case "ultimate_collector": return stats.total > 0 && stats.owned >= stats.total && state.prestige >= 100 && stats.psa10 >= 1000 && state.battleWins >= 1000;
    default: return false;
  }
}

function renderAchievements(options = {}) {
  if (!ui.achievementsGrid) return;
  if (!options.force && activeView() !== "achievements") return;
  const stats = achievementStats();
  const isDone = (id) => state.claimedAchievements.has(id) || achievementUnlocked(id, stats);
  const unlocked = ACHIEVEMENT_DEFINITIONS.filter((item) => isDone(item.id)).length;
  if (ui.achievementsStatus) ui.achievementsStatus.textContent = `${unlocked}/${ACHIEVEMENT_DEFINITIONS.length}`;
  if (ui.claimAllAchievements) ui.claimAllAchievements.hidden = true;
  const groups = [...new Set(ACHIEVEMENT_DEFINITIONS.map((item) => item.tier))];
  ui.achievementsGrid.innerHTML = groups.map((group) => `
    <section class="achievement-group">
      <h3>${group}</h3>
      ${ACHIEVEMENT_DEFINITIONS.filter((item) => item.tier === group).map((item) => {
        const done = isDone(item.id);
        return `
          <article class="achievement-card ${done ? "done" : ""}">
            ${medalIcon(item.medal)}
            <div>
              <strong>${item.title}</strong>
              <span>${item.description}</span>
              ${item.reward ? `<small>Récompense : ${item.reward}</small>` : ""}
            </div>
            <em class="ach-state ${done ? "is-done" : ""}">${done ? "✓ Obtenu" : "🔒"}</em>
          </article>
        `;
      }).join("")}
    </section>
  `).join("");
}

function claimAchievement(id) {
  if (state.claimedAchievements.has(id) || !achievementUnlocked(id)) return;
  applyAchievementReward(id);
  state.claimedAchievements.add(id);
  renderPlayer();
  renderAchievements({ force: true });
  renderSelectedCollection({ skipPossibleCards: true });
  runWhenIdle(saveGame, 0);
}

function claimAllAchievements() {
  const stats = achievementStats();
  let claimed = 0;
  ACHIEVEMENT_DEFINITIONS.forEach((item) => {
    if (!item.reward || state.claimedAchievements.has(item.id) || !achievementUnlocked(item.id, stats)) return;
    applyAchievementReward(item.id);
    state.claimedAchievements.add(item.id);
    claimed += 1;
  });
  if (!claimed) return;
  renderPlayer();
  renderAchievements({ force: true });
  renderSelectedCollection({ skipPossibleCards: true });
  runWhenIdle(saveGame, 0);
}

// Succes valides automatiquement: notification en bas a gauche + recompense versee.
function rewardMoney(item) {
  const match = String(item.reward || "").match(/^(\d[\d\s]*)\s*€/);
  return match ? Number(match[1].replace(/\s/g, "")) : 0;
}

function queueAchievementCheck(delay = 1500) {
  if (queueAchievementCheck.timer) return;
  queueAchievementCheck.timer = window.setTimeout(() => {
    queueAchievementCheck.timer = null;
    runWhenIdle(checkAchievements, 0);
  }, delay);
}

function checkAchievements() {
  if (!state.data || state.dormant) return;
  const stats = achievementStats();
  const fresh = [];
  for (let pass = 0; pass < 2; pass += 1) {
    ACHIEVEMENT_DEFINITIONS.forEach((item) => {
      if (state.claimedAchievements.has(item.id) || !achievementUnlocked(item.id, stats)) return;
      applyAchievementReward(item.id);
      state.claimedAchievements.add(item.id);
      fresh.push(item);
    });
  }
  if (!fresh.length) return;
  fresh.slice(0, 4).forEach((item, index) => window.setTimeout(() => showAchievementToast(item), index * 900));
  if (fresh.length > 4) window.setTimeout(() => showAchievementToast({ title: `+${fresh.length - 4} autres succès`, description: "Va voir l'onglet Succès", medal: "trophy" }), 4 * 900);
  renderPlayer();
  renderAchievements();
  scheduleSave(1000);
}

function showAchievementToast(item) {
  let host = document.getElementById("achievementToastHost");
  if (!host) {
    host = Object.assign(document.createElement("div"), { id: "achievementToastHost", className: "ach-toast-host" });
    document.body.appendChild(host);
  }
  const toast = document.createElement("div");
  toast.className = `ach-toast medal-${item.medal || "bronze"}`;
  toast.innerHTML = `${medalIcon(item.medal || "bronze")}<div><small>Succès débloqué</small><strong>${escapeAttr(item.title)}</strong><span>${escapeAttr(item.description || "")}${item.reward ? ` • <b>+${escapeAttr(item.reward)}</b>` : ""}</span></div>`;
  host.appendChild(toast);
  window.requestAnimationFrame(() => toast.classList.add("visible"));
  window.setTimeout(() => {
    toast.classList.remove("visible");
    window.setTimeout(() => toast.remove(), 450);
  }, 5200);
}

function applyAchievementReward(id) {
  const definition = ACHIEVEMENT_DEFINITIONS.find((item) => item.id === id);
  const bonus = definition && !["first_booster", "first_trade", "first_duplicate"].includes(id) ? rewardMoney(definition) : 0;
  if (bonus > 0) {
    state.coins += bonus;
    queueCoinBurst?.(bonus);
  }
  if (id === "first_booster") state.coins += 100;
  if (id === "novice_collector") grantFreeBoosters(10);
  if (id === "first_trade") state.coins += 200;
  if (id === "first_duplicate") state.coins += 50;
  if (id === "series_complete") {
    const completedSet = state.selectedSet && ownedInSet(state.selectedSet.id) >= (state.cardsBySet.get(state.selectedSet.id) || []).length
      ? state.selectedSet
      : pricedCollections().find((set) => {
        const total = (state.cardsBySet.get(set.id) || []).length;
        return total > 0 && ownedInSet(set.id) >= total;
      });
    grantFreeBoosters(10, completedSet?.id);
  }
}

function grantFreeBoosters(count, setId = state.selectedSet?.id || cheapestCollection()?.id) {
  if (!setId) return;
  state.freeBoosters.set(setId, freeBoosterCount(setId) + count);
}

function updateLoginStreak() {
  const today = new Date().toISOString().slice(0, 10);
  if (state.lastLoginDate === today) return;
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  state.loginStreak = state.lastLoginDate === yesterday ? state.loginStreak + 1 : 1;
  state.lastLoginDate = today;
}

function activeView() {
  return [...ui.tabs].find((tab) => tab.classList.contains("active"))?.dataset.view || "opener";
}

function saveGame() {
  scheduleSave(SAVE_DEBOUNCE_MS);
  queueAchievementCheck();
  saveNowIfBigLoss();
}

// Grosse perte d'argent = sauvegarde immediate (locale + compte), pour qu'on ne puisse pas
// revenir a une vieille sauvegarde (rechargement, autre appareil, reconnexion) et effacer la perte.
const BIG_LOSS_MIN = 500;
const BIG_LOSS_SHARE = 0.1;
function saveNowIfBigLoss() {
  if (state.dormant || !state.data) return;
  const coins = Number(state.coins) || 0;
  if (state.lossMark == null || coins > state.lossMark) {
    state.lossMark = coins;
    return;
  }
  const lost = state.lossMark - coins;
  if (lost < Math.max(BIG_LOSS_MIN, state.lossMark * BIG_LOSS_SHARE)) return;
  state.lossMark = coins;
  flushSave();
  if (state.account) {
    state.account.dirty = true;
    if (state.accountUploading) state.accountResave = true;
    else uploadAccountSave().catch(() => {});
  }
}

function scheduleSave(delay = SAVE_DEBOUNCE_MS) {
  if (state.dormant) return;
  if (state.saveTimer && delay >= (state.saveDelay || 0)) return;
  window.clearTimeout(state.saveTimer);
  state.saveDelay = delay;
  state.saveTimer = window.setTimeout(flushSave, delay);
}

function serializeItem(item) {
  return { id: item.card?.id || item.id, psa: legacyItemToPsa(item), finish: item.finish === "reverse" ? "reverse" : "normal" };
}

function unrevealedPacks() {
  const packs = [];
  if (state.revealPack.length && !state.summaryMode) {
    const rest = state.revealPack.slice(state.revealIndex + 1);
    if (state.suspenseItem) rest.unshift(state.suspenseItem);
    if (rest.length) packs.push(rest);
  }
  state.pendingPacks.forEach((pack) => {
    if (pack?.length) packs.push(pack);
  });
  return packs;
}

function flushSave() {
  window.clearTimeout(state.saveTimer);
  state.saveTimer = null;
  state.saveDelay = 0;
  if (state.dormant || !state.data) return;
  const save = {
    version: SAVE_VERSION,
    season: requiredSeason(),
    boosterCooldownUntil: state.boosterCooldownUntil || 0,
    opened: state.opened,
    level: state.level,
    xp: state.xp,
    coins: state.coins,
    totalValue: state.totalValue,
    best: state.best ? { id: state.best.card?.id || state.best.id } : null,
    binder: [...state.binder.values()].map((entry) => ({
      id: entry.card.id,
      count: entry.count,
      items: (entry.items || []).map((item) => ({
        uid: item.uid,
        psa: legacyItemToPsa(item),
        finish: item.finish || "normal",
        ...(item.mutation ? { mutation: item.mutation } : {})
      }))
    })),
    economyUpgradeLevels: [...state.economyUpgradeLevels.entries()],
    sleeves: state.sleeves,
    incubatorSlots: state.incubatorSlots,
    sleeveLifetimeEarned: state.sleeveLifetimeEarned,
    wishlist: state.wishlist,
    flipHistory: state.flipHistory,
    duelDone: state.duelDone,
    crashPaid: state.crashPaid,
    slotJackpot: state.slotJackpot,
    favorites: state.favorites,
    lastConnection: Date.now(),
    lastIncomeAt: state.lastIncomeAt,
    lastFreeBoosterAt: state.lastFreeBoosterAt,
    pendingReveal: unrevealedPacks().map((pack) => pack.map(serializeItem)),
    ah: ahSavePayload(),
    levelCap: state.levelCap,
    rewardedLevel: state.rewardedLevel || state.level,
    prestige: state.prestige,
    mutationLabs: state.mutationLabs,
    mutationLabCount: state.mutationLabCount,
    mutationLabLevels: state.mutationLabLevels,
    dungeons: state.dungeons || [],
    dungeonSlots: dungeonSlotCount(),
    loginStreak: state.loginStreak,
    lastLoginDate: state.lastLoginDate,
    tradesCompleted: state.tradesCompleted,
    battleWins: state.battleWins,
    redeemedTrades: [...state.redeemedTrades],
    claimedAchievements: [...state.claimedAchievements],
    showcase: state.showcase || [],
    freeBoosters: [...state.freeBoosters.entries()],
    profileAvatar: state.profileAvatar,
    liveTradeApplied: [...state.liveTrade.applied],
    historyBest: [...state.historyBest.values()].map((record) => ({
      setId: record.setId,
      value: record.value,
      pack: record.pack.map((item) => ({ id: item.card.id, count: item.count }))
    }))
  };
  try {
    writeSignedSave(JSON.stringify({ ...save, signed: 1 }));
    state.localSaveError = "";
  } catch (error) {
    state.localSaveError = error?.message || "stockage du navigateur plein ou bloqué";
    console.warn("Sauvegarde impossible", error);
  }
  queueCloudSync();
  scheduleAccountSave();
}

function queueCloudSync() {
  if (!state.cloud.connected) return;
  window.clearTimeout(state.cloud.syncTimer);
  state.cloud.syncTimer = window.setTimeout(() => {
    syncCloudState().catch((error) => console.warn("Cloud sync indisponible", error));
  }, 450);
}

// Signature de la sauvegarde locale: modifier la sauvegarde a la main (argent, cartes...) la rend invalide.
const SAVE_SIG_KEY = `${SAVE_KEY}-sig`;
const SAVE_SIG_SALT = "tcg-ev:5f9c2e71:pika:b7d4";
function saveSignature(raw) {
  const text = SAVE_SIG_SALT + raw + SAVE_SIG_SALT.length;
  let h1 = 0xdeadbeef ^ raw.length;
  let h2 = 0x41c6ce57 ^ raw.length;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = globalThis.Math.imul(h1 ^ ch, 2654435761);
    h2 = globalThis.Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = globalThis.Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ globalThis.Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = globalThis.Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ globalThis.Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36);
}
// Copies de securite locales (anciennes saisons, avant chargement du compte...). Une grosse collection
// les rend enormes: le stockage du navigateur (~5 Mo) se remplit et la vraie sauvegarde ne s'ecrit plus.
function pruneSaveCopies({ keepLatestBackup = false } = {}) {
  const copies = [];
  for (let i = 0; i < window.localStorage.length; i += 1) {
    const key = window.localStorage.key(i);
    if (key && key.startsWith(`${SAVE_KEY}-`) && key !== SAVE_SIG_KEY) copies.push(key);
  }
  const backups = copies.filter((key) => /-backup-\d+$/.test(key)).sort();
  const keep = keepLatestBackup ? backups.at(-1) : null;
  copies.forEach((key) => { if (key !== keep) window.localStorage.removeItem(key); });
  window.localStorage.removeItem(LEGACY_SAVE_KEY);
}
function writeSignedSave(raw) {
  try {
    window.localStorage.setItem(SAVE_KEY, raw);
  } catch {
    // Stockage plein: on jette les copies locales (le compte garde la vraie partie) et on reessaie.
    pruneSaveCopies();
    window.localStorage.removeItem(SAVE_KEY);
    window.localStorage.setItem(SAVE_KEY, raw);
  }
  window.localStorage.setItem(SAVE_SIG_KEY, saveSignature(raw));
}
function saveLooksTampered(raw, save) {
  const sig = window.localStorage.getItem(SAVE_SIG_KEY);
  // Les sauvegardes d'avant la signature (sans "signed") sont acceptees une fois, puis signees.
  if (!sig && !save.signed) return false;
  return sig !== saveSignature(raw);
}

// Partie locale inutilisable alors qu'un compte est connecte: on ne joue pas (ni n'envoie) une partie vide,
// on recharge celle du compte. Une seule tentative par session pour ne jamais boucler.
function recoverFromAccount() {
  state.dormant = true;
  state.recovering = true;
  let tried = false;
  try { tried = window.sessionStorage.getItem("tcg-evolutions-recover") === "1"; window.sessionStorage.setItem("tcg-evolutions-recover", "1"); } catch { tried = false; }
  if (tried) {
    state.dormant = false;
    return;
  }
  window.setTimeout(() => {
    if (!state.account) state.account = readAccount();
    if (!state.account) { state.dormant = false; return; }
    downloadAccountSave().catch(() => { state.dormant = false; });
  }, 300);
}

function loadSave() {
  // Menage au demarrage: on ne garde que la derniere copie de secours (les comptes ont la vraie partie sur le serveur).
  try { pruneSaveCopies({ keepLatestBackup: true }); } catch { /* ignore */ }
  try {
    const raw = window.localStorage.getItem(SAVE_KEY) || window.localStorage.getItem(LEGACY_SAVE_KEY);
    if (!raw) return;
    const save = JSON.parse(raw);
    if (saveLooksTampered(raw, save)) {
      try { window.localStorage.setItem(`${SAVE_KEY}-tampered-${Date.now()}`, raw); } catch { /* stockage plein */ }
      window.localStorage.removeItem(SAVE_KEY);
      window.localStorage.removeItem(SAVE_SIG_KEY);
      state.saveTampered = true;
      // Compte connecte: on recharge sa vraie partie depuis le serveur (jamais l'inverse), sans rien ecrire avant.
      if (readAccount()) {
        recoverFromAccount();
        return;
      }
      window.setTimeout(() => showToast("<strong>Sauvegarde modifiée</strong><span>La sauvegarde de cet appareil a été modifiée à la main : elle est ignorée. Connecte-toi à ton compte pour récupérer ta vraie partie.</span>", { duration: 9000 }), 2500);
      return;
    }
    if ((Number(save.season) || 1) < SAVE_SEASON) {
      try { window.localStorage.setItem(`${SAVE_KEY}-season${Number(save.season) || 1}`, raw); } catch { /* stockage plein */ }
      window.localStorage.removeItem(SAVE_KEY);
      window.localStorage.removeItem(LEGACY_SAVE_KEY);
      state.seasonReset = true;
      window.setTimeout(() => showToast("<strong>Nouvelle saison</strong><span>Tout le monde repart de zéro : nouveaux taux de drop, Prestige au niveau 75.</span>", { kind: "income" }), 2500);
      return;
    }
    try { window.sessionStorage.removeItem("tcg-evolutions-recover"); } catch { /* ignore */ }
    state.boosterCooldownUntil = Math.min(Date.now() + BOOSTER_COOLDOWN_MS, Number(save.boosterCooldownUntil) || 0);
    state.opened = save.opened || 0;
    state.level = Math.max(1, save.level || 1);
    state.xp = save.xp || 0;
    syncLevelFromXp();
    state.coins = save.version >= 3 ? Math.max(0, Number(save.coins) || 0) : STARTING_CREDITS;
    state.lastFreeBoosterAt = Number(save.lastFreeBoosterAt) || 0;
    state.totalValue = save.totalValue || 0;
    if (save.best?.id) state.best = state.cardsById.get(save.best.id) || null;
    state.redeemedTrades = new Set(save.redeemedTrades || []);
    state.claimedAchievements = new Set(save.claimedAchievements || []);
    state.showcase = Array.isArray(save.showcase) ? save.showcase.filter((uid) => typeof uid === "string").slice(0, 10) : [];
    state.freeBoosters = new Map(save.freeBoosters || []);
    state.profileAvatar = ["letter", "brand", "set"].includes(save.profileAvatar) ? save.profileAvatar : "letter";
    state.liveTrade.applied = new Set(save.liveTradeApplied || []);
    state.economyUpgradeLevels = new Map(save.economyUpgradeLevels || []);
    {
      // Migration Sleeves -> Incubateurs: on garde les cartes posees, regroupees au debut.
      const rawSlots = Array.isArray(save.sleeves) ? save.sleeves : [];
      if (Number.isFinite(Number(save.incubatorSlots)) && save.incubatorSlots > 0) {
        state.incubatorSlots = Number(save.incubatorSlots);
        state.sleeves = normalizeSleeves(rawSlots);
      } else {
        const filled = rawSlots.filter((slot) => slot?.cardId);
        state.incubatorSlots = Math.max(BASE_INCUBATORS, filled.length);
        state.sleeves = normalizeSleeves(filled);
      }
    }
    state.sleeveLifetimeEarned = Number(save.sleeveLifetimeEarned) || 0;
    state.favorites = Array.isArray(save.favorites) ? save.favorites.map(String).slice(0, 2000) : [];
    state.slotJackpot = Math.max(1000, Math.min(1e9, Number(save.slotJackpot) || 1000));
    state.crashPaid = Array.isArray(save.crashPaid) ? save.crashPaid.filter((id) => typeof id === "string").slice(-60) : [];
    state.duelDone = Array.isArray(save.duelDone) ? save.duelDone.filter((id) => typeof id === "string").slice(-300) : [];
    state.flipHistory = Array.isArray(save.flipHistory) ? save.flipHistory.filter((entry) => entry && typeof entry.id === "string").slice(0, 60) : [];
    state.wishlist = Array.isArray(save.wishlist) ? save.wishlist.map(String).slice(0, 300) : [];
    // L'onglet Paris a ete supprime: les paris sportifs encore en attente sont rembourses.
    const parisRefund = Array.isArray(save.parisBets)
      ? save.parisBets.filter((bet) => bet?.status === "open").reduce((sum, bet) => sum + (Number(bet.stake) || 0), 0)
      : 0;
    if (parisRefund > 0) state.coins = Math.round((state.coins + parisRefund) * 100) / 100;
    // L'ancien onglet Combats a disparu: les paris encore en attente sont rembourses.
    const combatRefund = Array.isArray(save.combatBets)
      ? save.combatBets.filter((bet) => bet?.status === "open").reduce((sum, bet) => sum + (Number(bet.stake) || 0), 0)
      : 0;
    if (combatRefund > 0) state.coins = Math.round((state.coins + combatRefund) * 100) / 100;
    state.levelCap = maxLevelCap();
    state.rewardedLevel = Math.max(Number(save.rewardedLevel) || 1, state.level);
    state.prestige = Math.max(0, Math.min(PRESTIGE_MAX, Number(save.prestige) || 0));
    syncLevelFromXp(); // le niveau max depend du prestige (100 a partir du P6)
    state.rewardedLevel = Math.max(state.rewardedLevel, state.level);
    state.mutationLabCount = Number(save.mutationLabCount) || 1;
    state.mutationLabs = Array.isArray(save.mutationLabs) ? save.mutationLabs.filter((lab) => lab && typeof lab === "object").slice(0, MUTATION_LAB_MAX) : [];
    state.dungeonSlots = clamp(Math.round(Number(save.dungeonSlots) || DUNGEON_SLOTS), DUNGEON_SLOTS, DUNGEON_SLOTS_MAX);
    state.dungeons = Array.isArray(save.dungeons) ? save.dungeons.slice(0, DUNGEON_SLOTS_MAX).map((run) => (run && typeof run === "object" && Array.isArray(run.team) && run.setId ? run : null)) : [];
    if (Array.isArray(save.mutationLabLevels)) {
      state.mutationLabLevels = save.mutationLabLevels.slice(0, MUTATION_LAB_MAX).map((level) => clamp(Math.round(Number(level) || 1), 1, LAB_LEVEL_MAX));
    } else {
      // Ancienne amelioration globale "Vitesse des mutations" (onglet Bonus): chaque labo deja achete
      // recoit le niveau qui donne au moins la meme vitesse.
      const oldLevel = Math.max(1, Math.min(20, Number(new Map(save.economyUpgradeLevels || []).get("labSpeed")) || 1));
      const oldMinutes = 10 - 7 * (oldLevel - 1) / 19;
      const level = clamp(Math.ceil(11 - oldMinutes - 1e-9), 1, LAB_LEVEL_MAX);
      state.mutationLabLevels = Array.from({ length: Math.max(1, Number(save.mutationLabCount) || 1) }, () => level);
    }
    state.loginStreak = Math.max(1, Number(save.loginStreak) || 1);
    state.lastLoginDate = save.lastLoginDate || "";
    state.tradesCompleted = Number(save.tradesCompleted) || 0;
    state.battleWins = Number(save.battleWins) || 0;
    updateLoginStreak();

    state.binder = new Map();
    (save.binder || []).forEach((entry) => {
      const card = state.cardsById.get(entry.id);
      if (!card) return;
      const count = entry.count || 0;
      const items = Array.isArray(entry.items)
        ? entry.items.slice(0, count).map((item) => ensureInventoryItem({ card, uid: item.uid, psa: legacyItemToPsa(item), finish: item.finish || "normal", mutation: validMutation(item.mutation) }, card))
        : [];
      while (items.length < count) items.push(ensureInventoryItem({ card, psa: "psa6", finish: "normal" }, card));
      state.binder.set(card.id, { card, count, items });
    });
    touchBinder();
    loadAhSave(save.ah, save.market);
    collectOfflineSleeveGains(Number(save.lastIncomeAt) || Number(save.lastConnection) || Date.now());
    const recovered = (save.pendingReveal || []).map((pack) => (pack || []).map((raw) => {
      const card = state.cardsById.get(raw?.id);
      return card ? ensureInventoryItem({ card, psa: legacyItemToPsa(raw), finish: raw.finish }, card) : null;
    }).filter(Boolean)).filter((pack) => pack.length);
    if (recovered.length) {
      recovered.forEach((pack) => settlePack(pack, pack));
      state.recoveredCards = recovered.reduce((sum, pack) => sum + pack.length, 0);
    }

    state.historyBest = new Map();
    (save.historyBest || []).forEach((record) => {
      const pack = (record.pack || []).map((item) => {
        const card = state.cardsById.get(item.id);
        return card ? { card, pullRate: 0, count: item.count || 1, lane: 1 } : null;
      }).filter(Boolean);
      if (pack.length) rememberBestPack(pack);
    });
  } catch (error) {
    console.error("Sauvegarde illisible", error);
    if (readAccount()) recoverFromAccount();
    try {
      const raw = window.localStorage.getItem(SAVE_KEY);
      if (raw) window.localStorage.setItem(`${SAVE_KEY}-backup-${Date.now()}`, raw);
    } catch {
      // stockage plein: tant pis pour la copie
    }
  }
}

function clearSession() {
  state.opened = 0;
  state.level = 1;
  state.xp = 0;
  state.coins = STARTING_CREDITS;
  state.totalValue = 0;
  state.best = null;
  state.binder = new Map();
  state.lastPack = [];
  state.historyBest = new Map();
  state.redeemedTrades = new Set();
  state.claimedAchievements = new Set();
  state.showcase = [];
  state.freeBoosters = new Map();
  state.revealQueue = [];
  state.revealPack = [];
  state.revealIndex = -1;
  state.awaitingPackOpen = false;
  state.packRarityRevealed = false;
  state.packRarityStep = -1;
  state.packOpeningBusy = false;
  state.revealReadyPromise = null;
  state.suspenseItem = null;
  state.suspenseClicksRemaining = 0;
  state.suspenseClicksTotal = 0;
  state.pendingPacks = [];
  state.summaryMode = false;
  state.upgradeFilter = "";
  state.upgradeMultiplier = 1.5;
  state.upgradeSourceUids = [];
  state.upgradeTargetId = "";
  state.upgradeAnimating = false;
  state.upgradeMessage = "";
  state.economyUpgradeLevels = new Map();
  state.sleeves = normalizeSleeves([]);
  state.sleeveLifetimeEarned = 0;
  state.wishlist = [];
  state.flipHistory = [];
  state.favorites = [];
  state.profileAvatar = "letter";
  state.lastConnection = Date.now();
  state.lastIncomeAt = Date.now();
  state.lastFreeBoosterAt = 0;
  state.rewardedLevel = 1;
  state.tradeSelected = [];
  state.ah.appliedMail = [];
  state.ah.paid = {};
  state.ah.pendingPosts = [];
  touchBinder();
  state.levelCap = maxLevelCap();
  state.prestige = 0;
  state.mutationLabs = [];
  state.mutationLabCount = 1;
  state.mutationLabLevels = [];
  state.dungeons = [];
  state.dungeonSlots = DUNGEON_SLOTS;
  state.prestigeKeep = [];
  state.tradesCompleted = 0;
  state.battleWins = 0;
  state.liveTrade.applied = new Set();
  window.localStorage.removeItem(SAVE_KEY);
  window.localStorage.removeItem(LEGACY_SAVE_KEY);
}

/* ===================== Identite joueur & garde multi-onglets ===================== */

function randomId(prefix = "") {
  const bytes = new Uint8Array(8);
  (window.crypto || {}).getRandomValues?.(bytes);
  return prefix + Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("") + Date.now().toString(36).slice(-4);
}

function loadPlayerIdentity() {
  let stored = null;
  try {
    stored = JSON.parse(window.localStorage.getItem(PLAYER_KEY) || "null");
  } catch {
    stored = null;
  }
  state.player.id = typeof stored?.id === "string" && stored.id ? stored.id : randomId("p-");
  state.player.name = sanitizeName(stored?.name || "");
  state.player.key = typeof stored?.key === "string" && stored.key.length >= 32 ? stored.key : randomId("k-") + randomId("") + randomId("");
  savePlayerIdentity();
}

function savePlayerIdentity() {
  try {
    window.localStorage.setItem(PLAYER_KEY, JSON.stringify(state.player));
  } catch {
    // ignore
  }
}

function sanitizeName(name) {
  return String(name || "").replace(/[<>&"'`]/g, "").replace(/\s+/g, " ").trim().slice(0, 18);
}

// Connecte = le pseudo est celui du compte (plus besoin de le choisir pour la roue ou l'HDV).
function syncAccountName() {
  const name = sanitizeName(state.account?.name || "");
  if (name && state.player.name !== name) {
    state.player.name = name;
    savePlayerIdentity();
  }
  return Boolean(name);
}

function playerName() {
  syncAccountName();
  return state.player.name || `Dresseur-${state.player.id.slice(2, 6).toUpperCase()}`;
}

// Un seul onglet actif: sinon deux onglets = revenus x2 et sauvegardes qui s'ecrasent.
async function setupTabGuard() {
  if (!("BroadcastChannel" in window)) return;
  const tabId = randomId("t-");
  const channel = new BroadcastChannel(TAB_CHANNEL);
  state.tabChannel = channel;
  let released = false;
  channel.onmessage = (event) => {
    const data = event.data || {};
    if (data.type === "claim" && data.id !== tabId) {
      goDormant();
      channel.postMessage({ type: "released", to: data.id });
    }
    if (data.type === "released" && data.to === tabId) released = true;
  };
  channel.postMessage({ type: "claim", id: tabId });
  const started = Date.now();
  while (!released && Date.now() - started < 250) await wait(25);
}

function goDormant() {
  if (state.dormant) return;
  flushSave();
  state.dormant = true;
  window.clearInterval(state.incomeTimer);
  state.incomeTimer = null;
  try {
    state.p2p.room?.leave?.();
  } catch {
    // ignore
  }
  state.p2p.room = null;
  state.p2p.actions = null;
  const overlay = document.createElement("div");
  overlay.className = "dormant-overlay";
  overlay.innerHTML = `
    <div class="dormant-card">
      <strong>Jeu ouvert dans un autre onglet</strong>
      <p>Pour protéger ta sauvegarde et tes revenus, un seul onglet peut jouer à la fois.</p>
      <button class="primary-button" type="button">Jouer ici</button>
    </div>
  `;
  overlay.querySelector("button").addEventListener("click", () => window.location.reload());
  document.body.appendChild(overlay);
}

/* ===================== Effet 3D holographique au survol (boosters / cartes) ===================== */
// Chaque element suit la souris avec un ressort (lissage), et les cartes recoivent un reflet holo.

const TILT_TARGETS = [
  { selector: ".detail-card-frame, .big-card-frame", strength: 24, glare: true, glareMax: 0.75, scale: 1.04, perspective: 1100 },
  { selector: ".pack-card, .open-pack", strength: 16, glare: false, scale: 1.04 },
  { selector: ".owned-card, .possible-card, .summary-card, .ps-card, .ps-best-card, .upgrade-card, .inc-card, .market-art, .market-sell-preview", strength: 14, glare: true, glareMax: 0.45, scale: 1.06 },
  { selector: ".market-card, .achievement-card, .collection-card", strength: 4, glare: false, scale: 1.01 }
];
const TILT_SELECTOR = TILT_TARGETS.map((target) => target.selector).join(", ");
const tilts = new Map();
let tiltFrame = 0;

function tiltConfig(el) {
  return TILT_TARGETS.find((target) => el.matches(target.selector)) || TILT_TARGETS[2];
}

function ensureGlare(el) {
  if (el.querySelector(":scope > .holo-glare")) return;
  const glare = document.createElement("span");
  glare.className = "holo-glare";
  glare.setAttribute("aria-hidden", "true");
  el.appendChild(glare);
}

function tiltLoop() {
  tiltFrame = 0;
  let moving = false;
  tilts.forEach((entry, el) => {
    entry.x += (entry.tx - entry.x) * 0.2;
    entry.y += (entry.ty - entry.y) * 0.2;
    entry.s += (entry.ts - entry.s) * 0.2;
    const settled = Math.abs(entry.tx - entry.x) < 0.002 && Math.abs(entry.ty - entry.y) < 0.002 && Math.abs(entry.ts - entry.s) < 0.002;
    if (settled && !entry.active) {
      el.classList.remove("is-tilting");
      el.style.removeProperty("transform");
      tilts.delete(el);
      return;
    }
    moving = true;
    const { strength, perspective } = entry.config;
    // Une seule propriete inline (transform, compositee par le GPU) au lieu de variables CSS
    // qui forcaient le recalcul de style de toute la carte a chaque image.
    el.style.setProperty(
      "transform",
      `perspective(${perspective || 900}px) rotateX(${(-entry.y * strength).toFixed(2)}deg) rotateY(${(entry.x * strength).toFixed(2)}deg) scale(${entry.s.toFixed(4)})`,
      "important"
    );
    if (entry.glare) {
      entry.glare.style.setProperty("--mx", `${((entry.x + 0.5) * 100).toFixed(1)}%`);
      entry.glare.style.setProperty("--my", `${((entry.y + 0.5) * 100).toFixed(1)}%`);
      entry.glare.style.opacity = (Math.min(1, Math.hypot(entry.x, entry.y) * 2) * entry.config.glareMax + 0.15 * (entry.s > 1.001 ? 1 : 0)).toFixed(3);
    }
  });
  if (moving) tiltFrame = window.requestAnimationFrame(tiltLoop);
}

function kickTilt() {
  if (!tiltFrame) tiltFrame = window.requestAnimationFrame(tiltLoop);
}

function setupTilt() {
  if (window.matchMedia?.("(hover: none)").matches) return;
  let current = null;
  const release = (el) => {
    const entry = el && tilts.get(el);
    if (!entry) return;
    entry.active = false;
    entry.tx = 0;
    entry.ty = 0;
    entry.ts = 1;
    if (entry.glare) entry.glare.style.opacity = "0";
    kickTilt();
  };
  document.addEventListener("pointermove", (event) => {
    if (event.pointerType === "touch" || isLowPerf()) return;
    let el = event.target.closest?.(TILT_SELECTOR) || null;
    if (el?.classList.contains("is-cracking")) el = null;
    if (el !== current) {
      release(current);
      current = el;
    }
    if (!el) return;
    let entry = tilts.get(el);
    const now = performance.now();
    if (!entry) {
      const config = tiltConfig(el);
      entry = { x: 0, y: 0, s: 1, tx: 0, ty: 0, ts: 1, config, active: true, rect: null, rectAt: 0, glare: null };
      tilts.set(el, entry);
      if (config.glare) {
        ensureGlare(el);
        entry.glare = el.querySelector(":scope > .holo-glare");
      }
      el.classList.add("is-tilting");
    }
    // Le rectangle est lu sans la transformation en cours (mis en cache), sinon la carte "tremble".
    if (!entry.rect || now - entry.rectAt > 400) {
      if (!entry.rect) entry.rect = el.getBoundingClientRect();
      else if (!entry.active || entry.s < 1.0005) entry.rect = el.getBoundingClientRect();
      entry.rectAt = now;
    }
    const rect = entry.rect;
    if (!rect.width || !rect.height) return;
    entry.active = true;
    entry.tx = clamp((event.clientX - rect.left) / rect.width, 0, 1) - 0.5;
    entry.ty = clamp((event.clientY - rect.top) / rect.height, 0, 1) - 0.5;
    entry.ts = entry.config.scale;
    kickTilt();
  }, { passive: true });
  const releaseCurrent = () => {
    release(current);
    current = null;
  };
  document.addEventListener("pointerleave", releaseCurrent);
  document.addEventListener("pointercancel", releaseCurrent);
  document.addEventListener("scroll", () => {
    tilts.forEach((entry) => { entry.rect = null; });
  }, { passive: true, capture: true });
}

/* ===================== Casino: Blackjack + Crash (credits du jeu uniquement) ===================== */

state.casinoGame = "blackjack";
state.bj = { shoe: [], player: [], dealer: [], bet: 0, phase: "idle", result: "", payout: 0 };
state.crash = { running: false, start: 0, point: 1, bet: 0, auto: 0, cashedAt: 0, history: [], raf: 0, current: 1 };

function readBet(inputId) {
  const input = document.getElementById(inputId);
  const value = Math.round((Number(String(input?.value || "").replace(",", ".")) || 0) * 100) / 100;
  return value;
}

function adjustBet(inputId, action) {
  const input = document.getElementById(inputId);
  if (!input) return;
  let value = readBet(inputId) || 0;
  if (action === "half") value /= 2;
  else if (action === "double") value *= 2;
  else if (action === "max") value = state.coins;
  else if (action === "min") value = 1;
  else value += Number(action) || 0;
  value = Math.max(0, Math.min(state.coins, Math.round(value * 100) / 100));
  input.value = value ? String(value).replace(".", ",") : "";
}

function takeBet(inputId) {
  const bet = readBet(inputId);
  if (!(bet >= 0.1)) {
    showToast("<strong>Mise invalide</strong><span>Mise au moins 0,10 €.</span>");
    return 0;
  }
  if (bet > state.coins) {
    pulseNoMoney();
    showToast("<strong>Pas assez d'argent</strong><span>Baisse ta mise.</span>");
    return 0;
  }
  state.coins = Math.round((state.coins - bet) * 100) / 100;
  queueCoinBurst(-bet);
  flushSave();
  return bet;
}

function payCasino(amount) {
  if (amount <= 0) return;
  addCoins(amount);
  renderPlayer();
  saveGame();
}

/* ---------- Blackjack ---------- */
const BJ_SUITS = [
  { id: "s", glyph: "\u2660\uFE0E", red: false },
  { id: "h", glyph: "\u2665\uFE0E", red: true },
  { id: "d", glyph: "\u2666\uFE0E", red: true },
  { id: "c", glyph: "\u2663\uFE0E", red: false }
];
const BJ_RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];

function bjNewShoe() {
  const shoe = [];
  for (let deck = 0; deck < 6; deck += 1) {
    BJ_SUITS.forEach((suit) => BJ_RANKS.forEach((rank) => shoe.push({ rank, suit: suit.id })));
  }
  for (let i = shoe.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [shoe[i], shoe[j]] = [shoe[j], shoe[i]];
  }
  return shoe;
}

function bjDraw() {
  if (state.bj.shoe.length < 60) state.bj.shoe = bjNewShoe();
  return state.bj.shoe.pop();
}

function bjTotal(cards) {
  let total = 0;
  let aces = 0;
  cards.forEach((card) => {
    if (card.hidden) return;
    if (card.rank === "A") {
      aces += 1;
      total += 11;
    } else total += ["J", "Q", "K"].includes(card.rank) ? 10 : Number(card.rank);
  });
  while (total > 21 && aces > 0) {
    total -= 10;
    aces -= 1;
  }
  return { total, soft: aces > 0 };
}

function bjIsBlackjack(cards) {
  return cards.length === 2 && bjTotal(cards.map((card) => ({ ...card, hidden: false }))).total === 21;
}

function bjCardHtml(card, index) {
  if (card.hidden) return `<div class="pcard is-back" style="--d:${index}"><i></i></div>`;
  const suit = BJ_SUITS.find((item) => item.id === card.suit);
  return `
    <div class="pcard ${suit.red ? "is-red" : ""} ${card.fresh ? "is-fresh" : ""}" style="--d:${index}">
      <span class="pcard-corner">${card.rank}<small>${suit.glyph}</small></span>
      <b class="pcard-suit">${suit.glyph}</b>
      <span class="pcard-corner is-flip">${card.rank}<small>${suit.glyph}</small></span>
    </div>
  `;
}

function renderBlackjack() {
  const bj = state.bj;
  const dealerEl = document.getElementById("bjDealerCards");
  if (!dealerEl) return;
  dealerEl.innerHTML = bj.dealer.map(bjCardHtml).join("");
  document.getElementById("bjPlayerCards").innerHTML = bj.player.map(bjCardHtml).join("");
  bj.dealer.forEach((card) => { card.fresh = false; });
  bj.player.forEach((card) => { card.fresh = false; });
  const dealerTotal = bjTotal(bj.dealer);
  const playerTotal = bjTotal(bj.player);
  document.getElementById("bjDealerTotal").textContent = bj.dealer.length ? dealerTotal.total : "";
  document.getElementById("bjPlayerTotal").textContent = bj.player.length ? `${playerTotal.soft && playerTotal.total < 21 ? `${playerTotal.total - 10}/` : ""}${playerTotal.total}` : "";
  const message = document.getElementById("bjMessage");
  const messages = {
    idle: "Choisis ta mise puis distribue",
    player: "Tirer ou rester ?",
    dealer: "Le croupier joue...",
    win: `Gagné ! +${creditMoney(bj.payout)}`,
    blackjack: `BLACKJACK ! +${creditMoney(bj.payout)}`,
    lose: bj.reason || "Perdu",
    push: `Égalité, mise rendue (${creditMoney(bj.payout)})`
  };
  message.textContent = bj.phase === "done" ? messages[bj.result] : messages[bj.phase];
  message.className = `bj-msg ${bj.phase === "done" ? `is-${bj.result}` : ""}`;
  const table = document.querySelector(".bj-table");
  table?.classList.toggle("is-live", bj.phase === "player" || bj.phase === "dealer");
  const playing = bj.phase === "player";
  document.getElementById("bjDeal").hidden = playing || bj.phase === "dealer";
  document.getElementById("bjBetBox").classList.toggle("is-locked", playing || bj.phase === "dealer");
  ["bjHit", "bjStand", "bjDouble"].forEach((id) => { document.getElementById(id).hidden = !playing; });
  document.getElementById("bjDouble").disabled = !(playing && bj.player.length === 2 && state.coins >= bj.bet);
  document.getElementById("bjBetShown").textContent = bj.bet ? creditMoney(bj.bet) : "";
}

function bjDeal() {
  const bj = state.bj;
  if (bj.phase === "player" || bj.phase === "dealer") return;
  const bet = takeBet("bjBet");
  if (!bet) return;
  Object.assign(bj, { bet, player: [], dealer: [], phase: "player", result: "", payout: 0, reason: "" });
  bj.player.push({ ...bjDraw(), fresh: true });
  bj.dealer.push({ ...bjDraw(), fresh: true });
  bj.player.push({ ...bjDraw(), fresh: true });
  bj.dealer.push({ ...bjDraw(), hidden: true });
  const dealerBj = bjIsBlackjack(bj.dealer);
  if (bjIsBlackjack(bj.player) || dealerBj) {
    bj.dealer[1].hidden = false;
    if (bjIsBlackjack(bj.player) && dealerBj) bjFinish("push", bet);
    else if (dealerBj) bjFinish("lose", 0, "Le croupier a un Blackjack");
    else bjFinish("blackjack", bet * 2.5);
    return;
  }
  renderBlackjack();
}

function bjHit() {
  const bj = state.bj;
  if (bj.phase !== "player") return;
  bj.player.push({ ...bjDraw(), fresh: true });
  const total = bjTotal(bj.player).total;
  if (total > 21) return bjFinish("lose", 0, `Tu dépasses 21 (${total})`);
  if (total === 21) return bjStand();
  renderBlackjack();
}

function bjDouble() {
  const bj = state.bj;
  if (bj.phase !== "player" || bj.player.length !== 2 || state.coins < bj.bet) return;
  state.coins = Math.round((state.coins - bj.bet) * 100) / 100;
  queueCoinBurst(-bj.bet);
  bj.bet *= 2;
  flushSave();
  bj.player.push({ ...bjDraw(), fresh: true });
  const total = bjTotal(bj.player).total;
  if (total > 21) return bjFinish("lose", 0, `Tu dépasses 21 (${total})`);
  bjStand();
}

function bjStand() {
  const bj = state.bj;
  if (bj.phase !== "player") return;
  bj.phase = "dealer";
  bj.dealer[1].hidden = false;
  bj.dealer[1].fresh = true;
  renderBlackjack();
  const step = () => {
    const { total } = bjTotal(bj.dealer);
    if (total < 17) {
      bj.dealer.push({ ...bjDraw(), fresh: true });
      renderBlackjack();
      window.setTimeout(step, isLowPerf() ? 150 : 650);
      return;
    }
    const player = bjTotal(bj.player).total;
    if (total > 21) bjFinish("win", bj.bet * 2, "");
    else if (player > total) bjFinish("win", bj.bet * 2);
    else if (player === total) bjFinish("push", bj.bet);
    else bjFinish("lose", 0, `Le croupier gagne (${total} contre ${player})`);
  };
  window.setTimeout(step, isLowPerf() ? 150 : 700);
}

function bjFinish(result, payout, reason = "") {
  const bj = state.bj;
  bj.phase = "done";
  bj.result = result;
  bj.payout = Math.round(payout * 100) / 100;
  bj.reason = reason;
  payCasino(bj.payout);
  if (result === "blackjack" || result === "win") casinoXp(bj.payout / Math.max(0.01, bj.bet), bj.bet, document.querySelector(".bj-table"));
  renderBlackjack();
  renderCasinoBalance();
  if (result === "blackjack" || result === "win") {
    const table = document.querySelector(".bj-table");
    table?.classList.remove("is-win");
    void table?.offsetWidth;
    table?.classList.add("is-win");
  }
}

function renderCasinoBalance() {
  const balance = document.getElementById("casinoBalance");
  if (balance) balance.textContent = creditMoney(state.coins);
}

/* ---------- Crash ---------- */
const CRASH_GROWTH = 0.12;

function crashMultiplierAt(ms) {
  return Math.floor(Math.exp(CRASH_GROWTH * ms / 1000) * 100) / 100;
}

function crashTimeFor(multiplier) {
  return Math.log(multiplier) / CRASH_GROWTH * 1000;
}

function randomCrashPointFair() {
  // 3 % d'avantage maison: esperance de gain = 0,97 x la mise.
  const r = Math.random();
  return Math.max(1, Math.min(1000, Math.floor(97 / (1 - r)) / 100));
}

/* Crash solo (v56): la fusee part des qu'on mise, point de crash tire au lancement (3 % d'avantage maison). */
const crashMp = { data: { round: null, history: [] }, offset: 0, raf: 0, busy: false, lastFetch: Date.now(), myRound: "" };

function crashServerNow() {
  return Date.now();
}

function crashPaidSet() {
  if (!Array.isArray(state.crashPaid)) state.crashPaid = [];
  return new Set(state.crashPaid);
}

function crashMarkPaid(roundId) {
  state.crashPaid = [...crashPaidSet(), roundId].slice(-60);
}

function refreshCrash() {
  crashSettle();
  if (activeView() === "casino" && state.casinoGame === "crash") renderCrash();
}

function crashCreditAuto() {}

function crashStart() {
  const round = crashMp.data.round;
  if (round?.phase === "running") return;
  const bet = takeBet("crashBet");
  if (!bet) return;
  const auto = readBet("crashAuto");
  crashMp.data.round = {
    id: `solo-${Date.now()}`, phase: "running", startAt: Date.now(), point: randomCrashPointFair(),
    bets: [{ pid: flipMe(), name: playerName(), bet, auto: auto >= 1.01 ? auto : 0, cashedAt: 0 }]
  };
  renderCasinoBalance();
  renderCrash();
}

function crashPay(round, mine, multiplier) {
  if (crashPaidSet().has(round.id)) return;
  crashMarkPaid(round.id);
  mine.cashedAt = multiplier;
  const win = Math.round(mine.bet * multiplier * 100) / 100;
  const anchor = document.getElementById("crashButton");
  payCasino(win);
  coinBurst(win, anchor);
  casinoXp(multiplier, mine.bet, anchor);
  renderCasinoBalance();
  if (activeView() !== "casino" || state.casinoGame !== "crash") {
    showToast(`<strong>Crash</strong><span>Encaissé à ${multiplier.toFixed(2).replace(".", ",")}x • +${creditMoney(win)}</span>`, { kind: "income" });
  }
}

function crashEnd(round, crashed, final) {
  round.phase = "ended";
  round.crashed = crashed;
  round.final = final;
  crashMp.data.history = [round.point, ...(crashMp.data.history || [])].slice(0, 20);
  if (activeView() === "casino" && state.casinoGame === "crash") renderCrash();
}

// Verifie la manche en cours (encaissement auto / crash), meme si on a quitte l'onglet.
function crashSettle() {
  const round = crashMp.data.round;
  if (!round || round.phase !== "running") return false;
  const mine = round.bets[0];
  const multiplier = crashMultiplierAt(Date.now() - round.startAt);
  if (mine.auto && !mine.cashedAt && multiplier >= mine.auto && mine.auto < round.point) {
    crashPay(round, mine, mine.auto);
    crashEnd(round, false, mine.auto);
    return true;
  }
  if (multiplier >= round.point) {
    crashEnd(round, true, round.point);
    return true;
  }
  return false;
}

function crashCashOut() {
  const round = crashMp.data.round;
  const mine = round?.bets?.[0];
  if (!round || round.phase !== "running" || !mine || mine.cashedAt) return;
  if (crashSettle()) return;
  const multiplier = crashMultiplierAt(Date.now() - round.startAt);
  crashPay(round, mine, multiplier);
  crashEnd(round, false, multiplier);
}

function crashLoop() {
  window.cancelAnimationFrame(crashMp.raf);
  const frame = () => {
    crashMp.raf = 0;
    if (activeView() !== "casino" || state.casinoGame !== "crash") return;
    if (crashSettle()) {
      crashMp.raf = window.requestAnimationFrame(frame);
      return;
    }
    const round = crashMp.data?.round;
    if (round?.phase === "running") {
      const elapsed = Math.max(0, crashServerNow() - round.startAt);
      const multiplier = crashMultiplierAt(elapsed);
      drawCrash(elapsed, multiplier, false);
      const value = document.getElementById("crashValue");
      if (value) value.textContent = `${multiplier.toFixed(2).replace(".", ",")}x`;
      const mine = round.bets?.find((bet) => bet.pid === flipMe());
      const button = document.getElementById("crashButton");
      if (button && mine && !mine.cashedAt && !(mine.auto && multiplier >= mine.auto)) button.textContent = `Encaisser ${creditMoney(Math.round(mine.bet * multiplier * 100) / 100)}`;
      crashPlayersLive(round, multiplier);
    } else if (round?.phase === "betting") {
      const info = document.getElementById("crashInfo");
      const left = Math.max(0, round.startAt - crashServerNow());
      if (info) info.textContent = `Départ dans ${Math.ceil(left / 1000)} s • ${round.bets.length} joueur${round.bets.length > 1 ? "s" : ""}`;
      if (left <= 0 && Date.now() - crashMp.lastFetch > 600) refreshCrash();
    }
    crashMp.raf = window.requestAnimationFrame(frame);
  };
  crashMp.raf = window.requestAnimationFrame(frame);
}

function crashPlayersLive(round, multiplier) {
  document.querySelectorAll("[data-crash-player]").forEach((row) => {
    const bet = round.bets.find((entry) => entry.pid === row.dataset.crashPlayer);
    if (!bet) return;
    const auto = bet.auto && multiplier >= bet.auto ? bet.auto : 0;
    if (auto && !row.classList.contains("is-out")) {
      row.classList.add("is-out");
      row.querySelector("em").textContent = `${auto.toFixed(2).replace(".", ",")}x • +${creditMoney(bet.bet * auto)}`;
    }
  });
}

function drawCrash(elapsed, multiplier, crashed) {
  const canvas = document.getElementById("crashCanvas");
  if (!canvas || !canvas.offsetWidth) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const width = canvas.offsetWidth;
  const height = canvas.offsetHeight;
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const pad = 28;
  const maxT = Math.max(8000, elapsed * 1.15);
  const maxM = Math.max(2, multiplier * 1.2);
  const x = (t) => pad + (t / maxT) * (width - pad * 2);
  const y = (m) => height - pad - ((m - 1) / (maxM - 1)) * (height - pad * 2);
  ctx.strokeStyle = "rgba(255,255,255,.07)";
  ctx.lineWidth = 1;
  ctx.fillStyle = "rgba(255,255,255,.35)";
  ctx.font = "600 11px -apple-system, system-ui, sans-serif";
  const step = maxM > 20 ? 10 : maxM > 6 ? 2 : maxM > 3 ? 1 : 0.5;
  for (let m = 1; m <= maxM; m += step) {
    ctx.beginPath();
    ctx.moveTo(pad, y(m));
    ctx.lineTo(width - pad, y(m));
    ctx.stroke();
    ctx.fillText(`${m.toFixed(m % 1 ? 1 : 0)}x`, 4, y(m) + 4);
  }
  const color = crashed ? "#ff453a" : state.crash.cashedAt ? "#30d158" : "#0a84ff";
  ctx.beginPath();
  const points = 60;
  for (let i = 0; i <= points; i += 1) {
    const t = (elapsed * i) / points;
    const m = Math.exp(CRASH_GROWTH * t / 1000);
    if (i === 0) ctx.moveTo(x(t), y(m));
    else ctx.lineTo(x(t), y(m));
  }
  const endX = x(elapsed);
  const endY = y(multiplier);
  ctx.lineWidth = 4;
  ctx.lineCap = "round";
  ctx.strokeStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = 16;
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.lineTo(endX, height - pad);
  ctx.lineTo(pad, height - pad);
  ctx.closePath();
  const gradient = ctx.createLinearGradient(0, endY, 0, height - pad);
  gradient.addColorStop(0, `${color}55`);
  gradient.addColorStop(1, `${color}00`);
  ctx.fillStyle = gradient;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(endX, endY, crashed ? 9 : 7, 0, Math.PI * 2);
  ctx.fillStyle = "#fff";
  ctx.shadowColor = color;
  ctx.shadowBlur = 20;
  ctx.fill();
  ctx.shadowBlur = 0;
}

function renderCrash() {
  const button = document.getElementById("crashButton");
  if (!button) return;
  const value = document.getElementById("crashValue");
  const info = document.getElementById("crashInfo");
  const stage = document.querySelector(".crash-stage");
  const round = crashMp.data?.round || { phase: "idle" };
  const mine = round.bets?.find((bet) => bet.pid === flipMe());
  state.crash.cashedAt = mine?.cashedAt || 0;
  stage?.classList.toggle("is-crashed", round.phase === "ended" && round.crashed);
  stage?.classList.toggle("is-cashed", Boolean(mine?.cashedAt));
  stage?.classList.toggle("is-betting", round.phase === "betting");
  button.disabled = crashMp.busy || !crashMp.data;
  button.className = "primary-button crash-button";
  if (round.phase === "running") {
    if (mine && !mine.cashedAt) {
      button.className = "primary-button crash-button is-cashout";
    } else {
      button.disabled = true;
      button.textContent = mine ? `Encaissé ${mine.cashedAt.toFixed(2).replace(".", ",")}x` : "Manche en cours…";
    }
    info.textContent = mine ? (mine.cashedAt ? `+${creditMoney(mine.bet * mine.cashedAt)} • la courbe continue…` : `Mise ${creditMoney(mine.bet)}${mine.auto ? ` • auto à ${mine.auto.toFixed(2).replace(".", ",")}x` : ""}`) : "Tu pourras miser à la prochaine manche.";
  } else if (round.phase === "ended") {
    const elapsed = crashTimeFor(round.final || 1);
    drawCrash(elapsed, round.final || 1, round.crashed);
    value.textContent = `${round.point.toFixed(2).replace(".", ",")}x`;
    info.textContent = round.crashed
      ? (mine ? (mine.cashedAt ? `Crash à ${round.point.toFixed(2).replace(".", ",")}x • tu avais encaissé +${creditMoney(mine.bet * mine.cashedAt)}` : `Crash ! Mise perdue (${creditMoney(mine.bet)})`) : `Crash à ${round.point.toFixed(2).replace(".", ",")}x`)
      : `Encaissé à ${(round.final || 1).toFixed(2).replace(".", ",")}x • ça aurait crashé à ${round.point.toFixed(2).replace(".", ",")}x`;
    button.textContent = "Rejouer";
  } else if (round.phase === "betting") {
    drawCrash(0, 1, false);
    value.textContent = "1,00x";
    if (mine) {
      button.disabled = true;
      button.textContent = `Misé ${creditMoney(mine.bet)} • en attente`;
    } else button.textContent = "Miser";
  } else {
    drawCrash(0, 1, false);
    value.textContent = "1,00x";
    info.textContent = "Mise, puis encaisse avant que ça crash.";
    button.textContent = "Miser";
  }
  document.getElementById("crashBetBox")?.classList.toggle("is-locked", Boolean(mine) && round.phase !== "ended");
  const history = document.getElementById("crashHistory");
  if (history) {
    history.innerHTML = (crashMp.data?.history || []).slice(0, 14).map((point) => `<span class="${point >= 10 ? "is-huge" : point >= 2 ? "is-good" : "is-low"}">${point.toFixed(2).replace(".", ",")}x</span>`).join("");
  }
  const players = document.getElementById("crashPlayers");
  if (players) players.hidden = true;
  if (players && false) {
    const bets = round.bets || [];
    players.innerHTML = bets.length ? `<header><b>${bets.length} joueur${bets.length > 1 ? "s" : ""}</b><span>${creditMoney(bets.reduce((sum, bet) => sum + bet.bet, 0))} misés</span></header><ul>${bets.map((bet) => {
      const out = bet.cashedAt;
      const lost = round.phase === "ended" && !out;
      return `<li data-crash-player="${escapeAttr(bet.pid)}" class="${out ? "is-out" : lost ? "is-lost" : ""} ${bet.pid === flipMe() ? "is-me" : ""}"><span>${escapeAttr(bet.name)}</span><small>${creditMoney(bet.bet)}</small><em>${out ? `${out.toFixed(2).replace(".", ",")}x • +${creditMoney(bet.bet * out)}` : lost ? "perdu" : round.phase === "running" ? "en jeu" : bet.auto ? `auto ${bet.auto.toFixed(2).replace(".", ",")}x` : "prêt"}</em></li>`;
    }).join("")}</ul>` : `<p class="crash-empty">Personne n'a encore misé.</p>`;
  }
  if (!crashMp.raf && activeView() === "casino" && state.casinoGame === "crash") crashLoop();
}

/* ---------- Machine a sous Pokemon (monnaie du jeu) ---------- */
const SLOT_SYMBOLS = [
  { id: "berry", name: "Baie", weight: 28, three: 5, two: 2, glyph: "🍓" },
  { id: "leaf", name: "Énergie Plante", weight: 22, three: 8, two: 2, glyph: "🍃" },
  { id: "water", name: "Énergie Eau", weight: 18, three: 12, two: 3, glyph: "💧" },
  { id: "fire", name: "Énergie Feu", weight: 14, three: 20, two: 4, glyph: "🔥" },
  { id: "bolt", name: "Énergie Électrique", weight: 10, three: 40, two: 6, glyph: "⚡" },
  { id: "poke", name: "Poké Ball", weight: 6, three: 80, two: 0, ball: true },
  { id: "ultra", name: "Hyper Ball", weight: 3, three: 200, two: 0, ball: true },
  { id: "master", name: "Master Ball", weight: 2, three: 0, two: 0, ball: true }
];
const SLOT_TOTAL_WEIGHT = SLOT_SYMBOLS.reduce((sum, symbol) => sum + symbol.weight, 0);
const SLOT_TWO_BALLS = 6;
const SLOT_JACKPOT_SEED = 1000;
const SLOT_JACKPOT_RATE = 0.04;
const SLOT_JACKPOT_FULL_BET = 10; // mise mini pour rafler tout le jackpot (sinon au prorata)
const slotUi = { spinning: false, auto: 0, last: null };

function slotSymbol(id) {
  return SLOT_SYMBOLS.find((symbol) => symbol.id === id) || SLOT_SYMBOLS[0];
}

function slotRoll() {
  let roll = Math.random() * SLOT_TOTAL_WEIGHT;
  for (const symbol of SLOT_SYMBOLS) {
    roll -= symbol.weight;
    if (roll < 0) return symbol;
  }
  return SLOT_SYMBOLS[0];
}

function slotJackpot() {
  if (!(Number(state.slotJackpot) >= SLOT_JACKPOT_SEED)) state.slotJackpot = SLOT_JACKPOT_SEED;
  return state.slotJackpot;
}

function slotSymbolHtml(symbol) {
  return symbol.ball
    ? `<i class="slot-sym slot-ball ball-${symbol.id}" title="${symbol.name}"><b></b></i>`
    : `<i class="slot-sym" title="${symbol.name}">${symbol.glyph}</i>`;
}

function slotEvaluate(line, bet) {
  const [a, b, c] = line;
  if (a === b && b === c) {
    if (a.id === "master") {
      const pool = slotJackpot();
      const share = Math.min(1, bet / SLOT_JACKPOT_FULL_BET);
      return { win: Math.round(pool * share * 100) / 100, jackpot: true, label: `JACKPOT ${share < 1 ? `(${Math.round(share * 100)} %)` : ""}` };
    }
    return { win: Math.round(bet * a.three * 100) / 100, label: `3 × ${a.name} • x${a.three}` };
  }
  if (a === b && a.two) return { win: Math.round(bet * a.two * 100) / 100, label: `2 × ${a.name} • x${a.two}` };
  const balls = line.filter((symbol) => symbol.ball).length;
  if (balls >= 2) return { win: Math.round(bet * SLOT_TWO_BALLS * 100) / 100, label: `2 Balls • x${SLOT_TWO_BALLS}` };
  return { win: 0, label: "" };
}

function renderSlotsPaytable() {
  const rows = SLOT_SYMBOLS.filter((symbol) => symbol.id !== "master").map((symbol) => `
    <li>${slotSymbolHtml(symbol).repeat(3)}<b>x${symbol.three}</b></li>`).join("");
  const pairs = SLOT_SYMBOLS.filter((symbol) => symbol.two).map((symbol) => `
    <li>${slotSymbolHtml(symbol).repeat(2)}<i class="slot-sym is-any">?</i><b>x${symbol.two}</b></li>`).join("");
  return `
    <div class="slot-jackpot"><span>Jackpot</span><b id="slotJackpot">${creditMoney(slotJackpot())}</b><small>3 Master Balls • ${Math.round(SLOT_JACKPOT_RATE * 100)} % de chaque mise l'alimente • 100 % du jackpot dès ${creditMoney(SLOT_JACKPOT_FULL_BET)} de mise</small>
      <div class="slot-jp-line">${slotSymbolHtml(slotSymbol("master")).repeat(3)}</div></div>
    <h4>Gains (sur la ligne du milieu)</h4>
    <ul class="slot-pay">${rows}</ul>
    <h4>Paires (rouleaux 1 et 2)</h4>
    <ul class="slot-pay">${pairs}<li><span class="slot-any-balls">2 Balls n'importe où</span><b>x${SLOT_TWO_BALLS}</b></li></ul>`;
}

function renderSlots() {
  const side = document.getElementById("slotPaytable");
  if (side && !side.dataset.ready) {
    side.innerHTML = renderSlotsPaytable();
    side.dataset.ready = "1";
  }
  const jp = document.getElementById("slotJackpot");
  if (jp) jp.textContent = creditMoney(slotJackpot());
  const reels = document.querySelectorAll(".slot-reel");
  if (reels.length && !reels[0].children.length) {
    reels.forEach((reel) => {
      reel.innerHTML = `<div class="slot-strip">${[slotRoll(), slotRoll(), slotRoll()].map(slotSymbolHtml).join("")}</div>`;
    });
  }
  const button = document.getElementById("slotSpin");
  if (button) {
    button.disabled = slotUi.spinning;
    button.textContent = slotUi.auto ? `Auto… (${slotUi.auto})` : "Lancer";
  }
  const auto = document.getElementById("slotAuto");
  if (auto) auto.textContent = slotUi.auto ? "Stop" : "Auto x10";
}

async function slotSpin() {
  if (slotUi.spinning) return;
  const bet = takeBet("slotBet");
  if (!bet) {
    slotUi.auto = 0;
    renderSlots();
    return;
  }
  slotUi.spinning = true;
  state.slotJackpot = Math.round((slotJackpot() + bet * SLOT_JACKPOT_RATE) * 100) / 100;
  renderCasinoBalance();
  const line = [slotRoll(), slotRoll(), slotRoll()];
  const result = slotEvaluate(line, bet);
  const machine = document.querySelector(".slot-machine");
  machine?.classList.remove("is-win", "is-big", "is-jackpot");
  const message = document.getElementById("slotMessage");
  if (message) message.textContent = "Ça tourne…";
  renderSlots();
  const fast = slotUi.auto > 0;
  const reels = [...document.querySelectorAll(".slot-reel")];
  const spins = reels.map((reel, index) => new Promise((resolve) => {
    const filler = Array.from({ length: 14 + index * 5 }, () => slotRoll());
    const strip = document.createElement("div");
    strip.className = "slot-strip";
    // ordre visuel: [haut, MILIEU (resultat), bas] tout en haut, puis du remplissage; on part du bas et on remonte.
    strip.innerHTML = [slotRoll(), line[index], slotRoll(), ...filler].map(slotSymbolHtml).join("");
    reel.innerHTML = "";
    reel.appendChild(strip);
    const cell = reel.offsetHeight / 3;
    const distance = filler.length * cell;
    const duration = (fast ? 520 : 900) + index * (fast ? 220 : 380);
    const animation = strip.animate([
      { transform: `translateY(-${distance}px)` },
      { transform: "translateY(0)" }
    ], { duration, easing: "cubic-bezier(.15,.85,.25,1.04)", fill: "forwards" });
    animation.onfinish = () => resolve();
  }));
  await Promise.all(spins);
  if (result.win > 0) {
    if (result.jackpot) state.slotJackpot = Math.max(SLOT_JACKPOT_SEED, Math.round((slotJackpot() - result.win) * 100) / 100);
    payCasino(result.win);
    coinBurst(result.win, document.getElementById("slotSpin"));
    casinoXp(result.win / bet, bet, document.querySelector(".slot-machine"));
    machine?.classList.add("is-win");
    if (result.win >= bet * 20) machine?.classList.add("is-big");
    if (result.jackpot) {
      machine?.classList.add("is-jackpot");
      showToast(`<strong>JACKPOT !</strong><span>3 Master Balls • +${creditMoney(result.win)}</span>`, { kind: "income" });
    }
  } else saveGame();
  if (message) message.textContent = result.win > 0 ? `${result.label} • +${creditMoney(result.win)}` : "Perdu, retente ta chance !";
  slotUi.last = result;
  slotUi.spinning = false;
  renderCasinoBalance();
  if (slotUi.auto > 0) {
    slotUi.auto -= 1;
    if (slotUi.auto > 0 && activeView() === "casino" && state.casinoGame === "slots") {
      renderSlots();
      window.setTimeout(slotSpin, result.win > 0 ? 700 : 250);
      return;
    }
    slotUi.auto = 0;
  }
  renderSlots();
}


/* ----- Roulette europeenne: 37 cases, vraies probabilites (1/37 par numero), animation JS (marche aussi en basse perf) ----- */
const ROUL_ORDER = [0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10, 5, 24, 16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26];
const ROUL_RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
const ROUL_STEP = 360 / 37;
const ROUL_SPIN_MS = 7200;
const ROUL_R = { track: 168, pocket: 113 };
const roulUi = { bets: new Map(), last: null, spinning: false, wheelAngle: 0, ballAngle: -90, ballR: ROUL_R.track, history: [], built: false, result: null };

function roulColor(n) {
  return n === 0 ? "green" : ROUL_RED.has(n) ? "red" : "black";
}

function roulRandom() {
  try {
    const buf = new Uint32Array(1);
    let value;
    do { crypto.getRandomValues(buf); value = buf[0]; } while (value >= 4294967296 - (4294967296 % 37));
    return value % 37;
  } catch {
    return Math.floor(Math.random() * 37);
  }
}

// Cle de mise -> { label, payout (gain total, mise comprise), test(n) }
function roulBetInfo(key) {
  const [type, raw] = key.split(":");
  const v = Number(raw);
  if (type === "n") return { label: `Plein ${v}`, payout: 36, test: (n) => n === v };
  if (type === "dz") return { label: `${v}e douzaine`, payout: 3, test: (n) => n > 0 && Math.ceil(n / 12) === v };
  if (type === "col") return { label: `Colonne ${v}`, payout: 3, test: (n) => n > 0 && ((n - 1) % 3) + 1 === v };
  const simple = {
    red: ["Rouge", (n) => roulColor(n) === "red"],
    black: ["Noir", (n) => roulColor(n) === "black"],
    even: ["Pair", (n) => n > 0 && n % 2 === 0],
    odd: ["Impair", (n) => n % 2 === 1],
    low: ["Manque 1-18", (n) => n >= 1 && n <= 18],
    high: ["Passe 19-36", (n) => n >= 19]
  }[type];
  return simple ? { label: simple[0], payout: 2, test: simple[1] } : null;
}

function roulTotalBet(bets = roulUi.bets) {
  let total = 0;
  bets.forEach((amount) => { total += amount; });
  return Math.round(total * 100) / 100;
}

function roulChipText(amount) {
  if (amount >= 1e6) return `${(amount / 1e6).toFixed(amount >= 1e7 ? 0 : 1).replace(".", ",")}M`;
  if (amount >= 1e3) return `${(amount / 1e3).toFixed(amount >= 1e4 ? 0 : 1).replace(".", ",")}k`;
  return String(Math.round(amount * 100) / 100).replace(".", ",");
}

function roulArc(r0, r1, a0, a1) {
  const p = (r, a) => {
    const rad = (a - 90) * Math.PI / 180;
    return `${(200 + r * Math.cos(rad)).toFixed(2)} ${(200 + r * Math.sin(rad)).toFixed(2)}`;
  };
  return `M${p(r1, a0)} A${r1} ${r1} 0 0 1 ${p(r1, a1)} L${p(r0, a1)} A${r0} ${r0} 0 0 0 ${p(r0, a0)}Z`;
}

function roulWheelSvg() {
  const sectors = ROUL_ORDER.map((n, i) => {
    const a0 = i * ROUL_STEP - ROUL_STEP / 2;
    const a1 = a0 + ROUL_STEP;
    const fill = { red: "url(#roulRed)", black: "url(#roulBlack)", green: "url(#roulGreen)" }[roulColor(n)];
    return `<path d="${roulArc(126, 156, a0, a1)}" fill="${fill}"/>
      <path d="${roulArc(100, 126, a0, a1)}" fill="url(#roulPocket)"/>
      <text x="200" y="${200 - 141}" transform="rotate(${(i * ROUL_STEP).toFixed(3)} 200 200)" class="roul-num">${n}</text>`;
  }).join("");
  const frets = ROUL_ORDER.map((_, i) => {
    const a = i * ROUL_STEP - ROUL_STEP / 2;
    return `<line x1="200" y1="${200 - 100}" x2="200" y2="${200 - 156}" transform="rotate(${a.toFixed(3)} 200 200)"/>`;
  }).join("");
  const lozenges = Array.from({ length: 8 }, (_, i) => `<path d="M200 10 L206 22 L200 34 L194 22Z" transform="rotate(${i * 45 + 22.5} 200 200)" fill="url(#roulGold)"/>`).join("");
  const spokes = Array.from({ length: 8 }, (_, i) => `<line x1="200" y1="4" x2="200" y2="40" transform="rotate(${i * 45} 200 200)"/>`).join("");
  return `<svg viewBox="0 0 400 400" class="roul-svg">
    <defs>
      <radialGradient id="roulWood" cx="50%" cy="42%" r="60%"><stop offset="0" stop-color="#8a3d1c"/><stop offset=".7" stop-color="#5b2410"/><stop offset="1" stop-color="#3a1607"/></radialGradient>
      <radialGradient id="roulWoodIn" cx="45%" cy="40%" r="70%"><stop offset="0" stop-color="#9a4a22"/><stop offset="1" stop-color="#4a1c0a"/></radialGradient>
      <linearGradient id="roulGold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff1b8"/><stop offset=".45" stop-color="#e0a83a"/><stop offset="1" stop-color="#8a5a12"/></linearGradient>
      <linearGradient id="roulRed" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e5322b"/><stop offset="1" stop-color="#a5120f"/></linearGradient>
      <linearGradient id="roulBlack" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2b3236"/><stop offset="1" stop-color="#0d1113"/></linearGradient>
      <linearGradient id="roulGreen" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1fa64a"/><stop offset="1" stop-color="#0b6a2b"/></linearGradient>
      <linearGradient id="roulPocket" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#23943f"/><stop offset="1" stop-color="#0f5f27"/></linearGradient>
      <radialGradient id="roulBallG" cx="35%" cy="30%" r="70%"><stop offset="0" stop-color="#fff"/><stop offset=".55" stop-color="#e6e9ef"/><stop offset="1" stop-color="#8d96a6"/></radialGradient>
      <radialGradient id="roulHub" cx="40%" cy="35%" r="65%"><stop offset="0" stop-color="#fff4c2"/><stop offset=".5" stop-color="#d89b2b"/><stop offset="1" stop-color="#7a4b0c"/></radialGradient>
    </defs>
    <circle cx="200" cy="200" r="199" fill="url(#roulGold)"/>
    <circle cx="200" cy="200" r="194" fill="url(#roulWood)"/>
    <g class="roul-spokes" stroke="url(#roulGold)" stroke-width="1.6" opacity=".7">${spokes}</g>
    ${lozenges}
    <circle cx="200" cy="200" r="178" fill="none" stroke="rgba(0,0,0,.35)" stroke-width="18"/>
    <circle cx="200" cy="200" r="160" fill="url(#roulGold)"/>
    <g id="roulRotor">
      ${sectors}
      <g stroke="url(#roulGold)" stroke-width="1.8">${frets}</g>
      <circle cx="200" cy="200" r="156" fill="none" stroke="url(#roulGold)" stroke-width="2.5"/>
      <circle cx="200" cy="200" r="126" fill="none" stroke="url(#roulGold)" stroke-width="2.5"/>
      <circle cx="200" cy="200" r="100" fill="url(#roulGold)"/>
      <circle cx="200" cy="200" r="96" fill="url(#roulWoodIn)"/>
      <g stroke="rgba(255,210,140,.18)" stroke-width="1">${Array.from({ length: 8 }, (_, i) => `<line x1="200" y1="106" x2="200" y2="294" transform="rotate(${i * 22.5} 200 200)"/>`).join("")}</g>
      <circle cx="200" cy="200" r="34" fill="url(#roulGold)" opacity=".85"/>
      <circle cx="200" cy="200" r="26" fill="url(#roulHub)"/>
      <g class="roul-turret">
        ${[0, 90, 180, 270].map((a) => `<g transform="rotate(${a} 200 200)"><rect x="196.5" y="146" width="7" height="54" rx="3.5" fill="url(#roulGold)"/><circle cx="200" cy="146" r="10" fill="url(#roulHub)"/></g>`).join("")}
        <circle cx="200" cy="200" r="15" fill="url(#roulHub)" stroke="#7a4b0c" stroke-width="1"/>
      </g>
    </g>
    <circle cx="200" cy="200" r="156" fill="none" class="roul-glow"/>
    <g id="roulBall"><circle r="7.5" fill="rgba(0,0,0,.35)" cx="2" cy="2.5"/><circle r="7.5" fill="url(#roulBallG)"/></g>
  </svg>`;
}

function roulTableHtml() {
  // d = placement tapis horizontal (bureau), m = tapis vertical (mobile)
  const cell = (key, label, cls, d, m) => {
    const amount = roulUi.bets.get(key) || 0;
    return `<button type="button" class="roul-cell ${cls}" data-roul-bet="${key}" style="--d-row:${d[0]};--d-col:${d[1]};--m-row:${m[0]};--m-col:${m[1]}">${label}${amount ? `<i class="roul-chip">${roulChipText(amount)}</i>` : ""}</button>`;
  };
  let html = cell("n:0", "0", "is-green roul-zero", ["1 / span 3", "1"], ["1", "1 / span 3"]);
  for (let n = 1; n <= 36; n += 1) {
    const col = Math.ceil(n / 3);
    const row = 3 - ((n - 1) % 3);
    html += cell(`n:${n}`, n, `is-${roulColor(n)}`, [row, col + 1], [col + 1, ((n - 1) % 3) + 1]);
  }
  for (let c = 1; c <= 3; c += 1) html += cell(`col:${c}`, "2:1", "is-out is-col", [4 - c, 14], [14, c]);
  [1, 2, 3].forEach((d) => { html += cell(`dz:${d}`, `${d === 1 ? "1re" : `${d}e`} 12`, "is-out is-side", ["4", `${2 + (d - 1) * 4} / span 4`], [`${2 + (d - 1) * 4} / span 4`, "4"]); });
  [["low", "1-18"], ["even", "Pair"], ["red", "<span class=\"roul-diamond is-red\"></span>"], ["black", "<span class=\"roul-diamond is-black\"></span>"], ["odd", "Impair"], ["high", "19-36"]]
    .forEach(([key, label], i) => { html += cell(key, label, "is-out is-side", ["5", `${2 + i * 2} / span 2`], [`${2 + i * 2} / span 2`, "5"]); });
  return html;
}

function roulPlaceBall(angle, r) {
  const ball = document.getElementById("roulBall");
  if (!ball) return;
  const rad = (angle - 90) * Math.PI / 180;
  ball.setAttribute("transform", `translate(${(200 + r * Math.cos(rad)).toFixed(2)} ${(200 + r * Math.sin(rad)).toFixed(2)})`);
}

function roulDraw() {
  document.getElementById("roulRotor")?.setAttribute("transform", `rotate(${roulUi.wheelAngle.toFixed(3)} 200 200)`);
  roulPlaceBall(roulUi.ballAngle, roulUi.ballR);
}

function renderRoulette() {
  const wheel = document.getElementById("roulWheel");
  if (!wheel) return;
  if (!roulUi.built) {
    wheel.innerHTML = roulWheelSvg();
    roulUi.built = true;
    roulDraw();
  }
  const table = document.getElementById("roulTable");
  if (table) {
    table.innerHTML = roulTableHtml();
    if (roulUi.result != null && !roulUi.spinning) {
      table.querySelectorAll("[data-roul-bet]").forEach((el) => {
        const info = roulBetInfo(el.dataset.roulBet);
        if (info?.test(roulUi.result)) el.classList.add("is-hit");
      });
    }
  }
  const total = document.getElementById("roulTotal");
  if (total) total.textContent = creditMoney(roulTotalBet());
  const history = document.getElementById("roulHistory");
  if (history) history.innerHTML = roulUi.history.length
    ? roulUi.history.map((n, i) => `<span class="roul-hist is-${roulColor(n)}${i === 0 ? " is-new" : ""}">${n}</span>`).join("")
    : `<span class="roul-hist-empty">Pose tes jetons sur le tapis puis lance la bille</span>`;
  const spin = document.getElementById("roulSpin");
  if (spin) {
    spin.disabled = roulUi.spinning;
    spin.textContent = roulUi.spinning ? "La bille tourne…" : "Lancer la bille";
  }
  ["roulClear", "roulRepeat", "roulDouble"].forEach((id) => {
    const btn = document.getElementById(id);
    if (btn) btn.disabled = roulUi.spinning;
  });
  const repeat = document.getElementById("roulRepeat");
  if (repeat && !roulUi.last) repeat.disabled = true;
}

function roulAddBet(key) {
  if (roulUi.spinning) return;
  const chip = readBet("roulBet");
  if (!(chip >= 0.1)) return showToast("<strong>Jeton invalide</strong><span>Un jeton vaut au moins 0,10 €.</span>");
  if (roulTotalBet() + chip > state.coins + 1e-9) {
    pulseNoMoney();
    return showToast("<strong>Pas assez d'argent</strong><span>Baisse la valeur du jeton.</span>");
  }
  roulUi.result = null;
  roulUi.bets.set(key, Math.round(((roulUi.bets.get(key) || 0) + chip) * 100) / 100);
  renderRoulette();
  const el = document.querySelector(`[data-roul-bet="${key}"] .roul-chip`);
  el?.classList.add("is-drop");
}

function roulEase(p, power) {
  return 1 - (1 - p) ** power;
}

function roulAnimateTo(index) {
  return new Promise((resolve) => {
    const wheel0 = roulUi.wheelAngle;
    const wheel1 = wheel0 + 360 * 2.2 + Math.random() * 120;
    const pocket = index * ROUL_STEP;
    const ball0 = roulUi.ballAngle;
    // La bille tourne en sens inverse (~7 tours) et finit pile sur la case tiree (dans le repere de la roue).
    let ball1 = wheel1 + pocket;
    const minTravel = 360 * 7;
    while (ball0 - ball1 < minTravel) ball1 -= 360;
    const start = performance.now();
    const jitter = Math.random() * 0.04;
    const frame = (now) => {
      const p = Math.min(1, (now - start) / ROUL_SPIN_MS);
      const wheel = wheel0 + (wheel1 - wheel0) * roulEase(p, 2.4);
      const free = ball0 + (ball1 - ball0) * roulEase(p, 3.2);
      // 0 -> 0,55: sur la piste • 0,55 -> 0,82: chute + rebonds sur les losanges • ensuite: dans la case.
      const dropStart = 0.55 + jitter;
      const settle = 0.84;
      let r = ROUL_R.track;
      if (p > dropStart) {
        const q = Math.min(1, (p - dropStart) / (settle - dropStart));
        const fall = (ROUL_R.track - ROUL_R.pocket) * (1 - q) ** 1.6;
        const bounce = Math.abs(Math.sin(q * Math.PI * 3.5)) * 14 * (1 - q) ** 1.2;
        r = ROUL_R.pocket + fall + bounce;
      } else r += Math.sin(p * 90) * 1.2;
      const lock = Math.min(1, Math.max(0, (p - 0.7) / 0.2));
      const s = lock * lock * (3 - 2 * lock);
      const locked = wheel + pocket;
      // rapproche les deux angles (meme tour) avant de les melanger
      const lockedNear = locked + Math.round((free - locked) / 360) * 360;
      roulUi.wheelAngle = wheel;
      roulUi.ballAngle = free + (lockedNear - free) * s;
      roulUi.ballR = r;
      roulDraw();
      if (p < 1) requestAnimationFrame(frame);
      else {
        roulUi.wheelAngle = wheel1 % 360;
        roulUi.ballAngle = (wheel1 + pocket) % 360;
        roulUi.ballR = ROUL_R.pocket;
        roulDraw();
        resolve();
      }
    };
    requestAnimationFrame(frame);
  });
}

async function roulSpin() {
  if (roulUi.spinning) return;
  const total = roulTotalBet();
  if (!(total > 0)) return showToast("<strong>Aucune mise</strong><span>Clique sur le tapis pour poser des jetons.</span>");
  if (total > state.coins + 1e-9) {
    pulseNoMoney();
    return showToast("<strong>Pas assez d'argent</strong><span>Enlève des jetons.</span>");
  }
  state.coins = Math.round((state.coins - total) * 100) / 100;
  queueCoinBurst(-total);
  flushSave();
  renderPlayer();
  renderCasinoBalance();
  const bets = new Map(roulUi.bets);
  roulUi.last = new Map(bets);
  roulUi.spinning = true;
  roulUi.result = null;
  const n = roulRandom();
  const stage = document.querySelector(".roul-stage");
  stage?.classList.remove("is-win", "is-big", "is-lose");
  stage?.classList.add("is-spinning");
  const result = document.getElementById("roulResult");
  if (result) result.innerHTML = "";
  renderRoulette();
  await roulAnimateTo(ROUL_ORDER.indexOf(n));
  stage?.classList.remove("is-spinning");
  let win = 0;
  bets.forEach((amount, key) => {
    const info = roulBetInfo(key);
    if (info?.test(n)) win += amount * info.payout;
  });
  win = Math.round(win * 100) / 100;
  roulUi.history = [n, ...roulUi.history].slice(0, 14);
  roulUi.result = n;
  roulUi.spinning = false;
  roulUi.bets = new Map();
  const color = roulColor(n);
  const tags = [color === "red" ? "Rouge" : color === "black" ? "Noir" : "Zéro"];
  if (n > 0) tags.push(n % 2 ? "Impair" : "Pair", n <= 18 ? "Manque" : "Passe");
  if (result) {
    result.innerHTML = `<span class="roul-ball-num is-${color}">${n}</span><span class="roul-res-text"><b>${tags.join(" • ")}</b><em>${win > 0 ? `Gain ${creditMoney(win)}${win < total ? ` (net −${creditMoney(total - win)})` : ` (net +${creditMoney(win - total)})`}` : `−${creditMoney(total)}`}</em></span>`;
    result.classList.remove("is-show");
    void result.offsetWidth;
    result.classList.add("is-show");
  }
  if (win > 0) {
    payCasino(win);
    coinBurst(win, document.getElementById("roulSpin"));
    casinoXp(win / total, total, stage);
    stage?.classList.add("is-win");
    if (win >= total * 10) {
      stage?.classList.add("is-big");
      showToast(`<strong>${n} plein !</strong><span>+${creditMoney(win)}</span>`, { kind: "income" });
    }
  } else {
    stage?.classList.add("is-lose");
    saveGame();
  }
  renderCasinoBalance();
  renderRoulette();
}

function roulRepeat(factor = 1) {
  if (roulUi.spinning) return;
  const source = factor === 1 ? roulUi.last : roulUi.bets;
  if (!source?.size) return;
  const next = new Map();
  source.forEach((amount, key) => next.set(key, Math.round(amount * factor * 100) / 100));
  if (roulTotalBet(next) > state.coins + 1e-9) {
    pulseNoMoney();
    return showToast("<strong>Pas assez d'argent</strong><span>Tu ne peux pas couvrir ces mises.</span>");
  }
  roulUi.bets = next;
  roulUi.result = null;
  renderRoulette();
}

document.querySelector(".casino-view")?.addEventListener("click", (event) => {
  const spot = event.target.closest("[data-roul-bet]");
  if (spot) return roulAddBet(spot.dataset.roulBet);
  const id = event.target.closest("button")?.id;
  if (id === "roulSpin") roulSpin();
  if (id === "roulClear" && !roulUi.spinning) { roulUi.bets = new Map(); renderRoulette(); }
  if (id === "roulRepeat") roulRepeat(1);
  if (id === "roulDouble") roulRepeat(2);
});

/* ----- Capture: on lance des Poké Balls, chaque capture fait monter le multiplicateur (facon penalty Stake) ----- */
// Chances de capture par palier, reglees pour un retour joueur d'environ 95 % des le 4e palier.
// Cumul: 90 % • 76,5 % • 59,7 % • 47,1 % • 31,6 % • 19 % • 12,7 % • 9,5 %
// Esperance ~0,95 a chaque palier (chance cumulee x multiplicateur).
const CAPTURE_STEPS = [
  { mult: 1.5, chance: 0.633, name: "Pikachu", ball: "poke" },
  { mult: 2, chance: 0.75, name: "Évoli", ball: "poke" },
  { mult: 3, chance: 0.667, name: "Ronflex", ball: "super" },
  { mult: 5, chance: 0.6, name: "Dracaufeu", ball: "super" },
  { mult: 7.5, chance: 0.667, name: "Lugia", ball: "hyper" },
  { mult: 10, chance: 0.75, name: "Mewtwo", ball: "hyper" },
  { mult: 15, chance: 0.667, name: "Rayquaza", ball: "hyper" },
  { mult: 25, chance: 0.6, name: "Arceus", ball: "master" },
  { mult: 50, chance: 0.5, name: "Mew", ball: "master" }
];
const captureUi = { bet: 0, step: 0, busy: false, state: "idle", lost: -1, cards: null };

function captureCard(name) {
  if (!captureUi.cards) captureUi.cards = new Map();
  if (!captureUi.cards.has(name)) {
    const target = normalizeTopQuery(name);
    const card = playableCards().find((item) => normalizeTopQuery(item.name) === target && cardImage(item, THUMB_IMAGE_SIZE))
      || playableCards().find((item) => normalizeTopQuery(item.name).startsWith(target) && cardImage(item, THUMB_IMAGE_SIZE));
    captureUi.cards.set(name, card || null);
  }
  return captureUi.cards.get(name);
}

function captureBallHtml(type, extra = "") {
  return `<span class="cap-ball cap-ball-${type} ${extra}" aria-hidden="true"><i></i></span>`;
}

function renderCapture() {
  const root = document.getElementById("captureGame");
  if (!root || !state.data) return;
  const playing = captureUi.state === "playing";
  const index = Math.min(captureUi.step, CAPTURE_STEPS.length - 1);
  const target = CAPTURE_STEPS[captureUi.state === "lost" ? captureUi.lost : index];
  const card = captureCard(target.name);
  const ladder = document.getElementById("captureLadder");
  if (ladder) {
    ladder.innerHTML = CAPTURE_STEPS.map((step, i) => {
      const done = i < captureUi.step;
      const current = playing && i === captureUi.step;
      const lost = captureUi.state === "lost" && i === captureUi.lost;
      return `<li class="${done ? "is-done" : ""} ${current ? "is-current" : ""} ${lost ? "is-lost" : ""}">
        ${captureBallHtml(step.ball, "is-mini")}<span>${escapeAttr(step.name)}</span><b>x${step.mult.toLocaleString("fr-FR")}</b>
      </li>`;
    }).reverse().join("");
  }
  const wild = document.getElementById("captureWild");
  if (wild && wild.dataset.name !== target.name) {
    wild.dataset.name = target.name;
    wild.innerHTML = `<span class="cap-wild-art">${card ? imageTag(card, 'decoding="async" draggable="false"', THUMB_IMAGE_SIZE) : ""}</span><b>${escapeAttr(target.name)} sauvage</b>`;
  }
  const ball = document.getElementById("captureBall");
  if (ball && !captureUi.busy) ball.innerHTML = captureBallHtml(target.ball);
  const win = captureUi.bet * (CAPTURE_STEPS[captureUi.step - 1]?.mult || 0);
  const next = CAPTURE_STEPS[captureUi.step];
  const throwButton = document.getElementById("captureThrow");
  const cash = document.getElementById("captureCash");
  if (throwButton) {
    throwButton.disabled = captureUi.busy;
    throwButton.textContent = playing ? `Lancer (${Math.round(next.chance * 100)} % • x${next.mult.toLocaleString("fr-FR")})` : "Miser et lancer";
  }
  if (cash) {
    cash.hidden = !playing || captureUi.step < 1;
    cash.disabled = captureUi.busy;
    cash.textContent = `Encaisser ${creditMoney(win)}`;
  }
  const betBox = document.getElementById("captureBetBox");
  if (betBox) betBox.classList.toggle("is-locked", playing);
  const message = document.getElementById("captureMessage");
  if (message && !captureUi.busy) {
    message.textContent = captureUi.state === "lost"
      ? `${target.name} s'est échappé… mise perdue.`
      : captureUi.state === "won"
        ? captureUi.lastWin
        : playing
          ? (captureUi.step ? `${captureUi.step} capturé${captureUi.step > 1 ? "s" : ""} • gain actuel ${creditMoney(win)}` : `Mise ${creditMoney(captureUi.bet)} • lance ta première Poké Ball !`)
          : "Choisis ta mise et capture un max de Pokémon";
  }
}

function captureWait(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function captureThrow() {
  if (captureUi.busy) return;
  if (captureUi.state !== "playing") {
    const bet = takeBet("captureBet");
    if (!bet) return;
    captureUi.bet = bet;
    captureUi.step = 0;
    captureUi.state = "playing";
    captureUi.lost = -1;
    renderCasinoBalance();
    saveGame();
  }
  const step = CAPTURE_STEPS[captureUi.step];
  const caught = Math.random() < step.chance;
  captureUi.busy = true;
  renderCapture();
  const scene = document.getElementById("captureScene");
  const ballHost = document.getElementById("captureBall");
  const wild = document.getElementById("captureWild");
  const message = document.getElementById("captureMessage");
  scene?.classList.remove("is-caught", "is-fled");
  const fast = isLowPerf();
  const ball = ballHost?.querySelector(".cap-ball");
  if (message) message.textContent = "Poké Ball, go !";
  if (ball && wild && scene && !fast) {
    const from = ball.getBoundingClientRect();
    const to = wild.querySelector(".cap-wild-art")?.getBoundingClientRect() || wild.getBoundingClientRect();
    const dx = to.left + to.width / 2 - (from.left + from.width / 2);
    const dy = to.top + to.height * 0.75 - (from.top + from.height / 2);
    await ball.animate([
      { transform: "translate(0,0) scale(1) rotate(0deg)" },
      { transform: `translate(${dx * 0.5}px, ${dy - 120}px) scale(.8) rotate(360deg)`, offset: 0.5 },
      { transform: `translate(${dx}px, ${dy}px) scale(.6) rotate(720deg)` }
    ], { duration: 650, easing: "cubic-bezier(.3,.1,.4,1)", fill: "forwards" }).finished;
    wild.classList.add("is-absorbed");
    const shakes = caught ? 3 : 1 + Math.floor(Math.random() * 3);
    for (let i = 0; i < shakes; i += 1) {
      if (message) message.textContent = ".".repeat(i + 1);
      await ball.animate([
        { transform: `translate(${dx}px, ${dy}px) scale(.6) rotate(720deg)` },
        { transform: `translate(${dx}px, ${dy}px) scale(.6) rotate(${720 - 22}deg)`, offset: 0.25 },
        { transform: `translate(${dx}px, ${dy}px) scale(.6) rotate(${720 + 22}deg)`, offset: 0.75 },
        { transform: `translate(${dx}px, ${dy}px) scale(.6) rotate(720deg)` }
      ], { duration: 520, easing: "ease-in-out" }).finished;
      await captureWait(160);
    }
  } else {
    await captureWait(250);
  }
  wild?.classList.remove("is-absorbed");
  if (caught) {
    scene?.classList.add("is-caught");
    captureUi.step += 1;
    if (message) message.textContent = `${step.name} capturé ! x${step.mult.toLocaleString("fr-FR")}`;
    await captureWait(fast ? 200 : 650);
    if (captureUi.step >= CAPTURE_STEPS.length) {
      captureUi.busy = false;
      captureCashOut();
      return;
    }
  } else {
    scene?.classList.add("is-fled");
    captureUi.lost = captureUi.step;
    captureUi.state = "lost";
    captureUi.step = 0;
    await captureWait(fast ? 200 : 500);
    saveGame();
  }
  captureUi.busy = false;
  if (ballHost) ballHost.innerHTML = "";
  scene?.classList.remove("is-caught");
  renderCapture();
}

function captureCashOut() {
  if (captureUi.busy || captureUi.state !== "playing" || captureUi.step < 1) return;
  const mult = CAPTURE_STEPS[captureUi.step - 1].mult;
  const win = Math.round(captureUi.bet * mult * 100) / 100;
  payCasino(win);
  casinoXp(mult, captureUi.bet, document.getElementById("captureScene"));
  coinBurst(win, document.getElementById("captureThrow"));
  captureUi.lastWin = `${captureUi.step} Pokémon capturé${captureUi.step > 1 ? "s" : ""} • x${mult.toLocaleString("fr-FR")} • +${creditMoney(win)}`;
  if (captureUi.step >= CAPTURE_STEPS.length) showToast(`<strong>${CAPTURE_STEPS[CAPTURE_STEPS.length - 1].name} capturé !</strong><span>x${CAPTURE_STEPS[CAPTURE_STEPS.length - 1].mult} • +${creditMoney(win)}</span>`, { kind: "income" });
  captureUi.state = "won";
  captureUi.step = 0;
  document.getElementById("captureBall")?.replaceChildren();
  renderCasinoBalance();
  renderCapture();
}

function setupCasino() {
  document.querySelector(".casino-view")?.addEventListener("click", (event) => {
    const tab = event.target.closest("[data-casino-game]");
    if (tab) {
      state.casinoGame = tab.dataset.casinoGame;
      renderCasino();
      if (state.casinoGame === "crash") refreshCrash();
      return;
    }
    const adjust = event.target.closest("[data-bet-adjust]");
    if (adjust) return adjustBet(adjust.dataset.betTarget, adjust.dataset.betAdjust);
    const id = event.target.closest("button")?.id;
    if (id === "bjDeal") bjDeal();
    if (id === "bjHit") bjHit();
    if (id === "bjStand") bjStand();
    if (id === "bjDouble") bjDouble();
    if (id === "slotSpin" || id === "slotLever") {
      const lever = document.getElementById("slotLever");
      lever?.classList.remove("is-pulled");
      void lever?.offsetWidth;
      lever?.classList.add("is-pulled");
      slotSpin();
    }
    if (id === "slotAuto") {
      if (slotUi.auto) slotUi.auto = 0;
      else {
        slotUi.auto = 10;
        if (!slotUi.spinning) slotSpin();
      }
      renderSlots();
    }
    if (id === "captureThrow") captureThrow();
    if (id === "captureCash") captureCashOut();
    if (id === "crashButton") {
      const round = crashMp.data?.round;
      if (round?.phase === "running") crashCashOut();
      else crashStart();
    }
  });
  window.addEventListener("resize", () => {
    if (activeView() === "casino") renderCrash();
  });
  window.setInterval(() => {
    if (document.hidden || state.dormant) return;
    const onCrash = activeView() === "casino" && state.casinoGame === "crash";
    const round = crashMp.data?.round;
    const waiting = round?.bets?.some((bet) => bet.pid === flipMe() && !bet.cashedAt) && round.phase !== "ended";
    if ((onCrash || waiting) && round?.phase === "running") crashSettle();
  }, 350);
}

setupCasino();

/* ---------- Combat: coinflips entre joueurs + jackpot global toutes les 2 min 30 ---------- */
const FLIP_COLORS = ["#ff4f8b", "#2ee08a", "#2b8cff", "#ffc400", "#8c5cff", "#ff7a1a", "#00e0d0", "#e84cff", "#9be15d", "#ff5a5a", "#5ad1ff", "#ffd1dc"];
const FLIP_SIDE_COLORS = { a: "#ff9f1a", b: "#2b8cff" };
const FLIP_JACKPOT_MAX = 5;
const FLIP_MAX_CARDS = 40;
const FLIP_JOIN_MIN = 0.25;
const FLIP_JOIN_MAX = 4;
const FLIP_RESULT_WINDOW = 90000;

const flip = {
  data: null,
  error: "",
  busy: false,
  serverOffset: 0,
  primed: false,
  seenGames: new Set(),
  shownRound: -1,
  spin: null,
  picker: null,
  overlay: null,
  pollTimer: 0,
  tickTimer: 0
};

function flipBase() {
  return ahApiBase.replace(/\/ah$/, "/flip");
}

async function flipRequest(action, body) {
  const headers = { "X-Player-Id": state.player.id, "X-Player-Key": state.player.key };
  if (body) headers["Content-Type"] = "application/json";
  let response;
  try {
    // GET state: pas de "no-store" pour profiter du cache CDN partage (2 s).
    response = await fetch(`${flipBase()}?action=${action}`, body
      ? { method: "POST", headers, body: JSON.stringify(body), cache: "no-store" }
      : { method: "GET" });
  } catch {
    throw new Error("Serveur de combat injoignable.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Erreur ${response.status}`);
  return data;
}

function flipNow() {
  return Date.now() + flip.serverOffset;
}

function flipMe() {
  return state.player.id;
}

async function refreshFlip() {
  if (state.dormant) return;
  try {
    const data = await flipRequest("state");
    flip.serverOffset = (Number(data.now) || Date.now()) - Date.now();
    flip.data = data;
    flip.error = "";
    if (!flip.primed) {
      // Premier chargement: on ne rejoue pas les vieux resultats.
      flip.primed = true;
      (data.recent || []).forEach((game) => {
        if (flipNow() - game.resolvedAt > FLIP_RESULT_WINDOW || game.b?.pid === flipMe()) flip.seenGames.add(game.id);
      });
      if (data.last && flipNow() - data.last.settledAt > FLIP_RESULT_WINDOW) flip.shownRound = data.last.round;
    }
    detectFlipResults();
  } catch (error) {
    flip.error = error.message;
  }
  updateCombatTab();
  if (activeView() === "flip") renderFlip();
}

// Onglet Combat: pastille LIVE quand un combat est en cours (jackpot avec mises, duel ouvert, animation en cours).
function updateCombatTab() {
  const tab = document.querySelector('.tab-button[data-view="flip"]');
  if (!tab) return;
  const data = flip.data;
  const me = flipMe();
  const jackpotEntries = data?.jackpot?.entries || [];
  const jackpotLive = jackpotEntries.length > 0 && (data.jackpot.endsAt || 0) > flipNow() - 15000;
  const openDuels = data?.duels?.open || [];
  const myDuel = openDuels.some((duel) => duel.a?.pid === me);
  const myJackpot = jackpotLive && jackpotEntries.some((entry) => entry.pid === me);
  const animating = Boolean(duelUi.overlay && !duelUi.overlay.finished) || Boolean(flip.spin && !flip.spin.landed);
  const mine = myDuel || myJackpot || animating;
  const live = mine || jackpotLive || openDuels.length > 0;
  tab.classList.toggle("is-combat-live", live);
  tab.classList.toggle("is-combat-mine", mine);
  if (!live) {
    tab.removeAttribute("data-live");
    tab.removeAttribute("title");
    return;
  }
  const parts = [];
  if (animating) parts.push("Combat en cours");
  if (myDuel) parts.push("ton duel attend un adversaire");
  if (myJackpot) parts.push("tu es dans le jackpot");
  if (!mine && openDuels.length) parts.push(`${openDuels.length} duel${openDuels.length > 1 ? "s" : ""} ouvert${openDuels.length > 1 ? "s" : ""}`);
  if (!mine && jackpotLive) parts.push(`jackpot en cours (${jackpotEntries.length} joueur${jackpotEntries.length > 1 ? "s" : ""})`);
  tab.dataset.live = mine ? "EN COURS" : "LIVE";
  tab.title = parts.join(" • ");
}

// Historique perso: on note chaque coinflip / jackpot ou on a joue (dedoublonne par id), meme hors ligne.
function recordFlipHistory(data) {
  if (!Array.isArray(state.flipHistory)) state.flipHistory = [];
  const known = new Set(state.flipHistory.map((entry) => entry.id));
  const me = flipMe();
  const fresh = [];
  (data.recent || []).forEach((game) => {
    const side = game.a?.pid === me ? "a" : game.b?.pid === me ? "b" : "";
    if (!side || known.has(game.id) || flipNow() - game.resolvedAt < 9000) return; // pas de spoiler pendant que la roue tourne
    const other = game[side === "a" ? "b" : "a"];
    const total = game.a.value + game.b.value;
    fresh.push({ id: game.id, kind: "coinflip", at: game.resolvedAt, won: game.winner === side, staked: game[side].value, total, opponent: other.name, chance: game[side].value / total, cards: game[side].cards.length });
  });
  (data.history || []).forEach((round) => {
    const mine = (round.entries || []).find((entry) => entry.pid === me);
    const id = `jp-${round.round}`;
    if (!mine || known.has(id) || flipNow() - (round.settledAt || 0) < 12000) return;
    fresh.push({ id, kind: "jackpot", at: round.settledAt || Date.now(), won: !round.refunded && round.winnerPid === me, refunded: Boolean(round.refunded), staked: mine.value, total: round.total, opponent: round.refunded ? "" : round.winnerName, players: round.players, chance: mine.value / (round.total || 1) });
  });
  if (!fresh.length) return;
  fresh.forEach((entry) => { if (!entry.refunded) combatXp(entry.won); });
  state.flipHistory = [...fresh, ...state.flipHistory].sort((a, b) => b.at - a.at).slice(0, 60);
  saveGame();
}

function renderFlipHistory() {
  const list = Array.isArray(state.flipHistory) ? state.flipHistory : [];
  const played = list.filter((entry) => !entry.refunded);
  const wins = played.filter((entry) => entry.won).length;
  const net = played.reduce((sum, entry) => sum + (entry.won ? entry.total - entry.staked : -entry.staked), 0);
  const best = played.filter((entry) => entry.won).reduce((max, entry) => Math.max(max, entry.total), 0);
  const ago = (at) => {
    const minutes = Math.max(0, Math.round((Date.now() - at) / 60000));
    if (minutes < 1) return "à l'instant";
    if (minutes < 60) return `il y a ${minutes} min`;
    if (minutes < 1440) return `il y a ${Math.round(minutes / 60)} h`;
    return `il y a ${Math.round(minutes / 1440)} j`;
  };
  const rows = list.slice(0, 30).map((entry) => {
    const tone = entry.refunded ? "is-void" : entry.won ? "is-won" : "is-lost";
    const label = entry.refunded ? "Remboursé" : entry.won ? "Gagné" : "Perdu";
    const delta = entry.refunded ? "±0" : entry.won ? `+${creditMoney(entry.total - entry.staked)}` : `−${creditMoney(entry.staked)}`;
    const detail = entry.kind === "coinflip" || entry.kind === "duel"
      ? `contre ${escapeAttr(entry.opponent)}`
      : entry.refunded ? "seul dans la manche" : entry.won ? `${entry.players} joueurs` : `gagné par ${escapeAttr(entry.opponent)}`;
    return `
      <li class="${tone}">
        <span class="flip-h-kind">${entry.kind === "coinflip" ? "Coinflip" : entry.kind === "duel" ? "Duel" : "Jackpot"}</span>
        <div><strong>${label}</strong><small>${detail} • ${(entry.chance * 100).toFixed(1)} % de chance • ${ago(entry.at)}</small></div>
        <span class="flip-h-stake">misé ${creditMoney(entry.staked)}</span>
        <b>${delta}</b>
      </li>`;
  }).join("");
  return `
    <section class="flip-myhistory">
      <header class="flip-section-head">
        <div><span class="flip-kicker">Toi</span><strong>Mon historique</strong></div>
      </header>
      <div class="flip-h-stats">
        <span><b>${wins}</b><small>victoire${wins > 1 ? "s" : ""}</small></span>
        <span><b>${played.length - wins}</b><small>défaite${played.length - wins > 1 ? "s" : ""}</small></span>
        <span><b>${played.length ? Math.round(wins / played.length * 100) : 0} %</b><small>de réussite</small></span>
        <span class="${net >= 0 ? "is-pos" : "is-neg"}"><b>${net >= 0 ? "+" : "−"}${creditMoney(Math.abs(net))}</b><small>bilan</small></span>
        <span><b>${creditMoney(best)}</b><small>plus gros gain</small></span>
      </div>
      <ul class="flip-h-list">${rows || `<li class="flip-empty">Pas encore de combat. Lance-toi !</li>`}</ul>
    </section>`;
}

function detectFlipResults() {
  const data = flip.data;
  if (!data) return;
  recordFlipHistory(data);
  detectDuelResults(data);
  const last = data.last;
  if (last && last.round !== flip.shownRound && !flip.spin) {
    flip.shownRound = last.round;
    if (flipNow() - last.settledAt < FLIP_RESULT_WINDOW) {
      if (last.refunded) {
        if (last.entries.some((entry) => entry.pid === flipMe())) showToast("<strong>Jackpot</strong><span>Personne d'autre n'a joué: tes cartes sont rendues.</span>");
      } else {
        startJackpotSpin(last);
      }
      pullFlipMail();
    }
  }
}

function pullFlipMail() {
  state.ah.lastMine = 0;
  window.setTimeout(() => refreshAh({ mine: true }), 600);
}

/* ----- Roue ----- */

function wheelSegments(entries, colorOf) {
  const total = entries.reduce((sum, entry) => sum + entry.value, 0) || 1;
  let start = 0;
  return entries.map((entry, index) => {
    const share = entry.value / total;
    const segment = { ...entry, start, share, color: colorOf(entry, index) };
    start += share;
    return segment;
  });
}

function wheelSvg(segments) {
  const r = 100;
  const point = (fraction) => {
    const angle = fraction * Math.PI * 2 - Math.PI / 2;
    return [100 + r * Math.cos(angle), 100 + r * Math.sin(angle)];
  };
  if (!segments.length) {
    return `<svg viewBox="0 0 200 200" class="flip-wheel-svg"><circle cx="100" cy="100" r="100" fill="rgba(255,255,255,.06)"/></svg>`;
  }
  const paths = segments.map((segment) => {
    if (segment.share >= 0.9999) return `<circle cx="100" cy="100" r="100" fill="${segment.color}"/>`;
    const [x1, y1] = point(segment.start);
    const [x2, y2] = point(segment.start + segment.share);
    const large = segment.share > 0.5 ? 1 : 0;
    return `<path d="M100 100 L${x1.toFixed(2)} ${y1.toFixed(2)} A100 100 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z" fill="${segment.color}" stroke="rgba(0,0,0,.35)" stroke-width=".6"/>`;
  }).join("");
  const labels = segments.filter((segment) => segment.share >= 0.07).map((segment) => {
    const mid = segment.start + segment.share / 2;
    const angle = mid * 360;
    const [x, y] = [100 + 62 * Math.cos((mid * 360 - 90) * Math.PI / 180), 100 + 62 * Math.sin((mid * 360 - 90) * Math.PI / 180)];
    const flipText = angle > 180 ? angle + 90 : angle - 90;
    return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" transform="rotate(${flipText.toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)})" text-anchor="middle" dominant-baseline="middle">${escapeAttr(segment.name.slice(0, 12))}</text>`;
  }).join("");
  return `<svg viewBox="0 0 200 200" class="flip-wheel-svg">${paths}${labels}</svg>`;
}

// Le pointeur est en haut: pour qu'il tombe sur la fraction "roll", la roue tourne de -roll tours (+ plusieurs tours).
function wheelTarget(roll) {
  return (isLowPerf() ? 4 : 7) * 360 + (360 - roll * 360);
}

function spinWheelTo(rotor, roll, ms) {
  const target = wheelTarget(roll);
  if (!rotor) return target;
  // Classe + variable CSS (et pas un style inline): le mode low perf coupe les transitions, sauf celle-ci.
  rotor.classList.remove("is-spinning");
  rotor.style.transform = "rotate(0deg)";
  void rotor.offsetWidth;
  rotor.style.setProperty("--spin-ms", `${ms}ms`);
  rotor.classList.add("is-spinning");
  rotor.style.transform = `rotate(${target}deg)`;
  return target;
}

function jackpotColor(entry, index) {
  return FLIP_COLORS[index % FLIP_COLORS.length];
}

function startJackpotSpin(result) {
  const ms = isLowPerf() ? 5000 : 7000;
  flip.spin = { result, until: Date.now() + ms + 3500, landed: false };
  if (activeView() === "flip") renderFlip();
  const rotor = document.querySelector(".flip-jackpot .flip-rotor");
  spinWheelTo(rotor, result.roll, ms);
  window.setTimeout(() => {
    if (!flip.spin) return;
    flip.spin.landed = true;
    const mine = result.winnerPid === flipMe();
    if (activeView() === "flip") renderFlip();
    if (mine) showToast(`<strong>Jackpot gagné !</strong><span>${creditMoney(result.total)} de cartes arrivent dans ton inventaire.</span>`, { kind: "income" });
  }, ms);
  window.setTimeout(() => {
    flip.spin = null;
    if (activeView() === "flip") renderFlip();
  }, ms + 3500);
}

/* ----- Rendu ----- */

function flipCardThumbs(cards, max = 6) {
  const shown = cards.slice(0, max).map((entry) => {
    const card = state.cardsById.get(entry.c);
    return card ? `<span class="flip-thumb" title="${escapeAttr(card.name)} • ${psaById(entry.p).label} • ${creditMoney(entry.v)}">${thumbImageTag(card)}</span>` : "";
  }).join("");
  return `${shown}${cards.length > max ? `<span class="flip-more">+${cards.length - max}</span>` : ""}`;
}

function renderJackpot() {
  const data = flip.data;
  const spin = flip.spin;
  const source = spin ? spin.result : data?.jackpot;
  const entries = source?.entries || [];
  const segments = wheelSegments(entries, jackpotColor);
  const total = entries.reduce((sum, entry) => sum + entry.value, 0);
  const mine = data?.jackpot?.entries.find((entry) => entry.pid === flipMe());
  const myCards = mine?.cards.length || 0;
  const left = data ? data.jackpot.endsAt - flipNow() : 0;
  const closed = left <= (data?.jackpot.closeMs || 8000);
  let center;
  if (spin) {
    center = spin.landed
      ? `<small>Gagnant</small><b style="color:${segments.find((segment) => segment.pid === spin.result.winnerPid)?.color || "#fff"}">${escapeAttr(spin.result.winnerName)}</b><em>${creditMoney(spin.result.total)}</em>`
      : `<small>Tirage</small><b>…</b><em>${creditMoney(spin.result.total)}</em>`;
  } else {
    center = `<small>${left > 0 ? "Tirage dans" : "Tirage…"}</small><b data-flip-countdown>${formatCountdown(Math.max(0, left))}</b><em>${creditMoney(total)}</em>`;
  }
  const list = segments.length ? segments.map((segment) => `
      <li class="${segment.pid === flipMe() ? "is-me" : ""} ${spin?.landed && segment.pid === spin.result.winnerPid ? "is-winner" : ""}">
        <i style="background:${segment.color}"></i>
        <div><strong>${escapeAttr(segment.name)}${segment.pid === flipMe() ? " (toi)" : ""}</strong><span>${flipCardThumbs(segment.cards, 5)}</span></div>
        <b>${(segment.share * 100).toFixed(1)} %</b>
        <small>${creditMoney(segment.value)}</small>
      </li>`).join("") : `<li class="flip-empty">Personne n'a encore misé. Sois le premier !</li>`;
  const history = (data?.history || []).slice(0, 6).map((round) => `
      <li><span>${round.refunded ? "Remboursé" : escapeAttr(round.winnerName)}</span><b>${creditMoney(round.total)}</b><small>${round.players} joueur${round.players > 1 ? "s" : ""}</small></li>`).join("");
  return `
    <section class="flip-jackpot">
      <header class="flip-section-head">
        <div><span class="flip-kicker">Global • toutes les 2 min 30</span><strong>Jackpot</strong></div>
        <button type="button" class="flip-cta" data-flip-open="jackpot" ${spin || closed || myCards >= FLIP_JACKPOT_MAX ? "disabled" : ""}>
          ${myCards >= FLIP_JACKPOT_MAX ? "5/5 cartes misées" : closed ? "Mises fermées" : `Miser des cartes (${myCards}/${FLIP_JACKPOT_MAX})`}
        </button>
      </header>
      <div class="flip-jackpot-body">
        <div class="flip-wheel ${spin ? "is-spinning" : ""}">
          <span class="flip-pointer" aria-hidden="true"></span>
          <div class="flip-rotor" ${spin?.landed ? `style="transform:rotate(${wheelTarget(spin.result.roll)}deg)"` : ""}>${wheelSvg(segments)}</div>
          <div class="flip-center">${center}</div>
        </div>
        <ul class="flip-players">${list}</ul>
      </div>
      ${history ? `<footer class="flip-history"><span>Dernières manches</span><ul>${history}</ul></footer>` : ""}
    </section>`;
}

function renderCoinflipGames() {
  const data = flip.data;
  const open = data?.open || [];
  const recent = (data?.recent || []).slice(0, 8);
  const openHtml = open.length ? open.map((game) => {
    const mine = game.a.pid === flipMe();
    return `
      <li class="flip-game ${mine ? "is-mine" : ""}">
        <div class="flip-game-side"><i style="background:${FLIP_SIDE_COLORS.a}"></i><strong>${escapeAttr(game.a.name)}${mine ? " (toi)" : ""}</strong></div>
        <div class="flip-game-cards">${flipCardThumbs(game.a.cards)}</div>
        <div class="flip-game-value"><b>${creditMoney(game.a.value)}</b><small>mise ${creditMoney(game.a.value * FLIP_JOIN_MIN)} – ${creditMoney(game.a.value * FLIP_JOIN_MAX)}</small></div>
        ${mine
          ? `<button type="button" class="ghost-button" data-flip-cancel="${game.id}">Annuler</button>`
          : `<button type="button" class="flip-cta" data-flip-join="${game.id}">Rejoindre</button>`}
      </li>`;
  }).join("") : `<li class="flip-empty">Aucune partie ouverte. Crée la tienne !</li>`;
  const recentHtml = recent.map((game) => {
    const total = game.a.value + game.b.value;
    const winner = game[game.winner];
    return `
      <li class="flip-result ${[game.a.pid, game.b.pid].includes(flipMe()) ? (winner.pid === flipMe() ? "is-won" : "is-lost") : ""}">
        <span class="${game.winner === "a" ? "win" : ""}">${escapeAttr(game.a.name)} <small>${(game.a.value / total * 100).toFixed(0)} %</small></span>
        <em>vs</em>
        <span class="${game.winner === "b" ? "win" : ""}">${escapeAttr(game.b.name)} <small>${(game.b.value / total * 100).toFixed(0)} %</small></span>
        <b>${creditMoney(total)}</b>
        <button type="button" class="ghost-button" data-flip-replay="${game.id}">Revoir</button>
      </li>`;
  }).join("");
  return `
    <section class="flip-coinflip">
      <header class="flip-section-head">
        <div><span class="flip-kicker">1 contre 1</span><strong>Coinflip</strong></div>
        <button type="button" class="flip-cta" data-flip-open="create">Créer une partie</button>
      </header>
      <p class="flip-note">Mets autant de cartes que tu veux. Ta chance = valeur de tes cartes / valeur totale. Le gagnant rafle toutes les cartes.</p>
      <ul class="flip-games">${openHtml}</ul>
      ${recentHtml ? `<div class="flip-recent"><span>Derniers coinflips</span><ul>${recentHtml}</ul></div>` : ""}
    </section>`;
}

function flipPickerItems(query) {
  const q = normalize(query || "");
  // Toutes les cartes acquises sont misables (exemplaires uniques et cartes en incubateur compris): on peut tout perdre.
  return [...state.binder.values()]
    .flatMap((entry) => {
      // Vieilles sauvegardes: exemplaires sans uid stable -> on les fige pour pouvoir les selectionner.
      if ((!Array.isArray(entry.items) || !entry.items.length) && entry.count > 0) entry.items = sortedInventoryItems(entry);
      // Onglet "Doublons": meme carte + meme PSA, on laisse de cote l'exemplaire garde.
      return flip.picker?.filter === "dupes" ? sellableInventoryItems(entry) : sortedInventoryItems(entry);
    })
    .filter((item) => !state.tradeSelected.includes(item.uid) && !mutationLabUids().has(item.uid))
    .filter((item) => !q || normalize(item.card.name).includes(q) || normalize(item.card.setName || "").includes(q))
    .sort(flipPickerCompare(flip.picker?.sort || "rarity"));
}

// Meme ordre que l'onglet Inventaire par defaut (rarete), plus prix / nom.
function flipPickerCompare(sort) {
  const value = (item) => itemFinalValue(item);
  if (sort === "priceDesc") return (a, b) => value(b) - value(a) || a.card.name.localeCompare(b.card.name, "fr");
  if (sort === "priceAsc") return (a, b) => value(a) - value(b) || a.card.name.localeCompare(b.card.name, "fr");
  if (sort === "name") return (a, b) => a.card.name.localeCompare(b.card.name, "fr") || value(b) - value(a);
  return (a, b) => effectiveRarityScore(b.card) - effectiveRarityScore(a.card) || value(b) - value(a);
}

function flipStakeValue(item) {
  return Math.max(0.01, Math.round(itemFinalValue(item) * 100) / 100);
}

function renderFlipPicker() {
  const picker = flip.picker;
  if (!picker) return "";
  const allItems = flipPickerItems(picker.query);
  const items = allItems.slice(0, picker.limit || 240);
  const selected = picker.uids.map((uid) => findInventoryItem(uid)).filter(Boolean);
  const value = selected.reduce((sum, item) => sum + flipStakeValue(item), 0);
  let rule = "";
  let ok = selected.length > 0;
  if (picker.mode === "join") {
    const game = flip.data?.open.find((entry) => entry.id === picker.gameId);
    if (game) {
      const min = game.a.value * FLIP_JOIN_MIN;
      const max = game.a.value * FLIP_JOIN_MAX;
      ok = ok && value >= min && value <= max;
      const chance = value / (value + game.a.value) || 0;
      rule = `Contre ${escapeAttr(game.a.name)} (${creditMoney(game.a.value)}) • mise entre ${creditMoney(min)} et ${creditMoney(max)} • ta chance <b>${(chance * 100).toFixed(1)} %</b>`;
    }
  } else if (picker.mode === "jackpot") {
    const pot = (flip.data?.jackpot.entries || []).reduce((sum, entry) => sum + entry.value, 0);
    const mine = (flip.data?.jackpot.entries || []).find((entry) => entry.pid === flipMe())?.value || 0;
    rule = `Ta chance estimée: <b>${(((mine + value) / (pot + value || 1)) * 100).toFixed(1)} %</b> (peut baisser si d'autres misent)`;
  } else {
    rule = "Les autres joueurs pourront te défier avec 0,25x à 4x ta mise.";
  }
  const title = picker.mode === "jackpot" ? "Miser au jackpot" : picker.mode === "join" ? "Rejoindre le coinflip" : "Créer un coinflip";
  return `
    <div class="flip-picker" data-flip-picker>
      <div class="flip-picker-card">
        <header>
          <div><strong>${title}</strong><small>${selected.length}/${picker.max} cartes • ${creditMoney(value)}</small></div>
          <button type="button" class="ghost-button" data-flip-close>Fermer</button>
        </header>
        <p class="flip-rule">${rule}<br><small>Attention: toutes tes cartes sont misables, même tes exemplaires uniques et celles en incubateur (elles en sortent). Si tu perds, elles partent.</small></p>
        <div class="flip-picker-tabs">
          <button type="button" class="${picker.filter === "dupes" ? "" : "active"}" data-flip-filter="all">Toutes mes cartes</button>
          <button type="button" class="${picker.filter === "dupes" ? "active" : ""}" data-flip-filter="dupes">Doublons</button>
        </div>
        <div class="flip-picker-tools">
          <input type="search" class="flip-search" data-flip-search placeholder="Chercher une carte de ton inventaire..." value="${escapeAttr(picker.query || "")}" autocomplete="off" />
          <select class="flip-sort" data-flip-sort aria-label="Trier">
            ${[["rarity", "Rareté"], ["priceDesc", "Prix ↓"], ["priceAsc", "Prix ↑"], ["name", "Nom"]].map(([id, label]) => `<option value="${id}" ${(picker.sort || "rarity") === id ? "selected" : ""}>${label}</option>`).join("")}
          </select>
          <span class="flip-inv-count">${allItems.length} carte${allItems.length > 1 ? "s" : ""}</span>
        </div>
        <div class="flip-pick-grid">${items.map((item) => `
          <button type="button" class="flip-pick ${picker.uids.includes(item.uid) ? "is-on" : ""}" data-flip-pick="${item.uid}">
            ${isItemLocked(item.uid) ? `<em class="flip-pick-tag">Incubateur</em>` : ""}
            ${thumbImageTag(item.card)}
            <span>${escapeAttr(item.card.name)}</span>
            <small>${psaById(item.psa).label} • ${creditMoney(flipStakeValue(item))}</small>
          </button>`).join("") || `<p class="flip-empty">${picker.filter === "dupes" ? "Aucun doublon (même carte, même PSA)." : "Aucune carte trouvée."}</p>`}
          ${allItems.length > items.length ? `<button type="button" class="ghost-button flip-more-btn" data-flip-more>Afficher plus (${allItems.length - items.length} restantes)</button>` : ""}
        </div>
        <footer>
          <span>${picker.error ? `<em class="flip-error">${escapeAttr(picker.error)}</em>` : ""}</span>
          <button type="button" class="flip-cta" data-flip-confirm ${ok && !flip.busy ? "" : "disabled"}>${flip.busy ? "Envoi…" : `Valider • ${creditMoney(value)}`}</button>
        </footer>
      </div>
    </div>`;
}

function renderFlipOverlay() {
  const overlay = flip.overlay;
  if (!overlay) return "";
  const game = overlay.game;
  const total = game.a.value + game.b.value;
  const segments = wheelSegments([
    { ...game.a, side: "a" },
    { ...game.b, side: "b" }
  ], (entry) => FLIP_SIDE_COLORS[entry.side]);
  const winner = game[game.winner];
  const me = [game.a.pid, game.b.pid].includes(flipMe());
  const won = winner.pid === flipMe();
  return `
    <div class="flip-overlay" data-flip-overlay>
      <div class="flip-overlay-card">
        <div class="flip-duel">
          <span style="--c:${FLIP_SIDE_COLORS.a}"><b>${escapeAttr(game.a.name)}</b><small>${creditMoney(game.a.value)} • ${(game.a.value / total * 100).toFixed(1)} %</small></span>
          <em>VS</em>
          <span style="--c:${FLIP_SIDE_COLORS.b}"><b>${escapeAttr(game.b.name)}</b><small>${creditMoney(game.b.value)} • ${(game.b.value / total * 100).toFixed(1)} %</small></span>
        </div>
        <div class="flip-wheel is-big">
          <span class="flip-pointer" aria-hidden="true"></span>
          <div class="flip-rotor" ${overlay.landed ? `style="transform:rotate(${wheelTarget(game.roll)}deg)"` : ""}>${wheelSvg(segments)}</div>
          <div class="flip-center">${overlay.landed
            ? `<small>Gagnant</small><b style="color:${FLIP_SIDE_COLORS[game.winner]}">${escapeAttr(winner.name)}</b><em>${creditMoney(total)}</em>`
            : `<small>Ça tourne…</small><b>${creditMoney(total)}</b>`}</div>
        </div>
        ${overlay.landed ? `
          <p class="flip-verdict ${me ? (won ? "is-won" : "is-lost") : ""}">${me ? (won ? `Tu gagnes ${creditMoney(total)} de cartes !` : "Perdu… les cartes partent chez l'adversaire.") : `${escapeAttr(winner.name)} rafle tout.`}</p>
          <button type="button" class="flip-cta" data-flip-overlay-close>Fermer</button>` : ""}
      </div>
    </div>`;
}

function openFlipResult(game) {
  const ms = isLowPerf() ? 4500 : 5500;
  flip.overlay = { game, landed: false };
  if (activeView() !== "flip") {
    showToast(`<strong>Coinflip</strong><span>${escapeAttr(game.b.name)} a rejoint ta partie: ${game[game.winner].pid === flipMe() ? "tu as gagné !" : "perdu…"}</span>`);
    flip.overlay = null;
    pullFlipMail();
    return;
  }
  renderFlip();
  spinWheelTo(document.querySelector(".flip-overlay .flip-rotor"), game.roll, ms);
  window.setTimeout(() => {
    if (flip.overlay?.game.id !== game.id) return;
    flip.overlay.landed = true;
    renderFlip();
    pullFlipMail();
  }, ms);
}

function renderFlip() {
  const root = document.getElementById("flipBody");
  if (!root) return;
  if (!state.player?.id) return;
  // Ne pas casser une roue qui tourne: seule la partie hors-roue est redessinee pendant le spin.
  const spinningOverlay = flip.overlay && !flip.overlay.landed && root.querySelector(".flip-overlay .flip-rotor");
  const spinningJackpot = flip.spin && !flip.spin.landed && root.querySelector(".flip-jackpot .flip-rotor");
  const searchFocused = document.activeElement?.matches?.("[data-flip-search]");
  const html = {
    status: flip.error ? `<p class="flip-status is-error">${escapeAttr(flip.error)}</p>` : !flip.data ? `<p class="flip-status">Connexion au serveur…</p>` : "",
    jackpot: renderJackpot(),
    coinflip: renderDuels()
  };
  if (!root.querySelector(".flip-layout")) {
    root.innerHTML = `<div class="flip-name-slot"></div><div class="flip-status-slot"></div><div class="flip-layout"><div class="flip-jackpot-slot"></div><div class="flip-coinflip-slot"></div></div><div class="flip-history-slot"></div><div class="flip-picker-slot"></div><div class="flip-overlay-slot"></div>`;
  }
  const nameSlot = root.querySelector(".flip-name-slot");
  if (!nameSlot.contains(document.activeElement)) nameSlot.innerHTML = renderFlipName();
  root.querySelector(".flip-history-slot").innerHTML = renderFlipHistory();
  root.querySelector(".flip-status-slot").innerHTML = html.status;
  if (!spinningJackpot) root.querySelector(".flip-jackpot-slot").innerHTML = html.jackpot;
  else {
    const listSlot = root.querySelector(".flip-jackpot .flip-players");
    const fresh = document.createElement("div");
    fresh.innerHTML = html.jackpot;
    if (listSlot) listSlot.innerHTML = fresh.querySelector(".flip-players")?.innerHTML || "";
  }
  // Pendant la creation d'un duel, le polling ne redessine pas la liste (recherche / defilement conserves).
  const duelSlot = root.querySelector(".flip-coinflip-slot");
  if (!duelUi.creating || flip.forceDuelRender || !duelSlot.innerHTML) duelSlot.innerHTML = html.coinflip;
  flip.forceDuelRender = false;
  // Le choix de cartes n'est redessine que s'il change (sinon le polling le ramenait en haut toutes les 2,5 s).
  const pickerSlot = root.querySelector(".flip-picker-slot");
  if (!flip.picker) pickerSlot.innerHTML = "";
  else if (flip.pickerDirty && !searchFocused) {
    pickerSlot.innerHTML = renderFlipPicker();
    flip.pickerDirty = false;
  }
  if (!spinningOverlay) root.querySelector(".flip-overlay-slot").innerHTML = renderFlipOverlay();
}

function tickFlip() {
  if (activeView() !== "flip" || !flip.data || flip.spin) return;
  const node = document.querySelector("[data-flip-countdown]");
  const left = flip.data.jackpot.endsAt - flipNow();
  if (node) node.textContent = formatCountdown(Math.max(0, left));
  if (left <= 0 && !flip.waitingSettle) {
    flip.waitingSettle = true;
    window.setTimeout(() => {
      flip.waitingSettle = false;
      refreshFlip();
    }, 1200);
  }
}

function renderFlipName() {
  if (syncAccountName()) return `<div class="flip-name is-account"><span>Tu joues sous le nom de ton compte : <b>${escapeAttr(state.player.name)}</b></span></div>`;
  const has = Boolean(state.player.name);
  return `
    <form class="flip-name ${has ? "" : "is-missing"}" data-flip-name-form>
      <label for="flipNameInput">${has ? "Ton pseudo sur la roue" : "Choisis ton pseudo pour aller sur la roue"}</label>
      <input id="flipNameInput" data-flip-name maxlength="18" minlength="3" placeholder="Ton pseudo" value="${escapeAttr(state.player.name || "")}" autocomplete="nickname" />
      <button type="submit" class="flip-cta">${has ? "Modifier" : "Valider"}</button>
      ${flip.nameError ? `<em class="flip-error">${escapeAttr(flip.nameError)}</em>` : ""}
    </form>`;
}

function saveFlipName(value) {
  const name = sanitizeName(value);
  if (name.length < 3) {
    flip.nameError = "3 caractères minimum.";
    return false;
  }
  flip.nameError = "";
  state.player.name = name;
  savePlayerIdentity();
  if (ui.playerNameInput) ui.playerNameInput.value = name;
  return true;
}

function openFlipPicker(mode, gameId = "") {
  syncAccountName();
  if (!state.player.name) {
    // Pas de pseudo = pas de roue: on le demande d'abord, puis on reprend l'action.
    flip.pendingOpen = { mode, gameId };
    flip.nameError = "Entre un pseudo avant de miser.";
    const slot = document.querySelector(".flip-name-slot");
    if (slot) slot.innerHTML = renderFlipName();
    const input = document.getElementById("flipNameInput");
    input?.focus();
    input?.scrollIntoView({ block: "center", behavior: isLowPerf() ? "auto" : "smooth" });
    return;
  }
  flip.picker = { mode, gameId, uids: [], query: "", sort: "rarity", filter: "all", limit: 240, max: mode === "jackpot" ? FLIP_JACKPOT_MAX - ((flip.data?.jackpot.entries || []).find((entry) => entry.pid === flipMe())?.cards.length || 0) : FLIP_MAX_CARDS, error: "" };
  flip.pickerDirty = true;
  renderFlip();
}

async function confirmFlipPicker() {
  const picker = flip.picker;
  if (!picker || flip.busy) return;
  const items = picker.uids.map((uid) => findInventoryItem(uid))
    .filter((item) => item && !state.tradeSelected.includes(item.uid));
  if (!items.length) return;
  const cards = items.map((item) => ({ cardId: item.card.id, psa: psaById(item.psa).id, finish: item.finish || "normal", value: flipStakeValue(item), ...(item.mutation ? { mutation: item.mutation } : {}) }));
  // Une carte misee depuis un incubateur en sort (gains encaisses avant).
  const stakedUids = new Set(items.map((item) => item.uid));
  if ((state.sleeves || []).some((slot) => stakedUids.has(slot?.itemUid))) {
    accrueSleeveIncome(Date.now());
    state.sleeves.forEach((slot) => {
      if (slot && stakedUids.has(slot.itemUid)) {
        slot.cardId = "";
        slot.itemUid = "";
      }
    });
  }
  // Les cartes quittent l'inventaire tout de suite (elles sont "sur la table"); rendues si le serveur refuse.
  const byCard = new Map();
  items.forEach((item) => {
    if (!byCard.has(item.card.id)) byCard.set(item.card.id, new Set());
    byCard.get(item.card.id).add(item.uid);
  });
  byCard.forEach((uids, cardId) => removeItemsByUid(state.binder.get(cardId), uids));
  flushSave();
  flip.busy = true;
  flip.pickerDirty = true;
  renderFlip();
  const action = picker.mode === "jackpot" ? "jackpot" : picker.mode === "join" ? "join" : "create";
  try {
    const result = await flipRequest(action, { name: state.player.name || playerName(), cards, id: picker.gameId || undefined });
    flip.busy = false;
    flip.picker = null;
    refreshHeavyViews({ skipSelectedCollection: true });
    if (action === "join" && result.game) {
      flip.seenGames.add(result.game.id);
      await refreshFlip();
      openFlipResult(result.game);
      return;
    }
    showToast(action === "jackpot" ? "<strong>Jackpot</strong><span>Tes cartes sont dans la roue. Bonne chance !</span>" : "<strong>Coinflip créé</strong><span>En attente d'un adversaire.</span>");
    await refreshFlip();
  } catch (error) {
    items.forEach((item) => addToBinder({ card: item.card, psa: psaById(item.psa).id, finish: item.finish || "normal" }));
    flushSave();
    flip.busy = false;
    picker.error = error.message;
    picker.uids = [];
    flip.pickerDirty = true;
    renderFlip();
    refreshFlip();
  }
}

async function cancelFlipGame(id) {
  try {
    await flipRequest("cancel", { id });
    showToast("<strong>Partie annulée</strong><span>Tes cartes reviennent dans ton inventaire.</span>");
    pullFlipMail();
  } catch (error) {
    showToast(`<strong>Coinflip</strong><span>${escapeAttr(error.message)}</span>`);
  }
  refreshFlip();
}

/* ===================== Loto gratuit (toutes les 3 min, une carte a gagner) ===================== */

const LOTO_SPIN_MS = 7000;
const loto = { data: null, offset: 0, spin: null, shownRound: null, primed: false, busy: false, error: "", prizes: new Map() };

function lotoNow() {
  return Date.now() + loto.offset;
}

// Graine -> nombres pseudo-aleatoires identiques sur tous les appareils.
function lotoRng(seed) {
  let a = (Number(seed) >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Lot de la manche: une carte 100 % au hasard parmi toutes les cartes du jeu (chacune a la meme chance),
// avec un PSA tire normalement. Meme graine = meme carte pour tout le monde.
// Les manches d'avant LOTO_RANDOM_FROM_ROUND gardent l'ancien tirage (meilleure carte d'un booster).
const LOTO_RANDOM_FROM_ROUND = 9982297;
// A partir de cette manche, le lot peut avoir une mutation aleatoire (meme graine = meme mutation pour tous).
const LOTO_MUTATION_FROM_ROUND = 9982440;
const LOTO_MUTATION_CHANCE = 0.4;
// v101: manches toutes les 3 min (numeros >= 10,9 M) -> 33 % de mutation, mutation 100 % au hasard (uniforme).
const LOTO_UNIFORM_FROM_ROUND = 10_900_000;
// v141: a partir de cette manche, le lot a toujours une mutation (100 % au hasard parmi les mutations).
const LOTO_ALWAYS_MUTATION_FROM_ROUND = 10_982_888;
function lotoRollMutation(rng, round) {
  if (round >= LOTO_ALWAYS_MUTATION_FROM_ROUND) return MUTATIONS[Math.floor(rng() * MUTATIONS.length)].id;
  if (round >= LOTO_UNIFORM_FROM_ROUND) {
    if (rng() >= 0.33) return undefined;
    return MUTATIONS[Math.floor(rng() * MUTATIONS.length)].id;
  }
  if (rng() >= LOTO_MUTATION_CHANCE) return undefined;
  const weights = MUTATIONS.map((_, index) => 0.72 ** index);
  let pick = rng() * weights.reduce((sum, w) => sum + w, 0);
  for (let i = 0; i < MUTATIONS.length; i += 1) {
    pick -= weights[i];
    if (pick <= 0) return MUTATIONS[i].id;
  }
  return MUTATIONS[0].id;
}
let lotoAllCards = null;
function lotoPrize(seed, round = Infinity) {
  if (!seed || !state.data) return null;
  if (round < LOTO_RANDOM_FROM_ROUND) return lotoPrizeFromBooster(seed);
  const key = `r:${seed}:${round >= LOTO_ALWAYS_MUTATION_FROM_ROUND ? 2 : round >= LOTO_UNIFORM_FROM_ROUND ? 1 : 0}`;
  if (loto.prizes.has(key)) return loto.prizes.get(key);
  if (!lotoAllCards || lotoAllCards.data !== state.data) {
    const seen = new Map();
    [...state.pullableCardsBySet.keys()].sort().forEach((setId) => {
      (state.pullableCardsBySet.get(setId) || []).forEach((card) => seen.set(card.id, card));
    });
    lotoAllCards = { data: state.data, cards: [...seen.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) };
  }
  const cards = lotoAllCards.cards;
  if (!cards.length) return null;
  const rng = lotoRng(seed);
  const realRandom = Math.random;
  let prize = null;
  try {
    Math.random = rng;
    const card = cards[Math.floor(rng() * cards.length)];
    prize = { card, psa: rollPsaGrade().id, finish: "normal" };
    if (round >= LOTO_MUTATION_FROM_ROUND && round !== Infinity) prize.mutation = lotoRollMutation(rng, round);
  } finally {
    Math.random = realRandom;
  }
  loto.prizes.set(key, prize);
  return prize;
}

function lotoPrizeFromBooster(seed) {
  if (loto.prizes.has(seed)) return loto.prizes.get(seed);
  const sets = state.data.collections
    .filter((set) => (state.pullableCardsBySet.get(set.id) || []).length)
    .map((set) => set.id)
    .sort();
  if (!sets.length) return null;
  const rng = lotoRng(seed);
  const realRandom = Math.random;
  let prize = null;
  try {
    Math.random = rng;
    const setId = sets[Math.floor(rng() * sets.length)];
    const pack = generatePack(setId);
    const best = [...pack].sort((a, b) => itemFinalValue(b) - itemFinalValue(a))[0];
    if (best) prize = { card: best.card, psa: best.psa, finish: best.finish || "normal" };
  } finally {
    Math.random = realRandom;
  }
  loto.prizes.set(seed, prize);
  return prize;
}

async function refreshLoto() {
  if (state.dormant || loto.busy) return;
  loto.busy = true;
  try {
    const data = await flipRequest("loto");
    loto.offset = (Number(data.now) || Date.now()) - Date.now();
    loto.data = data;
    loto.error = "";
    notifyLotoRound(data.loto);
    const last = data.last;
    if (last && last.round !== loto.shownRound && !loto.spin) {
      loto.shownRound = last.round;
      // Premier chargement: on ne rejoue pas un vieux tirage (et hors de l'onglet, pas de roue).
      if (loto.primed && activeView() === "loto" && lotoNow() - last.settledAt < 60000) startLotoSpin(last);
      if (last.winnerPid === flipMe()) pullFlipMail();
    }
    loto.primed = true;
  } catch (error) {
    loto.error = error.message;
  } finally {
    loto.busy = false;
  }
  if (activeView() === "loto" && !loto.spin) renderLoto();
}

// Nouvelle manche = nouvelle carte en jeu: petite notif + pastille sur l'onglet, ou qu'on soit dans le jeu.
function notifyLotoRound(round) {
  if (!round) return;
  const tab = document.querySelector('[data-view="loto"]');
  if (loto.notifiedRound === round.round) return;
  const first = loto.notifiedRound == null;
  loto.notifiedRound = round.round;
  if (activeView() === "loto") return;
  const prize = lotoPrize(round.seed, round.round);
  if (!prize) return;
  tab?.classList.add("has-news");
  if (first) return;
  showToast(`<strong>🎟️ Nouveau loto</strong><span>En jeu : <b>${escapeAttr(prize.card.name)}</b> ${psaById(prize.psa).label}${prize.mutation ? ` <b>${mutationById(prize.mutation).label}</b>` : ""} • ${money(itemFinalValue(prize))}. Inscription gratuite dans l'onglet Loto !</span>`, { kind: "income", duration: 6500 });
}

async function joinLoto() {
  const button = document.querySelector("[data-loto-join]");
  if (button) button.disabled = true;
  try {
    const result = await flipRequest("loto_join", { name: playerName() });
    if (loto.data) loto.data.loto = result.loto;
    showToast("<strong>Loto</strong><span>Tu es inscrit pour ce tirage. Bonne chance !</span>", { kind: "income" });
  } catch (error) {
    showToast(`<strong>Loto</strong><span>${escapeAttr(error.message)}</span>`);
  }
  renderLoto();
}

function lotoSegments(entries) {
  return wheelSegments(entries.map((entry) => ({ ...entry, value: 1 })), jackpotColor);
}

function startLotoSpin(result) {
  const ms = isLowPerf() ? 5000 : LOTO_SPIN_MS;
  loto.spin = { result, landed: false };
  if (activeView() === "loto") renderLoto();
  spinWheelTo(document.querySelector(".loto-wheel .flip-rotor"), result.roll, ms);
  window.setTimeout(() => {
    if (!loto.spin) return;
    loto.spin.landed = true;
    if (activeView() === "loto") {
      renderLoto();
      if (result.winnerPid === flipMe()) packBurst(document.querySelector(".loto-prize-card"), true);
    }
    if (result.winnerPid === flipMe()) {
      const prize = lotoPrize(result.seed, result.round);
      showToast(`<strong>🎉 Loto gagné !</strong><span>${escapeAttr(prize?.card.name || "La carte")} arrive dans ton inventaire.</span>`, { kind: "income" });
    }
  }, ms);
  window.setTimeout(() => {
    loto.spin = null;
    if (activeView() === "loto") renderLoto();
  }, ms + 5000);
}

function lotoPrizeHtml(prize, { big = false } = {}) {
  if (!prize) return `<div class="loto-prize-card is-empty"><span>Chargement du lot…</span></div>`;
  const set = collectionById(prize.card.setId);
  const psa = psaById(prize.psa);
  return `
    <div class="loto-prize-card ${big ? "is-big" : ""} ${psaVisualClass(prize)}" data-card="${prize.card.id}">
      <div class="loto-prize-art${mutationClass(prize)}${prize.mutation ? " has-tag" : ""}">${big ? imageTag(prize.card) : thumbImageTag(prize.card)}${mutationFx(prize)}${prize.mutation ? mutationBadge(prize, { short: !big }) : ""}</div>
      ${big ? `<div class="loto-prize-meta">
        <span class="loto-prize-set">${escapeAttr(set?.displayName || set?.name || "")}</span>
        <strong>${escapeAttr(prize.card.name)}</strong>
        <small>${escapeAttr(prize.card.rarity || "")} • <b class="psa-${psa.color}">${psa.label}</b></small>
        <em>${money(itemFinalValue(prize))}</em>
      </div>` : ""}
    </div>`;
}

function renderLoto() {
  const body = document.getElementById("lotoBody");
  if (!body) return;
  const data = loto.data;
  const spin = loto.spin;
  const round = spin ? spin.result : data?.loto;
  const entries = round?.entries || [];
  const segments = lotoSegments(entries);
  const prize = round ? lotoPrize(round.seed, round.round) : null;
  const left = data ? data.loto.endsAt - lotoNow() : 0;
  const closed = left <= (data?.loto.closeMs || 6000);
  const joined = Boolean(data?.loto.entries.some((entry) => entry.pid === flipMe()));
  const chance = entries.length ? 1 / entries.length : 0;
  let center;
  if (spin) {
    const winnerColor = segments.find((segment) => segment.pid === spin.result.winnerPid)?.color || "#fff";
    center = spin.landed
      ? `<small>Gagnant</small><b style="color:${winnerColor}">${escapeAttr(spin.result.winnerName)}</b><em>${spin.result.winnerPid === flipMe() ? "C'est toi !" : `${entries.length} joueurs`}</em>`
      : `<small>Tirage</small><b>…</b><em>${entries.length} joueur${entries.length > 1 ? "s" : ""}</em>`;
  } else {
    center = `<small>${left > 0 ? "Tirage dans" : "Tirage…"}</small><b data-loto-countdown>${formatCountdown(Math.max(0, left))}</b><em>${entries.length} inscrit${entries.length > 1 ? "s" : ""}</em>`;
  }
  const players = segments.length ? segments.map((segment) => `
      <li class="${segment.pid === flipMe() ? "is-me" : ""} ${spin?.landed && segment.pid === spin.result.winnerPid ? "is-winner" : ""}">
        <i style="background:${segment.color}"></i>
        <strong>${escapeAttr(segment.name)}${segment.pid === flipMe() ? " (toi)" : ""}</strong>
        <b>${(segment.share * 100).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} %</b>
      </li>`).join("") : `<li class="flip-empty">Personne n'est encore inscrit. Sois le premier !</li>`;
  const history = (data?.history || []).slice(0, 8).map((item) => {
    const won = lotoPrize(item.seed, item.round);
    return `
      <li class="${item.winnerPid === flipMe() ? "is-me" : ""}">
        ${won ? `<span class="loto-h-thumb">${thumbImageTag(won.card)}</span>` : ""}
        <div><strong>${escapeAttr(won?.card.name || "Carte")}</strong><small>${won ? `${psaById(won.psa).label} • ${money(itemFinalValue(won))}` : ""}</small></div>
        <span class="loto-h-winner">${escapeAttr(item.winnerName)}${item.winnerPid === flipMe() ? " (toi)" : ""}<small>${item.players} joueur${item.players > 1 ? "s" : ""}</small></span>
      </li>`;
  }).join("");
  let action;
  if (spin) action = `<button type="button" class="loto-join" disabled>Tirage en cours…</button>`;
  else if (joined) action = `<button type="button" class="loto-join is-joined" disabled>✓ Inscrit • ${(chance * 100).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} % de chance</button>`;
  else if (closed) action = `<button type="button" class="loto-join" disabled>Inscriptions fermées</button>`;
  else action = `<button type="button" class="loto-join" data-loto-join>S'inscrire gratuitement</button>`;
  body.innerHTML = `
    <section class="loto-hero">
      <div class="loto-hero-text">
        <span class="flip-kicker">Gratuit • un tirage toutes les 3 min</span>
        <h2>Loto <span>Pokémon</span></h2>
        <p>Une carte mutée en jeu à chaque manche. Tu t'inscris, la roue tourne, un seul repart avec.</p>
        ${action}
        ${loto.error && !data ? `<p class="loto-error">${escapeAttr(loto.error)}</p>` : ""}
      </div>
      <div class="loto-prize">
        <span class="loto-prize-tag">${spin ? "Lot tiré" : "Lot de cette manche"}</span>
        ${lotoPrizeHtml(prize, { big: true })}
      </div>
    </section>
    <section class="loto-draw">
      <div class="flip-wheel loto-wheel is-big ${spin ? "is-spinning" : ""}">
        <span class="flip-pointer" aria-hidden="true"></span>
        <div class="flip-rotor" ${spin?.landed ? `style="transform:rotate(${wheelTarget(spin.result.roll)}deg)"` : ""}>${wheelSvg(segments)}</div>
        <div class="flip-center">${center}</div>
      </div>
      <div class="loto-side">
        <span class="flip-kicker">Participants</span>
        <ul class="loto-players">${players}</ul>
      </div>
    </section>
    ${history ? `<section class="loto-history"><span class="flip-kicker">Derniers gagnants</span><ul>${history}</ul></section>` : ""}`;
}

function updateLotoTab() {
  const tab = document.querySelector('.tab-button[data-view="loto"]');
  if (!tab) return;
  const endsAt = loto.data?.loto?.endsAt;
  const text = endsAt ? `Loto • ${formatEventClock(Math.max(0, endsAt - lotoNow()))}` : "Loto";
  if (tab.textContent !== text) tab.textContent = text;
}

function tickLoto() {
  updateLotoTab();
  if (activeView() !== "loto" || !loto.data || loto.spin) return;
  const node = document.querySelector("[data-loto-countdown]");
  const left = loto.data.loto.endsAt - lotoNow();
  if (node) node.textContent = formatCountdown(Math.max(0, left));
  // Juste apres la fin de la manche: on va chercher le resultat.
  if (left <= 0 && !loto.busy) refreshLoto();
}

function setupLoto() {
  const body = document.getElementById("lotoBody");
  if (!body) return;
  body.addEventListener("click", (event) => {
    if (event.target.closest("[data-loto-join]")) return joinLoto();
    const card = event.target.closest(".loto-prize-card[data-card]");
    const info = card ? state.cardsById.get(card.dataset.card) : null;
    if (info) showCardInfo(info);
  });
  window.setInterval(() => {
    if (activeView() === "loto" && !document.hidden) refreshLoto();
  }, 4000);
  // Hors de l'onglet: on surveille quand meme les nouvelles manches pour prevenir le joueur.
  window.setInterval(() => {
    if (activeView() !== "loto" && !document.hidden) refreshLoto();
  }, 15000);
  // Manche finie hors de l'onglet: on recupere vite la suivante pour que le minuteur de l'onglet reparte.
  window.setInterval(() => {
    const endsAt = loto.data?.loto?.endsAt;
    if (activeView() !== "loto" && !document.hidden && endsAt && endsAt < lotoNow() - 1500 && !loto.busy) refreshLoto();
  }, 3000);
  window.setTimeout(() => refreshLoto(), 4000);
  window.setInterval(tickLoto, 500);
}

function setupFlip() {
  const view = document.querySelector(".flip-view");
  if (!view) return;
  view.addEventListener("click", (event) => {
    const target = event.target;
    const open = target.closest("[data-flip-open]");
    if (open && !open.disabled) return openFlipPicker(open.dataset.flipOpen);
    const join = target.closest("[data-flip-join]");
    if (join) return openFlipPicker("join", join.dataset.flipJoin);
    const cancel = target.closest("[data-flip-cancel]");
    if (cancel) return cancelFlipGame(cancel.dataset.flipCancel);
    const replay = target.closest("[data-flip-replay]");
    if (replay) {
      const game = flip.data?.recent.find((entry) => entry.id === replay.dataset.flipReplay);
      if (game) openFlipResult(game);
      return;
    }
    if (target.closest("[data-flip-overlay-close]") || target.matches("[data-flip-overlay]")) {
      if (flip.overlay?.landed || target.closest("[data-flip-overlay-close]")) {
        flip.overlay = null;
        renderFlip();
      }
      return;
    }
    if (target.closest("[data-flip-close]") || target.matches("[data-flip-picker]")) {
      flip.picker = null;
      renderFlip();
      return;
    }
    const pick = target.closest("[data-flip-pick]");
    if (pick && flip.picker) {
      const uid = pick.dataset.flipPick;
      const list = flip.picker.uids;
      if (list.includes(uid)) flip.picker.uids = list.filter((entry) => entry !== uid);
      else if (list.length < flip.picker.max) list.push(uid);
      else flip.picker.error = `Maximum ${flip.picker.max} carte${flip.picker.max > 1 ? "s" : ""}.`;
      const slot = view.querySelector(".flip-picker-slot");
      const scroll = slot?.querySelector(".flip-pick-grid")?.scrollTop || 0;
      if (slot) slot.innerHTML = renderFlipPicker();
      const grid = slot?.querySelector(".flip-pick-grid");
      if (grid) grid.scrollTop = scroll;
      flip.picker.error = "";
      return;
    }
    const filterTab = target.closest("[data-flip-filter]");
    if (filterTab && flip.picker) {
      flip.picker.filter = filterTab.dataset.flipFilter;
      flip.picker.limit = 240;
      const slot = view.querySelector(".flip-picker-slot");
      if (slot) slot.innerHTML = renderFlipPicker();
      return;
    }
    if (target.closest("[data-flip-more]") && flip.picker) {
      const grid = view.querySelector(".flip-pick-grid");
      const scroll = grid?.scrollTop || 0;
      flip.picker.limit = (flip.picker.limit || 240) + 240;
      const slot = view.querySelector(".flip-picker-slot");
      if (slot) slot.innerHTML = renderFlipPicker();
      const fresh = slot?.querySelector(".flip-pick-grid");
      if (fresh) fresh.scrollTop = scroll;
      return;
    }
    if (target.closest("[data-flip-confirm]")) confirmFlipPicker();
  });
  view.addEventListener("submit", (event) => {
    if (!event.target.matches("[data-flip-name-form]")) return;
    event.preventDefault();
    const ok = saveFlipName(event.target.querySelector("[data-flip-name]")?.value);
    document.activeElement?.blur?.();
    const slot = view.querySelector(".flip-name-slot");
    if (slot) slot.innerHTML = renderFlipName();
    if (ok) {
      showToast(`<strong>Pseudo enregistré</strong><span>Tu apparais comme ${escapeAttr(state.player.name)} sur la roue.</span>`);
      const pending = flip.pendingOpen;
      flip.pendingOpen = null;
      if (pending) openFlipPicker(pending.mode, pending.gameId);
    }
  });
  view.addEventListener("change", (event) => {
    if (!event.target.matches("[data-flip-sort]") || !flip.picker) return;
    flip.picker.sort = event.target.value;
    flip.picker.limit = 240;
    const slot = view.querySelector(".flip-picker-slot");
    if (slot) slot.innerHTML = renderFlipPicker();
  });
  let timer = 0;
  view.addEventListener("input", (event) => {
    if (!event.target.matches("[data-flip-search]") || !flip.picker) return;
    flip.picker.query = event.target.value;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      const grid = view.querySelector(".flip-pick-grid");
      const fresh = document.createElement("div");
      fresh.innerHTML = renderFlipPicker();
      if (grid) grid.innerHTML = fresh.querySelector(".flip-pick-grid")?.innerHTML || "";
    }, 180);
  });
  flip.pollTimer = window.setInterval(() => {
    if (activeView() === "flip" && !document.hidden) refreshFlip();
  }, 2500);
  flip.tickTimer = window.setInterval(tickFlip, 500);
  // Hors de l'onglet: on surveille quand meme ses parties de temps en temps (resultats + courrier).
  window.setInterval(() => {
    if (activeView() !== "flip" && !document.hidden && flip.primed) refreshFlip();
  }, 20000);
}

/* ---------- Duel de boosters (remplace le coinflip) ---------- */
const DUEL_MAX_PACKS = 50;
const duelUi = { creating: false, packs: new Map(), query: "", overlay: null, busy: false };

function duelSeededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function duelPackList(duel) {
  return (duel.packs || []).flatMap((pack) => Array.from({ length: pack.qty }, () => pack.set));
}

function duelPackCost(packs) {
  return Math.round(packs.reduce((sum, pack) => sum + boosterCost(collectionById(pack.set)) * pack.qty, 0) * 100) / 100;
}

// Les deux clients obtiennent exactement les memes cartes: Math.random est remplace par un generateur a graine le temps de l'ouverture.
function simulateDuel(duel) {
  const sides = {};
  const original = Math.random;
  try {
    ["a", "b"].forEach((side, sideIndex) => {
      Math.random = duelSeededRandom((Number(duel.seed) || 1) * 2 + sideIndex * 7919);
      const packs = duelPackList(duel).map((set) => generatePack(set).map((item) => ({
        card: item.card,
        psa: item.psa,
        finish: item.finish || "normal",
        value: Math.round(cardValue(item.card) * psaById(item.psa).multiplier * 100) / 100
      })));
      const total = Math.round(packs.flat().reduce((sum, item) => sum + item.value, 0) * 100) / 100;
      sides[side] = { packs, total, items: packs.flat() };
    });
  } finally {
    Math.random = original;
  }
  const winner = sides.a.total > sides.b.total ? "a" : sides.b.total > sides.a.total ? "b" : "tie";
  return { ...sides, winner };
}

function duelDoneSet() {
  if (!Array.isArray(state.duelDone)) state.duelDone = [];
  return new Set(state.duelDone);
}

// Applique le resultat une seule fois (courrier, polling ou reponse directe: dedoublonne par id).
function settleDuel(duel, { animate = false } = {}) {
  if (!duel?.seed || !duel.b) return;
  const me = flipMe();
  const side = duel.a.pid === me ? "a" : duel.b.pid === me ? "b" : "";
  const done = duelDoneSet();
  let result = null;
  if (side && !done.has(duel.id)) {
    result = simulateDuel(duel);
    const take = result.winner === side ? [...result.a.items, ...result.b.items] : result.winner === "tie" ? result[side].items : [];
    take.forEach((item) => addToBinder({ card: item.card, psa: item.psa, finish: item.finish }));
    state.duelDone = [...state.duelDone, duel.id].slice(-300);
    const other = duel[side === "a" ? "b" : "a"];
    const staked = duel.cost;
    if (!Array.isArray(state.flipHistory)) state.flipHistory = [];
    state.flipHistory = [{
      id: `duel-${duel.id}`, kind: "duel", at: duel.doneAt || Date.now(), won: result.winner === side, refunded: result.winner === "tie",
      staked, total: Math.round((result.a.total + result.b.total) * 100) / 100, opponent: other.name,
      chance: result[side].total / ((result.a.total + result.b.total) || 1)
    }, ...state.flipHistory].slice(0, 60);
    if (result.winner !== "tie") combatXp(result.winner === side);
    touchBinder();
    flushSave();
    refreshHeavyViews({ skipSelectedCollection: true });
    if (!animate) {
      const won = result.winner === side;
      showToast(`<strong>Duel de boosters</strong><span>${result.winner === "tie" ? "Égalité: chacun garde ses cartes." : won ? `Gagné contre ${escapeAttr(other.name)} ! +${creditMoney(result.a.total + result.b.total)} de cartes` : `Perdu contre ${escapeAttr(other.name)}…`}</span>`);
    }
  }
  if (animate) openDuelOverlay(duel, result || simulateDuel(duel));
}

function detectDuelResults(data) {
  const me = flipMe();
  const done = duelDoneSet();
  (data?.duels?.recent || []).forEach((duel) => {
    if (done.has(duel.id) || ![duel.a.pid, duel.b?.pid].includes(me)) return;
    settleDuel(duel, { animate: activeView() === "flip" && flipNow() - duel.doneAt < FLIP_RESULT_WINDOW && !duelUi.overlay });
  });
  // Anciennes parties de coinflip encore ouvertes: on les annule pour rendre les cartes.
  (data?.open || []).forEach((game) => {
    if (game.a?.pid !== me || flip.autoCancelled?.has(game.id)) return;
    (flip.autoCancelled ||= new Set()).add(game.id);
    flipRequest("cancel", { id: game.id }).then(pullFlipMail).catch(() => {});
  });
}

function duelPacksLabel(packs) {
  return packs.map((pack) => {
    const set = collectionById(pack.set);
    return `<span class="duel-pack-chip">${set?.logo ? `<img src="${escapeAttr(set.logo)}" alt="" loading="lazy" />` : ""}${escapeAttr(set?.name || pack.set)} ×${pack.qty}</span>`;
  }).join("");
}

function renderDuels() {
  const data = flip.data?.duels || { open: [], recent: [] };
  const me = flipMe();
  const openHtml = data.open.length ? data.open.map((duel) => {
    const mine = duel.a.pid === me;
    const count = duelPackList(duel).length;
    return `
      <li class="flip-game duel-game ${mine ? "is-mine" : ""}">
        <div class="flip-game-side"><i style="background:${FLIP_SIDE_COLORS.a}"></i><strong>${escapeAttr(duel.a.name)}${mine ? " (toi)" : ""}</strong>${mine ? `<span class="duel-waiting">En attente d'un adversaire…</span>` : ""}</div>
        <div class="duel-packs">${duelPacksLabel(duel.packs)}</div>
        <div class="flip-game-value"><b>${creditMoney(duel.cost)}</b><small>${count} booster${count > 1 ? "s" : ""} chacun</small></div>
        ${mine
          ? `<button type="button" class="ghost-button" data-duel-cancel="${duel.id}">Annuler</button>`
          : `<button type="button" class="flip-cta" data-duel-join="${duel.id}" ${state.coins < duel.cost || duelUi.busy ? "disabled" : ""}>Rejoindre • ${creditMoney(duel.cost)}</button>`}
      </li>`;
  }).join("") : `<li class="flip-empty">Aucun duel ouvert. Crée le tien !</li>`;
  const recentHtml = (data.recent || []).slice(0, 8).map((duel) => {
    const mineSide = duel.a.pid === me ? "a" : duel.b?.pid === me ? "b" : "";
    return `
      <li class="flip-result ${mineSide ? "is-mine" : ""}">
        <span>${escapeAttr(duel.a.name)}</span><em>vs</em><span>${escapeAttr(duel.b?.name || "?")}</span>
        <b>${creditMoney(duel.cost * 2)}</b>
        <button type="button" class="ghost-button" data-duel-replay="${duel.id}">Revoir</button>
      </li>`;
  }).join("");
  return `
    <section class="flip-coinflip duel-section">
      <header class="flip-section-head">
        <div><span class="flip-kicker">1 contre 1</span><strong>Duel de boosters</strong></div>
        <button type="button" class="flip-cta" data-duel-new>${duelUi.creating ? "Fermer" : "Créer un duel"}</button>
      </header>
      <p class="flip-note">Choisis des boosters et paie-les. Ton adversaire paie la même chose. Vous ouvrez tout en même temps: le plus gros total rafle <b>toutes</b> les cartes des deux côtés.</p>
      ${duelUi.creating ? renderDuelCreator() : ""}
      <ul class="flip-games">${openHtml}</ul>
      ${recentHtml ? `<div class="flip-recent"><span>Derniers duels</span><ul>${recentHtml}</ul></div>` : ""}
    </section>`;
}

function renderDuelCreator() {
  const q = normalize(duelUi.query || "");
  const sets = pricedCollections()
    .filter((set) => isSetUnlocked(set) && boosterCost(set) > 0)
    .filter((set) => !q || normalize(set.name).includes(q))
    .sort((a, b) => boosterCost(b) - boosterCost(a))
    .slice(0, 80);
  const packs = [...duelUi.packs].filter(([, qty]) => qty > 0).map(([set, qty]) => ({ set, qty }));
  const count = packs.reduce((sum, pack) => sum + pack.qty, 0);
  const cost = duelPackCost(packs);
  return `
    <div class="duel-creator">
      <div class="duel-creator-head">
        <input type="search" data-duel-search placeholder="Chercher une série" value="${escapeAttr(duelUi.query)}" />
        <span>${count}/${DUEL_MAX_PACKS} boosters • <b>${creditMoney(cost)}</b></span>
        <button type="button" class="flip-cta" data-duel-create ${!count || cost > state.coins || duelUi.busy ? "disabled" : ""}>Créer • ${creditMoney(cost)}</button>
      </div>
      <ul class="duel-set-list">${sets.map((set) => {
        const qty = duelUi.packs.get(set.id) || 0;
        return `
          <li class="${qty ? "is-on" : ""}">
            ${set.logo ? `<img src="${escapeAttr(set.logo)}" alt="" loading="lazy" />` : "<span></span>"}
            <div><strong>${escapeAttr(set.name)}</strong><small>${creditMoney(boosterCost(set))} / booster</small></div>
            <div class="duel-qty">
              <button type="button" data-duel-qty="${set.id}" data-delta="-1" ${qty ? "" : "disabled"}>−</button>
              <b>${qty}</b>
              <button type="button" data-duel-qty="${set.id}" data-delta="1" ${count >= DUEL_MAX_PACKS ? "disabled" : ""}>+</button>
            </div>
          </li>`;
      }).join("")}</ul>
    </div>`;
}

async function duelCreate() {
  const packs = [...duelUi.packs].filter(([, qty]) => qty > 0).map(([set, qty]) => ({ set, qty }));
  const cost = duelPackCost(packs);
  if (!packs.length || duelUi.busy) return;
  if (cost > state.coins) return pulseNoMoney();
  syncAccountName();
  if (!state.player.name) return showToast("<strong>Pseudo</strong><span>Choisis d'abord ton pseudo en haut.</span>");
  duelUi.busy = true;
  state.coins = Math.round((state.coins - cost) * 100) / 100;
  flushSave();
  renderCoins();
  try {
    await flipRequest("duel_create", { packs, cost, name: state.player.name });
    duelUi.creating = false;
    duelUi.packs = new Map();
    showToast("<strong>Duel créé</strong><span>En attente d'un adversaire.</span>");
  } catch (error) {
    addCoins(cost);
    flushSave();
    showToast(`<strong>Duel</strong><span>${escapeAttr(error.message)}</span>`);
  }
  duelUi.busy = false;
  renderCoins();
  await refreshFlip();
}

async function duelJoin(id) {
  const duel = flip.data?.duels?.open.find((entry) => entry.id === id);
  if (!duel || duelUi.busy) return;
  if (duel.cost > state.coins) return pulseNoMoney();
  syncAccountName();
  if (!state.player.name) return showToast("<strong>Pseudo</strong><span>Choisis d'abord ton pseudo en haut.</span>");
  duelUi.busy = true;
  state.coins = Math.round((state.coins - duel.cost) * 100) / 100;
  flushSave();
  renderCoins();
  try {
    const result = await flipRequest("duel_join", { id, cost: duel.cost, name: state.player.name });
    duelUi.busy = false;
    settleDuel(result.duel, { animate: true });
  } catch (error) {
    duelUi.busy = false;
    addCoins(duel.cost);
    flushSave();
    showToast(`<strong>Duel</strong><span>${escapeAttr(error.message)}</span>`);
  }
  renderCoins();
  refreshFlip();
}

async function duelCancel(id) {
  const duel = flip.data?.duels?.open.find((entry) => entry.id === id);
  try {
    await flipRequest("duel_cancel", { id });
    if (duel) addCoins(duel.cost);
    flushSave();
    renderCoins();
    showToast(`<strong>Duel annulé</strong><span>${creditMoney(duel?.cost || 0)} remboursés.</span>`);
  } catch (error) {
    showToast(`<strong>Duel</strong><span>${escapeAttr(error.message)}</span>`);
  }
  refreshFlip();
}

/* ----- Animation: ecran partage, ouverture en parallele ----- */
function duelCardTile(item) {
  const tier = item.value >= 200 ? "is-huge" : item.value >= 40 ? "is-big" : item.value >= 8 ? "is-mid" : "";
  return `<span class="duel-tile ${tier}" title="${escapeAttr(item.card.name)}">${thumbImageTag(item.card)}<small>${psaById(item.psa).label}</small><b>${creditMoney(item.value)}</b></span>`;
}

function duelInitials(name) {
  return escapeAttr(String(name || "?").trim().slice(0, 2).toUpperCase() || "?");
}

function openDuelOverlay(duel, result) {
  closeDuelOverlay();
  const root = document.createElement("div");
  root.className = "duel-overlay";
  const me = flipMe();
  const mySide = duel.a.pid === me ? "a" : duel.b?.pid === me ? "b" : "";
  const packCount = result.a.packs.length;
  const side = (key) => `
    <div class="duel-side duel-side-${key} ${duel[key].pid === me ? "is-me" : ""}" style="--c:${FLIP_SIDE_COLORS[key]}">
      <header>
        <span class="duel-avatar">${duelInitials(duel[key].name)}</span>
        <div class="duel-who"><strong>${escapeAttr(duel[key].name)}</strong>${duel[key].pid === me ? "<em>TOI</em>" : ""}</div>
        <b data-duel-total="${key}">0,00 €</b>
      </header>
      <div class="duel-lead" data-duel-lead="${key}"></div>
      <div class="duel-stage" data-duel-stage="${key}"><div class="duel-pack-wait">Ouverture…</div></div>
      <div class="duel-strip" data-duel-strip="${key}"></div>
    </div>`;
  root.innerHTML = `
    <div class="duel-overlay-card">
      <div class="duel-top">
        <div class="duel-top-info"><span class="duel-live-dot"></span><strong>Duel de boosters</strong><small>${creditMoney(duel.cost)} chacun • pot ${creditMoney(duel.cost * 2)}</small></div>
        <div class="duel-top-actions">
          <button type="button" class="ghost-button duel-speed" data-duel-speed>×1</button>
          <button type="button" class="ghost-button" data-duel-skip>Passer ⏭</button>
        </div>
      </div>
      <div class="duel-progress"><span data-duel-pack>Booster 1/${packCount}</span><i><b data-duel-progress></b></i></div>
      <div class="duel-gauge" style="--a:${FLIP_SIDE_COLORS.a};--b:${FLIP_SIDE_COLORS.b}"><i data-duel-gauge style="width:50%"></i><span data-duel-gauge-label>50 %</span></div>
      <div class="duel-split">${side("a")}<em class="duel-vs">VS</em>${side("b")}</div>
      <div class="duel-summary" hidden></div>
    </div>`;
  document.body.appendChild(root);
  // Repere de debut de chaque booster (cote a) pour afficher "Booster X/N".
  const packStarts = [];
  result.a.packs.reduce((start, pack) => (packStarts.push(start), start + pack.length), 0);
  const count = Math.max(result.a.items.length, result.b.items.length);
  const baseStep = Math.max(60, Math.min(520, 18000 / Math.max(1, count)));
  const totals = { a: 0, b: 0 };
  let index = 0;
  const overlay = { root, duel, result, timer: 0, finished: false, speed: 1 };
  duelUi.overlay = overlay;
  updateCombatTab();
  const $ = (selector) => root.querySelector(selector);
  const setGauge = (a, b) => {
    const share = a + b > 0 ? a / (a + b) : 0.5;
    $("[data-duel-gauge]").style.width = `${(share * 100).toFixed(1)}%`;
    $("[data-duel-gauge-label]").textContent = `${Math.round(share * 100)} % – ${100 - Math.round(share * 100)} %`;
  };
  const setLead = (lead, diff) => {
    ["a", "b"].forEach((key) => {
      const node = $(`[data-duel-lead="${key}"]`);
      node.textContent = lead === key ? `▲ En tête de ${creditMoney(diff)}` : "";
      $(`.duel-side-${key}`).classList.toggle("is-leading", lead === key);
    });
  };
  const finish = () => {
    if (overlay.finished) return;
    overlay.finished = true;
    window.clearTimeout(overlay.timer);
    ["a", "b"].forEach((key) => {
      $(`[data-duel-total="${key}"]`).textContent = creditMoney(result[key].total);
      $(`[data-duel-strip="${key}"]`).innerHTML = [...result[key].items].sort((x, y) => y.value - x.value).slice(0, 12).map(duelCardTile).join("");
      const best = [...result[key].items].sort((x, y) => y.value - x.value)[0];
      $(`[data-duel-stage="${key}"]`).innerHTML = best ? `<div class="duel-big ${best.value >= 40 ? "is-hit" : ""}">${duelCardTile(best)}<span class="duel-best-label">Meilleure carte</span></div>` : "";
      $(`.duel-side-${key}`).classList.toggle("is-winner", result.winner === key);
      $(`.duel-side-${key}`).classList.toggle("is-loser", result.winner !== key && result.winner !== "tie");
      $(`.duel-side-${key}`).classList.remove("is-leading");
      $(`[data-duel-lead="${key}"]`).textContent = result.winner === key ? "👑 Vainqueur" : "";
    });
    setGauge(result.a.total, result.b.total);
    $("[data-duel-progress]").style.width = "100%";
    $("[data-duel-pack]").textContent = `${packCount} booster${packCount > 1 ? "s" : ""} ouverts de chaque côté`;
    root.classList.add("is-done");
    const pot = result.a.total + result.b.total;
    const diff = Math.abs(result.a.total - result.b.total);
    const won = mySide && result.winner === mySide;
    const lost = mySide && result.winner !== mySide && result.winner !== "tie";
    root.classList.toggle("is-won", Boolean(won));
    root.classList.toggle("is-lost", Boolean(lost));
    const title = result.winner === "tie" ? "Égalité parfaite"
      : !mySide ? `${escapeAttr(duel[result.winner].name)} gagne`
      : won ? "Victoire !" : "Défaite…";
    const sub = result.winner === "tie" ? "Chacun garde ses cartes."
      : !mySide ? `Il rafle ${result.a.items.length + result.b.items.length} cartes (${creditMoney(pot)}).`
      : won ? `Tu rafles ${result.a.items.length + result.b.items.length} cartes pour ${creditMoney(pot)} (mise ${creditMoney(duel.cost)}).`
      : `${escapeAttr(duel[result.winner].name)} gagne de ${creditMoney(diff)} et rafle tes cartes.`;
    const summary = $(".duel-summary");
    summary.hidden = false;
    summary.innerHTML = `
      <div class="duel-verdict ${won ? "is-won" : lost ? "is-lost" : ""}"><strong>${title}</strong><span>${sub}</span></div>
      <div class="duel-recap">
        ${["a", "b"].map((key) => {
          const top = [...result[key].items].sort((x, y) => y.value - x.value).slice(0, 3);
          return `<span class="${result.winner === key ? "is-winner" : ""}" style="--c:${FLIP_SIDE_COLORS[key]}"><b>${result.winner === key ? "👑 " : ""}${escapeAttr(duel[key].name)}</b><em>${creditMoney(result[key].total)}</em><small>${result[key].items.length} cartes • top : ${top.map((item) => `${escapeAttr(item.card.name)} (${creditMoney(item.value)})`).join(", ") || "-"}</small></span>`;
        }).join("")}
      </div>
      <div class="duel-summary-actions"><button type="button" class="flip-cta" data-duel-close>Fermer</button></div>`;
    $("[data-duel-skip]").hidden = true;
    $("[data-duel-speed]").hidden = true;
    updateCombatTab();
  };
  overlay.finish = finish;
  const tick = () => {
    if (overlay.finished) return;
    if (index >= count) return finish();
    let hit = false;
    ["a", "b"].forEach((key) => {
      const item = result[key].items[index];
      if (!item) return;
      totals[key] += item.value;
      $(`[data-duel-total="${key}"]`).textContent = creditMoney(totals[key]);
      const big = item.value >= 40;
      if (big) hit = true;
      $(`[data-duel-stage="${key}"]`).innerHTML = `<div class="duel-big ${big ? "is-hit" : ""}">${duelCardTile(item)}${big ? `<span class="duel-hit-label">${item.value >= 200 ? "ÉNORME !" : "GROS TIRAGE"}</span>` : ""}</div>`;
      const sideNode = $(`.duel-side-${key}`);
      if (big) {
        sideNode.classList.remove("is-flash");
        void sideNode.offsetWidth;
        sideNode.classList.add("is-flash");
      }
      const strip = $(`[data-duel-strip="${key}"]`);
      strip.insertAdjacentHTML("afterbegin", duelCardTile(item));
      while (strip.children.length > 14) strip.lastElementChild.remove();
    });
    const lead = totals.a > totals.b ? "a" : totals.b > totals.a ? "b" : "";
    setLead(lead, Math.abs(totals.a - totals.b));
    setGauge(totals.a, totals.b);
    const pack = packStarts.filter((start) => start <= index).length || 1;
    $("[data-duel-pack]").textContent = `Booster ${pack}/${packCount} • carte ${index + 1}/${count}`;
    $("[data-duel-progress]").style.width = `${((index + 1) / count * 100).toFixed(1)}%`;
    index += 1;
    // Petite pause sur les gros tirages pour les savourer.
    overlay.timer = window.setTimeout(tick, (baseStep * (hit ? 2.4 : 1)) / overlay.speed);
  };
  overlay.timer = window.setTimeout(tick, 500);
  root.addEventListener("click", (event) => {
    if (event.target.closest("[data-duel-skip]")) finish();
    if (event.target.closest("[data-duel-close]")) closeDuelOverlay();
    const speed = event.target.closest("[data-duel-speed]");
    if (speed) {
      overlay.speed = overlay.speed >= 4 ? 1 : overlay.speed * 2;
      speed.textContent = `×${overlay.speed}`;
    }
  });
}

function closeDuelOverlay() {
  const overlay = duelUi.overlay;
  if (!overlay) return;
  overlay.finished = true;
  window.clearTimeout(overlay.timer);
  overlay.root.remove();
  duelUi.overlay = null;
  updateCombatTab();
}

function setupDuels() {
  const view = document.querySelector(".flip-view");
  if (!view) return;
  view.addEventListener("click", (event) => {
    const target = event.target;
    if (target.closest("[data-duel-new]")) {
      duelUi.creating = !duelUi.creating;
      flip.forceDuelRender = true;
      return renderFlip();
    }
    const qty = target.closest("[data-duel-qty]");
    if (qty) {
      const id = qty.dataset.duelQty;
      const total = [...duelUi.packs.values()].reduce((sum, value) => sum + value, 0);
      const delta = Number(qty.dataset.delta);
      if (delta > 0 && total >= DUEL_MAX_PACKS) return;
      duelUi.packs.set(id, Math.max(0, (duelUi.packs.get(id) || 0) + delta));
      const list = view.querySelector(".duel-set-list");
      const scroll = list?.scrollTop || 0;
      flip.forceDuelRender = true;
      renderFlip();
      const fresh = view.querySelector(".duel-set-list");
      if (fresh) fresh.scrollTop = scroll;
      return;
    }
    if (target.closest("[data-duel-create]")) return duelCreate();
    const join = target.closest("[data-duel-join]");
    if (join) return duelJoin(join.dataset.duelJoin);
    const cancel = target.closest("[data-duel-cancel]");
    if (cancel) return duelCancel(cancel.dataset.duelCancel);
    const replay = target.closest("[data-duel-replay]");
    if (replay) {
      const duel = flip.data?.duels?.recent.find((entry) => entry.id === replay.dataset.duelReplay);
      if (duel) openDuelOverlay(duel, simulateDuel(duel));
    }
  });
  let timer = 0;
  view.addEventListener("input", (event) => {
    if (!event.target.matches("[data-duel-search]")) return;
    duelUi.query = event.target.value;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      const list = view.querySelector(".duel-set-list");
      const fresh = document.createElement("div");
      fresh.innerHTML = renderDuelCreator();
      if (list) list.innerHTML = fresh.querySelector(".duel-set-list")?.innerHTML || "";
    }, 160);
  });
}

/* ---------- Favoris: n'importe quelle carte, onglet dedie ---------- */
function isFav(cardId) {
  return Array.isArray(state.favorites) && state.favorites.includes(cardId);
}

function toggleFav(cardId) {
  if (!state.cardsById.get(cardId)) return;
  if (!Array.isArray(state.favorites)) state.favorites = [];
  const on = !isFav(cardId);
  state.favorites = on ? [cardId, ...state.favorites].slice(0, 2000) : state.favorites.filter((id) => id !== cardId);
  saveGame();
  document.querySelectorAll(`[data-fav="${CSS.escape(cardId)}"]`).forEach((button) => {
    button.classList.toggle("is-on", on);
    button.setAttribute("aria-pressed", String(on));
    const label = button.querySelector("em");
    if (label) label.textContent = on ? "En favori" : "Ajouter aux favoris";
  });
  // Les favoris sont epingles en haut de l'inventaire et des series: on redessine.
  state.binderDirty = true;
  if (activeView() === "inventory") renderBinder();
  else if (activeView() === "collection") renderFullCollection();
}

function favButton(cardId, { big = false } = {}) {
  const on = isFav(cardId);
  return `<button type="button" class="fav-button ${big ? "is-big" : ""} ${on ? "is-on" : ""}" data-fav="${escapeAttr(cardId)}" aria-pressed="${on}" aria-label="Favori">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.2l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 17l-5.4 2.9 1.1-6.1-4.5-4.2 6.1-.8z"/></svg>
    ${big ? `<em>${on ? "En favori" : "Ajouter aux favoris"}</em>` : ""}
  </button>`;
}

function setupFavorites() {
  document.addEventListener("click", (event) => {
    const fav = event.target.closest("[data-fav]");
    if (!fav) return;
    event.preventDefault();
    event.stopPropagation();
    toggleFav(fav.dataset.fav);
  }, true);
}

/* ===================== Prestige (niv. 75) + Mutations ===================== */
// Chaque prestige remet le niveau a 1 et vide la collection, sauf N cartes choisies (N = numero du prestige),
// et debloque 2 mutations. Quand toutes les mutations sont debloquees, plus de prestige possible.
const MUTATIONS = [
  { id: "gold", label: "Gold", mult: 1.25, chance: 0.95 },
  { id: "diamond", label: "Diamond", mult: 1.5, chance: 0.87 },
  { id: "bloodrot", label: "Bloodrot", mult: 2, chance: 0.8 },
  { id: "candy", label: "Candy", mult: 4, chance: 0.73 },
  { id: "lava", label: "Lava", mult: 6, chance: 0.67 },
  { id: "galaxy", label: "Galaxy", mult: 7, chance: 0.62 },
  { id: "yinyang", label: "Yin Yang", mult: 7.5, chance: 0.58 },
  { id: "radioactive", label: "Radioactive", mult: 8.5, chance: 0.54 },
  { id: "cursed", label: "Cursed", mult: 9, chance: 0.5 },
  { id: "rainbow", label: "Rainbow", mult: 10, chance: 0.46 },
  { id: "divine", label: "Divine", mult: 10, chance: 0.43 },
  { id: "cyber", label: "Cyber", mult: 11, chance: 0.4 },
  { id: "phantom", label: "Phantom", mult: 12, chance: 0.36 },
  { id: "crystal", label: "Crystal", mult: 13, chance: 0.32 },
  { id: "eclipse", label: "Eclipse", mult: 14, chance: 0.29 },
  { id: "hacker", label: "Hacker", mult: 15, chance: 0.26 }
];
const MUTATION_INDEX = new Map(MUTATIONS.map((mutation, index) => [mutation.id, index]));
const MUTATIONS_PER_PRESTIGE = 2;
const PRESTIGE_MUTATION_LAST = Math.ceil(MUTATIONS.length / MUTATIONS_PER_PRESTIGE); // 8: toutes les mutations debloquees
const PRESTIGE_MAX = 10; // v151: Prestiges 9 et 10 (aucun bonus depuis v153, artefacts a venir)
const MUTATION_LAB_MAX = 20;

// Chaque labo s'ameliore separement: 10 min au niveau 1, -1 min par niveau, 2 min au niveau 9 (max).
function mutationLabLevel(index) {
  if (!Array.isArray(state.mutationLabLevels)) state.mutationLabLevels = [];
  return clamp(Math.round(Number(state.mutationLabLevels[index]) || 1), 1, LAB_LEVEL_MAX);
}
function mutationDurationMs(index = 0, level = mutationLabLevel(index)) {
  return Math.round((11 - clamp(level, 1, LAB_LEVEL_MAX)) * 60 * 1000);
}
// v151: 1 200 € -> ~116 k€ pour passer a 2 min (avant 300 € -> ~6 750 €), independant des incubateurs.
function mutationLabUpgradeCost(index) {
  return Math.round(SLEEVE_UPGRADE_BASE_COST * (mutationLabLevel(index) ** 2.2) * 60);
}
function upgradeMutationLab(index) {
  ensureMutationLabs();
  if (index < 0 || index >= mutationLabCount()) return;
  const level = mutationLabLevel(index);
  if (level >= LAB_LEVEL_MAX) return;
  const cost = mutationLabUpgradeCost(index);
  if (state.coins < cost) return pulseNoMoney();
  state.coins = Math.round((state.coins - cost) * 100) / 100;
  queueCoinBurst(-cost);
  state.mutationLabLevels[index] = level + 1;
  renderPlayer();
  renderMutations();
  saveGame();
}
function mutationLabSpeedHtml(index) {
  const level = mutationLabLevel(index);
  const cost = mutationLabUpgradeCost(index);
  return `<div class="mut-lab-speed"><span>${icon("clock")} ${formatLabDuration(mutationDurationMs(index))} <small>niv. ${level}/${LAB_LEVEL_MAX}</small></span>${level >= LAB_LEVEL_MAX
    ? `<b class="mut-speed-max">Max</b>`
    : `<button type="button" class="ghost-button" data-mut-speed="${index}" ${state.coins < cost ? "disabled" : ""}>→ ${formatLabDuration(mutationDurationMs(index, level + 1))} • ${money(cost)}</button>`}</div>`;
}

function formatLabDuration(ms) {
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)} min${total % 60 ? ` ${String(total % 60).padStart(2, "0")} s` : ""}`;
}

function mutationById(id) {
  return MUTATIONS[MUTATION_INDEX.get(id)] || null;
}

function mutationMultiplier(id) {
  return mutationById(id)?.mult || 1;
}

// Liste en dur (fonction hoistee): utilisable meme avant l'initialisation des constantes de mutation.
function validMutation(id) {
  return ["gold", "diamond", "bloodrot", "candy", "lava", "galaxy", "yinyang", "radioactive", "cursed", "rainbow", "divine", "cyber", "phantom", "crystal", "eclipse", "hacker"].includes(id) ? id : undefined;
}

function unlockedMutationCount() {
  return Math.min(MUTATIONS.length, (state.prestige || 0) * MUTATIONS_PER_PRESTIGE);
}

// Prochaine mutation visee par une carte (ou null si deja au max debloque).
function nextMutationFor(item) {
  const current = item?.mutation ? MUTATION_INDEX.get(item.mutation) : -1;
  const next = current + 1;
  return next < unlockedMutationCount() ? MUTATIONS[next] : null;
}

function mutationBadge(item, { short = false } = {}) {
  const mutation = mutationById(item?.mutation);
  if (!mutation) return "";
  return `<span class="mut-badge mut-badge-${mutation.id}">${mutation.label}${short ? "" : ` ×${mutation.mult.toLocaleString("fr-FR")}`}</span>`;
}

const MUTATION_PARTICLES = { gold: 6, diamond: 6, bloodrot: 3, candy: 6, lava: 6, radioactive: 6, divine: 6 };

function mutationFx(item) {
  const mutation = mutationById(item?.mutation);
  if (!mutation) return "";
  const particles = MUTATION_PARTICLES[mutation.id] || 0;
  return `<i class="mut-fx mut-${mutation.id}" aria-hidden="true"><b></b><em></em>${"<s></s>".repeat(particles)}</i>`;
}

function mutationClass(item) {
  return item?.mutation && mutationById(item.mutation) ? ` has-mut mut-tier-${MUTATION_INDEX.get(item.mutation)} mutc-${item.mutation}` : "";
}

/* ----- Labos de mutation ----- */

function mutationLabCount() {
  if ((state.prestige || 0) < 1) return 0;
  return Math.max(1, Math.min(MUTATION_LAB_MAX, Number(state.mutationLabCount) || 1));
}

function ensureMutationLabs() {
  const count = mutationLabCount();
  if (!Array.isArray(state.mutationLabs)) state.mutationLabs = [];
  while (state.mutationLabs.length < count) state.mutationLabs.push({ itemUid: "" });
  state.mutationLabs.length = count;
  state.mutationLabs.forEach((lab) => {
    if (lab.itemUid && !findInventoryItem(lab.itemUid)) Object.assign(lab, { itemUid: "", target: "", endsAt: 0, result: null });
  });
}

function mutationLabCost() {
  // v151: 2e labo 5 000 €, 10e ~261 k€, 20e ~1 M€ (avant 1 000 € / 30 k€ / 96 k€).
  const next = mutationLabCount() + 1;
  return Math.round(5000 * (next - 1) ** 1.8 / 100) * 100;
}

function buyMutationLab() {
  if (mutationLabCount() >= MUTATION_LAB_MAX) return;
  const cost = mutationLabCost();
  if (state.coins < cost) return pulseNoMoney();
  state.coins = Math.round((state.coins - cost) * 100) / 100;
  queueCoinBurst(-cost);
  state.mutationLabCount = mutationLabCount() + 1;
  ensureMutationLabs();
  renderPlayer();
  renderMutations();
  saveGame();
}

function mutationLabUids() {
  return new Set((state.mutationLabs || []).map((lab) => lab.itemUid).filter(Boolean));
}

// Prix fixe par mutation visee (pas selon la carte): bas au debut (jouable juste apres un Prestige),
// puis de plus en plus cher pour que les mutations rares coutent vraiment quelque chose.
const MUTATION_PRICES = {
  gold: 10, diamond: 20, bloodrot: 40, candy: 100, lava: 500, galaxy: 800, yinyang: 1000, radioactive: 1300,
  cursed: 1600, rainbow: 2500, divine: 3000, cyber: 4000, phantom: 5000, crystal: 6500, eclipse: 8000, hacker: 10000
};
// v114: le prix suit aussi la valeur de la carte (cote x PSA, sans mutation): max(prix fixe, % de la valeur).
const MUTATION_VALUE_RATES = {
  gold: 0.04, diamond: 0.04, bloodrot: 0.06, candy: 0.12, lava: 0.1, galaxy: 0.05, yinyang: 0.05, radioactive: 0.05,
  cursed: 0.05, rainbow: 0.05, divine: 0.05, cyber: 0.05, phantom: 0.05, crystal: 0.05, eclipse: 0.05, hacker: 0.05
};
function mutationBaseValue(item) {
  if (!item?.card) return 0;
  return cardValue(item.card) * psaById(item.psa).multiplier;
}
function mutationCost(mutation, item = null) {
  if (!mutation) return 0;
  const fixed = MUTATION_PRICES[mutation.id] || 0;
  const scaled = mutationBaseValue(item) * (MUTATION_VALUE_RATES[mutation.id] || 0);
  return Math.round(Math.max(fixed, scaled) * 100) / 100;
}
function mutationPriceLabel(mutation) {
  return `coûte ${Math.round((MUTATION_VALUE_RATES[mutation.id] || 0) * 100)} % de la carte`;
}

function startMutation(labIndex, uid) {
  ensureMutationLabs();
  const lab = state.mutationLabs[labIndex];
  const item = findInventoryItem(uid);
  if (!lab || lab.itemUid || !item) return;
  if (isItemLocked(uid) || state.tradeSelected.includes(uid)) return;
  const target = nextMutationFor(item);
  if (!target) return showToast("<strong>Mutation max</strong><span>Cette carte a déjà la meilleure mutation débloquée. Prestige pour en débloquer d'autres.</span>");
  const cost = mutationCost(target, item);
  if (state.coins < cost) {
    pulseNoMoney();
    return showToast(`<strong>Pas assez d'argent</strong><span>Tenter ${target.label} coûte ${money(cost)}.</span>`);
  }
  state.coins = Math.round((state.coins - cost) * 100) / 100;
  queueCoinBurst(-cost);
  renderPlayer();
  Object.assign(lab, { itemUid: uid, target: target.id, from: item.mutation || "", startedAt: Date.now(), endsAt: Date.now() + mutationDurationMs(labIndex), result: null });
  state.mutationPicker = null;
  touchBinder();
  saveGame();
  renderMutations();
}

// Resultat tire une seule fois a la fin du minuteur: reussite -> mutation suivante, echec -> un cran en dessous.
function resolveMutationLabs() {
  let changed = false;
  (state.mutationLabs || []).forEach((lab) => {
    if (!lab.itemUid || lab.result || Date.now() < lab.endsAt) return;
    const item = findInventoryItem(lab.itemUid);
    const target = mutationById(lab.target);
    if (!item || !target) {
      Object.assign(lab, { itemUid: "", target: "", endsAt: 0, result: null });
      changed = true;
      return;
    }
    const success = Math.random() < target.chance;
    const fromIndex = item.mutation ? MUTATION_INDEX.get(item.mutation) : -1;
    const before = item.mutation || "";
    if (success) item.mutation = target.id;
    else item.mutation = fromIndex - 1 >= 0 ? MUTATIONS[fromIndex - 1].id : undefined;
    lab.result = { success, from: before, to: item.mutation || "" };
    changed = true;
    const name = escapeAttr(item.card.name);
    showToast(success
      ? `<strong>Mutation réussie !</strong><span>${name} devient <b>${target.label}</b> (×${target.mult.toLocaleString("fr-FR")})</span>`
      : `<strong>Mutation ratée</strong><span>${name} redescend en ${item.mutation ? mutationById(item.mutation).label : "normal"}.</span>`, { kind: success ? "income" : undefined });
  });
  if (changed) {
    touchBinder();
    saveGame();
    if (activeView() === "mutation") renderMutations();
  }
}

function collectMutationLab(index) {
  const lab = state.mutationLabs?.[index];
  if (!lab || !lab.result) return;
  Object.assign(lab, { itemUid: "", target: "", endsAt: 0, result: null });
  touchBinder();
  saveGame();
  renderMutations();
}

function retryMutationLab(index) {
  const lab = state.mutationLabs?.[index];
  if (!lab || !lab.result) return;
  const uid = lab.itemUid;
  const retryItem = findInventoryItem(uid);
  const next = nextMutationFor(retryItem);
  if (next && state.coins < mutationCost(next, retryItem)) {
    pulseNoMoney();
    return showToast(`<strong>Pas assez d'argent</strong><span>Tenter ${next.label} coûte ${money(mutationCost(next, retryItem))}.</span>`);
  }
  Object.assign(lab, { itemUid: "", target: "", endsAt: 0, result: null });
  startMutation(index, uid);
}

// Labos termines dont la carte peut encore monter: relancables d'un coup, prix total affiche sur le bouton.
function mutationRetryAllPlan() {
  const labs = [];
  let total = 0;
  (state.mutationLabs || []).forEach((lab, index) => {
    if (!lab?.result || !lab.itemUid) return;
    const item = findInventoryItem(lab.itemUid);
    const next = item ? nextMutationFor(item) : null;
    if (!next) return;
    labs.push({ index, uid: lab.itemUid });
    total += mutationCost(next, item);
  });
  return { labs, count: labs.length, total: Math.round(total * 100) / 100 };
}

function retryAllMutationLabs() {
  const plan = mutationRetryAllPlan();
  if (!plan.count) return;
  if (state.coins < plan.total) {
    pulseNoMoney();
    return showToast(`<strong>Pas assez d'argent</strong><span>Tout relancer coûte ${money(plan.total)}.</span>`);
  }
  plan.labs.forEach(({ index, uid }) => {
    Object.assign(state.mutationLabs[index], { itemUid: "", target: "", endsAt: 0, result: null });
    startMutation(index, uid);
  });
}

function mutationCandidates(query) {
  const q = normalize(query || "");
  const locked = lockedItemUids();
  return [...state.binder.values()]
    .flatMap((entry) => sortedInventoryItems(entry))
    .filter((item) => !locked.has(item.uid) && !state.tradeSelected.includes(item.uid) && nextMutationFor(item))
    .filter((item) => !q || normalize(item.card.name).includes(q))
    .sort((a, b) => itemFinalValue(b) - itemFinalValue(a))
    .slice(0, 200);
}

function formatLabTime(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function mutationCardHtml(item, extra = "") {
  return `
    <div class="mut-card-art detail-card-frame ${psaVisualClass(item)}${mutationClass(item)}">
      ${thumbImageTag(item.card)}
      ${mutationFx(item)}
    </div>
    <strong>${escapeAttr(item.card.name)}</strong>
    <small>${psaById(item.psa).label} ${mutationBadge(item)} • ${money(itemFinalValue(item))}</small>
    ${extra}`;
}

function renderMutations() {
  const body = document.getElementById("mutationBody");
  if (!body || !state.data) return;
  ensureMutationLabs();
  if ((state.prestige || 0) < 1) {
    body.innerHTML = `<div class="top-empty"><strong>Mutations verrouillées</strong><span>Fais ton premier Prestige (niveau ${maxLevelCap()}) pour débloquer les mutations.</span></div>`;
    return;
  }
  const unlocked = unlockedMutationCount();
  const ladder = MUTATIONS.map((mutation, index) => `
    <li class="${index < unlocked ? "is-open" : "is-locked"}">
      <span class="mut-chip mutc-${mutation.id}">${mutation.label}</span>
      <b>×${mutation.mult.toLocaleString("fr-FR")}</b>
      ${index < unlocked
        ? `<i class="mut-odds" style="--odds:${Math.round(mutation.chance * 100)}%"></i><small><span>${Math.round(mutation.chance * 100)} % de réussite</span><span>${Math.round((MUTATION_VALUE_RATES[mutation.id] || 0) * 100)} % de la carte</span></small>`
        : `<small class="mut-lock">Prestige ${Math.floor(index / MUTATIONS_PER_PRESTIGE) + 1}</small>`}
    </li>`).join("");
  const labs = state.mutationLabs.map((lab, index) => {
    const item = lab.itemUid ? findInventoryItem(lab.itemUid) : null;
    if (!item) {
      return `<article class="mut-lab is-empty"><span class="mut-lab-num">Labo ${index + 1}</span><button type="button" class="flip-cta" data-mut-open="${index}">Mettre une carte</button><small class="mut-price-hint">Payant : un % de la valeur de la carte (prix minimum de ${money(mutationCost({ id: "gold" }))} à ${money(mutationCost({ id: "hacker" }))})</small>${mutationLabSpeedHtml(index)}</article>`;
    }
    const target = mutationById(lab.target);
    if (lab.result) {
      const next = nextMutationFor(item);
      return `
        <article class="mut-lab ${lab.result.success ? "is-success" : "is-fail"}">
          <span class="mut-lab-num">Labo ${index + 1}</span>
          <p class="mut-verdict">${lab.result.success ? `Réussi → ${target?.label}` : `Raté → ${lab.result.to ? mutationById(lab.result.to).label : "Normal"}`}</p>
          ${mutationCardHtml(item)}
          <div class="mut-lab-actions">
            <button type="button" class="ghost-button" data-mut-collect="${index}">Récupérer</button>
            ${next ? `<button type="button" class="flip-cta" data-mut-retry="${index}">Tenter ${next.label} (${Math.round(next.chance * 100)} %) • ${money(mutationCost(next, item))}</button>` : ""}
          </div>
          ${mutationLabSpeedHtml(index)}
        </article>`;
    }
    const left = lab.endsAt - Date.now();
    const progress = Math.min(100, Math.max(0, (1 - left / Math.max(1, (lab.endsAt - (lab.startedAt || lab.endsAt - mutationDurationMs(index))))) * 100));
    return `
      <article class="mut-lab is-running">
        <span class="mut-lab-num">Labo ${index + 1}</span>
        <p class="mut-verdict">${lab.from ? mutationById(lab.from).label : "Normal"} → <b>${target?.label}</b> • ${Math.round((target?.chance || 0) * 100)} %</p>
        ${mutationCardHtml(item)}
        <div class="mut-progress"><i style="width:${progress.toFixed(1)}%"></i></div>
        <span class="mut-timer" data-mut-timer="${index}">${formatLabTime(left)}</span>
        ${mutationLabSpeedHtml(index)}
      </article>`;
  }).join("");
  const canBuy = mutationLabCount() < MUTATION_LAB_MAX;
  // v156: la liste des mutations en haut, et 4 regles courtes a la place du long paragraphe.
  const fastest = Math.round(mutationDurationMs(0, LAB_LEVEL_MAX) / 60000);
  const slowest = Math.round(mutationDurationMs(0, 1) / 60000);
  const retryAll = mutationRetryAllPlan();
  const stats = { run: 0, win: 0, lose: 0, free: 0 };
  state.mutationLabs.forEach((lab) => {
    if (!lab.itemUid || !findInventoryItem(lab.itemUid)) stats.free += 1;
    else if (!lab.result) stats.run += 1;
    else stats[lab.result.success ? "win" : "lose"] += 1;
  });
  body.innerHTML = `
    <section class="mut-top">
      <div class="mut-status">
        <span class="is-run"><b>${stats.run}</b>En cours</span>
        <span class="is-win"><b>${stats.win}</b>Réussies</span>
        <span class="is-lose"><b>${stats.lose}</b>Ratées</span>
        <span class="is-free"><b>${stats.free}</b>Libres</span>
      </div>
      <div class="mut-top-actions">
        ${retryAll.count ? `<button type="button" class="flip-cta mut-retry-all${state.coins < retryAll.total ? " is-poor" : ""}" data-mut-retry-all>Tout relancer (${retryAll.count}) • ${money(retryAll.total)}</button>` : ""}
        ${canBuy ? `<button type="button" class="ghost-button mut-buy" data-mut-buy>Nouveau labo (${mutationLabCount()}/${MUTATION_LAB_MAX}) • ${money(mutationLabCost())}</button>` : `<span class="mut-maxed">${MUTATION_LAB_MAX}/${MUTATION_LAB_MAX} labos</span>`}
      </div>
    </section>
    <section class="mut-ladder-wrap">
      <header class="mut-ladder-head"><span class="flip-kicker">Mutations</span><b>${unlocked}/${MUTATIONS.length} débloquées</b></header>
      <ul class="mut-ladder">${ladder}</ul>
    </section>
    <div class="mut-labs">${labs}</div>
    <details class="mut-help">
      <summary>Comment ça marche</summary>
      <ul class="mut-rules">
        <li class="is-go"><b>Essai</b><p>La carte tente la mutation suivante, en ${slowest} à ${fastest} min selon le labo.</p></li>
        <li class="is-win"><b>Réussite</b><p>Elle monte d'un cran.</p></li>
        <li class="is-lose"><b>Échec</b><p>Elle redescend d'un cran.</p></li>
        <li class="is-cost"><b>Prix</b><p>Chaque essai coûte un % de la valeur de la carte.</p></li>
      </ul>
    </details>
    ${state.mutationPicker !== null && state.mutationPicker !== undefined ? renderMutationPicker() : ""}`;
}

function renderMutationPicker() {
  const items = mutationCandidates(state.mutationQuery);
  return `
    <div class="flip-picker" data-mut-picker>
      <div class="flip-picker-card">
        <header><div><strong>Choisir une carte à muter</strong><small>Labo ${state.mutationPicker + 1}</small></div><button type="button" class="ghost-button" data-mut-close>Fermer</button></header>
        <p class="flip-rule">Choisis une carte : elle tente la rareté suivante. <b>Le prix est sur la carte</b> et il est payé tout de suite.</p>
        <div class="mut-price-list">${MUTATIONS.slice(0, unlockedMutationCount()).map((m) => `<span class="mut-chip mutc-${m.id}">${m.label}</span>`).join('<span class="mut-chip-arrow">→</span>')}</div>
        <input type="search" class="flip-search" data-mut-search placeholder="Chercher une carte..." value="${escapeAttr(state.mutationQuery || "")}" autocomplete="off" />
        <div class="flip-pick-grid">${items.map((item) => {
          const next = nextMutationFor(item);
          const cost = mutationCost(next, item);
          return `<button type="button" class="flip-pick ${state.coins < cost ? "is-poor" : ""}" data-mut-pick="${item.uid}">
            <span class="mut-pick-art${item.mutation ? ` has-tag mutc-${item.mutation}` : ""}">${thumbImageTag(item.card)}${item.mutation ? mutationBadge(item, { short: true }) : ""}</span>
            <i class="mut-price-pill">${money(cost)}</i>
            <span>${escapeAttr(item.card.name)}</span>
            <small>${psaById(item.psa).label} ${mutationBadge(item, { short: true })} → ${next.label} (${Math.round(next.chance * 100)} %)</small>
          </button>`;
        }).join("") || `<p class="flip-empty">Aucune carte disponible.</p>`}</div>
        <footer></footer>
      </div>
    </div>`;
}

function tickMutations() {
  applyEventSpeedup("mutation", state.mutationLabs);
  resolveMutationLabs();
  if (activeView() !== "mutation") return;
  (state.mutationLabs || []).forEach((lab, index) => {
    const node = document.querySelector(`[data-mut-timer="${index}"]`);
    if (!node || !lab.endsAt) return;
    node.textContent = formatLabTime(lab.endsAt - Date.now());
    const bar = node.parentElement?.querySelector(".mut-progress i");
    if (bar) bar.style.width = `${Math.min(100, Math.max(0, (1 - (lab.endsAt - Date.now()) / Math.max(1, lab.endsAt - (lab.startedAt || lab.endsAt - mutationDurationMs(index)))) * 100)).toFixed(1)}%`;
  });
}

/* ----- Événements aléatoires (toutes les 15 min, les mêmes pour tout le monde) -----
   Une fenêtre de 15 min commence à chaque multiple de 15 min (heure serveur du loto). L'événement démarre au début
   de la fenêtre. Le type est tiré par cycles de 5 (chaque événement passe une fois par cycle, jamais deux fois de suite). */
const EVENT_PERIOD_MS = 15 * 60 * 1000; // v155: un evenement toutes les 15 min
const GAME_EVENTS = [
  { id: "xp", icon: "⭐", label: "Double XP", short: "XP x2", ms: 2 * 60 * 1000, color: "#ffd84d", desc: "Toute l'XP gagnée (boosters, casino, combats) est doublée." },
  { id: "income", icon: "💰", label: "Double revenus", short: "Revenus x2", ms: 2 * 60 * 1000, color: "#46dc8c", desc: "Les incubateurs produisent deux fois plus vite." },
  { id: "upgrade", icon: "🎯", label: "Upgrade boosté", short: "Upgrade +5 pts", ms: 2 * 60 * 1000, color: "#4dc3ff", desc: "Les chances de réussite des upgrades sont augmentées de 5 points (ex. 50 % → 55 %)." },
  { id: "mutation", icon: "🧬", label: "Mutations x2", short: "Mutations x2", ms: 5 * 60 * 1000, color: "#d77bff", desc: "Les mutations en cours avancent deux fois plus vite." },
  { id: "expedition", icon: "🧭", label: "Expéditions x2", short: "Expéditions x2", ms: 5 * 60 * 1000, color: "#ff9f4d", desc: "Les expéditions en cours avancent deux fois plus vite." }
];
const gameEventUi = { lastAnnounced: null, primed: false };
const eventPermCache = new Map();

function eventOffset() {
  try { return Number(loto.offset) || 0; } catch { return 0; }
}
function eventNow() {
  return Date.now() + eventOffset();
}
function eventCyclePerm(cycle) {
  if (eventPermCache.has(cycle)) return eventPermCache.get(cycle);
  const rng = lotoRng(Math.imul(cycle ^ 0x5bd1e995, 2654435761) ^ 0x27d4eb2f);
  const perm = GAME_EVENTS.map((_, i) => i);
  for (let i = perm.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [perm[i], perm[j]] = [perm[j], perm[i]];
  }
  if (eventPermCache.size > 64) eventPermCache.clear();
  eventPermCache.set(cycle, perm);
  return perm;
}
function eventTypeAt(slot) {
  const n = GAME_EVENTS.length;
  const cycle = Math.floor(slot / n);
  const perm = eventCyclePerm(cycle).slice();
  // Pas deux fois le même événement d'affilée entre deux cycles.
  const prevLast = eventCyclePerm(cycle - 1)[n - 1];
  if (perm[0] === prevLast) [perm[0], perm[1]] = [perm[1], perm[0]];
  return GAME_EVENTS[perm[slot - cycle * n]];
}
// Fenêtre n°slot, en heure serveur.
function gameEventAt(slot) {
  const type = eventTypeAt(slot);
  const start = slot * EVENT_PERIOD_MS;
  return { slot, type, start, end: start + type.ms };
}
function currentGameEvent(now = eventNow()) {
  const ev = gameEventAt(Math.floor(now / EVENT_PERIOD_MS));
  return now < ev.end ? ev : null;
}
function nextGameEvent(now = eventNow()) {
  return gameEventAt(Math.floor(now / EVENT_PERIOD_MS) + 1);
}
function eventActive(id, now = eventNow()) {
  return currentGameEvent(now)?.type.id === id;
}
// Temps (ms) pendant lequel l'événement `id` était actif entre deux instants LOCAUX (Date.now()).
function eventOverlapMs(id, fromLocal, toLocal) {
  if (!(toLocal > fromLocal)) return 0;
  const off = eventOffset();
  const from = fromLocal + off;
  const to = toLocal + off;
  let total = 0;
  for (let slot = Math.floor(from / EVENT_PERIOD_MS); slot * EVENT_PERIOD_MS < to; slot += 1) {
    const ev = gameEventAt(slot);
    if (ev.type.id !== id) continue;
    total += Math.max(0, Math.min(to, ev.end) - Math.max(from, ev.start));
  }
  return total;
}
function eventXpMultiplier() {
  return eventActive("xp") ? 2 : 1;
}
function eventUpgradeBonus() {
  return eventActive("upgrade") ? 0.05 : 0;
}
// Mutations / expéditions: pendant l'événement, chaque seconde compte double -> on avance la fin d'autant.
function applyEventSpeedup(id, runs) {
  const now = Date.now();
  let changed = false;
  (runs || []).forEach((run) => {
    if (!run || !run.endsAt || !(run.startedAt > 0)) return;
    const from = Math.max(Number(run.boostedTo) || run.startedAt, run.startedAt);
    const to = Math.min(now, run.endsAt);
    if (to > from) {
      const gain = eventOverlapMs(id, from, to);
      if (gain > 0) {
        run.endsAt = Math.max(run.startedAt + 1, run.endsAt - gain);
        changed = true;
      }
    }
    run.boostedTo = now;
  });
  return changed;
}

function formatEventClock(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}
function formatEventHour(serverMs) {
  return new Date(serverMs - eventOffset()).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
}

function announceGameEvent(ev) {
  const t = ev.type;
  document.querySelector(".event-marquee")?.remove();
  const bar = document.createElement("div");
  bar.className = "event-marquee";
  bar.style.setProperty("--ev-color", t.color);
  // Téléphone: une simple pastille d'une ligne (pas de toast + bandeau qui mangent l'écran).
  if (window.matchMedia("(max-width: 760px)").matches) {
    bar.classList.add("is-compact");
    bar.innerHTML = `<span class="ev-chip-icon">${t.icon}</span><span class="ev-chip-text"><b>${t.label}</b> · ${Math.round(t.ms / 60000)} min</span><span class="ev-chip-go">Voir ›</span>`;
    bar.addEventListener("click", () => { bar.remove(); switchView("events"); });
    document.body.appendChild(bar);
    window.setTimeout(() => bar.classList.add("leaving"), 7000);
    window.setTimeout(() => bar.remove(), 7500);
    return;
  }
  showToast(`<strong>${t.icon} ${t.label} !</strong><span>${t.desc} Pendant ${Math.round(t.ms / 60000)} min.</span>`, { kind: "income", duration: 6000 });
  const text = `${t.icon} ÉVÉNEMENT : ${t.label.toUpperCase()} pendant ${Math.round(t.ms / 60000)} min ! ${t.desc}`;
  bar.innerHTML = `<div class="event-marquee-track"><span>${text}</span>${`<span aria-hidden="true">${text}</span>`.repeat(3)}</div>`;
  bar.addEventListener("click", () => { bar.remove(); switchView("events"); });
  document.body.appendChild(bar);
  window.setTimeout(() => bar.classList.add("leaving"), 15500);
  window.setTimeout(() => bar.remove(), 16000);
}

function updateEventTab(now = eventNow()) {
  const tab = document.querySelector('.tab-button[data-view="events"]');
  if (!tab) return;
  const ev = currentGameEvent(now);
  tab.classList.toggle("is-event-live", !!ev);
  if (ev) tab.style.setProperty("--ev-color", ev.type.color);
  const text = ev ? `${ev.type.icon} ${ev.type.short} • ${formatEventClock(ev.end - now)}` : `Événements • ${formatEventClock(nextGameEvent(now).start - now)}`;
  if (tab.textContent !== text) tab.textContent = text;
}

function renderEvents() {
  const body = document.getElementById("eventsBody");
  if (!body) return;
  const now = eventNow();
  const ev = currentGameEvent(now);
  const next = nextGameEvent(now);
  const slot = Math.floor(now / EVENT_PERIOD_MS);
  const upcoming = Array.from({ length: 6 }, (_, i) => gameEventAt(slot + 1 + i));
  const live = ev
    ? `<section class="ev-live is-on" style="--ev-color:${ev.type.color}">
        <span class="ev-kicker">En cours</span>
        <div class="ev-live-main"><span class="ev-icon">${ev.type.icon}</span><div><h2>${ev.type.label}</h2><p>${ev.type.desc}</p></div></div>
        <div class="ev-clock" data-ev-clock>${formatEventClock(ev.end - now)}</div>
        <div class="ev-progress"><i data-ev-bar style="width:${((ev.end - now) / ev.type.ms * 100).toFixed(1)}%"></i></div>
      </section>`
    : `<section class="ev-live" style="--ev-color:#9fb4ff">
        <span class="ev-kicker">Prochain événement</span>
        <div class="ev-live-main"><span class="ev-icon">❓</span><div><h2>Événement mystère</h2><p>Commence à ${formatEventHour(next.start)}. Surprise : tu sauras lequel au lancement !</p></div></div>
        <div class="ev-clock" data-ev-clock>${formatEventClock(next.start - now)}</div>
        <div class="ev-progress"><i data-ev-bar style="width:${((1 - (next.start - now) / EVENT_PERIOD_MS) * 100).toFixed(1)}%"></i></div>
      </section>`;
  body.innerHTML = `
    <section class="dg-hero">
      <span class="px-kicker">Événements</span>
      <h2>Événements aléatoires</h2>
      <p>Un bonus surprise toutes les 15 min, pour tout le monde en même temps. Ça dure 2 à 5 min, et les bonus mutation/expédition tournent même hors ligne.</p>
    </section>
    ${live}
    <section class="ev-block">
      <h3>À venir</h3>
      <div class="ev-upcoming">${upcoming.map((e, i) => `<article style="--ev-color:#9fb4ff"><span class="ev-icon">❓</span><div><strong>Événement mystère</strong><small>${formatEventHour(e.start)}</small>${i === 0 ? `<b>dans <span data-ev-next>${formatEventClock(e.start - now)}</span></b>` : ""}</div></article>`).join("")}</div>
    </section>
    <section class="ev-block">
      <h3>Les 5 événements</h3>
      <div class="ev-list">${GAME_EVENTS.map((t) => `<article style="--ev-color:${t.color}"><span class="ev-icon">${t.icon}</span><div><strong>${t.label} <em>${Math.round(t.ms / 60000)} min</em></strong><p>${t.desc}</p></div></article>`).join("")}</div>
    </section>`;
  gameEventUi.renderedFor = ev ? `on${ev.slot}` : `off${slot}`;
}

function tickGameEvents() {
  const now = eventNow();
  const ev = currentGameEvent(now);
  if (ev && gameEventUi.lastAnnounced !== ev.slot) {
    // Pas d'annonce au chargement si l'événement est déjà presque fini; sinon on l'annonce.
    if (!gameEventUi.primed ? ev.end - now > 20000 : true) announceGameEvent(ev);
    gameEventUi.lastAnnounced = ev.slot;
    if (activeView() === "upgrade") renderUpgrade();
  }
  if (!ev && gameEventUi.wasLive && activeView() === "upgrade") renderUpgrade();
  gameEventUi.wasLive = !!ev;
  gameEventUi.primed = true;
  updateEventTab(now);
  if (activeView() !== "events") return;
  const key = ev ? `on${ev.slot}` : `off${Math.floor(now / EVENT_PERIOD_MS)}`;
  if (gameEventUi.renderedFor !== key) return renderEvents();
  const clock = document.querySelector("[data-ev-clock]");
  const bar = document.querySelector("[data-ev-bar]");
  const nextNode = document.querySelector("[data-ev-next]");
  const next = nextGameEvent(now);
  if (clock) clock.textContent = formatEventClock(ev ? ev.end - now : next.start - now);
  if (bar) bar.style.width = `${(ev ? (ev.end - now) / ev.type.ms * 100 : (1 - (next.start - now) / EVENT_PERIOD_MS) * 100).toFixed(1)}%`;
  if (nextNode) nextNode.textContent = formatEventClock(next.start - now);
}

function setupGameEvents() {
  updateEventTab();
  window.setInterval(tickGameEvents, 1000);
}

/* ----- Expéditions (ouvertes a tous) -----
   On paie N boosters d'une serie debloquee et on envoie une equipe de cartes les chercher.
   Duree fixe (72 s par booster). L'equipe ramene des boosters bonus: +5 % de base, +5 % par point d'equipe (max +30 %). */
const DUNGEON_SLOTS = 3; // emplacements gratuits
const DUNGEON_SLOTS_MAX = 10;
const DUNGEON_TEAM_MAX = 5;
const DUNGEON_BOOSTER_CHOICES = [1, 5, 10, 20, 50];
const DUNGEON_PER_BOOSTER_MS = 72 * 1000; // 50 boosters = 1 h
const DUNGEON_CARD_FULL = 30; // une carte "pleine" vaut 30 boosters de la serie
const DUNGEON_SLOT_BASE_COST = 25000; // 4e emplacement, puis x2 a chaque fois
const dungeonUi = { slot: null, setId: "", boosters: 10, team: [], query: "", setQuery: "", picker: false, auto: true };

function dungeonUnlocked() {
  return true;
}
function dungeonSlotCount() {
  return clamp(Math.round(Number(state.dungeonSlots) || DUNGEON_SLOTS), DUNGEON_SLOTS, DUNGEON_SLOTS_MAX);
}
function dungeonSlotCost() {
  return DUNGEON_SLOT_BASE_COST * 2 ** (dungeonSlotCount() - DUNGEON_SLOTS);
}
function ensureDungeons() {
  if (!Array.isArray(state.dungeons)) state.dungeons = [];
  const count = dungeonSlotCount();
  while (state.dungeons.length < count) state.dungeons.push(null);
  state.dungeons.length = count;
  return state.dungeons;
}
function buyDungeonSlot() {
  if (dungeonSlotCount() >= DUNGEON_SLOTS_MAX) return;
  const cost = dungeonSlotCost();
  if (state.coins < cost) {
    pulseNoMoney();
    return showToast(`<strong>Pas assez d'argent</strong><span>Une expédition en plus coûte ${money(cost)}.</span>`);
  }
  state.coins = Math.round((state.coins - cost) * 100) / 100;
  queueCoinBurst(-cost);
  state.dungeonSlots = dungeonSlotCount() + 1;
  ensureDungeons();
  renderPlayer();
  saveGame();
  renderDungeons();
  showToast(`<strong>Nouvelle expédition</strong><span>Tu as maintenant ${dungeonSlotCount()} emplacements.</span>`);
}
function dungeonTeamPower(items) {
  return items.reduce((sum, item) => sum + (item ? itemFinalValue(item) : 0), 0);
}
function dungeonDifficulty(set) {
  return Math.max(0.5, boosterCost(set) || 1) * DUNGEON_CARD_FULL;
}
// Chaque carte apporte au plus 1 point (sur 5): une carte surpuissante ne fait pas tout le travail,
// il faut 5 bonnes cartes pour atteindre la vitesse max.
function dungeonCardScore(item, set) {
  return Math.min(1, Math.sqrt(itemFinalValue(item) / dungeonDifficulty(set)));
}
function dungeonTeamScore(items, set) {
  return items.slice(0, DUNGEON_TEAM_MAX).reduce((sum, item) => sum + (item ? dungeonCardScore(item, set) : 0), 0);
}
// Bonus: +5 % de base, +5 % par point d'equipe (5 points = +30 %).
function dungeonBonusRate(items, set) {
  return items.length ? 0.05 + 0.05 * dungeonTeamScore(items, set) : 0;
}
function dungeonBonus(items, set, boosters) {
  return Math.round(Math.max(1, boosters) * dungeonBonusRate(items, set));
}
function dungeonDurationMs(boosters) {
  return Math.round(DUNGEON_PER_BOOSTER_MS * Math.max(1, boosters));
}
function dungeonCost(set, boosters) {
  return Math.round((boosterCost(set) || 0) * Math.max(1, boosters) * 100) / 100;
}
function formatDungeonTime(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  if (h) return `${h} h ${String(m).padStart(2, "0")}`;
  if (m) return `${m} min ${String(sec).padStart(2, "0")}`;
  return `${sec} s`;
}
function dungeonTeamUids() {
  return ensureDungeons().flatMap((run) => run?.team || []);
}
function dungeonSets() {
  return pricedCollections().filter((set) => isSetUnlocked(set)).sort((a, b) => boosterCost(a) - boosterCost(b));
}
function dungeonCandidates() {
  const q = normalize(dungeonUi.query || "");
  const locked = lockedItemUids();
  return [...state.binder.values()]
    .flatMap((entry) => sortedInventoryItems(entry))
    .filter((item) => !locked.has(item.uid) && !state.tradeSelected.includes(item.uid))
    .filter((item) => !q || normalize(item.card.name).includes(q))
    .sort((a, b) => (dungeonUi.team.includes(b.uid) - dungeonUi.team.includes(a.uid)) || itemFinalValue(b) - itemFinalValue(a))
    .slice(0, 60);
}

// Remplissage intelligent: des cartes de force 1 (le max), les moins cheres d'abord, pour ne pas
// bloquer les grosses cartes. S'il en manque, on complete avec les plus fortes restantes.
function dungeonSmartTeam(set) {
  if (!set) return [];
  const locked = lockedItemUids();
  const free = [...state.binder.values()]
    .flatMap((entry) => sortedInventoryItems(entry))
    .filter((item) => !locked.has(item.uid) && !state.tradeSelected.includes(item.uid));
  const full = free.filter((item) => dungeonCardScore(item, set) >= 1).sort((a, b) => itemFinalValue(a) - itemFinalValue(b));
  const team = full.slice(0, DUNGEON_TEAM_MAX);
  if (team.length < DUNGEON_TEAM_MAX) {
    const rest = free.filter((item) => dungeonCardScore(item, set) < 1).sort((a, b) => itemFinalValue(b) - itemFinalValue(a));
    team.push(...rest.slice(0, DUNGEON_TEAM_MAX - team.length));
  }
  return team.map((item) => item.uid);
}

function openDungeonSetup(slot) {
  const sets = dungeonSets();
  if (!sets.find((set) => set.id === dungeonUi.setId)) dungeonUi.setId = (state.selectedSet && isSetUnlocked(state.selectedSet) ? state.selectedSet.id : sets[0]?.id) || "";
  dungeonUi.slot = slot;
  dungeonUi.picker = false;
  dungeonUi.auto = true;
  dungeonUi.team = dungeonSmartTeam(collectionById(dungeonUi.setId));
  renderDungeons();
  document.querySelector(".dg-setup")?.scrollIntoView({ block: "start", behavior: "smooth" });
}

function startDungeon() {
  const slot = dungeonUi.slot;
  const runs = ensureDungeons();
  if (slot === null || runs[slot]) return;
  const set = collectionById(dungeonUi.setId);
  if (!set || !isSetUnlocked(set)) return showToast("<strong>Expédition</strong><span>Choisis une série débloquée.</span>");
  const locked = lockedItemUids();
  const team = dungeonUi.team.map(findInventoryItem).filter((item) => item && !locked.has(item.uid)).slice(0, DUNGEON_TEAM_MAX);
  if (!team.length) return showToast("<strong>Expédition</strong><span>Mets au moins une carte dans l'équipe.</span>");
  const boosters = clamp(Math.round(Number(dungeonUi.boosters) || 1), 1, 50);
  const cost = dungeonCost(set, boosters);
  if (state.coins < cost) {
    pulseNoMoney();
    return showToast(`<strong>Pas assez d'argent</strong><span>${boosters} booster${boosters > 1 ? "s" : ""} coûtent ${money(cost)}.</span>`);
  }
  state.coins = Math.round((state.coins - cost) * 100) / 100;
  if (cost > 0) queueCoinBurst(-cost);
  renderPlayer();
  const ms = dungeonDurationMs(boosters);
  const bonus = dungeonBonus(team, set, boosters);
  runs[slot] = { setId: set.id, boosters, bonus, paid: cost, team: team.map((item) => item.uid), power: Math.round(dungeonTeamPower(team) * 100) / 100, startedAt: Date.now(), endsAt: Date.now() + ms };
  state.tradeSelected = state.tradeSelected.filter((uid) => !runs[slot].team.includes(uid));
  dungeonUi.slot = null;
  dungeonUi.team = [];
  touchBinder();
  saveGame();
  renderDungeons();
  showToast(`<strong>Expédition lancée</strong><span>${escapeAttr(set.name)} • ${boosters} booster${boosters > 1 ? "s" : ""}${bonus ? ` + ${bonus} bonus` : ""} • retour dans ${formatDungeonTime(ms)}.</span>`);
}

function collectDungeon(slot) {
  collectDungeons([slot]);
}
function collectAllDungeons() {
  collectDungeons(ensureDungeons().map((run, index) => (run && Date.now() >= run.endsAt ? index : -1)).filter((index) => index >= 0));
}
// Recupere une ou plusieurs expeditions finies: tous les boosters sont ouverts d'un coup, avec un seul resume.
function collectDungeons(slots) {
  const runs = ensureDungeons();
  const ready = slots.filter((slot) => runs[slot] && Date.now() >= runs[slot].endsAt);
  if (!ready.length) return;
  if (state.revealPack.length || state.summaryMode || state.packOpeningBusy) {
    return showToast("<strong>Expédition</strong><span>Finis d'abord l'ouverture en cours.</span>");
  }
  const items = [];
  const sets = [];
  let packs = 0;
  let bonus = 0;
  let paid = 0;
  ready.forEach((slot) => {
    const run = runs[slot];
    runs[slot] = null; // l'equipe revient (les cartes ne sont plus bloquees)
    const set = collectionById(run.setId);
    if (!set) return;
    const extra = Math.max(0, Math.round(Number(run.bonus) || 0));
    const count = Math.max(1, Math.round(Number(run.boosters) || 1)) + extra;
    for (let i = 0; i < count; i += 1) {
      const pack = generatePack(set.id);
      settlePack(pack, pack);
      items.push(...pack);
      state.opened += 1;
    }
    if (!sets.includes(set)) sets.push(set);
    packs += count;
    bonus += extra;
    paid += Number(run.paid) || 0;
  });
  touchBinder();
  renderPlayer();
  flushSave();
  if (items.length) renderDungeonRecap(items, sets, packs, paid, bonus);
  renderDungeons();
}

function renderDungeonRecap(items, sets, packs, paid = 0, bonus = 0) {
  const set = sets[0];
  const setLabel = sets.length > 1 ? `${sets.length} séries` : escapeAttr(set.displayName || set.name);
  const sorted = [...items].sort((a, b) => effectiveRarityScore(b.card) - effectiveRarityScore(a.card) || itemFinalValue(b) - itemFinalValue(a));
  const value = items.reduce((sum, item) => sum + itemFinalValue(item), 0);
  const newCount = items.filter((item) => item.isNew).length;
  const rarities = new Map();
  items.forEach((item) => {
    const key = item.card.rarity || "Autre";
    rarities.set(key, (rarities.get(key) || 0) + 1);
  });
  const rarityList = [...rarities.entries()].sort((a, b) => rarityScore(b[0]) - rarityScore(a[0])).slice(0, 6);
  state.lastPack = items;
  state.revealPack = [];
  state.pendingPacks = [];
  state.summaryMode = true;
  state.packSession = { items, packs, total: packs, cost: 0, setId: set.id, shown: true };
  const sellable = summarySellableValue(items);
  ui.revealOverlay.classList.remove("hidden", "is-walkout");
  ui.revealOverlay.classList.add("is-summary");
  ui.revealCounter.textContent = "Expédition";
  ui.revealStage.innerHTML = `
    <div class="pack-recap is-session is-dungeon">
      <header class="ps-head">
        <div>
          <span class="ps-kicker">${setLabel} • ${packs} booster${packs > 1 ? "s" : ""}${bonus ? ` (dont ${bonus} bonus)` : ""} • ${items.length} cartes</span>
          <strong>Butin de l'expédition</strong>
          ${bonus ? `<small class="dg-bonus-line">+${bonus} booster${bonus > 1 ? "s" : ""} trouvé${bonus > 1 ? "s" : ""} par l'équipe</small>` : ""}
        </div>
        <div class="ps-total"><b>${creditMoney(value)}</b>${paid ? `<small class="${value >= paid ? "is-up" : "is-down"}">${value >= paid ? "+" : "−"}${creditMoney(Math.abs(value - paid))} vs ${creditMoney(paid)} payés</small>` : ""}</div>
      </header>
      <footer class="ps-actions dg-recap-actions">
        ${sellable > 0 ? `<button class="ps-sell" type="button" data-sell-summary>Vendre les doublons <b>+${creditMoney(sellable)}</b></button>` : ""}
        <button class="ps-next" type="button">Terminé</button>
      </footer>
      <div class="ps-stats">
        <div><b>${newCount}</b><span>nouvelle${newCount > 1 ? "s" : ""} carte${newCount > 1 ? "s" : ""}</span></div>
        <div><b>${sorted[0] ? creditMoney(itemFinalValue(sorted[0])) : "—"}</b><span>${escapeAttr(sorted[0]?.card.rarity || "meilleure carte")}</span></div>
        ${rarityList.map(([rarity, count]) => `<div><b>${count}</b><span>${escapeAttr(rarity)}</span></div>`).join("")}
      </div>
      <div class="ps-grid is-top">
        ${sorted.map((item, index) => `
          <div class="ps-cell" style="--i:${Math.min(index, 30)}">
          <button class="ps-card ${index === 0 ? "is-best" : ""}" type="button" data-card="${item.card.id}" style="--i:${Math.min(index, 30)}">
            ${thumbImageTag(item.card, index < 24 ? "loading=\"eager\" decoding=\"async\"" : "loading=\"lazy\" decoding=\"async\"")}
            ${item.isNew ? `<i class="ps-new">NEW</i>` : ""}
            <span>${item.autoSold ? "Vendu" : psaLabel(item)} • ${creditMoney(itemFinalValue(item))}</span>
          </button>
          ${wishButton(item.card.id)}
          </div>`).join("")}
      </div>
    </div>`;
}

function dungeonTeamThumbs(uids) {
  return uids.map(findInventoryItem).filter(Boolean).map((item) => `<span class="dg-thumb${item.mutation ? ` has-tag mutc-${item.mutation}` : ""}" title="${escapeAttr(item.card.name)}">${thumbImageTag(item.card)}</span>`).join("");
}

function renderDungeons() {
  const body = document.getElementById("dungeonBody");
  if (!body || !state.data) return;
  const runs = ensureDungeons();
  const now = Date.now();
  const slots = runs.map((run, index) => {
    if (!run) {
      return `<article class="dg-slot is-empty${dungeonUi.slot === index ? " is-editing" : ""}"><span class="dg-num">Expédition ${index + 1}</span><p>${dungeonUi.slot === index ? "En préparation" : "Libre"}</p><button type="button" class="${dungeonUi.slot === index ? "ghost-button" : "flip-cta"}" data-dg-setup="${index}">${dungeonUi.slot === index ? "En cours ↓" : "Préparer"}</button></article>`;
    }
    const set = collectionById(run.setId);
    const done = now >= run.endsAt;
    const pct = done ? 100 : clamp((now - run.startedAt) / Math.max(1, run.endsAt - run.startedAt) * 100, 0, 100);
    return `<article class="dg-slot ${done ? "is-done" : "is-running"}">
      <span class="dg-num">Expédition ${index + 1}</span>
      <div class="dg-set">${set?.logo ? `<img src="${escapeAttr(set.logo)}" alt="" loading="lazy" />` : ""}<strong>${escapeAttr(set?.name || run.setId)}</strong><small>${run.boosters} booster${run.boosters > 1 ? "s" : ""}${run.bonus ? ` + ${run.bonus} bonus` : ""} • équipe ${money(run.power)}</small></div>
      <div class="dg-team">${dungeonTeamThumbs(run.team)}</div>
      <div class="mut-progress"><i data-dg-bar="${index}" style="width:${pct.toFixed(1)}%"></i></div>
      ${done
        ? `<button type="button" class="flip-cta dg-collect" data-dg-collect="${index}">Récupérer ${run.boosters + (run.bonus || 0)} booster${run.boosters + (run.bonus || 0) > 1 ? "s" : ""}</button>`
        : `<span class="dg-timer" data-dg-timer="${index}">${formatDungeonTime(run.endsAt - now)}</span>`}
    </article>`;
  }).join("");
  const count = dungeonSlotCount();
  const buySlot = count < DUNGEON_SLOTS_MAX
    ? `<article class="dg-slot is-empty is-buy"><span class="dg-num">Expédition ${count + 1}</span><p>${count}/${DUNGEON_SLOTS_MAX} emplacements</p><button type="button" class="ghost-button dg-buy ${state.coins >= dungeonSlotCost() ? "" : "is-poor"}" data-dg-buy>Débloquer • ${money(dungeonSlotCost())}</button></article>`
    : "";
  const readyCount = runs.filter((run) => run && now >= run.endsAt).length;
  body.innerHTML = `
    <section class="dg-hero">
      <span class="px-kicker">Expéditions</span>
      <h2>Expéditions</h2>
      <p>Envoie une équipe ouvrir des boosters pour toi. Plus elle est forte, plus elle en ramène.</p>
      <details class="dg-rules"><summary>Comment ça marche</summary><ul>
        <li>Tu paies les boosters au départ, l'équipe en ramène <b>jusqu'à +30 %</b> en plus.</li>
        <li>+5 % de base, puis +5 % par point de force (une carte = 1 point si elle vaut 30 boosters de la série).</li>
        <li>72 s par booster : 50 boosters = 1 h. Tout s'ouvre d'un coup au retour.</li>
        <li>${DUNGEON_TEAM_MAX} cartes max, bloquées pendant le trajet. Jusqu'à ${DUNGEON_SLOTS_MAX} expéditions en parallèle.</li>
      </ul></details>
    </section>
    ${readyCount > 1 ? `<button type="button" class="flip-cta dg-collect-all" data-dg-collect-all>Tout récupérer • ${readyCount} expéditions</button>` : ""}
    <div class="dg-slots">${slots}${buySlot}</div>
    ${dungeonUi.slot !== null && !runs[dungeonUi.slot] ? renderDungeonSetup() : ""}`;
}

function renderDungeonSetup() {
  const sets = dungeonSets();
  const set = collectionById(dungeonUi.setId) || sets[0];
  const locked = lockedItemUids();
  dungeonUi.team = dungeonUi.team.filter((uid) => findInventoryItem(uid) && !locked.has(uid)).slice(0, DUNGEON_TEAM_MAX);
  const team = dungeonUi.team.map(findInventoryItem).filter(Boolean);
  const power = dungeonTeamPower(team);
  const difficulty = set ? dungeonDifficulty(set) : 1;
  const ms = dungeonDurationMs(dungeonUi.boosters);
  const bonus = set ? dungeonBonus(team, set, dungeonUi.boosters) : 0;
  const rate = set ? dungeonBonusRate(team, set) : 0;
  const cost = set ? dungeonCost(set, dungeonUi.boosters) : 0;
  const candidates = dungeonCandidates();
  const setQ = normalize(dungeonUi.setQuery || "");
  const setTiles = sets.filter((item) => !setQ || normalize(item.displayName || item.name).includes(setQ)).map((item) => {
    const logo = item.logo || item.symbol || "";
    return `<button class="collection-card ${item.id === set?.id ? "active" : ""}" type="button" data-dg-set="${escapeAttr(item.id)}">
        <span class="set-mark">${logo ? `<img src="${logo}" alt="" loading="lazy" />` : item.id.slice(0, 3).toUpperCase()}</span>
        <span class="set-copy"><strong>${escapeAttr(item.displayName || item.name)}</strong><small>${ownedInSet(item.id)}/${item.cards} obtenues</small></span>
        <em>${boosterPriceLabel(item)}</em>
      </button>`;
  }).join("");
  return `
    <section class="dg-setup">
      <header class="flip-section-head"><div><span class="flip-kicker">Expédition ${dungeonUi.slot + 1}</span><strong>Préparer l'expédition</strong></div><button type="button" class="ghost-button" data-dg-cancel>Annuler</button></header>
      <div class="dg-field"><span><i class="dg-step">1</i>Série</span>
        <button type="button" class="dg-set-current" data-dg-open-sets>
          <span class="set-mark">${set?.logo || set?.symbol ? `<img src="${escapeAttr(set.logo || set.symbol)}" alt="" />` : escapeAttr((set?.id || "").slice(0, 3).toUpperCase())}</span>
          <span class="set-copy"><strong>${escapeAttr(set?.displayName || set?.name || "Choisir une série")}</strong><small>${set ? `${ownedInSet(set.id)}/${set.cards} obtenues • ${boosterPriceLabel(set)} le booster` : ""}</small></span>
          <em>Changer</em>
        </button>
      </div>
      ${dungeonUi.picker ? `<div class="dg-set-modal" data-dg-close-sets>
        <div class="dg-set-sheet">
          <header><strong>Choisir une série</strong><button type="button" class="ghost-button" data-dg-close-sets>Fermer</button></header>
          <input type="search" class="flip-search" data-dg-set-search placeholder="Chercher une série..." value="${escapeAttr(dungeonUi.setQuery)}" autocomplete="off" />
          <div class="dg-set-list">${setTiles || `<p class="flip-empty">Aucune série.</p>`}</div>
        </div>
      </div>` : ""}
      <div class="dg-field"><span><i class="dg-step">2</i>Nombre de boosters</span>
        <div class="dg-chips">${DUNGEON_BOOSTER_CHOICES.map((n) => `<button type="button" class="${n === dungeonUi.boosters ? "active" : ""}" data-dg-boosters="${n}">${n}</button>`).join("")}</div>
      </div>
      <div class="dg-field"><span><i class="dg-step">3</i>Équipe ${team.length}/${DUNGEON_TEAM_MAX}<small>touche une carte pour l'ajouter ou la retirer</small></span>
        <div class="dg-chips dg-team-tools"><button type="button" data-dg-smart>Remplissage intelligent</button><button type="button" data-dg-clear>Vider</button></div>
        <div class="dg-team dg-team-pick">${dungeonTeamThumbs(dungeonUi.team) || `<small>Aucune carte</small>`}</div>
      </div>
      <input type="search" class="flip-search" data-dg-search placeholder="Chercher une carte..." value="${escapeAttr(dungeonUi.query)}" autocomplete="off" />
      <div class="flip-pick-grid dg-grid">${candidates.map((item) => `
        <button type="button" class="flip-pick ${dungeonUi.team.includes(item.uid) ? "is-on" : ""}" data-dg-pick="${item.uid}">
          <span class="mut-pick-art${item.mutation ? ` has-tag mutc-${item.mutation}` : ""}">${thumbImageTag(item.card)}${item.mutation ? mutationBadge(item, { short: true }) : ""}</span>
          <span>${escapeAttr(item.card.name)}</span>
          <small>${psaById(item.psa).label} • ${money(itemFinalValue(item))} • force ${set ? dungeonCardScore(item, set).toLocaleString("fr-FR", { maximumFractionDigits: 2 }) : "?"}</small>
        </button>`).join("") || `<p class="flip-empty">Aucune carte libre.</p>`}</div>
      <footer class="dg-footer">
      <div class="dg-stats">
        <article><b>${money(power)}</b><span>Puissance de l'équipe</span></article>
        <article><b>${dungeonTeamScore(team, set).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} / ${DUNGEON_TEAM_MAX}</b><span>Force de l'équipe</span></article>
        <article class="dg-stat-bonus"><b>+${bonus} booster${bonus > 1 ? "s" : ""}</b><span>Trouvés par l'équipe (+${Math.round(rate * 100)} %)</span></article>
        <article><b>${formatDungeonTime(ms)}</b><span>Durée totale</span></article>
        <article><b>${money(cost)}</b><span>Prix des boosters</span></article>
      </div>
            <button type="button" class="flip-cta dg-go" data-dg-go ${team.length && state.coins >= cost ? "" : "disabled"}>${state.coins >= cost ? (team.length ? `Lancer l'expédition` : `Choisis ton équipe`) : `Il te faut ${money(cost)}`}</button>
      </footer>
    </section>`;
}

function tickDungeons() {
  const runs = state.dungeons || [];
  applyEventSpeedup("expedition", runs);
  let finished = false;
  runs.forEach((run, index) => {
    if (!run) return;
    if (!run.notified && Date.now() >= run.endsAt) {
      run.notified = true;
      finished = true;
    }
    const timer = document.querySelector(`[data-dg-timer="${index}"]`);
    if (timer) timer.textContent = formatDungeonTime(run.endsAt - Date.now());
    const bar = document.querySelector(`[data-dg-bar="${index}"]`);
    if (bar) bar.style.width = `${clamp((Date.now() - run.startedAt) / Math.max(1, run.endsAt - run.startedAt) * 100, 0, 100).toFixed(1)}%`;
  });
  const tab = document.querySelector('.tab-button[data-view="dungeon"]');
  if (tab) {
    tab.hidden = !dungeonUnlocked();
    tab.classList.toggle("has-news", runs.some((run) => run && Date.now() >= run.endsAt));
  }
  if (finished) {
    showToast("<strong>Expédition terminée !</strong><span>Va dans l'onglet Expéditions récupérer tes boosters.</span>", { kind: "income" });
    saveGame();
    if (activeView() === "dungeon") renderDungeons();
  }
}

function renderDungeonsKeepScroll() {
  const scroll = window.scrollY;
  renderDungeons();
  window.scrollTo(0, scroll);
}

function setupDungeons() {
  const body = document.getElementById("dungeonBody");
  if (!body) return;
  body.addEventListener("click", (event) => {
    const t = event.target;
    const setup = t.closest("[data-dg-setup]");
    if (setup) return openDungeonSetup(Number(setup.dataset.dgSetup));
    if (t.closest("[data-dg-cancel]")) {
      dungeonUi.slot = null;
      return renderDungeons();
    }
    const nb = t.closest("[data-dg-boosters]");
    if (nb) {
      dungeonUi.boosters = Number(nb.dataset.dgBoosters) || 1;
      return renderDungeons();
    }
    const pick = t.closest("[data-dg-pick]");
    if (pick) {
      const uid = pick.dataset.dgPick;
      dungeonUi.auto = false;
      if (dungeonUi.team.includes(uid)) dungeonUi.team = dungeonUi.team.filter((entry) => entry !== uid);
      else if (dungeonUi.team.length < DUNGEON_TEAM_MAX) dungeonUi.team.push(uid);
      else showToast(`<strong>Équipe complète</strong><span>${DUNGEON_TEAM_MAX} cartes maximum.</span>`);
      const scroll = window.scrollY;
      renderDungeons();
      window.scrollTo(0, scroll);
      return;
    }
    if (t.closest("[data-dg-open-sets]")) {
      dungeonUi.picker = true;
      renderDungeonsKeepScroll();
      body.querySelector(".dg-set-list .active")?.scrollIntoView({ block: "center" });
      return;
    }
    if (t.closest("[data-dg-close-sets]") && !t.closest(".dg-set-sheet") || t.closest(".dg-set-sheet [data-dg-close-sets]")) {
      dungeonUi.picker = false;
      return renderDungeonsKeepScroll();
    }
    if (t.closest("[data-dg-smart]")) {
      dungeonUi.auto = true;
      dungeonUi.team = dungeonSmartTeam(collectionById(dungeonUi.setId));
      return renderDungeonsKeepScroll();
    }
    if (t.closest("[data-dg-clear]")) {
      dungeonUi.auto = false;
      dungeonUi.team = [];
      return renderDungeonsKeepScroll();
    }
    if (t.closest("[data-dg-go]")) return startDungeon();
    if (t.closest("[data-dg-buy]")) return buyDungeonSlot();
    if (t.closest("[data-dg-collect-all]")) return collectAllDungeons();
    const pickSet = t.closest("[data-dg-set]");
    if (pickSet) {
      dungeonUi.setId = pickSet.dataset.dgSet;
      dungeonUi.picker = false;
      dungeonUi.setQuery = "";
      if (dungeonUi.auto) dungeonUi.team = dungeonSmartTeam(collectionById(dungeonUi.setId));
      return renderDungeonsKeepScroll();
    }
    const collect = t.closest("[data-dg-collect]");
    if (collect) return collectDungeon(Number(collect.dataset.dgCollect));
  });
  let searchTimer = 0;
  body.addEventListener("input", (event) => {
    if (event.target.matches("[data-dg-set-search]")) {
      dungeonUi.setQuery = event.target.value;
      window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => {
        const list = body.querySelector(".dg-set-list");
        const fresh = document.createElement("div");
        fresh.innerHTML = renderDungeonSetup();
        if (list) list.innerHTML = fresh.querySelector(".dg-set-list")?.innerHTML || "";
      }, 180);
      return;
    }
    if (!event.target.matches("[data-dg-search]")) return;
    dungeonUi.query = event.target.value;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      const grid = body.querySelector(".dg-grid");
      const fresh = document.createElement("div");
      fresh.innerHTML = renderDungeonSetup();
      if (grid) grid.innerHTML = fresh.querySelector(".dg-grid")?.innerHTML || "";
    }, 180);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && dungeonUi.picker) {
      dungeonUi.picker = false;
      renderDungeonsKeepScroll();
    }
  });
  window.setInterval(tickDungeons, 1000);
}

/* ----- Prestige ----- */

function prestigeKeepCount() {
  return (state.prestige || 0) + 1;
}

// Tous les prestiges (1 a 10) ne font plus rien perdre: on garde cartes, niveau, argent, incubateurs,
// labos et mutations. Ils coutent juste de l'argent (prix divises par 5 le 09/12/2026).
const MONEY_PRESTIGE_FROM = 0;
// v151: fin de courbe relevee + Prestiges 9 et 10.
const MONEY_PRESTIGE_COSTS = { 1: 30000, 2: 60000, 3: 100000, 4: 200000, 5: 400000, 6: 1500000, 7: 4000000, 8: 10000000, 9: 25000000, 10: 60000000 };
function isMoneyPrestige(p = state.prestige || 0) {
  return p >= MONEY_PRESTIGE_FROM && p < PRESTIGE_MAX;
}
function moneyPrestigeCost(p = state.prestige || 0) {
  return MONEY_PRESTIGE_COSTS[p + 1] || 0;
}

function canPrestige() {
  if ((state.prestige || 0) >= PRESTIGE_MAX) return false;
  // Prestige = niveau 75 + payer le prix. On repart niveau 1 mais on garde tout le reste.
  if (isMoneyPrestige()) return state.level >= maxLevelCap() && state.coins >= moneyPrestigeCost();
  return state.level >= maxLevelCap();
}

function renderPrestigeView() {
  const body = document.getElementById("prestigeBody");
  if (!body || !state.data) return;
  const p = state.prestige || 0;
  const maxed = p >= PRESTIGE_MAX;
  const ready = canPrestige();
  const keep = prestigeKeepCount();
  if (!Array.isArray(state.prestigeKeep)) state.prestigeKeep = [];
  state.prestigeKeep = state.prestigeKeep.filter((uid) => findInventoryItem(uid)).slice(0, keep);
  const kept = state.prestigeKeep.map(findInventoryItem).filter(Boolean);
  const nextMutations = MUTATIONS.slice(p * MUTATIONS_PER_PRESTIGE, p * MUTATIONS_PER_PRESTIGE + MUTATIONS_PER_PRESTIGE);
  const query = normalize(state.prestigeQuery || "");
  const placedUids = lockedItemUids(); // deja gardees d'office (incubateurs, labos)
  const candidates = [...state.binder.values()]
    .flatMap((entry) => sortedInventoryItems(entry))
    .filter((item) => !placedUids.has(item.uid))
    .filter((item) => !query || normalize(item.card.name).includes(query))
    .sort((a, b) => itemFinalValue(b) - itemFinalValue(a))
    .slice(0, 120);
  const moneyMode = isMoneyPrestige(p);
  const newSets = pricedCollections().filter((set) => unlockPrestige(set) === p + 1).sort((a, b) => unlockRank(a) - unlockRank(b));
  const cost = moneyPrestigeCost(p);
  const levelPct = Math.min(100, Math.round(state.level / maxLevelCap() * 100));
  const moneyPct = Math.min(100, Math.floor(state.coins / Math.max(1, cost) * 100));
  const nextIncome = prestigeIncomeMultiplierAt(p + 1);
  const gains = maxed ? "" : `
    <div class="px-gains">
      ${p < PRESTIGE_INCOME_LAST ? `<article><i>${icon("chart")}</i><b>x${prestigePassiveMultiplier().toLocaleString("fr-FR")} → x${nextIncome.toLocaleString("fr-FR")}</b><span>Revenus des incubateurs</span></article>` : `<article class="px-gain-soon"><i>${icon("spark")}</i><b>Artefacts</b><span>Bientôt</span></article>`}
      ${p < PRESTIGE_MAX_XP ? `<article><i>${icon("chart")}</i><b>x${prestigeXpMultiplier(p).toLocaleString("fr-FR")} → x${prestigeXpMultiplier(p + 1).toLocaleString("fr-FR")}</b><span>XP gagnée</span></article>` : ""}
      ${moneyMode ? "" : `<article><i>${icon("cards")}</i><b>${keep} → ${keep + 1}</b><span>Cartes gardées</span></article>`}
      ${newSets.length ? `<article class="px-gain-sets"><i>${icon("cards")}</i><b>${newSets.length} séries</b><span>${newSets.map((set) => escapeAttr(set.name)).join(", ")}</span></article>` : ""}
      ${nextMutations.length ? `<article class="px-gain-mut"><i>${icon("spark")}</i><b>${nextMutations.map((m) => `<span class="mut-chip mutc-${m.id}">${m.label}</span>`).join("")}</b><span>Nouvelles mutations</span></article>` : ""}
    </div>`;
  const path = Array.from({ length: PRESTIGE_MAX }, (_, index) => {
    const mutations = MUTATIONS.slice(index * MUTATIONS_PER_PRESTIGE, index * MUTATIONS_PER_PRESTIGE + MUTATIONS_PER_PRESTIGE);
    const status = index < p ? "is-done" : index === p ? "is-next" : "";
    return `<li class="${status}">
      <span class="px-node">${index < p ? icon("crown") : `<b>${index + 1}</b>`}</span>
      <span class="px-node-muts">${mutations.map((m) => `<i class="mutc-${m.id}" title="${m.label}"></i>`).join("")}</span>
      <small>P${index + 1}</small>
    </li>`;
  }).join("");
  body.innerHTML = `
    <section class="px-hero ${ready ? "is-ready" : ""} ${maxed ? "is-max" : ""}">
      <div class="px-emblem" aria-hidden="true"><span class="px-ring"></span><span class="px-ring px-ring-2"></span><span class="px-crown">${icon("crown")}</span><b>${p}</b></div>
      <div class="px-hero-text">
        <span class="px-kicker">Prestige ${p} / ${PRESTIGE_MAX}</span>
        <h2>${maxed ? "Prestige maximum" : ready ? `Prestige ${p + 1} disponible` : "Prestige"}</h2>
        <p>${maxed ? "Prestige 10 atteint : toutes les mutations et tous les bonus sont débloqués. Prochaine étape : les Artefacts, bientôt." : moneyMode ? `Atteins le niveau ${maxLevelCap()} et paie ${money(cost)}. Tu repars niveau 1 mais tu gardes tout le reste.` : "Recommence de zéro et deviens plus fort pour toujours."}</p>
        ${maxed ? "" : `<div class="px-level">
          <div class="px-level-bar"><i style="width:${levelPct}%"></i></div>
          <span>${state.level >= maxLevelCap() ? `Niveau ${maxLevelCap()} atteint` : `Niveau ${state.level} / ${maxLevelCap()}`}</span>
          ${moneyMode ? `<div class="px-level-bar"><i style="width:${moneyPct}%"></i></div>
          <span>${money(Math.min(state.coins, cost))} / ${money(cost)}</span>` : ""}
        </div>`}
      </div>
    </section>
    ${gains}
    <section class="px-explain">
      <strong>Comment marche le Prestige ?</strong>
      <p>Pour passer un Prestige, il faut être <b>niveau ${maxLevelCap()}</b>${(state.prestige || 0) < PRESTIGE_HIGH_FROM ? ` (niveau ${PRESTIGE_HIGH_LEVEL} à partir du Prestige ${PRESTIGE_HIGH_FROM})` : ""} et payer son prix. Tu <b>repars au niveau 1</b>, mais tu gardes tout le reste : toutes tes cartes, ton argent restant, tes incubateurs, tes labos de mutation et leurs améliorations.</p>
      <ul>
        <li><b>Mutations</b> : les Prestiges 1 à ${PRESTIGE_MUTATION_LAST} débloquent chacun 2 nouvelles mutations (onglet Mutations).</li>
        <li><b>Séries</b> : du Prestige ${PRESTIGE_SET_FIRST} au Prestige ${PRESTIGE_SET_LAST}, chaque prestige débloque 8 séries plus chères.</li>
        <li><b>Bonus permanents</b> : revenus des incubateurs +25 % par prestige jusqu'au Prestige ${PRESTIGE_INCOME_LAST} (x${prestigeIncomeMultiplierAt(PRESTIGE_INCOME_LAST).toLocaleString("fr-FR")}), et XP gagnée +50 % par prestige jusqu'au Prestige ${PRESTIGE_MAX_XP} (x${prestigeXpMultiplier(PRESTIGE_MAX_XP).toLocaleString("fr-FR")}).</li>
        <li><b>Prestiges ${PRESTIGE_INCOME_LAST + 1} et ${PRESTIGE_MAX}</b> : pas de bonus de revenus ni d'XP en plus, mais bientôt les <b>Artefacts</b> (débloqués après le Prestige ${PRESTIGE_INCOME_LAST}).</li>
      </ul>
      <p class="px-prices">Prix : ${Object.entries(MONEY_PRESTIGE_COSTS).map(([n, c]) => `<span class="${Number(n) <= p ? "is-done" : ""}">P${n} • ${c >= 1e6 ? `${(c / 1e6).toLocaleString("fr-FR")} M €` : `${(c / 1e3).toLocaleString("fr-FR")} k €`}</span>`).join("")}</p>
    </section>
    ${maxed ? "" : moneyMode ? `<div class="px-loses"><b>Tu perds :</b><span>Niveau et XP (retour niveau 1)</span></div>
    <div class="px-loses px-keeps"><b>Tu gardes :</b><span>Toutes tes cartes</span><span>Incubateurs et labos</span><span>Ton argent (moins ${money(cost)})</span></div>
    <div class="px-money-go"><button type="button" class="flip-cta prestige-go" data-prestige-go ${ready ? "" : "disabled"}>${ready ? `Prestige ${p + 1} • ${money(cost)}` : state.level < maxLevelCap() ? `Niveau ${maxLevelCap()} requis` : `Il te faut ${money(cost)}`}</button></div>` : `<div class="px-loses"><b>Tu perds :</b><span>Niveau et XP</span><span>Collection (sauf ${keep} carte${keep > 1 ? "s" : ""})</span><span>Tout ton argent</span></div>
    <div class="px-loses px-keeps"><b>Tu gardes :</b><span>Incubateurs, leurs améliorations et leurs cartes</span><span>Labos de mutation et leurs cartes (en cours compris)</span><span>Améliorations des labos</span></div>`}
    <ol class="px-path">${path}</ol>
    ${maxed || moneyMode ? "" : `
    <section class="prestige-keep">
      <header class="flip-section-head">
        <div><span class="flip-kicker">Avant de prestige</span><strong>Cartes à garder (${kept.length}/${keep})</strong></div>
        <button type="button" class="flip-cta prestige-go" data-prestige-go ${ready ? "" : "disabled"}>${ready ? `Prestige ${p + 1}` : `Niveau ${maxLevelCap()} requis`}</button>
      </header>
      <div class="prestige-kept">${kept.map((item) => `<button type="button" class="prestige-kept-card" data-prestige-toggle="${item.uid}" title="Retirer">${mutationCardHtml(item)}</button>`).join("") || `<p class="flip-note">Choisis ${keep} carte${keep > 1 ? "s" : ""} ci-dessous.</p>`}</div>
      <input type="search" class="flip-search" data-prestige-search placeholder="Chercher une carte à garder..." value="${escapeAttr(state.prestigeQuery || "")}" autocomplete="off" />
      <div class="flip-pick-grid prestige-grid">${candidates.map((item) => `
        <button type="button" class="flip-pick ${state.prestigeKeep.includes(item.uid) ? "is-on" : ""}" data-prestige-toggle="${item.uid}">
          <span class="mut-pick-art${item.mutation ? ` has-tag mutc-${item.mutation}` : ""}">${thumbImageTag(item.card)}${item.mutation ? mutationBadge(item, { short: true }) : ""}</span>
          <span>${escapeAttr(item.card.name)}</span>
          <small>${psaById(item.psa).label} ${mutationBadge(item, { short: true })} • ${money(itemFinalValue(item))}</small>
        </button>`).join("")}</div>
    </section>`}`;
}

function doPrestige() {
  if (isMoneyPrestige()) {
    const cost = moneyPrestigeCost();
    if (state.level < maxLevelCap()) return showToast(`<strong>Prestige</strong><span>Atteins le niveau ${maxLevelCap()} d'abord.</span>`);
    if (state.coins < cost) return pulseNoMoney();
    if (!window.confirm(`Prestige ${state.prestige + 1} pour ${money(cost)}.\nTu repars au niveau 1.\nTu gardes tes cartes, ton argent restant, tes incubateurs et tes labos.\nContinuer ?`)) return;
    accrueSleeveIncome(Date.now(), { force: true });
    state.coins = Math.round((state.coins - cost) * 100) / 100;
    queueCoinBurst(-cost);
    state.prestige = (state.prestige || 0) + 1;
    state.level = 1;
    state.rewardedLevel = 1;
    state.xp = 0;
    state.levelCap = maxLevelCap();
    state.prestigeKeep = [];
    if (!isSetUnlocked(state.selectedSet)) {
      const first = collectionById(pricedCollections().find((set) => isSetUnlocked(set))?.id);
      if (first) state.selectedSet = first;
    }
    ensureMutationLabs();
    touchBinder();
    renderAll();
    renderPrestigeView();
    flushSave();
    updatePrestigeTabs();
    showToast(`<strong>Prestige ${state.prestige} !</strong><span>Retour au niveau 1, et tu as gardé tes cartes, ton argent et tes incubateurs.</span>`, { kind: "level", duration: 6000 });
    return;
  }
  if (!canPrestige()) return;
  const keep = state.prestigeKeep.map(findInventoryItem).filter(Boolean).slice(0, prestigeKeepCount());
  const names = keep.map((item) => item.card.name).join(", ") || "aucune carte";
  if (!window.confirm(`Prestige ${state.prestige + 1} : retour niveau 1, collection vidée.\nTu gardes : ${names}, plus les cartes dans tes incubateurs et tes labos de mutation (en cours compris).\nContinuer ?`)) return;
  // Prestige = tout l'argent est perdu (portefeuille + argent stocke dans les incubateurs).
  state.coins = STARTING_CREDITS;
  state.prestige = (state.prestige || 0) + 1;
  state.level = 1;
  state.rewardedLevel = 1;
  state.xp = 0;
  state.levelCap = maxLevelCap();
  // Les cartes posees dans les incubateurs et les labos de mutation restent (mutations en cours comprises).
  const placed = [...lockedItemUids()].map(findInventoryItem).filter(Boolean);
  const keepAll = [...new Map([...keep, ...placed].map((item) => [item.uid, item])).values()];
  const binder = new Map();
  keepAll.forEach((item) => {
    const entry = binder.get(item.card.id) || { card: item.card, count: 0, items: [] };
    entry.items.push(item);
    entry.count = entry.items.length;
    binder.set(item.card.id, entry);
  });
  state.binder = binder;
  // On garde le nombre d'incubateurs, leurs ameliorations et les cartes dedans (seul l'argent stocke part).
  state.sleeves = normalizeSleeves(state.sleeves || []).map((slot) => ({ ...slot, stored: 0 }));
  // Les labos de mutation ne sont pas vides: une mutation en cours continue.
  state.prestigeKeep = [];
  state.tradeSelected = [];
  state.upgradeSourceUids = [];
  state.historyBest = new Map();
  const first = collectionById(pricedCollections()[0]?.id);
  if (first) state.selectedSet = first;
  ensureMutationLabs();
  touchBinder();
  renderAll();
  flushSave();
  updatePrestigeTabs();
  showToast(`<strong>Prestige ${state.prestige} !</strong><span>Nouvelles mutations débloquées. Va dans l'onglet Mutations.</span>`, { kind: "level", duration: 6000 });
}

function setIncubatorTab(tab) {
  state.incTab = tab === "mut" ? "mut" : "inc";
  document.querySelectorAll("[data-inc-tab]").forEach((button) => button.classList.toggle("active", button.dataset.incTab === state.incTab));
  document.querySelectorAll("[data-inc-pane]").forEach((pane) => pane.classList.toggle("active", pane.dataset.incPane === state.incTab));
  if (state.incTab === "mut") renderMutations();
}

document.addEventListener("click", (event) => {
  const tab = event.target.closest("[data-inc-tab]");
  if (tab) setIncubatorTab(tab.dataset.incTab);
});

function updatePrestigeTabs() {
  const lock = document.getElementById("mutTabLock");
  if (lock) lock.hidden = (state.prestige || 0) >= 1;
  const mutationTab = document.querySelector('.tab-button[data-view="mutation"]');
  if (mutationTab) mutationTab.hidden = (state.prestige || 0) < 1;
  const prestigeTab = document.querySelector('.tab-button[data-view="prestige"]');
  if (prestigeTab) {
    prestigeTab.classList.toggle("is-ready", canPrestige());
    prestigeTab.dataset.badge = canPrestige() ? "!" : "";
    if (!canPrestige()) delete prestigeTab.dataset.badge;
  }
}

function setupPrestigeMutations() {
  const prestigeView = document.querySelector(".prestige2-view");
  prestigeView?.addEventListener("click", (event) => {
    const toggle = event.target.closest("[data-prestige-toggle]");
    if (toggle) {
      const uid = toggle.dataset.prestigeToggle;
      if (!Array.isArray(state.prestigeKeep)) state.prestigeKeep = [];
      if (state.prestigeKeep.includes(uid)) state.prestigeKeep = state.prestigeKeep.filter((entry) => entry !== uid);
      else if (state.prestigeKeep.length < prestigeKeepCount()) state.prestigeKeep.push(uid);
      else showToast(`<strong>Maximum atteint</strong><span>Tu peux garder ${prestigeKeepCount()} carte${prestigeKeepCount() > 1 ? "s" : ""}.</span>`);
      const grid = prestigeView.querySelector(".prestige-grid");
      const scroll = grid?.scrollTop || 0;
      renderPrestigeView();
      const fresh = prestigeView.querySelector(".prestige-grid");
      if (fresh) fresh.scrollTop = scroll;
      return;
    }
    if (event.target.closest("[data-prestige-go]")) doPrestige();
  });
  let prestigeTimer = 0;
  prestigeView?.addEventListener("input", (event) => {
    if (!event.target.matches("[data-prestige-search]")) return;
    state.prestigeQuery = event.target.value;
    window.clearTimeout(prestigeTimer);
    prestigeTimer = window.setTimeout(() => {
      renderPrestigeView();
      const input = prestigeView.querySelector("[data-prestige-search]");
      input?.focus();
      input?.setSelectionRange(input.value.length, input.value.length);
    }, 200);
  });
  const mutationView = document.querySelector(".mutation-view");
  mutationView?.addEventListener("click", (event) => {
    const target = event.target;
    if (target.closest("[data-mut-retry-all]")) return retryAllMutationLabs();
    if (target.closest("[data-mut-buy]")) return buyMutationLab();
    const open = target.closest("[data-mut-open]");
    if (open) {
      state.mutationPicker = Number(open.dataset.mutOpen);
      state.mutationQuery = "";
      return renderMutations();
    }
    if (target.closest("[data-mut-close]") || target.matches("[data-mut-picker]")) {
      state.mutationPicker = null;
      return renderMutations();
    }
    const pick = target.closest("[data-mut-pick]");
    if (pick) return startMutation(state.mutationPicker, pick.dataset.mutPick);
    const speed = target.closest("[data-mut-speed]");
    if (speed) return upgradeMutationLab(Number(speed.dataset.mutSpeed));
    const collect = target.closest("[data-mut-collect]");
    if (collect) return collectMutationLab(Number(collect.dataset.mutCollect));
    const retry = target.closest("[data-mut-retry]");
    if (retry) return retryMutationLab(Number(retry.dataset.mutRetry));
  });
  let mutationTimer = 0;
  mutationView?.addEventListener("input", (event) => {
    if (!event.target.matches("[data-mut-search]")) return;
    state.mutationQuery = event.target.value;
    window.clearTimeout(mutationTimer);
    mutationTimer = window.setTimeout(() => {
      const grid = mutationView.querySelector(".flip-pick-grid");
      const fresh = document.createElement("div");
      fresh.innerHTML = renderMutationPicker();
      if (grid) grid.innerHTML = fresh.querySelector(".flip-pick-grid")?.innerHTML || "";
    }, 180);
  });
  window.setInterval(tickMutations, 1000);
  updatePrestigeTabs();
}

/* ---------- Top marche + wishlist ---------- */
const TOP_PAGE = 120; // toutes les cartes, affichees par paquets de 120
let topCache = null;

function isWished(cardId) {
  return Array.isArray(state.wishlist) && state.wishlist.includes(cardId);
}

function toggleWish(cardId) {
  if (!state.cardsById.get(cardId)) return false;
  if (!Array.isArray(state.wishlist)) state.wishlist = [];
  const wished = isWished(cardId);
  state.wishlist = wished ? state.wishlist.filter((id) => id !== cardId) : [cardId, ...state.wishlist].slice(0, 300);
  saveGame();
  document.querySelectorAll(`[data-wish="${CSS.escape(cardId)}"]`).forEach((button) => {
    button.classList.toggle("is-on", !wished);
    button.setAttribute("aria-pressed", String(!wished));
    const label = button.querySelector("em");
    if (label) label.textContent = wished ? "Ajouter à ma wishlist" : "Dans ma wishlist";
  });
  const count = document.getElementById("topWishCount");
  if (count) count.textContent = String(state.wishlist.length);
  if (activeView() === "top") renderTop();
  return !wished;
}

function wishButton(cardId, { big = false } = {}) {
  const on = isWished(cardId);
  return `<button type="button" class="wish-button ${big ? "is-big" : ""} ${on ? "is-on" : ""}" data-wish="${escapeAttr(cardId)}" aria-pressed="${on}" aria-label="Wishlist">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-9.3-9.2C1.4 7.9 3.6 4.5 7.1 4.5c2 0 3.6 1.1 4.9 2.8 1.3-1.7 2.9-2.8 4.9-2.8 3.5 0 5.7 3.4 4.4 6.8-1.8 4.6-9.3 9.2-9.3 9.2z"/></svg>
    ${big ? `<em>${on ? "Dans ma wishlist" : "Ajouter à ma wishlist"}</em>` : ""}
  </button>`;
}

function topMarketCards() {
  if (!topCache || topCache.data !== state.data) {
    const cards = playableCards().filter((card) => cardValue(card) > 0).sort((a, b) => cardValue(b) - cardValue(a));
    topCache = { data: state.data, cards };
  }
  return topCache.cards;
}

function renderTop() {
  const body = document.getElementById("topBody");
  if (!body || !state.data) return;
  const mode = state.topMode === "wish" ? "wish" : "top";
  const wishlist = (state.wishlist || []).map((id) => state.cardsById.get(id)).filter(Boolean);
  const query = normalizeTopQuery(state.topQuery);
  const all = mode === "wish" ? wishlist : topMarketCards();
  const ranked = all.map((card, index) => ({ card, rank: mode === "top" ? index + 1 : 0 }))
    .filter(({ card }) => !query || normalizeTopQuery(`${card.name} ${collectionById(card.setId)?.name || card.setName || ""}`).includes(query));
  const limit = state.topLimit || TOP_PAGE;
  const cards = ranked.slice(0, limit);
  const status = document.getElementById("topCount");
  if (status && mode === "top") status.textContent = ranked.length.toLocaleString("fr-FR");
  document.querySelectorAll("[data-top-mode]").forEach((button) => button.classList.toggle("active", button.dataset.topMode === mode));
  const count = document.getElementById("topWishCount");
  if (count) count.textContent = String(wishlist.length);
  if (!cards.length && mode === "top") {
    body.innerHTML = `<div class="top-empty"><strong>Aucune carte</strong><span>Aucune carte ne correspond à ta recherche.</span></div>`;
    return;
  }
  if (!cards.length) {
    body.innerHTML = `<div class="top-empty"><strong>Ta wishlist est vide</strong><span>Appuie sur le cœur d'une carte (ici ou en ouvrant une carte) pour l'ajouter.</span></div>`;
    return;
  }
  body.innerHTML = cards.map(({ card, rank }) => {
    const set = collectionById(card.setId);
    const owned = ownedCount(card.id);
    return `
      <article class="top-card ${rank && rank <= 3 ? `is-podium rank-${rank}` : ""} ${owned ? "is-owned" : ""}">
        ${rank ? `<span class="top-rank">#${rank}</span>` : ""}
        ${wishButton(card.id)}
        <button type="button" class="top-card-art" data-card="${card.id}">${thumbImageTag(card)}</button>
        <div class="top-card-info">
          <strong>${escapeAttr(card.name)}</strong>
          <small>${escapeAttr(set?.displayName || set?.name || card.setName || "")}</small>
          <div class="top-card-foot">
            <b>${money(cardValue(card), card.currency)}</b>
            ${owned ? `<span class="top-owned">x${owned}</span>` : ""}
          </div>
        </div>
      </article>`;
  }).join("") + (ranked.length > cards.length ? `<button type="button" class="ghost-button top-more" data-top-more>Afficher plus (${(ranked.length - cards.length).toLocaleString("fr-FR")} restantes)</button>` : "");
}

function normalizeTopQuery(text) {
  return String(text || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
}

function setupTop() {
  const view = document.querySelector('.top-view[data-panel="top"]');
  if (!view) return;
  view.addEventListener("click", (event) => {
    const wish = event.target.closest("[data-wish]");
    if (wish) {
      event.stopPropagation();
      toggleWish(wish.dataset.wish);
      return;
    }
    if (event.target.closest("[data-top-more]")) {
      state.topLimit = (state.topLimit || TOP_PAGE) + TOP_PAGE * 2;
      renderTop();
      return;
    }
    const mode = event.target.closest("[data-top-mode]");
    if (mode) {
      state.topMode = mode.dataset.topMode;
      state.topLimit = TOP_PAGE;
      renderTop();
      return;
    }
    const art = event.target.closest("[data-card]");
    if (art) {
      const card = state.cardsById.get(art.dataset.card);
      if (card) showCardInfo(card);
    }
  });
  let searchTimer = 0;
  document.getElementById("topSearch")?.addEventListener("input", (event) => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      state.topQuery = event.target.value;
      state.topLimit = TOP_PAGE;
      renderTop();
    }, 180);
  });
}

/* ===================== Profil (vitrine) + Classement ===================== */
const SHOWCASE_SIZE = 10;
const profileUi = { picking: -1, query: "", board: null, boardAt: 0, loading: false, viewing: null };

function showcaseItems() {
  return (state.showcase || []).map((uid) => uid && findInventoryItem(uid)).filter(Boolean);
}

function collectionRate() {
  const total = playableCardsCount();
  return total ? ownedPlayableCardsCount() / total * 100 : 0;
}

function collectionValue() {
  return [...state.binder.values()].reduce((sum, entry) => sum + (entry.items || []).reduce((acc, item) => acc + itemFinalValue(item), 0), 0);
}

function publicProfile() {
  if (!state.data) return null;
  return {
    level: state.level,
    prestige: state.prestige || 0,
    owned: ownedPlayableCardsCount(),
    total: playableCardsCount(),
    rate: collectionRate(),
    value: collectionValue(),
    achievements: state.claimedAchievements.size,
    showcase: (state.showcase || []).map((uid) => uid && findInventoryItem(uid)).filter(Boolean).map((item) => ({
      id: item.card.id, psa: psaById(item.psa).grade, mutation: item.mutation || "", value: itemFinalValue(item)
    }))
  };
}

function showcaseSlotHtml(item, index, editable) {
  if (!item) {
    return editable
      ? `<button type="button" class="sc-slot sc-empty" data-sc-pick="${index}"><i>+</i><span>Ajouter</span></button>`
      : `<div class="sc-slot sc-empty is-static"><i>?</i></div>`;
  }
  const value = Number.isFinite(item.value) ? item.value : itemFinalValue(item);
  return `
    <${editable ? "button type=\"button\"" : "div"} class="sc-slot" ${editable ? `data-sc-pick="${index}"` : ""}>
      <span class="sc-rank">#${index + 1}</span>
      <span class="sc-art ${psaVisualClass(item)}${mutationClass(item)}">${thumbImageTag(item.card)}${mutationFx(item)}</span>
      ${item.mutation ? mutationBadge(item, { short: true }) : ""}
      <strong>${escapeAttr(item.card.name)}</strong>
      <small>${psaById(item.psa).label} • ${money(value)}</small>
    </${editable ? "button" : "div"}>`;
}

function profileStatsHtml(p) {
  return `
    <div class="pf-stats">
      <article><b>${Number(p.rate || 0).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} %</b><span>Collection</span><i class="pf-bar"><i style="width:${Math.min(100, p.rate || 0)}%"></i></i></article>
      <article><b>${Number(p.owned || 0).toLocaleString("fr-FR")}</b><span>sur ${Number(p.total || 0).toLocaleString("fr-FR")} cartes</span></article>
      <article><b>${money(p.value || 0)}</b><span>Valeur</span></article>
      <article><b>Niv. ${p.level || 1}${p.prestige ? ` • P${p.prestige}` : ""}</b><span>Niveau</span></article>
      <article><b>${p.achievements || 0}</b><span>Succès</span></article>
    </div>`;
}

function renderProfile() {
  const body = document.getElementById("profileBody");
  if (!body || !state.data) return;
  const items = Array.from({ length: SHOWCASE_SIZE }, (_, index) => {
    const uid = state.showcase?.[index];
    return uid ? findInventoryItem(uid) : null;
  });
  const name = state.account?.name || playerName();
  body.innerHTML = `
    <section class="pf-hero">
      <div class="pf-avatar">${escapeAttr(name.slice(0, 1).toUpperCase())}</div>
      <div class="pf-id">
        <span class="px-kicker">${state.account ? "Profil public" : "Profil local"}</span>
        <h2>${escapeAttr(name)}</h2>
        <p>${state.account ? "Ta vitrine et tes stats sont visibles dans le Classement." : "Crée un compte pour apparaître dans le Classement."}</p>
      </div>
    </section>
    ${profileStatsHtml(publicProfile())}
    <header class="pf-head"><div><span class="px-kicker">Vitrine</span><strong>Tes ${SHOWCASE_SIZE} plus belles cartes</strong></div><small>Touche une place pour choisir la carte</small></header>
    <div class="sc-grid">${items.map((item, index) => showcaseSlotHtml(item, index, true)).join("")}</div>
    ${profileUi.picking >= 0 ? renderShowcasePicker() : ""}`;
}

function renderShowcasePicker() {
  const query = normalize(profileUi.query);
  const used = new Set(state.showcase || []);
  const items = [...state.binder.values()]
    .flatMap((entry) => sortedInventoryItems(entry))
    .filter((item) => !query || normalize(item.card.name).includes(query))
    .sort((a, b) => itemFinalValue(b) - itemFinalValue(a))
    .slice(0, 90);
  const current = state.showcase?.[profileUi.picking];
  return `
    <div class="sc-picker-backdrop" data-sc-close></div>
    <section class="sc-picker" role="dialog" aria-label="Choisir une carte">
      <header><strong>Place #${profileUi.picking + 1}</strong>
        ${current ? `<button type="button" class="ghost-button" data-sc-clear>Retirer</button>` : ""}
        <button type="button" class="ghost-button" data-sc-close>Fermer</button></header>
      <input type="search" class="flip-search" data-sc-search placeholder="Chercher une carte..." value="${escapeAttr(profileUi.query)}" autocomplete="off" />
      <div class="flip-pick-grid">${items.map((item) => `
        <button type="button" class="flip-pick ${used.has(item.uid) ? "is-on" : ""}" data-sc-choose="${item.uid}">
          <span class="mut-pick-art${item.mutation ? ` has-tag mutc-${item.mutation}` : ""}">${thumbImageTag(item.card)}${item.mutation ? mutationBadge(item, { short: true }) : ""}</span>
          <span>${escapeAttr(item.card.name)}</span>
          <small>${psaById(item.psa).label} • ${money(itemFinalValue(item))}</small>
        </button>`).join("") || `<p class="empty">Aucune carte.</p>`}</div>
    </section>`;
}

function setShowcase(index, uid) {
  const next = Array.from({ length: SHOWCASE_SIZE }, (_, i) => state.showcase?.[i] || "");
  const already = next.indexOf(uid);
  if (uid && already >= 0) next[already] = next[index] || "";
  next[index] = uid || "";
  state.showcase = next;
  profileUi.picking = -1;
  profileUi.query = "";
  renderProfile();
  saveGame();
  scheduleAccountSave(4000);
}

document.addEventListener("click", (event) => {
  const view = event.target.closest("#profileBody");
  if (view) {
    const pick = event.target.closest("[data-sc-pick]");
    if (pick) { profileUi.picking = Number(pick.dataset.scPick); return renderProfile(); }
    const choose = event.target.closest("[data-sc-choose]");
    if (choose) return setShowcase(profileUi.picking, choose.dataset.scChoose);
    if (event.target.closest("[data-sc-clear]")) return setShowcase(profileUi.picking, "");
    if (event.target.closest("[data-sc-close]")) { profileUi.picking = -1; return renderProfile(); }
  }
  const row = event.target.closest("[data-board-player]");
  if (row) openPlayerProfile(row.dataset.boardPlayer);
  if (event.target.closest("[data-board-close]")) closePlayerProfile();
  if (event.target.closest("[data-board-refresh]")) loadBoard(true);
});

document.addEventListener("input", (event) => {
  if (!event.target.matches("[data-sc-search]")) return;
  profileUi.query = event.target.value;
  window.clearTimeout(profileUi.searchTimer);
  profileUi.searchTimer = window.setTimeout(() => {
    const grid = document.querySelector(".sc-picker .flip-pick-grid");
    const fresh = document.createElement("div");
    fresh.innerHTML = renderShowcasePicker();
    if (grid) grid.innerHTML = fresh.querySelector(".flip-pick-grid")?.innerHTML || "";
  }, 160);
});

async function loadBoard(force = false) {
  if (profileUi.loading) return;
  if (!force && profileUi.board && Date.now() - profileUi.boardAt < 30000) return renderBoard();
  profileUi.loading = true;
  renderBoard();
  try {
    if (state.account) await uploadAccountSave().catch(() => {});
    profileUi.board = await accountRequest("board");
    profileUi.boardAt = Date.now();
    profileUi.error = "";
  } catch (error) {
    profileUi.error = error.message || "Classement indisponible.";
  } finally {
    profileUi.loading = false;
    renderBoard();
  }
}

function renderBoard() {
  const body = document.getElementById("boardBody");
  if (!body) return;
  // Prestige, puis niveau, puis collection.
  const players = [...(profileUi.board?.players || [])].sort((a, b) => (Number(b.prestige) || 0) - (Number(a.prestige) || 0) || (Number(b.level) || 0) - (Number(a.level) || 0) || (Number(b.rate) || 0) - (Number(a.rate) || 0) || (Number(b.owned) || 0) - (Number(a.owned) || 0) || (Number(b.value) || 0) - (Number(a.value) || 0));
  const me = (state.account?.name || "").toLowerCase();
  body.innerHTML = `
    <header class="pf-head board-head"><div><span class="px-kicker">Classement</span><strong>${players.length} dresseur${players.length > 1 ? "s" : ""} avec un compte</strong></div>
      <button type="button" class="ghost-button" data-board-refresh ${profileUi.loading ? "disabled" : ""}>${profileUi.loading ? "Chargement..." : "Actualiser"}</button></header>
    ${state.account ? "" : `<p class="flip-note">Crée un compte pour apparaître dans le classement.</p>`}
    ${profileUi.error ? `<p class="flip-note">${escapeAttr(profileUi.error)}</p>` : ""}
    <ol class="board-list">${players.map((player, index) => `
      <li><button type="button" class="board-row ${player.name.toLowerCase() === me ? "is-me" : ""} ${index < 3 ? `top-${index + 1}` : ""}" data-board-player="${escapeAttr(player.name)}">
        <span class="board-rank">${index + 1}</span>
        <span class="pf-avatar sm">${escapeAttr(player.name.slice(0, 1).toUpperCase())}</span>
        <span class="board-name"><strong>${escapeAttr(player.name)}</strong><small>Niv. ${player.level}${player.prestige ? ` • Prestige ${player.prestige}` : ""} • ${player.achievements} succès</small></span>
        <span class="board-rate"><b>${Number(player.rate).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} %</b><i class="pf-bar"><i style="width:${Math.min(100, player.rate)}%"></i></i><small>${Number(player.owned).toLocaleString("fr-FR")} cartes</small></span>
      </button></li>`).join("") || (profileUi.loading ? "" : `<p class="empty">Personne pour l'instant.</p>`)}</ol>
    ${profileUi.viewing ? renderPlayerProfile(profileUi.viewing) : ""}`;
}

async function openPlayerProfile(name) {
  profileUi.viewing = { name, loading: true };
  renderBoard();
  try {
    profileUi.viewing = await accountRequest(`profile&name=${encodeURIComponent(name)}`);
  } catch (error) {
    profileUi.viewing = { name, error: error.message };
  }
  renderBoard();
}

function closePlayerProfile() {
  profileUi.viewing = null;
  renderBoard();
}

function renderPlayerProfile(player) {
  const items = Array.from({ length: SHOWCASE_SIZE }, (_, index) => {
    const entry = player.showcase?.[index];
    const card = entry && state.cardsById.get(entry.id);
    return card ? { card, psa: entry.psa, mutation: entry.mutation || "", value: entry.value, uid: `remote-${index}` } : null;
  });
  return `
    <div class="sc-picker-backdrop" data-board-close></div>
    <section class="sc-picker board-profile" role="dialog" aria-label="Profil de ${escapeAttr(player.name)}">
      <header><div class="pf-hero-mini"><span class="pf-avatar">${escapeAttr(player.name.slice(0, 1).toUpperCase())}</span><strong>${escapeAttr(player.name)}</strong></div>
        <button type="button" class="ghost-button" data-board-close>Fermer</button></header>
      ${player.loading ? `<p class="flip-note">Chargement...</p>` : player.error ? `<p class="flip-note">${escapeAttr(player.error)}</p>` : `
        ${profileStatsHtml(player)}
        <header class="pf-head"><div><span class="px-kicker">Vitrine</span><strong>Ses ${SHOWCASE_SIZE} plus belles cartes</strong></div></header>
        <div class="sc-grid">${items.map((item, index) => showcaseSlotHtml(item, index, false)).join("")}</div>`}
    </section>`;
}

/* ===================== Comptes joueurs + sauvegarde cloud ===================== */
// Le compte stocke la sauvegarde complete (compressee) + l'identite Hotel des ventes,
// pour retrouver sa partie sur n'importe quel appareil.

const ACCOUNT_KEY = "tcg-evolutions-account";
const ACCOUNT_API = /github\.io$/i.test(window.location.hostname) || window.location.protocol === "file:"
  ? "https://tcg-evolutions.vercel.app/api/account"
  : "/api/account";
const ACCOUNT_SAVE_DELAY_MS = 20000;

function readAccount() {
  try {
    const raw = JSON.parse(window.localStorage.getItem(ACCOUNT_KEY) || "null");
    if (raw && typeof raw.token === "string" && typeof raw.name === "string") return raw;
  } catch {
    // ignore
  }
  return null;
}

function writeAccount() {
  try {
    if (state.account) window.localStorage.setItem(ACCOUNT_KEY, JSON.stringify(state.account));
    else window.localStorage.removeItem(ACCOUNT_KEY);
  } catch {
    // ignore
  }
}

async function accountRequest(action, { method = "GET", body } = {}) {
  const headers = {};
  if (state.account?.token) headers.Authorization = `Bearer ${state.account.token}`;
  if (body) headers["Content-Type"] = "application/json";
  let response;
  try {
    response = await fetch(`${ACCOUNT_API}?action=${action}`, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: "no-store", keepalive: Boolean(body) && JSON.stringify(body).length < 60000 });
  } catch {
    const failure = new Error("Serveur injoignable, vérifie ta connexion.");
    failure.network = true;
    throw failure;
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const failure = new Error(data.error || `Erreur ${response.status}`);
    failure.status = response.status;
    failure.restored = Boolean(data.restored);
    throw failure;
  }
  applyForcedSeason(data.season, data.name);
  return data;
}

function localSaveSeason() {
  try { return Number(JSON.parse(window.localStorage.getItem(SAVE_KEY) || "null")?.season) || 0; } catch { return 0; }
}

// Le serveur dit quelle saison impose CE compte (data.name = le compte de la reponse, pas forcement celui
// deja enregistre sur l'appareil: a la connexion, c'est le nouveau compte). Avant, la saison etait notee
// sous le nom du compte precedent, qui voyait ensuite sa partie effacee ("Nouvelle saison").
function applyForcedSeason(season, name) {
  const id = String(name || "").trim().toLowerCase();
  if (!id || !season) return;
  const wanted = Number(season) || 0;
  const key = `${FORCED_SEASON_KEY}:${id}`;
  try {
    if (wanted <= SAVE_SEASON) {
      window.localStorage.removeItem(key); // corrige une saison notee par erreur
      return;
    }
    if (Number(window.localStorage.getItem(key)) === wanted) return;
    window.localStorage.setItem(key, String(wanted));
  } catch {
    return;
  }
  // Compte deja connecte sur cet appareil et partie locale d'une saison plus ancienne: on recharge celle du compte.
  const current = String(state.account?.name || "").toLowerCase();
  if (current !== id || localSaveSeason() >= wanted) return;
  try {
    const raw = window.localStorage.getItem(SAVE_KEY);
    if (raw) window.localStorage.setItem(`${SAVE_KEY}-season${localSaveSeason() || 1}`, raw);
    window.localStorage.removeItem(SAVE_KEY);
    window.localStorage.removeItem(LEGACY_SAVE_KEY);
  } catch {
    // stockage indisponible
  }
  state.dormant = true;
  window.clearTimeout(state.saveTimer);
  window.clearTimeout(state.accountSaveTimer);
  if (state.account) state.account.syncedAt = 0;
  writeAccount();
  window.location.reload();
}

async function gzipText(text) {
  if (!window.CompressionStream) return `raw:${text}`;
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  const buffer = new Uint8Array(await new Response(stream).arrayBuffer());
  let binary = "";
  for (let i = 0; i < buffer.length; i += 0x8000) binary += String.fromCharCode(...buffer.subarray(i, i + 0x8000));
  return `gz:${btoa(binary)}`;
}

async function gunzipText(data) {
  if (data.startsWith("raw:")) return data.slice(4);
  if (!data.startsWith("gz:")) throw new Error("Format de sauvegarde inconnu.");
  const binary = atob(data.slice(3));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}

async function accountPayload() {
  const raw = window.localStorage.getItem(SAVE_KEY) || "";
  return gzipText(JSON.stringify({ v: 1, save: raw, player: state.player }));
}

function scheduleAccountSave(delay = ACCOUNT_SAVE_DELAY_MS) {
  if (!state.account || state.dormant) return;
  state.account.dirty = true;
  writeAccount();
  if (state.accountSaveTimer) return;
  state.accountSaveTimer = window.setTimeout(() => {
    state.accountSaveTimer = null;
    uploadAccountSave().catch(() => {});
  }, delay);
}

async function uploadAccountSave({ force = false } = {}) {
  if (!state.account || state.dormant || state.accountUploading) return;
  // Sauvegarde locale trafiquee: on n'ecrase pas la vraie partie du compte avec une partie vide.
  if (state.saveTampered && !force) return;
  window.clearTimeout(state.accountSaveTimer);
  state.accountSaveTimer = null;
  state.accountUploading = true;
  setAccountStatus("saving");
  try {
    const data = await accountPayload();
    const result = await accountRequest("save", { method: "POST", body: { data, savedAt: Date.now(), force, season: requiredSeason(), profile: publicProfile(), basedOn: state.account.syncedAt || 0 } });
    state.account.syncedAt = result.savedAt;
    state.account.dirty = false;
    writeAccount();
    setAccountStatus("saved");
  } catch (error) {
    if (error.status === 401) return accountExpired();
    // Partie restauree par l'admin sur le compte: on la recharge directement (jamais l'inverse).
    if (error.status === 409 && error.restored) return downloadAccountSave();
    if (error.status === 409) return promptAccountConflict();
    setAccountStatus("error", error.message);
    // Serveur qui freine (trop d'envois / anti-triche): on ne martele pas, on reessaie seul dans ~1 min.
    if (error.status === 429) {
      window.clearTimeout(state.accountSaveTimer);
      state.accountSaveTimer = window.setTimeout(() => uploadAccountSave().catch(() => {}), 65000);
    }
    throw error;
  } finally {
    state.accountUploading = false;
    if (state.accountResave) {
      state.accountResave = false;
      window.setTimeout(() => uploadAccountSave().catch(() => {}), 1500);
    }
  }
}

async function downloadAccountSave() {
  const result = await accountRequest("load");
  if (!result.save?.data) throw new Error("Aucune sauvegarde sur ce compte.");
  const decoded = JSON.parse(await gunzipText(result.save.data));
  // On coupe toutes les sauvegardes locales avant d'ecrire la partie du compte, puis on recharge.
  state.dormant = true;
  window.clearTimeout(state.saveTimer);
  window.clearTimeout(state.accountSaveTimer);
  const previous = window.localStorage.getItem(SAVE_KEY);
  // Une seule copie de la partie de l'appareil (avant: une de plus a chaque chargement, jusqu'a saturer le stockage).
  try { pruneSaveCopies(); } catch { /* ignore */ }
  if (previous) {
    try {
      window.localStorage.setItem(`${SAVE_KEY}-backup-${Date.now()}`, previous);
    } catch {
      // ignore
    }
  }
  if (decoded.save) {
    try {
      writeSignedSave(decoded.save);
    } catch {
      // Toujours trop gros avec la copie: on la jette aussi, la partie du compte passe avant.
      try {
        pruneSaveCopies();
        writeSignedSave(decoded.save);
      } catch {
        // Rien a faire: on ne laisse pas le jeu fige, on explique.
        state.dormant = false;
        if (previous) try { writeSignedSave(previous); } catch { /* ignore */ }
        throw new Error("Le stockage de ce navigateur est plein : impossible de charger la partie. Vide les données du site (paramètres du navigateur) puis reconnecte-toi.");
      }
    }
  }
  if (decoded.player?.id && decoded.player?.key) window.localStorage.setItem(PLAYER_KEY, JSON.stringify(decoded.player));
  state.account.syncedAt = result.save.savedAt;
  state.account.dirty = false;
  writeAccount();
  window.location.reload();
}

function setAccountStatus(status, message = "") {
  state.accountStatus = status;
  state.accountStatusMessage = message;
  renderAccountChip();
}

/* ----- Compte admin: uniquement sur le serveur local (localhost), pour tout tester ----- */
function isAdminAccount() {
  return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname) && String(state.account?.name || "").toLowerCase() === "admin";
}

// Codes de test: uniquement le compte admin en local. En ligne, rien (les modifs passent par admin.js cote serveur).
function isCodeAdmin() {
  return isAdminAccount();
}
const ADMIN_CODES = {
  PRESTIGE4: "Passer au Prestige 4",
  "PRESTIGE+": "Prestige +1",
  "PRESTIGE-": "Prestige −1",
  ARGENT: "+10 000 000 €",
  NIVEAU75: "Niveau 75",
  CARTES: "+108 cartes (dont mutées)",
  EXPEDITIONS: "Finir toutes les expéditions en cours",
  MUTATIONS: "Finir toutes les mutations en cours"
};
function runAdminCode(raw) {
  const code = String(raw || "").trim().toUpperCase().replace(/\s+/g, "");
  if (!isCodeAdmin() || !state.data) return showToast("<strong>Code</strong><span>Codes réservés au compte admin.</span>");
  if (!ADMIN_CODES[code]) return showToast(`<strong>Code inconnu</strong><span>${escapeAttr(code || "(vide)")}</span>`);
  if (code === "PRESTIGE4") state.prestige = Math.max(state.prestige || 0, 4);
  if (code === "PRESTIGE+") state.prestige = Math.min(PRESTIGE_MAX, (state.prestige || 0) + 1);
  if (code === "PRESTIGE-") state.prestige = Math.max(0, (state.prestige || 0) - 1);
  if (code === "ARGENT") addCoins(10_000_000);
  if (code === "NIVEAU75") adminSetLevel(maxLevelCap());
  if (code === "CARTES") adminGiveCards();
  if (code === "EXPEDITIONS") (state.dungeons || []).forEach((run) => { if (run) run.endsAt = Math.min(run.endsAt, Date.now()); });
  if (code === "MUTATIONS") (state.mutationLabs || []).forEach((lab) => { if (lab.itemUid && lab.endsAt) lab.endsAt = Date.now(); });
  ensureMutationLabs();
  touchBinder();
  renderAll();
  updatePrestigeTabs();
  tickDungeons();
  if (activeView() === "dungeon") renderDungeons();
  flushSave();
  showToast(`<strong>Code ${escapeAttr(code)}</strong><span>${ADMIN_CODES[code]} : fait.</span>`, { kind: "level" });
}

function adminGiveCards() {
  const cards = playableCards().filter((card) => cardValue(card) > 0).sort((a, b) => cardValue(b) - cardValue(a));
  cards.slice(0, 48).forEach((card, index) => addToBinder({ card, psa: "psa10", mutation: index < MUTATIONS.length * 2 ? MUTATIONS[index % MUTATIONS.length].id : undefined }));
  for (let i = 0; i < 60; i += 1) {
    const card = cards[48 + Math.floor(Math.random() * Math.max(1, cards.length - 48))];
    if (card) addToBinder({ card, psa: PSA_GRADES[Math.floor(Math.random() * PSA_GRADES.length)].id });
  }
}

function adminSetLevel(level) {
  state.xp = xpForLevel(Math.max(1, Math.min(maxLevelCap(), level)));
  syncLevelFromXp();
  state.rewardedLevel = state.level; // pas de recompenses d'argent pour les niveaux donnes par l'admin
}

function adminMaxOut() {
  if (!state.data) return;
  try {
    const previous = window.localStorage.getItem(SAVE_KEY);
    if (previous && !window.localStorage.getItem(`${SAVE_KEY}-backup-before-admin`)) window.localStorage.setItem(`${SAVE_KEY}-backup-before-admin`, previous);
  } catch {
    // stockage plein: tant pis pour la copie
  }
  state.coins = 100_000_000;
  state.prestige = PRESTIGE_MAX;
  adminSetLevel(maxLevelCap());
  state.incubatorSlots = MAX_INCUBATORS;
  state.sleeves = normalizeSleeves(state.sleeves || []);
  ECONOMY_UPGRADES.forEach((upgrade) => state.economyUpgradeLevels.set(upgrade.id, economyMaxLevel(upgrade.id)));
  ensureMutationLabs();
  adminGiveCards();
  window.localStorage.setItem("tcg-admin-maxed", "1");
  renderAll();
  updatePrestigeTabs();
  flushSave();
  showToast(`<strong>Compte admin maxé</strong><span>100 M €, niveau ${state.level}, prestige ${state.prestige}, mutations et incubateurs débloqués.</span>`, { kind: "level", duration: 6000 });
}

function renderAdminPanel() {
  let panel = document.getElementById("adminPanel");
  if (!isCodeAdmin()) {
    panel?.remove();
    return;
  }
  if (isAdminAccount() && state.data && !window.localStorage.getItem("tcg-admin-maxed") && !renderAdminPanel.pending) {
    renderAdminPanel.pending = true;
    window.setTimeout(adminMaxOut, 0);
  }
  if (panel) return;
  panel = document.createElement("details");
  panel.id = "adminPanel";
  panel.className = "admin-panel";
  panel.innerHTML = `
    <summary>🛠 Admin</summary>
    <div class="admin-actions">
      <button type="button" data-admin="max">Tout maxer</button>
      <button type="button" data-admin="money">+1 M €</button>
      <button type="button" data-admin="level">+10 niveaux</button>
      <button type="button" data-admin="level100">Niveau ${maxLevelCap()}</button>
      <button type="button" data-admin="prestige-">Prestige −1</button>
      <button type="button" data-admin="prestige+">Prestige +1</button>
      <button type="button" data-admin="cards">+108 cartes (mutées)</button>
      <button type="button" data-admin="labs">Finir les mutations</button>
      <button type="button" data-admin="crash">Remettre 0 €</button>
    </div>
    <form class="admin-code" data-admin-code>
      <input type="text" name="code" placeholder="Code (ex. PRESTIGE4)" autocomplete="off" autocapitalize="characters" spellcheck="false" />
      <button type="submit">OK</button>
    </form>
    <small class="admin-code-list">${Object.entries(ADMIN_CODES).map(([code, label]) => `<b>${code}</b> ${label}`).join("<br>")}</small>`;
  document.body.appendChild(panel);
  panel.addEventListener("submit", (event) => {
    event.preventDefault();
    const input = event.target.querySelector("input[name=code]");
    runAdminCode(input?.value);
    if (input) input.value = "";
  });
  panel.addEventListener("click", (event) => {
    const action = event.target.closest("[data-admin]")?.dataset.admin;
    if (!action || !state.data) return;
    if (action === "max") return adminMaxOut();
    if (action === "money") addCoins(1_000_000);
    if (action === "crash") state.coins = 0;
    if (action === "level") adminSetLevel(state.level + 10);
    if (action === "level100") adminSetLevel(maxLevelCap());
    if (action === "prestige-") state.prestige = Math.max(0, (state.prestige || 0) - 1);
    if (action === "prestige+") state.prestige = Math.min(PRESTIGE_MAX, (state.prestige || 0) + 1);
    if (action === "cards") adminGiveCards();
    if (action === "labs") (state.mutationLabs || []).forEach((lab) => { if (lab.itemUid && lab.endsAt) lab.endsAt = Date.now(); });
    if (action.startsWith("prestige")) ensureMutationLabs();
    renderAll();
    updatePrestigeTabs();
    saveGame();
    showToast(`<strong>Admin</strong><span>Fait : ${escapeAttr(event.target.textContent)}</span>`);
  });
}

function renderAccountChip() {
  renderAdminPanel();
  const chip = document.getElementById("accountButton");
  if (!chip) return;
  if (!state.account) {
    chip.className = "account-chip is-guest";
    chip.innerHTML = `${icon("user")}<span><b>Créer un compte</b><small>Sauvegarde ta partie en ligne</small></span>`;
    return;
  }
  const labels = {
    saving: "Sauvegarde...",
    saved: "Partie sauvegardée",
    error: "Sauvegarde en attente",
    idle: state.account.dirty ? "Modifs à sauvegarder" : "Partie sauvegardée"
  };
  chip.className = `account-chip is-${state.accountStatus || "idle"}`;
  chip.innerHTML = `${icon("user")}<span><b>${escapeAttr(state.account.name)}</b><small>${labels[state.accountStatus || "idle"]}</small></span><i class="account-dot"></i>`;
}

// Bouton "Sauvegarder": force la sauvegarde locale + l'envoi sur le compte, et dit clairement si ca rate.
async function manualSave() {
  const button = document.getElementById("saveButton");
  if (!state.account) return openAccountModal("register");
  if (state.manualSaving) return;
  state.manualSaving = true;
  button?.classList.add("is-saving");
  try {
    flushSave();
    if (state.saveTampered) throw new Error("Partie locale invalide : recharge la page pour récupérer celle du compte.");
    for (let i = 0; i < 40 && state.accountUploading; i += 1) await new Promise((r) => window.setTimeout(r, 250));
    state.account.dirty = true;
    await uploadAccountSave();
    if (!state.account) return;
    if (state.account.dirty) throw new Error(state.accountStatusMessage || "Le serveur n'a pas confirmé la sauvegarde.");
    const local = state.localSaveError ? ` (copie locale impossible : ${state.localSaveError})` : "";
    showToast(`<strong>Partie sauvegardée</strong><span>Envoyée sur le compte ${escapeAttr(state.account.name)}${escapeAttr(local)}.</span>`);
  } catch (error) {
    showToast(`<strong>Sauvegarde ratée</strong><span>${escapeAttr(error?.message || "Erreur réseau")} — réessaie dans un instant.</span>`);
  } finally {
    state.manualSaving = false;
    button?.classList.remove("is-saving");
  }
}

function accountExpired() {
  state.account = null;
  writeAccount();
  renderAccountChip();
  showToast("<strong>Session expirée</strong><span>Reconnecte-toi pour continuer à jouer.</span>");
  openAccountGate("login");
}

function openAccountModal(mode = "login") {
  const modal = document.getElementById("accountModal");
  if (!modal) return;
  state.accountMode = mode;
  renderAccountModal();
  modal.classList.remove("hidden");
  window.setTimeout(() => modal.querySelector("input")?.focus(), 60);
}

// Compte obligatoire: sans compte connecte, la fenetre reste ouverte et bloque le jeu.
function closeAccountModal() {
  if (!state.account) return openAccountGate();
  const modal = document.getElementById("accountModal");
  modal?.classList.add("hidden");
  modal?.classList.remove("is-gate");
}

function openAccountGate(mode) {
  const modal = document.getElementById("accountModal");
  if (!modal) return;
  modal.classList.add("is-gate");
  if (modal.classList.contains("hidden")) openAccountModal(mode || state.accountMode || "register");
}

function renderAccountModal(message = "") {
  const body = document.getElementById("accountModalBody");
  if (!body) return;
  if (state.account) {
    body.innerHTML = `
      <div class="account-profile">
        <span class="account-avatar">${escapeAttr(state.account.name.slice(0, 1).toUpperCase())}</span>
        <div>
          <strong>${escapeAttr(state.account.name)}</strong>
          <small>${state.account.syncedAt ? `Dernière sauvegarde : ${new Date(state.account.syncedAt).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}` : "Pas encore sauvegardé"}</small>
        </div>
      </div>
      <p class="account-hint">Ta partie est envoyée automatiquement sur ton compte. Connecte-toi avec le même pseudo sur un autre appareil pour la retrouver.</p>
      <div class="account-actions">
        <button type="button" class="primary-button" data-account-action="save">Sauvegarder maintenant</button>
        <button type="button" class="ghost-button" data-account-action="logout">Se déconnecter</button>
      </div>
      ${message ? `<p class="account-message">${escapeAttr(message)}</p>` : ""}
    `;
    return;
  }
  const register = state.accountMode === "register";
  body.innerHTML = `
    <p class="account-gate-note">Un compte est obligatoire pour jouer. Crée-le en 10 secondes : ta partie actuelle est gardée dessus.</p>
    <div class="account-switch" role="tablist">
      <button type="button" class="${register ? "" : "active"}" data-account-mode="login">Connexion</button>
      <button type="button" class="${register ? "active" : ""}" data-account-mode="register">Créer un compte</button>
    </div>
    <form id="accountForm" class="account-form" autocomplete="on">
      <label>Pseudo<input name="name" type="text" minlength="3" maxlength="20" autocomplete="username" required placeholder="ex. Sacha_42" /></label>
      <label>Mot de passe<input name="password" type="password" minlength="6" maxlength="128" autocomplete="${register ? "new-password" : "current-password"}" required placeholder="6 caractères minimum" /></label>
      <button type="submit" class="primary-button">${register ? "Créer mon compte" : "Se connecter"}</button>
      <p class="account-hint">${register ? "Ta partie actuelle sera enregistrée sur ce compte." : "Ta partie sauvegardée sur le compte sera chargée."}</p>
      ${message ? `<p class="account-message">${escapeAttr(message)}</p>` : ""}
    </form>
  `;
}

async function submitAccountForm(form) {
  const name = form.elements.name.value.trim();
  const password = form.elements.password.value;
  const register = state.accountMode === "register";
  const button = form.querySelector("button[type=submit]");
  button.disabled = true;
  button.textContent = "Patiente...";
  try {
    const result = await accountRequest(register ? "register" : "login", { method: "POST", body: { name, password } });
    state.account = { name: result.name, token: result.token, syncedAt: 0, dirty: false };
    writeAccount();
    renderAccountChip();
    if (result.hasSave) {
      renderAccountChoice(result, { allowKeep: (Number(result.season) || 0) <= Math.max(SAVE_SEASON, localSaveSeason()) });
    } else {
      await uploadAccountSave({ force: true });
      closeAccountModal();
      showToast(`<strong>Compte prêt</strong><span>Bienvenue ${escapeAttr(result.name)} ! Ta partie est sauvegardée en ligne.</span>`, { kind: "income" });
    }
  } catch (error) {
    renderAccountModal(error.message);
    const again = document.getElementById("accountForm");
    if (again) again.elements.name.value = name;
  }
}

function renderAccountChoice(result, { allowKeep = true } = {}) {
  const body = document.getElementById("accountModalBody");
  if (!body) return;
  body.innerHTML = `
    <div class="account-profile">
      <span class="account-avatar">${escapeAttr(result.name.slice(0, 1).toUpperCase())}</span>
      <div>
        <strong>Connecté : ${escapeAttr(result.name)}</strong>
        <small>Sauvegarde du ${new Date(result.savedAt).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}</small>
      </div>
    </div>
    <p class="account-hint">Ce compte a déjà une partie. Laquelle veux-tu garder ?</p>
    <div class="account-actions is-stacked">
      <button type="button" class="primary-button" data-account-action="load">Charger la partie du compte</button>
      ${allowKeep ? '<button type="button" class="ghost-button" data-account-action="overwrite">Garder ma partie actuelle (remplace celle du compte)</button>' : ""}
    </div>
  `;
}

function promptAccountConflict() {
  setAccountStatus("error", "Sauvegarde plus récente sur le compte");
  openAccountModal();
  renderAccountChoice({ name: state.account.name, savedAt: Date.now() });
}

async function initAccount() {
  state.account = readAccount();
  renderAccountChip();
  document.getElementById("accountButton")?.addEventListener("click", () => openAccountModal(state.account ? "login" : "register"));
  const saveButton = document.getElementById("saveButton");
  if (saveButton) {
    saveButton.innerHTML = `${icon("save")}<span>Sauvegarder</span>`;
    saveButton.addEventListener("click", () => manualSave());
  }
  document.getElementById("closeAccountModal")?.addEventListener("click", closeAccountModal);
  document.getElementById("accountModal")?.addEventListener("click", async (event) => {
    if (event.target.id === "accountModal") return closeAccountModal();
    const mode = event.target.closest("[data-account-mode]");
    if (mode) {
      state.accountMode = mode.dataset.accountMode;
      renderAccountModal();
      return;
    }
    const action = event.target.closest("[data-account-action]")?.dataset.accountAction;
    if (!action) return;
    try {
      if (action === "load") {
        const loadButton = event.target.closest("[data-account-action]");
        if (loadButton) { loadButton.disabled = true; loadButton.textContent = "Chargement de la partie..."; }
        await downloadAccountSave();
      }
      if (action === "save") {
        await manualSave();
        if (state.account && !state.account.dirty) renderAccountModal();
      }
      if (action === "overwrite") {
        flushSave();
        await uploadAccountSave({ force: true });
        renderAccountModal("");
        closeAccountModal();
      }
      if (action === "logout") {
        if (state.account.dirty) await uploadAccountSave().catch(() => {});
        await accountRequest("logout", { method: "POST", body: {} }).catch(() => {});
        state.account = null;
        writeAccount();
        renderAccountChip();
        state.accountMode = "login";
        renderAccountModal();
        closeAccountModal();
        showToast("<strong>Déconnecté</strong><span>Reconnecte-toi pour rejouer.</span>");
      }
    } catch (error) {
      renderAccountModal(error.message);
    }
  });
  document.getElementById("accountModal")?.addEventListener("submit", (event) => {
    event.preventDefault();
    submitAccountForm(event.target);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && state.account?.dirty) {
      flushSave();
      uploadAccountSave().catch(() => {});
    }
  });
  if (!state.account) return openAccountGate("register");
  // Une partie plus recente existe sur le compte (autre appareil) ?
  try {
    const me = await accountRequest("me");
    // Partie modifiee depuis la page admin: on la recharge toujours.
    if (me.adminAt && me.adminAt > (state.account.syncedAt || 0)) return downloadAccountSave();
    if (me.hasSave && me.savedAt > (state.account.syncedAt || 0) + 2000) {
      if (!state.account.dirty) return downloadAccountSave();
      openAccountModal();
      renderAccountChoice({ name: me.name, savedAt: me.savedAt });
    } else if (!me.hasSave || state.account.dirty) {
      scheduleAccountSave(3000);
    }
    setAccountStatus("idle");
  } catch (error) {
    if (error.status === 401) accountExpired();
  }
}

/* ===================== Hotel des ventes (facon WoW, serveur Vercel + Redis) ===================== */

const AH_API = /github\.io$/i.test(window.location.hostname) || window.location.protocol === "file:"
  ? "https://tcg-evolutions.vercel.app/api/ah"
  : "/api/ah";
const AH_FALLBACK_API = "https://tcg-evolutions.vercel.app/api/ah";
const AH_CUT = 0.05;
const AH_DURATIONS = [
  { hours: 12, label: "12 h", depositFactor: 1 },
  { hours: 24, label: "24 h", depositFactor: 2 },
  { hours: 48, label: "48 h", depositFactor: 4 }
];
const AH_DEPOSIT_RATE = 0.015;
const AH_BID_STEP = 0.05;
// Prix libre a l'HDV: plus de fourchette 50-200 % autour de la cote.
const AH_PRICE_MAX = 1e9;

function ahPriceBounds(item) {
  const ref = Math.round(itemFinalValue(item) * 100) / 100;
  return {
    ref,
    lo: 0.01,
    hi: AH_PRICE_MAX
  };
}
let ahApiBase = AH_API;

function loadAhSave(raw = {}, legacyMarket = null) {
  const ah = state.ah;
  ah.appliedMail = Array.isArray(raw?.appliedMail) ? raw.appliedMail.slice(-500) : [];
  ah.paid = raw?.paid && typeof raw.paid === "object" ? raw.paid : {};
  ah.pendingPosts = Array.isArray(raw?.pendingPosts) ? raw.pendingPosts.slice(0, 40) : [];
  ah.sellHours = [12, 24, 48].includes(raw?.sellHours) ? raw.sellHours : 24;
  // Ancien marche P2P: on rend les cartes qui etaient en vente et l'argent bloque.
  (legacyMarket?.listings || []).forEach((listing) => {
    const card = state.cardsById.get(listing?.cardId);
    if (card) addToBinder({ card, psa: psaById(listing.psa).id, finish: listing.finish });
  });
  (legacyMarket?.pending || []).forEach((entry) => addCoins(Number(entry?.listing?.price) || 0));
}

function ahSavePayload() {
  return {
    appliedMail: state.ah.appliedMail.slice(-500),
    paid: state.ah.paid,
    pendingPosts: state.ah.pendingPosts,
    sellHours: state.ah.sellHours
  };
}

async function ahRequest(action, { method = "GET", body, query = "" } = {}) {
  const headers = { "X-Player-Id": state.player.id, "X-Player-Key": state.player.key };
  if (body) headers["Content-Type"] = "application/json";
  const url = `${ahApiBase}?action=${action}${query}`;
  let response;
  try {
    response = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: "no-store" });
  } catch (error) {
    if (ahApiBase !== AH_FALLBACK_API && !/vercel\.app$/i.test(window.location.hostname)) {
      ahApiBase = AH_FALLBACK_API;
      return ahRequest(action, { method, body, query });
    }
    const failure = new Error("Hôtel des ventes injoignable.");
    failure.network = true;
    throw failure;
  }
  if (response.status === 404 && ahApiBase !== AH_FALLBACK_API && !/vercel\.app$/i.test(window.location.hostname)) {
    ahApiBase = AH_FALLBACK_API;
    return ahRequest(action, { method, body, query });
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const failure = new Error(data.error || `Erreur ${response.status}`);
    failure.status = response.status;
    throw failure;
  }
  return data;
}

function ahNow() {
  return Date.now() + (state.ah.serverOffset || 0);
}

function ahTimeLeft(expiresAt) {
  const ms = Math.max(0, expiresAt - ahNow());
  const minutes = Math.floor(ms / 60000);
  const label = ms < 30 * 60000 ? "Court" : ms < 2 * 3600000 ? "Moyen" : ms < 12 * 3600000 ? "Long" : "Très long";
  const exact = minutes >= 60 ? `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")}` : `${Math.max(0, minutes)} min`;
  const tone = ms < 30 * 60000 ? "short" : ms < 2 * 3600000 ? "medium" : ms < 12 * 3600000 ? "long" : "verylong";
  return { label, exact, tone };
}

function ahMinBid(listing) {
  if (!listing.b) return Math.round(listing.sb * 100) / 100;
  return Math.round(Math.max(listing.b + 0.01, listing.b * (1 + AH_BID_STEP)) * 100) / 100;
}

function ahDeposit(item, hours) {
  const factor = AH_DURATIONS.find((entry) => entry.hours === hours)?.depositFactor || 1;
  return Math.max(0.01, Math.round(quickSellValue(item) * AH_DEPOSIT_RATE * factor * 100) / 100);
}

function ahMarketPrice(cardId, psa) {
  const sales = state.ah.history.get(`${cardId}:${psa}`);
  const prices = (sales || []).map((sale) => sale.price).sort((a, b) => a - b);
  if (!prices.length) return 0;
  return prices[Math.floor(prices.length / 2)];
}

async function loadAhHistory(cardId, psa) {
  const key = `${cardId}:${psa}`;
  if (state.ah.history.has(key)) return state.ah.history.get(key);
  state.ah.history.set(key, []);
  try {
    const data = await ahRequest("history", { query: `&cardId=${encodeURIComponent(cardId)}&psa=${encodeURIComponent(psa)}` });
    state.ah.history.set(key, data.sales || []);
  } catch {
    state.ah.history.delete(key);
  }
  return state.ah.history.get(key) || [];
}

async function refreshAh(options = {}) {
  if (state.dormant) return;
  const ah = state.ah;
  const jobs = [];
  if (options.browse && Date.now() - ah.lastBrowse > 2500) {
    ah.lastBrowse = Date.now();
    jobs.push(ahRequest("browse").then((data) => {
      ah.serverOffset = (Number(data.now) || Date.now()) - Date.now();
      ah.listings = Array.isArray(data.listings) ? data.listings : [];
      ah.recent = Array.isArray(data.recent) ? data.recent : [];
      ah.recent.forEach((sale) => {
        const key = `${sale.c}:${sale.p}`;
        if (!ah.history.has(key)) ah.history.set(key, []);
      });
    }));
  }
  if (options.mine && Date.now() - ah.lastMine > 2500) {
    ah.lastMine = Date.now();
    jobs.push(ahRequest("mine").then(applyAhMine));
  }
  if (!jobs.length) return;
  try {
    await Promise.all(jobs);
    ah.online = true;
  } catch (error) {
    ah.online = false;
    if (activeView() === "market") setAhMessage(error.message);
  }
  if (activeView() === "market") scheduleAhRender();
  renderAhBadge();
}

// Courrier: on applique chaque lettre une seule fois (ids memorises), on sauvegarde, puis on accuse reception.
async function applyAhMine(data) {
  const ah = state.ah;
  ah.serverOffset = (Number(data.now) || Date.now()) - Date.now();
  ah.selling = data.selling || [];
  ah.bidding = data.bidding || [];
  ah.mail = data.mail || [];
  reconcilePendingPosts();
  const applied = new Set(ah.appliedMail);
  const fresh = ah.mail.filter((mail) => mail?.id && !applied.has(mail.id));
  if (!fresh.length) return;
  const notes = [];
  fresh.forEach((mail) => {
    const card = state.cardsById.get(mail.cardId);
    const name = card?.name || "Carte";
    const grade = psaById(mail.psa).label;
    if (mail.kind === "sold" || mail.kind === "won") state.tradesCompleted += 1;
    if (mail.kind === "sold") {
      addCoins(mail.gold);
      notes.push(`<b>Vendu</b> ${escapeAttr(name)} ${grade} à ${escapeAttr(mail.to || "un joueur")} • +${creditMoney(mail.gold)}`);
    } else if (mail.kind === "won") {
      if (card) addToBinder({ card, psa: psaById(mail.psa).id, finish: mail.finish, mutation: mail.mutation });
      // Securite: si le paiement local n'a pas ete enregistre (coupure reseau), on le prend maintenant.
      if (mail.listing && ah.paid[mail.listing] !== undefined) delete ah.paid[mail.listing];
      else addCoins(-mail.price);
      notes.push(`<b>${mail.how === "auction" ? "Enchère gagnée" : "Achat"}</b> ${escapeAttr(name)} ${grade} • dans ton inventaire`);
    } else if (mail.kind === "outbid") {
      // Rembourse seulement ce qu'on a vraiment paye (evite de creer de l'argent).
      if (mail.listing && ah.paid[mail.listing] !== undefined) {
        addCoins(mail.gold);
        delete ah.paid[mail.listing];
      }
      notes.push(`<b>Surenchéri</b> sur ${escapeAttr(name)} ${grade} • ${creditMoney(mail.gold)} remboursés`);
    } else if (mail.kind === "flip") {
      (Array.isArray(mail.cards) ? mail.cards : []).forEach((entry) => {
        const won = state.cardsById.get(entry?.cardId);
        if (won) addToBinder({ card: won, psa: psaById(entry.psa).id, finish: entry.finish === "reverse" ? "reverse" : "normal", mutation: entry.mutation });
      });
      notes.push(`<b>Combat</b> ${escapeAttr(mail.note || "Cartes reçues")}`);
    } else if (mail.kind === "loto") {
      const prize = lotoPrize(mail.seed, Number(mail.round) || Infinity);
      if (prize) addToBinder({ card: prize.card, psa: psaById(prize.psa).id, finish: prize.finish, mutation: prize.mutation });
      notes.push(`<b>Loto gagné</b> ${escapeAttr(prize?.card.name || "Carte")} ${prize ? psaById(prize.psa).label : ""}${prize?.mutation ? ` ${mutationById(prize.mutation).label}` : ""} • dans ton inventaire`);
    } else if (mail.kind === "duel") {
      if (mail.duel) settleDuel(mail.duel);
    } else if (mail.kind === "flipinfo") {
      notes.push(`<b>Combat</b> ${escapeAttr(mail.note || "")}`);
    } else if (mail.kind === "expired" || mail.kind === "cancelled") {
      if (card) addToBinder({ card, psa: psaById(mail.psa).id, finish: mail.finish, mutation: mail.mutation });
      notes.push(`<b>${mail.kind === "expired" ? "Invendu" : "Annulé"}</b> ${escapeAttr(name)} ${grade} • rendu dans ton inventaire`);
    }
    applied.add(mail.id);
  });
  ah.appliedMail = [...applied].slice(-500);
  touchBinder();
  flushSave();
  renderCoins();
  notes.slice(0, 4).forEach((note, index) => window.setTimeout(() => showToast(`<strong>Courrier</strong><span>${note}</span>`, { kind: "income" }), index * 350));
  ahRequest("ack", { method: "POST", body: { ids: fresh.map((mail) => mail.id) } }).catch(() => {});
}

function reconcilePendingPosts() {
  const ah = state.ah;
  if (!ah.pendingPosts.length) return;
  const nonces = new Set(ah.selling.map((listing) => listing.k).filter(Boolean));
  ah.pendingPosts = ah.pendingPosts.filter((pending) => {
    if (nonces.has(pending.nonce)) return false;
    if (Date.now() - pending.at < 30000) return true;
    const card = state.cardsById.get(pending.cardId);
    if (card) addToBinder({ card, psa: pending.psa, finish: pending.finish, mutation: pending.mutation });
    addCoins(pending.deposit);
    return false;
  });
}

async function ahPost(uid) {
  const item = findInventoryItem(uid);
  if (!item) return setAhMessage("Carte introuvable.");
  if (isItemLocked(uid)) return setAhMessage("Cette carte est dans un incubateur.");
  if (state.tradeSelected.includes(uid)) return setAhMessage("Cette carte est dans une offre de trade.");
  const form = ui.marketBody;
  const startBid = parseAhPrice(form.querySelector("[data-ah-start]")?.value);
  const buyoutRaw = String(form.querySelector("[data-ah-buyout]")?.value || "").trim();
  const buyout = buyoutRaw ? parseAhPrice(buyoutRaw) : 0;
  if (!(buyout >= 0)) return setAhMessage("Prix d'achat immédiat invalide.");
  const hours = state.ah.sellHours;
  const deposit = ahDeposit(item, hours);
  const bounds = ahPriceBounds(item);
  if (!(startBid >= 0.01)) return setAhMessage("Mise à prix invalide.");
  if (startBid > bounds.hi || buyout > bounds.hi) return setAhMessage("Prix trop élevé.");
  if (buyout && buyout < startBid) return setAhMessage("L'achat immédiat doit être au moins égal à la mise à prix.");
  if (state.coins < deposit) return setAhMessage(`Il faut ${creditMoney(deposit)} de dépôt.`);
  const nonce = randomId("n-");
  const pending = { nonce, cardId: item.card.id, psa: psaById(item.psa).id, finish: item.finish, mutation: item.mutation || "", deposit, at: Date.now() };
  removeItemsByUid(state.binder.get(item.card.id), new Set([uid]));
  addCoins(-deposit);
  state.ah.pendingPosts.push(pending);
  state.ah.sellUid = ""; state.ah.priceDraft = null;
  flushSave();
  renderCoins();
  setAhMessage("Mise en vente...");
  renderAh();
  try {
    await ahRequest("post", { method: "POST", body: { cardId: item.card.id, psa: pending.psa, finish: item.finish, mutation: item.mutation || "", startBid, buyout, hours, deposit, ref: bounds.ref, nonce, name: playerName() } });
    state.ah.pendingPosts = state.ah.pendingPosts.filter((entry) => entry.nonce !== nonce);
    setAhMessage(`${item.card.name} mis aux enchères pour ${hours} h.`);
    showToast(`<strong>Mis en vente</strong><span>${escapeAttr(item.card.name)} ${psaLabel(item)} • dépôt ${creditMoney(deposit)}</span>`);
  } catch (error) {
    if (!error.network) {
      state.ah.pendingPosts = state.ah.pendingPosts.filter((entry) => entry.nonce !== nonce);
      addToBinder({ card: item.card, psa: pending.psa, finish: item.finish, mutation: item.mutation });
      addCoins(deposit);
    }
    setAhMessage(error.network ? "Connexion perdue: la vente sera vérifiée automatiquement." : error.message);
  }
  flushSave();
  renderCoins();
  state.ah.lastBrowse = 0;
  state.ah.lastMine = 0;
  refreshAh({ browse: true, mine: true });
}

async function ahBid(listingId) {
  const listing = state.ah.listings.find((entry) => entry.id === listingId);
  if (!listing) return;
  const input = ui.marketBody.querySelector(`[data-ah-bid-input="${CSS.escape(listingId)}"]`);
  const amount = Math.round(Number(input?.value || ahMinBid(listing)) * 100) / 100;
  if (amount < ahMinBid(listing)) return setAhMessage(`Enchère minimum: ${money(ahMinBid(listing))}.`);
  if (state.coins < amount) {
    pulseNoMoney();
    return setAhMessage(`Il te manque ${creditMoney(amount - state.coins)}.`);
  }
  setAhMessage("Enchère en cours...");
  try {
    await ahRequest("bid", { method: "POST", body: { id: listingId, amount, name: playerName() } });
    addCoins(-amount);
    state.ah.paid[listingId] = amount;
    flushSave();
    renderCoins();
    setAhMessage(`Tu es le meilleur enchérisseur (${money(amount)}). Si quelqu'un surenchérit, tu es remboursé par courrier.`);
  } catch (error) {
    setAhMessage(error.message);
  }
  state.ah.lastBrowse = 0;
  state.ah.lastMine = 0;
  refreshAh({ browse: true, mine: true });
}

async function ahBuyout(listingId) {
  const listing = state.ah.listings.find((entry) => entry.id === listingId);
  if (!listing?.bo) return;
  if (state.coins < listing.bo) {
    pulseNoMoney();
    return setAhMessage(`Il te manque ${creditMoney(listing.bo - state.coins)}.`);
  }
  setAhMessage("Achat en cours...");
  try {
    await ahRequest("buyout", { method: "POST", body: { id: listingId, price: listing.bo, name: playerName() } });
    addCoins(-listing.bo);
    state.ah.paid[listingId] = listing.bo;
    flushSave();
    renderCoins();
    setAhMessage("Acheté ! La carte arrive par courrier.");
  } catch (error) {
    setAhMessage(error.message);
  }
  state.ah.lastBrowse = 0;
  state.ah.lastMine = 0;
  await refreshAh({ browse: true, mine: true });
}

async function ahCancel(listingId) {
  try {
    await ahRequest("cancel", { method: "POST", body: { id: listingId } });
    setAhMessage("Vente annulée: la carte revient par courrier (le dépôt est perdu, comme dans WoW).");
  } catch (error) {
    setAhMessage(error.message);
  }
  state.ah.lastMine = 0;
  state.ah.lastBrowse = 0;
  refreshAh({ browse: true, mine: true });
}

function setAhMessage(text) {
  state.ah.message = text;
  if (ui.marketMessage) ui.marketMessage.textContent = text || "";
}

function scheduleAhRender() {
  if (state.ah.renderQueued) return;
  state.ah.renderQueued = true;
  nextFrame(() => {
    state.ah.renderQueued = false;
    renderAh();
  });
}

function renderAhBadge() {
  const tab = [...ui.tabs].find((item) => item.dataset.view === "market");
  if (!tab) return;
  const active = state.ah.selling.length + state.ah.bidding.length;
  tab.dataset.badge = active ? String(active) : "";
}

function ahListingItem(listing) {
  const card = state.cardsById.get(listing.c);
  return card ? { card, psa: psaById(listing.p).id, finish: listing.f, mutation: validMutation(listing.m) } : null;
}

function renderAh() {
  if (!ui.marketBody) return;
  const ah = state.ah;
  if (ui.marketStatus) ui.marketStatus.textContent = ah.online ? `${ah.listings.length} enchère${ah.listings.length > 1 ? "s" : ""} en cours` : "Hors ligne";
  if (ui.marketBalance) ui.marketBalance.textContent = creditMoney(state.coins);
  const accountNamed = syncAccountName();
  ui.playerNameInput?.closest(".market-name")?.classList.toggle("hidden", accountNamed);
  if (ui.playerNameInput && document.activeElement !== ui.playerNameInput) ui.playerNameInput.value = state.player.name;
  if (ui.playerNameInput) ui.playerNameInput.placeholder = playerName();
  ui.marketTabs?.forEach((tab) => {
    tab.classList.toggle("active", tab.dataset.marketTab === ah.tab);
    if (tab.dataset.marketTab === "mine") {
      const count = ah.selling.length + ah.bidding.length;
      tab.innerHTML = `Mes ventes${count ? ` <i class="tab-count">${count}</i>` : ""}`;
    }
  });
  if (ui.marketMessage) ui.marketMessage.textContent = ah.message || "";
  if (ah.tab === "history") ah.tab = "browse";
  const html = ah.tab === "sell" ? renderAhSell() : ah.tab === "mine" ? renderAhMine() : renderAhBrowse() + renderAhRecent();
  const focused = document.activeElement;
  const focusKey = focused && ui.marketBody.contains(focused) ? ["data-ah-start", "data-ah-buyout", "data-market-filter"].find((a) => focused.hasAttribute(a)) : "";
  const caret = focusKey ? [focused.selectionStart, focused.selectionEnd] : null;
  ui.marketBody.innerHTML = html;
  if (focusKey) {
    const input = ui.marketBody.querySelector(`input[${focusKey}]`);
    input?.focus();
    try { if (caret && caret[0] != null) input?.setSelectionRange(caret[0], caret[1]); } catch {}
  }
}

// Prix saisi: accepte "457,10", "457.10", "1 200" etc.
function parseAhPrice(value) {
  const n = Number(String(value ?? "").replace(/[\s\u00a0\u202f€]/g, "").replace(",", "."));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN;
}

function ahCardHtml(item, body, extraClass = "") {
  return `
    <article class="market-card ${extraClass} ${psaVisualClass(item)}">
      <button class="market-art${mutationClass(item)}" type="button" data-card="${item.card.id}">${thumbImageTag(item.card)}${mutationFx(item)}<i class="psa-chip">${psaLabel(item)}</i></button>
      <div class="market-info">
        <strong>${escapeAttr(item.card.name)}</strong>
        <small>${escapeAttr(item.card.setName)}${item.mutation ? ` ${mutationBadge(item)}` : ""}</small>
        ${body}
      </div>
    </article>
  `;
}

function renderAhBrowse() {
  const ah = state.ah;
  const query = normalize(ah.filter);
  const rows = ah.listings
    .map((listing) => ({ listing, item: ahListingItem(listing) }))
    .filter(({ item, listing }) => item
      && (!query || normalize(item.card.name).includes(query) || normalize(item.card.setName).includes(query))
      && (!ah.psaFilter || psaById(listing.p).grade >= Number(ah.psaFilter)));
  const unit = ({ listing }) => listing.bo || ahMinBid(listing);
  rows.sort((a, b) => {
    if (ah.sort === "priceAsc") return unit(a) - unit(b);
    if (ah.sort === "priceDesc") return unit(b) - unit(a);
    if (ah.sort === "deal") return unit(a) / Math.max(0.01, itemFinalValue(a.item)) - unit(b) / Math.max(0.01, itemFinalValue(b.item));
    if (ah.sort === "recent") return b.listing.t - a.listing.t;
    return a.listing.e - b.listing.e;
  });
  const toolbar = `
    <div class="market-toolbar">
      <input type="search" data-market-filter placeholder="Rechercher" value="${escapeAttr(ah.filter)}" autocomplete="off" />
      <select data-ah-psa aria-label="PSA minimum">
        <option value="">Tous PSA</option>
        ${[6, 7, 8, 9, 10].map((grade) => `<option value="${grade}" ${String(grade) === ah.psaFilter ? "selected" : ""}>PSA ${grade}+</option>`).join("")}
      </select>
      <select data-market-sort aria-label="Tri">
        <option value="ending" ${ah.sort === "ending" ? "selected" : ""}>Fin bientôt</option>
        <option value="recent" ${ah.sort === "recent" ? "selected" : ""}>Nouveautés</option>
        <option value="priceAsc" ${ah.sort === "priceAsc" ? "selected" : ""}>Prix ↑</option>
        <option value="priceDesc" ${ah.sort === "priceDesc" ? "selected" : ""}>Prix ↓</option>
        <option value="deal" ${ah.sort === "deal" ? "selected" : ""}>Bonnes affaires</option>
      </select>
    </div>
  `;
  if (!rows.length) {
    return `${toolbar}<div class="market-empty"><strong>${ah.listings.length ? "Aucun résultat" : "Aucune enchère pour l'instant"}</strong><span>Mets une carte en vente depuis « Vendre ».</span></div>`;
  }
  return toolbar + `<div class="market-grid">${rows.slice(0, 150).map(({ listing, item }, index) => {
    const mine = listing.sid === state.player.id;
    const leading = listing.bid === state.player.id;
    const time = ahTimeLeft(listing.e);
    const ref = itemFinalValue(item);
    const min = ahMinBid(listing);
    const market = ahMarketPrice(listing.c, listing.p);
    return ahCardHtml(item, `
      <span class="market-seller">par ${escapeAttr(listing.s)} • <em class="ah-time ${time.tone}" title="${time.exact}">${time.label} · ${time.exact}</em></span>
      <div class="ah-prices">
        <span>${listing.b ? `Enchère <b>${money(listing.b)}</b>${listing.n > 1 ? ` (${listing.n})` : ""}` : `Mise à prix <b>${money(listing.sb)}</b>`}</span>
        ${listing.bo ? `<span>Achat immédiat <b class="ah-buyout">${money(listing.bo)}</b></span>` : ""}
        <span class="market-ref">Cote ${money(ref)}${market ? ` • HDV ${money(market)}` : ""}</span>
      </div>
      ${mine ? `<span class="ah-flag">Ta vente</span>` : leading ? `<span class="ah-flag win">Tu mènes l'enchère</span>` : `
        <div class="ah-actions">
          <input type="number" min="${min}" step="0.01" inputmode="decimal" value="${min.toFixed(2)}" data-ah-bid-input="${escapeAttr(listing.id)}" aria-label="Montant de l'enchère" />
          <button class="ghost-button" type="button" data-ah-bid="${escapeAttr(listing.id)}" ${state.coins < min ? "disabled" : ""}>Enchérir</button>
          ${listing.bo ? `<button class="primary-button" type="button" data-ah-buyout="${escapeAttr(listing.id)}" ${state.coins < listing.bo ? "disabled" : ""}>Acheter</button>` : ""}
        </div>
      `}
    `, `ah-enter" style="--i:${Math.min(index, 20)}`);
  }).join("")}</div>`;
}

function renderAhSell() {
  const ah = state.ah;
  const locked = lockedItemUids();
  const query = normalize(ah.filter);
  const items = [...state.binder.values()]
    .filter((entry) => !query || normalize(entry.card.name).includes(query) || normalize(entry.card.setName).includes(query))
    .flatMap((entry) => sortedInventoryItems(entry))
    .filter((item) => !locked.has(item.uid) && !state.tradeSelected.includes(item.uid))
    .sort((a, b) => itemFinalValue(b) - itemFinalValue(a))
    .slice(0, 120);
  const selected = findInventoryItem(ah.sellUid);
  let form = `<p class="market-hint">Choisis une carte. Tu fixes une mise à prix et un achat immédiat ; dépôt rendu si elle se vend.</p>`;
  if (selected) {
    const ref = itemFinalValue(selected);
    const market = ahMarketPrice(selected.card.id, psaById(selected.psa).id);
    const base = market || ref;
    const deposit = ahDeposit(selected, ah.sellHours);
    const bounds = ahPriceBounds(selected);
    const clampPrice = (value) => Math.min(bounds.hi, Math.max(bounds.lo, value));
    const draft = ah.priceDraft?.uid === selected.uid ? ah.priceDraft : {};
    const competitors = ah.listings.filter((listing) => listing.c === selected.card.id && listing.p === psaById(selected.psa).id && listing.bo).map((listing) => listing.bo).sort((a, b) => a - b);
    form = `
      <div class="market-sell-form">
        <div class="market-sell-preview ${psaVisualClass(selected)}${mutationClass(selected)}">${thumbImageTag(selected.card)}${mutationFx(selected)}${selected.mutation ? mutationBadge(selected) : ""}</div>
        <div class="market-sell-fields">
          <strong>${escapeAttr(selected.card.name)} • ${psaLabel(selected)}${selected.mutation ? ` • ${escapeAttr(mutationById(selected.mutation)?.label || "")} ×${mutationById(selected.mutation)?.mult || 1}` : ""}</strong>
          <small>Cote ${money(ref)}${market ? ` • prix HDV ${money(market)}` : " • pas encore vendue à l'HDV"}${competitors.length ? ` • moins cher en vente: ${money(competitors[0])}` : ""} • vendeur PNJ: ${money(quickSellValue(selected))}</small>
          <div class="ah-sell-grid">
            <label class="stake-control"><span>Mise à prix</span><input type="text" inputmode="decimal" autocomplete="off" maxlength="14" data-ah-start value="${escapeAttr(draft.start ?? clampPrice(base * 0.8).toFixed(2))}" /><b>€</b></label>
            <label class="stake-control"><span>Achat immédiat</span><input type="text" inputmode="decimal" autocomplete="off" maxlength="14" data-ah-buyout value="${escapeAttr(draft.buy ?? clampPrice(competitors.length ? competitors[0] - 0.01 : base).toFixed(2))}" /><b>€</b></label>
          </div>
          <small class="ah-price-range">Prix libre : mets le prix que tu veux.</small>
          <div class="market-quick-prices" role="group" aria-label="Durée">
            ${AH_DURATIONS.map((duration) => `<button type="button" class="ghost-button ${duration.hours === ah.sellHours ? "active" : ""}" data-ah-hours="${duration.hours}">${duration.label}</button>`).join("")}
          </div>
          <small data-ah-summary>Dépôt ${money(deposit)} (rendu si vendu) • taxe HDV 5 %</small>
          <div class="market-sell-actions">
            <button type="button" class="primary-button" data-ah-post="${escapeAttr(selected.uid)}" ${state.coins < deposit ? "disabled" : ""}>Créer l'enchère</button>
            <button type="button" class="ghost-button" data-market-unselect>Annuler</button>
          </div>
        </div>
      </div>
    `;
  }
  return `
    ${form}
    <div class="market-toolbar"><input type="search" data-market-filter placeholder="Rechercher dans ton inventaire" value="${escapeAttr(ah.filter)}" autocomplete="off" /></div>
    <div class="owned-grid market-pick-grid">
      ${items.length ? items.map((item) => `
        <button class="owned-card ${psaVisualClass(item)}${item.mutation ? ` has-tag mutc-${item.mutation}` : ""} ${item.uid === ah.sellUid ? "selected" : ""}" type="button" data-market-pick="${escapeAttr(item.uid)}" title="${escapeAttr(item.card.name)} • ${psaLabel(item)}${item.mutation ? ` • ${escapeAttr(mutationById(item.mutation)?.label || "")}` : ""} • ${money(itemFinalValue(item))}">
          ${thumbImageTag(item.card)}${item.mutation ? mutationBadge(item, { short: true }) : ""}
          <b>${money(itemFinalValue(item))}</b>
        </button>
      `).join("") : `<p class="empty">Aucune carte vendable.</p>`}
    </div>
  `;
}

function renderAhMine() {
  const ah = state.ah;
  const selling = ah.selling.map((listing) => ({ listing, item: ahListingItem(listing) })).filter(({ item }) => item);
  const bidding = ah.bidding.map((listing) => ({ listing, item: ahListingItem(listing) })).filter(({ item }) => item);
  const sell = selling.length ? `<div class="market-grid">${selling.map(({ listing, item }) => {
    const time = ahTimeLeft(listing.e);
    return ahCardHtml(item, `
      <span class="market-seller"><em class="ah-time ${time.tone}">${time.label} · ${time.exact}</em></span>
      <div class="ah-prices">
        <span>${listing.b ? `Enchère <b>${money(listing.b)}</b> par ${escapeAttr(listing.bn)}` : `Mise à prix <b>${money(listing.sb)}</b> • aucune enchère`}</span>
        ${listing.bo ? `<span>Achat immédiat <b>${money(listing.bo)}</b></span>` : ""}
      </div>
      ${listing.b ? `<span class="ah-flag win">Enchère en cours</span>` : `<button class="ghost-button" type="button" data-market-cancel="${escapeAttr(listing.id)}">Annuler la vente</button>`}
    `);
  }).join("")}</div>` : `<div class="market-empty"><strong>Aucune vente en cours</strong><span>Va dans « Vendre » pour mettre tes cartes aux enchères.</span></div>`;
  const bids = bidding.length ? `<div class="market-grid">${bidding.map(({ listing, item }) => {
    const time = ahTimeLeft(listing.e);
    const leading = listing.bid === state.player.id;
    return ahCardHtml(item, `
      <span class="market-seller">par ${escapeAttr(listing.s)} • <em class="ah-time ${time.tone}">${time.label} · ${time.exact}</em></span>
      <div class="ah-prices"><span>Ton enchère <b>${money(listing.b)}</b></span></div>
      <span class="ah-flag ${leading ? "win" : "lose"}">${leading ? "Tu mènes" : "Surenchéri"}</span>
    `);
  }).join("")}</div>` : `<div class="market-empty"><span>Tu n'as aucune enchère en cours.</span></div>`;
  return `<h3 class="market-subtitle">En vente <i>${selling.length}/20</i></h3>${sell}<h3 class="market-subtitle">Mes enchères <i>${bidding.length}</i></h3>${bids}`;
}

function renderAhRecent() {
  const rows = state.ah.recent.slice(0, 12);
  if (!rows.length) return "";
  return `<details class="market-recent" ${state.ah.recentOpen ? "open" : ""}><summary>Dernières ventes <i>${rows.length}</i></summary><div class="market-history">${rows.map((row) => {
    const card = state.cardsById.get(row.c);
    const date = new Date(row.at).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    return `
      <article class="market-row sold">
        <span>Vendu</span>
        <strong>${escapeAttr(card?.name || row.c)} • ${psaById(row.p).label}</strong>
        <small>${escapeAttr(row.s || "?")} → ${escapeAttr(row.b || "?")} • ${date}</small>
        <b>${money(row.price)}</b>
      </article>
    `;
  }).join("")}</div></details>`;
}

function setupAhEvents() {
  ui.marketTabs?.forEach((tab) => tab.addEventListener("click", () => {
    state.ah.tab = tab.dataset.marketTab;
    state.ah.filter = "";
    setAhMessage("");
    renderAh();
    refreshAh({ browse: true, mine: true });
  }));
  ui.playerNameInput?.addEventListener("change", () => {
    state.player.name = sanitizeName(ui.playerNameInput.value);
    savePlayerIdentity();
    state.p2p.actions?.hello.send(p2pPresencePayload()).catch(() => {});
    renderAh();
  });
  ui.marketBody?.addEventListener("input", (event) => {
    if (event.target.matches("[data-ah-start], [data-ah-buyout]")) {
      const uid = state.ah.sellUid;
      if (state.ah.priceDraft?.uid !== uid) state.ah.priceDraft = { uid };
      state.ah.priceDraft[event.target.hasAttribute("data-ah-start") ? "start" : "buy"] = event.target.value;
      return;
    }
    if (event.target.matches("[data-market-filter]")) {
      state.ah.filter = event.target.value;
      window.clearTimeout(state.ah.filterTimer);
      state.ah.filterTimer = window.setTimeout(() => {
        const caret = event.target.selectionStart;
        renderAh();
        const input = ui.marketBody.querySelector("[data-market-filter]");
        input?.focus();
        input?.setSelectionRange(caret, caret);
      }, 160);
    }
  });
  ui.marketBody?.addEventListener("change", (event) => {
    if (event.target.matches("[data-market-sort]")) {
      state.ah.sort = event.target.value;
      renderAh();
    }
    if (event.target.matches("[data-ah-psa]")) {
      state.ah.psaFilter = event.target.value;
      renderAh();
    }
  });
  ui.marketBody?.addEventListener("toggle", (event) => {
    if (event.target.matches?.(".market-recent")) state.ah.recentOpen = event.target.open;
  }, true);
  ui.marketBody?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target.matches("[data-ah-bid-input]")) ahBid(event.target.dataset.ahBidInput);
  });
  ui.marketBody?.addEventListener("click", (event) => {
    const bidButton = event.target.closest("[data-ah-bid]");
    if (bidButton) return ahBid(bidButton.dataset.ahBid);
    const buyButton = event.target.closest("button[data-ah-buyout]");
    if (buyButton) return ahBuyout(buyButton.dataset.ahBuyout);
    const pick = event.target.closest("[data-market-pick]");
    if (pick) {
      state.ah.sellUid = pick.dataset.marketPick;
      const item = findInventoryItem(state.ah.sellUid);
      renderAh();
      ui.marketBody.closest(".market-view")?.scrollTo({ top: 0, behavior: "smooth" });
      if (item) loadAhHistory(item.card.id, psaById(item.psa).id).then(() => {
        if (state.ah.tab === "sell" && state.ah.sellUid === item.uid) renderAh();
      });
      return;
    }
    const hours = event.target.closest("[data-ah-hours]");
    if (hours) {
      const start = ui.marketBody.querySelector("[data-ah-start]")?.value;
      const buy = ui.marketBody.querySelector("[data-ah-buyout]")?.value;
      state.ah.sellHours = Number(hours.dataset.ahHours);
      renderAh();
      if (start) ui.marketBody.querySelector("[data-ah-start]").value = start;
      if (buy) ui.marketBody.querySelector("[data-ah-buyout]").value = buy;
      return;
    }
    const post = event.target.closest("[data-ah-post]");
    if (post) return ahPost(post.dataset.ahPost);
    if (event.target.closest("[data-market-unselect]")) {
      state.ah.sellUid = "";
      return renderAh();
    }
    const cancel = event.target.closest("[data-market-cancel]");
    if (cancel) return ahCancel(cancel.dataset.marketCancel);
    const art = event.target.closest("[data-card]");
    if (art) {
      const card = state.cardsById.get(art.dataset.card);
      if (card) showCardInfo(card, { allowSell: false });
    }
  });
  // Rafraichissement: rapide sur l'onglet HDV, lent (courrier) le reste du temps.
  window.setInterval(() => {
    if (document.visibilityState !== "visible" || state.dormant || !state.data) return;
    if (activeView() === "market") {
      refreshAh({ browse: true, mine: true });
      scheduleAhRender();
    } else if (Date.now() - state.ah.lastMine > 60000) {
      refreshAh({ mine: true });
    }
  }, 8000);
}

/* ===================== Animations: compteur d'argent, gains flottants ===================== */

let coinDisplayValue = null;
let coinAnimFrame = 0;

function animateCoins(target) {
  if (!ui.coins) return;
  if (coinDisplayValue === null || isLowPerf() || Math.abs(target - coinDisplayValue) < 0.005) {
    coinDisplayValue = target;
    setCoinsText(target);
    return;
  }
  const from = coinDisplayValue;
  const start = performance.now();
  const duration = Math.min(900, 250 + Math.abs(target - from) * 4);
  window.cancelAnimationFrame(coinAnimFrame);
  const step = (time) => {
    const t = Math.min(1, (time - start) / duration);
    const eased = 1 - (1 - t) ** 3;
    coinDisplayValue = from + (target - from) * eased;
    setCoinsText(coinDisplayValue);
    if (t < 1) coinAnimFrame = window.requestAnimationFrame(step);
  };
  coinAnimFrame = window.requestAnimationFrame(step);
  const holder = ui.coins.closest(".profile-strip") || ui.coins;
  holder.classList.remove("coins-up", "coins-down");
  void holder.offsetWidth;
  holder.classList.add(target > from ? "coins-up" : "coins-down");
}

function coinBurst(amount, anchor = ui.coins) {
  if (isLowPerf()) return;
  if (!anchor || !Number.isFinite(amount) || Math.abs(amount) < 0.01) return;
  const rect = anchor.getBoundingClientRect();
  const float = document.createElement("span");
  float.className = `coin-float ${amount > 0 ? "gain" : "loss"}`;
  float.textContent = `${amount > 0 ? "+" : "−"}${creditMoney(Math.abs(amount))}`;
  float.style.left = `${rect.left + rect.width / 2}px`;
  float.style.top = `${rect.top}px`;
  document.body.appendChild(float);
  window.setTimeout(() => float.remove(), 1300);
}

function packBurst(element, force = false) {
  if (!element || (isLowPerf() && !force)) return;
  const rect = element.getBoundingClientRect();
  const layer = document.createElement("div");
  layer.className = force ? "pack-burst is-forced" : "pack-burst";
  layer.style.left = `${rect.left + rect.width / 2}px`;
  layer.style.top = `${rect.top + rect.height / 2}px`;
  for (let i = 0; i < 18; i += 1) {
    const spark = document.createElement("i");
    const angle = (i / 18) * Math.PI * 2;
    const distance = 90 + Math.random() * 90;
    spark.style.setProperty("--dx", `${Math.cos(angle) * distance}px`);
    spark.style.setProperty("--dy", `${Math.sin(angle) * distance}px`);
    spark.style.setProperty("--d", `${Math.random() * 120}ms`);
    layer.appendChild(spark);
  }
  document.body.appendChild(layer);
  window.setTimeout(() => layer.remove(), 1100);
}


/* ===================== Carrousel de boosters 3D (anneau vertical sur le cote) ===================== */
const boosterRing = {
  pos: 0, target: 0, list: [], raf: 0, drag: null, nodes: [],
  built: false, settleTimer: 0, lastSelected: "", gridSize: ""
};
const RING_SLOTS = 16; // emplacements sur un tour complet de l'anneau
const RING_VISIBLE = 4; // boosters visibles de chaque cote du centre

function ringRefreshSoon() {
  try {
    if (boosterRing.built) window.requestAnimationFrame(() => buildBoosterRing());
  } catch {
    // module pas encore initialise
  }
}

function ringCollections() {
  return pricedCollections().slice().sort((a, b) => unlockRank(a) - unlockRank(b) || a.name.localeCompare(b.name, "fr"));
}

function ringWrap(index) {
  const n = boosterRing.list.length || 1;
  return ((index % n) + n) % n;
}

function ringPackHtml(set) {
  if (!set) return "";
  const locked = !isSetUnlocked(set);
  return `<span class="ring-pack-shine"></span>${set.logo ? `<img src="${escapeAttr(set.logo)}" alt="" decoding="async" draggable="false" />` : ""}<b>${escapeAttr(set.name)}</b><small>${locked ? `🔒 ${unlockLabel(set)}` : boosterPriceLabel(set)}</small>`;
}

function buildBoosterRing() {
  const root = document.getElementById("boosterRing");
  if (!root || !state.data) return false;
  boosterRing.list = ringCollections();
  if (!boosterRing.list.length) return false;
  if (!boosterRing.built) {
    const stage = root.querySelector(".ring-stage");
    boosterRing.nodes = Array.from({ length: RING_VISIBLE * 2 + 2 }, (_, slot) => {
      const node = document.createElement("button");
      node.type = "button";
      node.className = "ring-pack";
      node.dataset.ringSlot = String(slot);
      node.tabIndex = -1;
      stage.appendChild(node);
      return node;
    });
    boosterRing.built = true;
    setupBoosterRingInput(root);
  }
  const current = boosterRing.list.findIndex((set) => set.id === state.selectedSet?.id);
  if (current >= 0 && !boosterRing.drag && Math.abs(boosterRing.target - boosterRing.pos) < 0.01) {
    const base = Math.round(boosterRing.pos);
    const n = boosterRing.list.length;
    const delta = ((current - ringWrap(base)) + n * 1.5) % n - n / 2;
    boosterRing.pos = boosterRing.target = base + Math.round(delta);
  }
  boosterRing.lastSelected = state.selectedSet?.id || "";
  drawBoosterRing(true);
  return true;
}

function renderBoosterRing() {
  buildBoosterRing();
}

function ringFill(node, index, force) {
  const id = boosterRing.list[index]?.id || "";
  const key = `${id}:${state.level}`;
  if (force || node.dataset.key !== key) {
    node.dataset.key = key;
    node.dataset.ringIndex = String(index);
    node.innerHTML = ringPackHtml(boosterRing.list[index]);
    node.classList.toggle("is-locked", !isSetUnlocked(boosterRing.list[index]));
    node.classList.toggle("is-selected", id === state.selectedSet?.id);
  }
}

// Anneau qui tourne autour d'un axe horizontal: on defile a la verticale.
function drawBoosterRing(force = false) {
  const root = document.getElementById("boosterRing");
  if (!root || !boosterRing.built) return;
  const stage = root.querySelector(".ring-stage");
  const width = stage.clientWidth || 300;
  const height = stage.clientHeight || 560;
  const step = (Math.PI * 2) / RING_SLOTS;
  const pos = boosterRing.pos;
  const base = Math.floor(pos);
  const radius = Math.min(height * 0.62, 520);
  const compact = width < 220;
  boosterRing.nodes.forEach((node, slot) => {
    const index = base + slot - RING_VISIBLE;
    const d = index - pos;
    if (Math.abs(d) > RING_VISIBLE + 0.5) {
      node.style.visibility = "hidden";
      return;
    }
    ringFill(node, ringWrap(index), force);
    const theta = d * step;
    const y = Math.sin(theta) * radius;
    const z = (Math.cos(theta) - 1) * radius;
    // l'anneau s'incurve vers l'exterieur (gauche) quand les boosters s'eloignent
    const x = -(1 - Math.cos(theta)) * radius * 0.42;
    const focus = Math.max(0, 1 - Math.abs(d));
    const scale = (compact ? 0.78 : 0.84) * (1 + focus * 0.32);
    node.style.visibility = "visible";
    node.style.zIndex = String(100 - Math.round(Math.abs(d) * 10));
    node.style.opacity = String(Math.max(0, Math.min(1, 1.35 - Math.abs(d) / RING_VISIBLE)));
    node.style.transform = `translate(-50%, -50%) translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, ${z.toFixed(1)}px) rotateX(${(-theta * 57.2958).toFixed(2)}deg) rotateY(${(-theta * 12).toFixed(2)}deg) scale(${scale.toFixed(3)})`;
    node.classList.toggle("is-center", Math.abs(d) < 0.5);
  });
  drawRingGrid(root, pos * step);
  const index = ringWrap(Math.round(pos));
  const counter = root.querySelector("[data-ring-count]");
  if (counter) counter.textContent = `${index + 1} / ${boosterRing.list.length}`;
}

// Grille courbe (cylindre horizontal) en fond, qui tourne avec l'anneau.
function drawRingGrid(root, angle) {
  const canvas = root.querySelector(".ring-grid");
  if (!canvas) return;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const size = `${width}x${height}x${dpr}`;
  if (boosterRing.gridSize !== size) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    boosterRing.gridSize = size;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const cx = width / 2;
  const cy = height / 2;
  const radius = height * 0.62;
  const focal = height * 0.9;
  ctx.strokeStyle = "rgba(255,255,255,.13)";
  ctx.lineWidth = 1;
  const project = (theta, x) => {
    const z = radius - Math.cos(theta) * radius;
    const k = focal / (focal - z * 0.55);
    return [cx + x * k, cy + Math.sin(theta) * radius * k];
  };
  const rows = 30;
  for (let i = 0; i < rows; i += 1) {
    const theta = ((i / rows) * Math.PI * 2 - angle) % (Math.PI * 2);
    const t = ((theta + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
    if (Math.abs(t) > Math.PI / 2) continue;
    const [x1, y1] = project(t, -width * 0.7);
    const [x2, y2] = project(t, width * 0.7);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }
  for (let col = -4; col <= 4; col += 1) {
    const x = col * width * 0.16;
    ctx.beginPath();
    for (let s = 0; s <= 40; s += 1) {
      const theta = -Math.PI / 2 + (s / 40) * Math.PI;
      const [px, py] = project(theta, x);
      if (s === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
  }
}

function ringAnimate() {
  if (boosterRing.raf) return;
  const frame = () => {
    boosterRing.raf = 0;
    const diff = boosterRing.target - boosterRing.pos;
    if (Math.abs(diff) < 0.002 && !boosterRing.drag) {
      boosterRing.pos = boosterRing.target;
      drawBoosterRing();
      ringScheduleSelect();
      return;
    }
    boosterRing.pos += boosterRing.drag ? diff * 0.5 : diff * 0.14;
    drawBoosterRing();
    boosterRing.raf = window.requestAnimationFrame(frame);
  };
  boosterRing.raf = window.requestAnimationFrame(frame);
}

function ringGo(target) {
  boosterRing.target = target;
  ringAnimate();
}

function ringGoToIndex(index) {
  const base = Math.round(boosterRing.target);
  const n = boosterRing.list.length;
  const delta = ((index - ringWrap(base)) + n * 1.5) % n - n / 2;
  ringGo(base + Math.round(delta));
}

// Quand l'anneau s'arrete sur un booster debloque, il devient le booster selectionne.
function ringScheduleSelect() {
  window.clearTimeout(boosterRing.settleTimer);
  boosterRing.settleTimer = window.setTimeout(() => {
    if (boosterRing.drag || Math.abs(boosterRing.target - boosterRing.pos) > 0.01) return;
    const set = boosterRing.list[ringWrap(Math.round(boosterRing.pos))];
    if (!set || set.id === state.selectedSet?.id || !isSetUnlocked(set)) return;
    if (state.packOpeningBusy || state.awaitingPackOpen || state.revealPack?.length) return;
    selectBoosterSet(set, { stay: true });
    boosterRing.nodes.forEach((node) => node.classList.toggle("is-selected", node.dataset.ringIndex === String(ringWrap(Math.round(boosterRing.pos)))));
  }, 260);
}

function setupBoosterRingInput(root) {
  const stage = root.querySelector(".ring-stage");
  const unit = () => Math.max(70, stage.clientHeight / 6);
  stage.addEventListener("wheel", (event) => {
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (!delta) return;
    event.preventDefault();
    boosterRing.target += Math.max(-1.2, Math.min(1.2, delta / 90));
    boosterRing.wheelTimer && window.clearTimeout(boosterRing.wheelTimer);
    boosterRing.wheelTimer = window.setTimeout(() => ringGo(Math.round(boosterRing.target)), 140);
    ringAnimate();
  }, { passive: false });
  stage.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    // Telephone: glisser a gauche/droite tourne la roue, glisser vers le haut/bas fait defiler la page.
    const touch = event.pointerType === "touch";
    boosterRing.drag = { touch, x: event.clientX, y: event.clientY, start: boosterRing.target, moved: false, id: event.pointerId, lastY: touch ? event.clientX : event.clientY, lastT: performance.now(), v: 0 };
  });
  window.addEventListener("pointermove", (event) => {
    const drag = boosterRing.drag;
    if (!drag || drag.id !== event.pointerId) return;
    const pos = drag.touch ? event.clientX : event.clientY;
    const dy = pos - (drag.touch ? drag.x : drag.y);
    if (Math.abs(dy) > 6) drag.moved = true;
    const now = performance.now();
    drag.v = (pos - drag.lastY) / Math.max(1, now - drag.lastT);
    drag.lastY = pos;
    drag.lastT = now;
    boosterRing.target = drag.start - dy / unit();
    ringAnimate();
  });
  const end = (event) => {
    const drag = boosterRing.drag;
    if (!drag || drag.id !== event.pointerId) return;
    boosterRing.drag = null;
    if (drag.moved) {
      boosterRing.justDragged = Date.now();
      ringGo(Math.round(boosterRing.target - drag.v * 220 / unit()));
    } else {
      ringAnimate();
    }
  };
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
  root.addEventListener("click", (event) => {
    if (event.target.closest("[data-open-sets]")) return switchView("sets");
    const nav = event.target.closest("[data-ring-nav]");
    if (nav) return ringGo(Math.round(boosterRing.target) + Number(nav.dataset.ringNav));
    const pack = event.target.closest(".ring-pack");
    if (!pack || Date.now() - (boosterRing.justDragged || 0) < 250) return;
    const slotIndex = Number(pack.dataset.ringIndex);
    const set = boosterRing.list[slotIndex];
    if (!pack.classList.contains("is-center")) return ringGoToIndex(slotIndex);
    if (set && !isSetUnlocked(set)) return showToast(`<strong>${escapeAttr(set.name)}</strong><span>${unlockLabel(set, { long: true })}.</span>`);
    if (set && set.id !== state.selectedSet?.id) selectBoosterSet(set, { stay: true });
  });
  root.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      event.preventDefault();
      ringGo(Math.round(boosterRing.target) + 1);
    }
    if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      event.preventDefault();
      ringGo(Math.round(boosterRing.target) - 1);
    }
  });
  window.addEventListener("resize", () => {
    if (activeView() === "opener") drawBoosterRing(true);
  });
}

/* ----- Neige (decoration de Noel) ----- */
function isXmasSeason(date = new Date()) {
  const m = date.getMonth();
  const d = date.getDate();
  return (m === 11) || (m === 0 && d <= 6); // 1er déc → 6 janv
}

function setupSnow() {
  const neo = document.documentElement.classList.contains("neo");
  if (neo) {
    if (!isXmasSeason()) return; // theme Neo: neige seulement pendant les fêtes
    document.documentElement.classList.add("xmas");
  }
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const canvas = document.createElement("canvas");
  canvas.className = "snow-canvas";
  canvas.setAttribute("aria-hidden", "true");
  document.body.appendChild(canvas);
  const ctx = canvas.getContext("2d");
  let flakes = [];
  let width = 0;
  let height = 0;
  const resize = () => {
    width = canvas.width = window.innerWidth;
    height = canvas.height = window.innerHeight;
    const count = Math.round(Math.min(neo ? 45 : 90, width * height / (neo ? 30000 : 16000)));
    flakes = Array.from({ length: count }, () => ({ x: Math.random() * width, y: Math.random() * height, r: 0.8 + Math.random() * 2.4, s: 0.3 + Math.random() * 0.9, w: Math.random() * Math.PI * 2 }));
  };
  resize();
  window.addEventListener("resize", resize);
  let last = 0;
  const frame = (time) => {
    window.requestAnimationFrame(frame);
    if (document.hidden || isLowPerf()) {
      if (canvas.style.display !== "none") canvas.style.display = "none";
      return;
    }
    if (time - last < 33) return; // ~30 i/s suffisent pour la neige
    last = time;
    canvas.style.display = "";
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = neo ? "rgba(236,234,227,.55)" : "rgba(255,255,255,.85)";
    ctx.beginPath();
    flakes.forEach((flake) => {
      flake.y += flake.s * 1.6;
      flake.w += 0.02;
      flake.x += Math.sin(flake.w) * 0.5;
      if (flake.y > height + 4) {
        flake.y = -4;
        flake.x = Math.random() * width;
      }
      ctx.moveTo(flake.x + flake.r, flake.y);
      ctx.arc(flake.x, flake.y, flake.r, 0, Math.PI * 2);
    });
    ctx.fill();
  };
  window.requestAnimationFrame(frame);
}

setupSnow();

function switchView(view) {
  const tabView = view === "sets" ? "opener" : view; // "Toutes les series" fait partie de l'onglet Booster
  ui.tabs.forEach((tab) => tab.classList.toggle("active", tab.dataset.view === tabView));
  ui.panels.forEach((panel) => panel.classList.toggle("active", panel.dataset.panel === view));
  // Telephone: l'onglet choisi reste visible dans la barre qui defile.
  const activeTab = [...ui.tabs].find((tab) => tab.classList.contains("active") && tab.closest(".app-tabs"));
  const bar = activeTab?.closest(".app-tabs");
  if (bar && bar.scrollWidth > bar.clientWidth) bar.scrollTo({ left: activeTab.offsetLeft - (bar.clientWidth - activeTab.offsetWidth) / 2, behavior: "smooth" });
  nextFrame(() => renderActiveView(view));
}

ui.tabs.forEach((tab) => tab.addEventListener("click", () => switchView(tab.dataset.view)));

// Telephone: bouton "Menu" qui affiche tous les onglets d'un coup (la barre ne montre que 4 onglets).
function setupMobileMenu() {
  const nav = document.querySelector(".app-tabs");
  if (!nav || document.querySelector(".nav-menu-button")) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "nav-menu-button";
  button.setAttribute("aria-label", "Tous les onglets");
  button.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>`;
  nav.insertAdjacentElement("afterend", button);
  const sheet = document.createElement("div");
  sheet.className = "nav-sheet hidden";
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-label", "Tous les onglets");
  document.body.appendChild(sheet);
  const close = () => sheet.classList.add("hidden");
  button.addEventListener("click", () => {
    const tabs = [...nav.querySelectorAll(".tab-button")].filter((tab) => !tab.hidden);
    sheet.innerHTML = `<div class="nav-sheet-card">
      <header><strong>Onglets</strong><button type="button" class="nav-sheet-close" aria-label="Fermer">✕</button></header>
      <div class="nav-sheet-grid">${tabs.map((tab) => `<button type="button" data-goto-view="${tab.dataset.view}" class="${tab.classList.contains("active") ? "active" : ""} ${tab.classList.contains("has-news") ? "has-news" : ""}">${escapeAttr(tab.textContent.trim())}</button>`).join("")}</div>
    </div>`;
    sheet.classList.remove("hidden");
  });
  sheet.addEventListener("click", (event) => {
    const target = event.target.closest("[data-goto-view]");
    if (target) {
      switchView(target.dataset.gotoView);
      window.scrollTo({ top: 0 });
      return close();
    }
    if (event.target === sheet || event.target.closest(".nav-sheet-close")) close();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
  });
}
// Navigation par poles (theme Neo): la barre laterale regroupe les onglets en 5 poles;
// sur telephone une barre du bas montre les 5 poles et le haut n'affiche que les onglets du pole courant.
function setupPoleNav() {
  const nav = document.querySelector(".app-tabs");
  const groups = nav ? [...nav.querySelectorAll(".nav-group")] : [];
  if (!groups.length || document.querySelector(".pole-bar")) return false;
  const icons = {
    play: '<path d="M5 4h14v16H5z"/><path d="M9 9l6 3-6 3z" fill="currentColor"/>',
    collect: '<path d="M4 6h10v14H4z"/><path d="M8 3h12v14"/>',
    lab: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4"/><circle cx="12" cy="12" r="4"/>',
    market: '<path d="M4 18l5-6 4 3 7-9"/><path d="M15 6h5v5"/>',
    me: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/>',
  };
  const bar = document.createElement("nav");
  bar.className = "pole-bar";
  bar.setAttribute("aria-label", "Sections");
  bar.innerHTML = groups.map((group) => `<button type="button" data-pole="${group.dataset.pole}">
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round">${icons[group.dataset.pole] || ""}</svg>
      <span>${escapeAttr(group.dataset.label || "")}</span><i>${escapeAttr(group.dataset.index || "")}</i>
    </button>`).join("");
  document.body.appendChild(bar);
  const lastView = {};
  const visibleTabs = (group) => [...group.querySelectorAll(".tab-button")].filter((tab) => !tab.hidden);
  bar.addEventListener("click", (event) => {
    const button = event.target.closest("[data-pole]");
    const group = button && groups.find((item) => item.dataset.pole === button.dataset.pole);
    if (!group) return;
    const tabs = visibleTabs(group);
    const target = tabs.find((tab) => tab.dataset.view === lastView[group.dataset.pole]) || tabs[0];
    if (!target) return;
    switchView(target.dataset.view);
    window.scrollTo({ top: 0 });
  });
  const sync = () => {
    const active = nav.querySelector(".tab-button.active");
    const current = active?.closest(".nav-group");
    if (current) lastView[current.dataset.pole] = active.dataset.view;
    groups.forEach((group) => {
      group.classList.toggle("is-current", group === current);
      group.classList.toggle("is-solo", visibleTabs(group).length < 2);
      const button = bar.querySelector(`[data-pole="${group.dataset.pole}"]`);
      button?.classList.toggle("active", group === current);
      button?.classList.toggle("has-news", !!group.querySelector(".tab-button.has-news:not([hidden]):not(.active), .tab-button.is-event-live:not([hidden]):not(.active), .tab-button.is-combat-live:not([hidden]):not(.active)"));
    });
  };
  new MutationObserver(sync).observe(nav, { subtree: true, attributes: true, attributeFilter: ["class", "hidden"] });
  sync();
  return true;
}
if (!setupPoleNav()) setupMobileMenu();
document.querySelectorAll("[data-view-back]").forEach((button) => button.addEventListener("click", () => switchView(button.dataset.viewBack)));

ui.collectionList?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-set]");
  if (!button) return;
  const collection = state.data.collections.find((item) => item.id === button.dataset.set);
  if (!collection || !isSetUnlocked(collection)) return;
  selectBoosterSet(collection);
});

function selectBoosterSet(collection, { stay = false } = {}) {
  state.selectedSet = collection;
  state.lastPack = [];
  state.revealPack = [];
  state.awaitingPackOpen = false;
  state.packRarityRevealed = false;
  state.packRarityStep = -1;
  state.packOpeningBusy = false;
  state.revealReadyPromise = null;
  state.pendingPacks = [];
  state.summaryMode = false;
  if (!stay) switchView("opener");
  renderPlayer();
  renderSelectedCollection({ skipPossibleCards: true });
  renderPack({ skipHidden: true });
  preloadSetCards(collection);
  window.requestAnimationFrame(() => {
    renderPossibleCards(state.pullableCardsBySet.get(collection.id) || []);
  });
  runWhenIdle(() => {
    renderCollections();
    renderBinder();
    renderFullCollection();
    renderHistory();
  });
}

ui.collectionSearch?.addEventListener("input", (event) => {
  state.collectionFilter = event.target.value;
  renderCollections();
});

ui.sortCollections?.addEventListener("change", renderCollections);

ui.casinoStake?.addEventListener("input", renderCasino);

ui.cardSearch?.addEventListener("input", (event) => {
  state.cardFilter = event.target.value;
  renderBinder();
});

ui.cardSort?.addEventListener("change", (event) => {
  state.cardSort = event.target.value;
  renderBinder();
});

ui.cardTypeFilter?.addEventListener("change", (event) => {
  state.cardTypeFilter = event.target.value;
  renderBinder();
});

ui.cardRarityFilter?.addEventListener("change", (event) => {
  state.cardRarityFilter = event.target.value;
  renderBinder();
});

if (ui.cardMutationFilter) {
  ui.cardMutationFilter.insertAdjacentHTML("beforeend", MUTATIONS.map((m) => `<option value="${m.id}">${m.label}</option>`).join(""));
  ui.cardMutationFilter.addEventListener("change", (event) => {
    state.cardMutationFilter = event.target.value;
    renderBinder();
  });
}

ui.cardDuplicateFilter?.addEventListener("change", (event) => {
  state.cardDuplicateFilter = event.target.value;
  renderBinder();
});

ui.sellFilteredDupes?.addEventListener("click", sellFilteredDuplicates);

document.getElementById("upgradeDupesOnly")?.addEventListener("click", (event) => {
  state.upgradeDupesOnly = !state.upgradeDupesOnly;
  event.currentTarget.classList.toggle("active", state.upgradeDupesOnly);
  event.currentTarget.setAttribute("aria-pressed", String(state.upgradeDupesOnly));
  state.upgradeSourceUids = [];
  state.upgradeTargetId = "";
  renderUpgrade();
});

document.querySelectorAll("[data-upgrade-mode]").forEach((button) => {
  button.addEventListener("click", () => {
    const mode = button.dataset.upgradeMode === "mutation" ? "mutation" : "normal";
    if (mode === state.upgradeMode) return;
    state.upgradeMode = mode;
    state.upgradeSourceUids = [];
    state.upgradeTargetId = "";
    state.upgradeMessage = "";
    renderUpgrade();
  });
});

ui.upgradeSearch?.addEventListener("input", (event) => {
  state.upgradeFilter = event.target.value;
  state.upgradeSourceUids = [];
  state.upgradeTargetId = "";
  renderUpgrade();
});

ui.upgradeMultiplierButtons.forEach((button) => {
  button.addEventListener("click", () => {
    state.upgradeRange = button.dataset.upgradeRange || "all";
    state.upgradeTargetId = "";
    state.upgradeMessage = "";
    renderUpgrade();
  });
});

{
  let filterTimer = 0;
  const bindFilter = (id, key) => document.getElementById(id)?.addEventListener("input", (event) => {
    state[key] = event.target.value;
    window.clearTimeout(filterTimer);
    filterTimer = window.setTimeout(() => {
      state.upgradeTargetId = "";
      renderUpgrade();
    }, 180);
  });
  bindFilter("upgradeTargetSearch", "upgradeTargetQuery");
  bindFilter("upgradeMinPrice", "upgradeMinPrice");
  bindFilter("upgradeMaxPrice", "upgradeMaxPrice");
}

ui.upgradeSourceGrid?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-upgrade-source]");
  if (!button) return;
  const uid = button.dataset.upgradeSource;
  const list = state.upgradeSourceUids;
  if (list.includes(uid)) {
    if (list.length > 1) state.upgradeSourceUids = list.filter((value) => value !== uid);
  } else if (list.length && !sameUpgradeMutation(findInventoryItem(list[0]), findInventoryItem(uid))) {
    // Pas de mélange de mutations (ni muté + normal): on repart sur une nouvelle sélection avec cette carte.
    state.upgradeSourceUids = [uid];
    showToast(`<strong>Pas de mélange</strong><span>Une mutation se mise seulement avec la même mutation (Gold avec Gold), jamais avec des cartes normales.</span>`);
  } else if (list.length >= UPGRADE_MAX_SOURCES) {
    showToast(`<strong>Maximum ${UPGRADE_MAX_SOURCES} cartes</strong><span>Retire une carte avant d'en ajouter une autre.</span>`);
    return;
  } else {
    state.upgradeSourceUids = [...list, uid];
  }
  state.upgradeTargetId = "";
  state.upgradeMessage = "";
  renderUpgrade();
});

ui.upgradeTargetGrid?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-upgrade-target]");
  if (!button) return;
  state.upgradeTargetId = button.dataset.upgradeTarget;
  state.upgradeMessage = "";
  renderUpgrade();
});

ui.upgradeButton?.addEventListener("click", runUpgrade);

ui.economyUpgradeGrid?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-upgrade-economy]");
  if (!button) return;
  buyEconomyUpgrade(button.dataset.upgradeEconomy);
});

ui.sleeveGate?.addEventListener("click", payLevelGate);
ui.prestigeButton?.addEventListener("click", payLevelGate);

ui.sleeveGrid?.addEventListener("click", (event) => {
  const target = event.target.closest("[data-inc-upgrade], [data-inc-remove], [data-inc-collect], [data-inc-pick], [data-inc-unlock]");
  if (!target || target.disabled) return;
  const ds = target.dataset;
  if ("incUnlock" in ds) return unlockIncubator();
  if (ds.incUpgrade !== undefined) return upgradeSleeve(Number(ds.incUpgrade));
  if (ds.incRemove !== undefined) return removeFromIncubator(Number(ds.incRemove));
  if (ds.incCollect !== undefined) {
    const index = Number(ds.incCollect);
    const box = target.closest(".incubator");
    const slotNow = state.sleeves[index];
    if (slotNow?.cardId && (Number(slotNow.stored) || 0) >= 0.01 && !incubatorReady(slotNow)) {
      const left = Math.max(0, (incubatorCollectMin(slotNow) - slotNow.stored) / Math.max(1e-9, sleeveHourlyGain(slotNow)) * 60);
      showToast(`<strong>Pas encore prêt</strong><span>Récolte possible dans ${Math.ceil(left)} min.</span>`);
      return;
    }
    const got = collectIncubator(index, target);
    if (got > 0) {
      box?.classList.remove("is-collected");
      void box?.offsetWidth;
      box?.classList.add("is-collected");
      updateIncubatorCounters();
      renderPlayer();
      saveGame();
    } else {
      const card = state.cardsById.get(state.sleeves[index]?.cardId);
      if (card) showCardInfo(card, { allowSell: false });
      else {
        state.sleevePickerSlot = index;
        renderSleevePicker();
      }
    }
    return;
  }
  if (ds.incPick !== undefined) {
    state.sleevePickerSlot = Number(ds.incPick);
    renderSleevePicker();
  }
});

ui.sleeveCollectAll?.addEventListener("click", collectAllIncubators);
document.getElementById("sleeveAutoEquip")?.addEventListener("click", autoEquipIncubators);

ui.sleevePickerGrid?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-sleeve-card]");
  if (!button) return;
  equipSleeve(state.sleevePickerSlot, button.dataset.sleeveCard);
});

ui.closeSleevePicker?.addEventListener("click", () => {
  state.sleevePickerSlot = -1;
  ui.sleevePicker?.classList.add("hidden");
});

ui.achievementsGrid?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-claim-achievement]");
  if (!button) return;
  claimAchievement(button.dataset.claimAchievement);
});

ui.claimAllAchievements?.addEventListener("click", claimAllAchievements);

ui.fullCollectionSearch?.addEventListener("input", (event) => {
  state.fullCollectionFilter = event.target.value;
  renderFullCollection();
});

ui.fullCollectionSort?.addEventListener("change", (event) => {
  state.fullCollectionSort = event.target.value;
  renderFullCollection();
});

ui.rarityRates?.addEventListener("click", (event) => {
  const wish = event.target.closest("[data-wish]");
  if (wish) {
    const on = toggleWish(wish.dataset.wish);
    showToast(`<strong>Wishlist</strong><span>${escapeAttr(state.cardsById.get(wish.dataset.wish)?.name || "Carte")} ${on ? "ajoutée" : "retirée"}.</span>`);
    return;
  }
  const button = event.target.closest("[data-card]");
  if (!button) return;
  const card = state.cardsById.get(button.dataset.card);
  if (card) showCardInfo(card);
});

ui.binderGrid?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-card]");
  if (!button) return;
  const card = state.cardsById.get(button.dataset.card);
  if (card) showCardInfo(card);
});

ui.fullCollectionGrid?.addEventListener("click", (event) => {
  const setButton = event.target.closest("[data-dex-set]");
  if (setButton) {
    const set = state.data.collections.find((item) => item.id === setButton.dataset.dexSet);
    if (!set) return;
    state.collectionSetId = set.id;
    state.fullCollectionFilter = "";
    if (ui.fullCollectionSearch) ui.fullCollectionSearch.value = "";
    if (state.fullCollectionSort === "name" || state.fullCollectionSort === "cards" || state.fullCollectionSort === "level") {
      state.fullCollectionSort = "rarity";
      if (ui.fullCollectionSort) ui.fullCollectionSort.value = "rarity";
    }
    renderFullCollection();
    return;
  }
  const button = event.target.closest("[data-card]");
  if (!button) return;
  const card = state.cardsById.get(button.dataset.card);
  if (card) showCardInfo(card, { allowSell: false });
});

ui.collectionBack?.addEventListener("click", () => {
  state.collectionSetId = "";
  state.fullCollectionFilter = "";
  if (ui.fullCollectionSearch) ui.fullCollectionSearch.value = "";
  state.fullCollectionSort = "level";
  if (ui.fullCollectionSort) ui.fullCollectionSort.value = "level";
  renderFullCollection();
});

ui.tradeSearch?.addEventListener("input", (event) => {
  state.tradeFilter = event.target.value;
  renderTrade();
});

ui.battleSet?.addEventListener("change", renderBattle);
ui.battlePlayers?.addEventListener("change", renderBattle);
ui.createBattle?.addEventListener("click", () => createBattleRoom().catch((error) => setBattleStatus(`Battle: ${error.message}`)));
ui.battleRooms?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-join-battle]");
  if (!button) return;
  joinBattleRoom(button.dataset.joinBattle).catch((error) => setBattleStatus(`Battle: ${error.message}`));
});

ui.tradeCoins?.addEventListener("input", () => {
  if (state.liveTrade.session?.status === "active" && !localLiveConfirmed()) {
    setTradeMessage("Offre modifiée. Confirme quand c'est bon.");
    scheduleLiveOfferSync();
  }
});

ui.tradeCards?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-trade-card]");
  if (!button) return;
  if (localLiveConfirmed()) return setTradeMessage("Annule ta confirmation pour modifier l'offre.");
  const id = button.dataset.tradeCard;
  const card = state.cardsById.get(id);
  if (card) showCardInfo(card, { allowSell: false, tradeAction: true });
});

ui.tradeSelected?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-remove-trade]");
  if (!button) return;
  if (localLiveConfirmed()) return setTradeMessage("Annule ta confirmation pour modifier l'offre.");
  state.tradeSelected = state.tradeSelected.filter((uid) => uid !== button.dataset.removeTrade);
  scheduleLiveOfferSync();
  renderTrade();
});

ui.createTrade?.addEventListener("click", createTradeOffer);
ui.findLiveTrade?.addEventListener("click", () => handleLiveTradeAction().catch((error) => setTradeMessage(`Trade direct: ${error.message}`)));
ui.cancelLiveTrade?.addEventListener("click", () => cancelLiveTrade().catch((error) => setTradeMessage(`Trade direct: ${error.message}`)));
ui.pushLiveOffer?.addEventListener("click", () => updateLiveOffer(false).catch((error) => setTradeMessage(`Trade direct: ${error.message}`)));
ui.confirmLiveTrade?.addEventListener("click", () => updateLiveOffer(true).catch((error) => setTradeMessage(`Trade direct: ${error.message}`)));
ui.editLiveTrade?.addEventListener("click", () => editLiveTrade().catch((error) => setTradeMessage(`Trade direct: ${error.message}`)));
ui.tradeCode?.addEventListener("input", renderTradePreview);
ui.acceptTrade?.addEventListener("click", acceptTradeOffer);
ui.connectCloud?.addEventListener("click", () => connectCloud().catch((error) => setTradeMessage(`Cloud: ${error.message}`)));

ui.tradePreview?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-card]");
  if (!button) return;
  const card = state.cardsById.get(button.dataset.card);
  if (card) showCardInfo(card, { allowSell: false });
});

ui.incomingTrades?.addEventListener("click", (event) => {
  const accept = event.target.closest("[data-accept-cloud-trade]");
  if (accept) {
    acceptCloudTradeOffer(accept.dataset.acceptCloudTrade).catch((error) => setTradeMessage(`Cloud: ${error.message}`));
    return;
  }
  const cardButton = event.target.closest("[data-card]");
  if (!cardButton) return;
  const card = state.cardsById.get(cardButton.dataset.card);
  if (card) showCardInfo(card, { allowSell: false });
});

ui.liveTradeRoom?.addEventListener("click", (event) => {
  const cardButton = event.target.closest("[data-card]");
  if (!cardButton) return;
  const card = state.cardsById.get(cardButton.dataset.card);
  if (card) showCardInfo(card, { allowSell: false });
});

ui.closeModal?.addEventListener("click", () => ui.cardModal.classList.add("hidden"));
ui.cardModal?.addEventListener("pointerdown", (event) => {
  const art = event.target.closest("#modalContent .modal-art");
  if (!art || event.target.closest("button")) return;
  cardTapFx(art, event);
});
ui.cardModal?.addEventListener("click", (event) => {
  const wish = event.target.closest("[data-wish]");
  if (wish) {
    toggleWish(wish.dataset.wish);
    return;
  }
  const copyNav = event.target.closest("[data-card-copy-dir]");
  if (copyNav) {
    const card = state.cardsById.get(state.modalCardId);
    const entry = state.binder.get(state.modalCardId);
    const total = sortedInventoryItems(entry).length;
    if (card && total > 0) {
      state.modalItemIndex = (state.modalItemIndex + Number(copyNav.dataset.cardCopyDir) + total) % total;
      showCardInfo(card);
    }
    return;
  }
  const sellOne = event.target.closest("[data-sell-uid]");
  if (sellOne) {
    const uid = sellOne.dataset.sellUid;
    const item = findInventoryItem(uid);
    if (!item) return;
    if (needsSellConfirm(item) && !sellOne.classList.contains("is-confirm")) {
      sellOne.classList.add("is-confirm");
      sellOne.querySelector("b").textContent = "Confirmer la vente ?";
      window.setTimeout(() => {
        if (!sellOne.isConnected || !sellOne.classList.contains("is-confirm")) return;
        sellOne.classList.remove("is-confirm");
        sellOne.querySelector("b").textContent = `Vendre cet exemplaire (${psaLabel(item)})`;
      }, 4000);
      return;
    }
    const cardId = item.card.id;
    if (!sellInventoryItem(uid)) return;
    const card = state.cardsById.get(cardId);
    if (state.binder.has(cardId) && card) showCardInfo(card);
    else ui.cardModal.classList.add("hidden");
    return;
  }
  const sellButton = event.target.closest("[data-sell-card]");
  if (sellButton) {
    sellCard(sellButton.dataset.sellCard, sellButton.dataset.sellCount);
    return;
  }
  const tradeButton = event.target.closest("[data-add-trade-card]");
  if (tradeButton) {
    if (localLiveConfirmed()) return setTradeMessage("Annule ta confirmation pour modifier l'offre.");
    const uid = tradeButton.dataset.addTradeCard;
    if (findInventoryItem(uid) && !isItemLocked(uid) && !state.tradeSelected.includes(uid) && state.tradeSelected.length < 3) {
      state.tradeSelected.push(uid);
      setTradeMessage("Carte ajoutée à l'offre.");
      scheduleLiveOfferSync();
      renderTrade();
      ui.cardModal.classList.add("hidden");
    }
    return;
  }
  if (event.target === ui.cardModal) ui.cardModal.classList.add("hidden");
});

ui.closeReveal?.addEventListener("click", (event) => {
  event.stopPropagation();
  if (state.walkoutPlaying || Date.now() < (state.revealLockUntil || 0)) return;
  closeRevealOverlay();
});

ui.revealOverlay?.addEventListener("click", (event) => {
  if (event.target.closest("#closeReveal")) return;
  const wish = event.target.closest("[data-wish]");
  if (wish) {
    event.stopPropagation();
    const on = toggleWish(wish.dataset.wish);
    showToast(`<strong>Wishlist</strong><span>${escapeAttr(state.cardsById.get(wish.dataset.wish)?.name || "Carte")} ${on ? "ajoutée" : "retirée"}.</span>`);
    return;
  }
  if (event.target.closest("[data-sell-summary]")) {
    event.stopPropagation();
    sellSummaryPack();
    return;
  }
  if (Date.now() < holdRevealSuppressClickUntil) return; // le doigt vient de faire un defilement rapide
  revealNextFullScreen({ fromButton: Boolean(event.target.closest(".ps-next")) });
});

// Telephone: doigt maintenu sur l'ecran = defilement rapide des cartes (comme Espace maintenu sur PC).
let holdRevealTimer = 0;
let holdRevealActive = false;
let holdRevealSuppressClickUntil = 0;
function stopHoldReveal() {
  clearTimeout(holdRevealTimer);
  clearInterval(holdRevealTimer);
  holdRevealTimer = 0;
  if (holdRevealActive) holdRevealSuppressClickUntil = Date.now() + 400;
  holdRevealActive = false;
  if (!state.walkoutPlaying) state.walkoutHoldBlock = false;
}
ui.revealOverlay?.addEventListener("pointerdown", (event) => {
  if (event.pointerType === "mouse") return;
  if (event.target.closest("button, a, [data-wish], [data-sell-summary]")) return;
  stopHoldReveal();
  state.walkoutHoldBlock = false;
  holdRevealTimer = setTimeout(() => {
    holdRevealActive = true;
    revealNextFullScreen();
    holdRevealTimer = setInterval(() => {
      // On s'arrete sur le dernier resume (rien a ouvrir apres), on traverse les resumes intermediaires du x10.
      if (!ui.revealOverlay || ui.revealOverlay.classList.contains("hidden") || (state.summaryMode && !state.pendingPacks.length)) return stopHoldReveal();
      if (state.walkoutHoldBlock) return; // la grosse animation se joue en entier
      revealNextFullScreen();
    }, 110);
  }, 380);
});
["pointerup", "pointercancel", "pointerleave"].forEach((type) => ui.revealOverlay?.addEventListener(type, stopHoldReveal));
ui.revealOverlay?.addEventListener("contextmenu", (event) => event.preventDefault());

document.addEventListener("keydown", (event) => {
  if (event.code !== "Space") return;
  if (!ui.revealOverlay || ui.revealOverlay.classList.contains("hidden")) return;
  const tag = document.activeElement?.tagName?.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return;
  event.preventDefault();
  // Espace maintenu = defilement rapide des cartes, SAUF la grosse animation: elle se joue en entier,
  // puis il faut relacher Espace pour passer la carte (sinon on ne la verrait jamais).
  if (event.repeat && state.walkoutHoldBlock) return;
  if (!event.repeat) state.walkoutHoldBlock = false;
  revealNextFullScreen();
});

document.addEventListener("keyup", (event) => {
  if (event.code === "Space" && !state.walkoutPlaying) state.walkoutHoldBlock = false;
});


// (Ancien crash solo debranche: il prenait une 2e mise cachee a chaque clic sur le bouton du Crash.)

ui.miniGameTabs.forEach((tab) => tab.addEventListener("click", () => switchMiniGame(tab.dataset.game)));

document.querySelectorAll(".roulette-bet").forEach((button) => {
  button.addEventListener("click", () => spinRoulette(button.dataset.bet));
});

ui.minesButton?.addEventListener("click", () => newMinesRound());
ui.minesGrid?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-mine]");
  if (!button) return;
  openMine(Number(button.dataset.mine));
});

ui.openPack.addEventListener("click", () => openBooster(1).catch((error) => {
  console.error(error);
}));

ui.openTen.addEventListener("click", () => openBooster(10).catch((error) => {
  console.error(error);
}));

ui.profileAvatar?.addEventListener("click", () => {
  const choices = ["letter", "brand", "set"];
  const index = choices.indexOf(state.profileAvatar);
  state.profileAvatar = choices[(index + 1) % choices.length];
  renderPlayer();
  saveGame();
});

ui.clearSession?.addEventListener("click", () => {
  clearSession();
  renderAll();
});

// ---------------------------------------------------------------------------
// Chat global flottant: bulle + panneau, sondage léger, petite notif "Répondre".
// ---------------------------------------------------------------------------
const CHAT_API = ACCOUNT_API.replace(/account$/, "chat");
const CHAT_READ_KEY = "tcg-chat-read";
const CHAT_MUTE_KEY = "tcg-chat-mute";

function setupChat() {
  const chat = { messages: [], ids: new Set(), open: false, loaded: false, timer: 0, busy: false, peekTimer: 0,
    readAt: Number(localStorage.getItem(CHAT_READ_KEY)) || 0, muted: localStorage.getItem(CHAT_MUTE_KEY) === "1" };
  const fab = Object.assign(document.createElement("button"), { type: "button", className: "chat-fab", id: "chatFab" });
  fab.setAttribute("aria-label", "Ouvrir le chat");
  fab.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.2 3.6c-.5.4-1.3.1-1.3-.6V16A2.5 2.5 0 0 1 4 13.5z" fill="currentColor"/></svg><b class="chat-badge" hidden>0</b>`;
  const panel = Object.assign(document.createElement("section"), { className: "chat-panel", id: "chatPanel" });
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Chat");
  panel.hidden = true;
  panel.innerHTML = `
    <header class="chat-head"><span class="chat-grip" aria-hidden="true"></span><strong>Chat</strong><small class="chat-online"></small>
      <button type="button" class="chat-mute" title="Notifications du chat"></button>
      <button type="button" class="chat-close" aria-label="Fermer le chat">✕</button></header>
    <ol class="chat-list" aria-live="polite"></ol>
    <form class="chat-form" autocomplete="off">
      <input class="chat-input" name="text" maxlength="200" placeholder="Écris un message…" enterkeyhint="send" autocapitalize="sentences" />
      <button type="submit" class="chat-send" aria-label="Envoyer">➤</button>
    </form>
    <button type="button" class="chat-login" hidden>Connecte-toi pour écrire</button>`;
  const peek = Object.assign(document.createElement("div"), { className: "chat-peek", hidden: true });
  document.body.append(fab, panel, peek);
  const list = panel.querySelector(".chat-list");
  const form = panel.querySelector(".chat-form");
  const input = panel.querySelector(".chat-input");
  const badge = fab.querySelector(".chat-badge");
  const muteBtn = panel.querySelector(".chat-mute");
  const loginBtn = panel.querySelector(".chat-login");

  const myName = () => String(state.account?.name || "");
  const timeOf = (t) => new Date(t).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  const mentionsMe = (m) => myName() && m.text.toLowerCase().includes(`@${myName().toLowerCase()}`);

  function renderMute() {
    muteBtn.textContent = chat.muted ? "🔕" : "🔔";
    muteBtn.setAttribute("aria-label", chat.muted ? "Activer les notifications du chat" : "Couper les notifications du chat");
  }

  function renderAuth() {
    const logged = Boolean(state.account?.token);
    form.hidden = !logged;
    loginBtn.hidden = logged;
  }

  function renderBadge() {
    const me = myName().toLowerCase();
    const unread = chat.messages.filter((m) => m.t > chat.readAt && m.name.toLowerCase() !== me).length;
    badge.hidden = unread === 0 || chat.open;
    badge.textContent = unread > 9 ? "9+" : String(unread);
    fab.classList.toggle("has-unread", unread > 0 && !chat.open);
  }

  function renderList() {
    const me = myName().toLowerCase();
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
    list.innerHTML = chat.messages.length
      ? chat.messages.map((m) => `<li class="${m.name.toLowerCase() === me ? "mine" : ""}${mentionsMe(m) ? " mention" : ""}">
          <button type="button" class="chat-name" data-name="${escapeAttr(m.name)}">${escapeAttr(m.name)}</button><time>${timeOf(m.t)}</time>
          <p>${escapeAttr(m.text)}</p></li>`).join("")
      : `<li class="chat-empty">Personne n'a encore parlé. Lance la conversation !</li>`;
    if (nearBottom || !chat.loaded) list.scrollTop = list.scrollHeight;
  }

  function markRead() {
    const last = chat.messages.at(-1);
    if (last && last.t > chat.readAt) {
      chat.readAt = last.t;
      try { localStorage.setItem(CHAT_READ_KEY, String(last.t)); } catch {}
    }
    renderBadge();
  }

  function showPeek(m) {
    if (chat.muted || chat.open || document.body.classList.contains("is-opening")) return;
    peek.innerHTML = `<button type="button" class="chat-peek-body"><b>${escapeAttr(m.name)}</b><span>${escapeAttr(m.text)}</span></button>
      <button type="button" class="chat-peek-reply">Répondre</button><button type="button" class="chat-peek-x" aria-label="Masquer">✕</button>`;
    peek.hidden = false;
    peek.classList.remove("visible");
    window.requestAnimationFrame(() => peek.classList.add("visible"));
    peek.querySelector(".chat-peek-body").onclick = () => openChat();
    peek.querySelector(".chat-peek-reply").onclick = () => openChat(`@${m.name} `);
    peek.querySelector(".chat-peek-x").onclick = hidePeek;
    window.clearTimeout(chat.peekTimer);
    chat.peekTimer = window.setTimeout(hidePeek, mentionsMe(m) ? 9000 : 5500);
  }

  function hidePeek() {
    window.clearTimeout(chat.peekTimer);
    peek.classList.remove("visible");
    window.setTimeout(() => { if (!peek.classList.contains("visible")) peek.hidden = true; }, 250);
  }

  function merge(messages) {
    const fresh = [];
    for (const m of messages || []) {
      if (!m?.id || chat.ids.has(m.id)) continue;
      chat.ids.add(m.id);
      chat.messages.push(m);
      fresh.push(m);
    }
    if (!fresh.length) return;
    chat.messages.sort((a, b) => a.t - b.t);
    if (chat.messages.length > 80) chat.messages.splice(0, chat.messages.length - 80);
    const me = myName().toLowerCase();
    const others = fresh.filter((m) => m.name.toLowerCase() !== me && m.t > chat.readAt);
    if (chat.loaded && others.length) showPeek(others.at(-1));
    renderList();
    if (chat.open) markRead(); else renderBadge();
  }

  async function poll() {
    window.clearTimeout(chat.timer);
    if (!document.hidden) {
      try {
        const response = await fetch(`${CHAT_API}?action=list`, { cache: "no-store" });
        if (response.ok) {
          const data = await response.json();
          merge(data.messages);
          if (!chat.loaded) { chat.loaded = true; renderList(); renderBadge(); }
        }
      } catch {}
    }
    chat.timer = window.setTimeout(poll, document.hidden ? 60000 : chat.open ? 3500 : 9000);
  }

  function openChat(prefill) {
    chat.open = true;
    hidePeek();
    renderAuth();
    panel.hidden = false;
    document.body.classList.add("chat-open");
    window.requestAnimationFrame(() => panel.classList.add("visible"));
    renderList();
    list.scrollTop = list.scrollHeight;
    markRead();
    if (prefill != null && state.account?.token) {
      input.value = prefill;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    } else if (!window.matchMedia("(hover: none)").matches && state.account?.token) {
      input.focus();
    }
    poll();
  }

  function closeChat() {
    chat.open = false;
    input.blur();
    panel.classList.remove("visible");
    document.body.classList.remove("chat-open");
    panel.style.removeProperty("--chat-kb");
    window.setTimeout(() => { if (!chat.open) panel.hidden = true; }, 220);
    renderBadge();
  }

  fab.addEventListener("click", () => (chat.open ? closeChat() : openChat()));
  panel.querySelector(".chat-close").addEventListener("click", closeChat);
  muteBtn.addEventListener("click", () => {
    chat.muted = !chat.muted;
    try { localStorage.setItem(CHAT_MUTE_KEY, chat.muted ? "1" : "0"); } catch {}
    renderMute();
  });
  loginBtn.addEventListener("click", () => { closeChat(); openAccountModal("login"); });
  list.addEventListener("click", (event) => {
    const name = event.target.closest(".chat-name")?.dataset.name;
    if (!name || !state.account?.token || name.toLowerCase() === myName().toLowerCase()) return;
    input.value = `@${name} ${input.value.replace(/^@\S+\s*/, "")}`;
    input.focus();
  });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && chat.open) closeChat(); });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text || chat.busy) return;
    if (!state.account?.token) return renderAuth();
    chat.busy = true;
    form.classList.add("busy");
    try {
      const response = await fetch(`${CHAT_API}?action=send`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${state.account.token}` },
        body: JSON.stringify({ text })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `Erreur ${response.status}`);
      input.value = "";
      chat.readAt = Math.max(chat.readAt, data.message.t);
      merge([data.message]);
      list.scrollTop = list.scrollHeight;
      markRead();
    } catch (error) {
      showToast(`<strong>Chat</strong><span>${escapeAttr(error.message || "Envoi impossible.")}</span>`, { kind: "warn", duration: 3000 });
    } finally {
      chat.busy = false;
      form.classList.remove("busy");
    }
  });

  // Clavier mobile: on remonte le panneau au-dessus du clavier (visualViewport).
  const vv = window.visualViewport;
  if (vv) {
    const fit = () => {
      if (!chat.open) return;
      const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      panel.style.setProperty("--chat-kb", `${Math.round(kb)}px`);
      panel.classList.toggle("kb-open", kb > 80);
      if (kb > 80) list.scrollTop = list.scrollHeight;
    };
    vv.addEventListener("resize", fit);
    vv.addEventListener("scroll", fit);
  }

  document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(); });
  renderMute();
  renderAuth();
  window.setTimeout(poll, 1500);
}

setupAhEvents();
setupTilt();
setupPerfMode();
setupTop();
setupPrestigeMutations();
setupDungeons();
setupGameEvents();
setupFavorites();
setupFlip();
setupLoto();
setupDuels();
setupChat();

init().catch((error) => {
  console.error(error);
  ui.loading.textContent = "Erreur: données non chargées.";
});

if (location.hostname === "localhost" || location.hostname === "127.0.0.1") {
  // eslint-disable-next-line no-eval
  window.__dbg = (code) => eval(code);
}
})();
