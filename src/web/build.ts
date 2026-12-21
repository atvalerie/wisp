import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pngOf } from "../client/png.ts";
import { rasterize } from "../client/raster.ts";
import { DEFAULTS } from "../tui/defaults.ts";

export const WEB_OUT = join(import.meta.dir, "..", "..", "dist", "web");

const colors = DEFAULTS.theme.colors as Record<string, string>;

/** The terminal's palette as CSS variables, and a class per role for spans styled by role. */
export function paletteCss(): string {
  const vars = Object.entries(colors)
    .map(([k, v]) => `--${k}:${v};`)
    .join("");
  const roles = Object.keys(colors)
    .map((k) => `.c-${k}{color:var(--${k})}`)
    .join("\n");
  return `:root{${vars}}\n${roles}\n`;
}

const ASSETS = join(import.meta.dir, "..", "..", "assets");

/** The app icon: the mark on its dark tile, as drawn in assets/wisp-icon.svg. */
export const iconSvg = () => readFileSync(join(ASSETS, "wisp-icon.svg"), "utf8");

/** The bare mark in the accent colour, for the header: an image cannot take currentColor from the page. */
export const markSvg = () =>
  readFileSync(join(ASSETS, "wisp.svg"), "utf8").replace('fill="currentColor"', `fill="${colors.accent}"`);

export const iconPng = (size: number) => pngOf(rasterize(iconSvg(), size), size);

export function manifest(): string {
  const icon = (size: number, purpose: string) => ({
    src: `icon-${size}.png`,
    sizes: `${size}x${size}`,
    type: "image/png",
    purpose,
  });
  return JSON.stringify(
    {
      name: "wisp",
      short_name: "wisp",
      start_url: "./",
      scope: "./",
      display: "standalone",
      background_color: colors.bg,
      theme_color: colors.bg,
      icons: [icon(192, "any"), icon(512, "any"), { ...icon(512, "maskable"), src: "icon-maskable-512.png" }],
    },
    null,
    2,
  );
}

/** Builds into `out`, emptied first. Returns the files and their sizes in bytes. */
export async function buildWeb(out = WEB_OUT, minify = true): Promise<Record<string, number>> {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "main.ts")],
    target: "browser",
    minify,
    naming: "app.js",
    outdir: out,
  });
  if (!built.success) throw new Error(built.logs.map(String).join("\n"));
  const worker = await Bun.build({
    entrypoints: [join(import.meta.dir, "sw.ts")],
    target: "browser",
    minify,
    naming: "sw.js",
    outdir: out,
  });
  if (!worker.success) throw new Error(worker.logs.map(String).join("\n"));
  const css = ["style.css", "phone.css"].map((f) => readFileSync(join(import.meta.dir, f), "utf8")).join("\n");
  writeFileSync(join(out, "app.css"), paletteCss() + css);
  // The script and style are cached for an hour, so the page names them by their content.
  const stamp = Bun.hash(readFileSync(join(out, "app.js"), "utf8") + readFileSync(join(out, "app.css"), "utf8"))
    .toString(36)
    .slice(0, 8);
  const html = readFileSync(join(import.meta.dir, "index.html"), "utf8")
    .replace('href="app.css"', `href="app.css?v=${stamp}"`)
    .replace('src="app.js"', `src="app.js?v=${stamp}"`);
  writeFileSync(join(out, "index.html"), html);
  writeFileSync(join(out, "manifest.webmanifest"), manifest());
  writeFileSync(join(out, "icon.svg"), iconSvg());
  writeFileSync(join(out, "mark.svg"), markSvg());
  for (const size of [180, 192, 512]) writeFileSync(join(out, `icon-${size}.png`), iconPng(size));
  writeFileSync(join(out, "icon-maskable-512.png"), pngOf(rasterize(iconSvg().replace(' rx="14"', ""), 512), 512));
  const files = [
    "index.html",
    "app.js",
    "sw.js",
    "app.css",
    "manifest.webmanifest",
    "icon.svg",
    "mark.svg",
    "icon-180.png",
    "icon-192.png",
    "icon-512.png",
    "icon-maskable-512.png",
  ];
  return Object.fromEntries(files.map((f) => [f, statSync(join(out, f)).size]));
}

if (import.meta.main) {
  const sizes = await buildWeb(process.argv[2] ?? WEB_OUT);
  for (const [file, size] of Object.entries(sizes)) console.log(`${file.padEnd(22)}${(size / 1024).toFixed(1)} KB`);
}
