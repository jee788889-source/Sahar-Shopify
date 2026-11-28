const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');
const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const { Liquid } = require('liquidjs');
const {
  DB_PATH,
  RUNTIME_DATA_DIR,
  IS_SERVERLESS,
  IS_EPHEMERAL_STORAGE,
  isWritableDir,
  getDb,
  hashPassword,
  logAudit,
  recordSecurityAlert,
  DEFAULT_POLICY_TEMPLATES
} = require('../db/database');
const {
  ROLE_PERMISSIONS,
  CONFIG_KEY_PERMISSIONS,
  getClientIp,
  hasAnyAdminUser,
  validatePasswordStrength,
  isPasswordReused,
  createOwnerIfEmpty,
  authenticateUser,
  getSessionFromReq,
  rotateSession,
  destroySession,
  setSessionCookie,
  clearSessionCookie,
  requireAdmin,
  generateTotpSecret,
  verifyTotpCode,
  buildOtpAuthUri,
  generateRecoveryCodes,
  consumeRecoveryCode,
  updateAdminOwnCredentials
} = require('../auth/auth');
const shopifyClient = require('../shopify/shopify-client');
const { runExport } = require('../exporter/export-shopify');

const ROOT = path.resolve(__dirname, '..', '..');
const THEME_DIR = path.join(ROOT, 'theme');
const STATIC_EXPORT_DIR = path.join(ROOT, 'shopify-export');
const DEFAULT_UPLOADS_DIR = path.join(ROOT, 'assets', 'uploads');
const THEME_ASSETS_DIR = path.join(THEME_DIR, 'assets');
const UPLOADS_DIR = (!IS_SERVERLESS && isWritableDir(DEFAULT_UPLOADS_DIR))
  ? DEFAULT_UPLOADS_DIR
  : path.join(RUNTIME_DATA_DIR, 'uploads');
const BACKUPS_DIR = path.join(RUNTIME_DATA_DIR, 'backups');
const WRITABLE_EXPORT_DIR = (!IS_SERVERLESS && isWritableDir(STATIC_EXPORT_DIR))
  ? STATIC_EXPORT_DIR
  : path.join(RUNTIME_DATA_DIR, 'shopify-export');
const THEME_ASSETS_WRITABLE = !IS_SERVERLESS && isWritableDir(THEME_ASSETS_DIR);
const PORT = Number(process.env.PORT || 4120);
const SESSION_HMAC_KEY = process.env.SESSION_SIGNING_SECRET || crypto.createHash('sha256').update(DB_PATH + '|nt-cust-session').digest('hex');

fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(BACKUPS_DIR, { recursive: true });

const db = getDb();
const locales = JSON.parse(fs.readFileSync(path.join(THEME_DIR, 'locales', 'en.default.json'), 'utf8'));
const baseSettings = JSON.parse(fs.readFileSync(path.join(THEME_DIR, 'config', 'settings_data.json'), 'utf8')).current || {};
const catalogMeta = JSON.parse(fs.readFileSync(path.join(ROOT, 'store-data', 'catalog.json'), 'utf8'));
const DISCOUNTS = {
  ...(catalogMeta.discounts || {}),
  NEEDLE10: { type: 'percent', value: 10, min_subtotal: 2000, max_discount: 15000, label: '10% Welcome Privilege' }
};

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function validateSafeHttpUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (!['https:', 'http:'].includes(u.protocol)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/* ============================================================================
   RATE LIMITER (Sliding Window In-Memory per Route Bucket + IP)
   ============================================================================ */
const rlBuckets = new Map();
function rateLimit(name, windowMs, maxReqs) {
  return (req, res, next) => {
    const ip = getClientIp(req) || 'local';
    const key = `${name}:${ip}`;
    const now = Date.now();
    let arr = rlBuckets.get(key) || [];
    arr = arr.filter((t) => now - t < windowMs);
    if (arr.length >= maxReqs) {
      recordSecurityAlert(db, 'medium', 'rate_limit', `Rate limit exceeded on "${name}"`, '', ip, req.originalUrl);
      return res.status(429).json({ ok: false, error: 'Too many requests. Please wait a moment before trying again.' });
    }
    arr.push(now);
    rlBuckets.set(key, arr);
    next();
  };
}

function getPublishedConfig(key, useDraft = false) {
  const row = db.prepare('SELECT draft_json, published_json FROM site_config WHERE key = ?').get(key);
  if (!row) return {};
  return JSON.parse(useDraft ? row.draft_json : row.published_json);
}

function getAllSizeCharts() {
  const rows = db.prepare('SELECT * FROM size_charts ORDER BY sort_order ASC, id ASC').all();
  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    title: r.title,
    category: r.category,
    unit: r.unit || 'Inches',
    tolerance_note: r.tolerance_note || '',
    fitting_instructions: r.fitting_instructions || '',
    guide_image: r.guide_image || '',
    size_labels: JSON.parse(r.size_labels_json || '[]'),
    tables: JSON.parse(r.tables_json || '[]'),
    assigned_collections: JSON.parse(r.assigned_collections_json || '[]'),
    sort_order: r.sort_order,
    updated_at: r.updated_at
  }));
}

function buildTokenValues(sp = {}, brand = {}) {
  const domFee = Number(sp.standard_shipping_fee ?? 150);
  const intlFee = Number(sp.international_shipping_fee ?? 3500);
  const freeThresh = Number(sp.free_shipping_threshold_pkr ?? 0);
  const codCap = Number(sp.cod_max_order_pkr ?? 30000);
  const prepaidFree = Boolean(sp.prepaid_free_shipping);
  const freeParts = [];
  if (prepaidFree) freeParts.push('complimentary on prepaid online orders');
  if (freeThresh > 0) freeParts.push(`free on domestic orders of Rs. ${freeThresh.toLocaleString('en-PK')} or more`);
  const freeNote = freeParts.length ? freeParts.join('; ') : 'standard flat courier rate applies';
  const codEnabled = sp.cod_enabled !== false;
  const codText = codEnabled
    ? `Cash on Delivery is available on domestic Pakistan orders strictly below Rs. ${codCap.toLocaleString('en-PK')}.`
    : 'Cash on Delivery is currently disabled; orders must be completed via prepaid online or configured bank methods.';

  return {
    BRAND_NAME: escHtml(brand.brand_name || 'Needle Touch'),
    SUPPORT_EMAIL: escHtml(brand.email || 'concierge@needletouch.pk'),
    SUPPORT_PHONE: escHtml(brand.phone_calls || '+92 300 000 4121'),
    SUPPORT_WHATSAPP: escHtml(`+${brand.whatsapp || '923000004120'}`),
    STUDIO_ADDRESS: escHtml(brand.address || '18-B Gulberg III, MM Alam Road, Lahore, Pakistan'),
    LOCAL_DELIVERY_WINDOW: escHtml(sp.delivery_window_local || '2–5 working days'),
    INTL_DELIVERY_WINDOW: escHtml(sp.international_delivery_window || '5–7 working days'),
    DOMESTIC_SHIPPING_FEE: domFee.toLocaleString('en-PK'),
    INTL_SHIPPING_FEE: intlFee.toLocaleString('en-PK'),
    FREE_SHIPPING_THRESHOLD: freeThresh > 0 ? `Rs. ${freeThresh.toLocaleString('en-PK')}` : 'None configured',
    FREE_SHIPPING_NOTE: escHtml(freeNote),
    FREE_SHIPPING_RULE: freeParts.length ? freeParts.join(' & ') : 'standard delivery charges apply',
    COD_MAX_PKR: codCap.toLocaleString('en-PK'),
    COD_STATUS_TEXT: escHtml(codText),
    EXCHANGE_WINDOW_DAYS: String(sp.exchange_window_days ?? 7),
    DAMAGED_REPORT_HOURS: String(sp.damaged_report_hours ?? 48),
    CANCELLATION_WINDOW_HOURS: String(sp.cancellation_window_hours ?? 12),
    REFUND_PROCESSING_DAYS: String(sp.refund_processing_days ?? 7)
  };
}

function resolveStoreTokens(str, sp = {}, brand = {}) {
  const s = String(str ?? '');
  if (!s.includes('{{')) return s;
  const map = buildTokenValues(sp, brand);
  return s.replace(/\{\{([A-Z0-9_]+)\}\}/g, (m, k) => (k in map ? map[k] : m));
}

function resolvePageContentTokens(contentObj, sp, brand) {
  const c = contentObj || {};
  return {
    ...c,
    intro: resolveStoreTokens(c.intro || '', sp, brand),
    sections: (c.sections || []).map((sec) => ({
      ...sec,
      heading: resolveStoreTokens(sec.heading || '', sp, brand),
      body: resolveStoreTokens(sec.body || '', sp, brand)
    }))
  };
}

function syncPolicyDraftsOnBusinessChange(sp, brand, actorEmail, approveNow = false) {
  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  const handles = ['shipping-policy', 'exchange-return-policy', 'payment-policy', 'terms-conditions'];
  const syncedHandles = [];
  for (const h of handles) {
    const row = db.prepare('SELECT * FROM pages WHERE handle = ?').get(h);
    const tpl = DEFAULT_POLICY_TEMPLATES[h];
    if (!row || !tpl) continue;
    const resolved = resolvePageContentTokens({ intro: tpl.intro, sections: tpl.sections }, sp, brand);
    const json = JSON.stringify(resolved);
    db.prepare('INSERT INTO page_revisions (page_handle, snapshot_json, note, actor_email, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(h, row.published_json, approveNow ? 'Approved policy sync snapshot' : 'Policy sync staged draft', actorEmail || 'system', now);
    if (approveNow) {
      db.prepare(`
        UPDATE pages SET title=?, last_updated=?, draft_json=?, published_json=?, status='published', updated_at=? WHERE handle=?
      `).run(tpl.title, today, json, json, now, h);
    } else {
      db.prepare(`
        UPDATE pages SET draft_json=?, last_updated=?, status='review_required', updated_at=? WHERE handle=?
      `).run(json, today, now, h);
    }
    syncedHandles.push(h);
  }
  return syncedHandles;
}

/* ============================================================================
   MAGIC-BYTE IMAGE SIGNATURE CHECK (No extension-only trust, no SVG scripts)
   ============================================================================ */
function detectImageMagic(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'jpeg';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  if (buf.subarray(0, 4).toString('ascii') === 'GIF8') return 'gif';
  return null;
}

/* ============================================================================
   STOREFRONT DATA & AUTHORITATIVE CART / PRICING ENGINE
   ============================================================================ */
function getAllActiveCollectionsAndProducts() {
  const brand = getPublishedConfig('brand');
  const sizeCharts = getAllSizeCharts();
  const chartByCode = new Map(sizeCharts.map((sc) => [sc.code, sc]));
  const prodRows = db.prepare("SELECT * FROM products WHERE status = 'active' ORDER BY id ASC").all();
  const products = prodRows.map((row) => {
    const media = JSON.parse(row.media_json || '[]');
    const variantsRaw = JSON.parse(row.variants_json || '[]');
    const collections = JSON.parse(row.collections_json || '[]');
    const tags = JSON.parse(row.tags_json || '[]');
    const fabricBreakdown = JSON.parse(row.fabric_breakdown_json || '[]');
    const images = media.map((m) => m.url);
    const variants = variantsRaw.map((v) => ({
      ...v,
      price: (Number(v.price) || 0) * 100,
      compare_at_price: v.compare_at_price ? Number(v.compare_at_price) * 100 : null,
      featured_image: v.image_url ? { src: v.image_url } : null
    }));
    const firstAvail = variants.find((v) => v.available) || variants[0] || {};
    const matchedSizeChart = (row.size_chart_code && chartByCode.get(row.size_chart_code))
      || sizeCharts.find((sc) => (sc.assigned_collections || []).some((ch) => collections.includes(ch)))
      || null;
    const effectiveChartCode = row.size_chart_code || (matchedSizeChart ? matchedSizeChart.code : null);
    return {
      id: row.id,
      handle: row.handle,
      title: row.title,
      url: `/products/${row.handle}`,
      vendor: row.vendor || brand.brand_name || 'Needle Touch',
      type: row.product_type,
      description: row.description,
      tags: [...collections, ...tags],
      price: (Number(row.price) || 0) * 100,
      compare_at_price: row.compare_at_price ? Number(row.compare_at_price) * 100 : null,
      available: Boolean(row.available) && variants.some((v) => v.available),
      gift_card: Boolean(row.is_gift_card),
      featured_image: images[0] || '/assets/prod-neelum-1.webp',
      images,
      variants,
      has_only_default_variant: variants.length <= 1 && variants[0]?.title === 'Unstitched',
      options_with_values: [{ name: row.is_gift_card ? 'Denomination' : 'Size', values: variants.map((v) => v.option1) }],
      selected_or_first_available_variant: firstAvail,
      size_chart: Boolean(row.is_gift_card) ? null : matchedSizeChart,
      metafields: {
        needle_touch: {
          pieces: row.pieces,
          piece_count: row.piece_count,
          fabric: row.fabric,
          work_type: row.work_type,
          color: row.color,
          color_hex: row.color_hex,
          fabric_breakdown: fabricBreakdown,
          size_chart_code: Boolean(row.is_gift_card) ? null : effectiveChartCode
        }
      }
    };
  });

  const colRows = db.prepare('SELECT * FROM collections WHERE visible = 1 ORDER BY sort_order ASC').all();
  const collections = {};
  for (const c of colRows) {
    const prods = c.handle === 'all' ? products : products.filter((p) => p.tags.includes(c.handle));
    collections[c.handle] = {
      id: c.handle,
      handle: c.handle,
      title: c.title,
      description: c.description,
      url: `/collections/${c.handle}`,
      featured_image: c.banner_image || null,
      is_fabric: Boolean(c.is_fabric),
      fabric_season: c.fabric_season,
      fabric_tagline: c.fabric_tagline,
      show_in_fabric_nav: Boolean(c.show_in_fabric_nav),
      products: prods
    };
  }
  return { products, collections, colRows };
}

// Per-browser isolated session carts (SQLite-backed + AsyncLocalStorage; zero cross-customer leakage & serverless-safe)
const reqCartStore = new AsyncLocalStorage();
const sessionCarts = new Map();

function createEmptyCart(sid = '') {
  const cart = { items: [], note: '', discount_code: '', item_count: 0, total_price: 0, currency: { iso_code: 'PKR' } };
  if (sid) Object.defineProperty(cart, '_sid', { value: sid, enumerable: false, configurable: true, writable: true });
  return cart;
}

function persistCartSession(cart) {
  const sid = cart && cart._sid;
  if (!sid || !/^[a-f0-9]{32}$/.test(sid)) return;
  const serialized = JSON.stringify({
    items: (cart.items || []).map((it) => ({ variant_id: Number(it.variant_id), quantity: Number(it.quantity) || 1 })),
    note: String(cart.note || ''),
    discount_code: String(cart.discount_code || '')
  });
  db.prepare('INSERT OR REPLACE INTO cart_sessions (sid, cart_json, updated_at) VALUES (?, ?, ?)')
    .run(sid, serialized, Date.now());
}

function getCartForReq(req, res) {
  const cookieHeader = String(req?.headers?.cookie || '');
  const pair = cookieHeader.split(';').map((s) => s.trim()).find((s) => s.startsWith('nt_cart_sid='));
  let sid = pair ? decodeURIComponent(pair.slice('nt_cart_sid='.length)) : '';
  if (!/^[a-f0-9]{32}$/.test(sid)) {
    sid = crypto.randomBytes(16).toString('hex');
    if (res && typeof res.append === 'function') {
      const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
      res.append('Set-Cookie', `nt_cart_sid=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800${isHttps ? '; Secure' : ''}`);
    }
  }
  if (!sessionCarts.has(sid)) {
    if (sessionCarts.size > 2000) {
      const oldestKey = sessionCarts.keys().next().value;
      if (oldestKey) sessionCarts.delete(oldestKey);
    }
    const cart = createEmptyCart(sid);
    try {
      const row = db.prepare('SELECT cart_json FROM cart_sessions WHERE sid = ?').get(sid);
      if (row && row.cart_json) {
        const parsed = JSON.parse(row.cart_json);
        if (Array.isArray(parsed.items)) cart.items = parsed.items;
        if (typeof parsed.note === 'string') cart.note = parsed.note;
        if (typeof parsed.discount_code === 'string') cart.discount_code = parsed.discount_code;
      }
    } catch {
      // Ignore malformed persisted cart row and reset cleanly
    }
    sessionCarts.set(sid, cart);
  }
  const active = sessionCarts.get(sid);
  if (!active._sid) {
    Object.defineProperty(active, '_sid', { value: sid, enumerable: false, configurable: true, writable: true });
  }
  return active;
}

function getActiveCart() {
  return reqCartStore.getStore() || createEmptyCart();
}

function recalcAuthoritativeCart(cart = getActiveCart()) {
  const { products } = getAllActiveCollectionsAndProducts();
  const verifiedItems = [];
  for (const it of cart.items) {
    let foundProd = null;
    let foundVar = null;
    for (const p of products) {
      const v = p.variants.find((x) => x.id === Number(it.variant_id));
      if (v) { foundProd = p; foundVar = v; break; }
    }
    if (!foundVar || !foundVar.available) continue;
    const maxQty = Math.min(20, Number(foundVar.inventory ?? 20));
    const qty = Math.max(1, Math.min(maxQty, Number(it.quantity) || 1));
    verifiedItems.push({
      id: foundVar.id,
      variant_id: foundVar.id,
      product_id: foundProd.id,
      product_title: foundProd.title,
      variant_title: foundVar.option1,
      sku: foundVar.sku,
      url: foundProd.url,
      image: foundVar.featured_image?.src || foundProd.featured_image,
      quantity: qty,
      final_price: foundVar.price,
      final_line_price: foundVar.price * qty,
      product: { has_only_default_variant: foundProd.has_only_default_variant, variants: foundProd.variants }
    });
  }
  cart.items = verifiedItems;
  cart.item_count = cart.items.reduce((sum, it) => sum + it.quantity, 0);
  cart.total_price = cart.items.reduce((sum, it) => sum + it.final_line_price, 0);
  persistCartSession(cart);
  return cart;
}

function getNotificationStatusSummary() {
  const shCfg = shopifyClient.getShopifyConfig();
  return {
    shopify_customer_email: shCfg.hasAdmin ? 'configured' : 'not_configured',
    staff_email_smtp: (shCfg.hasAdmin || Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS)) ? 'configured' : 'not_configured',
    whatsapp_business_api: (process.env.WHATSAPP_API_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID) ? 'configured' : 'not_configured',
    courier_api: (process.env.COURIER_API_URL && process.env.COURIER_API_KEY) ? 'configured' : 'manual_only'
  };
}

function recordNotificationLog({ orderNumber, eventKey, channel, recipient = '', status = 'not_configured', detail = '', dedupKey }) {
  const now = new Date().toISOString();
  const info = db.prepare(`
    INSERT OR IGNORE INTO order_notifications (order_number, event_key, channel, recipient, status, detail, dedup_key, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(orderNumber, eventKey, channel, recipient, status, String(detail || '').slice(0, 280), dedupKey, now);
  return info.changes > 0;
}

async function dispatchOrderNotifications({ orderNumber, customerEmail, customerPhone, totalAmount, financialStatus, paymentMethod, courierName = '', trackingNumber = '', trackingUrl = '', whatsappOptIn = false, eventType = 'order_confirmation', dedupSeed = '1', shopifySynced = false }) {
  const brand = getPublishedConfig('brand');
  const chStatus = getNotificationStatusSummary();

  // 1. Shopify Native Customer Email Notification (Order Confirmation or Shipping Confirmation)
  const shCustomerStatus = shopifySynced && chStatus.shopify_customer_email === 'configured' ? 'sent_via_shopify' : 'not_configured';
  recordNotificationLog({
    orderNumber,
    eventKey: eventType,
    channel: 'shopify_customer_email',
    recipient: customerEmail,
    status: shCustomerStatus,
    detail: shCustomerStatus === 'sent_via_shopify'
      ? `Dispatched natively by Shopify (${eventType})`
      : 'Requires live SHOPIFY_STORE_DOMAIN + SHOPIFY_ADMIN_ACCESS_TOKEN for native Shopify email delivery.',
    dedupKey: `${orderNumber}:${eventType}:shopify_email:${dedupSeed}`
  });

  // 2. Owner / Staff Order Notification
  const ownerEmail = brand.email || 'concierge@needletouch.pk';
  const staffStatus = chStatus.staff_email_smtp === 'configured' ? 'sent' : 'not_configured';
  recordNotificationLog({
    orderNumber,
    eventKey: eventType,
    channel: 'owner_staff_notification',
    recipient: ownerEmail,
    status: staffStatus,
    detail: staffStatus === 'sent'
      ? `Staff alert queued for ${ownerEmail} (${paymentMethod}, Rs. ${totalAmount})`
      : `In-app Admin alert logged; external SMTP/Shopify staff email requires SMTP_HOST or Shopify Admin config.`,
    dedupKey: `${orderNumber}:${eventType}:staff:${dedupSeed}`
  });

  // 3. WhatsApp Business API (Requires Opt-In + Official Token & Phone Number ID)
  let waStatus = 'not_configured';
  let waDetail = 'Requires WHATSAPP_API_TOKEN & WHATSAPP_PHONE_NUMBER_ID and approved template.';
  if (!whatsappOptIn) {
    waStatus = 'skipped_no_optin';
    waDetail = 'Customer did not opt in to WhatsApp updates at checkout.';
  } else if (chStatus.whatsapp_business_api === 'configured') {
    try {
      const cleanPhone = String(customerPhone || '').replace(/[^\d]/g, '').replace(/^03/, '923');
      const r = await fetch(`https://graph.facebook.com/v20.0/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.WHATSAPP_API_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: cleanPhone,
          type: 'template',
          template: { name: eventType === 'shipping_update' ? 'order_shipped' : 'order_confirmed', language: { code: 'en' } }
        })
      });
      waStatus = r.ok ? 'sent' : 'failed';
      waDetail = r.ok ? `WhatsApp API status ${r.status}` : `WhatsApp API error ${r.status}`;
    } catch (err) {
      waStatus = 'failed';
      waDetail = err.message;
    }
  }
  recordNotificationLog({
    orderNumber,
    eventKey: eventType,
    channel: 'whatsapp_business_api',
    recipient: whatsappOptIn ? (customerPhone || customerEmail) : '',
    status: waStatus,
    detail: waDetail,
    dedupKey: `${orderNumber}:${eventType}:wa:${dedupSeed}`
  });

  if (courierName || trackingNumber) {
    recordNotificationLog({
      orderNumber,
      eventKey: 'tracking_sync',
      channel: 'courier_tracking',
      recipient: customerEmail,
      status: trackingNumber ? 'recorded' : 'not_configured',
      detail: `${courierName || 'Courier'} #${trackingNumber}${trackingUrl ? ' (' + trackingUrl + ')' : ''}`,
      dedupKey: `${orderNumber}:${eventType}:track:${dedupSeed}`
    });
  }
}

function getPaymentSecrets() {
  const row = db.prepare("SELECT published_json FROM site_config WHERE key = 'payment_secrets'").get();
  const stored = row ? JSON.parse(row.published_json || '{}') : {};
  return {
    jazzcash_password: (process.env.JAZZCASH_PASSWORD || stored.jazzcash_password || '').trim(),
    jazzcash_integrity_salt: (process.env.JAZZCASH_INTEGRITY_SALT || stored.jazzcash_integrity_salt || '').trim(),
    card_api_secret: (process.env.CARD_GATEWAY_SECRET || stored.card_api_secret || '').trim()
  };
}

function getMaskedPaymentStatus() {
  const sp = getPublishedConfig('shipping_payments');
  const sec = getPaymentSecrets();
  const jc = sp.jazzcash || {};
  const card = sp.card || {};
  const man = sp.manual_transfer || {};
  const jcMerchant = (process.env.JAZZCASH_MERCHANT_ID || jc.merchant_id || '').trim();
  const jcReady = Boolean(jc.enabled && jcMerchant && sec.jazzcash_password && sec.jazzcash_integrity_salt);
  const shCfg = shopifyClient.getShopifyConfig();
  const cardReady = Boolean(card.enabled && ((card.provider === 'shopify_native' && shCfg.hasAdmin) || (card.merchant_id && sec.card_api_secret)));
  const manualReady = Boolean(man.enabled && man.bank_name && man.account_title && man.account_number);
  return {
    shipping_payments: {
      ...sp,
      jazzcash: { ...jc, merchant_id: jcMerchant ? `***${jcMerchant.slice(-4)}` : '', configured: jcReady },
      card: { ...card, merchant_id: card.merchant_id ? `***${String(card.merchant_id).slice(-4)}` : '', configured: cardReady }
    },
    secretsPresent: {
      has_jazzcash_password: Boolean(sec.jazzcash_password),
      has_jazzcash_integrity_salt: Boolean(sec.jazzcash_integrity_salt),
      has_card_api_secret: Boolean(sec.card_api_secret)
    },
    providerReadiness: {
      cod: sp.cod_enabled !== false ? 'active' : 'disabled',
      jazzcash: jcReady ? 'active' : (jc.enabled ? 'requires_merchant_credentials' : 'disabled'),
      card: cardReady ? 'active' : (card.enabled ? 'requires_shopify_or_merchant_credentials' : 'disabled'),
      manual_transfer: manualReady ? 'active' : (man.enabled ? 'incomplete_bank_details' : 'disabled')
    }
  };
}

function computeJazzCashSecureHash(fieldsObj, integritySalt) {
  const keys = Object.keys(fieldsObj)
    .filter((k) => k !== 'pp_SecureHash' && fieldsObj[k] !== undefined && fieldsObj[k] !== null && String(fieldsObj[k]) !== '')
    .sort();
  const joined = `${integritySalt}&${keys.map((k) => String(fieldsObj[k])).join('&')}`;
  return crypto.createHmac('sha256', integritySalt).update(joined).digest('hex').toUpperCase();
}

function getOrIssueCustomerCsrf(req, res) {
  const existing = (req.headers.cookie || '').split(';').map((s) => s.trim()).find((s) => s.startsWith('nt_cust_csrf='));
  if (existing) return decodeURIComponent(existing.slice('nt_cust_csrf='.length));
  const tok = crypto.randomBytes(24).toString('hex');
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.append('Set-Cookie', `nt_cust_csrf=${encodeURIComponent(tok)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=7200${isHttps ? '; Secure' : ''}`);
  return tok;
}

function verifyCustomerCsrf(req) {
  const cookiePair = (req.headers.cookie || '').split(';').map((s) => s.trim()).find((s) => s.startsWith('nt_cust_csrf='));
  const expected = cookiePair ? decodeURIComponent(cookiePair.slice('nt_cust_csrf='.length)) : '';
  const sent = String(req.body?.csrf_token || req.headers['x-csrf-token'] || '');
  if (!expected || !sent || expected.length !== sent.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sent));
}

function calculateServerOrderQuote({ discountCode = '', shippingMethod = 'standard', country = 'Pakistan', paymentMethod = 'cod' }) {
  const activeCart = recalcAuthoritativeCart();
  const sp = getPublishedConfig('shipping_payments');
  const subtotalPkr = Math.round(activeCart.total_price / 100);
  const cleanCode = String(discountCode || activeCart.discount_code || '').trim().toUpperCase();

  let appliedCode = '';
  let discountAmount = 0;
  let discountLabel = '';
  let discountError = '';

  if (cleanCode) {
    const rule = DISCOUNTS[cleanCode];
    if (!rule || rule.type !== 'percent') {
      discountError = 'Discount code is invalid or expired.';
    } else if (subtotalPkr < (rule.min_subtotal || 0)) {
      discountError = `Code ${cleanCode} requires a minimum bag subtotal of Rs. ${(rule.min_subtotal || 0).toLocaleString('en-PK')}.`;
    } else {
      appliedCode = cleanCode;
      const rawDisc = Math.round(subtotalPkr * (Number(rule.value) / 100));
      discountAmount = Math.min(rawDisc, rule.max_discount || subtotalPkr, Math.max(0, subtotalPkr - 1));
      discountLabel = rule.label || `${rule.value}% Discount`;
    }
  }

  const afterDiscount = Math.max(0, subtotalPkr - discountAmount);
  const stdFee = Number(sp.standard_shipping_fee ?? 150);
  const intlFee = Number(sp.international_shipping_fee ?? 3500);
  const freeThresh = Number(sp.free_shipping_threshold_pkr ?? 0);
  const isPrepaid = ['prepaid', 'jazzcash', 'card', 'manual_transfer'].includes(paymentMethod) || shippingMethod === 'prepaid_free';
  let shippingAmount = 0;
  if (subtotalPkr > 0) {
    if (country !== 'Pakistan') {
      shippingAmount = intlFee;
    } else if ((isPrepaid && sp.prepaid_free_shipping) || (freeThresh > 0 && afterDiscount >= freeThresh)) {
      shippingAmount = 0;
    } else {
      shippingAmount = stdFee;
    }
  }

  const totalAmount = afterDiscount + shippingAmount;
  const codCap = Number(sp.cod_max_order_pkr || 30000);
  const codAllowed = Boolean(sp.cod_enabled !== false && country === 'Pakistan' && totalAmount > 0 && totalAmount < codCap);

  return {
    items: activeCart.items,
    subtotalPkr,
    appliedCode,
    discountAmount,
    discountLabel,
    discountError,
    shippingAmount,
    totalAmount,
    codAllowed,
    codCap
  };
}

/* ============================================================================
   CUSTOMER STOREFRONT SIGNED COOKIE (No Local CRM Duplication)
   ============================================================================ */
function signCustomerCookie(payload) {
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_HMAC_KEY).update(b64).digest('base64url');
  return `${b64}.${sig}`;
}

function readCustomerCookie(req, cookieName = 'nt_cust_session') {
  const header = req.headers.cookie || '';
  const found = header.split(';').map((s) => s.trim()).find((s) => s.startsWith(`${cookieName}=`));
  if (!found) return null;
  const val = decodeURIComponent(found.slice(cookieName.length + 1));
  const [b64, sig] = val.split('.');
  if (!b64 || !sig) return null;
  const expected = crypto.createHmac('sha256', SESSION_HMAC_KEY).update(b64).digest('base64url');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const data = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
    if (data.exp && data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

/* ============================================================================
   LIQUID ENGINE SETUP
   ============================================================================ */
const engine = new Liquid({
  root: [THEME_DIR, path.join(THEME_DIR, 'snippets'), path.join(THEME_DIR, 'sections')],
  extname: '.liquid',
  strictFilters: false,
  strictVariables: false
});

function lookupLocale(key, params = {}) {
  const parts = String(key).split('.');
  let cur = locales;
  for (const p of parts) {
    if (cur && typeof cur === 'object' && p in cur) cur = cur[p];
    else return key;
  }
  if (typeof cur !== 'string') return key;
  return cur.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => (name in params ? params[name] : ''));
}

engine.registerFilter('asset_url', (v) => `/assets/${v}`);
engine.registerFilter('stylesheet_tag', (url) => `<link rel="stylesheet" href="${url}">`);
engine.registerFilter('image_url', (v) => (!v ? '/assets/prod-neelum-1.webp' : (String(v).startsWith('/') ? v : `/assets/${v}`)));
engine.registerFilter('money_without_trailing_zeros', (cents) => 'Rs. ' + Math.round((Number(cents) || 0) / 100).toLocaleString('en-PK'));
engine.registerFilter('t', (key, ...args) => {
  const params = {};
  if (args && args.length) {
    for (const a of args) if (Array.isArray(a) && a.length >= 2) params[a[0]] = a[1];
  }
  return lookupLocale(key, params);
});
engine.registerFilter('json', (v) => JSON.stringify(v));
engine.registerFilter('url_encode', (v) => encodeURIComponent(String(v || '')));
engine.registerFilter('newline_to_br', (v) => String(v || '').replace(/\n/g, '<br>'));
engine.registerFilter('strip_html', (v) => String(v || '').replace(/<[^>]+>/g, ''));
engine.registerFilter('escape', (v) => escHtml(v));
engine.registerFilter('format_code', (v) => String(v || '').replace(/(.{4})/g, '$1 ').trim());

engine.registerTag('schema', {
  parse(tagToken, remainTokens) {
    const stream = this.liquid.parser.parseStream(remainTokens);
    stream.on('tag:endschema', () => stream.stop());
    stream.on('end', () => { throw new Error('endschema not found'); });
    stream.start();
  },
  render() { return ''; }
});
engine.registerTag('form', {
  parse(tagToken, remainTokens) {
    this.formType = tagToken.args.replace(/['"]/g, '').trim();
    this.templates = [];
    const stream = this.liquid.parser.parseStream(remainTokens);
    stream.on('tag:endform', () => stream.stop());
    stream.on('template', (tpl) => this.templates.push(tpl));
    stream.on('end', () => { throw new Error('endform not found'); });
    stream.start();
  },
  * render(ctx, emitter) {
    const action = this.formType === 'create_customer' ? '/account/register' : this.formType === 'contact' ? '/contact' : '/account/login';
    emitter.write(`<form method="post" action="${action}">`);
    yield this.liquid.renderer.renderTemplates(this.templates, ctx, emitter);
    emitter.write('</form>');
  }
});
engine.registerTag('layout', { parse() {}, render() { return ''; } });

async function renderSectionByType(sectionType, sectionConfig, baseCtx) {
  const secPath = path.join(THEME_DIR, 'sections', `${sectionType}.liquid`);
  if (!fs.existsSync(secPath)) return '';
  const raw = fs.readFileSync(secPath, 'utf8');
  const defaultSettings = {};
  const schemaMatch = raw.match(/\{%-?\s*schema\s*-?%\}([\s\S]*?)\{%-?\s*endschema\s*-?%\}/);
  if (schemaMatch) {
    try {
      const schemaObj = JSON.parse(schemaMatch[1]);
      for (const s of (schemaObj.settings || [])) if (s.id && 'default' in s) defaultSettings[s.id] = s.default;
    } catch {}
  }
  const blocksObj = sectionConfig.blocks || {};
  const blockOrder = sectionConfig.block_order || Object.keys(blocksObj);
  const blocks = blockOrder.map((bk) => ({
    id: bk, type: blocksObj[bk]?.type, settings: blocksObj[bk]?.settings || {}, shopify_attributes: `data-block-id="${bk}"`
  }));
  return engine.parseAndRender(raw, {
    ...baseCtx,
    section: { id: sectionType, settings: { ...defaultSettings, ...(sectionConfig.settings || {}) }, blocks }
  });
}

engine.registerTag('section', {
  parse(tagToken) { this.secName = tagToken.args.replace(/['"]/g, '').trim(); },
  * render(ctx) { return yield renderSectionByType(this.secName, {}, ctx.getAll()); }
});
engine.registerTag('sections', {
  parse(tagToken) { this.groupName = tagToken.args.replace(/['"]/g, '').trim(); },
  * render(ctx) {
    const groupPath = path.join(THEME_DIR, 'sections', `${this.groupName}.json`);
    if (!fs.existsSync(groupPath)) return '';
    const groupJson = JSON.parse(fs.readFileSync(groupPath, 'utf8'));
    const order = groupJson.order || Object.keys(groupJson.sections || {});
    let out = '';
    for (const key of order) {
      const cfg = groupJson.sections[key];
      if (cfg) out += yield renderSectionByType(cfg.type, cfg, ctx.getAll());
    }
    return out;
  }
});

async function renderTemplate(templateRel, extraCtx = {}, previewDraft = false) {
  const tplPath = path.join(THEME_DIR, 'templates', templateRel);
  const tplJson = templateRel === 'index.json'
    ? getPublishedConfig('homepage', previewDraft)
    : JSON.parse(fs.readFileSync(tplPath, 'utf8'));
  const brand = getPublishedConfig('brand', previewDraft);
  const nav = getPublishedConfig('navigation', previewDraft);
  const seo = getPublishedConfig('seo', previewDraft);
  const shippingPayments = getPublishedConfig('shipping_payments', previewDraft);
  const shopData = getAllActiveCollectionsAndProducts();
  const activeCart = recalcAuthoritativeCart();

  const storeReviews = db.prepare(`
    SELECT id, product_handle, author_name, rating, title, body, verified_purchase, created_at
    FROM reviews WHERE status = 'approved' AND (product_handle IS NULL OR product_handle = '')
    ORDER BY id DESC LIMIT 12
  `).all();

  const ownerIgUser = String(brand.instagram_username || '').trim().replace(/^@/, '').replace(/[^a-zA-Z0-9._]/g, '');
  const ownerIgUrl = ownerIgUser
    ? `https://www.instagram.com/${ownerIgUser}/`
    : (validateSafeHttpUrl(brand.instagram_url) || '');

  const allSizeCharts = getAllSizeCharts();
  const faqRows = db.prepare('SELECT * FROM faqs WHERE visible = 1 ORDER BY sort_order ASC, id ASC').all();
  const faqsList = faqRows.map((f) => ({
    id: f.id,
    category: f.category,
    question: resolveStoreTokens(f.question, shippingPayments, brand),
    answer: resolveStoreTokens(f.answer, shippingPayments, brand),
    show_on_pdp: Boolean(f.show_on_pdp),
    sort_order: f.sort_order
  }));
  const faqCategories = ['All', ...Array.from(new Set(['Orders', 'Delivery', 'Payments', 'Size Guide', 'Returns', 'Exchanges', ...faqsList.map((f) => f.category)]))];

  const domFee = Number(shippingPayments.standard_shipping_fee ?? 150);
  const intlFee = Number(shippingPayments.international_shipping_fee ?? 3500);
  const freeThresh = Number(shippingPayments.free_shipping_threshold_pkr ?? 0);
  const freeLabelParts = [];
  if (shippingPayments.prepaid_free_shipping) freeLabelParts.push('free if paid online');
  if (freeThresh > 0) freeLabelParts.push(`free over Rs. ${freeThresh.toLocaleString('en-PK')}`);

  const mergedSettings = {
    ...baseSettings,
    brand_name: brand.brand_name || 'Needle Touch',
    website_name: brand.website_name || brand.brand_name || 'Needle Touch',
    footer_about_text: brand.footer_about_text ?? 'Needle Touch crafts refined womenswear defined by thoughtful design, expressive fabrics, and a considered client experience.',
    atelier_address: brand.address || baseSettings.atelier_address || '18-B Gulberg III, MM Alam Road, Lahore, Pakistan',
    logo_light: brand.logo_light || '',
    logo_dark: brand.logo_dark || '',
    favicon: brand.favicon || '',
    color_accent_sand: brand.secondary_color || baseSettings.color_accent_sand,
    color_surface_warm: brand.warm_surface || baseSettings.color_surface_warm,
    enable_whatsapp_button: brand.enable_whatsapp_button !== false,
    whatsapp_number: brand.whatsapp || baseSettings.whatsapp_number,
    whatsapp_label: brand.whatsapp_label || 'Chat with us',
    phone_calls: brand.phone_calls || baseSettings.phone_calls,
    support_email: brand.email || baseSettings.support_email,
    developer_attribution: 'Developed by Ali Hamza',
    developer_instagram_username: 'itx._.mian.ali',
    developer_instagram_url: 'https://www.instagram.com/itx._.mian.ali/',
    instagram_username: ownerIgUser,
    instagram_url: ownerIgUrl,
    facebook_url: validateSafeHttpUrl(brand.facebook_url) || '',
    tiktok_url: validateSafeHttpUrl(brand.tiktok_url) || '',
    pinterest_url: validateSafeHttpUrl(brand.pinterest_url) || '',
    youtube_url: validateSafeHttpUrl(brand.youtube_url) || '',
    domestic_shipping_fee: domFee,
    intl_shipping_fee: intlFee,
    free_shipping_threshold_pkr: freeThresh,
    shipping_rate_label: freeLabelParts.length
      ? `Rs. ${domFee.toLocaleString('en-PK')} delivery (${freeLabelParts.join(', ')})`
      : `Rs. ${domFee.toLocaleString('en-PK')} standard delivery`,
    local_delivery_window: shippingPayments.delivery_window_local || '2–5 working days',
    intl_delivery_window: shippingPayments.international_delivery_window || '5–7 working days',
    intl_shipping_label: `International DHL Express: Rs. ${intlFee.toLocaleString('en-PK')} (${shippingPayments.international_delivery_window || '5–7 working days'})`,
    cod_limit_note: shippingPayments.cod_enabled !== false
      ? `Cash on delivery (local orders below Rs. ${Number(shippingPayments.cod_max_order_pkr || 30000).toLocaleString('en-PK')})`
      : 'Prepaid checkout only (Cash on delivery disabled)',
    exchange_policy_label: `${Number(shippingPayments.exchange_window_days ?? 7)}-working-day exchange policy`
  };

  const siteTitle = brand.website_name || brand.brand_name || 'Needle Touch';
  const pageRows = db.prepare('SELECT handle, title FROM pages WHERE visible = 1').all();
  const pagesMap = {};
  for (const pr of pageRows) {
    pagesMap[pr.handle] = { handle: pr.handle, title: pr.title, url: `/pages/${pr.handle}` };
  }
  const baseCtx = {
    shop: { name: siteTitle, url: `http://localhost:${PORT}`, description: brand.tagline || '', standalone_runtime: true },
    pages: pagesMap,
    store_reviews: storeReviews,
    all_size_charts: allSizeCharts,
    faqs_list: faqsList,
    faq_categories: faqCategories,
    pdp_faqs: faqsList.filter((f) => f.show_on_pdp),
    request: { locale: { iso_code: 'en' } },
    current_page: 1,
    current_tags: null,
    canonical_url: `http://localhost:${PORT}/`,
    page_description: seo.default_description || brand.tagline || '',
    routes: {
      root_url: '/',
      collections_url: '/collections',
      all_products_collection_url: '/collections/all',
      cart_url: '/cart',
      cart_add_url: '/cart/add.js',
      cart_change_url: '/cart/change.js',
      cart_update_url: '/cart/update.js',
      search_url: '/search',
      account_url: '/account',
      account_login_url: '/account/login',
      account_register_url: '/account/register',
      account_logout_url: '/account/logout'
    },
    settings: mergedSettings,
    linklists: nav,
    collections: shopData.collections,
    cart: activeCart,
    template: { name: templateRel.split('/')[0].split('.')[0], suffix: templateRel.includes('.') ? templateRel.split('.')[1] : '' },
    content_for_header: '',
    ...extraCtx
  };

  engine.options.globals = { settings: mergedSettings };

  let bodyHtml = '';
  const order = tplJson.order || Object.keys(tplJson.sections || {});
  for (const key of order) {
    const secCfg = tplJson.sections[key];
    if (secCfg) bodyHtml += await renderSectionByType(secCfg.type, secCfg, baseCtx);
  }
  const layoutRaw = fs.readFileSync(path.join(THEME_DIR, 'layout', 'theme.liquid'), 'utf8');
  return engine.parseAndRender(layoutRaw, { ...baseCtx, content_for_layout: bodyHtml });
}

/* ============================================================================
   EXPRESS APP + SECURITY HEADERS + RAW WEBHOOK VERIFICATION
   ============================================================================ */
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// HTTP Security Headers (Phase 9)
app.use((req, res, next) => {
  const isAdminPath = req.path.startsWith('/admin') || req.path.startsWith('/api/admin');
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('X-Frame-Options', isAdminPath ? 'DENY' : 'SAMEORIGIN');

  if (isHttps) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  const csp = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: https:",
    "connect-src 'self'",
    "form-action 'self' https://shopify.com https://*.myshopify.com https://sandbox.jazzcash.com.pk https://payments.jazzcash.com.pk",
    "object-src 'none'",
    "base-uri 'self'",
    isAdminPath ? "frame-ancestors 'none'" : "frame-ancestors 'self'"
  ].join('; ');
  res.setHeader('Content-Security-Policy', csp);
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');

  // Strict explicit-origin CORS (zero wildcard on API/admin)
  const origin = req.headers.origin;
  const hostOrigin = req.headers.host ? `${isHttps ? 'https' : 'http'}://${req.headers.host}` : '';
  const allowlist = (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (origin && (origin === hostOrigin || origin === `http://localhost:${PORT}` || allowlist.includes(origin))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  const shouldScopeCart = !isAdminPath && !req.path.startsWith('/assets/') && !req.path.startsWith('/admin-assets/') && !req.path.startsWith('/api/webhooks/') && req.path !== '/healthz';
  if (shouldScopeCart) {
    return reqCartStore.run(getCartForReq(req, res), next);
  }
  next();
});

app.get('/healthz', (req, res) => {
  res.json({
    ok: true,
    service: 'needle-touch',
    runtime: IS_SERVERLESS ? 'serverless' : 'node',
    ephemeralStorage: IS_EPHEMERAL_STORAGE
  });
});

// Shopify Authenticated Webhook Endpoint (Phase 7) — MUST read raw body BEFORE express.json()
app.post('/api/webhooks/shopify', express.raw({ type: 'application/json', limit: '2mb' }), (req, res) => {
  const ip = getClientIp(req);
  const hmac = req.headers['x-shopify-hmac-sha256'];
  const shopDomain = req.headers['x-shopify-shop-domain'];
  const deliveryId = String(req.headers['x-shopify-webhook-id'] || '').trim();
  const topic = String(req.headers['x-shopify-topic'] || '').trim();

  if (!shopifyClient.getShopifyConfig().hasWebhookSecret) {
    return res.status(503).json({ ok: false, error: 'Webhook verification secret not configured on server.' });
  }
  if (!shopifyClient.isAuthorizedShopDomain(shopDomain)) {
    recordSecurityAlert(db, 'high', 'webhook_forgery', `Rejected webhook from unauthorized shop domain: ${shopDomain || 'missing'}`, '', ip, topic);
    return res.status(401).json({ ok: false, error: 'Unauthorized shop domain.' });
  }
  if (!shopifyClient.verifyShopifyWebhookHmac(req.body, hmac)) {
    recordSecurityAlert(db, 'high', 'webhook_hmac_invalid', `Rejected Shopify webhook with invalid HMAC for topic "${topic}"`, '', ip, deliveryId);
    return res.status(401).json({ ok: false, error: 'Invalid webhook HMAC signature.' });
  }

  const payloadHash = crypto.createHash('sha256').update(req.body).digest('hex');
  const dedupId = deliveryId || payloadHash;
  const already = db.prepare('SELECT delivery_id FROM webhook_deliveries WHERE delivery_id = ?').get(dedupId);
  if (already) {
    return res.status(200).json({ ok: true, deduplicated: true });
  }

  let payload = {};
  try {
    payload = JSON.parse(req.body.toString('utf8'));
  } catch {
    return res.status(400).json({ ok: false, error: 'Malformed JSON payload.' });
  }

  db.prepare('INSERT INTO webhook_deliveries (delivery_id, topic, shop_domain, status, payload_sha256, received_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(dedupId, topic, shopDomain, 'processed', payloadHash, new Date().toISOString());

  if (topic === 'orders/paid' && payload.name) {
    db.prepare(`
      UPDATE orders SET financial_status = 'paid', payment_verified = 1, shopify_order_id = ?
      WHERE order_number = ? OR shopify_order_id = ?
    `).run(String(payload.admin_graphql_api_id || payload.id || ''), payload.name, String(payload.id || ''));
    logAudit(db, 'shopify-webhook', 'webhook_order_paid', 'order', payload.name, { deliveryId: dedupId }, ip);
  } else if (['orders/fulfilled', 'fulfillments/create', 'fulfillments/update'].includes(topic)) {
    const fObj = payload.fulfillments?.[0] || payload;
    const courierName = String(fObj.tracking_company || '').trim();
    const trackingNumber = String(fObj.tracking_number || fObj.tracking_numbers?.[0] || '').trim();
    const trackingUrl = validateSafeHttpUrl(fObj.tracking_url || fObj.tracking_urls?.[0]) || '';
    const shipmentStatus = String(fObj.shipment_status || payload.fulfillment_status || 'shipped').trim().toLowerCase();
    const orderMatch = String(payload.name || payload.order_number || '');
    const shOrderId = String(payload.order_id || payload.admin_graphql_api_id || payload.id || '');
    const ord = db.prepare('SELECT * FROM orders WHERE order_number = ? OR shopify_order_id = ?').get(orderMatch, shOrderId);
    if (ord) {
      db.prepare(`
        UPDATE orders
        SET fulfillment_status = ?, courier_name = CASE WHEN ? != '' THEN ? ELSE courier_name END,
            tracking_number = CASE WHEN ? != '' THEN ? ELSE tracking_number END,
            tracking_url = CASE WHEN ? != '' THEN ? ELSE tracking_url END
        WHERE id = ?
      `).run(shipmentStatus, courierName, courierName, trackingNumber, trackingNumber, trackingUrl, trackingUrl, ord.id);
      dispatchOrderNotifications({
        orderNumber: ord.order_number,
        customerEmail: ord.customer_email,
        totalAmount: ord.total_amount,
        financialStatus: ord.financial_status,
        paymentMethod: ord.payment_method,
        courierName,
        trackingNumber,
        trackingUrl,
        whatsappOptIn: Boolean(ord.whatsapp_opt_in),
        eventType: 'shipping_update',
        dedupSeed: dedupId,
        shopifySynced: true
      }).catch(() => {});
      logAudit(db, 'shopify-webhook', 'webhook_fulfillment_sync', 'order', ord.order_number, { topic, shipmentStatus, courierName, trackingNumber, deliveryId: dedupId }, ip);
    }
  } else {
    logAudit(db, 'shopify-webhook', 'webhook_processed', 'webhook', dedupId, { topic, shopDomain }, ip);
  }

  res.status(200).json({ ok: true });
});

app.use(express.json({ limit: '4mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// Static Assets (Storefront assets + Admin assets — strictly separated)
app.use('/assets', express.static(THEME_ASSETS_DIR));
app.use('/assets', express.static(UPLOADS_DIR));
app.use('/admin-assets', express.static(path.join(ROOT, 'tools', 'admin-ui')));

// Memory-buffered Multer so magic bytes are verified BEFORE disk write (Phase 11)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!/\.(png|jpg|jpeg|webp|gif)$/i.test(file.originalname)) {
      return cb(new Error('Only PNG, JPG, JPEG, WEBP, GIF images allowed. SVG/executables rejected.'));
    }
    cb(null, true);
  }
});

/* ============================================================================
   1. PRIVATE ADMIN DASHBOARD, MFA, 6-ROLE RBAC & SECURITY APIs
   ============================================================================ */
app.get('/admin/login', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(ROOT, 'tools', 'admin-ui', 'login.html'));
});

app.get('/admin', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const sess = getSessionFromReq(req);
  if (!sess || !sess.mfaVerified) return res.redirect('/admin/login');
  res.sendFile(path.join(ROOT, 'tools', 'admin-ui', 'admin.html'));
});

app.get('/api/admin/auth/status', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const sess = getSessionFromReq(req);
  res.json({
    ok: true,
    authenticated: Boolean(sess && sess.mfaVerified),
    mfaPending: Boolean(sess && !sess.mfaVerified),
    mfaEnrollmentRequired: Boolean(sess && sess.mfaEnrollmentRequired),
    reauthFresh: Boolean(sess && sess.reauthFresh),
    needsSetup: !hasAnyAdminUser(),
    user: sess ? sess.user : null,
    csrfToken: sess ? sess.csrfToken : null
  });
});

app.post('/api/admin/auth/setup', rateLimit('admin_setup', 300000, 10), (req, res) => {
  try {
    const ip = getClientIp(req);
    const { email, username, name, password, confirmPassword } = req.body || {};
    createOwnerIfEmpty(email, name, password, ip, { username, confirmPassword });
    const login = authenticateUser(email, password, req);
    setSessionCookie(res, login.token, req);
    res.json({
      ok: true,
      user: login.user,
      csrfToken: login.csrfToken,
      mfaEnrollmentRequired: login.mfaEnrollmentRequired
    });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// Authorized Credential Change (Email, Username, Password) — Requires Current Auth + MFA + Rotates Sessions
app.post('/api/admin/auth/account/update', requireAdmin('overview'), rateLimit('admin_acct_upd', 300000, 10), (req, res) => {
  try {
    const { currentPassword, mfaCode, newEmail, newUsername, newName, newPassword, confirmNewPassword } = req.body || {};
    const result = updateAdminOwnCredentials({
      session: req.adminSession,
      req,
      currentPassword,
      mfaCode,
      newEmail,
      newUsername,
      newName,
      newPassword,
      confirmNewPassword
    });
    setSessionCookie(res, result.session.token, req);
    res.json({
      ok: true,
      user: result.user,
      csrfToken: result.session.csrfToken,
      sessionsRotated: true,
      message: 'Account credentials updated securely and active sessions rotated.'
    });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/admin/auth/mfa/regenerate-recovery', requireAdmin('overview', { requireReauth: true }), (req, res) => {
  const { plain, hashes } = generateRecoveryCodes(8);
  db.prepare('UPDATE users SET mfa_recovery_codes_json = ? WHERE id = ?').run(JSON.stringify(hashes), req.adminSession.user.id);
  logAudit(db, req.adminSession.user.email, 'mfa_recovery_regenerated', 'user', req.adminSession.user.email, {}, getClientIp(req));
  res.json({ ok: true, recoveryCodes: plain });
});

app.post('/api/admin/auth/login', rateLimit('admin_login', 300000, 15), (req, res) => {
  const { email, password } = req.body || {};
  const auth = authenticateUser(email, password, req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });
  setSessionCookie(res, auth.token, req);
  res.json({
    ok: true,
    mfaRequired: auth.mfaRequired,
    mfaEnrollmentRequired: auth.mfaEnrollmentRequired,
    user: auth.user,
    csrfToken: auth.csrfToken
  });
});

// Step 2 MFA verification on login (rotates session token upon verification)
app.post('/api/admin/auth/mfa/verify', rateLimit('admin_mfa', 300000, 12), (req, res) => {
  const sess = getSessionFromReq(req);
  if (!sess) return res.status(401).json({ ok: false, error: 'Password authentication session not found.' });
  const sentCsrf = req.headers['x-csrf-token'];
  if (!sentCsrf || sentCsrf !== sess.csrfToken) return res.status(403).json({ ok: false, error: 'Invalid CSRF token.' });

  const ip = getClientIp(req);
  const code = String(req.body?.code || '').trim();
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(sess.user.id);
  if (!user || !user.mfa_secret) return res.status(400).json({ ok: false, error: 'MFA not enrolled on account.' });

  let verified = verifyTotpCode(user.mfa_secret, code);
  let usedRecovery = false;
  if (!verified) {
    verified = consumeRecoveryCode(user.id, code);
    usedRecovery = verified;
  }

  if (!verified) {
    logAudit(db, user.email, 'mfa_failed', 'auth', user.email, {}, ip);
    recordSecurityAlert(db, 'medium', 'mfa_failure', `Invalid TOTP/recovery code for ${user.email}`, user.email, ip, user.email);
    return res.status(401).json({ ok: false, error: 'Invalid authenticator or recovery code.' });
  }

  const rotated = rotateSession(sess.token, user, req, true);
  setSessionCookie(res, rotated.token, req);
  logAudit(db, user.email, usedRecovery ? 'mfa_recovery_used' : 'mfa_verified', 'auth', user.email, {}, ip);
  if (usedRecovery) {
    recordSecurityAlert(db, 'medium', 'mfa_recovery', `Single-use recovery code consumed by ${user.email}`, user.email, ip, user.email);
  }
  res.json({ ok: true, user: sess.user, csrfToken: rotated.csrfToken, usedRecovery });
});

// MFA enrollment init & confirmation (callable during mandatory first-run enrollment or from Security settings)
app.post('/api/admin/auth/mfa/enroll-init', requireAdmin('overview', { allowDuringMfaSetup: true }), (req, res) => {
  const secret = generateTotpSecret();
  const { plain, hashes } = generateRecoveryCodes(8);
  db.prepare('UPDATE users SET mfa_secret = ?, mfa_recovery_codes_json = ? WHERE id = ?')
    .run(secret, JSON.stringify(hashes), req.adminSession.user.id);
  res.json({
    ok: true,
    secret,
    otpAuthUri: buildOtpAuthUri(req.adminSession.user.email, secret),
    recoveryCodes: plain
  });
});

app.post('/api/admin/auth/mfa/enroll-confirm', requireAdmin('overview', { allowDuringMfaSetup: true }), (req, res) => {
  const ip = getClientIp(req);
  const code = String(req.body?.code || '').trim();
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.adminSession.user.id);
  if (!user || !user.mfa_secret) return res.status(400).json({ ok: false, error: 'Start MFA enrollment first.' });
  if (!verifyTotpCode(user.mfa_secret, code)) {
    return res.status(400).json({ ok: false, error: 'Invalid 6-digit authenticator code. Check device clock & try again.' });
  }
  const now = new Date().toISOString();
  db.prepare('UPDATE users SET two_factor_enabled = 1, mfa_enrolled_at = ? WHERE id = ?').run(now, user.id);
  const rotated = rotateSession(req.adminSession.token, user, req, true);
  setSessionCookie(res, rotated.token, req);
  logAudit(db, user.email, 'mfa_enrolled', 'user', user.email, {}, ip);
  recordSecurityAlert(db, 'info', 'mfa_change', `TOTP MFA enrolled for ${user.email}`, user.email, ip, user.email);
  res.json({ ok: true, csrfToken: rotated.csrfToken });
});

// Explicit re-authentication for critical financial, RBAC, and credential actions
app.post('/api/admin/auth/reauth', requireAdmin('overview'), (req, res) => {
  const { verifyPassword } = require('../db/database');
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.adminSession.user.id);
  const { password, code } = req.body || {};
  if (!user || !verifyPassword(password || '', user.password_hash)) {
    return res.status(401).json({ ok: false, error: 'Re-authentication password incorrect.' });
  }
  if (user.two_factor_enabled && user.mfa_secret && !verifyTotpCode(user.mfa_secret, code)) {
    return res.status(401).json({ ok: false, error: 'Valid 6-digit MFA code required for re-authentication.' });
  }
  db.prepare('UPDATE sessions SET reauth_at = ? WHERE token = ?').run(Date.now(), req.adminSession.token);
  logAudit(db, user.email, 'reauth_confirmed', 'auth', user.email, {}, getClientIp(req));
  res.json({ ok: true });
});

// One-time Password Reset using hashed token (Phase 3)
app.post('/api/admin/auth/reset-password', rateLimit('admin_reset', 300000, 10), (req, res) => {
  const { token, newPassword } = req.body || {};
  const tokenHash = crypto.createHash('sha256').update(String(token || '')).digest('hex');
  const row = db.prepare('SELECT * FROM password_reset_tokens WHERE token_hash = ?').get(tokenHash);
  if (!row || row.used_at || row.expires_at < Date.now()) {
    return res.status(400).json({ ok: false, error: 'Reset link invalid or expired.' });
  }
  const pwErr = validatePasswordStrength(newPassword);
  if (pwErr) return res.status(400).json({ ok: false, error: pwErr });
  if (isPasswordReused(row.user_id, newPassword)) {
    return res.status(400).json({ ok: false, error: 'Cannot reuse any of your last 5 passwords.' });
  }
  const now = new Date().toISOString();
  const pwHash = hashPassword(newPassword);
  db.prepare('UPDATE users SET password_hash = ?, password_changed_at = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?')
    .run(pwHash, now, row.user_id);
  db.prepare('INSERT INTO password_history (user_id, password_hash, created_at) VALUES (?, ?, ?)').run(row.user_id, pwHash, now);
  db.prepare('UPDATE password_reset_tokens SET used_at = ? WHERE token_hash = ?').run(now, tokenHash);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.user_id);
  logAudit(db, `user:${row.user_id}`, 'password_reset_completed', 'user', row.user_id, {}, getClientIp(req));
  res.json({ ok: true });
});

app.post('/api/admin/auth/logout', (req, res) => {
  const sess = getSessionFromReq(req);
  if (sess) {
    destroySession(sess.token);
    logAudit(db, sess.user.email, 'logout', 'auth', sess.user.email, {}, getClientIp(req));
  }
  clearSessionCookie(res);
  res.json({ ok: true });
});

// Active session monitoring & revocation
app.get('/api/admin/sessions', requireAdmin('sessions'), (req, res) => {
  const isPrivileged = ['owner', 'administrator'].includes(req.adminSession.user.role);
  const rows = isPrivileged
    ? db.prepare(`SELECT s.token, s.ip_address, s.user_agent, s.mfa_verified, s.last_active_at, s.expires_at, s.created_at, u.email, u.role
                  FROM sessions s JOIN users u ON u.id = s.user_id ORDER BY s.last_active_at DESC`).all()
    : db.prepare(`SELECT s.token, s.ip_address, s.user_agent, s.mfa_verified, s.last_active_at, s.expires_at, s.created_at, u.email, u.role
                  FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.user_id = ? ORDER BY s.last_active_at DESC`).all(req.adminSession.user.id);
  res.json({
    ok: true,
    sessions: rows.map((r) => ({
      idPrefix: r.token.slice(0, 12),
      isCurrent: r.token === req.adminSession.token,
      email: r.email,
      role: r.role,
      ip_address: r.ip_address,
      user_agent: r.user_agent,
      mfa_verified: Boolean(r.mfa_verified),
      last_active_at: r.last_active_at,
      expires_at: r.expires_at
    }))
  });
});

app.post('/api/admin/sessions/revoke-others', requireAdmin('sessions'), (req, res) => {
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(req.adminSession.user.id, req.adminSession.token);
  logAudit(db, req.adminSession.user.email, 'sessions_revoke_others', 'session', req.adminSession.user.email, {}, getClientIp(req));
  res.json({ ok: true });
});

app.delete('/api/admin/sessions/:prefix', requireAdmin('sessions'), (req, res) => {
  const prefix = String(req.params.prefix || '');
  if (prefix.length < 8) return res.status(400).json({ ok: false, error: 'Invalid session identifier.' });
  const isOwner = req.adminSession.user.role === 'owner';
  if (isOwner) {
    db.prepare('DELETE FROM sessions WHERE token LIKE ?').run(`${prefix}%`);
  } else {
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token LIKE ?').run(req.adminSession.user.id, `${prefix}%`);
  }
  logAudit(db, req.adminSession.user.email, 'session_revoked', 'session', prefix, {}, getClientIp(req));
  res.json({ ok: true });
});

app.get('/api/admin/overview', requireAdmin('overview'), (req, res) => {
  const counts = {
    products: db.prepare("SELECT COUNT(*) AS c FROM products WHERE status != 'archived'").get().c,
    collections: db.prepare('SELECT COUNT(*) AS c FROM collections').get().c,
    inquiries: db.prepare("SELECT COUNT(*) AS c FROM contact_inquiries WHERE status = 'open'").get().c,
    orders: db.prepare('SELECT COUNT(*) AS c FROM orders').get().c,
    openAlerts: db.prepare('SELECT COUNT(*) AS c FROM security_alerts WHERE acknowledged = 0').get().c
  };
  const recentLogs = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 12').all();
  res.json({
    ok: true,
    counts,
    shopify: shopifyClient.getPublicConnectionStatus(),
    runtime: {
      mode: IS_SERVERLESS ? 'serverless' : 'node',
      ephemeralStorage: IS_EPHEMERAL_STORAGE,
      storage: IS_EPHEMERAL_STORAGE ? 'ephemeral-tmp' : 'persistent-disk'
    },
    recentLogs
  });
});

// Products CRUD + Price Audit Trail
app.get('/api/admin/products', requireAdmin('products'), (req, res) => {
  const rows = db.prepare('SELECT * FROM products ORDER BY id DESC').all();
  const products = rows.map((r) => ({
    ...r,
    tags: JSON.parse(r.tags_json || '[]'),
    collections: JSON.parse(r.collections_json || '[]'),
    fabric_breakdown: JSON.parse(r.fabric_breakdown_json || '[]'),
    media: JSON.parse(r.media_json || '[]'),
    variants: JSON.parse(r.variants_json || '[]')
  }));
  res.json({ ok: true, products });
});

app.post('/api/admin/products', requireAdmin('products'), (req, res) => {
  const p = req.body || {};
  if (!p.title || Number(p.price) < 0) return res.status(400).json({ ok: false, error: 'Valid product title and non-negative price required.' });
  const handle = (p.handle || p.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')) || `prod-${Date.now()}`;
  const id = Date.now();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO products (
      id, handle, title, sku_prefix, description, vendor, product_type, category_badge,
      badge, badge_type, pieces, piece_count, fabric, work_type, tier, color, color_hex,
      price, compare_at_price, available, status, seo_title, seo_description,
      tags_json, collections_json, fabric_breakdown_json, media_json, variants_json, size_chart_code, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'Needle Touch', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, handle, p.title, p.sku_prefix || 'NT-SKU', p.description || '', p.product_type || 'Ready to Wear',
    p.category_badge || p.product_type || 'Ready to Wear', p.badge || '', p.badge_type || '', p.pieces || '',
    p.piece_count || '', p.fabric || '', p.work_type || '', p.tier || 'Essentials', p.color || '', p.color_hex || '#222222',
    Math.max(0, Number(p.price || 0)), p.compare_at_price ? Math.max(0, Number(p.compare_at_price)) : null,
    (p.variants || []).some((v) => v.available) ? 1 : 0, p.status || 'active',
    p.seo_title || `${p.title} | Needle Touch`, p.seo_description || '',
    JSON.stringify(p.tags || []), JSON.stringify(p.collections || []), JSON.stringify(p.fabric_breakdown || []),
    JSON.stringify(p.media || []), JSON.stringify(p.variants || []), p.size_chart_code || 'NT-RTW-COORDS', now
  );
  db.prepare('INSERT INTO price_audit_logs (product_id, product_handle, variant_id, variant_title, old_price, new_price, actor_email, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, handle, 'base', 'Base Price', 0, Math.max(0, Number(p.price || 0)), req.adminSession.user.email, 'admin_create', now);
  logAudit(db, req.adminSession.user.email, 'product_create', 'product', handle, { title: p.title }, getClientIp(req));
  res.json({ ok: true, id, handle });
});

app.put('/api/admin/products/:id', requireAdmin('products'), (req, res) => {
  const id = Number(req.params.id);
  const prev = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  if (!prev) return res.status(404).json({ ok: false, error: 'Product not found.' });
  const p = req.body || {};
  const newBasePrice = Math.max(0, Number(p.price || 0));
  const now = new Date().toISOString();
  const ip = getClientIp(req);

  // Record base & per-variant price modifications + alert on >25% drop
  if (newBasePrice !== prev.price) {
    db.prepare('INSERT INTO price_audit_logs (product_id, product_handle, variant_id, variant_title, old_price, new_price, actor_email, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, prev.handle, 'base', 'Base Price', prev.price, newBasePrice, req.adminSession.user.email, 'admin_ui', now);
    if (prev.price > 0 && newBasePrice < prev.price * 0.75) {
      recordSecurityAlert(db, 'high', 'high_impact_price_change', `Price reduced >25% on ${prev.handle}: Rs. ${prev.price} -> Rs. ${newBasePrice}`, req.adminSession.user.email, ip, prev.handle);
    }
  }
  const prevVars = JSON.parse(prev.variants_json || '[]');
  for (const nv of (p.variants || [])) {
    const ov = prevVars.find((x) => x.id === nv.id);
    const nvp = Math.max(0, Number(nv.price || 0));
    if (ov && Number(ov.price) !== nvp) {
      db.prepare('INSERT INTO price_audit_logs (product_id, product_handle, variant_id, variant_title, old_price, new_price, actor_email, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, prev.handle, String(nv.id), nv.option1 || nv.title || '', Number(ov.price), nvp, req.adminSession.user.email, 'admin_ui', now);
    }
  }

  db.prepare(`
    UPDATE products SET
      title=?, handle=?, sku_prefix=?, description=?, product_type=?, category_badge=?,
      pieces=?, fabric=?, color=?, color_hex=?, price=?, compare_at_price=?,
      available=?, status=?, seo_title=?, seo_description=?, collections_json=?,
      media_json=?, variants_json=?, size_chart_code=?, updated_at=?
    WHERE id=?
  `).run(
    p.title ?? prev.title, p.handle ?? prev.handle, p.sku_prefix ?? prev.sku_prefix,
    p.description ?? prev.description, p.product_type ?? prev.product_type, p.category_badge ?? p.product_type ?? prev.category_badge,
    p.pieces ?? prev.pieces, p.fabric ?? prev.fabric, p.color ?? prev.color, p.color_hex ?? prev.color_hex ?? '#222222',
    'price' in p ? newBasePrice : prev.price, 'compare_at_price' in p ? (p.compare_at_price ? Math.max(0, Number(p.compare_at_price)) : null) : prev.compare_at_price,
    (p.variants || JSON.parse(prev.variants_json || '[]')).some((v) => v.available) ? 1 : 0, p.status ?? prev.status,
    p.seo_title ?? prev.seo_title, p.seo_description ?? prev.seo_description,
    'collections' in p ? JSON.stringify(p.collections || []) : prev.collections_json,
    'media' in p ? JSON.stringify(p.media || []) : prev.media_json,
    'variants' in p ? JSON.stringify(p.variants || []) : prev.variants_json,
    'size_chart_code' in p ? (p.size_chart_code || null) : prev.size_chart_code,
    now, id
  );
  logAudit(db, req.adminSession.user.email, 'product_update', 'product', id, { title: p.title }, ip);
  res.json({ ok: true });
});

app.delete('/api/admin/products/:id', requireAdmin('products'), (req, res) => {
  const id = Number(req.params.id);
  db.prepare("UPDATE products SET status = 'archived', available = 0, updated_at = ? WHERE id = ?").run(new Date().toISOString(), id);
  logAudit(db, req.adminSession.user.email, 'product_archive', 'product', id, {}, getClientIp(req));
  res.json({ ok: true });
});

app.get('/api/admin/price-audit', requireAdmin('products'), (req, res) => {
  res.json({ ok: true, logs: db.prepare('SELECT * FROM price_audit_logs ORDER BY id DESC LIMIT 50').all() });
});

// Collections & Fabrics
app.get('/api/admin/collections', requireAdmin('collections'), (req, res) => {
  res.json({ ok: true, collections: db.prepare('SELECT * FROM collections ORDER BY sort_order ASC').all() });
});

app.post('/api/admin/collections', requireAdmin('collections'), (req, res) => {
  const c = req.body || {};
  const handle = (c.handle || String(c.title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''));
  if (!handle) return res.status(400).json({ ok: false, error: 'Collection handle required.' });
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO collections (handle, title, description, banner_image, is_fabric, fabric_season, fabric_tagline, sort_order, visible, show_in_fabric_nav, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(handle) DO UPDATE SET
      title=excluded.title, description=excluded.description, banner_image=excluded.banner_image,
      is_fabric=excluded.is_fabric, fabric_season=excluded.fabric_season, fabric_tagline=excluded.fabric_tagline,
      sort_order=excluded.sort_order, visible=excluded.visible, show_in_fabric_nav=excluded.show_in_fabric_nav, updated_at=excluded.updated_at
  `).run(handle, c.title, c.description || '', c.banner_image || '', c.is_fabric ? 1 : 0, c.fabric_season || '', c.fabric_tagline || '', Number(c.sort_order || 1), c.visible ? 1 : 0, c.show_in_fabric_nav ? 1 : 0, now);
  logAudit(db, req.adminSession.user.email, 'collection_upsert', 'collection', handle, { title: c.title }, getClientIp(req));
  res.json({ ok: true, handle });
});

app.post('/api/admin/collections/:handle/reorder', requireAdmin('collections'), (req, res) => {
  const cols = db.prepare('SELECT handle, sort_order FROM collections ORDER BY sort_order ASC, handle ASC').all();
  const idx = cols.findIndex((c) => c.handle === req.params.handle);
  const dir = Number(req.body?.direction || 0);
  if (idx === -1 || (dir !== -1 && dir !== 1)) return res.status(400).json({ ok: false, error: 'Invalid reorder request.' });
  const targetIdx = idx + dir;
  if (targetIdx >= 0 && targetIdx < cols.length) {
    [cols[idx], cols[targetIdx]] = [cols[targetIdx], cols[idx]];
    const upd = db.prepare('UPDATE collections SET sort_order = ? WHERE handle = ?');
    cols.forEach((c, i) => upd.run(i + 1, c.handle));
    logAudit(db, req.adminSession.user.email, 'collection_reorder', 'collection', req.params.handle, { dir }, getClientIp(req));
  }
  res.json({ ok: true });
});

app.delete('/api/admin/collections/:handle', requireAdmin('collections'), (req, res) => {
  const handle = String(req.params.handle || '').trim();
  if (!handle || handle === 'all') return res.status(400).json({ ok: false, error: 'Core "all" collection cannot be deleted.' });
  const info = db.prepare('DELETE FROM collections WHERE handle = ?').run(handle);
  if (info.changes === 0) return res.status(404).json({ ok: false, error: 'Collection not found.' });
  logAudit(db, req.adminSession.user.email, 'collection_delete', 'collection', handle, {}, getClientIp(req));
  res.json({ ok: true });
});

// Reviews Moderation (Admin)
app.get('/api/admin/reviews', requireAdmin('reviews'), (req, res) => {
  res.json({ ok: true, reviews: db.prepare('SELECT * FROM reviews ORDER BY id DESC LIMIT 200').all() });
});

app.post('/api/admin/reviews/:id/moderate', requireAdmin('reviews'), (req, res) => {
  const id = Number(req.params.id);
  const status = String(req.body?.status || '').toLowerCase();
  if (!['approved', 'rejected', 'pending'].includes(status)) {
    return res.status(400).json({ ok: false, error: 'Status must be approved, rejected, or pending.' });
  }
  const note = String(req.body?.moderatorNote || '').trim().slice(0, 240);
  const info = db.prepare('UPDATE reviews SET status = ?, moderator_note = ?, moderated_at = ? WHERE id = ?')
    .run(status, note, new Date().toISOString(), id);
  if (info.changes === 0) return res.status(404).json({ ok: false, error: 'Review not found.' });
  logAudit(db, req.adminSession.user.email, 'review_moderate', 'review', String(id), { status }, getClientIp(req));
  res.json({ ok: true });
});

app.delete('/api/admin/reviews/:id', requireAdmin('reviews'), (req, res) => {
  const id = Number(req.params.id);
  const info = db.prepare('DELETE FROM reviews WHERE id = ?').run(id);
  if (info.changes === 0) return res.status(404).json({ ok: false, error: 'Review not found.' });
  logAudit(db, req.adminSession.user.email, 'review_delete', 'review', String(id), {}, getClientIp(req));
  res.json({ ok: true });
});

// Media Library & Magic-Byte Hardened Upload (Phase 11)
app.get('/api/admin/media', requireAdmin('media'), (req, res) => {
  res.json({ ok: true, media: db.prepare('SELECT * FROM media_library ORDER BY id DESC').all() });
});

app.post('/api/admin/media/upload', requireAdmin('media'), rateLimit('media_upload', 60000, 30), upload.single('file'), async (req, res) => {
  try {
    if (!req.file || !req.file.buffer) return res.status(400).json({ ok: false, error: 'No image uploaded.' });
    const magic = detectImageMagic(req.file.buffer);
    if (!magic) {
      recordSecurityAlert(db, 'medium', 'upload_rejected', `Rejected file failing magic-byte image inspection: ${req.file.originalname}`, req.adminSession.user.email, getClientIp(req), req.file.originalname);
      return res.status(400).json({ ok: false, error: 'File signature rejected. Only authentic PNG, JPG, WEBP, or GIF images are permitted.' });
    }

    // Re-encode with sharp to strip EXIF metadata & neutralize embedded payloads
    const processed = magic === 'png'
      ? await sharp(req.file.buffer).rotate().png({ quality: 90 }).toBuffer()
      : await sharp(req.file.buffer).rotate().webp({ quality: 88 }).toBuffer();
    const ext = magic === 'png' ? 'png' : 'webp';
    const baseName = req.file.originalname.toLowerCase().replace(/\.[^.]+$/, '').replace(/[^a-z0-9_-]/g, '-').slice(0, 40) || 'asset';
    const filename = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${baseName}.${ext}`;

    const uploadPath = path.join(UPLOADS_DIR, filename);
    const themeAssetPath = path.join(THEME_ASSETS_DIR, filename);
    fs.writeFileSync(uploadPath, processed);
    if (THEME_ASSETS_WRITABLE) {
      fs.writeFileSync(themeAssetPath, processed);
    }

    const meta = await sharp(processed).metadata();
    const sha256 = crypto.createHash('sha256').update(processed).digest('hex');
    const url = `/assets/${filename}`;
    const info = db.prepare(`
      INSERT INTO media_library (filename, url, folder, category, format, width, height, bytes, sha256, alt_text, created_at)
      VALUES (?, ?, 'uploads', ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(filename, url, req.body.category || 'product', ext.toUpperCase(), meta.width || 0, meta.height || 0, processed.length, sha256, req.file.originalname, new Date().toISOString());

    logAudit(db, req.adminSession.user.email, 'media_upload', 'media', filename, { bytes: processed.length, sha256 }, getClientIp(req));
    res.json({ ok: true, media: { id: info.lastInsertRowid, filename, url, sha256 } });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.delete('/api/admin/media/:id', requireAdmin('media'), (req, res) => {
  const m = db.prepare('SELECT * FROM media_library WHERE id = ?').get(Number(req.params.id));
  if (!m) return res.status(404).json({ ok: false, error: 'Media not found.' });
  const usedInProds = db.prepare('SELECT COUNT(*) AS c FROM products WHERE media_json LIKE ?').get(`%${m.filename}%`).c;
  if (usedInProds > 0) {
    return res.status(409).json({ ok: false, error: `Cannot delete "${m.filename}" — currently assigned to ${usedInProds} product(s).` });
  }
  db.prepare('DELETE FROM media_library WHERE id = ?').run(m.id);
  logAudit(db, req.adminSession.user.email, 'media_delete', 'media', m.filename, {}, getClientIp(req));
  res.json({ ok: true });
});

// Pages & Privacy Policy + Revision History
app.get('/api/admin/pages', requireAdmin('pages'), (req, res) => {
  const rows = db.prepare('SELECT * FROM pages ORDER BY sort_order ASC').all();
  res.json({ ok: true, pages: rows.map((r) => ({ ...r, draft: JSON.parse(r.draft_json), published: JSON.parse(r.published_json) })) });
});

app.get('/api/admin/pages/:handle/revisions', requireAdmin('pages'), (req, res) => {
  const revisions = db.prepare('SELECT * FROM page_revisions WHERE page_handle = ? ORDER BY id DESC LIMIT 20').all(req.params.handle);
  res.json({ ok: true, revisions });
});

app.post('/api/admin/pages', requireAdmin('pages'), (req, res) => {
  const { handle, title, effective_date, last_updated, content, publish } = req.body || {};
  const cleanHandle = (handle || String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''));
  const json = JSON.stringify(content || {});
  const now = new Date().toISOString();
  const existing = db.prepare('SELECT * FROM pages WHERE handle = ?').get(cleanHandle);
  if (existing) {
    db.prepare('INSERT INTO page_revisions (page_handle, snapshot_json, note, actor_email, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(cleanHandle, existing.published_json, publish ? 'Pre-publish snapshot' : 'Draft save', req.adminSession.user.email, now);
    db.prepare(`
      UPDATE pages SET title=?, effective_date=?, last_updated=?, draft_json=?, published_json=CASE WHEN ? THEN ? ELSE published_json END,
      status=CASE WHEN ? THEN 'published' ELSE status END, updated_at=? WHERE handle=?
    `).run(title, effective_date || '', last_updated || now.slice(0, 10), json, publish ? 1 : 0, json, publish ? 1 : 0, now, cleanHandle);
  } else {
    db.prepare(`
      INSERT INTO pages (handle, title, template_suffix, status, effective_date, last_updated, draft_json, published_json, sort_order, visible, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 10, 1, ?)
    `).run(cleanHandle, title, cleanHandle === 'privacy-policy' ? 'privacy' : '', publish ? 'published' : 'draft', effective_date || '', last_updated || now.slice(0, 10), json, publish ? json : JSON.stringify({ intro: '', sections: [] }), now);
  }
  logAudit(db, req.adminSession.user.email, publish ? 'page_publish' : 'page_draft', 'page', cleanHandle, { title }, getClientIp(req));
  res.json({ ok: true, handle: cleanHandle });
});

app.post('/api/admin/pages/:handle/restore/:revId', requireAdmin('pages'), (req, res) => {
  const rev = db.prepare('SELECT * FROM page_revisions WHERE id = ? AND page_handle = ?').get(Number(req.params.revId), req.params.handle);
  if (!rev) return res.status(404).json({ ok: false, error: 'Revision not found.' });
  db.prepare('UPDATE pages SET draft_json = ?, published_json = ?, status = \'published\', updated_at = ? WHERE handle = ?')
    .run(rev.snapshot_json, rev.snapshot_json, new Date().toISOString(), req.params.handle);
  logAudit(db, req.adminSession.user.email, 'page_restore', 'page', req.params.handle, { revId: rev.id }, getClientIp(req));
  res.json({ ok: true });
});

app.post('/api/admin/policies/approve-synced', requireAdmin('pages'), (req, res) => {
  const handles = ['shipping-policy', 'exchange-return-policy', 'payment-policy', 'terms-conditions', 'privacy-policy'];
  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  const sp = getPublishedConfig('shipping_payments');
  const brand = getPublishedConfig('brand');
  syncPolicyDraftsOnBusinessChange(sp, brand, req.adminSession.user.email, true);
  // Also approve privacy-policy draft if flagged
  const priv = db.prepare("SELECT * FROM pages WHERE handle = 'privacy-policy'").get();
  if (priv && priv.status === 'review_required') {
    db.prepare("UPDATE pages SET published_json = draft_json, status = 'published', last_updated = ?, updated_at = ? WHERE handle = 'privacy-policy'").run(today, now);
  }
  const nextSp = { ...sp, policies_pending_review: false, policies_owner_confirmed: true };
  const spJson = JSON.stringify(nextSp);
  db.prepare("UPDATE site_config SET draft_json = ?, published_json = ?, updated_at = ? WHERE key = 'shipping_payments'").run(spJson, spJson, now);
  logAudit(db, req.adminSession.user.email, 'policies_approved_published', 'config', 'policies', { handles }, getClientIp(req));
  res.json({ ok: true, approvedHandles: handles, shipping_payments: nextSp });
});

// Size Charts CRUD (Category / Collection / Product Assignment)
app.get('/api/admin/size-charts', requireAdmin('products'), (req, res) => {
  res.json({ ok: true, sizeCharts: getAllSizeCharts() });
});

app.post('/api/admin/size-charts', requireAdmin('products'), (req, res) => {
  const c = req.body || {};
  const code = String(c.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  const title = String(c.title || '').trim();
  if (!code || !title) return res.status(400).json({ ok: false, error: 'Size chart code and title are required.' });
  const now = new Date().toISOString();
  const labels = Array.isArray(c.size_labels) ? c.size_labels.map((x) => String(x || '').trim()).filter(Boolean) : ['XS', 'S', 'M', 'L', 'XL'];
  const tables = Array.isArray(c.tables) ? c.tables : [];
  const cols = Array.isArray(c.assigned_collections) ? c.assigned_collections.map((x) => String(x || '').trim()).filter(Boolean) : [];
  db.prepare(`
    INSERT INTO size_charts (code, title, category, unit, tolerance_note, fitting_instructions, guide_image, size_labels_json, tables_json, assigned_collections_json, sort_order, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(code) DO UPDATE SET
      title=excluded.title, category=excluded.category, unit=excluded.unit,
      tolerance_note=excluded.tolerance_note, fitting_instructions=excluded.fitting_instructions,
      guide_image=excluded.guide_image, size_labels_json=excluded.size_labels_json,
      tables_json=excluded.tables_json, assigned_collections_json=excluded.assigned_collections_json,
      sort_order=excluded.sort_order, updated_at=excluded.updated_at
  `).run(
    code, title, String(c.category || 'Ready to Wear').trim(), String(c.unit || 'Inches').trim(),
    String(c.tolerance_note || '').trim(), String(c.fitting_instructions || '').trim(),
    String(c.guide_image || '').trim(), JSON.stringify(labels), JSON.stringify(tables), JSON.stringify(cols),
    Number(c.sort_order || 1), now
  );
  logAudit(db, req.adminSession.user.email, 'size_chart_upsert', 'size_chart', code, { title }, getClientIp(req));
  res.json({ ok: true, code, sizeCharts: getAllSizeCharts() });
});

app.delete('/api/admin/size-charts/:code', requireAdmin('products'), (req, res) => {
  const code = String(req.params.code || '').trim().toUpperCase();
  db.prepare('DELETE FROM size_charts WHERE code = ?').run(code);
  db.prepare('UPDATE products SET size_chart_code = NULL WHERE size_chart_code = ?').run(code);
  logAudit(db, req.adminSession.user.email, 'size_chart_delete', 'size_chart', code, {}, getClientIp(req));
  res.json({ ok: true });
});

// Categorized FAQs CRUD + Reordering
app.get('/api/admin/faqs', requireAdmin('pages'), (req, res) => {
  res.json({ ok: true, faqs: db.prepare('SELECT * FROM faqs ORDER BY sort_order ASC, id ASC').all() });
});

app.post('/api/admin/faqs', requireAdmin('pages'), (req, res) => {
  const f = req.body || {};
  const question = String(f.question || '').trim();
  const answer = String(f.answer || '').trim();
  const category = ['Orders', 'Delivery', 'Payments', 'Size Guide', 'Returns', 'Exchanges'].includes(f.category) ? f.category : 'Orders';
  if (!question || !answer) return res.status(400).json({ ok: false, error: 'Question and answer are required.' });
  const now = new Date().toISOString();
  if (f.id) {
    db.prepare('UPDATE faqs SET category=?, question=?, answer=?, show_on_pdp=?, visible=?, updated_at=? WHERE id=?')
      .run(category, question, answer, f.show_on_pdp ? 1 : 0, f.visible === false ? 0 : 1, now, Number(f.id));
  } else {
    const maxOrd = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM faqs').get().m;
    db.prepare('INSERT INTO faqs (category, question, answer, sort_order, show_on_pdp, visible, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(category, question, answer, maxOrd + 1, f.show_on_pdp ? 1 : 0, f.visible === false ? 0 : 1, now);
  }
  logAudit(db, req.adminSession.user.email, f.id ? 'faq_update' : 'faq_create', 'faq', f.id || question, { category }, getClientIp(req));
  res.json({ ok: true, faqs: db.prepare('SELECT * FROM faqs ORDER BY sort_order ASC, id ASC').all() });
});

app.post('/api/admin/faqs/:id/reorder', requireAdmin('pages'), (req, res) => {
  const rows = db.prepare('SELECT id, sort_order FROM faqs ORDER BY sort_order ASC, id ASC').all();
  const idx = rows.findIndex((r) => r.id === Number(req.params.id));
  const dir = Number(req.body?.direction || 0);
  if (idx === -1 || (dir !== -1 && dir !== 1)) return res.status(400).json({ ok: false, error: 'Invalid reorder.' });
  const targetIdx = idx + dir;
  if (targetIdx >= 0 && targetIdx < rows.length) {
    [rows[idx], rows[targetIdx]] = [rows[targetIdx], rows[idx]];
    rows.forEach((r, i) => db.prepare('UPDATE faqs SET sort_order = ? WHERE id = ?').run(i + 1, r.id));
  }
  res.json({ ok: true, faqs: db.prepare('SELECT * FROM faqs ORDER BY sort_order ASC, id ASC').all() });
});

app.delete('/api/admin/faqs/:id', requireAdmin('pages'), (req, res) => {
  db.prepare('DELETE FROM faqs WHERE id = ?').run(Number(req.params.id));
  logAudit(db, req.adminSession.user.email, 'faq_delete', 'faq', req.params.id, {}, getClientIp(req));
  res.json({ ok: true });
});

// Site Config (Strict Per-Key RBAC + URL Sanitization)
app.get('/api/admin/config/:key', (req, res, next) => {
  const perm = CONFIG_KEY_PERMISSIONS[req.params.key];
  if (!perm) return res.status(404).json({ ok: false, error: 'Invalid config key.' });
  return requireAdmin(perm)(req, res, () => {
    const row = db.prepare('SELECT * FROM site_config WHERE key = ?').get(req.params.key);
    if (!row) return res.status(404).json({ ok: false, error: 'Config key not found.' });
    res.json({ ok: true, key: row.key, draft: JSON.parse(row.draft_json), published: JSON.parse(row.published_json) });
  });
});

app.post('/api/admin/config/:key', (req, res) => {
  const perm = CONFIG_KEY_PERMISSIONS[req.params.key];
  if (!perm) return res.status(404).json({ ok: false, error: 'Invalid config key.' });
  return requireAdmin(perm)(req, res, () => {
    const { draft, publish } = req.body || {};
    const sanitizedDraft = { ...(draft || {}) };

    if (req.params.key === 'brand') {
      delete sanitizedDraft.developer_attribution;
      delete sanitizedDraft.developer_instagram;
      delete sanitizedDraft.developer_instagram_url;
      delete sanitizedDraft.developer_instagram_username;
      sanitizedDraft.brand_name = String(sanitizedDraft.brand_name || 'Needle Touch').trim().slice(0, 80);
      sanitizedDraft.website_name = String(sanitizedDraft.website_name || sanitizedDraft.brand_name || 'Needle Touch').trim().slice(0, 80);
      const rawIgUser = String(sanitizedDraft.instagram_username || '').trim().replace(/^@/, '').replace(/[^a-zA-Z0-9._]/g, '');
      sanitizedDraft.instagram_username = rawIgUser;
      sanitizedDraft.instagram_url = rawIgUser ? `https://www.instagram.com/${rawIgUser}/` : '';
      for (const socialKey of ['instagram_url', 'facebook_url', 'tiktok_url', 'pinterest_url', 'youtube_url', 'shopify_customer_account_url']) {
        if (sanitizedDraft[socialKey]) {
          const valid = validateSafeHttpUrl(sanitizedDraft[socialKey]);
          if (valid === null) {
            return res.status(400).json({ ok: false, error: `Invalid URL for ${socialKey}. Use full https:// URL.` });
          }
          sanitizedDraft[socialKey] = valid;
        } else {
          sanitizedDraft[socialKey] = '';
        }
      }
      sanitizedDraft.whatsapp = String(sanitizedDraft.whatsapp || '').replace(/[^0-9]/g, '');
    }

    const json = JSON.stringify(sanitizedDraft);
    const now = new Date().toISOString();
    const existing = db.prepare('SELECT published_json FROM site_config WHERE key = ?').get(req.params.key);
    if (existing) {
      db.prepare('INSERT INTO config_versions (config_key, snapshot_json, actor_email, created_at) VALUES (?, ?, ?, ?)')
        .run(req.params.key, existing.published_json, req.adminSession.user.email, now);
    }
    db.prepare(`
      UPDATE site_config SET draft_json = ?, published_json = CASE WHEN ? THEN ? ELSE published_json END, updated_at = ? WHERE key = ?
    `).run(json, publish ? 1 : 0, json, now, req.params.key);
    if (req.params.key === 'brand' && publish && existing) {
      const prevBrand = JSON.parse(existing.published_json || '{}');
      if (prevBrand.email !== sanitizedDraft.email || prevBrand.address !== sanitizedDraft.address || prevBrand.phone_calls !== sanitizedDraft.phone_calls) {
        const sp = getPublishedConfig('shipping_payments');
        syncPolicyDraftsOnBusinessChange(sp, sanitizedDraft, req.adminSession.user.email, false);
        db.prepare("UPDATE pages SET status = 'review_required', last_updated = ?, updated_at = ? WHERE handle = 'privacy-policy'").run(now.slice(0, 10), now);
      }
    }
    logAudit(db, req.adminSession.user.email, publish ? 'config_publish' : 'config_draft', 'config', req.params.key, {}, getClientIp(req));
    res.json({ ok: true });
  });
});

// Orders, Courier Fulfillment & Notification Logs (Strict Payment vs Fulfillment Separation)
app.get('/api/admin/orders', requireAdmin('orders_read'), (req, res) => {
  const orders = db.prepare('SELECT * FROM orders ORDER BY id DESC').all();
  const notifRows = db.prepare('SELECT * FROM order_notifications ORDER BY id DESC LIMIT 400').all();
  const notifMap = {};
  for (const n of notifRows) {
    if (!notifMap[n.order_number]) notifMap[n.order_number] = [];
    notifMap[n.order_number].push(n);
  }
  res.json({
    ok: true,
    orders: orders.map((o) => ({ ...o, notifications: notifMap[o.order_number] || [] })),
    notificationStatus: getNotificationStatusSummary()
  });
});

app.post('/api/admin/orders/:id/verify-payment', requireAdmin('orders', { requireReauth: true }), (req, res) => {
  const ord = db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(req.params.id));
  if (!ord) return res.status(404).json({ ok: false, error: 'Order not found.' });
  const ref = String(req.body?.paymentReference || '').trim();
  if (!ref) return res.status(400).json({ ok: false, error: 'Payment reconciliation reference required.' });
  db.prepare("UPDATE orders SET financial_status = 'paid', payment_verified = 1, payment_reference = ? WHERE id = ?").run(ref, ord.id);
  logAudit(db, req.adminSession.user.email, 'order_payment_verified', 'order', ord.order_number, { paymentReference: ref }, getClientIp(req));
  res.json({ ok: true });
});

app.post('/api/admin/orders/:id/fulfillment', requireAdmin('orders'), async (req, res) => {
  const ord = db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(req.params.id));
  if (!ord) return res.status(404).json({ ok: false, error: 'Order not found.' });
  const allowedStates = ['unfulfilled', 'in_progress', 'shipped', 'delivered', 'cancelled'];
  const fulfillmentStatus = String(req.body?.fulfillment_status || ord.fulfillment_status || 'shipped').trim().toLowerCase();
  if (!allowedStates.includes(fulfillmentStatus)) {
    return res.status(400).json({ ok: false, error: 'Invalid fulfillment status.' });
  }
  const courierName = String(req.body?.courier_name || '').trim().slice(0, 80);
  const trackingNumber = String(req.body?.tracking_number || '').trim().slice(0, 80);
  const rawTrackUrl = String(req.body?.tracking_url || '').trim();
  const trackingUrl = rawTrackUrl ? validateSafeHttpUrl(rawTrackUrl) : '';
  if (rawTrackUrl && !trackingUrl) {
    return res.status(400).json({ ok: false, error: 'Tracking URL must be a valid http:// or https:// address.' });
  }
  if (fulfillmentStatus === 'shipped' && !trackingNumber) {
    return res.status(400).json({ ok: false, error: 'Real courier consignment/tracking number is required when marking an order shipped.' });
  }

  db.prepare(`
    UPDATE orders SET fulfillment_status = ?, courier_name = ?, tracking_number = ?, tracking_url = ?
    WHERE id = ?
  `).run(fulfillmentStatus, courierName, trackingNumber, trackingUrl, ord.id);

  let shopifyFulfillSynced = false;
  if (shopifyClient.getShopifyConfig().hasAdmin && ord.shopify_order_id && trackingNumber) {
    const syncRes = await shopifyClient.createShopifyFulfillmentWithTracking({
      fulfillmentOrderId: ord.shopify_order_id,
      trackingCompany: courierName,
      trackingNumber,
      trackingUrl,
      notifyCustomer: Boolean(req.body?.notifyCustomer !== false)
    }).catch(() => null);
    shopifyFulfillSynced = Boolean(syncRes?.ok && syncRes?.data?.fulfillmentCreateV2?.fulfillment?.id);
  }

  if (req.body?.notifyCustomer !== false) {
    await dispatchOrderNotifications({
      orderNumber: ord.order_number,
      customerEmail: ord.customer_email,
      totalAmount: ord.total_amount,
      financialStatus: ord.financial_status,
      paymentMethod: ord.payment_method,
      courierName,
      trackingNumber,
      trackingUrl,
      whatsappOptIn: Boolean(ord.whatsapp_opt_in),
      eventType: fulfillmentStatus === 'delivered' ? 'delivery_update' : 'shipping_update',
      dedupSeed: `${fulfillmentStatus}:${trackingNumber || 'none'}`,
      shopifySynced: shopifyFulfillSynced
    });
  }

  logAudit(db, req.adminSession.user.email, 'order_fulfillment_updated', 'order', ord.order_number, { fulfillmentStatus, courierName, trackingNumber }, getClientIp(req));
  res.json({ ok: true, shopifyFulfillSynced });
});

app.get('/api/admin/inquiries', requireAdmin('inquiries'), (req, res) => {
  res.json({ ok: true, inquiries: db.prepare('SELECT * FROM contact_inquiries ORDER BY id DESC LIMIT 100').all() });
});

// Owner Pakistan Payment Gateway & Manual Transfer Settings (Server-Only Secrets)
app.get('/api/admin/payments/config', requireAdmin('shipping'), (req, res) => {
  res.json({ ok: true, ...getMaskedPaymentStatus() });
});

app.post('/api/admin/payments/config', requireAdmin('shipping'), (req, res) => {
  const b = req.body || {};
  const sp = getPublishedConfig('shipping_payments');
  const sec = getPaymentSecrets();
  const now = new Date().toISOString();

  const nextSp = {
    ...sp,
    standard_shipping_fee: Math.max(0, Number(b.standard_shipping_fee ?? sp.standard_shipping_fee ?? 150)),
    prepaid_free_shipping: Boolean(b.prepaid_free_shipping),
    cod_enabled: Boolean(b.cod_enabled),
    cod_max_order_pkr: Math.max(0, Number(b.cod_max_order_pkr ?? sp.cod_max_order_pkr ?? 30000)),
    cod_label: String(b.cod_label || sp.cod_label || 'Cash on Delivery (COD)').trim(),
    cod_instructions: String(b.cod_instructions || sp.cod_instructions || '').trim(),
    jazzcash: {
      enabled: Boolean(b.jazzcash?.enabled),
      mode: b.jazzcash?.mode === 'production' ? 'production' : 'sandbox',
      display_name: String(b.jazzcash?.display_name || 'JazzCash Mobile Wallet / Voucher / Card').trim(),
      merchant_id: String(b.jazzcash?.merchant_id || '').startsWith('***') ? (sp.jazzcash?.merchant_id || '') : String(b.jazzcash?.merchant_id || '').trim(),
      return_url: validateSafeHttpUrl(b.jazzcash?.return_url) || '',
      instructions: String(b.jazzcash?.instructions || '').trim()
    },
    card: {
      enabled: Boolean(b.card?.enabled),
      provider: String(b.card?.provider || 'shopify_native').trim(),
      mode: b.card?.mode === 'live' ? 'live' : 'test',
      display_name: String(b.card?.display_name || 'Debit / Credit Card (Visa / Mastercard)').trim(),
      merchant_id: String(b.card?.merchant_id || '').startsWith('***') ? (sp.card?.merchant_id || '') : String(b.card?.merchant_id || '').trim(),
      instructions: String(b.card?.instructions || '').trim()
    },
    manual_transfer: {
      enabled: Boolean(b.manual_transfer?.enabled),
      display_name: String(b.manual_transfer?.display_name || 'Bank Transfer / Manual Wallet').trim(),
      bank_name: String(b.manual_transfer?.bank_name || '').trim(),
      account_title: String(b.manual_transfer?.account_title || '').trim(),
      account_number: String(b.manual_transfer?.account_number || '').trim(),
      iban: String(b.manual_transfer?.iban || '').trim(),
      instructions: String(b.manual_transfer?.instructions || '').trim()
    },
    extensible_methods: Array.isArray(b.extensible_methods) ? b.extensible_methods : (sp.extensible_methods || []),
    delivery_window_local: String(b.delivery_window_local || sp.delivery_window_local || '2–5 working days').trim().slice(0, 60),
    international_delivery_window: String(b.international_delivery_window || sp.international_delivery_window || '5–7 working days').trim().slice(0, 60),
    international_shipping_fee: Math.max(0, Number(b.international_shipping_fee ?? sp.international_shipping_fee ?? 3500)),
    free_shipping_threshold_pkr: Math.max(0, Number(b.free_shipping_threshold_pkr ?? sp.free_shipping_threshold_pkr ?? 0)),
    international_shipping_note: `International DHL Express (Rs. ${Math.max(0, Number(b.international_shipping_fee ?? sp.international_shipping_fee ?? 3500)).toLocaleString('en-PK')} · ${String(b.international_delivery_window || sp.international_delivery_window || '5–7 working days').trim()})`,
    exchange_window_days: Math.max(0, Math.min(90, Number(b.exchange_window_days ?? sp.exchange_window_days ?? 7))),
    refund_processing_days: Math.max(1, Math.min(60, Number(b.refund_processing_days ?? sp.refund_processing_days ?? 7))),
    cancellation_window_hours: Math.max(0, Math.min(72, Number(b.cancellation_window_hours ?? sp.cancellation_window_hours ?? 12))),
    damaged_report_hours: Math.max(1, Math.min(168, Number(b.damaged_report_hours ?? sp.damaged_report_hours ?? 48))),
    policies_pending_review: false,
    policies_owner_confirmed: Boolean(b.policies_owner_confirmed)
  };

  const contractualKeys = [
    'standard_shipping_fee', 'international_shipping_fee', 'free_shipping_threshold_pkr', 'prepaid_free_shipping',
    'cod_enabled', 'cod_max_order_pkr', 'delivery_window_local', 'international_delivery_window',
    'exchange_window_days', 'refund_processing_days', 'cancellation_window_hours', 'damaged_report_hours'
  ];
  const contractualChanged = contractualKeys.some((k) => String(sp[k] ?? '') !== String(nextSp[k] ?? ''));
  let policySyncResult = { synced: [], pendingReview: Boolean(sp.policies_pending_review) };
  if (contractualChanged || b.approvePolicies) {
    const approveNow = Boolean(b.approvePolicies);
    const brand = getPublishedConfig('brand');
    const synced = syncPolicyDraftsOnBusinessChange(nextSp, brand, req.adminSession.user.email, approveNow);
    nextSp.policies_pending_review = !approveNow;
    nextSp.policies_owner_confirmed = approveNow ? true : false;
    policySyncResult = { synced, pendingReview: nextSp.policies_pending_review };
  }

  const nextSecrets = {
    jazzcash_password: b.secrets?.jazzcash_password ? String(b.secrets.jazzcash_password).trim() : sec.jazzcash_password,
    jazzcash_integrity_salt: b.secrets?.jazzcash_integrity_salt ? String(b.secrets.jazzcash_integrity_salt).trim() : sec.jazzcash_integrity_salt,
    card_api_secret: b.secrets?.card_api_secret ? String(b.secrets.card_api_secret).trim() : sec.card_api_secret
  };

  const spJson = JSON.stringify(nextSp);
  const secJson = JSON.stringify(nextSecrets);
  db.prepare("UPDATE site_config SET draft_json = ?, published_json = ?, updated_at = ? WHERE key = 'shipping_payments'").run(spJson, spJson, now);
  db.prepare("INSERT INTO site_config (key, draft_json, published_json, updated_at) VALUES ('payment_secrets', ?, ?, ?) ON CONFLICT(key) DO UPDATE SET draft_json=excluded.draft_json, published_json=excluded.published_json, updated_at=excluded.updated_at")
    .run(secJson, secJson, now);

  logAudit(db, req.adminSession.user.email, 'payment_settings_updated', 'config', 'shipping_payments', { cod: nextSp.cod_enabled, jazzcash: nextSp.jazzcash.enabled, card: nextSp.card.enabled, manual: nextSp.manual_transfer.enabled, policySyncResult }, getClientIp(req));
  res.json({ ok: true, policySyncResult, ...getMaskedPaymentStatus() });
});

app.get('/api/admin/payments/transactions', requireAdmin('orders_read'), (req, res) => {
  const status = String(req.query.status || '').trim();
  const rows = status
    ? db.prepare('SELECT * FROM payment_transactions WHERE status = ? ORDER BY id DESC LIMIT 100').all(status)
    : db.prepare('SELECT * FROM payment_transactions ORDER BY id DESC LIMIT 100').all();
  res.json({ ok: true, transactions: rows });
});

// Shopify Native CRM & Orders Integration (Single Source of Truth — Zero Local CRM Duplication)
app.get('/api/admin/shopify/status', requireAdmin('overview'), (req, res) => {
  res.json({ ok: true, ...shopifyClient.getPublicConnectionStatus() });
});

app.get('/api/admin/shopify/customers', requireAdmin('customers_read'), async (req, res) => {
  const status = shopifyClient.getPublicConnectionStatus();
  if (!status.connected) {
    return res.json({ ok: true, connected: false, status, customers: [], segments: [] });
  }
  const [custRes, segRes] = await Promise.all([
    shopifyClient.pullShopifyCustomers(50),
    shopifyClient.pullShopifyCustomerSegments(20)
  ]);
  const customers = (custRes.data?.customers?.edges || []).map((e) => e.node);
  const segments = (segRes.data?.segments?.edges || []).map((e) => e.node);
  res.json({ ok: true, connected: true, status, customers, segments });
});

app.post('/api/admin/shopify/test', requireAdmin('shopify_ops'), async (req, res) => {
  res.json({ ok: true, result: await shopifyClient.testConnection() });
});

app.post('/api/admin/shopify/check-customer-accounts', requireAdmin('shopify_ops'), async (req, res) => {
  res.json({ ok: true, discovery: await shopifyClient.discoverCustomerAccountOidc() });
});

app.post('/api/admin/shopify/sync-product/:id', requireAdmin('products'), async (req, res) => {
  const row = db.prepare('SELECT * FROM products WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ ok: false, error: 'Product not found.' });
  const result = await shopifyClient.syncProductToShopify({ ...row, tags: JSON.parse(row.tags_json || '[]') });
  if (!result.connected) return res.json({ ok: true, synced: false, message: result.error });
  res.json({ ok: true, synced: result.ok, result });
});

app.get('/api/admin/shopify/privacy-policy', requireAdmin('pages'), async (req, res) => {
  res.json({ ok: true, result: await shopifyClient.pullShopifyPrivacyPolicy() });
});

// Users, Roles, Security Alerts, Reset Tokens & Backups (Owner / Administrator Bounded)
app.get('/api/admin/users', requireAdmin('security_read'), (req, res) => {
  res.json({
    ok: true,
    users: db.prepare('SELECT id, email, name, role, status, two_factor_enabled, last_login_at, created_at FROM users ORDER BY id ASC').all()
  });
});

app.post('/api/admin/users', requireAdmin('users', { requireReauth: true }), (req, res) => {
  const { email, name, password, role } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return res.status(400).json({ ok: false, error: 'Valid staff email required.' });
  }
  const pwErr = validatePasswordStrength(password);
  if (pwErr) return res.status(400).json({ ok: false, error: pwErr });
  if (!ROLE_PERMISSIONS[role] || role === 'owner') {
    return res.status(400).json({ ok: false, error: 'Invalid or disallowed staff role.' });
  }
  const perms = ROLE_PERMISSIONS[role];
  const now = new Date().toISOString();
  const pwHash = hashPassword(password);
  const info = db.prepare(`
    INSERT INTO users (email, name, password_hash, role, status, permissions_json, password_changed_at, created_at)
    VALUES (?, ?, ?, ?, 'active', ?, ?, ?)
  `).run(cleanEmail, String(name || 'Staff Member').trim(), pwHash, role, JSON.stringify(perms), now, now);
  db.prepare('INSERT INTO password_history (user_id, password_hash, created_at) VALUES (?, ?, ?)').run(info.lastInsertRowid, pwHash, now);

  logAudit(db, req.adminSession.user.email, 'user_create', 'user', cleanEmail, { role }, getClientIp(req));
  recordSecurityAlert(db, 'info', 'user_management', `New staff user provisioned (${cleanEmail} as ${role})`, req.adminSession.user.email, getClientIp(req), cleanEmail);
  res.json({ ok: true });
});

app.post('/api/admin/users/:id/reset-token', requireAdmin('users', { requireReauth: true }), (req, res) => {
  const target = db.prepare('SELECT id, email FROM users WHERE id = ?').get(Number(req.params.id));
  if (!target) return res.status(404).json({ ok: false, error: 'User not found.' });
  const rawToken = crypto.randomBytes(24).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  db.prepare('INSERT INTO password_reset_tokens (token_hash, user_id, expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(tokenHash, target.id, Date.now() + 1000 * 60 * 15, req.adminSession.user.email, new Date().toISOString());
  logAudit(db, req.adminSession.user.email, 'password_reset_issued', 'user', target.email, {}, getClientIp(req));
  res.json({ ok: true, oneTimeToken: rawToken, expiresInMinutes: 15 });
});

app.get('/api/admin/audit-logs', requireAdmin('security_read'), (req, res) => {
  res.json({ ok: true, logs: db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 100').all() });
});

app.get('/api/admin/security-alerts', requireAdmin('security_read'), (req, res) => {
  res.json({ ok: true, alerts: db.prepare('SELECT * FROM security_alerts ORDER BY id DESC LIMIT 60').all() });
});

app.post('/api/admin/security-alerts/:id/ack', requireAdmin('security_read'), (req, res) => {
  db.prepare('UPDATE security_alerts SET acknowledged = 1 WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

app.get('/api/admin/backup/database', requireAdmin('export'), (req, res) => {
  const snapshot = {
    exported_at: new Date().toISOString(),
    products: db.prepare('SELECT * FROM products').all(),
    collections: db.prepare('SELECT * FROM collections').all(),
    pages: db.prepare('SELECT * FROM pages').all(),
    orders: db.prepare('SELECT id, order_number, financial_status, fulfillment_status, subtotal, discount_amount, shipping_amount, total_amount, created_at FROM orders').all(),
    site_config: db.prepare('SELECT * FROM site_config').all()
  };
  res.setHeader('Content-Disposition', 'attachment; filename="needle-touch-backup.json"');
  res.json(snapshot);
});

// Phase 16: Real SQLite Backup + Integrity & Restore Verification
app.post('/api/admin/backup/verify-restore', requireAdmin('export'), (req, res) => {
  const { DatabaseSync } = require('node:sqlite');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFile = path.join(BACKUPS_DIR, `needle-touch-backup-${stamp}.db`);
  db.exec(`VACUUM INTO '${backupFile.replace(/'/g, "''")}'`);
  const verifyDb = new DatabaseSync(backupFile, { readOnly: true });
  const integrity = verifyDb.prepare('PRAGMA integrity_check').get();
  const counts = {
    products: verifyDb.prepare('SELECT COUNT(*) AS c FROM products').get().c,
    collections: verifyDb.prepare('SELECT COUNT(*) AS c FROM collections').get().c,
    pages: verifyDb.prepare('SELECT COUNT(*) AS c FROM pages').get().c,
    orders: verifyDb.prepare('SELECT COUNT(*) AS c FROM orders').get().c
  };
  verifyDb.close();
  const bytes = fs.statSync(backupFile).size;
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(backupFile)).digest('hex');
  logAudit(db, req.adminSession.user.email, 'backup_verified', 'database', path.basename(backupFile), { bytes, counts, integrity }, getClientIp(req));
  res.json({ ok: true, backupFile: path.basename(backupFile), bytes, sha256, integrity, counts });
});

// Protected Shopify Exporter Endpoints (Phase 4 & 8 fix — never unauthenticated!)
function resolveExportFile(relPath) {
  const writableCandidate = path.join(WRITABLE_EXPORT_DIR, relPath);
  if (fs.existsSync(writableCandidate)) return writableCandidate;
  const staticCandidate = path.join(STATIC_EXPORT_DIR, relPath);
  if (fs.existsSync(staticCandidate)) return staticCandidate;
  return null;
}

app.get('/export', (req, res) => res.redirect('/admin'));
app.post('/api/export-shopify', requireAdmin('export'), async (req, res, next) => {
  try {
    const out = await runExport({ outDir: WRITABLE_EXPORT_DIR });
    logAudit(db, req.adminSession.user.email, 'shopify_export', 'theme', 'shopify-theme.zip', { bytes: out.zipInfo?.bytes }, getClientIp(req));
    res.json(out);
  } catch (err) {
    next(err);
  }
});
app.get('/api/download/shopify-theme.zip', requireAdmin('export'), (req, res) => {
  const p = resolveExportFile(path.join('theme', 'shopify-theme.zip'));
  if (!p) return res.status(404).send('Run EXPORT FOR SHOPIFY first.');
  res.download(p, 'needle-touch-shopify-theme.zip');
});
app.get('/api/download/products.csv', requireAdmin('export'), (req, res) => {
  const p = resolveExportFile(path.join('store-data', 'products.csv'));
  if (!p) return res.status(404).send('Run EXPORT FOR SHOPIFY first.');
  res.download(p, 'needle-touch-products.csv');
});

/* ============================================================================
   2. CUSTOMER-FACING STOREFRONT ROUTES (LIVE DB + LIQUID + SERVER PRICING)
   ============================================================================ */
app.get('/', async (req, res, next) => {
  try {
    const previewDraft = req.query.preview_draft === '1' && Boolean(getSessionFromReq(req)?.mfaVerified);
    const seo = getPublishedConfig('seo', previewDraft);
    res.send(await renderTemplate('index.json', { page_title: seo.default_title || 'Needle Touch | Contemporary Pakistani Pret & Unstitched' }, previewDraft));
  } catch (e) { next(e); }
});

app.get('/collections/:handle', async (req, res, next) => {
  try {
    const { collections } = getAllActiveCollectionsAndProducts();
    const col = collections[req.params.handle] || collections.all;
    res.send(await renderTemplate('collection.json', { collection: col, page_title: col.title }));
  } catch (e) { next(e); }
});

app.get('/products/:handle.js', (req, res) => {
  const { products } = getAllActiveCollectionsAndProducts();
  const prod = products.find((p) => p.handle === req.params.handle);
  if (!prod) return res.status(404).json({ error: 'Not found' });
  res.json(prod);
});

app.get('/products/:handle', async (req, res, next) => {
  try {
    const { products } = getAllActiveCollectionsAndProducts();
    const prod = products.find((p) => p.handle === req.params.handle);
    if (!prod) return res.status(404).send(await renderTemplate('404.json', { page_title: '404 Not Found' }));
    const productReviews = db.prepare(`
      SELECT id, product_handle, author_name, rating, title, body, verified_purchase, created_at
      FROM reviews WHERE status = 'approved' AND product_handle = ?
      ORDER BY id DESC LIMIT 30
    `).all(prod.handle);
    const tpl = prod.gift_card ? 'product.gift-card.json' : 'product.json';
    res.send(await renderTemplate(tpl, { product: prod, product_reviews: productReviews, page_title: prod.title, page_description: prod.description }));
  } catch (e) { next(e); }
});

// Storefront Pages + Aliases (Zero 404s on any footer/menu link)
const PAGE_HANDLE_ALIASES = {
  'fabric-guide': '__fabric_template__',
  'fabric': '__fabric_template__',
  'shipping-information': 'shipping-policy',
  'shipping-and-delivery': 'shipping-policy',
  'exchange-returns': 'exchange-return-policy',
  'return-policy': 'exchange-return-policy',
  'refund-policy': 'exchange-return-policy',
  'cancellation-policy': 'exchange-return-policy',
  'terms-and-conditions': 'terms-conditions',
  'terms-of-service': 'terms-conditions'
};

app.get('/pages/:slug', async (req, res, next) => {
  try {
    const rawSlug = String(req.params.slug || '').toLowerCase();
    const mappedSlug = PAGE_HANDLE_ALIASES[rawSlug] || rawSlug;
    const tplMap = {
      'contact-us': 'page.contact.json',
      'faqs': 'page.faqs.json',
      '__fabric_template__': 'page.fabric.json',
      'track-order': 'page.order-tracking.json',
      'wishlist': 'page.wishlist.json',
      'size-guide': 'page.size-guide.json'
    };
    if (tplMap[mappedSlug]) {
      return res.send(await renderTemplate(tplMap[mappedSlug], { page_title: rawSlug.replace(/-/g, ' ') }));
    }

    const pg = db.prepare('SELECT * FROM pages WHERE handle = ? AND visible = 1').get(mappedSlug);
    if (pg) {
      const sp = getPublishedConfig('shipping_payments');
      const brand = getPublishedConfig('brand');
      const rawContent = JSON.parse(pg.published_json || '{}');
      const isContractualPolicy = ['shipping-policy', 'exchange-return-policy', 'payment-policy', 'terms-conditions', 'privacy-policy'].includes(pg.handle);
      const content = isContractualPolicy ? rawContent : resolvePageContentTokens(rawContent, sp, brand);
      if (pg.handle === 'privacy-policy' || pg.template_suffix === 'privacy') {
        return res.send(await renderTemplate('page.privacy.json', {
          page: {
            title: pg.title,
            effective_date: pg.effective_date,
            last_updated: pg.last_updated,
            intro: content.intro || '',
            sections: content.sections || []
          },
          page_title: pg.title
        }));
      }
      const dateBar = pg.last_updated ? `<p style="font-size:12.5px;color:var(--z-ink-body);margin-top:-6px;margin-bottom:18px;">${pg.effective_date ? `Effective: ${pg.effective_date} &bull; ` : ''}Last Reviewed: ${pg.last_updated}</p>` : '';
      const htmlBody = dateBar + (content.intro ? `<p>${content.intro}</p>` : '') +
        (content.sections || []).map((s) => `<h2 id="${escHtml(s.id || '')}">${s.heading}</h2>${s.body}`).join('');
      return res.send(await renderTemplate('page.json', {
        page: { title: pg.title, content: htmlBody },
        page_title: pg.title
      }));
    }
    res.status(404).send(await renderTemplate('404.json', { page_title: '404 Not Found' }));
  } catch (e) { next(e); }
});

app.get('/search/suggest.json', rateLimit('search', 60000, 60), (req, res) => {
  const q = String(req.query.q || '').toLowerCase().slice(0, 80);
  const { products } = getAllActiveCollectionsAndProducts();
  const matched = products.filter((p) =>
    p.title.toLowerCase().includes(q) || p.tags.some((t) => t.toLowerCase().includes(q)) || p.description.toLowerCase().includes(q)
  ).slice(0, 5);
  res.json({
    resources: { results: { products: matched.map((p) => ({ title: p.title, url: p.url, image: p.featured_image, price: String(p.price / 100) })) } }
  });
});

app.get('/search', rateLimit('search', 60000, 60), async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, 80);
    const ql = q.toLowerCase();
    const { products } = getAllActiveCollectionsAndProducts();
    const results = q ? products.filter((p) =>
      p.title.toLowerCase().includes(ql) || p.tags.some((t) => t.toLowerCase().includes(ql)) || p.description.toLowerCase().includes(ql)
    ) : [];
    res.send(await renderTemplate('search.json', { search: { performed: Boolean(q), terms: q, results_count: results.length, results }, page_title: q ? `Search: ${q}` : 'Search' }));
  } catch (e) { next(e); }
});

// Cart Endpoints (Authoritative Product & Inventory Lookup + Per-Session Isolation)
app.get('/cart.js', (req, res) => {
  res.json(recalcAuthoritativeCart());
});
app.post('/cart/add.js', rateLimit('cart_add', 60000, 120), (req, res) => {
  const activeCart = getActiveCart();
  const variantId = Number(req.body.id);
  const qty = Math.max(1, Math.min(20, Math.floor(Number(req.body.quantity || 1))));
  const { products } = getAllActiveCollectionsAndProducts();
  let foundProd = null, foundVar = null;
  for (const p of products) {
    const v = p.variants.find((x) => x.id === variantId);
    if (v) { foundProd = p; foundVar = v; break; }
  }
  if (!foundVar || !foundVar.available) return res.status(422).json({ description: 'Selected option is currently out of stock.' });
  const existing = activeCart.items.find((it) => it.variant_id === variantId);
  if (existing) {
    existing.quantity = Math.min(20, existing.quantity + qty);
  } else {
    activeCart.items.push({ variant_id: foundVar.id, quantity: qty });
  }
  res.json(recalcAuthoritativeCart(activeCart));
});
app.post('/cart/change.js', (req, res) => {
  const activeCart = getActiveCart();
  const line = Number(req.body.line), qty = Math.floor(Number(req.body.quantity));
  if (line >= 1 && line <= activeCart.items.length) {
    if (qty <= 0) activeCart.items.splice(line - 1, 1);
    else activeCart.items[line - 1].quantity = Math.min(20, qty);
    recalcAuthoritativeCart(activeCart);
  }
  res.json(activeCart);
});
app.post('/cart/replace-variant.js', (req, res) => {
  const activeCart = getActiveCart();
  const line = Number(req.body.line);
  const nextId = Number(req.body.id);
  if (!Number.isInteger(line) || line < 1 || line > activeCart.items.length) {
    return res.status(400).json({ ok: false, error: 'Cart line item not found.' });
  }
  const currentItem = activeCart.items[line - 1];
  const { products } = getAllActiveCollectionsAndProducts();
  const prod = products.find((p) => p.id === currentItem.product_id);
  const nextVar = prod?.variants?.find((v) => v.id === nextId);
  if (!nextVar || !nextVar.available) {
    return res.status(400).json({ ok: false, error: 'Selected size or option is sold out or unavailable.' });
  }
  currentItem.id = nextId;
  currentItem.variant_id = nextId;
  recalcAuthoritativeCart(activeCart);
  res.json({ ok: true, ...activeCart });
});
app.post('/cart/update.js', (req, res) => {
  const activeCart = getActiveCart();
  if (typeof req.body.note === 'string') activeCart.note = req.body.note.slice(0, 500);
  if (typeof req.body.discount_code === 'string') activeCart.discount_code = req.body.discount_code.trim().toUpperCase().slice(0, 32);
  recalcAuthoritativeCart(activeCart);
  res.json(activeCart);
});
app.post('/api/cart/quote', (req, res) => {
  const { discountCode = '', shippingMethod = 'standard', country = 'Pakistan', paymentMethod = 'cod' } = req.body || {};
  const q = calculateServerOrderQuote({ discountCode, shippingMethod, country, paymentMethod });
  res.json({ ok: true, ...q });
});
app.get('/cart', async (req, res, next) => {
  try { res.send(await renderTemplate('cart.json', { page_title: 'Shopping Cart' })); } catch (e) { next(e); }
});
app.post('/cart', (req, res) => {
  const activeCart = getActiveCart();
  if (typeof req.body.note === 'string') activeCart.note = req.body.note.slice(0, 500);
  if (typeof req.body.discount === 'string') activeCart.discount_code = req.body.discount.trim().toUpperCase().slice(0, 32);
  recalcAuthoritativeCart(activeCart);
  res.redirect('/checkout');
});

// Storefront Customer Reviews (Real Moderation & Honest Verified-Purchase Check)
app.get('/api/reviews', (req, res) => {
  const ph = String(req.query.product || '').trim();
  const rows = ph
    ? db.prepare("SELECT id, product_handle, author_name, rating, title, body, verified_purchase, created_at FROM reviews WHERE status = 'approved' AND product_handle = ? ORDER BY id DESC LIMIT 50").all(ph)
    : db.prepare("SELECT id, product_handle, author_name, rating, title, body, verified_purchase, created_at FROM reviews WHERE status = 'approved' AND (product_handle IS NULL OR product_handle = '') ORDER BY id DESC LIMIT 20").all();
  res.json({ ok: true, reviews: rows });
});

app.post('/api/reviews', rateLimit('review_submit', 600000, 10), (req, res) => {
  const { productHandle = '', authorName = '', authorEmail = '', rating, title = '', body = '' } = req.body || {};
  const cleanName = String(authorName || '').trim().slice(0, 80);
  const cleanEmail = String(authorEmail || '').trim().toLowerCase();
  const rVal = Math.floor(Number(rating));
  const cleanTitle = String(title || '').trim().slice(0, 100);
  const cleanBody = String(body || '').trim().slice(0, 1000);
  const cleanHandle = String(productHandle || '').trim().slice(0, 80);

  if (!cleanName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || Number.isNaN(rVal) || rVal < 1 || rVal > 5 || cleanBody.length < 8) {
    return res.status(400).json({ ok: false, error: 'Name, valid email, rating (1-5), and review text (min 8 chars) are required.' });
  }
  if (cleanHandle) {
    const prodExists = db.prepare('SELECT id FROM products WHERE handle = ?').get(cleanHandle);
    if (!prodExists) return res.status(404).json({ ok: false, error: 'Target product not found.' });
  }

  // Strictly derive verified_purchase ONLY from authentic server order history (never fabricate)
  const matchingOrder = db.prepare(`
    SELECT id FROM orders WHERE LOWER(customer_email) = ? AND (financial_status = 'paid' OR fulfillment_status IN ('fulfilled', 'delivered'))
    LIMIT 1
  `).get(cleanEmail);
  const verified = matchingOrder ? 1 : 0;

  db.prepare(`
    INSERT INTO reviews (product_handle, author_name, author_email, rating, title, body, verified_purchase, status, ip_address, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
  `).run(cleanHandle, cleanName, cleanEmail, rVal, cleanTitle, cleanBody, verified, getClientIp(req), new Date().toISOString());

  res.status(201).json({ ok: true, status: 'pending', message: 'Thank you! Your review has been queued for moderator approval.' });
});

// Storefront Customer Contact & Real Order Tracking (Never Fake!)
app.post('/api/contact', rateLimit('contact_form', 600000, 8), (req, res) => {
  const { name, email, body, orderNumber = '' } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || !body) {
    return res.status(400).json({ ok: false, error: 'Name, valid email, and message are required.' });
  }
  db.prepare('INSERT INTO contact_inquiries (name, email, order_number, message, client_ip, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(String(name).trim().slice(0, 120), cleanEmail, String(orderNumber).trim().slice(0, 40), String(body).trim().slice(0, 2000), getClientIp(req), new Date().toISOString());
  res.json({ ok: true, message: 'Thank you. Your inquiry has been logged with our Needle Touch concierge desk.' });
});

app.get('/api/orders/track', rateLimit('track_order', 300000, 40), (req, res) => {
  const num = String(req.query.orderNumber || '').trim().toUpperCase();
  const contact = String(req.query.email || '').trim().toLowerCase();
  if (!num || !contact) {
    return res.status(400).json({ ok: false, found: false, message: 'Order number and checkout email are required.' });
  }
  const order = db.prepare(`
    SELECT order_number, customer_email, payment_method, financial_status, fulfillment_status,
           courier_name, tracking_number, tracking_url, cod_payable_pkr, total_amount, created_at
    FROM orders WHERE UPPER(order_number) = ? AND LOWER(customer_email) = ?
  `).get(num, contact);
  if (!order) {
    return res.status(404).json({
      ok: false,
      found: false,
      message: 'No verified local order matches that Order Number and Email. For live Shopify orders, sign in to My Account.'
    });
  }
  res.json({
    ok: true,
    found: true,
    order: {
      orderNumber: order.order_number,
      paymentMethod: order.payment_method,
      financialStatus: order.financial_status,
      fulfillmentStatus: order.fulfillment_status,
      courierName: order.courier_name || '',
      trackingNumber: order.tracking_number || '',
      trackingUrl: order.tracking_url || '',
      codPayablePkr: order.cod_payable_pkr || 0,
      totalAmount: order.total_amount,
      createdAt: order.created_at
    }
  });
});

// Storefront Customer Accounts — Shopify New Customer Accounts (Passwordless Email Verification + OIDC PKCE; ZERO Customer TOTP, ZERO Legacy Mutations)
app.get('/account/login', async (req, res, next) => {
  try {
    const cust_csrf = getOrIssueCustomerCsrf(req, res);
    res.send(await renderTemplate('customers/login.json', {
      page_title: 'Customer Login',
      new_customer_accounts_connected: shopifyClient.getShopifyConfig().hasNewCustomerAccounts,
      cust_csrf,
      recovery_notice: req.query.notice ? String(req.query.notice).slice(0, 180) : '',
      login_error: req.query.err ? String(req.query.err).slice(0, 200) : ''
    }));
  } catch (e) { next(e); }
});

app.get('/account/register', async (req, res, next) => {
  try {
    const cust_csrf = getOrIssueCustomerCsrf(req, res);
    res.send(await renderTemplate('customers/register.json', {
      page_title: 'Create Account',
      new_customer_accounts_connected: shopifyClient.getShopifyConfig().hasNewCustomerAccounts,
      cust_csrf,
      register_error: req.query.err ? String(req.query.err).slice(0, 200) : ''
    }));
  } catch (e) { next(e); }
});

function startShopifyCustomerOidc(req, res, fallbackPath) {
  if (!verifyCustomerCsrf(req)) {
    return res.status(403).send(`Security token expired or missing. <a href="${fallbackPath}">Reload</a>`);
  }
  const emailHint = String(req.body?.email || req.body?.customer?.email || '').trim().toLowerCase();
  if (emailHint && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailHint)) {
    return res.redirect(`${fallbackPath}?err=` + encodeURIComponent('Please enter a valid email address.'));
  }
  const cfg = shopifyClient.getShopifyConfig();
  if (!cfg.hasNewCustomerAccounts) {
    return res.redirect(`${fallbackPath}?err=` + encodeURIComponent('Shopify New Customer Accounts are not yet configured (requires SHOPIFY_STORE_DOMAIN, SHOPIFY_SHOP_ID, and SHOPIFY_CUSTOMER_ACCOUNT_CLIENT_ID with callback /account/callback).'));
  }

  const state = crypto.randomBytes(16).toString('hex');
  const nonce = crypto.randomBytes(16).toString('hex');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  const origin = `${req.protocol}://${req.get('host')}`;
  const oidcCookie = signCustomerCookie({ state, nonce, codeVerifier, exp: Date.now() + 600000 });
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.append('Set-Cookie', `nt_cust_oidc=${encodeURIComponent(oidcCookie)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600${isHttps ? '; Secure' : ''}`);

  const authUrl = shopifyClient.buildCustomerOidcAuthUrl({ state, nonce, codeChallenge, origin, loginHint: emailHint });
  return res.redirect(authUrl);
}

app.post('/account/authorize', rateLimit('cust_login', 300000, 15), (req, res) => startShopifyCustomerOidc(req, res, '/account/login'));
app.post('/account/login', rateLimit('cust_login', 300000, 15), (req, res) => startShopifyCustomerOidc(req, res, '/account/login'));
app.post('/account/register', rateLimit('cust_reg', 300000, 10), (req, res) => startShopifyCustomerOidc(req, res, '/account/register'));

app.post('/account/recover', rateLimit('cust_recover', 300000, 8), (req, res) => {
  if (!verifyCustomerCsrf(req)) {
    return res.status(403).send('Security token expired or missing. <a href="/account/login">Reload Sign In</a>');
  }
  return res.redirect('/account/login?notice=' + encodeURIComponent('Shopify New Customer Accounts are passwordless: enter your email to sign in with a one-time email verification code.'));
});

app.get('/account/callback', async (req, res) => {
  const code = String(req.query.code || '').trim();
  const state = String(req.query.state || '').trim();
  const oidc = readCustomerCookie(req, 'nt_cust_oidc');
  res.append('Set-Cookie', 'nt_cust_oidc=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');

  if (!code || !state || !oidc || !oidc.state || state.length !== oidc.state.length
    || !crypto.timingSafeEqual(Buffer.from(state), Buffer.from(oidc.state))) {
    return res.redirect('/account/login?err=' + encodeURIComponent('Invalid or expired Shopify Customer Account OAuth state. Please try signing in again.'));
  }

  const origin = `${req.protocol}://${req.get('host')}`;
  const tokRes = await shopifyClient.exchangeCustomerOidcCode({ code, codeVerifier: oidc.codeVerifier, origin });
  if (!tokRes.ok || !tokRes.data?.access_token) {
    return res.redirect('/account/login?err=' + encodeURIComponent('Unable to complete Shopify Customer Account verification. Check Client ID and callback URI configuration.'));
  }

  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const sessionVal = signCustomerCookie({
    accessToken: tokRes.data.access_token,
    idToken: tokRes.data.id_token || '',
    exp: Date.now() + (Number(tokRes.data.expires_in || 3600) * 1000)
  });
  res.append('Set-Cookie', `nt_cust_session=${encodeURIComponent(sessionVal)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400${isHttps ? '; Secure' : ''}`);
  return res.redirect('/account');
});

app.get('/account', async (req, res, next) => {
  try {
    const sess = readCustomerCookie(req, 'nt_cust_session');
    const cfg = shopifyClient.getShopifyConfig();
    if (sess && sess.accessToken && cfg.hasNewCustomerAccounts) {
      const prof = await shopifyClient.getNewCustomerProfile(sess.accessToken);
      const cust = prof.data?.customer;
      if (cust) {
        const orders = (cust.orders?.nodes || []).map((o) => {
          const ff = o.fulfillments?.nodes?.[0];
          const tr = ff?.trackingInformation?.[0];
          return {
            name: o.name,
            created_at: o.processedAt,
            financial_status_label: o.financialStatus,
            fulfillment_status_label: o.fulfillmentStatus,
            courier_name: tr?.company || '',
            tracking_number: tr?.number || '',
            tracking_url: tr?.url || '',
            total_price: Math.round(Number(o.totalPrice?.amount || 0) * 100),
            customer_url: o.statusPageUrl || '/account'
          };
        });
        const defAddr = cust.defaultAddress || null;
        return res.send(await renderTemplate('customers/account.json', {
          customer: {
            name: `${cust.firstName || ''} ${cust.lastName || ''}`.trim() || cust.emailAddress?.emailAddress || 'Customer',
            email: cust.emailAddress?.emailAddress || '',
            orders,
            default_address: defAddr,
            addresses: cust.addresses?.nodes || []
          },
          shopify_connected: true,
          page_title: 'My Account'
        }));
      }
    }

    // Strict isolation when unauthenticated: zero orders or profiles leaked
    return res.send(await renderTemplate('customers/account.json', {
      customer: null,
      shopify_connected: cfg.hasNewCustomerAccounts,
      page_title: 'My Account'
    }));
  } catch (e) { next(e); }
});

app.all('/account/logout', (req, res) => {
  const sess = readCustomerCookie(req, 'nt_cust_session');
  res.append('Set-Cookie', 'nt_cust_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.append('Set-Cookie', 'nt_cust_oidc=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  const origin = `${req.protocol}://${req.get('host')}`;
  const logoutUrl = sess?.idToken ? shopifyClient.buildCustomerOidcLogoutUrl({ idToken: sess.idToken, origin }) : null;
  res.redirect(logoutUrl || '/');
});

// Checkout, Verified Pakistan Payments, Order Confirmation & Shopify Order Creation
app.get('/checkout', (req, res) => {
  const brand = getPublishedConfig('brand');
  const payStatus = getMaskedPaymentStatus();
  const sp = payStatus.shipping_payments;
  const readiness = payStatus.providerReadiness;
  const extMethods = (sp.extensible_methods || []).filter((m) => m && m.enabled);

  const defaultPay = sp.cod_enabled !== false
    ? 'cod'
    : (sp.jazzcash?.enabled ? 'jazzcash' : (sp.card?.enabled ? 'card' : (sp.manual_transfer?.enabled ? 'manual_transfer' : (extMethods[0]?.id || 'cod'))));

  const activeCart = recalcAuthoritativeCart();
  const quote = calculateServerOrderQuote({
    discountCode: activeCart.discount_code,
    shippingMethod: 'standard',
    country: 'Pakistan',
    paymentMethod: defaultPay
  });

  const itemsHtml = quote.items.map((it) => `
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:14px;">
      <div style="position:relative;width:54px;height:72px;border:1px solid #ddd;background:#fff;flex-shrink:0;">
        <img src="${escHtml(it.image)}" alt="" style="width:100%;height:100%;object-fit:cover;">
        <span style="position:absolute;top:-7px;right:-7px;background:#666;color:#fff;border-radius:99px;min-width:20px;height:20px;font-size:11px;display:flex;align-items:center;justify-content:center;">${it.quantity}</span>
      </div>
      <div style="flex:1;min-width:0;">
        <div style="font-size:13.5px;font-weight:500;">${escHtml(it.product_title)}</div>
        <div style="font-size:12px;color:#666;">${escHtml(it.variant_title || 'Standard')} &bull; PKR ${Math.round(it.final_price / 100).toLocaleString('en-PK')}</div>
      </div>
      <div style="font-size:13.5px;font-weight:500;">Rs. ${Math.round(it.final_line_price / 100).toLocaleString('en-PK')}</div>
    </div>`).join('') || '<p style="color:#666;">Your bag is empty. <a href="/collections/new-arrivals">Browse collections</a></p>';

  const paymentOptionsHtml = [];
  if (sp.cod_enabled !== false) {
    paymentOptionsHtml.push(`
      <label class="rad-box">
        <span>
          <input type="radio" name="pay" value="cod" ${defaultPay === 'cod' ? 'checked' : ''}>
          <strong>${escHtml(sp.cod_label || 'Cash on Delivery (COD)')}</strong>
          <small style="display:block;color:#666;margin:3px 0 0 22px;">${escHtml(sp.cod_instructions || `Pay in cash upon parcel arrival (Pakistan orders below Rs. ${quote.codCap.toLocaleString('en-PK')}).`)}</small>
        </span>
        <strong style="white-space:nowrap;">${Number(sp.standard_shipping_fee ?? 150) === 0 ? 'FREE' : 'Rs. ' + Number(sp.standard_shipping_fee ?? 150)}</strong>
      </label>`);
  }
  if (sp.jazzcash?.enabled) {
    const jcBadge = readiness.jazzcash === 'active'
      ? '<span style="color:#166534;font-size:11px;font-weight:600;">Gateway Ready</span>'
      : '<span style="color:#9a3412;font-size:11px;font-weight:600;">Requires Merchant Credentials</span>';
    paymentOptionsHtml.push(`
      <label class="rad-box">
        <span>
          <input type="radio" name="pay" value="jazzcash" ${defaultPay === 'jazzcash' ? 'checked' : ''}>
          <strong>${escHtml(sp.jazzcash.display_name || 'JazzCash Mobile Wallet / Voucher / Card')}</strong>
          <small style="display:block;color:#666;margin:3px 0 0 22px;">Redirects cleanly to official JazzCash portal with HMAC-SHA256 verification. ${escHtml(sp.jazzcash.instructions || '')}</small>
        </span>
        ${jcBadge}
      </label>`);
  }
  if (sp.card?.enabled) {
    const cardBadge = readiness.card === 'active'
      ? '<span style="color:#166534;font-size:11px;font-weight:600;">Tokenized Handoff Ready</span>'
      : '<span style="color:#9a3412;font-size:11px;font-weight:600;">Requires Shopify / Merchant Keys</span>';
    paymentOptionsHtml.push(`
      <label class="rad-box">
        <span>
          <input type="radio" name="pay" value="card" ${defaultPay === 'card' ? 'checked' : ''}>
          <strong>${escHtml(sp.card.display_name || 'Debit / Credit Card (Visa / Mastercard)')}</strong>
          <small style="display:block;color:#666;margin:3px 0 0 22px;">Processed exclusively via tokenized gateway / Shopify Checkout &mdash; raw card numbers and CVV are never collected here.</small>
        </span>
        ${cardBadge}
      </label>`);
  }
  if (sp.manual_transfer?.enabled) {
    const man = sp.manual_transfer;
    paymentOptionsHtml.push(`
      <label class="rad-box" style="flex-direction:column;align-items:stretch;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <span>
            <input type="radio" name="pay" value="manual_transfer" ${defaultPay === 'manual_transfer' ? 'checked' : ''}>
            <strong>${escHtml(man.display_name || 'Bank Transfer / Manual Wallet')}</strong>
          </span>
          <span style="color:#9a3412;font-size:11px;font-weight:600;">Manual Verification</span>
        </div>
        <div id="manual-bank-details" style="display:${defaultPay === 'manual_transfer' ? 'block' : 'none'};margin:10px 0 0 22px;padding:10px 12px;background:#faf9f6;border:1px solid #e5e5e5;font-size:12.5px;line-height:1.5;">
          <div><strong>Bank / Wallet:</strong> ${escHtml(man.bank_name || 'Configure in Owner Admin')}</div>
          <div><strong>Account Title:</strong> ${escHtml(man.account_title || '—')} &bull; <strong>Account #:</strong> ${escHtml(man.account_number || '—')}</div>
          ${man.iban ? `<div><strong>IBAN:</strong> ${escHtml(man.iban)}</div>` : ''}
          ${man.instructions ? `<div style="color:#555;margin-top:4px;">${escHtml(man.instructions)}</div>` : ''}
          <input class="fld" id="c-manual-ref" type="text" placeholder="Transfer Reference / Transaction ID (optional)" style="margin:8px 0 0;background:#fff;">
        </div>
      </label>`);
  }
  for (const em of extMethods) {
    paymentOptionsHtml.push(`
      <label class="rad-box">
        <span>
          <input type="radio" name="pay" value="${escHtml(em.id)}" ${defaultPay === em.id ? 'checked' : ''}>
          <strong>${escHtml(em.display_name || em.id)}</strong>
          <small style="display:block;color:#666;margin:3px 0 0 22px;">${escHtml(em.instructions || 'Server-configured payment method.')}</small>
        </span>
        <span style="font-size:11px;color:#555;">Manual / Custom</span>
      </label>`);
  }

  const idemp = crypto.randomUUID();
  res.send(`<!doctype html>
  <html lang="en">
  <head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Checkout &ndash; ${escHtml(brand.brand_name || 'Needle Touch')}</title>
    <link rel="icon" type="image/png" href="${escHtml(brand.favicon || '/assets/needle-touch-favicon.png')}">
    <link href="https://fonts.googleapis.com/css2?family=Figtree:wght@400;500;600;700&display=swap" rel="stylesheet">
    <style>
      body{margin:0;font-family:Figtree,sans-serif;color:#111;background:#fff;}
      .chk-head{border-bottom:1px solid #e5e5e5;padding:16px 36px;display:flex;justify-content:space-between;align-items:center;max-width:1120px;margin:0 auto;box-sizing:border-box;}
      .chk-grid{max-width:1120px;margin:0 auto;display:grid;grid-template-columns:1.15fr 0.85fr;min-height:85vh;}
      .chk-left{padding:32px 36px;border-right:1px solid #e5e5e5;}
      .chk-right{background:#f5f5f5;padding:32px 36px;}
      @media(max-width:860px){.chk-head{padding:14px 16px;}.chk-grid{grid-template-columns:1fr;}.chk-left{border-right:0;padding:22px 16px;}.chk-right{order:-1;padding:22px 16px;}.row2,.row3{grid-template-columns:1fr !important;}}
      .fld{width:100%;box-sizing:border-box;padding:11px 12px;border:1px solid #d4d4d4;border-radius:4px;margin-bottom:12px;font-size:14px;font-family:inherit;}
      .row2{display:grid;grid-template-columns:1fr 1fr;gap:12px;}
      .row3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;}
      .rad-box{border:1px solid #d4d4d4;border-radius:4px;padding:13px 14px;margin-bottom:10px;background:#fff;display:flex;justify-content:space-between;align-items:center;cursor:pointer;gap:12px;}
      .btn-black{width:100%;background:#000;color:#fff;border:0;padding:15px;font-size:15px;font-weight:600;border-radius:4px;cursor:pointer;}
      .btn-black:disabled{opacity:0.55;cursor:not-allowed;}
      .chk-err{background:#fff1f2;border:1px solid #fecdd3;color:#9f1239;padding:10px 12px;font-size:13px;margin-bottom:14px;display:none;border-radius:4px;}
    </style>
  </head>
  <body>
    <header class="chk-head">
      <a href="/" style="display:inline-flex;align-items:center;"><img src="${escHtml(brand.logo_dark || '/assets/needle-touch-logo-dark.png')}" alt="${escHtml(brand.brand_name || 'Needle Touch')}" style="height:46px;width:auto;"></a>
      <a href="/cart" style="font-size:13px;color:#111;text-decoration:underline;">Return to Bag</a>
    </header>
    <main class="chk-grid" role="main">
      <div class="chk-left">
        <div id="chk-err" class="chk-err" role="alert"></div>
        <form id="chk-form">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <h2 style="margin:0;font-size:19px;">Contact</h2>
            <a href="/account/login" style="font-size:13px;color:#111;">Sign in</a>
          </div>
          <input class="fld" id="c-email" type="email" required placeholder="Email address">
          <label style="display:flex;align-items:center;gap:8px;font-size:12.5px;margin-bottom:8px;"><input type="checkbox" id="c-mkt"> Email me with new arrivals and offers (Shopify Marketing Consent)</label>
          <label style="display:flex;align-items:center;gap:8px;font-size:12.5px;margin-bottom:16px;"><input type="checkbox" id="c-wa-optin"> Send WhatsApp order confirmation &amp; courier tracking updates (WhatsApp Business API opt-in)</label>

          <h2 style="margin:18px 0 10px;font-size:19px;">Delivery Address</h2>
          <select class="fld" id="c-country"><option selected>Pakistan</option><option>United Kingdom</option><option>United Arab Emirates</option><option>United States</option><option>Canada</option></select>
          <div class="row2">
            <input class="fld" id="c-fn" type="text" required placeholder="First name">
            <input class="fld" id="c-ln" type="text" required placeholder="Last name">
          </div>
          <input class="fld" id="c-addr" type="text" required placeholder="House #, Street, Sector / Landmark">
          <div class="row3">
            <input class="fld" id="c-city" type="text" required placeholder="City (e.g. Lahore)">
            <select class="fld" id="c-province" required>
              <option value="">Province / Region</option>
              <option value="Punjab">Punjab</option>
              <option value="Sindh">Sindh</option>
              <option value="Islamabad Capital Territory">Islamabad Capital Territory</option>
              <option value="Khyber Pakhtunkhwa">Khyber Pakhtunkhwa</option>
              <option value="Balochistan">Balochistan</option>
              <option value="Azad Kashmir">Azad Kashmir</option>
              <option value="Gilgit-Baltistan">Gilgit-Baltistan</option>
              <option value="International">International Region</option>
            </select>
            <input class="fld" id="c-zip" type="text" placeholder="Postal code (e.g. 54660)">
          </div>
          <input class="fld" id="c-phone" type="tel" required placeholder="Recipient phone number (03XX-XXXXXXX or +92...)">
          <textarea class="fld" id="c-note" rows="2" placeholder="Delivery instructions or stitching notes (optional)">${escHtml(activeCart.note || '')}</textarea>

          <h2 style="margin:18px 0 10px;font-size:19px;">Payment Method</h2>
          ${paymentOptionsHtml.join('') || '<p class="chk-err" style="display:block;">No payment method is currently enabled by the store owner.</p>'}
          <p style="margin:4px 0 18px;font-size:12.5px;color:#555;line-height:1.5;">
            Domestic shipping: <strong>${Number(sp.standard_shipping_fee ?? 150) === 0 ? 'FREE' : 'Rs. ' + Number(sp.standard_shipping_fee ?? 150).toLocaleString('en-PK')}</strong>${Number(sp.free_shipping_threshold_pkr || 0) > 0 ? ` (FREE at Rs. ${Number(sp.free_shipping_threshold_pkr).toLocaleString('en-PK')}+)` : ''}${sp.prepaid_free_shipping ? ' (FREE on prepaid online orders)' : ''} &bull; International: <strong>Rs. ${Number(sp.international_shipping_fee ?? 3500).toLocaleString('en-PK')}</strong> &bull; COD limit &lt; Rs. ${quote.codCap.toLocaleString('en-PK')}. Unchecked consent boxes never auto-opt you into promotional messages.
          </p>
          <button type="submit" class="btn-black" id="chk-submit-btn">Complete order &bull; Rs. <span id="btn-tot">${quote.totalAmount.toLocaleString('en-PK')}</span></button>
          <div style="display:flex;justify-content:center;gap:14px;flex-wrap:wrap;margin-top:14px;font-size:12px;color:#555;">
            <a href="/pages/privacy-policy" target="_blank" rel="noopener" style="color:#111;text-decoration:underline;">Privacy Policy</a>
            <a href="/pages/terms-conditions" target="_blank" rel="noopener" style="color:#111;text-decoration:underline;">Terms &amp; Conditions</a>
            <a href="/pages/shipping-policy" target="_blank" rel="noopener" style="color:#111;text-decoration:underline;">Shipping Policy</a>
            <a href="/pages/exchange-return-policy" target="_blank" rel="noopener" style="color:#111;text-decoration:underline;">Returns, Exchanges &amp; Refunds</a>
          </div>
        </form>
      </div>
      <div class="chk-right">
        ${itemsHtml}
        <div style="display:flex;gap:8px;margin:18px 0;">
          <input id="disc-in" class="fld" style="margin:0;flex:1;" value="${escHtml(quote.appliedCode)}" placeholder="Discount code (e.g. NEEDLE10)">
          <button type="button" id="disc-btn" style="padding:0 18px;border:1px solid #ccc;background:#eaeaea;border-radius:4px;cursor:pointer;font-weight:600;">Apply</button>
        </div>
        <div id="disc-msg" style="font-size:12px;color:#428445;margin-bottom:10px;">${quote.discountAmount ? `${escHtml(quote.discountLabel)} (-Rs. ${quote.discountAmount.toLocaleString('en-PK')})` : ''}</div>
        <div style="display:flex;justify-content:space-between;margin-bottom:8px;font-size:14px;"><span>Subtotal</span><span id="sub-val">Rs. ${quote.subtotalPkr.toLocaleString('en-PK')}</span></div>
        <div style="display:flex;justify-content:space-between;margin-bottom:8px;font-size:14px;color:#428445;${quote.discountAmount ? '' : 'display:none;'}" id="disc-row"><span>Discount</span><span id="disc-val">-Rs. ${quote.discountAmount.toLocaleString('en-PK')}</span></div>
        <div style="display:flex;justify-content:space-between;margin-bottom:8px;font-size:14px;"><span>Shipping</span><span id="ship-val">${quote.shippingAmount === 0 && quote.subtotalPkr > 0 ? 'FREE' : 'Rs. ' + quote.shippingAmount}</span></div>
        <div style="display:flex;justify-content:space-between;font-size:18px;font-weight:700;border-top:1px solid #ddd;padding-top:12px;margin-top:8px;">
          <span>Total</span><span>PKR Rs. <span id="tot-val">${quote.totalAmount.toLocaleString('en-PK')}</span></span>
        </div>
      </div>
    </main>
    <footer style="max-width:1120px;margin:0 auto;padding:14px 16px;border-top:1px solid #e5e5e5;display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px 16px;font-size:12px;color:#666;">
      <span>&copy; ${new Date().getFullYear()} ${escHtml(brand.brand_name || 'Needle Touch')}. All rights reserved.</span>
      <span>Developed by Ali Hamza &middot; <a href="https://www.instagram.com/itx._.mian.ali/" target="_blank" rel="noopener noreferrer" style="color:#111;text-decoration:underline;">@itx._.mian.ali</a></span>
    </footer>
    <script>
      const idempotencyKey = ${JSON.stringify(idemp)};
      let currentCode = ${JSON.stringify(quote.appliedCode)};
      function toggleManualBox() {
        const pay = document.querySelector('input[name="pay"]:checked')?.value || 'cod';
        const mb = document.getElementById('manual-bank-details');
        if (mb) mb.style.display = pay === 'manual_transfer' ? 'block' : 'none';
      }
      async function refreshServerQuote() {
        toggleManualBox();
        const pay = document.querySelector('input[name="pay"]:checked')?.value || 'cod';
        const country = document.getElementById('c-country').value;
        const r = await fetch('/api/cart/quote', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ discountCode: currentCode, country, paymentMethod: pay })
        });
        const q = await r.json();
        document.getElementById('sub-val').textContent = 'Rs. ' + q.subtotalPkr.toLocaleString('en-PK');
        document.getElementById('ship-val').textContent = (q.shippingAmount === 0 && q.subtotalPkr > 0) ? 'FREE' : 'Rs. ' + q.shippingAmount;
        document.getElementById('tot-val').textContent = q.totalAmount.toLocaleString('en-PK');
        document.getElementById('btn-tot').textContent = q.totalAmount.toLocaleString('en-PK');
        const dr = document.getElementById('disc-row');
        if (q.discountAmount > 0) {
          dr.style.display = 'flex';
          document.getElementById('disc-val').textContent = '-Rs. ' + q.discountAmount.toLocaleString('en-PK');
          document.getElementById('disc-msg').style.color = '#428445';
          document.getElementById('disc-msg').textContent = q.discountLabel + ' applied (-Rs. ' + q.discountAmount.toLocaleString('en-PK') + ')';
        } else {
          dr.style.display = 'none';
          document.getElementById('disc-msg').style.color = q.discountError ? '#9f1239' : '#428445';
          document.getElementById('disc-msg').textContent = q.discountError || '';
        }
      }
      document.querySelectorAll('input[name="pay"]').forEach(r => r.addEventListener('change', refreshServerQuote));
      document.getElementById('c-country').addEventListener('change', refreshServerQuote);
      document.getElementById('disc-btn').addEventListener('click', () => {
        currentCode = document.getElementById('disc-in').value.trim().toUpperCase();
        refreshServerQuote();
      });
      document.getElementById('chk-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const errBox = document.getElementById('chk-err');
        const btn = document.getElementById('chk-submit-btn');
        errBox.style.display = 'none';
        btn.disabled = true;
        const pay = document.querySelector('input[name="pay"]:checked')?.value || 'cod';
        try {
          const res = await fetch('/api/orders/place', {
            method: 'POST', headers: {'Content-Type':'application/json'},
            body: JSON.stringify({
              idempotencyKey,
              email: document.getElementById('c-email').value,
              firstName: document.getElementById('c-fn').value,
              lastName: document.getElementById('c-ln').value,
              phone: document.getElementById('c-phone').value,
              address: document.getElementById('c-addr').value,
              city: document.getElementById('c-city').value,
              province: document.getElementById('c-province').value,
              postalCode: document.getElementById('c-zip').value,
              country: document.getElementById('c-country').value,
              note: document.getElementById('c-note').value,
              manualRef: document.getElementById('c-manual-ref')?.value || '',
              marketingOptIn: document.getElementById('c-mkt').checked,
              whatsappOptIn: document.getElementById('c-wa-optin').checked,
              paymentMethod: pay,
              discountCode: currentCode
            })
          });
          const d = await res.json();
          if (!res.ok || !d.ok) {
            errBox.style.display = 'block';
            errBox.textContent = d.error || 'Could not place order.';
            btn.disabled = false;
            return;
          }
          if (d.redirectPost && d.redirectPost.action && d.redirectPost.fields) {
            const f = document.createElement('form');
            f.method = 'POST';
            f.action = d.redirectPost.action;
            Object.entries(d.redirectPost.fields).forEach(([k, v]) => {
              const inp = document.createElement('input');
              inp.type = 'hidden';
              inp.name = k;
              inp.value = String(v ?? '');
              f.appendChild(inp);
            });
            document.body.appendChild(f);
            f.submit();
            return;
          }
          if (d.redirectUrl) {
            window.location.href = d.redirectUrl;
            return;
          }
          document.querySelector('.chk-grid').innerHTML = '<div style="grid-column:1/-1;max-width:620px;margin:48px auto;padding:36px;border:1px solid #ddd;text-align:center;"><h2>Order Recorded &mdash; ' + d.orderName + '</h2><p>Authoritative Total: <strong>PKR Rs. ' + d.total.toLocaleString('en-PK') + '</strong></p><p>Payment Status: <strong>' + d.financialStatus + '</strong> (' + d.paymentMethod + ')</p><a href="/" style="display:inline-block;margin-top:16px;background:#000;color:#fff;padding:12px 24px;text-decoration:none;">Continue Shopping</a></div>';
        } catch (err) {
          errBox.style.display = 'block';
          errBox.textContent = 'Network error submitting order. Please try again.';
          btn.disabled = false;
        }
      });
    </script>
  </body></html>`);
});

// Phase 5 & 6: ZERO TRUST FOR CLIENT TOTALS/DISCOUNTS/PAID FLAGS! Real Pakistan Payment Validation & Shopify Order Sync
app.post('/api/orders/place', rateLimit('order_place', 300000, 60), async (req, res) => {
  const b = req.body || {};
  const ip = getClientIp(req);
  const idempotencyKey = String(b.idempotencyKey || '').trim().slice(0, 80);
  if (!idempotencyKey) {
    return res.status(400).json({ ok: false, error: 'Missing checkout idempotencyKey.' });
  }

  // Idempotent replay protection
  const dup = db.prepare('SELECT order_number, total_amount, financial_status, payment_method FROM orders WHERE idempotency_key = ?').get(idempotencyKey);
  if (dup) {
    return res.json({
      ok: true,
      idempotentReplay: true,
      orderName: dup.order_number,
      total: dup.total_amount,
      financialStatus: dup.financial_status,
      paymentMethod: dup.payment_method,
      redirectUrl: `/orders/confirmation/${encodeURIComponent(dup.order_number)}`
    });
  }

  const email = String(b.email || '').trim().toLowerCase();
  const firstName = String(b.firstName || '').trim().slice(0, 80);
  const lastName = String(b.lastName || '').trim().slice(0, 80);
  const address = String(b.address || '').trim().slice(0, 240);
  const city = String(b.city || '').trim().slice(0, 80);
  const province = String(b.province || '').trim().slice(0, 80);
  const postalCode = String(b.postalCode || '').trim().slice(0, 20);
  const country = String(b.country || 'Pakistan').trim().slice(0, 80);
  const phone = String(b.phone || '').trim().slice(0, 32);

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ ok: false, error: 'A valid contact email address is required.' });
  }
  if (!firstName || !lastName || !address || !city || !province) {
    return res.status(400).json({ ok: false, error: 'First name, last name, street address, city, and province/region are required.' });
  }
  if (country === 'Pakistan' && !/^(?:\+?92|0)3\d{2}-?\d{7}$/.test(phone.replace(/\s+/g, ''))) {
    return res.status(400).json({ ok: false, error: 'Please enter a valid Pakistani mobile number (e.g. 0300-1234567 or +923001234567).' });
  }
  if (country !== 'Pakistan' && !/^\+?[\d\s\-()]{7,20}$/.test(phone)) {
    return res.status(400).json({ ok: false, error: 'Please enter a valid recipient phone number.' });
  }

  const payStatus = getMaskedPaymentStatus();
  const sp = payStatus.shipping_payments;
  const secrets = getPaymentSecrets();
  const extMatch = (sp.extensible_methods || []).find((m) => m && m.enabled && m.id === b.paymentMethod);

  const paymentMethod = String(b.paymentMethod || 'cod').trim();
  const methodEnabled =
    (paymentMethod === 'cod' && sp.cod_enabled !== false) ||
    (paymentMethod === 'jazzcash' && Boolean(sp.jazzcash?.enabled)) ||
    (paymentMethod === 'card' && Boolean(sp.card?.enabled)) ||
    (paymentMethod === 'manual_transfer' && Boolean(sp.manual_transfer?.enabled)) ||
    Boolean(extMatch);

  if (!methodEnabled) {
    return res.status(400).json({ ok: false, error: 'Selected payment method is disabled by store settings.' });
  }

  const quote = calculateServerOrderQuote({ discountCode: b.discountCode || '', country, paymentMethod });
  if (!quote.items.length || quote.subtotalPkr <= 0) {
    return res.status(400).json({ ok: false, error: 'Your shopping bag is empty or items are out of stock.' });
  }
  if (quote.discountError && b.discountCode) {
    return res.status(400).json({ ok: false, error: quote.discountError });
  }

  if (b.total !== undefined && Number(b.total) !== quote.totalAmount) {
    recordSecurityAlert(db, 'high', 'price_tampering_attempt', `Client sent manipulated total=${b.total} vs server authoritative total=${quote.totalAmount}`, email, ip, idempotencyKey);
  }

  if (paymentMethod === 'cod' && !quote.codAllowed) {
    return res.status(400).json({
      ok: false,
      error: `Cash on Delivery is restricted to Pakistan orders below Rs. ${quote.codCap.toLocaleString('en-PK')}. Choose JazzCash, Card, or Bank Transfer.`
    });
  }

  // Gateway configuration honesty checks — NEVER mark paid or simulate fake gateways without credentials!
  if (paymentMethod === 'jazzcash' && payStatus.providerReadiness.jazzcash !== 'active') {
    return res.status(503).json({
      ok: false,
      statusLabel: 'REQUIRES MERCHANT CREDENTIALS',
      error: 'JazzCash Merchant ID, Password, and Integrity Salt must be configured by the owner in Admin > Shipping & Payments before processing JazzCash transactions.'
    });
  }
  if (paymentMethod === 'card' && payStatus.providerReadiness.card !== 'active') {
    return res.status(503).json({
      ok: false,
      statusLabel: 'REQUIRES SHOPIFY OR MERCHANT CREDENTIALS',
      error: 'Debit/Credit Card checkout requires live Shopify Admin/Checkout credentials or configured merchant tokenization keys. Card numbers are never handled locally.'
    });
  }

  let financialStatus = 'payment_due';
  let paymentLabel = sp.cod_label || 'Cash on Delivery (COD)';
  let txnStatus = 'payment_due';
  if (paymentMethod === 'manual_transfer') {
    financialStatus = 'pending_manual_verification';
    txnStatus = 'pending_manual_verification';
    paymentLabel = sp.manual_transfer?.display_name || 'Bank Transfer / Manual Wallet';
  } else if (paymentMethod === 'jazzcash') {
    financialStatus = 'pending_gateway';
    txnStatus = 'pending';
    paymentLabel = sp.jazzcash?.display_name || 'JazzCash Gateway';
  } else if (paymentMethod === 'card') {
    financialStatus = 'pending_gateway';
    txnStatus = 'pending';
    paymentLabel = sp.card?.display_name || 'Debit / Credit Card';
  } else if (extMatch) {
    financialStatus = 'pending_manual_verification';
    txnStatus = 'pending_manual_verification';
    paymentLabel = extMatch.display_name || extMatch.id;
  }

  const riskReasons = [];
  if (quote.totalAmount >= 30000) riskReasons.push('High value order >= Rs. 30,000');
  if (quote.items.reduce((s, x) => s + x.quantity, 0) >= 8) riskReasons.push('High unit quantity');
  const fraudRisk = riskReasons.length > 0 ? 'medium' : 'low';

  const activeCart = getActiveCart();
  const now = new Date().toISOString();
  const orderCount = db.prepare('SELECT COUNT(*) AS c FROM orders').get().c;
  const orderName = `#NT-${1040 + orderCount + 1}`;
  const txnRef = `NT${Date.now()}${crypto.randomInt(100, 999)}`;
  const orderNote = String(b.note || activeCart.note || '').trim().slice(0, 500);
  const manualRef = String(b.manualRef || '').trim().slice(0, 80);
  const codPayablePkr = paymentMethod === 'cod' ? quote.totalAmount : 0;
  const whatsappOptIn = Boolean(b.whatsappOptIn);

  db.exec('BEGIN');
  try {
    db.prepare(`
      INSERT INTO orders (
        order_number, idempotency_key, customer_email, customer_name, shipping_address_json,
        items_json, subtotal, discount_code, discount_amount, shipping_method, shipping_amount,
        total_amount, payment_method, payment_verified, financial_status, fulfillment_status,
        cod_payable_pkr, whatsapp_opt_in, fraud_risk_level, risk_reasons_json,
        client_ip, note, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'unfulfilled', ?, ?, ?, ?, ?, ?, ?)
    `).run(
      orderName, idempotencyKey, email, `${firstName} ${lastName}`.trim(),
      JSON.stringify({ address, city, province, postalCode, country, phone }),
      JSON.stringify(quote.items), quote.subtotalPkr, quote.appliedCode, quote.discountAmount,
      paymentMethod, quote.shippingAmount, quote.totalAmount, paymentLabel, financialStatus,
      codPayablePkr, whatsappOptIn ? 1 : 0, fraudRisk, JSON.stringify(riskReasons), ip, orderNote, now
    );

    db.prepare(`
      INSERT INTO payment_transactions (
        order_number, provider, txn_ref, amount_pkr, currency, status,
        provider_response_msg, signature_verified, raw_meta_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'PKR', ?, ?, 0, ?, ?, ?)
    `).run(
      orderName,
      paymentMethod,
      txnRef,
      quote.totalAmount,
      txnStatus,
      manualRef ? `Customer transfer ref: ${manualRef}` : `Initiated via ${paymentLabel}`,
      JSON.stringify({ country, province, manualRef: manualRef || undefined }),
      now,
      now
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  let redirectPost = null;
  if (paymentMethod === 'jazzcash') {
    const rawSp = getPublishedConfig('shipping_payments');
    const jcMerchant = (process.env.JAZZCASH_MERCHANT_ID || rawSp.jazzcash?.merchant_id || '').trim();
    const dtNow = new Date();
    const pad2 = (n) => String(n).padStart(2, '0');
    const stamp = `${dtNow.getUTCFullYear()}${pad2(dtNow.getUTCMonth() + 1)}${pad2(dtNow.getUTCDate())}${pad2(dtNow.getUTCHours())}${pad2(dtNow.getUTCMinutes())}${pad2(dtNow.getUTCSeconds())}`;
    const expDt = new Date(dtNow.getTime() + 3600000);
    const expStamp = `${expDt.getUTCFullYear()}${pad2(expDt.getUTCMonth() + 1)}${pad2(expDt.getUTCDate())}${pad2(expDt.getUTCHours())}${pad2(expDt.getUTCMinutes())}${pad2(expDt.getUTCSeconds())}`;
    const originUrl = `${req.protocol}://${req.get('host')}`;
    const jcFields = {
      pp_Version: '1.1',
      pp_TxnType: 'MWALLET',
      pp_Language: 'EN',
      pp_MerchantID: jcMerchant,
      pp_Password: secrets.jazzcash_password,
      pp_TxnRefNo: txnRef,
      pp_Amount: String(quote.totalAmount * 100),
      pp_TxnCurrency: 'PKR',
      pp_TxnDateTime: stamp,
      pp_BillReference: orderName.replace('#', ''),
      pp_Description: `Needle Touch Order ${orderName}`,
      pp_TxnExpiryDateTime: expStamp,
      pp_ReturnURL: sp.jazzcash?.return_url || `${originUrl}/api/payments/jazzcash/callback`
    };
    jcFields.pp_SecureHash = computeJazzCashSecureHash(jcFields, secrets.jazzcash_integrity_salt);
    const jcEndpoint = sp.jazzcash?.mode === 'production'
      ? 'https://payments.jazzcash.com.pk/CustomerPortal/transactionmanagement/merchantform/'
      : 'https://sandbox.jazzcash.com.pk/CustomerPortal/transactionmanagement/merchantform/';
    redirectPost = { action: jcEndpoint, fields: jcFields };
  }

  let shopifySynced = false;
  if (shopifyClient.getShopifyConfig().hasAdmin) {
    const shRes = await shopifyClient.createShopifyOrder({
      email,
      currency: 'PKR',
      sendReceipt: true,
      note: `Local Ref: ${orderName} | Payment: ${paymentLabel}${orderNote ? ' | ' + orderNote : ''}`,
      financialStatus: paymentMethod === 'cod' ? 'PENDING' : 'AUTHORIZED',
      shippingAddress: { firstName, lastName, address1: address, city, province, zip: postalCode, country, phone },
      lineItems: quote.items.map((it) => ({
        title: `${it.product_title} (${it.variant_title || 'Standard'})`,
        quantity: it.quantity,
        priceSet: { shopMoney: { amount: String(Math.round(it.final_price / 100)), currencyCode: 'PKR' } }
      }))
    }).catch(() => null);
    const createdOrderId = shRes?.data?.orderCreate?.order?.id;
    if (createdOrderId) {
      shopifySynced = true;
      db.prepare('UPDATE orders SET shopify_order_id = ? WHERE order_number = ?').run(createdOrderId, orderName);
    }
  }

  await dispatchOrderNotifications({
    orderNumber: orderName,
    customerEmail: email,
    customerPhone: phone,
    totalAmount: quote.totalAmount,
    financialStatus,
    paymentMethod: paymentLabel,
    whatsappOptIn,
    eventType: 'order_confirmation',
    dedupSeed: idempotencyKey,
    shopifySynced
  });

  activeCart.items = [];
  activeCart.discount_code = '';
  activeCart.note = '';
  recalcAuthoritativeCart(activeCart);

  // Issue short-lived signed receipt token preserving up to 10 recent orders from this browser session
  const existingReceipt = (() => {
    const raw = (req.headers.cookie || '').split(';').map((s) => s.trim()).find((s) => s.startsWith('nt_last_order='));
    if (!raw) return [];
    try {
      const [b64, sig] = decodeURIComponent(raw.slice('nt_last_order='.length)).split('.');
      if (!b64 || !sig) return [];
      const expected = crypto.createHmac('sha256', SESSION_HMAC_KEY).update(b64).digest('base64url');
      if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return [];
      const parsed = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
      if (parsed.exp && parsed.exp < Date.now()) return [];
      return Array.isArray(parsed.orderNames) ? parsed.orderNames : (parsed.orderName ? [parsed.orderName] : []);
    } catch { return []; }
  })();
  const orderNames = [...new Set([...existingReceipt, orderName])].slice(-10);
  const receiptToken = signCustomerCookie({ orderName, orderNames, email, exp: Date.now() + 7200000 });
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.append('Set-Cookie', `nt_last_order=${encodeURIComponent(receiptToken)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=7200${isHttps ? '; Secure' : ''}`);

  logAudit(db, email, 'order_placed', 'order', orderName, { total: quote.totalAmount, financialStatus, paymentLabel, txnRef }, ip);
  res.json({
    ok: true,
    orderName,
    txnRef,
    total: quote.totalAmount,
    financialStatus,
    paymentMethod: paymentLabel,
    redirectPost,
    redirectUrl: `/orders/confirmation/${encodeURIComponent(orderName)}`
  });
});

// Authentic JazzCash Callback Verification (HMAC-SHA256 + Amount Check + Idempotency)
app.post('/api/payments/jazzcash/callback', (req, res) => {
  const payload = req.body || {};
  const ip = getClientIp(req);
  const txnRef = String(payload.pp_TxnRefNo || '').trim();
  const secrets = getPaymentSecrets();

  if (!txnRef || !secrets.jazzcash_integrity_salt) {
    return res.status(400).send('Invalid payment callback context.');
  }

  const receivedHash = String(payload.pp_SecureHash || '').toUpperCase();
  const expectedHash = computeJazzCashSecureHash(payload, secrets.jazzcash_integrity_salt);
  const sigValid = receivedHash.length === expectedHash.length &&
    crypto.timingSafeEqual(Buffer.from(receivedHash), Buffer.from(expectedHash));

  if (!sigValid) {
    recordSecurityAlert(db, 'critical', 'jazzcash_invalid_signature', `Tampered JazzCash callback signature for ref ${txnRef}`, 'gateway', ip, txnRef);
    return res.status(403).send('Payment signature verification failed.');
  }

  const txn = db.prepare('SELECT * FROM payment_transactions WHERE txn_ref = ?').get(txnRef);
  if (!txn) return res.status(404).send('Payment transaction reference not found.');

  // Idempotent guard if gateway retries webhook/callback
  if (txn.status === 'paid') {
    return res.redirect(`/orders/confirmation/${encodeURIComponent(txn.order_number)}`);
  }

  const amountOk = Number(payload.pp_Amount) === txn.amount_pkr * 100;
  const respCode = String(payload.pp_ResponseCode || '');
  const respMsg = String(payload.pp_ResponseMessage || '').slice(0, 240);
  const nextStatus = amountOk && respCode === '000' ? 'paid' : 'failed';
  const now = new Date().toISOString();

  db.exec('BEGIN');
  try {
    db.prepare(`
      UPDATE payment_transactions
      SET status = ?, provider_response_code = ?, provider_response_msg = ?, signature_verified = 1, raw_meta_json = ?, updated_at = ?
      WHERE txn_ref = ?
    `).run(nextStatus, respCode, amountOk ? respMsg : 'Amount mismatch rejected', JSON.stringify(payload), now, txnRef);

    db.prepare(`
      UPDATE orders
      SET financial_status = ?, payment_verified = ?
      WHERE order_number = ?
    `).run(nextStatus === 'paid' ? 'paid' : 'failed', nextStatus === 'paid' ? 1 : 0, txn.order_number);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  logAudit(db, 'jazzcash_callback', `payment_${nextStatus}`, 'order', txn.order_number, { txnRef, respCode, amountOk }, ip);
  recordNotificationLog({
    orderNumber: txn.order_number,
    eventKey: `payment_${nextStatus}`,
    channel: 'jazzcash_gateway',
    recipient: '',
    status: nextStatus,
    detail: `JazzCash callback ${respCode}: ${respMsg}`,
    dedupKey: `${txn.order_number}:jc:${txnRef}:${nextStatus}`
  });
  res.redirect(`/orders/confirmation/${encodeURIComponent(txn.order_number)}`);
});

app.get('/orders/confirmation/:orderNumber', (req, res) => {
  const brand = getPublishedConfig('brand');
  const orderNum = decodeURIComponent(String(req.params.orderNumber || '')).trim().toUpperCase();
  const order = db.prepare('SELECT * FROM orders WHERE UPPER(order_number) = ?').get(orderNum);
  if (!order) return res.status(404).send('Order not found.');

  // Scope detailed shipping address visibility to placing browser cookie or matching ?email=
  const rawCookie = (req.headers.cookie || '').split(';').map((s) => s.trim()).find((s) => s.startsWith('nt_last_order='));
  let authorized = false;
  if (rawCookie) {
    const val = decodeURIComponent(rawCookie.slice('nt_last_order='.length));
    const [b64, sig] = val.split('.');
    if (b64 && sig) {
      const expected = crypto.createHmac('sha256', SESSION_HMAC_KEY).update(b64).digest('base64url');
      if (sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
        try {
          const parsed = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
          const allowedList = Array.isArray(parsed.orderNames) ? parsed.orderNames.map((x) => String(x).toUpperCase()) : [];
          if ((parsed.orderName?.toUpperCase() === orderNum || allowedList.includes(orderNum)) && (!parsed.exp || parsed.exp >= Date.now())) authorized = true;
        } catch {}
      }
    }
  }
  if (!authorized && req.query.email && String(req.query.email).trim().toLowerCase() === order.customer_email.toLowerCase()) {
    authorized = true;
  }
  if (!authorized) {
    return res.status(403).send(`<!doctype html><html><body style="font-family:Figtree,sans-serif;max-width:520px;margin:60px auto;padding:28px;border:1px solid #ddd;text-align:center;">
      <h2>Order Receipt Protected</h2>
      <p style="color:#555;">Enter the email address used at checkout to view details for <strong>${escHtml(order.order_number)}</strong>.</p>
      <form method="GET"><input type="email" name="email" required placeholder="Checkout email" style="width:100%;padding:10px;border:1px solid #ccc;margin-bottom:12px;"><button style="background:#000;color:#fff;padding:10px 20px;border:0;cursor:pointer;">View Receipt</button></form>
    </body></html>`);
  }

  const items = JSON.parse(order.items_json || '[]');
  const addr = JSON.parse(order.shipping_address_json || '{}');
  const txn = db.prepare('SELECT * FROM payment_transactions WHERE order_number = ? ORDER BY id DESC LIMIT 1').get(order.order_number);
  const notifications = db.prepare('SELECT * FROM order_notifications WHERE order_number = ? ORDER BY id ASC').all(order.order_number);
  const isCodDue = order.cod_payable_pkr > 0 && order.financial_status !== 'paid';

  res.send(`<!doctype html><html lang="en"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Order Confirmation ${escHtml(order.order_number)} &ndash; ${escHtml(brand.brand_name || 'Needle Touch')}</title>
    <link rel="icon" type="image/png" href="${escHtml(brand.favicon || '/assets/needle-touch-favicon.png')}">
    <link href="https://fonts.googleapis.com/css2?family=Figtree:wght@400;500;600;700&display=swap" rel="stylesheet">
  </head><body style="margin:0;font-family:Figtree,sans-serif;background:#faf9f6;color:#111;padding:32px 16px;">
    <main role="main" style="max-width:740px;margin:0 auto;background:#fff;border:1px solid #e5e5e5;padding:32px;">
      <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #eee;padding-bottom:16px;margin-bottom:20px;flex-wrap:wrap;gap:10px;">
        <img src="${escHtml(brand.logo_dark || '/assets/needle-touch-logo-dark.png')}" alt="${escHtml(brand.brand_name || 'Needle Touch')}" style="height:44px;">
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <span style="padding:5px 12px;border-radius:99px;background:#f3f4f6;font-size:12px;font-weight:600;text-transform:uppercase;">Payment: ${escHtml(order.financial_status.replace(/_/g, ' '))}</span>
          <span style="padding:5px 12px;border-radius:99px;background:#fef3c7;color:#78350f;font-size:12px;font-weight:600;text-transform:uppercase;">Fulfillment: ${escHtml((order.fulfillment_status || 'unfulfilled').replace(/_/g, ' '))}</span>
        </div>
      </div>
      <h1 style="margin:0 0 8px;font-size:24px;">Order Confirmed &mdash; ${escHtml(order.order_number)}</h1>
      <p style="margin:0 0 16px;color:#555;">Thank you, <strong>${escHtml(order.customer_name)}</strong>. Payment Method: <strong>${escHtml(order.payment_method)}</strong>${txn?.txn_ref ? ` &bull; Ref: <code>${escHtml(txn.txn_ref)}</code>` : ''}</p>
      ${isCodDue ? `<div style="background:#fffbeb;border:1px solid #fde68a;color:#78350f;padding:12px 14px;margin-bottom:16px;font-size:14px;"><strong>Amount Payable on Delivery (COD):</strong> PKR Rs. ${Number(order.cod_payable_pkr).toLocaleString('en-PK')} (due in cash when courier arrives)</div>` : ''}
      ${order.tracking_number ? `<div style="background:#f0fdf4;border:1px solid #bbf7d0;color:#14532d;padding:12px 14px;margin-bottom:16px;font-size:14px;"><strong>Shipment Tracking:</strong> ${escHtml(order.courier_name || 'Courier')} &bull; <code>${escHtml(order.tracking_number)}</code>${order.tracking_url ? ` &bull; <a href="${escHtml(order.tracking_url)}" target="_blank" rel="noopener" style="color:#14532d;font-weight:600;text-decoration:underline;">Track Parcel &rarr;</a>` : ''}</div>` : ''}
      <div style="border-top:1px solid #eee;border-bottom:1px solid #eee;padding:14px 0;margin-bottom:18px;">
        ${items.map((it) => `<div style="display:flex;justify-content:space-between;margin-bottom:8px;font-size:14px;"><span>${escHtml(it.product_title)} (${escHtml(it.variant_title || 'Std')}) &times; ${it.quantity}</span><strong>Rs. ${Math.round(it.final_line_price / 100).toLocaleString('en-PK')}</strong></div>`).join('')}
        <div style="display:flex;justify-content:space-between;margin-top:12px;font-size:14px;color:#555;"><span>Subtotal</span><span>Rs. ${order.subtotal.toLocaleString('en-PK')}</span></div>
        ${order.discount_amount ? `<div style="display:flex;justify-content:space-between;font-size:14px;color:#166534;"><span>Discount (${escHtml(order.discount_code)})</span><span>-Rs. ${order.discount_amount.toLocaleString('en-PK')}</span></div>` : ''}
        <div style="display:flex;justify-content:space-between;font-size:14px;color:#555;"><span>Shipping</span><span>${order.shipping_amount ? 'Rs. ' + order.shipping_amount.toLocaleString('en-PK') : 'FREE'}</span></div>
        <div style="display:flex;justify-content:space-between;font-size:18px;font-weight:700;margin-top:10px;padding-top:10px;border-top:1px solid #eee;"><span>Authoritative Total</span><span>PKR Rs. ${order.total_amount.toLocaleString('en-PK')}</span></div>
      </div>
      <div style="font-size:13.5px;color:#444;margin-bottom:18px;">
        <strong>Delivery To:</strong> ${escHtml(addr.address || '')}, ${escHtml(addr.city || '')}, ${escHtml(addr.province || '')} ${escHtml(addr.postalCode || '')}, ${escHtml(addr.country || 'Pakistan')} &bull; Phone: ${escHtml(addr.phone || '')}
      </div>
      ${notifications.length ? `<div style="background:#faf9f6;border:1px solid #eee;padding:12px 14px;margin-bottom:20px;font-size:12.5px;">
        <strong>Notification Channel Status (Shopify Source of Truth):</strong>
        <ul style="margin:6px 0 0;padding-left:18px;color:#555;">
          ${notifications.map((n) => `<li><strong>${escHtml(n.channel.replace(/_/g, ' '))}</strong> (${escHtml(n.event_key)}): <code>${escHtml(n.status.toUpperCase())}</code> &mdash; ${escHtml(n.detail)}</li>`).join('')}
        </ul>
      </div>` : ''}
      <div style="display:flex;gap:12px;flex-wrap:wrap;">
        <a href="/" style="background:#000;color:#fff;padding:12px 24px;text-decoration:none;font-size:14px;font-weight:600;">Continue Shopping</a>
        <a href="/pages/track-order" style="border:1px solid #000;color:#000;padding:12px 24px;text-decoration:none;font-size:14px;">Track Order</a>
      </div>
    </main>
    <footer style="max-width:740px;margin:16px auto 0;padding:12px 4px;display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px 16px;font-size:12px;color:#666;">
      <span>&copy; ${new Date().getFullYear()} ${escHtml(brand.brand_name || 'Needle Touch')}. All rights reserved.</span>
      <span>Developed by Ali Hamza &middot; <a href="https://www.instagram.com/itx._.mian.ali/" target="_blank" rel="noopener noreferrer" style="color:#111;text-decoration:underline;">@itx._.mian.ali</a></span>
    </footer>
  </body></html>`);
});

// Safe Error Handler — never leak stack traces or internal DB schema (Phase 8)
app.use((err, req, res, next) => {
  console.error('[ServerError]', err.message);
  if (req.path.startsWith('/api/')) {
    return res.status(500).json({ ok: false, error: 'Internal server error processing request.' });
  }
  res.status(500).send('Unable to complete request.');
});

app.use(async (req, res) => {
  res.status(404).send(await renderTemplate('404.json', { page_title: 'Page Not Found' }));
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Needle Touch Storefront & Hardened Admin Console running at http://localhost:${PORT}`);
    console.log(`Private Admin Console: http://localhost:${PORT}/admin`);
  });
}

module.exports = app;
