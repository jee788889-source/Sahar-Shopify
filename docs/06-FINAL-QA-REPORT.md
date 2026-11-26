# Final Storefront Functionality, Payments, Security & QA Acceptance Report — Needle Touch

**Storefront URL**: `http://localhost:4120`  
**Owner Admin Console**: `http://localhost:4120/admin` (`needsSetup: true` clean initial state after test DB reset)  
**Shopify Theme Package**: [shopify-theme.zip](file:///h:/Sahar-website/shopify-export/theme/shopify-theme.zip) (`10,105,684` bytes; verified after final edit)  

---

## 1. Functionality, Payments & Security Acceptance Matrix

| Area | Status | Evidence & Verified Details |
|---|---|---|
| **1. Product Card Gallery Arrows, Hover Swap & Quick View** | **PASS** | Fixed hover overlay bleed (`is-arrow-active`), carousel arrow overlap on Card 4 (`.z-carousel--padded` + `8px` clearance), image preloading (`new Image()`), Quick View gallery arrows + visible `#z-qv-thumbs` (`3:4` max `490px`), and removed `-3.webp` horizontal chest seam in `tools/build-assets.js` (`99` assets built, exit `0`). Verified live on Desktop (`1440x900`) and Mobile (`390x844`). |
| **2. PDP Gallery, Dynamic Model B Pricing & Lightbox** | **PASS** | PDP arrows, thumbnails, direct `#z-pdp-main-img` click + `#z-pdp-lightbox-trigger` zoom, disabled sold-out sizes, Model A (`neelum-embroidered-khaddar`: `Rs. 7,990`), Model B (`gulshan-blush-separates`: `Rs. 9,990` / `Rs. 10,490` / `Rs. 3,990`), and single-image Gift Card (`needle-touch-gift-card`, `0` broken arrows) verified live. |
| **3. Shop by Fabric Layout (14 Categories)** | **PASS** | Centered `"Shop by Fabric"` + `"View All"` heading above a 4-column desktop / 2-column mobile/tablet 2:3 edge-to-edge carousel covering all `14` categories (`Khaddar` through `Jacquard`) in exact order with macro weave WebP tiles (`fabric-*.webp`). |
| **4. Shop by Fabric Full-Res ZIP Photography** | **BLOCKED (SOURCE ASSET)** | All 14 corresponding fabric tiles inside the uploaded bundle (`media_1795635092733_fd40a525.zip`) are `1x2` lazysizes placeholder stubs (`1,106`–`1,124` bytes), not full-resolution `600x900` editorial photographs (exact filenames listed in Section 3 below). Replaced SVG placeholders with `600x900` textile weave macro WebPs pending client-supplied high-res photos. |
| **5. Cart Page Variant Switcher & `NEEDLE10` Coupon** | **PASS** | `POST /cart/replace-variant.js` switches line variant authoritatively (`S` -> `M`), quantity controls update subtotal, `#z-cart-apply-coupon` (`NEEDLE10` -> `-10%`) updates Discount & Estimated Total, and mobile `/cart` (`390x844`) renders clean stacked cards with zero text overlap. |
| **6. Checkout Validation, Province Field & Confirmation** | **PASS** | `/checkout` collects and validates Full Name, Email, Pakistan Phone regex, Address, City, `#c-province` (Pakistan provinces + International), Postal Code, Country, and Order Notes; rejects invalid phone numbers (`HTTP 400`), prevents double submission, records order + transaction, and protects `/orders/confirmation/:orderNumber` with session/email ownership check (`HTTP 403` unauth / `HTTP 200` scoped). |
| **7. Cash on Delivery (COD)** | **PASS** | Enforced server-side for Pakistan orders below `Rs. 30,000` (`COD Cap`). Order `#NT-1041` verified end-to-end as `payment_due`, logged in `payment_transactions` and Admin Ledger. |
| **8. JazzCash Gateway (HMAC-SHA256)** | **REQUIRES MERCHANT CREDENTIALS** | Official JazzCash HMAC-SHA256 `pp_*` form builder & `/api/payments/jazzcash/callback` signature/amount/idempotency verifier implemented and verified (`HTTP 503` when credentials missing, forged callback rejected `HTTP 403`, valid test-salt HMAC callback verified `HTTP 302 -> paid`). Live gateway transactions require client's real JazzCash `Merchant ID`, `Password`, and `Integrity Salt` entered in Admin -> Shipping & Payments. |
| **9. Debit / Credit Card (Visa / Mastercard)** | **REQUIRES SHOPIFY OR MERCHANT CREDENTIALS** | Zero raw card numbers or CVV are ever collected locally. Configured for Shopify Checkout / tokenized Pakistan provider handoff (`HTTP 503` honest block when keys unset). |
| **10. Manual Bank / Wallet Transfer (Owner-Optional)** | **PASS** | Off by default; tested enabling (`Meezan Bank`, `Needle Touch Studio`, `0102030405`) via `/admin`, verifying live display on `/checkout`, recording strictly as `pending_manual_verification`. |
| **11. Owner Admin Payment Settings & Transaction Ledger** | **PASS** | Mandatory Argon2id + RFC-6238 TOTP MFA verified in live browser (`owner@needletouch.pk`); `GET/POST /api/admin/payments/config` masks merchant IDs (`***8877`) and never returns stored secrets (`[REDACTED]` / boolean `secretsPresent` indicators); `payment_transactions` ledger supports status filtering (`paid`, `payment_due`, `pending_manual_verification`, `pending`, `failed`). |
| **12. Official Instagram (`@itx._.mian.ali`) & Credit** | **PASS** | Footer link points to `https://www.instagram.com/itx._.mian.ali/` (`aria-label="Instagram (@itx._.mian.ali)"`, `title="@itx._.mian.ali"`), keeping `"Developed by Ali Hamza"` strictly separate. |
| **13. Customer Registration, Login & Password Reset** | **REQUIRES SHOPIFY CONFIGURATION** | `/account/login`, `/account/register`, `POST /account/recover` (CSRF + non-enumeration), `/account` (saved addresses + zero leaked orders), and `/account/logout` wired directly to Shopify Storefront API with zero local password storage (`403` CSRF protection verified). Live Storefront customer sign-up/email verification/reset requires `SHOPIFY_STORE_DOMAIN` + `SHOPIFY_STOREFRONT_TOKEN` configured on server. |
| **14. Security & Penetration Suite (`tools/security-pentest.js`)** | **PASS (`22/22`)** | Re-run after final edits (`49/49` routes HTTP `200`, headers, unauth/pre-MFA/RBAC blocks, CSRF, magic-byte upload rejection, price tampering defeat, COD cap, webhook HMAC forgery block, SQLite backup integrity verify, static secret scan, cart variant switch, confirmation IDOR block, JazzCash HMAC callback, customer CSRF). |
| **15. Shopify Online Store 2.0 Theme Export (`export-shopify.js`)** | **PASS** | Re-run after final edits: `shopify theme check --path theme` exited `0` (0 errors, 0 missing assets); generated `shopify-theme.zip` (`10,105,684` bytes). |

---

## 2. Root Causes Diagnosed & Fixed

1. **Product Card Arrow Blanks & Hover Ghosting**: `theme.js` mutated both primary and secondary `<img>` `src` during hover without hiding `.z-card__img--secondary`, preloading images, or filtering falsy slots; outer `.z-carousel__nav--next` overlapped Card 4's arrow; Quick View thumbnails triggered `.z-modal` backdrop close due to dialog height geometry. Fixed via `.z-card__media.is-arrow-active`, `.z-carousel--padded`, `new Image()` preloading, constrained `.z-qv-stage` (`3:4`, `max-height: 490px`) with `e.stopPropagation()`, and direct `#z-pdp-main-img` lightbox trigger.
2. **Garment Recolor Chest Band (`-3.webp`)**: `tools/build-assets.js` checked `y >= info.height * 0.16` in crop-relative coordinates, clipping across upper torsos. Fixed by mapping exclusions in source-image pixel space (`srcY >= 95` / `srcY >= 205`) and safe `.toBuffer()` file writes.
3. **Express `res.status(403).redirect()` Override**: Express `.redirect()` resets status to `302` unless `.send()` is used. Fixed CSRF failure handlers on `/account/login`, `/account/register`, and `/account/recover` to return genuine `HTTP 403`.
4. **Payment Merchant ID Masking Leak**: `POST /api/orders/place` initially read masked `***` Merchant ID from `getMaskedPaymentStatus()`. Fixed to read unmasked Merchant ID solely server-side inside `POST /api/orders/place` via `getPublishedConfig('shipping_payments')`.

---

## 3. Exact 14 Undersized (`1x2` Stub) Fabric Entries Found in Uploaded ZIP

All 14 fabric files inside `media_1795635092733_fd40a525.zip` measured `1x2` pixels (`1,106`–`1,124` bytes):

1. `FABRIC-HOME-PAGE_8d345135-d28e-46b8-a7cd-78297b152b1b.webp` (`1,119` bytes — Khaddar)
2. `FABRIC-HOME-PAGE_a7a11794-6559-403d-96e7-3ed9e6f14637.webp` (`1,124` bytes — Crepe)
3. `FABRIC-HOME-PAGE_f7cc3834-5076-4032-8505-152556b5e63f.webp` (`1,119` bytes — Cross Hatch)
4. `FABRIC-HOME-PAGE_2_cv.webp` (`1,109` bytes — Viscose)
5. `FABRIC-HOME-PAGE_1_mt.webp` (`1,114` bytes — Marina Twill)
6. `Fabric_tile_for_homepage.webp` (`1,119` bytes — Cambric)
7. `FABRIC-HOME-PAGE_2_ac16a0cc-8668-4d19-ad43-2a5aa37e4276.webp` (`1,111` bytes — Cotton)
8. `FABRIC-HOME-PAGE_5bde4c5e-13fd-47a5-acc0-d79f822da6a2.webp` (`1,117` bytes — Self Jacquard)
9. `FABRIC-HOME-PAGE_5005e41d-a724-45f5-b1b4-661113e2d342.webp` (`1,114` bytes — Lawn)
10. `Raw_silk.webp` (`1,110` bytes — Raw Silk)
11. `velvet.webp` (`1,106` bytes — Velvet)
12. `FABRIC-HOME-PAGE_Updated.webp` (`1,120` bytes — Dobby Jacquard)
13. `organza.webp` (`1,121` bytes — Organza)
14. `FABRIC-HOME-PAGE_d9a84641-e20b-436f-a638-dccf47ab5bce.webp` (`1,107` bytes — Jacquard)
