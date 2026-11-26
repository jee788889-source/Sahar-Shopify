# Needle Touch — Comprehensive Cybersecurity & Storefront Audit Report

> **Important Security Notice**: No internet-connected system can honestly be guaranteed "unhackable." This platform enforces layered defense-in-depth aligned with **OWASP Top 10:2025**, **OWASP ASVS**, **OWASP API Security Top 10**, **NIST SSDF**, and **Shopify Security Best Practices**, with every claim below strictly distinguishing between verified implemented controls (`PASS`), external hosting/store dependencies (`REQUIRES INFRASTRUCTURE` / `REQUIRES OWNER APPROVAL`), and unexecuted scope (`NOT TESTED`).

---

## 1. Architecture Reviewed & Security Boundaries
1. **Zone A — Customer Storefront & Shopify Theme (`theme/`, HTTP routes `/`, `/collections/*`, `/products/*`, `/cart*`, `/checkout`, `/pages/*`)**: Liquid Online Store 2.0 storefront rendered with LiquidJS in preview mode and packaged into `shopify-theme.zip`. Public anonymous boundary.
2. **Zone B — Customer Identity (`/account`, `/account/login`, `/account/register`)**: Uses **Shopify Native Customer Authentication & Storefront GraphQL** (`customerAccessTokenCreate`, `customerCreate`, `customer` query) with signed `HttpOnly` session cookies (`nt_cust_session`), zero duplicate CRM database.
3. **Zone C — Independently Hosted Private Admin Console (`/admin`, `/admin/login`, `/api/admin/*`)**: Isolated administrative plane enforcing `X-Frame-Options: DENY`, `Cache-Control: no-store`, Argon2id password hashing, mandatory TOTP MFA + recovery codes for privileged roles, 6-role least-privilege RBAC, CSRF tokens, session timeouts/rotation, and explicit re-authentication.
4. **Zone D — Persistence & Storage (`store-data/needle-touch.db`, `assets/uploads/`, `store-data/backups/`)**: Parameterized `node:sqlite` queries, WAL journaling, magic-byte + `sharp` EXIF-stripping upload pipeline.
5. **Zone E — Shopify Server Integration & Webhooks (`tools/shopify/shopify-client.js`, `POST /api/webhooks/shopify`)**: Server-side-only GraphQL Admin/Storefront API client (`SHOPIFY_ADMIN_ACCESS_TOKEN`, `SHOPIFY_STOREFRONT_TOKEN`, `SHOPIFY_WEBHOOK_SECRET`), constant-time HMAC-SHA256 verification on raw webhook payloads, delivery ID deduplication.

---

## 2. Attack Surface Inventory & Threat Model Summary
| Asset / Vector | Threat | Risk | Implemented Mitigation |
|---|---|---|---|
| Admin Provisioning & Login | Brute-force, email enumeration, public owner takeover | **CRITICAL** | One-time provisioning auto-locks after Owner creation; Argon2id hashing (`memory: 19456, passes: 2`); uniform login error; 5-fail 15m lockout; sliding-window rate limits; password complexity (>=10 chars) + 5-history reuse block. |
| Privileged Account Takeover | Stolen password / session fixation | **CRITICAL** | Mandatory TOTP MFA + 8 SHA-256 recovery codes for `owner` & `administrator`; session token rotation on login & MFA verify; 45m idle / 12h absolute expiry; active session list & revocation UI. |
| Broken Function-Level Auth (BFLA) | Low-role user edits prices, site settings, or exports ZIP | **HIGH** | Deny-by-default 6-role RBAC (`owner`, `administrator`, `product_manager`, `content_editor`, `order_manager`, `customer_support`); explicit `CONFIG_KEY_PERMISSIONS`; `requireAdmin('export')` on ZIP/CSV/backup endpoints; re-authentication (`428`) on staff creation & payment confirmation. |
| Checkout Price & Discount Tampering | Client sends `total: 1`, fake coupon, or `paid` status | **CRITICAL** | `POST /api/orders/place` ignores ALL client totals/discounts/shipping; re-queries authoritative variant prices from SQLite `products`, validates discount rules & COD `< Rs. 30,000` cap, records `price_tampering_attempt` alerts, and enforces idempotency keys. |
| Payment State Forgery | Frontend forces COD or unverified order to `paid` | **CRITICAL** | COD locked strictly to `financial_status = 'payment_due'`; prepaid locked to `'pending_verification'`; `'paid'` requires authenticated webhook (`orders/paid`) or re-authenticated admin settlement ref. |
| Shopify Webhook Forgery & Replay | Attacker POSTs fake `orders/paid` JSON | **HIGH** | `express.raw()` raw body HMAC-SHA256 checked with `crypto.timingSafeEqual`, strict `myshopify.com` shop domain match, `webhook_deliveries` replay deduplication. |
| Malicious File Upload | Fake `.png` HTML/XSS polyglot or SVG script | **HIGH** | In-memory Multer + magic-byte inspection (`PNG`, `JPEG`, `WEBP`, `GIF` only) BEFORE disk write; re-encoding via `sharp` strips EXIF/embedded payloads. |
| Duplicate CRM / Privacy Violation | Uncontrolled shadow CRM drifting from Shopify consent | **HIGH** | Removed local duplicate CRM entirely; Admin `Customers (Shopify)` tab reads strictly from Shopify Admin API & links to `https://{shop}/admin/customers`. |

---

## 3. OWASP Top 10:2025 / ASVS Control Verification & Pen-Test Results
Executed `node tools/security-pentest.js` against `http://127.0.0.1:4120`:
- **35 Storefront & Content Pages (HTTP 200 & Zero Broken Links)**: **PASS**
- **HTTP Security Headers (`CSP`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `X-Frame-Options: DENY` on `/admin`, no `X-Powered-By`)**: **PASS**
- **Unauthenticated Admin & Exporter Protection (`/admin`, `/api/admin/*`, `/api/export-shopify`, `/api/download/*`)**: **PASS**
- **Strong Password Policy & One-Time Owner Setup Lock**: **PASS**
- **Pre-MFA Block + Mandatory TOTP MFA Session Rotation**: **PASS**
- **CSRF Token Enforcement (`X-CSRF-Token`)**: **PASS**
- **6-Role RBAC (`customer_support` blocked from products/brand/export; owner escalation blocked)**: **PASS**
- **Malicious Fake-Image Magic-Byte Rejection**: **PASS**
- **Server-Authoritative Pricing Defeating Client Price Tampering (`total: 1` rejected -> authoritative `Rs. 7,341` enforced, `payment_due` + idempotency)**: **PASS**
- **COD Cap (`>= Rs. 30,000`) Rejected Server-Side**: **PASS**
- **Shopify Webhook Forgery Blocked (`503` unconfigured / `401` invalid shop/HMAC)**: **PASS**
- **SQLite Backup & Read-Only Restoration Integrity Test (`PRAGMA integrity_check: ok`)**: **PASS**
- **Frontend Secret Scan (`theme/` & `tools/admin-ui/`)**: **PASS** (Zero hardcoded secrets)

---

## 4. Dependency Audit (`npm audit`)
- Ran `npm audit fix`: resolved `esbuild` advisory.
- **Remaining Findings**:
  - `sharp@0.33.5` (High: upstream `libvips`/`libheif`/`librsvg` CVEs; upgrade to `0.35.5` is a semver-major change). *Compensating Control*: `server.js` inspects PNG/JPEG/WEBP/GIF magic bytes first and rejects SVG/HEIF/AVIF uploads before `sharp` decodes buffers.
  - `archiver@7.0.1` -> `glob`/`minimatch` (Moderate ReDoS on untrusted globs; upgrade to `archiver@8.0.0` is a semver-major change). *Compensating Control*: `export-shopify.js` archives only fixed static repo paths (`theme/`), never user-supplied globs.

---

## 5. Honest Production Readiness Statuses
- **Implemented & Verified Controls (`PASS`)**: Argon2id auth, Mandatory TOTP MFA & recovery codes, 6-role RBAC, Session tracking/revocation, CSRF, Security headers, Server-authoritative cart/order/discount pricing, COD `payment_due` separation, Idempotency keys, Magic-byte upload filtering, Audit & security alerts, Real SQLite `VACUUM INTO` verified backups, Shopify-only CRM architecture, Honest order tracking, Validated social URLs, WhatsApp `"Chat with us"`, Footer `"Developed by Ali Hamza"`.
- **Shopify Live API / Storefront Auth Sync (`REQUIRES OWNER APPROVAL` / `REQUIRES CONFIGURATION`)**: Configure `SHOPIFY_STORE_DOMAIN`, `SHOPIFY_ADMIN_ACCESS_TOKEN`, `SHOPIFY_STOREFRONT_TOKEN`, and `SHOPIFY_WEBHOOK_SECRET` in server environment variables.
- **DDoS / Edge WAF / Managed TLS / Offsite 3-2-1 Backups (`REQUIRES INFRASTRUCTURE`)**: Place a reverse proxy / CDN + WAF (e.g., Cloudflare WAF, HTTPS termination, automated edge rate limiting) and encrypted off-host database backup sync in production hosting before live launch.
- **Strict Script-Hash CSP Without `'unsafe-inline'` (`REQUIRES FUTURE HARDENING`)**: Inline Liquid settings JSON currently uses `'unsafe-inline'` in CSP `script-src`/`style-src`; moving inline config JSON to external endpoints/nonces is recommended prior to enterprise PCI scope.
- **External Native Firefox / Safari Testing (`NOT TESTED`)**: Verified visually and functionally in live Chromium (`1440x900` desktop & `390x844` mobile) and HTTP pen-test harness.
