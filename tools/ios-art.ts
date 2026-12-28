// Writes the iPhone app's icon and mark from wisp's own art: ios/Resources/AppIcon.png from
// assets/wisp-icon.svg (iOS rounds the corners itself), and the mark's outline from assets/wisp.svg.
import { readFileSync, writeFileSync } from "node:fs";
import { pngOf } from "../src/client/png.ts";
import { rasterize } from "../src/client/raster.ts";
import { iconSvg } from "../src/web/build.ts";

const size = 1024;
writeFileSync("ios/Resources/AppIcon.png", pngOf(rasterize(iconSvg().replace(' rx="14"', ""), size), size));

const svg = readFileSync("assets/wisp.svg", "utf8");
const d = /<path d="([^"]+)"/.exec(svg)?.[1] ?? "";
const points = [...d.matchAll(/[ML] ?([\d.-]+) ([\d.-]+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const);
const circles = [...svg.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"/g)].map((m) =>
  m.slice(1, 4).map(Number),
);
const xs = [...points.map((p) => p[0]), ...circles.flatMap(([x, , r]) => [x! - r!, x! + r!])];
const ys = [...points.map((p) => p[1]), ...circles.flatMap(([, y, r]) => [y! - r!, y! + r!])];
const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
const span = Math.max(Math.max(...xs) - x0, Math.max(...ys) - y0);
const n = (v: number, o: number) => ((v - o) / span).toFixed(4);
const swift = `// Written by tools/ios-art.ts from assets/wisp.svg. Run it again rather than editing this.
import CoreGraphics

enum WispArt {
    /// The mark's outline in a unit square, top left at 0 0.
    static let outline: [CGPoint] = [
${points.map(([x, y]) => `        CGPoint(x: ${n(x, x0)}, y: ${n(y, y0)}),`).join("\n")}
    ]
    /// The dots: centre and radius in the same square.
    static let dots: [(CGPoint, CGFloat)] = [
${circles.map(([x, y, r]) => `        (CGPoint(x: ${n(x!, x0)}, y: ${n(y!, y0)}), ${(r! / span).toFixed(4)}),`).join("\n")}
    ]
}
`;
writeFileSync("ios/Sources/Wisp/UI/WispArt.swift", swift);
