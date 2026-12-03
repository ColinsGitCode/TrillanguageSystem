'use strict';

const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

async function waitFor(url, child) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode !== null) throw new Error('React server exited with ' + child.exitCode);
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch (_err) {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('React server did not become ready: ' + url);
}

async function assertResponse(baseUrl, route, status, expectedText) {
  const response = await fetch(baseUrl + route);
  if (response.status !== status) {
    throw new Error(route + ': expected ' + status + ', received ' + response.status);
  }
  const body = await response.text();
  if (expectedText && !body.includes(expectedText)) {
    throw new Error(route + ': missing expected text ' + expectedText);
  }
}

// Every React Router page carries a per-response nonce in its policy, and every
// inline script in the page carries that same nonce.
async function assertDocumentPolicy(baseUrl, route) {
  const response = await fetch(baseUrl + route);
  const policy = response.headers.get('content-security-policy') || '';
  const nonce = /script-src 'self' 'nonce-([A-Za-z0-9+/=]+)'/u.exec(policy)?.[1];
  if (!nonce) throw new Error(route + ': missing nonce script-src policy: ' + policy);
  for (const directive of ["frame-ancestors 'self'", "object-src 'none'", "base-uri 'self'"]) {
    if (!policy.includes(directive)) throw new Error(route + ': policy lacks ' + directive);
  }
  if (/'unsafe-inline'|'unsafe-eval'/u.test(policy.split('; ').find(d => d.startsWith('script-src')))) {
    throw new Error(route + ': script-src must not allow unsafe inline or eval');
  }
  const html = await response.text();
  const scripts = [...html.matchAll(/<script\b([^>]*)>/gu)].map(match => match[1]);
  if (!scripts.length) throw new Error(route + ': page has no scripts to check');
  for (const attributes of scripts) {
    if (/\bsrc=/u.test(attributes)) continue;
    if (!attributes.includes('nonce="' + nonce + '"')) {
      throw new Error(route + ': inline script without the response nonce: <script' + attributes + '>');
    }
  }
  return nonce;
}

async function main() {
  const port = await getFreePort();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'three-lans-react-root-'));
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: path.resolve(__dirname, '../..'),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      DB_PATH: path.join(tempDir, 'root.sqlite'),
      RECORDS_PATH: path.join(tempDir, 'records'),
      E2E_TEST_MODE: '1',
      TTS_EN_ENDPOINT: '',
      TTS_JA_ENDPOINT: '',
      LOG_SILENT: '1'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let childOutput = '';
  let shutdownError = null;
  child.stdout.on('data', (chunk) => { childOutput += chunk.toString(); });
  child.stderr.on('data', (chunk) => { childOutput += chunk.toString(); });

  try {
    const baseUrl = 'http://127.0.0.1:' + port;
    await waitFor(baseUrl + '/api/health', child);
    // 创建学习卡 now lives inside the on-demand composer drawer, so the marker
    // is the trigger that server-rendered HTML must still carry.
    await assertResponse(baseUrl, '/', 200, '新建学习卡');
    const firstNonce = await assertDocumentPolicy(baseUrl, '/');
    await assertDocumentPolicy(baseUrl, '/learn');
    await assertDocumentPolicy(baseUrl, '/no-such-page');
    if (firstNonce === await assertDocumentPolicy(baseUrl, '/')) throw new Error('page nonce must change per response');
    await assertResponse(baseUrl, '/__rr-poc', 404);
    await assertResponse(baseUrl, '/index.html', 404);
    await assertResponse(baseUrl, '/api/health', 200);
    await assertResponse(baseUrl, '/dashboard.html', 404);
    await assertResponse(baseUrl, '/api/knowledge/jobs', 404);
    process.stdout.write('React Router root ownership OK (' + baseUrl + ')\n');
  } catch (error) {
    error.message += '\nReact server output:\n' + childOutput;
    throw error;
  } finally {
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      const [exitCode, signal] = await exited;
      if (exitCode !== 0) {
        shutdownError = new Error(`React server did not shut down cleanly: code=${exitCode}, signal=${signal}`);
      }
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
  if (shutdownError) throw shutdownError;
}

main().catch((error) => {
  process.stderr.write((error.stack || error.message) + '\n');
  process.exit(1);
});
