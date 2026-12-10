/**
 * Preload Script
 * Renderer process ile main process arasinda givenli iletisim
 */

const { contextBridge, ipcRenderer } = require('electron');

// API'yi expose et
contextBridge.exposeInMainWorld('electronAPI', {
  // Window controls
  windowMinimize: () => ipcRenderer.invoke('window-minimize'),
  windowMaximize: () => ipcRenderer.invoke('window-maximize'),
  windowClose: () => ipcRenderer.invoke('window-close'),

  // Ayarlar
  getSettings: () => ipcRenderer.invoke('get-settings'),
  setSettings: (settings) => ipcRenderer.invoke('set-settings', settings),
  getOnlineAccount: () => ipcRenderer.invoke('get-online-account'),
  testOnlineConnection: (apiUrl) => ipcRenderer.invoke('test-online-connection', apiUrl),
  signOutOnline: () => ipcRenderer.invoke('sign-out-online'),

  // Auth
  getLocalProfile: () => ipcRenderer.invoke('get-local-profile'),
  signInWithPoe: () => ipcRenderer.invoke('sign-in-with-poe'),
  getRuntimeMode: () => ipcRenderer.invoke('get-runtime-mode'),
  getAppUpdateState: () => ipcRenderer.invoke('get-app-update-state'),
  checkForAppUpdate: () => ipcRenderer.invoke('check-for-app-update'),
  downloadAppUpdate: () => ipcRenderer.invoke('download-app-update'),
  installAppUpdate: () => ipcRenderer.invoke('install-app-update'),
  openAppUpdatePage: () => ipcRenderer.invoke('open-app-update-page'),

  // Dosya secici
  browsePoePath: () => ipcRenderer.invoke('browse-poe-path'),

  // Currency (IPC uzerinden guvenli)
  getCurrencyPrices: (params) => ipcRenderer.invoke('get-currency-prices', params),
  getLastKnownCurrencyPrices: (params) => ipcRenderer.invoke('get-last-known-currency-prices', params),
  getItemIcons: (names, poeVersion) => ipcRenderer.invoke('get-item-icons', names, poeVersion),
  getCurrencyLeagues: (poeVersion) => ipcRenderer.invoke('get-currency-leagues', poeVersion),
  syncCurrencyPrices: (options) => ipcRenderer.invoke('sync-currency-prices', options),

  // Session islemleri
  startSession: (data) => ipcRenderer.invoke('start-session', data),
  endSession: (options) => ipcRenderer.invoke('end-session', options),
  getCurrentSession: () => ipcRenderer.invoke('get-current-session'),
  getActiveFarmType: () => ipcRenderer.invoke('get-active-farm-type'),
  setActiveFarmType: (farmTypeId) => ipcRenderer.invoke('set-active-farm-type', farmTypeId),
  getCustomFarmTypes: () => ipcRenderer.invoke('get-custom-farm-types'),
  saveCustomFarmType: (input) => ipcRenderer.invoke('save-custom-farm-type', input),
  deleteCustomFarmType: (farmTypeId) => ipcRenderer.invoke('delete-custom-farm-type', farmTypeId),
  getFarmTypeCosts: () => ipcRenderer.invoke('get-farm-type-costs'),
  setFarmTypeCost: (farmTypeId, cost) => ipcRenderer.invoke('set-farm-type-cost', farmTypeId, cost),
  getOverlayHiddenFarmTypes: () => ipcRenderer.invoke('get-overlay-hidden-farm-types'),
  setOverlayFarmTypeHidden: (farmTypeId, hidden) => ipcRenderer.invoke('set-overlay-farm-type-hidden', farmTypeId, hidden),
  getSessionDetails: (sessionId) => ipcRenderer.invoke('get-session-details', sessionId),
  updateSessionDetails: (sessionId, payload) => ipcRenderer.invoke('update-session-details', sessionId, payload),
  updateLoot: (sessionId, lootId, changes) => ipcRenderer.invoke('update-loot', sessionId, lootId, changes),
  deleteLoot: (sessionId, lootId) => ipcRenderer.invoke('delete-loot', sessionId, lootId),
  moveSessionLeague: (sessionId, league, options) => ipcRenderer.invoke('move-session-league', sessionId, league, options),
  addSessionLoot: (sessionId, item) => ipcRenderer.invoke('add-session-loot', sessionId, item),
  getLearnedArtCount: () => ipcRenderer.invoke('get-learned-art-count'),
  clearLearnedArt: () => ipcRenderer.invoke('clear-learned-art'),
  dismissLootCandidate: (sessionId, look) => ipcRenderer.invoke('dismiss-loot-candidate', sessionId, look),
  updateSessionCost: (sessionId, costChaos) => ipcRenderer.invoke('update-session-cost', sessionId, costChaos),
  getSessions: (params) => ipcRenderer.invoke('get-sessions', params),
  getDashboardStats: (context) => ipcRenderer.invoke('get-dashboard-stats', context),
  getFarmTypeStats: (context) => ipcRenderer.invoke('get-farm-type-stats', context),

  // Loot islemleri
  addLoot: (data) => ipcRenderer.invoke('add-loot', data),
  getRecentLoot: (params) => ipcRenderer.invoke('get-recent-loot', params),
  getAuditTrail: () => ipcRenderer.invoke('get-audit-trail'),
  exportDiagnostics: (mode) => ipcRenderer.invoke('export-diagnostics', mode),
  getBugReport: () => ipcRenderer.invoke('get-bug-report'),
  copyBugReport: (reportId) => ipcRenderer.invoke('copy-bug-report', reportId),
  openBugReportIssue: (reportId) => ipcRenderer.invoke('open-bug-report-issue', reportId),
  openPoeNinja: (request) => ipcRenderer.invoke('open-poe-ninja', request),
  getLocalDataSummary: () => ipcRenderer.invoke('get-local-data-summary'),
  openDataFolder: () => ipcRenderer.invoke('open-data-folder'),
  clearLogs: () => ipcRenderer.invoke('clear-logs'),
  getJournalStatus: () => ipcRenderer.invoke('get-journal-status'),
  startNewJournal: () => ipcRenderer.invoke('start-new-journal'),
  getInventoryReadStatus: () => ipcRenderer.invoke('get-inventory-read-status'),
  getCoachState: () => ipcRenderer.invoke('get-coach-state'),
  setCoachHidden: (hidden) => ipcRenderer.invoke('set-coach-hidden', hidden === true),
  deleteAllLocalData: () => ipcRenderer.invoke('delete-all-local-data'),

  // Stash & Prices
  syncPrices: (options) => ipcRenderer.invoke('sync-prices', options),
  getPriceStatus: () => ipcRenderer.invoke('get-price-status'),
  getProfitCurrencyRates: (options) => ipcRenderer.invoke('get-profit-currency-rates', options),
  resolveCachedIcons: (urls) => ipcRenderer.invoke('resolve-cached-icons', urls),
  takeStashSnapshot: (options) => ipcRenderer.invoke('take-stash-snapshot', options),
  calculateProfit: (beforeId, afterId) => ipcRenderer.invoke('calculate-profit', beforeId, afterId),
  calculateSessionProfitFromSnapshots: (options) => ipcRenderer.invoke('calculate-session-profit-from-snapshots', options),
  saveMapResult: (result) => ipcRenderer.invoke('save-map-result', result),
  getMapResults: () => ipcRenderer.invoke('get-map-results'),
  publishMapResults: (input) => ipcRenderer.invoke('publish-map-results', input),
  getFarmingHubRuns: (params) => ipcRenderer.invoke('get-farming-hub-runs', params),
  showMapResultOverlay: (result, options) => ipcRenderer.invoke('show-map-result-overlay', result, options),
  showStartMapPromptOverlay: (prompt, options) => ipcRenderer.invoke('show-start-map-prompt-overlay', prompt, options),
  hideStartMapPromptOverlay: () => ipcRenderer.invoke('hide-start-map-prompt-overlay'),
  setOverlayCharacter: (character) => ipcRenderer.invoke('set-overlay-character', character),
  showCharacterPromptOverlay: (prompt) => ipcRenderer.invoke('show-character-prompt-overlay', prompt),
  showRuntimeOverlayPreview: (runtimeSession) => ipcRenderer.invoke('show-runtime-overlay-preview', runtimeSession),
  toggleMapResultOverlayPin: () => ipcRenderer.invoke('toggle-map-result-overlay-pin'),
  dismissMapResultOverlay: () => ipcRenderer.invoke('dismiss-map-result-overlay'),
  getOverlayCursorPosition: () => ipcRenderer.invoke('get-overlay-cursor-position'),
  getDetectedGame: () => ipcRenderer.invoke('get-detected-game'),

  // Auth
  login: (credentials) => ipcRenderer.invoke('login', credentials),
  register: (payload) => ipcRenderer.invoke('register', payload),
  logout: () => ipcRenderer.invoke('logout'),
  getCurrentUser: () => ipcRenderer.invoke('get-current-user'),
  startPoeConnect: () => ipcRenderer.invoke('start-poe-connect'),
  completePoeConnect: (data) => ipcRenderer.invoke('complete-poe-connect', data),
  getPoeLinkStatus: () => ipcRenderer.invoke('get-poe-link-status'),
  disconnectPoeAccount: () => ipcRenderer.invoke('disconnect-poe-account'),
  startPoeLogin: () => ipcRenderer.invoke('start-poe-login'),
  connectPoeDevice: () => ipcRenderer.invoke('connect-poe-device'),
  disconnectPoeDevice: () => ipcRenderer.invoke('disconnect-poe-device'),
  getPoeDeviceCharacters: (poeVersion) => ipcRenderer.invoke('get-poe-device-characters', poeVersion),
  getPoeAuthStatus: () => ipcRenderer.invoke('get-poe-auth-status'),

  // Olay dinleyicileri
  onMapEntered: (callback) => {
    ipcRenderer.on('map-entered', (event, data) => callback(data));
  },
  onMapExited: (callback) => {
    ipcRenderer.on('map-exited', (event, data) => callback(data));
  },
  onSessionStarted: (callback) => {
    ipcRenderer.on('session-started', (event, data) => callback(data));
  },
  onSessionLootUpdated: (callback) => {
    ipcRenderer.on('session-loot-updated', (event, data) => callback(data));
  },
  onSessionCostUpdated: (callback) => {
    ipcRenderer.on('session-cost-updated', (event, data) => callback(data));
  },
  onInventoryReadStatus: (callback) => {
    ipcRenderer.on('inventory-read-status', (event, data) => callback(data));
  },
  onCoachState: (callback) => {
    ipcRenderer.on('coach-state', (event, data) => callback(data));
  },
  onSessionEnded: (callback) => {
    ipcRenderer.on('session-ended', (event, data) => callback(data));
  },
  onLootAdded: (callback) => {
    ipcRenderer.on('loot-added', (event, data) => callback(data));
  },
  onAuditTrailUpdated: (callback) => {
    ipcRenderer.on('audit-trail-updated', (event, data) => callback(data));
  },
  onNavigate: (callback) => {
    ipcRenderer.on('navigate', (event, page) => callback(page));
  },
  onTrayAction: (callback) => {
    ipcRenderer.on('tray-action', (event, action) => callback(action));
  },
  onStashSnapshotTaken: (callback) => {
    ipcRenderer.on('stash-snapshot-taken', (event, data) => callback(data));
  },
  onProfitCalculated: (callback) => {
    ipcRenderer.on('profit-calculated', (event, data) => callback(data));
  },
  onPricesUpdated: (callback) => {
    ipcRenderer.on('prices-updated', (event, data) => callback(data));
  },
  onGameVersionChanged: (callback) => {
    ipcRenderer.on('game-version-changed', (event, data) => callback(data));
  },
  onGameClosed: (callback) => {
    ipcRenderer.on('game-closed', (event, data) => callback(data));
  },
  onGameSessionEntered: (callback) => {
    ipcRenderer.on('game-session-entered', (event, data) => callback(data));
  },
  onGameSessionLeft: (callback) => {
    ipcRenderer.on('game-session-left', (event, data) => callback(data));
  },
  onCharacterLogLine: (callback) => {
    ipcRenderer.on('character-log-line', (event, data) => callback(data));
  },
  onAppUpdateStateChanged: (callback) => {
    ipcRenderer.on('app-update-state-changed', (event, data) => callback(data));
  },
  onStartMapPromptOverlayResult: (callback) => {
    const listener = (event, data) => callback(data);
    ipcRenderer.on('start-map-prompt-overlay-result', listener);
    return () => ipcRenderer.removeListener('start-map-prompt-overlay-result', listener);
  },
  onStartMapPromptOverlayEngaged: (callback) => {
    ipcRenderer.on('start-map-prompt-overlay-engaged', () => callback());
  },
  onCharacterPromptOverlayResult: (callback) => {
    ipcRenderer.on('character-prompt-overlay-result', (event, data) => callback(data));
  },

  // Dinleyicileri temizle (sadece izin verilen kanallar)
  removeAllListeners: (channel) => {
    const ALLOWED_CHANNELS = [
      'map-entered', 'map-exited', 'session-started', 'session-ended', 'session-loot-updated',
      'session-cost-updated', 'loot-added', 'inventory-read-status', 'coach-state',
      'audit-trail-updated', 'navigate', 'tray-action', 'stash-snapshot-taken',
      'profit-calculated', 'prices-updated', 'game-version-changed', 'game-closed',
      'game-session-entered', 'game-session-left', 'character-log-line',
      'app-update-state-changed',
      'start-map-prompt-overlay-result', 'start-map-prompt-overlay-engaged', 'character-prompt-overlay-result'
    ];
    if (channel && ALLOWED_CHANNELS.includes(channel)) {
      ipcRenderer.removeAllListeners(channel);
    }
  }
});
