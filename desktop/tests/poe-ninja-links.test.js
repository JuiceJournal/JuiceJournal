const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { profileUrl, characterUrl, findBuildLeagueSlug, buildsUrl } = require('../src/modules/poeNinjaLinks');

const INDEX_STATE = {
  buildLeagues: [
    { name: 'Standard', url: 'standard', displayName: 'Standard' },
    { name: 'PoEasy Eve of Exile (PL88735)', url: 'pl88735', displayName: 'PoEasy Eve of Exile' }
  ],
  oldBuildLeagues: [
    { name: 'Forbidden Rites', url: 'forbiddenrites', displayName: 'Forbidden Rites' },
    { name: 'HC Forbidden Rites', url: 'forbiddenriteshc', displayName: 'HC Forbidden Rites' }
  ]
};

test('a profile opens under the game, with the account written the way poe.ninja writes it', () => {
  assert.equal(profileUrl({ poeVersion: 'poe2', accountName: 'Esquetta#4179' }), 'https://poe.ninja/poe2/profile/Esquetta-4179');
  assert.equal(profileUrl({ poeVersion: 'poe1', accountName: 'Some_Name#0042' }), 'https://poe.ninja/poe1/profile/Some_Name-0042');
});

test('an account name without its number, or one that could leave the profile path, opens nothing', () => {
  for (const accountName of ['Esquetta', '', null, 'a/b#1234', 'a?b#1234', 'name#12', 'name#1234/../x', 'na me#1234']) {
    assert.equal(profileUrl({ poeVersion: 'poe2', accountName }), null, String(accountName));
  }
});

test('a character opens on its own build page in the league, under the account poe.ninja names', () => {
  assert.equal(
    characterUrl({ poeVersion: 'poe2', leagueSlug: 'standard', accountName: 'Esquetta#4179', characterName: 'Juice_Deadeye' }),
    'https://poe.ninja/poe2/builds/standard/character/Esquetta-4179/Juice_Deadeye'
  );
  assert.equal(
    characterUrl({ poeVersion: 'poe1', leagueSlug: 'forbiddenrites', accountName: 'Some_Name#0042', characterName: 'Witch2' }),
    'https://poe.ninja/poe1/builds/forbiddenrites/character/Some_Name-0042/Witch2'
  );
});

test('a character without a known league, an account number or a plain name opens no character page', () => {
  const good = { poeVersion: 'poe2', leagueSlug: 'standard', accountName: 'Esquetta#4179', characterName: 'Juice' };
  for (const change of [
    { leagueSlug: null }, { leagueSlug: '../x' }, { accountName: 'Esquetta' }, { characterName: '' },
    { characterName: 'a/b' }, { characterName: '..' }, { characterName: 'na me' }, { characterName: 'x?y=1' }
  ]) {
    assert.equal(characterUrl({ ...good, ...change }), null, JSON.stringify(change));
  }
});

test('a league is found by its name or display name, in current and old build leagues', () => {
  assert.equal(findBuildLeagueSlug(INDEX_STATE, 'Forbidden Rites'), 'forbiddenrites');
  assert.equal(findBuildLeagueSlug(INDEX_STATE, 'hc forbidden rites'), 'forbiddenriteshc');
  assert.equal(findBuildLeagueSlug(INDEX_STATE, 'PoEasy Eve of Exile'), 'pl88735');
  assert.equal(findBuildLeagueSlug(INDEX_STATE, 'Conquerors of Wraeclast'), null);
  assert.equal(findBuildLeagueSlug(null, 'Standard'), null);
  assert.equal(findBuildLeagueSlug({ buildLeagues: [{ name: 'Odd', url: '../x' }] }, 'Odd'), null);
});

test('builds open for the class in the league, and without a known league on the builds page', () => {
  assert.equal(
    buildsUrl({ poeVersion: 'poe2', leagueSlug: 'forbiddenrites', className: 'Deadeye' }),
    'https://poe.ninja/poe2/builds/forbiddenrites?class=Deadeye'
  );
  assert.equal(
    buildsUrl({ poeVersion: 'poe2', leagueSlug: 'standard', className: 'Gemling Legionnaire' }),
    'https://poe.ninja/poe2/builds/standard?class=Gemling%20Legionnaire'
  );
  assert.equal(buildsUrl({ poeVersion: 'poe1', leagueSlug: 'standard', className: 'x&y=1' }), 'https://poe.ninja/poe1/builds/standard');
  assert.equal(buildsUrl({ poeVersion: 'poe2', leagueSlug: null, className: 'Deadeye' }), 'https://poe.ninja/poe2/builds');
  assert.equal(buildsUrl({ poeVersion: 'poe2', leagueSlug: '../evil', className: 'Deadeye' }), 'https://poe.ninja/poe2/builds');
});

test('main opens only the addresses this module builds, and never a renderer address', () => {
  const mainJs = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const start = mainJs.indexOf('async function openPoeNinjaPage(');
  const body = mainJs.slice(start, mainJs.indexOf('\nasync function openBugReportIssue', start));
  assert.ok(start >= 0);
  assert.match(body, /poeNinjaLinks\.characterUrl\(/);
  assert.match(body, /poeNinjaLinks\.profileUrl\(/);
  assert.match(body, /poeNinjaLinks\.buildsUrl\(/);
  assert.doesNotMatch(body, /request\.url/);
  assert.match(mainJs, /ipcMain\.handle\('open-poe-ninja', \(event, request\) => openPoeNinjaPage\(request\)\);/);
});
