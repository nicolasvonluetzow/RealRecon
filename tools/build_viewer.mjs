// Builds the images for the interactive viewers from raw renders.
//
// Usage (from the RealRecon folder; needs Node and ffmpeg/ffprobe on PATH):
//   node tools/build_viewer.mjs                 # reads ./renders
//   node tools/build_viewer.mjs D:\path\renders # reads another folder
//
// Input layout (PNG/JPG, same camera and size for all images of a scene; any aspect ratio, the viewer adapts):
//   renders/geometry/<scene>/{photo,gt,2dgs,murre,mapanything,da3,genrecon,ours}.jpg
//   renders/appearance/<scene>/{photo,baked_rgb,basecolor,roughness,metallic,relit_<env>}.png
//   renders/<section>/<scene>/scene.json   (optional)
//     {"dataset": "ScanNet++", "name": "0d2ee665be", "order": 1, "labels": {"photo": "Reference render"}}
//     dataset + name: thumbnail caption (the dataset line shows only when scenes come from several datasets);
//     order: thumbnail order (first = shown by default); labels: per-scene override of a button/corner label.
//
// Output (commit this, not the raw renders):
//   static/viewer/<section>/<scene>/<mode>.webp, thumb.webp
//   static/viewer/manifest.js
//
// Only images that changed since the last run are re-encoded; outputs whose source is gone are deleted.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const IN = path.resolve(process.argv[2] || path.join(ROOT, "renders"));
const OUT = path.join(ROOT, "static", "viewer");

const MAX_WIDTH = 1920;   // larger renders are downscaled
const QUALITY = 82;       // WebP quality for viewer images
const THUMB_WIDTH = 400;
const THUMB_FROM = { geometry: ["photo", "ours"], appearance: ["photo", "baked_rgb", "geometry"] };
const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".tif", ".tiff"]);

if (!fs.existsSync(IN)) {
  console.error(`No renders folder at ${IN}`);
  process.exit(1);
}

const isDir = (p) => fs.statSync(p).isDirectory();
const newer = (src, dst) => !fs.existsSync(dst) || fs.statSync(src).mtimeMs > fs.statSync(dst).mtimeMs;

function encode(src, dst, width, quality) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  execFileSync("ffmpeg", [
    "-v", "error", "-y", "-i", src,
    "-vf", `scale='min(${width},iw)':-2:flags=lanczos`,
    "-c:v", "libwebp", "-quality", String(quality), "-compression_level", "6",
    dst,
  ]);
}

function size(file) {
  const out = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", file]);
  return out.toString().trim();
}

const manifest = {};
const keep = new Set();
let encoded = 0;
const warnings = [];

for (const section of fs.readdirSync(IN).filter((s) => isDir(path.join(IN, s))).sort()) {
  const scenes = [];
  for (const id of fs.readdirSync(path.join(IN, section)).sort()) {
    const dir = path.join(IN, section, id);
    if (!isDir(dir)) continue;

    let meta = {};
    const metaFile = path.join(dir, "scene.json");
    if (fs.existsSync(metaFile)) meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));

    const sources = fs.readdirSync(dir)
      .filter((f) => IMAGE_EXT.has(path.extname(f).toLowerCase()) && !f.startsWith("_"))
      .sort();
    if (!sources.length) continue;

    const images = {};
    const sizes = new Set();
    for (const f of sources) {
      const mode = path.basename(f, path.extname(f)).toLowerCase();
      const src = path.join(dir, f);
      const dst = path.join(OUT, section, id, `${mode}.webp`);
      sizes.add(size(src));
      if (newer(src, dst)) { encode(src, dst, MAX_WIDTH, QUALITY); encoded++; }
      keep.add(dst);
      images[mode] = `${section}/${id}/${mode}.webp?v=${Math.round(fs.statSync(dst).mtimeMs)}`;
    }
    if (sizes.size > 1) warnings.push(`${section}/${id}: images differ in size (${[...sizes].join(", ")}) - they will not line up`);

    const thumbMode = (THUMB_FROM[section] || []).find((m) => images[m]) || Object.keys(images)[0];
    const thumbSrc = path.join(dir, sources.find((f) => path.basename(f, path.extname(f)).toLowerCase() === thumbMode));
    const thumbDst = path.join(OUT, section, id, "thumb.webp");
    if (newer(thumbSrc, thumbDst)) { encode(thumbSrc, thumbDst, THUMB_WIDTH, 75); encoded++; }
    keep.add(thumbDst);

    const [w, h] = [...sizes][0].split(",").map(Number);
    scenes.push({
      id,
      dataset: meta.dataset || "",
      name: meta.name || id,
      order: meta.order ?? Infinity,
      size: [w, h],
      labels: meta.labels || {},
      thumb: `${section}/${id}/thumb.webp?v=${Math.round(fs.statSync(thumbDst).mtimeMs)}`,
      images,
    });
  }
  scenes.sort((a, b) => (a.order - b.order) || a.id.localeCompare(b.id));
  scenes.forEach((s) => delete s.order);
  manifest[section] = scenes;
}

// Delete outputs whose source render is gone.
let removed = 0;
(function prune(dir) {
  if (!fs.existsSync(dir)) return;
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (isDir(p)) { prune(p); if (!fs.readdirSync(p).length) fs.rmdirSync(p); }
    else if (p.endsWith(".webp") && !keep.has(p)) { fs.unlinkSync(p); removed++; }
  }
})(OUT);

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(
  path.join(OUT, "manifest.js"),
  "// Generated by tools/build_viewer.mjs - do not edit by hand.\n" +
  `window.REALRECON_VIEWER = ${JSON.stringify(manifest, null, 2)};\n`
);

for (const [section, scenes] of Object.entries(manifest)) {
  console.log(`${section}: ${scenes.map((s) => `${s.id} (${Object.keys(s.images).length})`).join(", ")}`);
}
console.log(`encoded ${encoded}, removed ${removed}, output in ${path.relative(ROOT, OUT)}`);
warnings.forEach((w) => console.warn(`WARNING ${w}`));
