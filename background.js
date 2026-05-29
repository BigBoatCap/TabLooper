const activeTimers = {};
const tabToStickyId = {};

const ICONS = {
  enabled: {
    16: "icons/icon-16.png",
    32: "icons/icon-32.png",
    48: "icons/icon-48.png"
  },
  disabled: {
    16: "icons/icon-off-16.png",
    32: "icons/icon-off-32.png",
    48: "icons/icon-off-48.png"
  }
};

function isValidTabUrl(url) {
  return typeof url === "string" && (url.startsWith("http://") || url.startsWith("https://"));
}

function setTabIcon(tabId, enabled) {
  chrome.action.setIcon({
    tabId,
    path: enabled ? ICONS.enabled : ICONS.disabled
  });
  chrome.action.setTitle({
    tabId,
    title: enabled ? "TabLooper: Enabled" : "TabLooper: Disabled"
  });
}

function syncActiveTabIcon(activeInfo) {
  setTabIcon(activeInfo.tabId, !!activeTimers[activeInfo.tabId]);
}

async function getStickyTabs() {
  const { stickyTabs = [] } = await chrome.storage.local.get("stickyTabs");
  return stickyTabs;
}

async function saveStickyTabs(stickyTabs) {
  await chrome.storage.local.set({ stickyTabs });
}

async function getStickyEntry(stickyId) {
  const stickyTabs = await getStickyTabs();
  return stickyTabs.find((entry) => entry.stickyId === stickyId);
}

async function upsertStickyEntry(stickyId, url, seconds, enabled) {
  const stickyTabs = await getStickyTabs();
  const index = stickyTabs.findIndex((entry) => entry.stickyId === stickyId);
  const entry = { stickyId, url, seconds, enabled };

  if (index >= 0) {
    stickyTabs[index] = { ...stickyTabs[index], ...entry };
  } else {
    stickyTabs.push(entry);
  }

  await saveStickyTabs(stickyTabs);
  return entry;
}

async function getOrCreateStickyId(tabId) {
  if (tabToStickyId[tabId]) {
    return tabToStickyId[tabId];
  }

  const stickyId = crypto.randomUUID();
  tabToStickyId[tabId] = stickyId;
  return stickyId;
}

async function resolveStickyIdForTab(tabId) {
  if (tabToStickyId[tabId]) {
    return tabToStickyId[tabId];
  }

  const tab = await chrome.tabs.get(tabId);
  if (!isValidTabUrl(tab.url)) {
    return null;
  }

  const stickyTabs = await getStickyTabs();
  const assignedIds = new Set(Object.values(tabToStickyId));
  const unassigned = stickyTabs.filter(
    (entry) => entry.url === tab.url && !assignedIds.has(entry.stickyId)
  );

  if (unassigned.length === 1) {
    tabToStickyId[tabId] = unassigned[0].stickyId;
    return unassigned[0].stickyId;
  }

  if (unassigned.length > 1) {
    const sameUrlTabs = await chrome.tabs.query({ windowId: tab.windowId });
    const ordered = sameUrlTabs
      .filter((t) => t.url === tab.url)
      .sort((a, b) => a.index - b.index);
    const idx = ordered.findIndex((t) => t.id === tabId);
    if (idx >= 0 && unassigned[idx]) {
      tabToStickyId[tabId] = unassigned[idx].stickyId;
      return unassigned[idx].stickyId;
    }
  }

  return null;
}

async function getStickyIdForTab(tabId) {
  const resolved = await resolveStickyIdForTab(tabId);
  if (resolved) {
    return resolved;
  }

  const tab = await chrome.tabs.get(tabId);
  if (!isValidTabUrl(tab.url)) {
    return null;
  }

  return getOrCreateStickyId(tabId);
}

function startTimerInternal(tabId, seconds, timeLeft = seconds) {
  if (activeTimers[tabId]) {
    clearInterval(activeTimers[tabId].intervalId);
  }

  activeTimers[tabId] = {
    timeTotal: seconds,
    timeLeft,
    intervalId: setInterval(() => {
      activeTimers[tabId].timeLeft--;

      chrome.runtime.sendMessage({
        action: "tick",
        tabId,
        timeLeft: activeTimers[tabId].timeLeft,
        timeTotal: activeTimers[tabId].timeTotal
      }).catch(() => {});

      if (activeTimers[tabId].timeLeft <= 0) {
        activeTimers[tabId].timeLeft = activeTimers[tabId].timeTotal;
        chrome.tabs.reload(tabId, { bypassCache: true });
      }
    }, 1000)
  };

  setTabIcon(tabId, true);
}

function stopTimerInternal(tabId) {
  if (activeTimers[tabId]) {
    clearInterval(activeTimers[tabId].intervalId);
    delete activeTimers[tabId];
  }
  setTabIcon(tabId, false);
}

async function restoreTabTimer(tabId) {
  if (activeTimers[tabId]) {
    return;
  }

  const stickyId = await resolveStickyIdForTab(tabId);
  if (!stickyId) {
    setTabIcon(tabId, false);
    return;
  }

  const entry = await getStickyEntry(stickyId);
  if (entry?.enabled) {
    startTimerInternal(tabId, entry.seconds);
  } else {
    setTabIcon(tabId, false);
  }
}

async function restoreAllTimers() {
  const stickyTabs = await getStickyTabs();
  const tabs = await chrome.tabs.query({});
  const usedStickyIds = new Set();
  const tabsByUrl = {};

  for (const tab of tabs) {
    if (!isValidTabUrl(tab.url)) {
      setTabIcon(tab.id, false);
      continue;
    }

    if (!tabsByUrl[tab.url]) {
      tabsByUrl[tab.url] = [];
    }
    tabsByUrl[tab.url].push(tab);
  }

  for (const url of Object.keys(tabsByUrl)) {
    const configs = stickyTabs.filter(
      (entry) => entry.url === url && entry.enabled && !usedStickyIds.has(entry.stickyId)
    );
    const urlTabs = tabsByUrl[url].sort((a, b) => a.index - b.index);

    for (let i = 0; i < Math.min(configs.length, urlTabs.length); i++) {
      const config = configs[i];
      const tab = urlTabs[i];
      usedStickyIds.add(config.stickyId);
      tabToStickyId[tab.id] = config.stickyId;
      startTimerInternal(tab.id, config.seconds);
    }
  }

  for (const tab of tabs) {
    if (!activeTimers[tab.id]) {
      setTabIcon(tab.id, false);
    }
  }

  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (activeTab) {
    setTabIcon(activeTab.id, !!activeTimers[activeTab.id]);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const { action, tabId } = message;

  if (action === "startTimer") {
    const seconds = parseInt(message.seconds, 10);

    chrome.tabs.get(tabId).then(async (tab) => {
      if (!isValidTabUrl(tab.url)) {
        sendResponse({ status: "error", reason: "invalid_url" });
        return;
      }

      const stickyId = await getOrCreateStickyId(tabId);
      await upsertStickyEntry(stickyId, tab.url, seconds, true);
      startTimerInternal(tabId, seconds);
      sendResponse({ status: "started" });
    });

    return true;
  }

  if (action === "stopTimer") {
    chrome.tabs.get(tabId).then(async (tab) => {
      const stickyId = await getStickyIdForTab(tabId);
      const entry = stickyId ? await getStickyEntry(stickyId) : null;
      const seconds = activeTimers[tabId]?.timeTotal ?? entry?.seconds;

      stopTimerInternal(tabId);

      if (stickyId && isValidTabUrl(tab.url) && seconds) {
        await upsertStickyEntry(stickyId, tab.url, seconds, false);
      }

      sendResponse({ status: "stopped" });
    });

    return true;
  }

  if (action === "getStatus") {
    (async () => {
      if (activeTimers[tabId]) {
        sendResponse({
          running: true,
          timeLeft: activeTimers[tabId].timeLeft,
          timeTotal: activeTimers[tabId].timeTotal
        });
        return;
      }

      const stickyId = await resolveStickyIdForTab(tabId);
      if (!stickyId) {
        sendResponse({ running: false });
        return;
      }

      const entry = await getStickyEntry(stickyId);
      sendResponse({
        running: false,
        savedSeconds: entry?.seconds ?? null
      });
    })();

    return true;
  }

  return false;
});

chrome.tabs.onActivated.addListener(syncActiveTabIcon);

chrome.tabs.onRemoved.addListener((tabId) => {
  stopTimerInternal(tabId);
  delete tabToStickyId[tabId];
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url) {
    stopTimerInternal(tabId);
    delete tabToStickyId[tabId];
  }

  if (changeInfo.status === "complete" && isValidTabUrl(tab.url)) {
    restoreTabTimer(tabId);
  }
});

restoreAllTimers();
