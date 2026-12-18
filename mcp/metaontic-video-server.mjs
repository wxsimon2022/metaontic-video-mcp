#!/usr/bin/env node
import { imageTools } from './image-tools.mjs';
// 本地 stdio MCP 服务。项目操作与 CLI 共用持久化工作流。
import { projectTools } from './project-tools.mjs';
import { readFile } from 'node:fs/promises';
import { SETTINGS_TOOLS, SETTINGS_URI, UI_MIME, readSettingsResource } from './settings-tools.mjs';
import { createInterface } from 'node:readline';
import os from 'node:os';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SERVER_NAME = 'metaontic-video';
const SERVER_VERSION = '0.1.0';
const PROTOCOL_VERSION = '2024-11-05';

const DEFAULT_CONFIG_PATH = path.join(os.homedir(), '.metaontic-video', 'config.json');

/** 中转站预设：与 Harness 版 config.ts 的 RELAY_PRESET 保持一致。 */
const DEFAULTS = {
  baseUrl: 'https://ai.bileego.com',
  submitPath: '/doubao/api/v3/contents/generations/tasks',
  queryPath: '/doubao/api/v3/contents/generations/tasks/{task_id}',
  model: 'doubao-seedance-2-0-mini-260615',
  ratio: '9:16',
  generateAudio: true,
  watermark: false,
  pollIntervalMs: 5000,
  maxWaitMs: 600000,
  pollErrorRetries: 5,
  extraParams: '',
  groupRatio: 1,
};

const ENV_KEYS = {
  apiKey: ['METAONTIC_VIDEO_API_KEY', 'NEWAPI_VIDEO_API_KEY'],
  baseUrl: ['METAONTIC_VIDEO_BASE_URL', 'NEWAPI_VIDEO_BASE_URL', 'NEWAPI_BASE_URL'],
  model: ['METAONTIC_VIDEO_MODEL', 'NEWAPI_VIDEO_MODEL'],
};

const MAX_SEGMENTS = 20;
const MIN_SECONDS = 4;
const MAX_TOTAL_SECONDS = 300;
const REQUEST_BODY_LIMIT = 64 * 1024 * 1024;
const RELAY_TIMEOUT_MS = 120000;

const SUCCESS_STATES = new Set(['succeeded', 'success', 'completed', 'complete', 'done', 'finished']);
const FAILED_STATES = new Set(['failed', 'failure', 'error', 'cancelled', 'canceled', 'expired']);
const CANCEL_STATES = new Set(['cancelled', 'canceled']);
const VIDEO_URL_KEYS = ['video_url', 'videourl', 'download_url', 'play_url', 'result_url', 'output_url'];
const GENERIC_URL_KEYS = new Set(['url', 'output', 'video', 'file']);
const IMAGE_KEY_TOKENS = ['cover', 'image', 'thumb', 'poster', 'frame', 'snapshot', 'preview'];
const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif'];
const MIME_BY_EXTENSION = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.bmp': 'image/bmp', '.gif': 'image/gif' };

/* ---------------- 配置 ---------------- */

function envValue(names) {
  for (const name of names) {
    const value = process.env[name];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

/** 环境变量优先，其次本机配置文件，最后内置默认值；每次调用重读，改完即生效。 */
export async function loadConfig() {
  const filePath = envValue(['METAONTIC_VIDEO_CONFIG']) || DEFAULT_CONFIG_PATH;
  let file = {};
  try {
    file = JSON.parse(await readFile(filePath, 'utf8'));
    if (!file || typeof file !== 'object' || Array.isArray(file)) file = {};
  } catch (error) {
    if (error?.code !== 'ENOENT') throw new Error(`配置文件 ${filePath} 读取失败：${error?.message || error}`);
  }
  const pick = (key, fallback) => {
    const fromEnv = ENV_KEYS[key] ? envValue(ENV_KEYS[key]) : '';
    if (fromEnv) return fromEnv;
    const value = file[key];
    return value === undefined || value === null || value === '' ? fallback : value;
  };
  const config = {
    configPath: filePath,
    apiKey: pick('apiKey', ''),
    baseUrl: String(pick('baseUrl', DEFAULTS.baseUrl)).replace(/\/+$/, ''),
    submitPath: String(pick('submitPath', DEFAULTS.submitPath)),
    queryPath: String(pick('queryPath', DEFAULTS.queryPath)),
    model: String(pick('model', DEFAULTS.model)),
    ratio: String(pick('ratio', DEFAULTS.ratio)),
    generateAudio: pick('generateAudio', DEFAULTS.generateAudio) !== false,
    watermark: pick('watermark', DEFAULTS.watermark) === true,
    pollIntervalMs: Number(pick('pollIntervalMs', DEFAULTS.pollIntervalMs)) || DEFAULTS.pollIntervalMs,
    maxWaitMs: Number(pick('maxWaitMs', DEFAULTS.maxWaitMs)) || DEFAULTS.maxWaitMs,
    pollErrorRetries: Number(pick('pollErrorRetries', DEFAULTS.pollErrorRetries)) || DEFAULTS.pollErrorRetries,
    extraParams: String(pick('extraParams', DEFAULTS.extraParams)),
    groupRatio: Number(pick('groupRatio', DEFAULTS.groupRatio)),
  };
  const raw = config.extraParams.trim();
  config.extra = {};
  if (raw) {
    try {
      config.extra = JSON.parse(raw);
    } catch {
      throw new Error('配置 extraParams 不是合法 JSON 对象字符串。');
    }
    if (!config.extra || typeof config.extra !== 'object' || Array.isArray(config.extra)) {
      throw new Error('配置 extraParams 必须是 JSON 对象。');
    }
  }
  return config;
}

function assertConfigured(config) {
  if (!config.apiKey) {
    throw new Error(
      '未配置 API Key：请在环境变量 METAONTIC_VIDEO_API_KEY 里填写 MetaOntic AI Key，'
      + `或写入配置文件 ${config.configPath} 的 apiKey 字段（不要写进仓库）。`,
    );
  }
}

export function isOmniExtendModel(model) {
  const lowered = String(model).toLowerCase();
  return lowered.includes('seedance-2-5') || lowered.includes('seedance-2.5');
}

export function modelMaxSeconds(config) {
  return isOmniExtendModel(config.model) ? 30 : 15;
}

/* ---------------- 时长规划：与 Harness 版 planVideoSegments 同一套规则 ---------------- */

export function planVideoSegments(totalSeconds, singleMax, segmentSeconds) {
  if (totalSeconds <= singleMax) return [{ kind: 'generate', seconds: totalSeconds }];
  let base = singleMax;
  let remaining = totalSeconds - base;
  if (remaining < MIN_SECONDS) {
    const trimmed = MIN_SECONDS - remaining;
    if (base - trimmed >= MIN_SECONDS) {
      base -= trimmed;
      remaining = totalSeconds - base;
    }
  }
  const slots = MAX_SEGMENTS - 1;
  const count = Math.min(slots, Math.max(1, Math.ceil(remaining / segmentSeconds)));
  const sizes = [];
  let left = remaining;
  for (let index = count; index > 0 && left > 0; index -= 1) {
    let size = Math.min(segmentSeconds, Math.ceil(left / index));
    if (size < MIN_SECONDS) size = Math.min(segmentSeconds, MIN_SECONDS);
    sizes.push(size);
    left -= size;
  }
  const plan = [{ kind: 'generate', seconds: base }];
  for (const seconds of sizes) {
    if (plan.length >= MAX_SEGMENTS) break;
    plan.push({ kind: 'extend', seconds });
  }
  return plan;
}

export function resolvePlan(config, duration) {
  const singleMax = modelMaxSeconds(config);
  const segmentSeconds = singleMax;
  const asked = Number(duration);
  if (!Number.isInteger(asked) || asked < MIN_SECONDS || asked > MAX_TOTAL_SECONDS) throw new Error(`目标时长须为 ${MIN_SECONDS}–${MAX_TOTAL_SECONDS} 秒的整数。`);
  const cap = Math.min(MAX_TOTAL_SECONDS, singleMax + (MAX_SEGMENTS - 1) * segmentSeconds);
  const total = Math.min(asked, cap);
  return { plan: planVideoSegments(total, singleMax, segmentSeconds), singleMax, total, asked, cap };
}

/* ---------------- 响应解析：兼容中转站的不同响应形状 ---------------- */

export function findKey(payload, keys, depth = Infinity) {
  if (payload && typeof payload === 'object') {
    if (!Array.isArray(payload)) {
      for (const key of keys) {
        const value = payload[key];
        if (value !== undefined && value !== null && value !== '') return value;
      }
    }
    if (depth <= 0) return undefined;
    for (const value of Array.isArray(payload) ? payload : Object.values(payload)) {
      const found = findKey(value, keys, depth - 1);
      if (found !== undefined && found !== null && found !== '') return found;
    }
  }
  return undefined;
}

function collectUrls(payload, trail = [], found = []) {
  if (typeof payload === 'string') {
    if (/^https?:\/\//i.test(payload)) found.push([trail, payload]);
  } else if (Array.isArray(payload)) {
    for (const item of payload) collectUrls(item, trail, found);
  } else if (payload && typeof payload === 'object') {
    for (const [key, value] of Object.entries(payload)) collectUrls(value, [...trail, key], found);
  }
  return found;
}

export function extractTaskId(payload) {
  const value = findKey(payload, ['id', 'task_id', 'taskId', 'request_id'], 4);
  return typeof value === 'string' && value ? value : undefined;
}

export function extractStatus(payload) {
  const value = findKey(payload, ['status', 'state', 'task_status']);
  return typeof value === 'string' ? value.toLowerCase() : undefined;
}

export function extractVideoUrl(payload) {
  const isImageKey = (key) => IMAGE_KEY_TOKENS.some((token) => String(key || '').toLowerCase().includes(token));
  const looksLikeImage = (url) => IMAGE_EXTENSIONS.some((ext) => url.split('?')[0].toLowerCase().endsWith(ext));
  const candidates = collectUrls(payload).filter(([trail, url]) => !looksLikeImage(url) && !trail.some(isImageKey));
  if (!candidates.length) return undefined;
  for (const wanted of VIDEO_URL_KEYS) {
    for (const [trail, url] of candidates) {
      if (trail.length && String(trail.at(-1)).toLowerCase() === wanted) return url;
    }
  }
  for (const [trail, url] of candidates) {
    if (trail.length && GENERIC_URL_KEYS.has(String(trail.at(-1)).toLowerCase())) return url;
  }
  return candidates[0][1];
}

/* ---------------- 中转站请求 ---------------- */

export function resolveQueryPath(config, taskId) {
  return config.queryPath.replace('{task_id}', encodeURIComponent(taskId));
}

export async function relayRequest(config, requestPath, { method = 'GET', body, signal } = {}) {
  const url = `${config.baseUrl}${requestPath}`;
  const serialized = body === undefined ? undefined : JSON.stringify(body);
  if (serialized && Buffer.byteLength(serialized, 'utf8') > REQUEST_BODY_LIMIT) {
    throw new Error('视频请求体超过 64 MB，请减少内联图片或改用公网 URL。');
  }
  const timeout = AbortSignal.timeout(RELAY_TIMEOUT_MS);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response;
  let text;
  try {
    response = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
      ...(serialized !== undefined ? { body: serialized } : {}),
      signal: requestSignal,
    });
    text = await response.text();
  } catch (error) {
    throw new Error(`中转站请求失败：${error?.message || error}`);
  }
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`中转站返回的不是 JSON（HTTP ${response.status}）：${text.slice(0, 300)}`);
  }
  if (!response.ok) {
    const detail = findKey(data, ['message', 'error', 'detail', 'fail_reason']);
    const suffix = typeof detail === 'string' ? detail : JSON.stringify(detail ?? data).slice(0, 300);
    throw new Error(`中转站返回 HTTP ${response.status}${failureHint(response.status, suffix)}：${suffix}`);
  }
  return data;
}

function failureHint(status, message) {
  const lowered = String(message).toLowerCase();
  if (status === 401 || status === 403) return '（Key 无效或没有该模型权限，请在配置文件里核对 apiKey）';
  if (lowered.includes('quota') || lowered.includes('insufficient') || lowered.includes('余额')) return '（额度不足，请先充值）';
  if (lowered.includes('real person') || lowered.includes('privacy') || lowered.includes('敏感')) return '（上游内容审核拒绝）';
  return '';
}

/* ---------------- 图片入参归一化 ---------------- */

function guessMime(filePath) {
  return MIME_BY_EXTENSION[path.extname(filePath).toLowerCase()] || 'image/png';
}

/** 公网 URL 与 data URI 原样透传；本地路径读进来内联成 data URI（上游只认公网可访问地址或内联数据）。 */
export async function normalizeImage(value, label) {
  const text = String(value ?? '').trim();
  if (!text) throw new Error(`${label}不能为空。`);
  if (/^https?:\/\//i.test(text) || /^data:/i.test(text)) return text;
  if (/^[A-Za-z0-9+/=\s]{256,}$/.test(text) && !text.includes('/')) {
    return `data:image/png;base64,${text.replace(/\s+/g, '')}`;
  }
  const resolved = path.resolve(text);
  let bytes;
  try {
    bytes = await readFile(resolved);
  } catch {
    throw new Error(`${label}既不是公网 URL / base64，也不是可读的本地文件：${text}`);
  }
  return `data:${guessMime(resolved)};base64,${bytes.toString('base64')}`;
}

export async function buildGenerationBody(config, args) {
  const seconds = args.duration;
  if (!Number.isInteger(seconds) || seconds < MIN_SECONDS || seconds > modelMaxSeconds(config)) {
    throw new Error(`单段时长须为 ${MIN_SECONDS}–${modelMaxSeconds(config)} 秒的整数，不会自动裁短。`);
  }
  if (typeof args.prompt !== 'string') throw new Error('prompt 必须是字符串。');
  if (args.referenceImages !== undefined && (!Array.isArray(args.referenceImages) || args.referenceImages.some((item) => typeof item !== 'string' || !item.trim()))) {
    throw new Error('referenceImages 必须是非空图片地址字符串的数组。');
  }
  for (const key of ['generateAudio', 'watermark', 'wait']) {
    if (args[key] !== undefined && typeof args[key] !== 'boolean') throw new Error(`${key} 必须是布尔值。`);
  }
  if (args.seed !== undefined && !Number.isInteger(args.seed)) throw new Error('seed 必须是整数。');
  if (!['16:9', '9:16'].includes(args.ratio ?? config.ratio)) throw new Error('画幅仅支持 16:9 或 9:16。');
  const content = [{ type: 'text', text: String(args.prompt ?? '').trim() }];
  if (!content[0].text) throw new Error('prompt 不能为空：先把已审核脚本中的本段提示词写进来。');

  const firstFrame = String(args.firstFrameUrl ?? '').trim();
  const lastFrame = String(args.lastFrameUrl ?? '').trim();
  if (lastFrame && !firstFrame) throw new Error('尾帧必须搭配首帧一起传。');
  const references = (args.referenceImages ?? []).map((item) => String(item ?? '').trim()).filter(Boolean);
  if (references.length && (firstFrame || lastFrame)) throw new Error('首尾帧模式与参考图模式互斥，不能同时传。');
  const limit = isOmniExtendModel(config.model) ? 30 : 9;
  if (references.length > limit) throw new Error(`${config.model} 最多支持 ${limit} 张参考图。`);

  if (firstFrame) content.push({ type: 'image_url', image_url: { url: await normalizeImage(firstFrame, '首帧图') }, role: 'first_frame' });
  if (lastFrame) content.push({ type: 'image_url', image_url: { url: await normalizeImage(lastFrame, '尾帧图') }, role: 'last_frame' });
  for (const [index, reference] of references.entries()) {
    content.push({ type: 'image_url', image_url: { url: await normalizeImage(reference, `参考图 ${index + 1}`) }, role: 'reference_image' });
  }

  const body = { ...config.extra, model: config.model, content, duration: seconds, ratio: args.ratio || config.ratio };
  body.resolution = String(args.resolution ?? '').toLowerCase();
  if (!['480p', '720p'].includes(body.resolution)) throw new Error('视频清晰度仅支持 480P 或 720P。');
  body.generate_audio = args.generateAudio ?? config.generateAudio;
  body.watermark = args.watermark ?? config.watermark;
  if (Number.isFinite(Number(args.seed))) body.seed = Number(args.seed);
  if (isOmniExtendModel(config.model) && (firstFrame || lastFrame)) body.ratio = 'adaptive';
  return { body, seconds };
}

/* ---------------- 提交与轮询 ---------------- */

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('已取消。')); }, { once: true });
  });
}

export async function createTask(config, body) {
  const data = await relayRequest(config, config.submitPath, { method: 'POST', body });
  const taskId = extractTaskId(data);
  if (!taskId) throw new Error(`创建任务失败：响应里没有任务 ID。${JSON.stringify(data).slice(0, 300)}`);
  return taskId;
}

export async function waitForCompletion(config, taskId, { onTick } = {}) {
  const deadline = Date.now() + config.maxWaitMs;
  const maxErrors = Math.max(1, Math.round(config.pollErrorRetries));
  let pollErrors = 0;
  for (;;) {
    let task;
    try {
      task = await relayRequest(config, resolveQueryPath(config, taskId));
      pollErrors = 0;
    } catch (error) {
      pollErrors += 1;
      if (pollErrors >= maxErrors || Date.now() > deadline) {
        return { taskId, status: 'unknown', error: `任务已提交（${taskId}），但连续 ${pollErrors} 次查询失败：${error.message}。任务可能仍在生成，用 video_status 按这个 ID 再查，不要重复提交。` };
      }
      await sleep(config.pollIntervalMs);
      continue;
    }
    const status = extractStatus(task) || 'unknown';
    onTick?.(status);
    if (SUCCESS_STATES.has(status)) {
      const videoUrl = extractVideoUrl(task);
      if (videoUrl) return { taskId, status: 'succeeded', videoUrl };
      return { taskId, status: 'failed', error: '上游报告成功但没有返回视频地址，可能是渠道问题；用 video_status 复查，不要盲目重发。' };
    }
    if (FAILED_STATES.has(status)) {
      const detail = findKey(task, ['error', 'fail_reason', 'message', 'detail']);
      return { taskId, status: CANCEL_STATES.has(status) ? 'cancelled' : 'failed', error: (typeof detail === 'string' ? detail : JSON.stringify(detail ?? task)).slice(0, 300) };
    }
    if (Date.now() > deadline) return { taskId, status: 'timeout', error: `等待超过 ${Math.round(config.maxWaitMs / 1000)} 秒仍未完成，任务可能仍在生成。` };
    await sleep(config.pollIntervalMs);
  }
}

/* ---------------- 双方案估价（直接复用 Harness 版 video-estimate 的价目） ---------------- */

const RATES = [
  ['doubao-seedance-2-0-mini', [23, 14]],
  ['doubao-seedance-2-0-fast', [37, 22]],
  ['doubao-seedance-2-0', [46, 28]],
  ['doubao-seedance-2-5', [70, 42]],
];
const PRICE_DATE = '2026-11-01';

export function compareVideoCosts(config, args) {
  const duration = Number(args?.duration);
  if (!Number.isInteger(duration) || duration < MIN_SECONDS || duration > MAX_TOTAL_SECONDS) throw new Error(`目标时长须为 ${MIN_SECONDS}–${MAX_TOTAL_SECONDS} 秒整数。`);
  const resolution = String(args?.resolution ?? '').toLowerCase();
  if (!['480p', '720p'].includes(resolution)) throw new Error('请先由用户确认 480P 或 720P，再试算。');
  const ratio = args?.ratio ?? config.ratio;
  if (!['16:9', '9:16'].includes(ratio)) throw new Error('当前仅有 16:9 和 9:16 的像素计费依据，其他画幅需核对实际宽高后试算。');
  const model = config.model;
  const rates = RATES.find(([prefix]) => model.startsWith(prefix));
  if (!rates) throw new Error(`尚无 ${model} 的可靠价目，不能套用其他模型报价。`);
  const planned = resolvePlan(config, duration);
  if (planned.total !== duration) throw new Error('该时长超出当前分段方案能力，请先调整分段计划。');
  const groupRatio = Number(args?.groupRatio ?? config.groupRatio ?? 1);
  if (!Number.isFinite(groupRatio) || groupRatio < 0 || groupRatio > 10) throw new Error('分组倍率须为 0–10 的有效数字。');

  const calculate = (id, plan, price, multiplier) => {
    const pixels = resolution === '720p' ? [1280, 720] : id.startsWith('doubao-seedance-2-5') ? [854, 480] : [864, 496];
    const dimensions = ratio === '9:16' ? [...pixels].reverse() : pixels;
    const segments = plan.map((step, index) => {
      const inputSeconds = index ? plan[index - 1].seconds : 0;
      const tokens = (inputSeconds + step.seconds) * pixels[0] * pixels[1] * 24 / 1024;
      const rateCnyPerMillion = price[inputSeconds ? 1 : 0] * multiplier;
      return { index: index + 1, kind: step.kind, seconds: step.seconds, inputSeconds, billingMode: inputSeconds ? 'with_video_input' : 'without_video_input', tokens, rateCnyPerMillion, cny: tokens * rateCnyPerMillion / 1e6 };
    });
    return { model: id, dimensions, groupRatio: multiplier, segments, cny: Math.round(segments.reduce((sum, item) => sum + item.cny, 0) * 10000) / 10000 };
  };

  return {
    duration, resolution, ratio, fps: 24, priceDate: PRICE_DATE, currency: 'CNY', estimateType: '基础公式估价',
    official: calculate('doubao-seedance-2-5', planVideoSegments(duration, 30, 30), RATES.find(([p]) => 'doubao-seedance-2-5'.startsWith(p))[1], 1),
    plugin: calculate(model, planned.plan, rates[1], groupRatio),
    pluginChannel: 'MetaOnticVideo 中转制作方案',
    notes: [
      '这是视频 API 基础公式估价，非固定报价；含视频输入的最低用量补足尚未计入，实际以渠道账单为准。',
      '续拍输入按上一段完整视频时长计入，不按累计成片输入；参考图片不等同参考视频，不使用含视频单价。',
      '不含图片生成或转换、重试、独立配音及其他额外调用；本地合并不产生视频模型调用费。',
      '火山官方方案按 Seedance 2.5 的实际秒数排段：单段上限 30 秒，不足 30 秒不凑整。',
    ],
  };
}

function renderEstimate(value) {
  const detail = (name, item) => item.segments.map((s) => `${name}第${s.index}段：${s.inputSeconds ? '有视频输入' : '无视频输入'}；输入${s.inputSeconds}秒 + 输出${s.seconds}秒；单价¥${s.rateCnyPerMillion}/百万token；约¥${s.cny.toFixed(4)}`);
  const line = (name, item) => `${name}：约¥${item.cny.toFixed(2)}；${item.model}；${item.segments.map((s) => s.seconds).join('+')}秒；倍率${item.groupRatio}`;
  return [
    `${value.duration}秒 / ${value.resolution.toUpperCase()} / ${value.ratio}（${value.estimateType}）`,
    line('火山官方方案', value.official),
    line('MetaOnticVideo插件方案', value.plugin),
    ...detail('火山官方', value.official),
    ...detail('插件', value.plugin),
    `价格核对日期：${value.priceDate}`,
    ...value.notes,
  ].join('\n');
}

/* ---------------- 工具定义 ---------------- */

const TOOLS = [
  ...SETTINGS_TOOLS,
  {
    name: 'video_config',
    description: '只读核对当前 MetaOnticVideo 配置（接入地址、模型、Key 是否已配置）。配置改动只在本机配置文件或环境变量里做，本工具不写入、也不返回 Key 内容。',
    inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['get'], description: '只支持 get。' } } },
    async run() {
      const config = await loadConfig();
      return [
        `配置文件：${config.configPath}`,
        `接入地址：${config.baseUrl}`,
        `创建任务路径：${config.submitPath}`,
        `查询任务路径：${config.queryPath}`,
        `模型：${config.model}（单段上限 ${modelMaxSeconds(config)} 秒）`,
        `画幅：${config.ratio}`,
        `音频：${config.generateAudio ? '生成' : '不生成'}；水印：${config.watermark ? '开' : '关'}`,
        `轮询：每 ${config.pollIntervalMs} ms，最长等待 ${Math.round(config.maxWaitMs / 1000)} 秒`,
        `API Key：${config.apiKey ? '已配置' : '未配置'}`,
        `环境变量：METAONTIC_VIDEO_API_KEY / METAONTIC_VIDEO_BASE_URL / METAONTIC_VIDEO_MODEL / METAONTIC_VIDEO_CONFIG`,
      ].join('\n');
    },
  },
  {
    name: 'video_estimate',
    description: '脚本审核前必须调用的只读双方案费用试算：火山官方方案与当前 MetaOnticVideo 插件方案。duration 为完整目标时长，resolution 须用户已确认。不生成视频、不扣费、不查余额。未知模型或画幅会拒绝猜价。',
    inputSchema: {
      type: 'object',
      properties: {
        duration: { type: 'integer', minimum: 4, maximum: MAX_TOTAL_SECONDS, description: '当前完整脚本的目标总时长。' },
        resolution: { type: 'string', enum: ['480p', '720p'], description: '用户已确认的视频清晰度。' },
        ratio: { type: 'string', enum: ['16:9', '9:16'], description: '脚本画幅，其他画幅暂不可靠试算。' },
        groupRatio: { type: 'number', minimum: 0, maximum: 10, description: '仅在已核对 Key 分组权限和实际倍率时传入；不得为了显示低价假设。' },
      },
      required: ['duration', 'resolution'],
    },
    async run(args) {
      return renderEstimate(compareVideoCosts(await loadConfig(), args));
    },
  },
  ...projectTools, ...imageTools,
  {
    name: 'video_status',
    description: '按任务 ID 查询已提交的视频任务。查询失败不等于没有生成，不要重复提交新任务。wait=true 时按配置继续轮询到完成。',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'video_generate 返回的任务 ID。' },
        wait: { type: 'boolean', description: '默认 false 只查一次；true 则轮询到完成。' },
      },
      required: ['taskId'],
    },
    async run(args) {
      const config = await loadConfig();
      assertConfigured(config);
      const taskId = String(args.taskId ?? '').trim();
      if (!taskId) throw new Error('taskId 不能为空。');
      if (args.wait === true) {
        const result = await waitForCompletion(config, taskId);
        return [`任务 ID：${taskId}`, `状态：${result.status}`, result.videoUrl ? `视频地址：${result.videoUrl}` : `说明：${result.error || '尚未完成'}`].join('\n');
      }
      const task = await relayRequest(config, resolveQueryPath(config, taskId));
      const status = extractStatus(task) || 'unknown';
      const videoUrl = extractVideoUrl(task);
      const lines = [`任务 ID：${taskId}`, `状态：${status}`];
      if (videoUrl) lines.push(`视频地址：${videoUrl}`);
      if (FAILED_STATES.has(status)) {
        const detail = findKey(task, ['error', 'fail_reason', 'message', 'detail']);
        lines.push(`失败原因：${(typeof detail === 'string' ? detail : JSON.stringify(detail ?? task)).slice(0, 300)}`);
      }
      lines.push('原始响应：' + JSON.stringify(task).slice(0, 800));
      return lines.join('\n');
    },
  },
];

/* ---------------- MCP stdio 服务 ---------------- */

function textResult(text, isError = false) {
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}

export async function handle(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string'
    || (Object.hasOwn(message, 'id') && message.id !== null && typeof message.id !== 'string' && typeof message.id !== 'number')) {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: '无效的 JSON-RPC 请求。' } };
  }
  const { id, method, params } = message;
  // JSON-RPC 通知不产生响应，也不执行可能扣费的工具调用。
  if (!Object.hasOwn(message, 'id')) return null;
  if (method === 'initialize') {
    return { jsonrpc: '2.0', id, result: { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: { listChanged: false }, resources: {}, extensions: { 'io.modelcontextprotocol/ui': {} } }, serverInfo: { name: SERVER_NAME, version: SERVER_VERSION } } };
  }
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return null;
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
  if (method === 'resources/list') {
    return { jsonrpc: '2.0', id, result: { resources: [{ uri: SETTINGS_URI, name: 'MetaOnticVideo 设置', mimeType: UI_MIME }] } };
  }
  if (method === 'resources/read') {
    if (params?.uri !== SETTINGS_URI) return { jsonrpc: '2.0', id, error: { code: -32602, message: '未知设置资源。' } };
    return { jsonrpc: '2.0', id, result: await readSettingsResource() };
  }
  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: TOOLS.map(({ run, ...definition }) => definition) } };
  }
  if (method === 'tools/call') {
    if (!params || typeof params.name !== 'string' || (params.arguments !== undefined && (!params.arguments || typeof params.arguments !== 'object' || Array.isArray(params.arguments)))) {
      return { jsonrpc: '2.0', id, error: { code: -32602, message: '工具参数须为对象，并提供工具名称。' } };
    }
    const tool = TOOLS.find((item) => item.name === params.name);
    if (!tool) return { jsonrpc: '2.0', id, result: textResult(`未知工具：${params?.name}`, true) };
    try {
      const value = await tool.run(params?.arguments ?? {});
      return { jsonrpc: '2.0', id, result: typeof value === 'string' ? textResult(value) : value };
    } catch (error) {
      return { jsonrpc: '2.0', id, result: textResult(error?.message || String(error), true) };
    }
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `不支持的方法：${method}` } };
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--check')) {
    const config = await loadConfig();
    const state = (key) => (config.apiKey ? '已配置' : '未配置');
    console.log(`${SERVER_NAME} MCP 服务 ${SERVER_VERSION}`);
    console.log(`Node：${process.version}（需要 >= 20）`);
    console.log(`配置文件：${config.configPath}`);
    console.log(`API Key：${state('apiKey')}`);
    console.log(`接入地址：${config.baseUrl}`);
    console.log(`模型：${config.model}（单段上限 ${modelMaxSeconds(config)} 秒）`);
    console.log(`工具：${TOOLS.map((tool) => tool.name).join(', ')}`);
    return;
  }
  const rl = createInterface({ input: process.stdin, terminal: false });
  rl.on('line', async (line) => {
    const text = line.trim();
    if (!text) return;
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON 解析失败。' } });
      return;
    }
    try {
      const response = await handle(message);
      if (response) send(response);
    } catch (error) {
      send({ jsonrpc: '2.0', id: message?.id ?? null, error: { code: -32603, message: error?.message || String(error) } });
    }
  });
  // stdin 结束后让已接受的异步请求自然完成，避免截断响应。
}

/** 只有作为入口执行时启动 stdio 服务；被导入时不接管 stdin，方便验证脚本直接调用上面的函数。 */
const isEntry = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (isEntry) main().catch((error) => {
  process.stderr.write(`metaontic-video MCP 启动失败：${error?.message || error}\n`);
  process.exit(1);
});
