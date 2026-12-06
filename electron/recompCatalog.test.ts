import { describe, expect, it } from "vitest";
import {
  compareSolutions,
  inferTechnique,
  installedSolution,
  matchRecompCatalog,
  originalDisposition,
  parseRecompLibrary,
  recompLauncherLibraryPath,
  recompTitleKey,
  repoUrl,
  type RecompCatalog,
  type RecompCatalogApp,
} from "./recompCatalog";

const app = (overrides: Partial<RecompCatalogApp> & { id: string }): RecompCatalogApp => ({
  name: overrides.id,
  game: "Untitled",
  origin: "n64",
  systems: ["windows", "linux"],
  players: 0,
  downloads: 0,
  stars: 0,
  ...overrides,
});

describe("recompTitleKey", () => {
  it("agrees across the punctuation and article drift two catalogs disagree on", () => {
    expect(recompTitleKey("The Legend of Zelda: Majora's Mask")).toBe("legend of zelda majoras mask");
    expect(recompTitleKey("Legend of Zelda, The: Majora’s Mask")).toBe("legend of zelda majoras mask");
    expect(recompTitleKey("Pokémon Snap (USA)")).toBe("pokemon snap");
    expect(recompTitleKey("Banjo & Kazooie")).toBe("banjo and kazooie");
  });

  it("keeps a subtitle so a series entry cannot match its sequel", () => {
    expect(recompTitleKey("Castlevania")).not.toBe(recompTitleKey("Castlevania: Symphony of the Night"));
  });
});

describe("inferTechnique", () => {
  it("reads the technique out of the project name", () => {
    expect(inferTechnique({ id: "zelda64recomp", name: "Zelda 64: Recompiled" })).toBe("recomp");
    expect(inferTechnique({ id: "silent-hill-decomp", name: "Silent Hill Decompilation" })).toBe("decomp");
    expect(inferTechnique({ id: "shipwright", name: "Ship of Harkinian" })).toBe("port");
    expect(inferTechnique({ id: "007frwl-xberecomp", name: "FRWL" })).toBe("recomp");
  });
});

describe("matchRecompCatalog", () => {
  const catalog: RecompCatalog = {
    apps: [
      app({ id: "mm-recomp", name: "Zelda 64: Recompiled", game: "The Legend of Zelda: Majora's Mask", origin: "n64", players: 600, systems: ["windows", "linux", "macos"], repo: "Zelda64Recomp/Zelda64Recomp", boot: { kind: "portable", files: { how: "self", what: "Your Majora's Mask ROM" } } }),
      app({ id: "mm-port", name: "2 Ship 2 Harkinian", game: "The Legend of Zelda: Majora's Mask", origin: "n64", players: 1100, systems: ["windows", "linux", "macos"], boot: { kind: "portable", files: { how: "folder", what: "Your ROM" } } }),
      app({ id: "mm-win", name: "MM Windows Thing", game: "The Legend of Zelda: Majora's Mask", origin: "n64", players: 9000, systems: ["windows"] }),
      app({ id: "sotn-recomp", name: "SOTN Recomp", game: "Castlevania: Symphony of the Night", origin: "ps1", players: 300 }),
      app({ id: "sotn-saturn", name: "SOTN Saturn Recomp", game: "Castlevania: Symphony of the Night", origin: "saturn", players: 20, systems: ["windows"] }),
      app({ id: "unreleased", name: "Soon Recomp", game: "Tail of the Sun", origin: "ps1", soon: true }),
      app({ id: "lotr-bundle", name: "Athelas", game: "LOTR bundle", origin: "xbox", players: 50, games: [{ id: "ttt", name: "The Lord of the Rings: The Two Towers", about: { platforms: ["Xbox", "PlayStation 2"] } }] }),
      app({ id: "cv-only", name: "Castlevania Recomp", game: "Castlevania", origin: "ps1" }),
    ],
    titles: [
      { id: "mm", name: "The Legend of Zelda: Majora's Mask", origin: "n64", pc: ["mm-recomp", "mm-port", "mm-win"], pick: "pc:mm-recomp", why: "Easy Setup · 95% from players" },
    ],
  };
  const games = [
    { id: "n64-mm", title: "Legend of Zelda, The: Majora's Mask", platform: "N64" },
    { id: "ps1-sotn", title: "Castlevania: Symphony of the Night", platform: "PS1" },
    { id: "sat-sotn", title: "Castlevania: Symphony of the Night", platform: "SAT" },
    { id: "ps1-tail", title: "Tail of the Sun", platform: "PS1" },
    { id: "ps2-ttt", title: "The Lord of the Rings: The Two Towers", platform: "PS2" },
    { id: "ps1-cv", title: "Castlevania: Symphony of the Night", platform: "N64" },
  ];
  const matches = matchRecompCatalog(catalog, games);

  it("puts the launcher's recommended native Linux build first, ahead of a more popular Windows-only one", () => {
    const mm = matches["n64-mm"];
    expect(mm.solutions.map((s) => s.id)).toEqual(["mm-recomp", "mm-port", "mm-win"]);
    expect(mm.best.recommended).toBe(true);
    expect(mm.best.why).toMatch(/Easy Setup/);
    expect(mm.best.projectUrl).toBe("https://github.com/Zelda64Recomp/Zelda64Recomp");
  });

  it("scopes a shared title to the console the GameStore record belongs to", () => {
    expect(matches["ps1-sotn"].solutions.map((s) => s.id)).toEqual(["sotn-recomp"]);
    expect(matches["sat-sotn"].solutions.map((s) => s.id)).toEqual(["sotn-saturn"]);
    expect(matches["ps1-cv"]).toBeUndefined();
  });

  it("leaves unreleased projects out so the badge never promises vapour", () => {
    expect(matches["ps1-tail"]).toBeUndefined();
  });

  it("matches a bundle's sub-game through its own IGDB platforms", () => {
    expect(matches["ps2-ttt"].best.id).toBe("lotr-bundle");
    expect(matches["ps2-ttt"].best.bundleGame).toBe("The Lord of the Rings: The Two Towers");
  });

  it("reads how the original is consumed from the boot recipe", () => {
    const [recomp, port] = matches["n64-mm"].solutions;
    expect(recomp.original).toBe("unknown");
    expect(port.original).toBe("copied");
    expect(originalDisposition(app({ id: "x", boot: { files: { how: "flag", what: "Run with the ROM" } } })).kind).toBe("in-place");
    expect(originalDisposition(app({ id: "y", boot: null })).kind).toBe("unknown");
  });
});

describe("compareSolutions", () => {
  const base = { technique: "recomp" as const, systems: [], nativeWindows: true, recommended: false, players: 0, downloads: 0, stars: 0, archived: false, original: "unknown" as const };
  it("prefers a live project to an archived one at equal popularity", () => {
    const live = { ...base, id: "a", name: "A", nativeLinux: true };
    const dead = { ...base, id: "b", name: "B", nativeLinux: true, archived: true, players: 10 };
    expect([dead, live].sort(compareSolutions)[0].id).toBe("a");
  });
});

describe("recompLauncherLibraryPath", () => {
  it("follows Tauri's per-OS data directory for com.recomplauncher.app", () => {
    expect(recompLauncherLibraryPath("linux", "/home/omid")).toBe("/home/omid/.local/share/com.recomplauncher.app/library.json");
    expect(recompLauncherLibraryPath("linux", "/home/omid", { XDG_DATA_HOME: "/data" })).toBe("/data/com.recomplauncher.app/library.json");
    expect(recompLauncherLibraryPath("win32", "C:\\Users\\Omid", { APPDATA: "C:\\Users\\Omid\\AppData\\Roaming" })).toBe("C:\\Users\\Omid\\AppData\\Roaming\\com.recomplauncher.app\\library.json");
    expect(recompLauncherLibraryPath("darwin", "/Users/omid")).toBe("/Users/omid/Library/Application Support/com.recomplauncher.app/library.json");
  });
});

describe("parseRecompLibrary and installedSolution", () => {
  it("reads installed games and finds the one a match refers to", () => {
    const library = parseRecompLibrary({
      format: 4,
      installed: {
        "mm-port": { id: "mm-port", name: "2S2H", game: "Majora's Mask", path: "/games/mm-port", exe: "2s2h", version: "2.0.0", installed_at: 1796000000 },
        broken: { id: "broken" },
      },
    });
    expect(Object.keys(library)).toEqual(["mm-port"]);
    const match = {
      gameId: "n64-mm",
      solutions: [
        { id: "mm-recomp", name: "A", technique: "recomp" as const, systems: [], nativeLinux: true, nativeWindows: true, recommended: true, players: 1, downloads: 0, stars: 0, archived: false, original: "unknown" as const },
        { id: "mm-port", name: "B", technique: "port" as const, systems: [], nativeLinux: true, nativeWindows: true, recommended: false, players: 1, downloads: 0, stars: 0, archived: false, original: "copied" as const },
      ],
      best: null as never,
    };
    match.best = match.solutions[0];
    expect(installedSolution(match, library)?.installed.path).toBe("/games/mm-port");
    expect(installedSolution(match, {})).toBeNull();
  });
});

describe("repoUrl", () => {
  it("turns the catalog's repo shorthand into something a browser can open", () => {
    expect(repoUrl("Zelda64Recomp/Zelda64Recomp")).toBe("https://github.com/Zelda64Recomp/Zelda64Recomp");
    expect(repoUrl("forgejo:git.magicbean.dev/MagicBeanDev/Longshot")).toBe("https://git.magicbean.dev/MagicBeanDev/Longshot");
    expect(repoUrl("https://gitlab.com/x/y")).toBe("https://gitlab.com/x/y");
    expect(repoUrl(undefined)).toBeUndefined();
  });
});
