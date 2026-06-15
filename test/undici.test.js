'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('./helpers/test-api');
const child = require('./helpers/child-process');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'source-tag-undici-test-'));
}

function removeDir(dir) {
  if (fs.rmSync) {
    fs.rmSync(dir, { recursive: true, force: true });
    return;
  }

  fs.rmdirSync(dir, { recursive: true });
}

function writeFakeProject(cwd) {
  const sourceTagDir = path.join(cwd, 'node_modules', 'source-tag');
  const undiciDir = path.join(cwd, 'node_modules', 'undici');

  fs.mkdirSync(sourceTagDir, { recursive: true });
  fs.mkdirSync(undiciDir, { recursive: true });
  fs.copyFileSync(child.sourceTagPath, path.join(sourceTagDir, 'index.js'));
  fs.writeFileSync(
    path.join(sourceTagDir, 'package.json'),
    JSON.stringify({ name: 'source-tag', main: 'index.js' }),
    'utf8'
  );
  fs.writeFileSync(path.join(undiciDir, 'index.js'), fakeUndiciSource(), 'utf8');
}

function fakeUndiciSource() {
  return [
    "'use strict';",
    'const calls = [];',
    'function finish(handler) {',
    '  if (handler.onConnect) handler.onConnect(function noop() {});',
    '  if (handler.onHeaders) handler.onHeaders(200, [], function noop() {}, "OK");',
    '  if (handler.onData) handler.onData(Buffer.from("ok"));',
    '  if (handler.onComplete) handler.onComplete([]);',
    '}',
    'function Dispatcher() {}',
    'Dispatcher.prototype.dispatch = function dispatch(options, handler) {',
    '  calls.push({ target: "Dispatcher", options: options });',
    '  finish(handler);',
    '  return true;',
    '};',
    'function DispatcherBase() {}',
    'DispatcherBase.prototype.dispatch = function dispatch(options, handler) {',
    '  calls.push({ target: this.constructor.name, options: options });',
    '  finish(handler);',
    '  return true;',
    '};',
    'function Client(origin) { this.origin = origin; }',
    'Client.prototype = Object.create(DispatcherBase.prototype);',
    'Client.prototype.constructor = Client;',
    'Client.prototype.request = function request(options) {',
    '  const self = this;',
    '  return new Promise(function (resolve, reject) {',
    '    self.dispatch(options, {',
    '      onConnect: function () {},',
    '      onHeaders: function (statusCode) {',
    '        resolve({ statusCode: statusCode, body: { text: function () { return Promise.resolve("ok"); } } });',
    '      },',
    '      onData: function () {},',
    '      onComplete: function () {},',
    '      onError: reject',
    '    });',
    '  });',
    '};',
    'function Pool() {}',
    'Pool.prototype = Object.create(DispatcherBase.prototype);',
    'Pool.prototype.constructor = Pool;',
    'function BalancedPool() {}',
    'BalancedPool.prototype = Object.create(DispatcherBase.prototype);',
    'BalancedPool.prototype.constructor = BalancedPool;',
    'function Agent() {}',
    'Agent.prototype = Object.create(DispatcherBase.prototype);',
    'Agent.prototype.constructor = Agent;',
    'let globalDispatcher = new Agent();',
    'globalDispatcher.dispatch = function dispatch(options, handler) {',
    '  calls.push({ target: "globalDispatcher", options: options });',
    '  finish(handler);',
    '  return true;',
    '};',
    'exports.Dispatcher = Dispatcher;',
    'exports.Client = Client;',
    'exports.Pool = Pool;',
    'exports.BalancedPool = BalancedPool;',
    'exports.Agent = Agent;',
    'exports.getGlobalDispatcher = function getGlobalDispatcher() { return globalDispatcher; };',
    'exports.setGlobalDispatcher = function setGlobalDispatcher(dispatcher) { globalDispatcher = dispatcher; };',
    'exports._calls = calls;'
  ].join('\n');
}

function runFakeUndici(source, env) {
  const cwd = tempDir();

  try {
    writeFakeProject(cwd);

    return child.runNode(source, {
      cwd: cwd,
      env: Object.assign({
        SERVICE_NAME: 'undici-suite'
      }, env || {})
    });
  } finally {
    removeDir(cwd);
  }
}

test('undici getGlobalDispatcher().dispatch injects X-Source-Service', function () {
  const result = runFakeUndici([
    "'use strict';",
    "const assert = require('assert');",
    "const undici = require('undici');",
    "require('source-tag');",
    'undici.getGlobalDispatcher().dispatch({',
    "  origin: 'http://example.test',",
    "  path: '/',",
    "  method: 'GET'",
    '}, {',
    '  onConnect: function () {},',
    '  onHeaders: function () {},',
    '  onData: function () {},',
    '  onComplete: function () {},',
    '  onError: function (err) { throw err; }',
    '});',
    "assert.strictEqual(undici._calls[0].options.headers['X-Source-Service'], 'undici-suite');"
  ].join('\n'));

  child.assertCleanExit(assert, result);
});

test('undici Client.request injects X-Source-Service', function () {
  const result = runFakeUndici([
    "'use strict';",
    "const assert = require('assert');",
    "const undici = require('undici');",
    "require('source-tag');",
    "const client = new undici.Client('http://example.test');",
    "client.request({ path: '/client', method: 'GET' }).then(function () {",
    "  assert.strictEqual(undici._calls[0].options.headers['X-Source-Service'], 'undici-suite');",
    '}, function (err) {',
    '  throw err;',
    '});'
  ].join('\n'));

  child.assertCleanExit(assert, result);
});

test('SOURCE_TAG_DISABLE_UNDICI=1 prevents requiring or patching undici', function () {
  const result = runFakeUndici([
    "'use strict';",
    "const assert = require('assert');",
    "require('source-tag');",
    "const undiciPath = require.resolve('undici');",
    'assert.strictEqual(require.cache[undiciPath], undefined);',
    "const undici = require('undici');",
    "assert.strictEqual(undici.Dispatcher.prototype.dispatch.name, 'dispatch');",
    'assert.strictEqual(',
    '  Object.getOwnPropertySymbols(undici.Dispatcher.prototype.dispatch)',
    '    .some(function (symbol) { return String(symbol) === "Symbol(source-tag.undici.dispatch.patched)"; }),',
    '  false',
    ');'
  ].join('\n'), {
    SOURCE_TAG_DISABLE_UNDICI: '1'
  });

  child.assertCleanExit(assert, result);
  assert.match(result.stdout, /"skipped":\[[^\]]*"undici"/);
});

test('undici dispatch replacements are non-enumerable writable and configurable', function () {
  const result = runFakeUndici([
    "'use strict';",
    "const assert = require('assert');",
    "const undici = require('undici');",
    "require('source-tag');",
    "['Dispatcher', 'Client', 'Pool', 'BalancedPool', 'Agent'].forEach(function (name) {",
    '  const descriptor = Object.getOwnPropertyDescriptor(undici[name].prototype, "dispatch");',
    '  assert.ok(descriptor, name + " dispatch descriptor should exist");',
    '  assert.strictEqual(descriptor.enumerable, false, name);',
    '  assert.strictEqual(descriptor.writable, true, name);',
    '  assert.strictEqual(descriptor.configurable, true, name);',
    '  assert.strictEqual(Object.keys(undici[name].prototype).indexOf("dispatch"), -1, name);',
    '});',
    'const globalDescriptor = Object.getOwnPropertyDescriptor(undici.getGlobalDispatcher(), "dispatch");',
    'assert.ok(globalDescriptor, "global dispatcher dispatch descriptor should exist");',
    'assert.strictEqual(globalDescriptor.enumerable, false);',
    'assert.strictEqual(globalDescriptor.writable, true);',
    'assert.strictEqual(globalDescriptor.configurable, true);',
    'assert.strictEqual(Object.keys(undici.getGlobalDispatcher()).indexOf("dispatch"), -1);'
  ].join('\n'));

  child.assertCleanExit(assert, result);
});
