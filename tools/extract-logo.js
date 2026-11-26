const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const SRC = 'C:/Users/abc/.gemini/antigravity/brain/cc06c2b1-abb0-4941-940d-5089b88b81cf/.user_uploaded/media_1795637996524_9f56916e.jpg';
const ROOT = path.resolve(__dirname, '..');
const LOGO_DIR = path.join(ROOT, 'assets', 'logo');
const THEME_ASSETS_DIR = path.join(ROOT, 'theme', 'assets');

fs.mkdirSync(LOGO_DIR, { recursive: true });
fs.mkdirSync(THEME_ASSETS_DIR, { recursive: true });

async function run() {
  const { data, info } = await sharp(SRC).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const w = info.width, h = info.height;

  const goldBuf = Buffer.alloc(w * h * 4);
  const lightBuf = Buffer.alloc(w * h * 4);
  const darkBuf = Buffer.alloc(w * h * 4);

  for (let i = 0; i < data.length; i += 4) {
    const px = (i / 4) % w;
    const py = Math.floor((i / 4) / w);
    const r = data[i], g = data[i + 1], b = data[i + 2];

    // Exclude silk sheen noise in far outer corners above lettering
    const inCornerNoise = (py < 230 && (px < 290 || px > 820));

    const greenScore = g - 16;
    const goldBalance = g > 14 ? (g / Math.max(r, 1)) : 0;
    const rawAlpha = inCornerNoise ? 0 : Math.min(1, Math.max(0, (greenScore / 64) * Math.min(1, Math.max(0, (goldBalance - 0.22) / 0.36))));
    const alpha = Math.pow(rawAlpha, 0.85);
    const aByte = Math.round(alpha * 255);

    if (aByte <= 3) {
      goldBuf[i] = goldBuf[i + 1] = goldBuf[i + 2] = goldBuf[i + 3] = 0;
      lightBuf[i] = lightBuf[i + 1] = lightBuf[i + 2] = lightBuf[i + 3] = 0;
      darkBuf[i] = darkBuf[i + 1] = darkBuf[i + 2] = darkBuf[i + 3] = 0;
    } else {
      const invA = 1 / Math.max(alpha, 0.15);
      const cleanG = Math.min(255, Math.round(g * Math.min(1.35, invA * 0.85 + 0.15)));
      const cleanR = Math.min(255, Math.max(cleanG, Math.round(Math.min(r, cleanG * 1.38 + 20))));
      const cleanB = Math.min(255, Math.round(Math.max(b, cleanG * 0.42)));

      goldBuf[i] = cleanR;
      goldBuf[i + 1] = cleanG;
      goldBuf[i + 2] = cleanB;
      goldBuf[i + 3] = aByte;

      // Luminous champagne-ivory for transparent header over hero banners
      lightBuf[i] = Math.min(255, Math.round(cleanR * 0.35 + 168));
      lightBuf[i + 1] = Math.min(255, Math.round(cleanG * 0.35 + 158));
      lightBuf[i + 2] = Math.min(255, Math.round(cleanB * 0.35 + 132));
      lightBuf[i + 3] = aByte;

      // Rich antique espresso-bronze for crisp contrast on white header & footer
      darkBuf[i] = Math.round(cleanR * 0.22);
      darkBuf[i + 1] = Math.round(cleanG * 0.18);
      darkBuf[i + 2] = Math.round(cleanB * 0.14);
      darkBuf[i + 3] = aByte;
    }
  }

  // Trim bounding box cleanly around logo artwork with 16px margin
  const trimGold = await sharp(goldBuf, { raw: { width: w, height: h, channels: 4 } })
    .trim({ threshold: 8 })
    .extend({ top: 16, bottom: 16, left: 16, right: 16, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png({ compressionLevel: 9 })
    .toFile(path.join(LOGO_DIR, 'needle-touch-logo.png'));

  await sharp(lightBuf, { raw: { width: w, height: h, channels: 4 } })
    .trim({ threshold: 8 })
    .extend({ top: 16, bottom: 16, left: 16, right: 16, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png({ compressionLevel: 9 })
    .toFile(path.join(LOGO_DIR, 'needle-touch-logo-light.png'));

  const trimDark = await sharp(darkBuf, { raw: { width: w, height: h, channels: 4 } })
    .trim({ threshold: 8 })
    .extend({ top: 16, bottom: 16, left: 16, right: 16, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png({ compressionLevel: 9 })
    .toFile(path.join(LOGO_DIR, 'needle-touch-logo-dark.png'));

  // Extract pure NT needle+leaves emblem (masking out lower 'Needle Touch' script flourishes)
  const emblemBuf = Buffer.from(goldBuf);
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      if (py > 224 && (px < 460 || px > 540)) {
        const idx = (py * w + px) * 4;
        emblemBuf[idx + 3] = 0;
      }
      if (py > 256) {
        const idx = (py * w + px) * 4;
        emblemBuf[idx + 3] = 0;
      }
    }
  }
  const emblemExtracted = await sharp(emblemBuf, { raw: { width: w, height: h, channels: 4 } })
    .extract({ left: 300, top: 20, width: 460, height: 245 })
    .png()
    .toBuffer();
  const emblemCrop = await sharp(emblemExtracted)
    .trim({ threshold: 8 })
    .resize(96, 96, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .extend({ top: 16, bottom: 16, left: 16, right: 16, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toFile(path.join(LOGO_DIR, 'needle-touch-emblem.png'));

  // Favicon on deep burgundy crest badge
  await sharp({
    create: { width: 128, height: 128, channels: 4, background: { r: 34, g: 6, b: 10, alpha: 1 } }
  })
    .composite([{ input: path.join(LOGO_DIR, 'needle-touch-emblem.png'), gravity: 'center' }])
    .png()
    .toFile(path.join(LOGO_DIR, 'needle-touch-favicon.png'));

  await sharp(SRC).resize(1200, 630, { fit: 'cover' }).png().toFile(path.join(LOGO_DIR, 'needle-touch-social.png'));

  for (const fname of ['needle-touch-logo.png', 'needle-touch-logo-light.png', 'needle-touch-logo-dark.png', 'needle-touch-emblem.png', 'needle-touch-favicon.png', 'needle-touch-social.png']) {
    fs.copyFileSync(path.join(LOGO_DIR, fname), path.join(THEME_ASSETS_DIR, fname));
  }

  // Create visual inspection proof sheets on white (#FFFFFF), cream (#FEF9E8), and dark (#141414)
  await sharp({ create: { width: 1000, height: 520, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } } })
    .composite([{ input: path.join(LOGO_DIR, 'needle-touch-logo-dark.png'), gravity: 'center' }])
    .png()
    .toFile(path.join(LOGO_DIR, '_verify_on_white.png'));

  await sharp({ create: { width: 1000, height: 520, channels: 4, background: { r: 18, g: 18, b: 18, alpha: 1 } } })
    .composite([{ input: path.join(LOGO_DIR, 'needle-touch-logo.png'), gravity: 'center' }])
    .png()
    .toFile(path.join(LOGO_DIR, '_verify_on_dark.png'));

  console.log('Logo extracted:', { trimGold, trimDark, emblemCrop });
}

run().catch((e) => { console.error(e); process.exit(1); });
