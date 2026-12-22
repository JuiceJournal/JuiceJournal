/**
 * Juice Journal - Desktop App
 * Electron main process
 *
 * Features:
 * - System tray integration
 * - Global hotkey support (F9)
 * - PoE Client.txt log monitoring
 * - Counting loot from your inventory after a map
 */

const { app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, dialog, screen, shell, nativeImage, safeStorage, clipboard } = require('electron');
const { autoUpdater } = require('electron-updater');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { fileURLToPath, pathToFileURL } = require('url');
const { execFile } = require('child_process');
const Store = require('electron-store');

// Module imports
const LogParser = require('./src/modules/logParser');
const APIClient = require('./src/modules/apiClient');
const PoeApiClient = require('./src/modules/poeApiClient');
const PriceService = require('./src/modules/priceService');
const PriceSnapshotStore = require('./src/modules/priceSnapshotStore');
const { IconCache } = require('./src/modules/iconCache');
const { IconConverter } = require('./src/modules/iconConverter');
const StashAnalyzer = require('./src/modules/stashAnalyzer');
const GameDetector = require('./src/modules/gameDetector');
const win32Probe = require('./src/modules/win32Probe');
const InventoryWatcher = require('./src/modules/inventoryWatcher');
const { createInventoryReadWorker } = require('./src/modules/inventoryReadWorker');
const { readCharacterInventory } = require('./src/modules/characterInventoryRead');
const { POE2_ESSENCE_ART } = require('./src/modules/essenceArt');
const { COARSE_SIZE: INVENTORY_COARSE_SIZE, FINE_ART_SIZE: INVENTORY_FINE_ART_SIZE, isSameSample: isSameInventorySample } = require('./src/modules/inventoryVision');
const { createLearnedArtStore } = require('./src/modules/learnedArtStore');
const {
  createRuntimeSessionState,
  applyRuntimeEvent,
  clearRuntimeSessionState,
  cloneRuntimeSessionState
} = require('./src/modules/runtimeSessionModel');
const { appendMapResult, getTopLootOutputs, normalizeMapResultForLedger } = require('./src/modules/mapResultStoreModel');
const localJournal = require('./src/modules/localJournalModel');
const {
  deriveMapResultOverlayState,
  getMapResultCardHeight,
  getValuableDropChaos,
  normalizeDropAlertDivine
} = require('./src/modules/mapResultOverlayModel');
const { buildFarmPublishPayload } = require('./src/modules/farmPublishPayloadModel');
const { deriveOverlayState } = require('./src/modules/overlayStateModel');
const { deriveCoach, COACH_OVERLAY_MESSAGES } = require('./src/modules/coachModel');
const {
  listFarmTypes,
  getFarmTypeById,
  isCustomFarmTypeId,
  normalizeCustomFarmTypes,
  createCustomFarmType,
  updateCustomFarmType,
  deleteCustomFarmType,
  CUSTOM_FARM_TYPE_LABEL_MAX_LENGTH
} = require('./src/modules/farmTypeModel');
const {
  DEFAULT_SCAN_HOTKEY,
  DEFAULT_STASH_SCAN_HOTKEY,
  formatAcceleratorForDisplay,
  shouldEnableScanHotkeys,
  validateHotkeys
} = require('./src/modules/hotkeyModel');
const {
  getAppUpdateSupportState,
  createAppUpdateState
} = require('./src/modules/appUpdateModel');
const { createAppUpdateFlow } = require('./src/modules/appUpdateFlow');
const bugReportModel = require('./src/modules/bugReportModel');
const poeNinjaLinks = require('./src/modules/poeNinjaLinks');
const DEFAULT_POE_LOG_PATH = GameDetector.DEFAULT_POE_LOG_PATH;

const APP_NAME = 'Juice Journal';
const APP_ID = 'JuiceJournal.Desktop';
// A run that is not installed (npm run dev, the e2e tests) has its own id. A process's first toast makes Electron write
// a Start Menu shortcut to the running exe under the process's id; one to a dev electron.exe under the installed app's
// id would take over its name and icon in the taskbar and in notifications.
const DEV_APP_ID = `${APP_ID}.Dev`;
// Same as the apiUrl store default below; any other address is a custom server.
const DEFAULT_API_URL = 'http://localhost:3001';
const MAP_RESULT_OVERLAY_DURATION_MS = 10_000;
const INVENTORY_POLL_MS = 1_000;
// GGG saves a character as it changes area; the read after a map waits this long for that to be done.
const POE1_SETTLE_DELAY_MS = 1_500;
// An answer later than this is not the inventory the map left behind any more.
const POE1_SETTLE_DEADLINE_MS = 8_000;
const INVENTORY_READING_CARD_MS = 1_200;
const INVENTORY_STATUS_CARD_MS = 4_000;
// The hint to open the inventory once waits for a calm hideout, then stays up long enough to be read and acted on.
const INVENTORY_FIRST_READ_CARD_MS = 20_000;
const FIRST_READ_NUDGE_DEBOUNCE_MS = 3_000;
const COACH_TICK_MS = 1_000;
// Inventory loot waits this long for poe.ninja prices; loot without a price counts as 0.
const SESSION_PRICES_WAIT_MS = 5_000;
const SESSION_PRICES_RETRY_MS = 5 * 60_000;
// A run moved to another league is priced from a kept list only while a sync would still keep that full list over a
// quick one (see PriceSnapshotStore).
const KEPT_FULL_LIST_STANDS_MS = PriceSnapshotStore.FULL_LIST_STANDS_MS;
// Settings > Data's Delete everything waits this long for each browser data clear; longer counts as a failed step.
const BROWSER_DATA_CLEAR_TIMEOUT_MS = 15_000;
// Delete everything tries each folder this often, this far apart. rm's own retries repeat at every folder level, so a
// file held open deep down would keep the dialog busy for minutes.
const DELETE_ALL_FOLDER_ATTEMPTS = 3;
const DELETE_ALL_FOLDER_RETRY_MS = 250;
const CHARACTER_PROMPT_OVERLAY_DURATION_MS = 8_000;
// A client in another language writes no "You have entered" line, so the prompt shows this long after the area loads.
const CHARACTER_PROMPT_LOAD_FALLBACK_MS = 10_000;
// A prompt not shown this long after Play belongs to no area any more and is dropped.
const CHARACTER_PROMPT_QUEUE_MS = 60_000;
// The renderer answers an unanswered start prompt itself by starting the map; if it never does (it reloaded), main
// hides the prompt this long after its countdown ended, so "starts in 0s" cannot stay on screen.
const START_MAP_PROMPT_OVERLAY_GRACE_MS = 3_000;
const OVERLAY_CLICKABLE_MODES = new Set(['start-map-prompt', 'map-result', 'character-prompt']);
const MAX_AUDIT_TRAIL_ENTRIES = 200;
const FARM_TYPE_COST_UNITS = ['chaos', 'divine'];
const MAX_FARM_TYPE_COST_AMOUNT = 10_000;
// Local error log (logs/errors.jsonl). A trim keeps at most 50 lines and half the cap, so it rarely runs.
const ERROR_LOG_MAX_BYTES = 128 * 1024;
const ERROR_LOG_KEEP_LINES = 50;
// The same message is written at most once per window; repeats in between are only counted.
const ERROR_DEDUPE_WINDOW_MS = 10 * 60_000;
const ERROR_DEDUPE_MAX_KEYS = 200;
// poePaths: every Client.txt path seen in this run. poePath switches between the PoE1 and PoE2 folders, and
// lines logged under either one must stay redacted.
// disabled: true while Settings > Data deletes the file, so nothing writes it back meanwhile.
const errorLogState = { writing: false, disabled: false, recent: new Map(), poePaths: new Set(), redactionTargets: [] };
const WINDOWS_APP_ICON_PATH = path.join(__dirname, 'src', 'assets', 'icon.ico');
const APP_ICON_PATH = process.platform === 'win32'
  ? WINDOWS_APP_ICON_PATH
  : path.join(__dirname, 'src', 'assets', 'icon.png');
const TRUSTED_RENDERER_FILES = Object.freeze({
  main: 'index.html',
  overlay: 'overlay.html'
});
const IPC_RENDERER_SCOPES = Object.freeze({
  'toggle-map-result-overlay-pin': ['main', 'overlay'],
  'dismiss-map-result-overlay': ['main', 'overlay'],
  'engage-map-result-overlay-note': ['overlay'],
  'release-map-result-overlay-note': ['overlay'],
  'save-map-result-overlay-note': ['overlay'],
  'get-overlay-cursor-position': ['main', 'overlay'],
  'confirm-start-map-prompt-overlay': ['overlay'],
  'cancel-start-map-prompt-overlay': ['overlay'],
  'engage-start-map-prompt-overlay': ['overlay'],
  'release-start-map-prompt-keyboard': ['overlay'],
  'choose-character-prompt-overlay': ['overlay'],
  'get-cached-icon': ['overlay']
});
let validatedIpcHandleInstalled = false;

function applyWindowsAppIdentity() {
  if (process.platform === 'win32') {
    app.setAppUserModelId(app.isPackaged ? APP_ID : DEV_APP_ID);
  }

  app.setName(APP_NAME);
}

applyWindowsAppIdentity();

// One app per profile folder. A second launch, such as another click on the shortcut, exits here, before it reads or
// writes any settings, and the running app comes to the front instead (see handleSecondInstance). The lock belongs to
// the userData folder, so e2e runs, each with a folder of its own, never meet the player's app.
if (!app.requestSingleInstanceLock()) {
  process.exit(0);
}

const MAIN_PROCESS_TRANSLATIONS = {
  tr: {
    trayStillRunning: 'Uygulama sistem tepsisinde çalışmaya devam ediyor.',
    trayHide: 'Pencereyi Gizle',
    trayOpen: 'Ana Pencereyi Aç',
    trayDashboard: 'Dashboard',
    traySessions: "Session'lar",
    trayCurrency: 'Currency',
    traySettings: 'Ayarlar',
    trayNewSession: 'Yeni Map Başlat',
    trayQuit: 'Çıkış',
    notificationAutoSession: 'Otomatik Session',
    notificationTryAgain: 'Juice Journal uygulamasını aç ve tekrar dene.',
    sessionStartFailed: 'Map başlatılamadı',
    sessionEndFailed: 'Map bitirilemedi',
    journalUnreadableBody: 'Günlüğün okunamadı. Ne yapacağını görmek için Juice Journal uygulamasını aç.',
    mapProfitBody: 'Kazanç {value}c',
    valuableDropBody: 'Değerli drop: {name}',
    mapLossBody: 'Zarar {value}c',
    mapNoLootBody: 'Loot sayılmadı',
    mapLootUnreadBody: 'Bazı yeni eşyalar okunamadı; run detayından ekleyebilirsin',
    inventoryStatusTitle: 'Envanter',
    inventoryStatus_firstRead: 'Envanterini bir kez aç. I tuşuna bas, sonraki map sayılsın.',
    inventoryStatus_reading: 'Envanter okunuyor...',
    inventoryStatus_saved: 'Envanter okundu. Haritaya hazırsın.',
    inventoryStatus_savedApi: 'Envanter okundu. Bu map sayılacak.',
    inventoryStatus_apiFailed: 'Envanter okunamadı. Bu map sayılmayacak.',
    inventoryStatus_apiNotLinked: "Path of Exile bağlı değil. Loot sayılsın diye Ayarlar'dan bağla.",
    inventoryStatus_noGain: 'Yeni loot bulunamadı.',
    inventoryStatus_noBaseline: 'Bu map sayılamadı. Sonraki map sayılacak.',
    inventoryStatus_notOpen: 'Önce envanterini aç.',
    inventoryStatus_covered: 'İtemlerin üstü kapalı. Fareyi çek ve tekrar dene.',
    inventoryStatus_inMap: 'Loot map bitince sayılır.',
    inventoryStatus_unsupported: 'Bu oyunda henüz yok. Envanter okuma şimdilik PoE 2 için.',
    inventoryStatus_notReady: 'Fiyatlar yükleniyor. Birazdan tekrar dene.',
    inventoryStatus_failed: 'Envanter okunamadı. Tekrar dene.',
    inventoryStatus_hotkeyTaken: '{key} alınamadı. Başka bir uygulama tutuyor; Ayarlar\'da "Kısayollar" altından başka bir tuş seç.',
    inventoryStatus_resolution: 'Bu çözünürlükte çalışmıyor. Envanter okuma şimdilik 1080-1440 piksel yüksekliğinde pencere ister.',
    inventoryStatus_saveFailed: 'Bu mapin lootu kaydedilemedi.',
    mapDuration: '{minutes}dk {seconds}sn',
    mapDurationSeconds: '{seconds}sn',
    autoSessionBody: '{mapName} mapi başlatıldı',
    promptStart: 'Başlat',
    promptCancel: 'İptal',
    promptTitle: 'Yeni Map Session',
    promptMessage: 'Map adsız başlatılsın mı?',
    promptDetail: "Bilinmeyen Map olarak listelenir. Ad vermek için map'i Dashboard'dan başlat.",
    promptEndConfirm: 'Bitir ve başlat',
    promptEndMessage: '{mapName} bitirilip yeni map başlatılsın mı?',
    promptEndDetail: "Sonucunda yalnızca envanterinden okunan loot sayılır. Yeni map Bilinmeyen Map olarak listelenir. Ad vermek için map'i Dashboard'dan başlat.",
    unknownMap: 'Bilinmeyen Map',
    auditLogin: 'Yerel kullanıcı girişi başarılı',
    auditLogout: 'Kullanıcı çıkış yaptı',
    auditSessionStarted: '{mapName} session başlatıldı',
    auditSessionQueued: '{mapName} session senkron kuyruğuna alındı',
    auditSessionEnded: '{mapName} session tamamlandı',
    auditSessionEndQueued: '{mapName} session bitişi senkron kuyruğuna alındı',
    auditLootQueued: '{count} loot senkron kuyruğuna alındı',
    auditPendingSyncFlushed: 'Bekleyen senkron işlemleri denendi. Session: {sessions}, Loot: {loot}',
    auditDiagnosticsExported: 'Diagnostik dosyası dışa aktarıldı',
    stashSnapshotTaken: 'Stash görüntüsü alındı ({count} item)',
    stashSnapshotFailed: 'Stash görüntüsü alınamadı',
    pricesSynced: 'Fiyatlar güncellendi ({count} item)',
    pricesSyncFailed: 'Fiyat güncelleme başarısız',
    poeNotLinked: "PoE hesabı bağlı değil. Ayarlar'dan bağlayabilirsiniz.",
    profitCalculated: 'Kâr hesaplandı: {value}c',
    gameClosed: '{game} kapatıldı',
    poeNoAccountId: 'Path of Exile hesap kimliğini göndermedi.',
    poeDifferentAccount: 'Bu farklı bir Path of Exile hesabı. Hesap değiştirmek için çıkış yap.',
    dataClearLogsTitle: 'Logları temizle',
    dataClearLogsMessage: 'Etkinlik günlüğü ve hata logu temizlensin mi?',
    dataClearLogsDetail: 'Bu bilgisayarda silinirler ve geri alınamaz. Oturumların, lootun, map sonuçların ve ayarların kalır. Dışa aktardığın diagnostik dosyaları ve kopyaladığın raporlar değişmez.',
    dataClearLogsConfirm: 'Temizle',
    dataNewJournalTitle: 'Yeni günlük başlat',
    dataNewJournalMessage: 'Yeni ve boş bir günlük başlatılsın mı?',
    dataNewJournalDetail: 'Günlük dosyan okunamıyor. Veri klasöründe journal.broken-<tarih>-<saat>.json olarak saklanır; hiçbir şey silinmez. İçindeki session ve lootlar uygulamada görünmez; kayıtlı map sonuçların kalır.',
    dataNewJournalConfirm: 'Yeni günlük başlat',
    onlineSendTitle: 'Online özellikleri kullan',
    onlineSendMessage: '{server} adresine veri gönderilsin mi?',
    onlineSendDetail: 'Giriş bilgilerin ve paylaşmayı seçtiğin farm run ve stash snapshot kayıtların bu sunucuya gider. Sunucuyu sen çalıştırıyorsan ya da ona güveniyorsan devam et. Online özellikleri Ayarlar bölümünden tekrar kapatabilirsin.',
    onlineSendConfirm: 'İzin ver',
  },
  en: {
    trayStillRunning: 'The app is still running in the system tray.',
    trayHide: 'Hide Window',
    trayOpen: 'Open Window',
    trayDashboard: 'Dashboard',
    traySessions: 'Sessions',
    trayCurrency: 'Currency',
    traySettings: 'Settings',
    trayNewSession: 'Start New Map',
    trayQuit: 'Quit',
    notificationAutoSession: 'Auto Session',
    notificationTryAgain: 'Open Juice Journal and try again.',
    sessionStartFailed: 'Could not start the map',
    sessionEndFailed: 'Could not end the map',
    journalUnreadableBody: 'Your journal could not be read. Open Juice Journal for the next steps.',
    mapProfitBody: 'Profit {value}c',
    valuableDropBody: 'Valuable drop: {name}',
    mapLossBody: 'Loss {value}c',
    mapNoLootBody: 'No loot counted',
    mapLootUnreadBody: 'Some new items could not be read; add them in the run detail',
    inventoryStatusTitle: 'Inventory',
    inventoryStatus_firstRead: 'Open your inventory once. Press I, so your next map counts.',
    inventoryStatus_reading: 'Reading your inventory...',
    inventoryStatus_saved: 'Inventory read. You are ready for the map.',
    inventoryStatus_savedApi: 'Inventory read. This map will be counted.',
    inventoryStatus_apiFailed: 'Inventory not read. This map will not be counted.',
    inventoryStatus_apiNotLinked: 'Path of Exile not connected. Connect it in Settings to count loot.',
    inventoryStatus_noGain: 'No new loot found.',
    inventoryStatus_noBaseline: 'This map was not counted. The next one will be.',
    inventoryStatus_notOpen: 'Open your inventory first.',
    inventoryStatus_covered: 'Your items are covered. Move the mouse away and try again.',
    inventoryStatus_inMap: 'Loot counts when the map ends.',
    inventoryStatus_unsupported: 'Not available in this game. Inventory reading is PoE 2 only for now.',
    inventoryStatus_notReady: 'Prices are loading. Try again shortly.',
    inventoryStatus_failed: 'Could not read your inventory. Try again.',
    inventoryStatus_hotkeyTaken: '{key} is taken. Another app holds it; pick another key in Settings, under Hotkeys.',
    inventoryStatus_resolution: 'Not available at this resolution. Inventory reading needs a game window 1080 to 1440 pixels tall for now.',
    inventoryStatus_saveFailed: 'Could not save the loot of this map.',
    mapDuration: '{minutes}m {seconds}s',
    mapDurationSeconds: '{seconds}s',
    autoSessionBody: '{mapName} map started',
    promptStart: 'Start',
    promptCancel: 'Cancel',
    promptTitle: 'New Map Session',
    promptMessage: 'Start this map without a name?',
    promptDetail: 'It is listed as Unknown Map. To name a map, start it from the Dashboard.',
    promptEndConfirm: 'End and start',
    promptEndMessage: 'End {mapName} and start a new map?',
    promptEndDetail: 'Its result counts only the loot read from your inventory. The new map is listed as Unknown Map. To name a map, start it from the Dashboard.',
    unknownMap: 'Unknown Map',
    auditLogin: 'Local user login succeeded',
    auditLogout: 'User logged out',
    auditSessionStarted: '{mapName} session started',
    auditSessionQueued: '{mapName} session queued for sync',
    auditSessionEnded: '{mapName} session completed',
    auditSessionEndQueued: '{mapName} session end queued for sync',
    auditLootQueued: '{count} loot actions queued for sync',
    auditPendingSyncFlushed: 'Pending sync processed. Sessions: {sessions}, Loot: {loot}',
    auditDiagnosticsExported: 'Diagnostics file exported',
    stashSnapshotTaken: 'Stash snapshot taken ({count} items)',
    stashSnapshotFailed: 'Failed to take stash snapshot',
    pricesSynced: 'Prices updated ({count} items)',
    pricesSyncFailed: 'Price sync failed',
    poeNotLinked: 'PoE account not linked. Connect it in Settings.',
    profitCalculated: 'Profit calculated: {value}c',
    gameClosed: '{game} closed',
    poeNoAccountId: 'Path of Exile did not return an account id.',
    poeDifferentAccount: 'That is a different Path of Exile account. Sign out to switch accounts.',
    dataClearLogsTitle: 'Clear logs',
    dataClearLogsMessage: 'Clear the activity log and the error log?',
    dataClearLogsDetail: 'This deletes them on this PC and cannot be undone. Your sessions, loot, map results and settings stay. Diagnostics files you exported and reports you copied are not changed.',
    dataClearLogsConfirm: 'Clear',
    dataNewJournalTitle: 'Start a new journal',
    dataNewJournalMessage: 'Start a new, empty journal?',
    dataNewJournalDetail: 'Your journal file cannot be read. It is kept in the data folder as journal.broken-<date>-<time>.json; nothing is deleted. The sessions and loot in it do not show in the app; saved map results stay.',
    dataNewJournalConfirm: 'Start new journal',
    onlineSendTitle: 'Use online features',
    onlineSendMessage: 'Send data to {server}?',
    onlineSendDetail: 'Your sign-in details, and the farm runs and stash snapshots you choose to share, go to this server. Continue only if you run it yourself or trust it. You can turn online features off again in Settings.',
    onlineSendConfirm: 'Allow'
  }
};

// Store configuration
const store = new Store({
  defaults: {
    apiUrl: 'http://localhost:3001',
    onlineEnabled: false,
    authToken: null,
    authTokenEncrypted: null,
    poePath: DEFAULT_POE_LOG_PATH,
    autoStartSession: true,
    notifications: true,
    language: 'en',
    soundNotifications: false,
    dropAlertDivine: 1,
    poeVersion: 'poe1',
    scanHotkey: DEFAULT_SCAN_HOTKEY,
    stashScanHotkey: DEFAULT_STASH_SCAN_HOTKEY,
    overlayEnabled: false,
    inventoryReadEnabled: true,
    currentUserId: null,
    localProfiles: {},
    activeProfileId: null,
    activeFarmTypeId: null,
    auditTrail: [],
    poeOAuthTokens: null
  },
});

// conf reads and parses the whole settings file on every read, and the app asks who is signed in and whether inventory
// reading is on every second it is open. The parsed settings stand while the file keeps its size and time, as the parsed
// journal does, so an edit from outside is read again. One object serves every caller: nothing may change what it gets
// from here.
function loadParsedSettings() {
  let stats = null;
  try {
    stats = fs.statSync(store.path);
  } catch {
    // A missing or locked file: conf answers for it below.
  }
  const parsed = store.parsedSettings;
  if (stats && parsed && parsed.mtimeMs === stats.mtimeMs && parsed.size === stats.size) {
    return parsed.settings;
  }
  const settings = store.store;
  store.parsedSettings = stats ? { mtimeMs: stats.mtimeMs, size: stats.size, settings } : null;
  return settings;
}

// One setting for a path that runs every second. Everything else asks the store, which hands out a copy of its own.
function readParsedSetting(key) {
  return loadParsedSettings()[key];
}

// A write of this app drops the parsed settings. The file's time alone would not always tell: Windows stamps files by a
// clock that may tick only every 15 ms or so, so two writes can leave one time, and one size.
function watchSettingsWrites() {
  store.events.on('change', () => {
    store.parsedSettings = null;
  });
}

watchSettingsWrites();

// From here on, the startup migrations included, errors go to logs/errors.jsonl.
installErrorCapture();

// Migrate old 'tr' default to 'en' (one-time)
function migrateLanguageSetting() {
  if (store.get('_langMigrated')) {
    return;
  }

  const savedLanguage = store.get('language');
  if (typeof savedLanguage !== 'string' || !savedLanguage.trim()) {
    store.set('language', 'en');
  }

  store.set('_langMigrated', true);
}

migrateLanguageSetting();

// The character cache used to be one entry for the whole machine. It moves to the profile of the account it was
// saved for; without one it is dropped and fills again at the next character fetch.
function migrateSharedAccountStateCache() {
  const sharedCache = store.get('lastKnownAccountState');
  if (sharedCache === undefined) {
    return;
  }

  const accountName = sharedCache?.accountName;
  const owner = accountName
    ? Object.values(store.get('localProfiles') || {}).find((profile) => profile.accountName === accountName)
    : null;
  const ownerKey = owner ? getAccountStateStoreKey(owner.id) : null;
  if (ownerKey && store.get(ownerKey) === undefined) {
    store.set(ownerKey, sharedCache);
  }
  store.delete('lastKnownAccountState');
}

migrateSharedAccountStateCache();

// Older versions queued sessions and loot for the server while it was unreachable. Sessions and loot live in the
// local journal now, so whatever such a version left in the queue is removed.
function removeLegacySyncQueue() {
  ['pendingSessionActions', 'pendingLootActions', 'queuedCurrentSession']
    .filter((key) => store.get(key) !== undefined)
    .forEach((key) => store.delete(key));
}

removeLegacySyncQueue();

function normalizePoeVersion(version) {
  return version === 'poe1' || version === 'poe2' ? version : null;
}

function getLeagueKeyForVersion(version) {
  return version === 'poe2' ? 'defaultLeaguePoe2' : 'defaultLeaguePoe1';
}

function getLegacyDefaultLeagueForVersion(version, readSetting = (key) => store.get(key)) {
  const legacyLeague = readSetting('defaultLeague');
  if (typeof legacyLeague !== 'string' || !legacyLeague.trim()) {
    return null;
  }

  const legacyVersion = normalizePoeVersion(readSetting('lastDetectedPoeVersion'))
    || normalizePoeVersion(readSetting('poeVersion'))
    || 'poe1';

  return legacyVersion === version ? legacyLeague.trim() : null;
}

function migrateLegacyDefaultLeagueSetting() {
  const targetVersion = normalizePoeVersion(store.get('lastDetectedPoeVersion'))
    || normalizePoeVersion(store.get('poeVersion'))
    || 'poe1';
  const legacyLeague = getLegacyDefaultLeagueForVersion(targetVersion);
  if (!legacyLeague) {
    return;
  }

  const targetKey = getLeagueKeyForVersion(targetVersion);
  const storedLeague = store.get(targetKey);
  if (typeof storedLeague === 'string' && storedLeague.trim()) {
    return;
  }

  store.set(targetKey, legacyLeague);
}

migrateLegacyDefaultLeagueSetting();

// Older versions left the Settings game alone when another game was played. Once, it moves to the last game played,
// so the app agrees before that game starts again; a Settings choice made later stays.
function migrateSettingsGameToLastDetected() {
  if (store.get('_settingsGameMigrated')) {
    return;
  }

  const lastDetectedVersion = normalizePoeVersion(store.get('lastDetectedPoeVersion'));
  if (lastDetectedVersion && lastDetectedVersion !== store.get('poeVersion')) {
    store.set('poeVersion', lastDetectedVersion);
  }

  store.set('_settingsGameMigrated', true);
}

migrateSettingsGameToLastDetected();

// Global state
let mainWindow = null;
let tray = null;
let logParser = null;
let apiClient = null;
let poeApiClient = null;
let priceService = null;
let priceSnapshots = null;
// The league moves of runs, one after another (see moveSessionLeague).
let leagueMoveQueue = Promise.resolve();
// Run id -> the Divine and Mirror rates of the league a finished run was moved to before the window saved its result.
// An entry goes once that result is saved with it.
const movedRunRates = new Map();
// Per game, the promise of a lowercase item name -> art index over the newest kept price list. A new kept list drops it.
const itemIconIndexes = { poe1: null, poe2: null };
let iconCache = null;
let stashAnalyzer = null;
let gameDetector = null;
let currentSession = null;
let sessionPrices = null;
let journalStore = null;
// The profile whose journal.json was last found unreadable; readJournal logs that once per finding, not on every read.
let unreadableJournalProfileId = null;
// The bug report the user last saw. Copy and the issue button use exactly this text, and only with its id.
let bugReport = null;
// Settings > Data runs one data action at a time; a second call is told it is busy instead of opening a second dialog.
let dataActionRunning = false;
// The folder walk in progress; a summary asked for meanwhile gets its answer instead of walking again.
let localDataSummaryLoad = null;
let runtimeSessionState = createRuntimeSessionState();
let overlayWindow = null;
let overlayWindowIgnoresMouse = null;
let overlayCharacterState = null;
let overlayRuntimeState = null;
let overlayMapResultState = null;
let overlayInventoryStatus = null;
let overlayInventoryStatusTimer = null;
// The first-read hint: the character it is being timed for, when it was first reported and last reported, and the
// characters it has been shown for in this run.
let firstReadNudge = { characterKey: null, firstAt: 0, lastAt: 0 };
const firstReadNudgeShown = new Set();
// Profile and character pairs whose read since the last map entered was already told on the overlay.
const inventoryReadAnnounced = new Set();
let inventoryWatcher = null;
// Reads the inventory off the main thread (inventoryReadWorker.js).
let inventoryReader = null;
// The first-map steps as last told to the window and the overlay, and the timer that keeps them current.
let coachState = null;
let coachTimer = null;
// Whether this run already said, in the game, that the window is at a size reading does not work on.
let coachResolutionTold = false;
// What the last inventory read came to, for the Dashboard's status line. Kept per profile, in memory only.
let inventoryReadStatus = { kind: 'none', at: null, profileId: null };
// True while the game window is a size reading has not been checked on. Kept apart from the last read, which it
// covers until the window fits again.
let inventoryReadBlocked = false;
let lastInventoryTickAt = 0;
let overlayStartMapPromptState = null;
// The start card holds the keyboard only while the player types a cost in it.
let overlayKeyboardLent = false;
// Whether the game had the keyboard when the cost box took it, so it gets it back.
let overlayKeyboardReturnsToGame = false;
let overlayCharacterPromptState = null;
let overlayCharacterPromptTimer = null;
// The prompt asked for at Play, until the game is in the world (see queueCharacterPromptOverlay).
let pendingCharacterPrompt = null;
let pendingCharacterPromptTimer = null;
let overlayMapResultDismissTimer = null;
let poeAuthServer = null;
let trayHintShown = false;
const SCAN_HOTKEY_GATE_INTERVAL_MS = 500;
let scanHotkeyGateInterval = null;
let scanHotkeysActive = false;
const reportedTakenHotkeys = new Set();
let appUpdateState = null;
let appUpdateInitialized = false;
let appUpdateFlow = null;

// English and Turkish are written above; each other language's file carries its main-process strings too.
for (const code of ['de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'ja', 'ko', 'zh-CN', 'zh-TW']) {
  MAIN_PROCESS_TRANSLATIONS[code] = require(`./src/modules/locales/${code}.js`).main;
}

function getLanguage() {
  const lang = store.get('language');
  return Object.prototype.hasOwnProperty.call(MAIN_PROCESS_TRANSLATIONS, lang) ? lang : 'en';
}

function t(key, values = {}) {
  const language = getLanguage();
  const dictionary = MAIN_PROCESS_TRANSLATIONS[language] || MAIN_PROCESS_TRANSLATIONS.en;
  const fallback = MAIN_PROCESS_TRANSLATIONS.en[key] || key;
  const template = dictionary[key] || fallback;
  return template.replace(/\{(\w+)\}/g, (match, token) => {
    if (Object.prototype.hasOwnProperty.call(values, token)) {
      return String(values[token]);
    }
    return match;
  });
}

function normalizeErrorMessage(error, fallback = 'Unexpected error') {
  if (!error) return fallback;
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (error instanceof Error && error.message?.trim()) return error.message.trim();
  if (typeof error.message === 'string' && error.message.trim() && error.message !== '[object Object]') {
    return error.message.trim();
  }
  if (typeof error.error === 'string' && error.error.trim()) return error.error.trim();
  if (typeof error.data?.error === 'string' && error.data.error.trim()) return error.data.error.trim();
  return fallback;
}

function toRendererError(error, fallback) {
  return new Error(normalizeErrorMessage(error, fallback));
}

const APP_RELEASES_URL = 'https://github.com/JuiceJournal/JuiceJournal/releases/latest';

function broadcastAppUpdateState() {
  if (!mainWindow?.webContents || !appUpdateState) {
    return;
  }

  mainWindow.webContents.send('app-update-state-changed', { ...appUpdateState });
}

function initializeAppUpdater() {
  if (appUpdateInitialized) {
    return appUpdateState;
  }

  appUpdateState = createAppUpdateState({
    currentVersion: app.getVersion(),
    isPackaged: app.isPackaged,
    platform: process.platform
  });

  if (!appUpdateState.enabled) {
    appUpdateInitialized = true;
    return appUpdateState;
  }

  // IMPORTANT: runtime update checks only work after the release pipeline
  // publishes installer artifacts together with latest.yml metadata to
  // GitHub Releases. Keep this in sync with the release workflow.
  appUpdateFlow = createAppUpdateFlow({
    updater: autoUpdater,
    state: appUpdateState,
    onChange: broadcastAppUpdateState,
    normalizeError: (error) => normalizeErrorMessage(error, 'Failed to check for updates'),
    pendingInstall: {
      read: () => store.get('pendingUpdateVersion'),
      write: (version) => store.set('pendingUpdateVersion', version),
      clear: () => store.delete('pendingUpdateVersion')
    }
  });

  appUpdateInitialized = true;
  return appUpdateState;
}

// ─── URL validation for SSRF prevention ───────────────────────────────

const LOCAL_API_PORTS = new Set([80, 443, 3000, 3001]);

function normalizeHostname(hostname) {
  return String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
}

function getUrlPort(url) {
  if (url.port) {
    return parseInt(url.port, 10);
  }
  return url.protocol === 'https:' ? 443 : 80;
}

function isLoopbackHost(hostname) {
  const normalized = normalizeHostname(hostname);
  return normalized === 'localhost'
    || normalized === '::1'
    || normalized === '0:0:0:0:0:0:0:1'
    || normalized === '127.0.0.1'
    // Only as an address: a public name can start with 127. too.
    || (net.isIP(normalized) === 4 && normalized.startsWith('127.'));
}

function isPrivateOrReservedIp(hostname) {
  const normalized = normalizeHostname(hostname);
  const version = net.isIP(normalized);

  if (version === 4) {
    const parts = normalized.split('.').map((part) => Number(part));
    const [a, b] = parts;
    return a === 0
      || a === 10
      || a === 127
      || a === 169 && b === 254
      || a === 172 && b >= 16 && b <= 31
      || a === 192 && b === 168
      || a >= 224;
  }

  if (version === 6) {
    if (normalized === '::1' || normalized === '0:0:0:0:0:0:0:1') {
      return true;
    }
    if (normalized.startsWith('fc') || normalized.startsWith('fd') || normalized.startsWith('fe80')) {
      return true;
    }
    // A zero prefix means a reserved range, IPv4-mapped addresses included. URL writes those in hex, such as ::ffff:a00:1.
    if (normalized.startsWith('::')) {
      return true;
    }
  }

  return false;
}

function isValidApiUrl(urlString) {
  if (!urlString || typeof urlString !== 'string') return false;
  try {
    const url = new URL(urlString.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (url.username || url.password) return false;

    const hostname = normalizeHostname(url.hostname);
    const port = getUrlPort(url);
    if (isLoopbackHost(hostname)) {
      return LOCAL_API_PORTS.has(port);
    }

    if (isPrivateOrReservedIp(hostname)) {
      return false;
    }

    // A public address carries the password and the session cookie.
    return url.protocol === 'https:';
  } catch {
    return false;
  }
}

// Client.txt must be a .txt file on a drive letter. A UNC, \\?\ or \\.\ path would make every read of it open a network
// share, which can send the user's NTLM response there. A mapped drive letter cannot be told apart and stays allowed.
function isValidPoePath(value) {
  return typeof value === 'string' && value.length <= 260
    && /^[A-Za-z]:[\\/](?:[^\\/:*?"<>|\x00-\x1f]+[\\/])*[^\\/:*?"<>|\x00-\x1f]+\.txt$/i.test(value);
}

function serializeSecurePayload(value) {
  const payload = JSON.stringify(value);
  if (!safeStorage.isEncryptionAvailable()) {
    return null;
  }

  return safeStorage.encryptString(payload).toString('base64');
}

function deserializeSecurePayload(serialized) {
  if (!serialized || !safeStorage.isEncryptionAvailable()) {
    return null;
  }

  try {
    const decrypted = safeStorage.decryptString(Buffer.from(serialized, 'base64'));
    return JSON.parse(decrypted);
  } catch {
    return null;
  }
}

function encryptAuthToken(token) {
  if (!token || !safeStorage.isEncryptionAvailable()) {
    return null;
  }
  try {
    return safeStorage.encryptString(Buffer.from(token)).toString('base64');
  } catch {
    return null;
  }
}

function getDecryptedAuthToken() {
  if (!safeStorage.isEncryptionAvailable()) {
    return store.get('authToken') || null;
  }
  const encrypted = store.get('authTokenEncrypted');
  if (!encrypted) {
    // Fallback to legacy plaintext token if available
    const legacy = store.get('authToken');
    if (legacy) return legacy;
    return null;
  }
  try {
    return safeStorage.decryptString(Buffer.from(encrypted, 'base64'))?.toString() || null;
  } catch {
    // Decryption failed (e.g., key changed) — require re-login
    return null;
  }
}

// An older build kept the session cookie as plain text in config.json. Where encryption works it moves into
// authTokenEncrypted; where it does not, the plain copy is the only one and stays. Runs at every start, so a launch
// with encryption briefly unavailable only puts the move off.
function migrateLegacyAuthToken() {
  const legacy = store.get('authToken');
  if (!legacy || !safeStorage.isEncryptionAvailable()) {
    return;
  }
  let sealedWorks = false;
  const encrypted = store.get('authTokenEncrypted');
  if (encrypted) {
    try {
      sealedWorks = Boolean(safeStorage.decryptString(Buffer.from(encrypted, 'base64')));
    } catch {
      // A sealed copy this machine cannot open; the plain one replaces it below.
    }
  }
  try {
    if (!sealedWorks) {
      // The plain copy is the only usable one, so it goes only once the sealed copy is stored.
      const sealed = encryptAuthToken(legacy);
      if (!sealed) {
        return;
      }
      store.set('authTokenEncrypted', sealed);
    }
    store.set('authToken', null);
  } catch {
    // config.json is locked or the disk is full. The app still starts: the plain copy stays readable, or the sealed
    // copy already written wins the next read, and the move is tried again at the next start.
  }
}

function persistPoeTokens(tokens) {
  const encrypted = serializeSecurePayload(tokens);
  if (encrypted) {
    store.set('poeOAuthTokensEncrypted', encrypted);
  } else {
    store.delete('poeOAuthTokensEncrypted');
  }
  store.delete('poeOAuthTokens');
}

function loadPersistedPoeTokens() {
  return deserializeSecurePayload(store.get('poeOAuthTokensEncrypted'));
}

function getAuditTrail() {
  return store.get('auditTrail') || [];
}

function setAuditTrail(entries) {
  const normalizedEntries = entries.slice(-MAX_AUDIT_TRAIL_ENTRIES);
  store.set('auditTrail', normalizedEntries);

  if (mainWindow) {
    mainWindow.webContents.send('audit-trail-updated', {
      entries: normalizedEntries.slice().reverse().slice(0, 20)
    });
  }
}

function appendAuditTrail(key, values = {}, level = 'info') {
  const entries = getAuditTrail();
  entries.push({
    id: crypto.randomUUID(),
    key,
    values,
    level,
    createdAt: new Date().toISOString()
  });
  setAuditTrail(entries);
}

function getErrorLogPath() {
  return path.join(app.getPath('userData'), 'logs', 'errors.jsonl');
}

// Names, paths and the server address to remove from logged text. Cached, because every store read parses
// config.json; refreshed at startup, after sign-in, a settings save, before the log parser starts and for each
// report.
function refreshRedactionTargets() {
  try {
    const settings = store.store;
    let username = null;
    try {
      username = os.userInfo().username;
    } catch {
      // Some Windows accounts have no user info; the Users-folder backstop still applies.
    }
    if (typeof settings.poePath === 'string' && settings.poePath) {
      errorLogState.poePaths.add(settings.poePath);
    }
    errorLogState.redactionTargets = bugReportModel.buildRedactionTargets({
      userData: app.getPath('userData'),
      appPath: app.getAppPath(),
      home: os.homedir(),
      username,
      poePaths: [...errorLogState.poePaths],
      apiUrl: settings.apiUrl === DEFAULT_API_URL ? null : settings.apiUrl,
      // The legacy defaultLeague key stays in config.json, and league lookups still fall back to it.
      leagues: [settings.defaultLeaguePoe1, settings.defaultLeaguePoe2, settings.defaultLeague],
      profiles: Object.values(settings.localProfiles || {}),
      accountStates: Object.keys(settings)
        .filter((key) => key.startsWith('lastKnownAccountState'))
        .map((key) => settings[key])
    });
  } catch {
    // Keep the previous targets; the pattern backstops still run.
  }
  return errorLogState.redactionTargets;
}

// Appends one redacted JSON line. Never logs and never throws: the console tee calls it.
function recordError(source, level, value) {
  if (errorLogState.writing || errorLogState.disabled) {
    return;
  }

  errorLogState.writing = true;
  try {
    const entry = bugReportModel.normalizeErrorEntry({ at: new Date().toISOString(), source, level, error: value });
    // Duplicates are dropped on the raw text, before any redaction or file access.
    const key = `${entry.source}|${entry.level}|${entry.message.slice(0, 500)}`;
    const now = Date.now();
    const seen = errorLogState.recent.get(key);
    if (seen && now - seen.at < ERROR_DEDUPE_WINDOW_MS) {
      seen.repeats += 1;
      return;
    }

    errorLogState.recent.delete(key);
    if (errorLogState.recent.size >= ERROR_DEDUPE_MAX_KEYS) {
      errorLogState.recent.delete(errorLogState.recent.keys().next().value);
    }
    errorLogState.recent.set(key, { at: now, repeats: 0 });

    const line = bugReportModel.redactErrorEntry(
      seen?.repeats ? { ...entry, repeats: seen.repeats } : entry,
      errorLogState.redactionTargets
    );
    const logPath = getErrorLogPath();
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, `${JSON.stringify(line)}\n`, 'utf8');
    if (fs.statSync(logPath).size > ERROR_LOG_MAX_BYTES) {
      fs.writeFileSync(logPath, bugReportModel.keepNewestLines(fs.readFileSync(logPath, 'utf8'), {
        maxLines: ERROR_LOG_KEEP_LINES,
        maxBytes: ERROR_LOG_MAX_BYTES / 2
      }), 'utf8');
    }
  } catch {
    // A full disk, a locked file or an odd value must not break the app.
  } finally {
    errorLogState.writing = false;
  }
}

// Newest first; corrupt or half-written lines are skipped.
function readRecentErrors(limit = 20) {
  try {
    return bugReportModel.parseErrorLog(fs.readFileSync(getErrorLogPath(), 'utf8'), limit);
  } catch {
    return [];
  }
}

// Settings > Data: deletes logs/errors.jsonl and keeps the logs folder (recordError recreates it anyway). Logging is
// off meanwhile, so the console tee cannot write the file back while it is being deleted. False while another
// program holds the file (EPERM or EBUSY).
async function clearErrorLog() {
  const wasDisabled = errorLogState.disabled;
  errorLogState.disabled = true;
  try {
    await fs.promises.rm(getErrorLogPath(), { force: true });
    // Otherwise an error that repeats right after the clear would only be counted, not written.
    errorLogState.recent.clear();
    return true;
  } catch {
    return false;
  } finally {
    // A caller that turned logging off for longer keeps it off.
    errorLogState.disabled = wasDisabled;
  }
}

// uncaughtExceptionMonitor only watches, so Electron's own uncaughtException handler and its error dialog stay.
// Unhandled rejections arrive through the console tee: Electron 41 prints them with console.error, and an
// unhandledRejection listener would silence that print.
function installErrorCapture() {
  refreshRedactionTargets();
  process.on('uncaughtExceptionMonitor', (error) => recordError('process', 'fatal', error));
  app.on('render-process-gone', (event, webContents, details) => {
    if (details?.reason !== 'clean-exit' && details?.reason !== 'killed') {
      recordError('process', 'error', `Renderer process gone: ${details?.reason} (exit ${details?.exitCode})`);
    }
  });
  app.on('child-process-gone', (event, details) => {
    if (details?.reason !== 'clean-exit' && details?.reason !== 'killed') {
      recordError('process', 'error', `${details?.type} process gone: ${details?.reason} (exit ${details?.exitCode})`);
    }
  });

  for (const method of ['warn', 'error']) {
    const original = console[method];
    console[method] = (...args) => {
      try {
        original.apply(console, args);
      } finally {
        const level = bugReportModel.classifyMainConsoleMessage(method, args);
        if (level) {
          recordError('main', level, args);
        }
      }
    };
  }
}

function getCurrentUserId() {
  return store.get('currentUserId') || null;
}

// Juice Journal's own server (apiUrl) is used only after the player turns online features on.
function isOnlineEnabled() {
  return store.get('onlineEnabled') === true;
}

function hasOnlineAccount() {
  return isOnlineEnabled() && Boolean(apiClient?.token);
}

// The paths that run every second pass readParsedSetting as `readSetting`, and only look at what they get.
function getActiveProfile(readSetting = (key) => store.get(key)) {
  return (readSetting('localProfiles') || {})[readSetting('activeProfileId')] || null;
}

// Each Path of Exile account gets one local profile on this machine, found again by GGG's account id.
function findOrCreateLocalProfile({ sub, username }) {
  const profiles = store.get('localProfiles') || {};
  const existing = Object.values(profiles).find((profile) => profile.poeSub === sub);
  const now = new Date().toISOString();
  const profile = {
    ...(existing || { id: crypto.randomUUID(), poeSub: sub, createdAt: now }),
    accountName: username || existing?.accountName || null,
    lastSignedInAt: now
  };
  store.set('localProfiles', { ...profiles, [profile.id]: profile });
  return profile;
}

// Moves what an earlier backend sign-in kept on this machine into the first local profile, once. Throws if the
// journal folder cannot be moved; nothing is marked done then, so the next sign-in tries again.
function migrateLegacyUserData(profile) {
  const legacyUserId = getCurrentUserId();
  if (!legacyUserId || store.get('legacyUserMigratedTo')) {
    return;
  }

  const profilesDir = path.join(app.getPath('userData'), 'profiles');
  const legacyDir = path.join(profilesDir, legacyUserId);
  const profileDir = path.join(profilesDir, profile.id);
  const hasLegacyDir = /^[A-Za-z0-9_-]{1,64}$/.test(legacyUserId) && fs.existsSync(legacyDir);
  if (hasLegacyDir && !fs.existsSync(profileDir)) {
    fs.renameSync(legacyDir, profileDir);
  }

  const legacyResults = store.get(`mapResults:${legacyUserId}`);
  if (Array.isArray(legacyResults) && !store.get(`mapResults:${profile.id}`)) {
    store.set(`mapResults:${profile.id}`, legacyResults);
    store.delete(`mapResults:${legacyUserId}`);
  }

  if (!hasLegacyDir || !fs.existsSync(legacyDir)) {
    store.set('legacyUserMigratedTo', profile.id);
  }
}

function assertDesktopUserAuthenticated() {
  if (!getActiveProfile()) {
    throw new Error('Local desktop sign-in is required');
  }
}

function normalizeStoredFarmTypeId(farmTypeId) {
  const normalized = typeof farmTypeId === 'string' ? farmTypeId.trim() : '';
  return normalized || null;
}

// Each profile keeps its own farm types, deleted ones included so its past sessions can still show them.
function getCustomFarmTypesStoreKey(profileId = getActiveProfile()?.id) {
  return profileId ? `customFarmTypes:${profileId}` : null;
}

function getStoredCustomFarmTypes() {
  const storeKey = getCustomFarmTypesStoreKey();
  return storeKey ? normalizeCustomFarmTypes(store.get(storeKey)) : [];
}

// Each profile keeps the farm types it took off the overlay's start card, as ids. They stay everywhere else.
function getOverlayHiddenFarmTypesStoreKey(profileId = getActiveProfile()?.id) {
  return profileId ? `overlayHiddenFarmTypes:${profileId}` : null;
}

function getStoredOverlayHiddenFarmTypes() {
  const storeKey = getOverlayHiddenFarmTypesStoreKey();
  const stored = storeKey ? store.get(storeKey) : null;
  return Array.isArray(stored) ? [...new Set(stored.filter((id) => typeof id === 'string' && id))] : [];
}

function setStoredOverlayFarmTypeHidden(farmTypeId, hidden) {
  const storeKey = getOverlayHiddenFarmTypesStoreKey();
  if (!storeKey || !isKnownFarmTypeCostId(farmTypeId)) {
    return { ok: false, error: 'FARM_TYPE_NOT_FOUND' };
  }

  const ids = getStoredOverlayHiddenFarmTypes().filter((id) => id !== farmTypeId);
  if (hidden) {
    ids.push(farmTypeId);
  }
  store.set(storeKey, ids);
  return { ok: true, hidden: ids };
}

// Each profile keeps the entry cost typed for each farm type, as typed: { [farmTypeId]: { amount, unit } }.
function getFarmTypeCostsStoreKey(profileId = getActiveProfile()?.id) {
  return profileId ? `farmTypeCosts:${profileId}` : null;
}

function normalizeFarmTypeCostEntry(entry) {
  const amount = entry?.amount;
  return typeof amount === 'number' && Number.isFinite(amount) && amount > 0 && amount <= MAX_FARM_TYPE_COST_AMOUNT
    && FARM_TYPE_COST_UNITS.includes(entry.unit)
    ? { amount, unit: entry.unit }
    : null;
}

function getStoredFarmTypeCosts() {
  const storeKey = getFarmTypeCostsStoreKey();
  const stored = storeKey ? store.get(storeKey) : null;
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
    return {};
  }

  return Object.fromEntries(Object.entries(stored)
    .map(([farmTypeId, entry]) => [farmTypeId, normalizeFarmTypeCostEntry(entry)])
    .filter(([, entry]) => entry));
}

// A deleted custom farm type of the profile still counts: its cost can be read back and edited.
function isKnownFarmTypeCostId(farmTypeId) {
  return isCustomFarmTypeId(farmTypeId)
    ? getStoredCustomFarmTypes().some((farmType) => farmType.id === farmTypeId)
    : Boolean(getFarmTypeById(farmTypeId));
}

function setStoredFarmTypeCost(farmTypeId, input) {
  const storeKey = getFarmTypeCostsStoreKey();
  if (!storeKey || !isKnownFarmTypeCostId(farmTypeId)) {
    return { ok: false, error: 'FARM_TYPE_NOT_FOUND' };
  }

  const { amount, unit } = input && typeof input === 'object' ? input : {};
  if (!FARM_TYPE_COST_UNITS.includes(unit)) {
    return { ok: false, error: 'COST_UNIT_INVALID' };
  }
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount > MAX_FARM_TYPE_COST_AMOUNT) {
    return { ok: false, error: 'COST_INVALID' };
  }

  const costs = { ...getStoredFarmTypeCosts() };
  if (amount === 0) {
    delete costs[farmTypeId];
  } else {
    costs[farmTypeId] = { amount, unit };
  }
  store.set(storeKey, costs);
  return { ok: true, costs };
}

async function getDivineChaosRate(poeVersion, league) {
  const rates = await getProfitCurrencyRates({ poeVersion, league, cacheOnly: true });
  return normalizePositiveRate(rates?.divineChaos);
}

// A cost typed in divine needs the divine rate; null means it cannot be converted yet.
function convertFarmTypeCostToChaos(entry, divineChaos) {
  const chaos = entry.unit === 'divine' ? (divineChaos ? entry.amount * divineChaos : null) : entry.amount;
  return chaos === null ? null : Math.min(Math.round(chaos * 100) / 100, localJournal.MAX_COST_CHAOS);
}

// An explicit cost wins; otherwise the map takes its farm type's cost, kept pending while the divine rate is unknown.
async function resolveStartCost(input, farmTypeId, poeVersion, league) {
  const explicit = input.costChaos;
  if (explicit !== undefined && explicit !== null && explicit !== '' && Number.isFinite(Number(explicit))) {
    return { costChaos: Number(explicit), costSource: 'manual', costPending: null };
  }

  const entry = farmTypeId ? getStoredFarmTypeCosts()[farmTypeId] : null;
  if (!entry) {
    return { costChaos: 0, costSource: null, costPending: null };
  }

  const divineChaos = entry.unit === 'divine' ? await getDivineChaosRate(poeVersion, league) : null;
  const costChaos = convertFarmTypeCostToChaos(entry, divineChaos);
  return costChaos === null
    ? { costChaos: 0, costSource: 'farmType', costPending: entry }
    : { costChaos, costSource: 'farmType', costPending: null, costEntry: entry };
}

// A map started while the divine rate was unknown takes its farm type's cost once the rate is known.
async function settleCostPending(journal, session) {
  const costChaos = convertFarmTypeCostToChaos(session.costPending, await getDivineChaosRate(session.poeVersion, session.league));
  if (costChaos === null) {
    return { journal, session };
  }

  return localJournal.updateCost(journal, session.id, costChaos, { source: 'farmType', now: new Date(), entry: session.costPending });
}

// A farm type's new cost also reaches the map running of that type, unless the player set that map's cost by hand.
async function applyFarmTypeCostToRunningSession(farmTypeId, entry) {
  const running = currentSession;
  if (!running || running.farmTypeId !== farmTypeId || running.costSource === 'manual') {
    return;
  }

  const divineChaos = entry?.unit === 'divine' ? await getDivineChaosRate(running.poeVersion, running.league) : null;
  const costChaos = entry ? convertFarmTypeCostToChaos(entry, divineChaos) : 0;
  // The rate lookup waits, and the map may have ended meanwhile.
  if (currentSession?.id !== running.id) {
    return;
  }
  // Or moved to another league: the cost is worked out again with that league's rate, never this one.
  if (currentSession.league !== running.league || currentSession.poeVersion !== running.poeVersion) {
    return applyFarmTypeCostToRunningSession(farmTypeId, entry);
  }

  const { journal, session } = localJournal.updateCost(readJournal(), running.id, costChaos ?? 0, {
    source: 'farmType',
    now: new Date(),
    pending: costChaos === null ? entry : null,
    entry: costChaos === null ? null : entry
  });
  writeJournal(journal);
  currentSession = session;
  updateOverlayWindow();
  if (mainWindow) {
    mainWindow.webContents.send('session-cost-updated', session);
  }
}

function getActiveFarmTypeId() {
  const farmTypeId = normalizeStoredFarmTypeId(store.get('activeFarmTypeId'));
  // Every profile shares this key, but a custom farm type belongs to one of them.
  if (isCustomFarmTypeId(farmTypeId)
    && !getStoredCustomFarmTypes().some((farmType) => farmType.id === farmTypeId && !farmType.deletedAt)) {
    return null;
  }

  return farmTypeId;
}

function resolveFarmTypeLabel(farmTypeId) {
  const normalized = normalizeStoredFarmTypeId(farmTypeId);
  if (!normalized) {
    return null;
  }

  if (isCustomFarmTypeId(normalized)) {
    return getStoredCustomFarmTypes().find((farmType) => farmType.id === normalized)?.label || null;
  }

  return listFarmTypes().find((farmType) => farmType.id === normalized)?.label || normalized;
}

// Map results store the label, so renaming a farm type renames it on them too.
function renameFarmTypeInMapResults({ id, label }) {
  const storeKey = getMapResultsStoreKey();
  const results = getStoredMapResults();
  if (storeKey && results.some((result) => result?.farmTypeId === id && result.farmType !== label)) {
    store.set(storeKey, results.map((result) => (result?.farmTypeId === id ? { ...result, farmType: label } : result)));
  }
}

function saveCustomFarmType(input) {
  const details = input && typeof input === 'object' ? input : {};
  const current = getStoredCustomFarmTypes();
  const outcome = details.id
    ? updateCustomFarmType(current, details.id, details)
    : createCustomFarmType(current, details, { id: `custom-${crypto.randomUUID()}` });
  if (outcome.error) {
    return { ok: false, error: outcome.error };
  }

  store.set(getCustomFarmTypesStoreKey(), outcome.farmTypes);
  if (details.id) {
    renameFarmTypeInMapResults(outcome.farmType);
  }
  updateOverlayWindow();
  return { ok: true, farmType: outcome.farmType, farmTypes: outcome.farmTypes };
}

function removeCustomFarmType(farmTypeId) {
  const outcome = deleteCustomFarmType(getStoredCustomFarmTypes(), farmTypeId);
  if (outcome.error) {
    return { ok: false, error: outcome.error };
  }

  store.set(getCustomFarmTypesStoreKey(), outcome.farmTypes);
  if (store.get('activeFarmTypeId') === farmTypeId) {
    store.set('activeFarmTypeId', null);
  }
  updateOverlayWindow();
  return { ok: true, farmTypes: outcome.farmTypes };
}

function setActiveFarmTypeId(farmTypeId) {
  const normalized = normalizeStoredFarmTypeId(farmTypeId);
  store.set('activeFarmTypeId', normalized);
  return normalized;
}

function getMapResultsStoreKey(profileId = getActiveProfile()?.id) {
  return profileId ? `mapResults:${profileId}` : null;
}

// Each profile keeps its own characters, so a second account never starts from the first one's.
function getAccountStateStoreKey(profileId = getActiveProfile()?.id) {
  return profileId ? `lastKnownAccountState:${profileId}` : null;
}

// Sessions and loot stay on this machine: one journal file per local profile under userData/profiles.
function getJournalStore() {
  const profileId = getActiveProfile()?.id;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(profileId || '')) {
    throw new Error('Local desktop sign-in is required');
  }

  if (journalStore?.profileId !== profileId) {
    journalStore = {
      profileId,
      store: new Store({ name: 'journal', cwd: path.join(app.getPath('userData'), 'profiles', profileId) })
    };
  }
  return journalStore.store;
}

// conf reads and parses the whole file on every read, tens of milliseconds at thousands of runs and several reads per
// dashboard refresh, all of it blocking this process. The parsed journal stands while the file keeps its size and time,
// so a write or an edit from outside is read again. The journal model never changes what it is given, so one object can
// serve every caller. It lives on journalStore, so a profile change or a set-aside journal drops it too.
function loadParsedJournal() {
  const store = getJournalStore();
  let stats = null;
  try {
    stats = fs.statSync(store.path);
  } catch {
    // A missing or locked file: conf answers for it below.
  }
  const parsed = journalStore.parsed;
  if (stats && parsed && parsed.mtimeMs === stats.mtimeMs && parsed.size === stats.size) {
    return parsed.journal;
  }
  const journal = store.store;
  journalStore.parsed = stats ? { mtimeMs: stats.mtimeMs, size: stats.size, journal } : null;
  return journal;
}

// conf throws a SyntaxError for a journal.json that is not valid JSON, in the Store constructor and on every read. A
// journal whose sessions are not a list counts the same, because the next write would replace them. The file stays as
// it is, callers get JOURNAL_UNREADABLE, and the error log gets one line per finding without the parse error, whose
// text quotes part of the file (map names, notes).
function readJournal() {
  let journal = null;
  try {
    journal = loadParsedJournal();
  } catch (error) {
    // By name: the tests run this in another realm than the one conf throws from.
    if (error?.name !== 'SyntaxError') {
      throw error;
    }
  }
  const sessions = journal?.sessions;
  if (journal && (sessions === undefined || sessions === null || Array.isArray(sessions))) {
    unreadableJournalProfileId = null;
    return localJournal.normalizeJournal(journal);
  }

  const profileId = getActiveProfile()?.id;
  if (unreadableJournalProfileId !== profileId) {
    unreadableJournalProfileId = profileId;
    console.warn(journal
      ? 'The journal of the signed-in profile cannot be read (its sessions are not a list); the file is left as it is'
      : 'The journal of the signed-in profile cannot be read (invalid JSON); the file is left as it is');
  }
  throw Object.assign(new Error('JOURNAL_UNREADABLE'), { code: 'JOURNAL_UNREADABLE' });
}

function writeJournal(journal) {
  const store = getJournalStore();
  journalStore.parsed = null;
  store.set('sessions', journal.sessions);
}

// Restores the active session, for example after a restart.
function loadActiveSession() {
  currentSession = localJournal.getActiveSession(readJournal());
  return currentSession;
}

// The journal notice asks whether the signed-in profile's journal can be read: a flag only, no path, no error text.
function getJournalStatus() {
  try {
    readJournal();
    return { unreadable: false };
  } catch (error) {
    return { unreadable: error?.code === 'JOURNAL_UNREADABLE' };
  }
}

// Loads poe.ninja prices for the session's game and league, again when they change or the price list no longer
// holds them all (a game switch cleared it, the Currency page synced another league or only a quick list, or poe.ninja
// did not answer for every type: then only after SESSION_PRICES_RETRY_MS). The load waits its turn behind other syncs
// of the price service.
function loadSessionPrices(session) {
  const key = `${session.poeVersion}:${session.league}`;
  const loaded = priceService.poeVersion === session.poeVersion
    && priceService.league === session.league
    && priceService.fullySynced
    && priceService.getStatus().itemCount > 0;
  if (sessionPrices?.key === key && (sessionPrices.pending || loaded || Date.now() < sessionPrices.retryAt)) {
    return sessionPrices.load;
  }

  const entry = { key, pending: true, retryAt: 0 };
  entry.load = priceService.ensureSynced(session.league, session.poeVersion, { full: true })
    .catch((error) => console.warn('Unable to load poe.ninja prices for the session', error))
    .then((result) => {
      entry.pending = false;
      if (!result?.itemCount || !priceService.fullySynced) {
        entry.retryAt = Date.now() + SESSION_PRICES_RETRY_MS;
      }
      notifyPricesUpdated(session.poeVersion, session.league, result);
    });
  sessionPrices = entry;
  return entry.load;
}

// Tells the main window that the price list holds a league's prices, so its views can read the Divine and Mirror
// rates from it without a sync of their own. Runs of that league that lacked prices take them first (see
// priceRunsWithoutPrices), and the window is told which.
function notifyPricesUpdated(poeVersion, league, status) {
  if (!status?.itemCount) {
    return;
  }
  let pricedRunIds = [];
  try {
    pricedRunIds = priceRunsWithoutPrices(poeVersion, league);
  } catch (error) {
    console.warn('Unable to price runs that lacked prices', error);
  }
  if (!mainWindow?.webContents) {
    return;
  }

  mainWindow.webContents.send('prices-updated', { poeVersion, league, itemCount: status.itemCount, pricedRunIds });
}

// Loot read while poe.ninja had no price for it (the first hours of a league) counted 0, and a map that ended before
// the Divine rate was known kept its farm type's cost pending. Once the price list holds a league's full prices, the
// profile's runs in that league take what they lacked; nothing that has a price or a cost changes. The journal is read
// and written in one step with nothing awaited between, so loot added meanwhile cannot be lost. Answers the ids of the
// runs it changed.
function priceRunsWithoutPrices(poeVersion, league) {
  const holdsLeague = priceService.poeVersion === poeVersion
    && priceService.league === league
    && priceService.fullySynced
    && priceService.getStatus().itemCount > 0;
  if (!holdsLeague || !getMapResultsStoreKey()) {
    return [];
  }
  const priceOf = (name) => {
    const info = priceService.getPriceInfo(name);
    return info ? { chaosValue: readLocalChaosPrice(name, poeVersion) || 0, divineValue: info.divineValue ?? null, icon: info.icon || null } : null;
  };
  const divineChaos = normalizePositiveRate(priceOf('Divine Orb')?.chaosValue);
  const now = new Date();
  let journal = readJournal();
  const lacking = localJournal.normalizeJournal(journal).sessions.filter((session) => session.poeVersion === poeVersion
    && session.league === league
    && ((session.lootEntries || []).some((loot) => !(Number(loot.chaosValue) > 0))
      || (session.status === 'completed' && session.costPending)));
  const changed = [];
  for (const session of lacking) {
    let updated = null;
    const priced = localJournal.priceUnpricedLoot(journal, session.id, { priceOf, now });
    if (priced) {
      ({ journal, session: updated } = priced);
    }
    const run = updated || session;
    // The running map settles its cost as it ends (see endCurrentSession).
    const costChaos = run.status === 'completed' && run.costPending ? convertFarmTypeCostToChaos(run.costPending, divineChaos) : null;
    if (costChaos !== null) {
      ({ journal, session: updated } = localJournal.updateCost(journal, run.id, costChaos, { source: 'farmType', now, entry: run.costPending }));
    }
    if (updated) {
      changed.push({ session: updated, costSettled: costChaos !== null });
    }
  }
  if (changed.length === 0) {
    return [];
  }

  writeJournal(journal);
  for (const { session, costSettled } of changed) {
    if (currentSession?.id === session.id) {
      currentSession = session;
    }
    if (session.status !== 'active') {
      updateSessionMapResult(session, costSettled ? { inputValue: session.costChaos } : {});
    }
  }
  if (changed.some(({ session }) => session.id === currentSession?.id)) {
    updateOverlayWindow();
  }
  return changed.map(({ session }) => session.id);
}

// Loot without a value is priced from the local poe.ninja cache, as the server used to price it.
function addLootToCurrentSession(items, source) {
  const entries = items.map((item) => ({
    ...item,
    source: item.source || source,
    chaosValue: item.chaosValue || readLocalChaosPrice(item.itemName, currentSession.poeVersion) || 0
  }));
  const { journal, lootEntries, session } = localJournal.addLoot(readJournal(), currentSession.id, entries, {
    createId: () => crypto.randomUUID(),
    now: new Date()
  });
  writeJournal(journal);
  currentSession = session;
  return { lootEntries, session };
}

// Pictures of items the player named, see learnedArtStore: cells of the game's own screen, kept in one file on this
// computer and sent nowhere. One file for every profile, since the game draws an item the same for all of them.
// Delete everything removes its folder.
let learnedArtStore = null;
// While Delete everything runs, nothing loads the pictures back or saves them: a read meanwhile would put them in memory
// again, and naming an item would write them back after their folder went.
let learnedArtHeld = false;
function getLearnedArtStore() {
  if (learnedArtHeld) {
    return createLearnedArtStore({ load: () => null, save: () => {}, isSameSample: isSameInventorySample });
  }
  if (!learnedArtStore) {
    const file = path.join(app.getPath('userData'), 'learned-art', 'pictures.json');
    learnedArtStore = createLearnedArtStore({
      load: () => {
        try {
          return JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch {
          return null;
        }
      },
      save: (content) => {
        try {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(`${file}.tmp`, JSON.stringify(content));
          fs.renameSync(`${file}.tmp`, file);
        } catch (error) {
          console.warn('Could not save the item pictures', error?.code || error?.name);
        }
      },
      isSameSample: isSameInventorySample
    });
  }
  return learnedArtStore;
}

// A read left offers for the player; their pixels wait in memory for the answer. The journal keeps the names only.
function holdUnreadSamples(sessionId, candidates) {
  try {
    const game = localJournal.getSession(readJournal(), sessionId)?.poeVersion;
    if (game) getLearnedArtStore().hold(sessionId, game, candidates);
  } catch (error) {
    console.warn('Could not keep the pixels of the unread items', error?.code || error?.name);
  }
}

// The names of the unread look that `name` settles in a run, as the journal picks it, or null.
function getSettledLookNames(session, index, name) {
  const target = localJournal.findUnreadCandidate(session, { index: Number.isInteger(index) ? index : null, name });
  return target === -1 ? null : session.lootUnreadCandidates[target].names;
}

// The player named a look: its pixels become that item's art. Returns whether they did. The item is added either way.
function learnNamedLook(sessionId, lookNames, name) {
  try {
    return getLearnedArtStore().confirm(sessionId, lookNames, name);
  } catch (error) {
    console.warn('Could not keep the picture of the named item', error?.code || error?.name);
    return false;
  }
}

// The player dismissed a look, or settled it by typing a name: its pixels are let go.
function forgetDismissedLook(sessionId, lookNames) {
  try {
    getLearnedArtStore().drop(sessionId, lookNames);
  } catch (error) {
    console.warn('Could not drop the pixels of the dismissed look', error?.code || error?.name);
  }
}

// The read after a finished map found new items it could not name and nothing it could. The map's result card says so,
// so the player can add them by hand in the run detail.
function markSessionLootUnread(sessionId, unreadCandidates = [], unreadOther = false) {
  const { journal, session } = localJournal.markLootUnread(readJournal(), sessionId, { now: new Date(), unreadCandidates, unreadOther });
  writeJournal(journal);
  // The result the window saves again from this keeps saying no loot was counted, rather than a loss of the cost.
  const update = { ...session, noLoot: !(session.lootEntries || []).length };
  if (mainWindow) {
    mainWindow.webContents.send('session-loot-updated', update);
  }
  // With the overlay off the game is in front of the in-app notice, as for a counted gain.
  if (!isOverlayEnabled()) {
    showNotification(session.mapName || t('unknownMap'), t('mapLootUnreadBody'));
  }
  return update;
}

// The player says an unread look was not loot (or not one of the two it looked like); its buttons go.
function dismissUnreadCandidate(sessionId, { index, name } = {}) {
  if (typeof name !== 'string' || !name) {
    throw Object.assign(new Error('Name the look to dismiss'), { code: 'LOOT_INVALID' });
  }
  const lookNames = typeof getSettledLookNames === 'function'
    ? getSettledLookNames(localJournal.getSession(readJournal(), sessionId), index, name)
    : null;
  const { journal, session } = localJournal.dropUnreadCandidate(readJournal(), sessionId, {
    index: Number.isInteger(index) ? index : null,
    name
  }, { now: new Date() });
  writeJournal(journal);
  if (lookNames) {
    forgetDismissedLook(sessionId, lookNames);
  }
  if (currentSession?.id === session.id) {
    currentSession = session;
  }
  return session;
}

// The run detail adds an item the inventory read did not name. Its price comes from the loaded list only when that is
// the run's own league: another league's price would be written into the run's history for good, so it is kept at 0.
// `candidate` is the unread cell the player named from the run detail's buttons; its candidates go with the add.
function addSessionLootByHand(sessionId, { itemName, quantity, candidate } = {}) {
  const name = typeof itemName === 'string' ? itemName.trim() : '';
  const count = typeof quantity === 'number' ? quantity : NaN;
  if (!name || name.length > 200 || !Number.isInteger(count) || count < 1 || count > 1_000_000) {
    throw Object.assign(new Error('Enter an item name and a quantity from 1 to 1000000'), { code: 'LOOT_INVALID' });
  }

  const session = localJournal.getSession(readJournal(), sessionId);
  if (!session) {
    throw Object.assign(new Error('Session not found'), { code: 'SESSION_NOT_FOUND' });
  }
  const priced = priceService.poeVersion === session.poeVersion && priceService.league === session.league;
  const info = priced ? priceService.getPriceInfo(name) : null;
  let { journal, session: updated, totalsFollowLoot } = localJournal.addLoot(readJournal(), sessionId, [{
    itemName: name,
    itemType: priceService.getItemType(name),
    quantity: count,
    chaosValue: priced ? readLocalChaosPrice(name, session.poeVersion) || 0 : 0,
    divineValue: info?.divineValue ?? null,
    icon: info?.icon || null,
    source: 'manual'
  }], { createId: () => crypto.randomUUID(), now: new Date() });
  // An item added for an unread look, by its button or by hand, settles that look.
  const lookNames = typeof getSettledLookNames === 'function' ? getSettledLookNames(session, candidate, name) : null;
  ({ journal, session: updated } = localJournal.dropUnreadCandidate(journal, sessionId, {
    index: Number.isInteger(candidate) ? candidate : null,
    name
  }, { now: new Date() }));
  writeJournal(journal);
  if (currentSession?.id === updated.id) {
    currentSession = updated;
    updateOverlayWindow();
  }
  if (updated.status !== 'active' && totalsFollowLoot) {
    updateSessionMapResult(updated);
  }
  // The player named the look with its own button: its pixels become that item's art, and the window is told so it
  // can say so. A name typed by hand may be for another drop, so it settles the look and teaches nothing.
  const learned = lookNames && Number.isInteger(candidate) ? learnNamedLook(sessionId, lookNames, name) : false;
  if (lookNames && !learned) {
    forgetDismissedLook(sessionId, lookNames);
  }
  return learned ? { ...updated, learnedItem: name } : updated;
}

function getStoredMapResults() {
  const storeKey = getMapResultsStoreKey();
  if (!storeKey) {
    return [];
  }

  const results = store.get(storeKey);
  return Array.isArray(results) ? results : [];
}

// A finished map's saved result follows its loot: the values the loot produced are recomputed in place, so its
// place in the history and its publish state stay. `changes` are set on it as well; new rates replace the rate
// snapshot the ledger normalizer would read first.
function updateSessionMapResult(session, changes = {}) {
  const storeKey = getMapResultsStoreKey();
  if (!storeKey || !session?.id) {
    return;
  }

  const resultId = `map-result-${session.id}-${Date.parse(session.endedAt)}`;
  const results = getStoredMapResults();
  const index = results.findIndex((result) => result?.id === resultId);
  if (index === -1) {
    return;
  }

  const lootEntries = Array.isArray(session.lootEntries) ? session.lootEntries : [];
  const netProfit = Number(session.profitChaos) || 0;
  // The stored profit, top items and status are dropped so the ledger normalizer derives them from the new values.
  const { profitChaos, topLootItems, calculationStatus, ...stored } = results[index];
  if (changes.profitCurrencyRates) {
    delete stored.priceContext;
    delete stored.profitCurrencyRateSnapshot;
  }
  const nextResult = normalizeMapResultForLedger({
    ...stored,
    ...changes,
    // A map whose loot was counted (or added by hand) since has loot now.
    noLoot: lootEntries.length > 0 ? false : Boolean(stored.noLoot),
    outputValue: Number(session.totalLootChaos) || 0,
    netProfit,
    profitState: netProfit > 0 ? 'positive' : netProfit < 0 ? 'negative' : 'neutral',
    topOutputs: getTopLootOutputs(lootEntries),
    lootItemCount: lootEntries.reduce((sum, loot) => sum + (parseInt(loot.quantity || 1, 10) || 1), 0)
  });
  store.set(storeKey, results.map((result, resultIndex) => (resultIndex === index ? nextResult : result)));
}

// A run's saved result has the id its end time gives it, except a stash diff's, whose id comes from the stash snapshot
// that closed the run. Both carry the run's id, and a run saves one result, so the newest with that id is its result.
function findSessionMapResultIndex(results, session) {
  const exactIndex = results.findIndex((result) => result?.id === `map-result-${session.id}-${Date.parse(session.endedAt)}`);
  return exactIndex !== -1 ? exactIndex : results.findIndex((result) => result?.sessionId === session.id);
}

// A cost change moves the saved result of a finished map by the same amount, whether or not its totals follow the loot.
// Its input is the cost itself for a map the loot produced; a stash diff's result keeps its stash losses and moves by the change.
function updateSessionMapResultCost(session, costDelta) {
  const storeKey = getMapResultsStoreKey();
  if (!storeKey || !session?.id) {
    return;
  }

  const results = getStoredMapResults();
  const index = findSessionMapResultIndex(results, session);
  if (index === -1) {
    return;
  }

  // The stored profit, top items and status are dropped so the ledger normalizer derives them from the new values.
  const { profitChaos, topLootItems, calculationStatus, ...stored } = results[index];
  const storedInput = Number(stored.inputValue);
  const inputValue = !Number.isFinite(storedInput) || Math.abs(storedInput - (session.costChaos - costDelta)) <= 0.01
    ? session.costChaos
    : Math.max(0, storedInput + costDelta);
  const netProfit = (Number(stored.netProfit) || 0) - costDelta;
  const nextResult = normalizeMapResultForLedger({
    ...stored,
    inputValue,
    netProfit,
    profitState: netProfit > 0 ? 'positive' : netProfit < 0 ? 'negative' : 'neutral',
    // A stash diff's result says how much entry cost it holds.
    ...(stored.entryCostChaos !== undefined ? { entryCostChaos: (Number(stored.entryCostChaos) || 0) + costDelta } : {})
  });
  store.set(storeKey, results.map((result, resultIndex) => (resultIndex === index ? nextResult : result)));
}

// Sets the cost of one run by hand, active or finished, and keeps main's copies of the run in step.
function editSessionCost(sessionId, costChaos) {
  const { journal, session, delta } = localJournal.updateCost(readJournal(), sessionId, costChaos, {
    source: 'manual',
    now: new Date()
  });
  writeJournal(journal);
  if (currentSession?.id === session.id) {
    currentSession = session;
    updateOverlayWindow();
  }
  if (session.status !== 'active' && delta !== 0) {
    updateSessionMapResultCost(session, delta);
  }
  return session;
}

// Fixes one loot entry of a run, active or finished, and keeps main's copies of the run in step.
function editSessionLoot(sessionId, lootId, { quantity, remove = false } = {}) {
  const now = new Date();
  const { journal, session, totalsFollowLoot } = remove
    ? localJournal.deleteLoot(readJournal(), sessionId, lootId, { now })
    : localJournal.updateLoot(readJournal(), sessionId, lootId, { quantity }, { now });
  writeJournal(journal);
  if (currentSession?.id === session.id) {
    currentSession = session;
  }
  // A stash diff's totals do not come from the loot, and a shutdown saves that result under this run's id too, so
  // only a result the loot produced is recomputed.
  if (session.status !== 'active' && totalsFollowLoot) {
    updateSessionMapResult(session);
  }
  return session;
}

// Item name -> { chaosValue, divineValue, icon } in a game and league, or null when no complete list for it can be
// had. The loaded list counts when it holds that league and every type was synced. A kept list counts when it is a
// full one younger than KEPT_FULL_LIST_STANDS_MS. Otherwise the league is synced first. The price service holds one
// league, so it syncs another only for the run that is running or with no run running; a running run of another
// league would read 0 for its loot meanwhile.
async function getLeaguePriceLookup(poeVersion, league, sessionId) {
  const holdsLeague = () => priceService.poeVersion === poeVersion
    && priceService.league === league
    && priceService.fullySynced
    && priceService.getStatus().itemCount > 0;
  const fromLoadedList = (name) => {
    const info = priceService.getPriceInfo(name);
    return info ? { chaosValue: readLocalChaosPrice(name, poeVersion) || 0, divineValue: info.divineValue ?? null, icon: info.icon || null } : null;
  };
  if (holdsLeague()) {
    return fromLoadedList;
  }

  const snapshot = await priceSnapshots.load(poeVersion, league);
  if (snapshot?.full && Date.now() - snapshot.syncedAt < KEPT_FULL_LIST_STANDS_MS) {
    const byName = new Map(snapshot.entries.map((entry) => [entry.name.toLowerCase().trim(), entry]));
    return (name) => {
      const entry = byName.get(String(name || '').toLowerCase().trim());
      return entry ? { chaosValue: normalizePositiveRate(entry.chaosValue) || 0, divineValue: entry.divineValue ?? null, icon: entry.icon || null } : null;
    };
  }

  if (!currentSession || currentSession.id === sessionId) {
    await loadSessionPrices({ poeVersion, league });
    if (holdsLeague()) {
      return fromLoadedList;
    }
  }
  return null;
}

// Moves a run of the signed-in profile to another league of its game and prices its loot again with that league's
// prices (see localJournal.changeSessionLeague). Answers { success: true, session }, or { success: false, code } when
// there is no price list for that league (LEAGUE_NO_PRICES), the run's totals came from a stash diff
// (SESSION_TOTALS_FIXED), its farm type cost cannot be converted again (SESSION_COST_UNKNOWN) or the player set its
// league and this move is not theirs (SESSION_LEAGUE_SET_BY_HAND); the run is left as it was then. `byHand` says the
// player chose the league in the run's Edit. Moves run one at a time, so two moves of a run cannot interleave writes.
function moveSessionLeague(sessionId, league, { byHand = false } = {}) {
  const move = leagueMoveQueue.then(() => moveSessionLeagueNow(sessionId, league, byHand === true));
  leagueMoveQueue = move.catch(() => {});
  return move;
}

async function moveSessionLeagueNow(sessionId, league, byHand) {
  // The name the run keeps, so its prices are looked up under the same name.
  const leagueName = localJournal.normalizeLeagueName(league);
  if (!leagueName) {
    throw Object.assign(new Error('League is required'), { code: 'LEAGUE_INVALID' });
  }
  const session = localJournal.getSession(readJournal(), sessionId);
  if (!session) {
    throw Object.assign(new Error('Session not found'), { code: 'SESSION_NOT_FOUND' });
  }
  // Before any price loading; changeSessionLeague checks it again on the journal it writes.
  if (session.leagueSetByHand && !byHand) {
    return { success: false, code: 'SESSION_LEAGUE_SET_BY_HAND' };
  }

  const priceOf = await getLeaguePriceLookup(session.poeVersion, leagueName, session.id);
  if (!priceOf) {
    return { success: false, code: 'LEAGUE_NO_PRICES' };
  }
  let moved = null;
  try {
    // Read again: loot may have been added while the prices loaded.
    moved = localJournal.changeSessionLeague(readJournal(), sessionId, leagueName, { priceOf, now: new Date(), byHand });
  } catch (error) {
    if (['SESSION_TOTALS_FIXED', 'SESSION_COST_UNKNOWN', 'SESSION_LEAGUE_SET_BY_HAND'].includes(error?.code)) {
      return { success: false, code: error.code };
    }
    throw error;
  }
  writeJournal(moved.journal);
  const updated = moved.session;
  const rates = {
    divineChaos: priceOf('Divine Orb')?.chaosValue || null,
    mirrorChaos: priceOf('Mirror of Kalandra')?.chaosValue || null
  };
  // Only a finished run whose result the window has not saved yet needs them later (see updateMovedRunResult).
  if (updated.status !== 'active' && findSessionMapResultIndex(getStoredMapResults(), updated) === -1) {
    movedRunRates.set(updated.id, rates);
  }

  if (currentSession?.id === updated.id) {
    currentSession = updated;
    updateOverlayWindow();
    // Loot read from now on is priced in the new league too.
    void loadSessionPrices(updated);
  }
  if (updated.status !== 'active') {
    // The saved result takes the new league, its numbers, its cost and its Divine and Mirror rates in place.
    updateSessionMapResult(updated, { league: updated.league, inputValue: updated.costChaos, profitCurrencyRates: rates });
  }
  // A result card the overlay still shows has the old league's numbers.
  if (overlayMapResultState?.result?.sessionId === updated.id) {
    overlayMapResultState = null;
    clearOverlayMapResultDismissTimer();
    updateOverlayWindow();
  }
  return { success: true, session: updated };
}

// The window saves a run's result from the run it was sent as the run ended. A move to another league can land before
// that save and find no result to update; the saved result then takes the run's league, numbers and rates now.
function updateMovedRunResult(result) {
  const session = result?.sessionId ? localJournal.getSession(readJournal(), result.sessionId) : null;
  const rates = session ? movedRunRates.get(session.id) : null;
  if (!rates || session.status === 'active') {
    return false;
  }
  // The run's result is saved now, so its rates are not needed again.
  movedRunRates.delete(session.id);
  if (session.league === result.league) {
    return false;
  }
  updateSessionMapResult(session, { league: session.league, inputValue: session.costChaos, profitCurrencyRates: rates });
  return true;
}

function saveMapResultHistory(result) {
  const storeKey = getMapResultsStoreKey();
  if (!storeKey) {
    return [];
  }

  const normalizedResult = normalizeMapResultForLedger(result);
  const nextResults = appendMapResult(getStoredMapResults(), normalizedResult, { maxResults: 100 });
  store.set(storeKey, nextResults);
  return typeof updateMovedRunResult === 'function' && updateMovedRunResult(normalizedResult) ? getStoredMapResults() : nextResults;
}

function resolveMapResultsForPublish({ resultIds = [], results = [] } = {}) {
  if (Array.isArray(results) && results.length > 0) {
    return results.filter((result) => result && typeof result === 'object');
  }

  const requestedIds = new Set(
    (Array.isArray(resultIds) ? resultIds : [resultIds])
      .map((id) => (typeof id === 'string' ? id.trim() : ''))
      .filter(Boolean)
  );

  if (requestedIds.size === 0) {
    return [];
  }

  return getStoredMapResults().filter((result) => (
    requestedIds.has(result?.id) || requestedIds.has(result?.localRunId)
  ));
}

function markPublishedMapResults(sourceResults = [], publishedRun = {}) {
  const storeKey = getMapResultsStoreKey();
  if (!storeKey) {
    return [];
  }

  const publishedIds = new Set(
    sourceResults
      .flatMap((result) => [result?.id, result?.localRunId])
      .map((id) => (typeof id === 'string' ? id.trim() : ''))
      .filter(Boolean)
  );

  if (publishedIds.size === 0) {
    return getStoredMapResults();
  }

  const nextResults = getStoredMapResults().map((result) => {
    if (!publishedIds.has(result?.id) && !publishedIds.has(result?.localRunId)) {
      return result;
    }

    return {
      ...result,
      publishState: publishedRun.visibility === 'private' ? 'draft' : 'published',
      publishedRunId: publishedRun.id || result.publishedRunId || null,
      publishedAt: publishedRun.publishedAt || new Date().toISOString(),
      publishedVisibility: publishedRun.visibility || 'private'
    };
  });

  store.set(storeKey, nextResults);
  return nextResults;
}

async function publishMapResultsToFarmingHub(input = {}) {
  if (!isOnlineEnabled()) {
    const error = new Error('Turn on online features to share farm runs');
    error.code = 'ONLINE_DISABLED';
    throw error;
  }

  if (!apiClient?.token || typeof apiClient.publishFarmRun !== 'function') {
    const error = new Error('Sign in before publishing farm runs');
    error.code = 'AUTH_REQUIRED';
    throw error;
  }

  const results = resolveMapResultsForPublish(input);
  if (results.length === 0) {
    const error = new Error('Select at least one local farm result to publish');
    error.code = 'FARM_PUBLISH_EMPTY';
    throw error;
  }

  const payload = buildFarmPublishPayload(results, input.options || {});
  if (!payload) {
    const error = new Error('Unable to build a publish payload for the selected farm results');
    error.code = 'FARM_PUBLISH_PAYLOAD_INVALID';
    throw error;
  }

  const publishedRun = await apiClient.publishFarmRun(payload);
  if (!publishedRun?.id) {
    const error = new Error('The farming hub did not return a published run id');
    error.code = 'FARM_PUBLISH_RESPONSE_INVALID';
    throw error;
  }

  const history = markPublishedMapResults(results, publishedRun || {});

  return {
    run: publishedRun,
    history
  };
}

function getSessionNumberValue(session = {}, ...fields) {
  for (const field of fields) {
    const value = session[field];
    const normalized = Number(value);
    if (Number.isFinite(normalized)) {
      return normalized;
    }
  }

  return 0;
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ''));
}

function normalizePersistedSnapshotForDesktop(snapshot, context = {}) {
  if (!snapshot) {
    return null;
  }

  const takenAt = snapshot.takenAt || snapshot.taken_at || snapshot.createdAt || snapshot.created_at || null;
  const timestamp = takenAt ? new Date(takenAt).getTime() : Date.now();
  const items = Array.isArray(snapshot.items) ? snapshot.items : [];
  const totalChaos = Number(snapshot.totalChaosValue ?? snapshot.total_chaos_value ?? snapshot.totalChaos ?? 0) || 0;
  const divinePrice = Number(priceService?.getChaosValue?.('Divine Orb') || 0) || 1;

  return {
    id: snapshot.id || null,
    tabs: Array.isArray(snapshot.tabs) ? snapshot.tabs : [],
    items,
    timestamp,
    league: snapshot.league || context.league,
    poeVersion: snapshot.poeVersion || snapshot.poe_version || context.poeVersion,
    totalChaos,
    totalDivine: totalChaos / divinePrice,
    divinePrice,
    source: 'backend'
  };
}

function normalizeBackendDiffEntry(entry = {}, quantityDelta = null) {
  const quantity = Number(quantityDelta ?? entry.quantityDelta ?? entry.quantity ?? 0) || 0;
  const totalChaosValue = Number(entry.totalChaosValue ?? entry.chaosValueDelta ?? 0) || 0;

  return {
    name: entry.name || entry.typeLine || 'Unknown Item',
    category: entry.category || 'other',
    icon: entry.icon || null,
    beforeQuantity: Number(entry.quantityBefore ?? 0) || 0,
    afterQuantity: Number(entry.quantityAfter ?? entry.quantity ?? 0) || 0,
    quantityDiff: quantity,
    chaosValue: Number(entry.chaosValue ?? 0) || 0,
    totalChaosValue: Math.abs(totalChaosValue)
  };
}

function normalizeBackendSnapshotDiffReport(diff = {}) {
  const gained = [];
  const lost = [];

  (Array.isArray(diff.added) ? diff.added : []).forEach((entry) => {
    gained.push(normalizeBackendDiffEntry(entry, Number(entry.quantity || 0) || 0));
  });

  (Array.isArray(diff.removed) ? diff.removed : []).forEach((entry) => {
    lost.push(normalizeBackendDiffEntry(entry, -(Number(entry.quantity || 0) || 0)));
  });

  (Array.isArray(diff.changed) ? diff.changed : []).forEach((entry) => {
    const quantityDelta = Number(entry.quantityDelta || 0);
    if (quantityDelta > 0) {
      gained.push(normalizeBackendDiffEntry(entry, quantityDelta));
    } else if (quantityDelta < 0) {
      lost.push(normalizeBackendDiffEntry(entry, quantityDelta));
    }
  });

  const totalGained = gained.reduce((sum, entry) => sum + Number(entry.totalChaosValue || 0), 0);
  const totalLost = lost.reduce((sum, entry) => sum + Number(entry.totalChaosValue || 0), 0);
  const netProfit = Number(diff.chaosValueDelta ?? (totalGained - totalLost)) || 0;
  const divinePrice = priceService ? (priceService.getChaosValue('Divine Orb') || 1) : 1;

  return {
    gained: gained.sort((a, b) => b.totalChaosValue - a.totalChaosValue),
    lost: lost.sort((a, b) => b.totalChaosValue - a.totalChaosValue),
    summary: {
      totalGainedChaos: totalGained,
      totalLostChaos: totalLost,
      netProfitChaos: netProfit,
      netProfitDivine: netProfit / divinePrice,
      divinePrice,
      gainedItemCount: gained.length,
      lostItemCount: lost.length,
      totalItemChanges: gained.length + lost.length
    },
    categoryBreakdown: {}
  };
}

function buildSessionShutdownMapResult(session = {}, options = {}) {
  const now = new Date();
  const endedAt = options.endedAt || now.toISOString();
  const startedAt = Date.parse(session.startedAt || session.started_at);
  const endedAtMs = Date.parse(endedAt);
  const durationSeconds = Number.isFinite(Number(options.durationSeconds)) && Number(options.durationSeconds) > 0
    ? Math.round(Number(options.durationSeconds))
    : (Number.isFinite(startedAt) && Number.isFinite(endedAtMs) && endedAtMs >= startedAt
      ? Math.max(1, Math.round((endedAtMs - startedAt) / 1000))
      : 1);
  const report = options.report || {};
  const summary = report.summary || {};
  const netProfit = Number.isFinite(Number(options.profitChaos))
    ? Number(options.profitChaos)
    : (Number.isFinite(Number(summary.netProfitChaos)) ? Number(summary.netProfitChaos) : 0);
  const outputValue = Number.isFinite(Number(options.totalLootChaos))
    ? Number(options.totalLootChaos)
    : (Number.isFinite(Number(summary.totalGainedChaos)) ? Number(summary.totalGainedChaos) : Math.max(0, netProfit));
  const costChaos = getSessionValueNumber(session, 'costChaos', 'cost_chaos');
  // A stash diff's input is what left the stash plus the run's entry cost, which the diff does not see.
  const inputValue = Number.isFinite(Number(summary.totalLostChaos))
    ? Number(summary.totalLostChaos) + costChaos
    : costChaos;
  const farmTypeId = session.farmTypeId || session.mapType || session.map_type || getActiveFarmTypeId();

  return {
    // The renderer records the same session under this id when it sees the session end, so one result remains.
    id: `map-result-${session.id || 'session'}-${Date.parse(endedAt) || Date.now()}`,
    sessionId: session.id || null,
    characterId: null,
    characterName: null,
    accountName: null,
    poeVersion: normalizePoeVersion(session.poeVersion ?? session.poe_version) || 'poe1',
    league: session.league || null,
    farmTypeId: normalizeStoredFarmTypeId(farmTypeId),
    farmType: resolveFarmTypeLabel(farmTypeId) || session.mapName || session.map_name || 'Unknown farm type',
    durationSeconds,
    inputValue,
    outputValue,
    netProfit,
    profitState: netProfit > 0 ? 'positive' : netProfit < 0 ? 'negative' : 'neutral',
    topInputs: [],
    topOutputs: [],
    profitUnavailable: Boolean(options.profitUnavailable),
    createdAt: endedAt
  };
}

function withTimeout(promise, timeoutMs, message = 'Operation timed out') {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(message)), Math.max(1, Number(timeoutMs) || 1));
    Promise.resolve(promise)
      .then(resolve, reject)
      .finally(() => clearTimeout(timeout));
  });
}

async function getLatestPersistedStashSnapshot(sessionId, kind) {
  if (!hasOnlineAccount() || typeof apiClient.listPoeStashSnapshots !== 'function') {
    return null;
  }

  const response = await apiClient.listPoeStashSnapshots({
    sessionId,
    kind,
    limit: 1
  });
  const snapshots = Array.isArray(response?.snapshots) ? response.snapshots : [];
  return snapshots[0] || null;
}

async function loadPersistedStashSnapshot(snapshotId, context = {}) {
  if (!snapshotId || !hasOnlineAccount() || typeof apiClient.getPoeStashSnapshot !== 'function') {
    return null;
  }

  const response = await apiClient.getPoeStashSnapshot(snapshotId);
  return normalizePersistedSnapshotForDesktop(response?.snapshot || response, context);
}

async function calculateSessionProfitFromPersistedSnapshots(options = {}) {
  assertDesktopUserAuthenticated();

  const sessionId = options.sessionId || options.id || null;
  if (!isUuid(sessionId)) {
    throw new Error('A valid session ID is required to calculate persisted stash profit');
  }

  const [beforeIndex, afterIndex] = await Promise.all([
    getLatestPersistedStashSnapshot(sessionId, 'before'),
    getLatestPersistedStashSnapshot(sessionId, 'after')
  ]);

  if (!beforeIndex) {
    throw new Error('Before snapshot not found for this session');
  }
  if (!afterIndex) {
    throw new Error('After snapshot not found for this session');
  }

  const context = {
    league: afterIndex.league || beforeIndex.league || options.league,
    poeVersion: afterIndex.poeVersion || afterIndex.poe_version || beforeIndex.poeVersion || beforeIndex.poe_version || options.poeVersion
  };
  const [beforeSnapshot, afterSnapshot, diffResponse] = await Promise.all([
    loadPersistedStashSnapshot(beforeIndex.id, context),
    loadPersistedStashSnapshot(afterIndex.id, context),
    apiClient.diffPoeStashSnapshots({
      beforeSnapshotId: beforeIndex.id,
      afterSnapshotId: afterIndex.id
    })
  ]);

  if (!beforeSnapshot || !afterSnapshot) {
    throw new Error('Unable to load persisted stash snapshots for this session');
  }

  if (stashAnalyzer) {
    stashAnalyzer.saveSnapshot(beforeIndex.id, beforeSnapshot);
    stashAnalyzer.saveSnapshot(afterIndex.id, afterSnapshot);
  }

  const report = normalizeBackendSnapshotDiffReport(diffResponse?.diff || diffResponse);

  return {
    beforeSnapshotId: beforeIndex.id,
    afterSnapshotId: afterIndex.id,
    beforeSnapshot,
    afterSnapshot,
    report
  };
}

function buildSafeSettingsSnapshot() {
  const settings = { ...store.store };
  delete settings.authToken;
  delete settings.auditTrail;
  delete settings.poeOAuthTokens;
  delete settings.poeOAuthTokensEncrypted;

  return {
    language: settings.language || 'en',
    notifications: Boolean(settings.notifications),
    soundNotifications: Boolean(settings.soundNotifications),
    autoStartSession: Boolean(settings.autoStartSession),
    poeVersion: settings.poeVersion || 'poe1',
    lastDetectedPoeVersion: normalizePoeVersion(settings.lastDetectedPoeVersion),
    defaultLeaguePoe1: typeof settings.defaultLeaguePoe1 === 'string' ? settings.defaultLeaguePoe1 : null,
    defaultLeaguePoe2: typeof settings.defaultLeaguePoe2 === 'string' ? settings.defaultLeaguePoe2 : null,
    onlineEnabled: settings.onlineEnabled === true,
    hasCustomApiUrl: Boolean(settings.apiUrl),
    hasPoePath: Boolean(settings.poePath),
    scanHotkey: settings.scanHotkey || 'F9'
  };
}

function buildSensitiveSettingsSnapshot() {
  const settings = { ...store.store };
  delete settings.authToken;
  delete settings.authTokenEncrypted;
  delete settings.auditTrail;
  delete settings.poeOAuthTokens;
  delete settings.poeOAuthTokensEncrypted;
  return settings;
}

async function buildDiagnosticsPayload(mode = 'safe') {
  const exportMode = mode === 'sensitive' ? 'sensitive' : 'safe';

  const apiSnapshot = {
    authenticated: Boolean(apiClient?.token),
    status: isOnlineEnabled() ? 'unknown' : 'disabled',
    latencyMs: null,
    details: null,
    error: null
  };

  if (apiClient && isOnlineEnabled()) {
    const startedAt = Date.now();
    try {
      const health = await apiClient.healthCheck();
      apiSnapshot.status = 'reachable';
      apiSnapshot.latencyMs = Date.now() - startedAt;
      apiSnapshot.details = health?.data || health || null;
    } catch (error) {
      apiSnapshot.status = 'unreachable';
      apiSnapshot.latencyMs = Date.now() - startedAt;
      apiSnapshot.error = normalizeErrorMessage(error, 'Unable to reach API');
    }
  }

  const basePayload = {
    generatedAt: new Date().toISOString(),
    exportMode,
    appVersion: app.getVersion(),
    platform: process.platform,
    release: os.release(),
    currentSession: currentSession ? {
      status: currentSession.status
    } : null,
    api: {
      authenticated: apiSnapshot.authenticated,
      status: apiSnapshot.status,
      latencyMs: apiSnapshot.latencyMs
    },
    settings: buildSafeSettingsSnapshot()
  };

  if (exportMode === 'safe') {
    return basePayload;
  }

  return {
    ...basePayload,
    currentUserId: getCurrentUserId(),
    currentSession: currentSession ? {
      id: currentSession.id,
      mapName: currentSession.mapName,
      status: currentSession.status,
      startedAt: currentSession.startedAt,
      endedAt: currentSession.endedAt || null
    } : null,
    api: {
      ...apiSnapshot,
      baseURL: apiClient?.baseURL || store.get('apiUrl')
    },
    auditTrail: getAuditTrail(),
    settings: buildSensitiveSettingsSnapshot()
  };
}

// A source build names its commit in the bug report. Reads HEAD and a loose ref only, through a git worktree's .git
// file too; anything else (packed refs, an installed build) gives null. Never throws.
function readSourceCommit() {
  if (app.isPackaged) {
    return null;
  }

  try {
    const repoRoot = path.join(__dirname, '..');
    let gitDir = path.join(repoRoot, '.git');
    let commonDir = gitDir;
    if (fs.statSync(gitDir).isFile()) {
      gitDir = path.resolve(repoRoot, /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(gitDir, 'utf8'))[1].trim());
      commonDir = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim());
    }

    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    const ref = /^ref: (refs\/[\w./-]+)$/.exec(head)?.[1];
    const sha = ref && !ref.includes('..') ? fs.readFileSync(path.join(commonDir, ref), 'utf8').trim() : head;
    return /^[0-9a-f]{40}$/.test(sha) ? sha.slice(0, 7) : null;
  } catch {
    return null;
  }
}

// Everything the bug report prints, read on this PC only: no network call, no journal parse, no names, paths or
// tokens. Works signed out too, so the sign-in screen can report a failed sign-in.
function collectBugReportInput() {
  const profile = getActiveProfile();
  const apiUrl = store.get('apiUrl');
  const poePath = store.get('poePath');
  const auditTrail = getAuditTrail();
  let journalBytes = null;
  if (profile && /^[A-Za-z0-9_-]{1,64}$/.test(profile.id || '')) {
    try {
      journalBytes = fs.statSync(path.join(app.getPath('userData'), 'profiles', profile.id, 'journal.json')).size;
    } catch {
      // No journal yet.
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    app: {
      version: app.getVersion(),
      isPackaged: app.isPackaged,
      commit: readSourceCommit(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node
    },
    os: { platform: process.platform, release: os.release(), arch: process.arch },
    settings: {
      ...buildSafeSettingsSnapshot(),
      customServer: typeof apiUrl === 'string' && apiUrl !== DEFAULT_API_URL,
      clientTxtFound: isValidPoePath(poePath) && fs.existsSync(poePath)
    },
    signedIn: Boolean(profile),
    // Whether GGG renews this device sign-in, and how long it has left: never the tokens themselves.
    poeDevice: {
      connected: Boolean(poeApiClient?.isAuthenticated()),
      renewable: Boolean(poeApiClient?.canRenew()),
      hoursLeft: poeApiClient?.tokenExpiresAt ? Math.max(0, Math.round((poeApiClient.tokenExpiresAt - Date.now()) / 360000) / 10) : null
    },
    sessionActive: currentSession?.status === 'active',
    localData: {
      journalBytes,
      mapResults: profile ? getStoredMapResults().length : null,
      activityEntries: auditTrail.length
    },
    errors: readRecentErrors(20),
    // Keys and times only: the values can hold map names.
    activity: auditTrail.slice(-10).reverse().map((entry) => ({ key: entry?.key, createdAt: entry?.createdAt }))
  };
}

// Opening a report view builds the text again under a new id. Builds synchronously, so replies keep request order
// and the last preview always matches the cache.
function getBugReport() {
  const input = collectBugReportInput();
  bugReport = {
    id: (bugReport?.id ?? 0) + 1,
    // Log lines were redacted when written; the whole report is redacted again with today's names and paths.
    text: bugReportModel.redactText(bugReportModel.buildBugReportText(input), refreshRedactionTargets()),
    issueUrl: bugReportModel.buildIssueUrl(bugReportModel.buildIssueFields(input))
  };
  return { text: bugReport.text, reportId: bugReport.id };
}

// Copies the report the user last saw. Any other id means the view still shows older text: nothing is copied and the
// renderer loads the report again.
async function copyBugReportToClipboard(reportId) {
  if (!Number.isSafeInteger(reportId) || reportId !== bugReport?.id) {
    return { stale: true };
  }

  await clipboard.writeText(bugReport.text);
  return { copied: true };
}

function escapeHtml(str) {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function renderBrowserCallbackPage(title, message) {
  const safeTitle = escapeHtml(title);
  const safeMessage = escapeHtml(message);
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${APP_NAME}</title>
    <style>
      body { margin: 0; font-family: Segoe UI, sans-serif; background: #100c0a; color: #f1ebe2; }
      main { min-height: 100vh; display: grid; place-items: center; padding: 24px; }
      section { max-width: 420px; width: 100%; border: 1px solid rgba(198,161,91,0.18); background: rgba(20,15,12,0.92); border-radius: 18px; padding: 28px; box-shadow: 0 24px 80px rgba(0,0,0,0.45); }
      h1 { margin: 0 0 12px; font-size: 24px; letter-spacing: 0.08em; text-transform: uppercase; color: #c6a15b; }
      p { margin: 0; line-height: 1.6; color: #d3c4af; }
    </style>
  </head>
  <body>
    <main>
      <section>
        <h1>${safeTitle}</h1>
        <p>${safeMessage}</p>
      </section>
    </main>
  </body>
</html>`;
}

function createTrayIcon() {
  const trayIconPath = path.join(__dirname, 'src', 'assets', 'tray-icon.png');
  const appIconPath = path.join(__dirname, 'src', 'assets', 'icon.png');
  const fallbackIconPath = path.join(__dirname, 'src', 'assets', 'icon.ico');
  const sourcePath = fs.existsSync(trayIconPath)
    ? trayIconPath
    : (fs.existsSync(appIconPath) ? appIconPath : fallbackIconPath);
  const image = nativeImage.createFromPath(sourcePath);
  const size = process.platform === 'win32' ? 16 : 18;
  return image.resize({ width: size, height: size });
}

function showMainWindow(targetPage = null) {
  if (!mainWindow) {
    createMainWindow();
  }

  if (!mainWindow) return;

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }

  mainWindow.show();
  mainWindow.focus();

  if (targetPage) {
    mainWindow.webContents.send('navigate', targetPage);
  }

  refreshTrayMenu();
}

function hideMainWindowToTray(showHint = false) {
  if (!mainWindow) return;

  mainWindow.hide();
  refreshTrayMenu();

  if (showHint && !trayHintShown) {
    trayHintShown = true;
    showNotification(APP_NAME, t('trayStillRunning'));
  }
}

function toggleMainWindowVisibility() {
  if (!mainWindow || !mainWindow.isVisible()) {
    showMainWindow();
    // Reset hint so it can be shown again on next minimize.
    trayHintShown = false;
    return;
  }

  hideMainWindowToTray(false);
}

function refreshTrayMenu() {
  if (!tray) return;

  const isVisible = Boolean(mainWindow?.isVisible());
  const contextMenu = Menu.buildFromTemplate([
    {
      label: isVisible ? t('trayHide') : t('trayOpen'),
      click: () => {
        if (isVisible) {
          hideMainWindowToTray(false);
        } else {
          showMainWindow();
        }
      }
    },
    { type: 'separator' },
    {
      label: t('trayDashboard'),
      click: () => showMainWindow('dashboard')
    },
    {
      label: t('traySessions'),
      click: () => showMainWindow('sessions')
    },
    {
      label: t('trayCurrency'),
      click: () => showMainWindow('currency')
    },
    {
      label: t('traySettings'),
      click: () => showMainWindow('settings')
    },
    { type: 'separator' },
    // These two bring the window to the front, where OS notifications are held back, so the outcome shows in the app.
    {
      label: t('trayNewSession'),
      click: () => {
        showMainWindow('dashboard');
        startNewSession().catch((error) => mainWindow?.webContents.send(
          'tray-action',
          error?.message === 'JOURNAL_UNREADABLE' ? 'startMapJournalUnreadable' : 'startMapFailed'
        ));
      }
    },
    { type: 'separator' },
    {
      label: t('trayQuit'),
      click: () => {
        app.isQuiting = true;
        app.quit();
      }
    }
  ]);

  tray.setToolTip(APP_NAME);
  tray.setContextMenu(contextMenu);
}

function getTrackerContextDefaults(overrides = {}) {
  const { activeVersion, league } = resolveLeagueContext(overrides);

  return {
    poeVersion: activeVersion,
    league
  };
}

function resolveLeagueContext(overrides = {}, readSetting = (key) => store.get(key)) {
  const overrideVersion = overrides.activeVersion || overrides.poeVersion;
  const detectedVersion = gameDetector ? gameDetector.getDetectedGame() : null;
  const lastDetectedVersion = normalizePoeVersion(readSetting('lastDetectedPoeVersion'));
  const storedVersion = normalizePoeVersion(readSetting('poeVersion'));
  const activeVersion = normalizePoeVersion(overrideVersion)
    || normalizePoeVersion(detectedVersion)
    || lastDetectedVersion
    || storedVersion
    || 'poe1';
  const leagueKey = getLeagueKeyForVersion(activeVersion);
  const storedLeague = readSetting(leagueKey);
  const legacyLeague = getLegacyDefaultLeagueForVersion(activeVersion, readSetting);
  const league = String(overrides.league ?? storedLeague ?? legacyLeague ?? 'Standard').trim() || 'Standard';

  return {
    activeVersion,
    leagueKey,
    league
  };
}

function normalizePositiveRate(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function readLocalChaosPrice(itemName, poeVersion) {
  if (!priceService || priceService.poeVersion !== poeVersion) {
    return null;
  }

  const localPrice = priceService.getPriceInfo(itemName);
  return normalizePositiveRate(localPrice?.chaosValue);
}

// Divine and Mirror rates come from the local poe.ninja cache, synced for the league first if needed. `cacheOnly`
// reads what the cache already holds for the league and never starts a sync.
async function getProfitCurrencyRates(options = {}) {
  const { activeVersion: poeVersion, league } = resolveLeagueContext(options);
  if (!options.cacheOnly) {
    await priceService.ensureSynced(league, poeVersion).catch(() => {});
  }
  const cached = !options.cacheOnly || priceService.league === league;
  const divineChaos = cached ? readLocalChaosPrice('Divine Orb', poeVersion) : null;
  const mirrorChaos = cached ? readLocalChaosPrice('Mirror of Kalandra', poeVersion) : null;

  return {
    poeVersion,
    league,
    divineChaos,
    mirrorChaos,
    sources: {
      divine: divineChaos ? 'local-price-service' : 'unavailable',
      mirror: mirrorChaos ? 'local-price-service' : 'unavailable'
    }
  };
}

// The Currency page lists the loaded game and league at once. It waits behind the price service's sync queue (a
// session's full sync takes a while) only when the price list does not hold them yet. `cacheOnly` (the page's reload
// after prices-updated) never waits or syncs: it answers prices null when the list holds another game or league.
async function getCurrencyPrices(params = {}) {
  const { activeVersion: poeVersion, league } = resolveLeagueContext(params);
  const loaded = priceService.poeVersion === poeVersion
    && priceService.league === league
    && priceService.getStatus().itemCount > 0;
  if (!loaded && params.cacheOnly) {
    return { prices: null, count: 0, total: 0, typeCounts: {}, syncedTypes: [], league, poeVersion, updatedAt: null, rates: {} };
  }
  const status = loaded ? priceService.getStatus() : await priceService.ensureSynced(league, poeVersion);
  if (!status.itemCount) {
    // poe.ninja gave nothing, so the page keeps the kept list if there is one, and its status line says so. Loot and
    // profit still read the price service's own list, which holds nothing now.
    const lastKnown = await getLastKnownCurrencyPrices(params);
    if (lastKnown) {
      return { ...lastKnown, lastKnown: true };
    }
  }
  const { prices, total, typeCounts, syncedTypes } = priceService.queryPrices(params);
  return {
    prices,
    count: prices.length,
    // Matches before the page's limit, prices per item type, and the types the sync read (an empty one has no listings).
    total,
    typeCounts,
    syncedTypes,
    league,
    poeVersion,
    updatedAt: status.lastSync ? new Date(status.lastSync).toISOString() : null,
    // The Divine and Mirror prices of this same list, so the page colours values without a second request.
    rates: {
      divineChaos: readLocalChaosPrice('Divine Orb', poeVersion),
      mirrorChaos: readLocalChaosPrice('Mirror of Kalandra', poeVersion)
    }
  };
}

// The kept list of a league main does not hold yet, for the page to show while its sync runs. It answers null for a
// loaded league, whose prices getCurrencyPrices lists at once, and when no list was kept. The list says when it was
// synced, so the page can say how old it is.
async function getLastKnownCurrencyPrices(params = {}) {
  const { activeVersion: poeVersion, league } = resolveLeagueContext(params);
  const loaded = priceService.poeVersion === poeVersion
    && priceService.league === league
    && priceService.getStatus().itemCount > 0;
  const snapshot = loaded ? null : await priceSnapshots.load(poeVersion, league);
  if (!snapshot) {
    return null;
  }
  const { prices, total, typeCounts, syncedTypes, rates } = PriceService.querySnapshot(snapshot, params);
  return {
    prices,
    count: prices.length,
    total,
    typeCounts,
    syncedTypes,
    league,
    poeVersion,
    updatedAt: new Date(snapshot.syncedAt).toISOString(),
    rates
  };
}

const ITEM_ICON_MAX_NAMES = 200;
const ITEM_ICON_MAX_NAME_LENGTH = 200;

// Art is the same across the leagues of a game, so the newest kept list serves a game the price service does not hold.
function loadItemIconIndex(poeVersion) {
  if (!itemIconIndexes[poeVersion]) {
    itemIconIndexes[poeVersion] = (async () => {
      const index = new Map();
      const league = await priceSnapshots.newestLeague(poeVersion);
      const snapshot = league ? await priceSnapshots.load(poeVersion, league) : null;
      for (const entry of snapshot?.entries || []) {
        if (typeof entry?.name === 'string' && typeof entry.icon === 'string') {
          index.set(entry.name.toLowerCase().trim(), entry.icon);
        }
      }
      return index;
    })().catch(() => new Map());
  }
  return itemIconIndexes[poeVersion];
}

function dropItemIconIndex(poeVersion) {
  if (poeVersion in itemIconIndexes) {
    itemIconIndexes[poeVersion] = null;
  }
}

// Item name -> poe.ninja art URL, for the names it knows. Loot rows saved before art was stored, and manual loot, ask
// for theirs here. Only https art is passed on, because the page puts it in an img.
async function getItemIcons(names, poeVersion) {
  if (poeVersion !== 'poe1' && poeVersion !== 'poe2') {
    return {};
  }
  const wanted = (Array.isArray(names) ? names : [])
    .filter((name) => typeof name === 'string' && name.trim() && name.length <= ITEM_ICON_MAX_NAME_LENGTH)
    .slice(0, ITEM_ICON_MAX_NAMES);
  if (!wanted.length) {
    return {};
  }

  const loaded = Boolean(priceService) && priceService.poeVersion === poeVersion;
  let index = null;
  const icons = {};
  for (const name of wanted) {
    let icon = loaded ? priceService.getPriceInfo(name)?.icon : null;
    // The kept list covers a name the loaded list lacks, and the whole game while its list is still loading.
    if (!icon) {
      index = index || await loadItemIconIndex(poeVersion);
      icon = index.get(name.toLowerCase().trim());
    }
    if (typeof icon === 'string' && icon.startsWith('https://')) {
      icons[name] = icon;
    }
  }
  return icons;
}

async function closePoeAuthServer() {
  if (!poeAuthServer || !poeAuthServer.listening) {
    poeAuthServer = null;
    return;
  }

  await new Promise((resolve) => {
    const server = poeAuthServer;
    server.close(() => resolve());
    // close() waits for every open connection: a browser's keep-alive one, or one a local page holds open on purpose.
    // The response just sent gets a moment to leave first.
    setTimeout(() => server.closeAllConnections(), 250);
  });
  poeAuthServer = null;
}

const POE_AUTH_FALLBACK_PORTS = [34128, 34129, 34130, 34131];

// Reads an OAuth redirect to the loopback server. Any local page or process can reach this port, so only a request with
// this flow's state counts. Anything else is answered here and returns null, and the flow keeps waiting.
function readPoeAuthCallback(req, res, redirectUrl, expectedState) {
  let url = null;
  try {
    url = new URL(req.url, redirectUrl);
  } catch {
    // Not a URL at all, such as "//".
  }

  if (url?.pathname !== redirectUrl.pathname || url.searchParams.get('state') !== expectedState) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('This sign-in link is no longer valid. Return to Juice Journal and try again.');
    return null;
  }

  return { error: url.searchParams.get('error'), code: url.searchParams.get('code') };
}

async function openPoeLoginFlow(startResponse, { redirectUrl, redirectUri, expectedState, codeVerifier }) {
  await closePoeAuthServer();

  return await new Promise((resolve, reject) => {
    const timeout = setTimeout(async () => {
      await closePoeAuthServer();
      reject(new Error('Path of Exile sign-in timed out'));
    }, 3 * 60 * 1000);

    poeAuthServer = http.createServer(async (req, res) => {
      const callback = readPoeAuthCallback(req, res, redirectUrl, expectedState);
      if (!callback) {
        return;
      }

      const { error, code } = callback;

      if (error) {
        clearTimeout(timeout);
        res.writeHead(400, { 'Content-Type': 'text/html' });
        res.end(renderBrowserCallbackPage('Sign-in Failed', 'Return to Juice Journal and try again.'));
        await closePoeAuthServer();
        reject(new Error(error));
        return;
      }

      if (!code) {
        clearTimeout(timeout);
        res.writeHead(400, { 'Content-Type': 'text/html' });
        res.end(renderBrowserCallbackPage('Sign-in Failed', 'The browser callback could not be validated. Return to the app and try again.'));
        await closePoeAuthServer();
        reject(new Error('Invalid callback state'));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(renderBrowserCallbackPage('Signed In', 'You can close this window and return to Juice Journal.'));

      try {
        const result = await apiClient.completePoeLogin({
          code,
          codeVerifier,
          redirectUri,
          state: expectedState,
        });
        clearTimeout(timeout);
        await closePoeAuthServer();
        resolve(result);
      } catch (requestError) {
        clearTimeout(timeout);
        await closePoeAuthServer();
        reject(new Error(requestError.message || 'Failed to complete Path of Exile sign-in'));
      }
    });

    poeAuthServer.on('error', async (error) => {
      clearTimeout(timeout);
      await closePoeAuthServer();
      reject(error);
    });

    const tryListen = (server, port) => {
      return new Promise((resolveListen, rejectListen) => {
        const handleError = (err) => {
          server.removeListener('listening', handleListening);
          rejectListen(err);
        };
        const handleListening = () => {
          server.removeListener('error', handleError);
          resolveListen();
        };
        server.once('error', handleError);
        server.once('listening', handleListening);
        server.listen(port, redirectUrl.hostname);
      });
    };

    const primaryPort = Number(redirectUrl.port);
    const tryListenWithFallbacks = async () => {
      try {
        await tryListen(poeAuthServer, primaryPort);
      } catch (err) {
        if (err.code !== 'EADDRINUSE') throw err;
        for (const fallbackPort of POE_AUTH_FALLBACK_PORTS) {
          try {
            await tryListen(poeAuthServer, fallbackPort);
            return; // Success
          } catch (fallbackErr) {
            if (fallbackErr.code !== 'EADDRINUSE') throw fallbackErr;
          }
        }
        throw err; // Re-throw original EADDRINUSE if all ports failed
      }
    };

    tryListenWithFallbacks()
      .then(async () => {
        try {
          const parsedAuthUrl = new URL(startResponse.authUrl);
          if (parsedAuthUrl.protocol !== 'https:' && parsedAuthUrl.protocol !== 'http:') {
            throw new Error('Invalid auth URL scheme — only https/http allowed');
          }
          await openAuthUrlInBrowser(startResponse.authUrl);
        } catch (error) {
          clearTimeout(timeout);
          await closePoeAuthServer();
          reject(error);
        }
      })
      .catch(async (error) => {
        clearTimeout(timeout);
        await closePoeAuthServer();
        reject(error);
      });
  });
}

function isAllowedExternalAuthUrl(authUrl) {
  try {
    const parsed = new URL(authUrl);
    if (parsed.protocol !== 'https:') {
      return false;
    }

    if (parsed.username || parsed.password) {
      return false;
    }

    const hostname = parsed.hostname.toLowerCase();
    return hostname === 'pathofexile.com' || hostname === 'www.pathofexile.com';
  } catch {
    return false;
  }
}

function openUrlWithWindowsFallback(authUrl, originalError) {
  return new Promise((resolve, reject) => {
    // -Command joins every later argument into the script text, so the URL
    // goes through the environment and PowerShell only ever reads it as a string.
    execFile(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        'Start-Process -FilePath $env:JJ_OPEN_URL'
      ],
      {
        windowsHide: true,
        env: { ...process.env, JJ_OPEN_URL: authUrl }
      },
      (fallbackError) => {
        if (fallbackError) {
          reject(originalError);
          return;
        }
        resolve();
      }
    );
  });
}

function openAuthUrlInBrowser(authUrl) {
  if (!isAllowedExternalAuthUrl(authUrl)) {
    throw new Error('Invalid external auth URL');
  }

  return shell.openExternal(authUrl).catch((error) => {
    if (process.platform !== 'win32') {
      throw error;
    }

    return openUrlWithWindowsFallback(authUrl, error);
  });
}

// Opens a poe.ninja page in the browser: the player's character, or the builds of their class in their league. Main
// builds the address, so the renderer can open nothing but a poe.ninja page.
async function openPoeNinjaPage(request = {}) {
  const poeVersion = request?.poeVersion === 'poe2' ? 'poe2' : 'poe1';
  let url = null;
  if (request?.kind === 'character') {
    // A name poe.ninja could not take: the profile, which lists the account's characters.
    url = poeNinjaLinks.characterUrl({ poeVersion, accountName: request.accountName, characterName: request.characterName })
      || poeNinjaLinks.profileUrl({ poeVersion, accountName: request.accountName });
  } else if (request?.kind === 'builds') {
    let leagueSlug = null;
    try {
      leagueSlug = poeNinjaLinks.findBuildLeagueSlug(await priceService?.getIndexState(poeVersion), request.league);
    } catch {
      // poe.ninja's league list could not be read: its builds page, where the player picks the league.
    }
    url = poeNinjaLinks.buildsUrl({ poeVersion, leagueSlug, className: request.className });
  }
  if (!url) {
    return { opened: false };
  }

  try {
    await shell.openExternal(url);
    return { opened: true };
  } catch (error) {
    if (process.platform === 'win32') {
      try {
        await openUrlWithWindowsFallback(url, error);
        return { opened: true };
      } catch {
        // Nothing more to try.
      }
    }
    return { opened: false };
  }
}

// Opens GitHub's new-issue form in the browser. Only main builds the URL, and the report itself is never in it.
async function openBugReportIssue(url) {
  if (
    typeof url !== 'string'
    || !url.startsWith(`${bugReportModel.REPORT_ISSUE_URL}?`)
    || url.length > bugReportModel.ISSUE_URL_MAX_LENGTH
  ) {
    throw new Error('Invalid bug report URL');
  }

  try {
    await shell.openExternal(url);
    return { opened: true };
  } catch (error) {
    if (process.platform === 'win32') {
      try {
        await openUrlWithWindowsFallback(url, error);
        return { opened: true };
      } catch {
        // The renderer names the address instead.
      }
    }
    return { opened: false, url: bugReportModel.REPORT_ISSUE_URL };
  }
}

// Copies first, so the report is on the clipboard by the time the issue form opens.
async function copyAndOpenBugReportIssue(reportId) {
  const copied = await copyBugReportToClipboard(reportId);
  if (copied.stale) {
    return copied;
  }
  return { ...copied, ...(await openBugReportIssue(bugReport.issueUrl)) };
}

// Settings > Data: bytes under target. Never follows a symlink or junction; an entry that vanished, is locked or
// unreadable counts as 0, so this never throws. One entry at a time: the browser cache holds many files, and the
// app's own file and network calls share the thread pool with this walk.
async function getPathSize(target) {
  try {
    const stats = await fs.promises.lstat(target);
    if (stats.isSymbolicLink()) {
      return 0;
    }
    if (!stats.isDirectory()) {
      return stats.size;
    }
    let total = 0;
    for (const entry of await fs.promises.readdir(target, { withFileTypes: true })) {
      if (!entry.isSymbolicLink()) {
        total += await getPathSize(path.join(target, entry.name));
      }
    }
    return total;
  } catch {
    return 0;
  }
}

// Only Settings > Data shows the folder path; it never goes into the bug report, the error log or a toast. A data
// folder moved behind a junction is measured at its target; links inside it are still skipped.
function getLocalDataSummary() {
  if (!localDataSummaryLoad) {
    const folderPath = app.getPath('userData');
    localDataSummaryLoad = fs.promises.realpath(folderPath)
      .catch(() => folderPath)
      .then(async (root) => ({ folderPath, totalBytes: await getPathSize(root) }))
      .finally(() => {
        localDataSummaryLoad = null;
      });
  }
  return localDataSummaryLoad;
}

// Opens the data folder in File Explorer. The OS error text can name the path, so only a flag goes back.
async function openDataFolder() {
  try {
    return { opened: !(await shell.openPath(app.getPath('userData'))) };
  } catch {
    return { opened: false };
  }
}

// One confirm in main (Cancel is the default), then the activity log and the error log. Writes no activity entry about
// the clearing and answers with step names only, because fs error texts name the full path.
async function clearLogs() {
  if (dataActionRunning) {
    return { busy: true };
  }

  dataActionRunning = true;
  try {
    let choice;
    try {
      choice = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        buttons: [t('dataClearLogsConfirm'), t('promptCancel')],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        title: t('dataClearLogsTitle'),
        message: t('dataClearLogsMessage'),
        detail: t('dataClearLogsDetail')
      });
    } catch {
      // Returned, not thrown: Electron logs a failed handler, and that line would go into the error log.
      return { cleared: false, failed: ['confirm'] };
    }
    if (choice.response !== 0) {
      return { canceled: true };
    }

    const failed = [];
    try {
      setAuditTrail([]);
    } catch {
      failed.push('activityLog');
    }
    if (await clearErrorLog()) {
      // The next read of an unreadable journal says so again, so a report built afterwards still names the cause.
      unreadableJournalProfileId = null;
    } else {
      failed.push('errorLog');
    }
    // The cached report lists both logs: Copy now reports stale and the view builds the report again.
    bugReport = null;
    return failed.length ? { cleared: false, failed } : { cleared: true };
  } finally {
    dataActionRunning = false;
  }
}

// The journal notice's Start a new journal. One confirm in main (Cancel is the default), then journal.json is renamed
// to journal.broken-<date>-<time>.json in the same profile folder, so the next read starts an empty journal. Never
// deletes or overwrites a file and leaves a journal that can be read alone. Answers with a reason only, because fs
// error texts name the full path.
async function startNewJournal() {
  if (dataActionRunning) {
    return { started: false, reason: 'busy' };
  }

  dataActionRunning = true;
  // Only a journal that readJournal finds unreadable is set aside. One it can read is left alone, and one it cannot open
  // at all (another program holds it: EBUSY, EPERM) is a failure, not a journal that can be read now.
  const keepReason = () => {
    try {
      readJournal();
      return 'readable';
    } catch (error) {
      return error?.code === 'JOURNAL_UNREADABLE' ? null : 'failed';
    }
  };
  try {
    let reason = keepReason();
    if (reason) {
      return { started: false, reason };
    }

    // Unreadable means getJournalStore accepted this id.
    const profileId = getActiveProfile().id;
    let choice;
    try {
      choice = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        buttons: [t('dataNewJournalConfirm'), t('promptCancel')],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        title: t('dataNewJournalTitle'),
        message: t('dataNewJournalMessage'),
        detail: t('dataNewJournalDetail')
      });
    } catch {
      return { started: false, reason: 'failed' };
    }
    if (choice.response !== 0) {
      return { started: false, reason: 'canceled' };
    }
    // The confirm was about the journal of the profile signed in when it opened.
    if (getActiveProfile()?.id !== profileId) {
      return { started: false, reason: 'canceled' };
    }
    // The file may have been repaired, or locked, while the confirm was open.
    reason = keepReason();
    if (reason) {
      return { started: false, reason };
    }

    const profileDir = path.join(app.getPath('userData'), 'profiles', profileId);
    const now = new Date();
    const pad = (value) => String(value).padStart(2, '0');
    const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
    const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    // A rename replaces an existing file, so an earlier broken journal from the same second makes this one numbered.
    let target = path.join(profileDir, `journal.broken-${date}-${time}.json`);
    for (let copy = 2; fs.existsSync(target); copy += 1) {
      target = path.join(profileDir, `journal.broken-${date}-${time}-${copy}.json`);
    }
    try {
      fs.renameSync(path.join(profileDir, 'journal.json'), target);
    } catch {
      // EBUSY or EPERM while another program holds the file; nothing changed.
      return { started: false, reason: 'failed' };
    }

    journalStore = null;
    unreadableJournalProfileId = null;
    currentSession = null;
    try {
      updateOverlayWindow();
      appendAuditTrail('auditJournalStarted');
    } catch {
      // The broken file is set aside already, so a locked config.json must not turn this into a failure.
    }
    return { started: true };
  } finally {
    dataActionRunning = false;
  }
}

// Settings > Data: Delete everything. The renderer's own dialog asked first (a checkbox, Cancel focused), so main does
// not ask again. Signs out without ending the active run, removes every profile folder (journals that cannot be read
// and journal.broken-* files too; none is read), the caches and the logs, resets every setting but the language and
// clears the window's browser cache and storage, then restarts at the sign-in screen. Answers with step names only,
// because fs error texts name the full path. If a step fails nothing restarts and the app goes on as before a sign-in.
async function deleteAllLocalData() {
  if (dataActionRunning) {
    return { deleted: false, reason: 'busy' };
  }

  dataActionRunning = true;
  let restarting = false;
  try {
    // Nothing may write the error log, an inventory read, a journal or the settings back meanwhile. The run is dropped before
    // the first wait, so a quit or a new map from the tray cannot end it into the journal while the files go.
    errorLogState.disabled = true;
    globalShortcut.unregisterAll();
    scanHotkeysActive = false;
    clearInterval(scanHotkeyGateInterval);
    scanHotkeyGateInterval = null;
    if (logParser) {
      logParser.stop();
    }
    if (gameDetector) {
      gameDetector.stop();
    }

    const failed = [];
    try {
      handleLogout();
    } catch {
      // A config.json held by another program stops the sign-out at its first write; the run and the tokens in memory
      // go anyway.
      failed.push('signOut');
      currentSession = null;
      poeApiClient?.clearTokens();
      apiClient?.setToken(null);
    }
    journalStore = null;
    learnedArtStore = null;
    learnedArtHeld = true;
    unreadableJournalProfileId = null;
    bugReport = null;
    const priceSnapshotWrites = priceSnapshots?.stop();

    // A write under way would put its folder back after the removal below. It never rejects.
    await priceSnapshotWrites;

    const userData = app.getPath('userData');
    // Generic folder names: at a drive root they could belong to other programs.
    if (path.isAbsolute(userData) && path.dirname(userData) !== userData) {
      // Partitions is left over from the Overwolf version, ocr-cache from the OCR loot scan of older installs.
      for (const folder of ['profiles', 'icon-cache', 'price-snapshots', 'learned-art', 'ocr-cache', 'logs', 'Partitions']) {
        let removed = false;
        for (let attempt = 1; !removed && attempt <= DELETE_ALL_FOLDER_ATTEMPTS; attempt += 1) {
          if (attempt > 1) {
            await new Promise((resolve) => setTimeout(resolve, DELETE_ALL_FOLDER_RETRY_MS));
          }
          try {
            await fs.promises.rm(path.join(userData, folder), { recursive: true, force: true });
            removed = true;
          } catch {
            // A file another program holds open; the last attempt names the folder.
          }
        }
        if (!removed) {
          failed.push(folder);
        }
      }
    } else {
      failed.push('userData');
    }
    errorLogState.recent.clear();

    // The raw value: getLanguage folds a language the main process has no strings for to English.
    try {
      const language = store.get('language');
      store.clear();
      store.set('language', typeof language === 'string' ? language : 'en');
    } catch {
      failed.push('settings');
    }

    // The app uses the default session only.
    try {
      const { defaultSession } = require('electron').session;
      await withTimeout(defaultSession.clearCache(), BROWSER_DATA_CLEAR_TIMEOUT_MS);
      await withTimeout(defaultSession.clearStorageData(), BROWSER_DATA_CLEAR_TIMEOUT_MS);
    } catch {
      failed.push('browserData');
    }

    if (failed.length) {
      // Signed out, as at startup before a sign-in. After a failed sign-out the
      // profile may still be the active one, so nothing that writes a journal starts again.
      if (!failed.includes('signOut')) {
        try {
          scanHotkeyGateInterval = setInterval(syncScanHotkeys, SCAN_HOTKEY_GATE_INTERVAL_MS);
          if (gameDetector) {
            gameDetector.start();
          }
          // A game check already under way can have started a parser after the stop.
          if (!logParser?.isRunning) {
            setupLogParser();
          }
        } catch {
          // Client.txt can vanish between the parser's check and its start; the answer stays the failed steps.
        }
      }
      return { deleted: false, reason: 'failed', failed };
    }

    // The normal quit path. dataActionRunning and the disabled error log stay set until the process exits, so a second
    // call answers busy and cannot restart twice, and the warning the quit prints about the missing sign-in cannot
    // create logs/ again.
    restarting = true;
    app.relaunch();
    app.quit();
    return { deleted: true };
  } finally {
    if (!restarting) {
      errorLogState.disabled = false;
      dataActionRunning = false;
      priceSnapshots?.resume();
      // A delete that failed part way may have left the pictures; they are read again from what is on disk.
      learnedArtHeld = false;
      learnedArtStore = null;
    }
  }
}

async function openPoeLinkFlow(startResponse, { redirectUrl, redirectUri, expectedState, codeVerifier }) {
  await closePoeAuthServer();

  return await new Promise((resolve, reject) => {
    const timeout = setTimeout(async () => {
      await closePoeAuthServer();
      reject(new Error('Path of Exile linking timed out'));
    }, 3 * 60 * 1000);

    poeAuthServer = http.createServer(async (req, res) => {
      const callback = readPoeAuthCallback(req, res, redirectUrl, expectedState);
      if (!callback) {
        return;
      }

      const { error, code } = callback;

      if (error) {
        clearTimeout(timeout);
        res.writeHead(400, { 'Content-Type': 'text/html' });
        res.end(renderBrowserCallbackPage('Linking Failed', 'Return to Juice Journal and try the connection again.'));
        await closePoeAuthServer();
        reject(new Error(error));
        return;
      }

      if (!code) {
        clearTimeout(timeout);
        res.writeHead(400, { 'Content-Type': 'text/html' });
        res.end(renderBrowserCallbackPage('Linking Failed', 'The browser callback could not be validated. Return to the app and try again.'));
        await closePoeAuthServer();
        reject(new Error('Invalid callback state'));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(renderBrowserCallbackPage('Account Linked', 'You can close this window and continue in Juice Journal.'));

      try {
        const result = await apiClient.completePoeConnect({
          code,
          codeVerifier,
          redirectUri,
          state: expectedState,
        });
        clearTimeout(timeout);
        await closePoeAuthServer();
        resolve(result);
      } catch (requestError) {
        clearTimeout(timeout);
        await closePoeAuthServer();
        reject(new Error(requestError.message || 'Failed to complete Path of Exile linking'));
      }
    });

    poeAuthServer.on('error', async (error) => {
      clearTimeout(timeout);
      await closePoeAuthServer();
      reject(error);
    });

    const tryListen = (server, port) => {
      return new Promise((resolveListen, rejectListen) => {
        const handleError = (err) => {
          server.removeListener('listening', handleListening);
          rejectListen(err);
        };
        const handleListening = () => {
          server.removeListener('error', handleError);
          resolveListen();
        };
        server.once('error', handleError);
        server.once('listening', handleListening);
        server.listen(port, redirectUrl.hostname);
      });
    };

    const primaryPort = Number(redirectUrl.port);
    const tryListenWithFallbacks = async () => {
      try {
        await tryListen(poeAuthServer, primaryPort);
      } catch (err) {
        if (err.code !== 'EADDRINUSE') throw err;
        for (const fallbackPort of POE_AUTH_FALLBACK_PORTS) {
          try {
            await tryListen(poeAuthServer, fallbackPort);
            return;
          } catch (fallbackErr) {
            if (fallbackErr.code !== 'EADDRINUSE') throw fallbackErr;
          }
        }
        throw err;
      }
    };

    tryListenWithFallbacks()
      .then(async () => {
        try {
          const parsedAuthUrl = new URL(startResponse.authUrl);
          if (parsedAuthUrl.protocol !== 'https:' && parsedAuthUrl.protocol !== 'http:') {
            throw new Error('Invalid auth URL scheme — only https/http allowed');
          }
          await openAuthUrlInBrowser(startResponse.authUrl);
        } catch (error) {
          clearTimeout(timeout);
          await closePoeAuthServer();
          reject(error);
        }
      })
      .catch(async (error) => {
        clearTimeout(timeout);
        await closePoeAuthServer();
        reject(error);
      });
  });
}

// Waits on the loopback redirect for one authorization code. The redirect URI is registered with GGG, so only
// its exact port is used.
async function waitForPoeAuthorizationCode({ authUrl, redirectUri, expectedState }) {
  await closePoeAuthServer();
  const redirectUrl = new URL(redirectUri);

  return await new Promise((resolve, reject) => {
    const finish = async (error, code) => {
      clearTimeout(timeout);
      await closePoeAuthServer();
      if (error) {
        reject(error);
      } else {
        resolve(code);
      }
    };
    const timeout = setTimeout(() => finish(new Error('Path of Exile sign-in timed out')), 3 * 60 * 1000);

    poeAuthServer = http.createServer((req, res) => {
      const callback = readPoeAuthCallback(req, res, redirectUrl, expectedState);
      if (!callback) {
        return;
      }

      const { error, code } = callback;
      if (error || !code) {
        res.writeHead(400, { 'Content-Type': 'text/html' });
        res.end(renderBrowserCallbackPage('Sign-in Failed', 'Return to Juice Journal and try again.'));
        finish(new Error(error || 'Invalid callback state'));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(renderBrowserCallbackPage('Connected', 'You can close this window and return to Juice Journal.'));
      finish(null, code);
    });
    poeAuthServer.on('error', (error) => finish(error));
    poeAuthServer.listen(Number(redirectUrl.port), redirectUrl.hostname, () => {
      Promise.resolve()
        .then(() => openAuthUrlInBrowser(authUrl))
        .catch((error) => finish(error));
    });
  });
}

// Signs this device in to Path of Exile with the app's public client (PKCE), so character data goes from GGG
// straight to this machine. Separate from the account sign-in; the tokens stay here, encrypted with safeStorage.
async function connectPoeDevice() {
  const redirectUri = process.env.POE_REDIRECT_URI || 'http://127.0.0.1:34127/oauth/poe/callback';
  const state = crypto.randomUUID();
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

  const code = await waitForPoeAuthorizationCode({
    authUrl: poeApiClient.buildAuthorizeUrl({ redirectUri, codeChallenge, state }),
    redirectUri,
    expectedState: state
  });
  return await poeApiClient.exchangeCode({ code, codeVerifier, redirectUri });
}

function dropPoeDeviceConnection() {
  poeApiClient.clearTokens();
  persistPoeClientTokens(null);
}

// Signing in on this device opens (or creates) the account's local profile.
async function signInWithPoe() {
  const account = await connectPoeDevice();
  if (!account?.sub) {
    dropPoeDeviceConnection();
    throw new Error(t('poeNoAccountId'));
  }

  const profile = findOrCreateLocalProfile(account);
  // The profile becomes active only after the old data has moved, so a failed move is retried next time.
  migrateLegacyUserData(profile);
  store.set('activeProfileId', profile.id);
  try {
    loadActiveSession();
  } catch (error) {
    // An unreadable journal must not undo the sign-in: the profile opens without an active session.
    console.warn('Unable to load active session after sign-in', error);
  }
  appendAuditTrail('auditLogin');
  return profile;
}

// Reconnecting keeps the profile, so it must be the same Path of Exile account. Another account's sign-in is refused
// and the profile keeps the connection it had: signing in with the wrong account must not cost the player their own.
async function reconnectPoeDevice() {
  const previous = poeApiClient.getTokens();
  const account = await connectPoeDevice();
  if (account?.sub !== getActiveProfile()?.poeSub) {
    if (previous?.accessToken) {
      poeApiClient.setTokens(previous);
      persistPoeClientTokens(previous);
    } else {
      dropPoeDeviceConnection();
    }
    const error = new Error(t('poeDifferentAccount'));
    error.code = 'POE_DIFFERENT_ACCOUNT';
    throw error;
  }
}

function normalizeDeviceCharacter(character, poeVersion) {
  return {
    id: String(character?.id || ''),
    name: String(character?.name || ''),
    level: Number(character?.level) || 0,
    class: character?.class || null,
    league: character?.league || null,
    poeVersion,
    current: character?.current === true
  };
}

async function getPoeDeviceCharacters(poeVersion) {
  const version = normalizePoeVersion(poeVersion);
  if (!version || !poeApiClient.isAuthenticated()) {
    return { connected: poeApiClient.isAuthenticated(), characters: null };
  }

  try {
    const characters = (await poeApiClient.listCharacters(version))
      .map((character) => normalizeDeviceCharacter(character, version))
      .filter((character) => character.id && character.name);
    return { connected: true, characters };
  } catch (error) {
    if (error.code === 'POE_AUTH_EXPIRED') {
      return { connected: false, characters: null, error: 'auth_expired' };
    }
    return {
      connected: true,
      characters: null,
      error: error.code === 'POE_RATE_LIMITED' ? 'rate_limited' : 'unavailable',
      retryAfter: error.retryAfter || null
    };
  }
}

function persistPoeClientTokens(tokens) {
  if (tokens?.accessToken) {
    persistPoeTokens(tokens);
    return;
  }
  store.delete('poeOAuthTokensEncrypted');
  store.delete('poeOAuthTokens');
}

// Development mode controls.
const isDev = !app.isPackaged;
const forceLiveAuth = process.env.JUICE_JOURNAL_FORCE_LIVE_AUTH === '1'
  || process.argv.includes('--force-live-auth');
const shouldOpenDevTools = process.env.JUICE_JOURNAL_OPEN_DEVTOOLS === '1'
  || process.argv.includes('--devtools');

function createWindowIcon() {
  const image = nativeImage.createFromPath(APP_ICON_PATH);
  return image.isEmpty() ? APP_ICON_PATH : image;
}

function getTrustedRendererUrl(entryFile) {
  return pathToFileURL(path.join(__dirname, 'src', entryFile)).toString();
}

function hardenWindowNavigation(windowRef, entryFile) {
  const allowedUrl = getTrustedRendererUrl(entryFile);

  windowRef.webContents.on('will-navigate', (event, url) => {
    if (url !== allowedUrl) {
      event.preventDefault();
    }
  });

  windowRef.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

// Renderer errors (uncaught throws and rejections, console.error) go to the error log. The listener takes only the
// details object: Electron 41 warns about listeners that declare the old positional arguments.
function attachRendererErrorCapture(windowRef, source) {
  windowRef.webContents.on('console-message', (details) => {
    if (!bugReportModel.shouldRecordRendererMessage(details)) {
      return;
    }

    // Only the file name: the full source URL holds the install folder.
    const where = details.sourceId ? ` (${path.basename(String(details.sourceId))}:${details.lineNumber})` : '';
    recordError(source, 'error', `${details.message}${where}`);
  });
}

function getRendererWindow(kind) {
  return kind === 'overlay' ? overlayWindow : mainWindow;
}

function getAllowedIpcRendererKinds(channel) {
  return IPC_RENDERER_SCOPES[channel] || ['main'];
}

function isTrustedRenderer(event, kind) {
  const sender = event?.sender;
  const frame = event?.senderFrame;
  const windowRef = getRendererWindow(kind);
  const entryFile = TRUSTED_RENDERER_FILES[kind];

  if (!sender || !frame || !windowRef || !entryFile || windowRef.isDestroyed?.()) {
    return false;
  }

  if (sender !== windowRef.webContents || frame !== sender.mainFrame) {
    return false;
  }

  return frame.url === getTrustedRendererUrl(entryFile);
}

function assertTrustedIpcSender(event, allowedKinds, channel = 'unknown') {
  const allowed = Array.isArray(allowedKinds) ? allowedKinds : [allowedKinds];
  if (!allowed.some((kind) => isTrustedRenderer(event, kind))) {
    throw new Error(`Unauthorized IPC sender for ${channel}`);
  }
}

function createValidatedIpcHandler(channel, allowedKinds, handler) {
  return async (event, ...args) => {
    assertTrustedIpcSender(event, allowedKinds, channel);
    return await handler(event, ...args);
  };
}

function installValidatedIpcHandle() {
  if (validatedIpcHandleInstalled) {
    return;
  }

  const rawHandle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, handler) => rawHandle(
    channel,
    createValidatedIpcHandler(channel, getAllowedIpcRendererKinds(channel), handler)
  );
  validatedIpcHandleInstalled = true;
}

/**
 * Create the main window.
 */
function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 1180,
    minHeight: 820,
    show: false,
    frame: false,
    backgroundColor: '#0d0e12',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false
    },
    icon: createWindowIcon(),
    title: APP_NAME
  });
  mainWindow.setIcon(createWindowIcon());
  hardenWindowNavigation(mainWindow, TRUSTED_RENDERER_FILES.main);
  attachRendererErrorCapture(mainWindow, 'renderer');

  // Load the dashboard shell.
  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));

  if (shouldOpenDevTools) {
    mainWindow.webContents.openDevTools();
  }

  // Pencere kapatildiginda gizle (tamamen kapatma)
  mainWindow.on('close', (event) => {
    if (!app.isQuiting) {
      event.preventDefault();
      hideMainWindowToTray(true);
    }
  });

  mainWindow.on('show', () => {
    refreshTrayMenu();
  });

  mainWindow.on('hide', () => {
    refreshTrayMenu();
  });

  // Pencere kapandiginda temizle
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// The overlay sits on the monitor that shows the game window; primary display when the window is unknown.
function getOverlayDisplay() {
  try {
    const processes = gameDetector ? gameDetector.getDetectedProcesses() : [];
    const gameWindow = win32Probe.findProcessWindow(processes.map((entry) => entry.ProcessId));
    if (gameWindow && !gameWindow.minimized && gameWindow.width > 0 && gameWindow.height > 0) {
      const { x, y, width, height } = gameWindow;
      return screen.getDisplayMatching(screen.screenToDipRect(null, { x, y, width, height }));
    }
  } catch (error) {
    console.error('[Overlay] Game window lookup failed:', error.message);
  }
  return screen.getPrimaryDisplay();
}

function getOverlayWindowBounds(overlayState = {}) {
  const display = getOverlayDisplay();
  const workArea = display.workArea || display.bounds;
  const isInteractivePrompt = overlayState.mode === 'start-map-prompt' || overlayState.mode === 'character-prompt';
  const width = isInteractivePrompt ? 440 : 360;
  // The start prompt has the entry cost box and the note box under its farm types: 350 held the farm types (up to three
  // rows of chips before they scroll) and the cost box, and the note field adds a 15px label, a 6px gap, a 28px box and
  // the form's 8px gap, which is 57.
  const height = overlayState.mode === 'start-map-prompt'
    ? 407
    : isInteractivePrompt
      ? 286
      : overlayState.mode === 'map-result'
        ? getMapResultCardHeight(overlayState.mapResult?.result, { noteOpen: overlayState.mapResult?.noteOpen === true })
        // A first-map step is a sentence or two, which wraps.
        : overlayState.mode === 'coach'
          ? 150
          // The active map's line of farm types, game and league may wrap onto a second 17px line. The card takes no
          // clicks here, so the spare strip under a one-line card costs nothing.
          // A status line, such as the one for a hotkey another app holds, may wrap the same way.
          : ['runtime', 'inventory-status'].includes(overlayState.mode || 'runtime') ? 130 : 112;

  return {
    width,
    height,
    x: Math.round(workArea.x + workArea.width - width - 24),
    y: Math.round(workArea.y + 24)
  };
}

// Never shown: an empty page that decodes item art (see iconConverter.js).
function createIconConverterWindow() {
  const converterWindow = new BrowserWindow({
    show: false,
    skipTaskbar: true,
    width: 100,
    height: 100,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false
    }
  });
  converterWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  converterWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  return converterWindow;
}

function createOverlayWindow() {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    return overlayWindow;
  }

  overlayWindow = new BrowserWindow({
    ...getOverlayWindowBounds(),
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    closable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'overlay-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false
    },
    title: `${APP_NAME} Overlay`
  });

  overlayWindow.setIgnoreMouseEvents(true);
  overlayWindowIgnoresMouse = true;
  // A player who clicks back into the game while typing a cost takes the keyboard back themselves.
  overlayWindow.on('blur', () => {
    if (overlayKeyboardLent) {
      overlayKeyboardLent = false;
      overlayWindow.setFocusable(false);
    }
  });
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  hardenWindowNavigation(overlayWindow, TRUSTED_RENDERER_FILES.overlay);
  attachRendererErrorCapture(overlayWindow, 'overlay');
  overlayWindow.loadFile(path.join(__dirname, 'src', 'overlay.html'));
  overlayWindow.webContents.once('did-finish-load', () => {
    updateOverlayWindow();
  });
  overlayWindow.on('closed', () => {
    overlayWindow = null;
    overlayWindowIgnoresMouse = null;
    overlayKeyboardLent = false;
  });

  return overlayWindow;
}

// The renderer resolves the active character (account payload, Client.txt names, the player's pick) and sends it
// here, so the overlay and the main window always show the same one.
function normalizeOverlayCharacter(character) {
  if (!character || typeof character !== 'object') {
    return null;
  }

  const text = (value) => (typeof value === 'string' ? value.trim().slice(0, 64) : '') || null;
  const level = Number(character.level);
  const normalized = {
    id: text(character.id),
    name: text(character.name),
    league: text(character.league),
    className: text(character.className),
    level: Number.isInteger(level) && level > 0 && level <= 100 ? level : null
  };

  return normalized.name || normalized.league ? normalized : null;
}

function isOverlayEnabled(readSetting = (key) => store.get(key)) {
  return readSetting('overlayEnabled') === true;
}

function clearOverlayMapResultDismissTimer() {
  if (overlayMapResultDismissTimer) {
    clearTimeout(overlayMapResultDismissTimer);
    overlayMapResultDismissTimer = null;
  }
}

function scheduleOverlayMapResultDismiss() {
  clearOverlayMapResultDismissTimer();

  if (!overlayMapResultState?.result || overlayMapResultState?.pinned || !overlayMapResultState?.dismissAt) {
    return;
  }

  const delay = Math.max(0, overlayMapResultState.dismissAt - Date.now());
  overlayMapResultDismissTimer = setTimeout(() => {
    overlayMapResultDismissTimer = null;
    overlayMapResultState = deriveMapResultOverlayState({
      overlayEnabled: isOverlayEnabled(),
      currentOverlayState: overlayMapResultState,
      now: Date.now()
    });

    if (!overlayMapResultState?.visible) {
      overlayMapResultState = null;
    }

    updateOverlayWindow();
  }, delay);
}

// The card's Note button edits the run it shows, so a shown card carries that run's id and its current note. A run the
// journal cannot give (or an unreadable journal) leaves the card without a Note button.
function getMapResultNoteFields(result) {
  let session = null;
  try {
    session = result?.sessionId ? localJournal.getSession(readJournal(), result.sessionId) : null;
  } catch {
    session = null;
  }
  return { sessionId: session?.id || null, notes: session?.notes || null, noteOpen: false };
}

function showMapResultOverlay(result, options = {}) {
  const derived = deriveMapResultOverlayState({
    overlayEnabled: isOverlayEnabled(),
    completedResult: result,
    currentOverlayState: overlayMapResultState,
    now: options.now ?? Date.now(),
    durationMs: options.durationMs ?? MAP_RESULT_OVERLAY_DURATION_MS
  });
  overlayMapResultState = derived.visible && derived.result ? { ...derived, ...getMapResultNoteFields(derived.result) } : derived;

  scheduleOverlayMapResultDismiss();
  return updateOverlayWindow();
}

function normalizeStartMapPromptText(value, fallback = null) {
  const normalized = typeof value === 'string' ? value.trim() : '';
  return normalized || fallback;
}

// A note typed on an overlay card is one line of at most 200 characters: line breaks and other control characters
// become spaces. Empty is none.
function normalizeOverlayNote(value) {
  if (typeof value !== 'string') {
    return null;
  }

  const note = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim().slice(0, 200).trimEnd();
  return note || null;
}

function normalizeStartMapPromptFarmTypeOptions(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((entry) => {
      if (!entry || typeof entry !== 'object') {
        return null;
      }

      const id = normalizeStartMapPromptText(entry.id);
      const label = normalizeStartMapPromptText(entry.label, id);
      return id ? { id, label } : null;
    })
    .filter(Boolean);
}

function showStartMapPromptOverlay(prompt = {}, options = {}) {
  const createdAt = options.now ?? Date.now();
  const expiresInMs = Number(options.expiresInMs);
  const costs = getStoredFarmTypeCosts();
  const farmTypeId = normalizeStartMapPromptText(prompt.farmTypeId || prompt.farm_type_id);
  // The player's own short list. The Dashboard's farm type always shows: the card starts with it selected.
  const hidden = new Set(typeof getStoredOverlayHiddenFarmTypes === 'function' ? getStoredOverlayHiddenFarmTypes() : []);
  overlayStartMapPromptState = {
    mapName: normalizeStartMapPromptText(prompt.mapName, 'Unknown Map'),
    farmTypeId,
    farmType: normalizeStartMapPromptText(prompt.farmType),
    poeVersion: normalizeStartMapPromptText(prompt.poeVersion || prompt.gameVersion),
    league: normalizeStartMapPromptText(prompt.league),
    // Each farm type shows the entry cost it applies, as typed; the card's cost box starts from it.
    farmTypeOptions: normalizeStartMapPromptFarmTypeOptions(prompt.farmTypeOptions).filter((option) => !hidden.has(option.id) || option.id === farmTypeId).map((option) => {
      const cost = costs[option.id];
      return cost
        ? { ...option, cost: cost.unit === 'divine' ? `${cost.amount} div` : `${cost.amount}c`, costAmount: cost.amount, costUnit: cost.unit }
        : option;
    }),
    source: normalizeStartMapPromptText(prompt.source, 'map-detected'),
    createdAt,
    // The renderer closes an unanswered prompt after expiresInMs; the overlay counts down to this.
    expiresAt: Number.isFinite(expiresInMs) && expiresInMs > 0 ? createdAt + expiresInMs : null
  };

  const shownPrompt = overlayStartMapPromptState;
  if (shownPrompt.expiresAt) {
    setTimeout(() => {
      if (overlayStartMapPromptState === shownPrompt) {
        overlayStartMapPromptState = null;
        updateOverlayWindow();
      }
    }, shownPrompt.expiresAt - createdAt + START_MAP_PROMPT_OVERLAY_GRACE_MS);
  }

  return updateOverlayWindow();
}

function normalizeStartMapPromptResult(payload = {}, promptState = overlayStartMapPromptState, action = 'confirm') {
  const currentPrompt = promptState && typeof promptState === 'object' ? promptState : {};
  const mapName = normalizeStartMapPromptText(payload.mapName, currentPrompt.mapName || 'Unknown Map');
  const requestedFarmTypeId = normalizeStartMapPromptText(payload.farmTypeId || payload.farm_type_id);
  const supportedFarmTypeIds = new Set(
    normalizeStartMapPromptFarmTypeOptions(currentPrompt.farmTypeOptions).map((entry) => entry.id)
  );
  const farmTypeId = requestedFarmTypeId && (!supportedFarmTypeIds.size || supportedFarmTypeIds.has(requestedFarmTypeId))
    ? requestedFarmTypeId
    : null;

  const result = {
    action,
    mapName,
    farmTypeId,
    source: currentPrompt.source || 'overlay'
  };
  // A note belongs to the map that starts; a cancelled card has none.
  const notes = action === 'confirm' ? normalizeOverlayNote(payload.note) : null;
  if (notes) {
    result.notes = notes;
  }
  return result;
}

// A combo picked on the start card is named after its parts ("Abyss + Breach"), each part cut evenly to fit the name
// limit, and numbered when one of the player's farm types already has that name.
function getStartMapPromptComboLabel(partLabels, takenLabels) {
  const fit = (room) => {
    let cap = Math.max(...partLabels.map((label) => label.length));
    let label = partLabels.join(' + ');
    while (label.length > room && cap > 1) {
      cap -= 1;
      label = partLabels.map((part) => part.slice(0, cap).trimEnd()).join(' + ');
    }
    return label;
  };

  const label = fit(CUSTOM_FARM_TYPE_LABEL_MAX_LENGTH);
  if (!takenLabels.has(label.toLowerCase())) {
    return label;
  }
  for (let number = 2; ; number += 1) {
    const numbered = `${fit(CUSTOM_FARM_TYPE_LABEL_MAX_LENGTH - ` ${number}`.length)} ${number}`;
    if (!takenLabels.has(numbered.toLowerCase())) {
      return numbered;
    }
  }
}

// Several farm types picked on the start card run as one: the player's combo of the same parts in this game, or a new
// one saved as the Settings editor saves it. Its colour shows nowhere, so every such combo gets the same one.
const START_MAP_PROMPT_COMBO_STYLE = { color: 'silver', icon: 'farm-star' };

function resolveStartMapPromptCombo(farmTypeIds, promptState) {
  const offered = new Set(normalizeStartMapPromptFarmTypeOptions(promptState?.farmTypeOptions).map((entry) => entry.id));
  if (!farmTypeIds.every((id) => typeof id === 'string' && (!offered.size || offered.has(id)))
    || new Set(farmTypeIds).size !== farmTypeIds.length) {
    return { error: 'PARTS_INVALID' };
  }

  const poeVersion = promptState?.poeVersion;
  const current = getStoredCustomFarmTypes();
  const existing = current.find((farmType) => !farmType.deletedAt
    && farmType.parts?.length === farmTypeIds.length
    && farmTypeIds.every((id) => farmType.parts.includes(id))
    && farmType.poeVersions.includes(poeVersion));
  if (existing) {
    return { farmTypeId: existing.id };
  }

  const taken = new Set(current.filter((farmType) => !farmType.deletedAt).map((farmType) => farmType.label.toLowerCase()));
  const saved = saveCustomFarmType({
    ...START_MAP_PROMPT_COMBO_STYLE,
    label: getStartMapPromptComboLabel(farmTypeIds.map((id) => resolveFarmTypeLabel(id) || id), taken),
    poeVersions: [poeVersion],
    parts: farmTypeIds
  });
  return saved.ok ? { farmTypeId: saved.farmType.id, farmTypes: saved.farmTypes } : { error: saved.error };
}

function emitStartMapPromptOverlayResult(result) {
  if (mainWindow && (typeof mainWindow.isDestroyed !== 'function' || !mainWindow.isDestroyed())) {
    mainWindow.webContents.send('start-map-prompt-overlay-result', result);
  }

  return result;
}

function confirmStartMapPromptOverlay(payload = {}) {
  // A click that lands after the card was answered or taken down (the map already started) changes nothing.
  if (!overlayStartMapPromptState) {
    return { ok: false, error: 'PROMPT_CLOSED' };
  }

  const result = normalizeStartMapPromptResult(payload, overlayStartMapPromptState, 'confirm');
  // Several farm types become one combo before the map starts. One that cannot be made keeps the card up, so the
  // player sees why; the main window gets a new one's list to name the map with.
  if (Array.isArray(payload.farmTypeIds) && payload.farmTypeIds.length > 1) {
    const combo = resolveStartMapPromptCombo(payload.farmTypeIds, overlayStartMapPromptState);
    if (combo.error) {
      return { ok: false, error: combo.error, combo: true };
    }
    result.farmTypeId = combo.farmTypeId;
    if (combo.farmTypes) {
      result.customFarmTypes = combo.farmTypes;
    }
  }
  // A cost typed on the card is the farm type's from now on, as on the Dashboard, and the map starts with it. One
  // that cannot be saved keeps the card up, so the player sees why.
  if (result.farmTypeId && payload.cost && typeof payload.cost === 'object') {
    const saved = setStoredFarmTypeCost(result.farmTypeId, { amount: payload.cost.amount, unit: payload.cost.unit });
    if (!saved.ok) {
      return { ok: false, error: saved.error };
    }
    result.costSaved = true;
  }
  releaseStartMapPromptKeyboard();
  overlayStartMapPromptState = null;
  updateOverlayWindow();
  return emitStartMapPromptOverlayResult(result);
}

function cancelStartMapPromptOverlay() {
  const result = normalizeStartMapPromptResult({}, overlayStartMapPromptState, 'cancel');
  releaseStartMapPromptKeyboard();
  overlayStartMapPromptState = null;
  updateOverlayWindow();
  return emitStartMapPromptOverlayResult(result);
}

function hideStartMapPromptOverlay() {
  releaseStartMapPromptKeyboard();
  overlayStartMapPromptState = null;
  return updateOverlayWindow();
}

// A player who works on the card (a farm type, the cost or note box) is answering it, so it stops counting down and the
// app waits for Start or Cancel. Typing needs the keyboard, which the overlay only takes for those two boxes.
function engageStartMapPromptOverlay({ keyboard = false } = {}) {
  if (!overlayStartMapPromptState) {
    return false;
  }

  if (overlayStartMapPromptState.expiresAt) {
    overlayStartMapPromptState = { ...overlayStartMapPromptState, expiresAt: null };
    if (mainWindow && (typeof mainWindow.isDestroyed !== 'function' || !mainWindow.isDestroyed())) {
      mainWindow.webContents.send('start-map-prompt-overlay-engaged');
    }
    updateOverlayWindow();
  }

  if (keyboard) {
    lendOverlayKeyboard();
  } else {
    // A click elsewhere on the card (a farm type) ends the typing.
    releaseStartMapPromptKeyboard();
  }
  return true;
}

// The overlay window is not focusable. A box the player clicked (the start card's cost or note box, the result card's
// note row) borrows the keyboard from the game; releaseStartMapPromptKeyboard gives it back.
function lendOverlayKeyboard() {
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    return false;
  }

  if (!overlayKeyboardLent) {
    overlayKeyboardReturnsToGame = isGameWindowInFront();
  }
  overlayKeyboardLent = true;
  overlayWindow.setFocusable(true);
  overlayWindow.focus();
  return true;
}

// The game had the keyboard before a box on a card took it, so it gets it back.
function releaseStartMapPromptKeyboard() {
  if (!overlayKeyboardLent) {
    return false;
  }

  overlayKeyboardLent = false;
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.setFocusable(false);
  }
  if (overlayKeyboardReturnsToGame) {
    try {
      win32Probe.focusProcessWindow(getGameProcessIds());
    } catch {
      // The player clicks the game to take the keyboard back.
    }
  }
  return true;
}

function clearCharacterPromptOverlay() {
  if (overlayCharacterPromptTimer) {
    clearTimeout(overlayCharacterPromptTimer);
    overlayCharacterPromptTimer = null;
  }
  overlayCharacterPromptState = null;
}

// "Playing as …" after Play. It closes on its own, so an unanswered prompt leaves the assumed character in place.
function showCharacterPromptOverlay(prompt = {}) {
  clearCharacterPromptOverlay();
  const characters = (Array.isArray(prompt.characters) ? prompt.characters : [])
    .slice(0, 40)
    .map(normalizeOverlayCharacter)
    .filter((character) => character?.id && character.name);
  // The card shows this many chips and keeps the rest behind its More chip.
  const shownCount = Number(prompt.shownCount);

  overlayCharacterPromptState = {
    poeVersion: normalizePoeVersion(prompt.poeVersion),
    selectedId: typeof prompt.selectedId === 'string' ? prompt.selectedId.trim() || null : null,
    characters,
    shownCount: Number.isInteger(shownCount) && shownCount > 0 ? Math.min(shownCount, characters.length) : characters.length,
    expiresAt: Date.now() + CHARACTER_PROMPT_OVERLAY_DURATION_MS
  };
  overlayCharacterPromptTimer = setTimeout(() => {
    overlayCharacterPromptTimer = null;
    overlayCharacterPromptState = null;
    updateOverlayWindow();
  }, CHARACTER_PROMPT_OVERLAY_DURATION_MS);

  return updateOverlayWindow();
}

// Play asks for the prompt when the game leaves the character select screen. With the overlay on, the game ignored the
// Play click when the window appeared at that moment, so the prompt waits until the game is in the world: the area's
// "You have entered" line, or a while after the area was generated. Back at character select it is dropped.
function queueCharacterPromptOverlay(prompt = {}) {
  dropPendingCharacterPrompt();
  pendingCharacterPrompt = { prompt, queuedAt: Date.now() };
  // The parser reads the log in batches, so the area lines can arrive in the same read as Play, before this call.
  // Leaving the game clears the area, so one known here came after Play.
  if (logParser?.currentAreaName) {
    showPendingCharacterPrompt();
  } else if (logParser?.currentAreaId) {
    scheduleCharacterPromptAfterLoad();
  }
  return null;
}

function dropPendingCharacterPrompt() {
  clearTimeout(pendingCharacterPromptTimer);
  pendingCharacterPromptTimer = null;
  pendingCharacterPrompt = null;
}

function showPendingCharacterPrompt() {
  const pending = pendingCharacterPrompt;
  dropPendingCharacterPrompt();
  if (pending && Date.now() - pending.queuedAt <= CHARACTER_PROMPT_QUEUE_MS) {
    showCharacterPromptOverlay(pending.prompt);
  }
}

function scheduleCharacterPromptAfterLoad() {
  if (pendingCharacterPrompt && !pendingCharacterPromptTimer) {
    pendingCharacterPromptTimer = setTimeout(showPendingCharacterPrompt, CHARACTER_PROMPT_LOAD_FALLBACK_MS);
  }
}

function chooseCharacterPromptOverlay(payload = {}) {
  const prompt = overlayCharacterPromptState;
  const character = prompt?.characters.find((entry) => entry.id === payload.characterId) || null;
  clearCharacterPromptOverlay();
  updateOverlayWindow();

  if (!character) {
    return null;
  }

  const result = { poeVersion: prompt.poeVersion, characterId: character.id };
  if (mainWindow && (typeof mainWindow.isDestroyed !== 'function' || !mainWindow.isDestroyed())) {
    mainWindow.webContents.send('character-prompt-overlay-result', result);
  }

  return result;
}

function toggleMapResultOverlayPin() {
  if (!overlayMapResultState?.result) {
    return updateOverlayWindow();
  }

  overlayMapResultState = {
    ...overlayMapResultState,
    visible: true,
    // A card whose note box is open stays pinned: unpinning would take it down under the player's typing.
    pinned: overlayMapResultState.noteOpen ? true : !overlayMapResultState.pinned
  };

  if (!overlayMapResultState.pinned && overlayMapResultState.dismissAt && overlayMapResultState.dismissAt <= Date.now()) {
    overlayMapResultState = null;
  }

  scheduleOverlayMapResultDismiss();
  return updateOverlayWindow();
}

function dismissMapResultOverlay() {
  overlayMapResultState = null;
  clearOverlayMapResultDismissTimer();
  return updateOverlayWindow();
}

// Note on the result card opens a one-line box under its lines. The card is pinned, and stays pinned, so it is not taken
// down while the player types, and the box borrows the keyboard like the start card's boxes do.
function engageMapResultOverlayNote() {
  if (!overlayMapResultState?.result || !overlayMapResultState.sessionId) {
    return false;
  }

  overlayMapResultState = { ...overlayMapResultState, visible: true, pinned: true, noteOpen: true };
  scheduleOverlayMapResultDismiss();
  updateOverlayWindow();
  return lendOverlayKeyboard();
}

// Esc closes the box without saving.
function releaseMapResultOverlayNote() {
  if (overlayMapResultState?.noteOpen) {
    overlayMapResultState = { ...overlayMapResultState, noteOpen: false };
  }
  releaseStartMapPromptKeyboard();
  updateOverlayWindow();
  return true;
}

// An empty note takes the note off the run. The main window is told, so a Sessions view that is open shows the new note;
// the run goes out on the channel a changed running map uses, which that window already handles for any run.
function saveMapResultOverlayNote(payload = {}) {
  const sessionId = overlayMapResultState?.result ? overlayMapResultState.sessionId : null;
  if (!sessionId) {
    return { ok: false, error: 'CARD_CLOSED' };
  }

  let saved = null;
  try {
    saved = localJournal.updateSession(readJournal(), sessionId, { notes: normalizeOverlayNote(payload.note) }, { now: new Date() });
    writeJournal(saved.journal);
  } catch (error) {
    return { ok: false, error: error?.code === 'SESSION_NOT_FOUND' ? 'SESSION_NOT_FOUND' : 'SAVE_FAILED' };
  }

  overlayMapResultState = { ...overlayMapResultState, notes: saved.session.notes || null, noteOpen: false };
  releaseStartMapPromptKeyboard();
  updateOverlayWindow();
  if (mainWindow && (typeof mainWindow.isDestroyed !== 'function' || !mainWindow.isDestroyed())) {
    mainWindow.webContents.send('session-cost-updated', saved.session);
  }
  return { ok: true, notes: saved.session.notes || null };
}

function getActiveSessionOverlayState(session = currentSession) {
  if (!session || typeof session !== 'object') {
    return null;
  }

  return {
    ...session,
    farmType: resolveFarmTypeLabel(session.farmTypeId || session.mapType),
    farmTypeLabel: resolveFarmTypeLabel(session.farmTypeId || session.mapType)
  };
}

function buildOverlayState({ character = overlayCharacterState, runtimeSession = overlayRuntimeState } = {}) {
  // A short note about the inventory read goes over a result card, which shows again when it ends. It never hides a
  // prompt: those wait for an answer and run on a clock.
  if (overlayInventoryStatus && isOverlayEnabled() && !overlayStartMapPromptState && !overlayCharacterPromptState) {
    return {
      visibility: 'visible',
      mode: 'inventory-status',
      primaryLine: overlayInventoryStatus.primaryLine,
      secondaryLine: overlayInventoryStatus.secondaryLine
    };
  }

  const mapResultState = deriveMapResultOverlayState({
    overlayEnabled: isOverlayEnabled(),
    currentOverlayState: overlayMapResultState,
    now: Date.now()
  });

  if (mapResultState.visible && mapResultState.result) {
    overlayMapResultState = mapResultState;
    return {
      visibility: 'visible',
      mode: 'map-result',
      mapResult: mapResultState
    };
  }

  if (!mapResultState.visible) {
    overlayMapResultState = null;
  }

  const overlayState = deriveOverlayState({
    enabled: isOverlayEnabled(),
    character,
    runtime: runtimeSession,
    session: getActiveSessionOverlayState(),
    startMapPrompt: currentSession ? null : overlayStartMapPromptState,
    characterPrompt: overlayCharacterPromptState,
    now: Date.now(),
    language: getLanguage()
  });
  return typeof coachOverlayState === 'function' ? coachOverlayState(overlayState) : overlayState;
}

// The first-map steps take the idle card's place once the game runs: never a running map's, a prompt's or a result's.
function coachOverlayState(overlayState) {
  if (isCoachGuiding() && COACH_OVERLAY_MESSAGES.includes(coachState.message) && isOverlayEnabled() && !overlayState.mode && !currentSession) {
    return { visibility: 'visible', mode: 'coach', coach: coachState };
  }
  return overlayState;
}

function ensureOverlayWindowForSettings() {
  updateOverlayWindow();
}

function applyOverlayWindowVisibility(overlayState) {
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    return;
  }

  // The boxes lend the keyboard only while their card shows: the start card, or the result card with its note row open.
  // Any other card gives it back to the game.
  const keyboardWanted = overlayState.visibility !== 'hidden'
    && (overlayState.mode === 'start-map-prompt' || (overlayState.mode === 'map-result' && overlayState.mapResult?.noteOpen === true));
  if (overlayKeyboardLent && !keyboardWanted) {
    releaseStartMapPromptKeyboard();
  }

  if (overlayState.visibility === 'hidden') {
    if (overlayWindow.isVisible()) {
      overlayWindow.hide();
    }
    return;
  }

  // The window is not focusable (only the start card's cost box borrows the keyboard, while the player types), so
  // clicking the prompt or the result card leaves the game in the foreground. Passive states are fully click-through.
  const ignoreMouse = !OVERLAY_CLICKABLE_MODES.has(overlayState.mode);
  if (overlayWindowIgnoresMouse !== ignoreMouse) {
    overlayWindow.setIgnoreMouseEvents(ignoreMouse);
    overlayWindowIgnoresMouse = ignoreMouse;
  }

  const bounds = getOverlayWindowBounds(overlayState);
  const current = overlayWindow.getBounds();
  if (current.x !== bounds.x || current.y !== bounds.y || current.width !== bounds.width || current.height !== bounds.height) {
    overlayWindow.setBounds(bounds);
  }
  if (!overlayWindow.isVisible()) {
    overlayWindow.showInactive();
  }
}

function updateOverlayWindow({ character, runtimeSession } = {}) {
  const options = arguments.length > 0 ? (arguments[0] || {}) : null;

  if (options) {
    if (Object.prototype.hasOwnProperty.call(options, 'character')) {
      overlayCharacterState = character || null;
    }

    if (Object.prototype.hasOwnProperty.call(options, 'runtimeSession')) {
      overlayRuntimeState = runtimeSession || null;
    }
  }

  const overlayState = buildOverlayState();

  if (overlayState.visibility !== 'hidden' && (!overlayWindow || overlayWindow.isDestroyed())) {
    const appReady = typeof app?.isReady === 'function' ? app.isReady() : true;
    if (appReady && !app?.isQuiting) {
      createOverlayWindow();
    }
  }

  if (!overlayWindow || overlayWindow.isDestroyed()) {
    return overlayState;
  }

  applyOverlayWindowVisibility(overlayState);
  // The raw value, as in the main window: getLanguage folds a language it has no strings for to English.
  overlayWindow.webContents.send('overlay-render-state', {
    ...overlayState,
    language: store.get('language'),
    customFarmTypes: getStoredCustomFarmTypes(),
    // A map result card marks a drop worth this many Divine Orbs; the chime goes with the sound notifications.
    dropAlertDivine: normalizeDropAlertDivine(store.get('dropAlertDivine')),
    dropAlertSound: store.get('soundNotifications') === true
  });

  return overlayState;
}

/**
 * System tray'i olustur
 */
function createTray() {
  if (tray) {
    refreshTrayMenu();
    return;
  }

  tray = new Tray(createTrayIcon());
  refreshTrayMenu();

  // Tray'e tiklandiginda pencereyi goster/gizle
  tray.on('click', () => {
    toggleMainWindowVisibility();
  });

  tray.on('double-click', () => {
    showMainWindow();
  });

  tray.on('right-click', () => {
    tray.popUpContextMenu();
  });
}

/**
 * Global kisayol tanimla
 */
function getValidatedHotkeySettings(overrides = {}) {
  const requestedScanHotkey = Object.prototype.hasOwnProperty.call(overrides, 'scanHotkey')
    ? overrides.scanHotkey
    : store.get('scanHotkey');
  const requestedStashScanHotkey = Object.prototype.hasOwnProperty.call(overrides, 'stashScanHotkey')
    ? overrides.stashScanHotkey
    : store.get('stashScanHotkey');

  try {
    return validateHotkeys({
      scanHotkey: requestedScanHotkey || DEFAULT_SCAN_HOTKEY,
      stashScanHotkey: requestedStashScanHotkey || DEFAULT_STASH_SCAN_HOTKEY
    });
  } catch (error) {
    if (Object.prototype.hasOwnProperty.call(overrides, 'scanHotkey')
      || Object.prototype.hasOwnProperty.call(overrides, 'stashScanHotkey')) {
      throw error;
    }

    return {
      scanHotkey: DEFAULT_SCAN_HOTKEY,
      stashScanHotkey: DEFAULT_STASH_SCAN_HOTKEY
    };
  }
}

function registerHotkeySet({ scanHotkey, stashScanHotkey }) {
  globalShortcut.unregisterAll();

  if (!globalShortcut.register(scanHotkey, () => {
    handleInventoryHotkey();
  })) {
    globalShortcut.unregisterAll();
    throw new Error(`Unable to register global shortcut: ${scanHotkey}`);
  }

  if (!globalShortcut.register(stashScanHotkey, () => {
    handleInventoryHotkey();
  })) {
    globalShortcut.unregisterAll();
    throw new Error(`Unable to register global shortcut: ${stashScanHotkey}`);
  }

  return {
    scanHotkey,
    stashScanHotkey
  };
}

function registerGlobalShortcuts(overrides = {}) {
  const nextHotkeys = getValidatedHotkeySettings(overrides);
  const hasOverrides = Object.keys(overrides).length > 0;
  const previousHotkeys = hasOverrides ? getValidatedHotkeySettings() : null;

  try {
    return registerHotkeySet(nextHotkeys);
  } catch (error) {
    if (previousHotkeys) {
      try {
        registerHotkeySet(previousHotkeys);
      } catch {
        // Keep the original registration error as the one surfaced to the caller.
      }
    }

    throw error;
  }
}

// The game came to the front: each read hotkey is taken on its own, so a key another tool holds (Exiled Exchange 2 and
// Awakened PoE Trade ship F9 as /exit) does not cost the player the other one. Returns the keys that were not free.
function registerAvailableHotkeys({ scanHotkey, stashScanHotkey }) {
  globalShortcut.unregisterAll();
  return [scanHotkey, stashScanHotkey].filter((hotkey) => !globalShortcut.register(hotkey, () => {
    handleInventoryHotkey();
  }));
}

// A key another app holds does nothing here when pressed, or does that app's thing, so the player is told: once for
// each key in a run of the app, since the gate takes the keys again on every return to the game.
function reportTakenHotkeys(takenHotkeys) {
  for (const hotkey of takenHotkeys) {
    if (reportedTakenHotkeys.has(hotkey)) {
      continue;
    }
    reportedTakenHotkeys.add(hotkey);
    console.warn(`[Hotkeys] Unable to register global shortcut: ${hotkey}`);
    showInventoryStatus('hotkeyTaken', { key: formatAcceleratorForDisplay(hotkey) });
  }
}

function tryRegisterGlobalShortcuts() {
  try {
    reportTakenHotkeys(registerAvailableHotkeys(getValidatedHotkeySettings()));
  } catch (error) {
    console.warn(`[Hotkeys] ${error.message}`);
  }
}

function getGameProcessIds() {
  return (gameDetector ? gameDetector.getDetectedProcesses() : []).map((entry) => entry.ProcessId);
}

function isGameWindowInFront() {
  try {
    return shouldEnableScanHotkeys({
      enabled: true,
      foregroundProcessId: win32Probe.getForegroundProcessId(),
      gameProcessIds: getGameProcessIds()
    });
  } catch {
    return false;
  }
}

function getGameWindowRect() {
  try {
    return win32Probe.findProcessWindow(getGameProcessIds());
  } catch {
    return null;
  }
}

function listPricedInventoryItems(game) {
  const { league } = resolveLeagueContext({ poeVersion: game }, readParsedSetting);
  void loadSessionPrices({ poeVersion: game, league });
  const complete = priceService.poeVersion === game
    && priceService.league === league
    && priceService.fullySynced
    && priceService.getStatus().itemCount > 0;
  if (!complete) {
    return { complete, items: [] };
  }
  // Every essence's art, also of those the league's prices leave out, so one of those reads as itself (with no price)
  // and not as a sibling. With no price the reader holds it to the valuable bar.
  const items = priceService.listItems();
  const priced = new Set(items.map((item) => item.name));
  const essences = game === 'poe2'
    ? POE2_ESSENCE_ART.filter((entry) => !priced.has(entry.name)).map((entry) => ({ name: entry.name, icon: entry.icon, divineValue: null }))
    : [];
  return { complete, items: [...items, ...essences] };
}

function getInventoryIconPath(iconUrl) {
  const fileUrl = iconCache.getCachedIconUrl(iconUrl);
  return fileUrl ? fileURLToPath(fileUrl) : null;
}

function loadInventoryArt(iconPath) {
  const image = nativeImage.createFromPath(iconPath);
  if (image.isEmpty()) {
    return null;
  }

  return {
    coarse: image.resize({ width: INVENTORY_COARSE_SIZE, height: INVENTORY_COARSE_SIZE, quality: 'best' }).toBitmap(),
    fine: image.resize({ width: INVENTORY_FINE_ART_SIZE, height: INVENTORY_FINE_ART_SIZE, quality: 'best' }).toBitmap()
  };
}

function createInventoryWatcher() {
  // The item values, with the price list they were built from. The watcher asks on every read, once a second, and
  // working them out copies the list, so it gets the same map back until the list changes.
  // Prices that are not this league's are not kept: those are asked about again on every read.
  // So the league setting is looked at again only when the list changes. One that moves away meanwhile leaves the
  // watcher with the values it has, as an answer of null would, and art that joins then is held to them as well.
  let itemValues = null;
  return new InventoryWatcher({
    isEnabled: () => readParsedSetting('inventoryReadEnabled') !== false,
    getProfileId: () => getActiveProfile(readParsedSetting)?.id || null,
    getGame: () => (gameDetector ? gameDetector.getDetectedGame() : null),
    isGameInFront: isGameWindowInFront,
    isInMap: () => Boolean(logParser?.currentMap),
    isInMapHub: () => Boolean(logParser?.isInMapHub?.()),
    getGameWindow: getGameWindowRect,
    readScreen: (x, y, width, height) => win32Probe.readScreenRegion(x, y, width, height),
    getCharacter: () => overlayCharacterState,
    hasApiInventory: (game) => typeof canReadPoe1Inventory === 'function' && canReadPoe1Inventory(game),
    listPricedItems: listPricedInventoryItems,
    getIconPath: getInventoryIconPath,
    getItemValues: (game) => {
      if (itemValues?.game === game && itemValues.revision === priceService.revision) {
        return itemValues.values;
      }
      const { league } = resolveLeagueContext({ poeVersion: game }, readParsedSetting);
      const current = priceService.poeVersion === game && priceService.league === league && priceService.fullySynced;
      itemValues = current
        ? { game, revision: priceService.revision, values: new Map(priceService.listItems().map((item) => [item.name, item.divineValue])) }
        : null;
      return itemValues ? itemValues.values : null;
    },
    loadArt: loadInventoryArt,
    readInventory: (...args) => {
      if (!inventoryReader) {
        inventoryReader = createInventoryReadWorker({
          onFallback: (error) => console.warn('[inventory-reader] reading on the main thread:', error?.message || error)
        });
      }
      return inventoryReader.read(...args);
    },
    getLearnedArt: (game) => getLearnedArtStore().list(game),
    onUnreadLoot: (sessionId, candidates, other) => {
      holdUnreadSamples(sessionId, candidates);
      try {
        markSessionLootUnread(sessionId, candidates, other);
      } catch (error) {
        console.warn('Could not mark the map as having unread loot', error);
      }
    },
    onGain: (sessionId, items, mapCount, unread, candidates, other) => {
      holdUnreadSamples(sessionId, candidates);
      addInventoryLoot(sessionId, items, mapCount, unread, candidates, other).catch((error) => {
        console.warn('Could not add the inventory loot to the map', error);
        noteInventoryRead('saveFailed');
        showInventoryStatus('saveFailed');
      });
    },
    onStatus: showInventoryStatus,
    // A gain is recorded when its loot is saved, which is what the line reports.
    onRead: (kind, details = {}) => {
      if (kind === 'resolution' || kind === 'measured') {
        setInventoryReadBlocked(kind === 'resolution');
      } else if (kind === 'needsBaseline') {
        maybeShowFirstReadNudge(details.characterKey);
      } else if (kind !== 'gain') {
        noteInventoryRead(kind);
        if (kind === 'saved') {
          announceInventoryReady(details.characterKey);
        }
      }
      // A settled map shows its own card, which already tells the player that reading works.
      if ((kind === 'gain' || kind === 'noGain' || kind === 'noBaseline') && details.characterKey) {
        inventoryReadAnnounced.add(getInventoryAnnounceKey(details.characterKey));
      }
      // A map counted from a read before it and a read after it is the whole loop: the first-map steps are done.
      if ((kind === 'gain' || kind === 'noGain') && typeof completeCoach === 'function') {
        completeCoach();
      }
    }
  });
}

function tickInventoryWatcher() {
  const now = Date.now();
  if (!inventoryWatcher || now - lastInventoryTickAt < INVENTORY_POLL_MS) {
    return;
  }

  lastInventoryTickAt = now;
  try {
    inventoryWatcher.tick();
  } catch (error) {
    console.warn('Inventory read failed', error);
  }
}

function handleInventoryHotkey() {
  try {
    inventoryWatcher?.readNow();
  } catch (error) {
    console.warn('Inventory read failed', error);
    showInventoryStatus('failed');
  }
}

// Told on the overlay when it is on. Otherwise the game is in front and an OS notification is the only way to reach
// the player; the note that a read is under way is not worth one, since its result follows.
function showInventoryStatus(kind, values = {}) {
  const text = t(`inventoryStatus_${kind}`, values);
  if (!isOverlayEnabled()) {
    if (kind !== 'reading' && kind !== 'firstRead') {
      showNotification(t('inventoryStatusTitle'), text);
    }
    return;
  }

  // The card's headline holds about 30 characters, so a message's first sentence goes there and the rest below it.
  const [headline, ...rest] = text.split('. ');
  clearTimeout(overlayInventoryStatusTimer);
  overlayInventoryStatus = { kind, primaryLine: headline, secondaryLine: rest.join('. ') };
  overlayInventoryStatusTimer = setTimeout(() => {
    overlayInventoryStatusTimer = null;
    overlayInventoryStatus = null;
    updateOverlayWindow();
  }, kind === 'reading'
    ? INVENTORY_READING_CARD_MS
    // Shown once and asks for a trip to Settings, so it stays as long as the first-read hint.
    : (kind === 'firstRead' || kind === 'hotkeyTaken' ? INVENTORY_FIRST_READ_CARD_MS : INVENTORY_STATUS_CARD_MS));
  updateOverlayWindow();
}

// Called on every watcher tick that finds a character with no baseline in a hideout. Shows the hint once the report
// has held for a few seconds, so a loading screen does not flash it, and once per character per run.
function maybeShowFirstReadNudge(characterKey, now = Date.now()) {
  const blocked = !characterKey
    || firstReadNudgeShown.has(characterKey)
    || (typeof isCoachGuiding === 'function' && isCoachGuiding())
    || !isOverlayEnabled(readParsedSetting)
    || overlayStartMapPromptState
    || overlayCharacterPromptState
    || (overlayMapResultState?.visible && overlayMapResultState.result);
  if (blocked) {
    firstReadNudge = { characterKey: null, firstAt: 0, lastAt: 0 };
    return;
  }

  // Reports come every second while the condition holds; a longer gap means it stopped, so the wait starts over.
  if (firstReadNudge.characterKey !== characterKey || now - firstReadNudge.lastAt > FIRST_READ_NUDGE_DEBOUNCE_MS) {
    firstReadNudge = { characterKey, firstAt: now, lastAt: now };
    return;
  }
  firstReadNudge.lastAt = now;
  if (now - firstReadNudge.firstAt >= FIRST_READ_NUDGE_DEBOUNCE_MS) {
    firstReadNudgeShown.add(characterKey);
    firstReadNudge = { characterKey: null, firstAt: 0, lastAt: 0 };
    showInventoryStatus('firstRead');
  }
}

// The first read in a hideout before a map shows a short card, once per map, so the player knows the inventory was read
// without pressing the read hotkey. A hotkey read shows the same card and counts as told. The first-read hint always
// gives way to it.
function announceInventoryReady(characterKey) {
  if (!characterKey) {
    return;
  }
  const key = getInventoryAnnounceKey(characterKey);
  // The hint asked for this read, so it gives way to the card wherever the read happened.
  if (overlayInventoryStatus?.kind === 'firstRead') {
    inventoryReadAnnounced.add(key);
    showInventoryStatus('saved');
    return;
  }

  const blocked = inventoryReadAnnounced.has(key)
    || !logParser?.isInMapHub?.()
    || !isOverlayEnabled()
    || overlayStartMapPromptState
    || overlayCharacterPromptState
    || (overlayMapResultState?.visible && overlayMapResultState.result);
  // A read that could not be told leaves the next one free to tell it.
  if (!blocked) {
    inventoryReadAnnounced.add(key);
    showInventoryStatus('saved');
  }
}

// Another profile can play the same character name, so the profile is part of what was told.
function getInventoryAnnounceKey(characterKey) {
  return `${getActiveProfile()?.id || ''}|${characterKey}`;
}

// Records the outcome of an inventory read and tells the main window.
function noteInventoryRead(kind, details = {}) {
  inventoryReadStatus = { kind, at: new Date().toISOString(), profileId: getActiveProfile()?.id || null, ...details };
  sendInventoryReadStatus();
}

function setInventoryReadBlocked(blocked) {
  if (blocked === inventoryReadBlocked) {
    return;
  }
  inventoryReadBlocked = blocked;
  sendInventoryReadStatus();
}

function getInventoryReadStatus() {
  if (store.get('inventoryReadEnabled') === false) {
    return { kind: 'off' };
  }
  if (inventoryReadBlocked) {
    return { kind: 'resolution', at: null };
  }
  if (inventoryReadStatus.profileId !== (getActiveProfile()?.id || null)) {
    return { kind: 'none', at: null };
  }

  const { profileId, ...status } = inventoryReadStatus;
  return status;
}

// The first-map steps are kept per profile, like its other settings: 'done' once a map's loot was counted, 'hidden'
// when the player hid them.
function getCoachStoreKey(profileId) {
  return profileId ? `firstMapCoach:${profileId}` : null;
}

function getCoachRecord() {
  const key = getCoachStoreKey(getActiveProfile(readParsedSetting)?.id);
  return key ? (readParsedSetting(key) || null) : null;
}

function setCoachRecord(value) {
  const key = getCoachStoreKey(getActiveProfile()?.id);
  if (!key) {
    return;
  }

  if (value) {
    store.set(key, value);
  } else {
    store.delete(key);
  }
}

function buildCoachState() {
  if (!getActiveProfile(readParsedSetting)) {
    return null;
  }

  const record = getCoachRecord();
  const game = gameDetector ? gameDetector.getDetectedGame() : null;
  return deriveCoach({
    done: record === 'done',
    hidden: record === 'hidden',
    game,
    readingEnabled: readParsedSetting('inventoryReadEnabled') !== false,
    ...(inventoryWatcher ? inventoryWatcher.getReadiness(game) : {}),
    inMap: Boolean(logParser?.currentMap),
    inHub: Boolean(logParser?.isInMapHub?.())
  });
}

// Whether the steps are still leading the player in the game. The first-read hint leaves the inventory step to them.
function isCoachGuiding() {
  return Boolean(coachState && coachState.total > 0 && coachState.status !== 'done');
}

// Runs every second. While the steps wait for prices and item art, they are loaded from here.
function refreshCoach() {
  let next;
  try {
    next = buildCoachState();
    if (next?.message === 'loading') {
      inventoryWatcher.prepare(gameDetector ? gameDetector.getDetectedGame() : null);
    }
  } catch (error) {
    // A timer's throw would raise the error dialog every second.
    console.warn('Could not work out the first-map step', error);
    return;
  }
  if (JSON.stringify(next) === JSON.stringify(coachState)) {
    return;
  }

  coachState = next;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('coach-state', coachState);
  }
  // A window at another size is a step the player cannot get past in the game, so the overlay does not hold its card
  // there. It is said once, the way the read key says it.
  if (next?.message === 'resolution' && !coachResolutionTold) {
    coachResolutionTold = true;
    showInventoryStatus('resolution');
  }
  updateOverlayWindow();
}

function startCoach() {
  if (!coachTimer) {
    coachTimer = setInterval(refreshCoach, COACH_TICK_MS);
  }
  refreshCoach();
}

function completeCoach() {
  if (getActiveProfile() && !getCoachRecord()) {
    setCoachRecord('done');
    refreshCoach();
  }
}

// The Dashboard's Hide, and the Guide's button that brings the steps back from the start.
function setCoachHidden(hidden) {
  setCoachRecord(hidden === true ? 'hidden' : null);
  refreshCoach();
  return coachState;
}

function sendInventoryReadStatus() {
  if (mainWindow) {
    mainWindow.webContents.send('inventory-read-status', getInventoryReadStatus());
  }
}

// A map's inventory loot arrives after it ended, from the first read back outside the map.
// Path of Exile 1 has no inventory layout to read from the screen; GGG's API tells what the character carries, to a
// signed-in account. The API has no such list for Path of Exile 2. Off while inventory reading is switched off, and
// for a sign-in that can read the stash: there the stash difference is the map's loot, and two sources would count
// it twice.
function canReadPoe1Inventory(game) {
  return game === 'poe1'
    && readParsedSetting('inventoryReadEnabled') !== false
    && Boolean(poeApiClient?.isAuthenticated())
    && !poeApiClient.hasScope('account:stashes');
}

/**
 * Asks GGG what the Path of Exile 1 character carries. Resolves to the read and the character it was asked for, or to
 * null: a failure leaves a map uncounted instead of guessed.
 */
async function fetchPoe1Inventory() {
  const character = overlayCharacterState;
  if (!inventoryWatcher || !character?.name || !canReadPoe1Inventory('poe1')) {
    return null;
  }
  try {
    const read = readCharacterInventory(await poeApiClient.getCharacter(character.name));
    return read ? { character, read } : null;
  } catch (error) {
    console.warn('[poe1-inventory] read failed:', error?.code || error?.message || error);
    return null;
  }
}

// The Path of Exile 1 map last entered: whether the read it starts from was taken, whether the map has been left,
// and whether its loot has been asked for. One map's entry read never counts another map.
let poe1MapEntry = null;

// Says in the game how the read at a Path of Exile 1 map entry went, as the cards of a screen read do for Path of
// Exile 2. The start card and the character question come first, so the line waits for them; it is dropped once the
// map was left or another one was entered.
const POE1_ENTRY_CARD_WAIT_MS = 500;
const POE1_ENTRY_CARD_TRIES = 60;
function tellPoe1Entry(entry, kind, triesLeft = POE1_ENTRY_CARD_TRIES) {
  if (poe1MapEntry !== entry || entry.exited || !isOverlayEnabled()) {
    return;
  }
  if (overlayStartMapPromptState || overlayCharacterPromptState) {
    if (triesLeft > 0) {
      setTimeout(() => tellPoe1Entry(entry, kind, triesLeft - 1), POE1_ENTRY_CARD_WAIT_MS);
    }
    return;
  }
  showInventoryStatus(kind);
}

function startPoe1EntryRead() {
  if (gameDetector?.getDetectedGame?.() !== 'poe1') {
    poe1MapEntry = null;
    return;
  }
  const reads = canReadPoe1Inventory('poe1');
  // Reading is on and a player is signed in to the app, but this device's Path of Exile connection has ended or was
  // removed: nothing can be read until they connect again, which only they can do.
  const notLinked = !reads
    && readParsedSetting('inventoryReadEnabled') !== false
    && Boolean(getActiveProfile())
    && !poeApiClient?.isAuthenticated();
  const entry = { exited: false, settled: false, resumed: false, applied: null };
  entry.applied = fetchPoe1Inventory()
    .then((got) => Boolean(got) && inventoryWatcher.applyApiRead('poe1', got.read, { character: got.character }))
    .catch(() => false);
  poe1MapEntry = entry;
  if (reads || notLinked) {
    entry.applied
      .then((applied) => tellPoe1Entry(entry, applied ? 'savedApi' : (notLinked ? 'apiNotLinked' : 'apiFailed')))
      .catch((error) => console.warn('[poe1-inventory] could not show the entry read:', error?.message || error));
  }
}

// The Path of Exile 1 map that just ended was entered again. The inventory is read again, as for any map: between the
// two visits the player was where the stash is, so the read from the first entry no longer says what the map gave. A
// count of the first visit still under way is called off without marking the run as uncounted; what it had not
// counted yet stays uncounted, never guessed.
function resumePoe1Entry() {
  if (poe1MapEntry) {
    poe1MapEntry.resumed = true;
  }
  startPoe1EntryRead();
}

function notePoe1MapExited() {
  if (poe1MapEntry) {
    poe1MapEntry.exited = true;
  }
}

/**
 * Counts a finished Path of Exile 1 map: the character's inventory now, against the read taken at its entry. The map
 * is left uncounted when that read was not taken, when the map was ended before it was left, when GGG does not answer
 * in time, or when another map was entered meanwhile: by then the inventory is no longer what the map left behind, and
 * what the player took out of the stash would count as loot.
 */
async function settlePoe1Inventory(session) {
  if (!session?.id || session.poeVersion !== 'poe1' || !inventoryWatcher?.readsFromApi('poe1')) {
    return;
  }
  const entry = poe1MapEntry;
  const usable = Boolean(entry) && entry.exited && !entry.settled;
  if (entry) {
    entry.settled = true;
  }
  try {
    const startedAt = Date.now();
    let counted = usable && await entry.applied;
    if (counted) {
      await new Promise((resolve) => setTimeout(resolve, POE1_SETTLE_DELAY_MS));
      const got = await fetchPoe1Inventory();
      counted = Boolean(got)
        && poe1MapEntry === entry
        && Date.now() - startedAt <= POE1_SETTLE_DEADLINE_MS
        && inventoryWatcher.applyApiRead('poe1', got.read, { character: got.character, sessionId: session.id });
    }
    // A run that was resumed meanwhile is running again: its next end waits for a read of its own.
    if (!counted && !entry?.resumed) {
      inventoryWatcher.dropPending(session.id);
    }
  } catch (error) {
    // Nobody waits for this: it is started as a map ends and must not end as an unhandled rejection.
    console.warn('[poe1-inventory] settle failed:', error?.message || error);
  }
}

async function addInventoryLoot(sessionId, items, mapCount = 1, unread = false, unreadCandidates = [], unreadOther = false) {
  const before = localJournal.getSession(readJournal(), sessionId);
  if (!before) {
    throw Object.assign(new Error('Session not found'), { code: 'SESSION_NOT_FOUND' });
  }
  await withTimeout(loadSessionPrices(before), SESSION_PRICES_WAIT_MS).catch(() => null);
  // The run may have moved to another league during the wait (moveSessionLeague): its loot takes the league it has now.
  let session = localJournal.getSession(readJournal(), sessionId) || before;
  if (session.league !== before.league || session.poeVersion !== before.poeVersion) {
    await withTimeout(loadSessionPrices(session), SESSION_PRICES_WAIT_MS).catch(() => null);
    session = localJournal.getSession(readJournal(), sessionId) || session;
  }
  // Another league's prices would be written into this map's history for good; no price counts as 0.
  const priced = priceService.poeVersion === session.poeVersion && priceService.league === session.league;
  const entries = items.map(({ name, quantity }) => ({
    itemName: name,
    itemType: priceService.getItemType(name),
    quantity,
    chaosValue: priced ? readLocalChaosPrice(name, session.poeVersion) || 0 : 0,
    divineValue: priced ? priceService.getPriceInfo(name)?.divineValue ?? null : null,
    icon: priced ? priceService.getPriceInfo(name)?.icon : null,
    source: 'inventory'
  }));
  const { journal, session: updated } = localJournal.addLoot(readJournal(), sessionId, entries, {
    createId: () => crypto.randomUUID(),
    now: new Date(),
    lootUnread: unread,
    unreadCandidates,
    unreadOther
  });
  writeJournal(journal);
  if (mainWindow) {
    mainWindow.webContents.send('session-loot-updated', { ...updated, lootMapCount: mapCount });
  }
  noteInventoryRead('added', {
    count: items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0),
    mapName: updated.mapName || null
  });
  // With the overlay off the game is in front of the in-app notice, so the result needs a notification of its own. It
  // names the best item that passes the valuable drop alert, as the overlay card would mark it.
  if (!isOverlayEnabled()) {
    const valuableChaos = priced
      ? getValuableDropChaos(normalizeDropAlertDivine(store.get('dropAlertDivine')), { divineChaos: readLocalChaosPrice('Divine Orb', session.poeVersion) })
      : null;
    const valuable = valuableChaos
      ? entries.filter((entry) => entry.chaosValue >= valuableChaos).sort((a, b) => b.chaosValue - a.chaosValue)[0]
      : null;
    const body = t('mapProfitBody', { value: Math.round(updated.profitChaos) });
    showNotification(updated.mapName || t('unknownMap'), valuable ? `${body} · ${t('valuableDropBody', { name: valuable.itemName })}` : body);
  }
}

// Holds the read hotkeys only while someone is signed in and the game window has focus (see shouldEnableScanHotkeys).
function syncScanHotkeys() {
  tickInventoryWatcher();

  const enabled = Boolean(getActiveProfile(readParsedSetting));
  let foregroundProcessId = null;
  if (enabled) {
    try {
      foregroundProcessId = win32Probe.getForegroundProcessId();
    } catch {
      // Unreadable: the hotkeys stay released.
    }
  }

  const shouldBeActive = shouldEnableScanHotkeys({
    enabled,
    foregroundProcessId,
    gameProcessIds: getGameProcessIds()
  });
  if (shouldBeActive === scanHotkeysActive) {
    return;
  }

  scanHotkeysActive = shouldBeActive;
  if (shouldBeActive) {
    tryRegisterGlobalShortcuts();
  } else {
    globalShortcut.unregisterAll();
  }
}

function releaseInactiveScanHotkeys() {
  if (!scanHotkeysActive) {
    globalShortcut.unregisterAll();
  }
}

/**
 * Start a new map session
 */
async function startNewSession(input = {}) {
  try {
    const { activeVersion: poeVersion, league } = resolveLeagueContext(input);
    const farmTypeId = normalizeStoredFarmTypeId(input.farmTypeId || input.mapType || getActiveFarmTypeId());

    // Resolve the map name. Cancelling here leaves a running map as it is.
    const mapName = input.mapName || await promptMapName(currentSession);
    if (!mapName) return;

    // End the current session first when one is active.
    if (currentSession) {
      await endCurrentSession();
    }

    const cost = await resolveStartCost(input, farmTypeId, poeVersion, league);

    // Session olustur
    const { journal, session } = localJournal.startSession(readJournal(), {
      mapName,
      mapTier: input.mapTier || null,
      farmTypeId,
      strategyTag: input.strategyTag || null,
      notes: input.notes || null,
      costChaos: cost.costChaos,
      costSource: cost.costSource,
      costPending: cost.costPending,
      costEntry: cost.costEntry,
      poeVersion,
      league,
      startedAt: input.startedAt
    }, { id: crypto.randomUUID(), now: new Date() });
    writeJournal(journal);
    appendAuditTrail('auditSessionStarted', { mapName });

    currentSession = session;
    overlayStartMapPromptState = null;
    if (typeof updateOverlayWindow === 'function') {
      updateOverlayWindow();
    }
    // Prices for the loot counted after the map load in the background, so counting does not wait for them.
    if (typeof loadSessionPrices === 'function') {
      void loadSessionPrices(session);
    }

    // Renderer'a bilgi gonder
    if (mainWindow) {
      mainWindow.webContents.send('session-started', session);
    }

    return session;
  } catch (error) {
    // By message: an error from endCurrentSession above comes through toRendererError, which keeps only that.
    const body = error?.message === 'JOURNAL_UNREADABLE' ? t('journalUnreadableBody') : t('notificationTryAgain');
    showNotification(t('sessionStartFailed'), body);
    throw error;
  }
}

// The run the last map exit ended, with the map it was in. Entering that same map again, through a portal left in
// it after a death or a trip to the hideout, carries the run on.
let lastEndedRun = null;
let enteredMapIdentity = null;
// The run carried on at the last resume. While it runs again, a result of its first end that the main window was
// still saving or showing is no longer this run's result.
let resumedRunId = null;

function isResumedRunResult(result) {
  return Boolean(result?.sessionId) && result.sessionId === resumedRunId && currentSession?.id === resumedRunId;
}
// The run end a map exit started and that has not finished yet. A map entered meanwhile waits for it, so the entry
// knows which run was ended.
let runEnding = null;

function isSameMapInstance(a, b) {
  return Boolean(a?.seed && b?.seed) && a.seed === b.seed && a.areaId === b.areaId;
}

/**
 * Opens the run of the map that was just left, when the map entered now is that same one. Returns the run, or null:
 * then the entry is a new map. Only a map the game named with a seed can be told apart from another map of its kind.
 */
function resumeEndedRun(mapIdentity, enteredAt = null) {
  const ended = lastEndedRun;
  lastEndedRun = null;
  enteredMapIdentity = mapIdentity || null;
  if (!ended || currentSession || !isSameMapInstance(ended.identity, mapIdentity) || getActiveProfile()?.id !== ended.profileId) {
    return null;
  }
  try {
    const journal = readJournal();
    const stored = localJournal.getSession(journal, ended.sessionId);
    if (!stored || stored.status !== 'completed' || localJournal.getActiveSession(journal)) {
      return null;
    }
    // The time away ends when the map was entered again, not when this runs: an entry can wait for the run's end to
    // finish (a cost in Divine waits for its rate), and the player is back in the map meanwhile.
    const now = new Date();
    const entered = enteredAt ? new Date(enteredAt) : null;
    const resumedAt = entered && Number.isFinite(entered.getTime()) && entered <= now ? entered : now;
    const resumed = localJournal.resumeSession(journal, ended.sessionId, { now: resumedAt });
    writeJournal(resumed.journal);
    currentSession = resumed.session;
    resumedRunId = resumed.session.id;
    // The result kept for the run's first end would stand beside the one its real end writes.
    const storeKey = getMapResultsStoreKey();
    if (storeKey) {
      store.set(storeKey, getStoredMapResults().filter((result) => result?.sessionId !== ended.sessionId));
    }
    overlayMapResultState = null;
    clearOverlayMapResultDismissTimer();
    if (mainWindow) {
      mainWindow.webContents.send('session-started', currentSession);
    }
    return currentSession;
  } catch (error) {
    // The entry then starts a new run, as it did before runs could be resumed.
    console.warn('Could not resume the run of the map entered again', error);
    return null;
  }
}

// Called as a map exit starts ending its run, with the promise of that end. The map and the profile are those of the
// exit, whatever has changed by the time the run has ended. A run that could not be ended leaves nothing to resume.
function rememberEndedRun(ending) {
  const identity = enteredMapIdentity;
  const profileId = getActiveProfile()?.id || null;
  const remembered = Promise.resolve(ending).then((session) => {
    // Kept until the next map entry, which either is this map again or drops it.
    lastEndedRun = session?.id && identity?.seed ? { sessionId: session.id, identity, profileId } : null;
  }, () => {
    lastEndedRun = null;
  }).then(() => {
    if (runEnding === remembered) {
      runEnding = null;
    }
  });
  runEnding = remembered;
  return remembered;
}

function waitForRunEnding() {
  return runEnding;
}

async function handleMapEntered(data) {
  // An exit whose run is still being ended (a cost in Divine waits for its rate) is let finish first.
  if (typeof waitForRunEnding === 'function' && waitForRunEnding()) {
    await waitForRunEnding();
  }
  const resumed = typeof resumeEndedRun === 'function' ? resumeEndedRun(data?.mapIdentity, data?.timestamp) : null;
  if (resumed) {
    inventoryWatcher?.mapResumed(resumed.id);
    if (typeof resumePoe1Entry === 'function') {
      resumePoe1Entry();
    }
  } else {
    inventoryWatcher?.mapEntered();
    if (typeof startPoe1EntryRead === 'function') {
      startPoe1EntryRead();
    }
  }
  inventoryReadAnnounced.clear();
  if (overlayInventoryStatus?.kind === 'firstRead') {
    clearTimeout(overlayInventoryStatusTimer);
    overlayInventoryStatusTimer = null;
    overlayInventoryStatus = null;
    updateOverlayWindow();
  }
  publishRuntimeSessionEvent('area_entered', data);
}

function getSessionValueNumber(session = {}, ...fields) {
  for (const field of fields) {
    const value = session[field];
    const normalized = Number(value);
    if (Number.isFinite(normalized)) {
      return normalized;
    }
  }

  return 0;
}

function shouldAutoEndSessionOnMapExit(session = {}) {
  const poeVersion = normalizePoeVersion(session.poeVersion ?? session.poe_version)
    || 'poe1';

  // Without account:stashes (the built-in sign-in) there is no stash diff to wait for.
  if (poeVersion !== 'poe1' || !poeApiClient?.hasScope('account:stashes')) {
    return true;
  }

  const totalLootChaos = getSessionValueNumber(session, 'totalLootChaos', 'total_loot_chaos');

  // With stash access, PoE1 profit is finalized by the stash before/after diff. If no
  // loot has been recorded yet, keep the session open after leaving the map so
  // the player can dump loot and calculate the stash diff first. The profit says nothing
  // about it: a map with an entry cost starts below zero.
  return totalLootChaos !== 0 || (session.lootEntries?.length ?? 0) > 0;
}

async function resolveShutdownSessionCompletion(session = {}) {
  const poeVersion = normalizePoeVersion(session.poeVersion ?? session.poe_version) || 'poe1';

  if (poeVersion === 'poe1') {
    try {
      const persistedProfit = await withTimeout(
        calculateSessionProfitFromPersistedSnapshots({
          sessionId: session.id,
          league: session.league,
          poeVersion
        }),
        8000,
        'Timed out while calculating shutdown stash profit'
      );
      const report = persistedProfit?.report || null;
      const summary = report?.summary || {};
      const totalLootChaos = Number(summary.totalGainedChaos);
      const profitChaos = Number(summary.netProfitChaos);

      if (report && Number.isFinite(totalLootChaos) && Number.isFinite(profitChaos)) {
        return {
          totalLootChaos: Math.max(0, totalLootChaos),
          profitChaos,
          report
        };
      }
    } catch (error) {
      console.warn('Unable to calculate PoE1 stash profit during shutdown; closing session with its recorded loot', error);
    }
  }

  // No stash totals: the journal values the session from the loot recorded in it.
  return null;
}

async function finalizeActiveSessionOnShutdown() {
  let session = currentSession || null;

  if (!session) {
    try {
      session = loadActiveSession();
    } catch (error) {
      console.warn('Unable to load active session during shutdown', error);
      session = null;
    }
  }

  if (!session?.id) {
    return null;
  }

  const endedAt = new Date().toISOString();
  const startedAtMs = Date.parse(session.startedAt || session.started_at);
  const endedAtMs = Date.parse(endedAt);
  const durationSeconds = Number.isFinite(startedAtMs) && Number.isFinite(endedAtMs) && endedAtMs >= startedAtMs
    ? Math.max(1, Math.round((endedAtMs - startedAtMs) / 1000))
    : 1;
  const completion = await resolveShutdownSessionCompletion(session);
  const completedSession = await endCurrentSession({
    sessionId: session.id,
    mapName: session.mapName || session.map_name,
    startedAt: session.startedAt || session.started_at,
    endedAt,
    durationSeconds,
    totalLootChaos: completion?.totalLootChaos,
    profitChaos: completion?.profitChaos,
    shuttingDown: true
  }) || { ...session, status: 'completed', endedAt, durationSeconds };

  saveMapResultHistory(buildSessionShutdownMapResult(completedSession, {
    report: completion?.report,
    endedAt,
    durationSeconds,
    totalLootChaos: completedSession.totalLootChaos,
    profitChaos: completedSession.profitChaos
  }));

  return completedSession;
}

/**
 * Mevcut session'i bitir
 */
async function endCurrentSession(options = {}) {
  try {
    const requestedSessionId = options.sessionId || options.id || null;
    let journal = readJournal();
    let activeSession = currentSession || (requestedSessionId
      ? localJournal.getSession(journal, requestedSessionId)
      : localJournal.getActiveSession(journal));
    if (!activeSession) return;
    if (activeSession.costPending) {
      const pending = activeSession;
      const settled = await settleCostPending(journal, pending);
      // The rate lookup waits, and loot or a league move can land meanwhile: the run ends from the journal as it is now.
      // The settled cost counts only while the run still has that cost pending in the league its rate was read for.
      journal = readJournal();
      activeSession = localJournal.getSession(journal, pending.id) || pending;
      const stillPending = activeSession.league === pending.league
        && activeSession.costPending?.amount === pending.costPending.amount
        && activeSession.costPending?.unit === pending.costPending.unit;
      if (!settled.session.costPending && stillPending) {
        ({ journal, session: activeSession } = localJournal.updateCost(journal, activeSession.id, settled.session.costChaos, {
          source: 'farmType',
          now: new Date(),
          entry: activeSession.costPending
        }));
      }
    }

    const endedAt = options.endedAt || new Date().toISOString();
    const explicitDurationSeconds = Number(options.durationSeconds);
    const startedAtMs = Date.parse(activeSession.startedAt);
    const endedAtMs = Date.parse(endedAt);
    // A resumed run's last visit is only part of it: its length is the time since its start, less the time away.
    const pausedSeconds = Math.max(0, Number(activeSession.pausedSec) || 0);
    const durationSeconds = Number.isFinite(explicitDurationSeconds) && explicitDurationSeconds > 0 && !pausedSeconds
      ? Math.round(explicitDurationSeconds)
      : (Number.isFinite(startedAtMs) && Number.isFinite(endedAtMs) && endedAtMs >= startedAtMs
        ? Math.max(1, Math.round((endedAtMs - startedAtMs) / 1000) - pausedSeconds)
        : null);
    const completionPayload = {
      endedAt
    };

    if (durationSeconds !== null) {
      completionPayload.durationSeconds = durationSeconds;
    }

    const totalLootChaos = Number(options.totalLootChaos);
    const profitChaos = Number(options.profitChaos);
    if (Number.isFinite(totalLootChaos) && totalLootChaos >= 0 && Number.isFinite(profitChaos)) {
      completionPayload.totalLootChaos = totalLootChaos;
      // The stash is read once the map is open, after the map device took the map, so a stash diff does not see the
      // entry cost. The caller says how much of it its profit holds already; the rest of the run's cost comes off here.
      const includedCostChaos = Number(options.entryCostChaos) || 0;
      completionPayload.profitChaos = profitChaos - ((Number(activeSession.costChaos) || 0) - includedCostChaos);
    }

    const ended = localJournal.endSession(journal, activeSession.id, completionPayload, { now: new Date() });
    writeJournal(ended.journal);
    const session = { ...ended.session, ...completionPayload };
    appendAuditTrail('auditSessionEnded', { mapName: session.mapName });

    // The OS notice names the map; the in-app result and the overlay card carry the rest.
    const profit = Math.round(parseFloat(session.profitChaos) || 0);
    // The entry cost makes a map without loot a loss, so the loot decides whether there is a profit to report. A stash
    // diff's totals are final, with the entry cost already taken off.
    const hasLoot = completionPayload.profitChaos !== undefined || Number(session.totalLootChaos) > 0 || session.lootEntries?.length;
    let outcome;
    if (hasLoot && profit < 0) {
      outcome = t('mapLossBody', { value: Math.abs(profit) });
    } else if (hasLoot) {
      outcome = t('mapProfitBody', { value: profit > 0 ? `+${profit}` : String(profit) });
    } else {
      // Nothing was counted from the inventory or read from the stash, so there is no profit to report. The window and the overlay read this too.
      outcome = t('mapNoLootBody');
      session.noLoot = true;
    }
    const inventoryCanSettle = !options.shuttingDown && Boolean(inventoryWatcher?.sessionEnded(session));
    // A Path of Exile 1 map gets its read from GGG, by itself and within seconds: there is no inventory to open, so
    // the map does not show as waiting for one.
    const settlesFromApi = inventoryCanSettle && Boolean(inventoryWatcher.readsFromApi?.(session.poeVersion));
    const waitingOnRead = Boolean(session.noLoot) && inventoryCanSettle && !settlesFromApi && store.get('inventoryReadEnabled') !== false;
    // With no baseline there is nothing to count this map against, however the player opens the inventory later.
    session.lootUncounted = waitingOnRead && !inventoryWatcher.hasBaseline(session.poeVersion);
    session.lootPending = waitingOnRead && !session.lootUncounted;
    if (settlesFromApi && typeof settlePoe1Inventory === 'function') {
      settlePoe1Inventory(session);
    }
    let duration = '';
    if (durationSeconds) {
      const minutes = Math.floor(durationSeconds / 60);
      const seconds = durationSeconds % 60;
      duration = ` · ${minutes ? t('mapDuration', { minutes, seconds }) : t('mapDurationSeconds', { seconds })}`;
    }
    // A process's first toast makes Electron check its Start Menu shortcut on a worker, and the process cannot exit until
    // that check ends. The map is already saved, so a quit does not wait on this summary.
    if (!options.shuttingDown) {
      showNotification(session.mapName || t('unknownMap'), `${outcome}${duration}`);
    }

    // Renderer'a bilgi gonder
    if (mainWindow) {
      mainWindow.webContents.send('session-ended', session);
    }

    currentSession = null;
    if (typeof updateOverlayWindow === 'function') {
      updateOverlayWindow();
    }

    return session;
  } catch (error) {
    const body = error?.message === 'JOURNAL_UNREADABLE' ? t('journalUnreadableBody') : t('notificationTryAgain');
    showNotification(t('sessionEndFailed'), body);
    throw toRendererError(error, t('sessionEndFailed'));
  }
}

/**
 * Asks before a map starts without a name, and before that ends a running map. showMessageBox cannot take text, so it
 * only confirms.
 */
async function promptMapName(runningSession = null) {
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    buttons: [runningSession ? t('promptEndConfirm') : t('promptStart'), t('promptCancel')],
    defaultId: runningSession ? 1 : 0,
    // Without this, Esc answers the first button unless the label reads "Cancel", which the Turkish one does not.
    cancelId: 1,
    title: t('promptTitle'),
    message: runningSession
      ? t('promptEndMessage', { mapName: runningSession.mapName || t('unknownMap') })
      : t('promptMessage'),
    detail: runningSession ? t('promptEndDetail') : t('promptDetail')
  });

  if (response === 0) {
    return t('unknownMap');
  }

  return null;
}

/**
 * Bildirim goster
 */
function showNotification(title, body) {
  if (!store.get('notifications')) return;

  // The window in front already shows the in-app notice; the OS notification is for when the player is elsewhere.
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused()) {
    return;
  }

  const notification = new (require('electron').Notification)({
    title,
    body,
    icon: APP_ICON_PATH
  });

  notification.show();
}

/**
 * Log parser olaylarini dinle
 */
function normalizeRuntimeLogEvent(type, data = {}) {
  const areaName = data.areaName || data.mapName || data.location || 'Unknown Area';
  const rawTimestamp = data.at ?? data.timestamp ?? 0;
  const parsedTimestamp = rawTimestamp instanceof Date ? rawTimestamp : new Date(rawTimestamp);
  const at = Number.isNaN(parsedTimestamp.getTime())
    ? new Date(0).toISOString()
    : parsedTimestamp.toISOString();

  return {
    type,
    areaName,
    at,
    mapTier: data.mapTier ?? null,
    source: 'logParser',
    exitLocation: data.location || null
  };
}

function getRuntimeSessionSnapshot(options = {}) {
  return cloneRuntimeSessionState(runtimeSessionState, {
    now: options.now ?? new Date()
  });
}

function clearRuntimeSession(reason, options = {}) {
  clearRuntimeSessionState(runtimeSessionState, {
    reason,
    at: options.at ?? options.now ?? new Date()
  });
  const runtimeSession = getRuntimeSessionSnapshot({
    now: options.at ?? options.now
  });
  if (typeof updateOverlayWindow === 'function') {
    updateOverlayWindow({ runtimeSession });
  }
  return runtimeSession;
}

function publishRuntimeSessionEvent(type, data = {}) {
  const runtimeEvent = normalizeRuntimeLogEvent(type, data);
  applyRuntimeEvent(runtimeSessionState, runtimeEvent);

  const payload = {
    ...data,
    runtimeSession: getRuntimeSessionSnapshot({ now: runtimeEvent.at })
  };
  const channel = type === 'area_exited' ? 'map-exited' : 'map-entered';

  if (mainWindow) {
    mainWindow.webContents.send(channel, payload);
  }

  if (typeof updateOverlayWindow === 'function') {
    updateOverlayWindow({ runtimeSession: payload.runtimeSession });
  }

  return payload;
}

function setupLogParser() {
  let poePath = store.get('poePath');

  // Varsayilan yol
  const defaultPath = DEFAULT_POE_LOG_PATH;

  // Eger poePath bos veya dosya yoksa, varsayilani dene
  // A stored path that is not a local .txt file (saved before the check) counts as empty and is never opened.
  if (!isValidPoePath(poePath) || !require('fs').existsSync(poePath)) {
    if (require('fs').existsSync(defaultPath)) {
      poePath = defaultPath;
      store.set('poePath', defaultPath);
    } else {
      return;
    }
  }

  // A newly found Client.txt folder becomes a redaction target before the parser can log its path.
  refreshRedactionTargets();
  logParser = new LogParser(poePath, {
    poeVersion: normalizePoeVersion(store.get('lastDetectedPoeVersion'))
      || normalizePoeVersion(store.get('poeVersion'))
      || 'poe1'
  });

  // The "Playing as" prompt waits until the game is in the world.
  logParser.on('areaEntered', showPendingCharacterPrompt);
  logParser.on('areaGenerated', scheduleCharacterPromptAfterLoad);
  logParser.on('gameSessionLeft', dropPendingCharacterPrompt);

  logParser.on('mapEntered', (data) => {
    handleMapEntered(data).catch(() => {
        showNotification(t('sessionStartFailed'), t('notificationTryAgain'));
    });
  });

  logParser.on('mapExited', (data) => {
    if (typeof notePoe1MapExited === 'function') {
      notePoe1MapExited();
    }
    const runtimePayload = publishRuntimeSessionEvent('area_exited', data);
    if (currentSession && shouldAutoEndSessionOnMapExit(currentSession)) {
      const instances = Array.isArray(runtimePayload?.runtimeSession?.instances)
        ? runtimePayload.runtimeSession.instances
        : [];
      const lastCompletedInstance = instances[instances.length - 1] || null;
      const ending = endCurrentSession({
        endedAt: data.timestamp,
        durationSeconds: lastCompletedInstance?.durationSeconds
      });
      // A run that could not be ended is handled below; for resuming it only leaves nothing to resume.
      if (typeof rememberEndedRun === 'function') {
        rememberEndedRun(ending);
      }
      ending.catch((error) => {
        // endCurrentSession has shown the notification. readJournal has logged an unreadable journal already; any other
        // failure still reaches the error log as an unhandled rejection.
        if (error?.message !== 'JOURNAL_UNREADABLE') {
          throw error;
        }
      });
    }
  });

  // Play, back to character select, and character names from level-up/death lines (party members included);
  // the renderer matches names against the account's own characters.
  const gameSessionChannels = {
    gameSessionEntered: 'game-session-entered',
    gameSessionLeft: 'game-session-left',
    characterLogLine: 'character-log-line'
  };
  for (const [eventName, channel] of Object.entries(gameSessionChannels)) {
    logParser.on(eventName, (data) => {
      if (mainWindow) {
        mainWindow.webContents.send(channel, data);
      }
    });
  }

  logParser.start();
  try {
    logParser.bootstrapFromTail({
      maxAgeMs: 10 * 60 * 1000
    });
  } catch (error) {
    console.warn('Failed to bootstrap map state from Client.txt tail', error);
  }
}

/**
 * Game detector - auto-detect PoE 1 / PoE 2 running
 */
function setupGameDetector() {
  gameDetector = new GameDetector();

  gameDetector.on('gameLaunched', ({ version, processes }) => {
    const gameLabel = version === 'poe2' ? 'Path of Exile 2' : 'Path of Exile';
    console.log(`[GameDetector] ${gameLabel} launched`);
    applyGameVersion(version, { processes });
  });

  gameDetector.on('gameSwitched', ({ from, to, processes }) => {
    const fromLabel = from === 'poe2' ? 'PoE 2' : 'PoE 1';
    const toLabel = to === 'poe2' ? 'PoE 2' : 'PoE 1';
    console.log(`[GameDetector] Switched from ${fromLabel} to ${toLabel}`);
    applyGameVersion(to, { processes });
  });

  gameDetector.on('gameClosed', ({ version }) => {
    handleGameClosed(version);
  });

  gameDetector.start();
}

function handleGameClosed(version, at = new Date()) {
  const gameLabel = version === 'poe2' ? 'Path of Exile 2' : 'Path of Exile';
  const runtimeSession = clearRuntimeSession('game_closed', { at });
  const payload = {
    version,
    runtimeSession
  };

  console.log(`[GameDetector] ${gameLabel} closed`);
  // A start card still up has no game to start a map in: it goes, and the cancel ends the window's wait for it.
  if (overlayStartMapPromptState) {
    cancelStartMapPromptOverlay();
  }
  if (mainWindow) {
    mainWindow.webContents.send('game-closed', payload);
  }

  return payload;
}

/**
 * Apply detected game version — update store, price service, log parser, and notify renderer
 */
function applyGameVersion(version, options = {}) {
  const previousDetectedVersion = store.get('lastDetectedPoeVersion');
  store.set('lastDetectedPoeVersion', version);
  // The Settings game follows the game being played, so screens that fall back to it agree after the game closes.
  store.set('poeVersion', version);
  const storedPoePath = store.get('poePath');
  const versionChanged = version !== previousDetectedVersion;
  const runtimePriceVersion = priceService?.poeVersion === 'poe2'
    ? 'poe2'
    : (priceService?.poeVersion === 'poe1' ? 'poe1' : null);
  const shouldRetargetPriceService = Boolean(priceService && runtimePriceVersion !== version);
  let detectedLogPath = null;

  // Always re-check the runtime Client.txt path so same-version launches can refresh tracking.
  detectedLogPath = GameDetector.findLogPath(version, {
    processes: Array.isArray(options.processes) ? options.processes : []
  });
  // A game found on a network share is not tracked: storing that path would make every Settings save fail the check.
  if (!isValidPoePath(detectedLogPath)) {
    detectedLogPath = null;
  }

  if (shouldRetargetPriceService) {
    // Runtime services follow the detected game.
    priceService.setPoeVersion(version);
    priceService.clearCache();
  }

  const shouldUpdatePoePath = Boolean(detectedLogPath && detectedLogPath !== storedPoePath);
  const storedPoePathUsable = isValidPoePath(storedPoePath) && fs.existsSync(storedPoePath);
  const runtimeLogPath = detectedLogPath || (storedPoePathUsable ? storedPoePath : null);
  const logParserNeedsResync = !logParser || !logParser.isRunning;
  const shouldRestartLogParser = Boolean(
    runtimeLogPath && (versionChanged || shouldUpdatePoePath || logParserNeedsResync)
  );
  let runtimeSession = null;

  if (shouldUpdatePoePath) {
    store.set('poePath', detectedLogPath);
  }

  if (shouldRestartLogParser) {
    runtimeSession = clearRuntimeSession('log_parser_restarted');
    if (logParser) {
      logParser.stop();
    }
    setupLogParser();
  }

  // Notify renderer to update UI (icons, labels, etc.)
  if (mainWindow) {
    mainWindow.webContents.send('game-version-changed', {
      version,
      settingsVersion: version,
      lastDetectedVersion: version,
      logPath: detectedLogPath || store.get('poePath'),
      ...(runtimeSession ? { runtimeSession } : {})
    });
  }
}

// The server a save would start sending to, or null when it sends nowhere new: online stays off, or it was already on
// for the same server. An address in the save that fails the check is null too, so applyDesktopSettings refuses it as
// before. The stored address is only parsed, because it can predate the check and the client still sends to it.
function getOnlineConfirmOrigin(settings) {
  if (!settings || typeof settings !== 'object') {
    return null;
  }
  const hasApiUrl = Object.prototype.hasOwnProperty.call(settings, 'apiUrl');
  const hasOnline = Object.prototype.hasOwnProperty.call(settings, 'onlineEnabled');
  if (!hasApiUrl && !hasOnline) {
    return null;
  }
  const nextOnline = hasOnline ? settings.onlineEnabled === true : isOnlineEnabled();
  const nextUrl = hasApiUrl
    ? (typeof settings.apiUrl === 'string' ? settings.apiUrl.trim() : settings.apiUrl)
    : store.get('apiUrl');
  if (!nextOnline || (hasApiUrl && !isValidApiUrl(nextUrl))) {
    return null;
  }
  let nextOrigin;
  try {
    nextOrigin = new URL(nextUrl).origin;
  } catch {
    // Nothing can be sent to an address that does not parse.
    return null;
  }
  let storedOrigin = null;
  try {
    storedOrigin = new URL(store.get('apiUrl')).origin;
  } catch {
    // No usable stored address: the save is a new server.
  }
  return isOnlineEnabled() && nextOrigin === storedOrigin ? null : nextOrigin;
}

let onlineConfirmOpen = false;

// Main asks, not the page, because a script in the page cannot answer a system dialog. Cancel is the default, a dialog
// that fails counts as Cancel, and a second save while one is open is refused instead of stacking another. A save that
// needs no prompt can still change the stored server meanwhile, so Allow counts only if the save would still send to
// the server the dialog named. The handler applies the save in the same tick, so nothing can change it in between.
async function confirmOnlineSend(settings) {
  const origin = getOnlineConfirmOrigin(settings);
  if (!origin) {
    return true;
  }
  if (onlineConfirmOpen) {
    return false;
  }
  onlineConfirmOpen = true;
  try {
    const choice = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: [t('onlineSendConfirm'), t('promptCancel')],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      title: t('onlineSendTitle'),
      message: t('onlineSendMessage', { server: origin }),
      detail: t('onlineSendDetail')
    });
    if (choice.response !== 0) {
      return false;
    }
    const originNow = getOnlineConfirmOrigin(settings);
    return originNow === null || originNow === origin;
  } catch {
    return false;
  } finally {
    onlineConfirmOpen = false;
  }
}

const SETTINGS_ALLOWLIST = new Set([
  'apiUrl', 'onlineEnabled', 'poePath', 'autoStartSession', 'notifications',
  'soundNotifications', 'language', 'poeVersion', 'defaultLeaguePoe1', 'defaultLeaguePoe2',
  'scanHotkey', 'stashScanHotkey', 'overlayEnabled', 'inventoryReadEnabled', 'lastKnownAccountState', 'theme',
  'dropAlertDivine'
]);

function applyDesktopSettings(settings = {}) {
  const hasApiUrl = Object.prototype.hasOwnProperty.call(settings, 'apiUrl');
  const normalizedApiUrl = hasApiUrl && typeof settings.apiUrl === 'string'
    ? settings.apiUrl.trim()
    : settings.apiUrl;

  if (hasApiUrl && !normalizedApiUrl) {
    throw new Error('Invalid API URL');
  }

  if (hasApiUrl && !isValidApiUrl(normalizedApiUrl)) {
    throw new Error('Invalid API URL');
  }

  // An empty path means the default one.
  const hasPoePath = Object.prototype.hasOwnProperty.call(settings, 'poePath');
  const normalizedPoePath = hasPoePath && typeof settings.poePath === 'string'
    ? settings.poePath.trim()
    : settings.poePath;
  if (hasPoePath && normalizedPoePath !== '' && !isValidPoePath(normalizedPoePath)) {
    throw new Error('Invalid Client.txt path');
  }

  const hasScanHotkey = Object.prototype.hasOwnProperty.call(settings, 'scanHotkey');
  const hasStashScanHotkey = Object.prototype.hasOwnProperty.call(settings, 'stashScanHotkey');
  const shouldRefreshHotkeys = hasScanHotkey || hasStashScanHotkey;
  const hotkeyOverrides = {};
  if (hasScanHotkey) {
    hotkeyOverrides.scanHotkey = settings.scanHotkey;
  }
  if (hasStashScanHotkey) {
    hotkeyOverrides.stashScanHotkey = settings.stashScanHotkey;
  }
  const normalizedHotkeys = shouldRefreshHotkeys
    ? getValidatedHotkeySettings(hotkeyOverrides)
    : null;
  // Every save sends both hotkeys. Only new ones are checked, so a key another app holds while the game
  // is not in front does not block unrelated settings.
  const storedHotkeys = shouldRefreshHotkeys ? getValidatedHotkeySettings() : null;
  const hotkeysChanged = shouldRefreshHotkeys && (
    normalizedHotkeys.scanHotkey !== storedHotkeys.scanHotkey
    || normalizedHotkeys.stashScanHotkey !== storedHotkeys.stashScanHotkey
  );

  if (hotkeysChanged) {
    // Registering checks that no other app holds the keys; outside the game they are released again.
    try {
      registerGlobalShortcuts(normalizedHotkeys);
    } finally {
      releaseInactiveScanHotkeys();
    }
  }

  for (const [key, value] of Object.entries(settings)) {
    if (key === 'defaultLeague') {
      const { leagueKey } = resolveLeagueContext({
        activeVersion: settings.poeVersion,
        league: value
      });
      store.set(leagueKey, value);
      continue;
    }

    if (!SETTINGS_ALLOWLIST.has(key)) {
      continue;
    }

    if (key === 'scanHotkey' || key === 'stashScanHotkey') {
      store.set(key, normalizedHotkeys[key]);
      continue;
    }

    if (key === 'apiUrl') {
      // A new server starts signed out. The stored session goes first and the client moves only after that, so a save that
      // fails at any point, or a retry of one, cannot leave the old server's cookie beside the new address.
      if (apiClient?.isNewOrigin(normalizedApiUrl)) {
        store.set('authToken', null);
        store.set('authTokenEncrypted', null);
      }
      apiClient?.setBaseURL(normalizedApiUrl);
      store.set(key, normalizedApiUrl);
      continue;
    }

    if (key === 'onlineEnabled') {
      store.set(key, value === true);
      continue;
    }

    if (key === 'dropAlertDivine') {
      store.set(key, normalizeDropAlertDivine(value));
      continue;
    }

    if (key === 'poePath') {
      store.set(key, normalizedPoePath);
      continue;
    }

    if (key === 'lastKnownAccountState') {
      const accountStateKey = getAccountStateStoreKey();
      if (accountStateKey) {
        store.set(accountStateKey, value);
      }
      continue;
    }

    store.set(key, value);
  }

  if (Object.prototype.hasOwnProperty.call(settings, 'onlineEnabled') && apiClient) {
    apiClient.setOnline(settings.onlineEnabled === true);
  }

  if (shouldRefreshHotkeys) {
    refreshTrayMenu();
  }

  if (Object.prototype.hasOwnProperty.call(settings, 'overlayEnabled')) {
    ensureOverlayWindowForSettings();
  }

  // The status line follows the reading toggle.
  if (Object.prototype.hasOwnProperty.call(settings, 'inventoryReadEnabled')) {
    sendInventoryReadStatus();
  }

  return true;
}

function handleLogout() {
  appendAuditTrail('auditLogout');
  store.set('authToken', null);
  store.set('authTokenEncrypted', null);
  store.set('currentUserId', null);
  store.set('activeProfileId', null);
  apiClient.setToken(null);
  currentSession = null;
  if (stashAnalyzer) {
    stashAnalyzer.clearAll();
  }
  overlayMapResultState = null;
  clearOverlayMapResultDismissTimer();
  // A "Playing as" prompt, shown or still waiting for the area to load, lists this account's characters.
  dropPendingCharacterPrompt();
  clearCharacterPromptOverlay();
  // A start card still up goes too: its buttons need a signed-in player, and the cancel ends the window's wait for it.
  if (overlayStartMapPromptState) {
    cancelStartMapPromptOverlay();
  }
  releaseStartMapPromptKeyboard();
  updateOverlayWindow({ character: null });
  // The device's Path of Exile connection belongs to the signed-in player.
  if (poeApiClient) {
    poeApiClient.clearTokens();
  }
  persistPoeClientTokens(null);
  return true;
}

function getRendererSettings() {
  const allSettings = { ...store.store };
  delete allSettings.authToken;
  delete allSettings.authTokenEncrypted;
  delete allSettings.poeOAuthTokens;
  delete allSettings.poeOAuthTokensEncrypted;
  delete allSettings.currentUserId;
  delete allSettings.localProfiles;
  delete allSettings.activeProfileId;
  // The renderer sees only the signed-in profile's character cache. Map results
  // and custom farm types reach it per profile through their own IPC.
  Object.keys(allSettings)
    .filter((key) => key.startsWith('lastKnownAccountState:') || key.startsWith('mapResults:') || key.startsWith('customFarmTypes:') || key.startsWith('overlayHiddenFarmTypes:') || key.startsWith('farmTypeCosts:') || key.startsWith('firstMapCoach:'))
    .forEach((key) => delete allSettings[key]);
  const accountStateKey = getAccountStateStoreKey();
  allSettings.lastKnownAccountState = (accountStateKey && store.get(accountStateKey)) || null;
  allSettings.scanHotkey = allSettings.scanHotkey || DEFAULT_SCAN_HOTKEY;
  allSettings.stashScanHotkey = allSettings.stashScanHotkey || DEFAULT_STASH_SCAN_HOTKEY;
  return allSettings;
}

function persistDesktopAuthSession(authCookie) {
  if (!authCookie) {
    return false;
  }

  const encrypted = encryptAuthToken(authCookie);
  if (encrypted) {
    store.set('authTokenEncrypted', encrypted);
    store.set('authToken', null);
  } else {
    store.set('authToken', authCookie);
  }

  apiClient.setToken(authCookie);
  return true;
}

/**
 * IPC handler'lari tanimla
 */
function setupIPC() {
  installValidatedIpcHandle();

  // Window controls
  ipcMain.handle('window-minimize', () => {
    if (mainWindow) mainWindow.minimize();
  });
  ipcMain.handle('window-maximize', () => {
    if (mainWindow) {
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      else mainWindow.maximize();
    }
  });
  ipcMain.handle('window-close', () => {
    hideMainWindowToTray(true);
  });

  // Ayarlari getir (secret alanlari cikar)
  ipcMain.handle('get-settings', () => getRendererSettings());

  ipcMain.handle('set-settings', async (event, settings) => {
    // A save that would start sending to a server the player has not allowed asks first; Cancel writes nothing.
    if (!(await confirmOnlineSend(settings))) {
      return { canceled: true };
    }
    try {
      return applyDesktopSettings(settings);
    } finally {
      // A save that fails part-way may already have stored a new path or server address.
      refreshRedactionTargets();
    }
  });

  ipcMain.handle('get-local-profile', () => getActiveProfile());

  ipcMain.handle('get-online-account', () => ({
    enabled: isOnlineEnabled(),
    signedIn: Boolean(apiClient?.token)
  }));

  // Checks the server address typed in Settings. Nothing is sent while online features are off.
  ipcMain.handle('test-online-connection', async (event, apiUrl) => {
    const url = typeof apiUrl === 'string' ? apiUrl.trim() : '';
    if (!isValidApiUrl(url)) {
      throw new Error('Invalid API URL');
    }

    try {
      await new APIClient(url, null, { online: isOnlineEnabled() }).healthCheck();
      return true;
    } catch (error) {
      throw toRendererError(error, 'Unable to reach the server');
    }
  });

  // Leaves the local profile and the device's Path of Exile connection as they are.
  ipcMain.handle('sign-out-online', () => {
    store.set('authToken', null);
    store.set('authTokenEncrypted', null);
    apiClient.setToken(null);
    return true;
  });

  ipcMain.handle('get-runtime-mode', () => ({
    isPackaged: app.isPackaged,
    isDev,
    forceLiveAuth
  }));

  ipcMain.handle('get-app-update-state', () => {
    return { ...(initializeAppUpdater() || {}) };
  });

  ipcMain.handle('check-for-app-update', async () => {
    const state = initializeAppUpdater();
    if (!state?.enabled) {
      return { ...state };
    }

    await appUpdateFlow.check();
    return { ...appUpdateState };
  });

  ipcMain.handle('download-app-update', () => {
    initializeAppUpdater();
    appUpdateFlow?.download();
    return { ...appUpdateState };
  });

  ipcMain.handle('install-app-update', async () => {
    initializeAppUpdater();
    if (await appUpdateFlow?.beginInstall()) {
      installUpdateOnQuit = true;
      app.quit();
    }
    return { ...appUpdateState };
  });

  ipcMain.handle('open-app-update-page', async () => {
    try {
      await shell.openExternal(APP_RELEASES_URL);
    } catch (error) {
      if (process.platform !== 'win32') {
        throw error;
      }
      await openUrlWithWindowsFallback(APP_RELEASES_URL, error);
    }
  });

  // The Currency page reads poe.ninja through the local price service; nothing goes to a server.
  ipcMain.handle('sync-currency-prices', async (event, options = {}) => {
    try {
      const { activeVersion: poeVersion, league } = resolveLeagueContext(options);
      const status = await priceService.ensureSynced(league, poeVersion, { full: true, force: true });
      notifyPricesUpdated(poeVersion, league, status);
      return status;
    } catch (error) {
      throw toRendererError(error, 'Price sync failed');
    }
  });

  ipcMain.handle('get-currency-prices', async (event, params = {}) => {
    try {
      return await getCurrencyPrices(params);
    } catch (error) {
      throw toRendererError(error, 'Failed to load prices');
    }
  });

  ipcMain.handle('get-last-known-currency-prices', async (event, params = {}) => {
    try {
      return await getLastKnownCurrencyPrices(params);
    } catch (error) {
      throw toRendererError(error, 'Failed to load prices');
    }
  });

  ipcMain.handle('get-item-icons', (event, names, poeVersion) => getItemIcons(names, poeVersion));

  ipcMain.handle('get-currency-leagues', async (event, poeVersion = 'poe1') => {
    try {
      return { activeLeagues: await priceService.getLeagues(poeVersion) };
    } catch (error) {
      // Without poe.ninja's list the Currency page opens on the league of the newest kept list, which a built-in league
      // list may not name any more.
      const lastKnownLeague = await priceSnapshots.newestLeague(poeVersion);
      if (lastKnownLeague) {
        return { activeLeagues: [], lastKnownLeague };
      }
      throw toRendererError(error, 'Failed to load leagues');
    }
  });

  // Client.txt dosya secici
  ipcMain.handle('browse-poe-path', async () => {
    const storedPoePath = store.get('poePath');
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Client.txt',
      // Without this the dialog opens in Downloads since Electron 43. A stored network path is not opened.
      defaultPath: isValidPoePath(storedPoePath) ? storedPoePath : DEFAULT_POE_LOG_PATH,
      filters: [{ name: 'Log Files', extensions: ['txt'] }],
      properties: ['openFile']
    });
    if (canceled || !filePaths.length) return null;
    return filePaths[0];
  });

  // Start a session.
  ipcMain.handle('start-session', async (event, data) => {
    return await startNewSession(data || {});
  });

  ipcMain.handle('get-active-farm-type', () => getActiveFarmTypeId());

  ipcMain.handle('set-active-farm-type', (event, farmTypeId) => {
    return setActiveFarmTypeId(farmTypeId);
  });

  ipcMain.handle('get-custom-farm-types', () => getStoredCustomFarmTypes());

  ipcMain.handle('get-farm-type-costs', () => getStoredFarmTypeCosts());

  ipcMain.handle('get-overlay-hidden-farm-types', () => getStoredOverlayHiddenFarmTypes());

  ipcMain.handle('set-overlay-farm-type-hidden', (event, farmTypeId, hidden) => {
    assertDesktopUserAuthenticated();
    return setStoredOverlayFarmTypeHidden(farmTypeId, hidden === true);
  });

  ipcMain.handle('set-farm-type-cost', async (event, farmTypeId, input) => {
    try {
      assertDesktopUserAuthenticated();
      const result = setStoredFarmTypeCost(farmTypeId, input);
      if (result.ok) {
        await applyFarmTypeCostToRunningSession(farmTypeId, result.costs[farmTypeId] || null);
      }
      return result;
    } catch (error) {
      throw toRendererError(error, 'Failed to save the farm type cost');
    }
  });

  ipcMain.handle('save-custom-farm-type', (event, input) => {
    assertDesktopUserAuthenticated();
    return saveCustomFarmType(input);
  });

  ipcMain.handle('delete-custom-farm-type', (event, farmTypeId) => {
    assertDesktopUserAuthenticated();
    return removeCustomFarmType(farmTypeId);
  });

  // End a session.
  ipcMain.handle('end-session', async (event, options = {}) => {
    return await endCurrentSession(options);
  });

  // Get the active session.
  ipcMain.handle('get-current-session', () => {
    return loadActiveSession();
  });

  ipcMain.handle('get-session-details', async (event, sessionId) => {
    try {
      const session = localJournal.getSession(readJournal(), sessionId);
      if (!session) {
        throw new Error('Session not found');
      }
      return session;
    } catch (error) {
      throw toRendererError(error, 'Failed to load session details');
    }
  });

  ipcMain.handle('update-session-details', async (event, sessionId, payload = {}) => {
    try {
      const { journal, session } = localJournal.updateSession(readJournal(), sessionId, payload, { now: new Date() });
      writeJournal(journal);
      return session;
    } catch (error) {
      throw toRendererError(error, 'Failed to update session details');
    }
  });

  ipcMain.handle('update-session-cost', async (event, sessionId, costChaos) => {
    try {
      assertDesktopUserAuthenticated();
      return editSessionCost(sessionId, costChaos);
    } catch (error) {
      throw toRendererError(error, 'Failed to update the cost');
    }
  });

  ipcMain.handle('update-loot', async (event, sessionId, lootId, changes = {}) => {
    try {
      return editSessionLoot(sessionId, lootId, { quantity: changes?.quantity });
    } catch (error) {
      throw toRendererError(error, 'Failed to update loot');
    }
  });

  ipcMain.handle('move-session-league', async (event, sessionId, league, options = {}) => {
    try {
      assertDesktopUserAuthenticated();
      return await moveSessionLeague(sessionId, league, { byHand: options?.byHand === true });
    } catch (error) {
      throw toRendererError(error, 'Failed to change the league');
    }
  });

  ipcMain.handle('delete-loot', async (event, sessionId, lootId) => {
    try {
      return editSessionLoot(sessionId, lootId, { remove: true });
    } catch (error) {
      throw toRendererError(error, 'Failed to remove loot');
    }
  });

  ipcMain.handle('dismiss-loot-candidate', async (event, sessionId, look = {}) => {
    try {
      return dismissUnreadCandidate(sessionId, { index: look?.index, name: look?.name });
    } catch (error) {
      throw toRendererError(error, 'Failed to dismiss');
    }
  });

  ipcMain.handle('get-learned-art-count', () => getLearnedArtStore().count());

  ipcMain.handle('clear-learned-art', () => {
    assertDesktopUserAuthenticated();
    getLearnedArtStore().clear();
    return getLearnedArtStore().count();
  });

  ipcMain.handle('add-session-loot', async (event, sessionId, item = {}) => {
    try {
      return addSessionLootByHand(sessionId, { itemName: item?.itemName, quantity: item?.quantity, candidate: item?.candidate });
    } catch (error) {
      throw toRendererError(error, 'Failed to add loot');
    }
  });

  ipcMain.handle('get-sessions', async (event, params = {}) => {
    const includeAllContexts = params.includeAllContexts === true;
    const requestParams = { ...params };
    delete requestParams.includeAllContexts;
    const trackerContext = includeAllContexts ? {} : getTrackerContextDefaults(requestParams);
    return localJournal.listSessions(readJournal(), {
      ...requestParams,
      ...trackerContext
    });
  });

  // What each farm type earned in one game and league, for the Sessions page.
  ipcMain.handle('get-farm-type-stats', async (event, context = {}) => {
    return localJournal.getFarmTypeStats(readJournal(), getTrackerContextDefaults(context));
  });

  ipcMain.handle('get-dashboard-stats', async (event, context = {}) => {
    return localJournal.getPersonalStats(readJournal(), {
      period: 'daily',
      ...getTrackerContextDefaults(context),
      now: new Date()
    });
  });

  ipcMain.handle('get-recent-loot', async (event, params = {}) => {
    return localJournal.listRecentLoot(readJournal(), {
      limit: 8,
      ...params,
      ...getTrackerContextDefaults(params)
    });
  });

  ipcMain.handle('get-audit-trail', () => {
    if (!getActiveProfile()) {
      return { entries: [] };
    }
    return {
      entries: getAuditTrail().slice().reverse().slice(0, 20)
    };
  });

  ipcMain.handle('export-diagnostics', async (event, mode = 'safe') => {
    assertDesktopUserAuthenticated();
    const exportMode = mode === 'sensitive' ? 'sensitive' : 'safe';
    const defaultPath = path.join(app.getPath('documents'), `juice-journal-diagnostics-${exportMode}-${Date.now()}.json`);
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: 'Export Diagnostics',
      defaultPath,
      filters: [
        { name: 'JSON', extensions: ['json'] }
      ]
    });

    if (canceled || !filePath) {
      return { canceled: true };
    }

    const payload = await buildDiagnosticsPayload(exportMode);
    fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
    appendAuditTrail('auditDiagnosticsExported', { mode: exportMode });
    return {
      canceled: false,
      mode: exportMode,
      filePath
    };
  });

  // Report a bug also works on the sign-in screen. Main builds the text and the URL; the renderer only passes back
  // the id of the report it shows, and a stale id copies and opens nothing.
  ipcMain.handle('get-bug-report', () => getBugReport());
  ipcMain.handle('copy-bug-report', (event, reportId) => copyBugReportToClipboard(reportId));
  ipcMain.handle('open-bug-report-issue', (event, reportId) => copyAndOpenBugReportIssue(reportId));

  // The character card's poe.ninja links. Main checks every part and opens only a poe.ninja address.
  ipcMain.handle('open-poe-ninja', (event, request) => openPoeNinjaPage(request));

  // Settings > Data. No renderer input: main picks the folder and asks for the confirm itself.
  ipcMain.handle('get-local-data-summary', () => getLocalDataSummary());
  ipcMain.handle('open-data-folder', () => openDataFolder());
  ipcMain.handle('clear-logs', () => clearLogs());

  // The journal notice. No renderer input: main finds the signed-in profile's journal, asks first and only renames it.
  ipcMain.handle('get-journal-status', () => getJournalStatus());
  ipcMain.handle('start-new-journal', () => startNewJournal());

  // The Dashboard's inventory read line. No renderer input: main knows what the last read came to.
  ipcMain.handle('get-inventory-read-status', () => getInventoryReadStatus());

  // The first-map steps. Hiding takes one boolean; nothing else comes from the renderer.
  ipcMain.handle('get-coach-state', () => coachState);
  ipcMain.handle('set-coach-hidden', (event, hidden) => setCoachHidden(hidden === true));

  // Settings > Data's Delete everything. No renderer input and no confirm in main: the renderer's own dialog asked.
  ipcMain.handle('delete-all-local-data', () => deleteAllLocalData());

  // Manuel loot ekle
  ipcMain.handle('add-loot', async (event, data) => {
    if (!currentSession) {
      throw new Error('No active session');
    }
    try {
      const { lootEntries: [lootEntry], session } = addLootToCurrentSession([data], 'manual');
      if (mainWindow) {
        mainWindow.webContents.send('loot-added', {
          items: [lootEntry],
          totalValue: lootEntry.chaosValue * lootEntry.quantity
        });
      }
      return { lootEntry, session };
    } catch (error) {
      throw toRendererError(error, 'Loot eklenemedi');
    }
  });

  // Login
  ipcMain.handle('login', async (event, credentials) => {
    try {
      const result = await apiClient.login(credentials);
      const authCookie = apiClient.getToken();
      if (result?.success && persistDesktopAuthSession(authCookie)) {
        store.set('currentUserId', result?.data?.user?.id || null);
        appendAuditTrail('auditLogin');
      }
      return result;
    } catch (error) {
      return {
        success: false,
        data: null,
        error: normalizeErrorMessage(error, 'An error occurred during sign in')
      };
    }
  });

  ipcMain.handle('register', async (event, payload) => {
    try {
      const result = await apiClient.register(payload);
      const authCookie = apiClient.getToken();
      if (persistDesktopAuthSession(authCookie)) {
        store.set('currentUserId', result?.user?.id || null);
        appendAuditTrail('auditLogin');
      }
      return {
        success: true,
        data: result,
        error: null
      };
    } catch (error) {
      return {
        success: false,
        data: null,
        error: normalizeErrorMessage(error, 'An error occurred during registration')
      };
    }
  });

  ipcMain.handle('get-current-user', async () => {
    try {
      const me = await apiClient.getMe();
      store.set('currentUserId', me?.user?.id || null);
      return me;
    } catch (error) {
      throw toRendererError(error, 'Failed to load current user details');
    }
  });

  ipcMain.handle('start-poe-login', async () => {
    try {
      const redirectUri = process.env.POE_REDIRECT_URI || 'http://127.0.0.1:34127/oauth/poe/callback';
      const redirectUrl = new URL(redirectUri);
      const state = crypto.randomUUID();
      const codeVerifier = crypto.randomBytes(32).toString('base64url');
      const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

      const startResponse = await apiClient.startPoeLogin({
        redirectUri,
        codeChallenge,
        codeChallengeMethod: 'S256',
        state,
      });

      // Mock mode short-circuits the browser handshake.
      if (startResponse?.mode === 'mock') {
        const result = await apiClient.completePoeLogin({
          code: startResponse.mockCode,
          codeVerifier,
          redirectUri,
          state,
        });
        const authCookie = apiClient.getToken();
        if (result?.success && persistDesktopAuthSession(authCookie)) {
          store.set('currentUserId', result.data.user?.id || null);
          appendAuditTrail('auditLogin');
        }
        return result;
      }

      if (!startResponse?.authUrl) {
        throw new Error('Path of Exile authorization URL could not be created');
      }

      const result = await openPoeLoginFlow(startResponse, {
        redirectUrl,
        redirectUri,
        expectedState: startResponse.state || state,
        codeVerifier,
      });

      const authCookie = apiClient.getToken();
      if (result?.success && persistDesktopAuthSession(authCookie)) {
        store.set('currentUserId', result.data.user?.id || null);
        appendAuditTrail('auditLogin');
      }

      return result;
    } catch (error) {
      return {
        success: false,
        data: null,
        error: normalizeErrorMessage(error, 'Path of Exile sign-in failed')
      };
    }
  });

  ipcMain.handle('start-poe-connect', async () => {
    const redirectUri = process.env.POE_REDIRECT_URI || 'http://127.0.0.1:34127/oauth/poe/callback';
    const redirectUrl = new URL(redirectUri);
    const state = crypto.randomUUID();
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

    const startResponse = await apiClient.startPoeConnect({
      redirectUri,
      codeChallenge,
      codeChallengeMethod: 'S256',
      state,
    });

    if (startResponse?.mode === 'mock') {
      return await apiClient.completePoeConnect({
        code: startResponse.mockCode,
        codeVerifier,
        redirectUri,
        state,
      });
    }

    if (!startResponse?.authUrl) {
      throw new Error('Path of Exile authorization URL could not be created');
    }

    return await openPoeLinkFlow(startResponse, {
      redirectUrl,
      redirectUri,
      expectedState: startResponse.state || state,
      codeVerifier,
    });
  });

  ipcMain.handle('complete-poe-connect', async (event, data) => {
    try {
      return await apiClient.completePoeConnect(data || {});
    } catch (error) {
      throw toRendererError(error, 'Failed to complete Path of Exile linking');
    }
  });

  ipcMain.handle('get-poe-link-status', async () => {
    try {
      return await apiClient.getPoeLinkStatus();
    } catch (error) {
      throw toRendererError(error, 'Failed to get Path of Exile link status');
    }
  });

  ipcMain.handle('disconnect-poe-account', async () => {
    try {
      const result = await apiClient.disconnectPoeAccount();
      // Always clear local PoE tokens regardless of backend response.
      store.delete('poeOAuthTokensEncrypted');
      store.delete('poeOAuthTokens');
      if (poeApiClient) {
        poeApiClient.clearTokens();
      }
      return result;
    } catch (error) {
      // Clear local tokens even if the backend call fails.
      store.delete('poeOAuthTokensEncrypted');
      store.delete('poeOAuthTokens');
      if (poeApiClient) {
        poeApiClient.clearTokens();
      }
      throw toRendererError(error, 'Failed to disconnect the Path of Exile account');
    }
  });

  // ==================== STASH & PRICES ====================

  // Sync prices from poe.ninja
  ipcMain.handle('sync-prices', async (event, options = {}) => {
    try {
      assertDesktopUserAuthenticated();
      const { activeVersion: poeVersion, league } = resolveLeagueContext(options);
      const status = await priceService.ensureSynced(league, poeVersion, { full: options.full !== false, force: true });
      notifyPricesUpdated(poeVersion, league, status);
      return status;
    } catch (error) {
      throw toRendererError(error, t('pricesSyncFailed'));
    }
  });

  // Get price for a specific item
  ipcMain.handle('get-item-price', async (event, itemName) => {
    assertDesktopUserAuthenticated();
    return priceService.getPriceInfo(itemName);
  });

  // Price a list of items
  ipcMain.handle('price-items', async (event, items) => {
    assertDesktopUserAuthenticated();
    return priceService.priceItems(items);
  });

  // Get price service status
  ipcMain.handle('get-price-status', async () => {
    if (!getActiveProfile()) {
      return {
        itemCount: 0,
        lastSync: null,
        cacheEntries: 0,
        poeVersion: store.get('poeVersion') || 'poe1',
        authenticated: false
      };
    }
    return priceService.getStatus();
  });

  ipcMain.handle('get-profit-currency-rates', async (event, options = {}) => {
    assertDesktopUserAuthenticated();
    return getProfitCurrencyRates(options);
  });

  // Local copies of poe.ninja item art; misses download in the background
  ipcMain.handle('resolve-cached-icons', (event, urls) => iconCache.resolveIconUrls(urls));
  ipcMain.handle('get-cached-icon', (event, url) => iconCache.ensureIconUrl(url));

  // List stash tabs from PoE API
  ipcMain.handle('list-stash-tabs', async (event, league) => {
    try {
      assertDesktopUserAuthenticated();
      if (!poeApiClient.isAuthenticated()) {
        throw new Error(t('poeNotLinked'));
      }
      const { league: leagueName } = resolveLeagueContext({ league });
      return await poeApiClient.listStashTabs(leagueName);
    } catch (error) {
      throw toRendererError(error, t('stashSnapshotFailed'));
    }
  });

  function normalizeBackendSnapshotForDesktop(snapshot, context = {}) {
    if (!snapshot) {
      return null;
    }

    const takenAt = snapshot.takenAt || snapshot.taken_at || snapshot.createdAt || snapshot.created_at || null;
    const timestamp = takenAt ? new Date(takenAt).getTime() : Date.now();
    const items = Array.isArray(snapshot.items) ? snapshot.items : [];
    const totalChaos = Number(snapshot.totalChaosValue ?? snapshot.total_chaos_value ?? snapshot.totalChaos ?? 0) || 0;
    const divinePrice = Number(priceService?.getChaosValue?.('Divine Orb') || 0) || 1;

    return {
      id: snapshot.id || null,
      tabs: Array.isArray(snapshot.tabs) ? snapshot.tabs : [],
      items,
      timestamp,
      league: snapshot.league || context.league,
      poeVersion: snapshot.poeVersion || snapshot.poe_version || context.poeVersion,
      totalChaos,
      totalDivine: totalChaos / divinePrice,
      divinePrice,
      source: 'backend'
    };
  }

  async function takeBackendStashSnapshot(options = {}, context = {}) {
    if (!hasOnlineAccount() || typeof apiClient.takePoeStashSnapshot !== 'function') {
      return null;
    }

    const response = await apiClient.takePoeStashSnapshot({
      league: context.league,
      poeVersion: context.poeVersion,
      tabIds: options.tabIds,
      allTabs: options.allTabs,
      label: options.label,
      // Sessions live in the local journal now, so the server cannot link the snapshot to one.
      kind: options.kind
    });

    return normalizeBackendSnapshotForDesktop(response?.snapshot || response, context);
  }

  async function takeDesktopStashSnapshot(options = {}, context = {}) {
    if (!poeApiClient.isAuthenticated()) {
      const backendSnapshot = await takeBackendStashSnapshot(options, context);
      if (backendSnapshot) {
        return backendSnapshot;
      }

      throw new Error(t('poeNotLinked'));
    }

    const snapshot = await poeApiClient.takeStashSnapshot(context.league, {
      tabIds: options.tabIds,
      allTabs: options.allTabs
    });

    // Price the items
    const priced = priceService.priceItems(snapshot.items);
    snapshot.items = priced.items;
    snapshot.totalChaos = priced.totalChaos;
    snapshot.totalDivine = priced.totalDivine;
    snapshot.divinePrice = priced.divinePrice;
    snapshot.source = 'desktop';

    return snapshot;
  }

  // Take a stash snapshot
  ipcMain.handle('take-stash-snapshot', async (event, options = {}) => {
    try {
      assertDesktopUserAuthenticated();
      const { activeVersion: poeVersion, league } = resolveLeagueContext(options);
      const snapshot = await takeDesktopStashSnapshot(options, { poeVersion, league });

      // Save the snapshot
      const snapshotId = options.snapshotId || `snap_${Date.now()}`;
      stashAnalyzer.saveSnapshot(snapshotId, snapshot);

      if (mainWindow) {
        mainWindow.webContents.send('stash-snapshot-taken', {
          snapshotId,
          timestamp: snapshot.timestamp,
          league: snapshot.league,
          itemCount: snapshot.items.length,
          totalChaos: snapshot.totalChaos,
          totalDivine: snapshot.totalDivine
        });
      }

      return {
        snapshotId,
        timestamp: snapshot.timestamp,
        league: snapshot.league,
        itemCount: snapshot.items.length,
        totalChaos: snapshot.totalChaos,
        totalDivine: snapshot.totalDivine,
        tabs: snapshot.tabs,
        items: snapshot.items
      };
    } catch (error) {
      throw toRendererError(error, t('stashSnapshotFailed'));
    }
  });

  // Calculate profit between two snapshots
  ipcMain.handle('calculate-profit', async (event, beforeId, afterId) => {
    try {
      assertDesktopUserAuthenticated();
      let report = null;
      try {
        report = stashAnalyzer.diffSnapshots(beforeId, afterId, priceService);
      } catch (error) {
        if (!isUuid(beforeId) || !isUuid(afterId) || !hasOnlineAccount()) {
          throw error;
        }

        const response = await apiClient.diffPoeStashSnapshots({
          beforeSnapshotId: beforeId,
          afterSnapshotId: afterId
        });
        report = normalizeBackendSnapshotDiffReport(response?.diff || response);
      }

      if (mainWindow) {
        mainWindow.webContents.send('profit-calculated', report);
      }

      return report;
    } catch (error) {
      throw toRendererError(error, 'Profit calculation failed');
    }
  });

  ipcMain.handle('calculate-session-profit-from-snapshots', async (event, options = {}) => {
    try {
      return await calculateSessionProfitFromPersistedSnapshots(options);
    } catch (error) {
      throw toRendererError(error, 'Persisted stash profit calculation failed');
    }
  });

  ipcMain.handle('show-map-result-overlay', async (event, result, options = {}) => {
    assertDesktopUserAuthenticated();
    // A session closed while quitting is recorded, but the overlay is about to close. The first end of a run that is
    // running again has no card to show.
    if (app.isQuiting || isResumedRunResult(result)) {
      return null;
    }
    return showMapResultOverlay(result, options || {});
  });

  ipcMain.handle('show-start-map-prompt-overlay', async (event, prompt, options = {}) => {
    assertDesktopUserAuthenticated();
    return showStartMapPromptOverlay(prompt || {}, options || {});
  });

  ipcMain.handle('hide-start-map-prompt-overlay', async () => {
    assertDesktopUserAuthenticated();
    return hideStartMapPromptOverlay();
  });

  ipcMain.handle('confirm-start-map-prompt-overlay', async (event, payload = {}) => {
    assertDesktopUserAuthenticated();
    return confirmStartMapPromptOverlay(payload || {});
  });

  ipcMain.handle('cancel-start-map-prompt-overlay', async () => {
    assertDesktopUserAuthenticated();
    return cancelStartMapPromptOverlay();
  });

  ipcMain.handle('engage-start-map-prompt-overlay', async (event, options = {}) => {
    assertDesktopUserAuthenticated();
    return engageStartMapPromptOverlay({ keyboard: options?.keyboard === true });
  });

  ipcMain.handle('release-start-map-prompt-keyboard', async () => releaseStartMapPromptKeyboard());

  ipcMain.handle('set-overlay-character', async (event, character) => {
    assertDesktopUserAuthenticated();
    return updateOverlayWindow({ character: normalizeOverlayCharacter(character) });
  });

  ipcMain.handle('show-character-prompt-overlay', async (event, prompt) => {
    assertDesktopUserAuthenticated();
    return queueCharacterPromptOverlay(prompt || {});
  });

  ipcMain.handle('choose-character-prompt-overlay', async (event, payload) => {
    assertDesktopUserAuthenticated();
    return chooseCharacterPromptOverlay(payload || {});
  });

  ipcMain.handle('show-runtime-overlay-preview', async (event, runtimeSession) => {
    assertDesktopUserAuthenticated();
    return updateOverlayWindow({ runtimeSession: runtimeSession || null });
  });

  ipcMain.handle('toggle-map-result-overlay-pin', async () => {
    assertDesktopUserAuthenticated();
    return toggleMapResultOverlayPin();
  });

  ipcMain.handle('dismiss-map-result-overlay', async () => {
    assertDesktopUserAuthenticated();
    return dismissMapResultOverlay();
  });

  ipcMain.handle('engage-map-result-overlay-note', async () => {
    assertDesktopUserAuthenticated();
    return engageMapResultOverlayNote();
  });

  ipcMain.handle('release-map-result-overlay-note', async () => releaseMapResultOverlayNote());

  ipcMain.handle('save-map-result-overlay-note', async (event, payload = {}) => {
    assertDesktopUserAuthenticated();
    return saveMapResultOverlayNote(payload || {});
  });

  ipcMain.handle('get-overlay-cursor-position', async () => {
    if (!overlayWindow || overlayWindow.isDestroyed()) {
      return null;
    }

    const cursorPoint = screen.getCursorScreenPoint();
    const bounds = overlayWindow.getBounds();

    return {
      clientX: cursorPoint.x - bounds.x,
      clientY: cursorPoint.y - bounds.y
    };
  });

  ipcMain.handle('save-map-result', async (event, result) => {
    assertDesktopUserAuthenticated();
    // The window may still be saving the first end of a run that was resumed meanwhile; its real end saves its own.
    if (isResumedRunResult(result)) {
      return getStoredMapResults();
    }
    return saveMapResultHistory(result);
  });

  ipcMain.handle('get-map-results', async () => {
    assertDesktopUserAuthenticated();
    return getStoredMapResults();
  });

  ipcMain.handle('publish-map-results', async (event, input = {}) => {
    try {
      assertDesktopUserAuthenticated();
      return await publishMapResultsToFarmingHub(input);
    } catch (error) {
      throw toRendererError(error, 'Failed to publish farm run');
    }
  });

  ipcMain.handle('get-farming-hub-runs', async (event, params = {}) => {
    try {
      const runs = await apiClient.getPublicFarmRuns(params);
      return { runs };
    } catch (error) {
      throw toRendererError(error, 'Failed to load farm runs');
    }
  });

  // List stored snapshots
  ipcMain.handle('list-snapshots', async () => {
    assertDesktopUserAuthenticated();
    return stashAnalyzer.listSnapshots();
  });

  // Delete a snapshot
  ipcMain.handle('delete-snapshot', async (event, snapshotId) => {
    assertDesktopUserAuthenticated();
    stashAnalyzer.deleteSnapshot(snapshotId);
    return true;
  });

  // Set PoE OAuth tokens (called after successful OAuth flow)
  ipcMain.handle('set-poe-tokens', async (event, tokens) => {
    assertDesktopUserAuthenticated();
    poeApiClient.setTokens(tokens);
    persistPoeTokens(poeApiClient.getTokens());
    return true;
  });

  // Get detected game status
  ipcMain.handle('get-detected-game', async () => {
    return {
      version: normalizePoeVersion(gameDetector ? gameDetector.getDetectedGame() : null),
      lastDetectedVersion: normalizePoeVersion(store.get('lastDetectedPoeVersion')),
      settingsVersion: normalizePoeVersion(store.get('poeVersion'))
    };
  });

  ipcMain.handle('sign-in-with-poe', async () => {
    try {
      const profile = await signInWithPoe();
      refreshRedactionTargets();
      return { success: true, profile, error: null };
    } catch (error) {
      // A sign-in that failed after its profile was saved still brings a new account name.
      refreshRedactionTargets();
      console.warn('Path of Exile sign-in failed', error);
      return { success: false, profile: null, error: normalizeErrorMessage(error, 'Path of Exile sign-in failed') };
    }
  });

  ipcMain.handle('connect-poe-device', async () => {
    assertDesktopUserAuthenticated();
    try {
      await reconnectPoeDevice();
      return { success: true, error: null };
    } catch (error) {
      console.warn('Path of Exile reconnect failed', error);
      // The renderer turns a known code, such as a different account, into its own copy.
      return {
        success: false,
        errorCode: error?.code || null,
        error: normalizeErrorMessage(error, 'Path of Exile sign-in failed')
      };
    }
  });

  ipcMain.handle('disconnect-poe-device', async () => {
    assertDesktopUserAuthenticated();
    dropPoeDeviceConnection();
    return true;
  });

  ipcMain.handle('get-poe-device-characters', async (event, poeVersion) => {
    assertDesktopUserAuthenticated();
    return getPoeDeviceCharacters(poeVersion);
  });

  // Check if PoE API is authenticated
  ipcMain.handle('get-poe-auth-status', async () => {
    assertDesktopUserAuthenticated();
    return {
      authenticated: poeApiClient.isAuthenticated(),
      expired: poeApiClient.isTokenExpired(),
      // When this device sign-in ends, unless GGG gave a refresh token that renews it.
      expiresAt: poeApiClient.tokenExpiresAt || null,
      renewable: poeApiClient.canRenew(),
      stashAccess: poeApiClient.hasScope('account:stashes')
    };
  });

  // Logout
  ipcMain.handle('logout', handleLogout);
}

/**
 * App ready
 */
// Windows opens an SMB connection to the host of a file://host/ URL, which can send the user's NTLM response there, and
// the pages' 'self' CSP matches any file URL. The app's own files never have a host.
function blockRemoteFileRequests() {
  const { defaultSession } = require('electron').session;
  defaultSession.webRequest.onBeforeRequest({ urls: ['file://*/*'] }, ({ url }, callback) => {
    callback({ cancel: /^file:\/\/[^/]/i.test(url) });
  });
}

app.whenReady().then(() => {
  blockRemoteFileRequests();

  // Initialize the API client. safeStorage answers reliably only once the app is ready.
  migrateLegacyAuthToken();
  const resolvedToken = getDecryptedAuthToken();
  apiClient = new APIClient(store.get('apiUrl'), resolvedToken, { online: isOnlineEnabled() });
  poeApiClient = new PoeApiClient();
  priceService = new PriceService();
  priceService.readsTypeList = true;
  priceSnapshots = new PriceSnapshotStore({ dir: path.join(app.getPath('userData'), 'price-snapshots') });
  priceService.onSynced = (snapshot) => priceSnapshots.save(snapshot).then(() => dropItemIconIndex(snapshot.poeVersion));
  const iconConverter = new IconConverter({ createWindow: createIconConverterWindow });
  iconCache = new IconCache({
    dir: path.join(app.getPath('userData'), 'icon-cache'),
    webpToPng: (data) => iconConverter.toPng(data)
  });
  stashAnalyzer = new StashAnalyzer();
  inventoryWatcher = createInventoryWatcher();
  startCoach();

  // Set PoE version for price service
  priceService.setPoeVersion(store.get('poeVersion') || 'poe1');

  // Restore PoE OAuth tokens if saved
  const savedPoeTokens = store.get('poeOAuthTokens');
  const securePoeTokens = loadPersistedPoeTokens() || savedPoeTokens;
  if (securePoeTokens?.accessToken) {
    poeApiClient.setTokens(securePoeTokens);
    persistPoeTokens(securePoeTokens);
  }
  poeApiClient.setTokenListener(persistPoeClientTokens);

  // Register IPC handlers before opening the window.
  setupIPC();

  createMainWindow();
  initializeAppUpdater();
  mainWindow.show(); // Show the window.
  mainWindow.focus();
  ensureOverlayWindowForSettings();

  if (appUpdateState?.enabled) {
    appUpdateFlow.check().catch(() => {});
  }

  createTray();
  scanHotkeyGateInterval = setInterval(syncScanHotkeys, SCAN_HOTKEY_GATE_INTERVAL_MS);
  setupLogParser();
  setupGameDetector();
  try {
    loadActiveSession();
  } catch {
    // Nobody is signed in yet, or the journal cannot be read (readJournal logged that).
  }

});

/**
 * App shutdown
 */
app.on('window-all-closed', () => {
  // On macOS the app stays open after all windows are closed.
  if (process.platform !== 'darwin') {
    // Keep the app running while the tray icon is active.
  }
});

app.on('activate', () => {
  if (mainWindow === null) {
    createMainWindow();
    createTray();
  }
  showMainWindow();
});

// Another launch while this app runs: this window comes back, from the tray too. Before the app is ready the window
// does not exist yet and opens on its own; while quitting it must not come back.
function handleSecondInstance() {
  if (!app.isReady() || app.isQuiting) {
    return;
  }
  showMainWindow();
}

app.on('second-instance', handleSecondInstance);

function handleAppWillQuit() {
  // Clear global shortcuts.
  globalShortcut.unregisterAll();

  // Stop the log parser.
  if (logParser) {
    logParser.stop();
  }

  // Stop the game detector.
  if (gameDetector) {
    gameDetector.stop();
  }

  if (tray) {
    tray.destroy();
    tray = null;
  }

  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.destroy();
    overlayWindow = null;
  }

  if (scanHotkeyGateInterval) {
    clearInterval(scanHotkeyGateInterval);
    scanHotkeyGateInterval = null;
  }

  if (coachTimer) {
    clearInterval(coachTimer);
    coachTimer = null;
  }

  // A read in progress has nobody left to answer to. The closed reader stays, so nothing starts another worker; a
  // read after this runs on the main thread.
  inventoryReader?.close();
}

let isFinalizingQuitSession = false;
let didFinalizeQuitSession = false;
let installUpdateOnQuit = false;

function handleAppBeforeQuit(event) {
  app.isQuiting = true;

  if (didFinalizeQuitSession) {
    return;
  }

  // A second quit waits too: letting it through would close the app before the run is saved or an update starts.
  event.preventDefault();
  if (isFinalizingQuitSession) {
    return;
  }
  isFinalizingQuitSession = true;

  finalizeActiveSessionOnShutdown()
    .catch((error) => {
      console.warn('Failed to finalize active session before quit', error);
    })
    .finally(() => {
      didFinalizeQuitSession = true;
      isFinalizingQuitSession = false;
      // The overlay is created with closable: false, and one window that cannot close cancels app.quit().
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.destroy();
        overlayWindow = null;
      }
      // The installer starts only now: it closes a running app, which must not cut the map save short.
      if (installUpdateOnQuit && appUpdateFlow.install()) {
        return;
      }
      app.quit();
    });
}

app.on('before-quit', handleAppBeforeQuit);
app.on('will-quit', handleAppWillQuit);
