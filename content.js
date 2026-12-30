// content.js
// Bridges the Zip Captions tab (and its Document PiP window) to the MV3 service worker.

(() => {
  if (globalThis.__zipKeysContentInitialized) {
    return;
  }
  globalThis.__zipKeysContentInitialized = true;

  const bridge = globalThis.ZipKeysDomBridge;
  if (!bridge) {
    console.error('Zip Captions Companion Bridge: lib/dom-bridge.js not loaded.');
    return;
  }

  let port = null;
  let lastReportedState = null;
  let stateRafId = null;
  let debounceTimerId = null;
  let pipObserver = null;
  let observedPipWindow = null;

  function safePostMessage(message) {
    if (!port) return;
    try {
      port.postMessage(message);
    } catch (err) {
      console.warn('Zip Captions Companion Bridge: Failed to post message:', err.message);
    }
  }

  function diffState(nextState, forceFull) {
    if (forceFull || !lastReportedState) {
      lastReportedState = { ...nextState };
      return nextState;
    }
    const delta = {};
    let hasChanges = false;
    for (const [key, value] of Object.entries(nextState)) {
      if (lastReportedState[key] !== value) {
        delta[key] = value;
        lastReportedState[key] = value;
        hasChanges = true;
      }
    }
    return hasChanges ? delta : null;
  }

  function reportState(forceFull = false) {
    try {
      const nextState = bridge.extractDomState(document, window, window.localStorage);
      const payload = diffState(nextState, forceFull);
      if (payload) {
        safePostMessage({ type: 'STATE_DELTA', payload });
      }
    } catch (err) {
      console.warn('Zip Captions Companion Bridge: State read failed:', err.message);
    }
  }

  function scheduleWordSync() {
    if (stateRafId !== null) return;
    stateRafId = window.requestAnimationFrame(() => {
      stateRafId = null;
      reportState(false);
    });
  }

  function scheduleStateSync() {
    scheduleWordSync();
    if (debounceTimerId !== null) {
      clearTimeout(debounceTimerId);
    }
    debounceTimerId = setTimeout(() => {
      debounceTimerId = null;
      reportState(false);
    }, 80);
  }

  function detachPipObserver() {
    if (pipObserver) {
      pipObserver.disconnect();
      pipObserver = null;
    }
    observedPipWindow = null;
  }

  function attachPipObserver(pipWin) {
    if (!pipWin || !pipWin.document || !pipWin.document.body) return;
    if (observedPipWindow === pipWin && pipObserver) return;

    detachPipObserver();
    observedPipWindow = pipWin;
    pipObserver = new MutationObserver(() => {
      scheduleWordSync();
    });
    pipObserver.observe(pipWin.document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class', 'data-testid', 'value'],
    });

    pipWin.addEventListener(
      'pagehide',
      () => {
        if (observedPipWindow === pipWin) {
          detachPipObserver();
          scheduleStateSync();
        }
      },
      { once: true }
    );
  }

  function connectPort() {
    if (port) return;
    try {
      port = chrome.runtime.connect({ name: 'zipcaptions' });
    } catch (err) {
      console.warn('Zip Captions Companion Bridge: Could not connect port:', err.message);
      setTimeout(connectPort, 3000);
      return;
    }

    port.onMessage.addListener((msg) => {
      if (msg && msg.type === 'REQUEST_STATE') {
        reportState(true);
        return;
      }
      const cmd = bridge.normalizeCommandMessage(msg);
      if (cmd) {
        bridge.executeDomCommand(document, window, window.localStorage, cmd.action, cmd.params);
        setTimeout(() => reportState(false), 50);
        setTimeout(() => reportState(false), 200);
      }
    });

    port.onDisconnect.addListener(() => {
      port = null;
      setTimeout(connectPort, 3000);
    });

    reportState(true);
  }

  function setupObservers() {
    const mainObserver = new MutationObserver(() => {
      scheduleStateSync();
    });
    mainObserver.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class', 'name', 'data-tip', 'checked', 'value'],
    });

    if (window.documentPictureInPicture) {
      if (window.documentPictureInPicture.window) {
        attachPipObserver(window.documentPictureInPicture.window);
      }
      window.documentPictureInPicture.addEventListener('enter', (event) => {
        const pipWin = (event && event.window) || window.documentPictureInPicture.window;
        attachPipObserver(pipWin);
        scheduleStateSync();
      });
    }

    document.addEventListener('fullscreenchange', () => scheduleStateSync());
    window.addEventListener('popstate', () => scheduleStateSync());
    window.addEventListener('storage', () => scheduleStateSync());

    // Periodic lightweight diff catches Angular SPA navigation or localStorage writes without DOM mutations
    setInterval(() => reportState(false), 1000);
  }

  chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
    if (request && request.type === 'REQUEST_STATE') {
      reportState(true);
      sendResponse({ ok: true });
      return false;
    }

    const cmd = bridge.normalizeCommandMessage(request);
    if (!cmd) return false;

    const result = bridge.executeDomCommand(
      document,
      window,
      window.localStorage,
      cmd.action,
      cmd.params
    );
    setTimeout(() => reportState(false), 50);
    setTimeout(() => reportState(false), 200);
    sendResponse(result);
    return false;
  });

  connectPort();
  setupObservers();
})();