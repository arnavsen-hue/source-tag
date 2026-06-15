'use strict';

const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');

const root = path.resolve(__dirname, '..');
const testDir = path.join(root, 'test');
const testFiles = fs.readdirSync(testDir)
  .filter(function (file) {
    return /\.test\.js$/.test(file);
  })
  .sort()
  .map(function (file) {
    return path.join(testDir, file);
  });

function hasBuiltInTestRunner() {
  try {
    require('node:test');
    return true;
  } catch (err) {
    return false;
  }
}

function run(command, args) {
  const result = childProcess.spawnSync(command, args, {
    cwd: root,
    env: process.env,
    stdio: 'inherit'
  });

  if (result.error) {
    throw result.error;
  }

  return result.status === null ? 1 : result.status;
}

if (hasBuiltInTestRunner()) {
  process.exitCode = run(process.execPath, ['--test'].concat(testFiles));
} else {
  const runner = path.join(testDir, 'helpers', 'run-fallback-file.js');
  let status = 0;

  process.stdout.write('node:test is unavailable on this Node.js version; using isolated fallback runner\n');

  for (const file of testFiles) {
    const nextStatus = run(process.execPath, [runner, file]);

    if (nextStatus !== 0) {
      status = nextStatus;
    }
  }

  process.exitCode = status;
}
