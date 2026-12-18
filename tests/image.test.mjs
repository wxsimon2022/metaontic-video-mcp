import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { handle } from '../mcp/metaontic-video-server.mjs';

test('图片预览、单图修改、高清独立审批、原任务恢复', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'image-mcp-'));
  t.after(() => rm(dir, { recursive:true, force:true }));
  process.env.METAONTIC_VIDEO_CONFIG = path.join(dir, 'config.json');
  process.env.METAONTIC_IMAGE_API_KEY = 'image-test-key';
  process.env.METAONTIC_IMAGE_BASE_URL = 'https://mock.invalid/v1';
  const posts = [], image = 'https://mock.invalid/output.png';
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.match(url, /^https:\/\/mock.invalid\/v1\/tasks\//);
    if (init.method === 'POST') {
      posts.push(JSON.parse(init.body));
      if (posts.length === 3) throw new Error('lost response');
      return Response.json({ task_id:'job' + posts.length });
    }
    return Response.json(url.endsWith('/artifacts') ? { artifacts:[{ type:'image', content_url:image }] } : { status:'succeeded' });
  });
  async function call(name, args, failure = false) {
    const { result } = await handle({ jsonrpc:'2.0', id:1, method:'tools/call', params:{ name, arguments:args } });
    assert.equal(!!result.isError, failure, result.content[0].text);
    assert.ok(!JSON.stringify(result).includes('image-test-key'));
    return result.structuredContent;
  }
  const draft = { prompt:'蓝色背景', ratio:'16:9' };
  await call('image_prepare', { ...draft, image:['a','b'] }, true);
  const { id } = await call('image_prepare', draft);
  await call('image_hd_prepare', { previewId:id }, true);
  await call('image_generate', { id, confirmed:false }, true);
  assert.equal(posts.length, 0);
  await call('image_generate', { id, confirmed:true });
  await call('image_generate', { id, confirmed:true });
  assert.equal(posts.length, 1);
  assert.equal(posts[0].size, '1424x800');
  assert.equal((await call('image_status', { id })).imageUrl, image);
  const hd = await call('image_hd_prepare', { previewId:id });
  assert.equal(posts.length, 1);
  await call('image_generate', { id:hd.id, confirmed:true });
  assert.equal(posts[1].size, '2816x1584');
  assert.deepEqual(posts[1].image, [image]);
  const edit = await call('image_prepare', { ...draft, image });
  const args = { id:edit.id, confirmed:true };
  assert.equal((await call('image_generate', args)).status, 'submission_unknown');
  assert.equal((await call('image_generate', args)).status, 'submission_unknown');
  await call('image_attach_task', { ...args, taskId:'job3' });
  assert.equal((await call('image_status', { id:edit.id })).status, 'succeeded');
  assert.equal(posts.length, 3);
});
