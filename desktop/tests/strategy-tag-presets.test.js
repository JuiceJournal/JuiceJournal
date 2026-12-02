const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const appSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');

function extractFunctionSource(name) {
  const start = appSource.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `Expected app.js to define ${name}()`);
  const open = appSource.indexOf('{', appSource.indexOf(')', start));
  let depth = 0;
  for (let index = open; index < appSource.length; index += 1) {
    if (appSource[index] === '{') depth += 1;
    if (appSource[index] === '}') depth -= 1;
    if (depth === 0) return appSource.slice(start, index + 1);
  }
  return assert.fail(`Could not find the end of ${name}()`);
}

function loadPopulate(customFarmTypes = []) {
  delete require.cache[require.resolve('../src/modules/farmTypeModel')];
  const farmTypeModel = require('../src/modules/farmTypeModel');
  farmTypeModel.setCustomFarmTypes(customFarmTypes);
  const list = { innerHTML: '' };
  const context = vm.createContext({
    elements: { strategyPresetsList: list },
    getFarmTypeModel: () => farmTypeModel,
    escapeHTML: (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  });
  vm.runInContext(`${extractFunctionSource('populateStrategyPresets')};\nthis.populateStrategyPresets = populateStrategyPresets;`, context);
  const offered = () => [...list.innerHTML.matchAll(/<option value="([^"]*)">/g)].map(([, value]) => value);
  return { populate: context.populateStrategyPresets, offered };
}

test('a Path of Exile 2 run is offered its own game\'s farm types, the player\'s own ones first', () => {
  const { populate, offered } = loadPopulate([
    { id: 'custom-temple', label: 'Temple', color: 'red', icon: 'farm-crown', poeVersions: ['poe2'] },
    { id: 'custom-blight-rush', label: 'Blight rush', color: 'orange', icon: 'farm-swords', poeVersions: ['poe1'] }
  ]);

  populate('poe2');

  assert.deepEqual(offered(), ['Temple', 'Abyss', 'Breach', 'Expedition', 'Ritual', 'Delirium', 'Essence', 'Overseer']);
});

test('a Path of Exile 1 run is not offered Path of Exile 2 farm types', () => {
  const { populate, offered } = loadPopulate();

  populate('poe1');

  assert.ok(offered().includes('Legion'));
  assert.ok(!offered().includes('Overseer'));
  assert.ok(!offered().includes('Strongbox'));
});

test('a farm type name is escaped in the list', () => {
  const { populate, offered } = loadPopulate([
    { id: 'custom-quote', label: 'Boss "rush"', color: 'red', icon: 'farm-crown', poeVersions: ['poe2'] }
  ]);

  populate('poe2');

  assert.equal(offered()[0], 'Boss &quot;rush&quot;');
});
