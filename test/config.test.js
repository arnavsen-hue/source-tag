'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('./helpers/test-api');
const child = require('./helpers/child-process');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'source-tag-test-'));
}

function removeDir(dir) {
  if (fs.rmSync) {
    fs.rmSync(dir, { recursive: true, force: true });
    return;
  }

  fs.rmdirSync(dir, { recursive: true });
}

function httpAssertionSource(assertionSource, prelude) {
  return [
    "'use strict';",
    "const assert = require('assert');",
    "const http = require('http');",
    prelude || '',
    'require(' + JSON.stringify(child.sourceTagPath) + ');',
    'let failure;',
    'const server = http.createServer(function (req, res) {',
    '  try {',
    assertionSource,
    '  } catch (err) {',
    '    failure = err;',
    '    res.statusCode = 500;',
    '  }',
    "  res.end('ok');",
    '});',
    "server.listen(0, '127.0.0.1', function () {",
    '  const req = http.request({',
    "    hostname: '127.0.0.1',",
    '    port: server.address().port,',
    "    path: '/'",
    '  }, function (res) {',
    '    res.resume();',
    "    res.on('end', function () {",
    '      server.close(function () {',
    '        if (failure) throw failure;',
    '      });',
    '    });',
    '  });',
    "  req.on('error', function (err) {",
    '    server.close(function () { throw err; });',
    '  });',
    '  req.end();',
    '});'
  ].join('\n');
}

test('DISABLE_SOURCE_TAG=1 leaves outbound HTTP requests unmodified', function () {
  const result = child.runNode(httpAssertionSource(
    "assert.strictEqual(req.headers['x-source-service'], undefined);"
  ), {
    env: {
      DISABLE_SOURCE_TAG: '1',
      SERVICE_NAME: 'disabled-service'
    }
  });

  child.assertCleanExit(assert, result);
  assert.match(result.stdout, /disabled via DISABLE_SOURCE_TAG/);
});

test('SOURCE_TAG_DISABLE_HTTP=1 leaves http and https functions unpatched', function () {
  const result = child.runNode([
    "'use strict';",
    "const assert = require('assert');",
    "const http = require('http');",
    "const https = require('https');",
    'const before = {',
    '  httpRequest: http.request,',
    '  httpGet: http.get,',
    '  httpsRequest: https.request,',
    '  httpsGet: https.get',
    '};',
    'require(' + JSON.stringify(child.sourceTagPath) + ');',
    'assert.strictEqual(http.request, before.httpRequest);',
    'assert.strictEqual(http.get, before.httpGet);',
    'assert.strictEqual(https.request, before.httpsRequest);',
    'assert.strictEqual(https.get, before.httpsGet);'
  ].join('\n'), {
    env: {
      SERVICE_NAME: 'disable-http-service',
      SOURCE_TAG_DISABLE_HTTP: '1'
    }
  });

  child.assertCleanExit(assert, result);
  assert.match(result.stdout, /"skipped":\["http","https"/);
});

test('SOURCE_TAG_DISABLE_FETCH=1 leaves global fetch unpatched', function () {
  const result = child.runNode([
    "'use strict';",
    "const assert = require('assert');",
    'const beforeFetch = globalThis.fetch;',
    'require(' + JSON.stringify(child.sourceTagPath) + ');',
    'assert.strictEqual(globalThis.fetch, beforeFetch);'
  ].join('\n'), {
    env: {
      SERVICE_NAME: 'disable-fetch-service',
      SOURCE_TAG_DISABLE_FETCH: '1'
    }
  });

  child.assertCleanExit(assert, result);
  assert.match(result.stdout, /"skipped":\["fetch"/);
});

test('SOURCE_TAG_DISABLE_HTTP2=1 leaves http2.connect unpatched', function () {
  const result = child.runNode([
    "'use strict';",
    "const assert = require('assert');",
    "const http2 = require('http2');",
    'const beforeConnect = http2.connect;',
    'require(' + JSON.stringify(child.sourceTagPath) + ');',
    'assert.strictEqual(http2.connect, beforeConnect);'
  ].join('\n'), {
    env: {
      SERVICE_NAME: 'disable-http2-service',
      SOURCE_TAG_DISABLE_HTTP2: '1'
    }
  });

  child.assertCleanExit(assert, result);
  assert.match(result.stdout, /"skipped":\["http2"/);
});

test('startup log and active state include transport opt-out flags', function () {
  const result = child.runNode([
    "'use strict';",
    "const assert = require('assert');",
    'require(' + JSON.stringify(child.sourceTagPath) + ');',
    "const state = process[Symbol.for('source-tag.state')];",
    'assert.deepStrictEqual(state.transportOptOuts, {',
    '  SOURCE_TAG_DISABLE_HTTP: false,',
    '  SOURCE_TAG_DISABLE_FETCH: true,',
    '  SOURCE_TAG_DISABLE_HTTP2: true,',
    '  SOURCE_TAG_DISABLE_UNDICI: true',
    '});'
  ].join('\n'), {
    env: {
      SERVICE_NAME: 'transport-log-service',
      SOURCE_TAG_DISABLE_FETCH: '1',
      SOURCE_TAG_DISABLE_HTTP2: '1',
      SOURCE_TAG_DISABLE_UNDICI: '1'
    }
  });

  child.assertCleanExit(assert, result);
  assert.match(result.stdout, /"transportOptOuts":\{/);
  assert.match(result.stdout, /"SOURCE_TAG_DISABLE_HTTP":false/);
  assert.match(result.stdout, /"SOURCE_TAG_DISABLE_FETCH":true/);
  assert.match(result.stdout, /"SOURCE_TAG_DISABLE_HTTP2":true/);
  assert.match(result.stdout, /"SOURCE_TAG_DISABLE_UNDICI":true/);
});

test('missing service name is fail-open by default and does not patch transports', function () {
  const cwd = tempDir();

  try {
    const result = child.runNode(httpAssertionSource(
      "assert.strictEqual(req.headers['x-source-service'], undefined);"
    ), {
      cwd: cwd,
      env: {}
    });

    child.assertCleanExit(assert, result);
    assert.match(result.stderr, /SERVICE_NAME is missing/);
  } finally {
    removeDir(cwd);
  }
});

test('SOURCE_TAG_STRICT=1 fails startup when the service name is missing', function () {
  const cwd = tempDir();

  try {
    const result = child.runNode([
      "'use strict';",
      "const assert = require('assert');",
      'assert.throws(function () {',
      '  require(' + JSON.stringify(child.sourceTagPath) + ');',
      "}, /SERVICE_NAME is missing/);"
    ].join('\n'), {
      cwd: cwd,
      env: {
        SOURCE_TAG_STRICT: '1'
      }
    });

    child.assertCleanExit(assert, result);
    assert.match(result.stderr, /SERVICE_NAME is missing/);
  } finally {
    removeDir(cwd);
  }
});

test('invalid SOURCE_HEADER falls back to X-Source-Service outside strict mode', function () {
  const result = child.runNode(httpAssertionSource([
    "assert.strictEqual(req.headers['x-source-service'], 'invalid-header-service');",
    "assert.strictEqual(req.headers['bad header'], undefined);"
  ].join('\n')), {
    env: {
      SERVICE_NAME: 'invalid-header-service',
      SOURCE_HEADER: 'bad header'
    }
  });

  child.assertCleanExit(assert, result);
  assert.match(result.stderr, /falling back to default/);
});

test('SOURCE_TAG_STRICT=1 fails startup for invalid SOURCE_HEADER names', function () {
  const result = child.runNode([
    "'use strict';",
    "const assert = require('assert');",
    'assert.throws(function () {',
    '  require(' + JSON.stringify(child.sourceTagPath) + ');',
    "}, /SOURCE_HEADER is not a valid HTTP header name/);"
  ].join('\n'), {
    env: {
      SERVICE_NAME: 'strict-invalid-header-service',
      SOURCE_HEADER: 'bad header',
      SOURCE_TAG_STRICT: '1'
    }
  });

  child.assertCleanExit(assert, result);
  assert.match(result.stderr, /SOURCE_HEADER is not a valid HTTP header name/);
});

test('SOURCE_HEADER=Authorization falls back to X-Source-Service outside strict mode', function () {
  const result = child.runNode(httpAssertionSource([
    "assert.strictEqual(req.headers['x-source-service'], 'reserved-authorization-service');",
    "assert.strictEqual(req.headers.authorization, undefined);"
  ].join('\n')), {
    env: {
      SERVICE_NAME: 'reserved-authorization-service',
      SOURCE_HEADER: 'Authorization'
    }
  });

  child.assertCleanExit(assert, result);
  assert.match(result.stderr, /reserved and cannot be used/);
  assert.match(result.stderr, /falling back to default/);
});

test('SOURCE_HEADER=Cookie falls back to X-Source-Service outside strict mode', function () {
  const result = child.runNode(httpAssertionSource([
    "assert.strictEqual(req.headers['x-source-service'], 'reserved-cookie-service');",
    "assert.strictEqual(req.headers.cookie, undefined);"
  ].join('\n')), {
    env: {
      SERVICE_NAME: 'reserved-cookie-service',
      SOURCE_HEADER: 'Cookie'
    }
  });

  child.assertCleanExit(assert, result);
  assert.match(result.stderr, /reserved and cannot be used/);
  assert.match(result.stderr, /falling back to default/);
});

test('empty SOURCE_HEADER falls back to X-Source-Service with a warning', function () {
  const result = child.runNode(httpAssertionSource(
    "assert.strictEqual(req.headers['x-source-service'], 'empty-header-service');"
  ), {
    env: {
      SERVICE_NAME: 'empty-header-service',
      SOURCE_HEADER: ''
    }
  });

  child.assertCleanExit(assert, result);
  assert.match(result.stderr, /SOURCE_HEADER is empty/);
  assert.match(result.stderr, /falling back to default/);
});

test('SOURCE_TAG_STRICT=1 fails startup for reserved SOURCE_HEADER names', function () {
  const result = child.runNode([
    "'use strict';",
    "const assert = require('assert');",
    'assert.throws(function () {',
    '  require(' + JSON.stringify(child.sourceTagPath) + ');',
    "}, /SOURCE_HEADER is reserved and cannot be used/);"
  ].join('\n'), {
    env: {
      SERVICE_NAME: 'strict-reserved-header-service',
      SOURCE_HEADER: 'Authorization',
      SOURCE_TAG_STRICT: '1'
    }
  });

  child.assertCleanExit(assert, result);
  assert.match(result.stderr, /SOURCE_HEADER is reserved and cannot be used/);
});

test('package-name fallback resolution uses package.json in the current working directory', function () {
  const cwd = tempDir();

  try {
    fs.writeFileSync(
      path.join(cwd, 'package.json'),
      JSON.stringify({ name: 'package-fallback-service' }),
      'utf8'
    );

    const result = child.runNode(httpAssertionSource(
      "assert.strictEqual(req.headers['x-source-service'], 'package-fallback-service');"
    ), {
      cwd: cwd,
      env: {}
    });

    child.assertCleanExit(assert, result);
  } finally {
    removeDir(cwd);
  }
});

test('npm_package_name fallback resolution is used when explicit service envs are absent', function () {
  const cwd = tempDir();

  try {
    const result = child.runNode(httpAssertionSource(
      "assert.strictEqual(req.headers['x-source-service'], 'npm-package-service');"
    ), {
      cwd: cwd,
      env: {
        npm_package_name: 'npm-package-service'
      }
    });

    child.assertCleanExit(assert, result);
  } finally {
    removeDir(cwd);
  }
});

test('SOURCE_SERVICE fallback resolution is used when SERVICE_NAME is absent', function () {
  const cwd = tempDir();

  try {
    const result = child.runNode(httpAssertionSource(
      "assert.strictEqual(req.headers['x-source-service'], 'source-service-fallback');"
    ), {
      cwd: cwd,
      env: {
        SOURCE_SERVICE: 'source-service-fallback'
      }
    });

    child.assertCleanExit(assert, result);
  } finally {
    removeDir(cwd);
  }
});

test('multiple loads with the same configuration are idempotent', function () {
  const result = child.runNode(httpAssertionSource(
    [
      "assert.strictEqual(req.headers['x-source-service'], 'idempotent-service');",
      'assert.strictEqual(http.request, firstRequest);',
      'assert.strictEqual(http.get, firstGet);'
    ].join('\n'),
    [
      'require(' + JSON.stringify(child.sourceTagPath) + ');',
      'const firstRequest = http.request;',
      'const firstGet = http.get;',
      'delete require.cache[require.resolve(' + JSON.stringify(child.sourceTagPath) + ')];'
    ].join('\n')
  ), {
    env: {
      SERVICE_NAME: 'idempotent-service'
    }
  });

  child.assertCleanExit(assert, result);
  assert.match(result.stdout, /already active with same configuration/);
});

test('multiple loads keep the first active configuration', function () {
  const result = child.runNode(httpAssertionSource(
    "assert.strictEqual(req.headers['x-source-service'], 'first-service');",
    [
      "process.env.SERVICE_NAME = 'first-service';",
      'require(' + JSON.stringify(child.sourceTagPath) + ');',
      'delete require.cache[require.resolve(' + JSON.stringify(child.sourceTagPath) + ')];',
      "process.env.SERVICE_NAME = 'second-service';"
    ].join('\n')
  ), {
    env: {
      SERVICE_NAME: 'first-service'
    }
  });

  child.assertCleanExit(assert, result);
  assert.match(result.stderr, /already active with a different configuration/);
});
