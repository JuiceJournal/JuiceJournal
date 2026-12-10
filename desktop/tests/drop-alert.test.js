const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  DROP_ALERT_DIVINE_OPTIONS,
  getMapResultDrops,
  getValuableDropChaos,
  normalizeDropAlertDivine
} = require('../src/modules/mapResultOverlayModel');

const desktopDir = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(desktopDir, ...parts), 'utf8').replace(/\r\n/g, '\n');

test('the threshold is one of the Settings choices; anything else is 1 Divine Orb', () => {
  assert.deepEqual([...DROP_ALERT_DIVINE_OPTIONS], [0, 0.5, 1, 2, 5, 10]);
  for (const value of DROP_ALERT_DIVINE_OPTIONS) {
    assert.equal(normalizeDropAlertDivine(value), value);
  }
  assert.equal(normalizeDropAlertDivine('5'), 5);
  for (const value of [undefined, null, '', 3, -1, 'lots', Number.NaN]) {
    assert.equal(normalizeDropAlertDivine(value), 1, String(value));
  }
});

test('the threshold turns into chaos at the run\'s own Divine rate, and is none when off or without a rate', () => {
  assert.equal(getValuableDropChaos(2, { divineChaos: 150 }), 300);
  assert.equal(getValuableDropChaos(0.5, { divineChaos: 150 }), 75);
  assert.equal(getValuableDropChaos(0, { divineChaos: 150 }), null);
  assert.equal(getValuableDropChaos(1, {}), null);
  assert.equal(getValuableDropChaos(1, null), null);
  assert.equal(getValuableDropChaos(undefined, { divineChaos: 150 }), null);
});

test('a drop is valuable when one of its items is worth the threshold, whatever the stack adds up to', () => {
  const drops = getMapResultDrops({
    topOutputs: [
      { label: 'Chaos Orb', quantityDelta: 500, valueDelta: 500 },
      { label: 'Divine Orb', quantityDelta: 3, valueDelta: 300 },
      { label: 'Fracturing Orb', quantityDelta: 1, valueDelta: 99 }
    ]
  }, { valuableChaos: 100 });

  assert.deepEqual(drops.map((drop) => [drop.label, drop.valuable]), [
    ['Chaos Orb', false],
    ['Divine Orb', true],
    ['Fracturing Orb', false]
  ]);
  assert.ok(getMapResultDrops({ topOutputs: [{ label: 'Divine Orb', valueDelta: 300 }] }).every((drop) => drop.valuable === false));
});

test('main sends the threshold and the sound setting with every overlay state, and keeps the threshold to its choices (wiring)', () => {
  const main = read('main.js');
  assert.match(main, /dropAlertDivine: normalizeDropAlertDivine\(store\.get\('dropAlertDivine'\)\),\n\s+dropAlertSound: store\.get\('soundNotifications'\) === true/);
  assert.match(main, /'dropAlertDivine'\n\]\);/);
  assert.match(main, /if \(key === 'dropAlertDivine'\) \{\n\s+store\.set\(key, normalizeDropAlertDivine\(value\)\);/);
  assert.match(main, /soundNotifications: false,\n\s+dropAlertDivine: 1,/);
});

test('with the overlay off, the map\'s notification names the best item past the threshold, priced loot only (wiring)', () => {
  const main = read('main.js');
  const start = main.indexOf('async function addInventoryLoot(');
  const body = main.slice(start, main.indexOf('\n}\n', start));
  assert.match(body, /const valuableChaos = priced\n\s+\? getValuableDropChaos\(normalizeDropAlertDivine\(store\.get\('dropAlertDivine'\)\), \{ divineChaos: readLocalChaosPrice\('Divine Orb', session\.poeVersion\) \}\)/);
  assert.match(body, /entries\.filter\(\(entry\) => entry\.chaosValue >= valuableChaos\)\.sort\(\(a, b\) => b\.chaosValue - a\.chaosValue\)\[0\]/);
  assert.match(body, /t\('valuableDropBody', \{ name: valuable\.itemName \}\)/);
});

test('Settings offers the threshold under Notifications and saves it as a number; every language names it (wiring)', () => {
  const html = read('src', 'index.html');
  assert.match(html, /<select id="drop-alert-divine">\n\s+<option value="0" data-i18n="settings\.dropAlertOff">Off<\/option>/);
  const app = read('src', 'app.js');
  assert.match(app, /dropAlertDivine: elements\.dropAlertDivine \? Number\(elements\.dropAlertDivine\.value\) : 1,/);

  for (const file of fs.readdirSync(path.join(desktopDir, 'src', 'modules', 'locales'))) {
    const locale = read('src', 'modules', 'locales', file);
    for (const key of ['overlay.valuableDrop', 'settings.dropAlert', 'settings.dropAlertOff', 'settings.dropAlertDescription']) {
      assert.match(locale, new RegExp(`'${key.replace('.', '\\.')}': ["'][^"']+["']`), `${file} ${key}`);
    }
    assert.match(locale, /valuableDropBody: ["'][^"']*\{name\}[^"']*["']/, `${file} valuableDropBody`);
  }
});

test('the overlay marks the card and rows for the glow, and calms it under reduced motion (wiring)', () => {
  const html = read('src', 'overlay.html');
  assert.match(html, /\[data-overlay-mode="map-result"\]\[data-valuable-drop\] \{ --tone: var\(--brass-light\); \}/);
  assert.match(html, /animation: jj-drop-glow 0\.9s ease-in-out 3;/);
  assert.match(html, /@media \(prefers-reduced-motion: reduce\) \{\n\s+\.jj-drop\.is-valuable \{ animation: none; \}/);
});
