'use strict';

/**
 * source-tag
 *
 * Zero-touch outbound service-identity headers for Node HTTP clients.
 *
 * This module is designed to be preloaded with:
 *
 *   node -r source-tag app.js
 *
 * or locally:
 *
 *   node -r ./source-tag app.js
 *
 * It patches supported outbound HTTP transports and injects:
 *
 *   X-Source-Service: <service-name>
 *
 * unless the caller already supplied that header.
 */

/* ────────────────────────────────────────────────────────────────────────── */
/* Structured logger                                                          */
/* ────────────────────────────────────────────────────────────────────────── */

function log(level, message, extra) {
  const line = {
    level: level,
    time: new Date().toISOString(),
    module: 'source-tag',
    msg: message
  };

  if (extra && typeof extra === 'object') {
    Object.keys(extra).forEach(function (key) {
      line[key] = extra[key];
    });
  }

  const output = JSON.stringify(line);

  if (level === 'error' || level === 'warn') {
    process.stderr.write(output + '\n');
  } else {
    process.stdout.write(output + '\n');
  }
}

/* ────────────────────────────────────────────────────────────────────────── */
/* Escape hatch                                                               */
/* ────────────────────────────────────────────────────────────────────────── */

function isEnvFlagEnabled(name) {
  return process.env[name] === '1';
}

if (isEnvFlagEnabled('DISABLE_SOURCE_TAG')) {
  log('info', 'disabled via DISABLE_SOURCE_TAG env var; no headers will be added');
} else {
  const fs = require('fs');
  const path = require('path');
  const http = require('http');
  const https = require('https');
  const http2 = require('http2');

  const DEFAULT_HEADER = 'X-Source-Service';
  const RESERVED_SOURCE_HEADERS = {
    authorization: true,
    cookie: true,
    'set-cookie': true,
    'proxy-authorization': true,
    'www-authenticate': true,
    'proxy-authenticate': true,
    host: true,
    'content-length': true,
    'transfer-encoding': true,
    te: true,
    trailer: true,
    upgrade: true,
    connection: true
  };

  const STRICT_MODE =
    process.env.SOURCE_TAG_STRICT === '1' ||
    process.env.SOURCE_TAG_STRICT === 'true';

  /*
   * Global process-level state.
   *
   * This prevents confusing behavior if source-tag is required more than once
   * through different dependency paths. The first active configuration wins.
   */
  const STATE_SYMBOL = Symbol.for('source-tag.state');

  /*
   * Patch symbols.
   *
   * Symbol.for() keeps idempotency stable even if multiple physical copies of
   * this package are loaded into the same process.
   */
  const HTTP_PATCHED = Symbol.for('source-tag.http.patched');
  const FETCH_PATCHED = Symbol.for('source-tag.fetch.patched');
  const HTTP2_PATCHED = Symbol.for('source-tag.http2.patched');
  const HTTP2_SESSION_PATCHED = Symbol.for('source-tag.http2.session.patched');
  const UNDICI_DISPATCH_PATCHED = Symbol.for('source-tag.undici.dispatch.patched');
  const UNDICI_FUNCTION_PATCHED = Symbol.for('source-tag.undici.function.patched');

  boot();

  /* ──────────────────────────────────────────────────────────────────────── */
  /* Boot                                                                     */
  /* ──────────────────────────────────────────────────────────────────────── */

  function boot() {
    try {
      const sourceHeader = resolveSourceHeader();
      const sourceHeaderLower = sourceHeader.toLowerCase();
      const serviceName = resolveServiceName();
      const allowHosts = resolveAllowHosts();
      const transportOptOuts = resolveTransportOptOuts();

      if (!serviceName) {
        failOrWarn(
          'SERVICE_NAME is missing and package name could not be read; no source header will be added'
        );
        return;
      }

      if (!isValidHeaderValue(sourceHeader, serviceName)) {
        failOrWarn(
          'resolved service name is not a valid HTTP header value; no source header will be added',
          {
            header: sourceHeader
          }
        );
        return;
      }

      const existingState = process[STATE_SYMBOL];

      if (existingState && existingState.active) {
        const sameConfig =
          existingState.serviceName === serviceName &&
          existingState.sourceHeader === sourceHeader &&
          sameTransportOptOuts(existingState.transportOptOuts, transportOptOuts);

        if (!sameConfig) {
          failOrWarn(
            'source-tag is already active with a different configuration; keeping the first configuration',
            {
              activeService: existingState.serviceName,
              activeHeader: existingState.sourceHeader,
              activeTransportOptOuts: existingState.transportOptOuts,
              ignoredService: serviceName,
              ignoredHeader: sourceHeader,
              ignoredTransportOptOuts: transportOptOuts
            }
          );
          return;
        }

        log('info', 'already active with same configuration; no new patches required', {
          service: serviceName,
          header: sourceHeader,
          transportOptOuts: transportOptOuts
        });
        return;
      }

      const context = {
        serviceName: serviceName,
        sourceHeader: sourceHeader,
        sourceHeaderLower: sourceHeaderLower,
        allowHosts: allowHosts
      };

      const results = [];

      if (transportOptOuts.SOURCE_TAG_DISABLE_HTTP) {
        results.push(result('http', 'skipped', true, 'disabled via SOURCE_TAG_DISABLE_HTTP'));
        results.push(result('https', 'skipped', true, 'disabled via SOURCE_TAG_DISABLE_HTTP'));
      } else {
        results.push(patchHttpModule(http, 'http', context));
        results.push(patchHttpModule(https, 'https', context));
      }

      if (transportOptOuts.SOURCE_TAG_DISABLE_FETCH) {
        results.push(result('fetch', 'skipped', false, 'disabled via SOURCE_TAG_DISABLE_FETCH'));
      } else {
        results.push(patchFetch(context));
      }

      if (transportOptOuts.SOURCE_TAG_DISABLE_HTTP2) {
        results.push(result('http2', 'skipped', false, 'disabled via SOURCE_TAG_DISABLE_HTTP2'));
      } else {
        results.push(patchHttp2(context));
      }

      if (transportOptOuts.SOURCE_TAG_DISABLE_UNDICI) {
        results.push(result('undici', 'skipped', false, 'disabled via SOURCE_TAG_DISABLE_UNDICI'));
      } else {
        results.push(patchUndici(context));
      }

      const failedCritical = results.filter(function (result) {
        return result.critical && result.status === 'failed';
      });

      if (failedCritical.length > 0) {
        const failedNames = failedCritical.map(function (result) {
          return result.name;
        });

        failOrWarn('failed to patch critical transport(s); source-tag may be incomplete', {
          failed: failedNames
        });

        if (STRICT_MODE) {
          return;
        }
      }

      process[STATE_SYMBOL] = {
        active: true,
        serviceName: serviceName,
        sourceHeader: sourceHeader,
        sourceHeaderLower: sourceHeaderLower,
        transportOptOuts: transportOptOuts,
        startedAt: new Date().toISOString(),
        results: results
      };

      const activeLog = {
        service: serviceName,
        header: sourceHeader,
        strict: STRICT_MODE,
        transportOptOuts: transportOptOuts,
        patched: namesWithStatus(results, 'patched'),
        alreadyPatched: namesWithStatus(results, 'already_patched'),
        skipped: namesWithStatus(results, 'skipped'),
        failed: namesWithStatus(results, 'failed')
      };

      if (allowHosts.length > 0) {
        activeLog.allowHosts = allowHosts;
      }

      log('info', 'active', activeLog);
    } catch (err) {
      if (STRICT_MODE) {
        log('error', 'failed to initialise in strict mode; crashing process', {
          error: err && err.message ? err.message : String(err)
        });
        throw err;
      }

      log('error', 'failed to initialise; no headers will be added', {
        error: err && err.message ? err.message : String(err)
      });
    }
  }

  function namesWithStatus(results, status) {
    return results
      .filter(function (result) {
        return result.status === status;
      })
      .map(function (result) {
        return result.name;
      });
  }

  function failOrWarn(message, extra) {
    if (STRICT_MODE) {
      log('error', message, extra);
      throw new Error(message);
    }

    log('warn', message, extra);
  }

  /* ──────────────────────────────────────────────────────────────────────── */
  /* Header and service-name resolution                                       */
  /* ──────────────────────────────────────────────────────────────────────── */

  function resolveSourceHeader() {
    const hasConfiguredHeader = Object.prototype.hasOwnProperty.call(
      process.env,
      'SOURCE_HEADER'
    );
    const raw = hasConfiguredHeader
      ? String(process.env.SOURCE_HEADER).trim()
      : DEFAULT_HEADER;

    if (hasConfiguredHeader && raw.length === 0) {
      log('warn', 'SOURCE_HEADER is empty; falling back to default', {
        fallbackHeader: DEFAULT_HEADER
      });

      return DEFAULT_HEADER;
    }

    if (isValidHeaderName(raw)) {
      if (isReservedSourceHeader(raw)) {
        if (STRICT_MODE) {
          failOrWarn('SOURCE_HEADER is reserved and cannot be used', {
            configuredHeader: raw
          });
        }

        log('warn', 'SOURCE_HEADER is reserved and cannot be used; falling back to default', {
          configuredHeader: raw,
          fallbackHeader: DEFAULT_HEADER
        });

        return DEFAULT_HEADER;
      }

      return raw;
    }

    if (STRICT_MODE) {
      failOrWarn('SOURCE_HEADER is not a valid HTTP header name', {
        configuredHeader: raw
      });
    }

    log('warn', 'SOURCE_HEADER is not a valid HTTP header name; falling back to default', {
      configuredHeader: raw,
      fallbackHeader: DEFAULT_HEADER
    });

    return DEFAULT_HEADER;
  }

  function isReservedSourceHeader(name) {
    return Boolean(RESERVED_SOURCE_HEADERS[String(name).toLowerCase()]);
  }

  function resolveServiceName() {
    return normalizeServiceName(process.env.SERVICE_NAME, 'SERVICE_NAME') ||
      normalizeServiceName(process.env.SOURCE_SERVICE, 'SOURCE_SERVICE') ||
      normalizeServiceName(process.env.npm_package_name, 'npm_package_name') ||
      readPackageName();
  }

  function resolveAllowHosts() {
    if (typeof process.env.SOURCE_TAG_ALLOW_HOSTS !== 'string') {
      return [];
    }

    return process.env.SOURCE_TAG_ALLOW_HOSTS
      .split(',')
      .map(function (entry) {
        return entry.trim();
      })
      .filter(function (entry) {
        return entry.length > 0;
      });
  }

  function resolveTransportOptOuts() {
    return {
      SOURCE_TAG_DISABLE_HTTP: isEnvFlagEnabled('SOURCE_TAG_DISABLE_HTTP'),
      SOURCE_TAG_DISABLE_FETCH: isEnvFlagEnabled('SOURCE_TAG_DISABLE_FETCH'),
      SOURCE_TAG_DISABLE_HTTP2: isEnvFlagEnabled('SOURCE_TAG_DISABLE_HTTP2'),
      SOURCE_TAG_DISABLE_UNDICI: isEnvFlagEnabled('SOURCE_TAG_DISABLE_UNDICI')
    };
  }

  function sameTransportOptOuts(left, right) {
    return Boolean(
      left &&
      right &&
      left.SOURCE_TAG_DISABLE_HTTP === right.SOURCE_TAG_DISABLE_HTTP &&
      left.SOURCE_TAG_DISABLE_FETCH === right.SOURCE_TAG_DISABLE_FETCH &&
      left.SOURCE_TAG_DISABLE_HTTP2 === right.SOURCE_TAG_DISABLE_HTTP2 &&
      left.SOURCE_TAG_DISABLE_UNDICI === right.SOURCE_TAG_DISABLE_UNDICI
    );
  }

  function normalizeServiceName(value, source) {
    if (typeof value !== 'string') return '';

    const trimmed = value.trim();

    /*
     * CR, LF and NUL are never allowed in header values. Remove them before
     * validation to prevent header injection.
     */
    const sanitised = trimmed.replace(/[\r\n\x00]/g, '');

    if (sanitised !== trimmed) {
      log('warn', source + ' contained CR/LF/NUL characters and was sanitised');
    }

    return sanitised;
  }

  function readPackageName() {
    try {
      const pkgPath = path.join(process.cwd(), 'package.json');
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      return normalizeServiceName(pkg.name, 'package.json:name');
    } catch (err) {
      if (err instanceof SyntaxError) {
        log('warn', 'could not parse package.json to read service name', {
          error: err.message
        });
      }

      return '';
    }
  }

  function isValidHeaderName(name) {
    if (typeof name !== 'string' || name.length === 0) return false;

    if (typeof http.validateHeaderName === 'function') {
      try {
        http.validateHeaderName(name);
        return true;
      } catch (err) {
        return false;
      }
    }

    /*
     * Conservative fallback for older runtimes.
     * HTTP token = one or more visible token chars.
     */
    return /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name);
  }

  function isValidHeaderValue(name, value) {
    if (typeof value !== 'string' || value.length === 0) return false;

    if (typeof http.validateHeaderValue === 'function') {
      try {
        http.validateHeaderValue(name, value);
        return true;
      } catch (err) {
        return false;
      }
    }

    /*
     * Conservative fallback: reject control chars except horizontal tab.
     */
    return !/[\x00-\x08\x0A-\x1F\x7F]/.test(value);
  }

  /* ──────────────────────────────────────────────────────────────────────── */
  /* HTTP / HTTPS patch                                                       */
  /* ──────────────────────────────────────────────────────────────────────── */

  function patchHttpModule(mod, name, context) {
    if (!mod || typeof mod.request !== 'function' || typeof mod.get !== 'function') {
      return result(name, 'skipped', false, 'module does not expose request/get');
    }

    if (mod.request[HTTP_PATCHED] && mod.get[HTTP_PATCHED]) {
      return result(name, 'already_patched', true);
    }

    const originalRequest = mod.request;
    const originalGet = mod.get;

    try {
      const wrappedRequest = wrapHttpFunction(originalRequest, context);
      const wrappedGet = wrapHttpFunction(originalGet, context);

      mod.request = wrappedRequest.fn;
      mod.get = wrappedGet.fn;

      if (wrappedRequest.status === 'already_patched' && wrappedGet.status === 'already_patched') {
        return result(name, 'already_patched', true);
      }

      return result(name, 'patched', true);
    } catch (err) {
      mod.request = originalRequest;
      mod.get = originalGet;

      log('warn', name + ' patch failed and was rolled back', {
        error: err && err.message ? err.message : String(err)
      });

      return result(name, 'failed', true, err && err.message ? err.message : String(err));
    }
  }

  function wrapHttpFunction(original, context) {
    if (typeof original !== 'function') {
      return {
        fn: original,
        status: 'skipped'
      };
    }

    if (original[HTTP_PATCHED]) {
      return {
        fn: original,
        status: 'already_patched'
      };
    }

    function sourceTaggedHttpRequest() {
      const args = Array.prototype.slice.call(arguments);
      addHeaderToHttpArgs(args, context);
      return original.apply(this, args);
    }

    Object.defineProperty(sourceTaggedHttpRequest, HTTP_PATCHED, {
      value: true,
      enumerable: false
    });

    return {
      fn: sourceTaggedHttpRequest,
      status: 'patched'
    };
  }

  function addHeaderToHttpArgs(args, context) {
    if (!shouldInjectForHostname(resolveHttpArgsHostname(args), context)) {
      return;
    }

    const first = args[0];
    const second = args[1];

    /*
     * http.request(options[, callback])
     */
    if (isRequestOptions(first)) {
      args[0] = addSourceHeaderToOptionsClone(first, context.sourceHeader, context.serviceName);
      return;
    }

    /*
     * http.request(url, options[, callback])
     */
    if (isOptionsObject(second)) {
      args[1] = addSourceHeaderToOptionsClone(second, context.sourceHeader, context.serviceName);
      return;
    }

    /*
     * http.request(url, null[, callback])
     */
    if (second === null) {
      args[1] = addSourceHeaderToOptionsClone({}, context.sourceHeader, context.serviceName);
      return;
    }

    /*
     * http.request(url, callback)
     */
    if (typeof second === 'function') {
      args[2] = second;
      args[1] = addSourceHeaderToOptionsClone({}, context.sourceHeader, context.serviceName);
      return;
    }

    /*
     * http.request(url)
     * http.request(url, undefined, callback)
     */
    if (second === undefined) {
      args[1] = addSourceHeaderToOptionsClone({}, context.sourceHeader, context.serviceName);
    }
  }

  /* ──────────────────────────────────────────────────────────────────────── */
  /* Fetch patch                                                              */
  /* ──────────────────────────────────────────────────────────────────────── */

  function patchFetch(context) {
    if (typeof globalThis.fetch !== 'function') {
      return result('fetch', 'skipped', false, 'global fetch unavailable');
    }

    if (typeof globalThis.Headers !== 'function') {
      return result('fetch', 'skipped', false, 'global Headers unavailable');
    }

    if (globalThis.fetch[FETCH_PATCHED]) {
      return result('fetch', 'already_patched', false);
    }

    const originalFetch = globalThis.fetch;

    try {
      globalThis.fetch = wrapFetch(
        originalFetch,
        FETCH_PATCHED,
        globalThis.Headers,
        globalThis.Request,
        context
      );

      return result('fetch', 'patched', false);
    } catch (err) {
      globalThis.fetch = originalFetch;

      log('warn', 'fetch patch failed and was rolled back', {
        error: err && err.message ? err.message : String(err)
      });

      return result('fetch', 'failed', false, err && err.message ? err.message : String(err));
    }
  }

  function wrapFetch(original, patchedSymbol, HeadersCtor, RequestCtor, context) {
    if (typeof original !== 'function') return original;

    if (original[patchedSymbol]) return original;

    if (typeof HeadersCtor !== 'function') {
      throw new Error('Headers constructor is unavailable');
    }

    function sourceTaggedFetch(input, init) {
      if (!shouldInjectForHostname(resolveFetchHostname(input, RequestCtor), context)) {
        return original.call(this, input, init);
      }

      if (init !== undefined && init !== null && typeof init !== 'object') {
        return original.call(this, input, init);
      }

      let nextInit;

      try {
        nextInit = init && typeof init === 'object'
          ? Object.assign({}, init)
          : {};

        const requestHeaders =
          typeof RequestCtor === 'function' && input instanceof RequestCtor
            ? input.headers
            : undefined;

        const merged = new HeadersCtor(requestHeaders || undefined);

        if (nextInit.headers) {
          const overrides = new HeadersCtor(nextInit.headers);

          overrides.forEach(function (value, name) {
            merged.set(name, value);
          });
        }

        if (!merged.has(context.sourceHeader)) {
          merged.set(context.sourceHeader, context.serviceName);
        }

        nextInit.headers = merged;
      } catch (err) {
        return Promise.reject(err);
      }

      return original.call(this, input, nextInit);
    }

    Object.defineProperty(sourceTaggedFetch, patchedSymbol, {
      value: true,
      enumerable: false
    });

    return sourceTaggedFetch;
  }

  /* ──────────────────────────────────────────────────────────────────────── */
  /* HTTP/2 patch                                                             */
  /* ──────────────────────────────────────────────────────────────────────── */

  function patchHttp2(context) {
    if (!http2 || typeof http2.connect !== 'function') {
      return result('http2', 'skipped', false, 'http2.connect unavailable');
    }

    if (http2.connect[HTTP2_PATCHED]) {
      return result('http2', 'already_patched', false);
    }

    const originalConnect = http2.connect;

    try {
      function sourceTaggedHttp2Connect() {
        const session = originalConnect.apply(this, arguments);
        const sessionContext = Object.assign({}, context, {
          connectionHostname: resolveUrlHostname(arguments[0])
        });

        patchHttp2Session(session, sessionContext);
        return session;
      }

      Object.defineProperty(sourceTaggedHttp2Connect, HTTP2_PATCHED, {
        value: true,
        enumerable: false
      });

      http2.connect = sourceTaggedHttp2Connect;

      return result('http2', 'patched', false);
    } catch (err) {
      http2.connect = originalConnect;

      log('warn', 'http2 patch failed and was rolled back', {
        error: err && err.message ? err.message : String(err)
      });

      return result('http2', 'failed', false, err && err.message ? err.message : String(err));
    }
  }

  function patchHttp2Session(session, context) {
    if (
      !session ||
      typeof session.request !== 'function' ||
      session.request[HTTP2_SESSION_PATCHED]
    ) {
      return;
    }

    const originalRequest = session.request;

    function sourceTaggedHttp2Request(headers) {
      const args = Array.prototype.slice.call(arguments);

      if (!shouldInjectForHostname(context.connectionHostname, context)) {
        return originalRequest.apply(this, args);
      }

      /*
       * HTTP/2 requires lowercase header names.
       */
      const safeHeaders =
        headers && typeof headers === 'object' && !Array.isArray(headers)
          ? Object.assign({}, headers)
          : {};

      args[0] = cloneHeadersAndAddHeader(
        safeHeaders,
        context.sourceHeaderLower,
        context.serviceName
      );

      return originalRequest.apply(this, args);
    }

    Object.defineProperty(sourceTaggedHttp2Request, HTTP2_SESSION_PATCHED, {
      value: true,
      enumerable: false
    });

    session.request = sourceTaggedHttp2Request;
  }

  /* ──────────────────────────────────────────────────────────────────────── */
  /* Undici patch                                                             */
  /* ──────────────────────────────────────────────────────────────────────── */

  function patchUndici(context) {
    let undici;

    try {
      undici = require('undici');
    } catch (err) {
      return result('undici', 'skipped', false, 'undici not installed');
    }

    const statuses = [];

    statuses.push(patchUndiciDispatcher(undici, context));
    statuses.push(patchUndiciFunction(undici, 'request', 1, context));
    statuses.push(patchUndiciFunction(undici, 'stream', 1, context));
    statuses.push(patchUndiciFunction(undici, 'pipeline', 1, context));
    statuses.push(patchUndiciFunction(undici, 'connect', 1, context));
    statuses.push(patchUndiciFunction(undici, 'upgrade', 1, context));

    if (typeof undici.fetch === 'function') {
      statuses.push(patchUndiciFetch(undici, context));
    }

    if (statuses.some(function (status) { return status === 'patched'; })) {
      return result('undici', 'patched', false);
    }

    if (statuses.some(function (status) { return status === 'already_patched'; })) {
      return result('undici', 'already_patched', false);
    }

    if (statuses.some(function (status) { return status === 'failed'; })) {
      return result('undici', 'failed', false, 'one or more undici patches failed');
    }

    return result('undici', 'skipped', false, 'no supported undici patch points found');
  }

  function patchUndiciDispatcher(undici, context) {
    const statuses = [];
    const dispatcher = undici && undici.Dispatcher;

    statuses.push(patchUndiciDispatchOwner(
      dispatcher && dispatcher.prototype,
      'undici Dispatcher.prototype.dispatch',
      context
    ));

    ['Client', 'Pool', 'BalancedPool', 'Agent'].forEach(function (name) {
      const ctor = undici && undici[name];

      statuses.push(patchUndiciDispatchOwner(
        ctor && ctor.prototype,
        'undici ' + name + '.prototype.dispatch',
        context
      ));
    });

    statuses.push(patchUndiciGlobalDispatcher(undici, context));

    if (statuses.some(function (status) { return status === 'patched'; })) {
      return 'patched';
    }

    if (statuses.some(function (status) { return status === 'already_patched'; })) {
      return 'already_patched';
    }

    if (statuses.some(function (status) { return status === 'failed'; })) {
      return 'failed';
    }

    return 'skipped';
  }

  function patchUndiciGlobalDispatcher(undici, context) {
    if (
      !undici ||
      typeof undici.getGlobalDispatcher !== 'function' ||
      typeof undici.setGlobalDispatcher !== 'function'
    ) {
      return 'skipped';
    }

    let dispatcher;

    try {
      dispatcher = undici.getGlobalDispatcher();
    } catch (err) {
      log('warn', 'could not read undici global dispatcher', {
        error: err && err.message ? err.message : String(err)
      });

      return 'failed';
    }

    const status = patchUndiciDispatchOwner(
      dispatcher,
      'undici global dispatcher.dispatch',
      context
    );

    return status;
  }

  function patchUndiciDispatchOwner(owner, label, context) {
    if (!owner || typeof owner.dispatch !== 'function') {
      return 'skipped';
    }

    if (owner.dispatch[UNDICI_DISPATCH_PATCHED]) {
      return 'already_patched';
    }

    const originalDispatch = owner.dispatch;
    const hadOwnDispatch = Object.prototype.hasOwnProperty.call(owner, 'dispatch');
    const originalDescriptor = hadOwnDispatch
      ? Object.getOwnPropertyDescriptor(owner, 'dispatch')
      : null;

    try {
      Object.defineProperty(owner, 'dispatch', {
        value: createSourceTaggedUndiciDispatch(originalDispatch, context),
        writable: true,
        configurable: true,
        enumerable: false
      });

      return 'patched';
    } catch (err) {
      try {
        if (hadOwnDispatch && originalDescriptor) {
          Object.defineProperty(owner, 'dispatch', originalDescriptor);
        } else {
          delete owner.dispatch;
        }
      } catch (_) {
        /*
         * Ignore rollback failure for read-only dispatch owners.
         */
      }

      log('warn', label + ' patch failed and was rolled back', {
        error: err && err.message ? err.message : String(err)
      });

      return 'failed';
    }
  }

  function createSourceTaggedUndiciDispatch(originalDispatch, context) {
    function sourceTaggedDispatch(options, handler) {
      if (!shouldInjectForHostname(resolveUndiciDispatchHostname(options), context)) {
        return originalDispatch.call(this, options, handler);
      }

      const safeOptions =
        options && typeof options === 'object'
          ? Object.assign({}, options)
          : options;

      if (safeOptions && typeof safeOptions === 'object') {
        safeOptions.headers = cloneHeadersAndAddHeader(
          safeOptions.headers,
          context.sourceHeader,
          context.serviceName
        );
      }

      return originalDispatch.call(this, safeOptions, handler);
    }

    Object.defineProperty(sourceTaggedDispatch, UNDICI_DISPATCH_PATCHED, {
      value: true,
      enumerable: false
    });

    return sourceTaggedDispatch;
  }

  function patchUndiciFunction(undici, name, optionsIndex, context) {
    const original = undici && undici[name];

    if (typeof original !== 'function') {
      return 'skipped';
    }

    if (original[UNDICI_FUNCTION_PATCHED]) {
      return 'already_patched';
    }

    function sourceTaggedUndiciFunction() {
      const args = Array.prototype.slice.call(arguments);
      const options = args[optionsIndex];

      if (!shouldInjectForHostname(
        resolveUndiciFunctionHostname(args[0], options),
        context
      )) {
        return original.apply(this, args);
      }

      if (isOptionsObject(options)) {
        args[optionsIndex] = addSourceHeaderToOptionsClone(
          options,
          context.sourceHeader,
          context.serviceName
        );
      } else {
        args.splice(
          optionsIndex,
          0,
          addSourceHeaderToOptionsClone({}, context.sourceHeader, context.serviceName)
        );
      }

      return original.apply(this, args);
    }

    Object.defineProperty(sourceTaggedUndiciFunction, UNDICI_FUNCTION_PATCHED, {
      value: true,
      enumerable: false
    });

    try {
      undici[name] = sourceTaggedUndiciFunction;
      return 'patched';
    } catch (err) {
      /*
       * Some Undici builds expose read-only exports. That is okay if the
       * Dispatcher patch is active, because most client paths pass through it.
       */
      log('warn', 'could not replace undici.' + name + '; dispatcher patch may still cover it', {
        error: err && err.message ? err.message : String(err)
      });

      return 'failed';
    }
  }

  function patchUndiciFetch(undici, context) {
    if (typeof undici.fetch !== 'function') {
      return 'skipped';
    }

    if (undici.fetch[FETCH_PATCHED]) {
      return 'already_patched';
    }

    const HeadersCtor = globalThis.Headers || undici.Headers;
    const RequestCtor = globalThis.Request || undici.Request;

    if (typeof HeadersCtor !== 'function') {
      return 'skipped';
    }

    const originalFetch = undici.fetch;

    try {
      undici.fetch = wrapFetch(originalFetch, FETCH_PATCHED, HeadersCtor, RequestCtor, context);
      return 'patched';
    } catch (err) {
      try {
        undici.fetch = originalFetch;
      } catch (_) {
        /*
         * Ignore rollback failure for read-only exports.
         */
      }

      log('warn', 'undici.fetch patch failed', {
        error: err && err.message ? err.message : String(err)
      });

      return 'failed';
    }
  }

  /* ──────────────────────────────────────────────────────────────────────── */
  /* Destination allowlisting                                                  */
  /* ──────────────────────────────────────────────────────────────────────── */

  function shouldInjectForHostname(hostname, context) {
    if (!context.allowHosts || context.allowHosts.length === 0) {
      return true;
    }

    return isAllowedHost(hostname, context.allowHosts);
  }

  function isAllowedHost(hostname, patterns) {
    const normalised = normaliseHostname(hostname);

    if (!normalised) {
      return false;
    }

    return patterns.some(function (pattern) {
      return matchHostnamePattern(normalised, pattern);
    });
  }

  function matchHostnamePattern(hostname, pattern) {
    const hostParts = String(hostname).toLowerCase().split('.');
    const patternParts = String(pattern).toLowerCase().split('.');

    if (hostParts.length !== patternParts.length) {
      return false;
    }

    for (let i = 0; i < patternParts.length; i += 1) {
      if (patternParts[i] === '*') {
        if (hostParts[i].length === 0) {
          return false;
        }

        continue;
      }

      if (hostParts[i] !== patternParts[i]) {
        return false;
      }
    }

    return true;
  }

  function resolveHttpArgsHostname(args) {
    const first = args[0];
    const second = args[1];

    if (isRequestOptions(first)) {
      return resolveOptionsHostname(first);
    }

    if (isOptionsObject(second)) {
      return resolveOptionsHostname(second) || resolveUrlHostname(first);
    }

    return resolveUrlHostname(first);
  }

  function resolveFetchHostname(input, RequestCtor) {
    if (typeof RequestCtor === 'function' && input instanceof RequestCtor) {
      return resolveUrlHostname(input.url);
    }

    return resolveUrlHostname(input);
  }

  function resolveUndiciFunctionHostname(input, options) {
    return resolveOptionsHostname(options) ||
      resolveUrlHostname(input) ||
      resolveUndiciDispatchHostname(options);
  }

  function resolveUndiciDispatchHostname(options) {
    if (!options || typeof options !== 'object') {
      return '';
    }

    return resolveUrlHostname(options.origin) ||
      resolveUrlHostname(options.path);
  }

  function resolveOptionsHostname(options) {
    if (!options || typeof options !== 'object') {
      return '';
    }

    if (options.hostname !== undefined && options.hostname !== null) {
      return normaliseHostname(options.hostname);
    }

    if (options.host !== undefined && options.host !== null) {
      return normaliseHostname(options.host);
    }

    return '';
  }

  function resolveUrlHostname(value) {
    if (!value) {
      return '';
    }

    if (value instanceof URL) {
      return normaliseHostname(value.hostname);
    }

    if (typeof value === 'object' && typeof value.href === 'string') {
      return resolveUrlHostname(value.href);
    }

    if (typeof value !== 'string') {
      return '';
    }

    try {
      return normaliseHostname(new URL(value).hostname);
    } catch (err) {
      return '';
    }
  }

  function normaliseHostname(value) {
    if (value === undefined || value === null) {
      return '';
    }

    const trimmed = String(value).trim();

    if (!trimmed) {
      return '';
    }

    if (trimmed[0] === '[') {
      const end = trimmed.indexOf(']');

      if (end !== -1) {
        return trimmed.slice(1, end).toLowerCase();
      }
    }

    const firstColon = trimmed.indexOf(':');
    const lastColon = trimmed.lastIndexOf(':');
    const withoutPort = firstColon === lastColon && lastColon !== -1
      ? trimmed.slice(0, lastColon)
      : trimmed;

    return withoutPort.toLowerCase();
  }

  /* ──────────────────────────────────────────────────────────────────────── */
  /* Header injection helpers                                                 */
  /* ──────────────────────────────────────────────────────────────────────── */

  function addSourceHeaderToOptionsClone(options, headerName, value) {
    if (!options || typeof options !== 'object') return options;

    const cloned = Object.assign({}, options);

    /*
     * Important:
     * Do not mutate options.headers. Callers often reuse request configs for
     * retries, tracing, metrics, tests, or multiple outbound calls.
     */
    cloned.headers = cloneHeadersAndAddHeader(options.headers, headerName, value);

    return cloned;
  }

  function cloneHeadersAndAddHeader(headers, headerName, value) {
    const headerNameLower = String(headerName).toLowerCase();

    if (!headers) {
      const next = {};
      next[headerName] = value;
      return next;
    }

    if (headers instanceof Map) {
      const nextMap = new Map(headers);

      if (!hasHeaderName(Array.from(nextMap.keys()), headerNameLower)) {
        nextMap.set(headerName, value);
      }

      return nextMap;
    }

    if (isHeadersLike(headers)) {
      return cloneHeadersLikeAndAddHeader(headers, headerName, value);
    }

    if (Array.isArray(headers)) {
      const nextArray = cloneHeaderArray(headers);
      addHeaderToArrayInPlace(nextArray, headerName, headerNameLower, value);
      return nextArray;
    }

    if (typeof headers === 'object') {
      const nextObject = Object.assign({}, headers);

      if (!hasHeaderName(Object.keys(nextObject), headerNameLower)) {
        nextObject[headerName] = value;
      }

      return nextObject;
    }

    return headers;
  }

  function cloneHeadersLikeAndAddHeader(headers, headerName, value) {
    /*
     * Prefer the concrete constructor when possible. This preserves Fetch
     * Headers semantics for fetch/undici callers.
     */
    const Ctor =
      typeof headers.constructor === 'function'
        ? headers.constructor
        : typeof globalThis.Headers === 'function'
          ? globalThis.Headers
          : null;

    if (Ctor) {
      try {
        const next = new Ctor(headers);

        if (!next.has(headerName)) {
          next.set(headerName, value);
        }

        return next;
      } catch (err) {
        /*
         * Fall through to plain object conversion below.
         */
      }
    }

    /*
     * Fallback for Headers-like objects with no usable constructor.
     */
    const nextObject = {};

    try {
      headers.forEach(function (headerValue, headerKey) {
        nextObject[headerKey] = headerValue;
      });
    } catch (err) {
      return headers;
    }

    if (!hasHeaderName(Object.keys(nextObject), String(headerName).toLowerCase())) {
      nextObject[headerName] = value;
    }

    return nextObject;
  }

  function cloneHeaderArray(headers) {
    /*
     * Array-of-tuples:
     *   [['x-foo', 'bar']]
     *
     * Flat array:
     *   ['x-foo', 'bar']
     */
    return headers.map(function (entry) {
      return Array.isArray(entry) ? entry.slice() : entry;
    });
  }

  function addHeaderToArrayInPlace(headers, headerName, headerNameLower, value) {
    if (headers.length === 0 || Array.isArray(headers[0])) {
      const exists = headers.some(function (entry) {
        return Array.isArray(entry) && String(entry[0]).toLowerCase() === headerNameLower;
      });

      if (!exists) {
        headers.push([headerName, value]);
      }

      return;
    }

    for (let i = 0; i < headers.length; i += 2) {
      if (String(headers[i]).toLowerCase() === headerNameLower) {
        return;
      }
    }

    headers.push(headerName, value);
  }

  function hasHeaderName(headerNames, headerNameLower) {
    return headerNames.some(function (name) {
      return String(name).toLowerCase() === headerNameLower;
    });
  }

  function isHeadersLike(value) {
    return Boolean(
      value &&
      typeof value.has === 'function' &&
      typeof value.set === 'function' &&
      typeof value.forEach === 'function'
    );
  }

  function isOptionsObject(value) {
    return Boolean(
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value)
    );
  }

  function isRequestOptions(value) {
    return isOptionsObject(value) && !(value instanceof URL);
  }

  function result(name, status, critical, reason) {
    const out = {
      name: name,
      status: status,
      critical: Boolean(critical)
    };

    if (reason) {
      out.reason = reason;
    }

    return out;
  }
}
