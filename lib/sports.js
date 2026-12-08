// Matchs reels de plusieurs sports via les API api-sports.io (meme cle pour toutes).
// Offre gratuite: 100 requetes par jour et par sport. Chaque sport a son propre cache et son compteur:
// - matchs du jour: toutes les heures, matchs de demain: toutes les 6 heures,
// - cotes d'avant-match: deux fois par jour, seulement pour les ligues qui jouent.

const TZ = "Europe/Paris";
const REFRESH_MS = 60 * 60 * 1000;
const TOMORROW_REFRESH_MS = 6 * 60 * 60 * 1000;
const ODDS_REFRESH_MS = 12 * 60 * 60 * 1000;
const DAILY_BUDGET = 85;
const FINISHED = new Set(["FT", "AET", "PEN", "AOT", "AP"]);
const VOID = new Set(["PST", "CANC", "ABD", "AWD", "WO", "POST"]);

export const SPORTS = {
  football: {
    label: "Football",
    host: "https://v3.football.api-sports.io",
    gamesPath: "/fixtures",
    threeWay: true,
    maxOdds: 10,
    leagues: new Map([
      [61, "Ligue 1"], [62, "Ligue 2"], [66, "Coupe de France"],
      [39, "Premier League"], [40, "Championship"], [45, "FA Cup"], [48, "EFL Cup"],
      [140, "LaLiga"], [143, "Copa del Rey"], [135, "Serie A"], [137, "Coppa Italia"],
      [78, "Bundesliga"], [81, "DFB-Pokal"], [94, "Liga Portugal"], [88, "Eredivisie"],
      [144, "Jupiler Pro League"], [179, "Scottish Premiership"], [203, "Süper Lig"], [307, "Saudi Pro League"],
      [253, "MLS"], [262, "Liga MX"], [71, "Brasileirão"], [128, "Liga Argentina"],
      [2, "Ligue des champions"], [3, "Ligue Europa"], [848, "Ligue Conférence"],
      [13, "Copa Libertadores"], [11, "Copa Sudamericana"], [15, "Coupe du monde des clubs"],
      [1, "Coupe du monde"], [4, "Euro"], [5, "Ligue des nations"], [6, "CAN"], [9, "Copa América"], [32, "Qualifs Coupe du monde"]
    ])
  },
  basketball: {
    label: "Basket",
    host: "https://v1.basketball.api-sports.io",
    gamesPath: "/games",
    threeWay: false,
    maxOdds: 3,
    leagues: new Map([[12, "NBA"], [120, "EuroLeague"], [2, "Betclic Élite"]])
  },
  hockey: {
    label: "Hockey",
    host: "https://v1.hockey.api-sports.io",
    gamesPath: "/games",
    threeWay: false,
    maxOdds: 2,
    leagues: new Map([[57, "NHL"]])
  },
  americanFootball: {
    label: "Foot US",
    host: "https://v1.american-football.api-sports.io",
    gamesPath: "/games",
    threeWay: false,
    maxOdds: 2,
    leagues: new Map([[1, "NFL"], [2, "NCAA"]])
  },
  baseball: {
    label: "Baseball",
    host: "https://v1.baseball.api-sports.io",
    gamesPath: "/games",
    threeWay: false,
    maxOdds: 2,
    leagues: new Map([[1, "MLB"]])
  }
};

const BOOKMAKER_PREFERENCE = ["Bet365", "Pinnacle", "Unibet", "Betfair", "William Hill", "1xBet", "Bwin"];

function parisDate(offsetDays = 0, now = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date(now + offsetDays * 86400000));
}

function scoreValue(value) {
  if (value == null) return null;
  if (typeof value === "object") return value.total ?? null;
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

// Les API n'ont pas toutes la meme forme: on ramene tout a un format commun.
function normalize(sport, raw) {
  if (sport === "football") {
    return {
      rawId: raw.fixture.id,
      ts: raw.fixture.timestamp * 1000,
      status: raw.fixture.status?.short || "NS",
      elapsed: raw.fixture.status?.elapsed ?? null,
      league: { id: raw.league.id, name: raw.league.name, country: raw.league.country, logo: raw.league.logo, season: raw.league.season, round: raw.league.round },
      home: { name: raw.teams.home.name, logo: raw.teams.home.logo },
      away: { name: raw.teams.away.name, logo: raw.teams.away.logo },
      score: { home: raw.goals.home, away: raw.goals.away },
      final: { home: raw.score?.fulltime?.home ?? null, away: raw.score?.fulltime?.away ?? null }
    };
  }
  const game = sport === "americanFootball" ? raw.game : raw;
  const ts = sport === "americanFootball" ? game.date?.timestamp : game.timestamp;
  const home = scoreValue(raw.scores?.home);
  const away = scoreValue(raw.scores?.away);
  return {
    rawId: game.id,
    ts: ts * 1000,
    status: game.status?.short || "NS",
    elapsed: game.status?.timer ?? null,
    league: {
      id: raw.league.id,
      name: raw.league.name,
      country: raw.country?.name || raw.league.country?.name || "",
      logo: raw.league.logo,
      season: raw.league.season
    },
    home: { name: raw.teams.home.name, logo: raw.teams.home.logo },
    away: { name: raw.teams.away.name, logo: raw.teams.away.logo },
    score: { home, away },
    final: { home, away }
  };
}

function parseOdds(sport, entry) {
  const config = SPORTS[sport];
  const books = [...(entry.bookmakers || [])].sort((a, b) => {
    const ia = BOOKMAKER_PREFERENCE.indexOf(a.name);
    const ib = BOOKMAKER_PREFERENCE.indexOf(b.name);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  for (const book of books) {
    const bet = config.threeWay
      ? book.bets?.find((item) => item.id === 1 || /match winner|1x2|3way/i.test(item.name))
      : book.bets?.find((item) => /^home\/away$/i.test(item.name)) || book.bets?.find((item) => /moneyline|winner/i.test(item.name) && !/half|period|quarter|inning/i.test(item.name));
    if (!bet) continue;
    const pick = (...labels) => Number(bet.values?.find((value) => labels.includes(String(value.value)))?.odd) || 0;
    const odds = { home: pick("Home", "1"), away: pick("Away", "2") };
    if (config.threeWay) odds.draw = pick("Draw", "X");
    if (odds.home > 1 && odds.away > 1 && (!config.threeWay || odds.draw > 1)) return { odds, bookmaker: book.name };
  }
  return null;
}

export function createSports(store, env = process.env) {
  const key = env.APISPORTS_KEY || env.API_FOOTBALL_KEY || "";
  const mock = Boolean(env.FOOTBALL_MOCK);

  function makeCaller(sport) {
    const config = SPORTS[sport];
    return async function call(path) {
      const day = parisDate(0).replace(/-/g, "");
      const used = await store.incrEx(`sports:calls:${sport}:${day}`, 2 * 86400);
      if (used > DAILY_BUDGET) throw new Error("Quota du jour atteint, retour demain.");
      const response = await fetch(`${config.host}${path}`, { headers: { "x-apisports-key": key } });
      if (!response.ok) throw new Error(`API ${response.status}`);
      const body = await response.json();
      const errors = body.errors && (Array.isArray(body.errors) ? body.errors : Object.values(body.errors));
      if (errors && errors.length) throw new Error(String(errors[0]));
      return body;
    };
  }

  async function budgetLeft(sport) {
    const day = parisDate(0).replace(/-/g, "");
    return DAILY_BUDGET - (Number(await store.get(`sports:calls:${sport}:${day}`)) || 0);
  }

  function recordResults(sport, data, fixtures) {
    fixtures.forEach((fixture) => {
      const id = `${sport}:${fixture.rawId}`;
      if (FINISHED.has(fixture.status)) {
        const home = fixture.final.home ?? fixture.score.home;
        const away = fixture.final.away ?? fixture.score.away;
        if (home == null || away == null) return;
        let outcome = home > away ? "home" : home < away ? "away" : "draw";
        // Marche a deux issues (sports US): une egalite rembourse.
        if (outcome === "draw" && !SPORTS[sport].threeWay) outcome = "void";
        data.results[id] = { outcome, home, away, ts: fixture.ts };
      } else if (VOID.has(fixture.status)) {
        data.results[id] = { outcome: "void", ts: fixture.ts };
      }
    });
    const limit = Date.now() - 5 * 86400000;
    Object.keys(data.results).forEach((id) => {
      if (data.results[id].ts < limit) delete data.results[id];
    });
  }

  async function fetchDay(sport, call, data, date) {
    const config = SPORTS[sport];
    const body = await call(`${config.gamesPath}?date=${date}&timezone=${encodeURIComponent(TZ)}`);
    const fixtures = (body.response || [])
      .filter((raw) => config.leagues.has(raw.league?.id))
      .map((raw) => normalize(sport, raw))
      .filter((fixture) => Number.isFinite(fixture.ts));
    const previous = data.days[date] || {};
    data.days[date] = { fixtures, odds: previous.odds || {}, fetchedAt: Date.now(), oddsAt: previous.oddsAt || 0 };
    recordResults(sport, data, fixtures);
  }

  async function fetchOdds(sport, call, data, date) {
    const config = SPORTS[sport];
    const day = data.days[date];
    if (!day) return;
    const leagues = new Map();
    day.fixtures.forEach((fixture) => {
      if (fixture.status === "NS" && fixture.ts > Date.now()) leagues.set(fixture.league.id, fixture.league.season);
    });
    let calls = 0;
    for (const [league, season] of leagues) {
      if (calls >= config.maxOdds) break;
      calls += 1;
      const path = sport === "football"
        ? `/odds?league=${league}&season=${season}&date=${date}&bookmaker=8&bet=1&timezone=${encodeURIComponent(TZ)}`
        : `/odds?league=${league}&season=${encodeURIComponent(season)}`;
      const body = await call(path);
      (body.response || []).forEach((entry) => {
        const rawId = sport === "football" ? entry.fixture?.id : entry.game?.id;
        const parsed = rawId && parseOdds(sport, entry);
        if (parsed) day.odds[rawId] = parsed;
      });
    }
    day.oddsAt = Date.now();
  }

  async function refresh(sport, data) {
    const call = makeCaller(sport);
    const now = Date.now();
    const today = parisDate(0, now);
    const tomorrow = parisDate(1, now);
    const yesterday = parisDate(-1, now);
    await fetchDay(sport, call, data, today);
    if (!data.days[tomorrow] || now - data.days[tomorrow].fetchedAt > TOMORROW_REFRESH_MS) await fetchDay(sport, call, data, tomorrow);
    // Les matchs du soir (et les sports US, la nuit) finissent apres minuit: on reprend la veille tant qu'il en reste.
    const yDay = data.days[yesterday];
    if (yDay && yDay.fixtures.some((fixture) => !FINISHED.has(fixture.status) && !VOID.has(fixture.status) && fixture.ts < now)) {
      await fetchDay(sport, call, data, yesterday);
    }
    for (const date of [today, tomorrow]) {
      const day = data.days[date];
      if (day && now - (day.oddsAt || 0) > ODDS_REFRESH_MS && (await budgetLeft(sport)) > 12) await fetchOdds(sport, call, data, date);
    }
    Object.keys(data.days).forEach((date) => {
      if (![yesterday, today, tomorrow].includes(date)) delete data.days[date];
    });
    data.updatedAt = now;
    data.error = "";
  }

  async function loadSport(sport) {
    const raw = await store.get(`sports:data:v1:${sport}`);
    try {
      return raw ? JSON.parse(raw) : { updatedAt: 0, days: {}, results: {}, error: "" };
    } catch {
      return { updatedAt: 0, days: {}, results: {}, error: "" };
    }
  }

  async function getSport(sport) {
    const data = await loadSport(sport);
    if (Date.now() - data.updatedAt > REFRESH_MS && (await store.setNxPx(`sports:lock:${sport}`, "1", 60000))) {
      try {
        await refresh(sport, data);
      } catch (error) {
        data.error = String(error.message || error).slice(0, 200);
        // En cas d'erreur on ne reessaie pas avant 20 minutes, pour ne pas bruler le quota.
        data.updatedAt = Date.now() - REFRESH_MS + 20 * 60 * 1000;
      } finally {
        await store.set(`sports:data:v1:${sport}`, JSON.stringify(data));
        await store.del(`sports:lock:${sport}`);
      }
    }
    return data;
  }

  function publicView(bySport) {
    const now = Date.now();
    const dates = [parisDate(-1, now), parisDate(0, now), parisDate(1, now)];
    const results = {};
    const sports = [];
    Object.entries(bySport).forEach(([sport, data]) => {
      Object.assign(results, data.results);
      sports.push({ id: sport, label: SPORTS[sport].label, updatedAt: data.updatedAt, error: data.error || "", threeWay: SPORTS[sport].threeWay });
    });
    const days = dates.map((date, index) => ({
      date,
      label: ["Hier", "Aujourd'hui", "Demain"][index],
      fixtures: Object.entries(bySport).flatMap(([sport, data]) => {
        const day = data.days[date];
        if (!day) return [];
        return day.fixtures.map((fixture) => {
          const odds = day.odds?.[fixture.rawId];
          return {
            id: `${sport}:${fixture.rawId}`,
            sport,
            ts: fixture.ts,
            status: fixture.status,
            elapsed: fixture.elapsed,
            league: { ...fixture.league, name: SPORTS[sport].leagues.get(fixture.league.id) || fixture.league.name },
            home: fixture.home,
            away: fixture.away,
            goals: fixture.score,
            odds: odds?.odds || null,
            bookmaker: odds?.bookmaker || ""
          };
        });
      })
    }));
    const updatedAt = Math.max(0, ...sports.map((sport) => sport.updatedAt));
    const errors = sports.filter((sport) => sport.error);
    return {
      updatedAt,
      nextUpdate: updatedAt ? updatedAt + REFRESH_MS : 0,
      sports,
      error: errors.length === sports.length && errors.length ? errors[0].error : "",
      days,
      results
    };
  }

  async function get() {
    if (mock) return publicView(mockData());
    if (!key) {
      const empty = Object.fromEntries(Object.keys(SPORTS).map((sport) => [sport, { updatedAt: 0, days: {}, results: {}, error: "" }]));
      return { ...publicView(empty), error: "Les matchs ne sont pas encore branchés (clé API manquante sur le serveur)." };
    }
    const entries = await Promise.all(Object.keys(SPORTS).map(async (sport) => {
      try {
        return [sport, await getSport(sport)];
      } catch (error) {
        return [sport, { updatedAt: 0, days: {}, results: {}, error: String(error.message || error) }];
      }
    }));
    return publicView(Object.fromEntries(entries));
  }

  return { get };
}

// Donnees factices pour tester l'interface en local (FOOTBALL_MOCK=1).
function mockData() {
  const now = Date.now();
  const sets = {
    football: [[61, "France", "Paris SG", "Olympique de Marseille"], [61, "France", "Lyon", "Monaco"], [39, "England", "Arsenal", "Chelsea"], [140, "Spain", "Real Madrid", "Barcelona"], [253, "USA", "Inter Miami", "LA Galaxy"]],
    basketball: [[12, "USA", "Los Angeles Lakers", "Boston Celtics"], [12, "USA", "Golden State Warriors", "Denver Nuggets"], [120, "Europe", "Real Madrid", "Olympiacos"]],
    hockey: [[57, "USA", "Montreal Canadiens", "Toronto Maple Leafs"]],
    americanFootball: [[1, "USA", "Kansas City Chiefs", "Buffalo Bills"]],
    baseball: []
  };
  const bySport = {};
  Object.entries(sets).forEach(([sport, games], sportIndex) => {
    const data = { updatedAt: now - 9 * 60000, days: {}, results: {}, error: "" };
    [-1, 0, 1].forEach((offset) => {
      const fixtures = games.map(([lid, country, home, away], index) => {
        const ts = new Date(`${parisDate(offset, now)}T00:00:00`).getTime() + (13 + ((index * 2 + sportIndex) % 9)) * 3600000;
        const past = ts + 2.5 * 3600000 < now;
        const live = ts < now && !past;
        const big = sport === "basketball" ? 90 : sport === "americanFootball" ? 14 : 0;
        const sh = big + ((index * 7 + offset + 3) % 4) * (big ? 6 : 1);
        const sa = big + ((index * 5 + offset + 1) % 3) * (big ? 7 : 1);
        return {
          rawId: 5000 + (offset + 1) * 100 + index,
          ts,
          status: past ? "FT" : live ? (sport === "football" ? "2H" : "Q3") : "NS",
          elapsed: live ? 61 : null,
          league: { id: lid, name: SPORTS[sport].leagues.get(lid), country, logo: "", season: 2026 },
          home: { name: home, logo: "" },
          away: { name: away, logo: "" },
          score: { home: past || live ? sh : null, away: past || live ? sa : null },
          final: { home: past ? sh : null, away: past ? sa : null }
        };
      });
      const odds = {};
      fixtures.forEach((fixture, index) => {
        const value = { home: 1.5 + index * 0.35, away: 2.6 - index * 0.2 };
        if (SPORTS[sport].threeWay) value.draw = 3.3 + index * 0.1;
        odds[fixture.rawId] = { odds: value, bookmaker: "Bet365" };
      });
      data.days[parisDate(offset, now)] = { fixtures, odds, fetchedAt: now, oddsAt: now };
    });
    Object.values(data.days).forEach((day) => {
      day.fixtures.forEach((fixture) => {
        if (fixture.status !== "FT") return;
        const { home, away } = fixture.final;
        let outcome = home > away ? "home" : home < away ? "away" : "draw";
        if (outcome === "draw" && !SPORTS[sport].threeWay) outcome = "void";
        data.results[`${sport}:${fixture.rawId}`] = { outcome, home, away, ts: fixture.ts };
      });
    });
    bySport[sport] = data;
  });
  return bySport;
}
