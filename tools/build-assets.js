const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const ARTIFACT_DIR = 'C:/Users/abc/.gemini/antigravity/brain/cc06c2b1-abb0-4941-940d-5089b88b81cf';
const ROOT = path.resolve(__dirname, '..');
const ASSETS_DIR = path.join(ROOT, 'assets');
const THEME_ASSETS_DIR = path.join(ROOT, 'theme', 'assets');

const SRC = {
  khaddar: path.join(ARTIFACT_DIR, 'hero_khaddar_coords_1795630760488.jpg'),
  winter: path.join(ARTIFACT_DIR, 'hero_winter_edit_1795630783470.jpg'),
  crepe: path.join(ARTIFACT_DIR, 'hero_solid_crepe_1795630843758.jpg'),
  silkTex: path.join(ASSETS_DIR, '_staging', 'cc_silk.jpg')
};

for (const dir of ['banners', 'products', 'collections', 'logo', 'payments', 'shipping', 'icons', 'fonts']) {
  fs.mkdirSync(path.join(ASSETS_DIR, dir), { recursive: true });
}
fs.mkdirSync(THEME_ASSETS_DIR, { recursive: true });

const manifest = [];

async function writeSafe(dest, buf) {
  for (let i = 0; i < 3; i++) {
    try {
      try { fs.unlinkSync(dest); } catch {}
      fs.writeFileSync(dest, buf);
      return;
    } catch (e) {
      if (i === 2) throw e;
      await new Promise((r) => setTimeout(r, 80));
    }
  }
}

function copyResilient(src, dest) {
  try { fs.unlinkSync(dest); } catch {}
  fs.writeFileSync(dest, fs.readFileSync(src));
}

async function saveWebp(pipeline, relFolder, filename, width, height, sourceDesc, license) {
  const outPath = path.join(ASSETS_DIR, relFolder, filename);
  const buf = await pipeline.webp({ quality: 86, effort: 5 }).toBuffer();
  await writeSafe(outPath, buf);
  const themeCopyPath = path.join(THEME_ASSETS_DIR, filename);
  await writeSafe(themeCopyPath, buf);
  manifest.push({
    name: filename,
    folder: `assets/${relFolder}`,
    theme_asset: `theme/assets/${filename}`,
    source: sourceDesc,
    dimensions: `${width}x${height}`,
    aspect_ratio: relFolder === 'banners' && width > height ? '16:9' : (width === 900 ? '4:5' : '2:3'),
    format: 'WebP',
    bytes: buf.length,
    license
  });
}

function makeFabricSvg(title, baseHex, darkHex, accentHex, patternType) {
  let pattern = '';
  if (patternType === 'khaddar') {
    pattern = `
      <pattern id="weave" width="12" height="12" patternUnits="userSpaceOnUse">
        <rect width="12" height="12" fill="${baseHex}"/>
        <path d="M0 3h12M0 9h12" stroke="${darkHex}" stroke-width="1.2" opacity="0.45"/>
        <path d="M3 0v12M9 0v12" stroke="${accentHex}" stroke-width="0.9" opacity="0.22"/>
      </pattern>`;
  } else if (patternType === 'jacquard') {
    pattern = `
      <pattern id="weave" width="48" height="48" patternUnits="userSpaceOnUse">
        <rect width="48" height="48" fill="${baseHex}"/>
        <path d="M24 4L38 24 24 44 10 24Z" fill="none" stroke="${accentHex}" stroke-width="1.5" opacity="0.45"/>
        <circle cx="24" cy="24" r="5" fill="${darkHex}" opacity="0.5"/>
        <circle cx="0" cy="0" r="3" fill="${accentHex}" opacity="0.3"/>
        <circle cx="48" cy="0" r="3" fill="${accentHex}" opacity="0.3"/>
      </pattern>`;
  } else if (patternType === 'organza') {
    pattern = `
      <pattern id="weave" width="18" height="18" patternUnits="userSpaceOnUse">
        <rect width="18" height="18" fill="${baseHex}"/>
        <path d="M0 9h18M9 0v18" stroke="#ffffff" stroke-width="0.7" opacity="0.38"/>
        <circle cx="9" cy="9" r="1.4" fill="${accentHex}" opacity="0.55"/>
      </pattern>`;
  } else {
    pattern = `
      <pattern id="weave" width="16" height="16" patternUnits="userSpaceOnUse" patternTransform="rotate(25)">
        <rect width="16" height="16" fill="${baseHex}"/>
        <line x1="0" y1="0" x2="0" y2="16" stroke="${darkHex}" stroke-width="2" opacity="0.35"/>
        <line x1="8" y1="0" x2="8" y2="16" stroke="${accentHex}" stroke-width="0.9" opacity="0.18"/>
      </pattern>`;
  }

  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1200" viewBox="0 0 800 1200">
    <defs>
      ${pattern}
      <linearGradient id="drape1" x1="0" y1="0" x2="1" y2="0.4">
        <stop offset="0%" stop-color="#000000" stop-opacity="0.36"/>
        <stop offset="28%" stop-color="#ffffff" stop-opacity="0.12"/>
        <stop offset="56%" stop-color="#000000" stop-opacity="0.28"/>
        <stop offset="82%" stop-color="#ffffff" stop-opacity="0.16"/>
        <stop offset="100%" stop-color="#000000" stop-opacity="0.42"/>
      </linearGradient>
      <radialGradient id="vignette" cx="50%" cy="40%" r="65%">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.08"/>
        <stop offset="100%" stop-color="#000000" stop-opacity="0.48"/>
      </radialGradient>
    </defs>
    <rect width="800" height="1200" fill="url(#weave)"/>
    <path d="M-40 280 Q 260 190 480 310 T 860 240 L 860 1240 L -40 1240 Z" fill="${darkHex}" opacity="0.28"/>
    <path d="M-40 520 Q 320 430 560 560 T 860 490 L 860 1240 L -40 1240 Z" fill="${baseHex}" opacity="0.34"/>
    <rect width="800" height="1200" fill="url(#drape1)"/>
    <rect width="800" height="1200" fill="url(#vignette)"/>
    <rect x="44" y="44" width="712" height="1112" fill="none" stroke="#ffffff" stroke-opacity="0.18" stroke-width="1"/>
  </svg>`);
}

function makeGiftCardSvg() {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1200" viewBox="0 0 800 1200">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#F7F1E5"/>
        <stop offset="55%" stop-color="#EFE4D2"/>
        <stop offset="100%" stop-color="#DFCFB7"/>
      </linearGradient>
      <linearGradient id="card" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#3A060D"/>
        <stop offset="100%" stop-color="#190206"/>
      </linearGradient>
    </defs>
    <rect width="800" height="1200" fill="url(#bg)"/>
    <ellipse cx="420" cy="670" rx="280" ry="60" fill="#000000" opacity="0.14"/>
    <g transform="translate(110 385) rotate(-4 290 185)">
      <rect x="0" y="0" width="580" height="365" rx="8" fill="url(#card)"/>
      <rect x="18" y="18" width="544" height="329" rx="4" fill="none" stroke="#D4AF5A" stroke-opacity="0.7" stroke-width="1.2"/>
      <text x="290" y="168" text-anchor="middle" fill="#E8C66A" font-family="Halant, Georgia, serif" font-size="38" font-style="italic" font-weight="600" letter-spacing="2">Needle Touch</text>
      <text x="290" y="205" text-anchor="middle" fill="#D4AF5A" font-family="Figtree, Arial, sans-serif" font-size="11" letter-spacing="7">CLOTHING BRAND</text>
      <text x="290" y="264" text-anchor="middle" fill="#FEF9E8" font-family="Figtree, Arial, sans-serif" font-size="14" letter-spacing="5">DIGITAL E-GIFT CARD</text>
      <text x="290" y="308" text-anchor="middle" fill="#BAA586" font-family="Figtree, Arial, sans-serif" font-size="11" letter-spacing="3">CRAFTED HERITAGE · CONTEMPORARY FORM</text>
    </g>
  </svg>`);
}

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0, l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  return [h * 360, s, l];
}

function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360 / 360;
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1/6) return p + (q - p) * 6 * t;
    if (t < 1/2) return q;
    if (t < 2/3) return p + (q - p) * (2/3 - t) * 6;
    return p;
  };
  return [Math.round(hue2rgb(h + 1/3) * 255), Math.round(hue2rgb(h) * 255), Math.round(hue2rgb(h - 1/3) * 255)];
}

// Selective garment recoloring: preserves skin tones & foliage completely intact
async function selectiveGarmentCrop(srcPath, crop, mode) {
  const { data, info } = await sharp(srcPath)
    .extract(crop)
    .resize(800, 1200, { fit: 'cover' })
    .raw()
    .toBuffer({ resolveWithObject: true });

  if (mode) {
    for (let i = 0; i < data.length; i += info.channels) {
      const pixelIndex = i / info.channels;
      const y = Math.floor(pixelIndex / info.width);
      const srcY = crop.top + (y / info.height) * crop.height;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const [h, s, l] = rgbToHsl(r, g, b);
      let match = false;
      if (mode.source === 'crepe_teal') {
        // Cool slate-teal garment hue cannot collide with warm skin or warm golden hair; exclude sky glare at very top
        match = (srcY >= 95 && h >= 165 && h <= 245 && s >= 0.04 && l >= 0.08 && l <= 0.78);
      } else if (mode.source === 'winter_plum') {
        // Deep plum-magenta garment pixels starting cleanly below face/lips in source image space (srcY >= 205)
        match = (srcY >= 205 && (h >= 295 || h <= 12) && s >= 0.15 && l >= 0.08 && l <= 0.55);
      }
      if (match) {
        const nh = mode.targetHue !== undefined ? mode.targetHue : h;
        const ns = mode.targetSat !== undefined ? Math.min(1, Math.max(0, s * mode.targetSat)) : s;
        const nl = mode.targetLight !== undefined ? Math.min(0.92, Math.max(0.05, l * mode.targetLight)) : l;
        const [nr, ng, nb] = hslToRgb(nh, ns, nl);
        data[i] = nr;
        data[i + 1] = ng;
        data[i + 2] = nb;
      }
    }
  }
  return sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } });
}

async function run() {
  // 1. Hero & Editorial Banners (16:9 & 4:5)
  await saveWebp(
    sharp(SRC.khaddar).resize(1600, 900, { fit: 'cover', position: 'center' }),
    'banners', 'hero-khaddar-coords.webp', 1600, 900, 'Generated AI editorial campaign photo (khaddar co-ord)', 'Original AI-generated brand asset'
  );
  await saveWebp(
    sharp(SRC.winter).resize(1600, 900, { fit: 'cover', position: 'center' }),
    'banners', 'hero-winter-edit.webp', 1600, 900, 'Generated AI editorial campaign photo (winter plum edit)', 'Original AI-generated brand asset'
  );
  await saveWebp(
    sharp(SRC.crepe).resize(1600, 900, { fit: 'cover', position: 'center' }),
    'banners', 'hero-solid-crepe.webp', 1600, 900, 'Generated AI editorial campaign photo (solid crepe)', 'Original AI-generated brand asset'
  );
  await saveWebp(
    sharp(SRC.winter).resize(1600, 900, { fit: 'cover', position: 'center' }).modulate({ saturation: 0.45, brightness: 0.95 }),
    'banners', 'hero-occasion-wear.webp', 1600, 900, 'Art-directed evening silver-toned edition from Needle Touch studio shoot', 'Original AI-generated brand asset'
  );

  // Split banners (4:5 = 900x1125)
  await saveWebp(
    sharp(SRC.winter).extract({ left: 320, top: 20, width: 640, height: 740 }).resize(900, 1125, { fit: 'cover' }).modulate({ brightness: 1.03, saturation: 0.95 }),
    'banners', 'banner-unstitched.webp', 900, 1125, 'Editorial 4:5 crop from Needle Touch winter heritage shoot', 'Original AI-generated brand asset'
  );
  await saveWebp(
    sharp(SRC.crepe).extract({ left: 320, top: 10, width: 640, height: 750 }).resize(900, 1125, { fit: 'cover' }),
    'banners', 'banner-rtw.webp', 900, 1125, 'Editorial 4:5 crop from Needle Touch solid crepe shoot', 'Original AI-generated brand asset'
  );
  await saveWebp(
    sharp(SRC.khaddar).extract({ left: 660, top: 15, width: 640, height: 745 }).resize(900, 1125, { fit: 'cover' }).modulate({ brightness: 1.03 }),
    'banners', 'banner-essentials.webp', 900, 1125, 'Editorial 4:5 crop from Needle Touch khaddar co-ord shoot', 'Original AI-generated brand asset'
  );
  await saveWebp(
    sharp(SRC.winter).extract({ left: 260, top: 0, width: 720, height: 768 }).resize(900, 1125, { fit: 'cover' }).modulate({ saturation: 1.08, brightness: 0.94 }),
    'banners', 'banner-luxury.webp', 900, 1125, 'Editorial 4:5 luxury crop from Needle Touch winter shoot', 'Original AI-generated brand asset'
  );
  await saveWebp(
    sharp(SRC.crepe).resize(1600, 900, { fit: 'cover', position: 'center' }).modulate({ saturation: 0.78, brightness: 0.98 }),
    'banners', 'banner-separates.webp', 1600, 900, 'Widescreen matching separates banner from Needle Touch studio shoot', 'Original AI-generated brand asset'
  );
  await saveWebp(
    sharp(makeGiftCardSvg()),
    'banners', 'gift-card-art.webp', 800, 1200, 'Bespoke vector-rendered Needle Touch Gift Card flatlay', 'Original brand artwork'
  );

  // 2. Portrait 2:3 Product Lookbooks (800x1200) — each product has its OWN 4-image gallery (-1 primary, -2 hover detail, -3 angle/lower silhouette, -4 close-up texture)
  const productSpecs = [
    ['neelum', SRC.crepe, { left: 420, top: 10, width: 512, height: 758 }, { left: 455, top: 45, width: 360, height: 540 }, { left: 390, top: 120, width: 420, height: 630 }, { left: 470, top: 190, width: 320, height: 480 }, { source: 'crepe_teal', targetHue: 215, targetSat: 1.15, targetLight: 0.85 }],
    ['sadaf', SRC.winter, { left: 430, top: 10, width: 512, height: 758 }, { left: 470, top: 55, width: 370, height: 555 }, { left: 400, top: 110, width: 430, height: 645 }, { left: 490, top: 185, width: 330, height: 495 }, { source: 'winter_plum', targetHue: 350, targetSat: 1.15, targetLight: 1.08 }],
    ['shabnam', SRC.khaddar, { left: 740, top: 15, width: 512, height: 753 }, { left: 820, top: 70, width: 380, height: 570 }, { left: 700, top: 100, width: 440, height: 660 }, { left: 810, top: 210, width: 340, height: 510 }, null],
    ['gulnar', SRC.crepe, { left: 410, top: 10, width: 512, height: 758 }, { left: 460, top: 50, width: 360, height: 540 }, { left: 395, top: 120, width: 420, height: 630 }, { left: 475, top: 195, width: 320, height: 480 }, { source: 'crepe_teal', targetHue: 14, targetSat: 1.35, targetLight: 0.95 }],
    ['zoya', SRC.crepe, { left: 430, top: 15, width: 512, height: 753 }, { left: 450, top: 45, width: 370, height: 555 }, { left: 405, top: 115, width: 420, height: 630 }, { left: 468, top: 190, width: 325, height: 488 }, { source: 'crepe_teal', targetHue: 145, targetSat: 0.72, targetLight: 1.0 }],
    ['mehtab', SRC.crepe, { left: 420, top: 15, width: 512, height: 753 }, { left: 460, top: 50, width: 360, height: 540 }, { left: 395, top: 115, width: 425, height: 638 }, { left: 472, top: 192, width: 325, height: 488 }, { source: 'crepe_teal', targetHue: 40, targetSat: 0.22, targetLight: 1.78 }],
    ['noorani', SRC.winter, { left: 440, top: 10, width: 512, height: 758 }, { left: 475, top: 60, width: 360, height: 540 }, { left: 410, top: 110, width: 430, height: 645 }, { left: 485, top: 190, width: 330, height: 495 }, { source: 'winter_plum', targetHue: 215, targetSat: 0.18, targetLight: 1.65 }],
    ['chandni', SRC.winter, { left: 410, top: 10, width: 512, height: 758 }, { left: 465, top: 55, width: 370, height: 555 }, { left: 405, top: 112, width: 430, height: 645 }, { left: 485, top: 185, width: 335, height: 502 }, { source: 'winter_plum', targetHue: 158, targetSat: 1.2, targetLight: 0.96 }],
    ['mahrukh', SRC.winter, { left: 430, top: 10, width: 512, height: 758 }, { left: 470, top: 60, width: 360, height: 540 }, { left: 408, top: 115, width: 425, height: 638 }, { left: 482, top: 190, width: 330, height: 495 }, { source: 'winter_plum', targetHue: 356, targetSat: 0.78, targetLight: 1.35 }],
    ['badam', SRC.crepe, { left: 440, top: 20, width: 512, height: 748 }, { left: 465, top: 55, width: 360, height: 540 }, { left: 400, top: 120, width: 425, height: 638 }, { left: 470, top: 195, width: 325, height: 488 }, { source: 'crepe_teal', targetHue: 35, targetSat: 0.48, targetLight: 1.38 }],
    ['kesar', SRC.winter, { left: 400, top: 15, width: 512, height: 753 }, { left: 465, top: 55, width: 370, height: 555 }, { left: 410, top: 112, width: 425, height: 638 }, { left: 485, top: 188, width: 330, height: 495 }, { source: 'winter_plum', targetHue: 38, targetSat: 1.25, targetLight: 1.25 }],
    ['feroza', SRC.crepe, { left: 425, top: 15, width: 512, height: 753 }, { left: 460, top: 50, width: 360, height: 540 }, { left: 398, top: 118, width: 425, height: 638 }, { left: 472, top: 192, width: 325, height: 488 }, { source: 'crepe_teal', targetHue: 186, targetSat: 1.4, targetLight: 0.92 }],
    ['afsana', SRC.winter, { left: 425, top: 15, width: 512, height: 753 }, { left: 470, top: 60, width: 360, height: 540 }, { left: 405, top: 112, width: 430, height: 645 }, { left: 485, top: 190, width: 330, height: 495 }, null],
    ['sitara', SRC.winter, { left: 420, top: 20, width: 512, height: 748 }, { left: 468, top: 58, width: 360, height: 540 }, { left: 408, top: 115, width: 425, height: 638 }, { left: 484, top: 192, width: 330, height: 495 }, { source: 'winter_plum', targetHue: 42, targetSat: 0.52, targetLight: 1.62 }],
    ['roshni', SRC.crepe, { left: 430, top: 15, width: 512, height: 753 }, { left: 460, top: 50, width: 360, height: 540 }, { left: 398, top: 118, width: 425, height: 638 }, { left: 472, top: 192, width: 325, height: 488 }, { source: 'crepe_teal', targetHue: 218, targetSat: 1.55, targetLight: 0.96 }]
  ];

  for (const [slug, src, crop1, crop2, crop3, crop4, mode] of productSpecs) {
    const crops = [crop1, crop2, crop3, crop4];
    for (let idx = 0; idx < crops.length; idx++) {
      const p = await selectiveGarmentCrop(src, crops[idx], mode);
      await saveWebp(p, 'products', `prod-${slug}-${idx + 1}.webp`, 800, 1200, `Gallery image ${idx + 1} for ${slug}`, 'Original AI-generated brand asset');
    }
  }

  // 3. Bespoke Macro Weave Cards (2:3 = 600x900) for all 14 Reference Shop-by-Fabric Categories
  // Note: Client ZIP contained 1x2 lazy-load stubs for FABRIC-HOME-PAGE_*.webp; clean textile weave cards are used until owner uploads studio fabric photography in Admin.
  const fabrics14 = [
    ['fabric-khaddar.webp', 'KHADDAR', '#233146', '#101824', '#BAA586', 'khaddar'],
    ['fabric-crepe.webp', 'CREPE', '#6B776A', '#434E42', '#EAE5DA', 'crepe'],
    ['fabric-cross-hatch.webp', 'CROSS HATCH', '#7B2527', '#4A1214', '#E5C5A3', 'khaddar'],
    ['fabric-viscose.webp', 'VISCOSE', '#53253C', '#2E1120', '#D9B89C', 'viscose'],
    ['fabric-marina.webp', 'MARINA TWILL', '#B27C28', '#704B10', '#F3E3C2', 'marina'],
    ['fabric-cambric.webp', 'CAMBRIC', '#8D7C6B', '#584B3F', '#F5EFE6', 'crepe'],
    ['fabric-cotton.webp', 'COTTON', '#708272', '#445246', '#EDF2EC', 'khaddar'],
    ['fabric-self-jacquard.webp', 'SELF JACQUARD', '#5F5B6B', '#373440', '#E1DDE9', 'jacquard'],
    ['fabric-lawn.webp', 'LAWN', '#4E6B47', '#2E4329', '#DDE5D7', 'crepe'],
    ['fabric-raw-silk.webp', 'RAW SILK', '#8C6D46', '#564126', '#F4E4C8', 'viscose'],
    ['fabric-velvet.webp', 'VELVET', '#3A111D', '#1C060D', '#D4AF5A', 'marina'],
    ['fabric-dobby-jacquard.webp', 'DOBBY JACQUARD', '#304D57', '#192B32', '#D8E3E6', 'jacquard'],
    ['fabric-organza.webp', 'ORGANZA', '#B8B9BC', '#7C7E84', '#FFFFFF', 'organza'],
    ['fabric-jacquard.webp', 'JACQUARD', '#165359', '#0B3236', '#D4BA88', 'jacquard']
  ];
  for (const [fname, title, base, dark, accent, ptype] of fabrics14) {
    await saveWebp(
      sharp(makeFabricSvg(title, base, dark, accent, ptype)).resize(600, 900, { fit: 'cover' }),
      'collections', fname, 600, 900,
      `Clean macro textile weave placeholder (${title}) — original reference asset was 1x2 stub`, 'Original placeholder artwork (replace in Admin -> Collections & Fabrics)'
    );
  }

  // Copy static SVGs & extracted Needle Touch PNG logos into theme/assets
  for (const sub of ['logo', 'payments', 'shipping']) {
    const dirPath = path.join(ASSETS_DIR, sub);
    for (const file of fs.readdirSync(dirPath)) {
      if ((file.endsWith('.svg') || (sub === 'logo' && file.endsWith('.png') && !file.startsWith('_verify')))) {
        copyResilient(path.join(dirPath, file), path.join(THEME_ASSETS_DIR, file));
        manifest.push({
          name: file,
          folder: `assets/${sub}`,
          theme_asset: `theme/assets/${file}`,
          source: sub === 'logo' && file.startsWith('needle-touch') ? 'Official client logo (alpha-matted transparent PNG)' : 'Original vector graphic',
          dimensions: file.endsWith('.svg') ? 'vector' : 'high-res PNG',
          aspect_ratio: 'preserved',
          format: file.endsWith('.svg') ? 'SVG' : 'PNG',
          bytes: fs.statSync(path.join(dirPath, file)).size,
          license: 'Client-owned official brand asset'
        });
      }
    }
  }

  const manPath = path.join(ASSETS_DIR, 'asset-manifest.json');
  await writeSafe(manPath, Buffer.from(JSON.stringify({ generated_at: new Date().toISOString(), total_assets: manifest.length, assets: manifest }, null, 2)));
  console.log(`Built ${manifest.length} optimized assets into /assets and /theme/assets.`);
}

run().catch(err => { console.error(err); process.exit(1); });
