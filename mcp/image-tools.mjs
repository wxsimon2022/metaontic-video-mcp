import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';

const sizes = {
  '1:1': ['1024x1024','2048x2048'], '4:3': ['1152x864','2368x1776'],
  '3:2': ['1248x832','2496x1664'], '16:9': ['1424x800','2816x1584'],
  '3:4': ['864x1152','1776x2368'], '2:3': ['832x1248','1664x2496'],
  '9:16': ['800x1424','1584x2816'],
};
const models = ['doubao-seedream-5-0-pro-260628', 'doubao-seedream-5-5-261028'];
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const idField = { type:'string', pattern:'^[a-f0-9]{64}$' };
const confirmation = { type:'boolean', const:true };
const imageLimit = 24 * 1024 * 1024;

async function save(file, state) {
  const tmp = file + '.' + randomUUID();
  try {
    await writeFile(tmp, JSON.stringify(state), { mode:0o600, flag:'wx' });
    await rename(tmp, file);
  } finally { await unlink(tmp).catch(() => {}); }
}

function show(state) {
  const { body, channel, ...data } = state;
  const result = { ...data, model:body.model, size:body.size, prompt:body.prompt,
    hasReference:!!body.image, billing:'每次生成一张，预览和高清分别收费，价格以渠道为准。' };
  return { structuredContent:result, content:[{ type:'text', text:JSON.stringify(result) }] };
}

async function run(name, args) {
  const { loadConfig, relayRequest, normalizeImage, extractStatus } = await import('./metaontic-video-server.mjs');
  const config = await loadConfig();
  config.apiKey = process.env.METAONTIC_IMAGE_API_KEY || config.apiKey;
  config.baseUrl = (process.env.METAONTIC_IMAGE_BASE_URL || config.baseUrl).replace(/\/+$/, '');
  if (process.env.METAONTIC_IMAGE_BASE_URL && !process.env.METAONTIC_IMAGE_API_KEY) throw new Error('独立图片渠道需要独立图片密钥。');
  if (!config.apiKey) throw new Error('请先配置图片渠道或共享 API 密钥。');
  const channel = digest([config.baseUrl, config.apiKey]);
  const root = path.join(path.dirname(config.configPath), 'image-tasks');
  await mkdir(root, { recursive:true, mode:0o700 });
  const file = id => path.join(root, id + '.json');
  async function read(id) {
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw new Error('图片记录编号无效。');
    const record = JSON.parse(await readFile(file(id), 'utf8'));
    if (record.channel !== channel || digest([channel, record.body, record.parent]) !== id) throw new Error('图片渠道或请求已改变。');
    return record;
  }
  if (name === 'image_prepare' || name === 'image_hd_prepare') {
    const high = name === 'image_hd_prepare';
    const parent = high ? await read(args.previewId) : null;
    if (high && (parent.quality !== 'preview' || parent.status !== 'succeeded')) throw new Error('先完成并展示预览。');
    const ratio = parent?.ratio ?? args.ratio;
    const prompt = parent?.body.prompt ?? args.prompt;
    const model = parent?.body.model ?? args.model ?? models[0];
    if (!models.includes(model) || typeof ratio !== 'string' || !Object.hasOwn(sizes, ratio)
      || typeof prompt !== 'string' || !prompt.trim() || prompt.length > 5000) throw new Error('请核对图片模型、画幅和 1–5000 字提示词。');
    const reference = parent?.imageUrl ?? args.image;
    const body = { model, prompt:prompt.trim(), size:sizes[ratio][Number(high)], n:1, response_format:'url', watermark:false };
    if (reference !== undefined) {
      if (typeof reference !== 'string') throw new Error('只支持一张参考图。');
      const url = await normalizeImage(reference, '参考图');
      if (!/^https?:\/\//i.test(url) && !/^data:image\/(png|jpeg|webp);base64,/i.test(url)) throw new Error('参考图格式不支持。');
      if (url.length > imageLimit * 4 / 3 + 64) throw new Error('参考图超过 24 MB。');
      body.image = [url];
    }
    if (args.seed !== undefined) {
      if (!Number.isSafeInteger(args.seed)) throw new Error('seed 必须是整数。');
      body.seed = args.seed;
    }
    const parentId = parent?.id ?? null;
    const id = digest([channel, body, parentId]);
    const state = { id, channel, parent:parentId, body, ratio, quality:high ? 'high' : 'preview', status:'prepared' };
    try { await writeFile(file(id), JSON.stringify(state), { flag:'wx', mode:0o600 }); }
    catch (e) { if (e.code !== 'EEXIST') throw e; return show(await read(id)); }
    return show(state);
  }
  const { id } = args;
  const state = await read(id);
  const prefix = (/\/v1$/i.test(config.baseUrl) ? '' : '/v1') + '/tasks/';
  if (name === 'image_generate') {
    if (args.confirmed !== true) throw new Error('需要用户明确确认本次费用。');
    if (state.status !== 'prepared') return show(state);
    // 永久保留提交标记，进程在 POST 前后中断也不自动重发。
    await writeFile(file(id) + '.submitted', String(Date.now()), { flag:'wx', mode:0o600 });
    state.status = 'submission_unknown';
    await save(file(id), state);
    try {
      const data = await relayRequest(config, prefix + 'doubao', { method:'POST', body:state.body });
      const taskId = String(data?.task_id ?? data?.id ?? '').trim();
      if (!taskId) return show(state);
      state.taskId = taskId;
      state.status = 'submitted';
    } catch { return show(state); }
  } else if (name === 'image_attach_task') {
    if (state.status !== 'submission_unknown' || args.confirmed !== true || typeof args.taskId !== 'string' || !args.taskId.trim()) throw new Error('仅可关联已核实的未知提交。');
    state.taskId = args.taskId.trim();
    state.status = 'submitted';
  } else if (state.status === 'submitted') {
    const endpoint = prefix + encodeURIComponent(state.taskId);
    const status = extractStatus(await relayRequest(config, endpoint));
    if (['failed','failure','error','canceled','cancelled','expired'].includes(status)) state.status = 'failed';
    else if (['success','completed','succeeded','done','finished','complete'].includes(status)) {
      const data = await relayRequest(config, endpoint + '/artifacts');
      const artifact = data.artifacts?.find(a => /image/i.test(a.type) && /^https?:\/\//i.test(a.content_url));
      if (!artifact) throw new Error('图片尚未取回，请继续查询原任务。');
      state.imageUrl = artifact.content_url;
      state.status = 'succeeded';
    } else return show(state);
  } else return show(state);
  await save(file(id), state);
  return show(state);
}

function tool(name, description, properties, required = Object.keys(properties)) {
  return { name, description, inputSchema:{ type:'object', properties, required, additionalProperties:false },
    run(args) {
      if (Object.keys(args).some(key => !Object.hasOwn(properties, key)) || required.some(key => !Object.hasOwn(args, key))) throw new Error('图片参数缺失或包含未知字段。');
      return run(name, args);
    } };
}
export const imageTools = [
  tool('image_prepare', '准备约 1K 文生图或单图修改，不收费。同参数复用记录，重新创作请更换 seed。', {
    prompt:{ type:'string', minLength:1, maxLength:5000 }, ratio:{ type:'string', enum:Object.keys(sizes) },
    image:{ type:'string' }, model:{ type:'string', enum:models }, seed:{ type:'integer' },
  }, ['prompt','ratio']),
  tool('image_hd_prepare', '用户看过并认可预览后，以预览为参考准备约 2K 版本，需另行确认费用。', { previewId:idField }),
  tool('image_generate', '付费提交一张图片。用户明确同意当前版本的费用后才可调用。结果不明严禁重发。', { id:idField, confirmed:confirmation }),
  tool('image_status', '查询原记录，完成后返回图片 URL，不重新提交。', { id:idField }),
  tool('image_attach_task', '仅在渠道核实原任务编号并获用户确认后恢复未知提交。', { id:idField, taskId:{ type:'string' }, confirmed:confirmation }),
];
