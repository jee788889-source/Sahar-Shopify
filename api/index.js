process.env.VERCEL = process.env.VERCEL || '1';

const app = require('../tools/preview-server/server');

module.exports = app;
