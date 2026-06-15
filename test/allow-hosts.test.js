'use strict';

const assert = require('assert');
const test = require('./helpers/test-api');
const child = require('./helpers/child-process');

function allowHostsAssertionSource(hosts, assertions) {
  const requests = hosts.map(function (host, index) {
    return [
      '      await send(' + JSON.stringify(host) + ', ' + JSON.stringify('/r' + index) + ');'
    ].join('\n');
  }).join('\n');

  return [
    "'use strict';",
    "const assert = require('assert');",
    "const http = require('http');",
    'require(' + JSON.stringify(child.sourceTagPath) + ');',
    'const seen = {};',
    'const server = http.createServer(function (req, res) {',
    '  seen[req.url] = req.headers;',
    "  res.end('ok');",
    '});',
    'function lookup(hostname, options, callback) {',
    '  if (options && options.all) {',
    "    callback(null, [{ address: '127.0.0.1', family: 4 }]);",
    '    return;',
    '  }',
    "  callback(null, '127.0.0.1', 4);",
    '}',
    'function send(hostname, path) {',
    '  return new Promise(function (resolve, reject) {',
    '    const req = http.request({',
    '      hostname: hostname,',
    '      port: server.address().port,',
    '      path: path,',
    '      lookup: lookup',
    '    }, function (res) {',
    '      res.resume();',
    "      res.on('end', resolve);",
    '    });',
    "    req.on('error', reject);",
    '    req.end();',
    '  });',
    '}',
    "server.listen(0, '127.0.0.1', async function () {",
    '  try {',
    requests,
    assertions,
    '  } catch (err) {',
    '    server.close(function () { throw err; });',
    '    return;',
    '  }',
    '  server.close();',
    '});'
  ].join('\n');
}

test('SOURCE_TAG_ALLOW_HOSTS unset injects headers on all hosts', function () {
  const result = child.runNode(allowHostsAssertionSource(
    ['api.external.com'],
    "assert.strictEqual(seen['/r0']['x-source-service'], 'allow-all-service');"
  ), {
    env: {
      SERVICE_NAME: 'allow-all-service'
    }
  });

  child.assertCleanExit(assert, result);
});

test('SOURCE_TAG_ALLOW_HOSTS exact host injects only on matching hosts', function () {
  const result = child.runNode(allowHostsAssertionSource([
    'allowed.internal.com',
    'api.external.com'
  ], [
    "assert.strictEqual(seen['/r0']['x-source-service'], 'exact-allow-service');",
    "assert.strictEqual(seen['/r1']['x-source-service'], undefined);"
  ].join('\n')), {
    env: {
      SERVICE_NAME: 'exact-allow-service',
      SOURCE_TAG_ALLOW_HOSTS: 'allowed.internal.com'
    }
  });

  child.assertCleanExit(assert, result);
  assert.match(result.stdout, /"allowHosts":\["allowed\.internal\.com"\]/);
});

test('SOURCE_TAG_ALLOW_HOSTS segment glob matches one subdomain segment only', function () {
  const result = child.runNode(allowHostsAssertionSource([
    'foo.internal.com',
    'internal.com',
    'foo.bar.internal.com'
  ], [
    "assert.strictEqual(seen['/r0']['x-source-service'], 'glob-allow-service');",
    "assert.strictEqual(seen['/r1']['x-source-service'], undefined);",
    "assert.strictEqual(seen['/r2']['x-source-service'], undefined);"
  ].join('\n')), {
    env: {
      SERVICE_NAME: 'glob-allow-service',
      SOURCE_TAG_ALLOW_HOSTS: '*.internal.com'
    }
  });

  child.assertCleanExit(assert, result);
});

test('SOURCE_TAG_ALLOW_HOSTS matching is case-insensitive', function () {
  const result = child.runNode(allowHostsAssertionSource(
    ['Foo.Internal.Com'],
    "assert.strictEqual(seen['/r0']['x-source-service'], 'case-allow-service');"
  ), {
    env: {
      SERVICE_NAME: 'case-allow-service',
      SOURCE_TAG_ALLOW_HOSTS: '*.Internal.COM'
    }
  });

  child.assertCleanExit(assert, result);
});
