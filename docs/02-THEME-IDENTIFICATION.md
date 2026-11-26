# Phase 2 — Verified Shopify Theme & Technology Identification

## 1. Direct `Shopify.theme` Inspection
Extracted directly from the live HTML document of `https://saharonline.pk/`:

```json
{
  "name": "Pret Essentials Emb Khaddar | AS",
  "id": 192152633657,
  "schema_name": "Kalles",
  "schema_version": "4.1.2",
  "theme_store_id": null,
  "role": "main"
}
```

## 2. Architecture & Asset Analysis
- **Original Commercial Theme**: **Kalles** (by **The4** / Core The4 framework), version `4.1.2`, customized by **SIAR Digital** (`author="SIAR Digital"` meta tag) for seasonal campaign drops (`"Pret Essentials Emb Khaddar | AS"`).
- **Theme Store Status**: `theme_store_id: null` confirms Kalles is a commercial third-party theme (distributed outside the official Shopify Theme Store via ThemeForest/Envato), not an open-source Shopify base theme.
- **Observed Asset & CSS Architecture**:
  - Modular CSS loaded per feature: `base.css`, `button-style.css`, `collection-products.css`, `mega-menu.css`, `main-product.css`, `qv-product.css`, `qs-product.css`, `search-hidden.css`, `mobile_nav.css`, `mini-cart.css`.
  - Font delivery: **Halant** (`300–700`), **Figtree** (`300–700`, normal & italic), **Barlow** fallback.
  - Interactive libraries observed: **Flickity** (carousels), **PhotoSwipe** (gallery lightbox & size chart modal), **Isotope** (grid filtering), native lazy image loading with fade-in transitions, and inline SVG icon primitives.
  - Observed Storefront Integrations: Gift card lookup & send-as-gift flow (`Govalos`), quantity limits (`MinMaxify`), WhatsApp order & chat widget, order tracking portal link, currency/geo formatting (`PKR`), and analytics/pixel hooks.

## 3. Clean-Room Implementation Decision
In strict compliance with licensing and Phase 2/15 rules:
- No Kalles theme files, proprietary CSS/JS, or copyrighted assets from `saharonline.pk` are copied or reused.
- Instead, we build an **original, clean-room Shopify Online Store 2.0 theme** (`Zareen Atelier OS 2.0`, `theme_version: 1.0.0`) from scratch in `/theme`, reproducing every observed layout structure, token value, responsive breakpoint, interaction flow, and motion pattern using native Shopify Liquid, JSON templates, modular sections, snippets, vanilla ES6+ Web Components/controllers, and accessible CSS custom properties.
