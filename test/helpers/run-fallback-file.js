'use strict';

const path = require('path');
const fallback = require('./fallback-test');

const file = process.argv[2];

if (!file) {
  process.stderr.write('missing test file\n');
  process.exit(1);
}

require(path.resolve(file));

fallback.runRegisteredTests().then(function (failed) {
  process.exitCode = failed > 0 ? 1 : 0;
}, function (err) {
  process.stderr.write((err && err.stack ? err.stack : String(err)) + '\n');
  process.exitCode = 1;
});
