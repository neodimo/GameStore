import type { Game } from "./catalog";
import { importedGames } from "./importedCatalog";
import { usCatalog } from "./dcUsCatalog";

/**
 * Sega Dreamcast. OpenVGDB v29.0 has no Dreamcast table, so this takes the
 * PS2 route: LaunchBox supplies release identity and metadata and the Libretro
 * thumbnail pack supplies box-art names. LaunchBox carries no per-game region,
 * so `--english-only` keeps a release only when it has an ESRB rating or a
 * USA/Europe/World box-art dump. See scripts/import-launchbox-catalog.py.
 */
export const dreamcastGames: Game[] = importedGames("DC", "dc", usCatalog);
