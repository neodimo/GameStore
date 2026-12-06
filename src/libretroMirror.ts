/**
 * Renderer twin of `electron/libretroMirror.ts` (the Electron build does not
 * compile `src/`). thumbnails.libretro.com mirrors the `libretro-thumbnails`
 * GitHub organization file for file, so a cover that fails to load from the
 * server is retried once from GitHub before the card gives up.
 */
export const libretroMirrorUrl = (url: string): string | null => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== "thumbnails.libretro.com")
    return null;
  const [system, folder, ...file] = parsed.pathname.split("/").filter(Boolean);
  if (!system || !folder || !file.length) return null;
  const repository = decodeURIComponent(system).replace(/ /g, "_");
  return `https://raw.githubusercontent.com/libretro-thumbnails/${encodeURIComponent(
    repository,
  )}/master/${folder}/${file.join("/")}`;
};
