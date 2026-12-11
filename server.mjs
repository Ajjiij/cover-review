import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generate, comfyAvailable } from './comfy.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const data = process.env.COVER_DATA || join(root, 'data');
mkdirSync(join(data, 'images'), { recursive: true });
const dbPath = join(data, 'state.json');
const db = existsSync(dbPath) ? JSON.parse(readFileSync(dbPath, 'utf8')) : { pairs: {}, reviews: {} };
const port = Number(process.env.COVER_PORT || 8771);
const origin = process.env.COVER_PUBLIC_URL || `http://127.0.0.1:${port}`;
const sizes = { '1:1': [768, 768], '3:4': [768, 1024] };
const criteria = ['商品变形', '文字失真', '裁切不当', '背景不合适'];

function save() {
  writeFileSync(dbPath + '.tmp', JSON.stringify(db, null, 2));
  renameSync(dbPath + '.tmp', dbPath);
}

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

async function payload(req) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    fail('请提交 JSON 格式的请求。', 415);
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 30_000_000) fail('请求太大。每张图片请控制在 6 MB 内。', 413);
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); }
  catch { fail('请求内容不是有效的 JSON。'); }
}

function upload(value) {
  const match = typeof value === 'string' && value.match(/^data:image\/(png|jpeg|webp);base64,([a-zA-Z0-9+/=]+)$/);
  if (!match) fail('请选择 PNG、JPG 或 WebP 图片。');
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length > 6_000_000) fail('单张图片不能超过 6 MB。');
  const kind = match[1];
  const signature = { png: bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a',
    jpeg: bytes.subarray(0, 3).toString('hex') === 'ffd8ff',
    webp: bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' };
  if (!signature[kind]) fail('图片格式与文件内容不一致。');
  return { bytes, kind };
}

function storeImage({ bytes, kind }) {
  const filename = `${randomUUID()}.${kind}`;
  writeFileSync(join(data, 'images', filename), bytes);
  return '/image/' + filename;
}

function ordering(pair, reviewer) {
  const swap = createHash('sha256').update(pair.secret + reviewer).digest()[0] % 2;
  return swap ? ['candidate', 'baseline'] : ['baseline', 'candidate'];
}

function details(pair) {
  return { id: pair.id, title: pair.title, ratio: pair.ratio, mode: pair.mode,
    images: pair.images, created: pair.created, generationSeconds: pair.generationSeconds,
    baselineSeconds: pair.baselineSeconds };
}

function summary(pair) {
  const votes = { baseline: 0, candidate: 0, tie: 0, neither: 0 };
  const issues = { baseline: {}, candidate: {} };
  const reviews = Object.values(db.reviews[pair.id] || {});
  for (const review of reviews) {
    votes[review.winner]++;
    for (const side of ['baseline', 'candidate']) {
      for (const issue of review.issues[side]) issues[side][issue] = (issues[side][issue] || 0) + 1;
    }
  }
  return { votes, issues, count: reviews.length };
}

async function createPair(body) {
  const { mode, ratio } = body;
  const title = typeof body.title === 'string' ? body.title.trim().slice(0, 80) : '';
  if (!Object.hasOwn(sizes, ratio) || !['demo', 'manual', 'comfy'].includes(mode)) fail('请选择有效的图片规格和任务类型。');
  if (!title) fail('填写商品名称后再创建任务。');
  let images;
  let generationSeconds = null;
  if (mode === 'demo') {
    if (ratio !== '1:1') fail('演示素材仅提供 1:1 方形规格。');
    if (!existsSync(join(root, 'demo', 'reference.jpg'))) fail('演示素材缺失，可改用手动导入。');
    images = Object.fromEntries(['reference', 'baseline', 'candidate'].map(key =>
      [key, storeImage({ bytes: readFileSync(join(root, 'demo', key + '.jpg')), kind: 'jpeg' })]));
  } else {
    const reference = upload(body.reference);
    const baseline = upload(body.baseline);
    let candidate;
    if (mode === 'comfy') {
      const instruction = typeof body.instruction === 'string' ? body.instruction.trim().slice(0, 1500) : '';
      if (!instruction) fail('请填写生成要求。');
      const started = Date.now();
      candidate = await generate(reference, instruction, sizes[ratio]);
      generationSeconds = Math.round((Date.now() - started) / 1000);
    } else {
      candidate = upload(body.candidate);
    }
    images = { reference: storeImage(reference), baseline: storeImage(baseline), candidate: storeImage(candidate) };
  }
  const id = randomUUID();
  const seconds = Number(body.baselineSeconds);
  const pair = { id, secret: randomUUID(), title, ratio, mode, images, created: new Date().toISOString(),
    generationSeconds, baselineSeconds: Number.isFinite(seconds) && seconds > 0 ? seconds : null };
  db.pairs[id] = pair;
  save();
  return details(pair);
}

function getPair(id) {
  if (!Object.hasOwn(db.pairs, id)) fail('找不到该评审任务。', 404);
  return db.pairs[id];
}

function vote(pair, key, answer, order) {
  const values = { A: order[0], B: order[1], tie: 'tie', neither: 'neither' };
  if (!Object.hasOwn(values, answer.choice)) fail('请选择一个评审结论。');
  const normalize = values => Array.isArray(values) ? criteria.filter(item => values.includes(item)) : [];
  const reviews = db.reviews[pair.id] ??= {};
  reviews[key] = { winner: values[answer.choice], issues: {
    [order[0]]: normalize(answer.a), [order[1]]: normalize(answer.b),
  } };
}

function labelTask(pair) {
  const [a, b] = ordering(pair, 'label-studio');
  return { data: { case_id: pair.id, reference: origin + pair.images.reference,
    a: origin + pair.images[a], b: origin + pair.images[b] } };
}

function importAnnotations(rows) {
  if (!Array.isArray(rows)) fail('请使用 Label Studio 导出的标准 JSON 数组。');
  let count = 0;
  for (const row of rows) {
    const id = row?.data?.case_id;
    if (!Object.hasOwn(db.pairs, id) || !Array.isArray(row.annotations)) continue;
    const pair = db.pairs[id];
    const actual = labelTask(pair).data;
    if (row.data.a !== actual.a || row.data.b !== actual.b) continue;
    for (const annotation of row.annotations) {
      if (annotation?.was_cancelled || annotation?.id == null || !Array.isArray(annotation.result)) continue;
      const choice = name => annotation.result.find(item => item?.from_name === name)?.value?.choices;
      const winner = choice('winner')?.[0];
      if (!['A', 'B', 'tie', 'neither'].includes(winner)) continue;
      vote(pair, 'label:' + annotation.id, { choice: winner, a: choice('issues_a'), b: choice('issues_b') },
        ordering(pair, 'label-studio'));
      count++;
    }
  }
  if (!count) fail('没有找到可导入的标注。请确认任务来自本工具、已提交评审，并使用同一个图片服务地址。');
  save();
  return { count };
}

const contentTypes = { html: 'text/html', js: 'text/javascript', css: 'text/css', xml: 'application/xml',
  jpeg: 'image/jpeg', jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
function send(res, body, type = 'application/json', status = 200) {
  const isImage = type.startsWith('image/');
  const headers = { 'Content-Type': isImage ? type : type + '; charset=utf-8',
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (isImage) headers['Access-Control-Allow-Origin'] = '*';
  res.writeHead(status, headers);
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

const server = createServer(async (req, res) => {
  try {
    const { pathname, searchParams } = new URL(req.url, origin);
    const method = req.method;
    if (method === 'GET' && /^\/(?:|app\.js|style\.css|label-config\.xml)$/.test(pathname)) {
      const file = pathname.slice(1) || 'index.html';
      return send(res, readFileSync(join(root, file)), contentTypes[file.split('.').at(-1)]);
    }
    const image = pathname.match(/^\/image\/([a-f0-9-]{36}\.(jpeg|png|webp))$/);
    if (method === 'GET' && image && existsSync(join(data, 'images', image[1]))) {
      return send(res, readFileSync(join(data, 'images', image[1])), contentTypes[image[2]]);
    }
    const demo = pathname.match(/^\/demo\/(reference|candidate|baseline)\.jpg$/);
    if (method === 'GET' && demo && existsSync(join(root, 'demo', demo[1] + '.jpg'))) {
      return send(res, readFileSync(join(root, 'demo', demo[1] + '.jpg')), 'image/jpeg');
    }
    if (method === 'GET' && pathname === '/api/status') {
      return send(res, { comfy: await comfyAvailable(), demo: existsSync(join(root, 'demo', 'reference.jpg')) });
    }
    if (method === 'GET' && pathname === '/api/pairs') {
      return send(res, Object.values(db.pairs).reverse().map(pair => ({ ...details(pair), ...summary(pair) })));
    }
    if (method === 'POST' && pathname === '/api/pairs') {
      return send(res, await createPair(await payload(req)), 'application/json', 201);
    }
    if (method === 'POST' && pathname === '/api/label-import') {
      return send(res, importAnnotations(await payload(req)));
    }
    const match = pathname.match(/^\/api\/pairs\/([a-f0-9-]{36})\/(blind|label-task)$/);
    if (match) {
      const pair = getPair(match[1]);
      if (method === 'GET' && match[2] === 'label-task') return send(res, [labelTask(pair)]);
      const reviewer = searchParams.get('reviewer') || '';
      if (!/^[a-zA-Z0-9_-]{8,80}$/.test(reviewer)) fail('评审链接无效。');
      const order = ordering(pair, reviewer);
      const key = 'local:' + reviewer;
      const completed = Object.hasOwn(db.reviews[pair.id] || {}, key);
      if (method === 'GET') return send(res, { title: pair.title, ratio: pair.ratio, reference: pair.images.reference,
        a: pair.images[order[0]], b: pair.images[order[1]], completed });
      if (method === 'POST') {
        const answer = await payload(req);
        if (Object.hasOwn(db.reviews[pair.id] || {}, key)) fail('这份评审已经提交。', 409);
        vote(pair, key, answer, order);
        save();
        return send(res, { completed: true });
      }
    }
    fail('找不到该页面。', 404);
  } catch (error) {
    const status = error.status || 500;
    if (status === 500) console.error(error);
    send(res, { error: status === 500 ? '服务出错，请查看启动窗口。' : error.message }, 'application/json', status);
  }
});
server.listen(port, '127.0.0.1', () => console.log(`封面试验台 ${origin}`));
