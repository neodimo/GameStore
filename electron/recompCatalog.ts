/**
 * Recomp Launcher catalog matching.
 *
 * Recomp Launcher (recomplauncher.com) publishes `pc-catalog.json`, the index
 * of every recompilation, decompilation and native port it can install. This
 * module answers one question for a GameStore catalog game: does a native PC
 * build of this exact title exist there, and if several do, which one should
 * the user reach for first?
 *
 * The file is shared between the Electron main process and the renderer the
 * same way `devicePlatforms.ts` is, so it must not import Electron or Node.
 *
 * Ranking rule, set by DiMo on 2026-12-05: when a game has more than one
 * solution in the launcher, lean toward the most popular one that Recomp
 * Launcher itself recommends and that runs natively on Linux. Popularity is
 * the launcher's own player count, then downloads, then stars; a Windows-only
 * build is still surfaced, but never ahead of a native Linux one.
 */

import type { LibraryFolder } from "./devicePlatforms";

export type RecompOs = "windows" | "linux" | "macos" | "android";

/** The fields of a `pc-catalog.json` app GameStore reads. Everything else is ignored. */
export type RecompCatalogApp = {
  id: string;
  name: string;
  game?: string;
  origin?: string;
  systems?: RecompOs[];
  about?: { name?: string; igdb?: number; platforms?: string[] } | null;
  /** Bundles ship several games in one app; each sub-game carries its own identity. */
  games?: { id: string; name: string; about?: { name?: string; platforms?: string[] } | null }[];
  players?: number;
  downloads?: number;
  stars?: number;
  repo?: string;
  version?: string;
  tag?: string;
  needs?: string;
  blurb?: string;
  cover?: string;
  icon?: string;
  status?: string;
  status_note?: string;
  archived?: boolean;
  /** Announced but unreleased. Not something the user can install today. */
  soon?: boolean;
  boot?: {
    kind?: string;
    files?: { how?: string; what?: string; accepts?: string } | null;
  } | null;
};

/** One row of the catalog's `titles` index: the launcher's own per-game recommendation. */
export type RecompCatalogTitle = {
  id: string;
  name: string;
  origin: string;
  pc: string[];
  /** `pc:<app id>` — the solution the launcher itself puts first for this game. */
  pick?: string;
  why?: string;
};

export type RecompCatalog = {
  apps: RecompCatalogApp[];
  titles?: RecompCatalogTitle[];
  updated?: string;
};

export type RecompTechnique = "recomp" | "decomp" | "port";

export const RECOMP_TECHNIQUE_LABELS: Record<RecompTechnique, string> = {
  recomp: "Recomp",
  decomp: "Decomp",
  port: "PC port",
};

/**
 * How the recomp consumes the user's original game, read from the catalog's
 * boot recipe. This decides whether the original download can be removed once
 * the launcher has set the game up:
 *
 *  - `copied`: the launcher copies the dump into the install (or a setup step
 *    converts it), so the original is dead weight afterwards.
 *  - `in-place`: the game is started with the path to the original, or reads
 *    it from wherever it was picked. Deleting it breaks the game.
 *  - `unknown`: the recipe does not say. Treat as in-place until the user has
 *    confirmed the game starts without the original.
 */
export type OriginalDisposition = "copied" | "in-place" | "unknown";

export type RecompSolution = {
  id: string;
  name: string;
  technique: RecompTechnique;
  systems: RecompOs[];
  nativeLinux: boolean;
  nativeWindows: boolean;
  /** Recomp Launcher's own first choice for this game. */
  recommended: boolean;
  why?: string;
  players: number;
  downloads: number;
  stars: number;
  repo?: string;
  projectUrl?: string;
  version?: string;
  needs?: string;
  status?: string;
  archived: boolean;
  original: OriginalDisposition;
  originalNote?: string;
  /** Set when the match came through a bundle's sub-game rather than the app itself. */
  bundleGame?: string;
  cover?: string;
};

export type RecompMatch = {
  gameId: string;
  /** Ranked best-first. Never empty. */
  solutions: RecompSolution[];
  best: RecompSolution;
};

/** A game record already installed through Recomp Launcher, read from its `library.json`. */
export type RecompInstalled = {
  id: string;
  name?: string;
  game?: string;
  path: string;
  version?: string;
  exe?: string;
  installedAt?: number;
};

/** The subset of a GameStore catalog record the matcher needs. */
export type RecompCatalogGame = { id: string; title: string; platform: string };

/**
 * Which catalog origins and IGDB platform names correspond to each GameStore
 * console. `origin` is the launcher's own classification and is preferred;
 * `about.platforms` catches apps the launcher filed under another console's
 * origin that still cover this console's release (an Xbox game that also
 * shipped on PS2, say).
 */
const ORIGINS: Record<string, string[]> = {
  PS1: ["ps1", "psx"],
  N64: ["n64"],
  SAT: ["saturn"],
  PS2: ["ps2"],
  X360: ["x360"],
  DC: ["dc", "dreamcast"],
};

const IGDB_PLATFORM_NAMES: Record<string, string[]> = {
  PS1: ["PlayStation"],
  N64: ["Nintendo 64"],
  SAT: ["Sega Saturn"],
  PS2: ["PlayStation 2"],
  X360: ["Xbox 360"],
  DC: ["Dreamcast"],
};

/**
 * Collapses a title to the form two catalogs are likeliest to agree on:
 * diacritics folded, punctuation gone, articles stripped from the ends, and
 * trailing region or edition parentheses removed. Only whole-key equality is
 * accepted downstream; a looser prefix match would pair "Castlevania" with
 * "Castlevania: Symphony of the Night".
 */
export const recompTitleKey = (title: string): string =>
  title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s*\((usa|europe|japan|world|[^)]*edition|[^)]*version)\)\s*$/g, "")
    .replace(/&/g, " and ")
    .replace(/['’`´]/g, "")
    // "Legend of Zelda, The: ..." is the same title as "The Legend of Zelda: ...";
    // the leading article is dropped below, so the inverted one is dropped here.
    .replace(/, the\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/^the /, "")
    .replace(/ the$/, "")
    .replace(/\s+/g, " ");

const TECHNIQUE_PATTERNS: [RecompTechnique, RegExp][] = [
  ["decomp", /decomp/i],
  ["recomp", /recomp|recompil|xberecomp|static recompilation/i],
  ["port", /port|native|pc\b/i],
];

export const inferTechnique = (app: Pick<RecompCatalogApp, "id" | "name" | "blurb">): RecompTechnique => {
  const text = `${app.id} ${app.name}`;
  for (const [technique, pattern] of TECHNIQUE_PATTERNS) if (pattern.test(text)) return technique;
  // A blurb that says "recompiled" is weaker evidence than a name, so it is
  // consulted only when the name decides nothing.
  if (app.blurb && /recompil/i.test(app.blurb)) return "recomp";
  if (app.blurb && /decompil/i.test(app.blurb)) return "decomp";
  return "port";
};

/** Reads the launcher's boot recipe for how the original is consumed. */
export const originalDisposition = (app: RecompCatalogApp): { kind: OriginalDisposition; note?: string } => {
  const how = app.boot?.files?.how;
  const what = app.boot?.files?.what;
  switch (how) {
    case "folder":
    case "setup":
      return { kind: "copied", note: what };
    case "flag":
    case "env":
      return { kind: "in-place", note: what };
    case "self":
      // The game asks for the dump itself on first run. Some copy it, some keep
      // reading from the chosen path; the catalog cannot tell which.
      return { kind: "unknown", note: what };
    case "none":
      return { kind: "copied", note: what ?? "No original game files are needed." };
    default:
      return { kind: "unknown", note: what };
  }
};

/** `owner/name` becomes a GitHub URL; `forgejo:host/owner/name` becomes that host's URL. */
export const repoUrl = (repo: string | undefined): string | undefined => {
  if (!repo) return undefined;
  const forgejo = repo.match(/^(?:forgejo|gitea|gitlab):(.+)$/i);
  if (forgejo) return `https://${forgejo[1].replace(/^\/+/, "")}`;
  if (/^https?:\/\//i.test(repo)) return repo;
  if (/^[^/\s]+\/[^/\s]+$/.test(repo)) return `https://github.com/${repo}`;
  return undefined;
};

const platformMatches = (app: RecompCatalogApp, platform: string, aboutPlatforms?: string[] | null): boolean => {
  if (app.origin && (ORIGINS[platform] ?? []).includes(app.origin)) return true;
  const names = IGDB_PLATFORM_NAMES[platform] ?? [];
  return (aboutPlatforms ?? app.about?.platforms ?? []).some((name) => names.includes(name));
};

const toSolution = (
  app: RecompCatalogApp,
  recommendation: RecompCatalogTitle | undefined,
  bundleGame?: string,
): RecompSolution => {
  const systems = app.systems ?? [];
  const disposition = originalDisposition(app);
  return {
    id: app.id,
    name: app.name,
    technique: inferTechnique(app),
    systems,
    nativeLinux: systems.includes("linux"),
    nativeWindows: systems.includes("windows"),
    recommended: recommendation?.pick === `pc:${app.id}`,
    why: recommendation?.pick === `pc:${app.id}` ? recommendation.why : undefined,
    players: app.players ?? 0,
    downloads: app.downloads ?? 0,
    stars: app.stars ?? 0,
    repo: app.repo,
    projectUrl: repoUrl(app.repo),
    version: app.version ?? app.tag,
    needs: app.needs,
    status: app.status,
    archived: Boolean(app.archived) || app.status === "ended",
    original: disposition.kind,
    originalNote: disposition.note,
    bundleGame,
    cover: app.cover,
  };
};

/**
 * Best-first ordering. Native Linux outranks everything, then the launcher's
 * own pick, then live projects over archived ones, then popularity.
 */
export const compareSolutions = (a: RecompSolution, b: RecompSolution): number =>
  Number(b.nativeLinux) - Number(a.nativeLinux) ||
  Number(b.recommended) - Number(a.recommended) ||
  Number(a.archived) - Number(b.archived) ||
  b.players - a.players ||
  b.downloads - a.downloads ||
  b.stars - a.stars ||
  a.name.localeCompare(b.name);

/**
 * Matches every GameStore game against the launcher catalog.
 *
 * Returns only games with at least one installable solution; a game absent
 * from the map simply has no recomp today. Unreleased ("soon") apps are
 * excluded because the badge promises something the user can go do now.
 */
export const matchRecompCatalog = (
  catalog: RecompCatalog,
  games: RecompCatalogGame[],
): Record<string, RecompMatch> => {
  // Index apps by every title they answer to, including bundle sub-games.
  const byKey = new Map<string, { app: RecompCatalogApp; bundleGame?: string; aboutPlatforms?: string[] | null }[]>();
  const add = (key: string, entry: { app: RecompCatalogApp; bundleGame?: string; aboutPlatforms?: string[] | null }) => {
    if (!key) return;
    const list = byKey.get(key) ?? [];
    if (!list.some((existing) => existing.app.id === entry.app.id)) list.push(entry);
    byKey.set(key, list);
  };
  for (const app of catalog.apps) {
    if (app.soon) continue;
    for (const title of [app.game, app.about?.name]) if (title) add(recompTitleKey(title), { app });
    for (const sub of app.games ?? []) {
      for (const title of [sub.name, sub.about?.name])
        if (title) add(recompTitleKey(title), { app, bundleGame: sub.name, aboutPlatforms: sub.about?.platforms ?? app.about?.platforms });
    }
  }

  // The launcher's recommendation index, keyed the same way.
  const recommendations = new Map<string, RecompCatalogTitle[]>();
  for (const title of catalog.titles ?? []) {
    const key = recompTitleKey(title.name);
    recommendations.set(key, [...(recommendations.get(key) ?? []), title]);
  }

  const result: Record<string, RecompMatch> = {};
  for (const game of games) {
    const key = recompTitleKey(game.title);
    const candidates = (byKey.get(key) ?? []).filter((entry) => platformMatches(entry.app, game.platform, entry.aboutPlatforms));
    if (!candidates.length) continue;
    const recommendation = (recommendations.get(key) ?? []).find(
      (title) => (ORIGINS[game.platform] ?? []).includes(title.origin),
    ) ?? (recommendations.get(key) ?? []).find((title) => candidates.some((entry) => title.pc.includes(entry.app.id)));
    const solutions = candidates
      .map((entry) => toSolution(entry.app, recommendation, entry.bundleGame))
      .sort(compareSolutions);
    result[game.id] = { gameId: game.id, solutions, best: solutions[0] };
  }
  return result;
};

/**
 * Where Recomp Launcher keeps `library.json`, per OS. The launcher is a Tauri
 * app with identifier `com.recomplauncher.app`, so its data directory follows
 * Tauri's conventions on each platform. `env` is passed in rather than read so
 * the resolution can be tested.
 */
export const recompLauncherLibraryPath = (
  platform: string,
  home: string,
  env: { APPDATA?: string; XDG_DATA_HOME?: string } = {},
): string => {
  const join = (...parts: string[]) => parts.join(platform === "win32" ? "\\" : "/");
  if (platform === "win32") return join(env.APPDATA || join(home, "AppData", "Roaming"), "com.recomplauncher.app", "library.json");
  if (platform === "darwin") return join(home, "Library", "Application Support", "com.recomplauncher.app", "library.json");
  return join(env.XDG_DATA_HOME || join(home, ".local", "share"), "com.recomplauncher.app", "library.json");
};

/** Parses the `installed` map of the launcher's `library.json` into GameStore's shape. */
export const parseRecompLibrary = (raw: unknown): Record<string, RecompInstalled> => {
  const installed = (raw as { installed?: Record<string, Record<string, unknown>> } | null)?.installed;
  if (!installed || typeof installed !== "object") return {};
  const result: Record<string, RecompInstalled> = {};
  for (const [id, entry] of Object.entries(installed)) {
    if (!entry || typeof entry !== "object" || typeof entry.path !== "string") continue;
    result[id] = {
      id,
      name: typeof entry.name === "string" ? entry.name : undefined,
      game: typeof entry.game === "string" ? entry.game : undefined,
      path: entry.path,
      version: typeof entry.version === "string" ? entry.version : typeof entry.tag === "string" ? entry.tag : undefined,
      exe: typeof entry.exe === "string" ? entry.exe : undefined,
      installedAt: typeof entry.installed_at === "number" ? entry.installed_at : undefined,
    };
  }
  return result;
};

/** The installed launcher record for a match, if any of its solutions is set up. */
export const installedSolution = (
  match: RecompMatch,
  library: Record<string, RecompInstalled>,
): { solution: RecompSolution; installed: RecompInstalled } | null => {
  for (const solution of match.solutions) {
    const installed = library[solution.id];
    if (installed) return { solution, installed };
  }
  return null;
};

/** Deep link the launcher registers; it opens the game's page and nothing else. */
export const recompLauncherGameLink = (id: string) => `recomplauncher://game/${encodeURIComponent(id)}`;
export const recompLauncherGamePage = (id: string) => `https://recomplauncher.com/game/${encodeURIComponent(id)}`;
export const RECOMP_LAUNCHER_GET_URL = "https://recomplauncher.com/get";

export type { LibraryFolder };
