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
process.env.SERVICE_NAME = 'http2-suite';

require('../index');

const assert = require('assert');
const http2 = require('http2');
const test = require('./helpers/test-api');
const servers = require('./helpers/servers');

function collectHttp2Stream(stream) {
  return new Promise(function (resolve, reject) {
    let body = '';

    stream.setEncoding('utf8');
    stream.on('data', function (chunk) {
      body += chunk;
    });
    stream.on('error', reject);
    stream.on('end', function () {
      resolve(body);
    });
  });
}

function requestHttp2(client, headers, body) {
  return new Promise(function (resolve, reject) {
    let responseHeaders;
    let responseBody = '';
    const req = client.request(headers);

    req.setEncoding('utf8');
    req.on('response', function (headers) {
      responseHeaders = headers;
    });
    req.on('data', function (chunk) {
      responseBody += chunk;
    });
    req.on('error', reject);
    req.on('end', function () {
      resolve({
        headers: responseHeaders,
        body: responseBody
      });
    });
    req.end(body);
  });
}

test('HTTP/2 injects lowercase x-source-service and preserves stream behavior', async function () {
  let seen;
  const server = await servers.startHttp2Server(async function (stream, headers) {
    const body = await collectHttp2Stream(stream);

    seen = {
      headers: headers,
      body: body
    };

    stream.respond({
      ':status': 214,
      'x-reply': 'http2-request'
    });
    stream.end('http2-ok');
  });
  const client = http2.connect('http://127.0.0.1:' + server.address().port);

  try {
    const response = await requestHttp2(client, {
      ':method': 'POST',
      ':path': '/h2',
      'x-existing': 'kept'
    }, 'h2-body');

    assert.strictEqual(response.headers[':status'], 214);
    assert.strictEqual(response.headers['x-reply'], 'http2-request');
    assert.strictEqual(response.body, 'http2-ok');
    assert.strictEqual(seen.headers[':method'], 'POST');
    assert.strictEqual(seen.headers[':path'], '/h2');
    assert.strictEqual(seen.headers['x-existing'], 'kept');
    assert.strictEqual(seen.headers['x-source-service'], 'http2-suite');
    assert.strictEqual(Object.prototype.hasOwnProperty.call(seen.headers, 'X-Source-Service'), false);
    assert.strictEqual(seen.body, 'h2-body');
  } finally {
    client.close();
    await servers.close(server);
  }
});

test('HTTP/2 preserves an existing lowercase source header value', async function () {
  let seenHeaders;
  const server = await servers.startHttp2Server(function (stream, headers) {
    seenHeaders = headers;

    stream.respond({
      ':status': 215
    });
    stream.end('existing-ok');
  });
  const client = http2.connect('http://127.0.0.1:' + server.address().port);

  try {
    const response = await requestHttp2(client, {
      ':path': '/h2-existing',
      'x-source-service': 'h2-caller'
    });

    assert.strictEqual(response.headers[':status'], 215);
    assert.strictEqual(response.body, 'existing-ok');
    assert.strictEqual(seenHeaders['x-source-service'], 'h2-caller');
  } finally {
    client.close();
    await servers.close(server);
  }
});
