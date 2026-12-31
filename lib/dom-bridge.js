// lib/dom-bridge.js
// Pure DOM state extraction and command execution helpers for Zip Captions v0.6.x.
// Loaded as a classic content script (exposes globalThis.ZipKeysDomBridge) and
// also importable in Node.js unit tests via module.exports.

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.ZipKeysDomBridge = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const MAX_TEXT_LENGTH = 200;

  const LEGACY_TO_V2 = {
    TOGGLE_LISTEN: { action: 'listen', params: { mode: 'toggle' } },
    PLAY_PAUSE: { action: 'pause', params: { mode: 'toggle' } },
  };

  const TRANSLATION_MODE_CYCLE = ['split', 'translated-only', 'original-only'];
  const PIP_CONTENT_CYCLE = ['original', 'translated', 'split'];

  function truncateText(value, fromEnd = false) {
    const str = String(value || '');
    if (str.length <= MAX_TEXT_LENGTH) return str;
    return fromEnd ? str.slice(-MAX_TEXT_LENGTH) : str.slice(0, MAX_TEXT_LENGTH);
  }

  function detectRoute(pathname) {
    const path = String(pathname || '/').split('?')[0].split('#')[0];
    if (path === '/' || path === '') return 'captions';
    if (path.startsWith('/stream/view')) return 'viewer';
    if (path.startsWith('/stream')) return 'broadcast';
    if (path.startsWith('/settings')) return 'settings';
    if (path.startsWith('/user/transcripts')) return 'transcripts';
    return 'other';
  }

  function getCaptionDoc(doc, win) {
    const pipWin = win && win.documentPictureInPicture && win.documentPictureInPicture.window;
    if (pipWin && pipWin.document) {
      return pipWin.document;
    }
    return doc;
  }

  function queryFirst(roots, selector) {
    for (const root of roots) {
      if (!root || typeof root.querySelector !== 'function') continue;
      const el = root.querySelector(selector);
      if (el) return el;
    }
    return null;
  }

  function hasClass(el, className) {
    if (!el || !el.classList) return false;
    return el.classList.contains(className);
  }

  function findIcon(el, iconName) {
    if (!el || typeof el.querySelectorAll !== 'function') return null;
    const icons = el.querySelectorAll('ng-icon');
    for (const icon of icons) {
      if (icon.getAttribute('name') === iconName) {
        return icon;
      }
    }
    return null;
  }

  function findButtonByIcon(root, iconNames) {
    if (!root || typeof root.querySelectorAll !== 'function') return null;
    const buttons = root.querySelectorAll('button');
    for (const btn of buttons) {
      for (const name of iconNames) {
        if (findIcon(btn, name)) {
          return btn;
        }
      }
    }
    return null;
  }

  function findDetailsBySummaryIcon(root, iconName) {
    if (!root || typeof root.querySelectorAll !== 'function') return null;
    const detailsList = root.querySelectorAll('details');
    for (const details of detailsList) {
      const summary = details.querySelector('summary');
      if (summary && findIcon(summary, iconName)) {
        return details;
      }
    }
    return null;
  }

  function getCleanText(el) {
    if (!el) return '';
    if (typeof el.cloneNode === 'function') {
      const clone = el.cloneNode(true);
      if (clone && typeof clone.querySelectorAll === 'function') {
        const badges = clone.querySelectorAll(
          '[data-testid="zc-line-lang"], [data-testid="zc-line-pending"]'
        );
        for (const badge of badges) {
          if (typeof badge.remove === 'function') {
            badge.remove();
          } else if (badge.parentNode && typeof badge.parentNode.removeChild === 'function') {
            badge.parentNode.removeChild(badge);
          }
        }
      }
      return (clone.textContent || '').trim();
    }
    return (el.textContent || '').trim();
  }

  function lastWordOf(text) {
    const trimmed = String(text || '').trim();
    if (!trimmed) return '';
    const parts = trimmed.split(/\s+/);
    return parts.pop() || '';
  }

  function extractPaneCaptions(paneEl) {
    if (!paneEl || typeof paneEl.querySelector !== 'function') {
      return { liveText: '', lastLine: '', lastWord: '' };
    }

    const liveEl =
      paneEl.querySelector('app-recognized-live-text div.recognized-text') ||
      paneEl.querySelector('div.recognized-text.live');
    const liveText = liveEl ? (liveEl.textContent || '').trim() : '';

    let lastLine = '';
    const lines = paneEl.querySelectorAll('[data-testid="zc-caption-line"]');
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i];
      if (typeof line.querySelector === 'function' && line.querySelector('[data-testid="zc-line-pending"]')) {
        continue;
      }
      const cleaned = getCleanText(line);
      if (cleaned) {
        lastLine = cleaned;
        break;
      }
    }

    // Fallback for views without data-testid="zc-caption-line"
    if (!lastLine && (!lines || lines.length === 0)) {
      const allTextEls = paneEl.querySelectorAll('div.recognized-text');
      for (let i = allTextEls.length - 1; i >= 0; i -= 1) {
        const el = allTextEls[i];
        if (hasClass(el, 'live')) continue;
        const cleaned = getCleanText(el);
        if (cleaned) {
          lastLine = cleaned;
          break;
        }
      }
    }

    const sourceForWord = liveText || lastLine;
    return {
      liveText: truncateText(liveText, true),
      lastLine: truncateText(lastLine),
      lastWord: truncateText(lastWordOf(sourceForWord)),
    };
  }

  function readStoredSettings(storage) {
    const defaults = {
      spokenLanguage: '',
      spokenDialect: '',
      translationEnabled: false,
      translationMode: 'off',
      targetLanguage: '',
      splitOrientation: 'vertical',
      paneOrder: 'original-first',
      pipContent: 'translated',
      obsFeed: 'original',
      textSize: '',
      lineHeight: '',
      renderHistory: 15,
      textFlow: 'bottom-up',
      theme: '',
      fontFamily: '',
      shortcutsEnabled: true,
      togglePipShortcut: 'KeyI',
      transcriptionEnabled: false,
    };

    if (!storage || typeof storage.getItem !== 'function') {
      return defaults;
    }

    try {
      const raw = storage.getItem('settings');
      if (!raw) return defaults;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return defaults;

      const translation =
        parsed.translation && typeof parsed.translation === 'object'
          ? parsed.translation
          : {};
      const transcription =
        parsed.transcription && typeof parsed.transcription === 'object'
          ? parsed.transcription
          : {};
      const shortcuts =
        parsed.shortcuts && typeof parsed.shortcuts === 'object'
          ? parsed.shortcuts
          : {};

      const mode = typeof translation.mode === 'string' ? translation.mode : 'off';
      const enabled =
        typeof translation.enabled === 'boolean' ? translation.enabled : mode !== 'off';

      return {
        spokenLanguage: typeof parsed.lang === 'string' ? parsed.lang : '',
        spokenDialect: typeof parsed.dialect === 'string' ? parsed.dialect : '',
        translationEnabled: enabled,
        translationMode: mode,
        targetLanguage:
          typeof translation.targetLanguage === 'string' ? translation.targetLanguage : '',
        splitOrientation:
          typeof translation.splitOrientation === 'string'
            ? translation.splitOrientation
            : 'vertical',
        paneOrder:
          typeof translation.paneOrder === 'string'
            ? translation.paneOrder
            : 'original-first',
        pipContent:
          typeof translation.pipContent === 'string' ? translation.pipContent : 'translated',
        obsFeed: typeof translation.obsFeed === 'string' ? translation.obsFeed : 'original',
        textSize: typeof parsed.textSize === 'string' ? parsed.textSize : '',
        lineHeight: typeof parsed.lineHeight === 'string' ? parsed.lineHeight : '',
        renderHistory:
          typeof parsed.renderHistory === 'number' && Number.isFinite(parsed.renderHistory)
            ? Math.round(parsed.renderHistory)
            : 15,
        textFlow: typeof parsed.textFlow === 'string' ? parsed.textFlow : 'bottom-up',
        theme: typeof parsed.theme === 'string' ? parsed.theme : '',
        fontFamily: typeof parsed.fontFamily === 'string' ? parsed.fontFamily : '',
        shortcutsEnabled:
          typeof parsed.shortcutsEnabled === 'boolean' ? parsed.shortcutsEnabled : true,
        togglePipShortcut:
          typeof shortcuts.togglePip === 'string' && shortcuts.togglePip.trim()
            ? shortcuts.togglePip.trim()
            : 'KeyI',
        transcriptionEnabled:
          typeof transcription.enabled === 'boolean' ? transcription.enabled : false,
      };
    } catch {
      return defaults;
    }
  }

  function detectRecognitionState(doc, captionDoc) {
    const micBtn = doc.querySelector(
      '[data-testid="zc-recog-toggle"], [data-testid="zc-recog-audio-enable"]'
    );
    const sidebar = doc.querySelector('app-recognition-control-sidebar');
    const sidebarPauseBtn = sidebar
      ? findButtonByIcon(sidebar, ['heroPause', 'heroPlayPause'])
      : null;

    let recognitionEngine = 'unknown';
    if (doc.querySelector('[data-testid="zc-recog-audio-enable"]')) {
      recognitionEngine = 'azure';
    } else if (micBtn && findIcon(micBtn, 'heroSparkles')) {
      recognitionEngine = 'azure';
    } else if (micBtn) {
      recognitionEngine = 'web';
    }

    let recognitionError = '';
    const errorIcon = micBtn ? findIcon(micBtn, 'heroExclamationTriangle') : null;
    if ((micBtn && hasClass(micBtn, 'btn-error')) || errorIcon) {
      recognitionError = (errorIcon && errorIcon.getAttribute('data-tip')) || 'Recognition error';
      return { captionState: 'error', recognitionError, recognitionEngine };
    }

    const sidebarPaused = Boolean(sidebarPauseBtn && findIcon(sidebarPauseBtn, 'heroPlayPause'));
    const sidebarRunning = Boolean(sidebarPauseBtn && findIcon(sidebarPauseBtn, 'heroPause'));
    const drawerTriggerPresent = Boolean(doc.querySelector('label[for="drawer-enable"]'));
    const pausedBadge = captionDoc.querySelector('app-recognized-text .badge-warning');

    if ((micBtn && findIcon(micBtn, 'heroMicrophone')) || (sidebarRunning && drawerTriggerPresent)) {
      return { captionState: 'running', recognitionError: '', recognitionEngine };
    }

    if (
      pausedBadge ||
      (sidebarPaused && drawerTriggerPresent) ||
      (micBtn &&
        findIcon(micBtn, 'heroMicrophoneSlash') &&
        !hasClass(micBtn, 'btn-accent') &&
        drawerTriggerPresent)
    ) {
      return { captionState: 'paused', recognitionError: '', recognitionEngine };
    }

    if (micBtn) {
      return { captionState: 'stopped', recognitionError: '', recognitionEngine };
    }

    return { captionState: 'unknown', recognitionError: '', recognitionEngine };
  }

  function detectModelStatus(roots, translationEnabled) {
    const progressContainer = queryFirst(
      roots,
      '[data-testid="zc-caption-download-progress"], [data-testid="zc-viewer-download-progress"]'
    );
    if (progressContainer) {
      const progressEl = progressContainer.querySelector('progress');
      const val = progressEl ? Number(progressEl.value || progressEl.getAttribute('value') || 0) : 0;
      return {
        translationModelStatus: 'downloading',
        translationDownloadProgress: Number.isFinite(val)
          ? Math.max(0, Math.min(100, Math.round(val)))
          : 0,
      };
    }

    if (
      queryFirst(
        roots,
        '[data-testid="zc-caption-download-model"], [data-testid="zc-viewer-download-model"]'
      )
    ) {
      return {
        translationModelStatus: 'downloadable',
        translationDownloadProgress: 0,
      };
    }

    if (
      queryFirst(
        roots,
        '[data-testid="zc-caption-translate-failed"], [data-testid="zc-viewer-translate-failed"]'
      )
    ) {
      return {
        translationModelStatus: 'failing',
        translationDownloadProgress: 0,
      };
    }

    return {
      translationModelStatus: translationEnabled ? 'ready' : 'unknown',
      translationDownloadProgress: 0,
    };
  }

  function detectObsStatus(doc) {
    const obsEl = doc.querySelector('app-obs-connection-status');
    if (!obsEl) return 'none';
    if (obsEl.querySelector('.badge-success')) return 'streaming';
    if (obsEl.querySelector('.badge-primary')) return 'connected';
    if (obsEl.querySelector('.badge-error')) return 'error';
    if (obsEl.querySelector('.badge-accent')) return 'disconnected';
    return 'disconnected';
  }

  function extractAudioLevel(doc) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return 0;
    const els = doc.querySelectorAll(
      '[data-testid="zc-recog-audio-enable"], [data-testid="zc-share-end"]'
    );
    let maxLevel = 0;

    for (const el of els) {
      if (!el) continue;
      let level = 0;

      const dataAttr =
        typeof el.getAttribute === 'function' ? el.getAttribute('data-audio-level') : null;
      if (dataAttr !== null && String(dataAttr).trim() !== '') {
        const parsed = Number(dataAttr);
        if (Number.isFinite(parsed)) {
          level = Math.round(parsed);
        }
      } else {
        let bg =
          el.style && typeof el.style.backgroundImage === 'string'
            ? el.style.backgroundImage
            : '';
        if (!bg && typeof el.getAttribute === 'function') {
          const styleAttr = el.getAttribute('style') || '';
          const bgMatch = styleAttr.match(/background-image\s*:\s*([^;]+)/i);
          if (bgMatch) {
            bg = bgMatch[1];
          }
        }
        if (bg && !/^\s*(unset|none|initial)\s*$/i.test(bg)) {
          const stops = bg.match(/-?\d+(?:\.\d+)?%/g);
          if (stops && stops.length >= 2) {
            level = Math.round((parseFloat(stops[0]) + parseFloat(stops[1])) / 2);
          } else if (stops && stops.length === 1) {
            level = Math.round(parseFloat(stops[0]));
          }
        }
      }

      level = Math.max(0, Math.min(100, level));
      if (level > maxLevel) {
        maxLevel = level;
      }
    }

    return maxLevel;
  }

  function extractBroadcastViewers(doc) {
    if (!doc || typeof doc.querySelector !== 'function') return 0;
    const chip = doc.querySelector('app-connected-peer-count-chip');
    if (!chip) return 0;
    const match = String(chip.textContent || '').match(/(\d+)/);
    return match ? Math.max(0, Number.parseInt(match[1], 10)) : 0;
  }

  function stepStartBroadcast(doc, win, params) {
    const opts = params && typeof params === 'object' ? params : {};

    // 1. Already broadcasting
    if (doc.querySelector('[data-testid="zc-share-end"]')) {
      return { status: 'already_active' };
    }

    // 2. First-time peer connections consent modal
    const acceptBtn = doc.querySelector('[data-testid="zc-share-accept"]');
    if (acceptBtn) {
      if (opts.autoAcceptModal === false) {
        return {
          status: 'error',
          error: 'Peer connection notice requires manual confirmation in Chrome',
        };
      }
      const rememberCheckbox = doc.querySelector(
        'app-accept-peer-connections-modal input[type="checkbox"]'
      );
      if (rememberCheckbox) {
        setCheckboxState(rememberCheckbox, true, win);
      }
      clickElement(acceptBtn);
      return { status: 'accepted_modal' };
    }

    // 3. Ensure Share / Broadcast tab is active and form is rendered
    const startBtn = doc.querySelector('[data-testid="zc-share-start-broadcast"]');
    if (!startBtn) {
      const shareTab = doc.querySelector('[data-testid="zc-share-tab-share"]');
      if (shareTab && !shareTab.checked) {
        clickElement(shareTab);
        return { status: 'switched_tab' };
      }
      return { status: 'waiting' };
    }

    // 4. Wait until server connects and submit button becomes enabled
    const isDisabled =
      Boolean(startBtn.disabled) ||
      (typeof startBtn.getAttribute === 'function' && startBtn.getAttribute('disabled') !== null);
    if (isDisabled) {
      return { status: 'waiting' };
    }

    // 5. Configure room selection
    const roomMode = opts.roomMode || 'default';
    const roomSelect = doc.querySelector('[data-testid="zc-share-start"]');
    if (roomSelect) {
      const options =
        typeof roomSelect.querySelectorAll === 'function'
          ? Array.from(roomSelect.querySelectorAll('option'))
          : [];
      if (roomMode === 'anonymous') {
        if (options.length > 0) {
          roomSelect.selectedIndex = 0;
          roomSelect.value = options[0].value;
          dispatchChangeEvent(roomSelect, win);
        }
      } else if (roomMode === 'specific') {
        const wanted = String(opts.roomId || '').trim().toLowerCase();
        if (wanted) {
          const matched = options.find((opt) => {
            const val = String(
              (opt.getAttribute && opt.getAttribute('value')) || opt.value || ''
            )
              .trim()
              .toLowerCase();
            const text = String(opt.textContent || '').trim().toLowerCase();
            return val === wanted || text === wanted || text.startsWith(`${wanted} `);
          });
          if (!matched) {
            if (opts._finalAttempt === true) {
              return { status: 'error', error: 'Requested broadcast room not found' };
            }
            return { status: 'waiting' };
          }
          const matchedVal =
            matched.getAttribute && matched.getAttribute('value') !== null
              ? matched.getAttribute('value')
              : matched.value;
          roomSelect.value = matchedVal;
          dispatchChangeEvent(roomSelect, win);
        }
      }
    }

    // 6. Configure join code requirement
    const requireJoinCode = opts.requireJoinCode || 'default';
    const joinCodeCheckbox = doc.querySelector('[data-testid="zc-share-join-code-required"]');
    if (joinCodeCheckbox) {
      if (requireJoinCode === 'require') {
        setCheckboxState(joinCodeCheckbox, true, win);
      } else if (requireJoinCode === 'none') {
        setCheckboxState(joinCodeCheckbox, false, win);
      }
    }

    // 7. Submit the Start Broadcast form
    clickElement(startBtn);
    return { status: 'started' };
  }

  function extractDomState(doc, win, storage) {
    const captionDoc = getCaptionDoc(doc, win);
    const searchRoots = captionDoc !== doc ? [captionDoc, doc] : [doc];
    const settings = readStoredSettings(storage);
    const recognition = detectRecognitionState(doc, captionDoc);
    const model = detectModelStatus(searchRoots, settings.translationEnabled);

    const headerPipBtn = doc.querySelector('[data-testid="zc-header-pip"]');
    const pipDomButton =
      headerPipBtn ||
      doc.querySelector('[data-testid="zc-pip-open"], [data-testid="zc-pip-return"]');
    const pipSupported = Boolean(
      pipDomButton ||
        (win &&
          win.documentPictureInPicture &&
          (win.SpeechRecognition || win.webkitSpeechRecognition))
    );
    const pipActive = Boolean(
      (win && win.documentPictureInPicture && win.documentPictureInPicture.window) ||
        doc.querySelector('[data-testid="zc-pip-return"]') ||
        (headerPipBtn && headerPipBtn.getAttribute('aria-pressed') === 'true')
    );

    const origPane = queryFirst(searchRoots, '[data-testid="zc-caption-pane-original"]');
    const transPane = queryFirst(searchRoots, '[data-testid="zc-caption-pane-translated"]');

    let originalCaptions = { liveText: '', lastLine: '', lastWord: '' };
    let translatedCaptions = { liveText: '', lastLine: '', lastWord: '' };

    if (origPane || transPane) {
      if (origPane) originalCaptions = extractPaneCaptions(origPane);
      if (transPane) translatedCaptions = extractPaneCaptions(transPane);
    } else {
      originalCaptions = extractPaneCaptions(captionDoc);
    }

    const roomIdEl = doc.querySelector('[data-testid="zc-share-session-id"]');
    const joinCodeEl = doc.querySelector('[data-testid="zc-share-join-code"]');
    const endBroadcastBtn = doc.querySelector('[data-testid="zc-share-end"]');
    const broadcastActive = Boolean(endBroadcastBtn);
    const audioLevel =
      recognition.captionState === 'running' || broadcastActive ? extractAudioLevel(doc) : 0;
    const broadcastViewers = broadcastActive ? extractBroadcastViewers(doc) : 0;

    const pathname = win && win.location ? win.location.pathname : '/';

    return {
      tabOpen: true,
      tabRoute: detectRoute(pathname),
      captionState: recognition.captionState,
      recognitionError: recognition.recognitionError,
      recognitionEngine: recognition.recognitionEngine,
      audioLevel,

      lastWord: originalCaptions.lastWord,
      liveText: originalCaptions.liveText,
      lastLine: originalCaptions.lastLine,
      lastTranslatedWord: translatedCaptions.lastWord,
      liveTranslatedText: translatedCaptions.liveText,
      lastTranslatedLine: translatedCaptions.lastLine,

      ...settings,
      ...model,

      pipSupported,
      pipActive,
      fullscreenActive: Boolean(doc.fullscreenElement),

      obsStatus: detectObsStatus(doc),
      broadcastActive,
      broadcastRoomId: roomIdEl ? (roomIdEl.textContent || '').trim() : '',
      broadcastJoinCode: joinCodeEl ? (joinCodeEl.textContent || '').trim() : '',
      broadcastViewers,
    };
  }

  function dispatchChangeEvent(el, win) {
    if (!el || typeof el.dispatchEvent !== 'function') return;
    const EventCtor = (win && win.Event) || globalThis.Event;
    if (EventCtor) {
      el.dispatchEvent(new EventCtor('change', { bubbles: true }));
    }
  }

  function clickElement(el) {
    if (!el || typeof el.click !== 'function') return false;
    el.click();
    return true;
  }

  function setCheckboxState(el, targetChecked, win) {
    if (!el) return false;
    if (Boolean(el.checked) === Boolean(targetChecked)) return true;
    el.checked = Boolean(targetChecked);
    dispatchChangeEvent(el, win);
    return true;
  }

  function executeDomCommand(doc, win, storage, action, params) {
    const opts = params && typeof params === 'object' ? params : {};
    const captionDoc = getCaptionDoc(doc, win);
    const searchRoots = captionDoc !== doc ? [captionDoc, doc] : [doc];
    const sidebar = doc.querySelector('app-recognition-control-sidebar');
    const settings = readStoredSettings(storage);

    switch (action) {
      case 'listen': {
        const btn = doc.querySelector(
          '[data-testid="zc-recog-toggle"], [data-testid="zc-recog-audio-enable"]'
        );
        if (!btn) return { ok: false, error: 'Recognition toggle button not found' };
        const recState = detectRecognitionState(doc, captionDoc).captionState;
        const mode = opts.mode || 'toggle';
        if (mode === 'start' && (recState === 'running' || recState === 'paused')) {
          return { ok: true, skipped: true };
        }
        if (mode === 'stop' && recState === 'stopped') {
          return { ok: true, skipped: true };
        }
        clickElement(btn);
        return { ok: true };
      }

      case 'pause': {
        const pauseBtn = sidebar
          ? findButtonByIcon(sidebar, ['heroPause', 'heroPlayPause'])
          : null;
        if (!pauseBtn) return { ok: false, error: 'Pause/Resume button not found' };
        const isCurrentlyRunning = Boolean(findIcon(pauseBtn, 'heroPause'));
        const isCurrentlyPaused = Boolean(findIcon(pauseBtn, 'heroPlayPause'));
        const mode = opts.mode || 'toggle';
        if (mode === 'pause' && !isCurrentlyRunning) return { ok: true, skipped: true };
        if (mode === 'resume' && !isCurrentlyPaused) return { ok: true, skipped: true };
        clickElement(pauseBtn);
        return { ok: true };
      }

      case 'clear_screen': {
        const clearBtn = queryFirst(searchRoots, '[data-testid="zc-recog-clear"]');
        if (!clearBtn) return { ok: false, error: 'Clear Screen button not found' };
        clickElement(clearBtn);
        return { ok: true };
      }

      case 'translation_enable': {
        const toggle = doc.querySelector('[data-testid="zc-sidebar-translation-enable"]');
        if (!toggle) return { ok: false, error: 'Translation toggle not found' };
        const mode = opts.mode || 'toggle';
        const target = mode === 'toggle' ? !toggle.checked : mode === 'on';
        setCheckboxState(toggle, target, win);
        return { ok: true };
      }

      case 'translation_mode': {
        let mode = opts.mode || 'cycle';
        if (mode === 'cycle') {
          const hasOrigOnly = Boolean(doc.querySelector('[data-testid="zc-sidebar-original-only"]'));
          const pool = hasOrigOnly
            ? TRANSLATION_MODE_CYCLE
            : ['split', 'translated-only'];
          const idx = pool.indexOf(settings.translationMode);
          mode = pool[(idx + 1) % pool.length];
        }

        if (mode === 'off') {
          const toggle = doc.querySelector('[data-testid="zc-sidebar-translation-enable"]');
          if (!toggle) return { ok: false, error: 'Translation toggle not found' };
          setCheckboxState(toggle, false, win);
          return { ok: true };
        }

        const selectorMap = {
          split: '[data-testid="zc-sidebar-mode-split"]',
          'translated-only': '[data-testid="zc-sidebar-mode-translated"]',
          'original-only': '[data-testid="zc-sidebar-original-only"]',
        };
        const btn = selectorMap[mode] ? doc.querySelector(selectorMap[mode]) : null;
        if (!btn) return { ok: false, error: `Translation mode "${mode}" button not found` };
        clickElement(btn);
        return { ok: true };
      }

      case 'translation_target_language': {
        const lang = opts.language;
        if (!lang) return { ok: false, error: 'Missing target language' };
        const selectEl = queryFirst(
          [doc, captionDoc],
          '[data-testid="zc-sidebar-target-lang"], [data-testid="zc-caption-target-lang"], [data-testid="zc-viewer-target-lang"]'
        );
        if (!selectEl) return { ok: false, error: 'Target language selector not found' };
        if (typeof selectEl.querySelectorAll === 'function') {
          const options = Array.from(selectEl.querySelectorAll('option'));
          if (options.length > 0) {
            const exists = options.some(
              (opt) => opt.value === lang || opt.getAttribute('value') === lang
            );
            if (!exists) {
              return {
                ok: false,
                error: `Target language "${lang}" not available in selector`,
              };
            }
          }
        }
        selectEl.value = lang;
        dispatchChangeEvent(selectEl, win);
        return { ok: true };
      }

      case 'translation_orientation': {
        const orientation = opts.orientation || 'toggle';
        if (orientation === 'vertical') {
          const btn = doc.querySelector('[data-testid="zc-sidebar-orientation-vertical"]');
          if (btn) {
            clickElement(btn);
            return { ok: true };
          }
          if (settings.splitOrientation !== 'vertical') {
            const toggleBtn = queryFirst(searchRoots, '[data-testid="zc-caption-orientation"]');
            if (toggleBtn) {
              clickElement(toggleBtn);
              return { ok: true };
            }
          }
          return { ok: true, skipped: true };
        }
        if (orientation === 'horizontal') {
          const btn = doc.querySelector('[data-testid="zc-sidebar-orientation-horizontal"]');
          if (btn) {
            clickElement(btn);
            return { ok: true };
          }
          if (settings.splitOrientation !== 'horizontal') {
            const toggleBtn = queryFirst(searchRoots, '[data-testid="zc-caption-orientation"]');
            if (toggleBtn) {
              clickElement(toggleBtn);
              return { ok: true };
            }
          }
          return { ok: true, skipped: true };
        }
        const toggleBtn = queryFirst(searchRoots, '[data-testid="zc-caption-orientation"]');
        if (toggleBtn) {
          clickElement(toggleBtn);
          return { ok: true };
        }
        const fallback =
          settings.splitOrientation === 'vertical'
            ? doc.querySelector('[data-testid="zc-sidebar-orientation-horizontal"]')
            : doc.querySelector('[data-testid="zc-sidebar-orientation-vertical"]');
        if (!fallback) return { ok: false, error: 'Orientation control not found' };
        clickElement(fallback);
        return { ok: true };
      }

      case 'translation_swap_panes': {
        const btn = queryFirst(
          searchRoots,
          '[data-testid="zc-sidebar-swap-panes"], [data-testid="zc-caption-swap-panes"]'
        );
        if (!btn) return { ok: false, error: 'Swap panes button not found' };
        clickElement(btn);
        return { ok: true };
      }

      case 'pip_content': {
        let content = opts.content || 'cycle';
        if (content === 'cycle') {
          const idx = PIP_CONTENT_CYCLE.indexOf(settings.pipContent);
          content = PIP_CONTENT_CYCLE[(idx + 1) % PIP_CONTENT_CYCLE.length];
        }
        const pipBtn = queryFirst(
          searchRoots,
          `[data-testid="zc-pip-feed-${content}"], [data-testid="zc-sidebar-pip-${content}"]`
        );
        if (!pipBtn) return { ok: false, error: `PiP content "${content}" button not found` };
        clickElement(pipBtn);
        return { ok: true };
      }

      case 'pip_close': {
        const returnBtn = doc.querySelector('[data-testid="zc-pip-return"]');
        if (returnBtn) {
          clickElement(returnBtn);
          return { ok: true };
        }
        const pipWin = win && win.documentPictureInPicture && win.documentPictureInPicture.window;
        if (pipWin && typeof pipWin.close === 'function') {
          pipWin.close();
          return { ok: true };
        }
        return { ok: true, skipped: true };
      }

      case 'fullscreen_exit': {
        if (doc.fullscreenElement && typeof doc.exitFullscreen === 'function') {
          doc.exitFullscreen();
          return { ok: true };
        }
        return { ok: true, skipped: true };
      }

      case 'text_size': {
        const iconName =
          opts.direction === 'decrease' ? 'tablerTextDecrease' : 'tablerTextIncrease';
        const btn = sidebar ? findButtonByIcon(sidebar, [iconName]) : null;
        if (!btn) return { ok: false, error: 'Text size button not found' };
        clickElement(btn);
        return { ok: true };
      }

      case 'line_height': {
        const details = sidebar ? findDetailsBySummaryIcon(sidebar, 'tablerLineHeight') : null;
        const iconName = opts.direction === 'decrease' ? 'tablerMinus' : 'tablerPlus';
        const btn = details ? findButtonByIcon(details, [iconName]) : null;
        if (!btn) return { ok: false, error: 'Line height button not found' };
        clickElement(btn);
        return { ok: true };
      }

      case 'render_history': {
        const details = sidebar ? findDetailsBySummaryIcon(sidebar, 'tablerHistory') : null;
        const iconName = opts.direction === 'decrease' ? 'tablerMinus' : 'tablerPlus';
        const btn = details ? findButtonByIcon(details, [iconName]) : null;
        if (!btn) return { ok: false, error: 'Render history button not found' };
        clickElement(btn);
        return { ok: true };
      }

      case 'text_flow': {
        const targetFlow = opts.flow || 'toggle';
        if (targetFlow !== 'toggle' && settings.textFlow === targetFlow) {
          return { ok: true, skipped: true };
        }
        const btn = doc.querySelector('[data-testid="zc-recog-flow"]');
        if (!btn) return { ok: false, error: 'Text flow button not found' };
        clickElement(btn);
        return { ok: true };
      }

      case 'broadcast_start': {
        const res = stepStartBroadcast(doc, win, opts);
        if (res.status === 'error') {
          return { ok: false, error: res.error };
        }
        if (res.status === 'started' || res.status === 'already_active') {
          return { ok: true, status: res.status };
        }
        return { ok: true, pending: true, status: res.status };
      }

      case 'broadcast_end': {
        const endBtn = doc.querySelector('[data-testid="zc-share-end"]');
        if (!endBtn) return { ok: false, error: 'End Broadcast button not found' };
        clickElement(endBtn);
        if (opts.confirm !== false) {
          const confirmBtn = doc.querySelector('[data-testid="zc-share-end-confirm"]');
          if (confirmBtn) {
            clickElement(confirmBtn);
          } else {
            setTimeout(() => {
              const delayedConfirm = doc.querySelector('[data-testid="zc-share-end-confirm"]');
              clickElement(delayedConfirm);
            }, 80);
          }
        }
        return { ok: true };
      }

      case 'blur_active_element': {
        if (
          doc &&
          doc.activeElement &&
          typeof doc.activeElement.blur === 'function' &&
          doc.activeElement !== doc.body &&
          doc.activeElement !== doc.documentElement
        ) {
          doc.activeElement.blur();
        }
        return { ok: true };
      }

      default:
        return { ok: false, error: `Unknown DOM action: ${action}` };
    }
  }

  function normalizeCommandMessage(msg) {
    if (!msg) return null;
    if (msg.v === 2 && msg.type === 'command' && typeof msg.action === 'string') {
      return { action: msg.action, params: msg.params || {} };
    }
    if (typeof msg.command === 'string') {
      const mapped = LEGACY_TO_V2[msg.command];
      if (mapped) return { action: mapped.action, params: { ...mapped.params } };
    }
    if (typeof msg === 'string' && LEGACY_TO_V2[msg]) {
      return { action: LEGACY_TO_V2[msg].action, params: { ...LEGACY_TO_V2[msg].params } };
    }
    return null;
  }

  return {
    MAX_TEXT_LENGTH,
    detectRoute,
    getCaptionDoc,
    readStoredSettings,
    extractPaneCaptions,
    detectRecognitionState,
    extractAudioLevel,
    extractBroadcastViewers,
    stepStartBroadcast,
    extractDomState,
    executeDomCommand,
    normalizeCommandMessage,
  };
});
