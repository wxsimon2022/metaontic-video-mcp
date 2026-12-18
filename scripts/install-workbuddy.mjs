#!/usr/bin/env node
import { readFile, writeFile, mkdir, cp, rename, rm, access, open, unlink } from 'node:fs/promises';
import { connector } from './connector.mjs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const exists = (file) => access(file).then(() => true, () => false);

export async function installWorkBuddy({ targetRoot = path.join(os.homedir(), '.workbuddy'), sourceRoot = fileURLToPath(new URL('../', import.meta.url)), nodePath = process.execPath } = {}) {
  targetRoot = path.resolve(targetRoot); sourceRoot = path.resolve(sourceRoot);
  const bundled = await exists(path.join(sourceRoot, 'SKILL.md'));
  const skillSource = bundled ? sourceRoot : path.join(sourceRoot, 'skills', 'video-director');
  for (const file of [connector(sourceRoot).args[0], path.join(sourceRoot, 'mcp', 'settings-store.mjs'),
    path.join(skillSource, 'SKILL.md'), path.join(sourceRoot, 'ui', 'settings.html'), path.join(sourceRoot, 'mcp', 'settings-tools.mjs')]) {
    if (!await exists(file)) throw new Error('安装包缺少设置页或入口，请先构建并解压完整的新包。');
  }
  await mkdir(targetRoot, { recursive: true });
  const lockPath = path.join(targetRoot, '.metaontic-install.lock');
  let lock;
  try { lock = await open(lockPath, 'wx', 0o600); }
  catch { throw new Error('无法写入 WorkBuddy 目录，或已有安装正在运行。未修改原技能与配置。'); }
  const id = randomUUID();
  const stage = path.join(targetRoot, `.metaontic-install-${id}`);
  const destination = path.join(targetRoot, 'skills', 'video-director');
  const backup = path.join(targetRoot, 'metaontic-backups', id);
  const configPath = path.join(targetRoot, 'mcp.json');
  const configTmp = `${configPath}.${id}.tmp`;
  let movedOld = false, installed = false;
  try {
    let config = {}, original;
    try { original = await readFile(configPath, 'utf8'); config = JSON.parse(original); }
    catch (error) {
      if (error.code !== 'ENOENT') throw new Error('现有 mcp.json 不是标准 JSON 或不可读，已停止安装以保留原文件；可在自定义连接器中手动合并配置。');
    }
    if (!config || typeof config !== 'object' || Array.isArray(config) || (config.mcpServers !== undefined && (!config.mcpServers || typeof config.mcpServers !== 'object' || Array.isArray(config.mcpServers)))) throw new Error('现有 MCP 配置结构异常，未修改原文件。');
    await mkdir(stage, { recursive: true });
    await cp(path.join(skillSource, 'SKILL.md'), path.join(stage, 'SKILL.md'));
    await cp(path.join(skillSource, 'references'), path.join(stage, 'references'), { recursive: true });
    for (const dir of ['workflow', 'mcp']) await cp(path.join(sourceRoot, dir), path.join(stage, dir), { recursive: true });
    await mkdir(path.join(stage, 'ui')); await cp(path.join(sourceRoot, 'ui', 'settings.html'), path.join(stage, 'ui', 'settings.html'));
    await mkdir(path.join(stage, 'scripts'));
    for (const file of ['connector.mjs', 'video-cli.mjs', 'install-workbuddy.mjs']) await cp(path.join(sourceRoot, 'scripts', file), path.join(stage, 'scripts', file));
    for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_NOTICES.settings.txt', 'INSTALL_SETTINGS.md']) if (await exists(path.join(sourceRoot, file))) await cp(path.join(sourceRoot, file), path.join(stage, file));
    if (await exists(path.join(destination, '_user_meta.json'))) await cp(path.join(destination, '_user_meta.json'), path.join(stage, '_user_meta.json'));
    await mkdir(backup, { recursive: true });
    if (original !== undefined) await writeFile(path.join(backup, 'mcp.json'), original, { mode: 0o600 });
    await mkdir(path.dirname(destination), { recursive: true });
    if (await exists(destination)) { await rename(destination, path.join(backup, 'video-director')); movedOld = true; }
    await rename(stage, destination); installed = true;
    config.mcpServers ||= {};
    config.mcpServers['metaontic-video'] = connector(destination, nodePath);
    await writeFile(configTmp, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
    await rename(configTmp, configPath);
    return { installed: destination, mcpConfig: configPath, backup, next: '回到 WorkBuddy，刷新连接器并启用 metaontic-video。新建会话说“打开视频设置”，调用 video_settings。' };
  } catch (error) {
    if (installed) await rm(destination, { recursive: true, force: true });
    if (movedOld) await rename(path.join(backup, 'video-director'), destination);
    throw error;
  } finally {
    await rm(stage, { recursive: true, force: true }); await unlink(configTmp).catch(() => {});
    await lock.close(); await unlink(lockPath);
  }
}
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  if (process.argv.length > 2) { console.error('安装脚本无需参数；请在测试中使用导出的 installWorkBuddy。'); process.exitCode = 1; }
  else await installWorkBuddy().then((result) => console.log(JSON.stringify(result, null, 2))).catch((error) => { console.error(`安装未完成：${error.message}`); process.exitCode = 1; });
}
