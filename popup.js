// popup.js
// UI controller for the Zip Captions Companion Add-On toolbar popup.

const STATUS_META = {
  connected: { label: 'Connected', icon: '●', cls: 'badge-connected' },
  connecting: { label: 'Connecting…', icon: '◐', cls: 'badge-connecting' },
  disconnected: { label: 'Disconnected', icon: '○', cls: 'badge-disconnected' },
  error: { label: 'Error', icon: '▲', cls: 'badge-error' },
};

const statusBadge = document.getElementById('status-badge');
const statusIcon = document.getElementById('status-icon');
const statusLabel = document.getElementById('status-label');
const statusDetail = document.getElementById('status-detail');
const reconnectBtn = document.getElementById('reconnect-btn');

const tabSelect = document.getElementById('tab-select');
const focusTabBtn = document.getElementById('focus-tab-btn');
const openAppBtn = document.getElementById('open-app-btn');

const settingsForm = document.getElementById('settings-form');
const protoWs = document.getElementById('proto-ws');
const protoWss = document.getElementById('proto-wss');
const hostInput = document.getElementById('host-input');
const portInput = document.getElementById('port-input');
const hostError = document.getElementById('host-error');
const portError = document.getElementById('port-error');
const saveBtn = document.getElementById('save-btn');
const resetBtn = document.getElementById('reset-btn');
const formFeedback = document.getElementById('form-feedback');

let statusPollTimer = null;
let lastRenderedTabsKey = '';

function showFeedback(message, isError = false) {
  formFeedback.textContent = message;
  formFeedback.className = isError ? 'field-error' : 'hint';
  formFeedback.hidden = !message;
}

function setFieldError(inputEl, errorEl, message) {
  if (message) {
    inputEl.setAttribute('aria-invalid', 'true');
    errorEl.textContent = message;
    errorEl.hidden = false;
  } else {
    inputEl.removeAttribute('aria-invalid');
    errorEl.textContent = '';
    errorEl.hidden = true;
  }
}

function validateHost(showError) {
  const value = hostInput.value.trim();
  const valid = value.length > 0 && !/\s/.test(value);
  if (showError) {
    setFieldError(
      hostInput,
      hostError,
      valid ? '' : 'Enter a valid hostname or IP address without spaces.'
    );
  }
  return valid;
}

function validatePort(showError) {
  const value = portInput.value.trim();
  const num = Number(value);
  const valid = /^\d+$/.test(value) && Number.isInteger(num) && num >= 1024 && num <= 65535;
  if (showError) {
    setFieldError(
      portInput,
      portError,
      valid ? '' : 'Enter a port number between 1024 and 65535.'
    );
  }
  return valid;
}

function renderStatus(data) {
  const meta = STATUS_META[data.wsStatus] || STATUS_META.disconnected;
  statusBadge.className = `badge ${meta.cls}`;
  statusIcon.textContent = meta.icon;
  statusLabel.textContent = meta.label;

  if (data.wsStatus === 'connected') {
    statusDetail.textContent = data.boundTabId
      ? `Connected to ${data.wsUrl} (bound to tab #${data.boundTabId}).`
      : `Connected to ${data.wsUrl}. Open Zip Captions to control it.`;
  } else if (data.lastError) {
    statusDetail.textContent = data.lastError;
  } else {
    statusDetail.textContent = `Target: ${data.wsUrl}`;
  }

  // Update tab selector only when tabs or pinned selection change
  const tabs = data.tabs || [];
  const pinnedValue =
    data.settings && typeof data.settings.pinnedTabId === 'number'
      ? String(data.settings.pinnedTabId)
      : '';
  const tabsKey = JSON.stringify([
    pinnedValue,
    tabs.map((t) => [t.id, t.route, t.title]),
  ]);
  if (tabsKey !== lastRenderedTabsKey) {
    lastRenderedTabsKey = tabsKey;
    tabSelect.textContent = '';
    const autoOpt = document.createElement('option');
    autoOpt.value = '';
    autoOpt.textContent = 'Auto-select best tab';
    tabSelect.appendChild(autoOpt);

    for (const tab of tabs) {
      const opt = document.createElement('option');
      opt.value = String(tab.id);
      opt.textContent = `[${tab.route}] ${tab.title}`;
      tabSelect.appendChild(opt);
    }
    tabSelect.value = pinnedValue;
    if (tabSelect.value !== pinnedValue) {
      tabSelect.value = '';
    }
  }
}

async function refreshStatus(populateForm = false) {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'GET_STATUS' });
    if (!res || !res.ok) {
      statusDetail.textContent = (res && res.error) || 'Failed to read extension status.';
      return;
    }
    renderStatus(res);
    if (populateForm && res.settings) {
      protoWss.checked = res.settings.companionProtocol === 'wss';
      protoWs.checked = !protoWss.checked;
      hostInput.value = res.settings.companionHost || 'localhost';
      portInput.value = String(res.settings.companionPort || 8082);
    }
  } catch (err) {
    statusDetail.textContent = err.message || 'Unable to reach background service.';
  }
}

hostInput.addEventListener('input', () => {
  if (hostInput.getAttribute('aria-invalid') === 'true') validateHost(true);
});
hostInput.addEventListener('blur', () => {
  if (hostInput.value.length > 0) validateHost(true);
});

portInput.addEventListener('input', () => {
  if (portInput.getAttribute('aria-invalid') === 'true') validatePort(true);
});
portInput.addEventListener('blur', () => {
  if (portInput.value.length > 0) validatePort(true);
});

settingsForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  showFeedback('');

  const hostOk = validateHost(true);
  const portOk = validatePort(true);
  if (!hostOk) {
    hostInput.focus();
    return;
  }
  if (!portOk) {
    portInput.focus();
    return;
  }

  saveBtn.disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'SAVE_SETTINGS',
      settings: {
        companionProtocol: protoWss.checked ? 'wss' : 'ws',
        companionHost: hostInput.value.trim(),
        companionPort: Number(portInput.value.trim()),
      },
    });
    if (!res || !res.ok) {
      showFeedback((res && res.error) || 'Failed to save settings.', true);
    } else {
      showFeedback('Saved. Reconnecting to Companion...');
      setTimeout(() => refreshStatus(false), 300);
    }
  } catch (err) {
    showFeedback(err.message || 'Failed to save settings.', true);
  } finally {
    saveBtn.disabled = false;
  }
});

resetBtn.addEventListener('click', () => {
  protoWs.checked = true;
  protoWss.checked = false;
  hostInput.value = 'localhost';
  portInput.value = '8082';
  setFieldError(hostInput, hostError, '');
  setFieldError(portInput, portError, '');
  showFeedback('Defaults restored. Click Save & Reconnect to apply.');
});

reconnectBtn.addEventListener('click', async () => {
  reconnectBtn.disabled = true;
  try {
    await chrome.runtime.sendMessage({ type: 'RECONNECT' });
    setTimeout(() => refreshStatus(false), 300);
  } finally {
    reconnectBtn.disabled = false;
  }
});

tabSelect.addEventListener('change', async () => {
  const val = tabSelect.value;
  await chrome.runtime.sendMessage({
    type: 'PIN_TAB',
    tabId: val ? Number(val) : null,
  });
  await refreshStatus(false);
});

focusTabBtn.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'FOCUS_TAB' });
  await refreshStatus(false);
});

openAppBtn.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'OPEN_APP' });
  await refreshStatus(false);
});

function handleStorageChanged(changes, areaName) {
  if (
    areaName === 'session' &&
    (changes.wsStatus || changes.lastError || changes.boundTabId)
  ) {
    refreshStatus(false);
  } else if (areaName === 'local' && changes.pinnedTabId) {
    refreshStatus(false);
  }
}

function startStatusUpdates() {
  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener(handleStorageChanged);
  }
  if (statusPollTimer === null) {
    statusPollTimer = setInterval(() => {
      refreshStatus(false);
    }, 2000);
  }
}

function stopStatusUpdates() {
  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.removeListener(handleStorageChanged);
  }
  if (statusPollTimer !== null) {
    clearInterval(statusPollTimer);
    statusPollTimer = null;
  }
}

window.addEventListener('pagehide', stopStatusUpdates);

document.addEventListener('DOMContentLoaded', () => {
  refreshStatus(true);
  startStatusUpdates();
});
