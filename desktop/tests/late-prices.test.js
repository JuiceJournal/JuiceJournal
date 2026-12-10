const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const localJournal = require('../src/modules/localJournalModel');
const { getTopLootOutputs, normalizeMapResultForLedger } = require('../src/modules/mapResultStoreModel');

const desktopDir = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(desktopDir, ...parts), 'utf8').replace(/\r\n/g, '\n');
const mainSource = read('main.js');
const appSource = read('src', 'app.js');

const NOW = new Date('2026-12-11T20:00:00.000Z');
const ENDED_AT = '2026-12-11T20:20:00.000Z';
const LEAGUE = 'Conquerors of Wraeclast';

// A top-level function of the file, async or not, up to its closing brace in column zero.
function loadFunctions(source, functionNames, contextOverrides = {}) {
  const context = vm.createContext({ console: { log() {}, warn() {} }, ...contextOverrides });
  for (const functionName of functionNames) {
    const match = new RegExp(`\\n(async )?function ${functionName}\\(`).exec(source);
    assert.ok(match, `should define ${functionName}()`);
    const end = source.indexOf('\n}\n', match.index);
    vm.runInContext(`${source.slice(match.index, end + 2)};\nthis.${functionName} = ${functionName};`, context);
  }
  return context;
}

// A run read in the first hours of a league: the Divine had a price, the two new items none yet.
function journalWithRun({ journal = { sessions: [] }, id = 'run-1', league = LEAGUE, active = false, start = {} } = {}) {
  let ids = 0;
  let next = localJournal.startSession(journal, {
    mapName: 'Savannah', poeVersion: 'poe2', league, costChaos: 10, startedAt: NOW.toISOString(), ...start
  }, { id, now: NOW }).journal;
  next = localJournal.addLoot(next, id, [
    { itemName: 'Divine Orb', chaosValue: 400, divineValue: 1, quantity: 1, source: 'inventory' },
    { itemName: 'Crimson Iron', chaosValue: 0, quantity: 3, source: 'inventory' },
    { itemName: 'Infused Blood', chaosValue: 0, quantity: 1, icon: 'https://web.poecdn.com/blood-own.png', source: 'manual' }
  ], { createId: () => `${id}-loot-${(ids += 1)}`, now: NOW }).journal;
  return active ? next : localJournal.endSession(next, id, { endedAt: ENDED_AT }, { now: NOW }).journal;
}

// poe.ninja's list a few hours later: the new items are priced, and the Divine moved.
const LATER_PRICES = {
  'divine orb': { chaosValue: 250, divineValue: 1 },
  'crimson iron': { chaosValue: 12, divineValue: 0.05, icon: 'https://web.poecdn.com/iron.png' },
  'infused blood': { chaosValue: 50, divineValue: 0.2, icon: 'https://web.poecdn.com/blood.png' }
};
const laterPriceOf = (name) => LATER_PRICES[String(name).toLowerCase()] || null;
const byName = (session) => Object.fromEntries(session.lootEntries.map((loot) => [loot.itemName, loot]));

// --- The journal ---------------------------------------------------------------------------------------------------

test('loot that counted 0 takes the price it has now; priced loot keeps its price', () => {
  const later = new Date('2026-12-11T23:00:00.000Z');
  const { journal, session, priced } = localJournal.priceUnpricedLoot(journalWithRun(), 'run-1', { priceOf: laterPriceOf, now: later });

  assert.equal(priced, 2);
  const loot = byName(session);
  // Priced when it was read: it keeps that price, not today's.
  assert.equal(loot['Divine Orb'].chaosValue, 400);
  assert.equal(loot['Crimson Iron'].chaosValue, 12);
  assert.equal(loot['Crimson Iron'].divineValue, 0.05);
  assert.equal(loot['Crimson Iron'].icon, 'https://web.poecdn.com/iron.png');
  assert.equal(loot['Crimson Iron'].quantity, 3);
  assert.equal(loot['Crimson Iron'].updatedAt, later.toISOString());
  // Its own art stays.
  assert.equal(loot['Infused Blood'].icon, 'https://web.poecdn.com/blood-own.png');
  assert.equal(loot['Infused Blood'].source, 'manual');
  assert.equal(session.totalLootChaos, 400 + 36 + 50);
  assert.equal(session.profitChaos, 486 - 10);
  assert.equal(session.league, LEAGUE);
  assert.equal(localJournal.getSession(journal, 'run-1').totalLootChaos, 486);
});

test('a run left with nothing to price, or whose totals came from a stash diff, is left as it is', () => {
  assert.equal(localJournal.priceUnpricedLoot(journalWithRun(), 'run-1', { priceOf: () => null, now: NOW }), null);

  let stash = localJournal.startSession({ sessions: [] }, { mapName: 'Strand', poeVersion: 'poe2', league: LEAGUE, costChaos: 5 }, { id: 'stash-run', now: NOW }).journal;
  stash = localJournal.addLoot(stash, 'stash-run', [{ itemName: 'Crimson Iron', chaosValue: 0, quantity: 1 }], { createId: () => 'loot-1', now: NOW }).journal;
  stash = localJournal.endSession(stash, 'stash-run', { endedAt: ENDED_AT, totalLootChaos: 30, profitChaos: 25 }, { now: NOW }).journal;
  assert.equal(localJournal.priceUnpricedLoot(stash, 'stash-run', { priceOf: laterPriceOf, now: NOW }), null);
});

// --- Main ----------------------------------------------------------------------------------------------------------

function fakePriceService({ poeVersion = 'poe2', league = LEAGUE, prices = LATER_PRICES, fullySynced = true } = {}) {
  return {
    poeVersion,
    league,
    prices,
    fullySynced,
    getStatus() { return { itemCount: Object.keys(this.prices).length }; },
    getPriceInfo(name) { return this.prices[String(name).toLowerCase()] || null; }
  };
}

function storedResult(id = 'run-1', overrides = {}) {
  return normalizeMapResultForLedger({
    id: `map-result-${id}-${Date.parse(ENDED_AT)}`,
    sessionId: id,
    poeVersion: 'poe2',
    league: LEAGUE,
    inputValue: 10,
    outputValue: 400,
    netProfit: 390,
    profitState: 'positive',
    lootItemCount: 5,
    createdAt: ENDED_AT,
    ...overrides
  });
}

function loadMain({ journal = journalWithRun(), priceService = fakePriceService(), currentSession = null, results = [storedResult()],
  signedIn = true, window = true } = {}) {
  const backend = { journal, stored: { results }, calls: [], sent: [] };
  const context = loadFunctions(mainSource, [
    'normalizePositiveRate', 'readLocalChaosPrice', 'convertFarmTypeCostToChaos', 'updateSessionMapResult',
    'priceRunsWithoutPrices', 'notifyPricesUpdated'
  ], {
    localJournal,
    getTopLootOutputs,
    normalizeMapResultForLedger,
    priceService,
    currentSession,
    mainWindow: window ? { webContents: { send: (channel, data) => backend.sent.push([channel, data]) } } : null,
    updateOverlayWindow: () => backend.calls.push('updateOverlayWindow'),
    readJournal: () => backend.journal,
    writeJournal: (next) => { backend.journal = next; backend.calls.push('writeJournal'); },
    getMapResultsStoreKey: () => (signedIn ? 'results' : null),
    getStoredMapResults: () => backend.stored.results,
    store: { set: (key, value) => { backend.stored[key] = value; } }
  });
  return { context, backend };
}

test('main prices the runs of the league it loaded, updates their results, and tells the window which runs', () => {
  let journal = journalWithRun();
  journal = journalWithRun({ journal, id: 'other-league', league: 'Standard' });
  const { context, backend } = loadMain({ journal });

  context.notifyPricesUpdated('poe2', LEAGUE, { itemCount: 3 });

  const run = localJournal.getSession(backend.journal, 'run-1');
  assert.equal(run.totalLootChaos, 486);
  assert.equal(localJournal.getSession(backend.journal, 'other-league').totalLootChaos, 400);
  assert.deepEqual(backend.calls.filter((call) => call === 'writeJournal'), ['writeJournal']);
  const [result] = backend.stored.results;
  assert.equal(result.outputValue, 486);
  assert.equal(result.netProfit, 476);
  assert.equal(result.inputValue, 10);
  assert.deepEqual(JSON.parse(JSON.stringify(backend.sent)), [
    ['prices-updated', { poeVersion: 'poe2', league: LEAGUE, itemCount: 3, pricedRunIds: ['run-1'] }]
  ]);
});

test('an ended run whose Divine farm type cost waited for the rate takes it with the loot', () => {
  const journal = journalWithRun({ start: { costChaos: 0, costSource: 'farmType', costPending: { amount: 0.5, unit: 'divine' } } });
  const { context, backend } = loadMain({ journal, results: [storedResult('run-1', { inputValue: 0, netProfit: 400 })] });

  assert.deepEqual([...context.priceRunsWithoutPrices('poe2', LEAGUE)], ['run-1']);

  const run = localJournal.getSession(backend.journal, 'run-1');
  assert.equal(run.costChaos, 125);
  assert.equal(run.costPending, null);
  assert.equal(run.profitChaos, 486 - 125);
  const [result] = backend.stored.results;
  assert.equal(result.inputValue, 125);
  assert.equal(result.netProfit, 361);
});

test('the running map is priced and the overlay redrawn; its pending cost is left for the map end', () => {
  const journal = journalWithRun({ active: true, start: { costChaos: 0, costSource: 'farmType', costPending: { amount: 0.5, unit: 'divine' } } });
  const currentSession = localJournal.getSession(journal, 'run-1');
  const { context, backend } = loadMain({ journal, currentSession, results: [] });

  context.priceRunsWithoutPrices('poe2', LEAGUE);

  assert.equal(context.currentSession.totalLootChaos, 486);
  assert.deepEqual(JSON.parse(JSON.stringify(context.currentSession.costPending)), { amount: 0.5, unit: 'divine' });
  assert.ok(backend.calls.includes('updateOverlayWindow'));
});

test('nothing changes without a full list of that league, without a profile, or with nothing left to price', () => {
  const cases = [
    loadMain({ priceService: fakePriceService({ league: 'Standard' }) }),
    loadMain({ priceService: fakePriceService({ fullySynced: false }) }),
    loadMain({ priceService: fakePriceService({ poeVersion: 'poe1' }) }),
    loadMain({ signedIn: false }),
    loadMain({ priceService: fakePriceService({ prices: { 'divine orb': { chaosValue: 250 } } }) })
  ];
  for (const { context, backend } of cases) {
    assert.deepEqual([...context.priceRunsWithoutPrices('poe2', LEAGUE)], []);
    assert.equal(backend.calls.includes('writeJournal'), false);
  }

  // Without a window the runs are still priced.
  const { context, backend } = loadMain({ window: false });
  context.notifyPricesUpdated('poe2', LEAGUE, { itemCount: 3 });
  assert.equal(localJournal.getSession(backend.journal, 'run-1').totalLootChaos, 486);
});

// --- The window ----------------------------------------------------------------------------------------------------

test('the window reads priced runs again, the open drawer too, and says how many were priced (wiring)', () => {
  const start = appSource.indexOf('async function handlePricesUpdated(');
  const body = appSource.slice(start, appSource.indexOf('\n}\n', start));
  assert.match(body, /pricedRunIds = \[\]/);
  assert.match(body, /refreshTrackerData\(\{ includeSessions: true, immediate: true \}\)/);
  assert.match(body, /getSessionDetails\(openId\)/);
  assert.match(body, /window\.t\('sessions\.runsPriced', \{ count: pricedRunIds\.length \}\)/);

  for (const file of fs.readdirSync(path.join(desktopDir, 'src', 'modules', 'locales'))) {
    assert.match(read('src', 'modules', 'locales', file), /'sessions\.runsPriced': '[^']*\{count\}[^']*'/, file);
  }
  assert.equal((read('src', 'modules', 'translations.js').match(/'sessions\.runsPriced': '[^']*\{count\}[^']*'/g) || []).length, 2);
});
