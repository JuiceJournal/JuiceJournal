/**
 * Addresses of poe.ninja pages the Dashboard opens in the browser: a player's own profile, and the builds of a class
 * in a league. Only poe.ninja addresses come out of here, and every part taken from outside is checked first.
 */

const POE_NINJA = 'https://poe.ninja';

function gamePath(poeVersion) {
  return poeVersion === 'poe2' ? 'poe2' : 'poe1';
}

// A Path of Exile account name with its number, 'Name#1234'. poe.ninja writes it 'Name-1234'.
function profileUrl({ poeVersion, accountName } = {}) {
  const match = /^([^#\s/?\\]{1,64})#(\d{4})$/.exec(String(accountName || '').trim());
  if (!match) {
    return null;
  }
  return `${POE_NINJA}/${gamePath(poeVersion)}/profile/${encodeURIComponent(`${match[1]}-${match[2]}`)}`;
}

// poe.ninja's slug for a league, from its index of build leagues, current and old. Null when it has no such league.
function findBuildLeagueSlug(indexState, leagueName) {
  const wanted = String(leagueName || '').trim().toLowerCase();
  if (!wanted) {
    return null;
  }
  const leagues = [...(indexState?.buildLeagues || []), ...(indexState?.oldBuildLeagues || [])];
  const match = leagues.find((league) => (
    String(league?.name || '').toLowerCase() === wanted || String(league?.displayName || '').toLowerCase() === wanted
  ));
  return /^[a-z0-9]{1,40}$/.test(match?.url || '') ? match.url : null;
}

// The builds of a class in a league. Without a league poe.ninja knows, its builds page, where the player picks one.
function buildsUrl({ poeVersion, leagueSlug, className } = {}) {
  const base = `${POE_NINJA}/${gamePath(poeVersion)}/builds`;
  if (!/^[a-z0-9]{1,40}$/.test(leagueSlug || '')) {
    return base;
  }
  const name = String(className || '').trim();
  const classQuery = /^[A-Za-z][A-Za-z' -]{0,39}$/.test(name) ? `?class=${encodeURIComponent(name)}` : '';
  return `${base}/${leagueSlug}${classQuery}`;
}

module.exports = { POE_NINJA, profileUrl, findBuildLeagueSlug, buildsUrl };
