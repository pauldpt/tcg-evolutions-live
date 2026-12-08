// Matchs reels de plusieurs sports via les tableaux de scores publics d'ESPN (aucune cle requise).
// Les cotes (DraftKings) viennent avec les matchs quand ESPN les fournit; sinon on calcule une cote
// estimee a partir du bilan des equipes, marquee comme telle.
// Le serveur garde tout en cache et ne rappelle ESPN que toutes les 15 minutes au plus.

const TZ = "Europe/Paris";
const BASE = "https://site.api.espn.com/apis/site/v2/sports";
const DATA_KEY = "sports:espn:v1";
const LOCK_KEY = "sports:espn:lock";
const REFRESH_MS = 15 * 60 * 1000;
const CONCURRENCY = 12;

export const SPORTS = {
  football: { label: "Football", threeWay: true },
  basketball: { label: "Basket", threeWay: false },
  hockey: { label: "Hockey", threeWay: false },
  americanFootball: { label: "Foot US", threeWay: false },
  baseball: { label: "Baseball", threeWay: false }
};

// [sport interne, chemin ESPN, nom affiche, pays]
const LEAGUES = [
  ["football", "soccer/fra.1", "Ligue 1", "France"],
  ["football", "soccer/fra.2", "Ligue 2", "France"],
  ["football", "soccer/fra.coupe_de_france", "Coupe de France", "France"],
  ["football", "soccer/eng.1", "Premier League", "Angleterre"],
  ["football", "soccer/eng.2", "Championship", "Angleterre"],
  ["football", "soccer/eng.fa", "FA Cup", "Angleterre"],
  ["football", "soccer/eng.league_cup", "EFL Cup", "Angleterre"],
  ["football", "soccer/esp.1", "LaLiga", "Espagne"],
  ["football", "soccer/esp.copa_del_rey", "Copa del Rey", "Espagne"],
  ["football", "soccer/ita.1", "Serie A", "Italie"],
  ["football", "soccer/ita.coppa_italia", "Coppa Italia", "Italie"],
  ["football", "soccer/ger.1", "Bundesliga", "Allemagne"],
  ["football", "soccer/ger.dfb_pokal", "DFB-Pokal", "Allemagne"],
  ["football", "soccer/por.1", "Liga Portugal", "Portugal"],
  ["football", "soccer/ned.1", "Eredivisie", "Pays-Bas"],
  ["football", "soccer/bel.1", "Jupiler Pro League", "Belgique"],
  ["football", "soccer/sco.1", "Scottish Premiership", "Écosse"],
  ["football", "soccer/tur.1", "Süper Lig", "Turquie"],
  ["football", "soccer/ksa.1", "Saudi Pro League", "Arabie saoudite"],
  ["football", "soccer/usa.1", "MLS", "États-Unis"],
  ["football", "soccer/mex.1", "Liga MX", "Mexique"],
  ["football", "soccer/bra.1", "Brasileirão", "Brésil"],
  ["football", "soccer/arg.1", "Liga Argentina", "Argentine"],
  ["football", "soccer/uefa.champions", "Ligue des champions", "Europe"],
  ["football", "soccer/uefa.europa", "Ligue Europa", "Europe"],
  ["football", "soccer/uefa.europa.conf", "Ligue Conférence", "Europe"],
  ["football", "soccer/conmebol.libertadores", "Copa Libertadores", "Amérique du Sud"],
  ["football", "soccer/fifa.world", "Coupe du monde", "Monde"],
  ["football", "soccer/fifa.cwc", "Coupe du monde des clubs", "Monde"],
  ["basketball", "basketball/nba", "NBA", "États-Unis"],
  ["basketball", "basketball/wnba", "WNBA", "États-Unis"],
  ["hockey", "hockey/nhl", "NHL", "États-Unis"],
  ["americanFootball", "football/nfl", "NFL", "États-Unis"],
  ["americanFootball", "football/college-football", "NCAA Football", "États-Unis"],
  ["baseball", "baseball/mlb", "MLB", "États-Unis"]
];

function parisDate(offsetDays = 0, now = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date(now + offsetDays * 86400000));
}

// Cote americaine (+171 / -108 / EVEN) -> cote decimale (2,71 / 1,93 / 2,00).
function americanToDecimal(value) {
  if (value == null || value === "") return 0;
  if (/^even$/i.test(String(value))) return 2;
  const n = Number(String(value).replace("+", ""));
  if (!Number.isFinite(n) || n === 0) return 0;
  const decimal = n > 0 ? 1 + n / 100 : 1 + 100 / Math.abs(n);
  return Math.round(decimal * 100) / 100;
}

function pickLine(line) {
  return line?.close?.odds ?? line?.current?.odds ?? line?.open?.odds ?? null;
}

function parseOdds(sport, competition) {
  const odds = (competition.odds || []).find((entry) => entry.moneyline || entry.homeTeamOdds?.moneyLine != null) || competition.odds?.[0];
  if (!odds) return null;
  const home = americanToDecimal(pickLine(odds.moneyline?.home) ?? odds.homeTeamOdds?.moneyLine);
  const away = americanToDecimal(pickLine(odds.moneyline?.away) ?? odds.awayTeamOdds?.moneyLine);
  const draw = americanToDecimal(pickLine(odds.moneyline?.draw) ?? odds.drawOdds?.moneyLine);
  if (!(home > 1 && away > 1)) return null;
  if (SPORTS[sport].threeWay && !(draw > 1)) return null;
  return { odds: SPORTS[sport].threeWay ? { home, draw, away } : { home, away }, bookmaker: odds.provider?.displayName || odds.provider?.name || "" };
}

function recordRate(competitor) {
  const summary = competitor.records?.find((record) => record.type === "total" || record.name === "overall")?.summary || competitor.records?.[0]?.summary || "";
  const parts = summary.split("-").map(Number).filter(Number.isFinite);
  if (parts.length < 2) return 0.5;
  // Foot: victoires-nuls-defaites (ou V-N-D selon ESPN); autres: victoires-defaites(-prolongations).
  const wins = parts[0];
  const games = parts.reduce((sum, value) => sum + value, 0);
  return games ? (wins + 1) / (games + 2) : 0.5;
}

// Cote estimee quand ESPN n'en fournit pas: bilan des equipes + avantage du terrain, marge de 7 %.
function estimateOdds(sport, home, away) {
  const rh = recordRate(home);
  const ra = recordRate(away);
  const strength = Math.log((rh + 0.05) / (ra + 0.05)) + 0.15;
  const pHomeRaw = 1 / (1 + Math.exp(-strength * 1.6));
  const margin = 1.07;
  const fmt = (p) => Math.max(1.05, Math.round((1 / (p * margin)) * 100) / 100);
  if (SPORTS[sport].threeWay) {
    const pDraw = 0.27;
    return { home: fmt(pHomeRaw * (1 - pDraw)), draw: fmt(pDraw), away: fmt((1 - pHomeRaw) * (1 - pDraw)) };
  }
  return { home: fmt(pHomeRaw), away: fmt(1 - pHomeRaw) };
}

function statusOf(event) {
  const type = event.status?.type || {};
  const name = String(type.name || "");
  if (/POSTPONED|CANCELED|CANCELLED|SUSPENDED|FORFEIT|ABANDONED|DELAYED/.test(name) && type.state !== "in") {
    return /POSTPONED|DELAYED/.test(name) ? "PST" : "CANC";
  }
  if (type.state === "post" || type.completed) return "FT";
  if (type.state === "in") return /HALFTIME/.test(name) ? "HT" : "LIVE";
  return "NS";
}

function normalizeEvent(sport, leagueName, country, leagueLogo, event) {
  const competition = event.competitions?.[0];
  if (!competition) return null;
  const home = competition.competitors?.find((team) => team.homeAway === "home");
  const away = competition.competitors?.find((team) => team.homeAway === "away");
  if (!home || !away) return null;
  const status = statusOf(event);
  const scoreOf = (team) => (status === "NS" || team.score == null || team.score === "" ? null : Number(team.score));
  const real = parseOdds(sport, competition);
  const estimated = !real && status === "NS" ? estimateOdds(sport, home, away) : null;
  return {
    id: `${sport}:${event.id}`,
    sport,
    ts: Date.parse(event.date),
    status,
    elapsed: status === "LIVE" ? (event.status?.type?.shortDetail || event.status?.displayClock || "") : null,
    league: { id: leagueName, name: leagueName, country, logo: leagueLogo, round: competition.notes?.[0]?.headline || "" },
    home: { name: home.team?.displayName || home.team?.name || "?", logo: home.team?.logo || "" },
    away: { name: away.team?.displayName || away.team?.name || "?", logo: away.team?.logo || "" },
    goals: { home: scoreOf(home), away: scoreOf(away) },
    odds: real?.odds || estimated,
    estimated: Boolean(estimated),
    bookmaker: real?.bookmaker || ""
  };
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = index++;
      results[current] = await worker(items[current]);
    }
  }));
  return results;
}

export function createSports(store, env = process.env) {
  const mock = Boolean(env.FOOTBALL_MOCK);

  async function fetchBoard([sport, path, name, country], date) {
    try {
      const response = await fetch(`${BASE}/${path}/scoreboard?dates=${date.replace(/-/g, "")}`, {
        headers: { "User-Agent": "Mozilla/5.0 (tcg-evolutions game)", Accept: "application/json" }
      });
      if (!response.ok) return { ok: false, fixtures: [] };
      const body = await response.json();
      const logo = body.leagues?.[0]?.logos?.[0]?.href || "";
      return {
        ok: true,
        fixtures: (body.events || []).map((event) => normalizeEvent(sport, name, country, logo, event)).filter(Boolean)
      };
    } catch {
      return { ok: false, fixtures: [] };
    }
  }

  async function refresh(data) {
    const now = Date.now();
    const dates = [parisDate(-1, now), parisDate(0, now), parisDate(1, now)];
    const jobs = dates.flatMap((date) => LEAGUES.map((league) => ({ league, date })));
    const boards = await mapLimit(jobs, CONCURRENCY, ({ league, date }) => fetchBoard(league, date));
    if (!boards.some((board) => board.ok)) throw new Error("ESPN ne répond pas pour le moment.");
    // ESPN classe les matchs par jour americain: on regroupe tout par jour de Paris.
    const seen = new Map();
    boards.forEach((board) => board.fixtures.forEach((fixture) => seen.set(fixture.id, fixture)));
    const days = Object.fromEntries(dates.map((date) => [date, []]));
    seen.forEach((fixture) => {
      const date = parisDate(0, fixture.ts);
      if (days[date]) days[date].push(fixture);
      if (fixture.status === "FT" && fixture.goals.home != null && fixture.goals.away != null) {
        let outcome = fixture.goals.home > fixture.goals.away ? "home" : fixture.goals.home < fixture.goals.away ? "away" : "draw";
        if (outcome === "draw" && !SPORTS[fixture.sport].threeWay) outcome = "void";
        data.results[fixture.id] = { outcome, home: fixture.goals.home, away: fixture.goals.away, ts: fixture.ts };
      } else if (fixture.status === "CANC" || (fixture.status === "PST" && fixture.ts < now - 6 * 3600000)) {
        data.results[fixture.id] = { outcome: "void", ts: fixture.ts };
      }
    });
    const limit = now - 6 * 86400000;
    Object.keys(data.results).forEach((id) => {
      if (data.results[id].ts < limit) delete data.results[id];
    });
    data.days = days;
    data.updatedAt = now;
    data.error = "";
  }

  async function load() {
    try {
      const raw = await store.get(DATA_KEY);
      return raw ? JSON.parse(raw) : { updatedAt: 0, days: {}, results: {}, error: "" };
    } catch {
      return { updatedAt: 0, days: {}, results: {}, error: "" };
    }
  }

  function publicView(data) {
    const now = Date.now();
    const dates = [parisDate(-1, now), parisDate(0, now), parisDate(1, now)];
    return {
      updatedAt: data.updatedAt,
      nextUpdate: data.updatedAt ? data.updatedAt + REFRESH_MS : 0,
      source: "ESPN",
      sports: Object.entries(SPORTS).map(([id, sport]) => ({ id, label: sport.label, threeWay: sport.threeWay, error: "" })),
      error: data.error && !Object.values(data.days || {}).some((list) => list.length) ? data.error : "",
      days: dates.map((date, index) => ({
        date,
        label: ["Hier", "Aujourd'hui", "Demain"][index],
        fixtures: (data.days?.[date] || []).sort((a, b) => a.ts - b.ts)
      })),
      results: data.results || {}
    };
  }

  async function get() {
    if (mock) return mockView();
    const data = await load();
    const stale = Date.now() - data.updatedAt > REFRESH_MS || parisDate(0, data.updatedAt) !== parisDate(0);
    if (stale && (await store.setNxPx(LOCK_KEY, "1", 60000))) {
      try {
        await refresh(data);
      } catch (error) {
        data.error = String(error.message || error).slice(0, 200);
        data.updatedAt = Date.now() - REFRESH_MS + 5 * 60 * 1000;
      } finally {
        await store.set(DATA_KEY, JSON.stringify(data));
        await store.del(LOCK_KEY);
      }
    }
    return publicView(data);
  }

  function mockView() {
    const now = Date.now();
    const data = { updatedAt: now - 4 * 60000, days: {}, results: {}, error: "" };
    const games = [
      ["football", "Ligue 1", "Paris Saint-Germain", "Marseille"], ["football", "Premier League", "Arsenal", "Chelsea"],
      ["basketball", "NBA", "Atlanta Hawks", "Boston Celtics"], ["hockey", "NHL", "Montreal Canadiens", "Vegas Golden Knights"],
      ["americanFootball", "NFL", "Kansas City Chiefs", "Buffalo Bills"]
    ];
    [-1, 0, 1].forEach((offset) => {
      const date = parisDate(offset, now);
      data.days[date] = games.map(([sport, league, home, away], index) => {
        const ts = new Date(`${date}T00:00:00`).getTime() + (14 + index * 2) * 3600000;
        const done = ts + 3 * 3600000 < now;
        const live = ts < now && !done;
        const gh = (index + offset + 3) % 4;
        const ga = (index * 2 + offset + 2) % 3;
        const fixture = {
          id: `${sport}:${7000 + (offset + 1) * 10 + index}`, sport, ts, status: done ? "FT" : live ? "LIVE" : "NS", elapsed: live ? "2e mi-temps" : null,
          league: { id: league, name: league, country: "", logo: "", round: "" },
          home: { name: home, logo: "" }, away: { name: away, logo: "" },
          goals: { home: done || live ? gh : null, away: done || live ? ga : null },
          odds: SPORTS[sport].threeWay ? { home: 1.8 + index * 0.2, draw: 3.4, away: 4.1 } : { home: 1.7 + index * 0.1, away: 2.2 },
          estimated: index === 1, bookmaker: index === 1 ? "" : "DraftKings"
        };
        if (done) {
          let outcome = gh > ga ? "home" : gh < ga ? "away" : "draw";
          if (outcome === "draw" && !SPORTS[sport].threeWay) outcome = "void";
          data.results[fixture.id] = { outcome, home: gh, away: ga, ts };
        }
        return fixture;
      });
    });
    return publicView(data);
  }

  return { get };
}
