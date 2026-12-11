import { randomInt } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const base = (process.env.COMFY_URL || 'http://127.0.0.1:8188').replace(/\/$/, '');
const checkpoint = process.env.COMFY_CHECKPOINT;

function unavailable(message) {
  return Object.assign(new Error(message), { status: 502 });
}

async function call(path, options = {}) {
  let response;
  try {
    response = await fetch(base + path, { ...options, signal: AbortSignal.timeout(10_000) });
  } catch {
    throw unavailable('无法连接 ComfyUI。请确认服务地址和启动状态。');
  }
  if (!response.ok) {
    const info = (await response.text()).slice(0, 350);
    throw unavailable(`ComfyUI 的 ${path} 请求失败（${response.status}）。${info}`);
  }
  return response;
}

export async function comfyAvailable() {
  if (!checkpoint) return false;
  try {
    const stats = await fetch(base + '/system_stats', { signal: AbortSignal.timeout(1000) });
    return stats.ok;
  } catch { return false; }
}

export async function generate(input, instruction, [width, height]) {
  if (!checkpoint) throw unavailable('请在启动前设置 COMFY_CHECKPOINT，指向已安装的 SD 1.5 或 SDXL 模型文件。');
  const form = new FormData();
  const image = new Blob([input.bytes], { type: 'image/' + input.kind });
  form.append('image', image, 'product.' + input.kind);
  form.append('type', 'input');
  const uploaded = await (await call('/upload/image', { method: 'POST', body: form })).json();
  const filename = [uploaded.subfolder, uploaded.name].filter(Boolean).join('/');
  const node = (class_type, inputs) => ({ class_type, inputs });
  const prompt = {
    '1': node('CheckpointLoaderSimple', { ckpt_name: checkpoint }),
    '2': node('LoadImage', { image: filename }),
    '3': node('ImageScale', { image: ['2', 0], upscale_method: 'lanczos', width, height, crop: 'center' }),
    '4': node('VAEEncode', { pixels: ['3', 0], vae: ['1', 2] }),
    '5': node('CLIPTextEncode', { clip: ['1', 1], text: instruction }),
    '6': node('CLIPTextEncode', { clip: ['1', 1], text: 'changed product shape, altered lettering, distorted label, cropped subject, artifacts' }),
    '7': node('KSampler', { model: ['1', 0], positive: ['5', 0], negative: ['6', 0], latent_image: ['4', 0],
      seed: randomInt(2 ** 32), steps: 24, cfg: 5, sampler_name: 'euler', scheduler: 'normal', denoise: 0.34 }),
    '8': node('VAEDecode', { samples: ['7', 0], vae: ['1', 2] }),
    '9': node('SaveImage', { images: ['8', 0], filename_prefix: 'cover-review' }),
  };
  const submitted = await (await call('/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt }) })).json();
  if (!submitted.prompt_id) throw unavailable('ComfyUI 未返回任务编号，请检查工作流与模型。');
  const until = Date.now() + 240_000;
  while (Date.now() < until) {
    const history = await (await call('/history/' + encodeURIComponent(submitted.prompt_id))).json();
    const job = history[submitted.prompt_id];
    const result = job?.outputs?.['9']?.images?.[0];
    if (result) {
      const query = new URLSearchParams({ filename: result.filename, subfolder: result.subfolder || '', type: result.type || 'output' });
      const response = await call('/view?' + query);
      if (!response.headers.get('content-type')?.startsWith('image/png')) {
        throw unavailable('ComfyUI 的 SaveImage 输出需要是 PNG。');
      }
      return { bytes: Buffer.from(await response.arrayBuffer()), kind: 'png' };
    }
    if (job?.status?.status_str === 'error') throw unavailable('ComfyUI 生成失败。请查看其启动窗口中的节点报错。');
    if (job?.status?.completed) throw unavailable('ComfyUI 已完成任务，但没有返回封面图片。');
    await delay(1200);
  }
  throw unavailable('等待生成超过 4 分钟。请在 ComfyUI 查看队列，也可导入生成后的图片。');
}
