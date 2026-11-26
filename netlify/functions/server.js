process.env.NETLIFY = process.env.NETLIFY || 'true';

const http = require('http');
const { PassThrough } = require('stream');
const app = require('../../tools/preview-server/server');

function toBuffer(chunk, encoding) {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk);
  return Buffer.from(String(chunk), typeof encoding === 'string' ? encoding : 'utf8');
}

function createNodeRequest(webReq, rawBody, context) {
  const urlObj = new URL(webReq.url);
  const socket = new PassThrough();
  socket.remoteAddress = context?.ip || webReq.headers.get('x-nf-client-connection-ip') || '127.0.0.1';
  socket.encrypted = urlObj.protocol === 'https:';

  const nodeReq = new http.IncomingMessage(socket);
  nodeReq.method = (webReq.method || 'GET').toUpperCase();
  nodeReq.url = urlObj.pathname + urlObj.search;
  nodeReq.originalUrl = nodeReq.url;
  webReq.headers.forEach((value, key) => {
    nodeReq.headers[key.toLowerCase()] = value;
  });
  if (rawBody.length) nodeReq.push(rawBody);
  nodeReq.push(null);
  return nodeReq;
}

function dispatchExpress(webReq, rawBody, context) {
  return new Promise((resolve, reject) => {
    const nodeReq = createNodeRequest(webReq, rawBody, context);
    const nodeRes = new http.ServerResponse(nodeReq);
    const chunks = [];
    let resolved = false;

    const finalizeResponse = () => {
      if (resolved) return;
      resolved = true;
      nodeRes.headersSent = true;
      nodeRes.emit('finish');

      const outHeaders = new Headers();
      const rawHeaders = nodeRes.getHeaders();
      for (const [key, val] of Object.entries(rawHeaders)) {
        if (Array.isArray(val)) {
          val.forEach((v) => outHeaders.append(key, String(v)));
        } else if (val !== undefined && val !== null) {
          outHeaders.set(key, String(val));
        }
      }

      const status = nodeRes.statusCode || 200;
      const body = (status === 204 || status === 304) ? null : Buffer.concat(chunks);
      resolve(new Response(body, { status, headers: outHeaders }));
    };

    nodeRes.write = function write(chunk, encoding, cb) {
      if (typeof chunk === 'function') { cb = chunk; chunk = null; }
      else if (typeof encoding === 'function') { cb = encoding; encoding = undefined; }
      if (chunk !== undefined && chunk !== null && chunk !== '') {
        chunks.push(toBuffer(chunk, encoding));
      }
      if (typeof cb === 'function') process.nextTick(cb);
      return true;
    };

    nodeRes.end = function end(chunk, encoding, cb) {
      if (typeof chunk === 'function') { cb = chunk; chunk = null; }
      else if (typeof encoding === 'function') { cb = encoding; encoding = undefined; }
      if (chunk !== undefined && chunk !== null && chunk !== '') {
        chunks.push(toBuffer(chunk, encoding));
      }
      nodeRes.finished = true;
      if (!nodeRes.writableEnded) {
        try {
          Object.defineProperty(nodeRes, 'writableEnded', { value: true, configurable: true });
          Object.defineProperty(nodeRes, 'writableFinished', { value: true, configurable: true });
        } catch {
          // Non-configurable in strict builds; resolved flag handles idempotency
        }
      }
      if (typeof cb === 'function') process.nextTick(cb);
      finalizeResponse();
      return nodeRes;
    };

    nodeRes.once('error', reject);

    app(nodeReq, nodeRes, (err) => {
      if (err) reject(err);
      else if (!resolved) {
        nodeRes.statusCode = 404;
        nodeRes.end('Not Found');
      }
    });
  });
}

module.exports = async (request, context) => {
  const method = (request.method || 'GET').toUpperCase();
  const rawBody = (method === 'GET' || method === 'HEAD')
    ? Buffer.alloc(0)
    : Buffer.from(await request.arrayBuffer());
  return dispatchExpress(request, rawBody, context);
};
