/**
 * Script management for a MiSTer / SuperStation One's `/media/fat/Scripts`.
 *
 * Every script offered here is published through a downloader database — the
 * same machine-readable manifests `update_all.sh` reads, already used by the
 * core cabinet. Each manifest lists the exact installed path, byte size, and
 * MD5 of every file, pinned to a commit or release of the script's own
 * repository. That gives "is there an update on its git?" a precise answer
 * without the GitHub API or its rate limit: a script is current when the bytes
 * on the device hash to what its repository currently publishes.
 *
 * Deliberately left out:
 * - `Scripts/update.sh` from the main distribution. It replaces the MiSTer
 *   binary and Linux image with mainline builds, and whether a SuperStation
 *   One tolerates that is unverified.
 * - Zaparoo's database, which ships a replacement MiSTer main binary rather
 *   than a script.
 */

import { createHash } from "node:crypto";
import { buildDownloadUrl, extractDbJson } from "./misterCoreCatalog";

export type ScriptPackage = {
  id: string;
  name: string;
  author: string;
  repoUrl: string;
  dbUrl: string;
  description: string;
} & (
  | {
      /** One tool made of every file in its database. */
      kind: "bundle";
      /** The script the MiSTer menu launches; its presence means "installed". */
      primary: string;
      /**
       * The files whose change means a new version. Set for a tool whose
       * database also carries data it refreshes by itself on every run, which
       * would otherwise read as an update nearly every day. Every changed file
       * is still sent when the tool is installed or updated.
       */
      versionFiles?: string[];
    }
  | {
      /** A database of independent single-file scripts, each offered on its own. */
      kind: "collection";
      exclude?: string[];
      /** Keyed by filename; a script without an entry falls back to the package description. */
      scripts: Record<string, { name: string; description: string }>;
    }
);

export const SCRIPT_PACKAGES: ScriptPackage[] = [
  {
    id: "update_all",
    kind: "bundle",
    name: "Update All",
    author: "theypsilon",
    repoUrl: "https://github.com/theypsilon/Update_All_MiSTer",
    dbUrl: "https://raw.githubusercontent.com/theypsilon/Update_All_MiSTer/db/update_all_db.json",
    primary: "Scripts/update_all.sh",
    // The rest is timeline and arcade metadata Update All re-downloads on its own each run.
    versionFiles: ["Scripts/update_all.sh", "Scripts/.config/update_all/update_all.pyz"],
    description: "The all-in-one updater: cores, arcade ROM sets, BIOS files, cheats, and optional extras, configured from its own on-device menu.",
  },
  {
    id: "mrext",
    kind: "collection",
    name: "MiSTer Extensions",
    author: "wizzomafizzo",
    repoUrl: "https://github.com/wizzomafizzo/mrext",
    dbUrl: "https://raw.githubusercontent.com/wizzomafizzo/mrext/main/releases/all.json",
    description: "A MiSTer Extensions tool.",
    scripts: {
      "remote.sh": { name: "Remote", description: "Control the device from a phone or browser: launch games, browse menus, take screenshots, and send keyboard input." },
      "favorites.sh": { name: "Favorites", description: "Create and organize menu shortcuts to games and cores." },
      "bgm.sh": { name: "BGM", description: "Background music in the MiSTer menu, with playlists and internet radio." },
      "gamesmenu.sh": { name: "Games Menu", description: "Generates a browsable menu tree of every game on the device." },
      "lastplayed.sh": { name: "Last Played", description: "Keeps menu shortcuts to your most recently played games and cores." },
      "launchsync.sh": { name: "LaunchSync", description: "Subscribes to shared game lists and keeps their shortcuts in sync." },
      "playlog.sh": { name: "PlayLog", description: "Tracks which games you play and for how long." },
      "random.sh": { name: "Random", description: "Launches a random game from your library." },
      "search.sh": { name: "Search", description: "Searches every game on the device and launches the result." },
    },
  },
  {
    id: "mister_sam",
    kind: "bundle",
    name: "Super Attract Mode",
    author: "mrchrisster",
    repoUrl: "https://github.com/mrchrisster/MiSTer_SAM",
    dbUrl: "https://raw.githubusercontent.com/mrchrisster/MiSTer_SAM/db/db.json.zip",
    primary: "Scripts/MiSTer_SAM_on.sh",
    description: "An idle screensaver that cycles through random games from your library until you pick up a controller.",
  },
  {
    id: "tty2oled",
    kind: "bundle",
    name: "tty2oled updater",
    author: "venice1200",
    repoUrl: "https://github.com/venice1200/MiSTer_tty2oled",
    dbUrl: "https://raw.githubusercontent.com/venice1200/MiSTer_tty2oled/main/tty2oleddb.json",
    primary: "Scripts/update_tty2oled.sh",
    description: "Installs and updates the tty2oled daemon and core pictures for an add-on OLED display.",
  },
  {
    id: "mister_stock",
    kind: "collection",
    name: "MiSTer stock scripts",
    author: "MiSTer-devel",
    repoUrl: "https://github.com/MiSTer-devel/Scripts_MiSTer",
    dbUrl: "https://raw.githubusercontent.com/MiSTer-devel/Distribution_MiSTer/main/db.json.zip",
    description: "A script from the main MiSTer distribution.",
    exclude: ["update.sh"],
    scripts: {
      "wifi.sh": { name: "Wi-Fi setup", description: "Scans for networks and joins one from the on-device menu." },
      "rtc.sh": { name: "RTC sync", description: "Sets an installed real-time clock board from network time." },
      "timezone.sh": { name: "Timezone", description: "Detects and sets the device's timezone." },
      "samba_on.sh": { name: "Samba on", description: "Turns on Windows file sharing so the SD card appears as a network drive." },
      "ini_settings.sh": { name: "INI settings", description: "Edits common MiSTer.ini options from an on-device menu." },
      "fast_USB_polling_on.sh": { name: "Fast USB polling on", description: "Enables 1000 Hz USB polling for lower controller latency." },
      "fast_USB_polling_off.sh": { name: "Fast USB polling off", description: "Restores the default USB polling rate." },
    },
  },
];

type RawScriptFile = { hash: string; size: number; url?: string; overwrite?: boolean; reboot?: boolean };
export type RawScriptDb = { base_files_url?: string; files: Record<string, RawScriptFile> };

export type ScriptFile = {
  /** Relative to `/media/fat`, exactly as the script's own database writes it. */
  path: string;
  url: string;
  hash: string;
  size: number;
  /** The database marks this as user-editable: install when absent, never replace, never count as outdated. */
  keepExisting: boolean;
  /** A change to this file means a new version; false only for data a tool refreshes on its own. */
  signalsUpdate: boolean;
};

export type ScriptEntry = {
  id: string;
  packageId: string;
  name: string;
  author: string;
  repoUrl: string;
  description: string;
  primaryPath: string;
  files: ScriptFile[];
  totalBytes: number;
  /** The database asks for a reboot before the new version takes effect. */
  rebootAfterInstall: boolean;
};

const UNSAFE_SEGMENT = /[\\:*?"<>|\x00-\x1f]/;
/**
 * A manifest is remote input that names paths this app will write over SFTP as
 * root, so nothing outside `Scripts/` is ever accepted from one.
 */
export const isSafeScriptPath = (path: string) => {
  const segments = path.split("/");
  return (
    segments.length >= 2 &&
    segments[0] === "Scripts" &&
    segments.every((segment) => segment !== "" && segment !== "." && segment !== ".." && !UNSAFE_SEGMENT.test(segment))
  );
};

const toScriptFile = (db: RawScriptDb, path: string, raw: RawScriptFile, signalsUpdate = true): ScriptFile => {
  if (!/^[0-9a-f]{32}$/i.test(raw.hash ?? "")) throw new Error(`${path} has no usable checksum in its database.`);
  const url = raw.url || (db.base_files_url ? buildDownloadUrl(db.base_files_url, path) : "");
  if (!/^https:\/\//.test(url)) throw new Error(`${path} has no HTTPS download source in its database.`);
  return { path, url, hash: raw.hash.toLowerCase(), size: raw.size, keepExisting: raw.overwrite === false, signalsUpdate };
};

const isTopLevelScript = (path: string) => /^Scripts\/[^/]+$/.test(path);

/**
 * Pure transform from one parsed database to the entries this page offers.
 * Throws rather than trimming when a bundle's manifest steps outside
 * `Scripts/`: installing part of a tool and calling it installed would be
 * worse than refusing it with the reason.
 */
export const buildScriptEntries = (db: RawScriptDb, pkg: ScriptPackage): ScriptEntry[] => {
  const base = { packageId: pkg.id, author: pkg.author, repoUrl: pkg.repoUrl };
  if (pkg.kind === "bundle") {
    const paths = Object.keys(db.files);
    const unsafe = paths.find((path) => !isSafeScriptPath(path));
    if (unsafe) throw new Error(`${pkg.name}'s database writes outside the Scripts folder (${unsafe}).`);
    if (!db.files[pkg.primary]) throw new Error(`${pkg.name}'s database no longer contains ${pkg.primary}.`);
    const versionFiles = pkg.versionFiles && new Set(pkg.versionFiles);
    const files = paths.map((path) => toScriptFile(db, path, db.files[path], versionFiles?.has(path) ?? true));
    return [{
      ...base,
      id: pkg.id,
      name: pkg.name,
      description: pkg.description,
      primaryPath: pkg.primary,
      files,
      totalBytes: files.reduce((sum, file) => sum + file.size, 0),
      rebootAfterInstall: paths.some((path) => db.files[path].reboot === true),
    }];
  }
  const excluded = new Set(pkg.exclude ?? []);
  return Object.keys(db.files)
    .filter((path) => isTopLevelScript(path) && isSafeScriptPath(path))
    .filter((path) => !excluded.has(path.slice("Scripts/".length)))
    .map((path) => {
      const fileName = path.slice("Scripts/".length);
      const known = pkg.scripts[fileName];
      const file = toScriptFile(db, path, db.files[path]);
      return {
        ...base,
        id: `${pkg.id}:${fileName}`,
        name: known?.name ?? fileName,
        description: known?.description ?? pkg.description,
        primaryPath: path,
        files: [file],
        totalBytes: file.size,
        rebootAfterInstall: db.files[path].reboot === true,
      };
    });
};

/** What the device holds at a path: nothing, or a file whose hash is known only when its size already matched. */
export type DeviceFileState = { size: number; hash?: string } | undefined;
export type ScriptStatus = "not-installed" | "up-to-date" | "update-available";

/**
 * A file differs when it is missing, a different size, or the same size with
 * a different hash. Files the database marks user-editable never count.
 */
export const changedFiles = (entry: ScriptEntry, device: Record<string, DeviceFileState>) =>
  entry.files.filter((file) => {
    if (file.keepExisting) return false;
    const found = device[file.path];
    return !found || found.size !== file.size || found.hash !== file.hash;
  });

/** The changed files that amount to a new version, which is what the page reports as an update. */
export const outdatedFiles = (entry: ScriptEntry, device: Record<string, DeviceFileState>) =>
  changedFiles(entry, device).filter((file) => file.signalsUpdate);

export const scriptStatus = (entry: ScriptEntry, device: Record<string, DeviceFileState>): ScriptStatus => {
  if (!device[entry.primaryPath]) return "not-installed";
  return outdatedFiles(entry, device).length ? "update-available" : "up-to-date";
};

/**
 * The files an install or update has to send. User-editable files go only
 * when absent. The launcher script goes last, so an interrupted transfer
 * leaves a tool that reads as missing or outdated instead of current.
 */
export const filesToSend = (entry: ScriptEntry, device: Record<string, DeviceFileState>) => {
  const outdated = new Set(changedFiles(entry, device).map((file) => file.path));
  return entry.files
    .filter((file) => (file.keepExisting ? !device[file.path] : outdated.has(file.path)))
    .sort((a, b) => Number(a.path === entry.primaryPath) - Number(b.path === entry.primaryPath));
};

/** `.sh` files in `Scripts/` that no managed entry accounts for, so the page can show them without claiming to manage them. */
export const unmanagedScripts = (scriptFolderNames: string[], entries: ScriptEntry[]) => {
  const managed = new Set(entries.flatMap((entry) => entry.files.map((file) => file.path)));
  return scriptFolderNames
    .filter((name) => /\.sh$/i.test(name) && !managed.has(`Scripts/${name}`))
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
};

const fetchScriptDb = async (pkg: ScriptPackage): Promise<RawScriptDb> => {
  const response = await fetch(pkg.dbUrl, { headers: { "User-Agent": "GameStore-MiSTerScripts" } });
  if (!response.ok) throw new Error(`${pkg.name}'s database returned ${response.status}.`);
  const body = Buffer.from(await response.arrayBuffer());
  const json = /\.zip$/i.test(pkg.dbUrl) ? await extractDbJson(body) : body;
  const db = JSON.parse(json.toString("utf8")) as RawScriptDb;
  if (!db || typeof db.files !== "object") throw new Error(`${pkg.name}'s database is not in the expected format.`);
  return db;
};

export type ScriptCatalog = {
  entries: ScriptEntry[];
  /** Packages whose database could not be used this time, with the reason. */
  unavailable: { packageId: string; name: string; reason: string }[];
};

let cached: { fetchedAt: number; catalog: ScriptCatalog } | undefined;
const CACHE_TTL_MS = 10 * 60 * 1000;

/** One source failing must not hide the others, so each package settles on its own. */
export const fetchScriptCatalog = async (force = false): Promise<ScriptCatalog> => {
  if (!force && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) return cached.catalog;
  const settled = await Promise.allSettled(
    SCRIPT_PACKAGES.map(async (pkg) => buildScriptEntries(await fetchScriptDb(pkg), pkg)),
  );
  const catalog: ScriptCatalog = { entries: [], unavailable: [] };
  settled.forEach((result, index) => {
    const pkg = SCRIPT_PACKAGES[index];
    if (result.status === "fulfilled") catalog.entries.push(...result.value);
    else
      catalog.unavailable.push({
        packageId: pkg.id,
        name: pkg.name,
        reason: result.reason instanceof Error ? result.reason.message : String(result.reason),
      });
  });
  cached = { fetchedAt: Date.now(), catalog };
  return catalog;
};

/** The slice of `ssh2-sftp-client` script management uses, so the device logic can run against a fake in tests. */
export type ScriptDeviceClient = {
  list(path: string): Promise<{ name: string; type: string; size: number; modifyTime: number }[]>;
  get(path: string): Promise<unknown>;
  put(bytes: Buffer, path: string): Promise<unknown>;
  mkdir(path: string, recursive?: boolean): Promise<unknown>;
  exists(path: string): Promise<false | string>;
  delete(path: string): Promise<unknown>;
};

const md5 = (bytes: Buffer) => createHash("md5").update(bytes).digest("hex");
const dirname = (path: string) => path.slice(0, path.lastIndexOf("/"));
const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * Reads what the device holds for every file of the given entries. A file is
 * hashed only when its entry is installed and its size already matches; a
 * different size is an answer on its own.
 *
 * `hashCache` holds MD5s of files already read, keyed by everything that would
 * change if the file did. Several managed tools are multi-megabyte binaries,
 * and re-reading them on every visit would make a status check cost tens of
 * megabytes of SFTP each time. `seen` is the subset of the cache this scan
 * confirmed, so a scan of every entry can replace the cache with it.
 */
export const scanDeviceScripts = async (options: {
  client: ScriptDeviceClient;
  /** `/media/fat` on the device. */
  root: string;
  entries: ScriptEntry[];
  hashCache: Record<string, string>;
  /** Identifies the device, so two devices never share a cached hash. */
  cacheScope: string;
  onHashing?: (path: string) => void;
}) => {
  const { client, root, entries, hashCache, cacheScope, onHashing } = options;
  const folders = [...new Set(["Scripts", ...entries.flatMap((entry) => entry.files.map((file) => dirname(file.path)))])];
  const listings = new Map<string, Map<string, { size: number; modifyTime: number }>>();
  for (const folder of folders) {
    const listed = await client.list(`${root}/${folder}`).catch(() => []);
    listings.set(folder, new Map(listed.filter((item) => item.type !== "d").map((item) => [item.name, item])));
  }
  const stat = (path: string) => listings.get(dirname(path))?.get(basename(path));
  const seen: Record<string, string> = {};
  const device: Record<string, DeviceFileState> = {};
  for (const entry of entries) {
    const installed = !!stat(entry.primaryPath);
    for (const file of entry.files) {
      const found = stat(file.path);
      if (!found) continue;
      device[file.path] = { size: found.size };
      if (!installed || file.keepExisting || found.size !== file.size) continue;
      const key = scriptHashKey(cacheScope, file.path, found.size, found.modifyTime);
      let hash = hashCache[key];
      if (!hash) {
        onHashing?.(file.path);
        const bytes = await client.get(`${root}/${file.path}`);
        if (!Buffer.isBuffer(bytes)) throw new Error(`Could not read ${file.path} from the device.`);
        hash = md5(bytes);
      }
      seen[key] = hash;
      device[file.path] = { size: found.size, hash };
    }
  }
  return { device, seen, scriptFolder: [...(listings.get("Scripts")?.keys() ?? [])] };
};

export const scriptHashKey = (cacheScope: string, path: string, size: number, modifyTime: number) =>
  `${cacheScope}|${path}|${size}|${modifyTime}`;
/** The path a cache key was made for; safe to split because `isSafeScriptPath` refuses `|`. */
export const scriptHashKeyPath = (key: string) => key.split("|").at(-3);

export type ScriptInstallStage = "downloading" | "uploading";
const DOWNLOAD_CONCURRENCY = 6;

/**
 * Installs or updates one entry and returns the paths written. Everything is
 * downloaded and verified before the first byte is written, so a bad checksum
 * leaves the device exactly as it was.
 */
export const installScript = async (options: {
  client: ScriptDeviceClient;
  root: string;
  entry: ScriptEntry;
  device: Record<string, DeviceFileState>;
  download: (url: string) => Promise<Buffer>;
  onProgress?: (stage: ScriptInstallStage, message: string) => void;
}) => {
  const { client, root, entry, device, download, onProgress } = options;
  const sending = filesToSend(entry, device);
  // Super Attract Mode is 133 small files; one at a time that is mostly round-trip waiting.
  const payloads: { path: string; bytes: Buffer }[] = new Array(sending.length);
  let next = 0;
  let finished = 0;
  const worker = async () => {
    while (next < sending.length) {
      const index = next++;
      const file = sending[index];
      const bytes = await download(file.url);
      if (md5(bytes) !== file.hash) throw new Error(`Checksum mismatch downloading ${file.path}; nothing was installed.`);
      payloads[index] = { path: file.path, bytes };
      onProgress?.("downloading", `Downloaded ${++finished}/${sending.length} files…`);
    }
  };
  if (sending.length) onProgress?.("downloading", `Downloading ${sending.length === 1 ? basename(sending[0].path) : `${sending.length} files`}…`);
  await Promise.all(Array.from({ length: Math.min(DOWNLOAD_CONCURRENCY, sending.length) }, worker));
  for (const [index, payload] of payloads.entries()) {
    onProgress?.("uploading", `Sending ${basename(payload.path)} (${index + 1}/${payloads.length})…`);
    await client.mkdir(`${root}/${dirname(payload.path)}`, true);
    await client.put(payload.bytes, `${root}/${payload.path}`);
  }
  return payloads.map((payload) => payload.path);
};

/**
 * Removes only the files the script's own database lists. Folders stay, since
 * a tool's config folder is also where it keeps what the user set up, and so
 * do files the database marks user-editable. The launcher goes first so a
 * failure midway leaves the tool reading as not installed.
 */
export const removeScript = async (client: ScriptDeviceClient, root: string, entry: ScriptEntry) => {
  const ordered = [...entry.files]
    .filter((file) => !file.keepExisting)
    .sort((a, b) => Number(b.path === entry.primaryPath) - Number(a.path === entry.primaryPath));
  let removed = 0;
  for (const file of ordered) {
    const target = `${root}/${file.path}`;
    if ((await client.exists(target)) !== "-") continue;
    await client.delete(target);
    removed++;
  }
  return removed;
};
