import { DRIVERS, AulaSC380, Ctrl87, AL80Screen, Bridge, driverFor, sameLink, supported, VERSION, sc380, ctrl87, matrix, al80 } from './lib/device-hub/index.js?v=13';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const el = (html) => {
  const template = document.createElement('template');
  template.innerHTML = html.trim();
  return template.content.firstElementChild;
};
const option = (value, label, selected = false) => `<option value="${esc(value)}"${selected ? ' selected' : ''}>${esc(label)}</option>`;
const toHex = (rgb) => matrix.toHex(rgb).toLowerCase();
const store = {
  get(key, fallback) {
    const value = Number(localStorage.getItem(`device-hub.${key}`));
    return Number.isFinite(value) && localStorage.getItem(`device-hub.${key}`) !== null ? value : fallback;
  },
  set(key, value) {
    localStorage.setItem(`device-hub.${key}`, String(value));
  },
};

function batteryHtml(level, label) {
  if (level == null) return `<span class="battery" title="電量">— ${esc(label ?? '')}</span>`;
  const color = level <= 15 ? 'var(--bad)' : level <= 30 ? 'var(--warn)' : 'var(--good)';
  return `<span class="battery" style="color:${color}" title="電量"><span class="bar"><span class="fill" style="width:${level}%"></span></span>`
    + `<span style="color:var(--text)">${level}%${label ? ` · ${esc(label)}` : ''}</span></span>`;
}

/** One connected device: header, message line and the busy guard. */
class Panel {
  constructor(driver, body) {
    this.driver = driver;
    this.busy = false;
    this.root = el(`
      <section class="device">
        <header>
          <h2>${esc(driver.constructor.label)}</h2>
          <span class="meta" data-meta></span>
          <span class="pill" data-pill>連線中</span>
          <span data-battery></span>
          <span class="spacer"></span>
          <button data-act="reload">重新讀取</button>
          <button data-act="disconnect" title="關閉這個裝置，並取消這個網站的使用權限">移除</button>
        </header>
        <p class="message" data-message></p>
        ${body}
      </section>`);
    $('[data-act="reload"]', this.root).onclick = () => this.reload();
    $('[data-act="disconnect"]', this.root).onclick = () => this.remove(true);
  }

  message(text, kind = '') {
    const node = $('[data-message]', this.root);
    node.textContent = text;
    node.className = `message ${kind}`;
  }

  pill(text, kind = '') {
    const node = $('[data-pill]', this.root);
    node.textContent = text;
    node.className = `pill ${kind}`;
  }

  /** Runs one device operation at a time; errors land on the message line. */
  async run(label, action, done = '') {
    if (this.busy) return undefined;
    this.busy = true;
    this.root.classList.add('busy');
    $$('button[data-act], button.write', this.root).forEach((b) => { b.disabled = true; });
    if (label) this.message(`${label}…`);
    try {
      const result = await action();
      if (label || done) this.message(done, done ? 'done' : '');
      return result;
    } catch (error) {
      this.message(error.message, 'error');
      if (error.code === 'offline') this.pill('休眠或未開啟', 'warn');
      else if (['timeout', 'io', 'missing'].includes(error.code)) this.pill('沒有回應', 'bad');
      return undefined;
    } finally {
      this.busy = false;
      this.root.classList.remove('busy');
      $$('button[data-act], button.write', this.root).forEach((b) => { b.disabled = false; });
      this.refreshControls?.();
    }
  }

  async start() {
    try {
      await this.driver.open();
    } catch (error) {
      this.pill('無法開啟', 'bad');
      this.message(error.message, 'error');
      return;
    }
    await this.reload();
  }

  async remove(forget = false) {
    this.stop?.();
    panels.delete(this.driver.device);
    this.root.remove();
    try {
      await this.driver.close();
      if (forget) await this.driver.device.forget?.();
    } catch {
      // Already gone.
    }
    updateEmpty();
  }
}

class MousePanel extends Panel {
  constructor(driver) {
    const rate = store.get('sc380.rate', sc380.DEFAULTS.rate);
    const sleepMinutes = store.get('sc380.sleep', sc380.DEFAULTS.sleep);
    const debounce = store.get('sc380.debounce', sc380.DEFAULTS.debounce);
    super(driver, `
      <div class="grid">
        <div class="group">
          <h3>DPI 檔位</h3>
          <div class="row"><label>檔位數</label>
            <select data-f="count">${[1, 2, 3, 4, 5].map((n) => option(n, `${n} 段`)).join('')}</select></div>
          <div class="stages">${[0, 1, 2, 3, 4].map((i) => `
            <label class="stage" data-stage="${i}">
              <input type="radio" name="current-${driver.device.productId}" value="${i}" title="使用中的檔位">
              <span class="name">檔位 ${i + 1}</span>
              <input type="number" min="50" max="12000" step="50" value="800"> DPI
            </label>`).join('')}</div>
          <p class="hint">50～10000 每 50 一格，10100～12000 每 100 一格。選取的圓點是目前使用的檔位；按滑鼠的 DPI 鍵切換後，這裡會跟著更新。</p>
          <div class="actions"><button data-act="dpi" class="primary">套用 DPI</button></div>
        </div>
        <div class="group">
          <h3>回報率</h3>
          <div class="segmented" data-f="rate">${Object.keys(sc380.RATES).map((hz) => `<button type="button" value="${hz}" class="${Number(hz) === rate ? 'on' : ''}">${hz} Hz</button>`).join('')}</div>
          <p class="hint">滑鼠不會回報目前的回報率，這裡顯示的是上次在這個網頁套用的值（還沒套用過時是 AULA 驅動的預設值）。</p>
          <div class="actions"><button data-act="rate" class="primary">套用回報率</button></div>
          <h3 style="margin-top:20px">省電與防抖</h3>
          <div class="row"><label>閒置後休眠</label>
            <select data-f="sleep">${sc380.SLEEP_MINUTES.map((m) => option(m, `${m} 分鐘`, m === sleepMinutes)).join('')}</select></div>
          <div class="row"><label>按鍵防抖</label>
            <select data-f="debounce">${sc380.DEBOUNCE_MS.map((ms) => option(ms, `${ms} ms`, ms === debounce)).join('')}</select></div>
          <p class="hint">同樣不會回報目前值，顯示的是上次套用的值。</p>
          <div class="actions"><button data-act="power" class="primary">套用</button></div>
        </div>
      </div>`);
    this.dirty = false;
    this.state = null;
    $('[data-f="count"]', this.root).onchange = () => { this.dirty = true; this.refreshControls(); };
    $$('.stage input', this.root).forEach((input) => { input.oninput = () => { this.dirty = true; }; });
    $$('[data-f="rate"] button', this.root).forEach((button) => {
      button.onclick = () => $$('[data-f="rate"] button', this.root).forEach((b) => b.classList.toggle('on', b === button));
    });
    $('[data-act="dpi"]', this.root).onclick = () => this.applyDpi();
    $('[data-act="rate"]', this.root).onclick = () => this.applyRate();
    $('[data-act="power"]', this.root).onclick = () => this.applyPower();
    this.timer = setInterval(() => {
      if (document.visibilityState === 'visible' && !this.busy) this.reload(true);
    }, 5000);
  }

  stop() {
    clearInterval(this.timer);
  }

  show(state) {
    this.state = state;
    $('[data-meta]', this.root).textContent = state.link;
    $('[data-battery]', this.root).innerHTML = batteryHtml(state.level, state.charging ? '充電中' : '');
    if (state.state === 'ok') this.pill('已連線', 'ok');
    else this.pill('休眠或未開啟', 'warn');
    if (state.state !== 'ok' || this.dirty) return;
    $('[data-f="count"]', this.root).value = state.stages.length;
    $$('.stage', this.root).forEach((row, i) => {
      $('input[type="number"]', row).value = state.stages[i] ?? state.stages.at(-1);
      $('input[type="radio"]', row).checked = i === state.current;
    });
    this.refreshControls();
  }

  refreshControls() {
    const count = Number($('[data-f="count"]', this.root).value);
    $$('.stage', this.root).forEach((row, i) => {
      row.classList.toggle('off', i >= count);
      $$('input', row).forEach((input) => { input.disabled = i >= count; });
    });
    const checked = $('.stage input[type="radio"]:checked', this.root);
    if (!checked || Number(checked.value) >= count) $$('.stage input[type="radio"]', this.root)[0].checked = true;
  }

  async reload(quiet = false) {
    if (!quiet) this.dirty = false;
    const state = quiet
      ? await this.driver.read().catch(() => null)
      : await this.run('讀取滑鼠', () => this.driver.read());
    if (state) {
      this.show(state);
      if (state.state !== 'ok' && !quiet) this.message(state.message, 'error');
    }
  }

  async applyDpi() {
    const count = Number($('[data-f="count"]', this.root).value);
    const stages = $$('.stage input[type="number"]', this.root).slice(0, count).map((input) => Number(input.value));
    const bad = stages.find((dpi) => !sc380.DPI_VALUES.includes(dpi));
    if (bad !== undefined) {
      this.message(`SC380 不支援 ${bad} DPI；50～10000 每 50 一格，10100～12000 每 100 一格`, 'error');
      return;
    }
    const current = Number($('.stage input[type="radio"]:checked', this.root).value);
    const state = await this.run('寫入 DPI', () => this.driver.applyDpi(stages, current), '已套用 DPI，並從滑鼠讀回確認');
    if (state) {
      this.dirty = false;
      this.show(state);
    }
  }

  async applyRate() {
    const hz = Number($('[data-f="rate"] button.on', this.root).value);
    const ok = await this.run('寫入回報率', async () => { await this.driver.applyRate(hz); return true; }, `已套用 ${hz} Hz`);
    if (ok) store.set('sc380.rate', hz);
  }

  async applyPower() {
    const sleepMinutes = Number($('[data-f="sleep"]', this.root).value);
    const debounce = Number($('[data-f="debounce"]', this.root).value);
    const ok = await this.run('寫入省電設定', async () => { await this.driver.applyPower(sleepMinutes, debounce); return true; },
      `已套用：閒置 ${sleepMinutes} 分鐘後休眠、防抖 ${debounce} ms`);
    if (ok) {
      store.set('sc380.sleep', sleepMinutes);
      store.set('sc380.debounce', debounce);
    }
  }
}

const range = (field, label) => `
  <div class="row"><label>${label}</label><input type="range" data-f="${field}" min="0" max="4" step="1"><output data-o="${field}"></output></div>`;
const minutes = (seconds) => (seconds % 60 ? `${seconds} 秒` : `${seconds / 60} 分鐘`);

class KeyboardPanel extends Panel {
  constructor(driver) {
    super(driver, `
      <div class="grid">
        <div class="group">
          <h3>背光</h3>
          <div class="row"><label>燈效</label><select data-f="light"></select></div>
          ${range('brightness', '亮度')}
          ${range('speed', '速度')}
          <div class="row"><label>顏色</label>
            <label><input type="checkbox" data-f="colorful"> 彩色</label>
            <input type="color" data-f="color" title="單色時的顏色"></div>
        </div>
        <div class="group" data-matrix>
          <h3>點陣螢幕</h3>
          <div class="row"><label>效果</label><select data-f="matrix"></select></div>
          ${range('matrixBrightness', '亮度')}
          ${range('matrixSpeed', '速度')}
          <div class="row"><label>顏色</label>
            <label><input type="checkbox" data-f="matrixColorful"> 彩色</label>
            <input type="color" data-f="matrixColor" title="單色時的顏色"></div>
          <p class="hint">「GIF 動畫」播放下方編輯器寫入的圖案，播放快慢由這裡的速度決定。</p>
        </div>
        <div class="group">
          <h3>其他</h3>
          <div class="row"><label>回報率</label>
            <select data-f="polling">${Object.keys(ctrl87.POLLING).sort((a, b) => b - a).map((hz) => option(hz, `${hz} Hz`)).join('')}</select></div>
          <div class="row"><label>休眠</label><select data-f="sleep"></select></div>
          <div class="row"><label>深度休眠</label><select data-f="deepSleep"></select></div>
          <div class="checks" style="margin-top:8px">
            <label><input type="checkbox" data-f="nkro"> 全鍵無衝</label>
            <label><input type="checkbox" data-f="mac"> Mac 模式</label>
            <label><input type="checkbox" data-f="winLock"> 鎖定 Win 鍵</label>
            <label><input type="checkbox" data-f="snapTap"> Snap Tap</label>
          </div>
          <p class="hint">全鍵無衝在少數電腦或 BIOS 開啟後，鍵盤可能無法使用，遇到時請關閉。</p>
        </div>
      </div>
      <div class="actions">
        <button data-act="revert">放棄修改</button>
        <button data-act="apply" class="primary">套用設定</button>
      </div>
      <div class="group wide" data-gif style="margin-top:20px"></div>`);
    this.state = null;
    this.editor = null;
    $('[data-act="apply"]', this.root).onclick = () => this.apply();
    $('[data-act="revert"]', this.root).onclick = () => this.state && this.show(this.state, true);
    $$('[data-f]', this.root).forEach((input) => {
      input.addEventListener('input', () => this.refreshControls());
    });
  }

  field(name) {
    return $(`[data-f="${name}"]`, this.root);
  }

  show(state, form = true) {
    this.state = state;
    $('[data-meta]', this.root).textContent = `韌體 ${state.firmware}`;
    const charge = state.chargeFlag ? (state.battery >= 100 ? '已充飽' : '充電中') : '';
    $('[data-battery]', this.root).innerHTML = batteryHtml(state.battery, charge);
    this.pill('已連線', 'ok');
    if (!form) return;
    const light = state.lightMode;
    this.field('light').innerHTML = option(0, '關閉', light === 0)
      + ctrl87.LIGHT_MODES.map(([id, name]) => option(id, name, id === light)).join('')
      + (light >= 253 ? option(light, 'FOCUS LAB 自訂燈效（保留不動）', true) : '');
    this.setRange('brightness', state.brightness, state.maxBrightness);
    this.setRange('speed', state.speed, state.maxSpeed);
    this.field('colorful').checked = state.colorful;
    this.field('color').value = toHex(state.color);
    $('[data-matrix]', this.root).hidden = !state.hasMatrix;
    if (state.hasMatrix) {
      const mode = state.matrixMode;
      this.field('matrix').innerHTML = option(0, '關閉', mode === 0)
        + Object.entries(ctrl87.MATRIX_MODES).map(([id, [name]]) => option(id, name, Number(id) === mode)).join('')
        + (mode && !(mode in ctrl87.MATRIX_MODES) ? option(mode, `其他（${mode}）`, true) : '');
      this.setRange('matrixBrightness', state.matrixBrightness, state.matrixMaxBrightness);
      this.setRange('matrixSpeed', state.matrixSpeed, state.matrixMaxSpeed);
      this.field('matrixColorful').checked = state.matrixColorful;
      this.field('matrixColor').value = toHex(state.matrixColor);
    }
    this.field('polling').value = state.polling ?? '';
    for (const [name, position] of [['sleep', ctrl87.SLEEP], ['deepSleep', ctrl87.DEEP_SLEEP]]) {
      const current = state.seconds(position);
      const choices = ctrl87.SLEEP_SECONDS.includes(current) ? ctrl87.SLEEP_SECONDS : [current, ...ctrl87.SLEEP_SECONDS];
      this.field(name).innerHTML = choices.map((s) => option(s, minutes(s), s === current)).join('');
    }
    for (const [name, position] of [['nkro', ctrl87.NKRO], ['mac', ctrl87.MAC], ['winLock', ctrl87.WIN_LOCK], ['snapTap', ctrl87.SNAP_TAP]]) {
      this.field(name).checked = state.flag(position);
    }
    this.refreshControls();
    this.showEditor(state);
  }

  setRange(name, value, max) {
    const input = this.field(name);
    input.max = max;
    input.value = value;
  }

  refreshControls() {
    if (!this.state) return;
    for (const name of ['brightness', 'speed', 'matrixBrightness', 'matrixSpeed']) {
      $(`[data-o="${name}"]`, this.root).textContent = this.field(name).value;
    }
    const light = Number(this.field('light').value);
    this.field('brightness').disabled = light === 0;
    this.field('speed').disabled = light === 0 || light === ctrl87.STEADY;
    this.field('colorful').disabled = light === 0;
    this.field('color').disabled = light === 0 || this.field('colorful').checked;
    if (this.state.hasMatrix) {
      const mode = Number(this.field('matrix').value);
      const [, usesBrightness, usesSpeed, usesColor] = ctrl87.MATRIX_MODES[mode] ?? ['', false, false, false];
      this.field('matrixBrightness').disabled = !usesBrightness;
      this.field('matrixSpeed').disabled = !usesSpeed;
      this.field('matrixColorful').disabled = !usesColor;
      this.field('matrixColor').disabled = !usesColor || this.field('matrixColorful').checked;
    }
  }

  /** Only the settings the form changed, as Ctrl87.apply takes them. */
  changes() {
    const s = this.state;
    const changed = {};
    const num = (name) => Number(this.field(name).value);
    const rgb = (name) => matrix.parseColor(this.field(name).value);
    const put = (key, value, current) => {
      if (JSON.stringify(value) !== JSON.stringify(current)) changed[key] = value;
    };
    put('light', num('light'), s.lightMode);
    put('brightness', num('brightness'), s.brightness);
    put('speed', num('speed'), s.speed);
    put('colorful', this.field('colorful').checked, s.colorful);
    put('color', rgb('color'), s.color);
    if (s.hasMatrix) {
      put('matrix', num('matrix'), s.matrixMode);
      put('matrixBrightness', num('matrixBrightness'), s.matrixBrightness);
      put('matrixSpeed', num('matrixSpeed'), s.matrixSpeed);
      put('matrixColorful', this.field('matrixColorful').checked, s.matrixColorful);
      put('matrixColor', rgb('matrixColor'), s.matrixColor);
    }
    if (this.field('polling').value) put('polling', num('polling'), s.polling);
    put('sleep', num('sleep'), s.seconds(ctrl87.SLEEP));
    put('deepSleep', num('deepSleep'), s.seconds(ctrl87.DEEP_SLEEP));
    put('nkro', this.field('nkro').checked, s.flag(ctrl87.NKRO));
    put('mac', this.field('mac').checked, s.flag(ctrl87.MAC));
    put('winLock', this.field('winLock').checked, s.flag(ctrl87.WIN_LOCK));
    put('snapTap', this.field('snapTap').checked, s.flag(ctrl87.SNAP_TAP));
    return changed;
  }

  async reload() {
    const state = await this.run('讀取鍵盤', () => this.driver.read());
    if (state) this.show(state);
  }

  async apply() {
    if (!this.state) return;
    const changes = this.changes();
    if (!Object.keys(changes).length) {
      this.message('沒有要套用的修改');
      return;
    }
    const state = await this.run('寫入鍵盤設定', () => this.driver.apply(changes), '已套用，並從鍵盤讀回確認');
    if (state) this.show(state);
  }

  showEditor(state) {
    const box = $('[data-gif]', this.root);
    box.hidden = !state.hasMatrix || !state.maxFrames;
    if (box.hidden) return;
    const frames = ctrl87.decodeFrames(state, state.animation);
    if (!this.editor) {
      this.editor = new MatrixEditor(box, state.matrixSize, state.maxFrames, (f) => this.writeAnimation(f));
    }
    if (!this.editor.dirty) this.editor.load(frames.length ? frames : [this.editor.blank()]);
  }

  async writeAnimation(frames) {
    const state = await this.run(`寫入 ${frames.length} 格動畫`, () => this.driver.writeAnimation(frames),
      `已寫入 ${frames.length} 格並開始播放（點陣效果已切到「GIF 動畫」）`);
    if (state) {
      this.editor.dirty = false;
      this.show(state);
    }
  }
}

/** A pixel editor for the keyboard's dot-matrix GIF frames. */
class MatrixEditor {
  constructor(box, [columns, rows], maxFrames, write) {
    Object.assign(this, { columns, rows, maxFrames, write, frames: [], index: 0, pen: '#FF1C1C', erase: false, dirty: false, playing: null });
    this.cell = Math.max(12, Math.min(26, Math.floor(420 / columns)));
    box.innerHTML = `
      <h3>點陣圖案（GIF 動畫）</h3>
      <div class="editor">
        <div class="canvas-wrap">
          <canvas class="dots" width="${columns * this.cell}" height="${rows * this.cell}"></canvas>
          <div class="palette">${matrix.PALETTE.map((c) => `<button type="button" style="background:${c}" value="${c}" title="${c}"></button>`).join('')}</div>
          <div class="tools">
            <input type="color" data-pen value="#ff1c1c" title="自選顏色">
            <button type="button" data-tool="pen" class="on">畫筆</button>
            <button type="button" data-tool="erase">橡皮擦</button>
            <button type="button" data-do="fill">整格填色</button>
            <button type="button" data-do="clear">清除</button>
          </div>
          <div class="tools">
            <button type="button" data-shift="left" title="往左移一格">←</button>
            <button type="button" data-shift="up" title="往上移一格">↑</button>
            <button type="button" data-shift="down" title="往下移一格">↓</button>
            <button type="button" data-shift="right" title="往右移一格">→</button>
          </div>
        </div>
        <div>
          <div class="tools">
            <button type="button" data-do="add">新增一格</button>
            <button type="button" data-do="copy">複製這格</button>
            <button type="button" data-do="delete">刪除這格</button>
            <button type="button" data-do="play">播放預覽</button>
          </div>
          <div class="frames"></div>
          <div class="tools" style="margin-top:16px">
            <select data-preset>${Object.keys(matrix.PRESETS).map((name) => option(name, name)).join('')}</select>
            <button type="button" data-do="preset">套用預設動畫</button>
          </div>
          <div class="tools" style="margin-top:8px">
            <button type="button" data-do="import">匯入 JSON</button>
            <button type="button" data-do="export">匯出 JSON</button>
            <input type="file" accept=".json,application/json" hidden>
          </div>
          <p class="hint">最多 ${maxFrames} 格，單張就是靜止畫面。JSON 檔和 FOCUS LAB 的點陣格式相同，可以互相匯入。預覽固定每格 150 ms，鍵盤上的快慢由點陣螢幕的「速度」決定。</p>
          <div class="actions"><button type="button" class="primary write">寫入鍵盤</button></div>
        </div>
      </div>`;
    this.box = box;
    this.canvas = $('canvas.dots', box);
    this.ctx = this.canvas.getContext('2d');
    this.bind();
  }

  blank() {
    return Array.from({ length: this.columns * this.rows }, () => [0, 0, 0]);
  }

  load(frames) {
    this.frames = frames.map((f) => f.map((d) => [...d]));
    this.index = Math.min(this.index, this.frames.length - 1);
    this.render();
  }

  changed() {
    this.dirty = true;
    this.render();
  }

  bind() {
    const box = this.box;
    $$('.palette button', box).forEach((b) => { b.onclick = () => this.setPen(b.value); });
    $('[data-pen]', box).oninput = (e) => this.setPen(e.target.value);
    $$('[data-tool]', box).forEach((b) => {
      b.onclick = () => {
        this.erase = b.dataset.tool === 'erase';
        $$('[data-tool]', box).forEach((x) => x.classList.toggle('on', x === b));
      };
    });
    $$('[data-shift]', box).forEach((b) => {
      b.onclick = () => {
        this.frames[this.index] = matrix.shift(this.frames[this.index], this.columns, b.dataset.shift);
        this.changed();
      };
    });
    const actions = {
      fill: () => { this.frames[this.index] = this.frames[this.index].map(() => matrix.parseColor(this.pen)); this.changed(); },
      clear: () => { this.frames[this.index] = this.blank(); this.changed(); },
      add: () => this.insert(this.blank()),
      copy: () => this.insert(this.frames[this.index].map((d) => [...d])),
      delete: () => {
        if (this.frames.length === 1) this.frames = [this.blank()];
        else this.frames.splice(this.index, 1);
        this.index = Math.min(this.index, this.frames.length - 1);
        this.changed();
      },
      play: () => this.togglePlay(),
      preset: () => {
        this.frames = matrix.preset($('[data-preset]', box).value, this.columns, this.rows, this.maxFrames);
        this.index = 0;
        this.changed();
      },
      import: () => $('input[type="file"]', box).click(),
      export: () => {
        const blob = new Blob([matrix.dumpJson('Device Hub', this.frames, 2)], { type: 'application/json' });
        const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'ctrl87-matrix.json' });
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      },
    };
    $$('[data-do]', box).forEach((b) => { b.onclick = actions[b.dataset.do]; });
    $('input[type="file"]', box).onchange = async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        this.frames = matrix.loadJson(await file.text(), this.columns, this.rows, this.maxFrames);
        this.index = 0;
        this.changed();
      } catch (error) {
        alert(`無法讀取這個檔案：${error.message}`);
      }
    };
    $('button.write', box).onclick = () => {
      this.stopPlay();
      this.write(this.frames);
    };
    let painting = false;
    const paint = (event) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = Math.floor(((event.clientX - rect.left) / rect.width) * this.columns);
      const y = Math.floor(((event.clientY - rect.top) / rect.height) * this.rows);
      if (x < 0 || y < 0 || x >= this.columns || y >= this.rows) return;
      const color = this.erase ? [0, 0, 0] : matrix.parseColor(this.pen);
      const dots = this.frames[this.index];
      if (dots[y * this.columns + x].join() === color.join()) return;
      dots[y * this.columns + x] = color;
      this.changed();
    };
    this.canvas.addEventListener('pointerdown', (e) => { painting = true; this.canvas.setPointerCapture(e.pointerId); paint(e); });
    this.canvas.addEventListener('pointermove', (e) => painting && paint(e));
    this.canvas.addEventListener('pointerup', () => { painting = false; });
    this.canvas.addEventListener('pointercancel', () => { painting = false; });
  }

  setPen(color) {
    this.pen = color.toUpperCase();
    this.erase = false;
    $('[data-pen]', this.box).value = color.toLowerCase();
    $$('[data-tool]', this.box).forEach((x) => x.classList.toggle('on', x.dataset.tool === 'pen'));
    $$('.palette button', this.box).forEach((b) => b.classList.toggle('on', b.value.toUpperCase() === this.pen));
  }

  insert(frame) {
    if (this.frames.length >= this.maxFrames) {
      alert(`最多 ${this.maxFrames} 格`);
      return;
    }
    this.frames.splice(this.index + 1, 0, frame);
    this.index += 1;
    this.changed();
  }

  togglePlay() {
    if (this.playing) {
      this.stopPlay();
      return;
    }
    $('[data-do="play"]', this.box).textContent = '停止預覽';
    this.playing = setInterval(() => {
      this.index = (this.index + 1) % this.frames.length;
      this.render();
    }, 150);
  }

  stopPlay() {
    clearInterval(this.playing);
    this.playing = null;
    $('[data-do="play"]', this.box).textContent = '播放預覽';
  }

  draw(ctx, dots, cell, gap) {
    ctx.fillStyle = '#111';
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    dots.forEach(([r, g, b], i) => {
      const x = (i % this.columns) * cell;
      const y = Math.floor(i / this.columns) * cell;
      ctx.fillStyle = r || g || b ? `rgb(${r} ${g} ${b})` : '#2a2a2e';
      ctx.fillRect(x + gap, y + gap, cell - gap * 2, cell - gap * 2);
    });
  }

  render() {
    this.draw(this.ctx, this.frames[this.index], this.cell, Math.max(1, Math.round(this.cell / 10)));
    const strip = $('.frames', this.box);
    strip.innerHTML = '';
    this.frames.forEach((dots, i) => {
      const thumb = document.createElement('canvas');
      thumb.width = this.columns * 4;
      thumb.height = this.rows * 4;
      thumb.title = `第 ${i + 1} 格`;
      thumb.classList.toggle('on', i === this.index);
      this.draw(thumb.getContext('2d'), dots, 4, 0.5);
      thumb.onclick = () => {
        this.stopPlay();
        this.index = i;
        this.render();
      };
      strip.append(thumb);
    });
    strip.append(el(`<span class="count">${this.frames.length} / ${this.maxFrames} 格</span>`));
  }
}

/** Draws an image (or video frame) into width x height: cover crops, contain letterboxes. */
function fit(source, sw, sh, width, height, mode) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, width, height);
  const scale = mode === 'cover' ? Math.max(width / sw, height / sh) : Math.min(width / sw, height / sh);
  const [w, h] = [sw * scale, sh * scale];
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, (width - w) / 2, (height - h) / 2, w, h);
  return ctx.getImageData(0, 0, width, height);
}

/** Every frame of an animated image file as ImageData, with its duration in ms. */
async function decodeAnimation(file, width, height, mode) {
  if (!('ImageDecoder' in window)) throw new Error('這個瀏覽器不能解開 GIF，請用新版 Chrome 或 Edge');
  const decoder = new ImageDecoder({ data: await file.arrayBuffer(), type: file.type || 'image/gif' });
  await decoder.tracks.ready;
  const count = decoder.tracks.selectedTrack?.frameCount ?? 1;
  const frames = [];
  for (let i = 0; i < count; i++) {
    const { image } = await decoder.decode({ frameIndex: i });
    frames.push({ image: fit(image, image.displayWidth, image.displayHeight, width, height, mode), ms: (image.duration ?? 100000) / 1000 });
    image.close();
  }
  decoder.close();
  return frames;
}

/** Picks n frames spread over the list (repeats them when there are fewer). */
const spread = (list, n) => Array.from({ length: n }, (_, i) => list[Math.floor((i * list.length) / n)]);

class ScreenPanel extends Panel {
  constructor(driver) {
    const fps = store.get('al80.fps', 24);
    super(driver, `
      <div class="grid">
        <div class="group">
          <h3>時間與畫面</h3>
          <div class="row"><span class="label">時鐘</span><button data-act="clock">同步電腦時間</button></div>
          <div class="row"><span class="label">顯示</span>
            <div class="segmented">${[['home', '主頁'], ['picture', '圖片'], ['gif', 'GIF']].map(([page, name]) => `<button type="button" data-act="page" value="${page}">${name}</button>`).join('')}</div></div>
          <p class="hint">這個螢幕不會回報目前的狀態，所以這裡只能寫入，沒辦法讀回。上傳圖片或 GIF 之後，按上面的按鈕切到對應的畫面。</p>
        </div>
        <div class="group">
          <h3>圖片</h3>
          <div class="screen-pick">
            <canvas class="screen" data-c="picture" width="${al80.WIDTH}" height="${al80.HEIGHT}"></canvas>
            <div>
              <div class="row"><label>檔案</label><input type="file" accept="image/*" data-f="picture"></div>
              <div class="row"><label>縮放</label><select data-f="picture-fit">${option('cover', '填滿（裁掉多的）')}${option('contain', '完整顯示（補黑邊）')}</select></div>
              <p class="hint">螢幕是 ${al80.WIDTH}×${al80.HEIGHT}（直的），圖片會自動縮放。</p>
            </div>
          </div>
          <div class="actions">
            <button data-act="delete-pictures">刪除鍵盤上的圖片</button>
            <button data-act="picture" class="primary">寫入圖片</button>
          </div>
        </div>
        <div class="group wide">
          <h3>GIF 動畫</h3>
          <div class="screen-pick">
            <canvas class="screen" data-c="gif" width="${al80.WIDTH}" height="${al80.HEIGHT}"></canvas>
            <div>
              <div class="row"><label>檔案</label><input type="file" accept="image/gif,image/webp,image/png" data-f="gif"></div>
              <div class="row"><label>縮放</label><select data-f="gif-fit">${option('cover', '填滿（裁掉多的）')}${option('contain', '完整顯示（補黑邊）')}</select></div>
              <div class="row"><label>寫到</label><select data-f="slot">${Object.entries(al80.SLOTS).map(([slot, [name, height]]) => option(slot, `${name}（${al80.WIDTH}×${height}，${slot === '2' ? `${al80.BOOT_FRAMES} 格` : `最多 ${al80.MAX_FRAMES} 格`}）`)).join('')}</select></div>
              <div class="row"><label>播放速度</label><input type="range" data-f="fps" min="1" max="30" step="1" value="${fps}"><output data-o="fps">${fps}</output></div>
              <p class="hint" data-gif-info>選一個 GIF 檔。影格太多會平均挑掉一些；開機動畫固定 ${al80.BOOT_FRAMES} 格。寫入時每 16 格要等鍵盤清除記憶體約 3 秒，64 格大約一分鐘。</p>
            </div>
          </div>
          <div class="actions">
            <button data-act="delete-gif">清除這個欄位</button>
            <button data-act="fps">只套用播放速度</button>
            <button data-act="gif" class="primary">寫入 GIF</button>
          </div>
        </div>
      </div>`);
    this.gif = null; // { frames: [{image, ms}], name }
    this.picture = null; // ImageBitmap
    $('[data-act="reload"]', this.root).hidden = true;
    $('[data-act="clock"]', this.root).onclick = () => this.syncClock();
    $$('[data-act="page"]', this.root).forEach((button) => {
      button.onclick = () => this.run('切換畫面', () => this.driver.showPage(button.value), `已切到「${button.textContent}」`);
    });
    $('[data-f="picture"]', this.root).onchange = (event) => this.loadPicture(event.target.files[0]);
    $('[data-f="picture-fit"]', this.root).onchange = () => this.drawPicture();
    $('[data-act="picture"]', this.root).onclick = () => this.writePicture();
    $('[data-act="delete-pictures"]', this.root).onclick = () => {
      if (confirm('刪除鍵盤上儲存的圖片？')) this.run('刪除圖片', () => this.driver.deletePictures(), '已刪除鍵盤上的圖片');
    };
    $('[data-f="gif"]', this.root).onchange = () => this.loadGif();
    $('[data-f="gif-fit"]', this.root).onchange = () => this.loadGif();
    $('[data-f="slot"]', this.root).onchange = () => this.loadGif();
    $('[data-f="fps"]', this.root).oninput = (event) => { $('[data-o="fps"]', this.root).textContent = event.target.value; };
    $('[data-act="gif"]', this.root).onclick = () => this.writeGif();
    $('[data-act="fps"]', this.root).onclick = () => {
      const [fps, slot] = [this.fps(), this.slot()];
      this.run('寫入播放速度', async () => { await this.driver.setFps(fps, slot); return true; }, `${al80.SLOTS[slot][0]} 改成 ${fps} FPS`)
        .then((ok) => ok && store.set('al80.fps', fps));
    };
    $('[data-act="delete-gif"]', this.root).onclick = () => {
      const slot = this.slot();
      if (confirm(`清除鍵盤上的「${al80.SLOTS[slot][0]}」？`)) this.run('清除 GIF', () => this.driver.deleteGif(slot), `已清除「${al80.SLOTS[slot][0]}」`);
    };
    this.refreshControls();
  }

  slot() {
    return Number($('[data-f="slot"]', this.root).value);
  }

  fps() {
    return Number($('[data-f="fps"]', this.root).value);
  }

  stop() {
    clearTimeout(this.playTimer);
  }

  refreshControls() {
    $('[data-act="picture"]', this.root).disabled = this.busy || !this.picture;
    $('[data-act="gif"]', this.root).disabled = this.busy || !this.gif;
  }

  async reload() {
    this.pill('已連線', 'ok');
    $('[data-meta]', this.root).textContent = 'USB 線';
  }

  syncClock() {
    const now = new Date();
    return this.run('同步時間', () => this.driver.syncClock(now), `已設成 ${now.toLocaleString('zh-TW', { hour12: false })}`);
  }

  async loadPicture(file) {
    if (!file) return;
    try {
      this.picture = await createImageBitmap(file);
      this.drawPicture();
      this.message(`已載入 ${file.name}`);
    } catch {
      this.picture = null;
      this.message('讀不到這張圖片', 'error');
    }
    this.refreshControls();
  }

  drawPicture() {
    if (!this.picture) return;
    const mode = $('[data-f="picture-fit"]', this.root).value;
    this.pictureData = fit(this.picture, this.picture.width, this.picture.height, al80.WIDTH, al80.HEIGHT, mode);
    $('[data-c="picture"]', this.root).getContext('2d').putImageData(this.pictureData, 0, 0);
  }

  writePicture() {
    const dots = al80.encodePixels(this.pictureData.data);
    return this.run('寫入圖片', () => this.driver.writePicture(dots), '已寫入圖片；按「顯示：圖片」切過去看');
  }

  async loadGif() {
    const file = $('[data-f="gif"]', this.root).files[0];
    if (!file) return;
    const slot = this.slot();
    const height = al80.SLOTS[slot][1];
    const canvas = $('[data-c="gif"]', this.root);
    canvas.height = height;
    this.stop();
    try {
      const all = await decodeAnimation(file, al80.WIDTH, height, $('[data-f="gif-fit"]', this.root).value);
      const want = slot === 2 ? al80.BOOT_FRAMES : Math.min(all.length, al80.MAX_FRAMES);
      const frames = all.length === want ? all : spread(all, want);
      const total = all.reduce((sum, f) => sum + f.ms, 0);
      const fps = Math.max(1, Math.min(30, Math.round((all.length * 1000) / (total || all.length * 100))));
      $('[data-f="fps"]', this.root).value = fps;
      $('[data-o="fps"]', this.root).textContent = fps;
      this.gif = { frames, name: file.name };
      $('[data-gif-info]', this.root).textContent = `${file.name}：原本 ${all.length} 格，寫入 ${frames.length} 格，`
        + `建議速度 ${fps} FPS（依 GIF 本身的速度算的）。`;
      this.message(`已載入 ${file.name}`);
      this.play(0);
    } catch (error) {
      this.gif = null;
      this.message(`讀不到這個 GIF（${error.message}）`, 'error');
    }
    this.refreshControls();
  }

  play(index) {
    if (!this.gif) return;
    const { frames } = this.gif;
    $('[data-c="gif"]', this.root).getContext('2d').putImageData(frames[index % frames.length].image, 0, 0);
    this.playTimer = setTimeout(() => this.play(index + 1), 1000 / this.fps());
  }

  async writeGif() {
    const [slot, fps] = [this.slot(), this.fps()];
    const height = al80.SLOTS[slot][1];
    const frames = this.gif.frames.map((f) => al80.encodePixels(f.image.data, al80.WIDTH, height));
    const ok = await this.run(`寫入 ${frames.length} 格 GIF`, async () => {
      await this.driver.writeGif(frames, {
        slot, fps, onProgress: (n, total) => this.message(`寫入 GIF：${n} / ${total} 格…`),
      });
      return true;
    }, `已把 ${frames.length} 格寫到「${al80.SLOTS[slot][0]}」，速度 ${fps} FPS；按「顯示：GIF」切過去看`);
    if (ok) store.set('al80.fps', fps);
  }
}

const panels = new Map(); // HIDDevice -> Panel
const PANELS = new Map([[AulaSC380, MousePanel], [Ctrl87, KeyboardPanel], [AL80Screen, ScreenPanel]]);

function updateEmpty() {
  $('#empty').hidden = panels.size > 0;
}

/** Opens a panel for device; returns what happened, in words. */
function attach(device) {
  const Driver = driverFor(device);
  if (!Driver) return '沒有對得上的驅動';
  if (panels.has(device)) return '已經開著';
  try {
    // One panel per link: a receiver can show up as several HID devices, but the
    // same mouse on its receiver and on its cable gets a panel for each.
    const driver = new Driver(device);
    if ([...panels.values()].some((p) => sameLink(p.driver, driver))) return '同一條連線已經有卡片';
    const panel = new (PANELS.get(Driver))(driver);
    panels.set(device, panel);
    $('#devices').append(panel.root);
    updateEmpty();
    panel.start().catch((error) => status(`${Driver.label} 開啟時出錯：${error.stack ?? error}`, true));
    return '已開啟卡片';
  } catch (error) {
    status(`${Driver.label} 卡片出錯：${error.stack ?? error}`, true);
    return `出錯：${error.message}`;
  }
}

/** A line under the header saying what the last connect did. */
function status(text, error = false) {
  const node = $('#status');
  node.hidden = !text;
  node.textContent = text;
  node.classList.toggle('error', error);
}

async function connect() {
  let devices;
  status('開啟選擇視窗…');
  try {
    devices = await navigator.hid.requestDevice({ filters: DRIVERS.flatMap((Driver) => Driver.filters) });
  } catch (error) {
    status(`選擇視窗出錯：${error.message}`, true);
    return;
  }
  if (!devices.length) {
    status('沒有選到裝置（選擇視窗被關掉，或 Chrome 沒有交回裝置）。');
    return;
  }
  const lines = devices.map((d) => {
    const Driver = driverFor(d);
    return `${describe(d)}\n  → ${Driver ? `對上「${Driver.label}」，${attach(d)}` : `沒有對得上的驅動${hint(d)}`}`;
  });
  status(`Chrome 交回 ${devices.length} 個裝置：\n\n${lines.join('\n\n')}`);
  showUnmatched();
}

const hex4 = (n) => n.toString(16).padStart(4, '0').toUpperCase();
const describe = (d) => `${d.productName}（${hex4(d.vendorId)}:${hex4(d.productId)}）\n`
  + d.collections.map((c) => `  usage page ${hex4(c.usagePage)} / usage ${hex4(c.usage)}，`
    + `輸出報告 ${c.outputReports.map((r) => r.reportId).join(',') || '無'}，輸入報告 ${c.inputReports.map((r) => r.reportId).join(',') || '無'}`).join('\n');

/**
 * Why a known device has no usable interface. The SC380's settings interface (FF02,
 * on both the receiver and the cable) declares its 32-byte reports without usages,
 * so Chrome on Windows sees no reports on it and never offers it.
 */
function hint(d) {
  if ((d.vendorId === 0x088d && d.productId === 0x062e) || (d.vendorId === 0x089d && d.productId === 0x062f)) {
    return '\n  這是 AULA SC380 的一般滑鼠介面，不是設定介面。滑鼠的設定介面沒有宣告報告格式，'
      + '\n  Windows 上的 Chrome 拿不到它，請改用頁尾的「本機小程式」連線（接收器和 USB 線都一樣）。';
  }
  return '';
}

/** Lists allowed devices no driver takes, with the collections Chrome reports. */
async function showUnmatched() {
  const devices = (await navigator.hid.getDevices()).filter((d) => !driverFor(d));
  $('#unmatched').hidden = !devices.length;
  $('#unmatched-list').textContent = devices.map((d) => describe(d) + hint(d)).join('\n\n');
}

// ---- 本機小程式：Chrome 拿不到的介面（SC380 的設定介面）從這裡來 ----

const HELPER_KEY = 'device-hub:helper';
const HELPER_DOC = 'https://github.com/Chang-Ning-Hao/device-hub/tree/main/helper';
let bridge = null;

function showHelper() {
  const node = $('#helper');
  if (!bridge) {
    node.innerHTML = '本機小程式：未啟用 <button class="link" data-on>啟用</button>'
      + ` · <a href="${HELPER_DOC}" target="_blank" rel="noopener">這是什麼</a>`;
    $('[data-on]', node).onclick = () => {
      localStorage.setItem(HELPER_KEY, '1');
      startHelper();
    };
  } else if (bridge.connected) {
    node.innerHTML = `本機小程式：已連線 ${esc(bridge.version ?? '')} <button class="link" data-off>停用</button>`;
  } else {
    node.innerHTML = '本機小程式：沒有在執行，每 5 秒重試'
      + ` · <a href="${HELPER_DOC}" target="_blank" rel="noopener">怎麼執行</a> <button class="link" data-off>停用</button>`;
  }
  const off = $('[data-off]', node);
  if (off) off.onclick = () => {
    localStorage.removeItem(HELPER_KEY);
    const old = bridge;
    bridge = null;
    old.getDevices().forEach((device) => panels.get(device)?.remove());
    old.stop();
    showHelper();
  };
}

function startHelper() {
  if (bridge) return;
  bridge = new Bridge();
  bridge.addEventListener('state', showHelper);
  bridge.addEventListener('connect', (event) => attach(event.device));
  bridge.addEventListener('disconnect', (event) => panels.get(event.device)?.remove());
  bridge.start();
  showHelper();
}

function init() {
  $('#version').textContent = `驅動 device-hub ${VERSION}`;
  if (!supported()) {
    $('#unsupported').hidden = false;
    return;
  }
  $('#supported').innerHTML = DRIVERS.map((Driver) => `<li><b>${esc(Driver.label)}</b>：${esc(Driver.summary ?? '')}</li>`).join('');
  const button = el('<button class="primary">連接裝置</button>');
  button.onclick = connect;
  $('#add').append(button);
  navigator.hid.addEventListener('connect', (event) => attach(event.device));
  window.addEventListener('error', (event) => status(`網頁出錯：${event.message}`, true));
  window.addEventListener('unhandledrejection', (event) => status(`網頁出錯：${event.reason?.stack ?? event.reason}`, true));
  navigator.hid.addEventListener('disconnect', (event) => panels.get(event.device)?.remove());
  navigator.hid.getDevices().then((devices) => devices.forEach(attach)).then(showUnmatched);
  if (localStorage.getItem(HELPER_KEY)) startHelper();
  else showHelper();
}

init();
