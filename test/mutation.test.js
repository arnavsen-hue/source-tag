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
process.env.SERVICE_NAME = 'mutation-suite';

const assert = require('assert');
const http = require('http');
const test = require('./helpers/test-api');

const captured = [];

function fakeRequest() {
  captured.push({
    thisValue: this,
    args: Array.prototype.slice.call(arguments)
  });

  return {
    end: function end() {
      return this;
    },
    on: function on() {
      return this;
    }
  };
}

http.request = fakeRequest;
http.get = fakeRequest;

require('../index');

function lastCall() {
  assert.strictEqual(captured.length, 1);
  return captured[0];
}

function resetCaptured() {
  captured.length = 0;
}

test('http.request clones options and plain header objects before injecting', function () {
  resetCaptured();

  const headers = {
    'x-existing': 'kept'
  };
  const options = {
    hostname: 'example.test',
    path: '/plain-object',
    method: 'POST',
    headers: headers
  };

  http.request(options);

  const passedOptions = lastCall().args[0];

  assert.deepStrictEqual(options, {
    hostname: 'example.test',
    path: '/plain-object',
    method: 'POST',
    headers: {
      'x-existing': 'kept'
    }
  });
  assert.strictEqual(options.headers, headers);
  assert.strictEqual(headers['X-Source-Service'], undefined);
  assert.notStrictEqual(passedOptions, options);
  assert.notStrictEqual(passedOptions.headers, headers);
  assert.strictEqual(passedOptions.headers['x-existing'], 'kept');
  assert.strictEqual(passedOptions.headers['X-Source-Service'], 'mutation-suite');
});

test('http.request clones URL options without changing callback placement', function () {
  resetCaptured();

  const url = new URL('http://example.test/url-options');
  const headers = {
    'x-url': 'kept'
  };
  const options = {
    method: 'PATCH',
    headers: headers
  };
  const callback = function callback() {};

  http.request(url, options, callback);

  const args = lastCall().args;
  const passedOptions = args[1];

  assert.strictEqual(args[0], url);
  assert.strictEqual(args[2], callback);
  assert.deepStrictEqual(options, {
    method: 'PATCH',
    headers: {
      'x-url': 'kept'
    }
  });
  assert.strictEqual(options.headers, headers);
  assert.notStrictEqual(passedOptions, options);
  assert.notStrictEqual(passedOptions.headers, headers);
  assert.strictEqual(passedOptions.method, 'PATCH');
  assert.strictEqual(passedOptions.headers['x-url'], 'kept');
  assert.strictEqual(passedOptions.headers['X-Source-Service'], 'mutation-suite');
});

test('http.request does not add headers to the original options object when headers are absent', function () {
  resetCaptured();

  const options = {
    hostname: 'example.test',
    path: '/no-headers'
  };

  http.request(options);

  const passedOptions = lastCall().args[0];

  assert.deepStrictEqual(options, {
    hostname: 'example.test',
    path: '/no-headers'
  });
  assert.notStrictEqual(passedOptions, options);
  assert.deepStrictEqual(passedOptions.headers, {
    'X-Source-Service': 'mutation-suite'
  });
});

test('http.request clones Map header containers before injecting', function () {
  resetCaptured();

  const headers = new Map([
    ['x-existing', 'kept']
  ]);
  const options = {
    headers: headers
  };

  http.request(options);

  const passedHeaders = lastCall().args[0].headers;

  assert.strictEqual(options.headers, headers);
  assert.strictEqual(headers.has('X-Source-Service'), false);
  assert.strictEqual(headers.has('x-source-service'), false);
  assert.deepStrictEqual(Array.from(headers.entries()), [
    ['x-existing', 'kept']
  ]);
  assert.notStrictEqual(passedHeaders, headers);
  assert.ok(passedHeaders instanceof Map);
  assert.strictEqual(passedHeaders.get('x-existing'), 'kept');
  assert.strictEqual(passedHeaders.get('X-Source-Service'), 'mutation-suite');
});

test('http.request clones Headers instances before injecting', {
  skip: typeof globalThis.Headers === 'function' ? false : 'global Headers is unavailable on this Node.js version'
}, function () {
  resetCaptured();

  const headers = new Headers([
    ['x-existing', 'kept']
  ]);
  const options = {
    headers: headers
  };

  http.request(options);

  const passedHeaders = lastCall().args[0].headers;

  assert.strictEqual(options.headers, headers);
  assert.strictEqual(headers.get('x-existing'), 'kept');
  assert.strictEqual(headers.has('x-source-service'), false);
  assert.notStrictEqual(passedHeaders, headers);
  assert.ok(passedHeaders instanceof Headers);
  assert.strictEqual(passedHeaders.get('x-existing'), 'kept');
  assert.strictEqual(passedHeaders.get('x-source-service'), 'mutation-suite');
});

test('http.request clones tuple header arrays and nested tuples before injecting', function () {
  resetCaptured();

  const firstTuple = ['x-existing', 'kept'];
  const headers = [firstTuple];
  const options = {
    headers: headers
  };

  http.request(options);

  const passedHeaders = lastCall().args[0].headers;

  assert.strictEqual(options.headers, headers);
  assert.deepStrictEqual(headers, [
    ['x-existing', 'kept']
  ]);
  assert.notStrictEqual(passedHeaders, headers);
  assert.notStrictEqual(passedHeaders[0], firstTuple);
  assert.deepStrictEqual(passedHeaders, [
    ['x-existing', 'kept'],
    ['X-Source-Service', 'mutation-suite']
  ]);
});

test('http.request clones flat header arrays before injecting', function () {
  resetCaptured();

  const headers = ['x-existing', 'kept'];
  const options = {
    headers: headers
  };

  http.request(options);

  const passedHeaders = lastCall().args[0].headers;

  assert.strictEqual(options.headers, headers);
  assert.deepStrictEqual(headers, ['x-existing', 'kept']);
  assert.notStrictEqual(passedHeaders, headers);
  assert.deepStrictEqual(passedHeaders, [
    'x-existing',
    'kept',
    'X-Source-Service',
    'mutation-suite'
  ]);
});
