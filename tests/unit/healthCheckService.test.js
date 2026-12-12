'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function clearHealthModuleCache() {
  [
    '../../services/observability/healthCheckService',
    '../../lib/serverConfig',
  ].forEach((modulePath) => {
    delete require.cache[require.resolve(modulePath)];
  });
}

function loadHealthCheckService() {
  clearHealthModuleCache();
  return require('../../services/observability/healthCheckService').HealthCheckService;
}

function withEnv(values, fn) {
  const saved = {};
  for (const key of Object.keys(values)) {
    saved[key] = process.env[key];
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const key of Object.keys(values)) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
      clearHealthModuleCache();
    });
}

test.describe('health probe isolation', () => {
  test.it('keeps a failed critical probe visible even if it rejects unexpectedly', async () => {
    await withEnv({ E2E_TEST_MODE: '1', SELECTION_TTS_ENABLED: 'false', LLM_BASE_URL: '',
      TTS_EN_ENDPOINT: '', TTS_JA_ENDPOINT: '', TTS_JA_SBV2_ENDPOINT: '', OCR_PROVIDER: '', OCR_TESSERACT_ENDPOINT: '' }, async () => {
      const health = loadHealthCheckService();
      health.checkStorage = async () => { throw new Error('private path'); };
      const report = await health.checkAll();
      assert.equal(report.system.criticalOnline, false);
      assert.equal(report.system.overallStatus, 'degraded');
      assert.equal(report.services.find(s => s.name === 'Storage').status, 'offline');
      assert.equal(JSON.stringify(report).includes('private path'), false);
    });
  });

  test.it('uses filesystem capacity, shares concurrent counts and does not cache availability', async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-health-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.mkdirSync(path.join(root, '20260101'));
    fs.writeFileSync(path.join(root, '20260101', 'card.html'), 'test');
    const read = t.mock.method(fs.promises, 'readdir');
    const capacity = t.mock.method(fs.promises, 'statfs', async () => ({
      bsize: 4096, blocks: 1000, bfree: 500, bavail: 450,
    }));
    await withEnv({ RECORDS_PATH: root }, async () => {
      const health = loadHealthCheckService();
      const [a, b] = await Promise.all([health.checkStorage(), health.checkStorage()]);
      assert.equal(a.status, 'online');
      assert.equal(a.details.total, 4096000);
      assert.equal(a.details.freeBytes, 450 * 4096);
      assert.equal(a.details.recordsCount, 1);
      assert.deepEqual(a.details, b.details);
      assert.equal(read.mock.callCount(), 2);
      capacity.mock.mockImplementation(async () => ({ bsize: 4096, blocks: 1000, bfree: 160, bavail: 50 }));
      assert.equal((await health.checkStorage()).status, 'degraded');
      assert.equal(read.mock.callCount(), 2);
      fs.writeFileSync(path.join(root, '20260101', 'second.html'), 'new');
      const now = Date.now();
      t.mock.method(Date, 'now', () => now + 61_000);
      assert.equal((await health.checkStorage()).details.recordsCount, 2);
      assert.equal(read.mock.callCount(), 4);
      fs.rmSync(root, { recursive: true });
      assert.equal((await health.checkStorage()).status, 'offline');
    });
  });

  test.it('measures catalog transfer time, not just response headers', async (t) => {
    await withEnv({ E2E_TEST_MODE: undefined, DEEPSEEK_API_KEY: 'fixture', DEEPSEEK_MODEL: 'deepseek-flash' }, async () => {
      const health = loadHealthCheckService();
      let now = 100;
      t.mock.method(Date, 'now', () => now);
      t.mock.method(global, 'fetch', async () => ({
        ok: true,
        json: async () => {
          now += 2500;
          return { data: [{ id: 'deepseek-flash' }] };
        },
      }));
      const report = await health.checkDeepSeekApi();
      assert.equal(report.details.modelAvailable, true);
      assert.equal(report.latency, 2500);
      assert.equal(report.status, 'degraded');
    });
  });

  test.it('keeps the deadline active until the response body finishes', async (t) => {
    await withEnv({ E2E_TEST_MODE: undefined, DEEPSEEK_API_KEY: 'fixture' }, async () => {
      const health = loadHealthCheckService();
      t.mock.timers.enable({ apis: ['setTimeout'] });
      let reading = false;
      let aborted = false;
      t.mock.method(global, 'fetch', async (_url, { signal }) => ({
        ok: true,
        json: () => new Promise((resolve, reject) => {
          reading = true;
          signal.addEventListener('abort', () => { aborted = true; reject(signal.reason); });
          setTimeout(() => resolve({ data: [] }), 5100);
        }),
      }));
      const check = health.checkDeepSeekApi();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(reading, true);
      t.mock.timers.tick(5100);
      assert.equal((await check).status, 'offline');
      assert.equal(aborted, true);
    });
  });
});

test.describe('HealthCheckService DeepSeek health', () => {
  for (const [label, catalog, status, modelAvailable] of [
    ['configured model', { data: [{ id: 'deepseek-flash' }] }, 'online', true],
    ['missing model', { data: [{ id: 'deepseek-v4-pro' }] }, 'degraded', false],
    ['empty catalog', { data: [] }, 'degraded', false],
    ['invalid entries', { data: [null, {}, { id: 42 }] }, 'degraded', false],
    ['invalid shape', { data: {} }, 'degraded', false],
    ['null payload', null, 'degraded', false],
  ]) {
    test.it(`checks model availability rather than just HTTP 200: ${label}`, async (t) => {
      const originalFetch = global.fetch;
      t.after(() => { global.fetch = originalFetch; });
      global.fetch = async (url) => {
        assert.match(String(url), /\/models$/u);
        return Response.json(catalog);
      };
      await withEnv({
        E2E_TEST_MODE: undefined, DEEPSEEK_API_KEY: 'test-key', DEEPSEEK_MODEL: 'deepseek-v4-flash',
      }, async () => {
        const service = await loadHealthCheckService().checkDeepSeekApi();
        assert.equal(service.status, status);
        assert.equal(service.details.model, 'deepseek-flash');
        assert.equal(service.details.modelAvailable, modelAvailable);
        assert.equal(service.details.generationVerified, false);
      });
    });
  }

  test.it('reports missing DeepSeek key as degraded critical health outside E2E mode', async (t) => {
    const recordsPath = fs.mkdtempSync(path.join(os.tmpdir(), 'health-records-'));
    t.after(() => fs.rmSync(recordsPath, { recursive: true, force: true }));

    await withEnv({
      E2E_TEST_MODE: undefined,
      DEEPSEEK_API_KEY: '',
      DEEPSEEK_BASE_URL: '',
      DEEPSEEK_MODEL: '',
      LLM_BASE_URL: '',
      TTS_EN_ENDPOINT: '',
      TTS_JA_ENDPOINT: '',
      OCR_PROVIDER: '',
      OCR_TESSERACT_ENDPOINT: '',
      SELECTION_TTS_ENABLED: 'false',
      RECORDS_PATH: recordsPath,
      LOG_SILENT: '1',
    }, async () => {
      const HealthCheckService = loadHealthCheckService();

      const health = await HealthCheckService.checkAll();
      const deepSeekApi = health.services.find((service) => service.name === 'DeepSeek API');

      assert.ok(deepSeekApi, 'DeepSeek API service should be present');
      assert.equal(deepSeekApi.type, 'llm');
      assert.equal(deepSeekApi.critical, true);
      assert.equal(deepSeekApi.status, 'offline');
      assert.equal(deepSeekApi.message, 'DeepSeek API key is not configured');
      assert.equal(deepSeekApi.details?.fixtureSafe, false);

      assert.equal(health.system.overallStatus, 'degraded');
      assert.equal(health.system.criticalOnline, false);
      assert.deepEqual(
        health.system.criticalServices.find((service) => service.name === 'DeepSeek API'),
        {
          name: 'DeepSeek API',
          status: 'offline',
          message: 'DeepSeek API key is not configured',
        }
      );
    });
  });
});

test.describe('HealthCheckService Japanese TTS health', () => {
  test.it('checks Style-Bert-VITS2 primary and VOICEVOX fallback independently', async (t) => {
    const recordsPath = fs.mkdtempSync(path.join(os.tmpdir(), 'health-records-'));
    t.after(() => fs.rmSync(recordsPath, { recursive: true, force: true }));

    const originalFetch = global.fetch;
    t.after(() => { global.fetch = originalFetch; });

    global.fetch = async (url) => {
      const href = String(url);
      if (href === 'http://sbv2:5000/status') {
        return Response.json({ devices: ['cpu'] });
      }
      if (href === 'http://voicevox:50021/version') {
        return new Response('0.21.0', { status: 200 });
      }
      throw new Error(`unexpected fetch ${href}`);
    };

    await withEnv({
      E2E_TEST_MODE: undefined,
      DEEPSEEK_API_KEY: '',
      DEEPSEEK_BASE_URL: '',
      DEEPSEEK_MODEL: '',
      LLM_BASE_URL: '',
      TTS_EN_ENDPOINT: '',
      TTS_JA_TYPE: 'style_bert_vits2',
      TTS_JA_SBV2_ENDPOINT: 'http://sbv2:5000',
      TTS_JA_ENDPOINT: 'http://voicevox:50021',
      OCR_PROVIDER: '',
      OCR_TESSERACT_ENDPOINT: '',
      SELECTION_TTS_ENABLED: 'false',
      RECORDS_PATH: recordsPath,
      LOG_SILENT: '1',
    }, async () => {
      const HealthCheckService = loadHealthCheckService();
      const health = await HealthCheckService.checkAll();

      const primary = health.services.find((service) => service.name === 'TTS Japanese Primary (Style-Bert-VITS2)');
      const fallback = health.services.find((service) => service.name === 'TTS Japanese Fallback (VOICEVOX)');

      assert.ok(primary, 'primary Japanese TTS service should be present');
      assert.ok(fallback, 'fallback Japanese TTS service should be present');
      assert.equal(primary.status, 'online');
      assert.equal(primary.details.endpoint, 'http://sbv2:5000');
      assert.equal(fallback.status, 'online');
      assert.equal(fallback.details.endpoint, 'http://voicevox:50021');
      assert.equal(fallback.details.version, '0.21.0');
    });
  });
});

test.describe('HealthCheckService selection TTS cache health', () => {
  test.it('reports a writable cache without exposing its absolute path', async (t) => {
    const recordsPath = fs.mkdtempSync(path.join(os.tmpdir(), 'health-records-'));
    const cachePath = fs.mkdtempSync(path.join(os.tmpdir(), 'selection-tts-cache-'));
    t.after(() => fs.rmSync(recordsPath, { recursive: true, force: true }));
    t.after(() => fs.rmSync(cachePath, { recursive: true, force: true }));

    await withEnv({
      E2E_TEST_MODE: '1',
      LLM_BASE_URL: '',
      TTS_EN_ENDPOINT: '',
      TTS_JA_SBV2_ENDPOINT: '',
      TTS_JA_ENDPOINT: '',
      OCR_PROVIDER: '',
      OCR_TESSERACT_ENDPOINT: '',
      SELECTION_TTS_ENABLED: 'true',
      SELECTION_TTS_CACHE_PATH: cachePath,
      RECORDS_PATH: recordsPath,
      LOG_SILENT: '1',
    }, async () => {
      const HealthCheckService = loadHealthCheckService();
      const health = await HealthCheckService.checkAll();
      const cache = health.services.find((service) => service.name === 'Selection TTS Cache');

      assert.ok(cache, 'selection TTS cache service should be present');
      assert.equal(cache.critical, false);
      assert.equal(cache.status, 'online');
      assert.equal(cache.details.writable, true);
      assert.equal(Number.isFinite(cache.details.freeBytes), true);
      assert.equal(JSON.stringify(cache).includes(cachePath), false);
    });
  });
});
