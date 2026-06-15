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
process.env.SERVICE_NAME = 'http-suite';

require('../index');

const assert = require('assert');
const http = require('http');
const test = require('./helpers/test-api');
const servers = require('./helpers/servers');

test('http.request injects X-Source-Service and preserves request/response behavior', async function () {
  let seen;
  const server = await servers.startHttpServer(async function (req, res) {
    const body = await servers.collectRequestBody(req);

    seen = {
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: body
    };

    res.statusCode = 207;
    res.setHeader('x-reply', 'http-request');
    res.end('request-ok');
  });

  try {
    const response = await servers.requestWith(http, {
      hostname: '127.0.0.1',
      port: server.address().port,
      path: '/request?mode=post',
      method: 'POST',
      headers: {
        'x-existing': 'kept'
      }
    }, 'payload');

    assert.strictEqual(response.statusCode, 207);
    assert.strictEqual(response.headers['x-reply'], 'http-request');
    assert.strictEqual(response.body, 'request-ok');
    assert.strictEqual(seen.method, 'POST');
    assert.strictEqual(seen.url, '/request?mode=post');
    assert.strictEqual(seen.body, 'payload');
    assert.strictEqual(seen.headers['x-source-service'], 'http-suite');
    assert.strictEqual(seen.headers['x-existing'], 'kept');
  } finally {
    await servers.close(server);
  }
});

test('http.get injects X-Source-Service and preserves GET behavior', async function () {
  let seen;
  const server = await servers.startHttpServer(async function (req, res) {
    seen = {
      method: req.method,
      url: req.url,
      headers: req.headers
    };

    res.statusCode = 204;
    res.setHeader('x-reply', 'http-get');
    res.end();
  });

  try {
    const url = new URL('http://127.0.0.1:' + server.address().port + '/get?mode=url');
    const response = await servers.getWith(http, url);

    assert.strictEqual(response.statusCode, 204);
    assert.strictEqual(response.headers['x-reply'], 'http-get');
    assert.strictEqual(response.body, '');
    assert.strictEqual(seen.method, 'GET');
    assert.strictEqual(seen.url, '/get?mode=url');
    assert.strictEqual(seen.headers['x-source-service'], 'http-suite');
  } finally {
    await servers.close(server);
  }
});

test('http.request preserves an existing source header value', async function () {
  let seenHeaders;
  const server = await servers.startHttpServer(function (req, res) {
    seenHeaders = req.headers;
    res.end('ok');
  });

  try {
    await servers.requestWith(http, {
      hostname: '127.0.0.1',
      port: server.address().port,
      path: '/existing',
      headers: {
        'X-Source-Service': 'caller-service'
      }
    });

    assert.strictEqual(seenHeaders['x-source-service'], 'caller-service');
  } finally {
    await servers.close(server);
  }
});

test('http.request detects existing source headers case-insensitively', async function () {
  let seenHeaders;
  const server = await servers.startHttpServer(function (req, res) {
    seenHeaders = req.headers;
    res.end('ok');
  });

  try {
    await servers.requestWith(http, {
      hostname: '127.0.0.1',
      port: server.address().port,
      path: '/case-insensitive',
      headers: {
        'x-SoUrCe-SeRvIcE': 'mixed-case-caller'
      }
    });

    assert.strictEqual(seenHeaders['x-source-service'], 'mixed-case-caller');
  } finally {
    await servers.close(server);
  }
});
