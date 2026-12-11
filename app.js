const $ = id => document.getElementById(id);
const issues = ['商品变形', '文字失真', '裁切不当', '背景不合适'];
const modeNames = { demo: '演示素材', manual: '手动导入', comfy: 'ComfyUI 生成' };
const form = $('create');
let currentPair;
let reviewUrl;
let resultsRequest = 0;
let demoAvailable = false;

function message(id, text, error = false) {
  $(id).textContent = text;
  $(id).classList.toggle('error', error);
}

function element(tag, text, className) {
  const result = document.createElement(tag);
  if (text) result.textContent = text;
  if (className) result.className = className;
  return result;
}

async function request(path, body) {
  const options = body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  };
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '请求失败。');
  return result;
}

function photo(url, caption, ratio) {
  const figure = element('figure', '', 'picture');
  if (ratio === '3:4') figure.classList.add('portrait');
  const img = element('img');
  img.src = url;
  img.alt = caption;
  figure.append(img, element('figcaption', caption));
  return figure;
}

function showPair(pair) {
  currentPair = pair;
  reviewUrl = null;
  $('preview-subtitle').textContent = pair.title + ' · ' + modeNames[pair.mode];
  $('ratio').textContent = pair.ratio;
  $('preview-images').replaceChildren(
    photo(pair.images.reference, '商品原图', pair.ratio),
    photo(pair.images.baseline, '基线封面', pair.ratio),
    photo(pair.images.candidate, '候选封面', pair.ratio),
  );
  $('review-links').hidden = !pair.id;
  message('link-status', '');
  $('preview-help').textContent = pair.mode === 'demo'
    ? '三张图片均为生成的演示素材。'
    : '盲评页用方案 A、B 显示两版封面，隐藏制作方式。';
}

const sample = { title: 'TIDE 面霜', ratio: '1:1', mode: 'demo', images: {
  reference: '/demo/reference.jpg', baseline: '/demo/baseline.jpg', candidate: '/demo/candidate.jpg',
} };

function configureMode() {
  const comfy = $('mode').value === 'comfy';
  $('candidate-field').hidden = comfy;
  $('instruction-field').hidden = !comfy;
  form.elements.candidate.required = !comfy;
  form.elements.instruction.required = comfy;
  form.elements.candidate.disabled = comfy;
  form.elements.instruction.disabled = !comfy;
}

async function dataUrl(file) {
  if (!(file instanceof File) || !file.size) throw new Error('请先选择所需图片。');
  if (file.size > 6_000_000) throw new Error('单张图片不能超过 6 MB。');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('读取图片失败，请重新选择。'));
    reader.readAsDataURL(file);
  });
}

async function createPair(build, waiting) {
  $('demo').disabled = $('submit-create').disabled = true;
  message('create-status', waiting);
  try {
    const pair = await request('/api/pairs', await build());
    showPair(pair);
    message('create-status', '评审任务已创建。');
  } catch (error) {
    message('create-status', error.message, true);
  } finally {
    $('demo').disabled = !demoAvailable;
    $('submit-create').disabled = false;
  }
}

function reviewLink(newReviewer = false) {
  if (!reviewUrl || newReviewer) {
    const url = new URL('/', location.origin);
    url.searchParams.set('review', currentPair.id);
    url.searchParams.set('reviewer', crypto.randomUUID());
    reviewUrl = url.href;
  }
  return reviewUrl;
}

function bytesLink(data, filename) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const anchor = element('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function issueLine(values) {
  return Object.entries(values).map(([name, count]) => name + ' ' + count + ' 次').join('、') || '暂无记录';
}

async function showResults() {
  const requestId = ++resultsRequest;
  message('results-status', '正在读取评审…');
  try {
    const rows = await request('/api/pairs');
    if (requestId !== resultsRequest) return;
    message('results-status', rows.length ? '' : '还没有任务。先到「生成与送审」创建一组对比。');
    $('result-list').replaceChildren(...rows.map(pair => {
      const article = element('article', '', 'result sheet');
      const votes = pair.votes;
      article.append(element('h2', pair.title),
        element('p', modeNames[pair.mode] + ' · ' + pair.ratio + ' · ' + pair.count + ' 份评审'),
        element('p', '仅基线 ' + votes.baseline + ' · 仅候选 ' + votes.candidate + ' · 都可发布 ' + votes.tie + ' · 都不可发布 ' + votes.neither),
        element('p', '基线问题：' + issueLine(pair.issues.baseline) + ' ｜ 候选问题：' + issueLine(pair.issues.candidate)));
      if (pair.baselineSeconds != null || pair.generationSeconds != null) {
        article.append(element('p', '基线手动填报：' + (pair.baselineSeconds == null ? '未记录' : pair.baselineSeconds + ' 秒')
          + ' ｜ ComfyUI 请求到返回：' + (pair.generationSeconds == null ? '未记录' : pair.generationSeconds + ' 秒')));
      }
      const open = element('button', '打开任务', 'secondary');
      open.addEventListener('click', () => { showPair(pair); tab(false); });
      article.append(open);
      return article;
    }));
  } catch (error) {
    if (requestId === resultsRequest) message('results-status', error.message, true);
  }
}

function tab(results) {
  $('workspace').hidden = results;
  $('results').hidden = !results;
  $('results-tab').removeAttribute('aria-current');
  $('work-tab').removeAttribute('aria-current');
  $(results ? 'results-tab' : 'work-tab').setAttribute('aria-current', 'page');
  if (results) showResults();
}

async function startBlind(id, reviewer) {
  $('workspace').hidden = true;
  $('navigation').hidden = true;
  $('blind').hidden = false;
  const path = '/api/pairs/' + encodeURIComponent(id) + '/blind?reviewer=' + encodeURIComponent(reviewer || '');
  try {
    const pair = await request(path);
    $('blind-title').textContent = pair.title + ' · 封面盲评';
    if (pair.completed) {
      message('blind-status', '这份评审已提交。');
      return;
    }
    const figures = [[pair.reference, '商品原图'], [pair.a, '方案 A', 'a'], [pair.b, '方案 B', 'b']];
    $('blind-images').replaceChildren(...figures.map(([url, caption, key]) => {
      const article = element('article', '', 'sheet');
      article.append(photo(url, caption, pair.ratio));
      if (!key) return article;
      const field = element('fieldset', '', 'issues');
      field.append(element('legend', '标记发现的问题（可多选）'));
      for (const issue of issues) {
        const label = element('label');
        const check = element('input');
        check.type = 'checkbox';
        check.name = key;
        check.value = issue;
        label.append(check, ' ' + issue);
        field.append(label);
      }
      article.append(field);
      return article;
    }));
    $('blind-form').hidden = false;
    $('blind-form').addEventListener('submit', async event => {
      event.preventDefault();
      const answers = new FormData(event.currentTarget);
      $('submit-vote').disabled = true;
      try {
        await request(path, { choice: answers.get('choice'), a: answers.getAll('a'), b: answers.getAll('b') });
        $('blind-form').hidden = true;
        message('blind-status', '评审已提交。');
      } catch (error) {
        message('blind-status', error.message, true);
        $('submit-vote').disabled = false;
      }
    });
  } catch (error) { message('blind-status', error.message, true); }
}

function startWorkspace() {
  request('/api/status').then(status => {
    $('connection').textContent = status.comfy ? 'ComfyUI 已连接' : 'ComfyUI 未配置或离线';
    $('connection').classList.toggle('ready', status.comfy);
    demoAvailable = status.demo;
    $('demo').disabled = !demoAvailable || $('submit-create').disabled;
    if (status.demo && !currentPair) showPair(sample);
    if (!status.demo && !currentPair) $('preview-help').textContent = '导入三张图片即可创建对比。';
  }).catch(error => { $('connection').textContent = error.message; });
  configureMode();
  $('mode').addEventListener('change', configureMode);
  $('work-tab').addEventListener('click', () => tab(false));
  $('results-tab').addEventListener('click', () => tab(true));
  $('demo').addEventListener('click', () => createPair(
    async () => ({ title: sample.title, mode: 'demo', ratio: sample.ratio }), '正在创建演示任务…'));
  form.addEventListener('submit', event => {
    event.preventDefault();
    const fields = new FormData(form);
    const mode = fields.get('mode');
    createPair(async () => {
      const [reference, baseline, candidate] = await Promise.all([
        dataUrl(fields.get('reference')), dataUrl(fields.get('baseline')),
        mode === 'manual' ? dataUrl(fields.get('candidate')) : null,
      ]);
      return { title: fields.get('title'), ratio: fields.get('ratio'), mode, reference, baseline, candidate,
        baselineSeconds: fields.get('baselineSeconds'), instruction: fields.get('instruction') };
    }, mode === 'comfy' ? '正在等待 ComfyUI 生成，最长约 4 分钟…' : '正在创建评审任务…');
  });
  $('open-review').addEventListener('click', () => window.open(reviewLink(true), '_blank', 'noopener'));
  $('copy-review').addEventListener('click', async () => {
    const url = reviewLink(true);
    try {
      await navigator.clipboard.writeText(url);
      message('link-status', '已复制一人一份的评审链接。本机链接可在当前电脑打开。');
    } catch { message('link-status', url); }
  });
  $('export-task').addEventListener('click', async () => {
    try {
      const data = await request('/api/pairs/' + currentPair.id + '/label-task');
      bytesLink(data, 'cover-label-task.json');
      const note = $('link-status');
      const config = element('a', '下载标注配置 XML');
      config.href = '/label-config.xml';
      config.download = 'label-config.xml';
      message('link-status', '将任务 JSON 导入 Label Studio。首次使用请先 ');
      note.append(config, '。');
    } catch (error) { message('link-status', error.message, true); }
  });
  $('import-button').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', async event => {
    const [file] = event.target.files;
    if (!file) return;
    try {
      const rows = JSON.parse(await file.text());
      const output = await request('/api/label-import', rows);
      await showResults();
      message('results-status', '已同步 ' + output.count + ' 份标注。重复导入同一标注会更新原记录。');
    } catch (error) { message('results-status', error.message, true); }
    finally { event.target.value = ''; }
  });
}

const params = new URLSearchParams(location.search);
if (params.has('review')) startBlind(params.get('review'), params.get('reviewer'));
else startWorkspace();
