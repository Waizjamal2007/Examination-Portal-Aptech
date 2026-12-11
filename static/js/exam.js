const DEFAULT_HTML = '<div id="output"></div>\n';
const S = { questions: [], answers: {}, idx: 0, type: 'mcq', endsAt: 0, offset: 0, tabs: 0, dirty: false, submitting: false, done: false };
let editor = null, models = {}, lang = 'javascript', autoRun = true, runTimer = null, timers = [];

/* ---------------- startup ---------------- */
(async function init() {
  let d;
  try { d = await api('/api/user/start', { method: 'POST' }); }
  catch (e) { if (e.status === 401) location.href = '/User/login'; else { $('#qtext').textContent = e.message; } return; }
  if (d.submitted || d.expired) return finish(d.message);
  Object.assign(S, { questions: d.questions, answers: d.answers || {}, type: d.type, endsAt: d.ends_at * 1000, offset: d.server_now * 1000 - Date.now(), tabs: d.tab_switches || 0 });
  $('#title').textContent = d.title; $('#sname').textContent = d.name;
  if (S.type === 'qa') { $('#wb').classList.remove('hidden'); $('#opts').classList.add('hidden'); await setupEditor(); }
  else loadMonaco().then(() => colorize($('#qtext')));
  buildPalette(); show(0); tick();
  timers.push(setInterval(tick, 1000), setInterval(save, 20000));
})();

/* ---------------- timer ---------------- */
function tick() {
  if (S.done) return;
  const left = Math.max(0, S.endsAt - (Date.now() + S.offset)), s = Math.floor(left / 1000);
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60, p = n => String(n).padStart(2, '0');
  $('#timer').textContent = (h ? p(h) + ':' : '') + p(m) + ':' + p(sec);
  $('#timer').classList.toggle('low', s < 300);
  if (s === 300) toast('5 minutes left.', 'warn', 5000);
  if (left <= 0 && !S.submitting) submit(true);
}

/* ---------------- palette & navigation ---------------- */
function answered(q) {
  const a = S.answers[q.id];
  if (S.type === 'mcq') return !!a;
  return !!(a && (a.js || '').replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '').trim());
}
function buildPalette() {
  $('#pal').innerHTML = S.questions.map((q, i) => `<button class="pbtn" data-i="${i}" aria-label="Question ${i + 1}">${i + 1}</button>`).join('');
  $$('#pal .pbtn').forEach(b => b.onclick = () => show(+b.dataset.i));
}
function updatePalette() {
  $$('#pal .pbtn').forEach((b, i) => { b.classList.toggle('cur', i === S.idx); b.classList.toggle('done', answered(S.questions[i])); });
}
function show(i) {
  capture();
  S.idx = i;
  const q = S.questions[i], last = i === S.questions.length - 1;
  $('#qno').textContent = `Question ${i + 1} of ${S.questions.length}`;
  $('#qtopic').textContent = q.topic || 'General';
  $('#qmarks').textContent = `${q.marks} mark${q.marks == 1 ? '' : 's'}`;
  $('#qtext').innerHTML = richText(q.question); colorize($('#qtext'));
  S.type === 'mcq' ? renderOptions(q) : bindEditor(q);
  $('#prev').disabled = i === 0;
  $('#next').classList.toggle('hidden', last);
  $('#submit').classList.toggle('hidden', !last);
  updatePalette();
  window.scrollTo({ top: 0 });
}
$('#prev').onclick = () => S.idx > 0 && show(S.idx - 1);
$('#next').onclick = () => { S.idx < S.questions.length - 1 && show(S.idx + 1); save(); };
$('#submit').onclick = () => submit(false);

/* ---------------- multiple choice ---------------- */
function renderOptions(q) {
  const box = $('#opts'); box.innerHTML = '';
  ['A', 'B', 'C', 'D'].forEach(L => {
    if (q.options?.[L] == null) return;
    const b = document.createElement('button');
    const sel = S.answers[q.id] === L;
    b.className = 'opt' + (sel ? ' sel' : ''); b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', sel);
    b.innerHTML = `<span class="letter">${L}</span><span class="otext"></span>`;
    b.querySelector('.otext').textContent = q.options[L];
    b.onclick = () => { S.answers[q.id] = L; S.dirty = true; renderOptions(q); updatePalette(); };
    box.appendChild(b);
  });
}

/* ---------------- code editor (Monaco = VS Code editor) ---------------- */
async function setupEditor() {
  if (!(await loadMonaco())) return useFallback();
  editor = monaco.editor.create($('#editor'), { ...EDITOR_OPTS, wordWrap: 'on' });
  editor.onDidChangeModelContent(() => { S.dirty = true; capture(); updatePalette(); scheduleRun(); });
}
function useFallback() {
  $('#editor').classList.add('hidden'); $('#fallback').classList.remove('hidden');
  $('#fallback').addEventListener('input', () => { S.dirty = true; capture(); updatePalette(); scheduleRun(); });
  $('#fallback').addEventListener('keydown', e => {
    if (e.key !== 'Tab') return;
    e.preventDefault(); const t = e.target, p = t.selectionStart;
    t.value = t.value.slice(0, p) + '  ' + t.value.slice(t.selectionEnd); t.selectionStart = t.selectionEnd = p + 2;
  });
}
function ans(q) { return S.answers[q.id] || (S.answers[q.id] = { js: '', html: DEFAULT_HTML }); }
function bindEditor(q) {
  const a = ans(q);
  if (editor) {
    if (!models[q.id]) {
      models[q.id] = { js: monaco.editor.createModel(a.js || '', 'javascript'), html: monaco.editor.createModel(a.html ?? DEFAULT_HTML, 'html') };
      models[q.id].js.updateOptions({ tabSize: 4, insertSpaces: true }); models[q.id].html.updateOptions({ tabSize: 4, insertSpaces: true });
    }
    editor.setModel(models[q.id][lang === 'javascript' ? 'js' : 'html']);
    editor.focus();
  } else {
    $('#fallback').value = lang === 'javascript' ? a.js : a.html;
  }
  runPreview(true);
}
function capture() {
  if (S.type !== 'qa' || !S.questions.length) return;
  const q = S.questions[S.idx], a = ans(q);
  if (editor) { if (models[q.id]) { a.js = models[q.id].js.getValue(); a.html = models[q.id].html.getValue(); } }
  else if (!$('#fallback').classList.contains('hidden')) { a[lang === 'javascript' ? 'js' : 'html'] = $('#fallback').value; }
}
$$('.tabs button').forEach(b => b.onclick = () => {
  capture(); lang = b.dataset.lang;
  $$('.tabs button').forEach(x => x.classList.toggle('on', x === b));
  bindEditor(S.questions[S.idx]);
});

/* ---------------- live preview ---------------- */
function buildDoc(html, js, auto) {
  const stub = auto
    ? "window.prompt=function(){send('warn',['prompt() is skipped in auto refresh. Press Run to answer it.']);return null};window.alert=function(m){send('alert',[m])};"
    : '';
  const safe = js.replace(/<\/script/gi, '<\\/script');
  return `<!doctype html><html><head><meta charset="utf-8"><style>body{font-family:'Times New Roman',serif;font-size:16px;padding:12px;color:#000;line-height:1.5}</style></head><body>${html}
<script>(function(){window.send=function(t,a){parent.postMessage({__exam:1,t:t,m:a.map(function(x){try{return typeof x==='object'?JSON.stringify(x):String(x)}catch(e){return String(x)}}).join(' ')},'*')};
['log','info','warn','error'].forEach(function(k){var o=console[k];console[k]=function(){send(k,[].slice.call(arguments));o.apply(console,arguments)}});
window.onerror=function(m){send('error',[m]);return true};${stub}})();<\/script>
<script>${safe}<\/script></body></html>`;
}
function scheduleRun() { if (!autoRun) return; clearTimeout(runTimer); runTimer = setTimeout(() => runPreview(true), 700); }
function runPreview(auto) {
  if (S.type !== 'qa') return;
  const a = ans(S.questions[S.idx]);
  $('#console').innerHTML = '<div class="console-title">Output panel: alerts (during auto refresh) and errors. Press Run to see real alert and prompt popups.</div>';
  $('#preview').srcdoc = buildDoc(a.html || '', a.js || '', auto);
}
$('#run').onclick = () => { capture(); runPreview(false); };
$('#auto').onchange = e => { autoRun = e.target.checked; };
window.addEventListener('message', e => {
  const d = e.data;
  if (!d || !d.__exam || e.source !== $('#preview').contentWindow) return;
  const line = document.createElement('div');
  line.className = d.t;
  line.textContent = (d.t === 'error' ? '✖ ' : d.t === 'warn' ? '! ' : d.t === 'alert' ? 'alert › ' : '› ') + d.m;
  $('#console').appendChild(line); $('#console').scrollTop = 1e9;
});

/* ---------------- save / submit ---------------- */
async function save() {
  if (S.submitting || S.done) return;
  capture();
  if (!S.dirty) return;
  try { await api('/api/user/save', { method: 'POST', body: { answers: S.answers, tab_switches: S.tabs } }); S.dirty = false; }
  catch (e) { if (e.status === 409) finish('Your time ended, so your exam was submitted automatically.'); }
}
async function submit(auto) {
  if (S.submitting || S.done) return;
  capture();
  if (!auto) {
    const left = S.questions.filter(q => !answered(q)).length;
    const ok = await confirmBox('Submit exam?', (left ? `${left} question${left > 1 ? 's are' : ' is'} still unanswered. ` : '') + 'After submitting you cannot change any answer.', 'Submit exam');
    if (!ok) return;
  }
  S.submitting = true;
  $('#overmsg').textContent = auto ? 'Time is up. Submitting your exam…' : 'Submitting your exam…';
  $('#overlay').classList.remove('hidden');
  for (let i = 0; i < 4; i++) {
    try {
      await api('/api/user/submit', { method: 'POST', body: { answers: S.answers, tab_switches: S.tabs, auto } });
      return finish(auto ? 'Your time ended, so your exam was submitted automatically.' : 'Your answers have been recorded.');
    } catch (e) {
      if (e.status === 401 || e.status === 404) return finish('Your exam has been submitted.');
      await new Promise(r => setTimeout(r, 2500));
    }
  }
  $('#overlay').classList.add('hidden');
  S.submitting = false;
  toast('Could not reach the server. Check your internet; the exam will retry.', 'error', 6000);
}
function finish(msg) {
  S.done = true; timers.forEach(clearInterval);
  $('#overlay').classList.add('hidden'); $('#shell').classList.add('hidden');
  $('#timer').classList.add('hidden'); $('#donemsg').textContent = msg || '';
  $('#done').classList.remove('hidden');
}

/* ---------------- tab switch tracking ---------------- */
document.addEventListener('visibilitychange', () => {
  if (S.done || !S.questions.length) return;
  if (document.hidden) { S.tabs++; S.dirty = true; }
  else toast(`You left the exam window (${S.tabs} time${S.tabs > 1 ? 's' : ''}). This is reported to your instructor.`, 'warn', 5000);
});
window.addEventListener('beforeunload', e => { if (!S.done && S.questions.length) { save(); e.preventDefault(); e.returnValue = ''; } });
