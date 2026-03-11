import Parallel from "parallel-web";
import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import { z } from "zod";

const parallel = new Parallel({ apiKey: process.env.PARALLEL_API_KEY });
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

export type TeamSlug = "mi" | "csk";

/** Shot-type percentages vs pace (0–100). Used by sim for outcome modifiers. All fields required; use null when unknown. */
export const VsPaceStatsSchema = z.object({
  pull: z.number().min(0).max(100).nullable(),
  drive: z.number().min(0).max(100).nullable(),
  cut: z.number().min(0).max(100).nullable(),
  flick: z.number().min(0).max(100).nullable(),
  defend: z.number().min(0).max(100).nullable(),
});
export type VsPaceStats = z.infer<typeof VsPaceStatsSchema>;

/** Shot-type percentages vs spin (0–100). All fields required; use null when unknown. */
export const VsSpinStatsSchema = z.object({
  lofted: z.number().min(0).max(100).nullable(),
  nudge: z.number().min(0).max(100).nullable(),
  sweep: z.number().min(0).max(100).nullable(),
  drive: z.number().min(0).max(100).nullable(),
  defend: z.number().min(0).max(100).nullable(),
});
export type VsSpinStats = z.infer<typeof VsSpinStatsSchema>;

/** Structured stats extracted from content for sim modifiers. All fields required; use null when unknown. */
export const PlayerStatsSchema = z.object({
  iplStrikeRate: z.number().min(0).max(250).nullable(),
  iplAverageVsPace: z.number().min(0).max(100).nullable(),
  iplAverageVsSpin: z.number().min(0).max(100).nullable(),
  vsPace: VsPaceStatsSchema.nullable(),
  vsSpin: VsSpinStatsSchema.nullable(),
  recentForm: z.string().max(200).nullable(),
});
export type PlayerStats = z.infer<typeof PlayerStatsSchema>;

/** Full structured output from the LLM: narrative persona + typed stats. */
export const PlayerPersonaOutputSchema = z.object({
  persona: z.string().describe("Narrative persona block for the agent (2-4 short paragraphs + key stats bullets)"),
  stats: PlayerStatsSchema.describe("Numerical stats for sim modifiers; extract from content where available"),
});
export type PlayerPersonaOutput = z.infer<typeof PlayerPersonaOutputSchema>;

export interface PlayerData {
  name: string;
  team: TeamSlug;
  persona: string;
  stats: PlayerStats;
  rawStats?: unknown;
}

const PREFERRED_DOMAINS = ["cricmetric", "cricbuzz", "espncricinfo", "wikipedia", "cricinfo", "iplt20"];
const MAX_URLS_TO_EXTRACT = 4;
const MAX_CONTENT_CHARS = 25000;

const CRICMETRIC_SAGE_BASE = "https://www.cricmetric.com/sage/";

/**
 * Build Cricmetric Sage URL for a player (compulsory source for stats).
 * Sage uses ?q= for natural-language queries.
 */
export function getCricmetricSageUrl(playerName: string): string {
  const q = encodeURIComponent(playerName + " IPL stats batting strike rate average vs pace spin");
  return CRICMETRIC_SAGE_BASE + "?q=" + q;
}
const PERSONA_MAX_TOKENS = 1024;
const PERSONA_TEMPERATURE = 0.65;

/**
 * Search for high-quality sources about a player using Parallel Search API.
 */
export async function searchPlayerSources(playerName: string) {
  console.log("[Parallel Search] Starting search for:", playerName);
  const search = await parallel.beta.search({
    objective: `Latest IPL stats, batting/bowling style, strengths vs pace/spin, personality, nickname for ${playerName}. Prefer cricbuzz, espncricinfo, reliable cricket sites.`,
    search_queries: [
      `${playerName} IPL stats vs pace spin shots sixes`,
      `${playerName} playing style personality traits nickname`,
    ],
    mode: "fast",
    excerpts: { max_chars_per_result: 12000 },
  });
  console.log("[Parallel Search] search_id:", (search as { search_id?: string }).search_id);
  console.log("[Parallel Search] Results count:", search.results?.length ?? 0);
  search.results?.forEach((r, i) => {
    const excerptPreview = r.excerpts?.[0]?.slice(0, 120) ?? "(no excerpt)";
    console.log(`  [${i + 1}] ${r.title ?? "(no title)"}`);
    console.log(`      URL: ${r.url}`);
    console.log(`      Excerpt: ${excerptPreview}${(r.excerpts?.[0]?.length ?? 0) > 120 ? "..." : ""}`);
  });
  return search;
}

/**
 * Pick best URLs from search results (prefer known cricket domains).
 */
export function pickBestUrls(
  results: Array<{ url: string; title?: string | null }>,
  maxUrls: number = MAX_URLS_TO_EXTRACT
): string[] {
  const byDomain = results.filter((r) =>
    PREFERRED_DOMAINS.some((d) => r.url.toLowerCase().includes(d))
  );
  const rest = results.filter((r) => !byDomain.includes(r));
  const ordered = [...byDomain, ...rest];
  const urls = ordered.slice(0, maxUrls).map((r) => r.url);
  console.log("[pickBestUrls] Selected", urls.length, "URLs (preferred domains first):");
  urls.forEach((u, i) => console.log(`  ${i + 1}. ${u}`));
  return urls;
}

/**
 * Extract clean content from given URLs using Parallel Extract API.
 */
export async function extractFromUrls(urls: string[], playerName: string) {
  console.log("[Parallel Extract] Extracting from", urls.length, "URLs for:", playerName);
  const extract = await parallel.beta.extract({
    urls,
    objective: `Extract IPL career stats (runs, avg, SR, vs pace/spin, sixes/fours), playing style description, strengths/weaknesses, personality traits, nickname for ${playerName}.`,
    excerpts: true,
    full_content: false,
  });
  const extractId = (extract as { extract_id?: string }).extract_id;
  console.log("[Parallel Extract] extract_id:", extractId);
  console.log("[Parallel Extract] Errors (failed URLs):", extract.errors?.length ?? 0);
  extract.errors?.forEach((e) => console.log("  -", e.url, e.error_type, e.http_status_code));
  console.log("[Parallel Extract] Results:");
  let allContent = "";
  extract.results.forEach((r, i) => {
    const excerptCount = r.excerpts?.length ?? 0;
    const totalChars = r.excerpts?.reduce((sum, e) => sum + e.length, 0) ?? 0;
    console.log(`  [${i + 1}] ${r.title ?? "(no title)"}`);
    console.log(`      URL: ${r.url}`);
    console.log(`      Excerpts: ${excerptCount}, total chars: ${totalChars}`);
    if (r.excerpts?.length) {
      allContent += `\n\n--- ${r.title ?? r.url} ---\n` + r.excerpts.join("\n\n");
    }
  });
  console.log("[Parallel Extract] Combined content length:", allContent.trim().length, "chars");
  return allContent.trim();
}

/**
 * Synthesize persona + structured stats from extracted content using OpenAI SDK structured output.
 */
export async function synthesizePersona(
  playerName: string,
  team: string,
  content: string
): Promise<PlayerPersonaOutput> {
  const truncated = content.slice(0, MAX_CONTENT_CHARS);

  const completion = await openai.chat.completions.parse({
    model: "gpt-4o-mini",
    messages: [
      {
        role: "system",
        content: `You create agent personas for a cricket simulation. Use ONLY the provided content. Do not invent stats. For "persona", write 2-4 short paragraphs: role/nickname, temperament, playing style (with IPL avg vs pace/spin, strike rate), personality, and sim role-play instruction. End with "Key stats" bullets (vs pace %, vs spin %, recent form). For "stats", fill numbers only where the content supports them: iplStrikeRate, iplAverageVsPace, iplAverageVsSpin (IPL averages), vsPace (pull/drive/cut/flick/defend as 0-100 percentages), vsSpin (lofted/nudge/sweep/drive/defend 0-100), recentForm (short string). Omit any field not clearly in the content.`,
      },
      {
        role: "user",
        content: `Player: ${playerName} (${team.toUpperCase()}).\n\nContent:\n${truncated}`,
      },
    ],
    max_tokens: PERSONA_MAX_TOKENS,
    temperature: PERSONA_TEMPERATURE,
    response_format: zodResponseFormat(PlayerPersonaOutputSchema, "player_persona"),
  });

  const parsed = completion.choices[0]?.message?.parsed;
  if (!parsed || !parsed.persona) {
    throw new Error("OpenAI returned empty or invalid persona");
  }
  return {
    persona: parsed.persona,
    stats: parsed.stats ?? {},
  };
}

/**
 * Full scrape pipeline: search → pick URLs → extract → synthesize persona.
 */
export async function scrapePlayer(
  playerName: string,
  team: TeamSlug
): Promise<PlayerData> {
  console.log("\n========== Scrape started:", playerName, "(" + team.toUpperCase() + ") ==========");
  const search = await searchPlayerSources(playerName);
  if (!search.results?.length) {
    throw new Error("No search results found for " + playerName);
  }

  const searchUrls = pickBestUrls(search.results);
  if (searchUrls.length === 0) {
    throw new Error("No suitable URLs found for " + playerName);
  }

  const cricmetricUrl = getCricmetricSageUrl(playerName);
  const urls = [cricmetricUrl, ...searchUrls];
  console.log("[Scrape] Using Cricmetric Sage (compulsory):", cricmetricUrl);

  const content = await extractFromUrls(urls, playerName);
  if (!content) {
    throw new Error("No content extracted for " + playerName);
  }

  const { persona, stats } = await synthesizePersona(playerName, team.toUpperCase(), content);
  console.log("[OpenAI] Done. Persona length:", persona.length, "chars. Stats:", JSON.stringify(stats));
  console.log("========== Scrape finished:", playerName, "==========\n");

  const result: PlayerData = {
    name: playerName,
    team,
    persona,
    stats: stats ?? {},
  };
  return result;
}
