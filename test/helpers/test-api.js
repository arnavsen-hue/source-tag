'use strict';

if (process.env.SOURCE_TAG_FORCE_FALLBACK_TEST_RUNNER === '1') {
  module.exports = require('./fallback-test').test;
} else {
  try {
    module.exports = require('node:test');
  } catch (err) {
    module.exports = require('./fallback-test').test;
  }
}
