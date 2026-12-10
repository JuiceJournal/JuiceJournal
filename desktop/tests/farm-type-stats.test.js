const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const localJournal = require('../src/modules/localJournalModel');

const desktopDir = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(desktopDir, ...parts), 'utf8').replace(/\r\n/g, '\n');

const NOW = new Date('2026-12-10T12:00:00.000Z');

// An ended run, or a run of another state, with the numbers given.
function run(id, { farmTypeId = 'ritual', profit = 100, cost = 0, durationSec = 600, status = 'completed', poeVersion = 'poe2',
  league = 'Standard', loot = true, mapType } = {}) {
  return {
    id,
    mapName: 'Savannah',
    status,
    ...(farmTypeId ? { farmTypeId } : {}),
    ...(mapType ? { mapType } : {}),
    poeVersion,
    league,
    durationSec,
    costChaos: cost,
    totalLootChaos: loot ? profit + cost : 0,
    profitChaos: loot ? profit : -cost,
    startedAt: NOW.toISOString(),
    endedAt: NOW.toISOString(),
    lootEntries: loot ? [{ itemName: 'Divine Orb', chaosValue: profit + cost, quantity: 1 }] : []
  };
}

const stats = (sessions, context = { poeVersion: 'poe2', league: 'Standard' }) => localJournal.getFarmTypeStats({ sessions }, context);

test('each farm type gets its runs, average and best profit, average cost and profit per hour', () => {
  const { farmTypes } = stats([
    run('r1', { farmTypeId: 'ritual', profit: 300, cost: 20, durationSec: 600 }),
    run('r2', { farmTypeId: 'ritual', profit: 100, cost: 20, durationSec: 600 }),
    run('b1', { farmTypeId: 'breach', profit: 500, durationSec: 1800 })
  ]);

  assert.deepEqual(farmTypes.map((row) => row.farmTypeId), ['ritual', 'breach']);
  const [ritual, breach] = farmTypes;
  assert.equal(ritual.runs, 2);
  assert.equal(ritual.totalProfit, 400);
  assert.equal(ritual.avgProfit, 200);
  assert.equal(ritual.avgCost, 20);
  assert.equal(ritual.bestProfit, 300);
  // 400 over 20 minutes.
  assert.equal(ritual.profitPerHour, 1200);
  assert.equal(breach.profitPerHour, 1000);
});

test('only ended runs with counted loot in the game and league count; a run without a farm type is its own group', () => {
  const { farmTypes } = stats([
    run('counted', { farmTypeId: 'ritual', profit: 100 }),
    run('running', { farmTypeId: 'ritual', profit: 9000, status: 'active' }),
    run('abandoned', { farmTypeId: 'ritual', profit: 9000, status: 'abandoned' }),
    run('no-loot', { farmTypeId: 'ritual', cost: 50, loot: false }),
    run('other-league', { farmTypeId: 'ritual', profit: 9000, league: 'Conquerors of Wraeclast' }),
    run('other-game', { farmTypeId: 'ritual', profit: 9000, poeVersion: 'poe1' }),
    run('old-run', { farmTypeId: null, mapType: 'breach', profit: 50 }),
    run('untyped', { farmTypeId: null, profit: 10 })
  ]);

  const byId = Object.fromEntries(farmTypes.map((row) => [row.farmTypeId, row]));
  assert.equal(byId.ritual.runs, 1);
  assert.equal(byId.ritual.totalProfit, 100);
  // A run saved before farmTypeId keeps its type in mapType.
  assert.equal(byId.breach.runs, 1);
  assert.equal(byId.null.runs, 1);
  assert.equal(byId.null.farmTypeId, null);
});

test('profit per hour leaves out runs without a length, and a farm type with none comes last with no hourly figure', () => {
  const { farmTypes } = stats([
    run('timed', { farmTypeId: 'ritual', profit: 100, durationSec: 3600 }),
    run('untimed', { farmTypeId: 'ritual', profit: 500, durationSec: 0 }),
    run('stash', { farmTypeId: 'expedition', profit: 9000, durationSec: 0 }),
    run('loss', { farmTypeId: 'breach', profit: -200, durationSec: 3600 })
  ]);

  assert.deepEqual(farmTypes.map((row) => row.farmTypeId), ['ritual', 'breach', 'expedition']);
  assert.equal(farmTypes[0].profitPerHour, 100);
  assert.equal(farmTypes[0].avgProfit, 300);
  assert.equal(farmTypes[1].profitPerHour, -200);
  assert.equal(farmTypes[2].profitPerHour, null);
});

test('equal hourly profit goes by average profit, and an empty journal has no farm types', () => {
  const { farmTypes } = stats([
    run('a', { farmTypeId: 'ritual', profit: 100, durationSec: 600 }),
    run('b', { farmTypeId: 'breach', profit: 200, durationSec: 1200 })
  ]);
  assert.deepEqual(farmTypes.map((row) => row.farmTypeId), ['breach', 'ritual']);
  assert.deepEqual(stats([]).farmTypes, []);
});

test('main answers the stats for the tracker context, and the window asks through preload (wiring)', () => {
  const main = read('main.js');
  assert.match(main, /ipcMain\.handle\('get-farm-type-stats', async \(event, context = \{\}\) => \{\n\s+return localJournal\.getFarmTypeStats\(readJournal\(\), getTrackerContextDefaults\(context\)\);/);
  assert.match(read('preload.js'), /getFarmTypeStats: \(context\) => ipcRenderer\.invoke\('get-farm-type-stats', context\),/);
});

test('the Sessions page draws the comparison from two farm types, reads it once per list load, and names no best from few maps (wiring)', () => {
  const app = read('src', 'app.js');
  const start = app.indexOf('async function renderFarmTypeComparison(');
  const body = app.slice(start, app.indexOf('\n}\n', start));
  assert.match(body, /state\.sessionsLoadedAt/);
  assert.match(body, /farmCompare\.rows\.length < 2/);
  assert.match(body, /if \(farmCompare\.key !== key\) return;/);
  assert.match(app, /const bestIndex = rows\.findIndex\(\(row\) => row\.runs >= FARM_COMPARE_FEW_RUNS && Number\(row\.profitPerHour\) > 0\);/);
  assert.match(read('src', 'index.html'), /<section id="sessions-farm-compare" class="sessions-farm-compare" aria-labelledby="sessions-farm-compare-title" hidden><\/section>/);

  for (const file of fs.readdirSync(path.join(desktopDir, 'src', 'modules', 'locales'))) {
    const locale = read('src', 'modules', 'locales', file);
    for (const key of ['compareTitle', 'compareScope', 'compareBest', 'compareFewMaps']) {
      assert.match(locale, new RegExp(`'sessions\\.${key}': '[^']+'`), `${file} ${key}`);
    }
  }
});
