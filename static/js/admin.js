const SYLLABUS = ['if / else', 'else if', 'for loop', 'functions (parameterized)', 'functions (non-parameterized)', 'arrays', 'array of objects', 'objects', 'prompt()', 'Number()', 'DOM innerHTML'];
const A = { type: 'mcq', questions: [], plan: '' };
let currentBatch = null, currentData = null, refEditors = [], monacoOK = false;
loadMonaco().then(ok => { monacoOK = ok; if (A.questions.length) renderQs(); });
const r2 = n => Math.round(n * 100) / 100;

/* ---------------- navigation ---------------- */
function go(v) {
  $$('.sidebar button').forEach(b => b.classList.toggle('active', b.dataset.view === v));
  $$('.view').forEach(x => x.classList.toggle('hidden', x.id !== 'view-' + v));
  if (v === 'exams') loadExams();
}
$$('.sidebar button').forEach(b => b.onclick = () => go(b.dataset.view));
$('#logout').onclick = async () => { await api('/api/admin/logout', { method: 'POST' }).catch(() => {}); location.href = '/Admin/login'; };

/* ---------------- research bar ---------------- */
$('#chips').innerHTML = `<button class="chip solid" data-all>Whole syllabus</button>` + SYLLABUS.map(t => `<button class="chip">${esc(t)}</button>`).join('');
$$('#chips .chip').forEach(c => c.onclick = () => {
  const inp = $('#topics');
  if (c.hasAttribute('data-all')) { inp.value = SYLLABUS.join(', '); return; }
  const cur = inp.value.split(',').map(s => s.trim()).filter(Boolean);
  if (!cur.includes(c.textContent)) cur.push(c.textContent);
  inp.value = cur.join(', ');
});
$('#topics').addEventListener('keydown', e => { if (e.key === 'Enter') $('#gen').click(); });

$$('#seg button').forEach(b => b.onclick = async () => {
  if (b.dataset.t === A.type) return;
  if (A.questions.length && !(await confirmBox('Change paper type?', 'The questions you generated will be cleared.', 'Change type'))) return;
  A.type = b.dataset.t; A.questions = []; A.plan = '';
  $$('#seg button').forEach(x => x.classList.toggle('on', x === b));
  renderQs();
});

$('#gen').onclick = async () => {
  const topics = $('#topics').value.trim(), count = +$('#count').value;
  if (!topics) return toast('Type the topics you want to research.', 'error');
  if (!(count >= 1 && count <= 40)) return toast('Number of questions must be between 1 and 40.', 'error');
  const b = $('#gen'); busy(b, true, 'Researching…');
  try {
    const d = await api('/api/admin/generate', { method: 'POST', body: { topics, type: A.type, count } });
    A.questions = d.questions; A.plan = d.plan;
    distribute(); renderQs();
    toast(`${d.questions.length} questions ready for review.`, 'success');
    $('#review').scrollIntoView({ behavior: 'smooth' });
  } catch (e) { toast(e.message, 'error', 7000); }
  finally { busy(b, false); }
};

/* ---------------- review ---------------- */
function distribute() {
  const n = A.questions.length; if (!n) return;
  const avail = Math.max(0, (+$('#total').value || 0) - 1);
  const per = Math.floor(avail / n * 100) / 100;
  A.questions.forEach(q => q.marks = per);
  A.questions[n - 1].marks = r2(per + (avail - per * n));
}
function renderQs() {
  refEditors.forEach(e => e.dispose()); refEditors = [];
  $('#review').classList.toggle('hidden', !A.questions.length);
  $('#plan').textContent = A.plan || 'Questions added manually.';
  const L4 = ['A', 'B', 'C', 'D'];
  $('#qlist').innerHTML = A.questions.map((q, i) => `
    <div class="qcard" data-i="${i}">
      <div class="qhead"><div class="actions"><span class="qnum">Q${i + 1}</span><span class="tag">${esc(q.topic || 'General')}</span></div>
        <div class="actions"><label style="font-size:13px;color:var(--muted)">Marks</label>
          <input class="input" style="width:84px;padding:6px 8px" type="number" min="0" step="0.25" data-f="marks" value="${q.marks}">
          <button class="btn btn-ghost btn-sm" data-del>Remove</button></div></div>
      <textarea class="input" data-f="question" rows="${Math.min(14, (q.question.match(/\n/g) || []).length + 2)}" style="font-family:var(--mono);font-size:13.5px" aria-label="Question ${i + 1}">${esc(q.question)}</textarea>
      <div class="qprev">${q.question.includes('```') ? richText(q.question) : ''}</div>
      ${A.type === 'mcq' ? `
        <div class="grid g2" style="margin-top:12px">${L4.map(L => `<div class="field" style="margin:0"><label>Option ${L}</label><input class="input" data-opt="${L}" value="${esc(q.options?.[L] || '')}"></div>`).join('')}</div>
        <div class="field" style="margin:12px 0 0;max-width:200px"><label>Correct answer</label><select class="input" data-f="answer">${L4.map(L => `<option ${q.answer === L ? 'selected' : ''}>${L}</option>`).join('')}</select></div>`
      : `<div class="field" style="margin:12px 0 0"><label>Reference solution (the AI checker compares logic with this)</label>
        ${monacoOK ? `<div class="ref-editor" data-ref="${i}"></div>` : `<textarea class="input" data-f="expected" rows="${(q.expected || '').split('\n').length + 1}" style="font-family:var(--mono);font-size:13.5px">${esc(q.expected || '')}</textarea>`}</div>`}
    </div>`).join('');
  if (monacoOK) $$('#qlist .ref-editor').forEach(el => {
    const q = A.questions[+el.dataset.ref];
    const ed = monaco.editor.create(el, { ...EDITOR_OPTS, value: q.expected || '', language: 'javascript', scrollbar: { alwaysConsumeMouseWheel: false } });
    const fit = () => { el.style.height = Math.min(420, Math.max(120, ed.getContentHeight())) + 'px'; ed.layout(); };
    ed.onDidContentSizeChange(fit); fit();
    ed.onDidChangeModelContent(() => { q.expected = ed.getValue(); });
    refEditors.push(ed);
  });
  colorize($('#qlist'));
  updateSum();
}
$('#qlist').addEventListener('input', e => {
  const c = e.target.closest('.qcard'); if (!c) return;
  const q = A.questions[+c.dataset.i], f = e.target.dataset.f, o = e.target.dataset.opt;
  if (f) q[f] = f === 'marks' ? parseFloat(e.target.value) || 0 : e.target.value;
  if (o) { q.options = q.options || {}; q.options[o] = e.target.value; }
  if (f === 'marks') updateSum();
  if (f === 'question') { const pv = c.querySelector('.qprev'); pv.innerHTML = q.question.includes('```') ? richText(q.question) : ''; colorize(pv); }
});
$('#qlist').addEventListener('click', e => {
  if (!e.target.matches('[data-del]')) return;
  A.questions.splice(+e.target.closest('.qcard').dataset.i, 1); renderQs();
});
$('#addq').onclick = () => {
  A.questions.push(A.type === 'mcq'
    ? { topic: 'Custom', question: '', options: { A: '', B: '', C: '', D: '' }, answer: 'A', marks: 1 }
    : { topic: 'Custom', question: '', expected: '', marks: 1 });
  renderQs();
};
$('#dist').onclick = () => { distribute(); renderQs(); };
$('#total').addEventListener('input', updateSum);
function updateSum() {
  const s = r2(A.questions.reduce((a, q) => a + (+q.marks || 0), 0)), paper = r2(s + 1), target = +$('#total').value || 0;
  const ok = Math.abs(paper - target) < 0.01;
  $('#sum').innerHTML = `${A.questions.length} questions · ${s} marks + 1 batch code mark = <b>${paper}</b>, total set: <b>${target}</b>
    ${ok ? '<span class="badge b-pass" style="margin-left:6px">Balanced</span>' : `<span class="badge b-info" style="margin-left:6px">Paper will be out of ${target}</span>`}`;
}

/* ---------------- publish ---------------- */
$('#publish').onclick = async () => {
  const body = {
    title: $('#etitle').value.trim() || 'JavaScript Exam', type: A.type, batch_code: $('#batch').value.trim(),
    duration: +$('#duration').value * +$('#unit').value, total_marks: +$('#total').value, passing_marks: +$('#passing').value,
    questions: A.questions, plan: A.plan
  };
  if (!body.batch_code) { $('#batch').focus(); return toast('Enter a batch code.', 'error'); }
  if (!(body.duration > 0)) return toast('Set the time per student.', 'error');
  const mins = body.duration;
  const ok = await confirmBox('Publish exam?', `Batch ${body.batch_code}: ${body.questions.length} questions, ${mins >= 60 ? r2(mins / 60) + ' hour(s)' : mins + ' minutes'} per student. Students can start right away.`, 'Publish exam');
  if (!ok) return;
  const b = $('#publish'); busy(b, true, 'Publishing…');
  try {
    try { await api('/api/admin/publish', { method: 'POST', body }); }
    catch (e) {
      if (e.status !== 409) throw e;
      if (!(await confirmBox('Replace existing exam?', `Batch ${body.batch_code} already has an exam. Replacing it deletes its results.`, 'Replace', true))) return;
      await api('/api/admin/publish', { method: 'POST', body: { ...body, overwrite: true } });
    }
    toast(`Published for batch ${body.batch_code}.`, 'success');
    A.questions = []; A.plan = ''; renderQs(); go('exams');
  } catch (e) { toast(e.message, 'error', 7000); }
  finally { busy(b, false); }
};

/* ---------------- published exams ---------------- */
const dur = m => m >= 60 ? `${r2(m / 60)} h` : `${m} min`;
async function loadExams() {
  const box = $('#exams');
  box.innerHTML = '<div class="empty"><span class="spinner dark"></span></div>';
  try {
    const { exams } = await api('/api/admin/exams');
    if (!exams.length) { box.innerHTML = '<div class="empty">No exams yet. Create one from the Create exam page.</div>'; return; }
    box.innerHTML = `<table><thead><tr><th>Batch code</th><th>Title</th><th>Type</th><th>Time</th><th>Marks (pass)</th><th>Students</th><th>Status</th><th>Published</th><th></th></tr></thead><tbody>
      ${exams.map(e => `<tr><td><b>${esc(e.batch_code)}</b></td><td>${esc(e.title)}</td><td>${e.type === 'mcq' ? 'Multiple choice' : 'Q/A coding'}</td>
        <td>${dur(e.duration)}</td><td>${e.total_marks} (${e.passing_marks})</td><td>${e.attempts}</td>
        <td><span class="badge ${e.active ? 'b-pass' : 'b-mute'}">${e.active ? 'Open' : 'Closed'}</span></td><td>${esc(e.created)}</td>
        <td><div class="actions" data-b="${esc(e.batch_code)}"><button class="btn btn-primary btn-sm" data-a="res">Results</button>
          <button class="btn btn-outline btn-sm" data-a="toggle">${e.active ? 'Close' : 'Reopen'}</button>
          <button class="btn btn-ghost btn-sm" data-a="del">Delete</button></div></td></tr>`).join('')}</tbody></table>`;
  } catch (e) { box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
}
$('#refresh').onclick = loadExams;
$('#exams').addEventListener('click', async e => {
  const btn = e.target.closest('[data-a]'); if (!btn) return;
  const batch = btn.parentElement.dataset.b, enc = encodeURIComponent(batch);
  if (btn.dataset.a === 'res') return loadResults(batch);
  try {
    if (btn.dataset.a === 'toggle') {
      const d = await api(`/api/admin/exam/${enc}/toggle`, { method: 'POST' });
      toast(d.active ? `Batch ${batch} reopened.` : `Batch ${batch} closed to new students.`, 'success');
    } else if (btn.dataset.a === 'del') {
      if (!(await confirmBox('Delete exam?', `This permanently deletes batch ${batch} and all its results.`, 'Delete', true))) return;
      await api(`/api/admin/exam/${enc}`, { method: 'DELETE' });
      if (currentBatch === batch) $('#rescard').classList.add('hidden');
      toast(`Batch ${batch} deleted.`, 'success');
    }
    loadExams();
  } catch (x) { toast(x.message, 'error'); }
});

/* ---------------- results ---------------- */
async function loadResults(batch) {
  currentBatch = batch;
  const card = $('#rescard'), box = $('#results');
  card.classList.remove('hidden');
  $('#restitle').textContent = `Results for batch ${batch}`;
  $('#resexport').href = `/api/admin/export/${encodeURIComponent(batch)}`;
  box.innerHTML = '<div class="empty"><span class="spinner dark"></span> Checking papers…</div>';
  $('#stats').innerHTML = '';
  card.scrollIntoView({ behavior: 'smooth' });
  try {
    const d = currentData = await api(`/api/admin/results/${encodeURIComponent(batch)}`);
    const subs = d.attempts.filter(a => a.status === 'submitted' && a.result);
    const passed = subs.filter(a => a.result.passed).length;
    const pending = subs.filter(a => !a.result.ai_ok).length;
    const avg = subs.length ? r2(subs.reduce((s, a) => s + a.result.obtained, 0) / subs.length) : 0;
    $('#stats').innerHTML = [['Submitted', subs.length], ['Writing now', d.attempts.length - subs.length], ['Passed', passed], ['Failed', subs.length - passed], ['Average', `${avg} / ${d.exam.total_marks}`]]
      .map(([k, v]) => `<div class="stat"><b>${v}</b>${k}</div>`).join('');
    $('#recheck').classList.toggle('hidden', !pending);
    $('#recheck').textContent = `Re-check pending (${pending})`;
    if (!d.attempts.length) { box.innerHTML = '<div class="empty">No student has started this exam yet.</div>'; return; }
    box.innerHTML = `<table><thead><tr><th>#</th><th>Student</th><th>Faculty</th><th>Class timings</th><th>Batch mark</th><th>Correct</th><th>Wrong</th><th>Marks</th><th>Result</th><th>Tab switches</th><th>Submitted</th><th></th></tr></thead><tbody>
      ${d.attempts.map((a, i) => {
        const r = a.result, sub = a.status === 'submitted' && r;
        const res = !sub ? '<span class="badge b-info">Writing</span>' : !r.ai_ok ? '<span class="badge b-warn">AI pending</span>' : `<span class="badge ${r.passed ? 'b-pass' : 'b-fail'}">${r.passed ? 'Pass' : 'Fail'}</span>`;
        return `<tr><td>${i + 1}</td><td><b>${esc(a.name)}</b></td><td>${esc(a.faculty)}</td><td>${esc(a.timing)}</td>
          <td>${sub ? r.batch_mark : '–'}</td><td>${sub ? r.correct : '–'}</td><td>${sub ? r.wrong : '–'}</td>
          <td>${sub ? `<b>${r.obtained}</b> / ${r.total}` : '–'}</td><td>${res}</td><td>${a.tab_switches}</td>
          <td>${esc(a.submitted || a.started)}${a.auto ? ' <span class="tag">auto</span>' : ''}</td>
          <td>${sub ? `<button class="btn btn-outline btn-sm" data-view="${i}">View paper</button>` : ''}</td></tr>`;
      }).join('')}</tbody></table>`;
  } catch (e) { box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
}
$('#resrefresh').onclick = () => currentBatch && loadResults(currentBatch);
$('#recheck').onclick = async () => {
  const b = $('#recheck'); busy(b, true, 'Re-checking…');
  try { const d = await api(`/api/admin/regrade/${encodeURIComponent(currentBatch)}`, { method: 'POST' }); toast(`${d.done} paper(s) re-checked${d.remaining ? `, ${d.remaining} left` : ''}.`, 'success'); }
  catch (e) { toast(e.message, 'error'); }
  finally { busy(b, false); loadResults(currentBatch); }
};
$('#results').addEventListener('click', e => {
  const b = e.target.closest('[data-view]'); if (!b) return;
  const a = currentData.attempts[+b.dataset.view], ex = currentData.exam, det = a.result.details;
  const qmap = Object.fromEntries(ex.questions.map(q => [q.id, q]));
  const order = a.order.length ? a.order : ex.questions.map(q => q.id);
  const body = order.map((id, i) => {
    const q = qmap[id], d = det[id] || {}, ans = a.answers[id];
    if (!q) return '';
    let given;
    if (ex.type === 'mcq') given = ans ? `<p><b>${ans}</b>. ${esc(q.options[ans])}</p><p style="color:var(--muted);font-size:13.5px">Correct: ${q.answer}. ${esc(q.options[q.answer])}</p>` : '<p style="color:var(--muted)">Not answered</p>';
    else given = ans && (ans.js || '').trim() ? `<pre class="code">${esc(ans.js)}</pre>${ans.html && ans.html.trim() !== '<div id="output"></div>' ? `<pre class="code" data-lang="html">${esc(ans.html)}</pre>` : ''}` : '<p style="color:var(--muted)">Not answered</p>';
    return `<div class="qcard"><div class="qhead"><span class="qnum">Q${i + 1}</span><span class="badge ${d.correct ? 'b-pass' : 'b-fail'}">${d.score ?? 0} / ${q.marks}</span></div>
      <div style="margin-bottom:8px">${richText(q.question)}</div>${given}${d.feedback ? `<p style="font-size:13.5px;color:#30425d;margin-top:8px">AI: ${esc(d.feedback)}</p>` : ''}</div>`;
  }).join('');
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal" role="dialog" aria-modal="true"><div class="card-head"><h3 style="margin:0">${esc(a.name)} · ${a.result.obtained} / ${a.result.total}</h3><button class="btn btn-outline btn-sm" data-x>Close</button></div>
    <p style="color:var(--muted);margin-bottom:14px">${esc(a.faculty)} · ${esc(a.timing)} · Batch code typed: <b>${esc(a.batch_entered)}</b> (${a.result.batch_mark} mark)</p>${body}</div>`;
  document.body.appendChild(bg); colorize(bg);
  bg.onclick = ev => { if (ev.target === bg || ev.target.matches('[data-x]')) bg.remove(); };
});
