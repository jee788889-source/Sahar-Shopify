const crypto = require('crypto');
const { getDb, hashPassword, verifyPassword, logAudit, recordSecurityAlert } = require('../db/database');

const COOKIE_NAME = 'nt_admin_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours absolute expiry
const SESSION_IDLE_MS = 1000 * 60 * 45; // 45 minutes idle timeout
const REAUTH_WINDOW_MS = 1000 * 60 * 10; // 10 minutes after password/MFA confirmation
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 1000 * 60 * 15; // 15 minutes
const MFA_MANDATORY_ROLES = new Set(['owner', 'administrator']);

const ROLE_PERMISSIONS = {
  owner: ['*'],
  administrator: [
    'overview', 'products', 'collections', 'media', 'inventory',
    'homepage', 'pages', 'banners', 'navigation', 'brand', 'seo',
    'orders', 'orders_read', 'shipping', 'customers_read', 'shopify_ops', 'reviews',
    'export', 'sessions', 'security_read'
  ],
  product_manager: ['overview', 'products', 'collections', 'media', 'inventory', 'sessions'],
  content_editor: ['overview', 'homepage', 'pages', 'banners', 'navigation', 'brand', 'media', 'seo', 'reviews', 'sessions'],
  order_manager: ['overview', 'orders', 'orders_read', 'shipping', 'inquiries', 'sessions'],
  customer_support: ['overview', 'customers_read', 'orders_read', 'inquiries', 'reviews', 'sessions']
};

const CONFIG_KEY_PERMISSIONS = {
  brand: 'brand',
  navigation: 'navigation',
  homepage: 'homepage',
  shipping_payments: 'shipping',
  seo: 'seo'
};

// RFC 4648 Base32 helpers for RFC 6238 TOTP
const B32_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32_ALPHA[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32_ALPHA[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    const idx = B32_ALPHA.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}

function computeTotpAt(secretBase32, counter) {
  const key = base32Decode(secretBase32);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code = ((hmac[offset] & 0x7f) << 24)
    | ((hmac[offset + 1] & 0xff) << 16)
    | ((hmac[offset + 2] & 0xff) << 8)
    | (hmac[offset + 3] & 0xff);
  return String(code % 1_000_000).padStart(6, '0');
}

function verifyTotpCode(secretBase32, code, windowSteps = 1) {
  const clean = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean) || !secretBase32) return false;
  const nowStep = Math.floor(Date.now() / 1000 / 30);
  const sentBuf = Buffer.from(clean);
  for (let delta = -windowSteps; delta <= windowSteps; delta += 1) {
    const expected = computeTotpAt(secretBase32, nowStep + delta);
    if (crypto.timingSafeEqual(sentBuf, Buffer.from(expected))) return true;
  }
  return false;
}

function buildOtpAuthUri(email, secretBase32, issuer = 'Needle Touch Admin') {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(email)}`;
  return `otpauth://totp/${label}?secret=${secretBase32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

function generateRecoveryCodes(count = 8) {
  const plain = [];
  const hashes = [];
  for (let i = 0; i < count; i += 1) {
    const raw = `${crypto.randomBytes(3).toString('hex').toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    plain.push(raw);
    hashes.push(crypto.createHash('sha256').update(raw).digest('hex'));
  }
  return { plain, hashes };
}

function consumeRecoveryCode(userId, inputCode) {
  const db = getDb();
  const user = db.prepare('SELECT mfa_recovery_codes_json FROM users WHERE id = ?').get(userId);
  if (!user) return false;
  const clean = String(inputCode || '').trim().toUpperCase();
  if (!clean) return false;
  const sentHash = crypto.createHash('sha256').update(clean).digest('hex');
  const hashes = JSON.parse(user.mfa_recovery_codes_json || '[]');
  const idx = hashes.findIndex((h) => crypto.timingSafeEqual(Buffer.from(h), Buffer.from(sentHash)));
  if (idx === -1) return false;
  hashes.splice(idx, 1);
  db.prepare('UPDATE users SET mfa_recovery_codes_json = ? WHERE id = ?').run(JSON.stringify(hashes), userId);
  return true;
}

function validatePasswordStrength(password) {
  const p = String(password || '');
  if (p.length < 10) return 'Password must be at least 10 characters long.';
  if (!/[A-Z]/.test(p)) return 'Password must include at least one uppercase letter.';
  if (!/[a-z]/.test(p)) return 'Password must include at least one lowercase letter.';
  if (!/[0-9]/.test(p)) return 'Password must include at least one number.';
  if (!/[^A-Za-z0-9]/.test(p)) return 'Password must include at least one symbol (e.g. ! @ # $).';
  return null;
}

function isPasswordReused(userId, newPassword) {
  const db = getDb();
  const rows = db.prepare('SELECT password_hash FROM password_history WHERE user_id = ? ORDER BY id DESC LIMIT 5').all(userId);
  return rows.some((r) => verifyPassword(newPassword, r.password_hash));
}

function getClientIp(req) {
  return String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

function hasAnyAdminUser() {
  const db = getDb();
  return db.prepare('SELECT COUNT(*) AS c FROM users').get().c > 0;
}

function createOwnerIfEmpty(email, name, password, ipAddress = '', opts = {}) {
  const db = getDb();
  if (hasAnyAdminUser()) throw new Error('Initial provisioning already closed. Existing Owner account cannot be overwritten.');
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanName = String(name || '').trim();
  const cleanUsername = String(opts.username || '').trim().toLowerCase();
  if (!cleanName || cleanName.length < 2) {
    throw new Error('Owner full name is required.');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error('A valid owner email address is required.');
  }
  if (cleanUsername && !/^[a-z0-9_.-]{3,32}$/i.test(cleanUsername)) {
    throw new Error('Username must be 3-32 characters using letters, numbers, dots, hyphens, or underscores.');
  }
  if (opts.confirmPassword !== undefined && String(password) !== String(opts.confirmPassword)) {
    throw new Error('Password and Confirm Password do not match.');
  }
  const pwErr = validatePasswordStrength(password);
  if (pwErr) throw new Error(pwErr);

  const pwHash = hashPassword(password);
  const now = new Date().toISOString();
  const info = db.prepare(`
    INSERT INTO users (email, username, name, password_hash, role, status, permissions_json, password_changed_at, created_at)
    VALUES (?, ?, ?, ?, 'owner', 'active', '["*"]', ?, ?)
  `).run(cleanEmail, cleanUsername || null, cleanName, pwHash, now, now);

  db.prepare('INSERT INTO password_history (user_id, password_hash, created_at) VALUES (?, ?, ?)')
    .run(info.lastInsertRowid, pwHash, now);

  logAudit(db, cleanEmail, 'owner_setup', 'user', cleanEmail, { role: 'owner', username: cleanUsername || null, mfaPendingEnrollment: true }, ipAddress);
  recordSecurityAlert(db, 'info', 'provisioning', `Primary Store Owner provisioned (${cleanEmail})`, cleanEmail, ipAddress, cleanEmail);
  return { id: info.lastInsertRowid, email: cleanEmail, username: cleanUsername || null, name: cleanName, role: 'owner' };
}

function createSessionForUser(user, req, mfaVerified) {
  const db = getDb();
  const token = crypto.randomBytes(32).toString('hex');
  const csrfToken = crypto.randomBytes(24).toString('hex');
  const nowMs = Date.now();
  const expiresAt = nowMs + SESSION_TTL_MS;
  const ip = getClientIp(req);
  const ua = String(req.headers['user-agent'] || '').slice(0, 220);

  db.prepare(`
    INSERT INTO sessions (token, user_id, csrf_token, mfa_verified, ip_address, user_agent, last_active_at, reauth_at, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(token, user.id, csrfToken, mfaVerified ? 1 : 0, ip, ua, nowMs, nowMs, expiresAt, new Date(nowMs).toISOString());

  return { token, csrfToken, expiresAt, mfaVerified: Boolean(mfaVerified) };
}

function authenticateUser(emailOrUsername, password, req = { headers: {} }) {
  const db = getDb();
  const cleanIdent = String(emailOrUsername || '').trim().toLowerCase();
  const ip = getClientIp(req);
  const user = db.prepare('SELECT * FROM users WHERE LOWER(email) = ? OR (username IS NOT NULL AND LOWER(username) = ?)').get(cleanIdent, cleanIdent);
  const cleanEmail = user?.email || cleanIdent;

  // Uniform authentication failure message to prevent email enumeration
  if (!user || user.status !== 'active') {
    logAudit(db, cleanEmail || 'anonymous', 'login_failed', 'auth', cleanEmail, { reason: 'unknown_or_inactive' }, ip);
    return { ok: false, status: 401, error: 'Invalid credentials or temporarily unavailable.' };
  }

  const nowMs = Date.now();
  if (user.locked_until && user.locked_until > nowMs) {
    return { ok: false, status: 429, error: 'Too many failed attempts. Account login is temporarily throttled for 15 minutes.' };
  }

  if (!verifyPassword(password, user.password_hash)) {
    const nextFails = (user.failed_attempts || 0) + 1;
    const lockedUntil = nextFails >= MAX_FAILED_ATTEMPTS ? nowMs + LOCKOUT_MS : null;
    db.prepare('UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?').run(nextFails, lockedUntil, user.id);
    logAudit(db, cleanEmail, 'login_failed', 'auth', cleanEmail, { attempts: nextFails, locked: Boolean(lockedUntil) }, ip);
    if (lockedUntil) {
      recordSecurityAlert(db, 'high', 'brute_force', `Admin account locked after ${MAX_FAILED_ATTEMPTS} failed login attempts: ${cleanEmail}`, cleanEmail, ip, cleanEmail);
    }
    return {
      ok: false,
      status: lockedUntil ? 429 : 401,
      error: lockedUntil
        ? 'Too many failed attempts. Account login is temporarily throttled for 15 minutes.'
        : 'Invalid credentials or temporarily unavailable.'
    };
  }

  db.prepare('UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = ? WHERE id = ?')
    .run(new Date(nowMs).toISOString(), user.id);

  const mfaEnabled = Boolean(user.two_factor_enabled && user.mfa_secret);
  const mfaRequiredRole = MFA_MANDATORY_ROLES.has(user.role);

  // If MFA is already enrolled -> create unverified pending session; otherwise owner/admin enters mandatory enrollment gate
  const session = createSessionForUser(user, req, !mfaEnabled);
  logAudit(db, cleanEmail, mfaEnabled ? 'login_password_verified_mfa_pending' : 'login_success', 'auth', cleanEmail, { role: user.role, mfaEnabled }, ip);

  return {
    ok: true,
    ...session,
    mfaRequired: mfaEnabled,
    mfaEnrollmentRequired: mfaRequiredRole && !mfaEnabled,
    user: {
      id: user.id,
      email: user.email,
      username: user.username || null,
      name: user.name,
      role: user.role,
      two_factor_enabled: mfaEnabled,
      permissions: JSON.parse(user.permissions_json || '[]')
    }
  };
}

function getSessionFromReq(req) {
  const cookies = parseCookies(req);
  const token = cookies[COOKIE_NAME];
  if (!token) return null;
  const db = getDb();
  const row = db.prepare(`
    SELECT s.token, s.csrf_token, s.mfa_verified, s.ip_address, s.user_agent, s.last_active_at, s.reauth_at, s.expires_at,
           u.id AS user_id, u.email, u.username, u.name, u.role, u.status, u.permissions_json, u.two_factor_enabled, u.mfa_secret
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token = ?
  `).get(token);
  if (!row) return null;

  const nowMs = Date.now();
  if (row.status !== 'active' || row.expires_at < nowMs || (row.last_active_at && nowMs - row.last_active_at > SESSION_IDLE_MS)) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }

  db.prepare('UPDATE sessions SET last_active_at = ? WHERE token = ?').run(nowMs, token);

  const mfaEnrolled = Boolean(row.two_factor_enabled && row.mfa_secret);
  const mfaEnrollmentRequired = MFA_MANDATORY_ROLES.has(row.role) && !mfaEnrolled;

  return {
    token: row.token,
    csrfToken: row.csrf_token,
    mfaVerified: Boolean(row.mfa_verified),
    mfaEnrollmentRequired,
    reauthFresh: Boolean(row.reauth_at && nowMs - row.reauth_at <= REAUTH_WINDOW_MS),
    expiresAt: row.expires_at,
    ipAddress: row.ip_address,
    user: {
      id: row.user_id,
      email: row.email,
      username: row.username || null,
      name: row.name,
      role: row.role,
      two_factor_enabled: mfaEnrolled,
      permissions: JSON.parse(row.permissions_json || '[]')
    }
  };
}

function updateAdminOwnCredentials({ session, req, currentPassword, mfaCode, newEmail, newUsername, newName, newPassword, confirmNewPassword }) {
  const db = getDb();
  const ip = getClientIp(req);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(session.user.id);
  if (!user || user.status !== 'active') throw new Error('Account unavailable.');

  if (!verifyPassword(currentPassword || '', user.password_hash)) {
    logAudit(db, user.email, 'credential_change_denied', 'user', user.email, { reason: 'wrong_password' }, ip);
    throw new Error('Current password is incorrect.');
  }
  if (user.two_factor_enabled && user.mfa_secret) {
    const mfaOk = verifyTotpCode(user.mfa_secret, mfaCode);
    if (!mfaOk) {
      logAudit(db, user.email, 'credential_change_denied', 'user', user.email, { reason: 'invalid_mfa' }, ip);
      throw new Error('Valid 6-digit authenticator TOTP code is required.');
    }
  }

  const nextEmail = String(newEmail || user.email).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)) {
    throw new Error('Please enter a valid email address.');
  }
  const emailDup = db.prepare('SELECT id FROM users WHERE LOWER(email) = ? AND id != ?').get(nextEmail, user.id);
  if (emailDup) throw new Error('Email address is already in use by another admin user.');

  const nextUsername = newUsername !== undefined
    ? (String(newUsername).trim().toLowerCase() || null)
    : (user.username || null);
  if (nextUsername && !/^[a-z0-9_.-]{3,32}$/i.test(nextUsername)) {
    throw new Error('Username must be 3-32 characters (letters, numbers, dot, underscore, hyphen).');
  }
  if (nextUsername) {
    const unDup = db.prepare('SELECT id FROM users WHERE LOWER(username) = ? AND id != ?').get(nextUsername, user.id);
    if (unDup) throw new Error('Username is already in use.');
  }

  const nextName = String(newName || user.name).trim();
  if (!nextName || nextName.length < 2) throw new Error('Full name is required.');

  const changingPw = Boolean(newPassword && String(newPassword).length > 0);
  let nextHash = user.password_hash;
  let pwChangedAt = user.password_changed_at;
  const now = new Date().toISOString();

  if (changingPw) {
    if (String(newPassword) !== String(confirmNewPassword || '')) {
      throw new Error('New password and confirmation do not match.');
    }
    const pwErr = validatePasswordStrength(newPassword);
    if (pwErr) throw new Error(pwErr);
    if (isPasswordReused(user.id, newPassword)) {
      throw new Error('Cannot reuse any of your last 5 passwords.');
    }
    nextHash = hashPassword(newPassword);
    pwChangedAt = now;
  }

  const changedEmailOrPw = changingPw || nextEmail !== user.email || nextUsername !== (user.username || null);
  db.exec('BEGIN');
  try {
    db.prepare(`
      UPDATE users SET email = ?, username = ?, name = ?, password_hash = ?, password_changed_at = ?
      WHERE id = ?
    `).run(nextEmail, nextUsername, nextName, nextHash, pwChangedAt, user.id);
    if (changingPw) {
      db.prepare('INSERT INTO password_history (user_id, password_hash, created_at) VALUES (?, ?, ?)').run(user.id, nextHash, now);
    }
    if (changedEmailOrPw) {
      // Invalidate ALL active sessions for this user on sensitive credential changes
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const freshUser = {
    id: user.id,
    email: nextEmail,
    username: nextUsername,
    name: nextName,
    role: user.role,
    two_factor_enabled: Boolean(user.two_factor_enabled && user.mfa_secret),
    permissions: JSON.parse(user.permissions_json || '[]')
  };
  const rotated = createSessionForUser(freshUser, req, true);
  logAudit(db, nextEmail, 'owner_credentials_updated', 'user', nextEmail, { changedEmail: nextEmail !== user.email, changedPassword: changingPw, sessionsRotated: changedEmailOrPw }, ip);
  recordSecurityAlert(db, 'info', 'credential_change', `Admin credentials updated cleanly for ${nextEmail} (all prior sessions invalidated)`, nextEmail, ip, nextEmail);
  return { user: freshUser, session: rotated };
}

function rotateSession(oldToken, user, req, mfaVerified = true) {
  destroySession(oldToken);
  return createSessionForUser(user, req, mfaVerified);
}

function destroySession(token) {
  if (!token) return;
  const db = getDb();
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

function setSessionCookie(res, token, req) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`
  ];
  if (isHttps) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

function requireAdmin(permission, options = {}) {
  return (req, res, next) => {
    const session = getSessionFromReq(req);
    if (!session) {
      return res.status(401).json({ ok: false, error: 'Authentication required.' });
    }
    if (!session.mfaVerified) {
      return res.status(401).json({ ok: false, mfaRequired: true, error: 'Multi-factor authentication verification required.' });
    }
    if (session.mfaEnrollmentRequired && !options.allowDuringMfaSetup) {
      return res.status(403).json({ ok: false, mfaEnrollmentRequired: true, error: 'Mandatory MFA enrollment must be completed for Owner/Administrator accounts.' });
    }
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const sentCsrf = req.headers['x-csrf-token'];
      if (!sentCsrf || !session.csrfToken || sentCsrf.length !== session.csrfToken.length
        || !crypto.timingSafeEqual(Buffer.from(sentCsrf), Buffer.from(session.csrfToken))) {
        return res.status(403).json({ ok: false, error: 'Invalid or missing CSRF token.' });
      }
    }
    if (options.requireReauth && !session.reauthFresh) {
      return res.status(428).json({ ok: false, reauthRequired: true, error: 'Recent password/MFA re-authentication required for this sensitive action.' });
    }
    const perms = session.user.permissions || [];
    if (permission && !perms.includes('*') && !perms.includes(permission)) {
      recordSecurityAlert(getDb(), 'medium', 'unauthorized_access', `Blocked unauthorized ${permission} access by ${session.user.email} (${session.user.role})`, session.user.email, getClientIp(req), req.originalUrl);
      return res.status(403).json({ ok: false, error: `Permission denied: requires "${permission}" access.` });
    }
    req.adminSession = session;
    next();
  };
}

module.exports = {
  ROLE_PERMISSIONS,
  CONFIG_KEY_PERMISSIONS,
  MFA_MANDATORY_ROLES,
  getClientIp,
  hasAnyAdminUser,
  validatePasswordStrength,
  isPasswordReused,
  createOwnerIfEmpty,
  authenticateUser,
  getSessionFromReq,
  rotateSession,
  destroySession,
  setSessionCookie,
  clearSessionCookie,
  requireAdmin,
  generateTotpSecret,
  verifyTotpCode,
  computeTotpAt,
  buildOtpAuthUri,
  generateRecoveryCodes,
  consumeRecoveryCode,
  updateAdminOwnCredentials
};
