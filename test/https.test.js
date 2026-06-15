'use strict';

delete process.env.DISABLE_SOURCE_TAG;
delete process.env.SOURCE_HEADER;
delete process.env.SOURCE_SERVICE;
delete process.env.SOURCE_TAG_ALLOW_HOSTS;
delete process.env.SOURCE_TAG_STRICT;
delete process.env.SOURCE_TAG_DISABLE_HTTP;
delete process.env.SOURCE_TAG_DISABLE_FETCH;
delete process.env.SOURCE_TAG_DISABLE_HTTP2;
delete process.env.SOURCE_TAG_DISABLE_UNDICI;
process.env.SERVICE_NAME = 'https-suite';

require('../index');

const assert = require('assert');
const fs = require('fs');
const https = require('https');
const path = require('path');
const test = require('./helpers/test-api');
const servers = require('./helpers/servers');

const tlsOptions = {
  key: fs.readFileSync(path.join(__dirname, 'fixtures', 'tls', 'key.pem')),
  cert: fs.readFileSync(path.join(__dirname, 'fixtures', 'tls', 'cert.pem'))
};

test('https.request injects X-Source-Service and preserves request/response behavior', async function () {
  let seen;
  const server = await servers.startHttpsServer(tlsOptions, async function (req, res) {
    const body = await servers.collectRequestBody(req);

    seen = {
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: body
    };

    res.statusCode = 208;
    res.setHeader('x-reply', 'https-request');
    res.end('secure-request-ok');
  });

  try {
    const response = await servers.requestWith(https, {
      hostname: '127.0.0.1',
      port: server.address().port,
      path: '/secure-request',
      method: 'PUT',
      rejectUnauthorized: false,
      headers: {
        'x-existing': 'secure-kept'
      }
    }, 'secure-payload');

    assert.strictEqual(response.statusCode, 208);
    assert.strictEqual(response.headers['x-reply'], 'https-request');
    assert.strictEqual(response.body, 'secure-request-ok');
    assert.strictEqual(seen.method, 'PUT');
    assert.strictEqual(seen.url, '/secure-request');
    assert.strictEqual(seen.body, 'secure-payload');
    assert.strictEqual(seen.headers['x-source-service'], 'https-suite');
    assert.strictEqual(seen.headers['x-existing'], 'secure-kept');
  } finally {
    await servers.close(server);
  }
});

test('https.get injects X-Source-Service and preserves GET behavior', async function () {
  let seen;
  const server = await servers.startHttpsServer(tlsOptions, function (req, res) {
    seen = {
      method: req.method,
      url: req.url,
      headers: req.headers
    };

    res.statusCode = 209;
    res.setHeader('x-reply', 'https-get');
    res.end('secure-get-ok');
  });

  try {
    const url = new URL('https://127.0.0.1:' + server.address().port + '/secure-get?mode=url');
    const response = await servers.getWith(https, url, {
      rejectUnauthorized: false
    });

    assert.strictEqual(response.statusCode, 209);
    assert.strictEqual(response.headers['x-reply'], 'https-get');
    assert.strictEqual(response.body, 'secure-get-ok');
    assert.strictEqual(seen.method, 'GET');
    assert.strictEqual(seen.url, '/secure-get?mode=url');
    assert.strictEqual(seen.headers['x-source-service'], 'https-suite');
  } finally {
    await servers.close(server);
  }
});
