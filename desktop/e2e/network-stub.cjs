// Test-only. The e2e bootstrap scripts load this into the Electron main process before the app starts. It plays
// the browser, pathofexile.com and poe.ninja, so specs never leave the machine.
// JUICE_JOURNAL_E2E_POE_ACCOUNT holds the account: { sub, username, characters: { poe1: [], poe2: [] } }.
// JUICE_JOURNAL_E2E_POE_SCOPE overrides the granted scopes; by default only what the built-in sign-in asks for.
// JUICE_JOURNAL_E2E_PRICES holds poe.ninja chaos values by item name; every league is "Standard".
// JUICE_JOURNAL_E2E_POE_NINJA_OFFLINE=1 makes every poe.ninja request fail, as with no network.
// Other URLs (the bug report issue page) are recorded in globalThis.__e2eExternalUrls and never opened.
// shell.openPath records the path in globalThis.__e2eOpenedPaths and opens nothing.
const http = require('http');
const path = require('path');
const { shell } = require('electron');

const axios = require(require.resolve('axios', { paths: [path.join(__dirname, '..')] }));
const account = JSON.parse(process.env.JUICE_JOURNAL_E2E_POE_ACCOUNT || '{}');
const grantedScope = process.env.JUICE_JOURNAL_E2E_POE_SCOPE || 'account:characters';
const prices = JSON.parse(process.env.JUICE_JOURNAL_E2E_PRICES || '{}');
const poeNinjaOffline = process.env.JUICE_JOURNAL_E2E_POE_NINJA_OFFLINE === '1';

// The "browser" approves sign-in at once and calls the app's loopback redirect.
shell.openExternal = async (externalUrl) => {
  let url = null;
  let callback = null;
  try {
    url = new URL(externalUrl);
    callback = url.searchParams.has('redirect_uri') ? new URL(url.searchParams.get('redirect_uri')) : null;
  } catch {
    // Recorded below. Never reject: on Windows the app would then open the URL in a real browser through PowerShell.
  }
  if (!callback) {
    (globalThis.__e2eExternalUrls ||= []).push(externalUrl);
    return;
  }

  callback.searchParams.set('code', 'e2e-code');
  callback.searchParams.set('state', url.searchParams.get('state'));
  http.get(callback, (response) => response.resume()).on('error', (error) => {
    console.error('e2e network stub could not reach the sign-in callback', error);
  });
};

shell.openPath = async (target) => {
  (globalThis.__e2eOpenedPaths ||= []).push(target);
  return '';
};

// A price is a chaos value, listed under Currency, or { chaos, type, change } with a poe.ninja exchange type and a
// 7-day change in %. No item has art, so specs never fetch from the game CDN.
function poeNinjaResponse(url, params = {}) {
  if (url.endsWith('/data/index-state')) {
    const standard = [{ name: 'Standard', displayName: 'Standard', url: 'standard' }];
    return { economyLeagues: standard, oldEconomyLeagues: [], buildLeagues: standard, oldBuildLeagues: [] };
  }
  const priceOf = (name) => (typeof prices[name] === 'object' ? prices[name] : { chaos: prices[name], type: 'Currency' });
  const names = Object.keys(prices).filter((name) => priceOf(name).type === params.type);
  if (url.includes('/economy/exchange/') && (params.type === 'Currency' || names.length > 0)) {
    const sparkline = (change) => (change === undefined ? undefined : { totalChange: change, data: [0, change / 2, change] });
    return {
      core: { primary: 'chaos', rates: prices['Divine Orb'] ? { divine: 1 / priceOf('Divine Orb').chaos } : {} },
      items: names.map((name, index) => ({ id: `e2e-${index}`, name })),
      lines: names.map((name, index) => ({
        id: `e2e-${index}`,
        primaryValue: priceOf(name).chaos,
        sparkline: sparkline(priceOf(name).change)
      }))
    };
  }
  return { lines: [], items: [] };
}

const createClient = axios.create.bind(axios);
axios.create = (config = {}) => {
  const client = createClient(config);
  const get = client.get.bind(client);
  client.get = async (url, options = {}) => {
    if (!String(url).startsWith('https://poe.ninja/')) {
      return get(url, options);
    }
    if (poeNinjaOffline) {
      throw new Error('poe.ninja cannot be reached in this spec');
    }
    return { data: poeNinjaResponse(url, options.params), headers: {} };
  };

  if (config.baseURL !== 'https://api.pathofexile.com') {
    return client;
  }

  client.post = async (url) => {
    if (url !== 'https://www.pathofexile.com/oauth/token') {
      throw new Error(`Unexpected GGG request in e2e: POST ${url}`);
    }
    return {
      data: {
        access_token: 'e2e-access-token',
        expires_in: 36000,
        token_type: 'bearer',
        scope: grantedScope,
        sub: account.sub,
        username: account.username
      }
    };
  };
  client.request = async ({ url }) => {
    if (url !== '/character' && url !== '/character/poe2') {
      throw new Error(`Unexpected GGG request in e2e: ${url}`);
    }
    return {
      data: { characters: account.characters?.[url === '/character/poe2' ? 'poe2' : 'poe1'] || [] },
      headers: {}
    };
  };
  return client;
};
