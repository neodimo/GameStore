import fs from "node:fs/promises";
import path from "node:path";
import { libraryFolderForPlatformId } from "./devicePlatforms";
import {
  parseRecompLibrary,
  recompTitleKey,
  type RecompCatalog,
  type RecompInstalled,
} from "./recompCatalog";

/**
 * Recomp Launcher integration: the parts that touch the network and the disk.
 *
 * The matcher itself is pure and lives in `recompCatalog.ts`; this module
 * fetches the launcher's published catalog, reads the launcher's own library
 * file to learn which recomps are already set up on this machine, and finds
 * (and on request removes) the original downloads GameStore acquired for a game
 * once the launcher's copy has superseded them.
 */

export const RECOMP_CATALOG_URL = "https://recomplauncher.com/pc-catalog.json";

/** The published catalog changes several times a day; half a day is fresh enough for a badge. */
const CATALOG_TTL_MS = 12 * 60 * 60 * 1000;

export type RecompCatalogSource = "remote" | "cache" | "launcher-cache" | "unavailable";

export type RecompCatalogState = {
  catalog: RecompCatalog | null;
  source: RecompCatalogSource;
  fetchedAt?: number;
  updated?: string;
  appCount: number;
  error?: string;
};

type FetchLike = typeof fetch;

const isCatalog = (value: unknown): value is RecompCatalog =>
  !!value && typeof value === "object" && Array.isArray((value as RecompCatalog).apps);

/**
 * Loads the catalog, newest source first: a fresh download, then GameStore's
 * own cached copy, then the copy Recomp Launcher keeps for itself if it is
 * installed here. Each fallback is reported as such so the UI can say how old
 * the information is rather than presenting a week-old badge as current.
 */
export async function loadRecompCatalog(args: {
  cacheDir: string;
  launcherLibraryPath: string;
  force?: boolean;
  fetchImpl?: FetchLike;
  now?: number;
}): Promise<RecompCatalogState> {
  const fetchImpl = args.fetchImpl ?? fetch;
  const now = args.now ?? Date.now();
  const cacheFile = path.join(args.cacheDir, "pc-catalog.json");
  const metaFile = path.join(args.cacheDir, "pc-catalog.meta.json");

  const readCache = async (): Promise<{ catalog: RecompCatalog; fetchedAt: number } | null> => {
    try {
      const [raw, meta] = await Promise.all([fs.readFile(cacheFile, "utf8"), fs.readFile(metaFile, "utf8")]);
      const catalog = JSON.parse(raw);
      const { fetchedAt } = JSON.parse(meta) as { fetchedAt?: number };
      return isCatalog(catalog) && typeof fetchedAt === "number" ? { catalog, fetchedAt } : null;
    } catch {
      return null;
    }
  };

  const cached = await readCache();
  if (cached && !args.force && now - cached.fetchedAt < CATALOG_TTL_MS)
    return { catalog: cached.catalog, source: "cache", fetchedAt: cached.fetchedAt, updated: cached.catalog.updated, appCount: cached.catalog.apps.length };

  let error: string | undefined;
  try {
    const response = await fetchImpl(RECOMP_CATALOG_URL, { headers: { "User-Agent": "GameStore", Accept: "application/json" } });
    if (!response.ok) throw new Error(`recomplauncher.com returned ${response.status}`);
    const catalog = await response.json();
    if (!isCatalog(catalog)) throw new Error("recomplauncher.com returned something other than its catalog.");
    await fs.mkdir(args.cacheDir, { recursive: true });
    await fs.writeFile(cacheFile, JSON.stringify(catalog));
    await fs.writeFile(metaFile, JSON.stringify({ fetchedAt: now }));
    return { catalog, source: "remote", fetchedAt: now, updated: catalog.updated, appCount: catalog.apps.length };
  } catch (cause) {
    error = cause instanceof Error ? cause.message : String(cause);
  }

  if (cached) return { catalog: cached.catalog, source: "cache", fetchedAt: cached.fetchedAt, updated: cached.catalog.updated, appCount: cached.catalog.apps.length, error };

  // Recomp Launcher keeps its own copy next to its library; a user who has the
  // launcher installed gets badges even with the network down.
  try {
    const launcherCache = path.join(path.dirname(args.launcherLibraryPath), "cache", "pc-catalog.json");
    const raw = JSON.parse(await fs.readFile(launcherCache, "utf8"));
    if (isCatalog(raw)) {
      const stat = await fs.stat(launcherCache);
      return { catalog: raw, source: "launcher-cache", fetchedAt: stat.mtimeMs, updated: raw.updated, appCount: raw.apps.length, error };
    }
  } catch {
    /* no launcher cache either */
  }
  return { catalog: null, source: "unavailable", appCount: 0, error };
}

export type RecompLauncherState = {
  installed: boolean;
  libraryPath: string;
  libraryDir?: string;
  games: Record<string, RecompInstalled>;
};

/** Reads what Recomp Launcher has set up on this machine. Absent file means no launcher. */
export async function readRecompLauncher(libraryPath: string): Promise<RecompLauncherState> {
  try {
    const raw = JSON.parse(await fs.readFile(libraryPath, "utf8")) as { settings?: { library_dir?: string } };
    return {
      installed: true,
      libraryPath,
      libraryDir: typeof raw.settings?.library_dir === "string" ? raw.settings.library_dir : undefined,
      games: parseRecompLibrary(raw),
    };
  } catch {
    return { installed: false, libraryPath, games: {} };
  }
}

export type OriginalFile = { path: string; bytes: number; kind: "folder" | "file"; fromCart: boolean };

/** Everything inside a directory, for reporting the size of a disc folder. */
const sizeOf = async (target: string): Promise<number> => {
  const stat = await fs.stat(target);
  if (!stat.isDirectory()) return stat.size;
  const entries = await fs.readdir(target, { withFileTypes: true });
  let total = 0;
  for (const entry of entries) total += await sizeOf(path.join(target, entry.name));
  return total;
};

/** Drops the region/revision tags a dump carries so it keys like the catalog title. */
const fileTitleKey = (name: string) =>
  recompTitleKey(name.replace(/\.[a-z0-9]{1,4}$/i, "").replace(/\s*[([][^)\]]*[)\]]/g, ""));

/**
 * Finds the original download GameStore holds for a game: the cart entry if it
 * is still queued, and whatever sits in the managed library folder for that
 * console under the game's name. Only whole-title equality counts, so the
 * original for "Castlevania" is never offered up as the one for "Castlevania:
 * Symphony of the Night".
 */
export async function findOriginals(root: string, title: string, platform: string): Promise<OriginalFile[]> {
  const folder = libraryFolderForPlatformId(platform);
  if (!folder) return [];
  const key = recompTitleKey(title);
  const found = new Map<string, OriginalFile>();

  try {
    const index = JSON.parse(await fs.readFile(path.join(root, "library.json"), "utf8")) as {
      cart?: { title: string; platform: string; directory: string; files: string[] }[];
    };
    for (const item of index.cart ?? []) {
      if (item.platform !== folder || recompTitleKey(item.title) !== key) continue;
      const targets = item.directory.endsWith(path.join("Games", folder)) ? item.files : [item.directory];
      for (const target of targets) {
        try {
          const stat = await fs.stat(target);
          found.set(target, { path: target, bytes: await sizeOf(target), kind: stat.isDirectory() ? "folder" : "file", fromCart: true });
        } catch {
          /* already gone */
        }
      }
    }
  } catch {
    /* no cart */
  }

  const gamesDir = path.join(root, "Games", folder);
  try {
    for (const entry of await fs.readdir(gamesDir, { withFileTypes: true })) {
      const full = path.join(gamesDir, entry.name);
      if (found.has(full) || fileTitleKey(entry.name) !== key) continue;
      found.set(full, { path: full, bytes: await sizeOf(full), kind: entry.isDirectory() ? "folder" : "file", fromCart: false });
    }
  } catch {
    /* no library folder for this console yet */
  }
  return [...found.values()];
}

/**
 * Removes the listed originals and any cart entry that pointed at them.
 * Refuses anything outside the managed `Games` tree: this is the one place
 * GameStore deletes user data, and it only deletes what it put there.
 */
export async function removeOriginals(root: string, targets: string[]): Promise<{ removed: string[]; bytes: number }> {
  const gamesRoot = path.resolve(root, "Games");
  let bytes = 0;
  const removed: string[] = [];
  for (const target of targets) {
    const resolved = path.resolve(target);
    if (resolved !== gamesRoot && !resolved.startsWith(`${gamesRoot}${path.sep}`))
      throw new Error(`Refused to delete ${target}: it is outside GameStore's library.`);
    try {
      bytes += await sizeOf(resolved);
    } catch {
      continue;
    }
    await fs.rm(resolved, { recursive: true, force: true });
    removed.push(resolved);
  }

  const indexFile = path.join(root, "library.json");
  try {
    const index = JSON.parse(await fs.readFile(indexFile, "utf8")) as { version: 1; cart: { directory: string; files: string[] }[] };
    const gone = (candidate: string) => removed.some((r) => path.resolve(candidate) === r || path.resolve(candidate).startsWith(`${r}${path.sep}`));
    const cart = index.cart.filter((item) => !gone(item.directory) && !item.files.every((file) => gone(file)));
    if (cart.length !== index.cart.length) {
      const temp = `${indexFile}.tmp`;
      await fs.writeFile(temp, JSON.stringify({ ...index, cart }, null, 2));
      await fs.rename(temp, indexFile);
    }
  } catch {
    /* no cart to prune */
  }
  return { removed, bytes };
}
