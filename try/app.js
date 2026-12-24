(function () {
  'use strict';
  const S = globalThis.ShunDa;
  const STORE_KEY = 'shunda.v1';
  const $ = (id) => document.getElementById(id);

  const ta = $('ta'), comp = $('comp'), candBox = $('cand');

  // ── 儲存 ──
  function loadStore() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch (e) { return {}; }
  }
  let saveTimer = 0;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify({
          user: user.toJSON(), stats: composer.stats, daily: composer.daily, symbols: { order: composer.symConfig.order, favs: composer.symConfig.favs, recent: composer.symConfig.recent, last: composer.symConfig.last }, customTests, mode: composer.mode, strict: composer.opts.strict, myWords,
        }));
      } catch (e) { /* 私密視窗等情況存不了，不影響使用 */ }
    }, 300);
  }

  const stored = loadStore();
  const dict = new S.Dictionary(globalThis.ZHUYIN_DICT);
  const SEED = globalThis.ZHUYIN_SEED || { learning: {}, tests: [] };
  const user = new S.UserModel(stored.user, SEED.learning);
  const lm = globalThis.ZHUYIN_LM ? new S.LanguageModel(globalThis.ZHUYIN_LM) : null;
  const engine = new S.Engine(dict, user, lm);
  const composer = new S.Composer(engine, { strict: stored.strict !== false });
  if (stored.stats) Object.assign(composer.stats, stored.stats);
  if (stored.daily) composer.daily = stored.daily;
  if (stored.symbols) composer.symConfig = Object.assign({ order: [], favs: [], recent: [], last: '' }, stored.symbols);
  if (stored.mode === 'en') composer.mode = 'en';
  let customTests = Array.isArray(stored.customTests) ? stored.customTests : [];

  // ── 我的詞典 ──
  let myWords = typeof stored.myWords === 'string' ? stored.myWords : '';
  let myEnglish = [];
  function applyMyWords() {
    const r = S.parseMyWords(myWords, dict);
    user.setMyWords(r.zh);
    dict.setMyEnglish(r.en, myEnglish);
    myEnglish = r.en;
    return r;
  }
  applyMyWords();
  $('myWords').value = myWords;
  $('myWordsSave').addEventListener('click', () => {
    myWords = $('myWords').value;
    const r = applyMyWords();
    save();
    $('myWordsStatus').textContent = `已儲存：中文 ${r.zh.length} 個、英文 ${r.en.length} 個` + (r.bad.length ? `；看不懂：${r.bad.slice(0, 3).join('、')}` : '');
  });
  $('loading').hidden = true;

  // ── 打字 ──
  let shiftTap = null;

  ta.addEventListener('keydown', (e) => {
    if (e.isComposing || e.key === 'Process') { $('imeWarn').hidden = false; return; }
    if (e.key === 'Shift') {
      if (!e.repeat) shiftTap = { t: Date.now(), clean: true };
      return;
    }
    if (shiftTap) shiftTap.clean = false;
    if (['Control', 'Alt', 'Meta', 'CapsLock'].includes(e.key)) return;

    const key = { code: e.code || codeFromKey(e.key), shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey };
    // 剛從英文救回中文的字按 Esc：還原成原本打的英文、切回英文
    if (restoreText && key.code === 'Escape' && composer.composing && !composer.cand && !composer.symbol) {
      e.preventDefault();
      composer.reset();
      insert(restoreText);
      restoreText = '';
      toggleMode();
      return;
    }
    if (!composer.composing) restoreText = '';
    // 要送出（Enter、標點）但還沒複審過：先複審，等結果出來再送出
    if (willCommit(key) && nnNeedsRerank()) {
      e.preventDefault();
      composer.flushPending();
      rerankNow(() => doKey(key));
      return;
    }
    if (doKey(key)) e.preventDefault();
    else if (composer.mode === 'en' && !composer.composing) recordEnKey(key);  // 英文模式打的字先記著：忘了切中文時用
  });

  // 注音組合錯誤的提示音：很短、很小聲的「嗒」
  let audio = null;
  function beep(retry) {
    try {
      audio = audio || new AudioContext();
      // 瀏覽器可能先把聲音暫停（嵌在別的網頁裡、還沒互動過），要先叫醒再播
      if (audio.state !== 'running') { if (!retry) audio.resume().then(() => beep(true), () => {}); return; }
      const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime;
      o.frequency.value = 660;
      g.gain.setValueAtTime(0.06, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
      o.connect(g).connect(audio.destination);
      o.start(t); o.stop(t + 0.07);
    } catch (e) { /* 不能發聲就算了 */ }
  }

  function doKey(key) {
    const res = composer.handleKey(key);
    // 反悔重選：剛送出的那段從文字框拿掉、回到組字區（游標前面對不上就不動）
    if (res.replace) {
      const s = ta.selectionStart;
      if (ta.selectionEnd === s && ta.value.slice(0, s).endsWith(res.replace)) { ta.setRangeText('', s - res.replace.length, s, 'end'); ta.dispatchEvent(new Event('input')); }
      else composer.reset();
    }
    if (res.beep) beep();
    if (res.moveCaret) { const p = res.moveCaret < 0 ? Math.min(ta.selectionStart, ta.selectionEnd) - (ta.selectionStart === ta.selectionEnd ? 1 : 0) : Math.max(ta.selectionStart, ta.selectionEnd) + (ta.selectionStart === ta.selectionEnd ? 1 : 0); const q = Math.max(0, Math.min(ta.value.length, p)); ta.setSelectionRange(q, q); }
    if (res.commit) afterCommit(res.commit);
    render();
    scheduleRerank();
    return res.handled;
  }

  // ── 神經網路複審（在背景執行緒跑，nn-worker.js） ──
  const NN = { worker: null, ready: false, seq: 0, timer: 0, job: null, doneSig: '', fixes: 0, ms: 0 };
  const NN_DELAY = 60; // 名單長度、權重等規則在 nn.js（NeuralLM.TOP／WEIGHT）

  function setNNStatus(text, on) {
    $('nnStatus').textContent = text;
    $('nnStatus').classList.toggle('on', !!on);
  }

  try {
    NN.worker = new Worker('nn-worker.js');
    NN.worker.onmessage = (e) => {
      const m = e.data;
      if (m.ready) { NN.ready = true; setNNStatus(m.both ? 'AI 複審：已啟用（正反兩向）' : 'AI 複審：已啟用', true); scheduleRerank(); return; }
      if (m.error) { setNNStatus('AI 複審：載入失敗'); return; }
      finishRerank(m);
    };
    NN.worker.onerror = () => { NN.worker = null; setNNStatus('AI 複審：未啟用（請用網頁版開啟）'); };
  } catch (err) {
    setNNStatus('AI 複審：未啟用（請用網頁版開啟）');
  }

  function signature() {
    return composer.syls.map((s) => s.body + (s.tone === null ? '*' : s.tone)).join(' ') + '|' + JSON.stringify(composer.locks) + '|' + composer.lastCommittedWord;
  }

  function willCommit(k) {
    if (!composer.composing || composer.cand || composer.symbol || k.alt || k.meta) return false;
    if (k.ctrl) return !!S.punctOf(k) && !composer.composing;
    return k.code === 'Enter' || k.code === 'NumpadEnter' || (!!S.punctOf(k) && !composer.composing);
  }

  function nnNeedsRerank() {
    return NN.ready && composer.syls.length > 0 && NN.doneSig !== signature();
  }

  function scheduleRerank() {
    clearTimeout(NN.timer);
    if (!NN.ready || !composer.syls.length || composer.pending || composer.cand || composer.symbol) return;
    if (NN.doneSig === signature()) return;
    NN.timer = setTimeout(() => rerankNow(), NN_DELAY);
  }

  // done：複審完（或不需要複審、逾時）之後要做的事
  function rerankNow(done) {
    clearTimeout(NN.timer);
    const sig = signature();
    const r = engine.convert(composer.syls, { locks: composer.symbolLock(composer.syls, composer.locks), leftWord: composer.lastCommittedWord, nbest: NeuralLM.TOP, beam: NeuralLM.BEAM, perState: NeuralLM.PER_STATE });
    if (!NeuralLM.shouldRerank(r.nbest)) {
      NN.doneSig = sig;
      if (done) done();
      return;
    }
    const id = ++NN.seq;
    const list = r.nbest;
    // 只打聲母時，另外讓 AI 一個字一個字自己寫句子（詞庫拼不出口語句時靠這個，例如 ㄨㄒㄗㄧㄕㄐ → 我現在要睡覺）
    const gen = S.hasAbbr(composer.syls);
    const syls = composer.syls.slice(), opts = { locks: composer.symbolLock(composer.syls, composer.locks).slice(), leftWord: composer.lastCommittedWord };
    NN.job = { id, sig, nbest: list, syls, opts, done, timeout: done ? setTimeout(() => finishRerank({ id, timeout: true }), gen ? 1500 : 800) : 0 };
    NN.worker.postMessage({ id, texts: list.map((c) => c.text), choices: gen ? engine.charChoices(syls, opts.locks) : null });
  }

  function finishRerank(m) {
    const job = NN.job;
    if (!job || job.id !== m.id) return;
    NN.job = null;
    clearTimeout(job.timeout);
    if (!m.timeout && job.sig === signature()) {
      NN.ms = m.ms;
      const merged = m.gen && m.gen.length ? NeuralLM.merge(engine, job.syls, job.opts, job.nbest, m.scores, m.gen) : { list: job.nbest, scores: m.scores };
      const pick = NeuralLM.pick(merged.list, merged.scores);
      if (pick.text !== composer.result.text) {
        composer.result = { nodes: pick.nodes, text: pick.text, score: pick.score };
        NN.fixes++;
        comp.classList.remove('nnfix');
        void comp.offsetWidth; // 重新觸發提示動畫
        comp.classList.add('nnfix');
      }
      NN.doneSig = job.sig;
      setNNStatus(`AI 複審：已啟用（${Math.round(NN.ms)} ms）`, true);
      render();
      renderStats();
    }
    if (job.done) job.done();
  }

  // 少數環境（遠端桌面、自動化工具）不給實體按鍵代碼，改用按鍵字元推回來
  const KEY_CODES = {
    ';': 'Semicolon', ':': 'Semicolon', ',': 'Comma', '<': 'Comma', '.': 'Period', '>': 'Period',
    '/': 'Slash', '?': 'Slash', '-': 'Minus', '_': 'Minus', '=': 'Equal', '+': 'Equal',
    "'": 'Quote', '"': 'Quote', '[': 'BracketLeft', '{': 'BracketLeft', ']': 'BracketRight', '}': 'BracketRight',
    '\\': 'Backslash', '|': 'Backslash', '`': 'Backquote', '~': 'Backquote', ' ': 'Space',
    '!': 'Digit1', '@': 'Digit2', '#': 'Digit3', '$': 'Digit4', '%': 'Digit5', '^': 'Digit6', '&': 'Digit7', '*': 'Digit8', '(': 'Digit9', ')': 'Digit0',
  };
  function codeFromKey(key) {
    if (!key) return '';
    if (/^[a-z]$/i.test(key)) return 'Key' + key.toUpperCase();
    if (/^\d$/.test(key)) return 'Digit' + key;
    return KEY_CODES[key] || key;
  }

  ta.addEventListener('keyup', (e) => {
    if (e.key === 'Shift' && shiftTap && shiftTap.clean && Date.now() - shiftTap.t < 500) shiftToggle();
    if (e.key === 'Shift') shiftTap = null;
  });

  ta.addEventListener('mousedown', () => {
    // 點到別的位置之前，先把組字區送出到原本的位置
    if (composer.composing) { const out = { commit: '' }; composer.commitAll(out); afterCommit(out.commit); render(); }
  });
  ta.addEventListener('scroll', render);
  window.addEventListener('resize', render);

  // ── 忘了切中文：英文模式打了一串其實是注音的鍵（284ru8 cl3），單按 Shift 換成中文；沒換成就連按兩下 Shift 強迫換 ──
  const EN_RUN_KEY = /^(Key[A-Z]|Digit\d|Space|Comma|Period|Slash|Semicolon|Minus|Quote|BracketLeft|BracketRight|Equal|Backslash)$/;
  let enRun = [], enRunAt = 0, enSkipWord = false, declined = null, restoreText = '';
  function recordEnKey(k) {
    const now = Date.now();
    if (now - enRunAt > 30000) enRun = [];
    enRunAt = now;
    if (k.code === 'Backspace') { enRun.pop(); return; }
    // 有大寫字母（App、iPhone）就是在打真的英文：這個字到空白為止都不記
    if (k.shift && /^Key[A-Z]$/.test(k.code)) { enRun = []; enSkipWord = true; return; }
    if (enSkipWord) { if (!/^Key[A-Z]$|^Digit\d$/.test(k.code)) enSkipWord = false; return; }
    if (k.ctrl || k.alt || k.shift || !EN_RUN_KEY.test(k.code)) { enRun = []; return; }
    enRun.push({ code: k.code });
    if (enRun.length > 120) enRun.shift();
  }
  ta.addEventListener('mousedown', () => { enRun = []; declined = null; });

  function shiftToggle() {
    let keys = enRun, force = false;
    enRun = [];
    if (declined && Date.now() - declined.at < 500 && composer.mode === 'zh' && !composer.composing) { keys = declined.keys; force = true; }
    declined = null;
    if ((composer.mode === 'en' || force) && !composer.composing && keys.length) {
      const typed = S.typedText(keys), pos = ta.selectionStart;
      // 游標前面對得上剛打的那串才換（點過滑鼠、改過字就不動）
      if (ta.selectionEnd === pos && ta.value.slice(0, pos).endsWith(typed) && composer.retypeAsZhuyin(keys, force)) {
        ta.setRangeText('', pos - typed.length, pos, 'end');
        ta.dispatchEvent(new Event('input'));
        restoreText = typed;
        composer.track('rescue');
        render();
        scheduleRerank();
        save();
        return;
      }
      if (composer.mode === 'en') declined = { keys, at: Date.now() };
    }
    toggleMode();
  }

  function toggleMode() {
    const out = { commit: '' };
    composer.toggleMode(out);
    if (out.commit) afterCommit(out.commit);
    render();
    save();
  }
  $('strictChk').checked = composer.opts.strict;
  $('strictChk').addEventListener('change', (e) => { composer.flushPending(); composer.opts.strict = e.target.checked; save(); render(); focusPad(); });
  $('modeBtn').addEventListener('mousedown', (e) => { e.preventDefault(); toggleMode(); focusPad(); });

  function insert(text) {
    const s = ta.selectionStart, e = ta.selectionEnd;
    ta.setRangeText(text, s, e, 'end');
    ta.dispatchEvent(new Event('input'));
  }

  function afterCommit(text) {
    insert(text);
    if (composer.lastSubmission) {
      lastSubmission = composer.lastSubmission;
      composer.lastSubmission = null;
      renderAddLast();
    }
    renderStats();
    if (activeTab === 'learn') renderLearn();
    if (activeTab === 'tests' && $('useUser').checked) renderTests();
    save();
  }

  // ── 游標位置（用隱藏的鏡像元素量出 textarea 裡的游標座標） ──
  const MIRROR_PROPS = ['boxSizing', 'width', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
    'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'fontStyle', 'fontVariant', 'fontWeight', 'fontStretch',
    'fontSize', 'lineHeight', 'fontFamily', 'textAlign', 'textTransform', 'textIndent', 'letterSpacing', 'wordSpacing', 'tabSize'];
  function caretPos() {
    const cs = getComputedStyle(ta);
    const m = document.createElement('div');
    for (const p of MIRROR_PROPS) m.style[p] = cs[p];
    Object.assign(m.style, { position: 'absolute', visibility: 'hidden', top: '0', left: '-9999px', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', overflow: 'hidden' });
    m.textContent = ta.value.slice(0, ta.selectionStart);
    const mark = document.createElement('span');
    mark.textContent = '​';
    m.appendChild(mark);
    document.body.appendChild(m);
    const pos = { x: mark.offsetLeft - ta.scrollLeft, y: mark.offsetTop - ta.scrollTop, lh: parseFloat(cs.lineHeight) || 36 };
    m.remove();
    return pos;
  }

  // ── 畫面 ──
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function render() {
    const zh = composer.mode === 'zh';
    $('modeLabel').textContent = zh ? '中' : '英';
    $('modeBtn').classList.toggle('en', !zh);

    const showComp = composer.composing;
    comp.hidden = !showComp;
    ta.classList.toggle('composing', showComp);
    if (showComp) renderComposition();

    const pos = caretPos();
    const padW = $('pad').clientWidth;
    if (showComp) {
      const left = Math.max(0, Math.min(pos.x, padW - comp.offsetWidth - 4));
      comp.style.left = left + 'px';
      comp.style.top = pos.y + 'px';
    }

    // 游標放在不能編輯的區塊時，瀏覽器不會畫輸入游標：自己畫一個閃爍的（組字中用組字區裡的那個）
    if (typeof bypass !== 'undefined' && bypass) {
      const on = document.activeElement === padEl && !showComp && ta.selectionStart === ta.selectionEnd;
      fakeCaret.hidden = !on;
      if (on) { fakeCaret.style.left = pos.x + parseFloat(getComputedStyle(ta).borderLeftWidth || 0) + 'px'; fakeCaret.style.top = pos.y + parseFloat(getComputedStyle(ta).borderTopWidth || 0) + (pos.lh - 30) / 2 + 'px'; }
    }

    if (composer.cand) renderCandidates();
    else if (composer.symbol) renderSymbols();
    candBox.hidden = !composer.cand && !composer.symbol;
    if (!candBox.hidden) {
      const anchorX = showComp ? parseFloat(comp.style.left) : pos.x;
      candBox.style.left = Math.max(0, Math.min(anchorX, padW - candBox.offsetWidth - 4)) + 'px';
      candBox.style.top = (pos.y + pos.lh + 4) + 'px';
    }
  }

  function renderComposition() {
    comp.textContent = '';
    const { nodes, cursor, pendingIndex } = composer.view();
    const total = nodes.length ? nodes[nodes.length - 1].e : 0;
    const hl = composer.cand ? composer.cand.list[composer.cand.hi] : null;
    const putCaret = () => comp.appendChild(el('span', 'caret'));
    for (const n of nodes) {
      const cls = 'seg' + (n.picked ? ' picked' : '') + (n.fallback ? ' fallback' : '');
      // 一個字對一個音節；詞庫沒有的音節整段顯示注音
      const units = [...n.w].length === n.e - n.s ? [...n.w].map((ch, k) => [ch, n.s + k]) : [[n.w, n.s]];
      let seg = null;
      for (const [ch, i] of units) {
        if (i === cursor) { seg = null; putCaret(); }
        if (!seg) { seg = el('span', cls); comp.appendChild(seg); }
        const span = el('span', 'ch', ch);
        if (hl && i >= hl.s && i < hl.e) span.classList.add('hl');
        if (i === pendingIndex) {
          // 還在打的音：顯示猜到的字，上方小字標出目前打的注音
          span.classList.add('typing');
          span.dataset.bpmf = composer.pendingShown();
        }
        seg.appendChild(span);
      }
    }
    if (cursor >= total) putCaret();
    // Tab 預測：游標後面用灰字顯示要補的字
    const preds = composer.predictions();
    if (preds.length) {
      comp.appendChild(el('span', 'ghost', preds[0].rest));
      comp.appendChild(el('span', 'ghostkey', 'Tab'));
      if (preds.length > 1) comp.appendChild(el('span', 'ghostmore', preds.slice(1, 7).map((p) => p.rest).join('  ')));
    }
  }

  function renderCandidates() {
    candBox.textContent = '';
    const c = composer.cand;
    candBox.classList.toggle('wide', !!c.expanded);
    if (c.expanded) return renderCandGrid();
    const page = composer.candPage();
    page.forEach((item, k) => {
      const i = c.page * composer.opts.pageSize + k;
      const row = el('div', 'item' + (i === c.hi ? ' on' : ''));
      row.appendChild(el('span', 'n', String(k + 1)));
      row.appendChild(el('span', 'w', item.w));
      if (item.e - item.s > 1) row.appendChild(el('span', 'r', item.e - item.s + ' 字'));
      row.addEventListener('mousedown', (ev) => { ev.preventDefault(); composer.selectCandidate(item); render(); });
      candBox.appendChild(row);
    });
    const pages = Math.ceil(c.list.length / composer.opts.pageSize);
    const foot = el('div', 'foot');
    foot.appendChild(el('span', null, `${c.page + 1} / ${pages} 頁`));
    foot.appendChild(el('span', null, '數字選 · 空白翻頁 · → 全部展開'));
    candBox.appendChild(foot);
  }

  // 按 → 攤開的候選字表：直的一行 9 個，往右排；1～9 標在高亮那一行旁邊
  function renderCandGrid() {
    const c = composer.cand;
    const g = composer.candGrid();
    const grid = el('div', 'cgrid');
    grid.style.gridTemplateRows = `repeat(${Math.min(g.per, g.items.length)}, auto)`;
    g.items.forEach((item, k) => {
      const i = g.left * g.per + k;
      const cell = el('div', 'item' + (i === c.hi ? ' on' : '') + (Math.floor(i / g.per) === g.hiCol ? ' cur' : ''));
      cell.appendChild(el('span', 'n', Math.floor(i / g.per) === g.hiCol ? String(i % g.per + 1) : ''));
      cell.appendChild(el('span', 'w', item.w));
      cell.addEventListener('mousedown', (ev) => { ev.preventDefault(); composer.selectCandidate(item); render(); });
      grid.appendChild(cell);
    });
    candBox.appendChild(grid);
    const foot = el('div', 'foot');
    foot.appendChild(el('span', null, `第 ${g.hiCol + 1} / ${g.totalCols} 行`));
    foot.appendChild(el('span', null, '← → 換行 · 數字選這行 · Esc 收回'));
    candBox.appendChild(foot);
  }

  function renderSymbols() {
    candBox.textContent = '';
    candBox.classList.add('wide');
    const v = composer.symbolView(), s = composer.symbol;
    const rerender = () => { save(); render(); };
    // 上面一排分頁：點一下換那一頁
    const cats = el('div', 'cats');
    v.tabs.forEach((name, i) => {
      const t = el('span', i === v.tab ? 'on' : '', name);
      t.title = '點一下換到這一頁・按住拖到別的位置可以調順序';
      t.draggable = true;
      t.addEventListener('mousedown', (ev) => { ev.preventDefault(); });
      t.addEventListener('click', () => { composer.symbolSetTab(i); rerender(); });
      t.addEventListener('dragstart', (ev) => { ev.dataTransfer.setData('text/plain', String(i)); ev.dataTransfer.effectAllowed = 'move'; });
      const side = (ev) => { const r = t.getBoundingClientRect(); return ev.clientX < r.left + r.width / 2 ? 'dl' : 'dr'; };
      t.addEventListener('dragover', (ev) => { ev.preventDefault(); cats.querySelectorAll('.dl,.dr').forEach((x) => x.classList.remove('dl', 'dr')); t.classList.add(side(ev)); });
      t.addEventListener('dragleave', () => t.classList.remove('dl', 'dr'));
      t.addEventListener('drop', (ev) => {
        ev.preventDefault();
        const from = Number(ev.dataTransfer.getData('text/plain')), slot = side(ev) === 'dl' ? i : i + 1;
        composer.symbolMoveTab(from, slot > from ? slot - 1 : slot);
        rerender();
      });
      cats.appendChild(t);
    });
    candBox.appendChild(cats);
    // 整頁符號：點一下輸入（面板還開著，可以連續點），右鍵加入／移出常用
    const grid = el('div', v.kbd ? 'sgrid kbd' : v.clip ? 'sgrid clipgrid' : 'sgrid');
    grid.addEventListener('wheel', (ev) => { ev.preventDefault(); composer.symbolScroll(ev.deltaY > 0 ? 1 : -1); rerender(); }, { passive: false });
    grid.style.gridTemplateColumns = `repeat(${v.cols}, ${v.kbd ? '2.2em' : v.wide ? '10em' : v.clip ? '12em' : '2em'})`;
    if (v.kbd) {
      // 全形鍵盤：照實體鍵盤排（一欄一欄存的，轉成一列一列畫）
      for (let r = 0; r < v.rows; r++) for (let c = 0; c < v.cols; c++) {
        const ch = v.items[c * v.rows + r];
        const cell = el('span', 'cell', ch || '');
        if (ch) cell.addEventListener('mousedown', (ev) => { ev.preventDefault(); const out = { commit: '' }; composer.pickSymbol(ch, out); composer.symbol = s; afterCommit(out.commit); rerender(); });
        grid.appendChild(cell);
      }
    } else {
      v.items.forEach((label, i) => {
        const cell = el('span', i === v.hi ? 'cell on' : 'cell', label);
        cell.title = v.fav ? '右鍵：移出常用' : '右鍵：加入常用';
        cell.addEventListener('mousedown', (ev) => {
          ev.preventDefault();
          if (ev.button === 2) { composer.symbolToggleFav(i); rerender(); return; }
          if (v.clip) return;  // 剪貼簿：放開滑鼠（click）才算點，因為要分得出長按
          const out = { commit: '' };
          composer.symbolPick(i, out, true);
          afterCommit(out.commit);
          rerender();
        });
        cell.addEventListener('contextmenu', (ev) => ev.preventDefault());
        if (v.clip && v.selected && v.selected[i]) cell.classList.add('picked');
        if (v.clip) {  // 長按進入選取模式
          let pressTimer = null;
          let long = false;
          cell.addEventListener('mousedown', (ev) => { long = false; if (ev.button === 2 || v.selMode) return; pressTimer = setTimeout(() => { long = true; composer.clipSelStart(i); rerender(); pressTimer = null; }, 500); });
          cell.addEventListener('click', () => {
            if (long) return;
            const out = { commit: '' };
            composer.symbolPick(i, out, true);
            afterCommit(out.commit);
            rerender();
          });
          cell.addEventListener('mouseup', () => { if (pressTimer) clearTimeout(pressTimer); });
          cell.addEventListener('mouseleave', () => { if (pressTimer) clearTimeout(pressTimer); });
        }
        if (v.clip) {  // 剪貼簿：方塊可以拖曳排順序
          cell.draggable = true;
          const per = v.cols * v.rows;
          cell.addEventListener('dragstart', (ev) => { ev.dataTransfer.setData('text/plain', String(v.page * per + i)); });
          cell.addEventListener('dragover', (ev) => { ev.preventDefault(); cell.classList.add('dropto'); });
          cell.addEventListener('dragleave', () => cell.classList.remove('dropto'));
          cell.addEventListener('drop', (ev) => { ev.preventDefault(); composer.clipMove(Number(ev.dataTransfer.getData('text/plain')), v.page * per + i); rerender(); });
        }
        grid.appendChild(cell);
      });
      if (v.clip && !v.items.length) grid.appendChild(el('span', 'empty', '還沒有複製的東西：在這個頁面按 Ctrl＋C，就會記在這裡'));
      if (v.recent && !v.items.length) grid.appendChild(el('span', 'empty', '還沒有最近使用的符號：點過的符號會自動記在這裡（最多 60 個）'));
      if (v.fav && !v.items.length) grid.appendChild(el('span', 'empty', '還沒有常用符號：到別的分頁，在符號上按右鍵（或游標移到符號按 Ctrl＋D）就會加進來'));
    }
    candBox.appendChild(grid);
    candBox.appendChild(el('div', 'hint', 'Ctrl＋Enter 可以換行')).style.color = '#b05000';
    candBox.appendChild(el('div', 'hint', v.kbd ? '換分頁：Tab／Shift＋Tab・拖曳分頁可調順序・Esc 關閉' : '換分頁：Tab／Shift＋Tab 或 [ ] ・拖曳分頁可調順序'));
    candBox.appendChild(el('div', 'hint', v.confirm ? '★ 這筆是釘選的，確定要刪除嗎？ Enter＝刪除・Esc＝取消' : v.clip ? '點一下貼上・右鍵釘選・Delete 刪除這筆（清空不會刪釘選的）' : v.fav ? '右鍵＝移出常用・網路上複製的顏文字按「＋加入剛複製的」' : v.recent ? '點過的符號會自動記在這裡・在符號上按右鍵可加入「常用」' : (v.kbd ? '直接按鍵盤打全形字・Shift＝大寫與符號・空白鍵＝全形空白' : '點一下輸入・在符號上按右鍵，就會加入「常用」')));
    const foot = el('div', 'foot');
    foot.appendChild(el('span', null, v.pages > 1 ? `第 ${v.page + 1} / ${v.pages} 頁（空白翻頁）` : ''));
    const right = el('span', 'acts');
    const mk = (text, fn) => { const b = el('button', null, text); b.type = 'button'; b.addEventListener('mousedown', (ev) => { ev.preventDefault(); fn(); rerender(); }); right.appendChild(b); };
    (v.extras || []).forEach((label, n) => mk(label, () => composer.symbolExtra(n)));
    mk('◀ 分頁往左', () => composer.symbolReorder(-1));
    mk('分頁往右 ▶', () => composer.symbolReorder(1));
    mk('關閉', () => { composer.symbol = null; });
    foot.appendChild(right);
    candBox.appendChild(foot);
  }

  function renderStats() {
    const st = composer.stats;
    const box = $('stats');
    box.textContent = '';
    const add = (val, label) => {
      const d = el('div', 'stat');
      d.appendChild(el('b', null, val));
      d.appendChild(el('span', null, label));
      box.appendChild(d);
    };
    add(String(st.chars), '打了幾個字');
    add(String(st.picks), '手動選字次數');
    add(st.chars ? (st.picks / st.chars * 100).toFixed(1) + '%' : '—', '每百字要選幾次');
    add(st.commits ? Math.round(st.cleanCommits / st.commits * 100) + '%' : '—', '整句一次就對');
    add(String(NN.fixes), 'AI 複審幫你改字');
    const wk = composer.weeklyReport().week;
    add(String(wk.chars), '這 7 天打了幾個字');
    add(String(wk.reopen), '這 7 天反悔重選'); // Windows 版的完整週報在詞庫管理「打字週報」
    const r = el('button', 'stat reset', '歸零');
    r.addEventListener('click', () => { Object.assign(composer.stats, { chars: 0, picks: 0, commits: 0, cleanCommits: 0 }); renderStats(); save(); focusPad(); });
    box.appendChild(r);
  }

  // ── 分頁 ──
  let activeTab = 'article';
  (function renderArticle() {
    const a = globalThis.ZHUYIN_ARTICLE;
    const box = $('articleBox');
    if (!a) return;
    box.appendChild(el('h3', null, a.title));
    for (const line of a.lines) box.appendChild(el('p', 'line', line));
  })();
  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
    activeTab = b.dataset.tab;
    document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
    document.querySelectorAll('.panel').forEach((p) => { p.hidden = p.dataset.panel !== activeTab; });
    if (activeTab === 'tests') renderTests();
    if (activeTab === 'learn') renderLearn();
  }));

  // ── 測試題 ──
  let lastSubmission = null;
  $('useUser').addEventListener('change', renderTests);

  function diffMark(expect, got) {
    const f = document.createDocumentFragment();
    [...got].forEach((ch, i) => {
      if (ch === [...expect][i]) f.appendChild(document.createTextNode(ch));
      else f.appendChild(el('em', null, ch));
    });
    return f;
  }

  function renderTests() {
    const list = $('testList');
    list.textContent = '';
    const plain = new S.Engine(dict, new S.UserModel(), lm);
    const eng = $('useUser').checked ? engine : plain;
    const seedTests = (SEED.tests || []).map((t) => ({ group: '預設題目', builtin: true, expect: t.expect, reading: t.reading }));
    const seedKeys = new Set(seedTests.map((t) => t.reading + '|' + t.expect));
    const all = [
      ...globalThis.ZHUYIN_TESTS.map((t) => Object.assign({ builtin: true }, t)),
      ...seedTests,
      ...customTests.map((t, i) => Object.assign({ group: '我的題目', idx: i }, t)).filter((t) => !seedKeys.has(t.reading + '|' + t.expect)),
    ];
    let pass = 0, group = null;
    for (const t of all) {
      if (t.group !== group) { group = t.group; list.appendChild(el('h4', null, group)); }
      const got = eng.convert(S.parseReading(t.reading)).text;
      const ok = got === t.expect;
      if (ok) pass++;
      const li = el('li');
      li.appendChild(el('span', 'mark ' + (ok ? 'ok' : 'bad'), ok ? '✔' : '✘'));
      li.appendChild(el('span', 'exp', t.expect));
      if (t.builtin) li.appendChild(el('span'));
      else {
        const del = el('button', 'del', '刪除');
        del.addEventListener('click', () => { customTests.splice(t.idx, 1); save(); renderTests(); });
        li.appendChild(del);
      }
      if (!ok) { const g = el('span', 'got', '得到：'); g.appendChild(diffMark(t.expect, got)); li.appendChild(g); }
      li.appendChild(el('span', 'rd', t.reading));
      list.appendChild(li);
    }
    const sc = $('testScore');
    sc.textContent = `${pass} / ${all.length} 題正確 `;
    sc.appendChild(el('small', null, `(${Math.round(pass / all.length * 100)}%)`));
  }

  function renderAddLast() {
    const box = $('addLast');
    box.textContent = '';
    if (!lastSubmission) { box.hidden = true; return; }
    box.hidden = false;
    box.appendChild(el('div', null, '把剛剛那句加入測試題？如果選字有錯，先把正確答案改好：'));
    const input = el('input');
    input.value = lastSubmission.text;
    box.appendChild(input);
    box.appendChild(el('div', 'rd', '注音：' + lastSubmission.reading));
    const acts = el('div', 'acts');
    const ok = el('button', 'primary', '加入');
    ok.addEventListener('click', () => {
      const expect = input.value.trim();
      if (!expect) return;
      customTests.push({ expect, reading: lastSubmission.reading });
      lastSubmission = null;
      save(); renderAddLast(); renderTests(); focusPad();
    });
    const no = el('button', null, '不用');
    no.addEventListener('click', () => { lastSubmission = null; renderAddLast(); focusPad(); });
    acts.append(ok, no);
    box.appendChild(acts);
  }

  // ── 學習紀錄 ──
  function renderLearn() {
    const box = $('learnList');
    box.textContent = '';
    const groups = [
      { kind: 'phrases', title: '自己造的詞', fmt: (k) => { const [r, w] = k.split('|'); return [w, r]; } },
      { kind: 'picks', title: '選過的字詞', fmt: (k) => { const [r, w] = k.split('|'); return [w, r]; } },
      { kind: 'left', title: '前面接什麼時選這個', fmt: (k) => { const [p, r, w] = k.split('|'); return [p + ' ＋ ' + w, r]; } },
      { kind: 'right', title: '後面接什麼時選這個', fmt: (k) => { const [r, w, n] = k.split('|'); return [w + ' ＋ ' + n, r]; } },
      { kind: 'follows', title: '常接的詞（Tab 預測用）', fmt: (k) => { const [p, r, w] = k.split('|'); return [p + ' → ' + w, r]; } },
      { kind: 'usage', title: '常用詞', fmt: (k) => [k, ''] },
    ];
    let any = false;
    for (const g of groups) {
      const items = Object.entries(user[g.kind]).sort((a, b) => b[1] - a[1]).slice(0, 80);
      if (!items.length) continue;
      any = true;
      const sec = el('div', 'lgroup');
      sec.appendChild(el('h4', null, `${g.title}（${Object.keys(user[g.kind]).length}）`));
      for (const [k, n] of items) {
        const [label, rd] = g.fmt(k);
        const row = el('div', 'litem');
        row.appendChild(el('span', null, label));
        if (rd) row.appendChild(el('span', 'rd', rd));
        row.appendChild(el('span', 'cnt', '×' + n));
        const del = el('button', null, '✕');
        del.title = '忘掉這筆';
        del.addEventListener('click', () => { user.forget(g.kind, k); save(); renderLearn(); });
        row.appendChild(del);
        sec.appendChild(row);
      }
      box.appendChild(sec);
    }
    if (!any) box.appendChild(el('div', 'empty', '還沒有學習紀錄。打字時手動選過的字，會出現在這裡。'));
  }

  // 匯出：複製到剪貼簿（網頁版不一定能下載檔案），本機開啟時另外也存成檔案
  $('exportBtn').addEventListener('click', () => {
    const json = JSON.stringify({ user: user.toJSON(), customTests }, null, 1);
    const done = (msg) => { $('exportBtn').textContent = msg; setTimeout(() => { $('exportBtn').textContent = '匯出'; }, 2000); };
    if (location.protocol === 'file:') {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      a.download = 'shunda-學習紀錄.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      return done('已存檔');
    }
    try {
      navigator.clipboard.writeText(json).then(() => done('已複製'), () => done('複製失敗'));
    } catch (e) { done('複製失敗'); }
  });
  $('importBtn').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      user.load(data.user);
      if (Array.isArray(data.customTests)) customTests = data.customTests;
      save(); renderLearn(); renderTests();
    } catch (err) { $('importBtn').textContent = '檔案格式不對'; setTimeout(() => { $('importBtn').textContent = '匯入'; }, 2500); }
    e.target.value = '';
  });
  // 按兩次才清除（網頁版不支援 confirm 對話框）
  let clearArmed = 0;
  $('clearBtn').addEventListener('click', () => {
    const btn = $('clearBtn');
    if (!clearArmed) {
      btn.textContent = '再按一次確定清除';
      clearArmed = setTimeout(() => { clearArmed = 0; btn.textContent = '清除我的紀錄'; }, 3000);
      return;
    }
    clearTimeout(clearArmed); clearArmed = 0;
    btn.textContent = '清除我的紀錄';
    user.clear(); save(); renderLearn(); renderTests();
  });

  // 手機、平板沒有實體鍵盤時無法測試，先講清楚
  if (window.matchMedia && matchMedia('(pointer: coarse)').matches && !matchMedia('(pointer: fine)').matches) {
    $('imeWarn').textContent = '這個測試台需要實體鍵盤（標準注音鍵盤排列），請用電腦開啟。';
    $('imeWarn').hidden = false;
  }

  // ── 預設學習 ──
  {
    const n = Object.values(SEED.learning || {}).reduce((s, v) => s + Object.keys(v || {}).length, 0);
    if (n) $('seedInfo').textContent = `另外已內建 ${n} 筆預設學習${SEED.updatedAt ? `（${new Date(SEED.updatedAt).toLocaleDateString('zh-TW')} 更新）` : ''}，清除只會清掉你自己的部分。`;
  }

  // 擁有者才看得到：把學習紀錄上傳成所有人的預設（網頁版資料庫，Claude 讀取後打包進下一版）
  (async () => {
    if (!window.claude || typeof window.claude.use !== 'function') return;
    const who = await window.claude.use('user');
    if (!who || !(await who.isOwner())) return;
    const db = await window.claude.use('db');
    if (!db) return;
    $('ownerBox').hidden = false;
    const status = $('seedStatus');
    try {
      const snap = await db.doc('seed/learning').get();
      if (snap.exists && snap.data().updatedAt) status.textContent = '上次上傳：' + new Date(snap.data().updatedAt).toLocaleString('zh-TW');
    } catch (e) { /* 讀不到就不顯示 */ }
    $('seedBtn').addEventListener('click', async () => {
      const btn = $('seedBtn');
      btn.disabled = true;
      status.textContent = '上傳中…';
      const tests = (SEED.tests || []).concat(customTests.map((t) => ({ expect: t.expect, reading: t.reading })));
      const seen = new Set();
      const payload = {
        learning: user.merged(),
        tests: tests.filter((t) => { const k = t.reading + '|' + t.expect; if (seen.has(k)) return false; seen.add(k); return true; }),
      };
      try {
        await db.doc('seed/learning').set({ json: JSON.stringify(payload), updatedAt: Date.now() });
        status.textContent = '已上傳。跟 Claude 說「更新預設」就會內建到下一版。';
      } catch (e) {
        status.textContent = e && e.code === 'invalid_argument' ? '資料太大，上傳失敗（上限 256 KB），請告訴 Claude。' : '上傳失敗，請再試一次。';
      }
      btn.disabled = false;
    });
  })();

  renderStats();
  renderTests();
  // 剪貼簿記錄（測試台：複製的文字會記起來）
  document.addEventListener('copy', () => {
    const el = document.activeElement;
    const t = el && typeof el.selectionStart === 'number' ? el.value.slice(el.selectionStart, el.selectionEnd) : String(window.getSelection() || '');
    if (t) { composer.clipAdd(t); render(); }
  });
  // ── 避開電腦的輸入法 ──
  // 游標放在輸入框，瀏覽器會把按鍵先交給電腦的輸入法（微軟注音）。所以游標改放在「不能編輯」的區塊上，
  // 瀏覽器不會對它啟動輸入法，按鍵原原本本進網頁，再轉給輸入框上的引擎處理。（沒有實體鍵盤的手機、平板維持原樣）
  var padEl = $('pad');
  var fakeCaret = document.createElement('div');
  var bypass = !(window.matchMedia && matchMedia('(pointer: coarse)').matches && !matchMedia('(pointer: fine)').matches);
  if (bypass) {
    ta.readOnly = true;
    padEl.tabIndex = -1;
    padEl.style.outline = 'none';
    ta.addEventListener('focus', () => padEl.focus());   // 點輸入框（游標位置照樣設定）後，把焦點移到不能編輯的區塊
    const forward = (type) => (e) => {
      if (e.target !== padEl) return;
      const ev = new KeyboardEvent(type, { key: e.key, code: e.code, keyCode: e.keyCode, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey, repeat: e.repeat, bubbles: true, cancelable: true });
      ta.dispatchEvent(ev);
      if (ev.defaultPrevented) { e.preventDefault(); return; }
      if (type !== 'keydown') return;
      const n = ta.value.length;
      const edit = (text, a0, b0) => { ta.setRangeText(text, a0, b0, 'end'); ta.dispatchEvent(new Event('input')); };
      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        if (k === 'a') { e.preventDefault(); ta.select(); }
        else if (k === 'c' || k === 'x') {
          const t = ta.value.slice(ta.selectionStart, ta.selectionEnd);
          if (!t) return;
          e.preventDefault();
          if (navigator.clipboard) navigator.clipboard.writeText(t).catch(() => {});
          composer.clipAdd(t); render();
          if (k === 'x') edit('', ta.selectionStart, ta.selectionEnd);
        }
        return;   // Ctrl+V 由下面的 paste 事件處理
      }
      if (e.altKey) return;
      if (e.key.length === 1) { e.preventDefault(); edit(e.key, ta.selectionStart, ta.selectionEnd); }
      else if (e.key === 'Enter') { e.preventDefault(); edit('\n', ta.selectionStart, ta.selectionEnd); }
      else if (e.key === 'Backspace' || e.key === 'Delete') {
        let a0 = ta.selectionStart, b0 = ta.selectionEnd;
        if (a0 === b0) { if (e.key === 'Backspace') a0 = Math.max(0, a0 - 1); else b0 = Math.min(n, b0 + 1); }
        e.preventDefault();
        if (a0 !== b0) edit('', a0, b0);
      } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
        e.preventDefault();
        const lineStart = (i) => ta.value.lastIndexOf('\n', i - 1) + 1;
        const lineEnd = (i) => { const j = ta.value.indexOf('\n', i); return j < 0 ? n : j; };
        let q = e.key === 'ArrowLeft' ? ta.selectionStart - 1 : e.key === 'ArrowRight' ? ta.selectionEnd + 1
          : e.key === 'Home' ? lineStart(ta.selectionStart) : e.key === 'End' ? lineEnd(ta.selectionEnd)
          : e.key === 'ArrowUp' ? Math.max(0, lineStart(ta.selectionStart) - 1) : Math.min(n, lineEnd(ta.selectionEnd) + 1);
        q = Math.max(0, Math.min(n, q));
        if (e.shiftKey) { const anchor = ta.selectionDirection === 'backward' ? ta.selectionEnd : ta.selectionStart; ta.setSelectionRange(Math.min(anchor, q), Math.max(anchor, q), q < anchor ? 'backward' : 'forward'); }
        else ta.setSelectionRange(q, q);
        ta.dispatchEvent(new Event('select'));
        render();
      }
    };
    // 畫面上的游標：閃爍的細線；點一下、換焦點、移動游標時更新位置
    fakeCaret.className = 'fakecaret'; fakeCaret.hidden = true;
    padEl.appendChild(fakeCaret);
    padEl.style.cursor = 'text'; ta.style.cursor = 'text';
    padEl.addEventListener('focus', render);
    padEl.addEventListener('blur', render);
    ta.addEventListener('mouseup', () => setTimeout(render, 0));
    ta.addEventListener('keyup', () => render());
    padEl.addEventListener('keydown', forward('keydown'));
    padEl.addEventListener('keyup', forward('keyup'));
    padEl.addEventListener('paste', (e) => {
      const t = e.clipboardData && e.clipboardData.getData('text');
      if (!t) return;
      e.preventDefault();
      ta.setRangeText(t, ta.selectionStart, ta.selectionEnd, 'end');
      ta.dispatchEvent(new Event('input'));
    });
  }
  function focusPad() { if (bypass) padEl.focus(); else ta.focus(); }
  render();
  focusPad();
})();
