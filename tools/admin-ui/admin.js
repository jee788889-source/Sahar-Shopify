(() => {
  'use strict';

  const state = {
    tab: 'overview',
    user: null,
    csrf: '',
    overview: null,
    products: [],
    collections: [],
    media: [],
    sizeCharts: [],
    faqs: [],
    pages: [],
    reviews: [],
    shopifyCustomers: null,
    orders: [],
    inquiries: [],
    brand: {},
    navigation: {},
    homepage: {},
    commerce: {},
    seo: {},
    shopify: {},
    users: [],
    sessions: [],
    alerts: [],
    logs: []
  };

  const $ = (s, ctx = document) => ctx.querySelector(s);
  const $$ = (s, ctx = document) => Array.from(ctx.querySelectorAll(s));

  function toast(msg) {
    const el = $('#ad-toast');
    el.textContent = msg;
    el.classList.add('is-open');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('is-open'), 2800);
  }

  function esc(str) {
    return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function openModal(html) {
    $('#ad-modal-body').innerHTML = html;
    $('#ad-modal-wrap').classList.add('is-open');
  }
  function closeModal() {
    $('#ad-modal-wrap').classList.remove('is-open');
  }

  function promptReauthModal() {
    return new Promise((resolve) => {
      openModal(`
        <h2 style="margin-top:0;">Security Re-Authentication Required</h2>
        <p style="font-size:13px;color:#555;">Enter your password${state.user?.two_factor_enabled ? ' and 6-digit MFA code' : ''} to authorize this sensitive operation.</p>
        <div class="ad-field"><label>Current Password</label><input type="password" id="ra-pw"></div>
        ${state.user?.two_factor_enabled ? '<div class="ad-field"><label>6-Digit Authenticator Code</label><input type="text" id="ra-code" maxlength="6"></div>' : ''}
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" class="ad-btn ad-btn--out" id="ra-cancel">Cancel</button>
          <button type="button" class="ad-btn" id="ra-confirm">Verify &amp; Continue</button>
        </div>
      `);
      $('#ra-cancel').onclick = () => { closeModal(); resolve(false); };
      $('#ra-confirm').onclick = async () => {
        try {
          await fetch('/api/admin/auth/reauth', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': state.csrf },
            body: JSON.stringify({ password: $('#ra-pw').value, code: $('#ra-code')?.value || '' })
          }).then(async (r) => {
            const d = await r.json();
            if (!r.ok || !d.ok) throw new Error(d.error || 'Re-authentication failed');
          });
          closeModal();
          resolve(true);
        } catch (err) {
          toast(err.message);
        }
      };
    });
  }

  async function api(url, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (opts.body && !(opts.body instanceof FormData) && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    if (opts.method && opts.method !== 'GET') {
      headers['X-CSRF-Token'] = state.csrf;
    }
    const res = await fetch(url, { ...opts, headers });
    if (res.status === 401) {
      window.location.href = '/admin/login';
      throw new Error('Session expired');
    }
    if (res.status === 428) {
      const ok = await promptReauthModal();
      if (!ok) throw new Error('Re-authentication cancelled.');
      return api(url, opts);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  async function boot() {
    try {
      const auth = await api('/api/admin/auth/status');
      if (!auth.authenticated || auth.mfaEnrollmentRequired) {
        window.location.href = '/admin/login';
        return;
      }
      state.user = auth.user;
      state.csrf = auth.csrfToken;
      $('#ad-user-badge').textContent = `${auth.user.name} (${auth.user.role}${auth.user.two_factor_enabled ? ' · MFA' : ''})`;
      await loadTab('overview');
    } catch (e) {
      $('#ad-content').innerHTML = `<div class="ad-card">Error loading dashboard: ${esc(e.message)}</div>`;
    }
  }

  async function loadTab(tab) {
    state.tab = tab;
    $$('.ad-nav-btn').forEach((b) => b.classList.toggle('is-active', b.dataset.tab === tab));
    $('#ad-sidebar')?.classList.remove('is-open');
    const titleMap = {
      overview: 'Overview & Security Posture',
      products: 'Products, Galleries & Server Pricing',
      collections: 'Collections & Fabric Management',
      orders: 'Orders & Customer Inquiries',
      reviews: 'Customer Reviews & Moderation',
      customers: 'Shopify Native Customers (CRM)',
      homepage: 'Visual Homepage Builder',
      'size-charts': 'Size Charts & Category Guides',
      faqs: 'Categorized FAQs Manager',
      pages: 'Pages & Legal Policy Approval',
      navigation: 'Navigation & Menu Builder',
      media: 'Central Media Library',
      brand: 'Brand Identity, Socials, WhatsApp & Attribution',
      'commerce-settings': 'Shipping, Payments & SEO',
      shopify: 'Shopify API & Webhook Integration',
      security: 'Security, 6-Role RBAC, MFA & Sessions',
      export: 'Shopify Theme Export & Verified Backups'
    };
    $('#ad-view-title').textContent = titleMap[tab] || tab;
    const content = $('#ad-content');
    content.innerHTML = '<div class="ad-card">Loading...</div>';

    try {
      if (tab === 'overview') {
        state.overview = await api('/api/admin/overview');
        renderOverview();
      } else if (tab === 'products') {
        const [pr, mr, cr, scr] = await Promise.all([
          api('/api/admin/products'),
          api('/api/admin/media'),
          api('/api/admin/collections'),
          api('/api/admin/size-charts').catch(() => ({ sizeCharts: [] }))
        ]);
        state.products = pr.products;
        state.media = mr.media;
        state.collections = cr.collections;
        state.sizeCharts = scr.sizeCharts || [];
        renderProducts();
      } else if (tab === 'size-charts') {
        const [scr, cr, mr] = await Promise.all([api('/api/admin/size-charts'), api('/api/admin/collections'), api('/api/admin/media')]);
        state.sizeCharts = scr.sizeCharts || [];
        state.collections = cr.collections || [];
        state.media = mr.media || [];
        renderSizeCharts();
      } else if (tab === 'faqs') {
        const fr = await api('/api/admin/faqs');
        state.faqs = fr.faqs || [];
        renderFaqs();
      } else if (tab === 'collections') {
        const [cr, mr] = await Promise.all([api('/api/admin/collections'), api('/api/admin/media')]);
        state.collections = cr.collections;
        state.media = mr.media;
        renderCollections();
      } else if (tab === 'orders') {
        const [or, ir] = await Promise.all([
          api('/api/admin/orders'),
          api('/api/admin/inquiries').catch(() => ({ inquiries: [] }))
        ]);
        state.orders = or.orders;
        state.notificationStatus = or.notificationStatus || {};
        state.inquiries = ir.inquiries || [];
        renderOrders();
      } else if (tab === 'reviews') {
        const rr = await api('/api/admin/reviews');
        state.reviews = rr.reviews || [];
        renderReviews();
      } else if (tab === 'customers') {
        state.shopifyCustomers = await api('/api/admin/shopify/customers');
        renderShopifyCustomers();
      } else if (tab === 'homepage') {
        const [hr, mr] = await Promise.all([api('/api/admin/config/homepage'), api('/api/admin/media')]);
        state.homepage = hr;
        state.media = mr.media;
        renderHomepageBuilder();
      } else if (tab === 'pages') {
        const r = await api('/api/admin/pages');
        state.pages = r.pages;
        renderPages();
      } else if (tab === 'navigation') {
        const r = await api('/api/admin/config/navigation');
        state.navigation = r;
        renderNavigation();
      } else if (tab === 'media') {
        const r = await api('/api/admin/media');
        state.media = r.media;
        renderMedia();
      } else if (tab === 'brand') {
        const [br, mr] = await Promise.all([api('/api/admin/config/brand'), api('/api/admin/media')]);
        state.brand = br;
        state.media = mr.media;
        renderBrand();
      } else if (tab === 'commerce-settings') {
        const [payCfg, payTxns, seo] = await Promise.all([
          api('/api/admin/payments/config'),
          api('/api/admin/payments/transactions'),
          api('/api/admin/config/seo')
        ]);
        state.payments = payCfg;
        state.payTxns = payTxns.transactions || [];
        state.seo = seo;
        renderCommerceSettings();
      } else if (tab === 'shopify') {
        state.shopify = await api('/api/admin/shopify/status');
        renderShopify();
      } else if (tab === 'security') {
        const [ur, sr, ar, lr] = await Promise.all([
          api('/api/admin/users').catch(() => ({ users: [] })),
          api('/api/admin/sessions'),
          api('/api/admin/security-alerts').catch(() => ({ alerts: [] })),
          api('/api/admin/audit-logs').catch(() => ({ logs: [] }))
        ]);
        state.users = ur.users || [];
        state.sessions = sr.sessions || [];
        state.alerts = ar.alerts || [];
        state.logs = lr.logs || [];
        renderSecurity();
      } else if (tab === 'export') {
        renderExport();
      }
    } catch (err) {
      content.innerHTML = `<div class="ad-card" style="border-color:#fecdd3;color:#9f1239;">${esc(err.message)}</div>`;
    }
  }

  /* 1. OVERVIEW */
  function renderOverview() {
    const o = state.overview;
    $('#ad-content').innerHTML = `
      <div class="ad-kpi-grid">
        <div class="ad-kpi"><div class="ad-kpi__label">Active Products</div><div class="ad-kpi__val">${o.counts.products}</div></div>
        <div class="ad-kpi"><div class="ad-kpi__label">Collections &amp; Fabrics</div><div class="ad-kpi__val">${o.counts.collections}</div></div>
        <div class="ad-kpi"><div class="ad-kpi__label">Orders Recorded</div><div class="ad-kpi__val">${o.counts.orders}</div></div>
        <div class="ad-kpi"><div class="ad-kpi__label">Open Security Alerts</div><div class="ad-kpi__val">${o.counts.openAlerts}</div></div>
      </div>
      <div class="ad-grid-2">
        <div class="ad-card">
          <h3 style="margin-top:0;">Shopify Native CRM &amp; Store Status</h3>
          <p>${o.shopify.connected
            ? `<span class="ad-pill ad-pill--ok">Connected to ${esc(o.shopify.storeDomain)}</span>`
            : `<span class="ad-pill ad-pill--warn">Shopify API Credentials Pending</span>`}
            ${o.runtime?.ephemeralStorage
              ? `<span class="ad-pill ad-pill--warn" style="margin-left:6px;">Serverless Ephemeral Storage (/tmp)</span>`
              : `<span class="ad-pill ad-pill--ok" style="margin-left:6px;">Persistent Node Storage</span>`}</p>
          ${o.runtime?.ephemeralStorage ? `<p style="color:#92400e;background:#fffbeb;border:1px solid #fde68a;padding:8px 10px;font-size:12px;">Running on serverless ephemeral filesystem (<code>${esc(o.runtime.mode)}</code>). Admin edits and demo orders persist per container instance and reset on cold starts; connect Shopify or deploy via Node/Docker for durable database storage.</p>` : ''}
          <p style="color:#666;font-size:13px;">${o.shopify.connected
            ? `Customer CRM, order payments &amp; HMAC webhooks (${o.shopify.webhooksConfigured ? 'active' : 'secret missing'}) sync directly with Shopify.`
            : `Missing env vars: <code>${esc(o.shopify.missingCredentials.join(', '))}</code>.`}</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="ad-btn ad-btn--out ad-btn--sm" onclick="window.__adTab('shopify')">Shopify API Settings</button>
            <button class="ad-btn ad-btn--out ad-btn--sm" onclick="window.__adTab('customers')">Shopify Customers</button>
          </div>
        </div>
        <div class="ad-card">
          <h3 style="margin-top:0;">Quick Actions</h3>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="ad-btn ad-btn--sm" onclick="window.__adTab('products')">+ Products &amp; Pricing</button>
            <button class="ad-btn ad-btn--out ad-btn--sm" onclick="window.__adTab('brand')">Brand, Website &amp; Socials</button>
            <button class="ad-btn ad-btn--out ad-btn--sm" onclick="window.__adTab('pages')">Edit Pages &amp; Policies</button>
            <button class="ad-btn ad-btn--out ad-btn--sm" onclick="window.__adTab('security')">Sessions &amp; Alerts</button>
          </div>
        </div>
      </div>
      <div class="ad-card">
        <h3 style="margin-top:0;">Recent Security &amp; Admin Audit Activity</h3>
        <table class="ad-table">
          <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Entity</th><th>IP</th></tr></thead>
          <tbody>
            ${o.recentLogs.map((l) => `<tr><td>${esc(l.created_at.slice(0, 19).replace('T', ' '))}</td><td>${esc(l.actor_email)}</td><td><strong>${esc(l.action)}</strong></td><td>${esc(l.entity_type)} ${esc(l.entity_id)}</td><td>${esc(l.ip_address || '')}</td></tr>`).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  /* 2. PRODUCTS + GALLERY & SERVER-AUTHORITATIVE PRICING */
  function renderProducts(filterText = '') {
    const q = filterText.toLowerCase();
    const list = state.products.filter((p) => !q || p.title.toLowerCase().includes(q) || p.sku_prefix.toLowerCase().includes(q) || (p.fabric || '').toLowerCase().includes(q));
    $('#ad-content').innerHTML = `
      <div class="ad-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:16px;">
          <input type="search" id="prod-search" value="${esc(filterText)}" placeholder="Search products by title, SKU, or fabric..." style="max-width:340px;width:100%;padding:9px 12px;border:1px solid #d4d0c7;">
          <div style="display:flex;gap:8px;">
            <button class="ad-btn ad-btn--out" id="view-price-audit">Price Audit Trail</button>
            <button class="ad-btn" id="new-prod-btn">+ Create New Product</button>
          </div>
        </div>
        <table class="ad-table">
          <thead><tr><th>Image</th><th>Title &amp; SKU</th><th>Category / Fabric</th><th>Price (PKR)</th><th>Variants</th><th>Gallery</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>
            ${list.map((p) => `
              <tr>
                <td><img src="${esc(p.media[0]?.url || '/assets/prod-neelum-1.webp')}" alt="" style="width:44px;height:66px;object-fit:cover;background:#eee;"></td>
                <td><strong>${esc(p.title)}</strong><div style="font-size:12px;color:#666;">${esc(p.sku_prefix)} &bull; /products/${esc(p.handle)}</div></td>
                <td>${esc(p.product_type)}<div style="font-size:12px;color:#666;">${esc(p.fabric || '—')}</div></td>
                <td>Rs. ${Number(p.price).toLocaleString('en-PK')}${p.compare_at_price ? `<div style="font-size:11.5px;text-decoration:line-through;color:#888;">Rs. ${Number(p.compare_at_price).toLocaleString('en-PK')}</div>` : ''}</td>
                <td>${p.variants.length} option(s)</td>
                <td>${p.media.length} photo(s)</td>
                <td><span class="ad-pill ${p.status === 'active' ? 'ad-pill--ok' : 'ad-pill--warn'}">${esc(p.status)}</span></td>
                <td>
                  <div style="display:flex;gap:6px;">
                    <button class="ad-btn ad-btn--out ad-btn--sm" data-edit-prod="${p.id}">Edit</button>
                    <button class="ad-btn ad-btn--danger ad-btn--sm" data-del-prod="${p.id}">Archive</button>
                  </div>
                </td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>
    `;
    $('#prod-search').addEventListener('input', (e) => renderProducts(e.target.value));
    $('#new-prod-btn').addEventListener('click', () => openProductEditor(null));
    $('#view-price-audit').addEventListener('click', async () => {
      const r = await api('/api/admin/price-audit');
      openModal(`
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
          <h2 style="margin:0;">Authoritative Price Modification Audit Log</h2>
          <button class="ad-btn ad-btn--out ad-btn--sm" onclick="document.getElementById('ad-modal-wrap').classList.remove('is-open')">Close</button>
        </div>
        <table class="ad-table">
          <thead><tr><th>Time</th><th>Product / Variant</th><th>Old Price</th><th>New Price</th><th>Actor</th></tr></thead>
          <tbody>
            ${r.logs.map((l) => `<tr><td>${esc(l.created_at.slice(0, 19).replace('T', ' '))}</td><td>${esc(l.product_handle)} (${esc(l.variant_title)})</td><td>Rs. ${Number(l.old_price).toLocaleString('en-PK')}</td><td><strong>Rs. ${Number(l.new_price).toLocaleString('en-PK')}</strong></td><td>${esc(l.actor_email)}</td></tr>`).join('')}
          </tbody>
        </table>
      `);
    });
    $$('[data-edit-prod]').forEach((b) => b.addEventListener('click', () => openProductEditor(Number(b.dataset.editProd))));
    $$('[data-del-prod]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Archive this product? It will be hidden from the storefront.')) return;
      await api(`/api/admin/products/${b.dataset.delProd}`, { method: 'DELETE' });
      toast('Product archived');
      loadTab('products');
    }));
  }

  function openProductEditor(prodId) {
    const existing = prodId ? state.products.find((p) => p.id === prodId) : null;
    const prod = existing ? JSON.parse(JSON.stringify(existing)) : {
      id: null, handle: '', title: '', sku_prefix: 'NT-NEW-01', description: '',
      product_type: 'Ready to Wear', category_badge: 'Ready to Wear', badge: 'New', badge_type: 'new',
      pieces: 'Shirt/Trouser', piece_count: '2 Pc', fabric: 'Khaddar', work_type: 'Embroidered',
      tier: 'Essentials', color: 'Ivory', color_hex: '#F1ECE1', price: 7990, compare_at_price: null,
      status: 'active', available: true, collections: ['new-arrivals', 'ready-to-wear', 'all'],
      seo_title: '', seo_description: '',
      media: [{ id: 'm1', url: '/assets/prod-neelum-1.webp', role: 'primary', alt: '' }],
      variants: [
        { id: Date.now() + 1, option1: 'XS', sku: 'NT-NEW-01-XS', price: 7990, compare_at_price: null, inventory: 10, available: true, image_url: '' },
        { id: Date.now() + 2, option1: 'S', sku: 'NT-NEW-01-S', price: 7990, compare_at_price: null, inventory: 12, available: true, image_url: '' },
        { id: Date.now() + 3, option1: 'M', sku: 'NT-NEW-01-M', price: 7990, compare_at_price: null, inventory: 14, available: true, image_url: '' },
        { id: Date.now() + 4, option1: 'L', sku: 'NT-NEW-01-L', price: 7990, compare_at_price: null, inventory: 8, available: true, image_url: '' },
        { id: Date.now() + 5, option1: 'XL', sku: 'NT-NEW-01-XL', price: 7990, compare_at_price: null, inventory: 6, available: true, image_url: '' }
      ]
    };

    const renderModal = () => {
      const roles = ['primary', 'secondary', 'gallery_3', 'gallery_4', 'gallery_extra'];
      const roleLabels = { primary: '1. Primary Image', secondary: '2. Secondary Hover Image', gallery_3: '3. Gallery Image 3', gallery_4: '4. Gallery Image 4', gallery_extra: 'Additional Gallery' };

      openModal(`
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">
          <h2 style="margin:0;font-family:Halant,serif;">${prod.id ? 'Edit Product: ' + esc(prod.title) : 'Create New Product'}</h2>
          <button class="ad-btn ad-btn--out ad-btn--sm" id="pe-close">Close</button>
        </div>
        <div class="ad-grid-2">
          <div class="ad-field"><label>Product Name</label><input id="pe-title" value="${esc(prod.title)}"></div>
          <div class="ad-field"><label>Handle (URL slug)</label><input id="pe-handle" value="${esc(prod.handle)}" placeholder="auto-generated-from-title"></div>
          <div class="ad-field"><label>Base SKU</label><input id="pe-sku" value="${esc(prod.sku_prefix)}"></div>
          <div class="ad-field"><label>Status</label><select id="pe-status"><option value="active" ${prod.status==='active'?'selected':''}>Active (Published)</option><option value="draft" ${prod.status==='draft'?'selected':''}>Draft</option><option value="archived" ${prod.status==='archived'?'selected':''}>Archived</option></select></div>
          <div class="ad-field"><label>Category / Type</label><input id="pe-type" value="${esc(prod.product_type)}"></div>
          <div class="ad-field"><label>Fabric</label><input id="pe-fabric" value="${esc(prod.fabric)}"></div>
          <div class="ad-field"><label>Base Price (PKR)</label><input type="number" id="pe-price" value="${prod.price}"></div>
          <div class="ad-field"><label>Compare-At Price (PKR, optional)</label><input type="number" id="pe-compare" value="${prod.compare_at_price || ''}"></div>
          <div class="ad-field"><label>Pieces</label><input id="pe-pieces" value="${esc(prod.pieces)}"></div>
          <div class="ad-field"><label>Color &amp; Hex</label><div style="display:flex;gap:8px;"><input id="pe-color" value="${esc(prod.color)}"><input type="color" id="pe-hex" value="${esc(prod.color_hex || '#222222')}" style="width:54px;padding:2px;"></div></div>
          <div class="ad-field"><label>Assigned Size Chart</label><select id="pe-sc"><option value="">Auto (Match Collection) / None</option>${(state.sizeCharts || []).map((sc) => `<option value="${esc(sc.code)}" ${prod.size_chart_code === sc.code ? 'selected' : ''}>${esc(sc.code)} &mdash; ${esc(sc.title)}</option>`).join('')}</select></div>
        </div>
        <div class="ad-field"><label>Description</label><textarea id="pe-desc" rows="3">${esc(prod.description)}</textarea></div>
        <div class="ad-field"><label>Collections (comma-separated handles)</label><input id="pe-colls" value="${esc((prod.collections || []).join(', '))}"></div>
        <div class="ad-grid-2">
          <div class="ad-field"><label>SEO Title</label><input id="pe-seo-t" value="${esc(prod.seo_title || '')}"></div>
          <div class="ad-field"><label>SEO Description</label><input id="pe-seo-d" value="${esc(prod.seo_description || '')}"></div>
        </div>

        <hr style="border:0;border-top:1px solid #e4e1da;margin:18px 0;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
          <h3 style="margin:0;">Product Image &amp; Gallery Manager (${prod.media.length} images)</h3>
          <div style="display:flex;gap:8px;align-items:center;">
            <label class="ad-btn ad-btn--out ad-btn--sm" style="cursor:pointer;">Upload Image <input type="file" id="pe-upload-img" accept="image/png,image/jpeg,image/webp,image/gif" hidden></label>
            <button type="button" class="ad-btn ad-btn--out ad-btn--sm" id="pe-pick-media">+ Pick from Media Library</button>
          </div>
        </div>
        <div class="ad-gallery-grid" id="pe-media-grid">
          ${prod.media.map((m, i) => `
            <div class="ad-media-tile">
              <img src="${esc(m.url)}" alt="${esc(m.alt || '')}">
              <select data-m-role="${i}" style="font-size:11px;padding:4px;">
                ${roles.map((r) => `<option value="${r}" ${m.role===r?'selected':''}>${roleLabels[r]}</option>`).join('')}
              </select>
              <input data-m-alt="${i}" value="${esc(m.alt || '')}" placeholder="Alt text" style="font-size:11px;padding:4px;border:1px solid #ddd;">
              <div style="display:flex;gap:4px;justify-content:space-between;">
                <button type="button" class="ad-btn ad-btn--out ad-btn--sm" data-m-up="${i}" ${i===0?'disabled':''}>&larr;</button>
                <button type="button" class="ad-btn ad-btn--out ad-btn--sm" data-m-dn="${i}" ${i===prod.media.length-1?'disabled':''}>&rarr;</button>
                <button type="button" class="ad-btn ad-btn--danger ad-btn--sm" data-m-del="${i}">&times;</button>
              </div>
            </div>`).join('')}
        </div>

        <hr style="border:0;border-top:1px solid #e4e1da;margin:18px 0;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <h3 style="margin:0;">Size &amp; Per-Variant Pricing Editor</h3>
          <div style="display:flex;gap:8px;">
            <button type="button" class="ad-btn ad-btn--out ad-btn--sm" id="pe-uniform-price">Apply Base Price to All Sizes</button>
            <button type="button" class="ad-btn ad-btn--out ad-btn--sm" id="pe-add-var">+ Add Size / Variant</button>
          </div>
        </div>
        <table class="ad-table">
          <thead><tr><th>Option / Size</th><th>SKU</th><th>Price (PKR)</th><th>Compare-At</th><th>Stock</th><th>Enabled</th><th>Variant Image</th><th></th></tr></thead>
          <tbody>
            ${prod.variants.map((v, idx) => `
              <tr>
                <td><input data-v-opt="${idx}" value="${esc(v.option1)}" style="width:110px;padding:5px;border:1px solid #ccc;"></td>
                <td><input data-v-sku="${idx}" value="${esc(v.sku)}" style="width:130px;padding:5px;border:1px solid #ccc;"></td>
                <td><input type="number" data-v-price="${idx}" value="${v.price}" style="width:90px;padding:5px;border:1px solid #ccc;"></td>
                <td><input type="number" data-v-comp="${idx}" value="${v.compare_at_price || ''}" style="width:85px;padding:5px;border:1px solid #ccc;"></td>
                <td><input type="number" data-v-inv="${idx}" value="${v.inventory}" style="width:65px;padding:5px;border:1px solid #ccc;"></td>
                <td><input type="checkbox" data-v-avail="${idx}" ${v.available?'checked':''}></td>
                <td><select data-v-img="${idx}" style="max-width:130px;padding:4px;"><option value="">Default</option>${prod.media.map((m)=>`<option value="${esc(m.url)}" ${v.image_url===m.url?'selected':''}>${esc(m.role)} (${esc(m.filename || 'img')})</option>`).join('')}</select></td>
                <td><button type="button" class="ad-btn ad-btn--danger ad-btn--sm" data-v-del="${idx}">&times;</button></td>
              </tr>`).join('')}
          </tbody>
        </table>

        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:22px;gap:12px;flex-wrap:wrap;">
          ${prod.id ? `<button type="button" class="ad-btn ad-btn--out" id="pe-sync-shopify">Sync to Shopify API</button>` : '<span></span>'}
          <button type="button" class="ad-btn" id="pe-save">Save Product</button>
        </div>
      `);

      const syncFormToProd = () => {
        prod.title = $('#pe-title').value.trim();
        prod.handle = $('#pe-handle').value.trim();
        prod.sku_prefix = $('#pe-sku').value.trim();
        prod.status = $('#pe-status').value;
        prod.product_type = $('#pe-type').value.trim();
        prod.category_badge = prod.product_type;
        prod.fabric = $('#pe-fabric').value.trim();
        prod.price = Number($('#pe-price').value || 0);
        prod.compare_at_price = $('#pe-compare').value ? Number($('#pe-compare').value) : null;
        prod.pieces = $('#pe-pieces').value.trim();
        prod.color = $('#pe-color').value.trim();
        prod.color_hex = $('#pe-hex').value;
        prod.size_chart_code = $('#pe-sc')?.value || '';
        prod.description = $('#pe-desc').value;
        prod.collections = $('#pe-colls').value.split(',').map((s) => s.trim()).filter(Boolean);
        prod.seo_title = $('#pe-seo-t').value;
        prod.seo_description = $('#pe-seo-d').value;
        prod.media.forEach((m, i) => {
          m.role = $(`[data-m-role="${i}"]`)?.value || m.role;
          m.alt = $(`[data-m-alt="${i}"]`)?.value || '';
        });
        prod.variants.forEach((v, i) => {
          v.option1 = $(`[data-v-opt="${i}"]`)?.value || v.option1;
          v.title = v.option1;
          v.sku = $(`[data-v-sku="${i}"]`)?.value || v.sku;
          v.price = Number($(`[data-v-price="${i}"]`)?.value || 0);
          const c = $(`[data-v-comp="${i}"]`)?.value;
          v.compare_at_price = c ? Number(c) : null;
          v.inventory = Number($(`[data-v-inv="${i}"]`)?.value || 0);
          v.available = Boolean($(`[data-v-avail="${i}"]`)?.checked);
          v.image_url = $(`[data-v-img="${i}"]`)?.value || '';
        });
      };

      $('#pe-close').addEventListener('click', closeModal);
      $$('[data-m-up]').forEach((b) => b.addEventListener('click', () => {
        syncFormToProd();
        const i = Number(b.dataset.mUp);
        [prod.media[i - 1], prod.media[i]] = [prod.media[i], prod.media[i - 1]];
        renderModal();
      }));
      $$('[data-m-dn]').forEach((b) => b.addEventListener('click', () => {
        syncFormToProd();
        const i = Number(b.dataset.mDn);
        [prod.media[i + 1], prod.media[i]] = [prod.media[i], prod.media[i + 1]];
        renderModal();
      }));
      $$('[data-m-del]').forEach((b) => b.addEventListener('click', () => {
        syncFormToProd();
        prod.media.splice(Number(b.dataset.mDel), 1);
        renderModal();
      }));
      $('#pe-upload-img').addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        syncFormToProd();
        const fd = new FormData();
        fd.append('file', file);
        fd.append('category', 'product');
        try {
          const res = await api('/api/admin/media/upload', { method: 'POST', body: fd });
          prod.media.push({ id: `m-${Date.now()}`, url: res.media.url, filename: res.media.filename, role: prod.media.length === 0 ? 'primary' : prod.media.length === 1 ? 'secondary' : 'gallery_extra', alt: prod.title });
          toast('Image validated & uploaded');
          renderModal();
        } catch (err) { toast(err.message); }
      });
      $('#pe-pick-media').addEventListener('click', () => {
        syncFormToProd();
        const picker = document.createElement('div');
        picker.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.65);z-index:990;display:flex;align-items:center;justify-content:center;padding:24px;';
        picker.innerHTML = `<div style="background:#fff;max-width:760px;width:100%;max-height:80vh;overflow:auto;padding:20px;">
          <div style="display:flex;justify-content:space-between;margin-bottom:12px;"><strong>Select from Media Library</strong><button type="button" id="close-mp">Close</button></div>
          <div class="ad-gallery-grid">${state.media.map((m) => `<div class="ad-media-tile" style="cursor:pointer;" data-pick-url="${esc(m.url)}" data-pick-name="${esc(m.filename)}"><img src="${esc(m.url)}" alt=""><small>${esc(m.filename)}</small></div>`).join('')}</div>
        </div>`;
        document.body.appendChild(picker);
        picker.querySelector('#close-mp').onclick = () => picker.remove();
        picker.querySelectorAll('[data-pick-url]').forEach((el) => {
          el.onclick = () => {
            prod.media.push({ id: `m-${Date.now()}`, url: el.dataset.pickUrl, filename: el.dataset.pickName, role: prod.media.length === 0 ? 'primary' : prod.media.length === 1 ? 'secondary' : 'gallery_extra', alt: prod.title });
            picker.remove();
            renderModal();
          };
        });
      });

      $('#pe-uniform-price').addEventListener('click', () => {
        syncFormToProd();
        prod.variants.forEach((v) => { v.price = prod.price; v.compare_at_price = prod.compare_at_price; });
        toast('Base price applied to all variants (Model A)');
        renderModal();
      });
      $('#pe-add-var').addEventListener('click', () => {
        syncFormToProd();
        prod.variants.push({ id: Date.now(), option1: 'XXL', sku: `${prod.sku_prefix}-XXL`, price: prod.price, compare_at_price: prod.compare_at_price, inventory: 5, available: true, image_url: '' });
        renderModal();
      });
      $$('[data-v-del]').forEach((b) => b.addEventListener('click', () => {
        syncFormToProd();
        prod.variants.splice(Number(b.dataset.vDel), 1);
        renderModal();
      }));

      $('#pe-save').addEventListener('click', async () => {
        syncFormToProd();
        const weight = { primary: 0, secondary: 1, gallery_3: 2, gallery_4: 3, gallery_extra: 4 };
        prod.media.sort((a, b) => (weight[a.role] ?? 5) - (weight[b.role] ?? 5));
        if (prod.id) {
          await api(`/api/admin/products/${prod.id}`, { method: 'PUT', body: JSON.stringify(prod) });
          toast('Product saved');
        } else {
          await api('/api/admin/products', { method: 'POST', body: JSON.stringify(prod) });
          toast('Product created');
        }
        closeModal();
        loadTab('products');
      });

      $('#pe-sync-shopify')?.addEventListener('click', async () => {
        const res = await api(`/api/admin/shopify/sync-product/${prod.id}`, { method: 'POST' });
        toast(res.synced ? 'Synced to Shopify!' : res.message);
      });
    };

    renderModal();
  }

  /* 3. COLLECTIONS & FABRICS */
  function renderCollections() {
    const fabrics = state.collections.filter((c) => c.is_fabric);
    const regular = state.collections.filter((c) => !c.is_fabric);
    $('#ad-content').innerHTML = `
      <div class="ad-card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
          <h3 style="margin:0;">Fabric Categories Manager</h3>
          <button class="ad-btn" id="new-fabric-btn">+ Add Fabric Category</button>
        </div>
        <table class="ad-table">
          <thead><tr><th>Order</th><th>Handle</th><th>Title</th><th>Season</th><th>Tagline</th><th>In Nav</th><th>Visible</th><th>Actions</th></tr></thead>
          <tbody>
            ${fabrics.map((c) => `<tr>
              <td><button class="ad-btn ad-btn--out ad-btn--sm" data-move-col="${esc(c.handle)}" data-dir="-1">&uarr;</button> <button class="ad-btn ad-btn--out ad-btn--sm" data-move-col="${esc(c.handle)}" data-dir="1">&darr;</button></td>
              <td><code>${esc(c.handle)}</code></td><td><strong>${esc(c.title)}</strong></td><td>${esc(c.fabric_season)}</td><td>${esc(c.fabric_tagline)}</td>
              <td>${c.show_in_fabric_nav ? 'Yes' : 'No'}</td><td>${c.visible ? 'Visible' : 'Hidden'}</td>
              <td style="white-space:nowrap;">
                <button class="ad-btn ad-btn--out ad-btn--sm" data-edit-col="${esc(c.handle)}">Edit</button>
                <button class="ad-btn ad-btn--danger ad-btn--sm" data-del-col="${esc(c.handle)}">Delete</button>
              </td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
      <div class="ad-card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
          <h3 style="margin:0;">Collections &amp; Categories</h3>
          <button class="ad-btn ad-btn--out" id="new-col-btn">+ Add Collection</button>
        </div>
        <table class="ad-table">
          <thead><tr><th>Order</th><th>Handle</th><th>Title</th><th>Description</th><th>Visible</th><th>Actions</th></tr></thead>
          <tbody>
            ${regular.map((c) => `<tr>
              <td><button class="ad-btn ad-btn--out ad-btn--sm" data-move-col="${esc(c.handle)}" data-dir="-1">&uarr;</button> <button class="ad-btn ad-btn--out ad-btn--sm" data-move-col="${esc(c.handle)}" data-dir="1">&darr;</button></td>
              <td><code>${esc(c.handle)}</code></td><td><strong>${esc(c.title)}</strong></td><td>${esc(c.description.slice(0, 80))}</td>
              <td>${c.visible ? 'Visible' : 'Hidden'}</td>
              <td style="white-space:nowrap;">
                <button class="ad-btn ad-btn--out ad-btn--sm" data-edit-col="${esc(c.handle)}">Edit</button>
                ${c.handle !== 'all' ? `<button class="ad-btn ad-btn--danger ad-btn--sm" data-del-col="${esc(c.handle)}">Delete</button>` : ''}
              </td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
    `;
    $('#new-fabric-btn').onclick = () => openCollectionModal(null, true);
    $('#new-col-btn').onclick = () => openCollectionModal(null, false);
    $$('[data-edit-col]').forEach((b) => b.onclick = () => openCollectionModal(b.dataset.editCol));
    $$('[data-move-col]').forEach((b) => b.onclick = async () => {
      await api(`/api/admin/collections/${encodeURIComponent(b.dataset.moveCol)}/reorder`, {
        method: 'POST', body: JSON.stringify({ direction: Number(b.dataset.dir) })
      });
      toast('Collection order updated');
      loadTab('collections');
    });
    $$('[data-del-col]').forEach((b) => b.onclick = async () => {
      const h = b.dataset.delCol;
      if (!confirm(`Delete collection "${h}"? Products remain intact.`)) return;
      await api(`/api/admin/collections/${encodeURIComponent(h)}`, { method: 'DELETE' });
      toast('Collection deleted');
      loadTab('collections');
    });
  }

  function openCollectionModal(handle, defaultFabric = false) {
    const col = handle ? state.collections.find((c) => c.handle === handle) : {
      handle: '', title: '', description: '', banner_image: '', is_fabric: defaultFabric ? 1 : 0,
      fabric_season: 'All Season', fabric_tagline: '', sort_order: state.collections.length + 1, visible: 1, show_in_fabric_nav: defaultFabric ? 1 : 0
    };
    openModal(`
      <h2 style="margin-top:0;">${handle ? 'Edit Collection' : 'Create Collection'}</h2>
      <div class="ad-grid-2">
        <div class="ad-field"><label>Title</label><input id="ce-title" value="${esc(col.title)}"></div>
        <div class="ad-field"><label>Handle</label><input id="ce-handle" value="${esc(col.handle)}" ${handle ? 'readonly' : ''}></div>
        <div class="ad-field"><label>Season (if Fabric)</label><input id="ce-season" value="${esc(col.fabric_season)}"></div>
        <div class="ad-field"><label>Tagline (if Fabric)</label><input id="ce-tag" value="${esc(col.fabric_tagline)}"></div>
        <div class="ad-field"><label>Banner Image URL</label><input id="ce-banner" value="${esc(col.banner_image)}"></div>
        <div class="ad-field"><label>Sort Order</label><input type="number" id="ce-sort" value="${col.sort_order}"></div>
      </div>
      <div class="ad-field"><label>Description</label><textarea id="ce-desc" rows="3">${esc(col.description)}</textarea></div>
      <div style="display:flex;gap:18px;margin-bottom:18px;">
        <label><input type="checkbox" id="ce-fab" ${col.is_fabric ? 'checked' : ''}> Is Fabric Category</label>
        <label><input type="checkbox" id="ce-nav" ${col.show_in_fabric_nav ? 'checked' : ''}> Include in Fabric Menu</label>
        <label><input type="checkbox" id="ce-vis" ${col.visible ? 'checked' : ''}> Visible on Storefront</label>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:10px;">
        <button class="ad-btn ad-btn--out" id="ce-cancel">Cancel</button>
        <button class="ad-btn" id="ce-save">Save Collection</button>
      </div>
    `);
    $('#ce-cancel').onclick = closeModal;
    $('#ce-save').onclick = async () => {
      await api('/api/admin/collections', {
        method: 'POST',
        body: JSON.stringify({
          handle: $('#ce-handle').value.trim(),
          title: $('#ce-title').value.trim(),
          description: $('#ce-desc').value,
          banner_image: $('#ce-banner').value.trim(),
          fabric_season: $('#ce-season').value.trim(),
          fabric_tagline: $('#ce-tag').value.trim(),
          sort_order: Number($('#ce-sort').value || 1),
          is_fabric: $('#ce-fab').checked ? 1 : 0,
          show_in_fabric_nav: $('#ce-nav').checked ? 1 : 0,
          visible: $('#ce-vis').checked ? 1 : 0
        })
      });
      toast('Collection saved');
      closeModal();
      loadTab('collections');
    };
  }

  /* 4. ORDERS, FULFILLMENT TRACKING, NOTIFICATIONS & INQUIRIES */
  function renderOrders() {
    const ns = state.notificationStatus || {};
    const nsPill = (val) => val === 'configured'
      ? '<span class="ad-pill ad-pill--ok">Configured</span>'
      : (val === 'manual_only' ? '<span class="ad-pill">Manual Entry</span>' : '<span class="ad-pill ad-pill--warn">Not Configured</span>');

    $('#ad-content').innerHTML = `
      <div class="ad-card" style="margin-bottom:18px;">
        <h3 style="margin-top:0;">Shopify &amp; Customer Notification Channels (Source of Truth)</h3>
        <div style="display:flex;gap:14px;flex-wrap:wrap;font-size:13px;">
          <div>Shopify Customer Email: ${nsPill(ns.shopify_customer_email)}</div>
          <div>Owner / Staff Alerts: ${nsPill(ns.staff_email_smtp)}</div>
          <div>WhatsApp Business API: ${nsPill(ns.whatsapp_business_api)}</div>
          <div>Courier API Integration: ${nsPill(ns.courier_api)}</div>
        </div>
        <small style="display:block;margin-top:8px;color:#666;">Customer profiles &amp; CRM remain natively in Shopify (zero duplicate CRM). Never auto-generates fake tracking numbers.</small>
      </div>

      <div class="ad-card">
        <h3 style="margin-top:0;">Orders, Separated Payment/Fulfillment States &amp; Courier Tracking</h3>
        ${state.orders.length === 0 ? '<p style="color:#666;">No orders placed yet. Orders placed via server-authoritative checkout appear here cleanly with separated payment &amp; fulfillment statuses.</p>' : `
        <table class="ad-table">
          <thead><tr><th>Order</th><th>Customer &amp; Delivery</th><th>Payment / Financial</th><th>Fulfillment &amp; Courier</th><th>Notifications</th><th>Total (PKR)</th><th>Actions</th></tr></thead>
          <tbody>
            ${state.orders.map((o) => {
              let addr = {};
              try { addr = JSON.parse(o.shipping_address_json || '{}'); } catch {}
              const notifs = o.notifications || [];
              return `<tr>
                <td><strong>${esc(o.order_number)}</strong><div style="font-size:11.5px;color:#666;">${esc(o.created_at.slice(0, 10))}</div></td>
                <td>
                  <strong>${esc(o.customer_name)}</strong><div style="font-size:12px;color:#666;">${esc(o.customer_email)}${addr.phone ? ' &bull; ' + esc(addr.phone) : ''}</div>
                  <div style="font-size:11.5px;color:#555;">${esc(addr.address || '')}, ${esc(addr.city || '')}${addr.province ? ', ' + esc(addr.province) : ''}</div>
                </td>
                <td>
                  <div style="font-size:12px;">${esc(o.payment_method)}</div>
                  <span class="ad-pill ${o.financial_status === 'paid' ? 'ad-pill--ok' : 'ad-pill--warn'}">${esc(o.financial_status)}</span>
                </td>
                <td>
                  <span class="ad-pill ${o.fulfillment_status === 'delivered' || o.fulfillment_status === 'shipped' ? 'ad-pill--ok' : ''}">${esc(o.fulfillment_status || 'unfulfilled')}</span>
                  ${o.tracking_number ? `<div style="font-size:11.5px;margin-top:3px;">${esc(o.courier_name || '')} #<code>${esc(o.tracking_number)}</code></div>` : ''}
                </td>
                <td style="font-size:11.5px;">${notifs.length ? notifs.map((n) => `<div>${esc(n.channel)}: <code>${esc(n.status)}</code></div>`).join('') : '<span style="color:#888;">None logged</span>'}</td>
                <td><strong>Rs. ${Number(o.total_amount).toLocaleString('en-PK')}</strong></td>
                <td>
                  <div style="display:flex;flex-direction:column;gap:5px;">
                    <button class="ad-btn ad-btn--sm" data-fulfill-order="${o.id}">Tracking / Dispatch</button>
                    ${o.financial_status !== 'paid' ? `<button class="ad-btn ad-btn--out ad-btn--sm" data-verify-pay="${o.id}">Verify Payment</button>` : `<small style="color:#166534;">${esc(o.payment_reference || 'Paid')}</small>`}
                  </div>
                </td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>`}
      </div>

      <div class="ad-card">
        <h3 style="margin-top:0;">Storefront Concierge &amp; Contact Inquiries (${state.inquiries.length})</h3>
        ${state.inquiries.length === 0 ? '<p style="color:#666;">No customer contact submissions recorded yet.</p>' : `
        <table class="ad-table">
          <thead><tr><th>Date</th><th>From</th><th>Message</th><th>Status</th></tr></thead>
          <tbody>
            ${state.inquiries.map((q) => `<tr><td>${esc(q.created_at.slice(0, 16).replace('T', ' '))}</td><td><strong>${esc(q.name)}</strong><div style="font-size:12px;color:#666;">${esc(q.email)}</div></td><td>${esc(q.message)}</td><td><span class="ad-pill">${esc(q.status)}</span></td></tr>`).join('')}
          </tbody>
        </table>`}
      </div>
    `;

    $$('[data-verify-pay]').forEach((btn) => btn.onclick = async () => {
      const ref = prompt('Enter verified bank / courier COD settlement reference ID:');
      if (!ref) return;
      await api(`/api/admin/orders/${btn.dataset.verifyPay}/verify-payment`, {
        method: 'POST', body: JSON.stringify({ paymentReference: ref })
      });
      toast('Payment settlement verified & recorded');
      loadTab('orders');
    });

    $$('[data-fulfill-order]').forEach((btn) => btn.onclick = () => {
      const ord = state.orders.find((o) => String(o.id) === String(btn.dataset.fulfillOrder));
      if (!ord) return;
      openModal(`
        <h2 style="margin-top:0;">Fulfillment &amp; Courier Tracking &mdash; ${esc(ord.order_number)}</h2>
        <p style="font-size:12.5px;color:#555;">Enter verified courier consignment details (never auto-generated). Updates tracking and triggers Shopify/customer shipping notifications when configured.</p>
        <div class="ad-field"><label>Fulfillment Status</label><select id="fl-status">
          ${['unfulfilled', 'in_progress', 'shipped', 'delivered', 'cancelled'].map((s) => `<option value="${s}" ${ord.fulfillment_status === s ? 'selected' : ''}>${s}</option>`).join('')}
        </select></div>
        <div class="ad-field"><label>Courier Service Name</label><input id="fl-courier" value="${esc(ord.courier_name || '')}" placeholder="e.g. TCS, Leopards Courier, Trax, M&amp;P, PostEx"></div>
        <div class="ad-field"><label>Consignment / Tracking Number</label><input id="fl-num" value="${esc(ord.tracking_number || '')}" placeholder="Real courier tracking number"></div>
        <div class="ad-field"><label>Tracking URL (optional https://...)</label><input id="fl-url" type="url" value="${esc(ord.tracking_url || '')}" placeholder="https://www.tcsexpress.com/track/..."></div>
        <label style="display:block;margin-bottom:14px;"><input type="checkbox" id="fl-notify" checked> Dispatch shipping notification (Shopify / Email / opted-in WhatsApp)</label>
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" class="ad-btn ad-btn--out" onclick="document.getElementById('ad-modal-wrap').classList.remove('is-open')">Cancel</button>
          <button type="button" class="ad-btn" id="fl-save">Save Tracking &amp; Notify</button>
        </div>
      `);
      $('#fl-save').onclick = async () => {
        try {
          await api(`/api/admin/orders/${ord.id}/fulfillment`, {
            method: 'POST',
            body: JSON.stringify({
              fulfillment_status: $('#fl-status').value,
              courier_name: $('#fl-courier').value.trim(),
              tracking_number: $('#fl-num').value.trim(),
              tracking_url: $('#fl-url').value.trim(),
              notifyCustomer: $('#fl-notify').checked
            })
          });
          toast('Fulfillment & tracking updated cleanly');
          closeModal();
          loadTab('orders');
        } catch (err) { toast(err.message); }
      };
    });
  }

  /* 5. SHOPIFY NATIVE CUSTOMERS ONLY (Zero Duplicate Local CRM) */
  function renderShopifyCustomers() {
    const data = state.shopifyCustomers;
    $('#ad-content').innerHTML = `
      <div class="ad-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
          <div>
            <h3 style="margin:0;">Shopify Native Customer Management (Single Source of Truth)</h3>
            <small style="color:#666;">Customer profiles, addresses, order history, tags, segments, and marketing consent are managed exclusively in Shopify &mdash; no separate duplicate CRM database exists.</small>
          </div>
          ${data.status?.customersAdminUrl
            ? `<a href="${esc(data.status.customersAdminUrl)}" target="_blank" rel="noopener" class="ad-btn">Open Shopify Customers &rarr;</a>`
            : `<button class="ad-btn ad-btn--out" onclick="window.__adTab('shopify')">Configure Shopify Connection</button>`}
        </div>
        ${!data.connected ? `
          <div style="background:#fef9e8;border:1px solid #e7d9b0;padding:16px;font-size:13.5px;color:#5c4813;">
            <strong>Shopify Store Not Configured on Server:</strong> Set <code>SHOPIFY_STORE_DOMAIN</code> and <code>SHOPIFY_ADMIN_ACCESS_TOKEN</code> (scopes: <code>read_customers, write_customers, read_orders</code>) to display live Shopify Customer profiles and open Shopify Admin Customers directly.
          </div>
        ` : `
          <p><strong>Active Shopify Segments:</strong> ${(data.segments || []).map((s) => `<span class="ad-pill">${esc(s.name)}</span>`).join(' ') || 'None yet'}</p>
          <table class="ad-table">
            <thead><tr><th>Customer</th><th>Phone</th><th>Orders / Spend</th><th>Shopify Tags</th><th>Email Consent</th></tr></thead>
            <tbody>
              ${(data.customers || []).map((c) => `<tr>
                <td><strong>${esc(c.firstName || '')} ${esc(c.lastName || '')}</strong><div style="font-size:12px;color:#666;">${esc(c.email)}</div></td>
                <td>${esc(c.phone || '—')}</td>
                <td>${esc(c.numberOfOrders)} order(s)<div style="font-size:12px;color:#666;">${esc(c.amountSpent?.currencyCode || 'PKR')} ${esc(c.amountSpent?.amount || '0')}</div></td>
                <td>${(c.tags || []).map((t) => `<span class="ad-pill">${esc(t)}</span>`).join(' ')}</td>
                <td><span class="ad-pill">${esc(c.emailMarketingConsent?.marketingState || 'NOT_SUBSCRIBED')}</span></td>
              </tr>`).join('')}
            </tbody>
          </table>
        `}
      </div>
    `;
  }

  /* 6. VISUAL HOMEPAGE BUILDER */
  function renderHomepageBuilder() {
    const draft = state.homepage.draft;
    const order = draft.order || [];
    $('#ad-content').innerHTML = `
      <div class="ad-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:18px;">
          <div>
            <h3 style="margin:0;">Homepage Section &amp; Carousel Builder</h3>
            <small style="color:#666;">Reorder sections, edit Hero Slideshow &amp; Banners, preview draft, or publish live.</small>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <a href="/?preview_draft=1" target="_blank" class="ad-btn ad-btn--out">Preview Draft</a>
            <button class="ad-btn ad-btn--out" id="hp-save-draft">Save Draft</button>
            <button class="ad-btn" id="hp-publish">Publish Live</button>
          </div>
        </div>
        <div style="display:grid;gap:12px;">
          ${order.map((key, idx) => {
            const sec = draft.sections[key];
            if (!sec) return '';
            return `<div style="border:1px solid var(--ad-border);padding:14px;background:#faf9f6;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                <div><strong>${esc(key)}</strong> <span class="ad-pill">${esc(sec.type)}</span></div>
                <div style="display:flex;gap:6px;">
                  <button class="ad-btn ad-btn--out ad-btn--sm" data-hp-up="${idx}" ${idx===0?'disabled':''}>&uarr;</button>
                  <button class="ad-btn ad-btn--out ad-btn--sm" data-hp-dn="${idx}" ${idx===order.length-1?'disabled':''}>&darr;</button>
                  <button class="ad-btn ad-btn--out ad-btn--sm" data-hp-edit="${esc(key)}">Edit Content &amp; Images</button>
                </div>
              </div>
            </div>`;
          }).join('')}
        </div>
      </div>
    `;
    $$('[data-hp-up]').forEach((b) => b.onclick = () => {
      const i = Number(b.dataset.hpUp);
      [order[i - 1], order[i]] = [order[i], order[i - 1]];
      renderHomepageBuilder();
    });
    $$('[data-hp-dn]').forEach((b) => b.onclick = () => {
      const i = Number(b.dataset.hpDn);
      [order[i + 1], order[i]] = [order[i], order[i + 1]];
      renderHomepageBuilder();
    });
    $$('[data-hp-edit]').forEach((b) => b.onclick = () => {
      const key = b.dataset.hpEdit;
      const sec = draft.sections[key];
      openModal(`
        <h2 style="margin-top:0;">Edit Section: ${esc(key)}</h2>
        <div class="ad-field"><label>Section Settings JSON</label><textarea id="hp-sec-json" rows="12" style="font-family:monospace;font-size:12px;">${esc(JSON.stringify(sec, null, 2))}</textarea></div>
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button class="ad-btn ad-btn--out" onclick="document.getElementById('ad-modal-wrap').classList.remove('is-open')">Cancel</button>
          <button class="ad-btn" id="hp-sec-apply">Apply Section Changes</button>
        </div>
      `);
      $('#hp-sec-apply').onclick = () => {
        try {
          draft.sections[key] = JSON.parse($('#hp-sec-json').value);
          closeModal();
          renderHomepageBuilder();
          toast('Section updated in draft');
        } catch (e) { toast('Invalid JSON: ' + e.message); }
      };
    });
    $('#hp-save-draft').onclick = async () => {
      await api('/api/admin/config/homepage', { method: 'POST', body: JSON.stringify({ draft, publish: false }) });
      toast('Homepage draft saved');
    };
    $('#hp-publish').onclick = async () => {
      await api('/api/admin/config/homepage', { method: 'POST', body: JSON.stringify({ draft, publish: true }) });
      toast('Homepage published live!');
    };
  }

  /* 7A. SIZE CHARTS MANAGER */
  function renderSizeCharts() {
    $('#ad-content').innerHTML = `
      <div class="ad-card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-wrap:wrap;gap:10px;">
          <div>
            <h3 style="margin:0;">Category &amp; Product Size Charts</h3>
            <small style="color:#666;">Assign charts to collections/categories (applied automatically to products) or override per product in the Product Editor. All active charts also publish dynamically on <a href="/pages/size-guide" target="_blank">/pages/size-guide</a>.</small>
          </div>
          <button class="ad-btn" id="new-sc-btn">+ Add Size Chart</button>
        </div>
        <table class="ad-table">
          <thead><tr><th>Code</th><th>Title</th><th>Category</th><th>Unit</th><th>Size Labels</th><th>Assigned Collections</th><th>Actions</th></tr></thead>
          <tbody>
            ${state.sizeCharts.map((sc) => `<tr>
              <td><code>${esc(sc.code)}</code></td>
              <td><strong>${esc(sc.title)}</strong></td>
              <td>${esc(sc.category)}</td>
              <td>${esc(sc.unit)}</td>
              <td>${esc((sc.size_labels || []).join(', '))}</td>
              <td style="font-size:12px;">${esc((sc.assigned_collections || []).join(', ') || 'Manual Product Assignment Only')}</td>
              <td>
                <div style="display:flex;gap:6px;">
                  <button class="ad-btn ad-btn--sm" data-edit-sc="${esc(sc.code)}">Edit</button>
                  <button class="ad-btn ad-btn--danger ad-btn--sm" data-del-sc="${esc(sc.code)}">Delete</button>
                </div>
              </td>
            </tr>`).join('') || '<tr><td colspan="7" style="color:#666;">No size charts configured yet.</td></tr>'}
          </tbody>
        </table>
      </div>
    `;
    $('#new-sc-btn').onclick = () => openSizeChartModal(null);
    $$('[data-edit-sc]').forEach((b) => b.onclick = () => openSizeChartModal(state.sizeCharts.find((x) => x.code === b.dataset.editSc)));
    $$('[data-del-sc]').forEach((b) => b.onclick = async () => {
      if (!confirm(`Delete size chart ${b.dataset.delSc}?`)) return;
      await api(`/api/admin/size-charts/${encodeURIComponent(b.dataset.delSc)}`, { method: 'DELETE' });
      toast('Size chart deleted');
      loadTab('size-charts');
    });
  }

  function openSizeChartModal(existing) {
    const sc = existing ? JSON.parse(JSON.stringify(existing)) : {
      code: '', title: '', category: 'Ready to Wear', unit: 'Inches',
      tolerance_note: 'Allow +/- 0.5 inch tailoring tolerance.',
      fitting_instructions: '', guide_image: '',
      size_labels: ['XS', 'S', 'M', 'L', 'XL'],
      tables: [{ heading: 'Garment Measurements', rows: [{ label: 'Chest', values: ['18.5', '19.5', '21.0', '22.5', '24.0'] }] }],
      assigned_collections: [], sort_order: state.sizeCharts.length + 1
    };

    const draw = () => {
      openModal(`
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
          <h2 style="margin:0;">${existing ? 'Edit Size Chart: ' + esc(sc.code) : 'New Size Chart'}</h2>
          <button class="ad-btn ad-btn--out ad-btn--sm" id="sc-close">Close</button>
        </div>
        <div class="ad-grid-2">
          <div class="ad-field"><label>Chart Code (e.g. NT-RTW-COORDS)</label><input id="sc-code" value="${esc(sc.code)}" ${existing ? 'readonly' : ''}></div>
          <div class="ad-field"><label>Title</label><input id="sc-title" value="${esc(sc.title)}"></div>
          <div class="ad-field"><label>Category</label><input id="sc-cat" value="${esc(sc.category)}"></div>
          <div class="ad-field"><label>Unit</label><select id="sc-unit"><option value="Inches" ${sc.unit==='Inches'?'selected':''}>Inches</option><option value="cm" ${sc.unit==='cm'?'selected':''}>cm</option></select></div>
        </div>
        <div class="ad-field"><label>Size Labels (comma-separated, e.g. XS, S, M, L, XL)</label><input id="sc-labels" value="${esc((sc.size_labels || []).join(', '))}"></div>
        <div class="ad-field"><label>Assigned Collection Handles (comma-separated)</label><input id="sc-colls" value="${esc((sc.assigned_collections || []).join(', '))}" placeholder="ready-to-wear, essentials"></div>
        <div class="ad-field"><label>Measurement Guide Image URL (optional)</label>
          <div style="display:flex;gap:8px;"><input id="sc-img" value="${esc(sc.guide_image || '')}" placeholder="/assets/..." style="flex:1;"><label class="ad-btn ad-btn--out ad-btn--sm" style="cursor:pointer;">Upload <input type="file" id="sc-up" accept="image/png,image/jpeg,image/webp,image/gif" hidden></label></div>
        </div>
        <div class="ad-field"><label>Tolerance Note</label><input id="sc-tol" value="${esc(sc.tolerance_note || '')}"></div>
        <div class="ad-field"><label>Fitting Instructions</label><textarea id="sc-fit" rows="2">${esc(sc.fitting_instructions || '')}</textarea></div>

        <div style="display:flex;justify-content:space-between;align-items:center;margin:12px 0 8px;">
          <strong>Measurement Tables (${(sc.tables || []).length})</strong>
          <button type="button" class="ad-btn ad-btn--out ad-btn--sm" id="sc-add-tbl">+ Add Measurement Group</button>
        </div>
        <div style="display:grid;gap:12px;">
          ${(sc.tables || []).map((t, ti) => `
            <div style="border:1px solid #ddd;padding:12px;background:#faf9f6;">
              <div style="display:flex;gap:8px;margin-bottom:8px;">
                <input data-sct-head="${ti}" value="${esc(t.heading || '')}" placeholder="Group Heading (e.g. Shirt Measurements)" style="flex:1;padding:6px;border:1px solid #ccc;font-weight:600;">
                <button type="button" class="ad-btn ad-btn--out ad-btn--sm" data-sct-addrow="${ti}">+ Add Row</button>
                <button type="button" class="ad-btn ad-btn--danger ad-btn--sm" data-sct-del="${ti}">&times;</button>
              </div>
              ${(t.rows || []).map((r, ri) => `
                <div style="display:flex;gap:6px;margin-bottom:6px;flex-wrap:wrap;">
                  <input data-scr-lbl="${ti}-${ri}" value="${esc(r.label || '')}" placeholder="Part (Chest)" style="width:140px;padding:5px;border:1px solid #ccc;">
                  <input data-scr-vals="${ti}-${ri}" value="${esc((r.values || []).join(', '))}" placeholder="Values matching size columns" style="flex:1;min-width:180px;padding:5px;border:1px solid #ccc;">
                  <button type="button" class="ad-btn ad-btn--danger ad-btn--sm" data-scr-del="${ti}-${ri}">&times;</button>
                </div>`).join('')}
            </div>`).join('')}
        </div>
        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:16px;">
          <button type="button" class="ad-btn" id="sc-save">Save Size Chart</button>
        </div>
      `);

      const collect = () => {
        sc.code = $('#sc-code').value.trim().toUpperCase();
        sc.title = $('#sc-title').value.trim();
        sc.category = $('#sc-cat').value.trim();
        sc.unit = $('#sc-unit').value;
        sc.size_labels = $('#sc-labels').value.split(',').map((s) => s.trim()).filter(Boolean);
        sc.assigned_collections = $('#sc-colls').value.split(',').map((s) => s.trim()).filter(Boolean);
        sc.guide_image = $('#sc-img').value.trim();
        sc.tolerance_note = $('#sc-tol').value.trim();
        sc.fitting_instructions = $('#sc-fit').value.trim();
        (sc.tables || []).forEach((t, ti) => {
          t.heading = $(`[data-sct-head="${ti}"]`)?.value || t.heading;
          (t.rows || []).forEach((r, ri) => {
            r.label = $(`[data-scr-lbl="${ti}-${ri}"]`)?.value || r.label;
            r.values = ($(`[data-scr-vals="${ti}-${ri}"]`)?.value || '').split(',').map((x) => x.trim());
          });
        });
      };

      $('#sc-close').onclick = closeModal;
      $('#sc-up').onchange = async (e) => {
        const f = e.target.files[0];
        if (!f) return;
        collect();
        const fd = new FormData();
        fd.append('file', f);
        fd.append('category', 'banner');
        const r = await api('/api/admin/media/upload', { method: 'POST', body: fd });
        sc.guide_image = r.media.url;
        draw();
      };
      $('#sc-add-tbl').onclick = () => {
        collect();
        sc.tables.push({ heading: 'New Measurements', rows: [{ label: 'Length', values: sc.size_labels.map(() => '—') }] });
        draw();
      };
      $$('[data-sct-del]').forEach((b) => b.onclick = () => { collect(); sc.tables.splice(Number(b.dataset.sctDel), 1); draw(); });
      $$('[data-sct-addrow]').forEach((b) => b.onclick = () => {
        collect();
        sc.tables[Number(b.dataset.sctAddrow)].rows.push({ label: 'Measurement', values: sc.size_labels.map(() => '—') });
        draw();
      });
      $$('[data-scr-del]').forEach((b) => b.onclick = () => {
        collect();
        const [ti, ri] = b.dataset.scrDel.split('-').map(Number);
        sc.tables[ti].rows.splice(ri, 1);
        draw();
      });
      $('#sc-save').onclick = async () => {
        collect();
        try {
          await api('/api/admin/size-charts', { method: 'POST', body: JSON.stringify(sc) });
          toast('Size Chart saved live!');
          closeModal();
          loadTab('size-charts');
        } catch (err) { toast(err.message); }
      };
    };
    draw();
  }

  /* 7B. CATEGORIZED FAQS MANAGER */
  function renderFaqs() {
    $('#ad-content').innerHTML = `
      <div class="ad-card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-wrap:wrap;gap:10px;">
          <div>
            <h3 style="margin:0;">Categorized FAQs &amp; Live Policy Sync</h3>
            <small style="color:#666;">Live tokens (e.g. <code>{{LOCAL_DELIVERY_WINDOW}}</code>, <code>{{DOMESTIC_SHIPPING_FEE}}</code>, <code>{{INTL_SHIPPING_FEE}}</code>, <code>{{COD_MAX_PKR}}</code>, <code>{{EXCHANGE_WINDOW_DAYS}}</code>) update automatically when store rules change.</small>
          </div>
          <button class="ad-btn" id="new-faq-btn">+ Add FAQ</button>
        </div>
        <table class="ad-table">
          <thead><tr><th>Order</th><th>Category</th><th>Question</th><th>Show on PDP</th><th>Actions</th></tr></thead>
          <tbody>
            ${state.faqs.map((f, idx) => `<tr>
              <td style="white-space:nowrap;">
                <button class="ad-btn ad-btn--out ad-btn--sm" data-faq-up="${f.id}" ${idx===0?'disabled':''}>&uarr;</button>
                <button class="ad-btn ad-btn--out ad-btn--sm" data-faq-dn="${f.id}" ${idx===state.faqs.length-1?'disabled':''}>&darr;</button>
              </td>
              <td><span class="ad-pill">${esc(f.category)}</span></td>
              <td><strong>${esc(f.question)}</strong><div style="font-size:12px;color:#666;margin-top:3px;">${esc(f.answer.slice(0, 120))}${f.answer.length > 120 ? '...' : ''}</div></td>
              <td>${f.show_on_pdp ? '<span class="ad-pill ad-pill--ok">Yes</span>' : 'FAQ Page Only'}</td>
              <td style="white-space:nowrap;">
                <button class="ad-btn ad-btn--sm" data-edit-faq="${f.id}">Edit</button>
                <button class="ad-btn ad-btn--danger ad-btn--sm" data-del-faq="${f.id}">Delete</button>
              </td>
            </tr>`).join('') || '<tr><td colspan="5" style="color:#666;">No FAQs added yet.</td></tr>'}
          </tbody>
        </table>
      </div>
    `;
    $('#new-faq-btn').onclick = () => openFaqModal(null);
    $$('[data-edit-faq]').forEach((b) => b.onclick = () => openFaqModal(state.faqs.find((x) => x.id === Number(b.dataset.editFaq))));
    $$('[data-faq-up]').forEach((b) => b.onclick = async () => { await api(`/api/admin/faqs/${b.dataset.faqUp}/reorder`, { method: 'POST', body: JSON.stringify({ direction: -1 }) }); loadTab('faqs'); });
    $$('[data-faq-dn]').forEach((b) => b.onclick = async () => { await api(`/api/admin/faqs/${b.dataset.faqDn}/reorder`, { method: 'POST', body: JSON.stringify({ direction: 1 }) }); loadTab('faqs'); });
    $$('[data-del-faq]').forEach((b) => b.onclick = async () => {
      if (!confirm('Delete this FAQ entry?')) return;
      await api(`/api/admin/faqs/${b.dataset.delFaq}`, { method: 'DELETE' });
      toast('FAQ removed');
      loadTab('faqs');
    });
  }

  function openFaqModal(existing) {
    const f = existing ? { ...existing } : { category: 'Orders', question: '', answer: '', show_on_pdp: 0, visible: 1 };
    const cats = ['Orders', 'Delivery', 'Payments', 'Size Guide', 'Returns', 'Exchanges'];
    openModal(`
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
        <h2 style="margin:0;">${existing ? 'Edit FAQ' : 'Add FAQ Entry'}</h2>
        <button class="ad-btn ad-btn--out ad-btn--sm" id="fq-close">Close</button>
      </div>
      <div class="ad-field"><label>Category</label><select id="fq-cat">${cats.map((c) => `<option value="${c}" ${f.category===c?'selected':''}>${c}</option>`).join('')}</select></div>
      <div class="ad-field"><label>Question</label><input id="fq-q" value="${esc(f.question)}"></div>
      <div class="ad-field"><label>Answer (supports sync tokens like {{LOCAL_DELIVERY_WINDOW}}, {{DOMESTIC_SHIPPING_FEE}}, {{EXCHANGE_WINDOW_DAYS}})</label><textarea id="fq-a" rows="4">${esc(f.answer)}</textarea></div>
      <label style="display:flex;align-items:center;gap:8px;margin-bottom:16px;"><input type="checkbox" id="fq-pdp" ${f.show_on_pdp ? 'checked' : ''}> Highlight in Product Page &ldquo;Delivery, Returns &amp; Payment FAQs&rdquo; accordion</label>
      <div style="display:flex;justify-content:flex-end;"><button class="ad-btn" id="fq-save">Save FAQ</button></div>
    `);
    $('#fq-close').onclick = closeModal;
    $('#fq-save').onclick = async () => {
      try {
        await api('/api/admin/faqs', {
          method: 'POST',
          body: JSON.stringify({
            id: f.id || undefined,
            category: $('#fq-cat').value,
            question: $('#fq-q').value.trim(),
            answer: $('#fq-a').value.trim(),
            show_on_pdp: $('#fq-pdp').checked
          })
        });
        toast('FAQ saved live!');
        closeModal();
        loadTab('faqs');
      } catch (err) { toast(err.message); }
    };
  }

  /* 7. PAGES & LEGAL POLICY APPROVAL */
  function renderPages() {
    const pendingReview = state.pages.filter((p) => p.status === 'review_required');
    $('#ad-content').innerHTML = `
      ${pendingReview.length ? `
        <div class="ad-card" style="margin-bottom:16px;border-color:#f59e0b;background:#fffbeb;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
            <div>
              <strong style="color:#92400e;">Contractual Policy Updates Pending Owner Review (${pendingReview.map((x) => x.title).join(', ')})</strong>
              <div style="font-size:12.5px;color:#78350f;margin-top:4px;">Business rule changes were staged into policy drafts and last-reviewed dates were updated without silently overwriting published legal text. Review drafts below or approve all synced changes now.</div>
            </div>
            <button class="ad-btn" id="approve-all-policies">Approve &amp; Publish Synced Policies</button>
          </div>
        </div>` : ''}
      <div class="ad-card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
          <h3 style="margin:0;">Website Pages &amp; Legal Policies</h3>
          <button class="ad-btn" id="new-page-btn">+ Create New Page</button>
        </div>
        <table class="ad-table">
          <thead><tr><th>Page</th><th>Handle / URL</th><th>Effective / Last Reviewed</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>
            ${state.pages.map((p) => `<tr>
              <td><strong>${esc(p.title)}</strong></td>
              <td><code>/pages/${esc(p.handle)}</code></td>
              <td>${esc(p.last_updated || p.updated_at.slice(0, 10))}</td>
              <td><span class="ad-pill ${p.status === 'published' ? 'ad-pill--ok' : 'ad-pill--warn'}">${esc(p.status === 'review_required' ? 'REVIEW REQUIRED' : p.status)}</span></td>
              <td>
                <div style="display:flex;gap:6px;">
                  <button class="ad-btn ad-btn--sm" data-edit-page="${esc(p.handle)}">Edit &amp; Revisions</button>
                  <a class="ad-btn ad-btn--out ad-btn--sm" href="/pages/${esc(p.handle)}" target="_blank">View Live</a>
                </div>
              </td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
    `;
    $('#approve-all-policies')?.addEventListener('click', async () => {
      await api('/api/admin/policies/approve-synced', { method: 'POST', body: JSON.stringify({}) });
      toast('Synced legal policies reviewed & published live!');
      loadTab('pages');
    });
    $('#new-page-btn').onclick = () => openPageEditor(null);
    $$('[data-edit-page]').forEach((b) => b.onclick = () => openPageEditor(b.dataset.editPage));
  }

  async function openPageEditor(handle) {
    let pg = handle ? state.pages.find((x) => x.handle === handle) : {
      handle: '', title: '', effective_date: new Date().toISOString().slice(0, 10), last_updated: new Date().toISOString().slice(0, 10),
      draft: { intro: '', sections: [{ id: 'sec-1', heading: 'Overview', body: '<p>Write section details here.</p>' }] }
    };
    let revisions = [];
    if (handle) {
      const r = await api(`/api/admin/pages/${handle}/revisions`);
      revisions = r.revisions || [];
    }
    const content = JSON.parse(JSON.stringify(pg.draft));

    const draw = () => {
      openModal(`
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
          <h2 style="margin:0;">${handle ? 'Edit Page: ' + esc(pg.title) : 'New Page'}</h2>
          <button class="ad-btn ad-btn--out ad-btn--sm" id="pg-close">Close</button>
        </div>
        <div class="ad-grid-2">
          <div class="ad-field"><label>Page Title</label><input id="pg-title" value="${esc(pg.title)}"></div>
          <div class="ad-field"><label>Handle</label><input id="pg-handle" value="${esc(pg.handle)}" ${handle ? 'readonly' : ''}></div>
          <div class="ad-field"><label>Effective Date</label><input type="date" id="pg-eff" value="${esc(pg.effective_date || '')}"></div>
          <div class="ad-field"><label>Last Updated Date</label><input type="date" id="pg-upd" value="${esc(pg.last_updated || new Date().toISOString().slice(0, 10))}"></div>
        </div>
        <div class="ad-field"><label>Introductory Summary</label><textarea id="pg-intro" rows="2">${esc(content.intro || '')}</textarea></div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin:14px 0 8px;">
          <strong>Structured Content Sections</strong>
          <button type="button" class="ad-btn ad-btn--out ad-btn--sm" id="pg-add-sec">+ Add Section</button>
        </div>
        <div id="pg-secs" style="display:grid;gap:12px;">
          ${(content.sections || []).map((s, i) => `
            <div style="border:1px solid #ddd;padding:12px;background:#faf9f6;">
              <div style="display:flex;gap:8px;margin-bottom:8px;">
                <input data-ps-head="${i}" value="${esc(s.heading)}" placeholder="Section Heading" style="flex:1;padding:7px;border:1px solid #ccc;font-weight:600;">
                <button type="button" class="ad-btn ad-btn--danger ad-btn--sm" data-ps-del="${i}">Remove</button>
              </div>
              <textarea data-ps-body="${i}" rows="4" style="width:100%;padding:8px;border:1px solid #ccc;font-family:monospace;font-size:12.5px;">${esc(s.body)}</textarea>
            </div>`).join('')}
        </div>
        ${revisions.length ? `<div style="margin-top:16px;"><strong>Revision History (${revisions.length})</strong><div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;">
          ${revisions.slice(0, 6).map((rv) => `<button type="button" class="ad-btn ad-btn--out ad-btn--sm" data-restore-rev="${rv.id}">Restore ${esc(rv.created_at.slice(0, 16).replace('T', ' '))}</button>`).join('')}
        </div></div>` : ''}
        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:18px;">
          <button type="button" class="ad-btn ad-btn--out" id="pg-save-draft">Save Draft</button>
          <button type="button" class="ad-btn" id="pg-publish">Publish Live</button>
        </div>
      `);

      const collect = () => {
        pg.title = $('#pg-title').value.trim();
        pg.handle = $('#pg-handle').value.trim();
        pg.effective_date = $('#pg-eff').value;
        pg.last_updated = $('#pg-upd').value;
        content.intro = $('#pg-intro').value;
        content.sections.forEach((s, i) => {
          s.heading = $(`[data-ps-head="${i}"]`)?.value || s.heading;
          s.body = $(`[data-ps-body="${i}"]`)?.value || s.body;
        });
      };

      $('#pg-close').onclick = closeModal;
      $('#pg-add-sec').onclick = () => {
        collect();
        content.sections.push({ id: `sec-${Date.now()}`, heading: 'New Section', body: '<p></p>' });
        draw();
      };
      $$('[data-ps-del]').forEach((b) => b.onclick = () => {
        collect();
        content.sections.splice(Number(b.dataset.psDel), 1);
        draw();
      });
      $$('[data-restore-rev]').forEach((b) => b.onclick = async () => {
        await api(`/api/admin/pages/${pg.handle}/restore/${b.dataset.restoreRev}`, { method: 'POST' });
        toast('Revision restored');
        closeModal();
        loadTab('pages');
      });
      const save = async (publish) => {
        collect();
        await api('/api/admin/pages', { method: 'POST', body: JSON.stringify({ ...pg, content, publish }) });
        toast(publish ? 'Page published live!' : 'Draft saved');
        closeModal();
        loadTab('pages');
      };
      $('#pg-save-draft').onclick = () => save(false);
      $('#pg-publish').onclick = () => save(true);
    };
    draw();
  }

  /* 8. NAVIGATION BUILDER */
  function renderNavigation() {
    const nav = state.navigation.draft;
    $('#ad-content').innerHTML = `
      <div class="ad-card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
          <h3 style="margin:0;">Navigation Menus (main-menu, footer-about, footer-info)</h3>
          <button class="ad-btn" id="nav-publish">Save &amp; Publish Menus</button>
        </div>
        <div class="ad-field"><label>Menu Structure JSON</label><textarea id="nav-json" rows="22" style="font-family:monospace;font-size:12.5px;">${esc(JSON.stringify(nav, null, 2))}</textarea></div>
      </div>
    `;
    $('#nav-publish').onclick = async () => {
      try {
        const parsed = JSON.parse($('#nav-json').value);
        await api('/api/admin/config/navigation', { method: 'POST', body: JSON.stringify({ draft: parsed, publish: true }) });
        toast('Navigation published live');
      } catch (e) { toast('Invalid JSON: ' + e.message); }
    };
  }

  /* 9. MEDIA LIBRARY */
  function renderMedia(cat = 'all') {
    const list = cat === 'all' ? state.media : state.media.filter((m) => m.category === cat);
    $('#ad-content').innerHTML = `
      <div class="ad-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:16px;">
          <select id="med-cat" style="padding:8px 12px;border:1px solid #d4d0c7;">
            <option value="all" ${cat==='all'?'selected':''}>All Media (${state.media.length})</option>
            <option value="product" ${cat==='product'?'selected':''}>Products</option>
            <option value="banner" ${cat==='banner'?'selected':''}>Banners</option>
            <option value="brand" ${cat==='brand'?'selected':''}>Brand &amp; Logos</option>
            <option value="fabric" ${cat==='fabric'?'selected':''}>Fabrics</option>
          </select>
          <label class="ad-btn" style="cursor:pointer;">+ Upload Validated Image <input type="file" id="med-upload" accept="image/png,image/jpeg,image/webp,image/gif" hidden></label>
        </div>
        <div class="ad-gallery-grid">
          ${list.map((m) => `
            <div class="ad-media-tile">
              <img src="${esc(m.url)}" alt="${esc(m.alt_text || m.filename)}">
              <strong style="font-size:11.5px;word-break:break-all;">${esc(m.filename)}</strong>
              <small style="color:#666;">${m.width}x${m.height} &bull; ${m.format} &bull; ${(m.bytes / 1024).toFixed(0)}KB</small>
              <button type="button" class="ad-btn ad-btn--danger ad-btn--sm" data-del-media="${m.id}">Delete</button>
            </div>`).join('')}
        </div>
      </div>
    `;
    $('#med-cat').onchange = (e) => renderMedia(e.target.value);
    $('#med-upload').onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      const fd = new FormData();
      fd.append('file', f);
      fd.append('category', cat === 'all' ? 'product' : cat);
      try {
        await api('/api/admin/media/upload', { method: 'POST', body: fd });
        toast('Image passed magic-byte inspection & uploaded');
        loadTab('media');
      } catch (err) { toast(err.message); }
    };
    $$('[data-del-media]').forEach((b) => b.onclick = async () => {
      try {
        await api(`/api/admin/media/${b.dataset.delMedia}`, { method: 'DELETE' });
        toast('Media removed');
        loadTab('media');
      } catch (err) { toast(err.message); }
    });
  }

  /* 10. REVIEWS MODERATION & 11. BRAND IDENTITY, WHATSAPP SUPPORT & SOCIALS */
  function renderReviews() {
    const revs = state.reviews || [];
    const pendingCount = revs.filter((r) => r.status === 'pending').length;
    $('#ad-content').innerHTML = `
      <div class="ad-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
          <div>
            <h3 style="margin:0;">Customer Reviews &amp; Storefront Moderation</h3>
            <small style="color:#666;">New customer reviews enter in <strong>pending</strong> status and only appear publicly once approved. Verified Buyer badges are strictly derived from real matching order history.</small>
          </div>
          <span class="ad-pill ${pendingCount ? 'ad-pill--warn' : 'ad-pill--ok'}">${pendingCount} Pending</span>
        </div>
        <table class="ad-table">
          <thead><tr><th>Date</th><th>Scope / Product</th><th>Customer</th><th>Rating</th><th>Review</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>
            ${revs.length ? revs.map((r) => `<tr>
              <td>${esc((r.created_at || '').slice(0, 10))}</td>
              <td>${r.product_handle ? `<code>${esc(r.product_handle)}</code>` : '<strong>Homepage / General</strong>'}</td>
              <td><strong>${esc(r.author_name)}</strong><div style="font-size:11px;color:#666;">${esc(r.author_email)}</div>${r.verified_purchase ? '<span class="ad-pill ad-pill--ok" style="font-size:10px;">Verified Buyer</span>' : ''}</td>
              <td>${r.rating} / 5</td>
              <td style="max-width:300px;">${r.title ? `<strong>${esc(r.title)}</strong><br>` : ''}<span style="font-size:12.5px;color:#444;">${esc(r.body)}</span></td>
              <td><span class="ad-pill ${r.status === 'approved' ? 'ad-pill--ok' : (r.status === 'rejected' ? 'ad-pill--bad' : 'ad-pill--warn')}">${esc(r.status)}</span></td>
              <td style="white-space:nowrap;">
                ${r.status !== 'approved' ? `<button class="ad-btn ad-btn--sm" data-rev-mod="${r.id}" data-rev-st="approved">Approve</button>` : ''}
                ${r.status !== 'rejected' ? `<button class="ad-btn ad-btn--out ad-btn--sm" data-rev-mod="${r.id}" data-rev-st="rejected">Reject</button>` : ''}
                <button class="ad-btn ad-btn--danger ad-btn--sm" data-rev-del="${r.id}">Delete</button>
              </td>
            </tr>`).join('') : '<tr><td colspan="7" style="text-align:center;color:#666;padding:24px;">No customer reviews submitted yet.</td></tr>'}
          </tbody>
        </table>
      </div>
    `;
    $$('[data-rev-mod]').forEach((b) => b.onclick = async () => {
      await api(`/api/admin/reviews/${b.dataset.revMod}/moderate`, {
        method: 'POST', body: JSON.stringify({ status: b.dataset.revSt })
      });
      toast(`Review marked ${b.dataset.revSt}`);
      loadTab('reviews');
    });
    $$('[data-rev-del]').forEach((b) => b.onclick = async () => {
      if (!confirm('Permanently delete this review?')) return;
      await api(`/api/admin/reviews/${b.dataset.revDel}`, { method: 'DELETE' });
      toast('Review deleted');
      loadTab('reviews');
    });
  }

  function renderBrand() {
    const b = state.brand.draft;
    const igHandle = String(b.instagram_username || '').replace(/^@/, '') || (b.instagram_url ? String(b.instagram_url).replace(/^https?:\/\/(www\.)?instagram\.com\/([^/?#]+).*$/i, '$2') : '');
    const generatedIgUrl = igHandle ? `https://www.instagram.com/${igHandle}/` : '';
    $('#ad-content').innerHTML = `
      <div class="ad-card">
        <h3 style="margin-top:0;">Official Brand Identity, Website Title &amp; Social Profiles</h3>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin-bottom:18px;">
          <div style="border:1px solid #ddd;padding:14px;background:#fff;text-align:center;">
            <small style="display:block;margin-bottom:8px;color:#666;">Dark Logo (White Header &amp; Footer)</small>
            <img src="${esc(b.logo_dark)}" alt="" style="height:56px;margin:0 auto;">
          </div>
          <div style="border:1px solid #333;padding:14px;background:#140508;text-align:center;">
            <small style="display:block;margin-bottom:8px;color:#e2be67;">Light Logo (Transparent Hero Header)</small>
            <img src="${esc(b.logo_light)}" alt="" style="height:56px;margin:0 auto;">
          </div>
          <div style="border:1px solid #ddd;padding:14px;background:#fef9e8;text-align:center;">
            <small style="display:block;margin-bottom:8px;color:#666;">Official Gold Crest Favicon</small>
            <img src="${esc(b.favicon)}" alt="" style="height:56px;margin:0 auto;">
          </div>
        </div>

        <div class="ad-grid-2">
          <div class="ad-field"><label>Business / Brand Name</label><input id="br-name" value="${esc(b.brand_name)}"></div>
          <div class="ad-field"><label>Website / Store Name</label><input id="br-site" value="${esc(b.website_name || b.brand_name)}"></div>
          <div class="ad-field"><label>Tagline</label><input id="br-tag" value="${esc(b.tagline)}"></div>
          <div class="ad-field"><label>Footer Concise Brand Intro (1&ndash;2 sentences)</label><input id="br-footer-about" value="${esc(b.footer_about_text || '')}"></div>
          <div class="ad-field"><label>Support Email</label><input id="br-em" value="${esc(b.email)}"></div>
          <div class="ad-field"><label>Calls Number</label><input id="br-ph" value="${esc(b.phone_calls)}"></div>
          <div class="ad-field"><label>Studio Address</label><input id="br-addr" value="${esc(b.address)}"></div>
          <div class="ad-field"><label>WhatsApp Support Number (digits, no +)</label><input id="br-wa" value="${esc(b.whatsapp)}"></div>
          <div class="ad-field"><label>WhatsApp Button Label</label><input id="br-walbl" value="${esc(b.whatsapp_label || 'Chat with us')}"></div>
          <div class="ad-field"><label>Light Logo URL</label><input id="br-ll" value="${esc(b.logo_light)}"></div>
          <div class="ad-field"><label>Dark Logo URL</label><input id="br-ld" value="${esc(b.logo_dark)}"></div>
        </div>
        <div style="margin-bottom:16px;display:flex;gap:18px;flex-wrap:wrap;">
          <label><input type="checkbox" id="br-wa-on" ${b.enable_whatsapp_button !== false ? 'checked' : ''}> Display WhatsApp "Chat with us" support button</label>
          <label><input type="checkbox" id="br-cust-on" ${b.enable_customer_accounts !== false ? 'checked' : ''}> Enable Customer Registration &amp; Login (/account)</label>
          <label><input type="checkbox" id="br-cust-ver" ${b.require_email_verification !== false ? 'checked' : ''}> Show Shopify Email Verification / Password Reset Prompts</label>
        </div>

        <h4 style="margin:18px 0 8px;">Store &amp; Owner Social Profiles (blank URLs stay hidden on storefront)</h4>
        <div class="ad-grid-2">
          <div class="ad-field"><label>Owner Instagram Username (without @)</label><input id="br-ig-user" value="${esc(igHandle)}" placeholder="e.g. needletouch.pk"></div>
          <div class="ad-field"><label>Owner Instagram URL (generated automatically from username)</label><input type="url" id="br-ig" value="${esc(generatedIgUrl)}" readonly style="background:#f8f8f8;color:#555;" placeholder="https://www.instagram.com/yourhandle/"></div>
          <div class="ad-field"><label>Facebook URL (https://...)</label><input type="url" id="br-fb" value="${esc(b.facebook_url || '')}" placeholder="https://facebook.com/yourpage"></div>
          <div class="ad-field"><label>TikTok URL (https://...)</label><input type="url" id="br-tt" value="${esc(b.tiktok_url || '')}" placeholder="https://tiktok.com/@yourhandle"></div>
          <div class="ad-field"><label>Pinterest URL (https://...)</label><input type="url" id="br-pi" value="${esc(b.pinterest_url || '')}" placeholder="https://pinterest.com/yourbrand"></div>
          <div class="ad-field"><label>YouTube URL (https://...)</label><input type="url" id="br-yt" value="${esc(b.youtube_url || '')}" placeholder="https://youtube.com/@yourchannel"></div>
        </div>
        <p style="font-size:12px;color:#666;margin:4px 0 14px;">Permanent Developer Attribution in footer (<strong>Developed by Ali Hamza &middot; @itx._.mian.ali</strong>) is locked and never affected by Owner Instagram changes.</p>
        <button class="ad-btn" id="br-save">Save &amp; Publish Branding</button>
      </div>
    `;
    const igUserEl = $('#br-ig-user');
    const igUrlEl = $('#br-ig');
    igUserEl.oninput = () => {
      const clean = igUserEl.value.trim().replace(/^@/, '').replace(/[^a-zA-Z0-9._]/g, '');
      igUrlEl.value = clean ? `https://www.instagram.com/${clean}/` : '';
    };
    $('#br-save').onclick = async () => {
      const cleanIgUser = igUserEl.value.trim().replace(/^@/, '').replace(/[^a-zA-Z0-9._]/g, '');
      Object.assign(b, {
        brand_name: $('#br-name').value.trim(),
        website_name: $('#br-site').value.trim() || $('#br-name').value.trim(),
        tagline: $('#br-tag').value.trim(),
        footer_about_text: $('#br-footer-about').value.trim(),
        email: $('#br-em').value.trim(), enable_whatsapp_button: $('#br-wa-on').checked,
        enable_customer_accounts: $('#br-cust-on').checked,
        require_email_verification: $('#br-cust-ver').checked,
        whatsapp: $('#br-wa').value.trim(), whatsapp_label: $('#br-walbl').value.trim() || 'Chat with us',
        phone_calls: $('#br-ph').value.trim(), address: $('#br-addr').value.trim(),
        logo_light: $('#br-ll').value.trim(), logo_dark: $('#br-ld').value.trim(),
        instagram_username: cleanIgUser,
        instagram_url: cleanIgUser ? `https://www.instagram.com/${cleanIgUser}/` : '',
        facebook_url: $('#br-fb').value.trim(),
        tiktok_url: $('#br-tt').value.trim(), pinterest_url: $('#br-pi').value.trim(),
        youtube_url: $('#br-yt').value.trim()
      });
      delete b.developer_attribution;
      delete b.developer_instagram;
      delete b.developer_instagram_url;
      delete b.developer_instagram_username;
      try {
        await api('/api/admin/config/brand', { method: 'POST', body: JSON.stringify({ draft: b, publish: true }) });
        toast('Brand, Website Name, WhatsApp & Social settings published live!');
      } catch (err) { toast(err.message); }
    };
  }

  /* 11. SHIPPING, PAKISTAN PAYMENT GATEWAYS & SEO */
  function renderCommerceSettings(txnFilter = '') {
    const payState = state.payments || {};
    const sp = payState.shipping_payments || {};
    const secPresent = payState.secretsPresent || {};
    const ready = payState.providerReadiness || {};
    const jc = sp.jazzcash || {};
    const card = sp.card || {};
    const man = sp.manual_transfer || {};
    const seo = state.seo.draft;

    const badge = (status) => {
      if (status === 'active') return '<span class="ad-pill ad-pill--ok">ACTIVE / READY</span>';
      if (status === 'disabled') return '<span class="ad-pill">DISABLED</span>';
      return `<span class="ad-pill ad-pill--warn">${esc(String(status || 'unconfigured').toUpperCase().replace(/_/g, ' '))}</span>`;
    };

    $('#ad-content').innerHTML = `
      <div class="ad-card" style="margin-bottom:20px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px;">
          <div>
            <h3 style="margin:0;">Pakistan Payment Gateways, COD &amp; Shipping Rules</h3>
            <small style="color:#666;">Configure Cash on Delivery, JazzCash HMAC-SHA256 Gateway, Tokenized Card Handoff, and Optional Manual Bank/Wallet Transfer. Secrets stay strictly server-side (masked here).</small>
          </div>
          <button class="ad-btn" id="pay-save-all">Save &amp; Publish Payment Settings</button>
        </div>

        <div class="ad-grid-2" style="gap:18px;margin-top:14px;">
          <div style="border:1px solid var(--ad-border);padding:16px;background:#faf9f6;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
              <strong>1. Cash on Delivery (COD) &amp; Shipping</strong>
              ${badge(ready.cod)}
            </div>
            <label style="display:block;margin-bottom:10px;"><input type="checkbox" id="sp-cod-on" ${sp.cod_enabled !== false ? 'checked' : ''}> Enable Cash on Delivery (COD)</label>
            <div class="ad-field"><label>COD Display Label</label><input id="sp-cod-lbl" value="${esc(sp.cod_label || 'Cash on Delivery (COD)')}"></div>
            <div class="ad-grid-2">
              <div class="ad-field"><label>Domestic Shipping Fee (PKR)</label><input type="number" id="sp-fee" value="${sp.standard_shipping_fee ?? 150}"></div>
              <div class="ad-field"><label>International Shipping Fee (PKR)</label><input type="number" id="sp-intl-fee" value="${sp.international_shipping_fee ?? 3500}"></div>
              <div class="ad-field"><label>Free Domestic Shipping Threshold (PKR, 0 = off)</label><input type="number" id="sp-free-thresh" value="${sp.free_shipping_threshold_pkr ?? 0}"></div>
              <div class="ad-field"><label>COD Max Order Cap (PKR)</label><input type="number" id="sp-cod" value="${sp.cod_max_order_pkr ?? 30000}"></div>
            </div>
            <div class="ad-field"><label>COD Customer Instructions</label><input id="sp-cod-inst" value="${esc(sp.cod_instructions || '')}"></div>
            <label><input type="checkbox" id="sp-prepaid" ${sp.prepaid_free_shipping ? 'checked' : ''}> Free Shipping on Prepaid Online / Bank Orders</label>
            <p style="font-size:11.5px;color:#666;margin:8px 0 0;">Note: Standalone Checkout calculates shipping from these rules; on live Shopify stores, checkout charges follow <strong>Shopify Admin &rarr; Settings &rarr; Shipping and delivery</strong>.</p>
          </div>

          <div style="border:1px solid var(--ad-border);padding:16px;background:#faf9f6;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
              <strong>2. JazzCash Gateway (HMAC-SHA256)</strong>
              ${badge(ready.jazzcash)}
            </div>
            <label style="display:block;margin-bottom:10px;"><input type="checkbox" id="jc-on" ${jc.enabled ? 'checked' : ''}> Enable JazzCash Online Payment</label>
            <div class="ad-grid-2">
              <div class="ad-field"><label>Environment</label><select id="jc-mode"><option value="sandbox" ${jc.mode !== 'production' ? 'selected' : ''}>Sandbox (Testing)</option><option value="production" ${jc.mode === 'production' ? 'selected' : ''}>Production (Live)</option></select></div>
              <div class="ad-field"><label>Checkout Title</label><input id="jc-lbl" value="${esc(jc.display_name || 'JazzCash Mobile Wallet / Voucher / Card')}"></div>
            </div>
            <div class="ad-field"><label>Merchant ID ${jc.merchant_id ? `(Current: ${esc(jc.merchant_id)})` : ''}</label><input id="jc-mid" value="${esc(jc.merchant_id || '')}" placeholder="Enter Merchant ID"></div>
            <div class="ad-grid-2">
              <div class="ad-field"><label>Password ${secPresent.has_jazzcash_password ? '<span class="ad-pill ad-pill--ok">Saved</span>' : '<span class="ad-pill ad-pill--warn">Missing</span>'}</label><input type="password" id="jc-pass" placeholder="Leave blank to keep stored password"></div>
              <div class="ad-field"><label>Integrity Salt ${secPresent.has_jazzcash_integrity_salt ? '<span class="ad-pill ad-pill--ok">Saved</span>' : '<span class="ad-pill ad-pill--warn">Missing</span>'}</label><input type="password" id="jc-salt" placeholder="Leave blank to keep stored salt"></div>
            </div>
            <div class="ad-field"><label>Callback Return URL (optional override)</label><input id="jc-ret" value="${esc(jc.return_url || '')}" placeholder="https://yourdomain.pk/api/payments/jazzcash/callback"></div>
          </div>

          <div style="border:1px solid var(--ad-border);padding:16px;background:#faf9f6;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
              <strong>3. Debit / Credit Card (Tokenized Handoff)</strong>
              ${badge(ready.card)}
            </div>
            <label style="display:block;margin-bottom:10px;"><input type="checkbox" id="card-on" ${card.enabled ? 'checked' : ''}> Enable Debit / Credit Card (Visa / Mastercard)</label>
            <div class="ad-grid-2">
              <div class="ad-field"><label>Provider</label><select id="card-prov"><option value="shopify_native" ${card.provider === 'shopify_native' ? 'selected' : ''}>Shopify Native Checkout</option><option value="payfast_pk" ${card.provider === 'payfast_pk' ? 'selected' : ''}>PayFast Pakistan</option><option value="safepay" ${card.provider === 'safepay' ? 'selected' : ''}>Safepay Pakistan</option></select></div>
              <div class="ad-field"><label>Mode</label><select id="card-mode"><option value="test" ${card.mode !== 'live' ? 'selected' : ''}>Test / Sandbox</option><option value="live" ${card.mode === 'live' ? 'selected' : ''}>Live</option></select></div>
            </div>
            <div class="ad-field"><label>Checkout Title</label><input id="card-lbl" value="${esc(card.display_name || 'Debit / Credit Card (Visa / Mastercard)')}"></div>
            <div class="ad-grid-2">
              <div class="ad-field"><label>Merchant / Public Key</label><input id="card-mid" value="${esc(card.merchant_id || '')}" placeholder="Public or Merchant ID"></div>
              <div class="ad-field"><label>Gateway Secret ${secPresent.has_card_api_secret ? '<span class="ad-pill ad-pill--ok">Saved</span>' : '<span class="ad-pill">Unset</span>'}</label><input type="password" id="card-sec" placeholder="Leave blank to preserve"></div>
            </div>
            <p style="font-size:12px;color:#666;margin:4px 0 0;">PCI Rule: Card numbers and CVV are never collected or stored on this platform.</p>
          </div>

          <div style="border:1px solid var(--ad-border);padding:16px;background:#faf9f6;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
              <strong>4. Bank Transfer / Manual Wallet (Optional)</strong>
              ${badge(ready.manual_transfer)}
            </div>
            <label style="display:block;margin-bottom:10px;"><input type="checkbox" id="man-on" ${man.enabled ? 'checked' : ''}> Enable Manual Bank / Raast / Wallet Transfer</label>
            <div class="ad-grid-2">
              <div class="ad-field"><label>Checkout Title</label><input id="man-lbl" value="${esc(man.display_name || 'Bank Transfer / Manual Wallet')}"></div>
              <div class="ad-field"><label>Bank / Wallet Name</label><input id="man-bank" value="${esc(man.bank_name || '')}" placeholder="e.g. Meezan Bank / SadaPay"></div>
              <div class="ad-field"><label>Account Title</label><input id="man-title" value="${esc(man.account_title || '')}" placeholder="e.g. Needle Touch Apparel"></div>
              <div class="ad-field"><label>Account Number</label><input id="man-num" value="${esc(man.account_number || '')}"></div>
            </div>
            <div class="ad-field"><label>IBAN</label><input id="man-iban" value="${esc(man.iban || '')}" placeholder="PK00MEZN000..."></div>
            <div class="ad-field"><label>Transfer Instructions</label><input id="man-inst" value="${esc(man.instructions || '')}"></div>
            <p style="font-size:12px;color:#9a3412;margin:4px 0 0;">Warning: Manual transfer orders stay <code>pending_manual_verification</code> until staff verifies funds.</p>
          </div>
        </div>
      </div>

      <div class="ad-card" style="margin-bottom:20px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
          <div>
            <h3 style="margin:0;">Store Policy Windows &amp; Legal Review Confirmation</h3>
            <small style="color:#666;">Adjust these owner business rules and confirm once reviewed with qualified legal counsel.</small>
          </div>
          ${sp.policies_owner_confirmed ? '<span class="ad-pill ad-pill--ok">OWNER CONFIRMED</span>' : '<span class="ad-pill ad-pill--warn">PENDING OWNER CONFIRMATION</span>'}
        </div>
        <div class="ad-grid-2">
          <div class="ad-field"><label>Local Delivery Estimate (Pakistan)</label><input id="pol-loc" value="${esc(sp.delivery_window_local || '2–5 working days')}"></div>
          <div class="ad-field"><label>International Delivery Estimate</label><input id="pol-intl" value="${esc(sp.international_delivery_window || '5–7 working days')}"></div>
          <div class="ad-field"><label>Return / Exchange Window (Working Days)</label><input type="number" id="pol-exch" value="${Number(sp.exchange_window_days ?? 7)}"></div>
          <div class="ad-field"><label>Order Cancellation Window (Hours pre-dispatch)</label><input type="number" id="pol-canc" value="${Number(sp.cancellation_window_hours ?? 12)}"></div>
          <div class="ad-field"><label>Refund Processing Time (Working Days)</label><input type="number" id="pol-ref" value="${Number(sp.refund_processing_days ?? 7)}"></div>
          <div class="ad-field"><label>Damaged / Wrong Item Report Window (Hours)</label><input type="number" id="pol-dmg" value="${Number(sp.damaged_report_hours ?? 48)}"></div>
        </div>
        <label style="display:flex;align-items:center;gap:8px;margin-top:6px;"><input type="checkbox" id="pol-conf" ${sp.policies_owner_confirmed ? 'checked' : ''}> Approve &amp; publish synced Shipping, Payment, Returns &amp; Terms policies immediately on save (leave unchecked to stage drafts as Review Required first).</label>
      </div>

      <div class="ad-card" style="margin-bottom:20px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
          <h3 style="margin:0;">Payment Transactions Ledger</h3>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            ${['', 'paid', 'payment_due', 'pending_manual_verification', 'pending', 'failed'].map((st) =>
              `<button class="ad-btn ad-btn--sm ${txnFilter === st ? '' : 'ad-btn--out'}" data-txn-filter="${st}">${st ? st.replace(/_/g, ' ') : 'All'}</button>`
            ).join('')}
          </div>
        </div>
        <table class="ad-table">
          <thead><tr><th>Order</th><th>Provider</th><th>Txn Ref</th><th>Amount</th><th>Status</th><th>Verified</th><th>Message</th></tr></thead>
          <tbody>
            ${(state.payTxns || []).map((t) => `<tr>
              <td><strong>${esc(t.order_number)}</strong></td>
              <td>${esc(t.provider)}</td>
              <td><code>${esc(t.txn_ref)}</code></td>
              <td>Rs. ${Number(t.amount_pkr || 0).toLocaleString('en-PK')}</td>
              <td><span class="ad-pill ${t.status === 'paid' ? 'ad-pill--ok' : (t.status === 'failed' ? 'ad-pill--warn' : '')}">${esc(t.status)}</span></td>
              <td>${t.signature_verified ? 'HMAC Verified' : 'No'}</td>
              <td style="font-size:12px;color:#555;">${esc(t.provider_response_msg || '')}</td>
            </tr>`).join('') || '<tr><td colspan="7" style="color:#666;">No payment transactions logged for this filter yet.</td></tr>'}
          </tbody>
        </table>
      </div>

      <div class="ad-card">
        <h3 style="margin-top:0;">Global SEO Metadata</h3>
        <div class="ad-grid-2">
          <div class="ad-field"><label>Default Title</label><input id="seo-t" value="${esc(seo.default_title)}"></div>
          <div class="ad-field"><label>Default Description</label><textarea id="seo-d" rows="2">${esc(seo.default_description)}</textarea></div>
        </div>
        <button class="ad-btn" id="seo-save">Save SEO Settings</button>
      </div>
    `;

    $('#pay-save-all').onclick = async () => {
      try {
        const res = await api('/api/admin/payments/config', {
          method: 'POST',
          body: JSON.stringify({
            standard_shipping_fee: Number($('#sp-fee').value || 0),
            international_shipping_fee: Number($('#sp-intl-fee').value ?? 3500),
            free_shipping_threshold_pkr: Number($('#sp-free-thresh').value ?? 0),
            prepaid_free_shipping: $('#sp-prepaid').checked,
            cod_enabled: $('#sp-cod-on').checked,
            cod_max_order_pkr: Number($('#sp-cod').value || 30000),
            cod_label: $('#sp-cod-lbl').value.trim(),
            cod_instructions: $('#sp-cod-inst').value.trim(),
            jazzcash: {
              enabled: $('#jc-on').checked,
              mode: $('#jc-mode').value,
              display_name: $('#jc-lbl').value.trim(),
              merchant_id: $('#jc-mid').value.trim(),
              return_url: $('#jc-ret').value.trim()
            },
            card: {
              enabled: $('#card-on').checked,
              provider: $('#card-prov').value,
              mode: $('#card-mode').value,
              display_name: $('#card-lbl').value.trim(),
              merchant_id: $('#card-mid').value.trim()
            },
            manual_transfer: {
              enabled: $('#man-on').checked,
              display_name: $('#man-lbl').value.trim(),
              bank_name: $('#man-bank').value.trim(),
              account_title: $('#man-title').value.trim(),
              account_number: $('#man-num').value.trim(),
              iban: $('#man-iban').value.trim(),
              instructions: $('#man-inst').value.trim()
            },
            secrets: {
              jazzcash_password: $('#jc-pass').value,
              jazzcash_integrity_salt: $('#jc-salt').value,
              card_api_secret: $('#card-sec').value
            },
            delivery_window_local: $('#pol-loc')?.value.trim() || '2–5 working days',
            international_delivery_window: $('#pol-intl')?.value.trim() || '5–7 working days',
            exchange_window_days: Number($('#pol-exch')?.value ?? 7),
            cancellation_window_hours: Number($('#pol-canc')?.value ?? 12),
            refund_processing_days: Number($('#pol-ref')?.value ?? 7),
            damaged_report_hours: Number($('#pol-dmg')?.value ?? 48),
            policies_owner_confirmed: Boolean($('#pol-conf')?.checked),
            approvePolicies: Boolean($('#pol-conf')?.checked)
          })
        });
        state.payments = res;
        toast(res.policySyncResult?.pendingReview
          ? 'Settings saved & legal policy drafts flagged Review Required in Pages tab!'
          : 'Pakistan Payment, Shipping & Policies saved live!');
        renderCommerceSettings(txnFilter);
      } catch (err) { toast(err.message); }
    };

    $$('[data-txn-filter]').forEach((btn) => btn.onclick = async () => {
      const f = btn.dataset.txnFilter;
      const r = await api('/api/admin/payments/transactions' + (f ? '?status=' + encodeURIComponent(f) : ''));
      state.payTxns = r.transactions || [];
      renderCommerceSettings(f);
    });

    $('#seo-save').onclick = async () => {
      Object.assign(seo, { default_title: $('#seo-t').value.trim(), default_description: $('#seo-d').value.trim() });
      await api('/api/admin/config/seo', { method: 'POST', body: JSON.stringify({ draft: seo, publish: true }) });
      toast('SEO metadata updated');
    };
  }

  /* 12. SHOPIFY INTEGRATION */
  function renderShopify() {
    const s = state.shopify;
    $('#ad-content').innerHTML = `
      <div class="ad-card">
        <h3 style="margin-top:0;">Shopify Admin API, New Customer Accounts (Email OTP + OIDC) &amp; Webhooks</h3>
        <p>
          Admin API: ${s.connected ? `<span class="ad-pill ad-pill--ok">Connected (${esc(s.storeDomain)})</span>` : `<span class="ad-pill ad-pill--warn">Not Configured</span>`}
          &nbsp; Customer Accounts (New Email-Code OIDC): ${s.newCustomerAccountsConnected ? `<span class="ad-pill ad-pill--ok">Configured (Zero TOTP)</span>` : `<span class="ad-pill ad-pill--warn">Blocked / Missing Config</span>`}
          &nbsp; Webhook HMAC: ${s.webhooksConfigured ? `<span class="ad-pill ad-pill--ok">Active</span>` : `<span class="ad-pill ad-pill--warn">Secret Missing</span>`}
        </p>
        <div style="background:#faf9f6;border:1px solid var(--ad-border);padding:14px;font-size:13px;margin:14px 0;line-height:1.6;">
          <div><strong>Customer Auth Flow:</strong> Shopify New Customer Accounts (OIDC PKCE + 6-digit email verification code; legacy <code>customerAccessTokenCreate</code>/<code>customerCreate</code> mutations removed; zero customer TOTP MFA; Admin Owner MFA stays strictly enforced).</div>
          <div><strong>Required Server Env Vars:</strong> <code>SHOPIFY_STORE_DOMAIN</code>, <code>SHOPIFY_ADMIN_ACCESS_TOKEN</code>, <code>SHOPIFY_SHOP_ID</code>, <code>SHOPIFY_CUSTOMER_ACCOUNT_CLIENT_ID</code>, <code>SHOPIFY_WEBHOOK_SECRET</code> (plus optional <code>SHOPIFY_CUSTOMER_ACCOUNT_CLIENT_SECRET</code>).</div>
          <div><strong>Whitelisted Redirect URIs in Shopify Admin:</strong> Callback <code>${esc(s.callbackPath || '/account/callback')}</code> &bull; Post-logout <code>${esc(s.postLogoutPath || '/')}</code></div>
          ${s.missingCredentials?.length ? `<div style="color:#9a3412;margin-top:4px;"><strong>Currently Missing:</strong> ${esc(s.missingCredentials.join(', '))}</div>` : ''}
        </div>
        <p style="font-size:13px;">Minimum Admin Scopes: <code>${esc((s.requiredScopes || []).join(', '))}</code></p>
        <div style="display:flex;gap:10px;margin-top:14px;flex-wrap:wrap;">
          <button class="ad-btn" id="sh-test">Test Shopify Admin API</button>
          <button class="ad-btn ad-btn--out" id="sh-check-ca">Check Store Customer Accounts Discovery</button>
          <button class="ad-btn ad-btn--out" id="sh-privacy">Inspect Shopify Privacy Policy</button>
        </div>
        <pre id="sh-out" style="background:#f5f5f5;padding:12px;margin-top:14px;font-size:12px;overflow:auto;"></pre>
      </div>
    `;
    $('#sh-test').onclick = async () => {
      const r = await api('/api/admin/shopify/test', { method: 'POST' });
      $('#sh-out').textContent = JSON.stringify(r, null, 2);
    };
    $('#sh-check-ca').onclick = async () => {
      const r = await api('/api/admin/shopify/check-customer-accounts', { method: 'POST' });
      $('#sh-out').textContent = JSON.stringify(r, null, 2);
    };
    $('#sh-privacy').onclick = async () => {
      const r = await api('/api/admin/shopify/privacy-policy');
      $('#sh-out').textContent = JSON.stringify(r, null, 2);
    };
  }

  /* 13. OWNER CREDENTIALS, SECURITY, 6-ROLE RBAC, SESSIONS & ALERTS */
  function renderSecurity() {
    const u = state.user || {};
    $('#ad-content').innerHTML = `
      <div class="ad-card" style="margin-bottom:20px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:10px;">
          <div>
            <h3 style="margin:0;">Account &amp; Credential Settings (${esc(u.role || 'owner')} &bull; ${esc(u.email)})</h3>
            <small style="color:#666;">Update your independent Admin Dashboard name, username, email, or password. Requires current password + 6-digit MFA code and invalidates other sessions automatically. Shopify API tokens remain completely separate and hidden.</small>
          </div>
          <button class="ad-btn ad-btn--out ad-btn--sm" id="regen-recovery-btn">Regenerate Single-Use Recovery Codes</button>
        </div>
        <div id="acc-msg" style="display:none;padding:10px 12px;margin-bottom:12px;font-size:13px;border:1px solid #d4d4d4;"></div>
        <div class="ad-grid-2">
          <div class="ad-field"><label>Full Name</label><input id="acc-name" value="${esc(u.name || '')}"></div>
          <div class="ad-field"><label>Owner Email</label><input type="email" id="acc-email" value="${esc(u.email || '')}"></div>
          <div class="ad-field"><label>Username (optional)</label><input id="acc-username" value="${esc(u.username || '')}" placeholder="3-32 letters/numbers/._-"></div>
          <div class="ad-field"><label>Current Password (Required)</label><input type="password" id="acc-curr-pw" placeholder="Enter current password"></div>
          <div class="ad-field"><label>New Password (optional)</label><input type="password" id="acc-new-pw" placeholder="Leave blank to keep current password"></div>
          <div class="ad-field"><label>Confirm New Password</label><input type="password" id="acc-confirm-pw" placeholder="Repeat new password"></div>
        </div>
        <div class="ad-grid-2" style="align-items:end;">
          <div class="ad-field"><label>6-Digit Authenticator TOTP Code ${u.two_factor_enabled ? '(Required)' : ''}</label><input type="text" id="acc-mfa-code" maxlength="6" placeholder="123456"></div>
          <div class="ad-field"><button class="ad-btn" id="acc-save-btn">Update Credentials &amp; Rotate Sessions</button></div>
        </div>
      </div>

      <div class="ad-card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
          <h3 style="margin:0;">Active Sessions &amp; Login Activity (${state.sessions.length})</h3>
          <button class="ad-btn ad-btn--out ad-btn--sm" id="rev-others-btn">Revoke All Other Sessions</button>
        </div>
        <table class="ad-table">
          <thead><tr><th>Session</th><th>User</th><th>MFA</th><th>IP Address</th><th>User-Agent</th><th>Action</th></tr></thead>
          <tbody>
            ${state.sessions.map((s) => `<tr>
              <td><code>${esc(s.idPrefix)}…</code> ${s.isCurrent ? '<span class="ad-pill ad-pill--ok">Current</span>' : ''}</td>
              <td>${esc(s.email)} (${esc(s.role)})</td>
              <td>${s.mfa_verified ? '<span class="ad-pill ad-pill--ok">Verified</span>' : '<span class="ad-pill ad-pill--warn">Pending</span>'}</td>
              <td>${esc(s.ip_address || 'local')}</td>
              <td style="font-size:11.5px;max-width:240px;overflow:hidden;text-overflow:ellipsis;">${esc(s.user_agent)}</td>
              <td>${s.isCurrent ? '—' : `<button class="ad-btn ad-btn--danger ad-btn--sm" data-rev-sess="${esc(s.idPrefix)}">Revoke</button>`}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>

      ${state.users.length ? `
      <div class="ad-card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
          <h3 style="margin:0;">6-Role Admin RBAC &amp; Staff Accounts</h3>
          <button class="ad-btn" id="add-user-btn">+ Add Staff User (Re-auth Required)</button>
        </div>
        <table class="ad-table">
          <thead><tr><th>Email</th><th>Name</th><th>Role</th><th>MFA</th><th>Actions</th></tr></thead>
          <tbody>${state.users.map((u) => `<tr>
            <td>${esc(u.email)}</td><td>${esc(u.name)}</td><td><span class="ad-pill">${esc(u.role)}</span></td>
            <td>${u.two_factor_enabled ? '<span class="ad-pill ad-pill--ok">TOTP Active</span>' : '<span class="ad-pill">Optional/Pending</span>'}</td>
            <td><button class="ad-btn ad-btn--out ad-btn--sm" data-reset-user="${u.id}">Issue One-Time Reset Token</button></td>
          </tr>`).join('')}</tbody>
        </table>
      </div>` : ''}

      ${state.alerts.length ? `
      <div class="ad-card">
        <h3 style="margin-top:0;">Security Monitoring Alerts (${state.alerts.filter((a) => !a.acknowledged).length} open)</h3>
        <table class="ad-table">
          <thead><tr><th>Time</th><th>Severity</th><th>Category</th><th>Message</th><th>Action</th></tr></thead>
          <tbody>${state.alerts.map((a) => `<tr>
            <td>${esc(a.created_at.slice(0, 19).replace('T', ' '))}</td>
            <td><span class="ad-pill ${a.severity==='high'?'ad-pill--bad':a.severity==='medium'?'ad-pill--warn':'ad-pill--ok'}">${esc(a.severity)}</span></td>
            <td><code>${esc(a.category)}</code></td>
            <td>${esc(a.message)}</td>
            <td>${a.acknowledged ? 'Ack' : `<button class="ad-btn ad-btn--out ad-btn--sm" data-ack-alert="${a.id}">Acknowledge</button>`}</td>
          </tr>`).join('')}</tbody>
        </table>
      </div>` : ''}

      <div class="ad-card">
        <h3 style="margin-top:0;">Audit Log Stream</h3>
        <table class="ad-table">
          <thead><tr><th>Timestamp</th><th>Actor</th><th>Action</th><th>Entity</th><th>IP</th><th>Details</th></tr></thead>
          <tbody>${state.logs.map((l) => `<tr><td>${esc(l.created_at.slice(0, 19).replace('T', ' '))}</td><td>${esc(l.actor_email)}</td><td><strong>${esc(l.action)}</strong></td><td>${esc(l.entity_type)} ${esc(l.entity_id)}</td><td>${esc(l.ip_address || '')}</td><td style="font-size:11.5px;color:#666;">${esc(l.details_json)}</td></tr>`).join('')}</tbody>
        </table>
      </div>
    `;

    $('#acc-save-btn')?.addEventListener('click', async () => {
      const box = $('#acc-msg');
      box.style.display = 'none';
      try {
        const res = await api('/api/admin/auth/account/update', {
          method: 'POST',
          body: JSON.stringify({
            newName: $('#acc-name').value.trim(),
            newEmail: $('#acc-email').value.trim(),
            newUsername: $('#acc-username').value.trim(),
            currentPassword: $('#acc-curr-pw').value,
            newPassword: $('#acc-new-pw').value,
            confirmNewPassword: $('#acc-confirm-pw').value,
            mfaCode: $('#acc-mfa-code').value.trim()
          })
        });
        state.csrf = res.csrfToken;
        state.user = res.user;
        if ($('#ad-user-badge')) {
          $('#ad-user-badge').textContent = `${state.user.name} (${state.user.role}${state.user.two_factor_enabled ? ' · MFA' : ''})`;
        }
        toast(res.message || 'Credentials updated and sessions rotated');
        loadTab('security');
      } catch (err) {
        box.style.display = 'block';
        box.style.background = '#fff1f2';
        box.style.borderColor = '#fecdd3';
        box.style.color = '#9f1239';
        box.textContent = err.message;
      }
    });

    $('#regen-recovery-btn')?.addEventListener('click', async () => {
      try {
        const r = await api('/api/admin/auth/mfa/regenerate-recovery', { method: 'POST' });
        openModal(`<h2 style="margin-top:0;">Single-Use Recovery Codes (Save Now)</h2><p style="font-size:13px;color:#555;">Previous recovery codes have been invalidated. Each code works once.</p><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;background:#f8f7f4;padding:14px;font-family:monospace;">${(r.recoveryCodes || []).map((c) => `<span>${esc(c)}</span>`).join('')}</div><div style="margin-top:14px;text-align:right;"><button class="ad-btn" onclick="document.getElementById('ad-modal-wrap').classList.remove('is-open')">Done</button></div>`);
      } catch (err) { toast(err.message); }
    });

    $('#rev-others-btn')?.addEventListener('click', async () => {
      await api('/api/admin/sessions/revoke-others', { method: 'POST' });
      toast('All other active sessions revoked');
      loadTab('security');
    });
    $$('[data-rev-sess]').forEach((b) => b.onclick = async () => {
      await api(`/api/admin/sessions/${b.dataset.revSess}`, { method: 'DELETE' });
      toast('Session revoked');
      loadTab('security');
    });
    $$('[data-ack-alert]').forEach((b) => b.onclick = async () => {
      await api(`/api/admin/security-alerts/${b.dataset.ackAlert}/ack`, { method: 'POST' });
      toast('Alert acknowledged');
      loadTab('security');
    });
    $$('[data-reset-user]').forEach((b) => b.onclick = async () => {
      const r = await api(`/api/admin/users/${b.dataset.resetUser}/reset-token`, { method: 'POST' });
      openModal(`<h2 style="margin-top:0;">One-Time Password Reset Token</h2><p>Valid for ${r.expiresInMinutes} minutes:</p><pre style="background:#f5f5f5;padding:12px;word-break:break-all;">${esc(r.oneTimeToken)}</pre><button class="ad-btn" onclick="document.getElementById('ad-modal-wrap').classList.remove('is-open')">Close</button>`);
    });
    $('#add-user-btn')?.addEventListener('click', () => {
      openModal(`
        <h2 style="margin-top:0;">Provision Staff Account</h2>
        <div class="ad-field"><label>Name</label><input id="nu-name"></div>
        <div class="ad-field"><label>Email</label><input type="email" id="nu-email"></div>
        <div class="ad-field"><label>Temporary Password (min 10 chars, upper, lower, digit, symbol)</label><input type="password" id="nu-pw"></div>
        <div class="ad-field"><label>Role (6-Role Least Privilege)</label><select id="nu-role">
          <option value="customer_support">Customer Support (Read-Only Inquiries/Orders)</option>
          <option value="order_manager">Order Manager</option>
          <option value="content_editor">Content Editor</option>
          <option value="product_manager">Product Manager</option>
          <option value="administrator">Administrator (MFA Enforced)</option>
        </select></div>
        <div style="display:flex;justify-content:flex-end;gap:8px;"><button class="ad-btn ad-btn--out" onclick="document.getElementById('ad-modal-wrap').classList.remove('is-open')">Cancel</button><button class="ad-btn" id="nu-save">Create User</button></div>
      `);
      $('#nu-save').onclick = async () => {
        try {
          await api('/api/admin/users', {
            method: 'POST',
            body: JSON.stringify({ name: $('#nu-name').value.trim(), email: $('#nu-email').value.trim(), password: $('#nu-pw').value, role: $('#nu-role').value })
          });
          toast('Staff account created');
          closeModal();
          loadTab('security');
        } catch (err) { toast(err.message); }
      };
    });
  }

  /* 14. EXPORT & VERIFIED BACKUPS */
  function renderExport() {
    $('#ad-content').innerHTML = `
      <div class="ad-card">
        <h3 style="margin-top:0;">Shopify Online Store 2.0 Theme Export &amp; Verified Backups</h3>
        <p style="color:#555;">Generates a validated Shopify theme ZIP (with <code>shopify theme check</code>), CSVs, and metafield definitions. Backup restoration verification executes a full SQLite <code>VACUUM INTO</code> snapshot and read-only <code>PRAGMA integrity_check</code>.</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;">
          <button class="ad-btn" id="run-exp-btn">EXPORT FOR SHOPIFY</button>
          <button class="ad-btn ad-btn--out" id="run-bkp-btn">Run SQLite Backup &amp; Restore Integrity Test</button>
          <a href="/api/admin/backup/database" class="ad-btn ad-btn--out">Download Database JSON Backup</a>
        </div>
        <div id="exp-res" style="margin-top:18px;"></div>
      </div>
    `;
    $('#run-exp-btn').onclick = async () => {
      $('#exp-res').innerHTML = 'Running Shopify Theme Check &amp; packaging...';
      const data = await api('/api/export-shopify', { method: 'POST' });
      $('#exp-res').innerHTML = data.ok
        ? `<div style="color:#2f7a41;font-weight:700;margin-bottom:10px;">&#10003; Export Validated &amp; Packaged (${(data.zipInfo.bytes / 1024).toFixed(1)} KB)</div>
           <div style="display:flex;gap:10px;"><a href="/api/download/shopify-theme.zip" class="ad-btn">Download shopify-theme.zip</a><a href="/api/download/products.csv" class="ad-btn ad-btn--out">Download products.csv</a></div>`
        : `<div style="color:#b42318;">Validation failed</div>`;
    };
    $('#run-bkp-btn').onclick = async () => {
      $('#exp-res').innerHTML = 'Creating isolated backup and running integrity check...';
      const b = await api('/api/admin/backup/verify-restore', { method: 'POST' });
      $('#exp-res').innerHTML = `<div style="background:#f0fdf4;border:1px solid #bbf7d0;padding:12px;font-size:13px;">
        <strong>&#10003; Verified Restore Integrity Check: ${esc(JSON.stringify(b.integrity))}</strong><br>
        File: <code>${esc(b.backupFile)}</code> (${(b.bytes / 1024).toFixed(1)} KB) &bull; SHA-256: <code>${esc(b.sha256.slice(0, 16))}…</code><br>
        Restored Counts Verified: ${b.counts.products} products, ${b.counts.collections} collections, ${b.counts.pages} pages, ${b.counts.orders} orders.
      </div>`;
    };
  }

  window.__adTab = loadTab;
  $$('.ad-nav-btn').forEach((b) => b.addEventListener('click', () => loadTab(b.dataset.tab)));
  $('#ad-mobile-menu-btn')?.addEventListener('click', () => $('#ad-sidebar').classList.toggle('is-open'));
  $('#ad-logout-btn')?.addEventListener('click', async () => {
    await api('/api/admin/auth/logout', { method: 'POST' });
    window.location.href = '/admin/login';
  });

  boot();
})();
