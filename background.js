// background.js
// MV3 service worker for Zip Captions Companion Add-On v4.0.0.
// Uses chrome.storage for persistent/session state and chrome.alarms for resilient reconnects.

const PROTOCOL_VERSION = 2;
const EXTENSION_VERSION = '4.0.0';
const ZIP_CAPTIONS_URL = 'https://zipcaptions.app/';
const ZIP_CAPTIONS_MATCH = '*://zipcaptions.app/*';
const RECONNECT_ALARM = 'ws-keepalive';
const WS_KEEPALIVE_INTERVAL_MS = 20000;
const DEFAULT_POPOUT_WIDTH = 640;
const DEFAULT_POPOUT_HEIGHT = 320;

const DEFAULT_SETTINGS = {
  companionProtocol: 'ws',
  companionHost: 'localhost',
  companionPort: 8082,
  pinnedTabId: null,
};

const ROUTE_PRIORITY = {
  captions: 0,
  broadcast: 1,
  transcripts: 2,
  settings: 3,
  other: 4,
  viewer: 5,
};

// Runtime handles only (never relied upon as source of truth across SW restarts)
let activeSocket = null;
let activeSocketUrl = null;
let isConnecting = false;
let connectAttemptId = 0;
let latestForceAttemptId = 0;
let keepaliveTimerId = null;
let latestAudioLevel = 0;
const tabPorts = new Map(); // tabId -> chrome.runtime.Port
const dispatchingBroadcastTabs = new Set(); // in-flight guard against duplicate dispatch

function detectRoute(url) {
  try {
    const path = new URL(url).pathname;
    if (path === '/' || path === '') return 'captions';
    if (path.startsWith('/stream/view')) return 'viewer';
    if (path.startsWith('/stream')) return 'broadcast';
    if (path.startsWith('/settings')) return 'settings';
    if (path.startsWith('/user/transcripts')) return 'transcripts';
    return 'other';
  } catch {
    return 'other';
  }
}

async function getSettings() {
  const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
  const protocol = stored.companionProtocol === 'wss' ? 'wss' : 'ws';
  const host = String(stored.companionHost || 'localhost').trim() || 'localhost';
  const portNum = Number(stored.companionPort);
  const port =
    Number.isInteger(portNum) && portNum >= 1024 && portNum <= 65535 ? portNum : 8082;
  const pinnedTabId =
    typeof stored.pinnedTabId === 'number' ? stored.pinnedTabId : null;

  return { companionProtocol: protocol, companionHost: host, companionPort: port, pinnedTabId };
}

function buildWsUrl(settings) {
  const host = settings.companionHost.includes(':') && !settings.companionHost.startsWith('[')
    ? `[${settings.companionHost}]`
    : settings.companionHost;
  return `${settings.companionProtocol}://${host}:${settings.companionPort}/`;
}

async function getSessionState() {
  return chrome.storage.session.get({
    wsStatus: 'disconnected', // 'connected' | 'connecting' | 'disconnected' | 'error'
    lastError: '',
    lastDomState: {},
    boundTabId: null,
    originWindowIdByTab: {},
    pendingBroadcastStart: null,
    activeBroadcastTabId: null,
  });
}

async function setSessionState(patch) {
  await chrome.storage.session.set(patch);
}

async function updateBadge() {
  const { wsStatus, lastDomState } = await getSessionState();
  const hasTab = Boolean(lastDomState && lastDomState.tabOpen);

  if (wsStatus === 'connected' && hasTab) {
    await chrome.action.setBadgeText({ text: 'ON' });
    await chrome.action.setBadgeBackgroundColor({ color: '#16a34a' });
  } else if (wsStatus === 'connected') {
    await chrome.action.setBadgeText({ text: 'TAB' });
    await chrome.action.setBadgeBackgroundColor({ color: '#2563eb' });
  } else if (wsStatus === 'connecting') {
    await chrome.action.setBadgeText({ text: '...' });
    await chrome.action.setBadgeBackgroundColor({ color: '#d97706' });
  } else {
    await chrome.action.setBadgeText({ text: 'OFF' });
    await chrome.action.setBadgeBackgroundColor({ color: '#dc2626' });
  }
}

async function listZipCaptionsTabs() {
  return chrome.tabs.query({ url: ZIP_CAPTIONS_MATCH });
}

async function resolveTargetTab() {
  const settings = await getSettings();
  const tabs = await listZipCaptionsTabs();
  if (tabs.length === 0) return null;

  if (settings.pinnedTabId !== null) {
    const pinned = tabs.find((t) => t.id === settings.pinnedTabId);
    if (pinned) return pinned;
  }

  const session = await getSessionState();
  if (typeof session.activeBroadcastTabId === 'number') {
    const bcastTab = tabs.find((t) => t.id === session.activeBroadcastTabId);
    if (bcastTab && detectRoute(bcastTab.url) === 'broadcast') {
      return bcastTab;
    }
    await setSessionState({ activeBroadcastTabId: null });
  }

  let focusedWindowId = null;
  try {
    const focused = await chrome.windows.getLastFocused({ populate: false });
    if (focused && focused.focused) focusedWindowId = focused.id;
  } catch {
    // No focused window available
  }

  const ranked = [...tabs].sort((a, b) => {
    const routeDiff =
      (ROUTE_PRIORITY[detectRoute(a.url)] ?? 9) -
      (ROUTE_PRIORITY[detectRoute(b.url)] ?? 9);
    if (routeDiff !== 0) return routeDiff;
    const aFocused = a.active && a.windowId === focusedWindowId ? 0 : 1;
    const bFocused = b.active && b.windowId === focusedWindowId ? 0 : 1;
    if (aFocused !== bFocused) return aFocused - bFocused;
    return (a.active ? 0 : 1) - (b.active ? 0 : 1);
  });

  return ranked[0];
}

async function collectBrowserState(resolvedTab) {
  const tab = resolvedTab !== undefined ? resolvedTab : await resolveTargetTab();
  if (!tab) {
    return {
      tabOpen: false,
      tabFocused: false,
      tabRoute: 'none',
      windowState: 'unknown',
      isPopout: false,
      captionState: 'unknown',
      recognitionError: '',
      audioLevel: 0,
      pipActive: false,
      broadcastActive: false,
      broadcastRoomId: '',
      broadcastJoinCode: '',
      broadcastViewers: 0,
      obsStatus: 'none',
      lastWord: '',
      liveText: '',
      lastLine: '',
      lastTranslatedWord: '',
      liveTranslatedText: '',
      lastTranslatedLine: '',
    };
  }

  let winState = 'unknown';
  let isPopout = false;
  let winFocused = false;
  try {
    const win = await chrome.windows.get(tab.windowId);
    winState = win.state || 'unknown';
    isPopout = win.type === 'popup';
    winFocused = Boolean(win.focused);
  } catch {
    // Window closed between query and get
  }

  return {
    tabOpen: true,
    tabFocused: Boolean(tab.active && winFocused),
    tabRoute: detectRoute(tab.url),
    windowState: winState,
    isPopout,
  };
}

function sendJsonToSocket(payload) {
  if (!activeSocket || activeSocket.readyState !== WebSocket.OPEN) return false;
  try {
    activeSocket.send(JSON.stringify(payload));
    return true;
  } catch (err) {
    console.warn('Failed to send WebSocket message:', err.message);
    return false;
  }
}

async function pushStateUpdate(partial) {
  if (!partial || typeof partial !== 'object') return;
  if (Object.keys(partial).length === 0) {
    sendJsonToSocket({ v: PROTOCOL_VERSION, type: 'state', state: {} });
    return;
  }
  if (typeof partial.audioLevel === 'number') {
    latestAudioLevel = Math.max(0, Math.min(100, Math.round(partial.audioLevel)));
  }
  const session = await getSessionState();
  const merged = { ...(session.lastDomState || {}), ...partial };
  await setSessionState({ lastDomState: merged });
  sendJsonToSocket({ v: PROTOCOL_VERSION, type: 'state', state: partial });
  await updateBadge();
}

async function ensureContentScript(tabId) {
  if (tabPorts.has(tabId)) return true;
  if (!chrome.scripting || typeof chrome.scripting.executeScript !== 'function') {
    return false;
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['lib/dom-bridge.js', 'content.js'],
    });
    return true;
  } catch {
    return false;
  }
}

async function sendCommandToTab(tabId, message) {
  try {
    await chrome.tabs.sendMessage(tabId, message);
    return true;
  } catch {
    const injected = await ensureContentScript(tabId);
    if (!injected) return false;
    try {
      await chrome.tabs.sendMessage(tabId, message);
      return true;
    } catch {
      return false;
    }
  }
}

async function requestTabState(tabId) {
  const port = tabPorts.get(tabId);
  if (port) {
    try {
      port.postMessage({ type: 'REQUEST_STATE' });
      return true;
    } catch {
      tabPorts.delete(tabId);
    }
  }
  return sendCommandToTab(tabId, { type: 'REQUEST_STATE' });
}

async function syncSelectedTabState() {
  const tab = await resolveTargetTab();
  const browserState = await collectBrowserState(tab);
  const session = await getSessionState();
  const nextTabId = tab ? tab.id : null;

  if (nextTabId !== session.boundTabId) {
    latestAudioLevel = 0;
    await setSessionState({ boundTabId: nextTabId, lastDomState: browserState });
    if (tab) {
      await requestTabState(tab.id);
    }
    await pushStateUpdate(browserState);
    return;
  }

  await pushStateUpdate(browserState);
}

async function pushFullSnapshot() {
  const tab = await resolveTargetTab();
  const browserState = await collectBrowserState(tab);
  const session = await getSessionState();
  const nextTabId = tab ? tab.id : null;

  if (tab && nextTabId !== session.boundTabId) {
    latestAudioLevel = 0;
    await setSessionState({ boundTabId: tab.id, lastDomState: browserState });
    await requestTabState(tab.id);
    await pushStateUpdate(browserState);
    return;
  }

  if (!tab) {
    latestAudioLevel = 0;
  }
  const merged = tab
    ? { ...(session.lastDomState || {}), ...browserState, audioLevel: latestAudioLevel }
    : browserState;
  await setSessionState({ boundTabId: nextTabId, lastDomState: merged });
  sendJsonToSocket({ v: PROTOCOL_VERSION, type: 'state', state: merged });
  await updateBadge();

  if (tab) {
    await requestTabState(tab.id);
  }
}

async function handleBrowserCommand(action, params) {
  switch (action) {
    case 'request_state':
      await pushFullSnapshot();
      return true;

    case 'tab_focus': {
      let tab = await resolveTargetTab();
      if (!tab && params.openIfMissing !== false) {
        tab = await chrome.tabs.create({ url: ZIP_CAPTIONS_URL, active: true });
      }
      if (tab) {
        let win = null;
        try {
          win = await chrome.windows.get(tab.windowId);
        } catch {
          // Window lookup failed; fall back to focused: true
        }
        await chrome.tabs.update(tab.id, { active: true });
        await chrome.windows.update(
          tab.windowId,
          win && win.state === 'minimized'
            ? { state: 'normal', focused: true }
            : { focused: true }
        );
        if (params.blurActiveElement === true) {
          await sendCommandToTab(tab.id, {
            v: PROTOCOL_VERSION,
            type: 'command',
            action: 'blur_active_element',
            params: {},
          });
        }
      }
      await pushStateUpdate(await collectBrowserState());
      return true;
    }

    case 'tab_navigate': {
      const route = typeof params.route === 'string' ? params.route : '/';
      const safeRoute = route.startsWith('/') ? route : '/';
      const targetUrl = `https://zipcaptions.app${safeRoute}`;
      let tab = await resolveTargetTab();
      if (!tab) {
        tab = await chrome.tabs.create({ url: targetUrl, active: true });
      } else {
        await chrome.tabs.update(tab.id, { url: targetUrl, active: true });
      }
      await pushStateUpdate(await collectBrowserState());
      return true;
    }

    case 'tab_reload': {
      const tab = await resolveTargetTab();
      if (tab) {
        await chrome.tabs.reload(tab.id);
      }
      return true;
    }

    case 'window_state': {
      const tab = await resolveTargetTab();
      if (!tab) return true;
      const win = await chrome.windows.get(tab.windowId);
      const requested = params.state || 'toggle_fullscreen';
      const nextState =
        requested === 'toggle_fullscreen'
          ? win.state === 'fullscreen'
            ? 'normal'
            : 'fullscreen'
          : requested;
      await chrome.windows.update(tab.windowId, { state: nextState });
      await pushStateUpdate(await collectBrowserState());
      return true;
    }

    case 'window_popout': {
      const tab = await resolveTargetTab();
      if (!tab) return true;
      const currentWin = await chrome.windows.get(tab.windowId);
      const mode = params.mode || 'toggle';
      const session = await getSessionState();
      const originMap = { ...(session.originWindowIdByTab || {}) };

      const wantsPopout =
        mode === 'popout' || (mode === 'toggle' && currentWin.type !== 'popup');
      const wantsDock =
        mode === 'dock' || (mode === 'toggle' && currentWin.type === 'popup');

      if (wantsPopout && currentWin.type !== 'popup') {
        originMap[String(tab.id)] = currentWin.id;
        await setSessionState({ originWindowIdByTab: originMap });
        const width = Number.isFinite(params.width)
          ? Math.round(params.width)
          : DEFAULT_POPOUT_WIDTH;
        const height = Number.isFinite(params.height)
          ? Math.round(params.height)
          : DEFAULT_POPOUT_HEIGHT;
        const createOptions = {
          tabId: tab.id,
          type: 'popup',
          focused: true,
          width,
          height,
        };
        if (Number.isFinite(params.left)) createOptions.left = Math.round(params.left);
        if (Number.isFinite(params.top)) createOptions.top = Math.round(params.top);
        const createdWin = await chrome.windows.create(createOptions);
        if (createdWin && createdWin.id) {
          if (createdWin.state && createdWin.state !== 'normal') {
            await chrome.windows.update(createdWin.id, { state: 'normal' });
          }
          if (
            createdWin.state !== 'normal' ||
            createdWin.width !== width ||
            createdWin.height !== height
          ) {
            const bounds = { width, height };
            if (Number.isFinite(params.left)) bounds.left = Math.round(params.left);
            if (Number.isFinite(params.top)) bounds.top = Math.round(params.top);
            await chrome.windows.update(createdWin.id, bounds);
          }
        }
      } else if (wantsDock && currentWin.type === 'popup') {
        const originId = originMap[String(tab.id)];
        let docked = false;
        if (typeof originId === 'number') {
          try {
            await chrome.windows.get(originId);
            await chrome.tabs.move(tab.id, { windowId: originId, index: -1 });
            await chrome.tabs.update(tab.id, { active: true });
            await chrome.windows.update(originId, { focused: true });
            docked = true;
          } catch {
            // Origin window no longer exists
          }
        }
        if (!docked) {
          const allWindows = await chrome.windows.getAll({ populate: false });
          const normalWin = allWindows.find((w) => w.type === 'normal');
          if (normalWin) {
            await chrome.tabs.move(tab.id, { windowId: normalWin.id, index: -1 });
            await chrome.tabs.update(tab.id, { active: true });
          } else {
            await chrome.windows.create({ tabId: tab.id, type: 'normal', focused: true });
          }
        }
        delete originMap[String(tab.id)];
        await setSessionState({ originWindowIdByTab: originMap });
      }
      await pushStateUpdate(await collectBrowserState());
      return true;
    }

    case 'broadcast_end': {
      const activeTab = await resolveTargetTab();
      await setSessionState({
        pendingBroadcastStart: null,
        activeBroadcastTabId: null,
      });
      if (activeTab) {
        await sendCommandToTab(activeTab.id, {
          v: PROTOCOL_VERSION,
          type: 'command',
          action: 'broadcast_end',
          params,
        });
      }
      return true;
    }

    case 'broadcast_start':
    case 'broadcast_toggle': {
      const session = await getSessionState();
      const isBroadcasting = Boolean(
        session.lastDomState && session.lastDomState.broadcastActive
      );

      if (action === 'broadcast_toggle' && isBroadcasting) {
        const activeTab = await resolveTargetTab();
        await setSessionState({
          pendingBroadcastStart: null,
          activeBroadcastTabId: null,
        });
        if (activeTab) {
          await sendCommandToTab(activeTab.id, {
            v: PROTOCOL_VERSION,
            type: 'command',
            action: 'broadcast_end',
            params: { confirm: params.confirm !== false },
          });
        }
        return true;
      }

      if (action === 'broadcast_start' && isBroadcasting) {
        return true;
      }

      let targetUrl = 'https://zipcaptions.app/stream?tabIndex=1';
      if (
        params.roomMode === 'specific' &&
        typeof params.roomId === 'string' &&
        params.roomId.trim()
      ) {
        targetUrl += `&room=${encodeURIComponent(params.roomId.trim())}`;
      }

      let tab = await resolveTargetTab();
      if (!tab) {
        tab = await chrome.tabs.create({ url: targetUrl, active: true });
        await setSessionState({
          activeBroadcastTabId: tab.id,
          pendingBroadcastStart: {
            tabId: tab.id,
            params,
            expiresAt: Date.now() + 15000,
          },
        });
        await pushStateUpdate(await collectBrowserState());
        return true;
      }

      if (detectRoute(tab.url) === 'broadcast') {
        await setSessionState({ activeBroadcastTabId: tab.id });
        await sendCommandToTab(tab.id, {
          v: PROTOCOL_VERSION,
          type: 'command',
          action: 'broadcast_start',
          params,
        });
      } else {
        await setSessionState({
          activeBroadcastTabId: tab.id,
          pendingBroadcastStart: {
            tabId: tab.id,
            params,
            expiresAt: Date.now() + 15000,
          },
        });
        await chrome.tabs.update(tab.id, { url: targetUrl, active: true });
        await pushStateUpdate(await collectBrowserState());
      }
      return true;
    }

    default:
      return false;
  }
}

async function dispatchPendingBroadcastStart(tabId) {
  if (typeof tabId !== 'number') return;
  if (dispatchingBroadcastTabs.has(tabId)) return;
  dispatchingBroadcastTabs.add(tabId);
  try {
    const session = await getSessionState();
    const pending = session.pendingBroadcastStart;
    if (!pending) return;

    if (Date.now() >= pending.expiresAt) {
      await setSessionState({ pendingBroadcastStart: null });
      return;
    }
    if (pending.tabId !== tabId) return;

    await setSessionState({ pendingBroadcastStart: null });
    await sendCommandToTab(tabId, {
      v: PROTOCOL_VERSION,
      type: 'command',
      action: 'broadcast_start',
      params: pending.params || {},
    });
  } finally {
    dispatchingBroadcastTabs.delete(tabId);
  }
}

async function handleIncomingCompanionMessage(rawData) {
  if (rawData === 'PING') {
    if (activeSocket && activeSocket.readyState === WebSocket.OPEN) {
      activeSocket.send('PONG');
    }
    return;
  }

  let commandObj = null;
  if (rawData === 'TOGGLE_LISTEN') {
    commandObj = { v: PROTOCOL_VERSION, type: 'command', action: 'listen', params: { mode: 'toggle' } };
  } else if (rawData === 'PLAY_PAUSE') {
    commandObj = { v: PROTOCOL_VERSION, type: 'command', action: 'pause', params: { mode: 'toggle' } };
  } else {
    try {
      const parsed = JSON.parse(rawData);
      if (parsed && parsed.v === PROTOCOL_VERSION && parsed.type === 'command') {
        commandObj = parsed;
      }
    } catch {
      console.warn('Ignoring unrecognized Companion message:', rawData);
      return;
    }
  }

  if (!commandObj) return;

  const handledByBg = await handleBrowserCommand(commandObj.action, commandObj.params || {});
  if (handledByBg) return;

  const targetTab = await resolveTargetTab();
  if (!targetTab) {
    console.warn(`Cannot execute "${commandObj.action}": No Zip Captions tab open.`);
    return;
  }

  const sent = await sendCommandToTab(targetTab.id, commandObj);
  if (!sent) {
    console.warn(
      `Failed sending "${commandObj.action}" to tab ${targetTab.id}: content script unavailable.`
    );
  }
}

function stopKeepaliveTimer() {
  if (keepaliveTimerId !== null) {
    clearInterval(keepaliveTimerId);
    keepaliveTimerId = null;
  }
}

function startKeepaliveTimer(socket) {
  stopKeepaliveTimer();
  keepaliveTimerId = setInterval(() => {
    if (activeSocket !== socket || socket.readyState !== WebSocket.OPEN) {
      stopKeepaliveTimer();
      return;
    }
    pushStateUpdate({}).catch(() => {});
  }, WS_KEEPALIVE_INTERVAL_MS);
}

function closeActiveSocket() {
  stopKeepaliveTimer();
  connectAttemptId += 1;
  const sock = activeSocket;
  activeSocket = null;
  activeSocketUrl = null;
  isConnecting = false;
  if (sock) {
    try {
      sock.onclose = null;
      sock.onerror = null;
      sock.onmessage = null;
      sock.onopen = null;
      sock.close();
    } catch {
      // Ignore close error
    }
  }
}

async function connectWebSocket(force = false) {
  const startAttemptId = connectAttemptId;
  const forceId = force ? ++latestForceAttemptId : 0;
  const settings = await getSettings();
  const url = buildWsUrl(settings);

  if (force && forceId !== latestForceAttemptId) {
    return;
  }
  if (!force && startAttemptId !== connectAttemptId) {
    return;
  }

  if (
    !force &&
    activeSocket &&
    activeSocketUrl === url &&
    (activeSocket.readyState === WebSocket.OPEN ||
      activeSocket.readyState === WebSocket.CONNECTING)
  ) {
    return;
  }

  if (force || (activeSocketUrl && activeSocketUrl !== url)) {
    closeActiveSocket();
  }

  if (isConnecting) return;
  const attemptId = ++connectAttemptId;
  isConnecting = true;
  activeSocketUrl = url;
  await setSessionState({ wsStatus: 'connecting', lastError: '' });
  await updateBadge();

  if (attemptId !== connectAttemptId) {
    return;
  }

  let socket;
  try {
    socket = new WebSocket(url);
  } catch (err) {
    if (attemptId !== connectAttemptId) {
      return;
    }
    isConnecting = false;
    activeSocketUrl = null;
    await setSessionState({ wsStatus: 'error', lastError: err.message });
    await updateBadge();
    return;
  }

  activeSocket = socket;

  socket.onopen = async () => {
    if (activeSocket !== socket) return;
    isConnecting = false;
    startKeepaliveTimer(socket);
    await setSessionState({ wsStatus: 'connected', lastError: '' });
    if (activeSocket !== socket) return;
    sendJsonToSocket({
      v: PROTOCOL_VERSION,
      type: 'hello',
      client: 'zipkeys',
      version: EXTENSION_VERSION,
    });
    await pushFullSnapshot();
  };

  socket.onmessage = async (event) => {
    if (activeSocket !== socket) return;
    try {
      await handleIncomingCompanionMessage(String(event.data));
    } catch (err) {
      console.warn('Error handling Companion message:', err.message);
    }
  };

  socket.onclose = async () => {
    if (activeSocket !== socket) return;
    stopKeepaliveTimer();
    activeSocket = null;
    isConnecting = false;
    await setSessionState({ wsStatus: 'disconnected' });
    await updateBadge();
    setTimeout(() => {
      connectWebSocket(false).catch(() => {});
    }, 5000);
  };

  socket.onerror = async () => {
    if (activeSocket !== socket) return;
    isConnecting = false;
    await setSessionState({
      wsStatus: 'error',
      lastError: `Unable to reach ${url}`,
    });
    await updateBadge();
  };
}

function ensureReconnectAlarm() {
  chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: 0.5 });
}

// --- Top-level Synchronous Event Listeners (MV3 requirement) ---

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get(null);
  const toSet = {};
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    if (existing[k] === undefined) toSet[k] = v;
  }
  if (Object.keys(toSet).length > 0) {
    await chrome.storage.local.set(toSet);
  }
  ensureReconnectAlarm();
  const openTabs = await listZipCaptionsTabs();
  for (const tab of openTabs) {
    await ensureContentScript(tab.id);
  }
  await connectWebSocket();
});

chrome.runtime.onStartup.addListener(async () => {
  ensureReconnectAlarm();
  await connectWebSocket();
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === RECONNECT_ALARM) {
    await connectWebSocket(false);
  }
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'zipcaptions') return;
  const tabId = port.sender && port.sender.tab ? port.sender.tab.id : null;
  if (tabId !== null) {
    tabPorts.set(tabId, port);
    dispatchPendingBroadcastStart(tabId).catch(() => {});
  }

  ensureReconnectAlarm();
  connectWebSocket(false).catch(() => {});

  port.onMessage.addListener(async (msg) => {
    if (!msg) return;
    const target = await resolveTargetTab();
    // Only forward state updates from the currently selected/bound Zip Captions tab
    if (target && tabId !== null && target.id !== tabId) {
      return;
    }
    if (msg.type === 'AUDIO_LEVEL' && typeof msg.audioLevel === 'number') {
      const clamped = Math.max(0, Math.min(100, Math.round(msg.audioLevel)));
      latestAudioLevel = clamped;
      sendJsonToSocket({
        v: PROTOCOL_VERSION,
        type: 'state',
        state: { audioLevel: clamped },
      });
      return;
    }
    if (msg.type === 'STATE_DELTA' && msg.payload) {
      await pushStateUpdate(msg.payload);
    }
  });

  port.onDisconnect.addListener(async () => {
    if (tabId !== null && tabPorts.get(tabId) === port) {
      tabPorts.delete(tabId);
    }
    await pushStateUpdate(await collectBrowserState());
  });
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  tabPorts.delete(tabId);
  const settings = await getSettings();
  if (settings.pinnedTabId === tabId) {
    await chrome.storage.local.set({ pinnedTabId: null });
  }
  const session = await getSessionState();
  const patch = {};
  if (session.originWindowIdByTab && session.originWindowIdByTab[String(tabId)] !== undefined) {
    const originMap = { ...session.originWindowIdByTab };
    delete originMap[String(tabId)];
    patch.originWindowIdByTab = originMap;
  }
  if (session.activeBroadcastTabId === tabId) {
    patch.activeBroadcastTabId = null;
  }
  if (session.pendingBroadcastStart && session.pendingBroadcastStart.tabId === tabId) {
    patch.pendingBroadcastStart = null;
  }
  if (Object.keys(patch).length > 0) {
    await setSessionState(patch);
  }
  await syncSelectedTabState();
});

chrome.tabs.onActivated.addListener(async () => {
  await syncSelectedTabState();
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === 'complete') {
    const isZipTab = Boolean(tab && tab.url && tab.url.includes('zipcaptions.app'));
    const session = await getSessionState();
    if (isZipTab || session.boundTabId === tabId) {
      await syncSelectedTabState();
      if (isZipTab && changeInfo.status === 'complete' && detectRoute(tab.url) === 'broadcast') {
        await dispatchPendingBroadcastStart(tabId);
      }
    }
  }
});

chrome.windows.onFocusChanged.addListener(async () => {
  await syncSelectedTabState();
});

chrome.windows.onBoundsChanged.addListener(async (win) => {
  const target = await resolveTargetTab();
  if (!target || (win && typeof win.id === 'number' && target.windowId !== win.id)) {
    return;
  }
  await pushStateUpdate(await collectBrowserState(target));
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return false;

  (async () => {
    try {
      switch (message.type) {
        case 'GET_STATUS': {
          const settings = await getSettings();
          const session = await getSessionState();
          const tabs = await listZipCaptionsTabs();
          const targetTab = await resolveTargetTab();
          sendResponse({
            ok: true,
            settings,
            wsStatus: session.wsStatus,
            lastError: session.lastError,
            wsUrl: buildWsUrl(settings),
            boundTabId: targetTab ? targetTab.id : null,
            tabs: tabs.map((t) => ({
              id: t.id,
              title: t.title || 'Zip Captions',
              url: t.url || ZIP_CAPTIONS_URL,
              route: detectRoute(t.url),
            })),
          });
          return;
        }

        case 'SAVE_SETTINGS': {
          const incoming = message.settings || {};
          const protocol = incoming.companionProtocol === 'wss' ? 'wss' : 'ws';
          const host = String(incoming.companionHost || '').trim();
          const port = Number(incoming.companionPort);
          if (!host) {
            sendResponse({ ok: false, error: 'Host is required.' });
            return;
          }
          if (!Number.isInteger(port) || port < 1024 || port > 65535) {
            sendResponse({ ok: false, error: 'Port must be between 1024 and 65535.' });
            return;
          }
          await chrome.storage.local.set({
            companionProtocol: protocol,
            companionHost: host,
            companionPort: port,
          });
          ensureReconnectAlarm();
          await connectWebSocket(true);
          sendResponse({ ok: true });
          return;
        }

        case 'PIN_TAB': {
          const pinnedTabId =
            typeof message.tabId === 'number' ? message.tabId : null;
          await chrome.storage.local.set({ pinnedTabId });
          await pushFullSnapshot();
          sendResponse({ ok: true });
          return;
        }

        case 'RECONNECT': {
          ensureReconnectAlarm();
          await connectWebSocket(true);
          sendResponse({ ok: true });
          return;
        }

        case 'FOCUS_TAB': {
          await handleBrowserCommand('tab_focus', { openIfMissing: true });
          sendResponse({ ok: true });
          return;
        }

        case 'OPEN_APP': {
          await chrome.tabs.create({ url: ZIP_CAPTIONS_URL, active: true });
          await pushStateUpdate(await collectBrowserState());
          sendResponse({ ok: true });
          return;
        }

        default:
          sendResponse({ ok: false, error: `Unknown message type: ${message.type}` });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err.message });
    }
  })();

  return true;
});

// Kick off alarm and initial connection on service worker boot
ensureReconnectAlarm();
connectWebSocket(false).catch(() => {});