// One-time: generate the PWA icon set from the official BLK logo.
// The logo is never redrawn or recoloured — only resized/padded on white.
import sharp from "sharp";
const SRC = "public/icons/blk-kuwait-pwa-icon-1024.png";
const OUT = "public";

// Standard icons: full square, white background preserved.
for (const size of [192, 512]) {
  await sharp(SRC).resize(size, size, { fit: "contain", background: "#ffffff" })
    .png().toFile(`${OUT}/icon-${size}.png`);
  console.log(`icon-${size}.png ✓`);
}

// Maskable: the logo scaled into the ~80% safe zone so circular/rounded
// masks crop only the white padding, never the logo.
const canvas = 512;
const inner = Math.round(canvas * 0.78);
const logo = await sharp(SRC).resize(inner, inner, { fit: "contain", background: "#ffffff" }).png().toBuffer();
await sharp({ create: { width: canvas, height: canvas, channels: 4, background: "#ffffff" } })
  .composite([{ input: logo, gravity: "center" }]).png().toFile(`${OUT}/icon-maskable-512.png`);
console.log("icon-maskable-512.png ✓");

// Apple touch icon (iOS applies its own rounding; supply full square).
await sharp(SRC).resize(180, 180, { fit: "contain", background: "#ffffff" })
  .png().toFile(`${OUT}/apple-touch-icon.png`);
console.log("apple-touch-icon.png ✓");
