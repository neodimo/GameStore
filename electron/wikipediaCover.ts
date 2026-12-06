/**
 * Last-resort box art from the game's English Wikipedia article.
 *
 * Video game articles carry the official retail cover in their infobox, and
 * it needs no API key, so it covers the titles libretro's No-Intro packs and
 * the optional keyed providers (IGDB, TheGamesDB) still miss. Every rule here
 * exists to keep that strictly official:
 *
 * - The article title must equal the catalog title once normalized, after
 *   dropping a Wikipedia disambiguator such as "(video game)".
 * - The article must be in that console's games category, so a same-named
 *   film, novel or other-console port is never used.
 * - The infobox image must be a file hosted on English Wikipedia itself.
 *   Cover scans are non-free and can only live there; logos, photos and
 *   user-made art sit on Wikimedia Commons and are rejected.
 * - Filenames that name a logo, screenshot or title screen are rejected.
 */
import { app } from "electron";
import fs from "node:fs/promises";
import path from "node:path";

const API = "https://en.wikipedia.org/w/api.php";

const CATEGORIES: Record<string, string> = {
  PS1: "Category:PlayStation (console) games",
  PS2: "Category:PlayStation 2 games",
  N64: "Category:Nintendo 64 games",
  SAT: "Category:Sega Saturn games",
  DC: "Category:Dreamcast games",
  X360: "Category:Xbox 360 games",
};

const NOT_A_COVER = /logo|screen ?shot|gameplay|title[ _]screen|wordmark|\.svg$/i;

/** Same folding the renderer uses for title equality. */
export const normalizeWikiTitle = (title: string) =>
  title
    .replace(/\s*\([^)]*\)\s*$/, "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/³/g, "3")
    .replace(/&/g, " and ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** The `image` field of the article's first infobox, as a bare filename. */
export const infoboxImage = (wikitext: string): string | null => {
  const match = /\|\s*image\s*=\s*(?:\[\[\s*)?(?:File:|Image:)?\s*([^\]|\n}]+)/i.exec(wikitext);
  const name = match?.[1]?.trim();
  return name && /\.(png|jpe?g|gif|webp)$/i.test(name) ? name : null;
};

type Page = {
  title: string;
  categories?: { title: string }[];
  revisions?: { slots?: { main?: { content?: string } } }[];
};
type ImagePage = { imagerepository?: string; imageinfo?: { url?: string }[] };

let queue: Promise<void> = Promise.resolve();
let nextRequestAt = 0;
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const userAgent = () => `GameStore/${app.getVersion()} (desktop game catalog)`;

export type WikipediaCover = { url: string; title: string; source: string };

/** Wikipedia answers 429 when asked too quickly; callers may retry later. */
export class WikipediaBusyError extends Error {}

export const findWikipediaCover = async (
  title: string,
  platform: string,
  fetcher: typeof fetch = fetch,
  spacingMs = 1_000,
): Promise<WikipediaCover | null> => {
  const category = CATEGORIES[platform];
  const wanted = normalizeWikiTitle(title);
  if (!category || !wanted) return null;

  const request = async (params: Record<string, string>) => {
    const scheduled = queue.then(async () => {
      const delay = Math.max(0, nextRequestAt - Date.now());
      if (delay) await pause(delay);
      nextRequestAt = Date.now() + spacingMs;
      const url = new URL(API);
      for (const [key, value] of Object.entries({
        ...params,
        format: "json",
        formatversion: "2",
        origin: "*",
      }))
        url.searchParams.set(key, value);
      return fetcher(url, { headers: { "User-Agent": userAgent() } });
    });
    queue = scheduled.then(() => undefined, () => undefined);
    const response = await scheduled;
    if (response.status === 429) {
      const retry = Number(response.headers.get("retry-after")) || 30;
      nextRequestAt = Math.max(nextRequestAt, Date.now() + retry * 1000);
      throw new WikipediaBusyError("Wikipedia is rate limiting; try again shortly.");
    }
    if (!response.ok) throw new Error(`Wikipedia returned ${response.status}`);
    return (await response.json()) as any;
  };

  const search = await request({
    action: "query",
    generator: "search",
    gsrsearch: `${title} video game`,
    gsrlimit: "8",
    prop: "revisions|categories",
    rvprop: "content",
    rvslots: "main",
    rvsection: "0",
    clcategories: category,
    redirects: "1",
  });
  const pages = (search?.query?.pages ?? []) as Page[];
  const page = pages.find(
    (candidate) =>
      normalizeWikiTitle(candidate.title) === wanted &&
      candidate.categories?.some((item) => item.title === category),
  );
  const file = page && infoboxImage(page.revisions?.[0]?.slots?.main?.content ?? "");
  if (!page || !file || NOT_A_COVER.test(file)) return null;

  const info = await request({
    action: "query",
    titles: `File:${file}`,
    prop: "imageinfo",
    iiprop: "url",
  });
  const image = (info?.query?.pages ?? [])[0] as ImagePage | undefined;
  const url = image?.imageinfo?.[0]?.url;
  // "local" means the file is uploaded to English Wikipedia (non-free cover
  // art); "shared" means Commons, which never hosts retail cover scans.
  if (!url || image?.imagerepository !== "local") return null;
  if (!/^https:\/\/upload\.wikimedia\.org\/wikipedia\/en\//.test(url)) return null;
  const clean = new URL(url);
  clean.search = "";
  return { url: clean.toString(), title: page.title, source: "Wikipedia" };
};

/**
 * Answers, found or not, are kept on disk for 30 days so a catalog scroll asks
 * Wikipedia about each game once rather than on every launch. A rate-limited
 * lookup is not cached and is retried the next time the card is shown.
 */
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
type CacheEntry = { at: number; cover: WikipediaCover | null };
let cache: Record<string, CacheEntry> | null = null;
let writing: Promise<void> = Promise.resolve();
const cachePath = () => path.join(app.getPath("userData"), "wikipedia-covers.json");

const loadCache = async () => {
  if (cache) return cache;
  try {
    cache = JSON.parse(await fs.readFile(cachePath(), "utf8")) as Record<string, CacheEntry>;
  } catch {
    cache = {};
  }
  return cache;
};

export const getWikipediaCover = async (title: string, platform: string) => {
  const store = await loadCache();
  const key = `${platform}:${normalizeWikiTitle(title)}`;
  const hit = store[key];
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.cover;
  const cover = await findWikipediaCover(title, platform);
  store[key] = { at: Date.now(), cover };
  writing = writing.then(async () => {
    const target = cachePath();
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(`${target}.part`, JSON.stringify(store), "utf8");
    await fs.rename(`${target}.part`, target);
  }).catch(() => undefined);
  return cover;
};
