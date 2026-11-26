// Server-side-only Shopify Admin GraphQL, Storefront API & Webhook Verification Client
// Never expose SHOPIFY_ADMIN_ACCESS_TOKEN, SHOPIFY_STOREFRONT_TOKEN, or SHOPIFY_WEBHOOK_SECRET to browsers.

const crypto = require('crypto');

const API_VERSION = process.env.SHOPIFY_API_VERSION || '2025-10';
const SHOP_DOMAIN_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i;

function getShopifyConfig() {
  const domain = (process.env.SHOPIFY_STORE_DOMAIN || '').trim().replace(/^https?:\/\//, '').replace(/\/$/, '').toLowerCase();
  const validDomain = SHOP_DOMAIN_RE.test(domain) ? domain : '';
  const adminToken = (process.env.SHOPIFY_ADMIN_ACCESS_TOKEN || '').trim();
  const shopId = (process.env.SHOPIFY_SHOP_ID || '').trim().replace(/\D/g, '');
  const customerClientId = (process.env.SHOPIFY_CUSTOMER_ACCOUNT_CLIENT_ID || '').trim();
  const customerClientSecret = (process.env.SHOPIFY_CUSTOMER_ACCOUNT_CLIENT_SECRET || '').trim();
  const customerRedirectUri = (process.env.SHOPIFY_CUSTOMER_REDIRECT_URI || '').trim();
  const customerLogoutRedirectUri = (process.env.SHOPIFY_CUSTOMER_LOGOUT_REDIRECT_URI || '').trim();
  const webhookSecret = (process.env.SHOPIFY_WEBHOOK_SECRET || '').trim();
  const hasNewCustomerAccounts = Boolean(validDomain && shopId && customerClientId);

  return {
    domain: validDomain,
    rawDomain: domain,
    shopId,
    hasAdmin: Boolean(validDomain && adminToken),
    hasNewCustomerAccounts,
    hasCustomerClientSecret: Boolean(customerClientSecret),
    hasWebhookSecret: Boolean(webhookSecret),
    apiVersion: API_VERSION,
    adminEndpoint: validDomain ? `https://${validDomain}/admin/api/${API_VERSION}/graphql.json` : null,
    customerAuthEndpoint: shopId ? `https://shopify.com/authentication/${shopId}/oauth/authorize` : null,
    customerTokenEndpoint: shopId ? `https://shopify.com/authentication/${shopId}/oauth/token` : null,
    customerLogoutEndpoint: shopId ? `https://shopify.com/authentication/${shopId}/logout` : null,
    customerAccountApiEndpoint: shopId ? `https://shopify.com/${shopId}/account/customer/api/${API_VERSION}/graphql` : null,
    customerRedirectUri,
    customerLogoutRedirectUri,
    customersAdminUrl: validDomain ? `https://${validDomain}/admin/customers` : null,
    ordersAdminUrl: validDomain ? `https://${validDomain}/admin/orders` : null,
    customerAccountsSettingsUrl: validDomain ? `https://${validDomain}/admin/settings/customer_accounts` : null,
    _adminToken: adminToken,
    _customerClientId: customerClientId,
    _customerClientSecret: customerClientSecret,
    _webhookSecret: webhookSecret
  };
}

function getPublicConnectionStatus() {
  const cfg = getShopifyConfig();
  return {
    connected: cfg.hasAdmin,
    newCustomerAccountsConnected: cfg.hasNewCustomerAccounts,
    customerAuthMode: 'shopify_new_customer_accounts_email_otp_oidc',
    legacyCustomerAuthRemoved: true,
    webhooksConfigured: cfg.hasWebhookSecret,
    storeDomain: cfg.domain || null,
    shopIdConfigured: Boolean(cfg.shopId),
    customerClientIdConfigured: Boolean(cfg._customerClientId),
    customerClientSecretConfigured: cfg.hasCustomerClientSecret,
    callbackPath: '/account/callback',
    postLogoutPath: '/',
    customersAdminUrl: cfg.customersAdminUrl,
    ordersAdminUrl: cfg.ordersAdminUrl,
    customerAccountsSettingsUrl: cfg.customerAccountsSettingsUrl,
    apiVersion: cfg.apiVersion,
    missingCredentials: [
      !cfg.domain ? 'SHOPIFY_STORE_DOMAIN (myshopify.com)' : null,
      !cfg._adminToken ? 'SHOPIFY_ADMIN_ACCESS_TOKEN' : null,
      !cfg.shopId ? 'SHOPIFY_SHOP_ID (Shopify numeric Shop ID for Customer Accounts OIDC)' : null,
      !cfg._customerClientId ? 'SHOPIFY_CUSTOMER_ACCOUNT_CLIENT_ID (Headless/Customer Account API client ID)' : null,
      !cfg._webhookSecret ? 'SHOPIFY_WEBHOOK_SECRET' : null
    ].filter(Boolean),
    requiredScopes: [
      'read_products', 'write_products',
      'read_inventory', 'write_inventory',
      'read_customers', 'write_customers',
      'read_orders', 'read_legal_policies'
    ]
  };
}

function isAuthorizedShopDomain(shopHeader) {
  const cfg = getShopifyConfig();
  const clean = String(shopHeader || '').trim().toLowerCase();
  if (!cfg.domain || !SHOP_DOMAIN_RE.test(clean)) return false;
  return clean === cfg.domain;
}

function verifyShopifyWebhookHmac(rawBodyBuffer, hmacHeader) {
  const cfg = getShopifyConfig();
  if (!cfg._webhookSecret || !rawBodyBuffer || !hmacHeader) return false;
  const computed = crypto
    .createHmac('sha256', cfg._webhookSecret)
    .update(rawBodyBuffer)
    .digest('base64');
  const a = Buffer.from(computed, 'utf8');
  const b = Buffer.from(String(hmacHeader).trim(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function adminGraphql(query, variables = {}) {
  const cfg = getShopifyConfig();
  if (!cfg.hasAdmin) {
    return {
      ok: false,
      connected: false,
      error: 'Shopify Admin API credentials not configured (set valid SHOPIFY_STORE_DOMAIN and SHOPIFY_ADMIN_ACCESS_TOKEN on the server).'
    };
  }
  const res = await fetch(cfg.adminEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Access-Token': cfg._adminToken
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(10000)
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.errors) {
    return { ok: false, connected: true, status: res.status, errors: json.errors || json };
  }
  return { ok: true, connected: true, data: json.data };
}

async function storefrontGraphql(query, variables = {}) {
  const cfg = getShopifyConfig();
  if (!cfg.hasStorefront) {
    return {
      ok: false,
      connected: false,
      error: 'Shopify Storefront API credentials not configured (set SHOPIFY_STORE_DOMAIN and SHOPIFY_STOREFRONT_TOKEN).'
    };
  }
  const res = await fetch(cfg.storefrontEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Storefront-Access-Token': cfg._storefrontToken
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(10000)
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.errors) {
    return { ok: false, connected: true, status: res.status, errors: json.errors || json };
  }
  return { ok: true, connected: true, data: json.data };
}

async function testConnection() {
  return adminGraphql(`query { shop { name myshopifyDomain currencyCode primaryDomain { url } } }`);
}

async function syncProductToShopify(product) {
  const input = {
    title: product.title,
    descriptionHtml: `<p>${String(product.description || '').replace(/\n/g, '<br>')}</p>`,
    productType: product.product_type,
    vendor: product.vendor || 'Needle Touch',
    status: String(product.status || 'active').toUpperCase(),
    tags: product.tags || []
  };

  if (product.shopify_product_id) {
    return adminGraphql(`
      mutation productUpdate($input: ProductInput!) {
        productUpdate(input: $input) {
          product { id handle status }
          userErrors { field message }
        }
      }`, { input: { ...input, id: product.shopify_product_id } });
  }

  return adminGraphql(`
    mutation productCreate($input: ProductInput!) {
      productCreate(input: $input) {
        product { id handle status }
        userErrors { field message }
      }
    }`, { input });
}

async function pullShopifyCustomers(limit = 50) {
  return adminGraphql(`
    query($first: Int!) {
      customers(first: $first) {
        edges {
          node {
            id email firstName lastName phone note tags
            numberOfOrders
            amountSpent { amount currencyCode }
            emailMarketingConsent { marketingState consentUpdatedAt }
            smsMarketingConsent { marketingState consentUpdatedAt }
          }
        }
      }
    }`, { first: limit });
}

async function pullShopifyCustomerSegments(limit = 20) {
  return adminGraphql(`
    query($first: Int!) {
      segments(first: $first) {
        edges { node { id name query } }
      }
    }`, { first: limit });
}

async function pullShopifyOrders(limit = 50) {
  return adminGraphql(`
    query($first: Int!) {
      orders(first: $first, sortKey: CREATED_AT, reverse: true) {
        edges {
          node {
            id name createdAt displayFinancialStatus displayFulfillmentStatus
            totalPriceSet { shopMoney { amount currencyCode } }
            customer { id email firstName lastName }
          }
        }
      }
    }`, { first: limit });
}

async function pullShopifyPrivacyPolicy() {
  return adminGraphql(`
    query {
      shop {
        shopPolicies { type title body url }
      }
    }`);
}

async function discoverCustomerAccountOidc() {
  const cfg = getShopifyConfig();
  if (!cfg.domain) {
    return {
      ok: false,
      status: 'BLOCKED_MISSING_DOMAIN',
      error: 'SHOPIFY_STORE_DOMAIN is not configured on the server.',
      publicStatus: getPublicConnectionStatus()
    };
  }
  try {
    const [oidcRes, apiRes] = await Promise.all([
      fetch(`https://${cfg.domain}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(5000) }),
      fetch(`https://${cfg.domain}/.well-known/customer-account-api`, { signal: AbortSignal.timeout(5000) })
    ]);
    const oidc = oidcRes.ok ? await oidcRes.json().catch(() => null) : null;
    const apiCfg = apiRes.ok ? await apiRes.json().catch(() => null) : null;
    return {
      ok: Boolean(oidc?.authorization_endpoint && apiCfg?.graphql_api),
      status: oidc?.authorization_endpoint ? 'DISCOVERED' : 'NEW_CUSTOMER_ACCOUNTS_DISABLED_OR_UNREACHABLE',
      oidcHttpStatus: oidcRes.status,
      apiHttpStatus: apiRes.status,
      authorizationEndpoint: oidc?.authorization_endpoint || null,
      tokenEndpoint: oidc?.token_endpoint || null,
      endSessionEndpoint: oidc?.end_session_endpoint || null,
      customerAccountApiEndpoint: apiCfg?.graphql_api || null,
      publicStatus: getPublicConnectionStatus()
    };
  } catch (err) {
    return { ok: false, status: 'DISCOVERY_ERROR', error: err.message, publicStatus: getPublicConnectionStatus() };
  }
}

function buildCustomerOidcAuthUrl({ state, nonce, codeChallenge, origin, loginHint = '' }) {
  const cfg = getShopifyConfig();
  if (!cfg.hasNewCustomerAccounts || !cfg.customerAuthEndpoint) return null;
  const redirectUri = cfg.customerRedirectUri || `${origin}/account/callback`;
  const url = new URL(cfg.customerAuthEndpoint);
  url.searchParams.set('scope', 'openid email customer-account-api:full');
  url.searchParams.set('client_id', cfg._customerClientId);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('state', state);
  url.searchParams.set('nonce', nonce);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  if (loginHint && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(loginHint)) {
    url.searchParams.set('login_hint', loginHint);
  }
  return url.toString();
}

async function exchangeCustomerOidcCode({ code, codeVerifier, origin }) {
  const cfg = getShopifyConfig();
  if (!cfg.hasNewCustomerAccounts || !cfg.customerTokenEndpoint) {
    return { ok: false, error: 'Shopify New Customer Accounts OIDC credentials missing.' };
  }
  const redirectUri = cfg.customerRedirectUri || `${origin}/account/callback`;
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
  const params = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: cfg._customerClientId,
    redirect_uri: redirectUri,
    code,
    code_verifier: codeVerifier
  });
  if (cfg._customerClientSecret) {
    headers.Authorization = 'Basic ' + Buffer.from(`${cfg._customerClientId}:${cfg._customerClientSecret}`).toString('base64');
  }
  const res = await fetch(cfg.customerTokenEndpoint, { method: 'POST', headers, body: params.toString() });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok && Boolean(json.access_token), status: res.status, data: json };
}

async function getNewCustomerProfile(customerAccessToken) {
  const cfg = getShopifyConfig();
  if (!cfg.hasNewCustomerAccounts || !cfg.customerAccountApiEndpoint || !customerAccessToken) {
    return { ok: false, error: 'New Customer Account API not configured or missing customer token.' };
  }
  const res = await fetch(cfg.customerAccountApiEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: customerAccessToken },
    body: JSON.stringify({
      query: `
        query {
          customer {
            id firstName lastName
            emailAddress { emailAddress }
            defaultAddress { id address1 address2 city zoneCode zip territoryCode phoneNumber }
            addresses(first: 6) {
              nodes { id address1 address2 city zoneCode zip territoryCode phoneNumber }
            }
            orders(first: 20, sortKey: PROCESSED_AT, reverse: true) {
              nodes {
                id name processedAt financialStatus fulfillmentStatus statusPageUrl
                totalPrice { amount currencyCode }
                fulfillments(first: 5) {
                  nodes {
                    latestShipmentStatus
                    trackingInformation { company number url }
                  }
                }
              }
            }
          }
        }`
    })
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok && !json.errors?.length, status: res.status, data: json.data, errors: json.errors };
}

function buildCustomerOidcLogoutUrl({ idToken, origin }) {
  const cfg = getShopifyConfig();
  if (!cfg.customerLogoutEndpoint || !idToken) return null;
  const url = new URL(cfg.customerLogoutEndpoint);
  url.searchParams.set('id_token_hint', idToken);
  url.searchParams.set('post_logout_redirect_uri', cfg.customerLogoutRedirectUri || `${origin}/`);
  return url.toString();
}

async function createShopifyOrder(orderData) {
  return adminGraphql(`
    mutation orderCreate($order: OrderCreateOrderInput!) {
      orderCreate(order: $order) {
        order { id name displayFinancialStatus displayFulfillmentStatus }
        userErrors { field message }
      }
    }`, { order: orderData });
}

async function createShopifyFulfillmentWithTracking({ fulfillmentOrderId, trackingCompany, trackingNumber, trackingUrl, notifyCustomer = true }) {
  return adminGraphql(`
    mutation fulfillmentCreateV2($fulfillment: FulfillmentV2Input!) {
      fulfillmentCreateV2(fulfillment: $fulfillment) {
        fulfillment { id status trackingInfo { company number url } }
        userErrors { field message }
      }
    }`, {
    fulfillment: {
      notifyCustomer: Boolean(notifyCustomer),
      trackingInfo: {
        company: trackingCompany || undefined,
        number: trackingNumber || undefined,
        url: trackingUrl || undefined
      },
      lineItemsByFulfillmentOrder: [{ fulfillmentOrderId }]
    }
  });
}

module.exports = {
  getShopifyConfig,
  getPublicConnectionStatus,
  isAuthorizedShopDomain,
  verifyShopifyWebhookHmac,
  testConnection,
  syncProductToShopify,
  pullShopifyCustomers,
  pullShopifyCustomerSegments,
  pullShopifyOrders,
  pullShopifyPrivacyPolicy,
  discoverCustomerAccountOidc,
  buildCustomerOidcAuthUrl,
  exchangeCustomerOidcCode,
  getNewCustomerProfile,
  buildCustomerOidcLogoutUrl,
  createShopifyOrder,
  createShopifyFulfillmentWithTracking
};
