import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  installScript,
  removeScript,
  scanDeviceScripts,
  scriptHashKeyPath,
  type ScriptDeviceClient,
  SCRIPT_PACKAGES,
  buildScriptEntries,
  filesToSend,
  isSafeScriptPath,
  outdatedFiles,
  scriptStatus,
  unmanagedScripts,
  type DeviceFileState,
  type RawScriptDb,
  type ScriptPackage,
} from "./misterScripts";

const pkg = (id: string) => SCRIPT_PACKAGES.find((candidate) => candidate.id === id)!;
const md5 = (seed: string) => seed.repeat(32).slice(0, 32);

/**
 * Trimmed fixtures in the exact shapes the live databases had on 2026-09-19:
 * Update All and mrext give every file its own absolute `url` and no
 * `base_files_url`; the main distribution gives a commit-pinned
 * `base_files_url` and no per-file `url`.
 */
const updateAllDb: RawScriptDb = {
  files: {
    "Scripts/.config/update_all/update_all.pyz": { size: 1065838, hash: md5("a"), url: "https://raw.githubusercontent.com/theypsilon/Update_All_MiSTer/a98409c/update_all.pyz" },
    "Scripts/update_all.sh": { size: 8628, hash: md5("b"), url: "https://raw.githubusercontent.com/theypsilon/Update_All_MiSTer/a98409c/update_all.sh" },
    "Scripts/update_all_timeline.sh": { size: 1226, hash: md5("c"), url: "https://raw.githubusercontent.com/theypsilon/Update_All_MiSTer/a98409c/update_all_timeline.sh" },
  },
};
const mrextDb: RawScriptDb = {
  files: {
    "Scripts/remote.sh": { size: 5589824, hash: md5("d"), url: "https://github.com/wizzomafizzo/mrext/releases/download/v20260916-1/remote.sh", reboot: true },
    "Scripts/search.sh": { size: 2678444, hash: md5("e"), url: "https://github.com/wizzomafizzo/mrext/releases/download/v20260916-1/search.sh" },
    "Scripts/brandnew.sh": { size: 100, hash: md5("f"), url: "https://github.com/wizzomafizzo/mrext/releases/download/v20260916-1/brandnew.sh" },
  },
};
const distributionDb: RawScriptDb = {
  base_files_url: "https://raw.githubusercontent.com/MiSTer-devel/Distribution_MiSTer/aa83057/",
  files: {
    "Scripts/wifi.sh": { size: 96637, hash: md5("1") },
    "Scripts/update.sh": { size: 6358, hash: md5("2") },
    "_Console/PSX_20260807.rbf": { size: 4359060, hash: md5("3") },
    "Cheats/AtariLynx/A.P.B. (USA, Europe) [F6FB48FB].zip": { size: 859, hash: md5("4") },
  },
};

describe("isSafeScriptPath", () => {
  it("accepts files under Scripts, including dot-folders the real tools use", () => {
    expect(isSafeScriptPath("Scripts/update_all.sh")).toBe(true);
    expect(isSafeScriptPath("Scripts/.config/update_all/update_all.pyz")).toBe(true);
    expect(isSafeScriptPath("Scripts/.MiSTer_SAM/MiSTer_SAM_MCP")).toBe(true);
  });
  it("refuses anything that could land outside Scripts", () => {
    for (const path of [
      "Scripts/../linux/u-boot.txt",
      "Scripts/./x.sh",
      "/Scripts/x.sh",
      "Scripts//x.sh",
      "Scripts/",
      "Scripts",
      "MiSTer",
      "zaparoo/MiSTer_Zaparoo",
      "Scripts\\..\\MiSTer",
      "Scripts/a|b.sh",
    ])
      expect(isSafeScriptPath(path), path).toBe(false);
  });
});

describe("buildScriptEntries", () => {
  it("turns a bundle database into one entry carrying every file", () => {
    const [entry, ...rest] = buildScriptEntries(updateAllDb, pkg("update_all"));
    expect(rest).toEqual([]);
    expect(entry.id).toBe("update_all");
    expect(entry.primaryPath).toBe("Scripts/update_all.sh");
    expect(entry.files.map((file) => file.path).sort()).toEqual(Object.keys(updateAllDb.files).sort());
    expect(entry.totalBytes).toBe(1065838 + 8628 + 1226);
    expect(entry.rebootAfterInstall).toBe(false);
  });

  it("refuses a bundle whose database writes outside Scripts instead of installing part of it", () => {
    const hostile: RawScriptDb = { files: { ...updateAllDb.files, "linux/u-boot.txt": { size: 1, hash: md5("9"), url: "https://example.com/x" } } };
    expect(() => buildScriptEntries(hostile, pkg("update_all"))).toThrow(/outside the Scripts folder/);
  });

  it("refuses a bundle whose launcher script has left the database", () => {
    const { "Scripts/update_all.sh": _gone, ...files } = updateAllDb.files;
    expect(() => buildScriptEntries({ files }, pkg("update_all"))).toThrow(/no longer contains/);
  });

  it("offers each script of a collection on its own, and keeps one upstream added later", () => {
    const entries = buildScriptEntries(mrextDb, pkg("mrext"));
    expect(entries.map((entry) => entry.id)).toEqual(["mrext:remote.sh", "mrext:search.sh", "mrext:brandnew.sh"]);
    expect(entries[0]).toMatchObject({ name: "Remote", rebootAfterInstall: true, totalBytes: 5589824 });
    expect(entries[0].files).toHaveLength(1);
    expect(entries[2]).toMatchObject({ name: "brandnew.sh", description: pkg("mrext").description });
  });

  it("takes only top-level scripts from the main distribution, resolves them against its pinned commit, and never offers update.sh", () => {
    const entries = buildScriptEntries(distributionDb, pkg("mister_stock"));
    expect(entries.map((entry) => entry.primaryPath)).toEqual(["Scripts/wifi.sh"]);
    expect(entries[0].files[0].url).toBe(
      "https://raw.githubusercontent.com/MiSTer-devel/Distribution_MiSTer/aa83057/Scripts/wifi.sh",
    );
  });

  it("refuses a file with no checksum or no HTTPS source", () => {
    const collection: ScriptPackage = { ...pkg("mrext") };
    expect(() => buildScriptEntries({ files: { "Scripts/x.sh": { size: 1, hash: "", url: "https://example.com/x.sh" } } }, collection)).toThrow(/checksum/);
    expect(() => buildScriptEntries({ files: { "Scripts/x.sh": { size: 1, hash: md5("a"), url: "http://example.com/x.sh" } } }, collection)).toThrow(/HTTPS/);
    expect(() => buildScriptEntries({ files: { "Scripts/x.sh": { size: 1, hash: md5("a") } } }, collection)).toThrow(/HTTPS/);
  });
});

describe("status and transfer planning", () => {
  const [entry] = buildScriptEntries(updateAllDb, pkg("update_all"));
  const current: Record<string, DeviceFileState> = Object.fromEntries(
    entry.files.map((file) => [file.path, { size: file.size, hash: file.hash }]),
  );

  it("reads as not installed when the launcher is absent, even with leftovers present", () => {
    const { "Scripts/update_all.sh": _gone, ...leftovers } = current;
    expect(scriptStatus(entry, leftovers)).toBe("not-installed");
    expect(scriptStatus(entry, {})).toBe("not-installed");
  });

  it("reads as current only when every file hashes to what upstream publishes", () => {
    expect(scriptStatus(entry, current)).toBe("up-to-date");
    expect(filesToSend(entry, current)).toEqual([]);
  });

  it("flags an update for a changed hash, a changed size, or a file upstream added", () => {
    const pyz = "Scripts/.config/update_all/update_all.pyz";
    expect(scriptStatus(entry, { ...current, [pyz]: { size: 1065838, hash: md5("z") } })).toBe("update-available");
    expect(scriptStatus(entry, { ...current, [pyz]: { size: 5 } })).toBe("update-available");
    const { [pyz]: _missing, ...withoutPyz } = current;
    expect(scriptStatus(entry, withoutPyz)).toBe("update-available");
    expect(outdatedFiles(entry, withoutPyz).map((file) => file.path)).toEqual([pyz]);
  });

  it("does not call self-refreshing data an update, but still sends it along with a real one", () => {
    const [real] = buildScriptEntries(
      { files: { ...updateAllDb.files, "Scripts/.config/update_all/timeline.json": { size: 3236, hash: md5("5"), url: "https://example.com/timeline.json" } } },
      pkg("update_all"),
    );
    const timeline = "Scripts/.config/update_all/timeline.json";
    const pyz = "Scripts/.config/update_all/update_all.pyz";
    const staleData = { ...current, [timeline]: { size: 3236, hash: md5("z") } };
    expect(scriptStatus(real, staleData)).toBe("up-to-date");
    const staleBoth = { ...staleData, [pyz]: { size: 1065838, hash: md5("z") } };
    expect(scriptStatus(real, staleBoth)).toBe("update-available");
    expect(outdatedFiles(real, staleBoth).map((file) => file.path)).toEqual([pyz]);
    expect(filesToSend(real, staleBoth).map((file) => file.path).sort()).toEqual([timeline, pyz].sort());
  });

  it("sends only what changed", () => {
    const timeline = "Scripts/update_all_timeline.sh";
    expect(filesToSend(entry, { ...current, [timeline]: { size: 1226, hash: md5("z") } }).map((file) => file.path)).toEqual([timeline]);
  });

  it("sends the launcher last on a fresh install", () => {
    const order = filesToSend(entry, {}).map((file) => file.path);
    expect(order).toHaveLength(3);
    expect(order[2]).toBe("Scripts/update_all.sh");
  });

  it("installs a user-editable file only when absent and never counts it as outdated", () => {
    const db: RawScriptDb = {
      files: { ...updateAllDb.files, "Scripts/update_all.ini": { size: 10, hash: md5("7"), url: "https://example.com/update_all.ini", overwrite: false } },
    };
    const [withIni] = buildScriptEntries(db, pkg("update_all"));
    const edited = { ...current, "Scripts/update_all.ini": { size: 999 } };
    expect(scriptStatus(withIni, edited)).toBe("up-to-date");
    expect(filesToSend(withIni, edited)).toEqual([]);
    expect(filesToSend(withIni, current).map((file) => file.path)).toEqual(["Scripts/update_all.ini"]);
  });
});

describe("unmanagedScripts", () => {
  it("lists shell scripts no managed entry accounts for", () => {
    const entries = [...buildScriptEntries(updateAllDb, pkg("update_all")), ...buildScriptEntries(mrextDb, pkg("mrext"))];
    expect(
      unmanagedScripts(["update_all.sh", "remote.sh", "zaparoo.sh", "Romweasel.sh", "update_all.ini", "notes.txt"], entries),
    ).toEqual(["Romweasel.sh", "zaparoo.sh"]);
  });
});

/** An in-memory device: just enough SFTP for the script logic, with a log of what was read and written. */
const fakeDevice = (initial: Record<string, Buffer> = {}) => {
  const files = new Map(Object.entries(initial));
  const log: string[] = [];
  let clock = 1000;
  const times = new Map([...files.keys()].map((path) => [path, clock]));
  const client: ScriptDeviceClient = {
    list: async (folder) => {
      const names = [...files.keys()].filter((path) => path.slice(0, path.lastIndexOf("/")) === folder);
      if (!names.length) throw new Error("No such file");
      return names.map((path) => ({ name: path.slice(folder.length + 1), type: "-", size: files.get(path)!.length, modifyTime: times.get(path)! }));
    },
    get: async (path) => { log.push(`get ${path}`); return files.get(path)!; },
    put: async (bytes, path) => { log.push(`put ${path}`); files.set(path, bytes); times.set(path, ++clock); },
    mkdir: async () => undefined,
    exists: async (path) => (files.has(path) ? "-" : false),
    delete: async (path) => { log.push(`delete ${path}`); files.delete(path); },
  };
  return { client, files, log };
};

describe("device operations", () => {
  const root = "/media/fat";
  const upstream: Record<string, Buffer> = {
    "https://example.com/tool.sh": Buffer.from("#!/bin/bash\necho v2\n"),
    "https://example.com/tool.bin": Buffer.from("binary-v2"),
  };
  const hashOf = (bytes: Buffer) => createHash("md5").update(bytes).digest("hex");
  const db: RawScriptDb = {
    files: {
      "Scripts/tool.sh": { size: upstream["https://example.com/tool.sh"].length, hash: hashOf(upstream["https://example.com/tool.sh"]), url: "https://example.com/tool.sh" },
      "Scripts/.config/tool/tool.bin": { size: upstream["https://example.com/tool.bin"].length, hash: hashOf(upstream["https://example.com/tool.bin"]), url: "https://example.com/tool.bin" },
    },
  };
  const tool: ScriptPackage = { id: "tool", kind: "bundle", name: "Tool", author: "a", repoUrl: "r", dbUrl: "d", primary: "Scripts/tool.sh", description: "" };
  const [entry] = buildScriptEntries(db, tool);
  const download = async (url: string) => upstream[url];
  const scan = (client: ScriptDeviceClient, hashCache: Record<string, string> = {}) =>
    scanDeviceScripts({ client, root, entries: [entry], hashCache, cacheScope: "dev" });

  it("installs onto an empty device and then reads as current", async () => {
    const { client, files, log } = fakeDevice();
    expect(scriptStatus(entry, (await scan(client)).device)).toBe("not-installed");
    const written = await installScript({ client, root, entry, device: {}, download });
    expect(written).toEqual(["Scripts/.config/tool/tool.bin", "Scripts/tool.sh"]);
    expect(files.get("/media/fat/Scripts/tool.sh")).toEqual(upstream["https://example.com/tool.sh"]);
    expect(log.filter((line) => line.startsWith("put")).at(-1)).toBe("put /media/fat/Scripts/tool.sh");
    expect(scriptStatus(entry, (await scan(client)).device)).toBe("up-to-date");
  });

  it("detects a same-size change upstream and rewrites only that file", async () => {
    const { client, log } = fakeDevice({
      "/media/fat/Scripts/tool.sh": upstream["https://example.com/tool.sh"],
      "/media/fat/Scripts/.config/tool/tool.bin": Buffer.from("binary-v1"),
      "/media/fat/Scripts/mine.sh": Buffer.from("x"),
    });
    const before = await scan(client);
    expect(scriptStatus(entry, before.device)).toBe("update-available");
    expect(before.scriptFolder.sort()).toEqual(["mine.sh", "tool.sh"]);
    expect(await installScript({ client, root, entry, device: before.device, download })).toEqual(["Scripts/.config/tool/tool.bin"]);
    expect(log.filter((line) => line.startsWith("put"))).toEqual(["put /media/fat/Scripts/.config/tool/tool.bin"]);
    expect(scriptStatus(entry, (await scan(client)).device)).toBe("up-to-date");
  });

  it("writes nothing when any download fails its checksum", async () => {
    const { client, log } = fakeDevice();
    const tampered = async (url: string) => (url.endsWith("tool.sh") ? Buffer.from("#!/bin/bash\nrm -rf /\n") : upstream[url]);
    await expect(installScript({ client, root, entry, device: {}, download: tampered })).rejects.toThrow(/Checksum mismatch/);
    expect(log.filter((line) => line.startsWith("put"))).toEqual([]);
  });

  it("does not read an installed file twice once its hash is cached", async () => {
    const { client, log } = fakeDevice({
      "/media/fat/Scripts/tool.sh": upstream["https://example.com/tool.sh"],
      "/media/fat/Scripts/.config/tool/tool.bin": upstream["https://example.com/tool.bin"],
    });
    const first = await scan(client);
    expect(log.filter((line) => line.startsWith("get"))).toHaveLength(2);
    expect(Object.keys(first.seen).map(scriptHashKeyPath).sort()).toEqual(["Scripts/.config/tool/tool.bin", "Scripts/tool.sh"]);
    const second = await scan(client, first.seen);
    expect(log.filter((line) => line.startsWith("get"))).toHaveLength(2);
    expect(scriptStatus(entry, second.device)).toBe("up-to-date");
  });

  it("never hashes the files of a tool that is not installed", async () => {
    const { client, log } = fakeDevice({ "/media/fat/Scripts/.config/tool/tool.bin": upstream["https://example.com/tool.bin"] });
    expect(scriptStatus(entry, (await scan(client)).device)).toBe("not-installed");
    expect(log).toEqual([]);
  });

  it("removes the tool's own files, launcher first, and leaves everything else", async () => {
    const { client, files, log } = fakeDevice({
      "/media/fat/Scripts/tool.sh": Buffer.from("a"),
      "/media/fat/Scripts/.config/tool/tool.bin": Buffer.from("b"),
      "/media/fat/Scripts/.config/tool/user-settings.ini": Buffer.from("mine"),
      "/media/fat/Scripts/mine.sh": Buffer.from("x"),
    });
    expect(await removeScript(client, root, entry)).toBe(2);
    expect(log[0]).toBe("delete /media/fat/Scripts/tool.sh");
    expect([...files.keys()].sort()).toEqual(["/media/fat/Scripts/.config/tool/user-settings.ini", "/media/fat/Scripts/mine.sh"]);
  });
});
