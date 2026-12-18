import { mkdir, stat, rename, unlink } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);

export async function probeMedia(file) {
  try {
    const { stdout } = await exec('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], { timeout: 30000, maxBuffer: 1024 * 1024 });
    const value = JSON.parse(stdout);
    const video = value.streams.find((s) => s.codec_type === 'video');
    if (!video) throw new Error('文件不含视频流。');
    return { seconds: Number(video.duration || value.format.duration), width: video.width, height: video.height, audio: value.streams.some((s) => s.codec_type === 'audio') };
  } catch (error) {
    if (error.code === 'ENOENT') return { verified: false, reason: '未安装 ffprobe，已下载但尚未核验媒体规格。' };
    throw new Error(`视频规格检查失败：${error.message}`);
  }
}

async function download(segment, target, probe, fetcher) {
  await mkdir(path.dirname(target), { recursive: true });
  const exists = await stat(target).then((s) => s.size > 0, () => false);
  if (!exists) {
    const url = new URL(segment.videoUrl);
    if (!['https:', 'http:'].includes(url.protocol)) throw new Error('视频地址必须是 HTTP(S) URL。');
    const response = await fetcher(url, { signal: AbortSignal.timeout(300000) });
    if (!response.ok || !response.body) throw new Error(`下载失败 HTTP ${response.status}，保留原任务，可重新 deliver。`);
    if (/text\/html|application\/json/i.test(response.headers.get('content-type') || '')) throw new Error('上游地址返回文本或错误信息，不是视频。');
    let size = 0;
    const limit = new Transform({ transform(chunk, encoding, callback) {
      size += chunk.length;
      callback(size > 2 * 1024 ** 3 ? new Error('文件超过2GB，停止下载。') : null, chunk);
    } });
    const tmp = `${target}.partial`;
    try {
      await pipeline(Readable.fromWeb(response.body), limit, createWriteStream(tmp, { mode: 0o600 }));
      if (!size) throw new Error('视频文件为空。');
      // 文件有效性在移动到最终路径前核对；没有 ffprobe 时如实记录未验收。
      await probe(tmp);
      await rename(tmp, target);
    } finally { await unlink(tmp).catch(() => {}); }
  }
  return probe(target);
}

async function merge(parts, target, probe) {
  const { width, height } = parts[0].media;
  const audio = parts.some(part => part.media.audio);
  const filters = [], inputs = [];
  for (const [i, { filePath, media }] of parts.entries()) {
    if (!Number.isFinite(media.seconds) || media.seconds <= 0) throw new Error('多段合并需要 ffprobe 核验每段时长。');
    inputs.push('-i', filePath);
    filters.push(`[${i}:v:0]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,setpts=PTS-STARTPTS,fps=24[v${i}]`);
    if (audio) {
      const source = media.audio ? `[${i}:a:0]aresample=48000,aformat=channel_layouts=stereo,apad` : 'anullsrc=r=48000:cl=stereo';
      filters.push(`${source},atrim=duration=${media.seconds},asetpts=PTS-STARTPTS[a${i}]`);
    }
  }
  const streams = parts.map((_, i) => '[v' + i + ']' + (audio ? '[a' + i + ']' : '')).join('');
  filters.push(streams + 'concat=n=' + parts.length + ':v=1:a=' + Number(audio) + '[v]' + (audio ? '[a]' : ''));
  const tmp = target + '.partial.mp4';
  try {
    await exec('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...inputs, '-filter_complex', filters.join(';'),
      '-map', '[v]', ...(audio ? ['-map', '[a]', '-c:a', 'aac'] : []),
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-movflags', '+faststart', tmp], { timeout: 900000 });
    const media = await probe(tmp);
    const expected = parts.reduce((sum, part) => sum + part.media.seconds, 0);
    if (!Number.isFinite(media.seconds) || Math.abs(media.seconds - expected) > 1 || media.audio !== audio) {
      throw new Error('合并后时长或音轨异常，保留原始分段。');
    }
    await rename(tmp, target);
    return media;
  } finally { await unlink(tmp).catch(() => {}); }
}

export async function deliverProject(project, dir, { probe = probeMedia, fetcher = fetch } = {}) {
  const videoPath = path.join(dir, 'final', 'video.mp4');
  const segments = [];
  const multiple = project.segments.length > 1;
  for (const segment of project.segments) {
    const filePath = multiple ? path.join(dir, 'segments', String(segments.length + 1) + '.mp4') : videoPath;
    const media = await download(segment, filePath, probe, fetcher);
    segments.push({ index: segment.index, taskId: segment.taskId, videoUrl: segment.videoUrl, filePath, media });
  }
  await mkdir(path.dirname(videoPath), { recursive: true });
  const media = multiple ? await merge(segments, videoPath, probe) : segments[0].media;
  return { videoPath, segments, media, downloaded: true, note: '请在 WorkBuddy 中预览画面、对白与声音。' };
}
