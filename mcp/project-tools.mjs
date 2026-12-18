const string = { type: 'string', minLength: 1 };
const index = { type: 'integer', minimum: 1, maximum: 20 };
const confirmed = { type: 'boolean', const: true };
const approval = { reviewHash: string, confirmed };
const options = {
  scriptPath: string, ratio: { type: 'string', enum: ['16:9', '9:16'] },
  referenceImages: { type: 'array', items: string }, firstFrameUrl: string, lastFrameUrl: string,
  generateAudio: { type: 'boolean' }, watermark: { type: 'boolean' }, seed: { type: 'integer' },
};

function tool(action, description, required = {}, optional = {}) {
  const fields = { projectDir: { ...string, description: '独立项目目录的绝对路径，内含 script.md' }, ...required };
  const properties = { ...fields, ...optional };
  return {
    name: action === 'submit' ? 'video_generate' : 'project_' + action,
    description,
    inputSchema: { type: 'object', properties, required: Object.keys(fields), additionalProperties: false },
    async run(args) {
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('需要项目参数对象。');
      for (const key of Object.keys(args)) {
        if (!Object.hasOwn(properties, key)) throw new Error('未知参数 ' + key + '，请先通过 project_prepare 准备项目。');
      }
      for (const key of Object.keys(fields)) {
        if (!Object.hasOwn(args, key)) throw new Error('缺少 ' + key);
      }
      for (const [key, value] of Object.entries(args)) {
        const { type, minimum, maximum, minItems, maxItems } = properties[key];
        const valid = type === 'array' ? Array.isArray(value) && value.every(item => typeof item === 'string' && item.trim())
          && !(value.length < minItems || value.length > maxItems)
          : type === 'integer' ? Number.isInteger(value) && !(value < minimum || value > maximum)
          : typeof value === type && (type !== 'string' || value.trim());
        if (!valid) throw new Error('参数格式或范围错误：' + key);
      }
      const { runProject } = await import('../workflow/project.mjs');
      const project = await runProject(action, args);
      return { content: [{ type: 'text', text: JSON.stringify(project) }], structuredContent: project };
    },
  };
}

export const projectTools = [
  tool('prepare', '按 video_estimate 插件方案逐段填写提示词，读取完整脚本，保存草案和费用。不会提交。', {
    duration: { type: 'integer', minimum: 4, maximum: 300 },
    resolution: { type: 'string', enum: ['480p', '720p'] },
    segmentPrompts: { type: 'array', items: string, minItems: 1, maxItems: 20 },
  }, options),
  tool('get', '读取项目状态、分段和审批进度，恢复会话时先调用。'),
  tool('approve_script', '仅在展示完整脚本和费用并获得用户明确批准后记录审核。', approval),
  tool('approve_production', '逐段展示费用并取得用户明确付费确认后授权本段。', { ...approval, index }),
  tool('submit', '付费操作，仅提交指定版本已获批准的一段。结果不明禁止重发，使用 project_query 查询。', { reviewHash: string, index }),
  tool('query', '查询当前任务一次并保存状态，不重新提交。'),
  tool('accept_segment', '用户已预览并明确接受该段后记录，下一段仍需独立付费确认。', { index, taskId: string, confirmed }),
  tool('attach_task', '仅为结果不明的段关联用户已向原渠道核实的任务。', { index, taskId: string, confirmed }),
  tool('deliver', '下载所有成功分段，多段通过 FFmpeg 合并。失败可重试，不生成新视频。'),
];
