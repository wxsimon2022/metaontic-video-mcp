#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { handle } from '../mcp/metaontic-video-server.mjs';
import { runProject } from '../workflow/project.mjs';

const projectActions = new Set(['prepare', 'get', 'approve_script', 'approve_production', 'submit', 'query', 'attach_task', 'accept_segment', 'deliver']);
async function main() {
  const [name, flag, file, ...rest] = process.argv.slice(2);
  if (!name || rest.length || (flag !== undefined && (flag !== '--args-file' || !file))) throw new Error('用法：node video-cli.mjs 操作名 [--args-file 参数.json]');
  const args = file ? JSON.parse(await readFile(file, 'utf8')) : {};
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('参数文件必须是 JSON 对象。');
  if (projectActions.has(name)) {
    console.log(JSON.stringify(await runProject(name, args), null, 2));
    return;
  }
  if (!['video_config', 'video_estimate', 'video_status'].includes(name)) throw new Error('未知操作。视频生成须通过 prepare → approve_script → approve_production → submit，不能跳过项目审核。');
  const response = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  if (response.error) throw new Error(response.error.message);
  for (const block of response.result.content) if (block.type === 'text') console.log(block.text);
  if (response.result.isError) process.exitCode = 1;
}
await main().catch((error) => { console.error(error.message); process.exitCode = 1; });
