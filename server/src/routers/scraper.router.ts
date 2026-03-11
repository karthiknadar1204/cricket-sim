import { Hono } from "hono";
import { scrapePlayer, type TeamSlug } from "../controllers/scraper.controller";

const app = new Hono();

const VALID_TEAMS: TeamSlug[] = ["mi", "csk"];

app.post("/player", async (c) => {
  let body: { playerName?: string; team?: string };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const playerName =
    typeof body.playerName === "string" ? body.playerName.trim() : "";
  const team = body.team;

  if (!playerName) {
    return c.json({ error: "playerName is required" }, 400);
  }
  if (!team || !VALID_TEAMS.includes(team as TeamSlug)) {
    return c.json({ error: "team must be 'mi' or 'csk'" }, 400);
  }

  try {
    const data = await scrapePlayer(playerName, team as TeamSlug);
    return c.json(data);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Scrape failed";
    return c.json({ error: message }, 500);
  }
});

export default app;
