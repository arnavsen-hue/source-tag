'use strict';

const tests = [];

function test(name, options, fn) {
  if (typeof options === 'function') {
    fn = options;
    options = {};
  }

  if (!fn) {
    throw new TypeError('test requires a callback');
  }

  tests.push({
    name: name,
    options: options || {},
    fn: fn
  });
}

test.skip = function skip(name, fn) {
  test(name, { skip: true }, fn || function noop() {});
};

async function runRegisteredTests() {
  let failed = 0;

  for (const entry of tests) {
    if (entry.options && entry.options.skip) {
      const reason = typeof entry.options.skip === 'string' ? ' - ' + entry.options.skip : '';
      process.stdout.write('ok - ' + entry.name + ' # SKIP' + reason + '\n');
      continue;
    }

    try {
      await entry.fn({
        skip: function skip(reason) {
          const err = new Error(reason || 'skipped');
          err.code = 'SOURCE_TAG_TEST_SKIP';
          throw err;
        }
      });

      process.stdout.write('ok - ' + entry.name + '\n');
    } catch (err) {
      if (err && err.code === 'SOURCE_TAG_TEST_SKIP') {
        process.stdout.write('ok - ' + entry.name + ' # SKIP - ' + err.message + '\n');
        continue;
      }

      failed += 1;
      process.stderr.write('not ok - ' + entry.name + '\n');
      process.stderr.write((err && err.stack ? err.stack : String(err)) + '\n');
    }
  }

  return failed;
}

module.exports = {
  test: test,
  runRegisteredTests: runRegisteredTests
};
