const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..', '..');
const IS_SERVERLESS = Boolean(
  process.env.VERCEL ||
  process.env.NETLIFY ||
  process.env.AWS_LAMBDA_FUNCTION_NAME ||
  process.env.FUNCTIONS_WORKER_RUNTIME
);

function isWritableDir(dirPath) {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
    const probe = path.join(dirPath, `.nt-write-probe-${process.pid}-${Date.now()}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

const DEFAULT_DATA_DIR = path.join(ROOT, 'store-data');
const TMP_DATA_DIR = path.join(os.tmpdir(), 'needle-touch-data');
const CUSTOM_DB_PATH = process.env.DATABASE_PATH ? path.resolve(process.env.DATABASE_PATH) : null;

let RUNTIME_DATA_DIR = DEFAULT_DATA_DIR;
let DB_PATH = path.join(DEFAULT_DATA_DIR, 'needle-touch.db');

if (CUSTOM_DB_PATH && isWritableDir(path.dirname(CUSTOM_DB_PATH))) {
  RUNTIME_DATA_DIR = path.dirname(CUSTOM_DB_PATH);
  DB_PATH = CUSTOM_DB_PATH;
} else if (!IS_SERVERLESS && isWritableDir(DEFAULT_DATA_DIR)) {
  RUNTIME_DATA_DIR = DEFAULT_DATA_DIR;
  DB_PATH = path.join(DEFAULT_DATA_DIR, 'needle-touch.db');
} else {
  RUNTIME_DATA_DIR = TMP_DATA_DIR;
  fs.mkdirSync(RUNTIME_DATA_DIR, { recursive: true });
  DB_PATH = path.join(TMP_DATA_DIR, 'needle-touch.db');
}

const IS_EPHEMERAL_STORAGE = RUNTIME_DATA_DIR === TMP_DATA_DIR && !CUSTOM_DB_PATH;
const CATALOG_PATH = path.join(ROOT, 'store-data', 'catalog.json');
const NAV_PATH = path.join(ROOT, 'store-data', 'navigation.json');
const INDEX_TPL_PATH = path.join(ROOT, 'theme', 'templates', 'index.json');
const ASSET_MANIFEST_PATH = path.join(ROOT, 'assets', 'asset-manifest.json');

let _db = null;

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  if (typeof crypto.argon2Sync === 'function') {
    const derived = crypto.argon2Sync('argon2id', {
      message: String(password),
      nonce: salt,
      parallelism: 1,
      tagLength: 32,
      memory: 19456,
      passes: 2
    });
    return `argon2id:${salt.toString('hex')}:${derived.toString('hex')}`;
  }
  const saltHex = salt.toString('hex');
  const derived = crypto.scryptSync(String(password), saltHex, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt:${saltHex}:${derived.toString('hex')}`;
}

function verifyPassword(password, storedHash) {
  const raw = String(storedHash || '');
  const parts = raw.split(':');
  try {
    if (parts[0] === 'argon2id' && parts.length === 3 && typeof crypto.argon2Sync === 'function') {
      const salt = Buffer.from(parts[1], 'hex');
      const stored = Buffer.from(parts[2], 'hex');
      const derived = crypto.argon2Sync('argon2id', {
        message: String(password),
        nonce: salt,
        parallelism: 1,
        tagLength: stored.length,
        memory: 19456,
        passes: 2
      });
      return derived.length === stored.length && crypto.timingSafeEqual(derived, stored);
    }
    if (parts[0] === 'scrypt' && parts.length === 3) {
      const stored = Buffer.from(parts[2], 'hex');
      const derived = crypto.scryptSync(String(password), parts[1], 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
      return derived.length === stored.length && crypto.timingSafeEqual(derived, stored);
    }
    if (parts.length === 2) {
      const stored = Buffer.from(parts[1], 'hex');
      const derived = crypto.scryptSync(String(password), parts[0], 64);
      return derived.length === stored.length && crypto.timingSafeEqual(derived, stored);
    }
  } catch {
    return false;
  }
  return false;
}

function ensureColumn(db, table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

const DEFAULT_PRIVACY_SECTIONS = [
  {
    id: 'introduction',
    heading: '1. Introduction',
    body: '<p>Needle Touch Clothing Brand ("Needle Touch", "we", "us") values the privacy of every visitor and customer. This Privacy Policy explains how we collect, use, disclose, and safeguard personal information when you browse our online storefront, use Shopify customer accounts, contact concierge support, or place an order.</p>'
  },
  {
    id: 'data-collected',
    heading: '2. Personal Data We Collect',
    body: '<p>Depending on how you interact with our storefront, we collect:</p><ul><li><strong>Contact &amp; Identity Details:</strong> Full name, email address, phone/WhatsApp number, and shipping/billing addresses provided during checkout or Shopify account sign-in.</li><li><strong>Order &amp; Transaction Information:</strong> Purchased garments, selected sizes/variants, order notes, gift card details, payment method selection (such as Cash on Delivery or online payment reference), and fulfillment records. We never store raw payment card numbers on our own servers.</li><li><strong>Customer Support Records:</strong> Inquiries submitted through our Contact Us form, email concierge, or official WhatsApp support link.</li><li><strong>Technical &amp; Security Data:</strong> Essential session cookies, wishlist preferences stored in your browser, IP address, and rate-limiting diagnostics required to prevent automated abuse and fraud.</li></ul>'
  },
  {
    id: 'how-used',
    heading: '3. How We Use Your Information',
    body: '<ul><li>To process, verify, dispatch, and deliver orders across Pakistan and international destinations.</li><li>To provide customer concierge assistance, real-time order tracking lookups, and 7-day exchange support.</li><li>To enforce server-side price integrity, detect payment/order fraud, and uphold Cash on Delivery threshold rules.</li><li>To manage marketing opt-in preferences strictly via Shopify Native Customer Privacy &amp; Consent settings.</li></ul>'
  },
  {
    id: 'sharing',
    heading: '4. Sharing With Shopify & Authorized Partners',
    body: '<p>We share personal data strictly with essential commerce partners:</p><ul><li><strong>Commerce &amp; Native CRM Platform (Shopify):</strong> Customer profiles, addresses, order history, tags, and marketing consent are managed natively through Shopify when connected.</li><li><strong>Courier &amp; Logistics Partners:</strong> Delivery name, address, and recipient phone number are shared with authorized Pakistani and international couriers to deliver parcels.</li><li><strong>Payment Processors:</strong> Online card or bank-transfer payments are verified exclusively through Shopify Checkout or authorized payment providers.</li></ul><p>We never sell customer lists or maintain unauthorized shadow databases.</p>'
  },
  {
    id: 'security-retention',
    heading: '5. Data Security & Retention',
    body: '<p>Administrative access is enforced with Argon2id salted password hashing, mandatory Multi-Factor Authentication (TOTP + recovery codes), least-privilege 6-role RBAC, CSRF validation, HMAC-SHA256 Shopify webhook authentication, and server-side API credentials. Records are retained only as long as necessary to fulfill orders and satisfy legal obligations.</p>'
  },
  {
    id: 'rights',
    heading: '6. Your Privacy Rights & Choices',
    body: '<ul><li><strong>Marketing Opt-Out:</strong> You may unsubscribe from email or SMS marketing at any time directly through your Shopify customer preferences or by emailing us.</li><li><strong>Access, Correction &amp; Deletion:</strong> You may request access to, correction of, or erasure of your personal data by contacting our concierge email below.</li><li><strong>Cookie Preferences:</strong> Essential cookies keep your cart and customer session working securely; no hidden third-party ad trackers are loaded without consent.</li></ul>'
  },
  {
    id: 'contact',
    heading: '7. Policy Updates & Privacy Contact',
    body: '<p>We may update this Privacy Policy as store operations evolve. For privacy requests, contact <strong>concierge@needletouch.pk</strong> or write to Needle Touch Studio, 18-B Gulberg III, MM Alam Road, Lahore, Pakistan.</p>'
  }
];

function getDb() {
  if (_db) return _db;
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  _db = new DatabaseSync(DB_PATH);
  _db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

  _db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      username TEXT DEFAULT NULL,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'owner',
      status TEXT NOT NULL DEFAULT 'active',
      permissions_json TEXT NOT NULL DEFAULT '["*"]',
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until INTEGER DEFAULT NULL,
      two_factor_enabled INTEGER NOT NULL DEFAULT 0,
      mfa_secret TEXT DEFAULT NULL,
      mfa_recovery_codes_json TEXT NOT NULL DEFAULT '[]',
      mfa_enrolled_at TEXT DEFAULT NULL,
      password_changed_at TEXT DEFAULT NULL,
      last_login_at TEXT DEFAULT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      csrf_token TEXT NOT NULL,
      mfa_verified INTEGER NOT NULL DEFAULT 0,
      ip_address TEXT DEFAULT '',
      user_agent TEXT DEFAULT '',
      last_active_at INTEGER NOT NULL DEFAULT 0,
      reauth_at INTEGER DEFAULT 0,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS password_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at TEXT DEFAULT NULL,
      created_by TEXT DEFAULT 'owner',
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY,
      handle TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      sku_prefix TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      vendor TEXT NOT NULL DEFAULT 'Needle Touch',
      product_type TEXT NOT NULL DEFAULT 'Ready to Wear',
      category_badge TEXT NOT NULL DEFAULT 'Ready to Wear',
      badge TEXT DEFAULT '',
      badge_type TEXT DEFAULT '',
      pieces TEXT DEFAULT '',
      piece_count TEXT DEFAULT '',
      fabric TEXT DEFAULT '',
      work_type TEXT DEFAULT '',
      tier TEXT DEFAULT 'Essentials',
      color TEXT DEFAULT '',
      color_hex TEXT DEFAULT '#222222',
      price INTEGER NOT NULL DEFAULT 0,
      compare_at_price INTEGER DEFAULT NULL,
      available INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'active',
      featured INTEGER NOT NULL DEFAULT 0,
      is_gift_card INTEGER NOT NULL DEFAULT 0,
      seo_title TEXT DEFAULT '',
      seo_description TEXT DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      collections_json TEXT NOT NULL DEFAULT '[]',
      fabric_breakdown_json TEXT NOT NULL DEFAULT '[]',
      media_json TEXT NOT NULL DEFAULT '[]',
      variants_json TEXT NOT NULL DEFAULT '[]',
      size_chart_code TEXT DEFAULT NULL,
      shopify_product_id TEXT DEFAULT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS price_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      product_handle TEXT NOT NULL,
      variant_id TEXT DEFAULT '',
      variant_title TEXT DEFAULT '',
      old_price INTEGER NOT NULL,
      new_price INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'PKR',
      actor_email TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'admin_ui',
      approval_status TEXT NOT NULL DEFAULT 'approved',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS collections (
      handle TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      banner_image TEXT DEFAULT '',
      is_fabric INTEGER NOT NULL DEFAULT 0,
      fabric_season TEXT DEFAULT '',
      fabric_tagline TEXT DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      visible INTEGER NOT NULL DEFAULT 1,
      show_in_fabric_nav INTEGER NOT NULL DEFAULT 0,
      sub_pills_json TEXT NOT NULL DEFAULT '[]',
      shopify_collection_id TEXT DEFAULT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS media_library (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT NOT NULL UNIQUE,
      url TEXT NOT NULL,
      folder TEXT NOT NULL DEFAULT 'uploads',
      category TEXT NOT NULL DEFAULT 'product',
      format TEXT NOT NULL DEFAULT 'WEBP',
      width INTEGER DEFAULT 0,
      height INTEGER DEFAULT 0,
      bytes INTEGER DEFAULT 0,
      sha256 TEXT DEFAULT '',
      alt_text TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pages (
      handle TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      template_suffix TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'published',
      effective_date TEXT DEFAULT '',
      last_updated TEXT DEFAULT '',
      draft_json TEXT NOT NULL,
      published_json TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      visible INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS page_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      page_handle TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      note TEXT DEFAULT '',
      actor_email TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS site_config (
      key TEXT PRIMARY KEY,
      draft_json TEXT NOT NULL,
      published_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS config_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      config_key TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      actor_email TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number TEXT NOT NULL UNIQUE,
      idempotency_key TEXT UNIQUE,
      customer_email TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      shipping_address_json TEXT NOT NULL DEFAULT '{}',
      items_json TEXT NOT NULL DEFAULT '[]',
      subtotal INTEGER NOT NULL DEFAULT 0,
      discount_code TEXT DEFAULT '',
      discount_amount INTEGER NOT NULL DEFAULT 0,
      shipping_method TEXT NOT NULL DEFAULT 'standard',
      shipping_amount INTEGER NOT NULL DEFAULT 0,
      total_amount INTEGER NOT NULL DEFAULT 0,
      payment_method TEXT NOT NULL DEFAULT 'Cash on Delivery (COD)',
      payment_reference TEXT DEFAULT '',
      payment_verified INTEGER NOT NULL DEFAULT 0,
      financial_status TEXT NOT NULL DEFAULT 'payment_due',
      fulfillment_status TEXT NOT NULL DEFAULT 'unfulfilled',
      fraud_risk_level TEXT NOT NULL DEFAULT 'low',
      risk_reasons_json TEXT NOT NULL DEFAULT '[]',
      client_ip TEXT DEFAULT '',
      note TEXT DEFAULT '',
      courier_name TEXT DEFAULT '',
      tracking_number TEXT DEFAULT '',
      tracking_url TEXT DEFAULT '',
      cod_payable_pkr INTEGER NOT NULL DEFAULT 0,
      whatsapp_opt_in INTEGER NOT NULL DEFAULT 0,
      shopify_order_id TEXT DEFAULT NULL,
      shopify_customer_id TEXT DEFAULT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS order_notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number TEXT NOT NULL,
      event_key TEXT NOT NULL,
      channel TEXT NOT NULL,
      recipient TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'not_configured',
      detail TEXT DEFAULT '',
      dedup_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payment_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number TEXT NOT NULL,
      provider TEXT NOT NULL,
      txn_ref TEXT NOT NULL UNIQUE,
      amount_pkr INTEGER NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'PKR',
      status TEXT NOT NULL DEFAULT 'pending',
      provider_response_code TEXT DEFAULT '',
      provider_response_msg TEXT DEFAULT '',
      signature_verified INTEGER NOT NULL DEFAULT 0,
      raw_meta_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      delivery_id TEXT PRIMARY KEY,
      topic TEXT NOT NULL,
      shop_domain TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'processed',
      payload_sha256 TEXT NOT NULL,
      received_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS security_alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      severity TEXT NOT NULL DEFAULT 'medium',
      category TEXT NOT NULL,
      message TEXT NOT NULL,
      actor_email TEXT DEFAULT '',
      ip_address TEXT DEFAULT '',
      entity_id TEXT DEFAULT '',
      acknowledged INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS contact_inquiries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      order_number TEXT DEFAULT '',
      subject TEXT DEFAULT 'General Inquiry',
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      client_ip TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_email TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT DEFAULT '',
      details_json TEXT NOT NULL DEFAULT '{}',
      ip_address TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cart_sessions (
      sid TEXT PRIMARY KEY,
      cart_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_handle TEXT DEFAULT '',
      author_name TEXT NOT NULL,
      author_email TEXT NOT NULL,
      rating INTEGER NOT NULL,
      title TEXT DEFAULT '',
      body TEXT NOT NULL,
      verified_purchase INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      moderator_note TEXT DEFAULT '',
      ip_address TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      moderated_at TEXT DEFAULT NULL
    );
  `);

  // Safe migrations for existing databases
  ensureColumn(_db, 'users', 'username', 'TEXT DEFAULT NULL');
  _db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(LOWER(username)) WHERE username IS NOT NULL AND username != ''");
  ensureColumn(_db, 'users', 'status', "TEXT NOT NULL DEFAULT 'active'");
  ensureColumn(_db, 'orders', 'courier_name', "TEXT DEFAULT ''");
  ensureColumn(_db, 'orders', 'tracking_number', "TEXT DEFAULT ''");
  ensureColumn(_db, 'orders', 'tracking_url', "TEXT DEFAULT ''");
  ensureColumn(_db, 'orders', 'cod_payable_pkr', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(_db, 'orders', 'whatsapp_opt_in', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(_db, 'users', 'mfa_secret', 'TEXT DEFAULT NULL');
  ensureColumn(_db, 'users', 'mfa_recovery_codes_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(_db, 'users', 'mfa_enrolled_at', 'TEXT DEFAULT NULL');
  ensureColumn(_db, 'users', 'password_changed_at', 'TEXT DEFAULT NULL');
  ensureColumn(_db, 'users', 'last_login_at', 'TEXT DEFAULT NULL');
  ensureColumn(_db, 'sessions', 'mfa_verified', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(_db, 'sessions', 'ip_address', "TEXT DEFAULT ''");
  ensureColumn(_db, 'sessions', 'user_agent', "TEXT DEFAULT ''");
  ensureColumn(_db, 'sessions', 'last_active_at', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(_db, 'sessions', 'reauth_at', 'INTEGER DEFAULT 0');
  ensureColumn(_db, 'media_library', 'sha256', "TEXT DEFAULT ''");
  ensureColumn(_db, 'audit_logs', 'ip_address', "TEXT DEFAULT ''");

  seedInitialData(_db);
  return _db;
}

function seedInitialData(db) {
  const now = new Date().toISOString();
  const prodCount = db.prepare('SELECT COUNT(*) AS c FROM products').get().c;
  if (prodCount > 0) return;

  const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
  const nav = JSON.parse(fs.readFileSync(NAV_PATH, 'utf8'));
  const indexTpl = JSON.parse(fs.readFileSync(INDEX_TPL_PATH, 'utf8'));

  const insertProd = db.prepare(`
    INSERT INTO products (
      id, handle, title, sku_prefix, description, vendor, product_type, category_badge,
      badge, badge_type, pieces, piece_count, fabric, work_type, tier, color, color_hex,
      price, compare_at_price, available, status, featured, is_gift_card, seo_title, seo_description,
      tags_json, collections_json, fabric_breakdown_json, media_json, variants_json, size_chart_code, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const p of catalog.products) {
    const isGift = Boolean(p.is_gift_card);
    const media = (p.images || []).map((file, idx) => {
      const cleanName = String(file).replace(/^\/assets\//, '');
      return {
        id: `${p.id}-m${idx + 1}`,
        url: `/assets/${cleanName}`,
        filename: cleanName,
        role: idx === 0 ? 'primary' : idx === 1 ? 'secondary' : `gallery_${idx + 1}`,
        alt: `${p.title} - view ${idx + 1}`
      };
    });

    const variants = (p.sizes || []).map((s, idx) => {
      const sku = isGift ? `${p.sku_prefix}-${idx + 1}` : (s.size === 'Unstitched' ? p.sku_prefix : `${p.sku_prefix}-${s.size}`);
      return {
        id: p.id * 10 + idx + 1,
        option1: s.size,
        title: s.size,
        sku,
        price: s.price || p.price,
        compare_at_price: p.compare_at_price || null,
        inventory: s.inventory ?? 10,
        available: Boolean(s.available),
        image_url: s.image_url || (media[0] ? media[0].url : '')
      };
    });

    insertProd.run(
      p.id, p.handle, p.title, p.sku_prefix, p.description, 'Needle Touch', p.product_type, p.category_badge,
      p.badge || '', p.badge_type || '', p.pieces || '', p.piece_count || '', p.fabric || '', p.work_type || '',
      p.tier || 'Essentials', p.color || '', p.color_hex || '#222222', p.price, p.compare_at_price || null,
      p.available ? 1 : 0, (p.collections || []).includes('new-arrivals') ? 1 : 0, isGift ? 1 : 0,
      `${p.title} | Needle Touch`, p.description.slice(0, 155),
      JSON.stringify([...(p.collections || []), p.fabric, p.work_type, p.badge === 'New' ? 'New' : ''].filter(Boolean)),
      JSON.stringify(p.collections || []),
      JSON.stringify(p.fabric_breakdown || []),
      JSON.stringify(media),
      JSON.stringify(variants),
      p.size_chart_code || null,
      now
    );
  }

  const fabricMap = {};
  for (const f of (catalog.fabrics || [])) fabricMap[f.handle] = f;
  const insertCol = db.prepare(`
    INSERT INTO collections (handle, title, description, banner_image, is_fabric, fabric_season, fabric_tagline, sort_order, visible, show_in_fabric_nav, sub_pills_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
  `);
  catalog.collections.forEach((c, idx) => {
    const fab = fabricMap[c.handle];
    insertCol.run(
      c.handle, c.title, c.description || '',
      fab ? `/assets/${fab.image}` : '',
      fab ? 1 : 0, fab ? fab.season : '', fab ? fab.tagline : '',
      idx + 1, fab ? 1 : 0, JSON.stringify(c.sub_pills || []), now
    );
  });

  if (fs.existsSync(ASSET_MANIFEST_PATH)) {
    const man = JSON.parse(fs.readFileSync(ASSET_MANIFEST_PATH, 'utf8'));
    const insertMedia = db.prepare(`
      INSERT OR IGNORE INTO media_library (filename, url, folder, category, format, width, height, bytes, alt_text, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const a of (man.assets || [])) {
      const [wStr, hStr] = String(a.dimensions || '').split('x');
      insertMedia.run(
        a.name, `/assets/${a.name}`, a.folder || 'assets',
        a.folder.includes('products') ? 'product' : a.folder.includes('banners') ? 'banner' : a.folder.includes('logo') ? 'brand' : 'fabric',
        a.format || 'WEBP', Number(wStr) || 0, Number(hStr) || 0, a.bytes || 0, a.name, now
      );
    }
  }

  const brandCfg = {
    brand_name: 'Needle Touch',
    website_name: 'Needle Touch',
    tagline: 'Clothing Brand · Crafted Heritage, Contemporary Form',
    logo_light: '/assets/needle-touch-logo-light.png',
    logo_dark: '/assets/needle-touch-logo-dark.png',
    logo_gold: '/assets/needle-touch-logo.png',
    favicon: '/assets/needle-touch-favicon.png',
    primary_color: '#000000',
    secondary_color: '#baa586',
    warm_surface: '#fef9e8',
    font_heading: 'Halant',
    font_body: 'Figtree',
    email: 'concierge@needletouch.pk',
    enable_whatsapp_button: true,
    whatsapp: '923000004120',
    whatsapp_label: 'Chat with us',
    phone_calls: '+92 300 000 4121',
    address: '18-B Gulberg III, MM Alam Road, Lahore, Pakistan',
    shopify_customer_account_url: '',
    enable_customer_accounts: true,
    require_email_verification: true,
    instagram_username: 'itx._.mian.ali',
    instagram_url: 'https://www.instagram.com/itx._.mian.ali/',
    facebook_url: '',
    tiktok_url: '',
    pinterest_url: '',
    youtube_url: ''
  };
  const shippingPaymentsCfg = {
    currency: 'PKR',
    standard_shipping_fee: 150,
    prepaid_free_shipping: true,
    cod_enabled: true,
    cod_max_order_pkr: 30000,
    cod_label: 'Cash on Delivery (COD)',
    cod_instructions: 'Pay in cash to the courier upon delivery. Applicable on local Pakistan orders below Rs. 30,000.',
    jazzcash: {
      enabled: false,
      mode: 'sandbox',
      display_name: 'JazzCash Mobile Wallet / Voucher / Card',
      merchant_id: '',
      return_url: '',
      instructions: 'Complete payment securely via official JazzCash Merchant Portal.'
    },
    card: {
      enabled: false,
      provider: 'shopify_native',
      mode: 'test',
      display_name: 'Debit / Credit Card (Visa / Mastercard)',
      merchant_id: '',
      instructions: 'Pay securely via Shopify Native Checkout or supported tokenized card processor.'
    },
    manual_transfer: {
      enabled: false,
      display_name: 'Bank Transfer / Manual Wallet Transfer',
      bank_name: '',
      account_title: '',
      account_number: '',
      iban: '',
      instructions: 'Orders placed with manual bank/wallet transfer stay in Pending Verification until reconciled by store staff.'
    },
    extensible_methods: [
      { id: 'easypaisa', name: 'Easypaisa', enabled: false, instructions: 'Requires merchant API integration credentials.' },
      { id: 'raast', name: 'Raast Instant Transfer', enabled: false, instructions: 'Requires merchant configuration.' }
    ],
    international_shipping_note: 'International DHL Express (5–7 working days)',
    delivery_window_local: '2–5 working days',
    exchange_window_days: 7,
    tax_included: true
  };
  const paymentSecretsCfg = {
    jazzcash_password: '',
    jazzcash_integrity_salt: '',
    card_api_secret: ''
  };
  const seoCfg = {
    default_title: 'Needle Touch | Contemporary Pakistani Pret & Unstitched',
    default_description: 'Needle Touch Clothing Brand — Contemporary Pakistani Women Ready-to-Wear, Unstitched Suits, Winter Khaddar & Occasion Formals.',
    robots_index: true
  };

  const insertCfg = db.prepare('INSERT INTO site_config (key, draft_json, published_json, updated_at) VALUES (?, ?, ?, ?)');
  insertCfg.run('brand', JSON.stringify(brandCfg), JSON.stringify(brandCfg), now);
  insertCfg.run('navigation', JSON.stringify(nav), JSON.stringify(nav), now);
  insertCfg.run('homepage', JSON.stringify(indexTpl), JSON.stringify(indexTpl), now);
  insertCfg.run('shipping_payments', JSON.stringify(shippingPaymentsCfg), JSON.stringify(shippingPaymentsCfg), now);
  insertCfg.run('payment_secrets', JSON.stringify(paymentSecretsCfg), JSON.stringify(paymentSecretsCfg), now);
  insertCfg.run('seo', JSON.stringify(seoCfg), JSON.stringify(seoCfg), now);

  const seedPages = [
    {
      handle: 'privacy-policy',
      title: 'Privacy Policy',
      template_suffix: 'privacy',
      effective_date: '2026-11-01',
      last_updated: '2026-11-26',
      content: { intro: 'At Needle Touch Clothing Brand, your trust matters. This policy outlines how we collect, protect, and process your personal information.', sections: DEFAULT_PRIVACY_SECTIONS }
    },
    {
      handle: 'about-us',
      title: 'About Us',
      template_suffix: 'about',
      content: { heading: 'About Needle Touch', intro: 'Needle Touch is an independent Pakistani fashion house rooted in artisanal embroidery, fine natural weaves, and contemporary tailoring.', sections: [{ id: 'craft', heading: 'Crafted at the Loom', body: '<p>From winter handloom khaddar to luminous festive organza, each Needle Touch silhouette honors needlework heritage with modern ease.</p>' }, { id: 'atelier', heading: 'Lahore Flagship & Quality Promise', body: '<p>Every garment undergoes multi-stage fabric pre-shrinking, colorfast inspection, and bespoke finishing before dispatch across Pakistan and worldwide.</p>' }] }
    },
    {
      handle: 'lookbook',
      title: 'Lookbook \'26',
      template_suffix: '',
      content: {
        intro: 'Editorial highlights from Needle Touch Winter Khaddar, Solid Crepe Essentials, and The Wedding Edit.',
        sections: [
          { id: 'pret-essentials', heading: 'Pret Essentials — Winter Khaddar', body: '<p>Tonal resham embroidery over brushed cotton khaddar, tailored in relaxed co-ord cuts for crisp mornings. <a href="/collections/ready-to-wear" style="text-decoration:underline;">Shop Ready to Wear &rarr;</a></p>' },
          { id: 'winter-unstitched', heading: 'Winter \'26 — Embroidered Shawls & Unstitched', body: '<p>Three-piece unstitched compositions paired with woven wool-blend and karandi shawls. <a href="/collections/unstitched" style="text-decoration:underline;">Explore Unstitched &rarr;</a></p>' },
          { id: 'wedding-edit', heading: 'The Wedding Edit — Formals', body: '<p>Luminous raw silk, tilla-worked organza, and velvet ensembles crafted for twilight celebrations. <a href="/collections/wedding-edit" style="text-decoration:underline;">Discover Wedding Edit &rarr;</a></p>' }
        ]
      }
    },
    {
      handle: 'catalog',
      title: 'Seasonal Catalog Directory',
      template_suffix: '',
      content: {
        intro: 'Browse every Needle Touch collection and weave from our complete digital catalog.',
        sections: [
          { id: 'core-collections', heading: 'Core Collections', body: '<ul><li><a href="/collections/new-arrivals">New Arrivals</a></li><li><a href="/collections/ready-to-wear">Ready to Wear</a></li><li><a href="/collections/unstitched">Unstitched Three-Piece</a></li><li><a href="/collections/winter">Winter \'26</a></li><li><a href="/collections/wedding-edit">The Wedding Edit</a></li><li><a href="/collections/matching-separates">Matching Separates</a></li><li><a href="/collections/sale">Seasonal Archive Sale</a></li></ul>' },
          { id: 'all-catalog', heading: 'Complete Assortment', body: '<p>View all live silhouettes, fabrics, and price tiers in <a href="/collections/all" style="text-decoration:underline;">All Collections &rarr;</a></p>' }
        ]
      }
    },
    {
      handle: 'size-guide',
      title: 'Size Guide',
      template_suffix: '',
      content: {
        intro: 'All Needle Touch Ready-to-Wear garments follow standard Pakistani tailoring measurements (listed in inches). Unstitched fabrics include generous yardage for custom tailoring.',
        sections: [
          { id: 'rtw-chart', heading: 'Ready-to-Wear Shirt & Trouser Measurements (Inches)', body: '<table><thead><tr><th>Size</th><th>Chest</th><th>Shoulder</th><th>Hip</th><th>Shirt Length</th><th>Trouser Length</th></tr></thead><tbody><tr><td>XS</td><td>35"</td><td>13.5"</td><td>38"</td><td>38"</td><td>38"</td></tr><tr><td>S</td><td>37"</td><td>14"</td><td>40"</td><td>39"</td><td>38.5"</td></tr><tr><td>M</td><td>39"</td><td>14.5"</td><td>42"</td><td>40"</td><td>39"</td></tr><tr><td>L</td><td>41.5"</td><td>15"</td><td>44.5"</td><td>41"</td><td>39.5"</td></tr><tr><td>XL</td><td>44"</td><td>16"</td><td>47"</td><td>42"</td><td>40"</td></tr></tbody></table>' },
          { id: 'care-fit', heading: 'Fit Notes & Custom Help', body: '<p>Between sizes or need sleeve/length guidance? Message our atelier team on WhatsApp or via <a href="/pages/contact-us">Contact Us</a> with your item SKU.</p>' }
        ]
      }
    },
    {
      handle: 'shipping-policy',
      title: 'Shipping Information & Policy',
      template_suffix: '',
      content: { intro: 'Nationwide Pakistan & International Courier Delivery.', sections: [{ id: 'rates', heading: 'Delivery Timelines & Charges', body: '<p>Standard Pakistan delivery is <strong>Rs. 150</strong> (complimentary on prepaid online orders) within <strong>2–5 working days</strong> across Lahore, Karachi, Islamabad, and nationwide cities. International orders dispatch via tracked DHL Express within 5–7 working days.</p>' }, { id: 'tracking', heading: 'Dispatch & Verification', body: '<p>Once your parcel is handed to our courier partner, track real-time status anytime via <a href="/pages/track-order">Track Order</a>.</p>' }] }
    },
    {
      handle: 'exchange-return-policy',
      title: 'Exchange & Returns Policy',
      template_suffix: '',
      content: {
        intro: '7-Day Exchange Policy for unworn garments purchased at regular price.',
        sections: [
          { id: 'exchange', heading: 'Eligibility & Conditions', body: '<p>Unworn, unwashed garments with original tags and packaging attached may be exchanged within <strong>7 working days</strong> of receipt. Sale items, gift cards, and custom-altered pieces are final sale.</p>' },
          { id: 'how-to-request', heading: 'How to Initiate an Exchange', body: '<p>Send your order number and requested replacement size through our <a href="/pages/contact-us" style="text-decoration:underline;">Concierge Contact Form</a> or message our WhatsApp support desk with clear photos of the intact tag. Once verified against your order record, our courier will schedule pickup.</p>' }
        ]
      }
    },
    {
      handle: 'payment-policy',
      title: 'Payment Policy',
      template_suffix: '',
      content: { intro: 'Transparent local and international payment options.', sections: [{ id: 'methods', heading: 'Accepted Methods & Verification', body: '<p><strong>Cash on Delivery (COD)</strong> is available across Pakistan strictly for orders below <strong>Rs. 30,000</strong> and remains in <em>Payment Due on Delivery</em> status until collected by the courier. Orders of Rs. 30,000+ or international shipments require verified prepaid online payment via authorized Shopify Checkout gateways.</p>' }] }
    },
    {
      handle: 'terms-conditions',
      title: 'Terms & Conditions',
      template_suffix: '',
      content: { intro: 'Storefront Terms of Use & Purchase Conditions.', sections: [{ id: 'terms', heading: 'General Terms', body: '<p>By placing an order with Needle Touch, you agree to our authoritative PKR pricing, shipping, 7-day exchange, and privacy policies. Promotional codes remain subject to validity dates and minimum spend thresholds.</p>' }] }
    },
    {
      handle: 'gift-card-balance',
      title: 'E-Gift Card Balance & Terms',
      template_suffix: '',
      content: {
        intro: 'Verify and redeem Needle Touch Digital E-Gift Cards seamlessly online.',
        sections: [
          { id: 'redeem', heading: 'How Gift Card Balances Work', body: '<p>Needle Touch E-Gift Cards are redeemed directly at <a href="/checkout">Checkout</a> using your 16-character voucher code. When connected to Shopify Live Store, balances update automatically in real time after every partial or full redemption.</p>' },
          { id: 'support', heading: 'Need Balance Verification?', body: '<p>If you received a voucher by email and need manual balance confirmation before checkout, email <strong>concierge@needletouch.pk</strong> or submit your voucher reference on <a href="/pages/contact-us">Contact Us</a>.</p>' }
        ]
      }
    }
  ];

  const insertPage = db.prepare(`
    INSERT INTO pages (handle, title, template_suffix, status, effective_date, last_updated, draft_json, published_json, sort_order, visible, updated_at)
    VALUES (?, ?, ?, 'published', ?, ?, ?, ?, ?, 1, ?)
  `);
  seedPages.forEach((pg, i) => {
    const json = JSON.stringify(pg.content);
    insertPage.run(pg.handle, pg.title, pg.template_suffix, pg.effective_date || '', pg.last_updated || '', json, json, i + 1, now);
  });
}

function logAudit(db, actorEmail, action, entityType, entityId = '', details = {}, ipAddress = '') {
  db.prepare(`
    INSERT INTO audit_logs (actor_email, action, entity_type, entity_id, details_json, ip_address, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(actorEmail || 'system', action, entityType, String(entityId || ''), JSON.stringify(details), String(ipAddress || ''), new Date().toISOString());
}

function recordSecurityAlert(db, severity, category, message, actorEmail = '', ipAddress = '', entityId = '') {
  db.prepare(`
    INSERT INTO security_alerts (severity, category, message, actor_email, ip_address, entity_id, acknowledged, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?)
  `).run(severity, category, message, actorEmail, String(ipAddress || ''), String(entityId || ''), new Date().toISOString());
}

module.exports = {
  DB_PATH,
  RUNTIME_DATA_DIR,
  IS_SERVERLESS,
  IS_EPHEMERAL_STORAGE,
  isWritableDir,
  getDb,
  hashPassword,
  verifyPassword,
  logAudit,
  recordSecurityAlert,
  DEFAULT_PRIVACY_SECTIONS
};
