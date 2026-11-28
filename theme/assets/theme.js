(() => {
  'use strict';

  const cfg = window.NeedleTouchConfig || {
    routes: {
      root: '/',
      cartUrl: '/cart',
      cartAddUrl: '/cart/add',
      cartChangeUrl: '/cart/change',
      cartUpdateUrl: '/cart/update',
      searchUrl: '/search'
    },
    enableTerms: true,
    showNewsletterModal: true
  };

  const $ = (sel, ctx = document) => ctx.querySelector(sel);
  const $$ = (sel, ctx = document) => Array.from(ctx.querySelectorAll(sel));

  function escHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatPKR(cents) {
    const val = Math.round((Number(cents) || 0) / 100);
    return 'Rs. ' + val.toLocaleString('en-PK');
  }

  function showToast(msg) {
    const el = $('#z-toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('is-active');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.remove('is-active'), 2600);
  }

  /* ------------------------------------------------------------
     1. Sticky Header & Scroll Direction
     ------------------------------------------------------------ */
  function initHeader() {
    const header = $('#z-site-header');
    if (!header) return;
    const stickyEnabled = header.dataset.sticky !== 'false';
    let lastY = window.scrollY;

    const syncScrollState = () => {
      const y = window.scrollY;
      header.classList.toggle('is-scrolled', y > 40);
      if (stickyEnabled) {
        if (y <= 40) {
          header.classList.remove('is-stuck', 'is-hidden');
        } else if (y > 140 && y > lastY) {
          header.classList.add('is-hidden');
          header.classList.remove('is-stuck');
        } else {
          header.classList.remove('is-hidden');
          header.classList.add('is-stuck');
        }
      }
      lastY = y;
    };

    window.addEventListener('scroll', syncScrollState, { passive: true });
    syncScrollState();

    $$('.z-nav__item', header).forEach((item) => {
      if (item.querySelector('.z-mega')) {
        item.addEventListener('mouseenter', () => header.classList.add('is-mega-open'));
        item.addEventListener('mouseleave', () => header.classList.remove('is-mega-open'));
      }
    });

    $$('[data-mnav-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const row = btn.closest('[data-mnav-accordion]');
        if (!row) return;
        const open = row.classList.toggle('is-open');
        btn.textContent = open ? '−' : '+';
      });
    });
  }

  /* ------------------------------------------------------------
     2. Drawers & Modals
     ------------------------------------------------------------ */
  const backdrop = $('#z-backdrop');

  function closeAllOverlays() {
    $$('.z-drawer.is-open, .z-modal.is-open').forEach((el) => {
      el.classList.remove('is-open');
      el.setAttribute('aria-hidden', 'true');
    });
    if (backdrop) backdrop.classList.remove('is-open');
    document.body.classList.remove('z-lock-scroll');
  }

  function openDrawer(id) {
    closeAllOverlays();
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.add('is-open');
    el.setAttribute('aria-hidden', 'false');
    if (backdrop) backdrop.classList.add('is-open');
    document.body.classList.add('z-lock-scroll');
  }

  function openModal(id) {
    closeAllOverlays();
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.add('is-open');
    el.setAttribute('aria-hidden', 'false');
    document.body.classList.add('z-lock-scroll');
  }

  function initOverlays() {
    document.addEventListener('click', (e) => {
      const openD = e.target.closest('[data-open-drawer]');
      if (openD) {
        e.preventDefault();
        openDrawer(openD.dataset.openDrawer);
        if (openD.dataset.openDrawer === 'z-search-drawer') {
          setTimeout(() => $('#z-predictive-search-input')?.focus(), 180);
        }
        return;
      }
      const openM = e.target.closest('[data-open-modal]');
      if (openM) {
        e.preventDefault();
        openModal(openM.dataset.openModal);
        return;
      }
      if (e.target.closest('[data-close-drawers]')) {
        closeAllOverlays();
        return;
      }
      const closeM = e.target.closest('[data-close-modal]');
      if (closeM) {
        closeAllOverlays();
        return;
      }
      if (e.target.classList.contains('z-modal') && !e.target.closest('.z-modal__dialog')) {
        closeAllOverlays();
      }
    });

    if (backdrop) backdrop.addEventListener('click', closeAllOverlays);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeAllOverlays();
    });
  }

  /* ------------------------------------------------------------
     3. Hero Slideshow & Carousels
     ------------------------------------------------------------ */
  function initHero() {
    $$('[data-hero-slider]').forEach((slider) => {
      const slides = $$('.z-hero__slide', slider);
      const dots = $$('[data-hero-dot]', slider);
      if (slides.length <= 1) return;
      let idx = 0;
      let timer;

      const show = (next) => {
        idx = (next + slides.length) % slides.length;
        slides.forEach((s, i) => s.classList.toggle('is-active', i === idx));
        dots.forEach((d, i) => d.classList.toggle('is-active', i === idx));
      };

      const resetAuto = () => {
        clearInterval(timer);
        timer = setInterval(() => show(idx + 1), 6000);
      };

      $('[data-hero-prev]', slider)?.addEventListener('click', () => { show(idx - 1); resetAuto(); });
      $('[data-hero-next]', slider)?.addEventListener('click', () => { show(idx + 1); resetAuto(); });
      dots.forEach((dot) => dot.addEventListener('click', () => { show(Number(dot.dataset.heroDot)); resetAuto(); }));

      let touchX = 0;
      slider.addEventListener('touchstart', (e) => { touchX = e.touches[0].clientX; }, { passive: true });
      slider.addEventListener('touchend', (e) => {
        const dx = e.changedTouches[0].clientX - touchX;
        if (Math.abs(dx) > 45) {
          show(dx < 0 ? idx + 1 : idx - 1);
          resetAuto();
        }
      });

      resetAuto();
    });
  }

  function initCarousels() {
    $$('[data-carousel]').forEach((carousel) => {
      const track = $('[data-carousel-track]', carousel);
      if (!track) return;
      $('[data-carousel-prev]', carousel)?.addEventListener('click', () => {
        track.scrollBy({ left: -track.clientWidth * 0.75, behavior: 'smooth' });
      });
      $('[data-carousel-next]', carousel)?.addEventListener('click', () => {
        track.scrollBy({ left: track.clientWidth * 0.75, behavior: 'smooth' });
      });
    });
  }

  /* ------------------------------------------------------------
     4. Wishlist (localStorage)
     ------------------------------------------------------------ */
  const WL_KEY = 'nt_wishlist_handles';

  function getWishlist() {
    try { return JSON.parse(localStorage.getItem(WL_KEY) || '[]'); }
    catch { return []; }
  }

  function setWishlist(arr) {
    localStorage.setItem(WL_KEY, JSON.stringify(arr));
    syncWishlistUI();
  }

  function syncWishlistUI() {
    const list = getWishlist();
    $$('[data-wishlist-count]').forEach((el) => { el.textContent = list.length; });
    $$('[data-wishlist-toggle]').forEach((btn) => {
      const active = list.includes(btn.dataset.wishlistToggle);
      btn.classList.toggle('is-wishlisted', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function initWishlist() {
    syncWishlistUI();
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-wishlist-toggle]');
      if (!btn) return;
      e.preventDefault();
      const handle = btn.dataset.wishlistToggle;
      if (!handle) return;
      const list = getWishlist();
      const idx = list.indexOf(handle);
      if (idx >= 0) {
        list.splice(idx, 1);
        showToast('Removed from Wishlist');
      } else {
        list.push(handle);
        showToast('Saved to Wishlist');
      }
      setWishlist(list);
      if ($('#z-wishlist-grid')) renderWishlistPage();
    });

    if ($('#z-wishlist-grid')) renderWishlistPage();
  }

  async function renderWishlistPage() {
    const grid = $('#z-wishlist-grid');
    const empty = $('#z-wishlist-empty');
    if (!grid) return;
    const handles = getWishlist();
    if (!handles.length) {
      grid.innerHTML = '';
      if (empty) empty.hidden = false;
      return;
    }
    if (empty) empty.hidden = true;
    const cards = await Promise.all(handles.map(async (h) => {
      try {
        const res = await fetch(`/products/${h}.js`);
        if (!res.ok) return '';
        const p = await res.json();
        const img = p.featured_image || (p.images && p.images[0]) || '';
        const firstAvail = (p.variants || []).find((v) => v.available) || (p.variants && p.variants[0]);
        return `
          <article class="z-card">
            <div class="z-card__media">
              <a href="${p.url || '/products/' + p.handle}">
                <img class="z-card__img z-card__img--primary" src="${img}" alt="${p.title}" loading="lazy">
              </a>
              <div class="z-card__tools" style="opacity:1;transform:none;">
                <button type="button" class="z-card__tool-btn is-wishlisted" data-wishlist-toggle="${p.handle}" title="Remove from Wishlist" aria-label="Remove from Wishlist">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>
                </button>
              </div>
              ${firstAvail ? `<div class="z-card__quickbar"><button type="button" class="z-card__add-pill" data-quick-add-variant="${firstAvail.id}">ADD TO BAG</button></div>` : ''}
            </div>
            <div class="z-card__info">
              <a class="z-card__title" href="${p.url || '/products/' + p.handle}">${p.title}</a>
              <div class="z-card__price"><span>${formatPKR(p.price)}</span></div>
            </div>
          </article>`;
      } catch {
        return '';
      }
    }));
    grid.innerHTML = cards.join('');
  }

  /* ------------------------------------------------------------
     5. Cart AJAX API (/cart.js, /cart/add.js, /cart/change.js, /cart/update.js)
     ------------------------------------------------------------ */
  async function fetchCart() {
    const res = await fetch('/cart.js', { headers: { Accept: 'application/json' } });
    return res.json();
  }

  async function refreshCartDrawer(openAfter = false) {
    try {
      const cart = await fetchCart();
      $$('[data-cart-count]').forEach((el) => { el.textContent = cart.item_count || 0; });
      $$('[data-cart-subtotal]').forEach((el) => { el.textContent = formatPKR(cart.total_price); });

      const container = $('[data-cart-items]');
      const inCartHandles = new Set((cart.items || []).map((it) => String(it.url || '').split('/').pop().split('?')[0]).filter(Boolean));
      $$('#z-cart-upsell-list [data-upsell-handle]').forEach((card) => {
        card.style.display = inCartHandles.has(card.dataset.upsellHandle) ? 'none' : '';
      });
      if (container) {
        if (!cart.items || cart.items.length === 0) {
          container.innerHTML = `
            <div style="text-align: center; padding: 48px 16px;">
              <p style="margin-bottom: 18px; color: var(--z-ink-body);">Your shopping bag is currently empty.</p>
              <a href="/collections/all" class="z-btn z-btn--primary">CONTINUE SHOPPING</a>
            </div>`;
        } else {
          container.innerHTML = cart.items.map((item, idx) => `
            <div class="z-cart-item" data-cart-line="${idx + 1}">
              ${item.image ? `<img class="z-cart-item__img" src="${escHtml(item.image)}" alt="${escHtml(item.product_title)}" width="82" height="123">` : `<div class="z-cart-item__img" style="background:var(--z-surface-soft);"></div>`}
              <div>
                <a class="z-cart-item__title" href="${escHtml(item.url || '#')}">${escHtml(item.product_title)}</a>
                ${item.variant_title && item.variant_title !== 'Default Title' ? `<div class="z-cart-item__variant">${escHtml(item.variant_title)}</div>` : ''}
                <div class="z-cart-item__price">${formatPKR(item.final_line_price)}</div>
                <div class="z-cart-item__controls">
                  <div class="z-qty-mini">
                    <button type="button" data-cart-qty="${idx + 1}" data-qty-val="${item.quantity - 1}" aria-label="Decrease">&minus;</button>
                    <span>${item.quantity}</span>
                    <button type="button" data-cart-qty="${idx + 1}" data-qty-val="${item.quantity + 1}" aria-label="Increase">+</button>
                  </div>
                  <button type="button" data-cart-remove="${idx + 1}" aria-label="Remove item" title="Remove">Remove</button>
                </div>
              </div>
            </div>`).join('');
        }
      }
      if (openAfter) openDrawer('z-cart-drawer');
    } catch (err) {
      console.error('Cart refresh error:', err);
    }
  }

  async function addToCart(variantId, quantity = 1, properties = {}) {
    const res = await fetch('/cart/add.js', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ id: Number(variantId), quantity: Number(quantity), properties })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast(err.description || 'Could not add item to bag.');
      return false;
    }
    await refreshCartDrawer(true);
    return true;
  }

  async function changeCartLine(line, quantity) {
    await fetch('/cart/change.js', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ line: Number(line), quantity: Number(quantity) })
    });
    if ($('[data-cart-page]')) {
      window.location.reload();
    } else {
      await refreshCartDrawer(false);
    }
  }

  function initCartActions() {
    refreshCartDrawer(false);

    document.addEventListener('click', async (e) => {
      const quickBtn = e.target.closest('[data-quick-add-variant]');
      if (quickBtn) {
        e.preventDefault();
        quickBtn.disabled = true;
        await addToCart(quickBtn.dataset.quickAddVariant, 1);
        quickBtn.disabled = false;
        return;
      }

      const qtyBtn = e.target.closest('[data-cart-qty]');
      if (qtyBtn) {
        e.preventDefault();
        const line = qtyBtn.dataset.cartQty;
        let nextQty = Number(qtyBtn.dataset.qtyVal);
        if (Number.isNaN(nextQty)) {
          const span = qtyBtn.parentElement.querySelector('span');
          const cur = Number(span?.textContent || 1);
          nextQty = cur + Number(qtyBtn.dataset.delta || 0);
        }
        await changeCartLine(line, Math.max(0, nextQty));
        return;
      }

      const remBtn = e.target.closest('[data-cart-remove]');
      if (remBtn) {
        e.preventDefault();
        await changeCartLine(remBtn.dataset.cartRemove, 0);
        return;
      }

      if (e.target.closest('[data-cart-note-toggle]')) {
        const panel = $('#z-cart-note-panel');
        if (panel) panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
        return;
      }

      if (e.target.closest('[data-save-cart-note]')) {
        const note = $('#z-cart-note-input')?.value || '';
        await fetch('/cart/update.js', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ note })
        });
        showToast('Order note saved');
        $('#z-cart-note-panel').style.display = 'none';
        return;
      }

      const chkBtn = e.target.closest('[data-checkout-btn]');
      if (chkBtn && cfg.enableTerms) {
        const terms = chkBtn.closest('.z-drawer__foot, [data-cart-page]')?.querySelector('input[type="checkbox"]');
        if (terms && !terms.checked) {
          e.preventDefault();
          showToast('Please agree to the terms and conditions before checkout.');
        }
      }
    });

    $('#z-estimate-shipping-btn')?.addEventListener('click', () => {
      const country = $('#EstCountry')?.value || 'Pakistan';
      const out = $('#z-estimate-shipping-result');
      if (!out) return;
      const localRate = cfg.shippingNoticeLocal || 'Rs. 150 delivery (free if paid online)';
      const localWin = cfg.localDeliveryWindow || '2–5 working days';
      const intlRate = cfg.shippingNoticeIntl || 'International DHL Express: Rs. 3,500 (5–7 working days)';
      out.textContent = country === 'Pakistan'
        ? `${localRate} (${localWin})`
        : intlRate;
    });

    // Cart page variant / size switcher
    document.addEventListener('change', async (e) => {
      const sel = e.target.closest('[data-cart-variant-line]');
      if (!sel) return;
      const line = Number(sel.dataset.cartVariantLine);
      const nextVariantId = Number(sel.value);
      if (!cfg.standaloneApi) {
        const row = sel.closest('tr');
        const qtySpan = row?.querySelector('.z-qty-mini span');
        const qty = Math.max(1, Number(qtySpan?.textContent || 1));
        await fetch('/cart/change.js', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ line, quantity: 0 })
        });
        await fetch('/cart/add.js', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ id: nextVariantId, quantity: qty })
        });
        window.location.reload();
        return;
      }
      const r = await fetch('/cart/replace-variant.js', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ line, id: nextVariantId })
      });
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        showToast(d.description || 'Selected option unavailable.');
        return;
      }
      window.location.reload();
    });

    // Cart page coupon preview & apply
    const refreshCartQuote = async (code) => {
      const msg = $('#z-cart-coupon-msg');
      if (!cfg.standaloneApi) {
        if (msg) {
          msg.style.color = 'var(--z-ink-body)';
          msg.textContent = code ? `Discount code ${code} saved for Shopify Checkout.` : '';
        }
        return;
      }
      const r = await fetch('/api/cart/quote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ discountCode: code, country: $('#EstCountry')?.value || 'Pakistan' })
      });
      if (!r.ok) return;
      const q = await r.json();
      const dRow = $('#z-cart-page-disc-row');
      if ($('#z-cart-page-sub')) $('#z-cart-page-sub').textContent = formatPKR(q.subtotalPkr * 100);
      if (q.discountAmount > 0) {
        if (dRow) dRow.style.display = 'flex';
        if ($('#z-cart-page-disc')) $('#z-cart-page-disc').textContent = '-' + formatPKR(q.discountAmount * 100);
        if ($('#z-cart-page-tot')) $('#z-cart-page-tot').textContent = formatPKR(Math.max(0, q.subtotalPkr - q.discountAmount) * 100);
        if (msg) { msg.style.color = '#2f7a41'; msg.textContent = `${q.discountLabel} applied (-${formatPKR(q.discountAmount * 100)})`; }
      } else {
        if (dRow) dRow.style.display = 'none';
        if ($('#z-cart-page-tot')) $('#z-cart-page-tot').textContent = formatPKR(q.subtotalPkr * 100);
        if (msg) { msg.style.color = q.discountError ? '#b42318' : 'var(--z-ink-body)'; msg.textContent = q.discountError || ''; }
      }
    };
    $('#z-cart-apply-coupon')?.addEventListener('click', async () => {
      const code = ($('#CartCoupon')?.value || '').trim().toUpperCase();
      await fetch('/cart/update.js', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ discount_code: code })
      });
      await refreshCartQuote(code);
    });
    if ($('[data-cart-page]') && $('#CartCoupon')?.value) {
      refreshCartQuote($('#CartCoupon').value.trim());
    }
  }

  /* ------------------------------------------------------------
     6. Quick View Modal & Card Image Arrows
     ------------------------------------------------------------ */
  function initQuickViewAndCardArrows() {
    const cycleCardImage = (media, delta) => {
      if (!media) return;
      let imgs = [];
      try { imgs = JSON.parse(media.dataset.cardImages || '[]').filter(Boolean); } catch {}
      if (imgs.length <= 1) return;
      const cur = Number(media.dataset.cardIdx || 0);
      const next = (cur + delta + imgs.length) % imgs.length;
      media.dataset.cardIdx = String(next);
      media.classList.add('is-arrow-active');
      const primary = $('.z-card__img--primary', media);
      const secondary = $('.z-card__img--secondary', media);
      const targetUrl = imgs[next];
      const nextHoverUrl = imgs[(next + 1) % imgs.length] || targetUrl;
      if (primary && targetUrl) {
        const pre = new Image();
        pre.onload = () => { primary.src = targetUrl; };
        pre.onerror = () => { /* keep current primary image rather than blank */ };
        pre.src = targetUrl;
        if (pre.complete) primary.src = targetUrl;
      }
      if (secondary && nextHoverUrl) secondary.src = nextHoverUrl;
    };

    document.addEventListener('mouseleave', (e) => {
      if (e.target && e.target.classList && e.target.classList.contains('z-card__media')) {
        e.target.classList.remove('is-arrow-active');
      }
    }, true);

    document.addEventListener('click', (e) => {
      const arrow = e.target.closest('[data-card-slide]');
      if (arrow) {
        e.preventDefault();
        e.stopPropagation();
        cycleCardImage(arrow.closest('.z-card__media'), Number(arrow.dataset.cardSlide || 1));
      }
    });

    // Touch swipe on product cards for mobile secondary/gallery image access
    let cardTouchX = 0;
    document.addEventListener('touchstart', (e) => {
      if (e.target.closest('.z-card__media')) cardTouchX = e.touches[0].clientX;
    }, { passive: true });
    document.addEventListener('touchend', (e) => {
      const media = e.target.closest('.z-card__media');
      if (!media || !cardTouchX) return;
      const dx = e.changedTouches[0].clientX - cardTouchX;
      cardTouchX = 0;
      if (Math.abs(dx) > 40) cycleCardImage(media, dx < 0 ? 1 : -1);
    });

    let qvVariantId = null;
    let qvImages = [];
    let qvImgIdx = 0;

    const setQvImage = (idx) => {
      if (!qvImages.length) return;
      qvImgIdx = (idx + qvImages.length) % qvImages.length;
      const imgEl = $('#z-qv-img');
      if (imgEl && qvImages[qvImgIdx]) imgEl.src = qvImages[qvImgIdx];
      $$('.z-qv-thumb', $('#z-qv-thumbs')).forEach((t, i) => t.classList.toggle('is-active', i === qvImgIdx));
    };

    $$('[data-qv-slide]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        setQvImage(qvImgIdx + Number(btn.dataset.qvSlide || 1));
      });
    });

    $('#z-qv-thumbs')?.addEventListener('click', (ev) => {
      const tb = ev.target.closest('[data-qv-thumb-idx]');
      if (!tb) return;
      ev.preventDefault();
      ev.stopPropagation();
      setQvImage(Number(tb.dataset.qvThumbIdx));
    });

    document.addEventListener('click', async (e) => {
      const trigger = e.target.closest('[data-quick-view]');
      if (!trigger) return;
      e.preventDefault();
      const handle = trigger.dataset.quickView;

      try {
        const res = await fetch(`/products/${handle}.js`);
        if (!res.ok) return;
        const prod = await res.json();
        qvImages = (prod.images || [prod.featured_image]).filter(Boolean);
        qvImgIdx = 0;
        $$('[data-qv-slide]').forEach((b) => { b.style.display = qvImages.length > 1 ? 'inline-flex' : 'none'; });

        const thumbsWrap = $('#z-qv-thumbs');
        if (thumbsWrap) {
          thumbsWrap.innerHTML = qvImages.length > 1
            ? qvImages.map((src, i) => `<button type="button" class="z-qv-thumb${i === 0 ? ' is-active' : ''}" data-qv-thumb-idx="${i}" aria-label="View photo ${i + 1}"><img src="${escHtml(src)}" alt=""></button>`).join('')
            : '';
        }

        $('#z-qv-img').src = qvImages[0] || prod.featured_image || '';
        $('#z-qv-title').textContent = prod.title;
        $('#z-qv-desc').textContent = (prod.description || '').replace(/<[^>]+>/g, '').slice(0, 180) + '...';
        $('#z-qv-full-link').href = prod.url || `/products/${prod.handle}`;
        $('#z-qv-qty').value = 1;
        const wlBtn = $('#z-qv-wishlist-btn');
        if (wlBtn) wlBtn.dataset.wishlistToggle = prod.handle;
        syncWishlistUI();

        const pillsWrap = $('#z-qv-sizes');
        const variants = prod.variants || [];
        const firstAvail = variants.find((v) => v.available) || variants[0];
        qvVariantId = firstAvail?.id || null;

        const updateQvVariant = (v) => {
          qvVariantId = v.id;
          $('#z-qv-sku').textContent = v.sku ? `SKU: ${v.sku}` : '';
          $('#z-qv-selected-size').textContent = v.option1 || v.title;
          const vImg = v.image_url || v.featured_image?.src || (typeof v.featured_image === 'string' ? v.featured_image : '');
          if (vImg) {
            const matchIdx = qvImages.indexOf(vImg);
            if (matchIdx >= 0) setQvImage(matchIdx);
            else $('#z-qv-img').src = vImg;
          }
          if (v.compare_at_price && v.compare_at_price > v.price) {
            const pct = Math.round(((v.compare_at_price - v.price) / v.compare_at_price) * 100);
            $('#z-qv-price').innerHTML = `<span class="z-price--compare">${formatPKR(v.compare_at_price)}</span> <span class="z-price--sale">${formatPKR(v.price)}</span> <span class="z-badge z-badge--sale">${pct}% Off</span>`;
          } else {
            $('#z-qv-price').innerHTML = `<span>${formatPKR(v.price)}</span>`;
          }
          const addBtn = $('#z-qv-add-btn');
          addBtn.disabled = !v.available;
          addBtn.textContent = v.available ? 'Add To Cart' : 'Sold Out';
        };

        pillsWrap.innerHTML = '';
        variants.forEach((v) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'z-size-pill' + (v.id === firstAvail?.id ? ' is-selected' : '');
          b.textContent = v.option1 || v.title;
          b.disabled = !v.available;
          b.addEventListener('click', () => {
            $$('.z-size-pill', pillsWrap).forEach((x) => x.classList.remove('is-selected'));
            b.classList.add('is-selected');
            updateQvVariant(v);
          });
          pillsWrap.appendChild(b);
        });

        if (firstAvail) updateQvVariant(firstAvail);
        openModal('z-quick-view-modal');
      } catch (err) {
        console.error('Quick View error:', err);
      }
    });

    $$('[data-qv-qty]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = $('#z-qv-qty');
        if (input) input.value = Math.max(1, Number(input.value || 1) + Number(btn.dataset.qvQty));
      });
    });

    $('#z-qv-add-btn')?.addEventListener('click', async () => {
      if (!qvVariantId) return;
      const qty = Number($('#z-qv-qty')?.value || 1);
      await addToCart(qvVariantId, qty);
    });
  }

  /* ------------------------------------------------------------
     7. Product Detail Page (PDP)
     ------------------------------------------------------------ */
  function initPDP() {
    const root = $('[data-pdp-root]');
    if (!root) return;

    let images = [];
    try { images = JSON.parse($('#z-pdp-images-json')?.textContent || '[]'); } catch {}
    let imgIdx = 0;

    const mainImg = $('#z-pdp-main-img');
    const lbImg = $('#z-lightbox-img');
    const thumbs = $$('[data-pdp-thumb]');

    const setImage = (i) => {
      if (!images.length) return;
      imgIdx = (i + images.length) % images.length;
      if (mainImg) mainImg.src = images[imgIdx];
      if (lbImg) lbImg.src = images[imgIdx];
      thumbs.forEach((t, idx) => t.classList.toggle('is-active', idx === imgIdx));
    };

    thumbs.forEach((t) => t.addEventListener('click', () => setImage(Number(t.dataset.pdpThumb))));
    $$('[data-pdp-slide]').forEach((btn) => btn.addEventListener('click', () => setImage(imgIdx + Number(btn.dataset.pdpSlide))));

    $('#z-pdp-lightbox-trigger')?.addEventListener('click', () => openModal('z-lightbox-modal'));
    if (mainImg) {
      mainImg.style.cursor = 'zoom-in';
      mainImg.addEventListener('click', () => openModal('z-lightbox-modal'));
    }
    lbImg?.addEventListener('click', () => lbImg.classList.toggle('is-zoomed'));

    // Touch swipe on PDP main stage
    const stage = $('.z-pdp-stage', root);
    let pdpTouchX = 0;
    stage?.addEventListener('touchstart', (e) => { pdpTouchX = e.touches[0].clientX; }, { passive: true });
    stage?.addEventListener('touchend', (e) => {
      const dx = e.changedTouches[0].clientX - pdpTouchX;
      if (Math.abs(dx) > 40) setImage(imgIdx + (dx < 0 ? 1 : -1));
    });

    // Variant Pills (supports uniform Model A and per-variant pricing/image Model B)
    const hiddenId = $('#z-pdp-variant-id');
    const atcBtn = $('#z-pdp-atc-btn');
    const stickyAtcBtn = $('#z-sticky-atc-btn');
    $$('#z-pdp-size-pills .z-size-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        if (pill.disabled) return;
        $$('#z-pdp-size-pills .z-size-pill').forEach((p) => p.classList.remove('is-selected'));
        pill.classList.add('is-selected');
        if (hiddenId) hiddenId.value = pill.dataset.variantId;
        if ($('#z-pdp-sku') && pill.dataset.variantSku) $('#z-pdp-sku').textContent = pill.dataset.variantSku;
        if ($('#z-pdp-selected-size')) $('#z-pdp-selected-size').textContent = pill.dataset.optionLabel;
        if ($('#z-sticky-price') && pill.dataset.variantPrice) $('#z-sticky-price').textContent = pill.dataset.variantPrice;

        const priceRaw = Number(pill.dataset.variantPriceRaw || 0);
        const compRaw = Number(pill.dataset.variantCompareRaw || 0);
        if ($('#z-pdp-price') && pill.dataset.variantPrice) {
          if (compRaw > priceRaw && compRaw > 0) {
            const pct = Math.round(((compRaw - priceRaw) / compRaw) * 100);
            $('#z-pdp-price').innerHTML = `<span class="z-price--compare">${pill.dataset.variantCompare}</span> <span class="z-price--sale">${pill.dataset.variantPrice}</span> <span class="z-badge z-badge--sale">${pct}% Off</span>`;
          } else {
            $('#z-pdp-price').innerHTML = `<span>${pill.dataset.variantPrice}</span>`;
          }
        }
        const varImg = pill.dataset.variantImage;
        if (varImg && mainImg) {
          const idxMatch = images.indexOf(varImg);
          if (idxMatch >= 0) setImage(idxMatch);
          else { mainImg.src = varImg; if (lbImg) lbImg.src = varImg; }
        }
      });
    });

    // Qty
    $$('[data-pdp-qty]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = $('#z-pdp-qty');
        if (input) input.value = Math.max(1, Number(input.value || 1) + Number(btn.dataset.pdpQty));
      });
    });

    // Submit PDP form via Cart AJAX
    const pdpForm = $('#z-pdp-form');
    pdpForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const vid = hiddenId?.value;
      const qty = Number($('#z-pdp-qty')?.value || 1);
      if (!vid) {
        showToast('Please select an available option.');
        return;
      }
      const props = {};
      $$('[name^="properties["]', pdpForm).forEach((inp) => {
        const key = inp.name.slice(11, -1);
        if (inp.value.trim()) props[key] = inp.value.trim();
      });
      await addToCart(vid, qty, props);
    });

    stickyAtcBtn?.addEventListener('click', () => pdpForm?.dispatchEvent(new Event('submit', { cancelable: true })));

    // Sticky ATC bar observer (only visible after scrolling past main ATC button)
    const stickyBar = $('#z-sticky-atc');
    if (stickyBar && atcBtn && 'IntersectionObserver' in window) {
      const obs = new IntersectionObserver((entries) => {
        const rect = entries[0].boundingClientRect;
        const vis = !entries[0].isIntersecting && rect.bottom < 0;
        stickyBar.classList.toggle('is-visible', vis);
        document.body.classList.toggle('z-sticky-atc-active', vis);
      }, { threshold: 0 });
      obs.observe(atcBtn);
    }
  }

  /* ------------------------------------------------------------
     8. Accordions (single-open behavior)
     ------------------------------------------------------------ */
  function initAccordions() {
    $$('[data-accordion-group]').forEach((group) => {
      const items = $$('.z-accordion__item', group);
      items.forEach((item) => {
        const btn = $('[data-accordion-btn]', item);
        btn?.addEventListener('click', () => {
          const wasOpen = item.classList.contains('is-open');
          items.forEach((it) => {
            it.classList.remove('is-open');
            const sym = $('[data-accordion-btn] span:last-child', it);
            if (sym) sym.textContent = '+';
          });
          if (!wasOpen) {
            item.classList.add('is-open');
            const sym = $('[data-accordion-btn] span:last-child', item);
            if (sym) sym.textContent = '−';
          }
        });
      });
    });
  }

  /* ------------------------------------------------------------
     9. Collection Filters, Sorting & Pagination
     ------------------------------------------------------------ */
  function initCollection() {
    const page = $('[data-collection-page]');
    if (!page) return;
    const grid = $('#z-collection-grid');
    const items = $$('.z-collection-item', grid);
    const sortSel = $('[data-collection-sort]');
    const shownEl = $('#z-shown-count');
    const totalEl = $('#z-total-count');
    const loadBtn = $('#z-load-more-btn');
    const activeWrap = $('#z-active-filters');

    const PAGE_SIZE = 12;
    let visibleLimit = PAGE_SIZE;

    // Pre-apply query params (?pieces=... & ?type=...)
    const params = new URLSearchParams(window.location.search);
    if (params.get('pieces')) {
      const cb = $(`#z-filter-drawer input[name="pieces"][value="${params.get('pieces')}"]`);
      if (cb) cb.checked = true;
    }

    const getChecked = (name) => $$('#z-filter-drawer input[name="' + name + '"]:checked').map((i) => i.value);

    const applyFiltersAndSort = () => {
      const minP = Number($('#z-filter-min-price')?.value || 0);
      const maxP = Number($('#z-filter-max-price')?.value || 999999);
      const pieces = getChecked('pieces');
      const sizes = getChecked('size');
      const fabrics = getChecked('fabric');
      const availOnly = getChecked('availability').includes('in-stock');
      const workTypeParam = params.get('type');

      const matched = items.filter((item) => {
        const p = Number(item.dataset.price || 0);
        if (p < minP || p > maxP) return false;
        if (pieces.length && !pieces.includes(item.dataset.pieces)) return false;
        if (fabrics.length && !fabrics.includes(item.dataset.fabric)) return false;
        if (availOnly && item.dataset.available !== 'true') return false;
        if (workTypeParam && item.dataset.work !== workTypeParam) return false;
        if (sizes.length) {
          const itemSizes = (item.dataset.sizes || '').split(',').filter(Boolean);
          if (!sizes.some((s) => itemSizes.includes(s))) return false;
        }
        return true;
      });

      const sortVal = sortSel?.value || 'featured';
      matched.sort((a, b) => {
        if (sortVal === 'price-ascending') return Number(a.dataset.price) - Number(b.dataset.price);
        if (sortVal === 'price-descending') return Number(b.dataset.price) - Number(a.dataset.price);
        if (sortVal === 'title-ascending') return (a.dataset.title || '').localeCompare(b.dataset.title || '');
        if (sortVal === 'title-descending') return (b.dataset.title || '').localeCompare(a.dataset.title || '');
        return Number(a.dataset.index) - Number(b.dataset.index);
      });

      items.forEach((it) => { it.style.display = 'none'; });
      matched.forEach((it, idx) => {
        grid.appendChild(it);
        it.style.display = idx < visibleLimit ? '' : 'none';
      });

      const shown = Math.min(visibleLimit, matched.length);
      if (shownEl) shownEl.textContent = shown;
      if (totalEl) totalEl.textContent = matched.length;
      if (loadBtn) loadBtn.hidden = shown >= matched.length;

      // Active chips
      if (activeWrap) {
        const chips = [...pieces, ...sizes, ...fabrics, ...(availOnly ? ['In Stock'] : []), ...(workTypeParam ? [workTypeParam] : [])];
        if (chips.length) {
          activeWrap.hidden = false;
          activeWrap.innerHTML = chips.map((c) => `<span class="z-active-chip">${c}</span>`).join('') +
            `<button type="button" class="z-active-chip" data-clear-filters style="border-color:#000;font-weight:600;">Clear All &times;</button>`;
        } else {
          activeWrap.hidden = true;
          activeWrap.innerHTML = '';
        }
      }
    };

    sortSel?.addEventListener('change', applyFiltersAndSort);
    loadBtn?.addEventListener('click', () => {
      visibleLimit += PAGE_SIZE;
      applyFiltersAndSort();
    });

    document.addEventListener('click', (e) => {
      if (e.target.closest('[data-apply-filters]')) {
        visibleLimit = PAGE_SIZE;
        applyFiltersAndSort();
      }
      if (e.target.closest('[data-clear-filters]')) {
        $$('#z-filter-drawer input[type="checkbox"]').forEach((c) => { c.checked = false; });
        if ($('#z-filter-min-price')) $('#z-filter-min-price').value = 0;
        if ($('#z-filter-max-price')) $('#z-filter-max-price').value = 35000;
        params.delete('pieces');
        params.delete('type');
        visibleLimit = PAGE_SIZE;
        applyFiltersAndSort();
      }
    });

    applyFiltersAndSort();
  }

  /* ------------------------------------------------------------
     10. Predictive Search Drawer
     ------------------------------------------------------------ */
  function initPredictiveSearch() {
    const input = $('#z-predictive-search-input');
    const results = $('#z-predictive-results');
    if (!input || !results) return;
    let t;
    input.addEventListener('input', () => {
      clearTimeout(t);
      const q = input.value.trim();
      if (q.length < 2) return;
      t = setTimeout(async () => {
        try {
          const res = await fetch(`/search/suggest.json?q=${encodeURIComponent(q)}&resources[type]=product&resources[limit]=5`);
          if (!res.ok) return;
          const data = await res.json();
          const products = data?.resources?.results?.products || [];
          if (!products.length) {
            results.innerHTML = `<p style="grid-column:1/-1;text-align:center;padding:24px;">No products matching "${escHtml(q)}"</p>`;
            return;
          }
          results.innerHTML = products.map((p) => `
            <article class="z-card">
              <div class="z-card__media">
                <a href="${escHtml(p.url)}">
                  <img class="z-card__img z-card__img--primary" src="${escHtml(p.image || p.featured_image?.url || '')}" alt="${escHtml(p.title)}" loading="lazy">
                </a>
              </div>
              <div class="z-card__info">
                <a class="z-card__title" href="${escHtml(p.url)}">${escHtml(p.title)}</a>
                <div class="z-card__price"><span>${formatPKR(Number(p.price) * 100)}</span></div>
              </div>
            </article>`).join('');
        } catch {}
      }, 220);
    });
  }

  /* ------------------------------------------------------------
     11. Scroll Reveals, Forms & Newsletter Modal
     ------------------------------------------------------------ */
  function initMisc() {
    const revealEls = $$('.z-reveal');
    const checkReveals = () => {
      const cutoff = window.innerHeight * 1.15;
      revealEls.forEach((el) => {
        if (!el.classList.contains('is-visible') && el.getBoundingClientRect().top <= cutoff) {
          el.classList.add('is-visible');
        }
      });
    };
    if ('IntersectionObserver' in window) {
      const obs = new IntersectionObserver((entries) => {
        entries.forEach((en) => {
          if (en.isIntersecting) {
            en.target.classList.add('is-visible');
            obs.unobserve(en.target);
          }
        });
      }, { threshold: 0.02, rootMargin: '120px 0px' });
      revealEls.forEach((el) => obs.observe(el));
      window.addEventListener('scroll', checkReveals, { passive: true });
      checkReveals();
      setTimeout(() => revealEls.forEach((el) => el.classList.add('is-visible')), 900);
    } else {
      revealEls.forEach((el) => el.classList.add('is-visible'));
    }

    // Currency info pill trigger (synced from live store settings)
    $$('[data-currency-info]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cur = cfg.currency || 'PKR';
        const loc = cfg.shippingNoticeLocal || 'Rs. 150 delivery (free if paid online)';
        const intl = cfg.shippingNoticeIntl || 'International DHL Express: Rs. 3,500 (5–7 working days)';
        showToast(`Prices in ${cur} · ${loc} · ${intl}`);
      });
    });

    // Categorized FAQ Filter Tabs
    const faqCatBtns = $$('#z-faq-cats [data-faq-cat]');
    if (faqCatBtns.length) {
      faqCatBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
          const target = btn.dataset.faqCat || 'All';
          faqCatBtns.forEach((b) => {
            const active = b === btn;
            b.classList.toggle('is-active', active);
            b.style.background = active ? '#000' : '';
            b.style.color = active ? '#fff' : '';
            b.style.borderColor = active ? '#000' : '';
          });
          $$('#z-faq-accordion-list [data-faq-item-cat]').forEach((item) => {
            const match = target === 'All' || item.dataset.faqItemCat === target;
            item.style.display = match ? '' : 'none';
          });
        });
      });
    }

    // Storefront Review Toggles & Real Moderation Submission
    $('#z-toggle-store-review-btn')?.addEventListener('click', () => {
      const f = $('#z-store-review-form');
      if (f) f.style.display = f.style.display === 'none' ? 'block' : 'none';
    });
    $('#z-pdp-toggle-review-btn')?.addEventListener('click', () => {
      const f = $('#z-pdp-review-form');
      if (f) f.style.display = f.style.display === 'none' ? 'block' : 'none';
    });
    $$('[data-review-form]').forEach((form) => {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const st = form.querySelector('.z-review-status');
        if (!cfg.standaloneApi) {
          if (st) {
            st.style.display = 'block';
            st.style.color = 'var(--z-ink-body)';
            st.textContent = 'Connect your Shopify Product Reviews app block in Theme Editor to collect store reviews.';
          }
          return;
        }
        const fd = new FormData(form);
        const productHandle = form.getAttribute('data-review-form') || '';
        try {
          const res = await fetch('/api/reviews', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              productHandle,
              authorName: fd.get('authorName') || '',
              authorEmail: fd.get('authorEmail') || '',
              rating: Number(fd.get('rating') || 5),
              title: fd.get('title') || '',
              body: fd.get('body') || ''
            })
          });
          const data = await res.json().catch(() => ({}));
          if (st) {
            st.style.display = 'block';
            st.style.color = res.ok && data.ok ? 'var(--z-success)' : '#b42318';
            st.textContent = res.ok && data.ok
              ? (data.message || 'Thank you! Your review has been submitted for moderator approval.')
              : (data.error || 'Could not submit review.');
          }
          if (res.ok && data.ok) form.reset();
        } catch {
          if (st) {
            st.style.display = 'block';
            st.style.color = '#b42318';
            st.textContent = 'Network error submitting review.';
          }
        }
      });
    });

    // Newsletter forms
    $$('[data-newsletter-form]').forEach((form) => {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const msg = form.parentElement.querySelector('.z-newsletter-msg');
        if (msg) {
          msg.textContent = "Thank you for joining Needle Touch's private preview list.";
          msg.style.display = 'block';
        }
        form.reset();
        showToast('Subscribed to Needle Touch updates');
      });
    });

    // Contact form (persists inquiry to server on standalone runtime or native Shopify POST /contact)
    $$('[data-contact-form], form[action*="contact"]').forEach((form) => {
      if (form.hasAttribute('data-newsletter-form')) return;
      if (!cfg.standaloneApi) return;
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const st = form.querySelector('.z-contact-status');
        const fd = new FormData(form);
        try {
          const res = await fetch('/api/contact', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              name: fd.get('contact[name]') || '',
              email: fd.get('contact[email]') || '',
              body: fd.get('contact[body]') || ''
            })
          });
          const data = await res.json().catch(() => ({}));
          if (st) {
            st.style.display = 'block';
            st.style.color = res.ok && data.ok ? 'var(--z-success)' : '#b42318';
            st.textContent = res.ok && data.ok
              ? (data.message || 'Thank you. Our client concierge team has received your inquiry.')
              : (data.error || 'Could not submit inquiry right now. Please try again or email concierge@needletouch.pk.');
          }
          if (res.ok && data.ok) form.reset();
        } catch {
          if (st) {
            st.style.display = 'block';
            st.style.color = '#b42318';
            st.textContent = 'Network error submitting inquiry. Please try again.';
          }
        }
      });
    });

    // Order tracking lookup (real verified order state from server/Shopify — never fake statuses)
    $('#z-track-order-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = ($('#TrackOrderId')?.value || '').trim();
      const email = ($('#TrackEmail')?.value || '').trim();
      const box = $('#z-track-result');
      if (!box) return;
      box.style.display = 'block';
      if (!cfg.standaloneApi) {
        box.innerHTML = 'For Shopify store orders, please sign in to <a href="/account" style="text-decoration:underline;font-weight:600;">Customer Account</a> or open the courier tracking link in your Shopify order confirmation email.';
        return;
      }
      box.innerHTML = 'Checking verified order records...';
      try {
        const res = await fetch(`/api/orders/track?orderNumber=${encodeURIComponent(id)}&email=${encodeURIComponent(email)}`, {
          headers: { Accept: 'application/json' }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.found) {
          box.innerHTML = `<strong>No matching verified order found for ${escHtml(id)}.</strong><br><span>${escHtml(data.message || 'Please check the exact order number (e.g. #NT-1041) and email address used at checkout.')}</span>`;
          return;
        }
        const o = data.order;
        const trackHtml = o.trackingNumber
          ? `<br>Courier: <strong>${escHtml(o.courierName || 'Courier')}</strong> &bull; Tracking #: <code>${escHtml(o.trackingNumber)}</code>${o.trackingUrl ? ` &bull; <a href="${escHtml(o.trackingUrl)}" target="_blank" rel="noopener" style="text-decoration:underline;">Track Parcel &rarr;</a>` : ''}`
          : '';
        const codHtml = o.codPayablePkr > 0 && o.financialStatus !== 'paid'
          ? `<br>Amount Payable on Delivery (COD): <strong>PKR Rs. ${Number(o.codPayablePkr).toLocaleString('en-PK')}</strong>`
          : '';
        box.innerHTML = `<strong>Order ${escHtml(o.orderNumber)}</strong><br>Payment Status: <em>${escHtml(o.financialStatus)}</em> (${escHtml(o.paymentMethod)})<br>Fulfillment Status: <em>${escHtml(o.fulfillmentStatus)}</em>${trackHtml}${codHtml}<br>Total: <strong>PKR Rs. ${Number(o.totalAmount || 0).toLocaleString('en-PK')}</strong>`;
      } catch {
        box.innerHTML = 'Unable to verify order status right now. Please try again later.';
      }
    });

    // Scroll-triggered newsletter popup (once per session on homepage)
    if (cfg.showNewsletterModal && document.body.classList.contains('template-index') && !sessionStorage.getItem('nt_nl_seen')) {
      const onScroll = () => {
        if (window.scrollY > 900) {
          sessionStorage.setItem('nt_nl_seen', '1');
          window.removeEventListener('scroll', onScroll);
          if ($('#z-newsletter-modal')) openModal('z-newsletter-modal');
        }
      };
      window.addEventListener('scroll', onScroll, { passive: true });
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    initHeader();
    initOverlays();
    initHero();
    initCarousels();
    initWishlist();
    initCartActions();
    initQuickViewAndCardArrows();
    initPDP();
    initAccordions();
    initCollection();
    initPredictiveSearch();
    initMisc();
  });
})();
