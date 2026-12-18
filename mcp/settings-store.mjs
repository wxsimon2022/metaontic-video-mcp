import { readFile, writeFile, mkdir, rename, unlink, open } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const environment = {
  apiKey: ['METAONTIC_VIDEO_API_KEY', 'NEWAPI_VIDEO_API_KEY'],
  baseUrl: ['METAONTIC_VIDEO_BASE_URL', 'NEWAPI_VIDEO_BASE_URL', 'NEWAPI_BASE_URL'],
  model: ['METAONTIC_VIDEO_MODEL', 'NEWAPI_VIDEO_MODEL'],
};
const editable = ['baseUrl', 'model', 'ratio', 'generateAudio', 'watermark'];
const revision = (text) => createHash('sha256').update(text).digest('hex');
const load = async () => (await import('./metaontic-video-server.mjs')).loadConfig();
async function readConfigFile(file) {
  let raw;
  try { raw = await readFile(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return { file: {}, raw: '' }; throw new Error('配置文件无法读取，请检查本机文件权限。'); }
  let value;
  try { value = JSON.parse(raw); } catch { throw new Error('现有配置不是有效 JSON，已保留原文件，请先检查配置文件格式。'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('现有配置必须是 JSON 对象，已保留原文件。');
  return { file: value, raw };
}
function lockedFields() {
  return Object.fromEntries(Object.entries(environment).map(([key, names]) => [key, names.find((name) => process.env[name]?.trim()) || null]));
}

export async function readSettings() {
  let config;
  try { config = await load(); } catch { throw new Error('配置读取失败，请核对本机配置格式与文件权限；未返回原始内容。'); }
  const { raw } = await readConfigFile(config.configPath);
  return {
    configPath: config.configPath, revision: revision(raw), apiKeyConfigured: Boolean(config.apiKey),
    baseUrl: config.baseUrl, model: config.model, ratio: config.ratio,
    generateAudio: config.generateAudio, watermark: config.watermark, locked: lockedFields(),
  };
}

export function validateBaseUrl(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('请填写接入地址。');
  let url;
  try { url = new URL(value.trim()); } catch { throw new Error('接入地址不是有效 URL。'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('接入地址须使用 HTTPS；本机调试可用 HTTP。');
  if (url.username || url.password || url.search || url.hash) throw new Error('接入地址不能包含账号、密码、查询参数或片段。');
  // 视频提交路径由服务配置提供，设置页只接受站点地址，避免重复拼接 /v1。
  if (url.pathname !== '/') throw new Error('请填写站点地址，不包含 /v1 或其他 API 路径。');
  return url.origin;
}

export async function saveSettings(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('设置参数须为对象。');
  if (Object.keys(args).some((key) => ![...editable, 'apiKey', 'clearApiKey', 'revision'].includes(key))) throw new Error('包含不支持的设置字段。');
  const current = await readSettings();
  if (typeof args.revision !== 'string' || args.revision !== current.revision) throw new Error('配置已变化，请刷新设置页后再保存。');
  const patch = {};
  for (const key of editable) if (Object.hasOwn(args, key)) patch[key] = args[key];
  if (Object.hasOwn(patch, 'baseUrl')) patch.baseUrl = validateBaseUrl(patch.baseUrl);
  if (Object.hasOwn(patch, 'model') && (typeof patch.model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(patch.model))) throw new Error('请填写有效模型标识。');
  if (Object.hasOwn(patch, 'ratio') && !['9:16', '16:9'].includes(patch.ratio)) throw new Error('画幅仅支持9:16或16:9。');
  for (const key of ['generateAudio', 'watermark', 'clearApiKey']) if (Object.hasOwn(args, key) && typeof args[key] !== 'boolean') throw new Error(`${key} 必须是布尔值。`);
  if (args.apiKey !== undefined && (typeof args.apiKey !== 'string' || args.apiKey.length > 4096 || /[\r\n\0]/.test(args.apiKey))) throw new Error('API 密钥格式无效。');
  const key = args.apiKey?.trim();
  if (key && args.clearApiKey) throw new Error('不能同时填写新密钥并清除密钥。');
  for (const field of ['baseUrl', 'model']) if (current.locked[field] && Object.hasOwn(patch, field) && patch[field] !== current[field]) throw new Error(`${field} 由环境变量控制，请先修改对应环境变量。`);
  if (current.locked.apiKey && (key || args.clearApiKey)) throw new Error('API 密钥由环境变量控制，请先修改对应环境变量。');
  await mkdir(path.dirname(current.configPath), { recursive: true, mode: 0o700 });
  const lockPath = current.configPath + '.settings.lock';
  let lock;
  try { lock = await open(lockPath, 'wx', 0o600); }
  catch (error) { if (error.code === 'EEXIST') throw new Error('另一个设置页正在保存，请稍后刷新重试。'); throw new Error('配置目录不可写，未修改原配置。'); }
  const tmp = `${current.configPath}.${randomUUID()}.tmp`;
  try {
    const { file, raw } = await readConfigFile(current.configPath);
    if (revision(raw) !== args.revision) throw new Error('配置已变化，请刷新设置页后再保存。');
    Object.assign(file, patch);
    if (key) file.apiKey = key;
    if (args.clearApiKey) delete file.apiKey;
    await writeFile(tmp, JSON.stringify(file, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, current.configPath);
  } finally { await unlink(tmp).catch(() => {}); await lock.close(); await unlink(lockPath); }
  return readSettings();
}

export async function checkConnection({ fetcher = fetch } = {}) {
  let config;
  try { config = await load(); } catch { throw new Error('请先修正配置格式。'); }
  if (!config.apiKey) return { ok: false, message: '尚未配置 API 密钥，请先填写并保存。' };
  const baseUrl = validateBaseUrl(config.baseUrl);
  let response;
  try {
    response = await fetcher(`${baseUrl}/v1/models`, {
      headers: { Authorization: `Bearer ${config.apiKey}` },
      signal: AbortSignal.timeout(12000), redirect: 'error',
    });
  } catch { return { ok: false, message: '连接失败或超时，请检查接入地址、网络和代理；没有发起视频生成。' }; }
  if (response.status === 401 || response.status === 403) return { ok: false, message: '接口拒绝访问，请检查 API 密钥与渠道权限。' };
  if (response.status === 404 || response.status === 405) return { ok: false, message: '此渠道不支持模型列表检查，无法据此确认连接；没有发起视频生成。' };
  if (!response.ok) return { ok: false, message: `接口返回 HTTP ${response.status}，请核对渠道状态。` };
  let payload;
  try { payload = await response.json(); } catch { return { ok: false, message: '接口未返回有效 JSON，请检查接入地址。' }; }
  if (!Array.isArray(payload?.data)) return { ok: false, message: '接口响应不是标准模型列表，暂不能确认模型权限。' };
  const models = payload.data.map((item) => item?.id).filter((id) => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(id)).slice(0, 500);
  const available = models.includes(config.model);
  return { ok: available, models, message: available ? '连接成功，模型列表包含当前模型。未调用生成接口，实际生成权限以渠道响应为准。' : '接口可访问，但模型列表中没有当前模型，请核对模型标识与权限。' };
}
