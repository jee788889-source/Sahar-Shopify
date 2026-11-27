# Customer Reviews Architecture (Standalone vs. Shopify Online Store 2.0)

## 1. Independent Node / SQLite Storefront
- Uses the server-side `reviews` SQLite table (`tools/db/database.js`).
- Customers submit reviews via `POST /api/reviews` on the homepage Customer Reviews section or any product page (`/products/:handle`).
- Ratings (1–5) and fields are validated on the server. All submissions start in `pending` status and are **never published without Admin moderation** (`Reviews & Moderation` tab in `/admin`).
- `Verified Buyer` badges are derived strictly from real matching order history in SQLite (`orders` table with matching customer email and paid/fulfilled status) — zero testimonials are hardcoded or fabricated.

## 2. Live Shopify Online Store 2.0 Theme (`shopify-theme.zip`)
- Native Shopify stores do not store user-submitted product reviews inside theme Liquid alone; a Shopify App Block provider is required for live customer submissions on `*.myshopify.com`.
- `theme/sections/main-product.liquid` includes built-in `{ "type": "@app" }` block support so you can install **Judge.me**, **Loox**, **Yotpo**, or **Ryviu** from the Shopify App Store and drop the Review Widget block onto the Product Information section in **Online Store → Themes → Customize**.
- `theme/sections/customer-reviews.liquid` supports merchant-curated Theme Editor blocks (`Shopify Curated Review Block`) with no fabricated defaults pre-populated.
