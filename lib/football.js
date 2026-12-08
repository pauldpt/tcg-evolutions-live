// Matchs de foot reels via API-Football (offre gratuite: 100 requetes par jour).
// Le serveur garde tout en cache et ne rappelle l'API qu'une fois par heure au plus:
// - matchs du jour: toutes les heures (scores et resultats),
// - matchs de demain: toutes les 6 heures,
// - cotes d'avant-match (Bet365, 1N2): quelques fois par jour, seulement pour les ligues suivies.
// Un compteur journalier coupe tout avant d'atteindre la limite de l'offre gratuite.

const API = "https://v3.football.api-sports.io";
const TZ = "Europe/Paris";
const DATA_KEY = "foot:data:v1";
const LOCK_KEY = "foot:lock";
const REFRESH_MS = 60 * 60 * 1000;
const TOMORROW_REFRESH_MS = 6 * 60 * 60 * 1000;
const ODDS_REFRESH_MS = 8 * 60 * 60 * 1000;
const DAILY_BUDGET = 85;
const MAX_ODDS_CALLS_PER_DAY_FETCH = 8;
const BOOKMAKER = 8; // Bet365

export const LEAGUES = new Map([
  [61, "Ligue 1"], [62, "Ligue 2"], [66, "Coupe de France"],
  [39, "Premier League"], [45, "FA Cup"], [140, "LaLiga"], [135, "Serie A"], [78, "Bundesliga"],
  [94, "Liga Portugal"], [88, "Eredivisie"],
  [2, "Ligue des champions"], [3, "Ligue Europa"], [848, "Ligue Conférence"],
  [1, "Coupe du monde"], [4, "Euro"], [5, "Ligue des nations"], [32, "Qualifs Coupe du monde"]
]);

const FINISHED = new Set(["FT", "AET", "PEN"]);
const VOID = new Set(["PST", "CANC", "ABD", "AWD", "WO"]);

function parisDate(offsetDays = 0, now = Date.now()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date(now + offsetDays * 86400000));
  return parts; // YYYY-MM-DD
}

function emptyData() {
  return { updatedAt: 0, days: {}, results: {}, error: "", calls: 0 };
}

export function createFootball(store, env = process.env) {
  const key = env.APISPORTS_KEY || env.API_FOOTBALL_KEY || "";
  const mock = Boolean(env.FOOTBALL_MOCK);

  async function budgetLeft() {
    const day = parisDate(0).replace(/-/g, "");
    const used = Number(await store.get(`foot:calls:${day}`)) || 0;
    return DAILY_BUDGET - used;
  }

  async function call(path) {
    const day = parisDate(0).replace(/-/g, "");
    const used = await store.incrEx(`foot:calls:${day}`, 2 * 86400);
    if (used > DAILY_BUDGET) throw new Error("Quota du jour atteint, les matchs reviennent demain.");
    const response = await fetch(`${API}${path}`, { headers: { "x-apisports-key": key } });
    if (!response.ok) throw new Error(`API-Football ${response.status}`);
    const body = await response.json();
    const errors = body.errors && (Array.isArray(body.errors) ? body.errors : Object.values(body.errors));
    if (errors && errors.length) throw new Error(String(errors[0]));
    return body;
  }

  function compactFixture(raw) {
    return {
      id: raw.fixture.id,
      ts: raw.fixture.timestamp * 1000,
      status: raw.fixture.status?.short || "NS",
      elapsed: raw.fixture.status?.elapsed ?? null,
      league: {
        id: raw.league.id,
        name: LEAGUES.get(raw.league.id) || raw.league.name,
        country: raw.league.country,
        logo: raw.league.logo,
        flag: raw.league.flag,
        season: raw.league.season,
        round: raw.league.round
      },
      home: { name: raw.teams.home.name, logo: raw.teams.home.logo },
      away: { name: raw.teams.away.name, logo: raw.teams.away.logo },
      goals: { home: raw.goals.home, away: raw.goals.away },
      ft: { home: raw.score?.fulltime?.home ?? null, away: raw.score?.fulltime?.away ?? null }
    };
  }

  function recordResults(data, fixtures) {
    fixtures.forEach((fixture) => {
      if (FINISHED.has(fixture.status)) {
        const home = fixture.ft.home ?? fixture.goals.home;
        const away = fixture.ft.away ?? fixture.goals.away;
        if (home == null || away == null) return;
        data.results[fixture.id] = { outcome: home > away ? "home" : home < away ? "away" : "draw", home, away, ts: fixture.ts };
      } else if (VOID.has(fixture.status)) {
        data.results[fixture.id] = { outcome: "void", ts: fixture.ts };
      }
    });
    const limit = Date.now() - 5 * 86400000;
    Object.keys(data.results).forEach((id) => {
      if (data.results[id].ts < limit) delete data.results[id];
    });
  }

  async function fetchDay(data, date) {
    const body = await call(`/fixtures?date=${date}&timezone=${encodeURIComponent(TZ)}`);
    const fixtures = (body.response || []).filter((raw) => LEAGUES.has(raw.league?.id)).map(compactFixture);
    const previous = data.days[date] || {};
    const odds = previous.odds || {};
    data.days[date] = { fixtures, odds, fetchedAt: Date.now(), oddsAt: previous.oddsAt || 0 };
    recordResults(data, fixtures);
  }

  async function fetchOdds(data, date) {
    const day = data.days[date];
    if (!day) return;
    const leagues = new Map();
    day.fixtures.forEach((fixture) => {
      if (fixture.status === "NS" && fixture.ts > Date.now()) leagues.set(fixture.league.id, fixture.league.season);
    });
    let calls = 0;
    for (const [league, season] of leagues) {
      if (calls >= MAX_ODDS_CALLS_PER_DAY_FETCH) break;
      calls += 1;
      const body = await call(`/odds?league=${league}&season=${season}&date=${date}&bookmaker=${BOOKMAKER}&bet=1&timezone=${encodeURIComponent(TZ)}`);
      (body.response || []).forEach((entry) => {
        const bet = entry.bookmakers?.[0]?.bets?.find((item) => item.id === 1) || entry.bookmakers?.[0]?.bets?.[0];
        if (!bet) return;
        const pick = (label) => Number(bet.values?.find((value) => value.value === label)?.odd) || 0;
        const odds = { home: pick("Home"), draw: pick("Draw"), away: pick("Away") };
        if (odds.home > 1 && odds.draw > 1 && odds.away > 1) day.odds[entry.fixture.id] = odds;
      });
    }
    day.oddsAt = Date.now();
  }

  async function refresh(data) {
    const now = Date.now();
    const today = parisDate(0, now);
    const tomorrow = parisDate(1, now);
    const yesterday = parisDate(-1, now);
    await fetchDay(data, today);
    if (!data.days[tomorrow] || now - data.days[tomorrow].fetchedAt > TOMORROW_REFRESH_MS) await fetchDay(data, tomorrow);
    // Les matchs du soir finissent parfois apres minuit: on reprend la veille tant qu'il en reste en cours.
    const yDay = data.days[yesterday];
    if (yDay && yDay.fixtures.some((fixture) => !FINISHED.has(fixture.status) && !VOID.has(fixture.status) && fixture.ts < now)) {
      await fetchDay(data, yesterday);
    }
    for (const date of [today, tomorrow]) {
      const day = data.days[date];
      if (day && now - (day.oddsAt || 0) > ODDS_REFRESH_MS && (await budgetLeft()) > 12) await fetchOdds(data, date);
    }
    Object.keys(data.days).forEach((date) => {
      if (![yesterday, today, tomorrow].includes(date)) delete data.days[date];
    });
    data.updatedAt = now;
    data.error = "";
  }

  async function load() {
    const raw = await store.get(DATA_KEY);
    if (!raw) return emptyData();
    try {
      return JSON.parse(raw);
    } catch {
      return emptyData();
    }
  }

  function publicView(data) {
    const now = Date.now();
    const order = [parisDate(-1, now), parisDate(0, now), parisDate(1, now)];
    const days = order.map((date, index) => {
      const day = data.days[date];
      return {
        date,
        label: ["Hier", "Aujourd'hui", "Demain"][index],
        fixtures: (day?.fixtures || []).map((fixture) => ({ ...fixture, odds: day.odds?.[fixture.id] || null }))
      };
    });
    return {
      updatedAt: data.updatedAt,
      nextUpdate: data.updatedAt ? data.updatedAt + REFRESH_MS : 0,
      bookmaker: "Bet365",
      error: data.error || "",
      days,
      results: data.results
    };
  }

  async function get() {
    if (mock) return publicView(mockData());
    let data = await load();
    if (!key) return { ...publicView(data), error: "Les matchs ne sont pas encore branchés (clé API-Football manquante sur le serveur)." };
    if (Date.now() - data.updatedAt > REFRESH_MS && (await store.setNxPx(LOCK_KEY, "1", 60000))) {
      try {
        await refresh(data);
      } catch (error) {
        data.error = String(error.message || error).slice(0, 200);
        // On ne reessaie pas avant 15 minutes en cas d'erreur, pour ne pas bruler le quota.
        data.updatedAt = Date.now() - REFRESH_MS + 15 * 60 * 1000;
      } finally {
        await store.set(DATA_KEY, JSON.stringify(data));
        await store.del(LOCK_KEY);
      }
    }
    return publicView(data);
  }

  return { get };
}

// Donnees factices pour tester l'interface en local (FOOTBALL_MOCK=1).
function mockData() {
  const now = Date.now();
  const teams = [
    ["Paris SG", "Olympique de Marseille"], ["Lyon", "Monaco"], ["Lille", "Rennes"], ["Arsenal", "Chelsea"],
    ["Real Madrid", "Barcelona"], ["Inter", "AC Milan"], ["Bayern Munich", "Dortmund"], ["Liverpool", "Manchester City"]
  ];
  const leagues = [[61, "France"], [61, "France"], [61, "France"], [39, "England"], [140, "Spain"], [135, "Italy"], [78, "Germany"], [39, "England"]];
  const make = (dayOffset) => teams.map(([home, away], index) => {
    const ts = new Date(parisDate(dayOffset, now) + "T00:00:00").getTime() + (14 + (index % 6) * 1.5) * 3600000;
    const past = ts + 2 * 3600000 < now;
    const live = ts < now && !past;
    const gh = (index * 7 + dayOffset + 3) % 4;
    const ga = (index * 5 + dayOffset + 1) % 3;
    const [lid, country] = leagues[index];
    return {
      id: 900000 + (dayOffset + 1) * 100 + index,
      ts,
      status: past ? "FT" : live ? "2H" : "NS",
      elapsed: live ? 67 : past ? 90 : null,
      league: { id: lid, name: LEAGUES.get(lid), country, logo: `https://media.api-sports.io/football/leagues/${lid}.png`, flag: "", season: 2026, round: "Journée 15" },
      home: { name: home, logo: "" },
      away: { name: away, logo: "" },
      goals: { home: past || live ? gh : null, away: past || live ? ga : null },
      ft: { home: past ? gh : null, away: past ? ga : null }
    };
  });
  const data = emptyData();
  data.updatedAt = now - 12 * 60000;
  [-1, 0, 1].forEach((offset) => {
    const fixtures = make(offset);
    const odds = {};
    fixtures.forEach((fixture, index) => {
      odds[fixture.id] = { home: 1.45 + index * 0.31, draw: 3.2 + (index % 3) * 0.25, away: 5.4 - index * 0.42 };
    });
    data.days[parisDate(offset, now)] = { fixtures, odds, fetchedAt: now, oddsAt: now };
  });
  Object.values(data.days).forEach((day) => {
    day.fixtures.forEach((fixture) => {
      if (fixture.status === "FT") {
        data.results[fixture.id] = { outcome: fixture.ft.home > fixture.ft.away ? "home" : fixture.ft.home < fixture.ft.away ? "away" : "draw", home: fixture.ft.home, away: fixture.ft.away, ts: fixture.ts };
      }
    });
  });
  return data;
}
