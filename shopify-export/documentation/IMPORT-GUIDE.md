# Store Data & Catalog Import Guide

## 1. Import Demo Products
1. In **Shopify Admin**, go to **Products** -> **Import**.
2. Upload `shopify-export/store-data/products.csv`.
3. Note: Demo image URLs in CSV point to provisional placeholders; upload local product images from `/assets/products/` directly in Shopify Product Media or via Shopify Admin Files.

## 2. Create Automated Collections
Create collections matching the handles listed in `data-manifest.json` (`new-arrivals`, `winter`, `wedding-edit`, `ready-to-wear`, `unstitched`, `essentials`, `luxury`, `matching-separates`, `occasion-wear`, `sale`, and fabric collections `khaddar`, `crepe`, `viscose`, `marina-twill`, `cambric`, `lawn`, `organza`, `raw-silk`, `velvet`, `jacquard`).

## 3. Configure Custom Metafields (Settings -> Custom Data -> Products)
- `needle_touch.pieces` (Single line text, e.g. `Shirt/Culottes`)
- `needle_touch.piece_count` (Single line text, e.g. `2 Pc`)
- `needle_touch.fabric` (Single line text, e.g. `Khaddar`)
- `needle_touch.work_type` (Single line text, e.g. `Embroidered`)
- `needle_touch.color` (Single line text, e.g. `Navy Blue`)
- `needle_touch.color_hex` (Color)
- `needle_touch.size_chart_code` (Single line text)

## 4. Create Storefront Pages
In **Online Store -> Pages**, create each page from `data-manifest.json` and assign its corresponding template suffix (`about`, `contact`, `faqs`, `fabric`, `order-tracking`, `wishlist`).

## 5. Configure Pakistan Shipping & Payments
- **Shipping**: Add Standard Delivery `Rs. 150` and Free Shipping on Prepaid Orders `Rs. 0`.
- **Payments**: Enable **Cash on Delivery (COD)** with order threshold notice under `Rs. 30,000` and configure your authorized online payment gateway / Shopify Test Mode.
