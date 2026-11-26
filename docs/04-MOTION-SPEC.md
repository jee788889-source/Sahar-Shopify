# Phase 9 — Animation & Motion Specification

All motion patterns reproduce the observed reference storefront behavior using GPU-composited CSS transitions and vanilla IntersectionObserver/scroll state controllers, with full `prefers-reduced-motion: reduce` fallbacks.

| # | Component | Trigger | Duration & Easing | Initial State | Final State | Mobile Behavior | Reduced Motion Fallback |
|---|---|---|---|---|---|---|---|
| 1 | Announcement Bar | Optional multi-message rotation / hover pause | `350ms cubic-bezier(.215,.61,.355,1)` | `opacity: 0; transform: translateY(4px)` | `opacity: 1; transform: translateY(0)` | Compact `10px` single-line bar | Instant swap, no translate |
| 2 | Sticky Header | Scroll down past `120px` vs scroll up | `280ms ease` | Transparent `85px` over hero; `translateY(0)` | Scroll down: `translateY(-100%)`; Scroll up: `translateY(0)` solid `#fff` `70px` with subtle shadow | `60px` solid/transparent header | Instant visibility toggle |
| 3 | Desktop Mega Menu | Hover / focus on nav item with submenu | `220ms cubic-bezier(.215,.61,.355,1)` | `opacity: 0; visibility: hidden; transform: translateY(8px)` | `opacity: 1; visibility: visible; transform: translateY(0)` | Replaced by accordion drawer | Instant show/hide |
| 4 | Mobile Nav Drawer | Tap hamburger icon | `300ms cubic-bezier(.215,.61,.355,1)` | `transform: translateX(-100%)` + backdrop `opacity: 0` | `transform: translateX(0)` + backdrop `opacity: 1` | Full-height left slide drawer | Instant open/close |
| 5 | Search Drawer | Click Search icon | `280ms cubic-bezier(.215,.61,.355,1)` | `transform: translateY(-100%); opacity: 0` | `transform: translateY(0); opacity: 1` | Full-width top slide drawer | Instant reveal |
| 6 | Hero Slideshow | Autoplay (`6000ms`), dot click, swipe | `550ms cubic-bezier(.215,.61,.355,1)` | Slide `opacity: 0` or horizontal track offset | Active slide `opacity: 1`; active dot dark pill | Touch swipe enabled | Instant slide switch |
| 7 | Editorial Banner Hover | Pointer hover on campaign tile | `600ms cubic-bezier(.215,.61,.355,1)` | `transform: scale(1)` | `transform: scale(1.035)` inside `overflow: hidden` | Disabled on touch (`hover: hover`) | No scale transform |
| 8 | Product Card Image / Carousel | Hover card or click `<` `>` arrows | `350ms cubic-bezier(.215,.61,.355,1)` | Secondary image `opacity: 0` | Secondary image `opacity: 1` (or active slide index) | Tap arrows / swipe | Instant swap |
| 9 | Product Card Quick-Size Bar | Hover card (desktop) / always accessible (mobile) | `220ms ease` | Translucent pill bar subtle/resting | Crisp `#ffffff` hover on hovered size pill (`#000` bg, `#fff` text on click) | Visible compact bar or quick-add tap | Instant state change |
| 10 | Quick View Modal | Click eye icon on card / upsell | `250ms ease` | `opacity: 0; transform: scale(0.97)` | `opacity: 1; transform: scale(1)` | Bottom/full-screen scrollable modal | Instant open |
| 11 | Wishlist Feedback | Click heart button | `220ms cubic-bezier(.34,1.56,.64,1)` | Outline heart | Filled heart + brief `scale(1.15)` pulse + header badge increment | Same tap feedback | Instant icon toggle |
| 12 | Add-to-Cart Feedback | Click `Add To Cart` or quick-size pill | `200ms ease` | Idle button label | `is-loading` spinner (`300ms`) -> `"Added ✓"` -> slides open Cart Drawer | Same + sticky bar feedback | Instant spinner/text |
| 13 | Cart Drawer & Filter Drawer | Add to Cart / click Cart or Filter | `320ms cubic-bezier(.215,.61,.355,1)` | Right drawer `translateX(100%)` / Left drawer `translateX(-100%)` | `translateX(0)` + `rgba(0,0,0,0.45)` backdrop | Full-width `max-width: 420px` | Instant open/close |
| 14 | Quantity Stepper | Click `-` / `+` | `150ms ease` | Idle button | Subtle press feedback + live subtotal update | `44x44px` touch target | Instant update |
| 15 | PDP Image Gallery | Click thumbnail or `<` `>` arrows | `300ms ease` | Active thumb `border: 1px solid #000` | Cross-fade main image + scroll thumbnail into view | Horizontal scroll / swipe | Instant swap |
| 16 | PDP Image Zoom / Lightbox | Hover zoom / click expand icon | `260ms ease` | Modal `opacity: 0` | Fullscreen dark overlay `opacity: 1`, pinch/click zoom `scale(1.8)` | Tap expand for fullscreen viewer | Instant open, no zoom animation |
| 17 | Accordion Expansion | Click accordion header | `240ms ease` | `max-height: 0; opacity: 0` (`grid-template-rows: 0fr`) | `grid-template-rows: 1fr; opacity: 1`; `+` rotates to `−` | Full-width tap row | Instant expand/collapse |
| 18 | Newsletter Feedback | Submit email form | `250ms ease` | Form visible | Success banner fade-in (`#428445`) | Same | Instant message |
| 19 | Sticky PDP ATC Bar | Scroll past main PDP `Add To Cart` button | `250ms ease` | `transform: translateY(100%)` | `transform: translateY(0)` fixed bottom | Positioned above bottom toolbar | Instant show/hide |
| 20 | Scroll Reveals | Section enters viewport (`IntersectionObserver`) | `450ms cubic-bezier(.215,.61,.355,1)` | `opacity: 0; transform: translateY(14px)` | `opacity: 1; transform: translateY(0)` | Lighter `8px` offset | Visible immediately (`opacity: 1`) |
