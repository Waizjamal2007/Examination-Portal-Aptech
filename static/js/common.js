const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function api(url, { method = 'GET', body } = {}) {
  const opt = { method, headers: {}, credentials: 'same-origin' };
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const r = await fetch(url, opt);
  let data = {};
  try { data = await r.json(); } catch (e) {}
  if (!r.ok) { const e = new Error(data.error || `Request failed (${r.status})`); e.status = r.status; e.data = data; throw e; }
  return data;
}

function toast(msg, type = 'info', ms = 3800) {
  let w = $('.toast-wrap');
  if (!w) { w = document.createElement('div'); w.className = 'toast-wrap'; w.setAttribute('role', 'status'); document.body.appendChild(w); }
  const t = document.createElement('div');
  t.className = 'toast ' + type; t.textContent = msg; w.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

function busy(btn, on, label) {
  if (on) { btn.dataset.html = btn.innerHTML; btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>${esc(label || 'Please wait…')}`; }
  else { btn.disabled = false; if (btn.dataset.html) btn.innerHTML = btn.dataset.html; }
}

function confirmBox(title, text, okLabel = 'Confirm', danger = false) {
  return new Promise(res => {
    const bg = document.createElement('div');
    bg.className = 'modal-bg';
    bg.innerHTML = `<div class="modal" style="max-width:440px" role="dialog" aria-modal="true">
      <h3>${esc(title)}</h3><p style="color:var(--muted);margin-bottom:22px">${esc(text)}</p>
      <div class="actions" style="justify-content:flex-end"><button class="btn btn-outline" data-x>Cancel</button>
      <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-ok>${esc(okLabel)}</button></div></div>`;
    document.body.appendChild(bg);
    const done = v => { bg.remove(); res(v); };
    bg.querySelector('[data-x]').onclick = () => done(false);
    bg.querySelector('[data-ok]').onclick = () => done(true);
    bg.querySelector('[data-ok]').focus();
  });
}

/* ---------------- VS Code editor (Monaco) shared by admin + student ---------------- */
const MONACO = 'https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.45.0/min';
const EDITOR_OPTS = {
  theme: 'vs-dark', automaticLayout: true, fontSize: 14, tabSize: 4, insertSpaces: true, minimap: { enabled: false },
  scrollBeyondLastLine: false, fontFamily: "'IBM Plex Mono', Consolas, monospace", lineNumbers: 'on',
  autoIndent: 'full', formatOnType: true, formatOnPaste: true, autoClosingBrackets: 'always', autoClosingQuotes: 'always',
  quickSuggestions: true, suggestOnTriggerCharacters: true, parameterHints: { enabled: true },
  bracketPairColorization: { enabled: true }, guides: { indentation: true, bracketPairs: true },
  renderLineHighlight: 'all', cursorBlinking: 'smooth', smoothScrolling: true, mouseWheelZoom: true, padding: { top: 8 }
};
let _monaco = null;
function loadMonaco() {
  if (_monaco) return _monaco;
  _monaco = new Promise(resolve => {
    window.MonacoEnvironment = { getWorkerUrl: () => 'data:text/javascript;charset=utf-8,' + encodeURIComponent(
      `self.MonacoEnvironment={baseUrl:'${MONACO}/'};importScripts('${MONACO}/vs/base/worker/workerMain.js');`) };
    const s = document.createElement('script');
    s.src = MONACO + '/vs/loader.js';
    s.onerror = () => resolve(false);
    s.onload = () => {
      require.config({ paths: { vs: MONACO + '/vs' } });
      require(['vs/editor/editor.main'], () => {
        const js = monaco.languages.typescript.javascriptDefaults;
        js.setCompilerOptions({ target: monaco.languages.typescript.ScriptTarget.ES2020, allowNonTsExtensions: true, lib: ['es2020', 'dom'] });
        // no red lines for beginner code, and no strike-through on document.write
        js.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false, noSuggestionDiagnostics: true });
        monaco.editor.setTheme('vs-dark');
        resolve(true);
      }, () => resolve(false));
    };
    document.head.appendChild(s);
  });
  return _monaco;
}
/* text with ```js code``` blocks -> safe HTML, code shown line by line */
function richText(t) {
  const re = /```[a-z]*\n?([\s\S]*?)```/gi;
  let out = '', last = 0, m;
  const txt = x => x.trim() ? `<div style="white-space:pre-wrap">${esc(x.trim())}</div>` : '';
  while ((m = re.exec(t || ''))) { out += txt(t.slice(last, m.index)) + `<pre class="code" data-lang="javascript">${esc(m[1].replace(/\s+$/, ''))}</pre>`; last = re.lastIndex; }
  return out + txt((t || '').slice(last));
}
/* VS Code colours on every <pre class="code"> inside root */
function colorize(root) {
  if (!window.monaco || !root) return;
  root.querySelectorAll('pre.code:not([data-c])').forEach(el => {
    el.dataset.c = 1; el.setAttribute('data-lang', el.getAttribute('data-lang') || 'javascript');
    monaco.editor.colorizeElement(el, { theme: 'vs-dark', tabSize: 4 });
  });
}
