'use strict';

const childProcess = require('child_process');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..', '..');
const sourceTagPath = path.join(repoRoot, 'index.js');

function cleanEnv(overrides) {
  const env = Object.assign({}, process.env);

  [
    'DISABLE_SOURCE_TAG',
    'SERVICE_NAME',
    'SOURCE_HEADER',
    'SOURCE_SERVICE',
    'SOURCE_TAG_ALLOW_HOSTS',
    'SOURCE_TAG_STRICT',
    'SOURCE_TAG_DISABLE_HTTP',
    'SOURCE_TAG_DISABLE_FETCH',
    'SOURCE_TAG_DISABLE_HTTP2',
    'SOURCE_TAG_DISABLE_UNDICI',
    'NODE_OPTIONS',
    'npm_package_name'
  ].forEach(function (name) {
    delete env[name];
  });

  Object.keys(overrides || {}).forEach(function (name) {
    if (overrides[name] === undefined || overrides[name] === null) {
      delete env[name];
    } else {
      env[name] = String(overrides[name]);
    }
  });

  return env;
}

function runNode(source, options) {
  const result = childProcess.spawnSync(process.execPath, ['-e', source], {
    cwd: options && options.cwd ? options.cwd : repoRoot,
    env: cleanEnv(options && options.env),
    encoding: 'utf8',
    maxBuffer: 1024 * 1024
  });

  return result;
}

function assertCleanExit(assert, result) {
  assert.strictEqual(
    result.status,
    0,
    [
      'expected child process to exit cleanly',
      'stdout:',
      result.stdout,
      'stderr:',
      result.stderr
    ].join('\n')
  );
}

module.exports = {
  assertCleanExit: assertCleanExit,
  repoRoot: repoRoot,
  runNode: runNode,
  sourceTagPath: sourceTagPath
};
