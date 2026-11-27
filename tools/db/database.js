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
    heading: '1. Overview & Store Controller',
    body: '<p>Needle Touch ("Needle Touch", "we", "us") respects the privacy of every visitor and customer. This Privacy Policy describes what personal information we collect, how it is used, which service providers receive it, and how you can contact us regarding your data. <em>Note for Store Owner: Confirm studio address, jurisdiction details, and privacy practices with qualified legal counsel prior to public commercial launch.</em></p>'
  },
  {
    id: 'data-collected',
    heading: '2. Information We Collect',
    body: '<p>Depending on how you browse or shop on our website, we collect only the information needed to operate the storefront and fulfill orders:</p><ul><li><strong>Identity &amp; Contact Information:</strong> Full name, email address, phone/WhatsApp number, and shipping or billing address entered during checkout, customer account access, or concierge inquiries.</li><li><strong>Order, Transaction &amp; Payment Records:</strong> Ordered items, variant selections, order notes, discount codes used, shipping tier, payment method selected (COD, bank transfer, or supported online gateway), and payment verification status/reference numbers. <strong>We do not collect, process, or store raw credit/debit card numbers or CVV codes on our servers.</strong></li><li><strong>Shopify Customer Accounts &amp; Checkout:</strong> When Shopify integration is active, customer sign-in and email verification use Shopify&rsquo;s email-code authentication flow and Shopify Checkout.</li><li><strong>Client Concierge Messages:</strong> Inquiries submitted through our Contact Us form, email concierge, or WhatsApp link.</li><li><strong>Technical &amp; Browser Data:</strong> Server request logs (including IP address for rate-limiting and security abuse prevention) and the browser storage items listed in Section 4.</li></ul>'
  },
  {
    id: 'how-used',
    heading: '3. How We Use Information',
    body: '<ul><li>To process, confirm, dispatch, and deliver orders and manage exchange requests.</li><li>To verify server-side cart pricing, prevent order tampering, enforce Cash on Delivery limits, and detect automated abuse.</li><li>To respond to customer support, order tracking, and privacy inquiries.</li><li>To send transactional order or courier notifications, and&mdash;only when you explicitly opt in&mdash;promotional email or WhatsApp updates.</li></ul>'
  },
  {
    id: 'cookies-tech',
    heading: '4. Cookies & Browser Technologies Used',
    body: '<p>This storefront currently uses essential browser cookies and local browser storage strictly to keep core shopping features working:</p><ul><li><strong>Session Cookie (<code>nt_sid</code>):</strong> HttpOnly cookie that maintains your shopping cart session, checkout confirmation access, and signed-in state.</li><li><strong>Wishlist Storage (<code>nt_wishlist_handles</code> in browser <code>localStorage</code>):</strong> Stores product handles you save to your Wishlist locally on your device.</li><li><strong>Popup State (<code>nt_nl_seen</code> in browser <code>sessionStorage</code>):</strong> Prevents the newsletter modal from repeatedly opening within the same browser session.</li></ul><p>No hidden third-party advertising pixels or behavioral tracking scripts are bundled by default. If you later enable Shopify Analytics or marketing apps in Shopify Admin, update this section to list those specific tools and obtain consent where required.</p>'
  },
  {
    id: 'third-parties',
    heading: '5. Payment Providers, Shopify & Third-Party Partners',
    body: '<p>We share relevant order information only with service providers needed to operate your purchase:</p><ul><li><strong>Commerce Platform (Shopify):</strong> Customer accounts, catalog inventory, checkout, and order records when live store credentials are configured.</li><li><strong>Payment Processors:</strong> Authorized gateways configured by the merchant (such as JazzCash or Shopify-supported tokenized card checkout) process online payments directly.</li><li><strong>Delivery Couriers:</strong> Recipient name, delivery address, and phone number are provided to Pakistani and international shipping partners (such as TCS, Leopards, or DHL) solely to deliver parcels.</li></ul><p>We do not sell or rent customer contact lists to third-party data brokers.</p>'
  },
  {
    id: 'security-retention',
    heading: '6. How Information Is Protected & Retained',
    body: '<ul><li><strong>Technical Access Controls:</strong> Store Admin access enforces salted Argon2id password hashing, mandatory TOTP multi-factor authentication (MFA) for the Owner and Admin staff, 6-role least-privilege access control, CSRF token checks, and HMAC-SHA256 verification on configured Shopify webhooks and payment callbacks.</li><li><strong>Honest Scope Notice:</strong> No web application can guarantee absolute immunity from risk. Unless hosted on infrastructure with managed encryption at rest configured by the operator, local server SQLite backups and databases depend on operator hosting controls.</li><li><strong>Retention &amp; Deletion Procedure:</strong> Order and inquiry records are retained as needed for order fulfillment, customer exchanges, accounting, and dispute resolution. Records are not automatically purged on a background timer; customers may request correction or manual deletion (subject to legal record-keeping requirements) by emailing the privacy contact below.</li></ul>'
  },
  {
    id: 'marketing',
    heading: '7. Marketing Emails, WhatsApp & Communication Preferences',
    body: '<p>At checkout, marketing email consent and WhatsApp order/tracking opt-in checkboxes are <strong>unchecked by default</strong>. You will receive promotional communications or optional WhatsApp updates only if you choose to opt in and the merchant has configured messaging delivery. You may withdraw consent anytime via Shopify unsubscribe links or by emailing us.</p>'
  },
  {
    id: 'contact',
    heading: '8. Privacy Questions, Updates & Effective Date',
    body: '<p><strong>Effective Date:</strong> November 27, 2026 &bull; For privacy access, correction, or deletion requests, email <strong>{{SUPPORT_EMAIL}}</strong> or write to {{BRAND_NAME}}, {{STUDIO_ADDRESS}}. We may revise this Privacy Policy when operational practices or third-party integrations change; updates will appear on this page with a revised date.</p>'
  }
];

const DEFAULT_POLICY_TEMPLATES = {
  'shipping-policy': {
    title: 'Shipping & Delivery Policy',
    effective_date: '2026-11-27',
    intro: 'Estimated shipping charges, dispatch windows, and courier tracking across Pakistan and international destinations. Final standalone checkout rates reflect these store settings; on Shopify Online Store, actual checkout rates must match Shopify Admin → Settings → Shipping and delivery.',
    sections: [
      { id: 'domestic', heading: '1. Domestic Shipping (Pakistan)', body: '<p>Standard local delivery within Pakistan is currently configured at <strong>Rs. {{DOMESTIC_SHIPPING_FEE}}</strong> ({{FREE_SHIPPING_NOTE}}). Estimated delivery window is <strong>{{LOCAL_DELIVERY_WINDOW}}</strong> after dispatch, depending on destination city and courier schedule. Delivery timeframes are estimates and are not guaranteed against weather, public holidays, or courier delays.</p>' },
      { id: 'international', heading: '2. International Delivery', body: '<p>International orders ship via DHL Express or equivalent tracked carrier at the configured flat rate of <strong>Rs. {{INTL_SHIPPING_FEE}}</strong>, estimated <strong>{{INTL_DELIVERY_WINDOW}}</strong> post-dispatch. Any destination customs duties, import taxes, or local clearance fees are the responsibility of the recipient.</p>' },
      { id: 'dispatch-tracking', heading: '3. Order Processing & Shipment Tracking', body: '<p>Once your parcel is handed to the courier and tracking is recorded by our team, you can check dispatch status anytime via <a href="/pages/track-order" style="text-decoration:underline;">Track Order</a> or your Shopify Customer Account. If you have questions, email <strong>{{SUPPORT_EMAIL}}</strong>.</p>' }
    ]
  },
  'exchange-return-policy': {
    title: 'Returns, Exchanges, Refunds & Cancellations',
    effective_date: '2026-11-27',
    intro: 'Unified rules covering order cancellations, exchanges, returns, damaged items, and refunds. All policy windows below are synchronized from centralized {{BRAND_NAME}} store settings.',
    sections: [
      { id: 'cancellations', heading: '1. Order Cancellations', body: '<p>Customers may request order cancellation by contacting concierge support with their order number within <strong>{{CANCELLATION_WINDOW_HOURS}} hours</strong> of order placement, provided the parcel has not already been packed or dispatched. Once handed to the courier, orders cannot be cancelled and must follow the exchange/return procedure below.</p>' },
      { id: 'exchanges-returns', heading: '2. Return & Exchange Eligibility', body: '<p>Unworn, unwashed, and unaltered garments with all original tags and packaging intact are eligible for size/product exchange or store return review within <strong>{{EXCHANGE_WINDOW_DAYS}} working days</strong> from delivery. Sale/discounted items, E-Gift Cards, and custom-tailored pieces are final sale unless received damaged or incorrect.</p>' },
      { id: 'damaged', heading: '3. Damaged, Defective, or Incorrect Items', body: '<p>If you receive a wrong size/item or manufacturing defect, notify concierge support within <strong>{{DAMAGED_REPORT_HOURS}} hours</strong> of delivery with your order number and clear photographs of the item and intact tags so our team can prioritize verification and resolution.</p>' },
      { id: 'refunds', heading: '4. Refund Process & Timelines', body: '<p>Approved refunds (for verified prepaid cancellations or approved defective/out-of-stock returns) are issued either as store credit or to the original prepaid payment account/bank details confirmed by the customer within <strong>{{REFUND_PROCESSING_DAYS}} working days</strong> after parcel inspection. Cash on Delivery orders without prepaid settlement are resolved via exchange or bank transfer once verified.</p>' },
      { id: 'request', heading: '5. How to Submit a Request', body: '<p>Submit your order number and details on <a href="/pages/contact-us" style="text-decoration:underline;">Contact Us</a> or email <strong>{{SUPPORT_EMAIL}}</strong>. Return shipping costs for non-defective exchanges are borne by the customer unless otherwise agreed by store support.</p>' }
    ]
  },
  'payment-policy': {
    title: 'Payment Policy',
    effective_date: '2026-11-27',
    intro: 'Transparent PKR payment rules enforced server-side at checkout.',
    sections: [
      { id: 'methods', heading: 'Accepted Payment Options & Verification', body: '<ul><li><strong>Cash on Delivery (COD):</strong> {{COD_STATUS_TEXT}} COD orders remain in <em>Payment Due on Delivery</em> status until collected by the courier.</li><li><strong>Online Gateways &amp; Card Checkout:</strong> When configured by the store owner (JazzCash or Shopify Native / supported tokenized card checkout), payments are processed directly via official provider handoffs; no raw card details are stored on storefront servers.</li><li><strong>Optional Manual Bank/Wallet Transfer:</strong> Only displayed when enabled by the owner; orders remain in <em>Pending Manual Verification</em> until reconciled by store staff.</li></ul>' }
    ]
  },
  'terms-conditions': {
    title: 'Terms & Conditions',
    effective_date: '2026-11-27',
    intro: 'These Terms & Conditions govern your access to and purchases from {{BRAND_NAME}}. By browsing or submitting an order, you agree to these terms.',
    sections: [
      { id: 'usage', heading: '1. Website Usage & Eligibility', body: '<p>You confirm that you are legally capable of entering a binding purchase contract in your jurisdiction (or using the site with guardian consent) and will provide accurate contact, delivery, and billing details without attempting unauthorized scraping, tampering, or interference.</p>' },
      { id: 'products', heading: '2. Product Descriptions, Colors & Availability', body: '<p>We aim to photograph and describe garments accurately, including fabric type, piece breakdown, and size measurements. Slight tonal variations may occur due to lighting or screen calibration. Listed items remain subject to real-time inventory availability.</p>' },
      { id: 'pricing', heading: '3. Pricing, Taxes & Pricing Corrections', body: '<p>All storefront prices are displayed in Pakistani Rupees (PKR). Final order totals, domestic shipping (<strong>Rs. {{DOMESTIC_SHIPPING_FEE}}</strong>; {{FREE_SHIPPING_NOTE}}), international shipping (<strong>Rs. {{INTL_SHIPPING_FEE}}</strong>), and discount codes are calculated authoritatively on the server at checkout. We reserve the right to correct genuine pricing errors and cancel/refund affected unshipped orders with notice.</p>' },
      { id: 'orders', heading: '4. Order Placement & Confirmation', body: '<p>Submitting checkout constitutes an offer to purchase. An automated or Shopify order reference confirms receipt of your request; acceptance occurs once inventory and payment/COD eligibility are verified.</p>' },
      { id: 'cancellation-refusal', heading: '5. Order Cancellation & Refusal Conditions', body: '<p>Customer cancellation requests follow our <a href="/pages/exchange-return-policy#cancellations" style="text-decoration:underline;">Cancellation Policy</a> (within <strong>{{CANCELLATION_WINDOW_HOURS}} hours</strong> pre-dispatch). We reserve the right to refuse or cancel orders where suspected fraud, unverifiable COD contact details, pricing errors, or stock exhaustion occur.</p>' },
      { id: 'payments-cod', heading: '6. Payment Methods & Cash on Delivery (COD)', body: '<p>{{COD_STATUS_TEXT}} International shipments or orders outside COD limits require verified prepaid online/bank payment as configured by the merchant.</p>' },
      { id: 'shipping', heading: '7. Shipping & Delivery Information', body: '<p>Estimated delivery timelines (<strong>{{LOCAL_DELIVERY_WINDOW}}</strong> domestic; <strong>{{INTL_DELIVERY_WINDOW}}</strong> international) and shipping charges are governed by our <a href="/pages/shipping-policy" style="text-decoration:underline;">Shipping &amp; Delivery Policy</a>. Risk of loss transfers upon verified delivery to the address provided at checkout.</p>' },
      { id: 'returns', heading: '8. Returns, Exchanges, Refunds & Damaged Items', body: '<p>Exchanges within <strong>{{EXCHANGE_WINDOW_DAYS}} working days</strong>, refund processing within <strong>{{REFUND_PROCESSING_DAYS}} working days</strong>, and damaged/wrong-item claims within <strong>{{DAMAGED_REPORT_HOURS}} hours</strong> are governed by our <a href="/pages/exchange-return-policy" style="text-decoration:underline;">Returns, Exchanges, Refunds &amp; Cancellations Policy</a>.</p>' },
      { id: 'ip', heading: '9. Intellectual Property', body: '<p>All {{BRAND_NAME}} trademarks, brand logos, campaign photography, copy, and custom theme layouts belong to their respective owners and may not be reproduced, resold, or used commercially without written permission.</p>' },
      { id: 'availability-liability', heading: '10. Website Availability & Limitation of Liability', body: '<p>While we strive for uninterrupted availability, occasional maintenance or technical errors may occur. To the maximum extent permitted by applicable law, {{BRAND_NAME}} is not liable for indirect, incidental, or consequential damages arising from courier delays or site interruptions, and aggregate liability for any order claim shall not exceed the amount paid for that specific order.</p>' },
      { id: 'support-updates', heading: '11. Client Support, Disputes & Updates to Terms', body: '<p>Questions or disputes should first be directed to our concierge team at <strong>{{SUPPORT_EMAIL}}</strong> or <strong>{{SUPPORT_PHONE}}</strong> via <a href="/pages/contact-us" style="text-decoration:underline;">Contact Us</a>. We may revise these Terms periodically; continued use after updates take effect constitutes acceptance of the revised Terms.</p>' }
    ]
  }
};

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

    CREATE TABLE IF NOT EXISTS size_charts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Ready to Wear',
      unit TEXT NOT NULL DEFAULT 'Inches',
      tolerance_note TEXT DEFAULT 'Allow +/- 0.5 inch tailoring tolerance.',
      fitting_instructions TEXT DEFAULT '',
      guide_image TEXT DEFAULT '',
      size_labels_json TEXT NOT NULL DEFAULT '["XS","S","M","L","XL"]',
      tables_json TEXT NOT NULL DEFAULT '[]',
      assigned_collections_json TEXT NOT NULL DEFAULT '[]',
      sort_order INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS faqs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL DEFAULT 'Orders',
      question TEXT NOT NULL,
      answer TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      show_on_pdp INTEGER NOT NULL DEFAULT 0,
      visible INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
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
  seedSizeChartsAndFaqs(_db);
  return _db;
}

function seedSizeChartsAndFaqs(db) {
  const now = new Date().toISOString();
  const scCount = db.prepare('SELECT COUNT(*) AS c FROM size_charts').get().c;
  if (scCount === 0) {
    const insSc = db.prepare(`
      INSERT INTO size_charts (code, title, category, unit, tolerance_note, fitting_instructions, guide_image, size_labels_json, tables_json, assigned_collections_json, sort_order, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insSc.run(
      'NT-RTW-COORDS',
      'Ready-to-Wear Shirt & Trouser Size Guide',
      'Ready to Wear',
      'Inches',
      'Garment measurements laid flat (inches). Allow +/- 0.5 inch tailoring tolerance.',
      'Measure a well-fitting shirt flat across the chest 1 inch below the armhole and double or compare directly against our flat garment specs. If you are between sizes, select the larger size.',
      '',
      JSON.stringify(['XS', 'S', 'M', 'L', 'XL']),
      JSON.stringify([
        {
          heading: 'Shirt Measurements',
          rows: [
            { label: 'Chest (Half)', values: ['18.5', '19.5', '21.0', '22.5', '24.0'] },
            { label: 'Shoulder', values: ['14.0', '14.5', '15.0', '15.75', '16.5'] },
            { label: 'Sleeve Length', values: ['21.0', '21.5', '22.0', '22.5', '23.0'] },
            { label: 'Shirt Length', values: ['37.0', '37.5', '38.5', '39.5', '40.5'] }
          ]
        },
        {
          heading: 'Trouser / Culottes Measurements',
          rows: [
            { label: 'Waist (Relaxed)', values: ['13.0', '14.0', '15.0', '16.5', '18.0'] },
            { label: 'Length', values: ['37.0', '37.5', '38.0', '38.5', '39.0'] }
          ]
        }
      ]),
      JSON.stringify(['ready-to-wear', 'essentials', 'luxury', 'matching-separates', 'winter', 'new-arrivals']),
      1,
      now
    );
    insSc.run(
      'NT-FORMAL-SILK',
      'Formal & Wedding Edit Tailored Fit Guide',
      'Occasion & Formal Wear',
      'Inches',
      'Finished structured formal measurements (inches). Allow +/- 0.5 inch artisanal handwork allowance.',
      'Our formal silhouettes feature structured shoulders and lined silk/organza bodies. Compare both shoulder width and chest carefully before ordering.',
      '',
      JSON.stringify(['XS', 'S', 'M', 'L', 'XL']),
      JSON.stringify([
        {
          heading: 'Embellished Ensemble Measurements',
          rows: [
            { label: 'Chest (Full Circumference)', values: ['35.0', '37.0', '39.5', '42.0', '44.5'] },
            { label: 'Shoulder', values: ['13.5', '14.0', '14.5', '15.25', '16.0'] },
            { label: 'Hip (Full)', values: ['38.0', '40.0', '42.5', '45.0', '47.5'] },
            { label: 'Shirt Length', values: ['39.0', '40.0', '41.0', '42.0', '43.0'] },
            { label: 'Bottom Length', values: ['38.0', '38.5', '39.0', '39.5', '40.0'] }
          ]
        }
      ]),
      JSON.stringify(['wedding-edit', 'occasion-wear']),
      2,
      now
    );
  }

  const faqCount = db.prepare('SELECT COUNT(*) AS c FROM faqs').get().c;
  if (faqCount === 0) {
    const insFaq = db.prepare(`
      INSERT INTO faqs (category, question, answer, sort_order, show_on_pdp, visible, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, ?)
    `);
    const initialFaqs = [
      ['Delivery', 'How long does domestic and international delivery take?', 'Domestic orders across Pakistan take an estimated {{LOCAL_DELIVERY_WINDOW}} after dispatch. International deliveries via DHL Express take an estimated {{INTL_DELIVERY_WINDOW}}.', 1, 1],
      ['Delivery', 'What are the shipping charges and free shipping rules?', 'Domestic delivery across Pakistan is Rs. {{DOMESTIC_SHIPPING_FEE}} ({{FREE_SHIPPING_NOTE}}). International shipping is Rs. {{INTL_SHIPPING_FEE}}. Note: Live Shopify store checkout charges follow Shopify Shipping Settings.', 2, 1],
      ['Payments', 'What payment methods and Cash on Delivery (COD) limits apply?', '{{COD_STATUS_TEXT}} Online prepaid orders and orders outside COD limits use configured prepaid checkout gateways or Shopify Checkout.', 3, 1],
      ['Orders', 'How can I cancel or modify an order after placing it?', 'Contact our concierge team at {{SUPPORT_EMAIL}} with your order number within {{CANCELLATION_WINDOW_HOURS}} hours of order placement (before dispatch). Once handed to the courier, orders follow our Exchange & Return Policy.', 4, 0],
      ['Exchanges', 'What is your exchange window for garments?', 'Unworn, unwashed garments with original tags attached may be requested for exchange within {{EXCHANGE_WINDOW_DAYS}} working days of delivery. Sale items, E-Gift Cards, and custom-altered pieces are final sale unless defective.', 5, 1],
      ['Returns', 'How are damaged/incorrect items and refunds handled?', 'Report damaged, defective, or incorrect items within {{DAMAGED_REPORT_HOURS}} hours of delivery with photos via Contact Us or {{SUPPORT_EMAIL}}. Approved refunds process within {{REFUND_PROCESSING_DAYS}} working days after parcel inspection.', 6, 0],
      ['Size Guide', 'How do I pick the right size before ordering?', 'Open the Size Chart button on any product page or visit our Size Guide page to view category-specific garment measurements and fitting tips. Unstitched suits include fabric yardage for custom tailoring.', 7, 0]
    ];
    for (const [cat, q, a, ord, pdp] of initialFaqs) {
      insFaq.run(cat, q, a, ord, pdp, now);
    }
  }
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
    footer_about_text: 'Needle Touch crafts refined womenswear defined by thoughtful design, expressive fabrics, and a considered client experience.',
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
    instagram_username: '',
    instagram_url: '',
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
    international_shipping_fee: 3500,
    free_shipping_threshold_pkr: 0,
    international_delivery_window: '5–7 working days',
    delivery_window_local: '2–5 working days',
    exchange_window_days: 7,
    refund_processing_days: 7,
    cancellation_window_hours: 12,
    damaged_report_hours: 48,
    policies_pending_review: false,
    policies_owner_confirmed: false,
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
      effective_date: '2026-11-27',
      last_updated: '2026-11-27',
      content: { intro: 'This Privacy Policy explains how Needle Touch collects, uses, protects, and shares personal information when you browse our storefront, use Shopify customer accounts, or place an order.', sections: DEFAULT_PRIVACY_SECTIONS }
    },
    {
      handle: 'about-us',
      title: 'About Us',
      template_suffix: 'about',
      content: {
        heading: 'About Needle Touch',
        intro: 'Needle Touch creates refined womenswear designed around clean silhouettes, expressive textiles, and considered finishing. Each piece balances contemporary poise with everyday comfort, allowing effortless dressing from quiet daytime moments to formal evenings. Our focus remains constant: thoughtful design, reliable craftsmanship, and an attentive client experience.',
        sections: [
          { id: 'philosophy', heading: 'Design & Textiles', body: '<p>From breathable daytime separates to embellished evening ensembles, each collection is curated for drape, comfort, and timeless wearability.</p>' },
          { id: 'experience', heading: 'Client Experience', body: '<p>Every order is backed by transparent PKR pricing, clear courier tracking, and responsive client concierge support through email and WhatsApp.</p>' }
        ]
      }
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
      title: DEFAULT_POLICY_TEMPLATES['shipping-policy'].title,
      template_suffix: '',
      effective_date: DEFAULT_POLICY_TEMPLATES['shipping-policy'].effective_date,
      last_updated: '2026-11-27',
      content: { intro: DEFAULT_POLICY_TEMPLATES['shipping-policy'].intro, sections: DEFAULT_POLICY_TEMPLATES['shipping-policy'].sections }
    },
    {
      handle: 'exchange-return-policy',
      title: DEFAULT_POLICY_TEMPLATES['exchange-return-policy'].title,
      template_suffix: '',
      effective_date: DEFAULT_POLICY_TEMPLATES['exchange-return-policy'].effective_date,
      last_updated: '2026-11-27',
      content: { intro: DEFAULT_POLICY_TEMPLATES['exchange-return-policy'].intro, sections: DEFAULT_POLICY_TEMPLATES['exchange-return-policy'].sections }
    },
    {
      handle: 'payment-policy',
      title: DEFAULT_POLICY_TEMPLATES['payment-policy'].title,
      template_suffix: '',
      effective_date: DEFAULT_POLICY_TEMPLATES['payment-policy'].effective_date,
      last_updated: '2026-11-27',
      content: { intro: DEFAULT_POLICY_TEMPLATES['payment-policy'].intro, sections: DEFAULT_POLICY_TEMPLATES['payment-policy'].sections }
    },
    {
      handle: 'terms-conditions',
      title: DEFAULT_POLICY_TEMPLATES['terms-conditions'].title,
      template_suffix: '',
      effective_date: DEFAULT_POLICY_TEMPLATES['terms-conditions'].effective_date,
      last_updated: '2026-11-27',
      content: { intro: DEFAULT_POLICY_TEMPLATES['terms-conditions'].intro, sections: DEFAULT_POLICY_TEMPLATES['terms-conditions'].sections }
    },
    {
      handle: 'gift-card-balance',
      title: 'E-Gift Card Balance & Terms',
      template_suffix: '',
      content: {
        intro: 'Verify and redeem {{BRAND_NAME}} Digital E-Gift Cards seamlessly online.',
        sections: [
          { id: 'redeem', heading: 'How Gift Card Balances Work', body: '<p>{{BRAND_NAME}} E-Gift Cards are redeemed directly at <a href="/checkout">Checkout</a> using your 16-character voucher code. When connected to Shopify Live Store, balances update automatically in real time after every partial or full redemption.</p>' },
          { id: 'support', heading: 'Need Balance Verification?', body: '<p>If you received a voucher by email and need manual balance confirmation before checkout, email <strong>{{SUPPORT_EMAIL}}</strong> or submit your voucher reference on <a href="/pages/contact-us">Contact Us</a>.</p>' }
        ]
      }
    }
  ];

  const initialTokenMap = {
    BRAND_NAME: brandCfg.brand_name,
    SUPPORT_EMAIL: brandCfg.email,
    SUPPORT_PHONE: brandCfg.phone_calls,
    SUPPORT_WHATSAPP: `+${brandCfg.whatsapp}`,
    STUDIO_ADDRESS: brandCfg.address,
    LOCAL_DELIVERY_WINDOW: shippingPaymentsCfg.delivery_window_local,
    INTL_DELIVERY_WINDOW: shippingPaymentsCfg.international_delivery_window,
    DOMESTIC_SHIPPING_FEE: Number(shippingPaymentsCfg.standard_shipping_fee).toLocaleString('en-PK'),
    INTL_SHIPPING_FEE: Number(shippingPaymentsCfg.international_shipping_fee).toLocaleString('en-PK'),
    FREE_SHIPPING_THRESHOLD: 'None configured',
    FREE_SHIPPING_NOTE: 'complimentary on prepaid online orders',
    COD_MAX_PKR: Number(shippingPaymentsCfg.cod_max_order_pkr).toLocaleString('en-PK'),
    COD_STATUS_TEXT: `Cash on Delivery is available on domestic Pakistan orders strictly below Rs. ${Number(shippingPaymentsCfg.cod_max_order_pkr).toLocaleString('en-PK')}.`,
    EXCHANGE_WINDOW_DAYS: String(shippingPaymentsCfg.exchange_window_days),
    DAMAGED_REPORT_HOURS: String(shippingPaymentsCfg.damaged_report_hours),
    CANCELLATION_WINDOW_HOURS: String(shippingPaymentsCfg.cancellation_window_hours),
    REFUND_PROCESSING_DAYS: String(shippingPaymentsCfg.refund_processing_days)
  };
  const resolveSeedStr = (s) => String(s || '').replace(/\{\{([A-Z0-9_]+)\}\}/g, (m, k) => (k in initialTokenMap ? initialTokenMap[k] : m));
  const resolveSeedContent = (c) => ({
    ...c,
    intro: resolveSeedStr(c.intro || ''),
    sections: (c.sections || []).map((sec) => ({ ...sec, heading: resolveSeedStr(sec.heading || ''), body: resolveSeedStr(sec.body || '') }))
  });

  const insertPage = db.prepare(`
    INSERT INTO pages (handle, title, template_suffix, status, effective_date, last_updated, draft_json, published_json, sort_order, visible, updated_at)
    VALUES (?, ?, ?, 'published', ?, ?, ?, ?, ?, 1, ?)
  `);
  seedPages.forEach((pg, i) => {
    const json = JSON.stringify(resolveSeedContent(pg.content));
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
  DEFAULT_PRIVACY_SECTIONS,
  DEFAULT_POLICY_TEMPLATES
};
