# Phase 1 — Reference Website Audit (`https://saharonline.pk/`)

Audit conducted live via headless browser across Desktop (`1440x900`), Tablet (`768x1024`), and Mobile (`390x844`) viewports, plus direct public page-source verification.

## 1. Storefront Overview
- **Domain**: `https://saharonline.pk/` (Shopify origin: `sahar-sd.myshopify.com`)
- **Currency**: Pakistani Rupee (`PKR`, formatted as `Rs. 7,990`)
- **Market Positioning**: Contemporary Pakistani women's fashion house spanning Everyday Essentials, Embroidered Ready-to-Wear (Pret), Unstitched 2-Piece & 3-Piece suits, Seasonal Winter edits, Luxury Occasion/Wedding Wear, Fabric-led collections, and Digital Gift Cards.

## 2. Homepage Section Architecture (Top to Bottom)
1. **Announcement Bar (`#shopify-section-top-bar`)**: `30.4px` height, `#fef9e8` warm cream background, centered `12px` text (`9px` on narrow mobile `<=595px`), single promotional message linking to featured drop collection.
2. **Header & Mega Navigation**:
   - **Desktop (`>=1025px`)**: `84.2px` (`~85px`) transparent overlay header over the hero banner with white logo & white links (`#ffe4bc` hover). On scroll down, hides (`shopify-section-header-hidden`); on scroll up, becomes sticky (`70px` height, `#ffffff` background, `#222222` text, dark logo).
   - **Left**: Brand crest + uppercase wordmark logo.
   - **Center (8 Top-Level Items)**: `New Arrivals`, `Winter ❄️`, `The Wedding Edit`, `Ready to Wear`, `Unstitched`, `Fabric`, `Sale` (`#ec0101` accent), `Gift Card`.
   - **Mega Menus**: Multi-column white dropdowns (`New Arrivals`, `Ready to Wear`, `Unstitched`, `Fabric`) grouped by `COLLECTIONS` (with `NEW` pill badge), `CATEGORIES`, `ITEMS` (`Shirt`, `Shirt & Trousers`, `Shirt, Trouser & Dupatta`), `TYPES` (`Solids`, `Printed`, `Embroidered`), and a right-side `View All` visual tile. `Gift Card` renders a compact dropdown (`Gift Card Balance`).
   - **Right Utility Icons**: Search trigger (opens full-width top slide-down Search Drawer with live results + `TRENDING SEARCHES` chips), Account icon, Wishlist heart icon with live count badge (`0`), Shopping Bag icon with live item count badge.
   - **Tablet (`768px`) & Mobile (`390px`)**: `60px` header (left hamburger menu, centered logo, right Search + Cart), plus a fixed `55px` bottom mobile bar (`Menu`, `Search`, `Home`, `Account`, `Wishlist`). Hamburger opens `#t4s-menu-drawer` with accordion expandable submenus, `Login / Register`, `Contact Us`, WhatsApp/Call numbers, and email.
3. **Hero Slideshow (`641.1px` desktop height)**: Full-bleed 5-slide carousel with centered white pill `"SHOP NOW"` CTA button and 5 bottom pagination dots.
4. **New Arrivals Carousel (`580.1px` height)**: Rotated vertical `"New Arrivals"` title + `"View All"` link on the left desktop rail (horizontal header on mobile), followed by a multi-card carousel in `2:3` portrait aspect ratio (`320.5 x 480.8px` image box).
5. **Editorial Split Banner 1 (`633.9px` height)**: 2-column 50/50 full-bleed campaign tiles (`UNSTITCHED` / `READY TO WEAR`) with bottom-centered white typography and `"SHOP NOW"` pills.
6. **Editorial Split Banner 2 (`633.9px` height)**: 2-column 50/50 full-bleed campaign tiles (`ESSENTIALS` / `LUXURY`).
7. **Full-Width Editorial Banner (`671.1px` height)**: Single full-bleed banner (`MATCHING SEPARATES` + `"SHOP NOW"`).
8. **Shop by Fabric Carousel (`632.3px` height)**: Rotated/side `"Shop by Fabric"` + `"View All"` (`/pages/fabric`) header paired with a horizontal fabric card carousel (`Khaddar`, `Crepe`, `Cross Hatch`, `Viscose`, `Marina Twill`, `Cambric`, etc.).
9. **Secondary Campaign Slideshow (`641.1px` height)**: Full-bleed `"Occasion wear by Sahar"` banner.
10. **Customer Reviews Carousel (`301.1px` height)**: `#fef9e8` warm cream band with centered `"Customer Reviews"` heading and 3-column testimonial carousel with customer name, quote, and 5-star SVG rating.
11. **Newsletter Popup Modal**: Scroll-triggered 2-column modal (`"Be the first one to know!"`) with email subscription form.
12. **Footer (`#f5f5f5` light neutral surface)**:
    - 4 Columns: `About the brand` (logo + About us, FAQs, Stockist, Look Book), `Information` (My Account, Exchange & Return, Payments, Shipping Policy, Privacy policy, Terms & Conditions), `Customer Care` (Contact us, Track Order, Chats phone, Calls phone, Email, Social icons), `Newsletter Signup` (inline underline email input + arrow submit).
    - Bottom Bar: Mastercard & Visa payment badges on left; copyright & attribution on right.

## 3. Collection & Fabric Pages
- **Observed Collection Pages**: `/collections/new-arrivals`, `/collections/winter26`, `/collections/wedding-edit`, `/collections/ready-to-wear`, `/collections/unstitched`, `/collections/annual-summer-sale-26`, `/pages/fabric`.
- **Header**: Centered `H1` title, no top hero banner image, optional rounded sub-collection pill links (e.g., `Luxury`, `Essentials`, `2 Pc`, `3 Pc` on RTW; `Luxury`, `Essentials`, `Printed`, `Embroidered` on Unstitched).
- **Toolbar**: Left `Filter` drawer trigger + Right `Sort` select (`Featured`, `Most relevant`, `Best selling`, `Alphabetically, A-Z`, `Alphabetically, Z-A`, `Price, low to high`, `Price, high to low`, `Date, old to new`, `Date, new to old`).
- **Filter Drawer**: Slide-over left drawer with `Price` range (`Rs. 0 — Rs. 27,990` + `APPLY`), `Shop by Pieces`, `Size`, `Fabric`, `By Category`, `Color` swatches, `Availability`.
- **Grid**: 4 columns desktop (`>=1025px`), 2 columns tablet (`768px`) & mobile (`390px`), `2:3` portrait cards, `"You've viewed X of Y products"` progress + `Load More` pagination.
- **Product Card Anatomy**:
  - Top-left black category pill (`Ready to Wear` / `Unstitched`).
  - Top-right status badge (`New` in `#164e63`, `30% Off` / `50% Off` in `#ec0101`, `Sold out` in `#999999`).
  - Card image carousel with `<` `>` arrows + secondary hover image support.
  - Bottom-edge quick-add bar: translucent frosted size pills (`XS` `S` `M` `L` `XL`) on RTW cards; single `ADD` bag pill on Unstitched; Quick View & Wishlist action triggers.
  - Centered title (`14px`, `#222222`), piece composition subtitle (`Shirt/Culottes`, `Shirt/Dupatta/Trouser`), price (`Rs. 7,990` or strikethrough compare-at + `#b60a0a` sale price).

## 4. Product Detail Page (PDP)
- **Layout**: 2-column `50/50` split inside `1600px` container.
- **Gallery (Left)**: Vertical left thumbnail column (desktop) + large `2:3` main image with `<` `>` navigation arrows and bottom-right fullscreen lightbox button (PhotoSwipe-style zoom/lightbox).
- **Buy Box (Right)**: Breadcrumb (`Home > Product Title`), `H1` title, `SKU`, Price (plus compare-at + `% Off` badge on sale items), Piece-by-piece fabric breakdown (`Shirt: Khaddar`, `Culottes: Khaddar`), `Color` square swatch, `Size` rectangular pills (out-of-stock sizes visually struck through) + `Size Chart` trigger opening a modal lightbox with garment measurement table in inches, Quantity `- 1 +` stepper, `Add To Cart` primary `#000000` button, `Wishlist` heart button, full-width `Order Via Whatsapp` secondary action.
- **Delivery & Trust Block**: Green `"Available For Immediate Delivery"`, local (`2-5 working days`) & international (`5-7 working days`) estimates, dynamic delivery date window, and 4 trust badges (`Rs. 150 delivery (free if paid online)`, `Cash on delivery`, `Delivered in 2–5 working days`, `7-day exchange`).
- **Single-Open Accordions**: `Description` (narrative + piece meterage for unstitched), `Disclaimer`, `Additional Information` (Color/Size table), plus Social Share links and sticky bottom ATC bar on scroll.
- **Below Main**: `"Recently viewed products"` / `"You may also like"` 4-column product carousel.

## 5. Cart Drawer, Cart Page & Public Checkout
- **Cart Drawer (`#t4s-mini_cart`)**: Slides from right on Add to Cart without page reload. Shows line items (thumbnail, title, variant, price, `- 1 +` stepper, edit variant icon, remove trash icon), `"Add Order Note"` toggle, `"You may also like"` upsell carousel with Quick View, Subtotal, pre-checked Terms & Conditions checkbox, `CONTINUE SHOPPING`, and `CHECKOUT`.
- **Cart Page (`/cart`)**: `#fef9e8` cream header banner, full line-item table, persisted order note, coupon input (`"Coupon code will work on checkout page"`), shipping estimator (`Country`, `Province`, `Zip code`, `Estimate`), terms checkbox, `Checkout` button, and `Similar Items` carousel.
- **Public Shopify Checkout (`/checkouts/...`)**: Branded top header banner, 2-column layout (`#ffffff` form left, `#f5f5f5` summary right), Contact (`Email or mobile phone number`, `Sign in`), Delivery (`Country/Region: Pakistan`, `First/Last name`, detailed Pakistani address hint `(*House#, *Street#, *Nearby Known Place, *Town Name)`, `City`, `Postal code`, `Recipient's phone number`), Shipping method (`Standard Delivery Charges Rs 150.00`, `Free Shipping on Prepaid Orders FREE`), Payment (`Cash on Delivery (COD)` with `Rs 30,000` local limit notice + bank transfer note), Discount code field, and Order Summary.
