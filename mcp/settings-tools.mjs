import { readFile } from 'node:fs/promises';
import { readSettings, saveSettings, checkConnection } from './settings-store.mjs';
export const SETTINGS_URI = 'ui://metaontic-video/settings';
export const UI_MIME = 'text/html;profile=mcp-app';
const appOnly = { ui: { visibility: ['app'] } };
const result = (message, state) => ({ content: [{ type: 'text', text: message }], structuredContent: state });
export const SETTINGS_TOOLS = [
  {
    name: 'video_settings',
    description: '在 WorkBuddy 内打开 MetaOnticVideo 设置表单，配置 API 密钥、接入地址、模型、画幅和音频。不要在聊天中索取密钥。此工具只展示设置，不生成视频。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { resourceUri: SETTINGS_URI, visibility: ['model', 'app'] } },
    async run() {
      return { ...result('MetaOnticVideo 设置已打开；请在表单中填写，不要把 API 密钥发到聊天里。', await readSettings()), _meta: { ui: { resourceUri: SETTINGS_URI } } };
    },
  },
  {
    name: 'video_settings_save',
    description: '仅供设置表单使用：保存本机配置，响应不包含密钥。',
    _meta: appOnly,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        revision: { type: 'string' }, apiKey: { type: 'string', writeOnly: true }, clearApiKey: { type: 'boolean' },
        baseUrl: { type: 'string' }, model: { type: 'string' }, ratio: { type: 'string', enum: ['9:16', '16:9'] },
        generateAudio: { type: 'boolean' }, watermark: { type: 'boolean' },
      }, required: ['revision'],
    },
    async run(args) { return result('配置已保存到本机。', await saveSettings(args)); },
  },
  {
    name: 'video_settings_check',
    description: '仅供设置表单使用：读取模型列表检查已保存配置，不生成、不查询余额。',
    _meta: appOnly,
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run() { const checked = await checkConnection(); return result(checked.message, checked); },
  },
];
export async function readSettingsResource() {
  return {
    contents: [{
      uri: SETTINGS_URI, mimeType: UI_MIME,
      text: await readFile(new URL('../ui/settings.html', import.meta.url), 'utf8'),
      _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: true } },
    }],
  };
}
