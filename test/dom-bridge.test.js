const assert = require('node:assert/strict');
const test = require('node:test');
const bridge = require('../lib/dom-bridge.js');

// Minimal DOM tree mock supporting tag, .class, [attr="val"], descendant, and comma selectors
class MockElement {
  constructor(tag, attrs = {}, children = [], text = '') {
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.children = [];
    this.parentNode = null;
    this._text = text;
    this.clicks = 0;
    this.events = [];
    this.value = attrs.value ?? '';
    this.checked = Boolean(attrs.checked);
    this.classList = {
      contains: (cls) =>
        String(this.attrs.class || '')
          .split(/\s+/)
          .filter(Boolean)
          .includes(cls),
    };
    for (const child of children) {
      this.appendChild(child);
    }
  }

  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) this.children.splice(idx, 1);
    child.parentNode = null;
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name)
      ? String(this.attrs[name])
      : null;
  }

  get textContent() {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  cloneNode(deep) {
    const clonedChildren = deep ? this.children.map((c) => c.cloneNode(true)) : [];
    return new MockElement(this.tagName, { ...this.attrs }, clonedChildren, this._text);
  }

  click() {
    this.clicks += 1;
    if (typeof this.onClick === 'function') this.onClick();
  }

  dispatchEvent(ev) {
    this.events.push(ev.type);
  }

  matchesSimple(simple) {
    let rest = simple.trim();
    if (!rest) return false;

    const attrMatches = [];
    rest = rest.replace(/\[([^=\]]+)(?:="([^"]*)")?\]/g, (_m, k, v) => {
      attrMatches.push([k.trim(), v]);
      return '';
    });

    const classMatches = [];
    rest = rest.replace(/\.([a-zA-Z0-9_-]+)/g, (_m, cls) => {
      classMatches.push(cls);
      return '';
    });

    if (rest && rest !== '*' && this.tagName !== rest.toUpperCase()) {
      return false;
    }
    for (const cls of classMatches) {
      if (!this.classList.contains(cls)) return false;
    }
    for (const [k, v] of attrMatches) {
      const actual = this.getAttribute(k);
      if (v === undefined) {
        if (actual === null) return false;
      } else if (actual !== v) {
        return false;
      }
    }
    return true;
  }

  allDescendants() {
    const out = [];
    for (const c of this.children) {
      out.push(c, ...c.allDescendants());
    }
    return out;
  }

  matchesChain(parts, idx) {
    if (!this.matchesSimple(parts[idx])) return false;
    if (idx === 0) return true;
    let p = this.parentNode;
    while (p) {
      if (p.matchesChain(parts, idx - 1)) return true;
      p = p.parentNode;
    }
    return false;
  }

  querySelectorAll(selector) {
    const groups = selector.split(',').map((s) => s.trim()).filter(Boolean);
    const descendants = this.allDescendants();
    const seen = new Set();
    const results = [];
    for (const el of descendants) {
      for (const group of groups) {
        const parts = group.split(/\s+/).filter(Boolean);
        if (el.matchesChain(parts, parts.length - 1)) {
          if (!seen.has(el)) {
            seen.add(el);
            results.push(el);
          }
          break;
        }
      }
    }
    return results;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function el(tag, attrs, children, text) {
  return new MockElement(tag, attrs, children, text);
}

function makeStorage(obj) {
  return {
    getItem: (key) => (key === 'settings' && obj !== undefined ? JSON.stringify(obj) : null),
  };
}

function buildCaptionApp({
  micTestId = 'zc-recog-toggle',
  micTip = 'Écouter',
  micClass = 'btn btn-circle btn-accent',
  micIcon = 'heroMicrophoneSlash',
  micSparkles = false,
  drawerPresent = false,
  pauseIcon = 'heroPause',
  pausedBadge = false,
  inPip = false,
  modelState = 'none',
  obsClass = 'badge-success',
  broadcasting = false,
} = {}) {
  const micChildren = [el('ng-icon', { name: micIcon, 'data-tip': micTip })];
  if (micSparkles) micChildren.push(el('ng-icon', { name: 'heroSparkles' }));
  const micBtn = el('button', { 'data-testid': micTestId, class: micClass, 'data-tip': micTip }, micChildren);

  const pauseBtn = el('button', { class: 'btn' }, [el('ng-icon', { name: pauseIcon })]);
  const clearBtn = el('button', { 'data-testid': 'zc-recog-clear' });
  const textSizeInc = el('button', {}, [el('ng-icon', { name: 'tablerTextIncrease' })]);
  const textSizeDec = el('button', {}, [el('ng-icon', { name: 'tablerTextDecrease' })]);
  const textSizeDetails = el('details', {}, [
    el('summary', {}, [el('ng-icon', { name: 'tablerTextSize' })]),
    textSizeInc,
    textSizeDec,
  ]);
  const lineInc = el('button', {}, [el('ng-icon', { name: 'tablerPlus' })]);
  const lineDec = el('button', {}, [el('ng-icon', { name: 'tablerMinus' })]);
  const lineDetails = el('details', {}, [
    el('summary', {}, [el('ng-icon', { name: 'tablerLineHeight' })]),
    lineInc,
    lineDec,
  ]);
  const histInc = el('button', {}, [el('ng-icon', { name: 'tablerPlus' })]);
  const histDec = el('button', {}, [el('ng-icon', { name: 'tablerMinus' })]);
  const histDetails = el('details', {}, [
    el('summary', {}, [el('ng-icon', { name: 'tablerHistory' })]),
    histInc,
    histDec,
  ]);

  const transToggle = el('input', { 'data-testid': 'zc-sidebar-translation-enable', type: 'checkbox', checked: true });
  const modeSplit = el('button', { 'data-testid': 'zc-sidebar-mode-split' });
  const modeTrans = el('button', { 'data-testid': 'zc-sidebar-mode-translated' });
  const modeOrig = el('button', { 'data-testid': 'zc-sidebar-original-only' });
  const targetLang = el('select', { 'data-testid': 'zc-sidebar-target-lang', value: 'es' }, [
    el('option', { value: 'es' }, [], 'Spanish'),
    el('option', { value: 'fr' }, [], 'French'),
  ]);
  const orientVert = el('button', { 'data-testid': 'zc-sidebar-orientation-vertical' });
  const orientHoriz = el('button', { 'data-testid': 'zc-sidebar-orientation-horizontal' });
  const swapPanes = el('button', { 'data-testid': 'zc-sidebar-swap-panes' });
  const pipOrig = el('button', { 'data-testid': 'zc-sidebar-pip-original' });
  const pipTrans = el('button', { 'data-testid': 'zc-sidebar-pip-translated' });
  const pipSplit = el('button', { 'data-testid': 'zc-sidebar-pip-split' });
  const flowBtn = el('button', { 'data-testid': 'zc-recog-flow' });

  const sidebar = el('app-recognition-control-sidebar', {}, [
    pauseBtn,
    clearBtn,
    textSizeDetails,
    lineDetails,
    histDetails,
    transToggle,
    modeSplit,
    modeTrans,
    modeOrig,
    targetLang,
    orientVert,
    orientHoriz,
    swapPanes,
    pipOrig,
    pipTrans,
    pipSplit,
    flowBtn,
  ]);

  const origPane = el('div', { 'data-testid': 'zc-caption-pane-original' }, [
    el('app-recognized-text', {}, [
      ...(pausedBadge ? [el('div', { class: 'badge badge-warning' }, [], 'Paused')] : []),
      el('div', { 'data-testid': 'zc-caption-line' }, [
        el('span', { 'data-testid': 'zc-line-lang' }, [], 'FR'),
      ], 'Hello everyone'),
    ]),
    el('app-recognized-live-text', {}, [
      el('div', { class: 'recognized-text live' }, [], 'Welcome back team'),
    ]),
  ]);

  const transPane = el('div', { 'data-testid': 'zc-caption-pane-translated' }, [
    el('app-recognized-text', {}, [
      el('div', { 'data-testid': 'zc-caption-line' }, [], 'Hola a todos'),
      el('div', { 'data-testid': 'zc-caption-line' }, [
        el('span', { 'data-testid': 'zc-line-pending' }, [], '…'),
      ]),
    ]),
    el('app-recognized-live-text', {}, [
      el('div', { class: 'recognized-text live' }, [], ''),
    ]),
    ...(modelState === 'downloadable'
      ? [el('button', { 'data-testid': 'zc-caption-download-model' })]
      : []),
    ...(modelState === 'downloading'
      ? [
          el('div', { 'data-testid': 'zc-caption-download-progress' }, [
            el('progress', { value: '64', max: '100' }),
          ]),
        ]
      : []),
    ...(modelState === 'failing'
      ? [el('div', { 'data-testid': 'zc-caption-translate-failed' })]
      : []),
  ]);

  const pipFeedOrig = el('button', { 'data-testid': 'zc-pip-feed-original' });
  const pipFeedSplit = el('button', { 'data-testid': 'zc-pip-feed-split' });
  const captionArea = el('div', { class: 'caption-container' }, [
    origPane,
    transPane,
    pipFeedOrig,
    pipFeedSplit,
  ]);

  const obsEl = el('app-obs-connection-status', {}, [
    el('span', { class: `indicator-item badge ${obsClass}` }),
  ]);

  const mainChildren = [micBtn, obsEl, sidebar];
  if (drawerPresent) mainChildren.push(el('label', { for: 'drawer-enable' }));
  if (broadcasting) {
    mainChildren.push(
      el('button', { 'data-testid': 'zc-share-end' }),
      el('button', { 'data-testid': 'zc-share-end-confirm' }),
      el('div', { 'data-testid': 'zc-share-session-id' }, [], 'room-42'),
      el('div', { 'data-testid': 'zc-share-join-code' }, [], '123456')
    );
  }

  let pipReturnBtn = null;
  let pipDoc = null;
  if (inPip) {
    pipReturnBtn = el('button', { 'data-testid': 'zc-pip-return' });
    mainChildren.push(pipReturnBtn);
    pipDoc = el('document', {}, [captionArea]);
    pipDoc.fullscreenElement = null;
  } else {
    mainChildren.push(captionArea);
  }

  const doc = el('document', {}, mainChildren);
  doc.fullscreenElement = null;
  const win = {
    location: { pathname: '/' },
    SpeechRecognition: function SpeechRecognition() {},
    documentPictureInPicture: {
      window: inPip ? { document: pipDoc, close: () => { win.pipClosed = true; } } : null,
    },
    Event: class FakeEvent {
      constructor(type, opts) {
        this.type = type;
        this.bubbles = Boolean(opts && opts.bubbles);
      }
    },
  };

  return {
    doc,
    win,
    refs: {
      micBtn,
      pauseBtn,
      clearBtn,
      textSizeInc,
      textSizeDec,
      lineInc,
      lineDec,
      histInc,
      histDec,
      transToggle,
      modeSplit,
      modeTrans,
      modeOrig,
      targetLang,
      orientVert,
      orientHoriz,
      swapPanes,
      pipOrig,
      pipTrans,
      pipSplit,
      pipFeedOrig,
      pipFeedSplit,
      pipReturnBtn,
      flowBtn,
    },
  };
}

test('language-agnostic 4-state recognition detection works in non-English locales', () => {
  const stopped = buildCaptionApp({ micTip: 'Écouter', micIcon: 'heroMicrophoneSlash', micClass: 'btn btn-accent' });
  assert.equal(bridge.extractDomState(stopped.doc, stopped.win, makeStorage({})).captionState, 'stopped');

  const running = buildCaptionApp({ micTip: 'Arrêter', micIcon: 'heroMicrophone', micClass: 'btn btn-primary', drawerPresent: true });
  assert.equal(bridge.extractDomState(running.doc, running.win, makeStorage({})).captionState, 'running');

  const paused = buildCaptionApp({ micTip: 'Arrêter', micIcon: 'heroMicrophoneSlash', micClass: 'btn btn-primary', pauseIcon: 'heroPlayPause', drawerPresent: true, pausedBadge: true });
  assert.equal(bridge.extractDomState(paused.doc, paused.win, makeStorage({})).captionState, 'paused');

  const errored = buildCaptionApp({ micTestId: 'zc-recog-audio-enable', micTip: 'Error mic', micIcon: 'heroExclamationTriangle', micClass: 'btn btn-error' });
  const errState = bridge.extractDomState(errored.doc, errored.win, makeStorage({}));
  assert.equal(errState.captionState, 'error');
  assert.equal(errState.recognitionEngine, 'azure');
});

test('split-pane caption extraction separates panes, strips language badge, ignores pending placeholder, and reads inside Document PiP', () => {
  const app = buildCaptionApp({ inPip: true, modelState: 'downloading', broadcasting: true });
  const storage = makeStorage({
    lang: 'en',
    dialect: 'en-US',
    textSize: 'textSize-4xl',
    lineHeight: 'lineHeight-relaxed',
    renderHistory: 20,
    textFlow: 'top-down',
    theme: 'Zip-Dark',
    fontFamily: 'Lexend',
    shortcutsEnabled: false,
    transcription: { enabled: true },
    translation: {
      enabled: true,
      mode: 'split',
      targetLanguage: 'es',
      splitOrientation: 'horizontal',
      paneOrder: 'translated-first',
      pipContent: 'split',
      obsFeed: 'translated',
    },
  });

  const state = bridge.extractDomState(app.doc, app.win, storage);
  assert.equal(state.pipSupported, true);
  assert.equal(state.pipActive, true);
  assert.equal(state.liveText, 'Welcome back team');
  assert.equal(state.lastWord, 'team');
  assert.equal(state.lastLine, 'Hello everyone');
  assert.equal(state.lastTranslatedLine, 'Hola a todos');
  assert.equal(state.lastTranslatedWord, 'todos');
  assert.equal(state.translationModelStatus, 'downloading');
  assert.equal(state.translationDownloadProgress, 64);
  assert.equal(state.obsStatus, 'streaming');
  assert.equal(state.obsFeed, 'translated');
  assert.equal(state.broadcastActive, true);
  assert.equal(state.broadcastRoomId, 'room-42');
  assert.equal(state.broadcastJoinCode, '123456');
  assert.equal(state.renderHistory, 20);
  assert.equal(state.shortcutsEnabled, false);
  assert.equal(state.transcriptionEnabled, true);
});

test('readStoredSettings handles missing or malformed JSON gracefully', () => {
  const badStorage = { getItem: () => '{broken' };
  const s = bridge.readStoredSettings(badStorage);
  assert.equal(s.renderHistory, 15);
  assert.equal(s.translationEnabled, false);
  assert.equal(s.textFlow, 'bottom-up');
});

test('executeDomCommand triggers all Zip Captions v0.6.2 actions including heroPlayPause fix and PiP window controls', () => {
  const app = buildCaptionApp({
    inPip: true,
    pauseIcon: 'heroPlayPause',
    drawerPresent: true,
    broadcasting: true,
  });
  const storage = makeStorage({
    translation: { enabled: true, mode: 'split', targetLanguage: 'es', splitOrientation: 'vertical', pipContent: 'original' },
    textFlow: 'bottom-up',
  });

  assert.equal(bridge.executeDomCommand(app.doc, app.win, storage, 'listen', { mode: 'toggle' }).ok, true);
  assert.equal(app.refs.micBtn.clicks, 1);

  // heroPlayPause resume fix
  assert.equal(bridge.executeDomCommand(app.doc, app.win, storage, 'pause', { mode: 'resume' }).ok, true);
  assert.equal(app.refs.pauseBtn.clicks, 1);

  assert.equal(bridge.executeDomCommand(app.doc, app.win, storage, 'clear_screen', {}).ok, true);
  assert.equal(app.refs.clearBtn.clicks, 1);

  assert.equal(bridge.executeDomCommand(app.doc, app.win, storage, 'translation_enable', { mode: 'off' }).ok, true);
  assert.equal(app.refs.transToggle.checked, false);
  assert.ok(app.refs.transToggle.events.includes('change'));

  assert.equal(bridge.executeDomCommand(app.doc, app.win, storage, 'translation_mode', { mode: 'translated-only' }).ok, true);
  assert.equal(app.refs.modeTrans.clicks, 1);

  assert.equal(bridge.executeDomCommand(app.doc, app.win, storage, 'translation_target_language', { language: 'fr' }).ok, true);
  assert.equal(app.refs.targetLang.value, 'fr');
  assert.ok(app.refs.targetLang.events.includes('change'));

  const unavailableLangResult = bridge.executeDomCommand(app.doc, app.win, storage, 'translation_target_language', { language: 'en' });
  assert.equal(unavailableLangResult.ok, false);
  assert.equal(app.refs.targetLang.value, 'fr');

  assert.equal(bridge.executeDomCommand(app.doc, app.win, storage, 'translation_orientation', { orientation: 'horizontal' }).ok, true);
  assert.equal(app.refs.orientHoriz.clicks, 1);

  assert.equal(bridge.executeDomCommand(app.doc, app.win, storage, 'translation_swap_panes', {}).ok, true);
  assert.equal(app.refs.swapPanes.clicks, 1);

  // PiP feed switch prefers zc-pip-feed-* inside the floating PiP doc
  assert.equal(bridge.executeDomCommand(app.doc, app.win, storage, 'pip_content', { content: 'split' }).ok, true);
  assert.equal(app.refs.pipFeedSplit.clicks, 1);

  assert.equal(bridge.executeDomCommand(app.doc, app.win, storage, 'pip_close', {}).ok, true);
  assert.equal(app.refs.pipReturnBtn.clicks, 1);

  assert.equal(bridge.executeDomCommand(app.doc, app.win, storage, 'text_size', { direction: 'increase' }).ok, true);
  assert.equal(app.refs.textSizeInc.clicks, 1);

  assert.equal(bridge.executeDomCommand(app.doc, app.win, storage, 'line_height', { direction: 'decrease' }).ok, true);
  assert.equal(app.refs.lineDec.clicks, 1);

  assert.equal(bridge.executeDomCommand(app.doc, app.win, storage, 'render_history', { direction: 'increase' }).ok, true);
  assert.equal(app.refs.histInc.clicks, 1);

  assert.equal(bridge.executeDomCommand(app.doc, app.win, storage, 'text_flow', { flow: 'top-down' }).ok, true);
  assert.equal(app.refs.flowBtn.clicks, 1);

  assert.equal(bridge.executeDomCommand(app.doc, app.win, storage, 'broadcast_end', { confirm: true }).ok, true);
  assert.equal(app.doc.querySelector('[data-testid="zc-share-end"]').clicks, 1);
  assert.equal(app.doc.querySelector('[data-testid="zc-share-end-confirm"]').clicks, 1);
});

test('normalizeCommandMessage maps both v2 commands and legacy strings', () => {
  assert.deepEqual(bridge.normalizeCommandMessage('TOGGLE_LISTEN'), {
    action: 'listen',
    params: { mode: 'toggle' },
  });
  assert.deepEqual(bridge.normalizeCommandMessage({ command: 'PLAY_PAUSE' }), {
    action: 'pause',
    params: { mode: 'toggle' },
  });
  assert.deepEqual(
    bridge.normalizeCommandMessage({ v: 2, type: 'command', action: 'clear_screen', params: {} }),
    { action: 'clear_screen', params: {} }
  );
  assert.equal(bridge.normalizeCommandMessage('UNKNOWN'), null);
});

test('readStoredSettings defaults and parses custom togglePipShortcut', () => {
  const defaultSettings = bridge.readStoredSettings(makeStorage({}));
  assert.equal(defaultSettings.togglePipShortcut, 'KeyI');

  const app = buildCaptionApp();
  const customStorage = makeStorage({ shortcuts: { togglePip: 'KeyK' } });
  const domState = bridge.extractDomState(app.doc, app.win, customStorage);
  assert.equal(domState.togglePipShortcut, 'KeyK');

  const blankStorage = makeStorage({ shortcuts: { togglePip: '   ' } });
  assert.equal(bridge.readStoredSettings(blankStorage).togglePipShortcut, 'KeyI');
});

test('blur_active_element blurs non-body activeElement and is a safe no-op otherwise', () => {
  const app = buildCaptionApp();
  const storage = makeStorage({});
  let blurred = 0;

  const inputEl = el('input');
  inputEl.blur = () => {
    blurred += 1;
  };
  app.doc.activeElement = inputEl;
  assert.equal(
    bridge.executeDomCommand(app.doc, app.win, storage, 'blur_active_element', {}).ok,
    true
  );
  assert.equal(blurred, 1);

  const bodyEl = el('body');
  let bodyBlurred = 0;
  bodyEl.blur = () => {
    bodyBlurred += 1;
  };
  app.doc.body = bodyEl;
  app.doc.activeElement = bodyEl;
  assert.equal(
    bridge.executeDomCommand(app.doc, app.win, storage, 'blur_active_element', {}).ok,
    true
  );
  assert.equal(bodyBlurred, 0);

  app.doc.activeElement = null;
  assert.equal(
    bridge.executeDomCommand(app.doc, app.win, storage, 'blur_active_element', {}).ok,
    true
  );
});

test('extractDomState detects pipSupported and pipActive from DOM buttons without documentPictureInPicture', () => {
  const storage = makeStorage({});

  const headerBtn = el('button', { 'data-testid': 'zc-header-pip', 'aria-pressed': 'true' });
  const headerDoc = el('document', {}, [headerBtn]);
  headerDoc.fullscreenElement = null;
  const headerWin = { location: { pathname: '/' } };
  const headerState = bridge.extractDomState(headerDoc, headerWin, storage);
  assert.equal(headerState.pipSupported, true);
  assert.equal(headerState.pipActive, true);

  const openBtn = el('button', { 'data-testid': 'zc-pip-open' });
  const openDoc = el('document', {}, [openBtn]);
  openDoc.fullscreenElement = null;
  const openState = bridge.extractDomState(openDoc, { location: { pathname: '/' } }, storage);
  assert.equal(openState.pipSupported, true);
  assert.equal(openState.pipActive, false);

  const returnBtn = el('button', { 'data-testid': 'zc-pip-return' });
  const returnDoc = el('document', {}, [returnBtn]);
  returnDoc.fullscreenElement = null;
  const returnState = bridge.extractDomState(returnDoc, { location: { pathname: '/' } }, storage);
  assert.equal(returnState.pipSupported, true);
  assert.equal(returnState.pipActive, true);
});

test('extractAudioLevel parses gradient stops, negative lower stop, rgb colors, data attribute, and unset', () => {
  const makeDoc = (buttons) => {
    const doc = el('document', {}, buttons);
    doc.fullscreenElement = null;
    return doc;
  };

  const standard = el('button', {
    'data-testid': 'zc-recog-audio-enable',
    style: 'background-image: linear-gradient(to top, darkblue, darkblue 55%, transparent 65%, transparent);',
  });
  assert.equal(bridge.extractAudioLevel(makeDoc([standard])), 60);

  const negativeStop = el('button', {
    'data-testid': 'zc-recog-audio-enable',
  });
  negativeStop.style = {
    backgroundImage:
      'linear-gradient(to top, rgb(0, 0, 139), rgb(0, 0, 139) -2%, transparent 8%, transparent)',
  };
  assert.equal(bridge.extractAudioLevel(makeDoc([negativeStop])), 3);

  const unsetBtn = el('button', {
    'data-testid': 'zc-recog-audio-enable',
    style: 'background-image: unset;',
  });
  assert.equal(bridge.extractAudioLevel(makeDoc([unsetBtn])), 0);

  const dataAttrBtn = el('button', {
    'data-testid': 'zc-share-end',
    'data-audio-level': '74',
    style: 'background-image: unset;',
  });
  assert.equal(bridge.extractAudioLevel(makeDoc([dataAttrBtn])), 74);

  // Uses max across both buttons when present
  assert.equal(bridge.extractAudioLevel(makeDoc([standard, dataAttrBtn])), 74);

  // extractDomState returns 0 when recognition is stopped and not broadcasting
  const stoppedApp = buildCaptionApp({
    micTestId: 'zc-recog-audio-enable',
    micIcon: 'heroMicrophoneSlash',
    micClass: 'btn btn-circle btn-accent',
  });
  stoppedApp.refs.micBtn.style = {
    backgroundImage: 'linear-gradient(to top, darkblue, darkblue 45%, transparent 55%, transparent)',
  };
  const stoppedState = bridge.extractDomState(stoppedApp.doc, stoppedApp.win, makeStorage({}));
  assert.equal(stoppedState.audioLevel, 0);

  // extractDomState returns live audioLevel when running
  const runningApp = buildCaptionApp({
    micTestId: 'zc-recog-audio-enable',
    micIcon: 'heroMicrophone',
    micClass: 'btn btn-circle',
    drawerPresent: true,
  });
  runningApp.refs.micBtn.style = {
    backgroundImage: 'linear-gradient(to top, darkblue, darkblue 45%, transparent 55%, transparent)',
  };
  const runningState = bridge.extractDomState(runningApp.doc, runningApp.win, makeStorage({}));
  assert.equal(runningState.audioLevel, 50);
});

test('extractBroadcastViewers parses integer peer count chip', () => {
  const doc = el('document', {}, [
    el('button', { 'data-testid': 'zc-share-end' }),
    el('app-connected-peer-count-chip', {}, [
      el('div', { class: 'badge badge-success' }, [], 'Connected viewers: 28'),
    ]),
  ]);
  doc.fullscreenElement = null;
  assert.equal(bridge.extractBroadcastViewers(doc), 28);
  const state = bridge.extractDomState(doc, { location: { pathname: '/stream' } }, makeStorage({}));
  assert.equal(state.broadcastActive, true);
  assert.equal(state.broadcastViewers, 28);
});

test('stepStartBroadcast handles active, modal accept/decline, tab switch, waiting, rooms, and join code', () => {
  const win = {
    Event: class FakeEvent {
      constructor(type, opts) {
        this.type = type;
        this.bubbles = Boolean(opts && opts.bubbles);
      }
    },
  };

  // Already active
  const activeDoc = el('document', {}, [el('button', { 'data-testid': 'zc-share-end' })]);
  assert.deepEqual(bridge.stepStartBroadcast(activeDoc, win, {}), { status: 'already_active' });

  // Peer consent modal: decline vs auto-accept
  const rememberCb = el('input', { type: 'checkbox' });
  const acceptBtn = el('button', { 'data-testid': 'zc-share-accept' });
  const modalDoc = el('document', {}, [
    el('app-accept-peer-connections-modal', {}, [rememberCb, acceptBtn]),
  ]);
  assert.equal(
    bridge.stepStartBroadcast(modalDoc, win, { autoAcceptModal: false }).status,
    'error'
  );
  assert.equal(bridge.stepStartBroadcast(modalDoc, win, { autoAcceptModal: true }).status, 'accepted_modal');
  assert.equal(rememberCb.checked, true);
  assert.equal(acceptBtn.clicks, 1);

  // Switch tab when form not mounted yet
  const shareTab = el('input', { 'data-testid': 'zc-share-tab-share', type: 'radio' });
  const tabDoc = el('document', {}, [shareTab]);
  assert.deepEqual(bridge.stepStartBroadcast(tabDoc, win, {}), { status: 'switched_tab' });
  assert.equal(shareTab.clicks, 1);

  // Disabled start button -> waiting
  const disabledBtn = el('button', { 'data-testid': 'zc-share-start-broadcast', disabled: '' });
  disabledBtn.disabled = true;
  assert.deepEqual(bridge.stepStartBroadcast(el('document', {}, [disabledBtn]), win, {}), {
    status: 'waiting',
  });

  // Specific room selection & join code configuration
  const roomSelect = el('select', { 'data-testid': 'zc-share-start', value: 'null' }, [
    el('option', { value: 'null' }, [], 'Anonymous'),
    el('option', { value: 'studio-a' }, [], 'STUDIO-A (static)'),
    el('option', { value: 'hall-b' }, [], 'HALL-B'),
  ]);
  const joinCb = el('input', { 'data-testid': 'zc-share-join-code-required', type: 'checkbox' });
  const startBtn = el('button', { 'data-testid': 'zc-share-start-broadcast' });
  const formDoc = el('document', {}, [roomSelect, joinCb, startBtn]);

  // Room not loaded yet -> waiting, final attempt -> error
  assert.deepEqual(
    bridge.stepStartBroadcast(formDoc, win, { roomMode: 'specific', roomId: 'missing-room' }),
    { status: 'waiting' }
  );
  assert.equal(
    bridge.stepStartBroadcast(formDoc, win, {
      roomMode: 'specific',
      roomId: 'missing-room',
      _finalAttempt: true,
    }).status,
    'error'
  );

  // Room found -> selects room, checks join code, submits
  assert.deepEqual(
    bridge.stepStartBroadcast(formDoc, win, {
      roomMode: 'specific',
      roomId: 'STUDIO-A',
      requireJoinCode: 'require',
    }),
    { status: 'started' }
  );
  assert.equal(roomSelect.value, 'studio-a');
  assert.ok(roomSelect.events.includes('change'));
  assert.equal(joinCb.checked, true);
  assert.equal(startBtn.clicks, 1);

  // Anonymous room & disable join code via executeDomCommand
  const execRes = bridge.executeDomCommand(formDoc, win, makeStorage({}), 'broadcast_start', {
    roomMode: 'anonymous',
    requireJoinCode: 'none',
  });
  assert.equal(execRes.ok, true);
  assert.equal(execRes.status, 'started');
  assert.equal(roomSelect.selectedIndex, 0);
  assert.equal(joinCb.checked, false);
  assert.equal(startBtn.clicks, 2);
});

test('translation_target_language handles NodeList-shaped option collections without Array methods', () => {
  const app = buildCaptionApp();
  const storage = makeStorage({});
  const optionItems = [
    el('option', { value: 'es' }, [], 'Spanish'),
    el('option', { value: 'fr' }, [], 'French'),
  ];
  const makeNodeList = (items) => {
    const list = {
      length: items.length,
      item(i) {
        return items[i] || null;
      },
      [Symbol.iterator]() {
        return items[Symbol.iterator]();
      },
    };
    for (let i = 0; i < items.length; i += 1) {
      list[i] = items[i];
    }
    return list;
  };
  app.refs.targetLang.querySelectorAll = (selector) => {
    assert.equal(selector, 'option');
    const nl = makeNodeList(optionItems);
    assert.equal(typeof nl.some, 'undefined');
    return nl;
  };

  const okRes = bridge.executeDomCommand(
    app.doc,
    app.win,
    storage,
    'translation_target_language',
    { language: 'fr' }
  );
  assert.equal(okRes.ok, true);
  assert.equal(app.refs.targetLang.value, 'fr');
  assert.ok(app.refs.targetLang.events.includes('change'));

  const errRes = bridge.executeDomCommand(
    app.doc,
    app.win,
    storage,
    'translation_target_language',
    { language: 'de' }
  );
  assert.equal(errRes.ok, false);
  assert.equal(app.refs.targetLang.value, 'fr');
});

test('extractDomState truncates liveText and liveTranslatedText from end while keeping lastLine from start', () => {
  const longOrigLine = `ORIG_HEAD_${'a'.repeat(210)}_ORIG_TAIL`;
  const longOrigLive = `LIVE_HEAD_${'b'.repeat(210)}_LIVE_TAIL`;
  const longTransLine = `TRLN_HEAD_${'c'.repeat(210)}_TRLN_TAIL`;
  const longTransLive = `TRLV_HEAD_${'d'.repeat(210)}_TRLV_TAIL`;

  const origPane = el('div', { 'data-testid': 'zc-caption-pane-original' }, [
    el('app-recognized-text', {}, [
      el('div', { 'data-testid': 'zc-caption-line' }, [], longOrigLine),
    ]),
    el('app-recognized-live-text', {}, [
      el('div', { class: 'recognized-text live' }, [], longOrigLive),
    ]),
  ]);

  const transPane = el('div', { 'data-testid': 'zc-caption-pane-translated' }, [
    el('app-recognized-text', {}, [
      el('div', { 'data-testid': 'zc-caption-line' }, [], longTransLine),
    ]),
    el('app-recognized-live-text', {}, [
      el('div', { class: 'recognized-text live' }, [], longTransLive),
    ]),
  ]);

  const doc = el('document', {}, [origPane, transPane]);
  doc.fullscreenElement = null;
  const win = { location: { pathname: '/' } };

  const state = bridge.extractDomState(doc, win, makeStorage({}));
  assert.equal(state.liveText.length, bridge.MAX_TEXT_LENGTH);
  assert.equal(state.liveText, longOrigLive.slice(-bridge.MAX_TEXT_LENGTH));
  assert.equal(state.liveTranslatedText.length, bridge.MAX_TEXT_LENGTH);
  assert.equal(state.liveTranslatedText, longTransLive.slice(-bridge.MAX_TEXT_LENGTH));
  assert.equal(state.lastLine.length, bridge.MAX_TEXT_LENGTH);
  assert.equal(state.lastLine, longOrigLine.slice(0, bridge.MAX_TEXT_LENGTH));
  assert.equal(state.lastTranslatedLine.length, bridge.MAX_TEXT_LENGTH);
  assert.equal(state.lastTranslatedLine, longTransLine.slice(0, bridge.MAX_TEXT_LENGTH));
});

