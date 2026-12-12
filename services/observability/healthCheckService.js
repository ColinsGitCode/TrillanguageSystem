/**
 * 健康检查服务 - F3: 服务状态监控
 * 功能：
 * - 检查 DeepSeek API 状态
 * - 检查本地 LLM 状态
 * - 检查 TTS 服务状态
 * - 检查存储状态
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const log = require('../../lib/logger').child({ module: 'svc/health' });
const {
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_DEEPSEEK_MODEL,
  E2E_TEST_MODE,
  SELECTION_TTS_CACHE_PATH,
  SELECTION_TTS_ENABLED,
  resolveDeepSeekModel,
} = require('../../lib/serverConfig');

// Only the legacy HTML count is cached. Disk availability is checked every time.
const COUNT_TTL_MS = 60_000;
let countCache;

async function countRecords(root) {
  let count = 0;
  for (const folder of await fs.promises.readdir(root, { withFileTypes: true })) {
    if (!folder.isDirectory()) continue;
    try {
      const entries = await fs.promises.readdir(path.join(root, folder.name), { withFileTypes: true });
      count += entries.filter(entry => entry.isFile() && entry.name.endsWith('.html')).length;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error; // A folder can disappear during cleanup.
    }
  }
  return count;
}

function cachedRecordCount(root) {
  if (countCache?.root === root && countCache.expires > Date.now()) return countCache.promise;
  const entry = { root, expires: Infinity };
  entry.promise = countRecords(root).then(count => {
    entry.expires = Date.now() + COUNT_TTL_MS;
    return count;
  }, error => {
    if (countCache === entry) countCache = null;
    throw error;
  });
  countCache = entry;
  return entry.promise;
}

// fetch resolves at headers. Keep the same deadline for the body and any fallback.
async function probe(url, { timeoutMs = 3000, headers, format = 'json', fallback } = {}) {
  const controller = new AbortController();
  const { signal } = controller;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const start = Date.now();
  try {
    let response;
    try {
      response = await fetch(url, { method: 'GET', headers, signal });
    } catch (err) {
      if (!fallback || signal.aborted) throw err;
      response = await fetch(fallback, { method: 'GET', headers, signal });
    }
    const data = format === 'text' ? await response.text() : await response.json().catch(error => {
      if (error instanceof SyntaxError) return null;
      throw error;
    });
    signal.throwIfAborted();
    return { response, data, latency: Date.now() - start };
  } finally {
    clearTimeout(timer);
  }
}

class HealthCheckService {
  static resolveDeepSeekBaseUrl() {
    const configuredBaseUrl = String(process.env.DEEPSEEK_BASE_URL || '').trim();
    const defaultBaseUrl = String(DEFAULT_DEEPSEEK_BASE_URL || '').trim();
    return (configuredBaseUrl || defaultBaseUrl).replace(/\/+$/, '');
  }

  static buildDeepSeekModelsUrl() {
    const baseUrl = this.resolveDeepSeekBaseUrl();
    if (!baseUrl) return '';
    try {
      const parsed = new URL(baseUrl);
      parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}/models`;
      parsed.search = '';
      return parsed.toString();
    } catch (error) {
      return `${baseUrl}/models`;
    }
  }

  /**
   * 检查所有服务健康状态
   * @returns {Promise<Object>} 包含 services 和 system 的健康状态对象
   */
  static async checkAll() {
    const checks = [];
    const add = (name, type, run, critical = false) => {
      checks.push(Promise.resolve().then(run).catch(error => {
        log.warn({ name, code: error?.code }, 'health probe failed');
        return { name, type, critical, status: 'offline', lastCheck: Date.now(), details: {}, message: '健康检查异常' };
      }));
    };
    add('DeepSeek API', 'llm', () => this.checkDeepSeekApi(), true);
    if (process.env.LLM_BASE_URL) add('Local LLM', 'llm', () => this.checkLocalLLM());
    if (process.env.TTS_EN_ENDPOINT) add('TTS English (Kokoro)', 'tts', () => this.checkTTSEnglish());
    const fallback = Boolean(process.env.TTS_JA_SBV2_ENDPOINT);
    if (fallback) add('TTS Japanese Primary (Style-Bert-VITS2)', 'tts', () => this.checkTTSJapanesePrimary());
    if (process.env.TTS_JA_ENDPOINT) {
      add(fallback ? 'TTS Japanese Fallback (VOICEVOX)' : 'TTS Japanese (VOICEVOX)',
        'tts', () => this.checkTTSJapanese({ fallback }));
    }
    const ocrProvider = (process.env.OCR_PROVIDER || '').toLowerCase();
    if (ocrProvider === 'tesseract' || process.env.OCR_TESSERACT_ENDPOINT) {
      add('OCR (Tesseract)', 'ocr', () => this.checkTesseractOCR());
    }
    add('Storage', 'storage', () => this.checkStorage(), true);
    if (SELECTION_TTS_ENABLED) add('Selection TTS Cache', 'cache', () => this.checkSelectionTtsCache());
    const services = await Promise.all(checks);

    const criticalServices = services.filter((service) => service.critical);
    const degradedCriticalServices = criticalServices.filter((service) => service.status !== 'online');
    const overallStatus = degradedCriticalServices.length ? 'degraded' : 'online';

    // 系统信息
    const system = {
      uptime: process.uptime() * 1000,
      version: process.env.npm_package_version || '1.0.0',
      lastRestart: Date.now() - process.uptime() * 1000,
      overallStatus,
      criticalOnline: degradedCriticalServices.length === 0,
      criticalServices: criticalServices.map((service) => ({
        name: service.name,
        status: service.status,
        message: service.message || ''
      }))
    };

    return { services, system };
  }

  /**
   * 检查 DeepSeek API
   */
  static async checkDeepSeekApi() {
    const model = resolveDeepSeekModel(process.env.DEEPSEEK_MODEL || DEFAULT_DEEPSEEK_MODEL);
    const service = {
      name: 'DeepSeek API',
      type: 'llm',
      critical: true,
      status: 'unknown',
      lastCheck: Date.now(),
      details: {
        endpoint: this.buildDeepSeekModelsUrl(),
        model,
        fixtureSafe: false
      }
    };

    if (E2E_TEST_MODE) {
      service.status = 'online';
      service.latency = 0;
      service.message = 'E2E fixture mode: DeepSeek API check bypassed';
      service.details.fixtureSafe = true;
      return service;
    }

    const apiKey = String(process.env.DEEPSEEK_API_KEY || '').trim();
    if (!apiKey) {
      service.status = 'offline';
      service.message = 'DeepSeek API key is not configured';
      return service;
    }

    const url = service.details.endpoint;
    if (!url) {
      service.status = 'offline';
      service.message = 'DeepSeek API base URL is not configured';
      return service;
    }

    try {
      const { response, data, latency } = await probe(url, {
        timeoutMs: 5000,
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      service.latency = latency;

      if (response.ok) {
        const models = Array.isArray(data?.data)
          ? data.data.map((entry) => entry?.id || entry?.name).filter((id) => typeof id === 'string')
          : [];
        service.details.availableModels = models;
        service.details.modelAvailable = models.includes(model);
        service.details.generationVerified = false;
        service.status = service.details.modelAvailable && service.latency <= 2000 ? 'online' : 'degraded';
        service.message = !service.details.modelAvailable
          ? 'DeepSeek API 可达，但未确认配置模型可用'
          : service.latency > 2000 ? 'DeepSeek API 响应偏慢' : 'DeepSeek API 与配置模型可用（未执行生成）';
      } else {
        service.status = 'degraded';
        service.message = data?.error?.message || data?.message || `DeepSeek API 响应异常: ${response.status}`;
      }
    } catch (error) {
      service.status = 'offline';
      service.message = error.name === 'AbortError' ? 'DeepSeek API 请求超时' : error.message;
    }

    return service;
  }

  /**
   * 检查本地 LLM
   */
  static async checkLocalLLM() {
    const service = {
      name: 'Local LLM',
      type: 'llm',
      critical: false,
      status: 'unknown',
      lastCheck: Date.now(),
      details: {
        endpoint: process.env.LLM_BASE_URL,
        model: process.env.LLM_MODEL
      }
    };

    try {
      const { response, data, latency } = await probe(`${process.env.LLM_BASE_URL}/models`, {
        timeoutMs: 5000,
        headers: { Authorization: `Bearer ${process.env.LLM_API_KEY || 'EMPTY'}` },
      });
      service.latency = latency;
      if (response.ok) {
        service.status = 'online';
        service.message = '本地模型正常';
        if (Array.isArray(data?.data)) {
          service.details.availableModels = data.data.map(m => m.id || m.name);
        }
      } else {
        service.status = 'degraded';
        service.message = `连接异常: ${response.status}`;
      }
    } catch (error) {
      service.status = 'offline';
      service.message = error.name === 'AbortError' ? '请求超时' : '未配置或无法连接';
    }

    return service;
  }

  /**
   * 检查英文 TTS (Kokoro)
   */
  static async checkTTSEnglish() {
    const service = {
      name: 'TTS English (Kokoro)',
      type: 'tts',
      critical: false,
      status: 'unknown',
      lastCheck: Date.now(),
      details: {
        endpoint: process.env.TTS_EN_ENDPOINT
      }
    };

    try {
      const baseUrl = process.env.TTS_EN_ENDPOINT.replace('/v1/audio/speech', '');
      const { response, latency } = await probe(`${baseUrl}/health`, { fallback: baseUrl, format: 'text' });
      service.latency = latency;
      // Some compatible servers lack /health. A 404 still proves reachability.
      const reachable = response.ok || response.status === 404;
      service.status = reachable && latency <= 2000 ? 'online' : 'degraded';
      service.message = !reachable ? `连接异常: ${response.status}` : latency > 2000 ? '响应缓慢' : '服务正常';
    } catch (error) {
      service.status = 'offline';
      service.message = error.name === 'AbortError' ? '请求超时' : error.message;
    }

    return service;
  }

  /**
   * 检查日文 TTS 主服务 (Style-Bert-VITS2)
   */
  static async checkTTSJapanesePrimary() {
    const endpoint = String(process.env.TTS_JA_SBV2_ENDPOINT || '').replace(/\/$/, '');
    const service = {
      name: 'TTS Japanese Primary (Style-Bert-VITS2)',
      type: 'tts',
      critical: false,
      status: 'unknown',
      lastCheck: Date.now(),
      details: {
        endpoint
      }
    };

    try {
      const { response, data, latency } = await probe(`${endpoint}/status`);
      service.latency = latency;
      if (response.ok) {
        service.status = latency > 2000 ? 'degraded' : 'online';
        service.message = latency > 2000 ? '响应缓慢' : '服务正常';
        if (data?.devices) service.details.devices = data.devices;
      } else {
        service.status = 'degraded';
        service.message = `连接异常: ${response.status}`;
      }
    } catch (error) {
      service.status = 'offline';
      service.message = error.name === 'AbortError' ? '请求超时' : error.message;
    }

    return service;
  }

  /**
   * 检查日文 TTS (VOICEVOX)
   */
  static async checkTTSJapanese(options = {}) {
    const endpoint = String(process.env.TTS_JA_ENDPOINT || '').replace(/\/$/, '');
    const service = {
      name: options.fallback ? 'TTS Japanese Fallback (VOICEVOX)' : 'TTS Japanese (VOICEVOX)',
      type: 'tts',
      critical: false,
      status: 'unknown',
      lastCheck: Date.now(),
      details: {
        endpoint
      }
    };

    try {
      const { response, data, latency } = await probe(`${endpoint}/version`, { format: 'text' });
      service.latency = latency;
      if (response.ok) {
        service.status = latency > 2000 ? 'degraded' : 'online';
        service.message = latency > 2000 ? '响应缓慢' : '服务正常';
        if (data) service.details.version = data;
      } else {
        service.status = 'degraded';
        service.message = `连接异常: ${response.status}`;
      }
    } catch (error) {
      service.status = 'offline';
      service.message = error.name === 'AbortError' ? '请求超时' : error.message;
    }

    return service;
  }

  /**
   * 检查 Tesseract OCR 服务
   */
  static async checkTesseractOCR() {
    const endpoint = process.env.OCR_TESSERACT_ENDPOINT || 'http://ocr:8080/ocr';
    const baseUrl = endpoint.replace(/\/ocr\/?$/, '');
    const service = {
      name: 'OCR (Tesseract)',
      type: 'ocr',
      critical: false,
      status: 'unknown',
      lastCheck: Date.now(),
      details: {
        endpoint,
        langs: process.env.OCR_LANGS || 'eng+jpn+chi_sim'
      }
    };

    try {
      const { response, data, latency } = await probe(`${baseUrl}/health`, { timeoutMs: 5000 });
      service.latency = latency;
      if (response.ok) {
        service.status = latency > 2000 ? 'degraded' : 'online';
        service.message = latency > 2000 ? '响应缓慢' : '服务正常';
        if (data?.engine) service.details.engine = data.engine;
      } else {
        service.status = 'degraded';
        service.message = `连接异常: ${response.status}`;
      }
    } catch (error) {
      service.status = 'offline';
      service.message = error.name === 'AbortError' ? '请求超时' : error.message;
    }

    return service;
  }

  /**
   * 检查存储
   */
  static async checkStorage() {
    const service = {
      name: 'Storage',
      type: 'storage',
      critical: true,
      status: 'unknown',
      lastCheck: Date.now(),
      details: {}
    };

    try {
      const recordsPath = process.env.RECORDS_PATH || '/data/trilingual_records';

      const [, stats, recordsCount] = await Promise.all([
        fs.promises.access(recordsPath, fs.constants.R_OK | fs.constants.W_OK),
        fs.promises.statfs(recordsPath),
        cachedRecordCount(recordsPath),
      ]);
      const total = stats.blocks * stats.bsize;
      const freeBytes = stats.bavail * stats.bsize;
      if (!(total > 0) || !Number.isFinite(freeBytes)) throw new Error('Storage capacity unavailable');
      // Use space available to this process, not privileged reserved blocks.
      const used = total - freeBytes;
      const percentage = used / total * 100;
      service.status = percentage > 90 ? 'degraded' : 'online';
      service.message = percentage > 90 ? '存储空间不足' : '存储正常';
      service.details = { used, total, freeBytes, percentage: Math.round(percentage * 100) / 100, recordsCount };
    } catch (error) {
      service.status = 'offline';
      service.message = '无法读取存储容量或访问存储目录';
      service.details.errorCode = error.code || 'STORAGE_CHECK_FAILED';
    }

    return service;
  }

  /**
   * 检查选区朗读缓存。缓存不可用时合成仍可直接返回，因此不是关键服务。
   */
  static async checkSelectionTtsCache() {
    const service = {
      name: 'Selection TTS Cache',
      type: 'cache',
      critical: false,
      status: 'unknown',
      lastCheck: Date.now(),
      details: {
        writable: false,
      }
    };
    const probePath = path.join(
      SELECTION_TTS_CACHE_PATH,
      `.health-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
    );

    try {
      fs.mkdirSync(SELECTION_TTS_CACHE_PATH, { recursive: true });
      fs.writeFileSync(probePath, 'ok', { flag: 'wx' });
      fs.unlinkSync(probePath);

      service.status = 'online';
      service.message = '选区朗读缓存正常';
      service.details.writable = true;

      if (typeof fs.statfsSync === 'function') {
        const stats = fs.statfsSync(SELECTION_TTS_CACHE_PATH);
        service.details.freeBytes = Number(stats.bavail) * Number(stats.bsize);
      }
    } catch (error) {
      service.status = 'degraded';
      service.message = '选区朗读缓存不可写，音频将不缓存';
      service.details.errorCode = error.code || 'CACHE_CHECK_FAILED';
      try {
        fs.rmSync(probePath, { force: true });
      } catch (_cleanupError) {
        // Best-effort cleanup only.
      }
    }

    return service;
  }

  /**
   * 快速健康检查（仅检查关键服务）
   */
  static async quickCheck() {
    const services = [];

    services.push(await this.checkDeepSeekApi());
    services.push(await this.checkStorage());

    return { services };
  }
}

module.exports = { HealthCheckService };
