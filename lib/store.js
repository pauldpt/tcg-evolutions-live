// Petit client Redis (REST Upstash, sans dependance) + version memoire pour les tests locaux.

export function createStore(env = process.env) {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) return createUpstashStore(url, token);
  // Une seule base memoire partagee par toutes les API (sinon le courrier du combat n'arrive pas a l'HDV en local).
  globalThis.__tcgMemoryStore ||= createMemoryStore();
  return globalThis.__tcgMemoryStore;
}

function createUpstashStore(url, token) {
  async function command(...args) {
    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(args)
    });
    const data = await response.json();
    if (data.error) throw new Error(`Redis: ${data.error}`);
    return data.result;
  }
  async function pipeline(commands) {
    if (!commands.length) return [];
    const response = await fetch(`${url}/pipeline`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(commands)
    });
    const data = await response.json();
    return data.map((entry) => {
      if (entry.error) throw new Error(`Redis: ${entry.error}`);
      return entry.result;
    });
  }
  return {
    kind: "upstash",
    get: (key) => command("GET", key),
    set: (key, value) => command("SET", key, value),
    setNxPx: async (key, value, ms) => (await command("SET", key, value, "NX", "PX", ms)) === "OK",
    setNx: async (key, value) => (await command("SET", key, value, "NX")) === "OK",
    setEx: (key, value, seconds) => command("SET", key, value, "EX", seconds),
    expire: (key, seconds) => command("EXPIRE", key, seconds),
    del: (...keys) => command("DEL", ...keys),
    mget: async (keys) => (keys.length ? command("MGET", ...keys) : []),
    sadd: (key, member) => command("SADD", key, member),
    srem: (key, member) => command("SREM", key, member),
    smembers: (key) => command("SMEMBERS", key),
    scard: (key) => command("SCARD", key),
    zadd: (key, score, member) => command("ZADD", key, score, member),
    zrem: (key, member) => command("ZREM", key, member),
    zrangeByScore: (key, min, max, limit = 100) => command("ZRANGEBYSCORE", key, min, max, "LIMIT", 0, limit),
    lpush: (key, value) => command("LPUSH", key, value),
    lrange: (key, start, stop) => command("LRANGE", key, start, stop),
    ltrim: (key, start, stop) => command("LTRIM", key, start, stop),
    incrEx: async (key, seconds) => {
      const [count] = await pipeline([["INCR", key], ["EXPIRE", key, seconds, "NX"]]);
      return count;
    },
    // Liste les cles qui correspondent au motif (page admin uniquement).
    scan: async (pattern, max = 5000) => {
      const out = [];
      let cursor = "0";
      do {
        const [next, found] = await command("SCAN", cursor, "MATCH", pattern, "COUNT", 1000);
        cursor = String(next);
        out.push(...found);
      } while (cursor !== "0" && out.length < max);
      return [...new Set(out)];
    },
    pipeline
  };
}

export function createMemoryStore() {
  const data = new Map();
  const expires = new Map();
  const alive = (key) => {
    const at = expires.get(key);
    if (at && at <= Date.now()) {
      data.delete(key);
      expires.delete(key);
    }
    return data.has(key);
  };
  const setOf = (key) => {
    if (!alive(key)) data.set(key, new Set());
    return data.get(key);
  };
  const zOf = (key) => {
    if (!alive(key)) data.set(key, new Map());
    return data.get(key);
  };
  const listOf = (key) => {
    if (!alive(key)) data.set(key, []);
    return data.get(key);
  };
  return {
    kind: "memory",
    scan: async (pattern) => {
      const re = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
      return [...data.keys()].filter((key) => alive(key) && re.test(key));
    },
    get: async (key) => (alive(key) ? data.get(key) : null),
    set: async (key, value) => { data.set(key, value); expires.delete(key); return "OK"; },
    setNxPx: async (key, value, ms) => {
      if (alive(key)) return false;
      data.set(key, value);
      expires.set(key, Date.now() + ms);
      return true;
    },
    setNx: async (key, value) => {
      if (alive(key)) return false;
      data.set(key, value);
      expires.delete(key);
      return true;
    },
    setEx: async (key, value, seconds) => { data.set(key, value); expires.set(key, Date.now() + seconds * 1000); return "OK"; },
    expire: async (key, seconds) => { if (!alive(key)) return 0; expires.set(key, Date.now() + seconds * 1000); return 1; },
    del: async (...keys) => keys.reduce((count, key) => count + (data.delete(key) ? 1 : 0), 0),
    mget: async (keys) => keys.map((key) => (alive(key) ? data.get(key) : null)),
    sadd: async (key, member) => { setOf(key).add(member); return 1; },
    srem: async (key, member) => (setOf(key).delete(member) ? 1 : 0),
    smembers: async (key) => [...setOf(key)],
    scard: async (key) => setOf(key).size,
    zadd: async (key, score, member) => { zOf(key).set(member, Number(score)); return 1; },
    zrem: async (key, member) => (zOf(key).delete(member) ? 1 : 0),
    zrangeByScore: async (key, min, max, limit = 100) => [...zOf(key).entries()]
      .filter(([, score]) => score >= Number(min === "-inf" ? -Infinity : min) && score <= Number(max === "+inf" ? Infinity : max))
      .sort((a, b) => a[1] - b[1])
      .slice(0, limit)
      .map(([member]) => member),
    lpush: async (key, value) => listOf(key).unshift(value),
    lrange: async (key, start, stop) => listOf(key).slice(start, stop === -1 ? undefined : stop + 1),
    ltrim: async (key, start, stop) => { data.set(key, listOf(key).slice(start, stop === -1 ? undefined : stop + 1)); return "OK"; },
    incrEx: async (key, seconds) => {
      const next = (Number(alive(key) ? data.get(key) : 0) || 0) + 1;
      data.set(key, next);
      if (!expires.has(key)) expires.set(key, Date.now() + seconds * 1000);
      return next;
    }
  };
}
