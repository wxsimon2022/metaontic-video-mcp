import { readFile, writeFile, mkdir, rename, open, unlink } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { loadConfig, resolvePlan, compareVideoCosts, buildGenerationBody, createTask, relayRequest, resolveQueryPath, extractStatus, extractVideoUrl, findKey } from '../mcp/metaontic-video-server.mjs';
import { deliverProject } from './media.mjs';

const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const succeeded = new Set(['succeeded', 'success', 'completed', 'complete', 'done', 'finished']);
const failed = new Set(['failed', 'failure', 'error', 'cancelled', 'canceled', 'expired']);
const connection = (c) => ({ baseUrl: c.baseUrl, model: c.model, submitPath: c.submitPath, queryPath: c.queryPath, credentialHash: hash(c.apiKey) });
const publicProject = (p) => {
  const { credentialHash, ...channel } = p.connection;
  return { ...p, connection: channel, segments: p.segments.map(({ body, ...segment }) => segment) };
};
const requireYes = (args) => { if (args.confirmed !== true) throw new Error('需要用户明确确认；未答、取消与超时不算同意。'); };

async function atomicWrite(file, value) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, file);
  } finally { await unlink(tmp).catch(() => {}); }
}

/** 一次命令只推进一个明确阶段，所有生成任务先落盘后提交。 */
export async function runProject(action, args, services = {}) {
  if (typeof args.projectDir !== 'string' || !args.projectDir.trim()) throw new Error('需要 projectDir 项目目录。');
  const dir = path.resolve(args.projectDir);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'project.json');
  const lockPath = path.join(dir, '.project.lock');
  let lock;
  try { lock = await open(lockPath, 'wx', 0o600); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error('项目正在被另一个命令使用，或上次进程异常退出。不要重提任务；先确认没有运行中的命令，再处理 .project.lock。');
  }
  try {
    await lock.writeFile(String(process.pid));
    let p;
    try { p = JSON.parse(await readFile(file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const save = async () => { p.updatedAt = new Date().toISOString(); await atomicWrite(file, p); };
    if (action === 'get') {
      if (!p) throw new Error('项目尚未准备。');
      return publicProject(p);
    }
    if (action === 'deliver') {
      if (!p?.segments.length || p.segments.some((s) => s.status !== 'succeeded')) throw new Error('所有计划段生成成功后才能交付；先查询原任务。');
      try {
        p.delivery = await (services.deliver || deliverProject)(p, dir);
        p.status = 'completed';
        delete p.deliveryError;
      } catch (error) {
        p.status = 'delivery_pending'; p.deliveryError = error.message;
      }
      await save();
      return publicProject(p);
    }
    const config = await (services.loadConfig || loadConfig)();
    if (action === 'prepare') {
      if (p?.segments.some((s) => s.taskId || s.status === 'submission_unknown')) throw new Error('项目已有提交记录，不能覆盖。请查询原任务，改稿另建项目目录。');
      const scriptPath = path.resolve(dir, args.scriptPath || 'script.md');
      const script = await readFile(scriptPath, 'utf8');
      if (!script.trim()) throw new Error('完整脚本不能为空。');
      const { plan } = resolvePlan(config, args.duration);
      if (plan.length > 1 && args.lastFrameUrl) throw new Error('多段项目暂不支持指定尾帧。');
      const estimate = compareVideoCosts(config, args);
      if (!Array.isArray(args.segmentPrompts) || args.segmentPrompts.length !== plan.length || args.segmentPrompts.some((s) => typeof s !== 'string' || !s.trim())) throw new Error(`请提供 ${plan.length} 条已审核的逐段提示词。`);
      const bodies = [];
      for (const [index, step] of plan.entries()) {
        const { body } = await buildGenerationBody(config, { ...args, duration: step.seconds, prompt: args.segmentPrompts[index] });
        if (index) {
          body.ratio = args.ratio || config.ratio;
          body.content[0].text = `延续视频1结尾，生成接下来${step.seconds}秒的新内容；只输出本段，不重演已有片段。保持人物、动作与声音连续。\n${args.segmentPrompts[index]}`;
          // 初始首帧在续拍中只约束人物，不强制回到首帧构图。
          body.content = body.content.filter((item) => item.role !== 'last_frame').map((item) => item.role === 'first_frame' ? { ...item, role: 'reference_image' } : item);
        }
        bodies.push(body);
      }
      p = {
        schema: 1, projectDir: dir, scriptPath, scriptHash: hash(script), connection: connection(config),
        status: 'draft', createdAt: new Date().toISOString(), duration: args.duration,
        resolution: args.resolution, ratio: args.ratio || config.ratio, estimate,
        reviewHash: hash({ script, bodies, estimate }), reviewed: false, productionApprovedFor: null,
        segments: plan.map((step, i) => ({ ...step, index: i + 1, body: bodies[i], status: 'planned', accepted: false })),
      };
      await save();
      return publicProject(p);
    }
    if (!p) throw new Error('先 prepare 项目、展示完整脚本与费用并审核。');
    const script = await readFile(p.scriptPath, 'utf8');
    if (hash(script) !== p.scriptHash && !['query', 'attach_task'].includes(action)) throw new Error('脚本已修改，原审核失效；未提交项目重新 prepare，已提交项目保留原任务并另建改稿项目。');
    if (hash(connection(config)) !== hash(p.connection)) throw new Error('模型、渠道或密钥已变化。请恢复原配置处理已有任务，不会换渠道重提。');
    if (['approve_script', 'approve_production', 'submit'].includes(action)) {
      const bodies = p.segments.map(({ body, index }) => {
        if (index === 1) return body;
        return { ...body, content: body.content.filter(item => item.role !== 'reference_video') };
      });
      if (hash({ script, bodies, estimate: p.estimate }) !== p.reviewHash) throw new Error('项目请求内容已改变，审核失效。');
    }
    if (action === 'approve_script') {
      if (p.status !== 'draft') throw new Error('当前阶段不能重复审核脚本。');
      requireYes(args);
      if (args.reviewHash !== p.reviewHash) throw new Error('审核版本不匹配，请展示当前完整脚本与费用后重审。');
      p.reviewed = true; p.status = 'reviewed';
      await save(); return publicProject(p);
    }
    if (action === 'accept_segment') {
      requireYes(args);
      const segment = p.segments.find((s) => s.index === args.index);
      if (!segment || segment.status !== 'succeeded' || segment.taskId !== args.taskId) throw new Error('只能确认已展示的成功分段，需匹配段号和任务 ID。');
      segment.accepted = true;
      await save(); return publicProject(p);
    }
    const next = p.segments.find((s) => s.status === 'planned');
    if (action === 'approve_production') {
      requireYes(args);
      if (!p.reviewed || args.reviewHash !== p.reviewHash) throw new Error('先审核当前版本完整脚本。');
      if (!next || p.segments.some((s) => s.status !== 'planned' && s.status !== 'succeeded')) throw new Error('已有任务未完成或提交结果不明，先查询原任务。');
      if (p.segments.some((s) => s.index < next.index && !s.accepted)) throw new Error('先展示上一段视频并取得分段预览确认。');
      if (args.index !== next.index) throw new Error('制作确认的段号不匹配。');
      p.productionApprovedFor = next.index;
      await save(); return publicProject(p);
    }
    if (action === 'submit') {
      if (args.index !== undefined && args.index !== next?.index) throw new Error('提交段号不匹配。');
      if (args.reviewHash !== undefined && args.reviewHash !== p.reviewHash) throw new Error('审核版本不匹配。');
      if (!config.apiKey) throw new Error('尚未配置 API 密钥。');
      if (!p.reviewed || !next || p.productionApprovedFor !== next.index) throw new Error('本段尚未通过脚本审核与制作费用确认。');
      if (p.segments.some((s) => s.status !== 'planned' && s.status !== 'succeeded')) throw new Error('已有任务未完成，不重复提交。');
      if (next.index > 1) {
        const prev = p.segments[next.index - 2];
        if (!prev.accepted || !prev.videoUrl) throw new Error('先预览确认上一段。');
        next.body.content.push({ type: 'video_url', role: 'reference_video', video_url: { url: prev.videoUrl } });
      }
      p.productionApprovedFor = null;
      next.status = 'submission_unknown'; p.status = 'submission_unknown';
      next.submittedAt = new Date().toISOString();
      await save(); // 任何 POST 结果不明都保持锁定，不能自动重发。
      try {
        next.taskId = await (services.createTask || createTask)(config, next.body);
        next.status = 'submitted'; p.status = 'running';
      } catch (error) { next.error = error.message; }
      await save(); return publicProject(p);
    }
    if (action === 'attach_task') {
      requireYes(args);
      const segment = p.segments.find((s) => s.index === args.index);
      if (!segment || segment.status !== 'submission_unknown' || typeof args.taskId !== 'string' || !args.taskId.trim()) throw new Error('仅允许为提交结果不明的段关联经原渠道核对的任务 ID。');
      segment.taskId = args.taskId.trim(); segment.status = 'submitted'; delete segment.error;
      p.status = 'running'; await save(); return publicProject(p);
    }
    if (action === 'query') {
      const segment = p.segments.find((s) => s.taskId && s.status !== 'succeeded' && !failed.has(s.status));
      if (!segment) return publicProject(p);
      try {
        const task = await (services.request || relayRequest)(config, resolveQueryPath(config, segment.taskId));
        const status = extractStatus(task) || 'unknown';
        if (succeeded.has(status)) {
          const url = extractVideoUrl(task);
          if (!url) throw new Error('上游报告成功但没有视频链接，继续查原任务，不重新提交。');
          segment.status = 'succeeded'; segment.videoUrl = url; delete segment.error;
          p.status = p.segments.every((s) => s.status === 'succeeded') ? 'generated' : 'paused';
        } else if (failed.has(status)) {
          segment.status = status; segment.error = JSON.stringify(findKey(task, ['error', 'fail_reason', 'message']) || status);
          p.status = 'failed';
        } else { segment.upstreamStatus = status; }
        delete segment.queryError;
      } catch (error) { segment.queryError = error.message; }
      await save(); return publicProject(p);
    }
    throw new Error(`未知项目操作：${action}`);
  } finally { await lock.close(); await unlink(lockPath); }
}
