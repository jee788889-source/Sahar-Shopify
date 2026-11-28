const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');
const archiver = require('archiver');

const ROOT = path.resolve(__dirname, '..', '..');
const THEME_DIR = path.join(ROOT, 'theme');
const CATALOG_PATH = path.join(ROOT, 'store-data', 'catalog.json');
const ASSET_MANIFEST_PATH = path.join(ROOT, 'assets', 'asset-manifest.json');
const DEFAULT_EXPORT_DIR = path.join(ROOT, 'shopify-export');
const IS_SERVERLESS = Boolean(
  process.env.VERCEL ||
  process.env.NETLIFY ||
  process.env.AWS_LAMBDA_FUNCTION_NAME ||
  process.env.FUNCTIONS_WORKER_RUNTIME
);

let EXPORT_DIR = DEFAULT_EXPORT_DIR;

function canWriteDir(dirPath) {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
    const probe = path.join(dirPath, `.nt-probe-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function ensureDirs(customOutDir) {
  if (customOutDir) {
    EXPORT_DIR = customOutDir;
  } else if (IS_SERVERLESS || !canWriteDir(DEFAULT_EXPORT_DIR)) {
    EXPORT_DIR = path.join(os.tmpdir(), 'needle-touch-data', 'shopify-export');
  } else {
    EXPORT_DIR = DEFAULT_EXPORT_DIR;
  }
  for (const sub of ['theme', 'store-data', 'assets', 'documentation']) {
    fs.mkdirSync(path.join(EXPORT_DIR, sub), { recursive: true });
  }
}

function csvEscape(val) {
  const s = val === null || val === undefined ? '' : String(val);
  if (/[",\n\r]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

function validateThemeStructure() {
  const requiredDirs = ['assets', 'config', 'layout', 'locales', 'sections', 'snippets', 'templates'];
  const missingDirs = requiredDirs.filter((d) => !fs.existsSync(path.join(THEME_DIR, d)));

  const requiredFiles = [
    'layout/theme.liquid',
    'config/settings_schema.json',
    'config/settings_data.json',
    'locales/en.default.json',
    'templates/index.json',
    'templates/collection.json',
    'templates/product.json',
    'templates/cart.json',
    'templates/search.json',
    'templates/404.json',
    'screenshot.png'
  ];
  const missingTemplates = requiredFiles.filter((f) => !fs.existsSync(path.join(THEME_DIR, f)));
  const screenshotPath = path.join(THEME_DIR, 'screenshot.png');
  let validScreenshotPng = false;
  if (fs.existsSync(screenshotPath)) {
    const hdr = fs.readFileSync(screenshotPath).subarray(0, 8);
    validScreenshotPng = hdr.equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]));
  }

  const jsonErrors = [];
  const schemaErrors = [];
  const missingAssets = [];
  const metafieldDeps = new Set();

  const walk = (dir) => {
    let out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) out = out.concat(walk(full));
      else out.push(full);
    }
    return out;
  };

  const themeFiles = walk(THEME_DIR);
  const existingAssets = new Set(fs.readdirSync(path.join(THEME_DIR, 'assets')));
  const existingSections = new Set(
    fs.readdirSync(path.join(THEME_DIR, 'sections'))
      .filter((f) => f.endsWith('.liquid'))
      .map((f) => f.replace(/\.liquid$/, ''))
  );

  for (const file of themeFiles) {
    const rel = path.relative(THEME_DIR, file).replace(/\\/g, '/');
    const content = fs.readFileSync(file, 'utf8');

    if (rel.endsWith('.json')) {
      try {
        const parsed = JSON.parse(content);
        if (rel.startsWith('templates/') && parsed.sections) {
          for (const [key, sec] of Object.entries(parsed.sections)) {
            if (!existingSections.has(sec.type)) {
              jsonErrors.push(`${rel}: references missing section "${sec.type}" (${key})`);
            }
          }
        }
      } catch (e) {
        jsonErrors.push(`${rel}: invalid JSON (${e.message})`);
      }
    }

    if (rel.endsWith('.liquid')) {
      // Check asset_url references
      const assetMatches = content.matchAll(/'([^']+\.(?:css|js|svg|webp|png|jpg))'\s*\|\s*asset_url/g);
      for (const m of assetMatches) {
        if (!existingAssets.has(m[1])) {
          missingAssets.push(`${rel}: missing asset "${m[1]}"`);
        }
      }
      // Check schema blocks
      const schemaMatch = content.match(/\{%-?\s*schema\s*-?%\}([\s\S]*?)\{%-?\s*endschema\s*-?%\}/);
      if (rel.startsWith('sections/')) {
        if (!schemaMatch) {
          schemaErrors.push(`${rel}: missing {% schema %} block`);
        } else {
          try {
            JSON.parse(schemaMatch[1]);
          } catch (e) {
            schemaErrors.push(`${rel}: invalid schema JSON (${e.message})`);
          }
        }
      }
      // Collect metafield dependencies
      const mfMatches = content.matchAll(/metafields\.needle_touch\.([a-zA-Z0-9_]+)/g);
      for (const mf of mfMatches) metafieldDeps.add(`needle_touch.${mf[1]}`);
    }
  }

  // Run official Shopify CLI Theme Check locally (skip gracefully inside read-only serverless functions)
  let themeCheck = { ran: false, skipped: false, exitCode: 0, output: '' };
  if (IS_SERVERLESS) {
    themeCheck = {
      ran: false,
      skipped: true,
      exitCode: 0,
      output: 'Skipped @shopify/cli theme check in serverless runtime; structural theme validation completed.'
    };
  } else {
    try {
      const out = execSync('npx --yes @shopify/cli@latest theme check --path theme --output text', {
        cwd: ROOT,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe']
      });
      themeCheck = { ran: true, skipped: false, exitCode: 0, output: out.trim() };
    } catch (err) {
      themeCheck = {
        ran: true,
        skipped: false,
        exitCode: err.status || 1,
        output: ((err.stdout || '') + '\n' + (err.stderr || '')).trim()
      };
    }
  }

  return {
    missingDirs,
    missingTemplates,
    jsonErrors,
    schemaErrors,
    missingAssets,
    metafieldDeps: Array.from(metafieldDeps),
    validScreenshotPng,
    themeCheck,
    passed: missingDirs.length === 0 && missingTemplates.length === 0 && validScreenshotPng && jsonErrors.length === 0 && schemaErrors.length === 0 && missingAssets.length === 0
  };
}

function generateStoreData() {
  const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));

  // 1. Shopify Official products.csv
  const headers = [
    'Handle', 'Title', 'Body (HTML)', 'Vendor', 'Product Category', 'Type', 'Tags', 'Published',
    'Option1 Name', 'Option1 Value', 'Option2 Name', 'Option2 Value',
    'Variant SKU', 'Variant Grams', 'Variant Inventory Tracker', 'Variant Inventory Qty',
    'Variant Inventory Policy', 'Variant Fulfillment Service', 'Variant Price',
    'Variant Compare At Price', 'Variant Requires Shipping', 'Variant Taxable',
    'Image Src', 'Image Position', 'Image Alt Text', 'Gift Card',
    'SEO Title', 'SEO Description', 'Status'
  ];

  const rows = [headers.map(csvEscape).join(',')];
  const variantRows = [['Handle', 'SKU', 'Option1', 'Color', 'Fabric', 'Pieces', 'Price_PKR', 'Compare_At_PKR', 'Inventory_Qty'].map(csvEscape).join(',')];

  for (const p of catalog.products) {
    const isGift = Boolean(p.is_gift_card);
    const opt1Name = isGift ? 'Denomination' : (p.sizes.length === 1 && p.sizes[0].size === 'Unstitched' ? 'Title' : 'Size');
    const tags = [
      ...(p.collections || []),
      p.fabric,
      p.work_type,
      p.tier,
      p.badge === 'New' ? 'New' : ''
    ].filter(Boolean).join(', ');

    p.sizes.forEach((v, vIdx) => {
      const unitPrice = v.price || p.price;
      const compareAt = p.compare_at_price || '';
      const sku = isGift ? `${p.sku_prefix}-${vIdx + 1}` : (v.size === 'Unstitched' ? p.sku_prefix : `${p.sku_prefix}-${v.size}`);
      const imgFile = p.images[vIdx] || '';
      const imgUrl = imgFile ? `https://cdn.needletouch.pk/assets/${imgFile}` : '';

      const row = [
        p.handle,
        vIdx === 0 ? p.title : '',
        vIdx === 0 ? `<p>${p.description.replace(/\n/g, '<br>')}</p>` : '',
        vIdx === 0 ? p.vendor : '',
        vIdx === 0 ? 'Apparel & Accessories > Clothing > Traditional & Ceremonial Clothing' : '',
        vIdx === 0 ? p.product_type : '',
        vIdx === 0 ? tags : '',
        vIdx === 0 ? 'TRUE' : '',
        vIdx === 0 ? opt1Name : '',
        v.size,
        vIdx === 0 ? 'Color' : '',
        p.color,
        sku,
        isGift ? '0' : '650',
        'shopify',
        v.inventory,
        'deny',
        'manual',
        unitPrice,
        compareAt,
        isGift ? 'FALSE' : 'TRUE',
        'TRUE',
        imgUrl,
        imgFile ? vIdx + 1 : '',
        imgFile ? p.title : '',
        isGift ? 'TRUE' : 'FALSE',
        vIdx === 0 ? `${p.title} | Needle Touch` : '',
        vIdx === 0 ? p.description.slice(0, 155) : '',
        'active'
      ];
      rows.push(row.map(csvEscape).join(','));

      variantRows.push([
        p.handle, sku, v.size, p.color, p.fabric, p.pieces, unitPrice, compareAt, v.inventory
      ].map(csvEscape).join(','));
    });
  }

  fs.writeFileSync(path.join(EXPORT_DIR, 'store-data', 'products.csv'), rows.join('\n'), 'utf8');
  fs.writeFileSync(path.join(EXPORT_DIR, 'store-data', 'product-variant-data.csv'), variantRows.join('\n'), 'utf8');

  const dataManifest = {
    brand: catalog.brand,
    collections: catalog.collections,
    fabrics: catalog.fabrics,
    discounts: catalog.discounts,
    pages_to_create_in_admin: [
      { title: 'About Us', handle: 'about-us', template_suffix: 'about' },
      { title: 'Contact Us', handle: 'contact-us', template_suffix: 'contact' },
      { title: 'FAQs', handle: 'faqs', template_suffix: 'faqs' },
      { title: 'Shop by Fabric', handle: 'fabric', template_suffix: 'fabric' },
      { title: 'Track Order', handle: 'track-order', template_suffix: 'order-tracking' },
      { title: 'Wishlist', handle: 'wishlist', template_suffix: 'wishlist' },
      { title: 'Lookbook \'26', handle: 'lookbook', template_suffix: '' },
      { title: 'Seasonal Catalog Directory', handle: 'catalog', template_suffix: '' },
      { title: 'Size Guide', handle: 'size-guide', template_suffix: 'size-guide' },
      { title: 'E-Gift Card Balance & Terms', handle: 'gift-card-balance', template_suffix: '' },
      { title: 'Returns, Exchanges, Refunds & Cancellations', handle: 'exchange-return-policy', template_suffix: '' },
      { title: 'Payment Policy', handle: 'payment-policy', template_suffix: '' },
      { title: 'Shipping & Delivery Policy', handle: 'shipping-policy', template_suffix: '' },
      { title: 'Privacy Policy', handle: 'privacy-policy', template_suffix: 'privacy' },
      { title: 'Terms & Conditions', handle: 'terms-conditions', template_suffix: '' }
    ],
    provisional_demo_notice: 'All products, SKUs, inventory counts, and PKR prices are provisional demonstration records.'
  };
  fs.writeFileSync(path.join(EXPORT_DIR, 'store-data', 'data-manifest.json'), JSON.stringify(dataManifest, null, 2), 'utf8');

  const metafieldDefinitions = [
    { namespace: 'needle_touch', key: 'pieces', name: 'Piece Composition', type: 'single_line_text_field', owner_type: 'PRODUCT', example: 'Shirt/Culottes' },
    { namespace: 'needle_touch', key: 'piece_count', name: 'Piece Count', type: 'single_line_text_field', owner_type: 'PRODUCT', example: '2 Pc' },
    { namespace: 'needle_touch', key: 'fabric', name: 'Primary Fabric', type: 'single_line_text_field', owner_type: 'PRODUCT', example: 'Khaddar' },
    { namespace: 'needle_touch', key: 'work_type', name: 'Embellishment Type', type: 'single_line_text_field', owner_type: 'PRODUCT', example: 'Embroidered' },
    { namespace: 'needle_touch', key: 'color', name: 'Color Name', type: 'single_line_text_field', owner_type: 'PRODUCT', example: 'Navy Blue' },
    { namespace: 'needle_touch', key: 'color_hex', name: 'Color Swatch Hex', type: 'color', owner_type: 'PRODUCT', example: '#1B2E4B' },
    { namespace: 'needle_touch', key: 'fabric_breakdown', name: 'Fabric Breakdown JSON', type: 'json', owner_type: 'PRODUCT', example: '[{"part":"Shirt","material":"Handloom Khaddar"}]' },
    { namespace: 'needle_touch', key: 'size_chart_code', name: 'Size Chart Code', type: 'single_line_text_field', owner_type: 'PRODUCT', example: 'NT-RTW-COORDS' },
    { namespace: 'needle_touch', key: 'size_chart_data', name: 'Product Size Chart Metaobject / JSON', type: 'json', owner_type: 'PRODUCT', example: '{"title":"RTW Guide","unit":"Inches","size_labels":["XS","S","M"],"tables":[]}' },
    { namespace: 'needle_touch', key: 'sub_pills', name: 'Collection Sub-Filter Pills', type: 'json', owner_type: 'COLLECTION', example: '[{"label":"Luxury","url":"/collections/luxury"}]' }
  ];
  fs.writeFileSync(path.join(EXPORT_DIR, 'store-data', 'metafield-definitions.json'), JSON.stringify({ metafields: metafieldDefinitions }, null, 2), 'utf8');

  if (fs.existsSync(ASSET_MANIFEST_PATH)) {
    fs.copyFileSync(ASSET_MANIFEST_PATH, path.join(EXPORT_DIR, 'assets', 'asset-manifest.json'));
  }

  return { productCount: catalog.products.length, collectionCount: catalog.collections.length };
}

function packageThemeZip() {
  const outZip = path.join(EXPORT_DIR, 'theme', 'shopify-theme.zip');
  if (fs.existsSync(outZip)) fs.unlinkSync(outZip);

  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(outZip);
    const archive = archiver('zip', { zlib: { level: 9 } });
    output.on('close', () => resolve({ path: outZip, bytes: archive.pointer() }));
    archive.on('error', reject);
    archive.pipe(output);

    for (const dir of ['assets', 'config', 'layout', 'locales', 'sections', 'snippets', 'templates']) {
      archive.append(Buffer.alloc(0), {
        name: `${dir}/`,
        mode: 0o755,
        stats: { isDirectory: () => true, isFile: () => false, mode: 0o40755 }
      });
      archive.directory(path.join(THEME_DIR, dir), dir);
    }
    archive.finalize();
  });
}

function writeDocs(validation, storeStats, zipInfo) {
  const installDoc = `# Needle Touch Shopify Theme Installation Guide

## Prerequisites
- An active Shopify store (or Shopify Partner Development Store) configured in **PKR** currency.

## Upload Theme ZIP (Recommended)
1. Log in to **Shopify Admin** -> **Online Store** -> **Themes**.
2. Click **Add theme** -> **Upload zip file**.
3. Select \`shopify-export/theme/shopify-theme.zip\`.
4. Once uploaded as an **unpublished draft**, click **Customize** to review sections, upload high-res brand banners if desired, or **Preview** before publishing.

## CLI Upload (Alternative)
\`\`\`bash
cd theme
shopify theme push --unpublished
\`\`\`
`;

  const importDoc = `# Store Data & Catalog Import Guide

## 1. Import Demo Products
1. In **Shopify Admin**, go to **Products** -> **Import**.
2. Upload \`shopify-export/store-data/products.csv\`.
3. Note: Demo image URLs in CSV point to provisional placeholders; upload local product images from \`/assets/products/\` directly in Shopify Product Media or via Shopify Admin Files.

## 2. Create Automated Collections
Create collections matching the handles listed in \`data-manifest.json\` (\`new-arrivals\`, \`winter\`, \`wedding-edit\`, \`ready-to-wear\`, \`unstitched\`, \`essentials\`, \`luxury\`, \`matching-separates\`, \`occasion-wear\`, \`sale\`, and fabric collections \`khaddar\`, \`crepe\`, \`viscose\`, \`marina-twill\`, \`cambric\`, \`lawn\`, \`organza\`, \`raw-silk\`, \`velvet\`, \`jacquard\`).

## 3. Configure Custom Metafields (Settings -> Custom Data -> Products)
- \`needle_touch.pieces\` (Single line text, e.g. \`Shirt/Culottes\`)
- \`needle_touch.piece_count\` (Single line text, e.g. \`2 Pc\`)
- \`needle_touch.fabric\` (Single line text, e.g. \`Khaddar\`)
- \`needle_touch.work_type\` (Single line text, e.g. \`Embroidered\`)
- \`needle_touch.color\` (Single line text, e.g. \`Navy Blue\`)
- \`needle_touch.color_hex\` (Color)
- \`needle_touch.size_chart_code\` (Single line text)

## 4. Create Storefront Pages
In **Online Store -> Pages**, create each page from \`data-manifest.json\` and assign its corresponding template suffix (\`about\`, \`contact\`, \`faqs\`, \`fabric\`, \`order-tracking\`, \`wishlist\`).

## 5. Configure Pakistan Shipping & Payments
- **Shipping**: Add Standard Delivery \`Rs. 150\` and Free Shipping on Prepaid Orders \`Rs. 0\`.
- **Payments**: Enable **Cash on Delivery (COD)** with order threshold notice under \`Rs. 30,000\` and configure your authorized online payment gateway / Shopify Test Mode.
`;

  const reportDoc = `# Shopify Export & Validation Report

- **Export Timestamp**: ${new Date().toISOString()}
- **Theme Name**: Needle Touch Atelier OS 2.0
- **Validation Status**: ${validation.passed ? 'PASS' : 'FAIL'}
- **Missing Directories**: ${validation.missingDirs.length}
- **Missing Templates**: ${validation.missingTemplates.length}
- **Missing Assets**: ${validation.missingAssets.length}
- **JSON Errors**: ${validation.jsonErrors.length}
- **Section Schema Errors**: ${validation.schemaErrors.length}
- **Local Visual Preview (\`theme/screenshot.png\`)**: ${validation.validScreenshotPng ? 'Valid PNG on disk (ZIP omits root PNG to match shopify theme package OS 2.0 spec)' : 'Missing or invalid'}
- **Catalog Products Exported**: ${storeStats.productCount}
- **Collections Documented**: ${storeStats.collectionCount}
- **Theme ZIP**: \`shopify-export/theme/shopify-theme.zip\` (${(zipInfo.bytes / 1024).toFixed(1)} KB)
- **Metafield Dependencies**: ${validation.metafieldDeps.join(', ') || 'None'}

## Shopify CLI Theme Check Output
\`\`\`
${validation.themeCheck.output || 'Completed'}
\`\`\`
`;

  const merchantGuide = `# Needle Touch Merchant Management Guide (Shopify Admin & Theme Editor)

## Where Settings Live
- **Shopify Store Settings** (\`Settings -> Store details / Shipping and delivery / Payments / Policies\`): Store name, PKR currency, legal policies, and **actual live Shopify Checkout shipping rates & free-shipping thresholds** (theme settings alone do not alter native Shopify Checkout shipping charges).
- **Shopify Navigation** (\`Content -> Menus\`): Edit \`main-menu\`, \`footer-about\`, and \`footer-info\` to add/remove/reorder links without touching code.
- **Shopify Products, Collections & Size Charts** (\`Products\`, \`Settings -> Custom data\`): Add garments, upload 5+ images, edit PKR prices/variants/SKUs/SEO, and assign \`needle_touch.size_chart_code\` or \`needle_touch.size_chart_data\` metafields/metaobjects for per-category size charts.
- **Shopify Theme Editor** (\`Online Store -> Themes -> Customize\`): Edit Announcement Bar, Hero Slideshow, Split/Full Banners, Shop by Fabric, Product Delivery/COD/Exchange Notices, Size Guide page, FAQs (categorized blocks), Contact info, and Owner Social links. Note: \`Developed by Ali Hamza · @itx._.mian.ali\` footer attribution is permanently locked.
`;

  fs.writeFileSync(path.join(EXPORT_DIR, 'documentation', 'INSTALLATION.md'), installDoc, 'utf8');
  fs.writeFileSync(path.join(EXPORT_DIR, 'documentation', 'IMPORT-GUIDE.md'), importDoc, 'utf8');
  fs.writeFileSync(path.join(EXPORT_DIR, 'documentation', 'MERCHANT-GUIDE.md'), merchantGuide, 'utf8');
  fs.writeFileSync(path.join(EXPORT_DIR, 'documentation', 'EXPORT-REPORT.md'), reportDoc, 'utf8');
}

async function runExport(opts = {}) {
  ensureDirs(opts.outDir);
  const validation = validateThemeStructure();
  if (!validation.passed) {
    return { ok: false, validation };
  }
  const storeStats = generateStoreData();
  const zipInfo = await packageThemeZip();
  writeDocs(validation, storeStats, zipInfo);
  return { ok: true, validation, storeStats, zipInfo };
}

if (require.main === module) {
  runExport().then((res) => {
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { runExport };
