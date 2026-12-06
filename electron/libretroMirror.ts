/**
 * libretro's thumbnail server is a mirror of the `libretro-thumbnails` GitHub
 * organization: one repository per console, the same `Named_*` folders and the
 * same No-Intro filenames. When thumbnails.libretro.com is down, every cover
 * and every index listing is still available from GitHub, byte for byte.
 *
 * A twin of this file lives in `src/libretroMirror.ts` for the renderer; the
 * Electron build does not compile `src/`.
 */
const HOST = "thumbnails.libretro.com";

/** `Sony%20-%20PlayStation` → `Sony_-_PlayStation`. */
export const libretroRepository = (system: string) =>
  decodeURIComponent(system).replace(/ /g, "_");

/**
 * The GitHub copy of a thumbnails.libretro.com file, or null for any other
 * address. Path segments are kept exactly as encoded, so a filename with
 * `^`, `&`, `'` or `,` maps to the same file.
 */
export const libretroMirrorUrl = (url: string): string | null => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== HOST) return null;
  const [system, folder, ...file] = parsed.pathname.split("/").filter(Boolean);
  if (!system || !folder || !file.length) return null;
  return `https://raw.githubusercontent.com/libretro-thumbnails/${encodeURIComponent(
    libretroRepository(system),
  )}/master/${folder}/${file.join("/")}`;
};
