const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { once } = require('events');
const { test, expect } = require('playwright/test');
const { _electron: electron } = require('playwright');

const VISUAL_USER = {
  id: 'adaptive-profit-visual-user-id',
  username: 'VisualQA',
  accountName: 'VisualAccount',
  token: 'adaptive-profit-visual-token',
  selectedCharacter: {
    id: 'char-visual-qa',
    name: 'VisualDeadeye',
    level: 99,
    class: 'Deadeye',
    league: 'Standard'
  }
};

// The local profile the visual QA journal belongs to.
const VISUAL_PROFILE_ID = 'adaptive-profit-visual-profile';

const PROFIT_RATES = {
  divineChaos: 100,
  mirrorChaos: 300000
};

function toSlug(value) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    || 'adaptive-profit-visual-qa';
}

function writeJson(response, statusCode, payload) {
  response.writeHead(statusCode, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(payload));
}

function createVisualSession() {
  // Started today, so it counts in the dashboard's daily stats.
  const startedAt = new Date(Math.max(Date.now() - 60 * 1000, new Date().setHours(0, 0, 0, 0))).toISOString();
  return {
    id: 'adaptive-profit-session-1',
    mapName: 'Crimson Temple Map',
    mapTier: 16,
    status: 'completed',
    durationSec: 420,
    profitChaos: 600000,
    totalLootChaos: 602000,
    costChaos: 2000,
    poeVersion: 'poe1',
    league: 'Standard',
    startedAt,
    endedAt: startedAt,
    lootEntries: [
      { itemName: 'Mirror of Kalandra', quantity: 2, chaosValue: 300000, createdAt: startedAt }
    ]
  };
}

// Sessions live in the local profile's journal, not on the API.
function seedLocalJournal(userDataDir, sessions) {
  const journalDir = path.join(userDataDir, 'profiles', VISUAL_PROFILE_ID);
  fs.mkdirSync(journalDir, { recursive: true });
  fs.writeFileSync(path.join(journalDir, 'journal.json'), JSON.stringify({ sessions }));
}

async function startVisualBackend() {
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1');

    writeJson(response, 404, {
      success: false,
      data: null,
      error: `Unhandled visual QA endpoint: ${request.method} ${url.pathname}`,
      errorCode: 'NOT_FOUND'
    });
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Visual QA backend did not expose a TCP port');
  }

  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}`
  };
}

function createIsolatedProfile(testInfo, apiUrl) {
  const tempRoot = path.join(os.tmpdir(), 'juice-journal-playwright');
  fs.mkdirSync(tempRoot, { recursive: true });
  const rootDir = fs.mkdtempSync(path.join(tempRoot, `${toSlug(testInfo.title)}-`));
  const appDataDir = path.join(rootDir, 'app-data');
  const userDataDir = path.join(rootDir, 'user-data');
  const tempDir = path.join(rootDir, 'temp');
  const poeLogPath = path.join(rootDir, 'Client.txt');

  fs.rmSync(rootDir, { recursive: true, force: true });
  fs.mkdirSync(appDataDir, { recursive: true });
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(tempDir, { recursive: true });
  fs.writeFileSync(poeLogPath, '2026/05/06 12:00:00 Client started\n', 'utf8');

  return {
    rootDir,
    appDataDir,
    userDataDir,
    tempDir,
    poeLogPath,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      JUICE_JOURNAL_FORCE_LIVE_AUTH: '1',
      JUICE_JOURNAL_E2E_APP_DATA_DIR: appDataDir,
      JUICE_JOURNAL_E2E_USER_DATA_DIR: userDataDir,
      JUICE_JOURNAL_E2E_API_URL: apiUrl,
      JUICE_JOURNAL_E2E_POE_ACCOUNT: JSON.stringify({
        sub: `${VISUAL_USER.id}-ggg`,
        username: VISUAL_USER.username,
        characters: { poe1: [{ ...VISUAL_USER.selectedCharacter, current: true }] }
      }),
      // The stash result card only renders when the sign-in can read stashes.
      JUICE_JOURNAL_E2E_POE_SCOPE: 'account:characters account:stashes',
      JUICE_JOURNAL_E2E_PRICES: JSON.stringify({
        'Divine Orb': PROFIT_RATES.divineChaos,
        'Mirror of Kalandra': PROFIT_RATES.mirrorChaos
      }),
      JUICE_JOURNAL_E2E_POE_LOG_PATH: poeLogPath,
      TMP: tempDir,
      TEMP: tempDir
    }
  };
}

function createBootstrapScript(testInfo) {
  const bootstrapRoot = path.join(os.tmpdir(), 'juice-journal-playwright');
  fs.mkdirSync(bootstrapRoot, { recursive: true });
  const bootstrapDir = fs.mkdtempSync(path.join(bootstrapRoot, `${toSlug(testInfo.title)}-bootstrap-`));
  const bootstrapPath = path.join(bootstrapDir, 'bootstrap.cjs');
  fs.writeFileSync(bootstrapPath, `
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
require(${JSON.stringify(path.join(__dirname, 'network-stub.cjs'))});
const win32Probe = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'modules', 'win32Probe.js'))});

// The game detector finds no game, so the real process list and game log are never read.
win32Probe.scanProcesses = () => [];
win32Probe.findProcessWindow = () => null;

const appDataDir = process.env.JUICE_JOURNAL_E2E_APP_DATA_DIR;
const userDataDir = process.env.JUICE_JOURNAL_E2E_USER_DATA_DIR;
const apiUrl = process.env.JUICE_JOURNAL_E2E_API_URL;
const poeLogPath = process.env.JUICE_JOURNAL_E2E_POE_LOG_PATH;

if (!appDataDir || !userDataDir || !apiUrl || !poeLogPath) {
  throw new Error('Missing visual QA harness path overrides');
}

fs.mkdirSync(appDataDir, { recursive: true });
fs.mkdirSync(userDataDir, { recursive: true });
fs.mkdirSync(path.dirname(poeLogPath), { recursive: true });

app.setPath('appData', appDataDir);
app.setPath('userData', userDataDir);
app.setPath('sessionData', path.join(userDataDir, 'session-data'));

const configPath = path.join(userDataDir, 'config.json');
fs.writeFileSync(configPath, JSON.stringify({
  apiUrl,
  language: 'en',
  poeVersion: 'poe1',
  poePath: poeLogPath,
  autoStartSession: false,
  overlayEnabled: true,
  defaultLeagueByVersion: {
    poe1: 'Standard'
  },
  authToken: null,
  authTokenEncrypted: null,
  currentUserId: null,
  localProfiles: ${JSON.stringify({
    [VISUAL_PROFILE_ID]: { id: VISUAL_PROFILE_ID, poeSub: `${VISUAL_USER.id}-ggg`, accountName: VISUAL_USER.username }
  })}
}, null, '\\t'));
`, 'utf8');

  return {
    bootstrapDir,
    bootstrapPath
  };
}

async function waitForAppWindow(electronApp, expectedTitle) {
  const timeoutAt = Date.now() + 30000;
  while (Date.now() < timeoutAt) {
    for (const page of electronApp.windows()) {
      try {
        if (expectedTitle.test(await page.title())) {
          return page;
        }
      } catch {
        // Ignore windows that are still initializing.
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(`Timed out waiting for app window matching ${expectedTitle}`);
}

async function waitForGuestReady(page) {
  await page.waitForLoadState('domcontentloaded');
  await expect(page).toHaveTitle(/Juice Journal/i);
  await expect(page.locator('#login-modal')).toBeVisible();
  await expect(page.locator('#poe-oauth-login')).toBeVisible();
}

async function signInWithPoeOAuth(page) {
  await page.locator('#poe-oauth-login').click();
  await expect(page.locator('#login-modal')).toBeHidden();
  await expect(page.locator('#username')).toHaveText(VISUAL_USER.username);
}

async function prepareAdaptiveProfitState(page) {
  await page.evaluate(async ({ rates }) => {
    setProfitCurrencyRates('poe1', rates, 'Standard');

    await window.electronAPI.saveMapResult({
      id: 'adaptive-profit-map-result',
      farmType: 'Ritual',
      mapName: 'Crimson Temple Map',
      durationSeconds: 420,
      netProfit: 600000,
      profitState: 'positive',
      poeVersion: 'poe1',
      league: 'Standard',
      createdAt: '2026-05-06T12:00:00.000Z'
    });

    setProfitCurrencyRates('poe1', rates, 'Standard');
    await loadDashboardStats();
    await loadMapResultHistory();
  }, { rates: PROFIT_RATES });
}

async function renderStashProfitVisual(page) {
  await page.evaluate(({ rates }) => {
    setProfitCurrencyRates('poe1', rates, 'Standard');
    stashState.lastMapResult = {
      id: 'adaptive-profit-stash-result',
      poeVersion: 'poe1',
      league: 'Standard',
      durationSeconds: 420
    };
    renderProfitReport({
      summary: {
        netProfitChaos: 5000,
        netProfitDivine: 50,
        totalGainedChaos: 5200,
        totalLostChaos: 200,
        divinePrice: rates.divineChaos
      },
      gained: [
        { name: 'Divine Orb', quantityDiff: 50, totalChaosValue: 5000 }
      ],
      lost: [
        { name: 'Map Device Cost', quantityDiff: -2, totalChaosValue: 200 }
      ]
    });
  }, { rates: PROFIT_RATES });
}

async function showMapResultOverlay(page, result, options = {}) {
  await page.evaluate(async ({ result: nextResult, options: nextOptions }) => {
    if (!window.electronAPI?.showMapResultOverlay) {
      throw new Error('Expected window.electronAPI.showMapResultOverlay to exist');
    }

    await window.electronAPI.showMapResultOverlay(nextResult, nextOptions);
  }, { result, options });
}

async function waitForOverlayWindow(electronApp) {
  return waitForAppWindow(electronApp, /Juice Journal Overlay/i);
}

async function closeServer(server) {
  if (!server?.listening) {
    return;
  }

  await new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

async function waitForProcessExit(childProcess, timeoutMs) {
  if (!childProcess) {
    return { exitCode: null, signal: null };
  }

  if (childProcess.exitCode !== null) {
    return {
      exitCode: childProcess.exitCode,
      signal: childProcess.signalCode
    };
  }

  return await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      childProcess.off('exit', handleExit);
      childProcess.off('error', handleError);
      reject(new Error(`Electron process did not exit within ${timeoutMs}ms`));
    }, timeoutMs);

    function handleExit(exitCode, signal) {
      clearTimeout(timeout);
      childProcess.off('error', handleError);
      resolve({ exitCode, signal });
    }

    function handleError(error) {
      clearTimeout(timeout);
      childProcess.off('exit', handleExit);
      reject(error);
    }

    childProcess.once('exit', handleExit);
    childProcess.once('error', handleError);
  });
}

async function shutdownElectronApp(electronApp) {
  const childProcess = electronApp?.process?.();
  const cleanupErrors = [];

  try {
    await electronApp.evaluate(({ app, BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.destroy();
      }
      app.exit(0);
    });
  } catch (error) {
    if (!childProcess || childProcess.exitCode === null) {
      cleanupErrors.push(`Failed to request Electron shutdown: ${error.message}`);
    }
  }

  try {
    await waitForProcessExit(childProcess, 5000);
  } catch (error) {
    cleanupErrors.push(error.message);
    if (childProcess && childProcess.exitCode === null) {
      childProcess.kill('SIGKILL');
      try {
        await waitForProcessExit(childProcess, 5000);
      } catch (forcedExitError) {
        cleanupErrors.push(`Forced Electron shutdown failed: ${forcedExitError.message}`);
      }
    }
  }

  if (cleanupErrors.length > 0) {
    throw new Error(cleanupErrors.join('; '));
  }
}

test('adaptive profit visual QA: captures dashboard, sessions, stash result, and overlay screenshots', async ({}, testInfo) => {
  const backend = await startVisualBackend();
  const isolatedProfile = createIsolatedProfile(testInfo, backend.baseUrl);
  const bootstrap = createBootstrapScript(testInfo);
  let electronApp;
  let testError = null;
  seedLocalJournal(isolatedProfile.userDataDir, [createVisualSession()]);

  try {
    electronApp = await electron.launch({
      args: ['-r', bootstrap.bootstrapPath, path.join(__dirname, '..')],
      cwd: path.join(__dirname, '..'),
      env: isolatedProfile.env
    });
    const page = await waitForAppWindow(electronApp, /^Juice Journal$/i);

    await waitForGuestReady(page);
    await signInWithPoeOAuth(page);
    await prepareAdaptiveProfitState(page);

    await expect(page.locator('#dashboard-page')).toHaveClass(/active/);
    await expect(page.locator('#character-class')).toHaveText('Deadeye · Ranger');
    await expect(page.locator('#character-league')).toHaveText('Standard');
    await expect(page.locator('#character-level-meta')).toHaveCount(0);
    // The class's builds open on poe.ninja for the character's league. This account has no '#' number, so poe.ninja
    // could not name its character page and the My build button stays hidden.
    await expect(page.locator('#character-links')).toBeVisible();
    await expect(page.locator('#character-ninja-character')).toBeHidden();
    await page.locator('#character-ninja-builds').click();
    await expect.poll(() => electronApp.evaluate(() => (globalThis.__e2eExternalUrls || []).filter((url) => url.includes('poe.ninja'))))
      .toEqual([expect.stringMatching(/^https:\/\/poe\.ninja\/poe[12]\/builds\/standard\?class=Deadeye$/)]);
    await page.locator('#character-summary-card').screenshot({
      path: testInfo.outputPath('character-hero.png')
    });
    await expect(page.locator('#today-profit')).toContainText('2.00');
    await expect(page.locator('#last-map-result-card')).toHaveAttribute('data-result-state', 'ready');
    await expect(page.locator('#last-map-result-profit')).toContainText('2.00');
    await page.locator('#dashboard-page').screenshot({
      path: testInfo.outputPath('adaptive-profit-dashboard.png')
    });

    await page.locator('[data-page="sessions"]').click();
    await expect(page.locator('#sessions-page')).toHaveClass(/active/);
    await expect(page.locator('.session-profit')).toContainText('2.00');
    await page.locator('#sessions-page').screenshot({
      path: testInfo.outputPath('adaptive-profit-sessions.png')
    });

    await page.locator('[data-page="dashboard"]').click();
    await renderStashProfitVisual(page);
    await expect(page.locator('#stash-profit-result')).toBeVisible();
    await expect(page.locator('#profit-chaos-value')).toContainText('+50.00 div');
    await page.locator('#stash-profit-result').screenshot({
      path: testInfo.outputPath('adaptive-profit-stash-result.png')
    });

    // The overlay window is created lazily once there is visible state to show.
    await showMapResultOverlay(page, {
      id: 'adaptive-profit-overlay-result',
      farmType: 'Ritual',
      durationSeconds: 420,
      netProfit: 600000,
      profitState: 'positive',
      topOutputs: [{ label: 'Mirror of Kalandra', valueDelta: 600000 }],
      profitCurrencyRates: PROFIT_RATES,
      createdAt: '2026-05-06T12:00:00.000Z'
    }, {
      durationMs: 3000
    });
    const overlayWindow = await waitForOverlayWindow(electronApp);

    await expect(overlayWindow.locator('[data-overlay-state="visible"]')).toBeVisible();
    // The amount is followed by the mirror's bundled icon, which loads from the overlay's own files.
    await expect(overlayWindow.locator('[data-overlay-primary] .jj-value')).toHaveText('+2.00');
    const currencyIcon = overlayWindow.locator('[data-overlay-primary] .jj-value-icon');
    await expect(currencyIcon).toHaveAttribute('src', 'assets/currency/poe1/mirror.png');
    await expect(currencyIcon).toHaveAttribute('alt', 'Mirror of Kalandra');
    expect(await currencyIcon.evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true);
    await expect(overlayWindow.locator('[data-overlay-meta] .jj-meme-icon')).toHaveAttribute('src', 'assets/brand/reactions/mirror.svg');
    await overlayWindow.locator('[data-overlay-state="visible"]').screenshot({
      path: testInfo.outputPath('adaptive-profit-overlay.png')
    });
  } catch (error) {
    testError = error;
  } finally {
    const cleanupErrors = [];
    if (electronApp) {
      try {
        await shutdownElectronApp(electronApp);
      } catch (error) {
        cleanupErrors.push(`Electron cleanup failed: ${error.message}`);
      }
    }

    try {
      await closeServer(backend.server);
    } catch (error) {
      cleanupErrors.push(`Visual QA backend cleanup failed: ${error.message}`);
    }

    for (const target of [isolatedProfile.rootDir, bootstrap.bootstrapDir]) {
      try {
        fs.rmSync(target, { recursive: true, force: true });
      } catch (error) {
        cleanupErrors.push(`Failed to remove ${target}: ${error.message}`);
      }
    }

    if (testError && cleanupErrors.length > 0) {
      throw new AggregateError([testError, ...cleanupErrors.map((message) => new Error(message))], 'Adaptive profit visual QA failed with cleanup errors');
    }
    if (testError) {
      throw testError;
    }
    if (cleanupErrors.length > 0) {
      throw new Error(cleanupErrors.join('\n'));
    }
  }
});

// Runs of three farm types in the visual QA league, ended days ago so they stay out of today's stats.
function createFarmComparisonSessions() {
  const plan = [
    { farmTypeId: 'ritual', count: 6, profit: 300, durationSec: 600 },
    { farmTypeId: 'breach', count: 5, profit: 500, durationSec: 1200 },
    { farmTypeId: 'expedition', count: 2, profit: 900, durationSec: 600 }
  ];
  const base = Date.now() - 3 * 24 * 60 * 60 * 1000;
  let index = 0;
  return plan.flatMap(({ farmTypeId, count, profit, durationSec }) => Array.from({ length: count }, () => {
    index += 1;
    const startedAt = new Date(base + index * 60 * 60 * 1000).toISOString();
    return {
      id: `farm-compare-${index}`,
      mapName: 'Crimson Temple Map',
      status: 'completed',
      farmTypeId,
      mapType: farmTypeId,
      durationSec,
      profitChaos: profit,
      totalLootChaos: profit,
      costChaos: 0,
      poeVersion: 'poe1',
      league: 'Standard',
      startedAt,
      endedAt: new Date(Date.parse(startedAt) + durationSec * 1000).toISOString(),
      lootEntries: [{ itemName: 'Divine Orb', quantity: 1, chaosValue: profit, createdAt: startedAt }]
    };
  }));
}

test('farm type comparison: the Sessions page ranks the player own farm types by profit per hour', async ({}, testInfo) => {
  const backend = await startVisualBackend();
  const isolatedProfile = createIsolatedProfile(testInfo, backend.baseUrl);
  const bootstrap = createBootstrapScript(testInfo);
  let electronApp;
  seedLocalJournal(isolatedProfile.userDataDir, createFarmComparisonSessions());

  try {
    electronApp = await electron.launch({
      args: ['-r', bootstrap.bootstrapPath, path.join(__dirname, '..')],
      cwd: path.join(__dirname, '..'),
      env: isolatedProfile.env
    });
    const page = await waitForAppWindow(electronApp, /^Juice Journal$/i);
    await waitForGuestReady(page);
    await signInWithPoeOAuth(page);

    await page.locator('[data-page="sessions"]').click();
    const card = page.locator('#sessions-farm-compare');
    await expect(card).toBeVisible();
    const rows = card.locator('.farm-compare-row');
    await expect(rows).toHaveCount(3);
    // Expedition earns most per hour over two maps, too few to be named the best; Ritual is, ahead of Breach.
    await expect(rows.nth(0)).toContainText('Expedition');
    await expect(rows.nth(0)).toHaveClass(/is-few/);
    await expect(rows.nth(1)).toContainText('Ritual');
    await expect(rows.nth(1)).toHaveClass(/is-best/);
    await expect(rows.nth(2)).toContainText('Breach');
    await expect(rows.nth(1).locator('.farm-compare-stat').first()).toContainText('6');
    await card.screenshot({ path: testInfo.outputPath('farm-compare.png') });
    await page.locator('#sessions-page').screenshot({ path: testInfo.outputPath('farm-compare-sessions.png') });
  } finally {
    if (electronApp) {
      await shutdownElectronApp(electronApp).catch(() => {});
    }
    await closeServer(backend.server).catch(() => {});
    for (const target of [isolatedProfile.rootDir, bootstrap.bootstrapDir]) {
      fs.rmSync(target, { recursive: true, force: true });
    }
  }
});

test('valuable drop alert: the overlay card marks an item worth the threshold, and Settings can turn it off', async ({}, testInfo) => {
  const backend = await startVisualBackend();
  const isolatedProfile = createIsolatedProfile(testInfo, backend.baseUrl);
  const bootstrap = createBootstrapScript(testInfo);
  let electronApp;
  seedLocalJournal(isolatedProfile.userDataDir, []);
  const dropResult = (id) => ({
    id,
    farmType: 'Ritual',
    poeVersion: 'poe1',
    league: 'Standard',
    durationSeconds: 380,
    netProfit: 520,
    profitState: 'positive',
    topOutputs: [
      { label: 'Chaos Orb', quantityDelta: 320, valueDelta: 320 },
      { label: 'Divine Orb', quantityDelta: 2, valueDelta: 200 }
    ],
    profitCurrencyRates: PROFIT_RATES,
    createdAt: '2026-12-10T12:00:00.000Z'
  });

  try {
    electronApp = await electron.launch({
      args: ['-r', bootstrap.bootstrapPath, path.join(__dirname, '..')],
      cwd: path.join(__dirname, '..'),
      env: isolatedProfile.env
    });
    const page = await waitForAppWindow(electronApp, /^Juice Journal$/i);
    await waitForGuestReady(page);
    await signInWithPoeOAuth(page);

    // The default threshold is 1 Divine Orb: two Divine Orbs pass it, 320 Chaos Orbs worth more in all do not.
    await showMapResultOverlay(page, dropResult('drop-alert-1'), { durationMs: 15000 });
    const overlayWindow = await waitForOverlayWindow(electronApp);
    const card = overlayWindow.locator('[data-overlay-state="visible"]');
    await expect(card).toHaveAttribute('data-valuable-drop', '');
    await expect(overlayWindow.locator('[data-overlay-kicker-label]')).toHaveText(/valuable drop/i);
    const rows = overlayWindow.locator('.jj-drop');
    await expect(rows.nth(0)).not.toHaveClass(/is-valuable/);
    await expect(rows.nth(1)).toHaveClass(/is-valuable/);
    await card.screenshot({ path: testInfo.outputPath('drop-alert-overlay.png') });

    await page.locator('[data-page="settings"]').click();
    await page.locator('[data-settings-tab="notifications"]').click();
    const threshold = page.locator('#drop-alert-divine');
    await expect(threshold).toHaveValue('1');
    await page.locator('#settings-notifications').screenshot({ path: testInfo.outputPath('drop-alert-settings.png') });
    await threshold.selectOption('0');
    // The fixture's server is a random 127.0.0.1 port, which Save refuses; the default local address passes.
    await page.locator('[data-settings-tab="api"]').click();
    await page.locator('#api-url').fill('http://localhost:3001');
    await page.locator('#save-settings').click();
    await expect.poll(() => page.evaluate(async () => (await window.electronAPI.getSettings()).dropAlertDivine)).toBe(0);

    await showMapResultOverlay(page, dropResult('drop-alert-2'), { durationMs: 15000 });
    await expect(overlayWindow.locator('.jj-drop.is-valuable')).toHaveCount(0);
    await expect(overlayWindow.locator('[data-overlay-state="visible"]')).not.toHaveAttribute('data-valuable-drop', '');
  } finally {
    if (electronApp) {
      await shutdownElectronApp(electronApp).catch(() => {});
    }
    await closeServer(backend.server).catch(() => {});
    for (const target of [isolatedProfile.rootDir, bootstrap.bootstrapDir]) {
      fs.rmSync(target, { recursive: true, force: true });
    }
  }
});
