import { randomUUID } from "node:crypto";
import { readRegistry, saveRegistry, reconcile, legacyCandidates, shortcutEntries, editManagedShortcut } from "./managedSteam";
import { prepareCollection } from "./steamCollections";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  protocol,
  safeStorage,
  shell,
} from "electron";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import path from "node:path";
import fs from "node:fs/promises";
import SftpClient from "ssh2-sftp-client";
import { configureUpdater } from "./updater";
import {
  DEFAULT_DEVICE_NAME,
  discoverFpgaDevices,
  isIpv4,
  isReachable,
  locateDevice,
  resolveAddress,
} from "./networkDiscovery";
import { createHash } from "node:crypto";
import {
  downloadResolvedLink,
  downloadCollectionFiles,
  testDebrid,
  type DebridProvider,
  libraryRoot,
} from "./downloadManager";
import { addToCart, checkoutCart, findCartDiscImage, getCart, removeFromCart } from "./libraryManager";
import { openTranslationBrowser } from "./translationDownloads";
import { applyTranslation, readProvenance, type TranslationTarget } from "./translationManager";
import {
  listDeviceGames,
  matchRemoteTitles,
  type InventoryCatalogGame,
} from "./fpgaInventory";
import {
  CATALOG_PLATFORMS,
  DEVICE_PLATFORMS,
  deviceEntryTitle,
  deviceFolderForCatalog,
  deviceFolderForPlatformId,
  deviceFolderForStored,
  libraryFolderForCatalog,
  libraryFolderForStored,
  devicePlatform,
  isDeviceFolder,
  isGameEntry,
  isMisterPlatform,
  type DeviceFolder,
} from "./devicePlatforms";
import {
  buildDownloadUrl,
  fetchCoreCatalog,
  findCoreById,
  matchesInstalledRbf,
  type CoreCategory,
} from "./misterCoreCatalog";
import {
  ensureCollectionManifest,
  fetchTorrent,
  indexCollection,
  matchCollectionFiles,
  readCollectionManifest,
  removeCollectionManifest,
} from "./collectionIndex";
import {
  fetchScriptCatalog,
  installScript,
  outdatedFiles,
  removeScript,
  scanDeviceScripts,
  scriptHashKeyPath,
  scriptStatus,
  unmanagedScripts,
  type ScriptEntry,
} from "./misterScripts";
import { getArtIndex } from "./artIndex";
import { cachedCoverPath, cachedRawCoverPath, getCachedCover } from "./coverCache";
import {
  fetchSnap,
  indexSnaps,
  matchSnap,
  probeAccount,
  readSnapManifest,
  removeSnapManifest,
  type EmuMoviesCredentials,
} from "./emuMovies";
import {
  cacheFrames,
  cacheScreenshots,
  cacheStats,
  clearMediaCache,
  downloadVideo,
  getCachedFrames,
  getLongplayIndex,
  getVideoPreview,
  MEDIA_SCHEME,
  streamArchiveVideo,
} from "./mediaCache";
import {
  connectPcSsh,
  detectOsFromProbe,
  discoverPcTargets,
  execLocal,
  execRemote,
  localOs,
  type PcOs,
  type PcTargetKind,
  type RunCommand,
} from "./pcTarget";
import { checkRetroArch, installRetroArch, updateRetroArch, type RetroArchReleaseChannel } from "./retroArch";
import { installRetroCore, isRetroPlatform, listRetroCores } from "./retroArchCores";
import { checkXenia, installXenia, updateXenia } from "./xenia";
import {
  deployToSteam,
  steamConfigDir,
  shortcutsFile,
  joinPath,
  closeSteamForDeploy,
  detectFlatpakBranch,
  findSteam,
  listDeployedAppIds,
  removeFromSteam,
  type SteamAccount,
  type SteamFileTransport,
  type SteamStatus,
} from "./steamDeploy";
import { verticalGridFor } from "./steamGridDb";
import { findIgdbMedia } from "./igdb";
import { getWikipediaCover } from "./wikipediaCover";
import { remoteSteamTransport } from "./steamTransport";
import {
  pickPortExecutable,
  planPortInstall,
  selectReleaseAsset,
  type PlannablePort,
  type PortInstallPlan,
} from "./portsPipeline";
import { fetchLatestRelease } from "./portsRelease";
import {
  installedSolution,
  matchRecompCatalog,
  recompLauncherGameLink,
  recompLauncherGamePage,
  recompLauncherLibraryPath,
  type RecompCatalogGame,
  type RecompMatch,
} from "./recompCatalog";
import { findOriginals, loadRecompCatalog, readRecompLauncher, removeOriginals } from "./recompLauncher";
import { downloadAsset, stageRelease } from "./portsInstall";

let win: BrowserWindow | null = null;
const createWindow = () => {
  win = new BrowserWindow({
    width: 1500,
    height: 960,
    minWidth: 820,
    minHeight: 640,
    backgroundColor: "#0d0f12",
    // The executable already uses this cartridge at install time; supplying
    // it to the window keeps the desktop title-bar icon consistent too.
    icon: app.isPackaged
      ? path.join(process.resourcesPath, "build", "icon.png")
      : path.join(__dirname, "../build/icon.png"),
    ...(process.platform === "darwin"
      ? { titleBarStyle: "hiddenInset" as const }
      : {}),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const dev = process.env.VITE_DEV_SERVER_URL;
  if (dev) win.loadURL(dev);
  else win.loadFile(path.join(__dirname, "../dist/index.html"));
};
/**
 * Previews play from `gsmedia://video/<identifier>` rather than straight from
 * archive.org. `stream` keeps range requests intact so a media element can seek
 * inside a two-gigabyte recording, and `corsEnabled` plus `standard` leave the
 * response same-origin, which is what lets a canvas read frames back out of the
 * playing video without tainting.
 */
protocol.registerSchemesAsPrivileged([
  {
    scheme: MEDIA_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);

const MEDIA_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Accept-Ranges": "bytes",
  "Content-Type": "video/mp4",
};
const contentType = (file: string) =>
  /\.png$/i.test(file)
    ? "image/png"
    : /\.(jpe?g)$/i.test(file)
      ? "image/jpeg"
      : /\.webp$/i.test(file)
        ? "image/webp"
        : "video/mp4";

/** Serves a completed local download, honouring the player's range request. */
const localVideoResponse = (file: string, size: number, range?: string | null) => {
  const match = /bytes=(\d*)-(\d*)/.exec(range ?? "");
  if (!match) {
    const stream = createReadStream(file);
    return new Response(Readable.toWeb(stream) as ReadableStream, {
      status: 200,
      headers: {
        ...MEDIA_HEADERS,
        "Content-Type": contentType(file),
        "Content-Length": String(size),
      },
    });
  }
  const start = match[1] ? Number(match[1]) : 0;
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  const stream = createReadStream(file, { start, end });
  return new Response(Readable.toWeb(stream) as ReadableStream, {
    status: 206,
    headers: {
      ...MEDIA_HEADERS,
      "Content-Type": contentType(file),
      "Content-Length": String(end - start + 1),
      "Content-Range": `bytes ${start}-${end}/${size}`,
    },
  });
};

const registerMediaProtocol = () =>
  protocol.handle(MEDIA_SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.hostname === "asset") {
      try {
        const candidate = Buffer.from(
          url.pathname.replace(/^\//, ""),
          "base64url",
        ).toString("utf8");
        const mediaRoot = path.resolve(app.getPath("userData"), "media-cache");
        const local = path.resolve(candidate);
        if (!local.startsWith(`${mediaRoot}${path.sep}`))
          return new Response("Not found", { status: 404 });
        const stat = await fs.stat(local);
        if (!stat.isFile()) return new Response("Not found", { status: 404 });
        return localVideoResponse(local, stat.size, request.headers.get("Range"));
      } catch {
        return new Response("Not found", { status: 404 });
      }
    }
    if (url.hostname !== "video") return new Response("Not found", { status: 404 });
    const identifier = decodeURIComponent(url.pathname.replace(/^\//, ""));
    const range = request.headers.get("Range");
    try {
      const result = await streamArchiveVideo(identifier, range ?? undefined);
      if (result.cachedFile)
        return localVideoResponse(result.cachedFile, result.size!, range);
      const upstream = result.response!;
      const headers = new Headers(MEDIA_HEADERS);
      for (const key of ["content-length", "content-range", "content-type"]) {
        const value = upstream.headers.get(key);
        if (value) headers.set(key, value);
      }
      return new Response(upstream.body, { status: upstream.status, headers });
    } catch (error) {
      return new Response(error instanceof Error ? error.message : "Stream failed", {
        status: 502,
        headers: { "Access-Control-Allow-Origin": "*" },
      });
    }
  });

app.whenReady().then(() => {
  registerMediaProtocol();
  configureUpdater();
  createWindow();
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
ipcMain.handle("open-external", (_e, url: string) => {
  if (/^https?:\/\//.test(url)) return shell.openExternal(url);
});
ipcMain.handle("save-export", async (_e, data: string) => {
  const file = path.join(app.getPath("documents"), "GameStore-shelves.json");
  await fs.writeFile(file, data, "utf8");
  return file;
});

const settingsFile = () =>
  path.join(app.getPath("userData"), "provider-settings.json");
type ProviderSettings = {
  theGamesDbKey?: string;
  igdb?: {
    clientId?: string;
    clientSecret?: string;
    encrypted?: boolean;
  };
  debrid?: {
    realdebrid?: string;
    torbox?: string;
    encrypted?: boolean;
  };
  collections?: { name: string; url: string; platform: string }[];
  emumovies?: {
    username?: string;
    password?: string;
    encrypted?: boolean;
  };
  /**
   * SteamGridDB's member key. Kept separate from `theGamesDbKey` because it
   * buys a different thing: metadata versus art cut to Steam's 2:3 grid, and a
   * user may well hold one and not the other.
   */
  steamGridDb?: {
    key?: string;
    encrypted?: boolean;
  };
  fpga?: {
    /** Last address that worked. Treated as a cache, not as the identity. */
    host: string;
    /**
     * The device's network name, which survives a DHCP lease change where the
     * address does not. A MiSTer answers to `MiSTer.local` out of the box.
     */
    deviceName?: string;
    /**
     * SHA-256 of the SSH host key seen on the first successful connection. This
     * is what lets GameStore adopt a new address on its own: it proves the box
     * that just answered is the same one, rather than some other machine on the
     * network that happens to accept the password.
     */
    hostKey?: string;
    port: number;
    username: string;
    password?: string;
    encrypted?: boolean;
    root: string;
  };
  fpgaInventory?: {
    fingerprint: string;
    scannedAt: number;
    /** Partial: a cache written before a console existed has no entry for it. */
    folders: Partial<Record<DeviceFolder, string[]>>;
    error?: string;
  };
  /**
   * Where a future "Deploy to Steam" send would run. `local` is the machine
   * GameStore itself is running on — no address or credentials needed, since
   * its OS is just `process.platform`. `remote` is a separate PC reached over
   * SSH, identified the same way a MiSTer is: a name/address that can go
   * stale, plus a pinned host key that proves a rediscovered address is still
   * the same machine rather than some other box that happens to answer.
   */
  pcTarget?: {
    kind: PcTargetKind;
    name?: string;
    host?: string;
    hostKey?: string;
    port?: number;
    username?: string;
    password?: string;
    encrypted?: boolean;
    /** Last detected OS and when, so Settings can show it without reconnecting. */
    os?: PcOs;
    osDetectedAt?: number;
  };
};
const readSettings = async (): Promise<ProviderSettings> => {
  try {
    const stored = JSON.parse(
      await fs.readFile(settingsFile(), "utf8"),
    ) as ProviderSettings & { encrypted?: boolean };
    const result: ProviderSettings = { ...stored };
    if (stored.theGamesDbKey && stored.encrypted)
      result.theGamesDbKey = safeStorage.isEncryptionAvailable()
        ? safeStorage.decryptString(Buffer.from(stored.theGamesDbKey, "base64"))
        : undefined;
    if (stored.igdb?.encrypted && safeStorage.isEncryptionAvailable())
      result.igdb = {
        encrypted: true,
        clientId: stored.igdb.clientId
          ? safeStorage.decryptString(Buffer.from(stored.igdb.clientId, "base64"))
          : undefined,
        clientSecret: stored.igdb.clientSecret
          ? safeStorage.decryptString(Buffer.from(stored.igdb.clientSecret, "base64"))
          : undefined,
      };
    if (stored.fpga?.password && stored.fpga.encrypted)
      result.fpga = {
        ...stored.fpga,
        password: safeStorage.isEncryptionAvailable()
          ? safeStorage.decryptString(
              Buffer.from(stored.fpga.password, "base64"),
            )
          : undefined,
      };
    if (stored.pcTarget?.password && stored.pcTarget.encrypted)
      result.pcTarget = {
        ...stored.pcTarget,
        password: safeStorage.isEncryptionAvailable()
          ? safeStorage.decryptString(
              Buffer.from(stored.pcTarget.password, "base64"),
            )
          : undefined,
      };
    if (stored.emumovies?.encrypted && safeStorage.isEncryptionAvailable())
      result.emumovies = {
        encrypted: true,
        username: stored.emumovies.username,
        password: stored.emumovies.password
          ? safeStorage.decryptString(
              Buffer.from(stored.emumovies.password, "base64"),
            )
          : undefined,
      };
    if (stored.steamGridDb?.key && stored.steamGridDb.encrypted)
      result.steamGridDb = {
        encrypted: true,
        key: safeStorage.isEncryptionAvailable()
          ? safeStorage.decryptString(Buffer.from(stored.steamGridDb.key, "base64"))
          : undefined,
      };
    if (stored.debrid?.encrypted && safeStorage.isEncryptionAvailable())
      result.debrid = {
        encrypted: true,
        realdebrid: stored.debrid.realdebrid
          ? safeStorage.decryptString(Buffer.from(stored.debrid.realdebrid, "base64"))
          : undefined,
        torbox: stored.debrid.torbox
          ? safeStorage.decryptString(Buffer.from(stored.debrid.torbox, "base64"))
          : undefined,
      };
    return result;
  } catch {
    return {};
  }
};
const writeSettings = async (
  settings: ProviderSettings & { encrypted?: boolean },
) => {
  await fs.mkdir(path.dirname(settingsFile()), { recursive: true });
  await fs.writeFile(settingsFile(), JSON.stringify(settings), { mode: 0o600 });
};
ipcMain.handle(
  "provider-key-get",
  async () => (await readSettings()).theGamesDbKey ?? "",
);
ipcMain.handle("provider-key-set", async (_e, key: string) => {
  const clean = String(key || "").trim();
  const encrypted = clean && safeStorage.isEncryptionAvailable();
  const value = encrypted
    ? safeStorage.encryptString(clean).toString("base64")
    : clean;
  const existing = JSON.parse(
    await fs.readFile(settingsFile(), "utf8").catch(() => "{}"),
  );
  await writeSettings({
    ...existing,
    theGamesDbKey: value,
    encrypted: !!encrypted,
  });
  return true;
});
ipcMain.handle("igdb-settings-get", async () => ({
  configured: Boolean((await readSettings()).igdb?.clientId && (await readSettings()).igdb?.clientSecret),
}));
ipcMain.handle("igdb-settings-set", async (_e, input: { clientId?: string; clientSecret?: string }) => {
  const clientId = String(input?.clientId ?? "").trim();
  const clientSecret = String(input?.clientSecret ?? "").trim();
  const raw = JSON.parse(await fs.readFile(settingsFile(), "utf8").catch(() => "{}"));
  if (!clientId || !clientSecret) {
    delete raw.igdb;
    await writeSettings(raw);
    return { configured: false };
  }
  const encrypted = safeStorage.isEncryptionAvailable();
  await writeSettings({
    ...raw,
    igdb: {
      encrypted,
      clientId: encrypted ? safeStorage.encryptString(clientId).toString("base64") : clientId,
      clientSecret: encrypted ? safeStorage.encryptString(clientSecret).toString("base64") : clientSecret,
    },
  });
  return { configured: true };
});
/**
 * The key itself never travels back to the renderer. Settings only needs to
 * know whether one is stored, so that is all it is told; the value stays in the
 * main process where the network call is made.
 */
ipcMain.handle("steamgriddb-key-get", async () => ({
  configured: Boolean((await readSettings()).steamGridDb?.key),
}));
ipcMain.handle("steamgriddb-key-set", async (_e, key: string) => {
  const clean = String(key || "").trim();
  const raw = JSON.parse(await fs.readFile(settingsFile(), "utf8").catch(() => "{}"));
  if (!clean) {
    delete raw.steamGridDb;
    await writeSettings(raw);
    return { configured: false };
  }
  const encrypted = safeStorage.isEncryptionAvailable();
  await writeSettings({
    ...raw,
    steamGridDb: {
      encrypted,
      key: encrypted ? safeStorage.encryptString(clean).toString("base64") : clean,
    },
  });
  return { configured: true };
});
const collectionDir = () => path.join(app.getPath("userData"), "collection-index");
ipcMain.handle("debrid-settings-get", async () => {
  const debrid = (await readSettings()).debrid;
  return {
    hasRealDebrid: !!debrid?.realdebrid,
    hasTorBox: !!debrid?.torbox,
    collections: (await readSettings()).collections ?? [],
  };
});
ipcMain.handle(
  "debrid-settings-set",
  async (_e, incoming: { realdebrid?: string; torbox?: string; collections?: { name: string; url: string; platform: string }[] }) => {
    const current = await readSettings();
    const raw = JSON.parse(await fs.readFile(settingsFile(), "utf8").catch(() => "{}"));
    const realdebrid = String(incoming.realdebrid || current.debrid?.realdebrid || "").trim();
    const torbox = String(incoming.torbox || current.debrid?.torbox || "").trim();
    const encrypted = safeStorage.isEncryptionAvailable();
    await writeSettings({
      ...raw,
      debrid: {
        encrypted,
        realdebrid: realdebrid
          ? encrypted
            ? safeStorage.encryptString(realdebrid).toString("base64")
            : realdebrid
          : undefined,
        torbox: torbox
          ? encrypted
            ? safeStorage.encryptString(torbox).toString("base64")
            : torbox
          : undefined,
      },
      collections: Array.isArray((incoming as any).collections)
        ? (incoming as any).collections.map((item: any) => ({ name: String(item.name || "Collection").trim(), url: String(item.url || "").trim(), platform: String(item.platform || "PS1") })).filter((item: any) => /^https:\/\//.test(item.url))
        : current.collections,
    });
    const saved = (await readSettings()).collections ?? [];
    // A source that is no longer configured must not leave a searchable manifest.
    for (const stale of (current.collections ?? []).filter(
      (item) => !saved.some((keep) => keep.url === item.url),
    ))
      await removeCollectionManifest(collectionDir(), stale.url);
    return { hasRealDebrid: !!realdebrid, hasTorBox: !!torbox, collections: saved };
  },
);
/**
 * Indexing belongs to configuring a source, not to searching one. Settings
 * calls this when a collection URL is saved; from then on every game's Add to
 * Cart reads the stored manifest.
 */
ipcMain.handle(
  "collection-index",
  async (_e, source: { name: string; url: string; platform: string }) => {
    const manifest = await indexCollection(collectionDir(), source);
    return { url: manifest.url, files: manifest.files.length, indexedAt: manifest.indexedAt };
  },
);
ipcMain.handle("collection-status", async () => {
  const collections = (await readSettings()).collections ?? [];
  return Promise.all(
    collections.map(async (collection) => {
      const manifest = await readCollectionManifest(collectionDir(), collection.url);
      return {
        ...collection,
        indexed: !!manifest,
        files: manifest?.files.length ?? 0,
        indexedAt: manifest?.indexedAt ?? 0,
      };
    }),
  );
});
const snapDir = () => path.join(app.getPath("userData"), "emumovies-index");
const snapCacheDir = () => path.join(app.getPath("userData"), "media-cache", "snaps");
/**
 * The stored login, or nothing. Every EmuMovies path funnels through this so a
 * missing credential is an ordinary "no provider configured" rather than an
 * error thrown from inside a media lookup.
 */
const emuCredentials = async (): Promise<EmuMoviesCredentials | null> => {
  const stored = (await readSettings()).emumovies;
  return stored?.username && stored.password
    ? { username: stored.username, password: stored.password }
    : null;
};
ipcMain.handle("emumovies-settings-get", async () => {
  const stored = (await readSettings()).emumovies;
  const manifests = (await Promise.all(CATALOG_PLATFORMS.map(async (platform) => {
    const manifest = await readSnapManifest(snapDir(), platform.catalogId);
    return manifest && {
      platform: platform.catalogId,
      snaps: manifest.files.length,
      quality: manifest.quality,
      indexedAt: manifest.indexedAt,
    };
  }))).flatMap((manifest) => manifest ? [manifest] : []);
  return {
    username: stored?.username ?? "",
    hasPassword: !!stored?.password,
    indexed: manifests.length > 0,
    snaps: manifests.reduce((total, manifest) => total + manifest.snaps, 0),
    quality: manifests.map((manifest) => manifest.quality).join(" / "),
    indexedAt: Math.max(0, ...manifests.map((manifest) => manifest.indexedAt)),
    manifests,
  };
});
/**
 * Sign-in validates and stores credentials only. Media discovery is a separate,
 * console-targeted action so authentication never crawls the provider tree.
 */
ipcMain.handle(
  "emumovies-login",
  async (event, incoming: { username?: string; password?: string }) => {
    const current = (await readSettings()).emumovies;
    const username = String(incoming.username ?? current?.username ?? "").trim();
    const password = String(incoming.password || current?.password || "");
    if (!username || !password)
      return {
        ok: false,
        message: "Enter your EmuMovies FTP/file-server username and password.",
        qualities: [],
        systems: [],
        secure: false,
      };
    const probe = await probeAccount({ username, password }, (message) => {
      if (!event.sender.isDestroyed())
        event.sender.send("emumovies-login-progress", message);
    });
    if (!probe.ok) return probe;
    const raw = JSON.parse(
      await fs.readFile(settingsFile(), "utf8").catch(() => "{}"),
    );
    const encrypted = safeStorage.isEncryptionAvailable();
    await writeSettings({
      ...raw,
      emumovies: {
        encrypted,
        username,
        password: encrypted
          ? safeStorage.encryptString(password).toString("base64")
          : password,
      },
    });
    return probe;
  },
);
/** Index one selected console; refreshes reuse its previously discovered folder. */
ipcMain.handle("emumovies-index", async (event, system = "PS1", catalog = []) => {
  const credentials = await emuCredentials();
  if (!credentials) throw new Error("Sign in to EmuMovies first.");
  const manifest = await indexSnaps(snapDir(), credentials, String(system), (message) => {
    if (!event.sender.isDestroyed())
      event.sender.send("emumovies-login-progress", message);
  }, Array.isArray(catalog) ? catalog : []);
  return {
    folder: manifest.folder,
    quality: manifest.quality,
    snaps: manifest.files.length,
    indexedAt: manifest.indexedAt,
    coverage: manifest.coverage,
  };
});
ipcMain.handle("emumovies-forget", async () => {
  const raw = JSON.parse(
    await fs.readFile(settingsFile(), "utf8").catch(() => "{}"),
  );
  delete raw.emumovies;
  await writeSettings(raw);
  await Promise.all(CATALOG_PLATFORMS.map((platform) =>
    removeSnapManifest(snapDir(), platform.catalogId),
  ));
  return true;
});
/**
 * The preview for one game, when EmuMovies can supply it. A snap is small
 * enough to hold outright, so this returns a local file rather than a stream:
 * the pane gets a preview that loops immediately and does not depend on a
 * remote node staying healthy.
 */
ipcMain.handle(
  "emumovies-snap",
  async (_e, title: string, region: string, coverName?: string, system = "PS1") => {
    const credentials = await emuCredentials();
    if (!credentials) return null;
    const manifest = await readSnapManifest(snapDir(), system);
    if (!manifest) return null;
    const match = matchSnap(manifest.files, title, region, coverName);
    if (!match) return null;
    const { localUrl, bytes } = await fetchSnap(
      snapCacheDir(),
      credentials,
      match.path,
    );
    return {
      name: match.name,
      quality: match.quality ?? manifest.quality,
      localUrl,
      bytes,
    };
  },
);
ipcMain.handle("collection-search", async (_e, title: string, region: string, platform = "PS1") => {
  const collections = (await readSettings()).collections ?? [];
  const results: any[] = [];
  for (const collection of collections.filter((item) => item.platform === platform)) {
    const manifest = await ensureCollectionManifest(collectionDir(), collection);
    results.push(
      ...matchCollectionFiles(manifest.files, title, region).map((file) => ({
        ...file,
        collection: collection.name,
        sourceUrl: collection.url,
      })),
    );
  }
  return results.sort((a, b) => b.score - a.score).slice(0, 8);
});
ipcMain.handle("collection-download", async (_e, sourceUrl: string, paths: string[], gameTitle: string, platform = "PS1") => {
  const settings = await readSettings();
  const allowed = (settings.collections ?? []).some((item) => item.url === sourceUrl);
  if (!allowed) throw new Error("This collection source is not configured in Settings.");
  const token = settings.debrid?.realdebrid;
  if (!token) throw new Error("Add a Real-Debrid API token in Settings first.");
  const result = await downloadCollectionFiles({ token, torrent: await fetchTorrent(sourceUrl), wantedPaths: paths, gameTitle, platform: libraryFolderForCatalog(platform), window: win });
  win?.webContents.send("library-changed");
  return result;
});
ipcMain.handle("debrid-test", async (_e, provider: DebridProvider) => {
  const token = (await readSettings()).debrid?.[provider];
  if (!token) throw new Error(`Add your ${provider === "torbox" ? "TorBox" : "Real-Debrid"} API token in Settings first.`);
  return testDebrid(provider, token);
});
ipcMain.handle(
  "game-download",
  async (_e, provider: DebridProvider, link: string, gameTitle: string, platform = "PS1") => {
    const token = (await readSettings()).debrid?.[provider];
    if (!token) throw new Error("Configure this provider in Settings first.");
    const result = await downloadResolvedLink({ provider, token, link, gameTitle, platform: libraryFolderForCatalog(platform), window: win });
    win?.webContents.send("library-changed");
    return result;
  },
);
ipcMain.handle("art-index-get", async (_e, system: string, folder: string, force?: boolean) =>
  getArtIndex(system, folder, !!force),
);
ipcMain.handle("art-cover-cache", (_e, url: string) => getCachedCover(url));
ipcMain.handle("media-longplays-get", (_e, platform = "PS1", force?: boolean) =>
  getLongplayIndex(String(platform), !!force),
);
ipcMain.handle("media-screens-cache", (_e, gameId: string, urls: string[]) =>
  cacheScreenshots(gameId, urls),
);
ipcMain.handle("media-video-preview", (_e, identifier: string) =>
  getVideoPreview(identifier),
);
ipcMain.handle("media-video-download", (_e, identifier: string) =>
  downloadVideo(identifier, win),
);
ipcMain.handle(
  "media-frames-cache",
  (_e, gameId: string, frames: { at: number; data: string }[]) =>
    cacheFrames(gameId, frames),
);
ipcMain.handle("media-frames-get", (_e, gameId: string) => getCachedFrames(gameId));
ipcMain.handle("media-cache-stats", cacheStats);
ipcMain.handle("media-cache-clear", clearMediaCache);
/** TheGamesDB's stable v1 platform identifiers for GameStore consoles. */
const THE_GAMES_DB_PLATFORM: Record<string, string> = {
  PS1: "10",
  PS2: "11",
  N64: "3",
  SAT: "17",
  X360: "14",
  DC: "16",
};
let nextTheGamesDbRequestAt = 0;
let theGamesDbQueue: Promise<void> = Promise.resolve();
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const queryTheGamesDb = async (key: string, name: string, platform?: string) => {
  const url = new URL("https://api.thegamesdb.net/v1/Games/ByGameName");
  url.searchParams.set("apikey", key);
  url.searchParams.set("name", name);
  const platformId = platform && THE_GAMES_DB_PLATFORM[platform];
  if (platformId) url.searchParams.set("filter[platform]", platformId);
  url.searchParams.set("include", "boxart");
  // The provider rate-limits account-wide, not per renderer request. Covers
  // appear while scrolling, so serialize requests rather than firing a burst
  // of 429s. Renderer-side visibility gating limits how many reach this queue.
  const scheduled = theGamesDbQueue.then(async () => {
    const delay = Math.max(0, nextTheGamesDbRequestAt - Date.now());
    if (delay) await wait(delay);
    nextTheGamesDbRequestAt = Date.now() + 1_100;
    return fetch(url);
  });
  // Keep the chain alive after a provider failure, otherwise one 429 would
  // permanently reject every later manual lookup in this process.
  theGamesDbQueue = scheduled.then(() => undefined, () => undefined);
  return parseTheGamesDbResponse(await scheduled);
};
const parseTheGamesDbResponse = async (response: Response) => {
  if (!response.ok) throw new Error(`TheGamesDB returned ${response.status}`);
  const payload = (await response.json()) as any;
  const base = payload?.include?.boxart?.base_url?.original ?? "";
  const byGame = payload?.include?.boxart?.data ?? {};
  return ((payload?.data?.games ?? []) as any[]).flatMap((game) =>
    (byGame[String(game.id)] ?? [])
      .filter(
        (art: any) =>
          art.type === "boxart" && (!art.side || art.side === "front"),
      )
      .map((art: any) => ({
        url: `${base}${art.filename}`,
        gameId: game.id,
        title: game.game_title,
        source: "TheGamesDB",
      })),
  );
};
/**
 * TheGamesDB only does substring matching, so an exact catalog title with a
 * subtitle or trailing punctuation often returns nothing. Progressively
 * shortened queries recover those titles; the renderer ranks the union.
 */
ipcMain.handle("thegamesdb-art", async (_e, title: string, platform?: string) => {
  const key = (await readSettings()).theGamesDbKey;
  if (!key) throw new Error("Add your TheGamesDB API key in Settings first.");
  const queries = [
    title,
    title.split(/\s[-:–]\s|:/)[0],
    title.replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " "),
  ]
    .map((q) => q.trim())
    .filter((q, i, all) => q.length > 2 && all.indexOf(q) === i);
  const seen = new Set<string>();
  const candidates: any[] = [];
  for (const query of queries) {
    for (const candidate of await queryTheGamesDb(key, query, platform)) {
      if (seen.has(candidate.url)) continue;
      seen.add(candidate.url);
      candidates.push(candidate);
    }
    // First query is the full catalog title. Only broaden when it produced no
    // plausible provider result; three requests per cover was what exhausted
    // the account limit during a scroll.
    if (candidates.length) break;
  }
  return candidates.slice(0, 24);
});
ipcMain.handle("wikipedia-cover", (_e, title: string, platform: string) =>
  getWikipediaCover(String(title), String(platform)),
);
ipcMain.handle("igdb-media", async (_e, title: string, platform?: string) => {
  const credentials = (await readSettings()).igdb;
  if (!credentials?.clientId || !credentials?.clientSecret)
    throw new Error("Add your IGDB client ID and client secret in Settings → General first.");
  return findIgdbMedia({ clientId: credentials.clientId, clientSecret: credentials.clientSecret }, title, platform ?? "");
});

const publicFpga = async () => {
  const f = (await readSettings()).fpga;
  return f
    ? {
        host: f.host,
        deviceName: f.deviceName || DEFAULT_DEVICE_NAME,
        port: f.port,
        username: f.username,
        root: f.root,
        hasPassword: !!f.password,
        /** Whether GameStore can re-find this device on its own after a move. */
        recognized: !!f.hostKey,
      }
    : null;
};
const fpgaFingerprint = (f: NonNullable<ProviderSettings["fpga"]>) =>
  `${f.host}:${f.port || 22}:${f.username || "root"}:${f.root}`;
const devicePlatforms = DEVICE_PLATFORMS.map((p) => p.deviceFolder);
type DevicePlatform = DeviceFolder;

let inventoryRefresh: Promise<Record<DevicePlatform, string[]>> | undefined;
const refreshFpgaInventory = async () => {
  if (inventoryRefresh) return inventoryRefresh;
  inventoryRefresh = (async () => {
    const { client, f } = await connectFpga();
    try {
      const folders = await listDeviceGames(client, f.root);
      const raw = JSON.parse(await fs.readFile(settingsFile(), "utf8").catch(() => "{}"));
      await writeSettings({
        ...raw,
        fpgaInventory: { fingerprint: fpgaFingerprint(f), scannedAt: Date.now(), folders },
      });
      win?.webContents.send("fpga-inventory-changed");
      return folders;
    } finally {
      await client.end();
      inventoryRefresh = undefined;
    }
  })();
  return inventoryRefresh;
};
ipcMain.handle("fpga-settings-get", publicFpga);
ipcMain.handle("fpga-inventory-get", async (_e, catalog: (InventoryCatalogGame & { platform?: string })[]) => {
  const settings = await readSettings();
  const f = settings.fpga;
  if (!f) return { status: "unconfigured" as const, gameIds: [] };
  const cached = settings.fpgaInventory;
  if (cached?.fingerprint === fpgaFingerprint(f)) {
    // A cache written before a console existed simply has no entry for it, and
    // one written before this field was a map still carries `psxFolders`.
    const folders: Partial<Record<DevicePlatform, string[]>> =
      cached.folders ?? { PSX: (cached as any).psxFolders ?? [] };
    return {
      status: "ready" as const,
      gameIds: devicePlatforms.flatMap((platform) =>
        matchRemoteTitles(
          folders[platform] ?? [],
          catalog.filter((game) => deviceFolderForPlatformId(game.platform) === platform),
        ),
      ),
      scannedAt: cached.scannedAt,
    };
  }
  // Fire this exactly once per device configuration; the initial paint and all
  // scrolling remain local while SFTP answers in the background.
  void refreshFpgaInventory().catch(() => win?.webContents.send("fpga-inventory-changed"));
  return { status: "scanning" as const, gameIds: [] };
});
ipcMain.handle("fpga-inventory-refresh", async () => {
  const folders = await refreshFpgaInventory();
  return { folders: Object.values(folders).reduce((sum, entries) => sum + entries.length, 0) };
});
const biosStatus = async (client: SftpClient, root: string, platform: DevicePlatform) => {
  const expected = devicePlatform(platform).bios;
  const present = await Promise.all(expected.map(async (file) => ({
    name: file.name,
    present: await client.exists(`${root}/${platform}/${file.name}`).then(Boolean).catch(() => false),
  })));
  return { platform, ready: present.every((file) => file.present), files: present };
};
ipcMain.handle("fpga-device-library", async () => {
  const { client, f } = await connectFpga();
  try {
    const folders = await listDeviceGames(client, f.root);
    return { host: f.host, folders, bios: await Promise.all(devicePlatforms.map((platform) => biosStatus(client, f.root, platform))) };
  } finally { await client.end(); }
});
ipcMain.handle("fpga-bios-install", async (_e, platform: DevicePlatform) => {
  if (!isDeviceFolder(platform)) throw new Error("Unsupported MiSTer platform.");
  const { client, f } = await connectFpga();
  try {
    const destination = `${f.root}/${platform}`;
    await client.mkdir(destination, true);
    for (const file of devicePlatform(platform).bios) {
      const response = await fetch(file.url, { headers: { "User-Agent": `GameStore/${app.getVersion()}` } });
      if (!response.ok) throw new Error(`Update All BIOS source returned ${response.status} for ${file.name}.`);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (createHash("md5").update(bytes).digest("hex") !== file.md5)
        throw new Error(`Update All BIOS checksum failed for ${file.name}; no file was installed.`);
      await client.put(bytes, `${destination}/${file.name}`);
    }
    return biosStatus(client, f.root, platform);
  } finally { await client.end(); }
});
/**
 * Deletion is given the name the inventory displayed, which for a cartridge
 * console is a ROM filename with its extension dropped. The real entry is
 * resolved by listing the folder and matching that same display name, so the
 * app deletes something it has actually just seen rather than a path built by
 * string concatenation, and a name that no longer resolves fails safely.
 */
ipcMain.handle("fpga-device-delete", async (_e, platform: DevicePlatform, folder: string) => {
  if (!isDeviceFolder(platform) || !/^[^\\/:*?"<>|.][^\\/:*?"<>|]*$/.test(folder))
    throw new Error("Unsafe device entry refused.");
  const definition = devicePlatform(platform);
  const { client, f } = await connectFpga();
  try {
    const root = `${f.root}/${platform}`;
    const entries = (await client.list(root).catch(() => [])).filter((entry) =>
      isGameEntry(definition, entry),
    );
    const match = entries.find(
      (entry) => deviceEntryTitle(definition, entry.name) === folder,
    );
    if (!match) throw new Error("That game is no longer on the device.");
    const target = `${root}/${match.name}`;
    if (definition.layout === "folder") {
      if ((await client.exists(target)) !== "d")
        throw new Error("That game folder is no longer on the device.");
      await client.rmdir(target, true);
    } else {
      if ((await client.exists(target)) !== "-")
        throw new Error("That game file is no longer on the device.");
      await client.delete(target);
    }
    await refreshFpgaInventory().catch(() => undefined);
    return { deleted: folder };
  } finally { await client.end(); }
});
/** `/media/fat` given the configured games root (default `/media/fat/games`). */
const fatRoot = (gamesRoot: string) => {
  const trimmed = gamesRoot.replace(/\/+$/, "");
  return trimmed.endsWith("/games") ? trimmed.slice(0, -"/games".length) || "/media/fat" : "/media/fat";
};
const listCoreFiles = async (client: SftpClient, folder: string) =>
  (await client.list(folder).catch(() => [])).filter((entry) => entry.type !== "d").map((entry) => entry.name);
ipcMain.handle("mister-core-catalog-get", async (_e, force?: boolean) => {
  const entries = await fetchCoreCatalog(force);
  return { entries };
});
const CORE_LIST_FOLDERS: Record<CoreCategory, string> = {
  arcade: "_Arcade/cores",
  computer: "_Computer",
  console: "_Console",
  llapi: "_LLAPI",
  other: "_Other",
};
ipcMain.handle("mister-cores-install-state", async () => {
  const [{ client, f }, catalog] = await Promise.all([connectFpga(), fetchCoreCatalog()]);
  try {
    const root = fatRoot(f.root);
    const filesByCategory = Object.fromEntries(
      await Promise.all(
        (Object.keys(CORE_LIST_FOLDERS) as CoreCategory[]).map(async (category) => [
          category,
          await listCoreFiles(client, `${root}/${CORE_LIST_FOLDERS[category]}`),
        ]),
      ),
    ) as Record<CoreCategory, string[]>;
    const installed: Record<string, boolean> = {};
    for (const core of catalog)
      installed[core.id] = filesByCategory[core.category].some((name) => matchesInstalledRbf(core, name));
    return { host: f.host, installed };
  } finally {
    await client.end();
  }
});
const fetchDistributionFile = async (baseFilesUrl: string, relativePath: string, expectedHash: string) => {
  const url = buildDownloadUrl(baseFilesUrl, relativePath);
  const response = await fetch(url, { headers: { "User-Agent": `GameStore/${app.getVersion()}` } });
  if (!response.ok) throw new Error(`MiSTer core source returned ${response.status} for ${relativePath}.`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash("md5").update(bytes).digest("hex") !== expectedHash)
    throw new Error(`Checksum mismatch downloading ${relativePath}; nothing was installed.`);
  return bytes;
};
ipcMain.handle("mister-core-install", async (_e, coreId: string) => {
  const core = await findCoreById(coreId);
  if (!core) throw new Error("Unknown MiSTer core.");
  const send = (stage: string, message: string) =>
    win?.webContents.send("mister-core-install-progress", { coreId, stage, message });
  try {
    const { client, f } = await connectFpga();
    try {
      const root = fatRoot(f.root);
      const rbfFileName = core.rbfPath.slice(core.rbfPath.lastIndexOf("/") + 1);
      send("downloading", `Downloading ${rbfFileName}…`);
      const rbfBytes = await fetchDistributionFile(core.baseFilesUrl, core.rbfPath, core.rbfHash);
      const rbfDestination = `${root}/${CORE_LIST_FOLDERS[core.category]}`;
      await client.mkdir(rbfDestination, true);
      send("uploading", `Sending ${rbfFileName} to MiSTer…`);
      await client.put(rbfBytes, `${rbfDestination}/${rbfFileName}`);
      if (core.mraFiles.length) {
        await client.mkdir(`${root}/_Arcade`, true);
        for (const mra of core.mraFiles) {
          const mraFileName = mra.path.slice(mra.path.lastIndexOf("/") + 1);
          send("uploading", `Sending ${mraFileName}…`);
          const mraBytes = await fetchDistributionFile(core.baseFilesUrl, mra.path, mra.hash);
          await client.put(mraBytes, `${root}/_Arcade/${mraFileName}`);
        }
      }
      send("done", `${core.name} installed.`);
      return { coreId, installedFile: rbfFileName };
    } finally {
      await client.end();
    }
  } catch (error) {
    send("error", error instanceof Error ? error.message : String(error));
    throw error;
  }
});
const scriptHashFile = () => path.join(app.getPath("userData"), "mister-script-hashes.json");
const readScriptHashes = async (): Promise<Record<string, string>> =>
  JSON.parse(await fs.readFile(scriptHashFile(), "utf8").catch(() => "{}"));
const writeScriptHashes = (hashes: Record<string, string>) => fs.writeFile(scriptHashFile(), JSON.stringify(hashes));

const scriptProgress = (entryId: string, stage: string, message: string) =>
  win?.webContents.send("mister-script-progress", { entryId, stage, message });
const publicScriptEntry = (entry: ScriptEntry) => ({
  id: entry.id,
  packageId: entry.packageId,
  name: entry.name,
  author: entry.author,
  repoUrl: entry.repoUrl,
  description: entry.description,
  primaryPath: entry.primaryPath,
  fileCount: entry.files.length,
  totalBytes: entry.totalBytes,
  rebootAfterInstall: entry.rebootAfterInstall,
});
ipcMain.handle("mister-scripts-catalog-get", async (_e, force?: boolean) => {
  const catalog = await fetchScriptCatalog(force);
  return { entries: catalog.entries.map(publicScriptEntry), unavailable: catalog.unavailable };
});
ipcMain.handle("mister-scripts-device-state", async () => {
  const [{ client, f }, catalog] = await Promise.all([connectFpga(), fetchScriptCatalog()]);
  try {
    const { device, seen, scriptFolder } = await scanDeviceScripts({
      client,
      root: fatRoot(f.root),
      entries: catalog.entries,
      hashCache: await readScriptHashes(),
      cacheScope: fpgaFingerprint(f),
      onHashing: (filePath) =>
        win?.webContents.send("mister-scripts-scan-progress", { message: `Checking ${path.posix.basename(filePath)}…` }),
    });
    // A scan of every entry confirmed exactly these, so stale keys drop out here.
    await writeScriptHashes(seen);
    return {
      host: f.host,
      states: Object.fromEntries(
        catalog.entries.map((entry) => [
          entry.id,
          { status: scriptStatus(entry, device), outdatedFiles: outdatedFiles(entry, device).length },
        ]),
      ),
      unmanaged: unmanagedScripts(scriptFolder, catalog.entries),
    };
  } finally {
    await client.end();
  }
});
const findScriptEntry = async (entryId: string, force: boolean) => {
  const entry = (await fetchScriptCatalog(force)).entries.find((candidate) => candidate.id === entryId);
  if (!entry) throw new Error("That script is not in the catalog right now; its source may be unreachable.");
  return entry;
};
ipcMain.handle("mister-script-install", async (_e, entryId: string) => {
  try {
    scriptProgress(entryId, "checking", "Reading the latest version from its repository…");
    // Always re-read the database: a checksum from a ten-minute-old copy is
    // exactly the stale pin that fails verification after upstream moves.
    const entry = await findScriptEntry(entryId, true);
    const { client, f } = await connectFpga();
    try {
      const root = fatRoot(f.root);
      const hashes = await readScriptHashes();
      const { device } = await scanDeviceScripts({ client, root, entries: [entry], hashCache: hashes, cacheScope: fpgaFingerprint(f) });
      const written = new Set(
        await installScript({
          client,
          root,
          entry,
          device,
          download: async (url) => {
            const response = await fetch(url, { headers: { "User-Agent": `GameStore/${app.getVersion()}` } });
            if (!response.ok) throw new Error(`${entry.name}'s source returned ${response.status} for ${url}.`);
            return Buffer.from(await response.arrayBuffer());
          },
          onProgress: (stage, message) => scriptProgress(entryId, stage, message),
        }),
      );
      // A device with no clock can stamp the new file with the old one's
      // time, so anything this app overwrote is forgotten outright.
      if (written.size) {
        for (const key of Object.keys(hashes)) if (written.has(scriptHashKeyPath(key) ?? "")) delete hashes[key];
        await writeScriptHashes(hashes);
      }
      scriptProgress(
        entryId,
        "done",
        !written.size
          ? `${entry.name} was already current.`
          : entry.rebootAfterInstall
            ? `${entry.name} installed. Reboot the device for it to take effect.`
            : `${entry.name} installed.`,
      );
      return { entryId, filesWritten: written.size };
    } finally {
      await client.end();
    }
  } catch (error) {
    scriptProgress(entryId, "error", error instanceof Error ? error.message : String(error));
    throw error;
  }
});
ipcMain.handle("mister-script-remove", async (_e, entryId: string) => {
  const entry = await findScriptEntry(entryId, false);
  const { client, f } = await connectFpga();
  try {
    return { entryId, removed: await removeScript(client, fatRoot(f.root), entry) };
  } finally {
    await client.end();
  }
});
ipcMain.handle("fpga-discover", async () =>
  discoverFpgaDevices((done, total) =>
    win?.webContents.send("fpga-discovery-progress", { done, total }),
  ),
);
ipcMain.handle(
  "fpga-settings-set",
  async (
    _e,
    incoming: {
      host: string;
      deviceName?: string;
      port?: number;
      username?: string;
      password?: string;
      root?: string;
    },
  ) => {
    const existing = JSON.parse(
      await fs.readFile(settingsFile(), "utf8").catch(() => "{}"),
    );
    const previous = (await readSettings()).fpga;
    const password = String(incoming.password || previous?.password || "");
    const encrypted = !!password && safeStorage.isEncryptionAvailable();
    const storedPassword = encrypted
      ? safeStorage.encryptString(password).toString("base64")
      : password;
    const host = String(incoming.host || DEFAULT_DEVICE_NAME).trim();
    // A name the user typed is worth keeping as the durable identity; an
    // address is only ever this week's lease.
    const deviceName = String(
      incoming.deviceName || (isIpv4(host) ? previous?.deviceName || DEFAULT_DEVICE_NAME : host),
    ).trim();
    await writeSettings({
      ...existing,
      fpga: {
        host,
        deviceName,
        // A different box means the recorded identity no longer describes it.
        hostKey: host === previous?.host ? previous?.hostKey : undefined,
        port: Number(incoming.port) || 22,
        username: String(incoming.username || "root").trim(),
        password: storedPassword,
        encrypted,
        root: String(incoming.root || "/media/fat/games").replace(/\/$/, ""),
      },
      fpgaInventory: undefined,
    });
    return publicFpga();
  },
);

const publicPcTarget = async () => {
  const t = (await readSettings()).pcTarget;
  return t
    ? {
        kind: t.kind,
        name: t.name || (t.kind === "local" ? "This machine" : ""),
        host: t.host || "",
        port: t.port || 22,
        username: t.username || "",
        hasPassword: !!t.password,
        os: t.os,
        osDetectedAt: t.osDetectedAt,
        /** Whether GameStore has proven this remote address's identity via SSH host key. */
        recognized: t.kind === "local" || !!t.hostKey,
      }
    : null;
};
ipcMain.handle("pc-target-get", publicPcTarget);
ipcMain.handle(
  "pc-target-set",
  async (
    _e,
    incoming: {
      kind: PcTargetKind;
      name?: string;
      host?: string;
      port?: number;
      username?: string;
      password?: string;
    },
  ) => {
    const existing = JSON.parse(
      await fs.readFile(settingsFile(), "utf8").catch(() => "{}"),
    );
    const previous = (await readSettings()).pcTarget;
    const password = String(incoming.password || previous?.password || "");
    const encrypted = !!password && safeStorage.isEncryptionAvailable();
    const storedPassword = encrypted
      ? safeStorage.encryptString(password).toString("base64")
      : password;
    const host = String(incoming.host || "").trim();
    await writeSettings({
      ...existing,
      pcTarget: {
        kind: incoming.kind,
        name: String(incoming.name || "").trim(),
        host,
        // A different address means the recorded identity no longer describes it.
        hostKey: host === previous?.host ? previous?.hostKey : undefined,
        port: Number(incoming.port) || 22,
        username: String(incoming.username || "").trim(),
        password: storedPassword,
        encrypted,
        // A changed target (kind or address) invalidates what was last detected.
        os: incoming.kind === previous?.kind && host === previous?.host ? previous?.os : undefined,
        osDetectedAt: incoming.kind === previous?.kind && host === previous?.host ? previous?.osDetectedAt : undefined,
      },
    });
    return publicPcTarget();
  },
);

/**
 * Identifies and, for a remote target, connects to whatever machine a future
 * Steam deploy would run on. Local needs no network at all — GameStore knows
 * its own OS directly. Remote reuses the exact reachability probe and SSH
 * host-key pinning already proven for MiSTer, because a PC target has the
 * same two failure modes: a stale DHCP address, and a home network that has
 * other SSH-reachable machines on it that must never be silently adopted.
 */
ipcMain.handle("pc-target-test", async () => {
  const t = (await readSettings()).pcTarget;
  if (!t) throw new Error("Configure a PC target in Settings first.");

  if (t.kind === "local") {
    const os = localOs(process.platform);
    const raw = JSON.parse(await fs.readFile(settingsFile(), "utf8").catch(() => "{}"));
    await writeSettings({ ...raw, pcTarget: { ...raw.pcTarget, os, osDetectedAt: Date.now() } });
    return { ok: true, os, message: `This machine — ${osLabel(os)} detected.` };
  }

  const host = (t.host || "").trim();
  if (!host) throw new Error("Enter this PC's name or address first.");
  if (!(await isReachable(host, t.port || 22)))
    throw new Error(`${host} is not reachable on port ${t.port || 22}.`);

  const { client, hostKey } = await connectPcSsh(host, t.port || 22, t.username || "", t.password, t.hostKey);
  try {
    const os = await detectOsFromProbe((command) => execRemote(client, command));
    const raw = JSON.parse(await fs.readFile(settingsFile(), "utf8").catch(() => "{}"));
    await writeSettings({
      ...raw,
      pcTarget: { ...raw.pcTarget, host, hostKey: hostKey || raw.pcTarget?.hostKey, os, osDetectedAt: Date.now() },
    });
    return { ok: true, os, message: `Connected to ${t.name || host} — ${osLabel(os)} detected.` };
  } finally {
    client.end();
  }
});
const osLabel = (os: PcOs) => (os === "windows" ? "Windows" : os === "mac" ? "macOS" : "Linux");
ipcMain.handle("pc-target-discover", async () =>
  discoverPcTargets((done, total) =>
    win?.webContents.send("pc-target-discovery-progress", { done, total }),
  ),
);

/**
 * Runs a command against the configured PC target, connecting first if it is
 * remote. Shared by every feature that needs to actually do something on the
 * target — RetroArch detection/update today, core management and the deploy
 * itself later — so that connect-or-run-locally branch exists in one place.
 */
const runOnPcTarget = async <T,>(handler: (run: RunCommand, os: PcOs) => Promise<T>): Promise<T> => {
  const t = (await readSettings()).pcTarget;
  if (!t) throw new Error("Configure a PC target in Settings first.");
  if (!t.os) throw new Error("Detect this machine's OS first — use Connect & detect OS in Settings.");
  if (t.kind === "local") return handler(execLocal, t.os);
  const host = (t.host || "").trim();
  if (!host) throw new Error("Enter this PC's name or address first.");
  const { client } = await connectPcSsh(host, t.port || 22, t.username || "", t.password, t.hostKey);
  try {
    return await handler((command) => execRemote(client, command), t.os);
  } finally {
    client.end();
  }
};
ipcMain.handle("pc-target-retroarch-check", async () => runOnPcTarget((run, os) => checkRetroArch(os, run)));
ipcMain.handle("pc-target-retroarch-install", async (_event, channel: RetroArchReleaseChannel) => {
  if (channel !== "stable" && channel !== "nightly") throw new Error("Choose the stable or nightly RetroArch release.");
  return runOnPcTarget(async (run, os) => {
    const before = await checkRetroArch(os, run);
    if (before.installed) throw new Error("RetroArch is already installed on this target.");
    await installRetroArch(os, channel, run);
    const after = await checkRetroArch(os, run);
    if (!after.installed) throw new Error("The installer finished, but GameStore could not detect RetroArch afterward.");
    return after;
  });
});
ipcMain.handle("pc-target-retroarch-update", async () =>
  runOnPcTarget(async (run, os) => {
    const status = await checkRetroArch(os, run);
    if (!status.installed) throw new Error("RetroArch is not installed on this target.");
    if (status.updateBlockedReason) throw new Error(status.updateBlockedReason);
    if (!status.updateAvailable) return status;
    if (!status.method) throw new Error("Could not determine how to update this RetroArch installation.");
    await updateRetroArch(os, status.method, run, status.flatpakScope);
    return checkRetroArch(os, run);
  }),
);
ipcMain.handle("pc-target-retroarch-cores", async () =>
  runOnPcTarget((run, os) => listRetroCores(os, run)),
);
ipcMain.handle("pc-target-retroarch-core-install", async (_event, coreId: string) =>
  runOnPcTarget(async (run, os) => {
    const status = await checkRetroArch(os, run);
    if (!status.installed) throw new Error("Install RetroArch before adding emulator cores.");
    await installRetroCore(os, coreId, run);
    return listRetroCores(os, run);
  }),
);
ipcMain.handle("pc-target-xenia-check", async () => runOnPcTarget((run, os) => checkXenia(os, run)));
ipcMain.handle("pc-target-xenia-install", async () =>
  runOnPcTarget(async (run, os) => {
    const before = await checkXenia(os, run);
    if (before.installed) throw new Error("Xenia Canary is already installed on this target.");
    await installXenia(os, run);
    const after = await checkXenia(os, run);
    if (!after.installed) throw new Error("Xenia's installer finished, but GameStore could not detect it afterward.");
    return after;
  }),
);
ipcMain.handle("pc-target-xenia-update", async () =>
  runOnPcTarget(async (run, os) => {
    const status = await checkXenia(os, run);
    if (!status.installed) throw new Error("Xenia Canary is not installed on this target.");
    if (status.updateBlockedReason) throw new Error(status.updateBlockedReason);
    if (!status.updateAvailable) return status;
    await updateXenia(os, run);
    return checkXenia(os, run);
  }),
);

/** Local-disk implementation of the deploy transport. */
const localSteamTransport = (): SteamFileTransport => ({
  mkdirp: (directory) => fs.mkdir(directory, { recursive: true }).then(() => undefined),
  readFile: (remote) => fs.readFile(remote).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  }),
  writeFile: async (remote, data) => {
    await fs.mkdir(path.dirname(remote), { recursive: true });
    await fs.writeFile(remote, data);
  },
  upload: async (localPath, remote) => {
    await fs.mkdir(path.dirname(remote), { recursive: true });
    await fs.copyFile(localPath, remote);
  },
});


/**
 * The same connect-or-run-locally branch as `runOnPcTarget`, extended with the
 * file transport a deploy needs, so the SSH connection is opened once for both
 * the commands and the transfers instead of twice.
 */
const runOnPcTargetWithFilesUnlocked = async <T,>(
  handler: (run: RunCommand, os: PcOs, transport: SteamFileTransport, target: NonNullable<Awaited<ReturnType<typeof readSettings>>["pcTarget"]>) => Promise<T>,
): Promise<T> => {
  const t = (await readSettings()).pcTarget;
  if (!t) throw new Error("Configure a PC target in Settings first.");
  if (!t.os) throw new Error("Detect this machine's OS first — use Connect & detect OS in Settings.");
  if (t.kind === "local") return handler(execLocal, t.os, localSteamTransport(), t);
  const host = (t.host || "").trim();
  if (!host) throw new Error("Enter this PC's name or address first.");
  const { client } = await connectPcSsh(host, t.port || 22, t.username || "", t.password, t.hostKey);
  const transport = remoteSteamTransport(client, t.os);
  try {
    return await handler((command) => execRemote(client, command), t.os, transport, t);
  } finally {
    try { await transport.dispose(); }
    finally { client.end(); }
  }
};

// A deployment and a management edit must not overwrite each other's snapshots.
let pcFileQueue: Promise<unknown> = Promise.resolve();
const runOnPcTargetWithFiles: typeof runOnPcTargetWithFilesUnlocked = (handler) => {
  const operation = pcFileQueue.then(() => runOnPcTargetWithFilesUnlocked(handler));
  pcFileQueue = operation.catch(() => undefined);
  return operation;
};

/**
 * Resolves the one account a deploy may write to.
 *
 * Multiple signed-in profiles is a real configuration and picking one silently
 * would put a stranger's game in somebody else's library, so this refuses
 * instead of guessing when the renderer has not named an account.
 */
const resolveSteamAccount = (status: SteamStatus, accountId?: string): SteamAccount => {
  if (status.blockedReason) throw new Error(status.blockedReason);
  if (accountId) {
    const matches = status.accounts.filter((account) => account.accountId === accountId);
    if (matches.length > 1) throw new Error("That Steam profile appears in multiple Steam installations. Resolve the duplicate installations before managing it.");
    const chosen = matches[0];
    if (!chosen) throw new Error("That Steam profile is no longer on this machine.");
    return chosen;
  }
  if (status.accounts.length === 1) return status.accounts[0];
  throw new Error("This machine has more than one Steam profile. Choose which one to deploy to.");
};

const steamStatusFor = async (run: RunCommand, os: PcOs) => {
  const status = await findSteam(os, run);
  const home = (status as { home?: string }).home;
  if (!home) throw new Error("Could not read the home directory of the selected machine.");
  return { status, home };
};

/**
 * Resolves the library capsule for a Steam shortcut.
 *
 * Steam draws a 2:3 tile, and a catalog cover is the console's own shape.
 * Prefer art cut for the grid when a SteamGridDB key is stored, and fall back
 * to the native cover rather than sending nothing: a letterboxed cover still
 * identifies the game, an absent one does not. A SteamGridDB outage is
 * reported, never allowed to fail the send.
 */
const resolveLibraryArtwork = async (title: string, coverUrl?: string) => {
  const gridKey = (await readSettings()).steamGridDb?.key;
  let artworkUrl = coverUrl;
  let artworkShape: "steam-grid" | "native" | "none" = coverUrl ? "native" : "none";
  let artworkNote = "";
  if (gridKey) {
    try {
      const vertical = await verticalGridFor(title, gridKey);
      if (vertical) {
        artworkUrl = vertical;
        artworkShape = "steam-grid";
      } else artworkNote = "SteamGridDB has no vertical art for this title";
    } catch (error) {
      artworkNote = error instanceof Error ? error.message : String(error);
    }
  }
  // SteamGridDB art is already the right shape for the `<appid>p` capsule
  // (600×900), so it must NOT go through the 384px grid-tier cache that the
  // in-app catalog cards share. The native cover falls back to the resized
  // path because the letterboxed Steam grid tile it produces is still a
  // better outcome than nothing, and a 384px image is what GameStore had
  // been uploading pre-v0.33.0 — the bug that surfaced as "broken images".
  const localArtwork = artworkUrl
    ? (await (artworkShape === "steam-grid" ? cachedRawCoverPath(artworkUrl) : cachedCoverPath(artworkUrl))) ?? undefined
    : undefined;
  return { localArtwork, artworkShape: localArtwork ? artworkShape : ("none" as const), artworkNote };
};

ipcMain.handle("pc-target-steam-status", async () =>
  runOnPcTarget(async (run, os) => {
    const status = await findSteam(os, run);
    return {
      installed: status.installed,
      running: status.running,
      accounts: status.accounts,
      blockedReason: status.blockedReason,
    };
  }),
);

ipcMain.handle(
  "pc-target-steam-deploy",
  async (_event, request: { gameTitle: string; catalogPlatform?: string; coreId: string; coverUrl?: string; accountId?: string }) =>
    runOnPcTargetWithFiles(async (run, os, transport) => {
      // The PC lane serves every catalog console, including the two with no
      // MiSTer core, so it resolves library folders rather than device folders.
      const folder = libraryFolderForCatalog(request.catalogPlatform);
      const definition = devicePlatform(folder);
      const item = (await getCart(libraryRoot())).find(
        (entry) => entry.title === request.gameTitle && libraryFolderForStored(entry.platform) === folder,
      );
      if (!item) throw new Error("This game is not currently in the cart.");

      // Every refusal below is deliberate: a shortcut whose core is missing, or
      // one written underneath a live Steam client that rewrites the file from
      // memory when it exits, looks like success and then silently is not.
      let coreName: string;
      if (definition.catalogId === "X360") {
        if (request.coreId !== "xenia") throw new Error("Xbox 360 games must use Xenia Canary.");
        const xenia = await checkXenia(os, run);
        if (!xenia.installed) throw new Error("Xenia Canary is not installed on this target. Install it in Settings → PC / Steam.");
        coreName = "Xenia Canary";
      } else {
        if (!isRetroPlatform(definition.catalogId)) throw new Error(`${definition.label} has no supported PC emulator.`);
        const retroArch = await checkRetroArch(os, run);
        if (!retroArch.installed) throw new Error("RetroArch is not installed on this target.");
        const cores = await listRetroCores(os, run);
        const core = cores.flatMap((platform) => platform.cores).find((candidate) => candidate.id === request.coreId);
        if (!core) throw new Error("That emulator core is not one GameStore manages.");
        if (!core.installed) throw new Error(`${core.name} is not installed on this target yet. Install it first.`);
        coreName = core.name;
      }

      const { status, home } = await steamStatusFor(run, os);
      const account = resolveSteamAccount(status, request.accountId);
      const steamClosed = await closeSteamForDeploy(os, run);

      const { localArtwork, artworkShape, artworkNote } = await resolveLibraryArtwork(item.title, request.coverUrl);
      const result = await deployToSteam(
        {
          os,
          home,
          account,
          appName: item.title,
          platform: definition.catalogId,
          coreId: request.coreId,
          localFiles: item.files,
          localArtwork,
          beforeLibraryWrite: async () => { await closeSteamForDeploy(os, run); },
          flatpakBranch: os === "windows" ? undefined : await detectFlatpakBranch(run),
        },
        transport,
      );
      return {
        ...result,
        steamClosed,
        coreName,
        accountId: account.accountId,
        artworkIncluded: Boolean(localArtwork),
        artworkShape: localArtwork ? artworkShape : "none",
        artworkNote,
      };
    }),
);

ipcMain.handle("pc-target-steam-remove", async (_event, appId: number, accountId?: string) =>
  runOnPcTargetWithFiles(async (run, os, transport) => {
    const { status } = await steamStatusFor(run, os);
    if (status.running) throw new Error("Close Steam on that machine first — a running client would restore this shortcut when it exits.");
    return removeFromSteam(os, resolveSteamAccount(status, accountId), appId, transport);
  }),
);

ipcMain.handle("pc-target-steam-deployed", async (_event, accountId?: string) =>
  runOnPcTargetWithFiles(async (run, os, transport) => {
    const { status } = await steamStatusFor(run, os);
    return listDeployedAppIds(os, resolveSteamAccount(status, accountId), transport);
  }),
);

/** The catalog fields the Ports IPC surface needs from the renderer. Mirrors `PlannablePort`. */
const managedTargetKey = (target: NonNullable<Awaited<ReturnType<typeof readSettings>>["pcTarget"]>) =>
  JSON.stringify([target.kind, target.host ?? "", target.port ?? 22, target.username ?? "", target.os ?? ""]);

ipcMain.handle("pc-target-managed-list", async (_event, accountId?: string) =>
  runOnPcTargetWithFiles(async (run, os, transport, target) => {
    const { status, home } = await steamStatusFor(run, os);
    const account = resolveSteamAccount(status, accountId);
    const registry = await readRegistry(joinPath(os, steamConfigDir(os, account), "gamestore-managed.json"), transport);
    const entries = shortcutEntries(await transport.readFile(shortcutsFile(os, account)));
    const legacy = legacyCandidates(entries, registry, home).map(({ shortcut: _shortcut, ...game }) => game);
    return { games: reconcile(registry, entries), legacy, accountId: account.accountId,
      targetKey: managedTargetKey(target), targetLabel: target.kind === "local" ? "This computer" : `${target.name || target.host} · ${target.host}` };
  }),
);

ipcMain.handle("pc-target-managed-action", async (_event, request: { appId: number; accountId: string; targetKey: string; action: "adopt" | "remove" | "restore" }) =>
  runOnPcTargetWithFiles(async (run, os, transport, target) => {
    if (managedTargetKey(target) !== request.targetKey) throw new Error("Selected PC changed. Refresh the managed games list before making changes.");
    if (!["adopt", "remove", "restore"].includes(request.action) || !Number.isInteger(request.appId)) throw new Error("Invalid management action.");
    const { status, home } = await steamStatusFor(run, os);
    const account = resolveSteamAccount(status, request.accountId);
    const directory = steamConfigDir(os, account);
    const registryFile = joinPath(os, directory, "gamestore-managed.json");
    const registry = await readRegistry(registryFile, transport);
    if (request.action !== "adopt") await closeSteamForDeploy(os, run);
    const shortcutsPath = shortcutsFile(os, account);
    const original = await transport.readFile(shortcutsPath);
    const entries = shortcutEntries(original);
    if (request.action === "adopt") {
      const candidate = legacyCandidates(entries, registry, home).find((g) => g.appId === request.appId);
      if (!candidate) throw new Error("That legacy GameStore entry is no longer available to import.");
      registry.games.push(candidate);
      await saveRegistry(registryFile, registry, transport);
      return { message: "Added to tracking. Existing release version is unknown; game files were not changed." };
    }
    const game = registry.games.find((g) => g.appId === request.appId);
    if (!game) throw new Error("Only tracked GameStore entries can be managed here.");
    const current = entries.find((e) => typeof e.appid === "number" && (e.appid >>> 0) === game.appId);
    const updated = editManagedShortcut(entries, game, request.action);
    const collection = await prepareCollection(joinPath(os, directory, "cloudstorage"), os === "windows" ? "\\" : "/",
      game.collection, game.appId, transport, new Date(), request.action === "remove" ? "remove" : "add");
    if (current) game.shortcut = current;
    game.updatedAt = new Date().toISOString();
    game.deployment = "pending";
    await saveRegistry(registryFile, registry, transport);
    if (original) await transport.writeFile(`${shortcutsPath}.gamestore-${randomUUID()}.bak`, original);
    const latestShortcuts = await transport.readFile(shortcutsPath);
    if (original ? !latestShortcuts?.equals(original) : latestShortcuts !== null) throw new Error("Steam shortcuts changed during this operation. Refresh and retry.");
    await transport.writeFile(shortcutsPath, updated);
    try { await collection.commit(); }
    catch (error) { throw new Error(`Steam entry changed, but collection update failed. Refresh and retry. ${error instanceof Error ? error.message : String(error)}`); }
    game.deployment = "ready";
    await saveRegistry(registryFile, registry, transport);
    return { message: request.action === "remove" ? "Removed from Steam and its managed collection. Game files and saves are retained; Restore can add it back." : "Restored Steam entry and collection. Game files were not re-downloaded. Start Steam on the destination to see it." };
  }),
);

type PortRequestEntry = {
  id: string;
  title: string;
  projectUrl: string;
  needsOriginalAssets: boolean;
  distributionKind: "github-releases" | "user-assets-required";
  deployTargets: string[];
  executableHint?: string;
  downloadUrl?: string;
  requiredRomRevision?: string;
  sourcePlatform: string;
  technique?: string;
};

const toPlannable = (entry: PortRequestEntry): PlannablePort => ({
  id: entry.id,
  title: entry.title,
  needsOriginalAssets: entry.needsOriginalAssets,
  distributionKind: entry.distributionKind,
  deployTargets: entry.deployTargets,
  executableHint: entry.executableHint,
  downloadUrl: entry.downloadUrl,
  requiredRomRevision: entry.requiredRomRevision,
});

/**
 * Lets the user attach a dump of the original game they already have on disk,
 * for a port with no curated download source.
 */
ipcMain.handle("ports-pick-game-data", async () => {
  if (!win) return [];
  const result = await dialog.showOpenDialog(win, {
    title: "Select the original game files",
    properties: ["openFile", "multiSelections"],
  });
  return result.canceled ? [] : result.filePaths;
});

/**
 * Acquires a port's base game through DiMo's normal MiNERVA / Real-Debrid
 * pipeline — the same `downloadResolvedLink` path catalog downloads use — so
 * a curated link becomes a set of local files without a second download
 * mechanism to maintain.
 */
ipcMain.handle("ports-acquire-game-data", async (_event, entry: PortRequestEntry) => {
  if (!entry.downloadUrl) throw new Error(`${entry.title} has no configured download source. Add one in the Ports overrides, or attach files you already have.`);
  const settings = await readSettings();
  const provider: DebridProvider = settings.debrid?.realdebrid ? "realdebrid" : "torbox";
  const token = settings.debrid?.[provider];
  if (!token) throw new Error("Configure a Real-Debrid or TorBox token in Settings first.");
  const result = await downloadResolvedLink({
    provider,
    token,
    link: entry.downloadUrl,
    gameTitle: entry.title,
    platform: entry.sourcePlatform,
    window: win,
  });
  win?.webContents.send("library-changed");
  return result.files;
});

/** Computes the install plan for a port, resolving its live GitHub release first. */
ipcMain.handle(
  "pc-target-ports-plan",
  async (_event, request: { entry: PortRequestEntry; gameDataFiles: string[] }): Promise<PortInstallPlan> =>
    runOnPcTargetWithFiles(async (run, os) => {
      const { home } = await steamStatusFor(run, os);
      const release = await fetchLatestRelease(request.entry.projectUrl);
      return planPortInstall({
        entry: toPlannable(request.entry),
        targetOs: os,
        home,
        gameDataFiles: request.gameDataFiles,
        release,
      });
    }),
);

/**
 * Runs a port install end to end: resolve the release, download and unpack
 * the right archive for the target OS, stage the user's game data alongside
 * the executable, ship the tree to the target, and register a Steam shortcut
 * that launches it directly.
 */
ipcMain.handle(
  "pc-target-ports-install",
  async (
    _event,
    request: { entry: PortRequestEntry; gameDataFiles: string[]; coverUrl?: string; accountId?: string },
  ) =>
    runOnPcTargetWithFiles(async (run, os, transport) => {
      const entry = request.entry;
      const release = await fetchLatestRelease(entry.projectUrl);
      const plannable = toPlannable(entry);
      const { status, home } = await steamStatusFor(run, os);
      const plan = planPortInstall({ entry: plannable, targetOs: os, home, gameDataFiles: request.gameDataFiles, release });
      if (!plan.ready) throw new Error(plan.blockers.map((blocker) => blocker.message).join(" "));

      const asset = selectReleaseAsset(release!.assets, os);
      if (!asset) throw new Error(`No installable ${os} asset in release ${release!.tag}.`);

      const stagingRoot = path.join(app.getPath("temp"), "gamestore-ports", entry.id);
      const archivePath = path.join(stagingRoot, "download", asset.name);
      await downloadAsset(asset, archivePath);
      const staged = await stageRelease(asset.name, archivePath, path.join(stagingRoot, "extracted"));

      if (request.gameDataFiles.length) {
        for (const file of request.gameDataFiles) {
          await fs.copyFile(file, path.join(staged.root, path.basename(file)));
        }
      }

      const executable = pickPortExecutable(
        staged.files.map((file) => path.relative(staged.root, file)),
        entry.executableHint,
      );
      if (!executable) throw new Error(`Could not find a launchable executable in ${asset.name}.`);

      const account = resolveSteamAccount(status, request.accountId);
      const steamClosed = await closeSteamForDeploy(os, run);
      const { localArtwork, artworkShape, artworkNote } = await resolveLibraryArtwork(entry.title, request.coverUrl);

      const result = await deployToSteam(
        {
          os,
          home,
          account,
          appName: entry.title,
          management: { kind: entry.technique === "recomp" || entry.technique === "decomp" ? entry.technique : "port", platform: entry.sourcePlatform, version: release!.tag, projectUrl: entry.projectUrl },
          localFiles: request.gameDataFiles.length
            ? [...staged.files, ...request.gameDataFiles.map((file) => path.join(staged.root, path.basename(file)))]
            : staged.files,
          localArtwork,
          beforeLibraryWrite: async () => { await closeSteamForDeploy(os, run); },
          port: {
            portId: entry.id,
            installDirectory: plan.installDirectory,
            sourceRoot: staged.root,
            executable,
          },
        },
        transport,
      );
      await fs.rm(stagingRoot, { recursive: true, force: true });

      return { ...result, steamClosed, accountId: account.accountId, artworkIncluded: Boolean(localArtwork), artworkShape: localArtwork ? artworkShape : "none", artworkNote };
    }),
);

type FpgaSettingsShape = NonNullable<ProviderSettings["fpga"]>;

/**
 * One SSH/SFTP connection, capturing the host key on the way in.
 *
 * `expectKey` turns the handshake into an identity check: `hostVerifier`
 * returning false aborts before authentication, so a rediscovered address that
 * is not the configured device never sees the password.
 */
const openSftp = async (host: string, f: FpgaSettingsShape, expectKey?: string, readyTimeout = 12000) => {
  let hostKey = "";
  const client = new SftpClient();
  await client.connect({
    host,
    port: f.port || 22,
    username: f.username || "root",
    password: f.password,
    readyTimeout,
    hostVerifier: (key: Buffer) => {
      hostKey = createHash("sha256").update(key).digest("base64");
      return !expectKey || hostKey === expectKey;
    },
  });
  return { client, hostKey };
};

/** Records the address that worked, plus the identity proving it was the device. */
const rememberDevice = async (host: string, hostKey: string, previous: FpgaSettingsShape) => {
  if (previous.host === host && previous.hostKey === hostKey) return;
  const raw = JSON.parse(await fs.readFile(settingsFile(), "utf8").catch(() => "{}"));
  await writeSettings({
    ...raw,
    fpga: { ...raw.fpga, host, hostKey: hostKey || raw.fpga?.hostKey },
    // The cached PSX listing is keyed on the address, so a move invalidates it.
    ...(previous.host === host ? {} : { fpgaInventory: undefined }),
  });
  if (previous.host !== host) win?.webContents.send("fpga-address-changed", { host });
};

/**
 * Connects to the configured device, finding it again if it moved.
 *
 * The stored address is a cache. When DHCP hands the MiSTer a new lease every
 * saved address goes stale at once, which is what made this feel unreliable, so
 * a failure here is treated as "look again" rather than as an error to report.
 */
const connectFpga = async () => {
  const f = (await readSettings()).fpga;
  if (!f?.host)
    throw new Error(
      "Configure a SuperStation One or MiSTer in Settings first.",
    );

  let firstFailure: unknown;
  for (const address of await resolveAddress(f.host)) {
    // Probe before handshaking: a stale address would otherwise sit in SSH's
    // connect for over a minute, which is what made a moved device feel hung
    // rather than merely moved.
    if (!(await isReachable(address, f.port || 22))) continue;
    try {
      const { client, hostKey } = await openSftp(address, f);
      await rememberDevice(address, hostKey, f);
      return { client, f: { ...f, host: address } };
    } catch (error) {
      firstFailure ??= error;
    }
  }

  win?.webContents.send("fpga-locating", { stage: "Looking for your device…" });
  const located = await locateDevice({
    configuredHost: f.host,
    deviceName: f.deviceName || DEFAULT_DEVICE_NAME,
    port: f.port || 22,
    onStage: (stage) => win?.webContents.send("fpga-locating", { stage }),
    scan: () =>
      discoverFpgaDevices((done, total) =>
        win?.webContents.send("fpga-discovery-progress", { done, total }),
      ),
    // Reachability is not identity. Require the recorded host key when there is
    // one, and otherwise require the device to actually look like a MiSTer, so
    // a NAS that accepts the same password is never adopted silently.
    accept: async (host) => {
      try {
        // A short handshake budget: this is a probe of a machine that is
        // probably not the device, not the working connection.
        const { client } = await openSftp(host, f, f.hostKey, 4000);
        try {
          return f.hostKey ? true : await client.exists("/media/fat") !== false;
        } finally {
          await client.end();
        }
      } catch {
        return false;
      }
    },
  });

  if (!located) {
    win?.webContents.send("fpga-locating", { stage: "" });
    throw new Error(
      `Could not reach your device. GameStore tried ${f.host}, asked the network for ` +
        `${f.deviceName || DEFAULT_DEVICE_NAME}, and scanned for it. Check that it is powered on ` +
        "and on this network, then use Scan network in Settings.",
    );
  }

  const { client, hostKey } = await openSftp(located.host, f, f.hostKey);
  await rememberDevice(located.host, hostKey, f);
  win?.webContents.send("fpga-locating", { stage: "" });
  return { client, f: { ...f, host: located.host } };
};
ipcMain.handle("fpga-test", async () => {
  const { client, f } = await connectFpga();
  try {
    const mediaFat = await client.exists("/media/fat");
    const exists = await client.exists(`${f.root}/PSX`);
    const at = `Reached it at ${f.host}.`;
    return {
      ok: true,
      host: f.host,
      message: mediaFat
        ? exists
          ? `Confirmed MiSTer/SuperStation layout — PSX folder found. ${at}`
          : `Confirmed MiSTer/SuperStation layout — PSX folder will be created on first transfer. ${at}`
        : `SSH connected, but /media/fat was not found. Verify that ${f.host} is the intended device.`,
    };
  } finally {
    await client.end();
  }
});
const transferFilesToFpga = async (gameTitle: string, filePaths: string[], platform: DevicePlatform = "PSX") => {
  const extensions = filePaths.map((file) =>
    path.extname(file).toLowerCase(),
  );
  const definition = devicePlatform(platform);
  if (extensions.some((ext) => !definition.extensions.includes(ext)))
    throw new Error(definition.transferHint);
  if (extensions.includes(".cue") && !extensions.includes(".bin"))
    throw new Error("Select the CUE and every referenced BIN file together.");
  const { client, f } = await connectFpga();
  const safeName = gameTitle.replace(/[\\/:*?"<>|]/g, "-").trim();
  // A cartridge goes straight into the core folder. Wrapping a single `.z64`
  // in a folder per game is a disc-console habit and does not match how a
  // MiSTer N64 directory is actually laid out.
  const remoteDir =
    definition.layout === "folder"
      ? `${f.root}/${platform}/${safeName}`
      : `${f.root}/${platform}`;
  const total = (
    await Promise.all(filePaths.map((file) => fs.stat(file)))
  ).reduce((n, s) => n + s.size, 0);
  let finished = 0;
  try {
    await client.mkdir(remoteDir, true);
    for (const local of filePaths) {
      const size = (await fs.stat(local)).size;
      const remote = `${remoteDir}/${path.basename(local)}`;
      await client.fastPut(local, remote, {
        step: (transferred: number) =>
          win?.webContents.send("fpga-transfer-progress", {
            gameTitle,
            file: path.basename(local),
            bytes: finished + transferred,
            total,
            percent: Math.round(((finished + transferred) / total) * 100),
          }),
      });
      finished += size;
    }
    return { canceled: false, files: filePaths.length, remoteDir };
  } finally {
    await client.end();
  }
};
/**
 * Translation patching. The renderer owns the curated manifest and resolves a
 * game's expected Redump target from it, then hands that target here; the main
 * process owns every filesystem decision, so a renderer cannot choose where a
 * patched image is written.
 */
ipcMain.handle("translation-pick-file", async (_e, kind: "image" | "patch", title: string) => {
  const picked = await dialog.showOpenDialog(win!, {
    title: kind === "image" ? `Select the original ${title} disc image` : `Select the ${title} translation patch`,
    properties: ["openFile"],
    filters: kind === "image"
      ? [{ name: "PlayStation disc images", extensions: ["bin", "img", "iso"] }]
      : [{ name: "Translation patches", extensions: ["ppf", "ips", "bps", "ups", "xdelta"] }],
  });
  return picked.canceled || !picked.filePaths.length ? null : picked.filePaths[0];
});
ipcMain.handle("translation-find-source", async (_e, title: string) => {
  return findCartDiscImage(libraryRoot(), title);
});
ipcMain.handle("translation-browse-patch", (_e, request: {
  gameId: string; title: string; url: string; expectedFile?: string; container: string;
}) => openTranslationBrowser(win!, libraryRoot(), request));
ipcMain.handle("translation-apply", async (_e, request: {
  gameId: string;
  title: string;
  sourcePath: string;
  patchPath: string;
  outputName: string;
  target?: TranslationTarget;
  expectedPatchSha256?: string;
  expectedOutputSha1?: string;
  team?: string;
  allowUnverifiedSource?: boolean;
}) => {
  const folder = `${request.title.replace(/[\\/:*?"<>|]/g, "-").trim()} (English)`;
  const destinationDirectory = path.join(libraryRoot(), "Games", "PSX", folder);
  const entry = await applyTranslation(libraryRoot(), { ...request, destinationDirectory });

  // A patched copy that only exists on disk is not much use: queue it the way a
  // completed download is queued, so it can actually be sent to the device. The
  // cart entry carries its own translated marker because the copy keeps the
  // original release filename and cannot be identified by name alone.
  const produced = await fs.readdir(destinationDirectory).catch(() => [] as string[]);
  await addToCart(libraryRoot(), {
    id: `PSX:${folder.toLowerCase()}`,
    title: `${request.title} (English patch)`,
    platform: "PSX",
    directory: destinationDirectory,
    files: produced.map((file) => path.join(destinationDirectory, file)),
    translated: { team: request.team, appliedAt: entry.appliedAt },
  });
  win?.webContents.send("library-changed");
  return entry;
});
ipcMain.handle("translation-list", () => readProvenance(libraryRoot()));
ipcMain.handle("library-cart-get", () => getCart(libraryRoot()));

/**
 * Recomp Launcher: which catalog games have a native PC build, which of those
 * are already set up on this machine, and what the launcher recommends.
 *
 * The matcher runs in the main process so the 3.7 MB catalog never crosses
 * IPC; the renderer sends its catalog identities and receives one small map.
 */
const recompLibraryPath = () =>
  recompLauncherLibraryPath(process.platform, app.getPath("home"), {
    APPDATA: process.env.APPDATA,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
  });
const recompCacheDir = () => path.join(app.getPath("userData"), "recomp-launcher");

ipcMain.handle("recomp-overview", async (_e, catalog: RecompCatalogGame[], force?: boolean) => {
  const libraryPath = recompLibraryPath();
  const [state, launcher] = await Promise.all([
    loadRecompCatalog({ cacheDir: recompCacheDir(), launcherLibraryPath: libraryPath, force }),
    readRecompLauncher(libraryPath),
  ]);
  const matches: Record<string, RecompMatch & { installed?: { solutionId: string; path: string; version?: string; name?: string } }> =
    state.catalog ? matchRecompCatalog(state.catalog, catalog) : {};
  for (const match of Object.values(matches)) {
    const found = installedSolution(match, launcher.games);
    if (found) match.installed = { solutionId: found.solution.id, path: found.installed.path, version: found.installed.version, name: found.installed.name };
  }
  return {
    launcher: { installed: launcher.installed, libraryPath: launcher.libraryPath, libraryDir: launcher.libraryDir, installedCount: Object.keys(launcher.games).length },
    catalog: { source: state.source, fetchedAt: state.fetchedAt, updated: state.updated, appCount: state.appCount, error: state.error },
    matches,
  };
});

/**
 * Opens the game's page in Recomp Launcher when it is installed, otherwise
 * the same page on recomplauncher.com, where the launcher itself can be had.
 * The deep link only ever shows a page; the launcher installs nothing from it.
 */
ipcMain.handle("recomp-open-game", async (_e, solutionId: string) => {
  const launcher = await readRecompLauncher(recompLibraryPath());
  const url = launcher.installed ? recompLauncherGameLink(solutionId) : recompLauncherGamePage(solutionId);
  await shell.openExternal(url);
  return { opened: url, inLauncher: launcher.installed };
});

ipcMain.handle("recomp-original-status", async (_e, title: string, platform: string) => {
  const files = await findOriginals(libraryRoot(), title, platform);
  return { files, bytes: files.reduce((sum, file) => sum + file.bytes, 0) };
});

/**
 * Deletes the original download after the user confirms in a native dialog.
 * The confirmation lives here rather than in the renderer so a stray click
 * can never reach `fs.rm` without a second, modal decision.
 */
ipcMain.handle("recomp-original-remove", async (_e, request: { title: string; platform: string; solutionName: string; paths: string[] }) => {
  if (!win) throw new Error("GameStore's window is not available.");
  const files = await findOriginals(libraryRoot(), request.title, request.platform);
  const targets = files.filter((file) => request.paths.includes(file.path));
  if (!targets.length) return { removed: [], bytes: 0, canceled: false };
  const total = targets.reduce((sum, file) => sum + file.bytes, 0);
  const gb = (total / 1024 ** 3).toFixed(total >= 10 * 1024 ** 3 ? 0 : 1);
  const { response } = await dialog.showMessageBox(win, {
    type: "warning",
    buttons: ["Delete original", "Keep it"],
    defaultId: 1,
    cancelId: 1,
    title: "Remove the original download?",
    message: `Delete the original ${request.title} download (${gb} GB)?`,
    detail:
      `${request.solutionName} is set up in Recomp Launcher. Start it from the launcher first and make sure it plays without the original.\n\n` +
      `This removes:\n${targets.map((file) => `• ${file.path}`).join("\n")}\n\nThe Recomp Launcher install is not touched.`,
  });
  if (response !== 0) return { removed: [], bytes: 0, canceled: true };
  const result = await removeOriginals(libraryRoot(), targets.map((file) => file.path));
  win.webContents.send("library-changed");
  return { ...result, canceled: false };
});
ipcMain.handle("library-cart-remove", async (_e, id: string) => {
  const cart = await removeFromCart(libraryRoot(), id);
  win?.webContents.send("library-changed");
  return cart;
});
ipcMain.handle("library-cart-checkout", async () => {
  const cart = await getCart(libraryRoot());
  if (!cart.length) throw new Error("The MiSTer cart is empty.");
  // A console with no MiSTer core is passed over rather than transferred into
  // the wrong folder or thrown on. Throwing aborted the batch, so a single PS2
  // game used to strand every PlayStation game queued behind it.
  const eligible = cart.filter((item) => isMisterPlatform(item.platform));
  if (!eligible.length)
    throw new Error(
      `Nothing in the cart runs on the MiSTer. ${cart.length === 1 ? "That game needs" : "Those games need"} a Steam PC.`,
    );
  const completed = await checkoutCart(
    libraryRoot(),
    async (item) => {
      // Cart items store the core folder; a console the build does not carry is
      // refused by name rather than silently transferred into the wrong folder.
      const platform = deviceFolderForStored(item.platform);
      if (!platform) throw new Error(`${item.title} targets ${item.platform}; that MiSTer console route is not configured yet.`);
      await transferFilesToFpga(item.title, item.files, platform);
    },
    () => win?.webContents.send("library-changed"),
    (item) => !isMisterPlatform(item.platform),
  );
  return {
    items: completed.length,
    files: completed.reduce((sum, item) => sum + item.files.length, 0),
    skipped: completed.skipped.length,
  };
});
ipcMain.handle("fpga-transfer", async (_e, gameTitle: string, catalogPlatform?: string) => {
  // `deviceFolderForCatalog` falls back to PlayStation, which is only safe once
  // the consoles with no core are refused here. The renderer already hides the
  // button; this is the boundary that makes the fallback safe.
  if (catalogPlatform && !isMisterPlatform(catalogPlatform))
    throw new Error(`${catalogPlatform} has no MiSTer core. Send this game to a Steam PC instead.`);
  const platform = deviceFolderForCatalog(catalogPlatform);
  const definition = devicePlatform(platform);
  const picked = await dialog.showOpenDialog(win!, {
    title: `Select ${gameTitle} game files`,
    properties: ["openFile", "multiSelections"],
    filters: [{ name: `${definition.label} game files`, extensions: definition.extensions.map((extension) => extension.slice(1)) }],
  });
  if (picked.canceled || !picked.filePaths.length) return { canceled: true };
  return transferFilesToFpga(gameTitle, picked.filePaths, platform);
});
ipcMain.handle("fpga-transfer-library", async (_e, gameTitle: string, catalogPlatform?: string) => {
  if (catalogPlatform && !isMisterPlatform(catalogPlatform))
    throw new Error(`${catalogPlatform} has no MiSTer core. Send this game to a Steam PC instead.`);
  const platform = deviceFolderForCatalog(catalogPlatform);
  // A title alone is not an identity: the same title can exist in several
  // console libraries. The renderer supplies its catalog platform and legacy
  // all-caps SATURN records are normalized before comparison.
  const item = (await getCart(libraryRoot())).find(
    (entry) => entry.title === gameTitle && deviceFolderForStored(entry.platform) === platform,
  );
  if (!item) throw new Error("This game is not currently in the MiSTer cart.");
  const result = await transferFilesToFpga(gameTitle, item.files, platform);
  await removeFromCart(libraryRoot(), item.id);
  win?.webContents.send("library-changed");
  return result;
});
