# Needle Touch Shopify Theme Installation Guide

## Prerequisites
- An active Shopify store (or Shopify Partner Development Store) configured in **PKR** currency.

## Upload Theme ZIP (Recommended)
1. Log in to **Shopify Admin** -> **Online Store** -> **Themes**.
2. Click **Add theme** -> **Upload zip file**.
3. Select `shopify-export/theme/shopify-theme.zip`.
4. Once uploaded as an **unpublished draft**, click **Customize** to review sections, upload high-res brand banners if desired, or **Preview** before publishing.

## CLI Upload (Alternative)
```bash
cd theme
shopify theme push --unpublished
```
