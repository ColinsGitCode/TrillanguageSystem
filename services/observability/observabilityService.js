require('dotenv').config();
const log = require('../../lib/logger').child({ module: 'svc/observability' });

const DEEPSEEK_DEFAULT_COST_RATES_PER_1M = {
  'deepseek-v4-flash': { input: 0.14, output: 0.28 },
  'deepseek-v4-pro': { input: 0.435, output: 0.87 },
};
const DEFAULT_DEEPSEEK_MODEL = 'deepseek-v4-flash';

function toNumberOr(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function resolveDeepSeekCostRates(options = {}) {
  const model = String(options.model || process.env.DEEPSEEK_MODEL || DEFAULT_DEEPSEEK_MODEL).trim();
  return DEEPSEEK_DEFAULT_COST_RATES_PER_1M[model] || DEEPSEEK_DEFAULT_COST_RATES_PER_1M[DEFAULT_DEEPSEEK_MODEL];
}

/**
 * 可观测性服务 - 统一管理 Token、性能、质量等指标
 * 功能：
 * - F1: Token 计数与成本估算
 * - F2: 性能监控
 * - F7: 质量评分
 * - F5: Prompt 结构化解析
 */

// ========== F1: Token 计数器 ==========
class TokenCounter {
  /**
   * 估算 Token 数量（简单估算：1 token ≈ 4 字符）
   * @param {string} text - 文本内容
   * @returns {number} 估算的 token 数量
   */
  static estimate(text) {
    if (!text || typeof text !== 'string') return 0;
    return Math.ceil(text.length / 4);
  }

  /**
   * 从 OpenAI 兼容响应提取 Token 信息
   * @param {Object} response - OpenAI 兼容的 API 响应
   * @returns {Object} Token 使用信息
   */
  static extractOpenAITokens(response) {
    const usage = response?.usage;

    if (!usage) {
      log.warn('TokenCounter: no usage info found, estimating tokens');
      return {
        input: 0,
        output: 0,
        total: 0
      };
    }

    return {
      input: usage.prompt_tokens || 0,
      output: usage.completion_tokens || 0,
      total: usage.total_tokens || 0
    };
  }

  /**
   * 计算成本（基于不同 provider）
   * @param {Object} tokens - Token 使用信息
   * @param {string} provider - LLM 提供商 ('local' | 'deepseek')
   * @param {Object} options - 计算选项
   * @returns {Object} 成本信息
   */
  static calculateCost(tokens, provider, options = {}) {
    const normalizedProvider = String(provider || '').trim().toLowerCase();
    if (normalizedProvider === 'local') {
      // 本地 LLM - 免费
      return {
        input: 0,
        output: 0,
        total: 0
      };
    }

    if (normalizedProvider === 'deepseek') {
      const inputTokens = Number(tokens?.input || 0);
      const outputTokens = Number(tokens?.output || 0);
      const defaultRates = resolveDeepSeekCostRates(options);
      const inputRatePer1M = toNumberOr(
        process.env.DEEPSEEK_INPUT_COST_PER_1M,
        defaultRates.input
      );
      const outputRatePer1M = toNumberOr(
        process.env.DEEPSEEK_OUTPUT_COST_PER_1M,
        defaultRates.output
      );
      const input = (inputTokens / 1_000_000) * inputRatePer1M;
      const output = (outputTokens / 1_000_000) * outputRatePer1M;
      return {
        input,
        output,
        total: input + output
      };
    }

    // 默认返回 0
    return {
      input: 0,
      output: 0,
      total: 0
    };
  }
}

// ========== F2: 性能监控器 ==========
class PerformanceMonitor {
  constructor() {
    this.startTime = null;
    this.lastMark = null;
    this.phases = {};
  }

  /**
   * 开始性能监控
   * @returns {PerformanceMonitor} 返回自身以支持链式调用
   */
  start() {
    this.startTime = Date.now();
    this.lastMark = this.startTime;
    this.phases = {};
    return this;
  }

  /**
   * 标记一个阶段
   * @param {string} phaseName - 阶段名称
   * @returns {PerformanceMonitor} 返回自身以支持链式调用
   */
  mark(phaseName) {
    const now = Date.now();
    this.phases[phaseName] = now - this.lastMark;
    this.lastMark = now;
    return this;
  }

  /**
   * 结束性能监控并返回结果
   * @returns {Object} 性能数据
   */
  end() {
    const totalTime = Date.now() - this.startTime;

    return {
      totalTime,
      phases: this.phases,
      networkLatency: this.phases.llmCall || 0,
      serverProcessing: totalTime - (this.phases.llmCall || 0)
    };
  }
}

// ========== F5: Prompt 结构化解析器 ==========
class PromptParser {
  /**
   * 解析 Prompt 结构
   * @param {string} fullPrompt - 完整的 Prompt 文本
   * @returns {Object} 结构化的 Prompt 数据
   */
  static parse(fullPrompt) {
    if (!fullPrompt || typeof fullPrompt !== 'string') {
      return {
        full: '',
        structure: {
          systemInstruction: '',
          chainOfThought: [],
          fewShotExamples: [],
          qualityStandards: [],
          userInput: ''
        },
        metadata: {
          length: 0,
          tokenCount: 0,
          templateVersion: 'unknown'
        }
      };
    }

    const structure = {
      systemInstruction: '',
      chainOfThought: [],
      fewShotExamples: [],
      qualityStandards: [],
      userInput: ''
    };

    // 1. 提取 System Instruction（第一段到 "请严格按照以下步骤"）
    const sysMatch = fullPrompt.match(/^[\s\S]*?(?=请严格按照以下步骤|## 步骤|$)/);
    if (sysMatch) {
      structure.systemInstruction = sysMatch[0].trim();
    }

    // 2. 提取 Chain of Thought（步骤 1、2、3...）
    const cotMatches = fullPrompt.match(/(?:步骤|Step)\s*\d+[：:]\s*(.+?)(?=(?:步骤|Step)\s*\d+|## 示例|$)/gs);
    if (cotMatches) {
      structure.chainOfThought = cotMatches.map(s => s.trim());
    }

    // 3. 提取 Few-shot Examples
    const exampleMatches = fullPrompt.match(/###\s*示例\s*\d+[：:](.+?)(?=###\s*示例|## 质量标准|$)/gs);
    if (exampleMatches) {
      structure.fewShotExamples = exampleMatches.map(ex => {
        const titleMatch = ex.match(/###\s*示例\s*\d+[：:]\s*(.+)/);
        return {
          title: titleMatch ? titleMatch[1].trim() : '示例',
          content: ex.trim()
        };
      });
    }

    // 4. 提取 Quality Standards
    const qualityMatch = fullPrompt.match(/##\s*质量标准[\s\S]*?(?=---|用户输入|$)/);
    if (qualityMatch) {
      const standards = qualityMatch[0].match(/[-*]\s*\*\*(.+?)\*\*/g) || [];
      structure.qualityStandards = standards.map(s =>
        s.replace(/[-*]\s*\*\*|\*\*/g, '').trim()
      );
    }

    // 5. 提取 User Input
    const inputMatch = fullPrompt.match(/用户输入.*?[：:]\s*(.+)/);
    if (inputMatch) {
      structure.userInput = inputMatch[1].trim();
    }

    return {
      full: fullPrompt,
      structure,
      metadata: {
        length: fullPrompt.length,
        tokenCount: TokenCounter.estimate(fullPrompt),
        templateVersion: 'v2.0-optimized'
      }
    };
  }
}

module.exports = {
  TokenCounter,
  PerformanceMonitor,
  PromptParser
};
