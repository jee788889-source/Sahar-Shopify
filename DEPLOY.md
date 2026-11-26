# Needle Touch — Multi-Platform Deployment & Shopify Theme Guide

This repository contains two cleanly separated deliverables:

1. **Standalone Shopify Online Store 2.0 Theme + ZIP** (`theme/` & `shopify-export/theme/shopify-theme.zip`) — 100% pure Shopify Liquid theme with zero server/Node dependencies mixed in.
2. **Full-Stack Storefront + Hardened Owner/Admin Console** (`tools/preview-server/server.js`) — Express + `node:sqlite` + LiquidJS server runnable locally, in Docker/Stacker/Railway/Render, or serverless on Vercel & Netlify.

---

## 1. Upload Theme Directly to Shopify

- **Recommended ZIP**: [`shopify-export/theme/shopify-theme.zip`](shopify-export/theme/shopify-theme.zip)
- In **Shopify Admin** → **Online Store** → **Themes** → **Add theme** → **Upload zip file**, upload `shopify-theme.zip`.
- Store catalog & variant import CSVs live separately in `shopify-export/store-data/` (`products.csv`, `product-variant-data.csv`, `metafield-definitions.json`).
- To regenerate the ZIP cleanly after local edits to `theme/`:
  ```bash
  npm run export:shopify
  ```

---

## 2. Node.js / Stacker / Coolify / Render / Railway / Docker (Persistent Storage)

**Recommended for full production usage** (persistent SQLite database, media uploads, DB backups, and Admin Console):

- **Node Version**: `24.x` (built-in `node:sqlite` + native `crypto.argon2Sync`)
- **Start Command**: `npm start` (`node tools/preview-server/server.js`)
- **Port**: `4120` (reads `process.env.PORT`)
- **Healthcheck Endpoint**: `GET /healthz` → `200 OK`
- **Dockerfile & Procfile**: Included at repo root (`Dockerfile`, `Procfile`) for Stacker, Coolify, Render, Fly.io, and Railway.
- Mount a persistent volume to `/app/store-data` and `/app/assets/uploads` (or set `DATABASE_PATH=/data/needle-touch.db`).

---

## 3. Vercel & Netlify Serverless Deployment

- **Vercel**: Uses [`vercel.json`](vercel.json) + [`api/index.js`](api/index.js), bundling `theme/`, `store-data/`, `assets/`, `tools/`, and `shopify-export/` cleanly. No manual build command override needed — Vercel runs Node `24.x` from `package.json`.
- **Netlify**: Uses [`netlify.toml`](netlify.toml) + [`netlify/functions/server.js`](netlify/functions/server.js), routing all requests to the Express adapter.

> **Important Serverless Note**: Vercel and Netlify have read-only deployment filesystems (`EROFS`), so the SQLite database (`needle-touch.db`), uploads, and session carts automatically run inside `/tmp/needle-touch-data`. Storefront browsing, Liquid rendering, Admin Console preview, and downloading the pre-packaged Shopify Theme ZIP work out of the box, while runtime DB changes/orders live per container instance and reset on cold starts unless connected to Shopify or hosted on a persistent Node/Docker platform.

---

## 4. Optional Environment Variables (Shopify Live Integration)

All storefront preview routes and the independent Admin Owner Console boot **without any `.env` file** using catalog seed data. To enable live Shopify syncing and production secrets, set:

- `SESSION_SIGNING_SECRET` — Random 64-char hex secret for multi-instance signed session cookies
- `DATABASE_PATH` — Optional persistent path (for mounted disks, e.g. `/data/needle-touch.db`)
- `SHOPIFY_STORE_DOMAIN` — e.g. `your-store.myshopify.com`
- `SHOPIFY_ADMIN_ACCESS_TOKEN` — Shopify Admin API access token
- `SHOPIFY_SHOP_ID` — Numeric Shop ID for Shopify Customer Accounts OIDC
- `SHOPIFY_CUSTOMER_ACCOUNT_CLIENT_ID` — Shopify Customer Account API Client ID
- `SHOPIFY_WEBHOOK_SECRET` — Shopify Webhook HMAC secret
