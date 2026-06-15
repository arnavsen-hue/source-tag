'use strict';

const http = require('http');
const https = require('https');
const http2 = require('http2');

function listen(server) {
  return new Promise(function (resolve, reject) {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', function () {
      server.removeListener('error', reject);
      resolve(server);
    });
  });
}

function close(server) {
  return new Promise(function (resolve, reject) {
    server.close(function (err) {
      if (err) reject(err);
      else resolve();
    });
  });
}

function collectRequestBody(req) {
  return new Promise(function (resolve, reject) {
    let body = '';

    req.setEncoding('utf8');
    req.on('data', function (chunk) {
      body += chunk;
    });
    req.on('error', reject);
    req.on('end', function () {
      resolve(body);
    });
  });
}

async function startHttpServer(handler) {
  const server = http.createServer(function (req, res) {
    Promise.resolve(handler(req, res)).catch(function (err) {
      res.statusCode = 500;
      res.end(err && err.stack ? err.stack : String(err));
    });
  });

  await listen(server);
  return server;
}

async function startHttpsServer(tlsOptions, handler) {
  const server = https.createServer(tlsOptions, function (req, res) {
    Promise.resolve(handler(req, res)).catch(function (err) {
      res.statusCode = 500;
      res.end(err && err.stack ? err.stack : String(err));
    });
  });

  await listen(server);
  return server;
}

async function startHttp2Server(handler) {
  const server = http2.createServer();

  server.on('stream', function (stream, headers) {
    Promise.resolve(handler(stream, headers)).catch(function (err) {
      stream.respond({ ':status': 500 });
      stream.end(err && err.stack ? err.stack : String(err));
    });
  });

  await listen(server);
  return server;
}

function requestWith(mod, options, body) {
  return new Promise(function (resolve, reject) {
    const req = mod.request(options, function (res) {
      let responseBody = '';

      res.setEncoding('utf8');
      res.on('data', function (chunk) {
        responseBody += chunk;
      });
      res.on('error', reject);
      res.on('end', function () {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: responseBody
        });
      });
    });

    req.on('error', reject);
    req.end(body);
  });
}

function getWith(mod, url, options) {
  return new Promise(function (resolve, reject) {
    const req = options
      ? mod.get(url, options, onResponse)
      : mod.get(url, onResponse);

    function onResponse(res) {
      let responseBody = '';

      res.setEncoding('utf8');
      res.on('data', function (chunk) {
        responseBody += chunk;
      });
      res.on('error', reject);
      res.on('end', function () {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: responseBody
        });
      });
    }

    req.on('error', reject);
  });
}

module.exports = {
  close: close,
  collectRequestBody: collectRequestBody,
  getWith: getWith,
  requestWith: requestWith,
  startHttp2Server: startHttp2Server,
  startHttpServer: startHttpServer,
  startHttpsServer: startHttpsServer
};
