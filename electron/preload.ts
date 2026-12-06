import { contextBridge, ipcRenderer } from "electron";

/** The catalog fields the Ports IPC surface needs. Mirrors `electron/main.ts`'s `PortRequestEntry`. */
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
};

contextBridge.exposeInMainWorld("gameStore", {
  openExternal: (url: string) => ipcRenderer.invoke("open-external", url),
  saveExport: (data: string) => ipcRenderer.invoke("save-export", data),
  getTheGamesDbKey: () => ipcRenderer.invoke("provider-key-get"),
  setTheGamesDbKey: (key: string) =>
    ipcRenderer.invoke("provider-key-set", key),
  getIgdbSettings: () => ipcRenderer.invoke("igdb-settings-get"),
  setIgdbSettings: (settings: { clientId: string; clientSecret: string }) =>
    ipcRenderer.invoke("igdb-settings-set", settings),
  findIgdbMedia: (title: string, platform?: string) =>
    ipcRenderer.invoke("igdb-media", title, platform),
  getSteamGridDbKey: () => ipcRenderer.invoke("steamgriddb-key-get"),
  setSteamGridDbKey: (key: string) =>
    ipcRenderer.invoke("steamgriddb-key-set", key),
  findWikipediaCover: (title: string, platform: string) =>
    ipcRenderer.invoke("wikipedia-cover", title, platform),
  findTheGamesDbArt: (title: string, platform?: string) =>
    ipcRenderer.invoke("thegamesdb-art", title, platform),
  getArtIndex: (system: string, folder: string, force?: boolean) =>
    ipcRenderer.invoke("art-index-get", system, folder, force),
  cacheCover: (url: string) => ipcRenderer.invoke("art-cover-cache", url),
  getLongplays: (platform = "PS1", force?: boolean) =>
    ipcRenderer.invoke("media-longplays-get", platform, force),
  cacheScreenshots: (gameId: string, urls: string[]) =>
    ipcRenderer.invoke("media-screens-cache", gameId, urls),
  getVideoPreview: (identifier: string) =>
    ipcRenderer.invoke("media-video-preview", identifier),
  cacheFrames: (gameId: string, frames: { at: number; data: string }[]) =>
    ipcRenderer.invoke("media-frames-cache", gameId, frames),
  getCachedFrames: (gameId: string) =>
    ipcRenderer.invoke("media-frames-get", gameId),
  downloadVideo: (identifier: string) =>
    ipcRenderer.invoke("media-video-download", identifier),
  getMediaCacheStats: () => ipcRenderer.invoke("media-cache-stats"),
  clearMediaCache: () => ipcRenderer.invoke("media-cache-clear"),
  onVideoProgress: (listener: (progress: unknown) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, progress: unknown) =>
      listener(progress);
    ipcRenderer.on("media-video-progress", wrapped);
    return () => ipcRenderer.removeListener("media-video-progress", wrapped);
  },
  getPcTarget: () => ipcRenderer.invoke("pc-target-get"),
  setPcTarget: (settings: {
    kind: "local" | "remote";
    name?: string;
    host?: string;
    port?: number;
    username?: string;
    password?: string;
  }) => ipcRenderer.invoke("pc-target-set", settings),
  testPcTarget: () => ipcRenderer.invoke("pc-target-test"),
  discoverPcTargets: () => ipcRenderer.invoke("pc-target-discover"),
  checkRetroArch: () => ipcRenderer.invoke("pc-target-retroarch-check"),
  installRetroArch: (channel: "stable" | "nightly") => ipcRenderer.invoke("pc-target-retroarch-install", channel),
  updateRetroArch: () => ipcRenderer.invoke("pc-target-retroarch-update"),
  getRetroArchCores: () => ipcRenderer.invoke("pc-target-retroarch-cores"),
  installRetroArchCore: (coreId: string) => ipcRenderer.invoke("pc-target-retroarch-core-install", coreId),
  checkXenia: () => ipcRenderer.invoke("pc-target-xenia-check"),
  installXenia: () => ipcRenderer.invoke("pc-target-xenia-install"),
  updateXenia: () => ipcRenderer.invoke("pc-target-xenia-update"),
  getSteamStatus: () => ipcRenderer.invoke("pc-target-steam-status"),
  deployToSteam: (request: {
    gameTitle: string;
    catalogPlatform?: string;
    coreId: string;
    coverUrl?: string;
    accountId?: string;
  }) => ipcRenderer.invoke("pc-target-steam-deploy", request),
  removeFromSteam: (appId: number, accountId?: string) =>
    ipcRenderer.invoke("pc-target-steam-remove", appId, accountId),
  getManagedSteamGames: (accountId?: string) => ipcRenderer.invoke("pc-target-managed-list", accountId),
  manageSteamGame: (request: { appId: number; accountId: string; targetKey: string; action: "adopt" | "remove" | "restore" }) => ipcRenderer.invoke("pc-target-managed-action", request),
  getSteamDeployed: (accountId?: string) => ipcRenderer.invoke("pc-target-steam-deployed", accountId),
  pickPortGameData: () => ipcRenderer.invoke("ports-pick-game-data") as Promise<string[]>,
  acquirePortGameData: (entry: PortRequestEntry) => ipcRenderer.invoke("ports-acquire-game-data", entry) as Promise<string[]>,
  planPortInstall: (entry: PortRequestEntry, gameDataFiles: string[]) =>
    ipcRenderer.invoke("pc-target-ports-plan", { entry, gameDataFiles }),
  installPort: (request: { entry: PortRequestEntry; gameDataFiles: string[]; coverUrl?: string; accountId?: string }) =>
    ipcRenderer.invoke("pc-target-ports-install", request),
  onPcTargetDiscoveryProgress: (listener: (progress: { done: number; total: number }) => void) => {
    const wrapped = (_e: Electron.IpcRendererEvent, progress: { done: number; total: number }) => listener(progress);
    ipcRenderer.on("pc-target-discovery-progress", wrapped);
    return () => ipcRenderer.removeListener("pc-target-discovery-progress", wrapped);
  },
  getFpgaSettings: () => ipcRenderer.invoke("fpga-settings-get"),
  getFpgaInventory: (catalog: { id: string; title: string }[]) => ipcRenderer.invoke("fpga-inventory-get", catalog),
  refreshFpgaInventory: () => ipcRenderer.invoke("fpga-inventory-refresh"),
  getFpgaDeviceLibrary: () => ipcRenderer.invoke("fpga-device-library"),
  installFpgaBios: (platform: string) => ipcRenderer.invoke("fpga-bios-install", platform),
  deleteFpgaDeviceGame: (platform: string, folder: string) => ipcRenderer.invoke("fpga-device-delete", platform, folder),
  onFpgaInventoryChanged: (listener: () => void) => {
    const wrapped = () => listener();
    ipcRenderer.on("fpga-inventory-changed", wrapped);
    return () => ipcRenderer.removeListener("fpga-inventory-changed", wrapped);
  },
  getMisterCoreCatalog: (force?: boolean) => ipcRenderer.invoke("mister-core-catalog-get", force),
  getMisterCoresInstallState: () => ipcRenderer.invoke("mister-cores-install-state"),
  installMisterCore: (coreId: string) => ipcRenderer.invoke("mister-core-install", coreId),
  onMisterCoreInstallProgress: (listener: (progress: unknown) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, progress: unknown) => listener(progress);
    ipcRenderer.on("mister-core-install-progress", wrapped);
    return () => ipcRenderer.removeListener("mister-core-install-progress", wrapped);
  },
  getMisterScriptCatalog: (force?: boolean) => ipcRenderer.invoke("mister-scripts-catalog-get", force),
  getMisterScriptsDeviceState: () => ipcRenderer.invoke("mister-scripts-device-state"),
  installMisterScript: (entryId: string) => ipcRenderer.invoke("mister-script-install", entryId),
  removeMisterScript: (entryId: string) => ipcRenderer.invoke("mister-script-remove", entryId),
  onMisterScriptProgress: (listener: (progress: unknown) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, progress: unknown) => listener(progress);
    ipcRenderer.on("mister-script-progress", wrapped);
    return () => ipcRenderer.removeListener("mister-script-progress", wrapped);
  },
  onMisterScriptsScanProgress: (listener: (progress: { message: string }) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, progress: { message: string }) => listener(progress);
    ipcRenderer.on("mister-scripts-scan-progress", wrapped);
    return () => ipcRenderer.removeListener("mister-scripts-scan-progress", wrapped);
  },
  discoverFpga: () => ipcRenderer.invoke("fpga-discover"),
  /** Progress while the app re-finds a device whose address changed. */
  onFpgaLocating: (listener: (state: { stage: string }) => void) => {
    const wrapped = (_e: Electron.IpcRendererEvent, state: { stage: string }) => listener(state);
    ipcRenderer.on("fpga-locating", wrapped);
    return () => ipcRenderer.removeListener("fpga-locating", wrapped);
  },
  onFpgaAddressChanged: (listener: (state: { host: string }) => void) => {
    const wrapped = (_e: Electron.IpcRendererEvent, state: { host: string }) => listener(state);
    ipcRenderer.on("fpga-address-changed", wrapped);
    return () => ipcRenderer.removeListener("fpga-address-changed", wrapped);
  },
  onFpgaDiscoveryProgress: (listener: (progress: unknown) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, progress: unknown) => listener(progress);
    ipcRenderer.on("fpga-discovery-progress", wrapped);
    return () => ipcRenderer.removeListener("fpga-discovery-progress", wrapped);
  },
  setFpgaSettings: (settings: unknown) =>
    ipcRenderer.invoke("fpga-settings-set", settings),
  testFpga: () => ipcRenderer.invoke("fpga-test"),
  transferToFpga: (title: string, platform: string) => ipcRenderer.invoke("fpga-transfer", title, platform),
  transferLibraryToFpga: (title: string, platform: string) => ipcRenderer.invoke("fpga-transfer-library", title, platform),
  getLibraryCart: () => ipcRenderer.invoke("library-cart-get"),
  getRecompOverview: (catalog: { id: string; title: string; platform: string }[], force?: boolean) =>
    ipcRenderer.invoke("recomp-overview", catalog, force),
  openRecompGame: (solutionId: string) => ipcRenderer.invoke("recomp-open-game", solutionId),
  getRecompOriginalStatus: (title: string, platform: string) =>
    ipcRenderer.invoke("recomp-original-status", title, platform),
  removeRecompOriginal: (request: { title: string; platform: string; solutionName: string; paths: string[] }) =>
    ipcRenderer.invoke("recomp-original-remove", request),
  removeLibraryCartItem: (id: string) => ipcRenderer.invoke("library-cart-remove", id),
  checkoutLibraryCart: () => ipcRenderer.invoke("library-cart-checkout"),
  onLibraryChanged: (listener: () => void) => {
    const wrapped = () => listener();
    ipcRenderer.on("library-changed", wrapped);
    return () => ipcRenderer.removeListener("library-changed", wrapped);
  },
  onFpgaProgress: (listener: (progress: unknown) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, progress: unknown) =>
      listener(progress);
    ipcRenderer.on("fpga-transfer-progress", wrapped);
    return () => ipcRenderer.removeListener("fpga-transfer-progress", wrapped);
  },
  getDebridSettings: () => ipcRenderer.invoke("debrid-settings-get"),
  setDebridSettings: (settings: unknown) => ipcRenderer.invoke("debrid-settings-set", settings),
  testDebrid: (provider: string) => ipcRenderer.invoke("debrid-test", provider),
  downloadGame: (provider: string, link: string, title: string, platform = "PS1") =>
    ipcRenderer.invoke("game-download", provider, link, title, platform),
  onGameDownloadProgress: (listener: (progress: unknown) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, progress: unknown) => listener(progress);
    ipcRenderer.on("game-download-progress", wrapped);
    return () => ipcRenderer.removeListener("game-download-progress", wrapped);
  },
  searchCollections: (title: string, region: string, platform = "PS1") => ipcRenderer.invoke("collection-search", title, region, platform),
  indexCollection: (source: { name: string; url: string; platform: string }) =>
    ipcRenderer.invoke("collection-index", source),
  getCollectionStatus: () => ipcRenderer.invoke("collection-status"),
  downloadCollectionSelection: (sourceUrl: string, paths: string[], title: string, platform = "PS1") => ipcRenderer.invoke("collection-download", sourceUrl, paths, title, platform),
  getEmuMoviesSettings: () => ipcRenderer.invoke("emumovies-settings-get"),
  loginEmuMovies: (credentials: { username?: string; password?: string }) =>
    ipcRenderer.invoke("emumovies-login", credentials),
  /** Streams sign-in stages; returns an unsubscribe function. */
  onEmuMoviesProgress: (listener: (message: string) => void) => {
    const handler = (_e: unknown, message: string) => listener(message);
    ipcRenderer.on("emumovies-login-progress", handler);
    return () => ipcRenderer.off("emumovies-login-progress", handler);
  },
  indexEmuMovies: (system = "PS1", catalog: unknown[] = []) =>
    ipcRenderer.invoke("emumovies-index", system, catalog),
  forgetEmuMovies: () => ipcRenderer.invoke("emumovies-forget"),
  getEmuMoviesSnap: (title: string, region: string, coverName?: string, system = "PS1") =>
    ipcRenderer.invoke("emumovies-snap", title, region, coverName, system),
  getUpdateStatus: () => ipcRenderer.invoke("update-status-get"),
  checkForUpdates: () => ipcRenderer.invoke("update-check"),
  downloadUpdate: () => ipcRenderer.invoke("update-download"),
  restartToUpdate: () => ipcRenderer.invoke("update-restart"),
  onUpdateStatus: (listener: (status: unknown) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, status: unknown) =>
      listener(status);
    ipcRenderer.on("update-status", wrapped);
    return () => ipcRenderer.removeListener("update-status", wrapped);
  },
  pickTranslationFile: (kind: "image" | "patch", title: string) =>
    ipcRenderer.invoke("translation-pick-file", kind, title),
  findTranslationSource: (title: string) => ipcRenderer.invoke("translation-find-source", title),
  browseTranslationPatch: (request: unknown) => ipcRenderer.invoke("translation-browse-patch", request),
  onTranslationPatchReady: (callback: (payload: { gameId: string; path: string }) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: { gameId: string; path: string }) => callback(payload);
    ipcRenderer.on("translation-patch-ready", wrapped);
    return () => ipcRenderer.removeListener("translation-patch-ready", wrapped);
  },
  onTranslationPatchError: (callback: (payload: { gameId: string; message: string }) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: { gameId: string; message: string }) => callback(payload);
    ipcRenderer.on("translation-patch-error", wrapped);
    return () => ipcRenderer.removeListener("translation-patch-error", wrapped);
  },
  applyTranslation: (request: unknown) => ipcRenderer.invoke("translation-apply", request),
  listTranslations: () => ipcRenderer.invoke("translation-list"),
});
