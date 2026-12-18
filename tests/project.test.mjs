import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { handle, resolvePlan } from '../mcp/metaontic-video-server.mjs';

test('两种模型 4–300 秒均不裁短或产生过短尾段', () => {
  for (const model of ['doubao-seedance-2-0-mini-260615', 'doubao-seedance-2-5']) {
    for (let n = 4; n <= 300; n++) {
      const { plan, singleMax } = resolvePlan({ model }, n);
      assert.equal(plan.reduce((sum, part) => sum + part.seconds, 0), n);
      assert.ok(plan.every(s => s.seconds >= 4 && s.seconds <= singleMax));
    }
  }
});

test('MCP 60 秒项目：审核、续拍、未知提交恢复、防重与混合音轨交付', async t => {
  const projectDir = await mkdtemp(path.join(os.tmpdir(), '制作 test-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  process.env.METAONTIC_VIDEO_CONFIG = path.join(projectDir, 'test-config.json');
  process.env.METAONTIC_VIDEO_API_KEY = 'fake-only';
  process.env.METAONTIC_VIDEO_MODEL = 'doubao-seedance-2-0-mini-260615';
  await writeFile(path.join(projectDir, 'script.md'), '四个镜头');
  const clips = [];
  for (const audio of [false, true]) {
    const file = path.join(projectDir, String(audio) + '.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=128x72:r=24',
      ...(audio ? ['-f', 'lavfi', '-i', 'sine=frequency=440'] : []), '-t', '15', '-c:v', 'libx264', file]);
    clips.push(await readFile(file));
  }
  const posts = [];
  let downloads = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (init.method === 'POST') {
      posts.push(JSON.parse(init.body));
      if (posts.length === 2) throw new Error('lost response');
      return Response.json({ id: 'job' + posts.length });
    }
    if (String(url).startsWith('https://mock.invalid/')) return new Response(clips[downloads++ % 2]);
    return Response.json({ status: 'succeeded', video_url: 'https://mock.invalid/' + posts.length + '.mp4' });
  });
  async function call(name, args = {}, fail = false) {
    const { result } = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { projectDir, ...args } } });
    assert.equal(!!result.isError, fail, name + result.content[0].text.slice(0, 120));
    assert.ok(!JSON.stringify(result).includes('fake-only'));
    return result.structuredContent;
  }
  const { reviewHash } = await call('project_prepare', { duration: 60, resolution: '720p', segmentPrompts: ['a','b','c','d'] });
  const approval = { reviewHash, confirmed: true };
  await call('video_generate', { reviewHash, index: 1 }, true);
  await call('project_approve_script', approval);
  for (let index = 1; index <= 4; index++) {
    if (index > 1) {
      await call('project_approve_production', { ...approval, index }, true);
      await call('project_accept_segment', { confirmed: true, index: index - 1, taskId: 'job' + (index - 1) });
    }
    await call('project_approve_production', { ...approval, index });
    const submitted = await call('video_generate', { reviewHash, index });
    await call('video_generate', { reviewHash, index }, true);
    assert.equal(posts.length, index);
    if (index > 1) assert.equal(posts.at(-1).content.at(-1).video_url.url, 'https://mock.invalid/' + (index - 1) + '.mp4');
    if (index === 2) {
      assert.equal(submitted.status, 'submission_unknown');
      await call('project_attach_task', { confirmed: true, index, taskId: 'job2' });
    }
    assert.equal((await call('project_get')).status, 'running');
    assert.equal((await call('project_query')).status, index === 4 ? 'generated' : 'paused');
  }
  const result = await call('project_deliver');
  assert.equal(result.status, 'completed', result.deliveryError);
  assert.equal(result.delivery.media.seconds, 60);
  assert.equal(result.delivery.media.audio, true);
  assert.equal(downloads, 4);
});
