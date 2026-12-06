import { app } from "electron";
import path from "node:path";
import fs from "node:fs/promises";
import { libretroRepository } from "./libretroMirror";

/**
 * Libretro publishes one thumbnail file per No-Intro release, per console.
 * Matching a catalog title needs the whole filename list, so each system's
 * index is fetched once and cached on disk; the renderer does the scoring
 * locally afterwards.
 *
 * The system used to be a module constant reading `Sony - PlayStation`, which
 * is why no non-PlayStation console could ever resolve artwork. It is now a
 * caller-supplied parameter, validated against the registry so a request can
 * only ever name a console the app actually carries.
 */
const FOLDERS = ["Named_Boxarts", "Named_Titles", "Named_Snaps"] as const;
export type ArtFolder = (typeof FOLDERS)[number];
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * An empty listing is rechecked after six hours instead of a week. When the
 * thumbnail server was down it answered 404 for every folder, and caching that
 * as "this console has no covers" blanked every unseeded card for seven days.
 */
const EMPTY_TTL_MS = 6 * 60 * 60 * 1000;
const HREF = /href="([^"]+\.png)"/gi;

/**
 * Every Libretro system the catalog may ask for. Kept as an explicit allowlist
 * rather than derived from the renderer's request, so an arbitrary path can
 * never be appended to the thumbnail host.
 */
const SYSTEMS = new Set([
  "Sony%20-%20PlayStation",
  "Sony%20-%20PlayStation%202",
  "Nintendo%20-%20Nintendo%2064",
  "Sega%20-%20Saturn",
  "Microsoft%20-%20Xbox%20360",
  "Sega%20-%20Dreamcast",
  "FBNeo%20-%20Arcade%20Games",
]);

export type ArtIndex = {
  system: string;
  folder: string;
  files: string[];
  fetchedAt: number;
};

/**
 * Cached per system as well as per folder. Sharing one cache file across
 * consoles would hand the N64 catalog a list of PlayStation filenames, which is
 * how a title collision picks the wrong box art.
 */
const cacheFile = (system: string, folder: string) =>
  path.join(
    app.getPath("userData"),
    "art-index",
    `${decodeURIComponent(system).replace(/[^a-z0-9]+/gi, "-")}.${folder}.json`,
  );

const readCache = async (
  system: string,
  folder: string,
): Promise<ArtIndex | null> => {
  try {
    const cached = JSON.parse(
      await fs.readFile(cacheFile(system, folder), "utf8"),
    ) as ArtIndex;
    // A known console may publish no files for an optional media folder. Keep
    // that empty result for the TTL too; otherwise every gallery mount retries
    // the same 404 and turns "no provider media" into a renderer error.
    return Array.isArray(cached.files) ? cached : null;
  } catch {
    return null;
  }
};

const parseListing = (html: string) => {
  const files = new Set<string>();
  for (const [, href] of html.matchAll(HREF)) {
    try {
      files.add(decodeURIComponent(href));
    } catch {
      files.add(href);
    }
  }
  return [...files];
};

const userAgent = () => ({ "User-Agent": `GameStore/${app.getVersion()}` });

/** The listing from thumbnails.libretro.com; null when the server is unusable. */
const downloadFromServer = async (
  system: string,
  folder: ArtFolder,
): Promise<string[] | null> => {
  try {
    const response = await fetch(
      `https://thumbnails.libretro.com/${system}/${folder}/`,
      { headers: userAgent() },
    );
    if (!response.ok) return null;
    const files = parseListing(await response.text());
    return files.length ? files : null;
  } catch {
    return null;
  }
};

type GitTree = { tree?: { path: string; type: string; sha: string }[]; truncated?: boolean };

/**
 * The same listing from the `libretro-thumbnails/<System>` GitHub repository.
 * Two small requests (repository root, then the one folder) rather than a
 * recursive tree, which for PlayStation 2 is too large for the API to return.
 * Returns [] when GitHub confirms the folder does not exist, and throws when
 * GitHub itself is unreachable or rate-limited.
 */
export const downloadFromGitHub = async (
  system: string,
  folder: ArtFolder,
  fetcher: typeof fetch = fetch,
): Promise<string[]> => {
  const base = `https://api.github.com/repos/libretro-thumbnails/${encodeURIComponent(
    libretroRepository(system),
  )}/git/trees`;
  const headers = { ...userAgent(), Accept: "application/vnd.github+json" };
  const root = await fetcher(`${base}/master`, { headers });
  if (root.status === 404) return [];
  if (!root.ok) throw new Error(`GitHub thumbnails returned ${root.status}`);
  const entry = ((await root.json()) as GitTree).tree?.find(
    (item) => item.type === "tree" && item.path === folder,
  );
  if (!entry) return [];
  const listing = await fetcher(`${base}/${entry.sha}`, { headers });
  if (!listing.ok) throw new Error(`GitHub thumbnails returned ${listing.status}`);
  return (((await listing.json()) as GitTree).tree ?? [])
    .filter((item) => item.type === "blob" && /\.png$/i.test(item.path))
    .map((item) => item.path);
};

const download = async (
  system: string,
  folder: ArtFolder,
): Promise<ArtIndex> => {
  // Xbox 360, for example, has a tiny Boxarts pack but no Libretro Snaps or
  // Titles folders. Those are optional gallery sources, so a folder neither
  // source carries is an empty index and EmuMovies/longplay take over.
  const files =
    (await downloadFromServer(system, folder)) ??
    (await downloadFromGitHub(system, folder));
  return { system, folder, files, fetchedAt: Date.now() };
};

/**
 * Returns the cached index unless it is older than the TTL or a refresh is
 * forced. A failed refresh falls back to stale data rather than leaving the
 * catalog with no artwork at all.
 */
export const getArtIndex = async (
  system: string,
  folder: string,
  force = false,
): Promise<ArtIndex> => {
  if (!SYSTEMS.has(system))
    throw new Error(`Unsupported thumbnail system: ${system}`);
  if (!FOLDERS.includes(folder as ArtFolder))
    throw new Error(`Unsupported thumbnail folder: ${folder}`);
  const cached = await readCache(system, folder);
  const ttl = cached?.files.length ? TTL_MS : EMPTY_TTL_MS;
  if (cached && !force && Date.now() - cached.fetchedAt < ttl) return cached;
  try {
    const fresh = await download(system, folder as ArtFolder);
    await fs.mkdir(path.dirname(cacheFile(system, folder)), { recursive: true });
    await fs.writeFile(
      cacheFile(system, folder),
      JSON.stringify(fresh),
      "utf8",
    );
    return fresh;
  } catch (error) {
    if (cached) return cached;
    throw error;
  }
};
