---
name: video-director
description: 用户要求打开视频设置、配置 API 密钥、制作图片、修改单张图片、制作视频、短片、脚本或分镜时使用。在 WorkBuddy 会话内展示脚本和双方案费用，先审核再确认制作，使用随包脚本生成视频、保存任务、恢复查询并下载视频供宿主预览，无需外部浏览器。
version: 0.1.0
---

# 视频创作助手 · WorkBuddy 内使用

## 当前体验范围

所有创作交互在 WorkBuddy 会话内完成，结果下载到当前工作区后交由宿主产物预览。不要启动网页服务，不打开外部浏览器。设置页通过本包 MCP App 在 WorkBuddy 内打开；不声称有 DSH 的全部界面或自定义视频进度卡片。

项目总长 4–300 秒。Seedance 2.0 单段 4–15 秒，2.5 单段 4–30 秒。多段制作前确认渠道支持上一段视频输入，且本机有 ffmpeg 和 ffprobe。多段不指定尾帧。账单查询尚未开放。

仅在视频创作任务中应用本流程，不限制其他普通会话。

## 图片创作与角色参考图

仅在连接器提供图片工具时使用。先用 image_prepare 提交描述 prompt 和画幅 ratio，单图修改另传 image。展示模型、尺寸和渠道计费说明，当前没有自动图片报价，不承诺免费。用户明确同意这一次付费后，才用 image_generate 传 id 和 confirmed:true。用 image_status 按 id 查询。submission_unknown 时停止，用户向渠道核实并确认后才可 image_attach_task 关联原 taskId，不得换 seed 重发。

向用户展示返回的 imageUrl，说明是渠道链接。用户认可预览并需要高清时，用 image_hd_prepare 传 previewId，再单独取得付费确认，用新 id 生成和查询。生成结果可作为视频 referenceImages 输入，须提前确认用户选用的版本。

## 打开设置页

用户说“打开视频设置”“配置视频密钥”“视频设置在哪里”时，优先调用宿主 MCP 工具 `video_settings`，由 WorkBuddy 渲染内嵌表单。密钥只让用户在表单填写，不通过聊天或 CLI 参数索取。

设置页需要注册本包的 metaontic-video 自定义连接器，不能仅靠上传技能获得。若 `video_settings` 不在当前工具列表，说明尚未注册或启用连接器：告知用户执行本技能安装目录中的 `node "<技能根目录>/scripts/install-workbuddy.mjs"`，然后在 WorkBuddy 刷新连接器并启用 metaontic-video、新建会话。当前助手权限允许且用户已明确要求安装时可执行安装脚本；权限不足则给出确切命令，不谎称已安装。

`video_settings_save` 和 `video_settings_check` 仅由设置表单调用；模型不要代填密钥、不要请求用户将密钥发送到对话，也不要通过 CLI 或写文件绕过表单。

## 执行方式

优先通过 MCP 调用。项目操作名加 project_ 前缀，例如 project_prepare、project_get。唯一例外是 submit 对应 video_generate。video_config 和 video_estimate 保持原名。连接器未安装时可用以下 CLI。提交结果不明时严禁切换入口重发。先确定本 SKILL.md 的实际安装目录，作为技能根目录；不要猜安装路径。

```text
node "<技能根目录>/scripts/video-cli.mjs" video_config
node "<技能根目录>/scripts/video-cli.mjs" 操作名 --args-file "<当前工作区>/video-projects/<slug>/操作参数.json"
```

参数文件是 UTF-8 JSON 对象，不含 API 密钥。脚本使用 Node.js 20+，无第三方运行依赖；Node.js 不可用时说明如何安装并等待，不假装完成调用。不要直接运行 MCP 服务、不要调用其底层生成入口绕过审核。

操作名：`video_config`、`video_estimate`、`prepare`、`get`、`approve_script`、`approve_production`、`submit`、`query`、`attach_task`、`accept_segment`、`deliver`。每次执行结束读取真实 JSON 结果，不自行改写 project.json 中的任务和审核记录。

## 配置与需求

1. 调用 `video_config`。缺密钥时先调用 `video_settings` 打开内嵌表单；连接器不可用则按上一节安装。也可按用户偏好自行配置本机文件或环境变量。不索取、不回显、不在项目参数中保存密钥。
2. 明确主题、风格、目标时长、画幅、对白与参考图。可建议9:16、15秒；清晰度必须由用户明确选择480P或720P，不默用默认值。
3. 有对白时读取 [发音规范](references/pronunciation.md)；写脚本与提示词参考 [脚本规范](references/scriptwriting.md) 和 [提示词规范](references/prompt-playbook.md)。
4. 在当前工作区创建 `video-projects/<slug>/`，保存完整 `script.md`：版本、规格、主体、分镜时间表、完整对白、声音与结尾。脚本覆盖所有分段，按插件估价方案每段填写一条 segmentPrompts，不虚构参考图或附件。

## 脚本与费用审核

1. `video_estimate` 参数：`{"duration":15,"resolution":"480p","ratio":"9:16"}`。使用实际时长和清晰度；未核实 Key 分组权限时不传折扣倍率。
2. 将两项费用及逐段明细写在 script.md 最后：火山官方、插件方案、模型、单价、价格核对日期和额外费用未计入，实际以渠道账单为准。无法可靠估价就说明原因，不猜价格。
3. `prepare` 参数示例：

   ```json
   {
     "projectDir": "<当前工作区>/video-projects/<slug>",
     "scriptPath": "script.md",
     "duration": 15,
     "resolution": "480p",
     "ratio": "9:16",
     "segmentPrompts": ["当前版本完整的单段提示词"]
   }
   ```

   可选参数：`referenceImages` 字符串数组，或 `firstFrameUrl` / `lastFrameUrl`，两种模式互斥；尾帧必须搭配首帧。音频 `generateAudio`、水印 `watermark` 为布尔值。准备阶段只读取、归一化素材并本地试算，不生成、不扣费。保留返回的 `reviewHash`。
4. 在用户可见正文完整展示当前脚本、费用；提供脚本可点击链接。可另生成本地分镜示意图，实际存在后内嵌展示并给链接，不调用付费出图。
5. 单独询问“这版脚本可以吗？审核通过后再确认制作费用。”使用宿主当前可用的提问工具；没有则正文提问并结束本轮等待。只有明确同意才执行 `approve_script`：`{"projectDir":"<项目绝对路径>","reviewHash":"<prepare返回值>","confirmed":true}`。
6. 再单独复述规格、两项费用及计费说明，询问是否开始生成。只有明确同意才执行 `approve_production`：`{"projectDir":"<项目绝对路径>","reviewHash":"<原值>","index":1,"confirmed":true}`。
7. 改稿必须先更新脚本、重新 prepare、完整展示并重新审核。已有提交任务不能覆盖，保留原项目，改稿另建目录。不得为通过校验直接修改 project.json。未答、跳过、取消、超时均不算同意。

## 生成、进度与恢复

1. 执行 `submit`，参数 `{"projectDir":"<项目绝对路径>","reviewHash":"<原值>","index":1}`，后续各段使用实际段号。仅提交一次，任务 ID 和原请求自动保存至 project.json。无任务 ID 的 `submission_unknown` 也可能已扣费，禁止重发。
2. 取得任务 ID 后告知用户“已提交，正在生成”；执行 `query` 查询同一项目。无百分比时只报告真实阶段，不编造进度。查询未完成时隔5–10秒再查，可按需停止等待；停止等待不代表取消上游任务。
3. 查询失败、超时、上游成功但缺链接时保留原任务，继续 query；绝不重新 submit。关闭会话后可通过 `get` 读取项目，再 query 原任务。
4. `submission_unknown` 时停止自动操作，引导用户从原渠道核对任务。只有取得真实任务 ID 并获用户确认后，用 `attach_task` 传 `projectDir`、实际段号 `index`、`taskId`、`confirmed:true` 关联；绝不猜测任务 ID，不清空防重记录。
5. 模型、渠道或密钥变更时不得迁移已有任务到新渠道重提，按提示恢复原配置查询。
6. 终态失败时说明真实原因并停止。重做要说明新增费用，用户同意后另建项目走完整审核；不自动换模型、风格、去图或重发。

## 在 WorkBuddy 内交付

项目 paused 时展示上一段视频，用户明确接受后调用 accept_segment，传 projectDir、index、taskId 和 confirmed:true。展示下一段费用，再单独取得付费确认并按实际段号重复 approve_production、submit 和 query。不得批量确认。

1. 全部分段成功，项目状态为 generated 后执行 `deliver`，参数 `{"projectDir":"<项目绝对路径>"}`。下载到项目的 `final/video.mp4`，不调用视频模型。
2. 下载失败显示 `delivery_pending`，可重复 deliver 重试原结果；不要重新生成。没有本地文件前不能声称下载完成。
3. 根据真实 `delivery.videoPath` 核实文件存在，使用当前宿主可用的文件/产物展示能力把本地视频展示在 WorkBuddy 内，正文另附 `[观看视频](<绝对路径>)`。路径含空格必须用尖括号；不要调用系统浏览器打开 URL。
4. 如果当前版本无法直接在会话内播放，明确提示从 WorkBuddy 的项目文件或产物面板打开本地 MP4，不假称已显示播放卡片。上游链接仅作备用下载链接。
5. 交付规格、任务 ID、本地文件和验收情况。有 ffprobe 时脚本核对视频流、时长、尺寸、音轨；缺失时记录未核验。画面和台词必须实际看、听，不能把 API 成功等同于验收通过。
6. 不把估价当实际扣费。当前无账单查询，实际费用以渠道账单为准；不登记虚构的合并成片或第二段。
