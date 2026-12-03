"""Prepare one scan-completion example for the viewer: flatten transparent renders onto white and, optionally,
crop all images of the example to their shared content box (so they stay pixel-aligned).

Writes renders/completion/<id>/{scan_mesh,teacher[,photo]}.png + scene.json; then run tools/build_viewer.mjs.

Usage (any Python with Pillow, e.g. miniconda):
  python tools/prep_completion.py <id> --scan <gt.png> --teacher <teacher.png> [--photo <dslr.png>]
         [--crop] [--pad 0.04] [--aspect 5:4] [--dataset ScanNet++] [--name <label>] [--order N]

  --crop    for overview renders with lots of empty space (e.g. the teaser chunks); leave it off for renders from a
            photo's camera, so they keep the photo's framing.
  --aspect  with --crop: widen the crop box (white margin) to this width:height, so examples shown next to each
            other get the same shape.
"""
import argparse
import json
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent


def flatten(path):
    img = Image.open(path)
    if img.mode in ("RGBA", "LA", "P"):
        img = img.convert("RGBA")
        bg = Image.new("RGBA", img.size, (255, 255, 255, 255))
        bg.alpha_composite(img)
        return bg.convert("RGB"), img.getchannel("A")
    return img.convert("RGB"), None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("id")
    ap.add_argument("--scan", required=True)
    ap.add_argument("--teacher", required=True)
    ap.add_argument("--photo")
    ap.add_argument("--crop", action="store_true")
    ap.add_argument("--pad", type=float, default=0.04, help="crop padding, fraction of the larger box side")
    ap.add_argument("--aspect", help="with --crop: target width:height, e.g. 5:4")
    ap.add_argument("--dataset", default="")
    ap.add_argument("--name")
    ap.add_argument("--order", type=int)
    ap.add_argument("--out", default=str(ROOT / "renders" / "completion"))
    a = ap.parse_args()

    sources = {"scan_mesh": a.scan, "teacher": a.teacher}
    if a.photo:
        sources["photo"] = a.photo
    images, alphas = {}, {}
    for key, path in sources.items():
        images[key], alphas[key] = flatten(path)
    sizes = {im.size for im in images.values()}
    if len(sizes) > 1:
        raise SystemExit(f"images differ in size: {sizes}")

    if a.crop:
        boxes = [al.getbbox() for al in alphas.values() if al is not None and al.getbbox()]
        if not boxes:
            raise SystemExit("--crop needs transparent renders")
        x0, y0 = min(b[0] for b in boxes), min(b[1] for b in boxes)
        x1, y1 = max(b[2] for b in boxes), max(b[3] for b in boxes)
        p = round(a.pad * max(x1 - x0, y1 - y0))
        x0, y0, x1, y1 = x0 - p, y0 - p, x1 + p, y1 + p
        if a.aspect:
            aw, ah = (float(v) for v in a.aspect.split(":"))
            bw, bh = x1 - x0, y1 - y0
            if bw / bh < aw / ah:   # too narrow: widen
                extra = round(bh * aw / ah) - bw
                x0, x1 = x0 - extra // 2, x1 + extra - extra // 2
            else:                   # too wide: heighten
                extra = round(bw * ah / aw) - bh
                y0, y1 = y0 - extra // 2, y1 + extra - extra // 2
        box = (x0, y0, x1, y1)
        # Image.crop pads with black outside the image; paste onto white instead.
        out_w, out_h = x1 - x0, y1 - y0
        cropped = {}
        for k, im in images.items():
            canvas = Image.new("RGB", (out_w, out_h), (255, 255, 255))
            canvas.paste(im, (-x0, -y0))
            cropped[k] = canvas
        images = cropped
        print(f"crop {box} -> {out_w}x{out_h}")

    out = Path(a.out) / a.id
    out.mkdir(parents=True, exist_ok=True)
    for key, im in images.items():
        im.save(out / f"{key}.png")
    meta = {"dataset": a.dataset, "name": a.name or a.id}
    if a.order is not None:
        meta["order"] = a.order
    (out / "scene.json").write_text(json.dumps(meta, indent=2) + "\n")
    print(f"wrote {out}: {', '.join(sorted(images))}")


if __name__ == "__main__":
    main()
