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
process.env.SERVICE_NAME = 'fetch-suite';

const hasFetch =
  typeof globalThis.fetch === 'function' &&
  typeof globalThis.Headers === 'function' &&
  typeof globalThis.Request === 'function';

if (hasFetch) {
  require('../index');
}

const assert = require('assert');
const test = require('./helpers/test-api');
const servers = require('./helpers/servers');

async function withFetchServer(handler, fn) {
  const server = await servers.startHttpServer(handler);

  try {
    return await fn('http://127.0.0.1:' + server.address().port);
  } finally {
    await servers.close(server);
  }
}

test('global fetch(url) injects X-Source-Service', {
  skip: hasFetch ? false : 'global fetch is unavailable on this Node.js version'
}, async function () {
  let seen;

  await withFetchServer(async function (req, res) {
    seen = {
      method: req.method,
      url: req.url,
      headers: req.headers
    };

    res.statusCode = 210;
    res.setHeader('x-reply', 'fetch-url');
    res.end('fetch-url-ok');
  }, async function (baseUrl) {
    const response = await fetch(baseUrl + '/fetch-url?mode=bare');
    const body = await response.text();

    assert.strictEqual(response.status, 210);
    assert.strictEqual(response.headers.get('x-reply'), 'fetch-url');
    assert.strictEqual(body, 'fetch-url-ok');
    assert.strictEqual(seen.method, 'GET');
    assert.strictEqual(seen.url, '/fetch-url?mode=bare');
    assert.strictEqual(seen.headers['x-source-service'], 'fetch-suite');
  });
});

test('global fetch(url, init) injects X-Source-Service without mutating init headers', {
  skip: hasFetch ? false : 'global fetch is unavailable on this Node.js version'
}, async function () {
  let seen;
  const initHeaders = {
    'x-init': 'kept'
  };
  const init = {
    method: 'POST',
    headers: initHeaders,
    body: 'fetch-body'
  };

  await withFetchServer(async function (req, res) {
    const body = await servers.collectRequestBody(req);

    seen = {
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: body
    };

    res.statusCode = 211;
    res.end('fetch-init-ok');
  }, async function (baseUrl) {
    const response = await fetch(baseUrl + '/fetch-init', init);
    const body = await response.text();

    assert.strictEqual(response.status, 211);
    assert.strictEqual(body, 'fetch-init-ok');
    assert.strictEqual(seen.method, 'POST');
    assert.strictEqual(seen.url, '/fetch-init');
    assert.strictEqual(seen.body, 'fetch-body');
    assert.strictEqual(seen.headers['x-source-service'], 'fetch-suite');
    assert.strictEqual(seen.headers['x-init'], 'kept');
    assert.deepStrictEqual(init, {
      method: 'POST',
      headers: {
        'x-init': 'kept'
      },
      body: 'fetch-body'
    });
    assert.strictEqual(init.headers, initHeaders);
  });
});

test('global fetch(Request) injects X-Source-Service while preserving the Request object', {
  skip: hasFetch ? false : 'global fetch is unavailable on this Node.js version'
}, async function () {
  let seen;

  await withFetchServer(async function (req, res) {
    const body = await servers.collectRequestBody(req);

    seen = {
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: body
    };

    res.statusCode = 212;
    res.end('fetch-request-ok');
  }, async function (baseUrl) {
    const request = new Request(baseUrl + '/fetch-request', {
      method: 'POST',
      headers: {
        'x-request': 'kept'
      },
      body: 'request-body'
    });

    const response = await fetch(request);
    const body = await response.text();

    assert.strictEqual(response.status, 212);
    assert.strictEqual(body, 'fetch-request-ok');
    assert.strictEqual(seen.method, 'POST');
    assert.strictEqual(seen.url, '/fetch-request');
    assert.strictEqual(seen.body, 'request-body');
    assert.strictEqual(seen.headers['x-source-service'], 'fetch-suite');
    assert.strictEqual(seen.headers['x-request'], 'kept');
    assert.strictEqual(request.headers.has('x-source-service'), false);
  });
});

test('global fetch preserves an existing source header value', {
  skip: hasFetch ? false : 'global fetch is unavailable on this Node.js version'
}, async function () {
  let seenHeaders;

  await withFetchServer(function (req, res) {
    seenHeaders = req.headers;
    res.statusCode = 213;
    res.end('fetch-existing-ok');
  }, async function (baseUrl) {
    const response = await fetch(baseUrl + '/fetch-existing', {
      headers: {
        'x-source-service': 'fetch-caller'
      }
    });

    assert.strictEqual(response.status, 213);
    assert.strictEqual(await response.text(), 'fetch-existing-ok');
    assert.strictEqual(seenHeaders['x-source-service'], 'fetch-caller');
  });
});

test('global fetch invalid headers reject instead of throwing synchronously', {
  skip: hasFetch ? false : 'global fetch is unavailable on this Node.js version'
}, async function () {
  let result;

  try {
    result = fetch('http://127.0.0.1:1/fetch-invalid-header', {
      headers: {
        'bad header': 'value'
      }
    });
  } catch (err) {
    assert.fail('fetch threw synchronously: ' + err.message);
  }

  assert.ok(result && typeof result.then === 'function');
  await assert.rejects(result, TypeError);
});

test('global fetch invalid non-object init follows native async rejection behavior', {
  skip: hasFetch ? false : 'global fetch is unavailable on this Node.js version'
}, async function () {
  let result;

  try {
    result = fetch('http://127.0.0.1:1/fetch-invalid-init', 'bad-init');
  } catch (err) {
    assert.fail('fetch threw synchronously: ' + err.message);
  }

  assert.ok(result && typeof result.then === 'function');
  await assert.rejects(result, TypeError);
});
