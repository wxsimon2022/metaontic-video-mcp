import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { installWorkBuddy } from '../scripts/install-workbuddy.mjs';

test('安装后通过 stdio 获取工具、设置页和报价，保留其他服务', async t => {
  const targetRoot = await mkdtemp(path.join(os.tmpdir(), '视频 测试-'));
  t.after(() => rm(targetRoot, { recursive: true, force: true }));
  const file = path.join(targetRoot, 'mcp.json');
  const other = { command: 'other' };
  await writeFile(file, JSON.stringify({ mcpServers: { other } }));
  await installWorkBuddy({ targetRoot });
  const { mcpServers } = JSON.parse(await readFile(file));
  assert.deepEqual(mcpServers.other, other);
  const { command, args } = mcpServers['metaontic-video'];
  function rpc(method, params = {}) {
    const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n';
    const output = execFileSync(command, args, { input, timeout: 5000,
      env: { HOME: targetRoot, METAONTIC_VIDEO_API_KEY: 'test-secret-only' } }).toString();
    assert.ok(!output.includes('test-secret-only'));
    const { result, error } = JSON.parse(output);
    assert.ok(result && !result.isError, JSON.stringify(error || result));
    return result;
  }
  assert.ok(rpc('initialize').capabilities.tools);
  const names = rpc('tools/list').tools.map(tool => tool.name);
  for (const name of ['image_prepare', 'image_generate', 'image_status', 'project_prepare', 'project_get', 'project_deliver', 'video_generate', 'video_status', 'video_settings']) assert.ok(names.includes(name));
  const [{ uri }] = rpc('resources/list').resources;
  assert.match(rpc('resources/read', { uri }).contents[0].text, /<html/i);
  rpc('tools/call', { name: 'video_config' });
  rpc('tools/call', { name: 'video_estimate', arguments: { duration: 5, resolution: '720p' } });
});
