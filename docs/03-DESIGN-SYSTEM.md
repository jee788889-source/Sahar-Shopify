# Phase 3 — Complete Design System Specification

Extracted from live computed styles and CSS token analysis of `https://saharonline.pk/` and adapted cleanly to **ZAREEN** design tokens (`theme/assets/tokens.css`).

## 1. Color Palette
| Token | Value | Usage |
|---|---|---|
| `--color-bg` | `#ffffff` | Primary page background |
| `--color-surface-warm` | `#fef9e8` | Announcement bar, customer reviews band, cart page header |
| `--color-surface-soft` | `#f5f5f5` | Footer background, checkout order summary surface, filter pill hover |
| `--color-surface-glass` | `rgba(255, 255, 255, 0.88)` | Quick-size pill bar overlay on product cards |
| `--color-ink-primary` | `#000000` | Headings, primary buttons, active swatches, category badges |
| `--color-ink-dark` | `#222222` | Product card titles, nav links (solid header), drawer headers |
| `--color-ink-body` | `#767676` | Body copy, subtitles, footer links, breadcrumbs |
| `--color-ink-price` | `#696969` | Regular product price text |
| `--color-accent-sand` | `#baa586` | Link & nav hover on light background |
| `--color-accent-sand-light` | `#ffe4bc` | Nav hover over transparent hero header |
| `--color-sale` | `#b60a0a` | Discounted sale price text |
| `--color-sale-badge` | `#ec0101` | Sale nav link & `% Off` badge background |
| `--color-new-badge` | `#164e63` | `"New"` product badge background |
| `--color-soldout-badge` | `#999999` | `"Sold out"` badge & struck-through unavailable size |
| `--color-success` | `#428445` | Immediate delivery indicator & newsletter confirmation |
| `--color-error` | `#eb001b` | Form validation errors |
| `--color-border` | `#dddddd` | Card dividers, input borders, accordion rules |
| `--color-border-strong` | `#000000` | Selected size pill & active swatch border |

## 2. Typography System
- **Display / Editorial Serif**: `'Halant', Georgia, serif` (weights `300, 400, 500, 600`)
- **UI / Navigation / Product Sans**: `'Figtree', -apple-system, BlinkMacSystemFont, sans-serif` (weights `300, 400, 500, 600, 700`)
- **Type Scale**:
  - `h1`: `37px` desktop / `28px` mobile (`Halant`, weight `300`, line-height `1.35`, letter-spacing `0`)
  - `h2`: `29px` desktop / `22px` mobile (`Halant`, weight `300`, line-height `1.4`)
  - `h3`: `23px` (`Halant`, weight `300`)
  - `h4`: `18px`, `h5`: `17px`, `h6`: `15.5px`
  - Section Title (`.z-section-title`): `24px` tablet+ / `18px` mobile (`Figtree`, weight `600`)
  - Body Copy: `14px` (`Figtree` / `Halant` inherited per context, weight `400`, line-height `1.7`)
  - Navigation Links: `14px` (`Figtree`, weight `500`, letter-spacing `0.02em`)
  - Product Card Title: `14px` (`Figtree`, weight `500`, line-height `20px`)
  - Product Card Subtitle (pieces): `12px` (`Figtree`, weight `400`, `#767676`)
  - Product Price: `14px` (`Figtree`, weight `400`)
  - Announcement Bar: `12px` desktop / `10px` (`<=595px`)

## 3. Layout, Spacing, Borders & Radii
- **Container Max Width**: `1600px` (`padding-inline: 30px` desktop, `15px` mobile)
- **Header Heights**:
  - Announcement bar: `30px` (`padding: 5px 15px`)
  - Desktop header (`>=1025px`): `85px` transparent over homepage hero; `70px` sticky white on scroll-up
  - Tablet/Mobile header (`<=1024px`): `60px`
  - Mobile bottom sticky nav bar (`<=1024px`): `55px`
- **Grid & Ratios**:
  - Product card image aspect ratio: `2:3` (`aspect-ratio: 2 / 3`)
  - Collection grid: `4 columns` (`>=1025px`, gap `15px–20px`), `2 columns` (`<=1024px`, gap `10px–12px`)
  - Editorial split banners: `2 columns` desktop (`50/50`, `0px` gap), `1 column` mobile
- **Border Radius**:
  - Sharp `0px` radius on rectangular theme buttons, product cards, inputs, drawers, modals, and size swatches (`--radius-sharp: 0px`)
  - Pill `9999px` radius exclusively on Hero `"SHOP NOW"` CTA buttons, sub-collection filter pills, and badge/search suggestion chips (`--radius-pill: 9999px`)
- **Responsive Breakpoints**:
  - Mobile S/M/L: `360px`, `375px`, `390px`, `430px`
  - Small tablet: `576px` / `768px`
  - Tablet Landscape / Desktop collapse threshold: `1024px` / `1025px`
  - Desktop wide: `1366px`, `1440px`, `1600px`, `1920px`
