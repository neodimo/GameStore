import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { getVersion: () => "0.0.0-test", getPath: () => "/nonexistent" },
}));

import { libretroMirrorUrl } from "./libretroMirror";
import { libretroMirrorUrl as rendererMirrorUrl } from "../src/libretroMirror";
import { downloadFromGitHub } from "./artIndex";
import { findWikipediaCover, infoboxImage, normalizeWikiTitle } from "./wikipediaCover";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("libretro GitHub mirror", () => {
  const server =
    "https://thumbnails.libretro.com/Sony%20-%20PlayStation/Named_Boxarts/Linda%5E3%20Again%20(Japan)%20(Rev%201).png";
  const mirror =
    "https://raw.githubusercontent.com/libretro-thumbnails/Sony_-_PlayStation/master/Named_Boxarts/Linda%5E3%20Again%20(Japan)%20(Rev%201).png";

  it("maps a thumbnail server cover to the same file on GitHub", () => {
    expect(libretroMirrorUrl(server)).toBe(mirror);
    expect(rendererMirrorUrl(server)).toBe(mirror);
  });

  it("leaves every other host alone", () => {
    for (const url of ["https://cdn.thegamesdb.net/images/original/boxart/front/1.jpg", "not a url", mirror]) {
      expect(libretroMirrorUrl(url)).toBeNull();
      expect(rendererMirrorUrl(url)).toBeNull();
    }
  });
});

describe("thumbnail index from GitHub", () => {
  it("lists one folder through the repository root, without a recursive tree", async () => {
    const urls: string[] = [];
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      urls.push(String(url));
      if (String(url).endsWith("/git/trees/master"))
        return json({ tree: [
          { path: "Named_Snaps", type: "tree", sha: "snaps" },
          { path: "Named_Boxarts", type: "tree", sha: "boxes" },
        ] });
      return json({ tree: [
        { path: "Kowloon's Gate - Kowloon Fuusuiden (Japan, Asia).png", type: "blob", sha: "a" },
        { path: "notes.txt", type: "blob", sha: "b" },
      ] });
    }) as unknown as typeof fetch;
    const files = await downloadFromGitHub("Sony%20-%20PlayStation%202", "Named_Boxarts", fetcher);
    expect(files).toEqual(["Kowloon's Gate - Kowloon Fuusuiden (Japan, Asia).png"]);
    expect(urls[0]).toBe("https://api.github.com/repos/libretro-thumbnails/Sony_-_PlayStation_2/git/trees/master");
    expect(urls[1]).toBe("https://api.github.com/repos/libretro-thumbnails/Sony_-_PlayStation_2/git/trees/boxes");
    expect(urls.some((url) => url.includes("recursive"))).toBe(false);
  });

  it("reports a missing folder as empty and an unreachable GitHub as an error", async () => {
    const noFolder = vi.fn(async () => json({ tree: [] })) as unknown as typeof fetch;
    expect(await downloadFromGitHub("Microsoft%20-%20Xbox%20360", "Named_Titles", noFolder)).toEqual([]);
    const limited = vi.fn(async () => json({ message: "rate limited" }, 403)) as unknown as typeof fetch;
    await expect(downloadFromGitHub("Sega%20-%20Dreamcast", "Named_Boxarts", limited)).rejects.toThrow("403");
  });
});

describe("Wikipedia last-resort cover", () => {
  const article = (title: string, image: string, categories = ["Category:PlayStation (console) games"]) => ({
    title,
    categories: categories.map((name) => ({ title: name })),
    revisions: [{ slots: { main: { content: `{{Infobox video game\n| title = ${title}\n| image = ${image}\n| caption = Cover art}}` } } }],
  });
  const provider = (pages: unknown[], image: { imagerepository: string; url: string }) =>
    vi.fn(async (url: string | URL | Request) => {
      const params = new URL(String(url)).searchParams;
      if (params.get("generator") === "search") return json({ query: { pages } });
      return json({ query: { pages: [{ imagerepository: image.imagerepository, imageinfo: [{ url: image.url }] }] } });
    }) as unknown as typeof fetch;
  const local = { imagerepository: "local", url: "https://upload.wikimedia.org/wikipedia/en/2/29/Kowloon%27s_Gate_Cover.jpg?utm_source=x" };

  it("returns the article's own cover for an exact title on the right console", async () => {
    const cover = await findWikipediaCover(
      "Kowloon's Gate",
      "PS1",
      provider([article("Kowloon Walled City", "Aerial.jpg", []), article("Kowloon's Gate", "Kowloon's Gate Cover.jpg")], local),
      0,
    );
    expect(cover).toEqual({
      url: "https://upload.wikimedia.org/wikipedia/en/2/29/Kowloon%27s_Gate_Cover.jpg",
      title: "Kowloon's Gate",
      source: "Wikipedia",
    });
  });

  it("accepts a disambiguated article title", async () => {
    const cover = await findWikipediaCover("Killing Zone", "PS1", provider([article("Killing Zone (video game)", "Killing Zone Coverart.png")], local), 0);
    expect(cover?.title).toBe("Killing Zone (video game)");
  });

  it("rejects near titles, other consoles, Commons files and logos", async () => {
    // Near title: the Sonic Adventure 2 article never covers Sonic Adventure.
    expect(await findWikipediaCover("Sonic Adventure", "DC", provider([article("Sonic Adventure 2", "SA2.png", ["Category:Dreamcast games"])], local), 0)).toBeNull();
    // Same title, wrong console category.
    expect(await findWikipediaCover("Risk", "PS1", provider([article("Risk", "Risk.jpg", ["Category:Board games"])], local), 0)).toBeNull();
    // Commons hosts free images (logos, photos, fan work), never retail scans.
    expect(await findWikipediaCover("BoomBots", "PS1", provider([article("BoomBots", "BoomBots.jpg")], {
      imagerepository: "shared",
      url: "https://upload.wikimedia.org/wikipedia/commons/1/1a/BoomBots.jpg",
    }), 0)).toBeNull();
    expect(await findWikipediaCover("BoomBots", "PS1", provider([article("BoomBots", "BoomBots logo.png")], local), 0)).toBeNull();
  });

  it("skips consoles it has no category for", async () => {
    const fetcher = vi.fn() as unknown as typeof fetch;
    expect(await findWikipediaCover("Anything", "ARCADE", fetcher, 0)).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("reads the infobox image in either wikitext form", () => {
    expect(infoboxImage("| image = [[File:Box.jpg|250px]]")).toBe("Box.jpg");
    expect(infoboxImage("| image          = Box art.png\n| caption = x")).toBe("Box art.png");
    expect(infoboxImage("| image = ")).toBeNull();
    expect(normalizeWikiTitle("Linda³ Again (video game)")).toBe("linda3 again");
  });
});
