import { createStore } from "../lib/store.js";
import { createSports } from "../lib/sports.js";

const store = createStore();
const sports = createSports(store);

export const config = { maxDuration: 30 };

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  if (req.method === "OPTIONS") return res.status(204).end();
  try {
    const data = await sports.get();
    // Le CDN garde la reponse 2 minutes: meme avec beaucoup de joueurs, la base est peu sollicitee.
    res.setHeader("Cache-Control", "public, s-maxage=120, stale-while-revalidate=600");
    return res.status(200).json(data);
  } catch (error) {
    console.error(error);
    res.setHeader("Cache-Control", "no-store");
    return res.status(500).json({ error: "Les matchs sont indisponibles pour le moment.", days: [], results: {}, sports: [] });
  }
}
