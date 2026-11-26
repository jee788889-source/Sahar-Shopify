const { createOwnerIfEmpty, hasAnyAdminUser } = require('./auth/auth');

const email = process.env.ADMIN_EMAIL || process.argv[2];
const password = process.env.ADMIN_PASSWORD || process.argv[3];
const name = process.env.ADMIN_NAME || process.argv[4] || 'Store Owner';

if (hasAnyAdminUser()) {
  console.log('Owner account already provisioned. Initial setup is locked.');
  process.exit(0);
}

if (!email || !password) {
  console.log('Usage: node tools/setup-admin.js <owner_email> <strong_password_min_10_chars> [name]');
  console.log('Or open /admin/login in browser to complete one-time Owner provisioning + MFA setup.');
  process.exit(1);
}

const owner = createOwnerIfEmpty(email, name, password, 'cli');
console.log('Owner account created securely (Argon2id):', owner.email);
