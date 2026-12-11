import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const scratch = await mkdtemp(join(tmpdir(), 'cover-review-'));
const fixture = await readFile(new URL('./demo/candidate.jpg', import.meta.url));
const pngHeader = Buffer.from('89504e470d0a1a0a', 'hex');
const calls = [];
let workflow;
const upstream = createServer(async (req, res) => {
  const route = req.url.split('?')[0];
  calls.push(route);
  let answer = {};
  if (route === '/upload/image') {
    assert.match(req.headers['content-type'], /^multipart\/form-data/);
    for await (const _ of req) { /* Consume the upload. */ }
    answer = { name: 'fixture.jpg', subfolder: '' };
  } else if (route === '/prompt') {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    workflow = JSON.parse(Buffer.concat(chunks)).prompt;
    answer = { prompt_id: 'fixture-job' };
  } else if (route === '/history/fixture-job') {
    answer = { 'fixture-job': { outputs: { 9: { images: [{ filename: 'fixture.png', type: 'output' }] } } } };
  } else if (route === '/view') {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    return res.end(pngHeader);
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(answer));
});
upstream.listen(0, '127.0.0.1');
await once(upstream, 'listening');
const reservation = createServer().listen(0, '127.0.0.1');
await once(reservation, 'listening');
const port = reservation.address().port;
reservation.close();
await once(reservation, 'close');
const base = 'http://127.0.0.1:' + port;
const worker = spawn(process.execPath, [fileURLToPath(new URL('./server.mjs', import.meta.url))], {
  env: { ...process.env, COVER_DATA: scratch, COVER_PORT: String(port), COVER_PUBLIC_URL: base,
    COMFY_CHECKPOINT: 'fixture.safetensors', COMFY_URL: 'http://127.0.0.1:' + upstream.address().port },
  stdio: ['ignore', 'ignore', 'inherit'],
});

async function json(path, body, expected = 200) {
  const response = await fetch(base + path, body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const result = await response.json();
  assert.equal(response.status, expected, JSON.stringify(result));
  return result;
}

try {
  let ready = false;
  for (let attempts = 0; attempts < 30 && !ready; attempts++) {
    try { ready = (await json('/api/status')).comfy; } catch { await delay(100); }
  }
  assert.equal(ready, true, 'ComfyUI mock was reachable');
  const pair = await json('/api/pairs', { title: '演示测试', ratio: '1:1', mode: 'demo' }, 201);
  const path = '/api/pairs/' + pair.id;
  const blind = path + '/blind?reviewer=reviewer-one';
  const first = await json(blind);
  assert.deepEqual(first, await json(blind));
  assert.equal(first.mode, undefined);
  assert.equal((await fetch(base + first.a)).headers.get('content-type'), 'image/jpeg');
  const baselineIsA = first.a === pair.images.baseline;
  await json(blind, { choice: baselineIsA ? 'A' : 'B', a: ['商品变形'] });
  await json(blind, { choice: 'B' }, 409);
  assert.equal((await json(blind)).completed, true);
  const [task] = await json(path + '/label-task');
  const candidateIsA = task.data.a === base + pair.images.candidate;
  task.annotations = [{ id: 7, result: [
    { from_name: 'winner', value: { choices: [candidateIsA ? 'A' : 'B'] } },
    { from_name: candidateIsA ? 'issues_a' : 'issues_b', value: { choices: ['文字失真'] } },
  ] }];
  await json('/api/label-import', [task]);
  await json('/api/label-import', [task]);
  const [totals] = await json('/api/pairs');
  assert.equal(totals.count, 2);
  assert.deepEqual(totals.votes, { baseline: 1, candidate: 1, tie: 0, neither: 0 });
  assert.equal(totals.issues.candidate['文字失真'], 1);

  const image = 'data:image/jpeg;base64,' + fixture.toString('base64');
  const manual = await json('/api/pairs', { title: '手动', ratio: '1:1', mode: 'manual',
    reference: image, baseline: image, candidate: image }, 201);
  assert.equal(manual.generationSeconds, null);
  const generated = await json('/api/pairs', { title: '生成', ratio: '3:4', mode: 'comfy',
    reference: image, baseline: image, instruction: 'Neutral background' }, 201);
  assert.deepEqual(calls.slice(-4), ['/upload/image', '/prompt', '/history/fixture-job', '/view']);
  assert.equal(workflow[1].inputs.ckpt_name, 'fixture.safetensors');
  assert.equal(workflow[2].inputs.image, 'fixture.jpg');
  assert.equal(workflow[3].inputs.height, 1024);
  assert.equal(workflow[5].inputs.text, 'Neutral background');
  assert.deepEqual(Buffer.from(await (await fetch(base + generated.images.candidate)).arrayBuffer()), pngHeader);
  console.log('Passed: local and manual creation, blind vote, Label Studio JSON round trip, and ComfyUI API contract (mock).');
} finally {
  if (worker.exitCode === null) {
    const ended = once(worker, 'exit');
    worker.kill();
    await ended;
  }
  upstream.close();
  await rm(scratch, { recursive: true, force: true });
}
