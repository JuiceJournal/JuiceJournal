/**
 * Price Service Module
 * Fetches currency and item prices from poe.ninja
 * Caches prices to avoid hammering the API (12 req / 5 min limit)
 *
 * PoE1 currency types: https://poe.ninja/poe1/api/economy/exchange/{slug}/overview?league=X&type=Y
 * PoE1 item types:     https://poe.ninja/poe1/api/economy/stash/current/item/overview?league=X&type=Y
 * PoE2:                https://poe.ninja/poe2/api/economy/exchange/{slug}/overview?league=X&type=Y
 */

const axios = require('axios');
const registry = require('./currencyRegistry');
const { normalizeIconUrl, ICON_HOST } = require('./iconCache');

// poe.ninja's largest overview was about 4 MB on 2026-11-01.
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15000;
const REQUEST_DEADLINE_MS = 60000;
// A full sync takes under a minute. One that runs longer stops reading, so it cannot hold up the syncs queued behind it.
const SYNC_DEADLINE_MS = 5 * 60 * 1000;
const POE1_CURRENCY_URL = 'https://poe.ninja/poe1/api/economy/stash/current/currency/overview';
const POE1_ITEM_URL = 'https://poe.ninja/poe1/api/economy/stash/current/item/overview';
// The type lists the app reads, published with the site so a new league's types need no new version.
const TYPE_LIST_URL = 'https://juicejournal.github.io/JuiceJournal/price-types.json';
const TYPE_LIST_TTL_MS = 6 * 60 * 60 * 1000;
const TYPE_LIST_TIMEOUT_MS = 5000;
const TYPE_LIST_MAX_BYTES = 64 * 1024;
const NINJA_API_URLS = {
  poe1: 'https://poe.ninja/poe1/api',
  poe2: 'https://poe.ninja/poe2/api'
};

// poe.ninja overview types (lowercased) → the item types the Currency page filters by.
const NINJA_ITEM_TYPES = {
  currency: 'currency',
  fragment: 'fragment',
  fragments: 'fragment',
  scarab: 'scarab',
  thread: 'thread',
  astrolabe: 'astrolabe',
  artifact: 'artifact',
  djinncoin: 'djinn_coin',
  allflameember: 'allflame_ember',
  ducat: 'ducat',
  enshroudingcrystal: 'enshrouding_crystal',
  wombgift: 'wombgift',
  vial: 'vial',
  corpse: 'corpse',
  viscera: 'viscera',
  incursiontemple: 'temple',
  scryingorb: 'scrying_orb',
  flask: 'flask',
  imbuedgem: 'gem',
  map: 'map',
  uniquemap: 'map',
  blightedmap: 'map',
  blightravagedmap: 'map',
  invitation: 'map',
  valdomap: 'map',
  memory: 'map',
  divinationcard: 'divination_card',
  skillgem: 'gem',
  uncutgems: 'gem',
  lineagesupportgems: 'gem',
  oil: 'oil',
  catalyst: 'catalyst',
  breach: 'catalyst',
  incubator: 'incubator',
  deliriumorb: 'delirium_orb',
  essence: 'essence',
  essences: 'essence',
  fossil: 'fossil',
  resonator: 'fossil',
  beast: 'beast',
  tattoo: 'tattoo',
  omen: 'omen',
  ritual: 'omen',
  runegraft: 'rune',
  runes: 'rune',
  clusterjewel: 'unique',
  forbiddenjewel: 'unique',
  shrinebelt: 'unique',
  uniquetincture: 'unique',
  uniquerelic: 'unique',
  uniquejewel: 'unique',
  uniqueflask: 'unique',
  uniqueweapon: 'unique',
  uniquearmour: 'unique',
  uniqueaccessory: 'unique',
  basetype: 'base_type',
  soulcores: 'soul_core',
  idol: 'idol',
  idols: 'idol',
  expedition: 'expedition',
  ultimatum: 'ultimatum',
  vaal: 'vaal',
  abyss: 'abyssal_bone',
  delirium: 'liquid_emotion',
  verisium: 'verisium',
  forgemarks: 'forgemark'
};

// Cache duration: 10 minutes
const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_SIZE = 5000;
const MAX_PRICE_MAP_SIZE = 10000;
const INDEX_CACHE_TTL_MS = 30 * 60 * 1000;

// poe.ninja gives art as a URL or a path on the CDN. Anything that leads off the CDN has no art.
function toCdnIconUrl(image) {
  if (!image || typeof image !== 'string') {
    return null;
  }

  try {
    return normalizeIconUrl(new URL(image, `https://${ICON_HOST}`).href);
  } catch {
    return null;
  }
}

function toPriceNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function roundPriceValue(value, precision = 6) {
  if (!Number.isFinite(value)) {
    return null;
  }

  const multiplier = 10 ** precision;
  return Math.round(value * multiplier) / multiplier;
}

function getPoe1CurrencyName(line = {}) {
  return line.currencyTypeName || line.name || line.id || null;
}

function getPoe1LineChaosValue(line = {}) {
  return toPriceNumber(line.chaosEquivalent ?? line.chaosValue);
}

function getPoe1DivineToChaos(data = {}) {
  const divineLine = data.lines?.find(line =>
    String(getPoe1CurrencyName(line) || '').toLowerCase() === 'divine orb'
  );
  const divineToChaos = getPoe1LineChaosValue(divineLine);
  return divineToChaos > 0 ? divineToChaos : null;
}

function getPoe1LineDivineValue(line = {}, divineToChaos = null) {
  const explicitDivine = toPriceNumber(line.divineEquivalent ?? line.divineValue);
  if (explicitDivine > 0) {
    return roundPriceValue(explicitDivine);
  }

  const chaosValue = getPoe1LineChaosValue(line);
  if (!chaosValue || !divineToChaos) {
    return null;
  }

  return roundPriceValue(chaosValue / divineToChaos);
}

// The exchange API names the 7-day series `sparkline`; PoE1's stash overviews name it `sparkLine`.
function getLineSparkline(line = {}) {
  return line.sparkLine ?? line.sparkline;
}

function getSparklineData(line = {}) {
  if (Array.isArray(line.receiveSparkLine?.data)) {
    return line.receiveSparkLine.data;
  }

  const sparkline = getLineSparkline(line);
  if (Array.isArray(sparkline?.data)) {
    return sparkline.data;
  }

  return Array.isArray(sparkline) ? sparkline : [];
}

// poe.ninja's change in % over the last 7 days, or null when it gives none.
function getSparklineChange(line = {}) {
  const change = Number((line.receiveSparkLine ?? getLineSparkline(line))?.totalChange);
  return Number.isFinite(change) ? change : null;
}

function normalizeLookupKey(value) {
  return String(value || '').toLowerCase().trim();
}

// A price list in the shape the Currency page reads, most valuable first, plus what the page says around the list:
// `total` matches before the limit, `typeCounts` prices per item type over the whole list (search and type ignored),
// and `syncedTypes` the item types the sync read.
function queryPriceEntries(entries, syncedTypes, { type = '', search = '', limit } = {}) {
  const query = normalizeLookupKey(search);
  const typeCounts = {};
  const matches = [];
  for (const entry of entries) {
    const price = {
      itemName: entry.name,
      itemType: NINJA_ITEM_TYPES[entry.category] || 'other',
      chaosValue: entry.chaosValue,
      divineValue: entry.divineValue,
      iconUrl: entry.icon,
      sparklineData: { data: entry.sparkline || [] },
      change: Number.isFinite(entry.change) ? entry.change : null
    };
    typeCounts[price.itemType] = (typeCounts[price.itemType] || 0) + 1;
    if ((!type || price.itemType === type) && (!query || price.itemName.toLowerCase().includes(query))) {
      matches.push(price);
    }
  }
  matches.sort((left, right) => right.chaosValue - left.chaosValue);
  return {
    prices: matches.slice(0, Number.parseInt(limit, 10) || 500),
    total: matches.length,
    typeCounts,
    syncedTypes: [...syncedTypes]
  };
}

function getExchangeDivineToChaos(data) {
  const primary = data?.core?.primary;
  const rates = data?.core?.rates || {};

  if (primary === 'chaos' && Number(rates.divine) > 0) {
    return 1 / Number(rates.divine);
  }
  if (primary === 'divine' && Number(rates.chaos) > 0) {
    return Number(rates.chaos);
  }
  return null;
}

class PriceService {
  constructor() {
    // price cache: key = `${league}:${type}` → { data, fetchedAt }
    this.cache = new Map();
    // Unified lookup: itemName → { chaosValue, divineValue, icon, ... }
    this.priceMap = new Map();
    this.lastFullSync = null;
    this.poeVersion = 'poe1';
    // The league priceMap holds, and whether every type was synced for it.
    this.league = null;
    this.fullySynced = false;
    // The Currency page item types whose poe.ninja overviews the last sync read, so an empty one reads as no listings.
    this.syncedTypes = new Set();
    this.syncQueue = Promise.resolve();
    // Bumped by clearCache, so a sync that was running then drops what it fetched.
    this.cacheGeneration = 0;
    // Off until the app turns it on, so nothing but the app itself asks for the published list.
    this.readsTypeList = false;
    this.typeListCheckedAt = 0;
    // Bumped whenever the list, its game, its league or its completeness changes, so a reader that keeps something
    // worked out from the list can tell when to work it out again.
    this.revision = 0;
    // poe.ninja's league list per game: poeVersion → { data, fetchedAt }
    this.indexStates = new Map();
    // Called with the list after a sync that read every type it asked for, so main can keep it for the next launch.
    this.onSynced = null;

    this.client = axios.create({
      timeout: REQUEST_TIMEOUT_MS,
      maxContentLength: MAX_RESPONSE_BYTES,
      // A redirect must not aim a request from this machine at a local address.
      beforeRedirect: (options) => {
        if (options.protocol !== 'https:' || options.hostname !== 'poe.ninja') {
          throw new Error('poe.ninja redirected to another host');
        }
      },
      headers: {
        'Accept': 'application/json',
        'User-Agent': 'JuiceJournal/1.0'
      }
    });
    // The timeout covers idle time only, and a server can reset that by sending a byte now and then.
    this.client.interceptors.request.use((config) => {
      config.signal ??= AbortSignal.timeout(REQUEST_DEADLINE_MS);
      return config;
    });
  }

  setPoeVersion(version) {
    const poeVersion = version === 'poe2' ? 'poe2' : 'poe1';
    if (poeVersion !== this.poeVersion) {
      this.revision += 1;
    }
    this.poeVersion = poeVersion;
    registry.setPoeVersion(this.poeVersion);
  }

  // ─── Fetching ───────────────────────────────────────────────

  async _getIndexState(poeVersion) {
    const cached = this.indexStates.get(poeVersion);
    if (cached && (Date.now() - cached.fetchedAt) < INDEX_CACHE_TTL_MS) {
      return cached.data;
    }

    const response = await this.client.get(`${NINJA_API_URLS[poeVersion]}/data/index-state`);
    this.indexStates.set(poeVersion, { data: response.data, fetchedAt: Date.now() });
    return response.data;
  }

  // poe.ninja's index of leagues for a game, economy and builds, kept as _getIndexState keeps it.
  async getIndexState(poeVersion) {
    return this._getIndexState(poeVersion === 'poe2' ? 'poe2' : 'poe1');
  }

  // poe.ninja's exchange URLs name a league by its slug.
  async _getLeagueSlug(leagueName) {
    const indexState = await this._getIndexState(this.poeVersion);
    const wanted = String(leagueName || '').toLowerCase();
    const match = [...(indexState?.economyLeagues || []), ...(indexState?.oldEconomyLeagues || [])].find((league) => (
      league.name?.toLowerCase() === wanted || league.displayName?.toLowerCase() === wanted
    ));
    return match?.url || null;
  }

  /**
   * Fetch currency overview from poe.ninja
   */
  async _fetchCurrencyOverview(league, type) {
    const cacheKey = `${this.poeVersion}:${league}:currency:${type}`;
    const cached = this.cache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
      return cached.data;
    }

    // Both games' currency-like types come from the exchange API. PoE1's older stash endpoint now returns only a
    // few lines per type, so it is used only for leagues the exchange does not list.
    const slug = await this._getLeagueSlug(league);
    let url;
    if (slug) {
      url = `${NINJA_API_URLS[this.poeVersion]}/economy/exchange/${slug}/overview`;
    } else if (this.poeVersion === 'poe2') {
      // No league name: the error log keeps this message, and a private league is named by its owner.
      throw new Error('Unknown PoE2 league');
    } else {
      url = POE1_CURRENCY_URL;
    }

    const response = await this.client.get(url, { params: { league, type } });
    const data = response.data;

    this._enforceCacheLimit();
    this.cache.set(cacheKey, { data, fetchedAt: Date.now() });
    return data;
  }

  _hasFreshItemOverview(league, type) {
    const cached = this.cache.get(`${this.poeVersion}:${league}:item:${type}`);
    return Boolean(cached) && Date.now() - cached.fetchedAt < CACHE_TTL_MS;
  }

  /**
   * Fetch item overview from poe.ninja (PoE1 only)
   */
  async _fetchItemOverview(league, type) {
    const cacheKey = `${this.poeVersion}:${league}:item:${type}`;
    if (this._hasFreshItemOverview(league, type)) {
      return this.cache.get(cacheKey).data;
    }

    const url = POE1_ITEM_URL;
    const response = await this.client.get(url, { params: { league, type } });
    const data = response.data;

    this._enforceCacheLimit();
    this.cache.set(cacheKey, { data, fetchedAt: Date.now() });
    return data;
  }

  // ─── Price Sync ─────────────────────────────────────────────

  // Reads the published type lists, at most once in six hours. Nothing is sent but the request itself. Without an
  // answer, or with one that is not a type list, the lists the app has stay.
  async refreshTypeList() {
    if (!this.readsTypeList || (this.typeListCheckedAt && Date.now() - this.typeListCheckedAt < TYPE_LIST_TTL_MS)) {
      return;
    }
    this.typeListCheckedAt = Date.now();
    try {
      const response = await this.client.get(TYPE_LIST_URL, {
        timeout: TYPE_LIST_TIMEOUT_MS,
        maxContentLength: TYPE_LIST_MAX_BYTES,
        maxRedirects: 0,
        // The timeout above counts idle time only; this ends a slow answer, so prices never wait long for the list.
        signal: AbortSignal.timeout(TYPE_LIST_TIMEOUT_MS)
      });
      registry.setRemoteTypes(response.data);
    } catch (error) {
      console.warn('The published price type list could not be read:', error.message);
    }
  }

  /**
   * Sync prices from poe.ninja into the local desktop cache.
   * Full sync is the default to avoid missing categories.
   *
   * @param {string} league
   * @param {Object} options
   * @param {boolean} [options.full] - Sync ALL types (slow, many API calls)
   */
  async syncPrices(league, options = {}) {
    // Filled apart and swapped in at the end, so readers such as inventory loot pricing never see a half-filled list.
    const prices = new Map();
    const syncedTypes = new Set();
    const generation = this.cacheGeneration;
    let readEveryType = true;
    const deadline = Date.now() + SYNC_DEADLINE_MS;

    // After the generation above was noted: a game switch during this wait still marks the sync as stale.
    await this.refreshTypeList();

    // Get types from registry (version-aware, dynamic)
    const currencyTypes = registry.getCurrencyTypes();
    const itemTypes = options.full !== false
      ? registry.getItemTypes()
      : registry.getQuickSyncTypes().filter(t => !currencyTypes.includes(t));

    // Fetch currency overviews
    for (const type of currencyTypes) {
      if (Date.now() >= deadline) break;
      try {
        const data = await this._fetchCurrencyOverview(league, type);
        this._indexCurrencyData(data, type, prices);
        if (!Array.isArray(data?.lines)) readEveryType = false;
        syncedTypes.add(NINJA_ITEM_TYPES[type.toLowerCase()] || 'other');
      } catch (err) {
        readEveryType = false;
        console.error(`Price sync failed for currency/${type}:`, err.message);
      }
    }

    // Fetch item overviews (PoE1 only for now)
    if (this.poeVersion === 'poe1') {
      for (const type of itemTypes) {
        if (Date.now() >= deadline) break;
        const fromCache = this._hasFreshItemOverview(league, type);
        try {
          const data = await this._fetchItemOverview(league, type);
          this._indexItemData(data, type, prices);
          if (!Array.isArray(data?.lines)) readEveryType = false;
          syncedTypes.add(NINJA_ITEM_TYPES[type.toLowerCase()] || 'other');
        } catch (err) {
          readEveryType = false;
          console.error(`Price sync failed for item/${type}:`, err.message);
        }
        // Small delay to respect rate limits; an overview from the cache sent no request.
        if (!fromCache) {
          await new Promise(r => setTimeout(r, 300));
        }
      }
    }

    if (generation !== this.cacheGeneration) {
      // clearCache ran mid-sync because the detected game changed, so these prices belong to the old game.
      return {
        itemCount: this.priceMap.size,
        syncedAt: this.lastFullSync
      };
    }

    // Past the deadline the list is partial. What it did read stays cached, so the next sync gets further.
    const withinDeadline = Date.now() < deadline;
    if (this.league === league) {
      // Loot and profit read this list, so nothing read leaves it as it is, with its sync time.
      if (prices.size === 0 && this.priceMap.size > 0) {
        return {
          itemCount: this.priceMap.size,
          syncedAt: this.lastFullSync,
          failed: true
        };
      }
      // Overviews not read keep their last prices. A sync that read every type drops what poe.ninja no longer lists.
      if (!readEveryType || !withinDeadline) {
        for (const [key, entry] of this.priceMap) {
          if (!prices.has(key)) prices.set(key, entry);
        }
      }
    }

    this.priceMap = prices;
    this.syncedTypes = syncedTypes;
    this.lastFullSync = Date.now();
    this.league = league;
    this.fullySynced = options.full !== false && readEveryType && withinDeadline;
    this.revision += 1;
    if (readEveryType && withinDeadline && prices.size > 0 && this.onSynced) {
      this.onSynced(this._toSnapshot());
    }
    return {
      itemCount: this.priceMap.size,
      syncedAt: this.lastFullSync
    };
  }

  // The loaded list with only what the Currency page reads.
  _toSnapshot() {
    return {
      poeVersion: this.poeVersion,
      league: this.league,
      syncedAt: this.lastFullSync,
      full: this.fullySynced,
      syncedTypes: [...this.syncedTypes],
      entries: [...this.priceMap.values()].map(({ name, chaosValue, divineValue, category, icon, sparkline, change }) => ({
        name, chaosValue, divineValue, category, icon, sparkline, change
      }))
    };
  }

  /**
   * Syncs a league's prices unless they are already loaded (`force` syncs anyway). Syncs run one at a time, so a
   * queued call finds the league loaded when an earlier call already synced it. `syncFailed` says poe.ninja gave no
   * prices, even when the list still holds the last ones.
   */
  ensureSynced(league, poeVersion, { full = false, force = false } = {}) {
    const version = poeVersion === 'poe2' ? 'poe2' : 'poe1';
    this.syncQueue = this.syncQueue.catch(() => {}).then(async () => {
      const loaded = this.priceMap.size > 0
        && this.poeVersion === version
        && this.league === league
        && (this.fullySynced || !full);
      let keptLastPrices = false;
      if (force || !loaded) {
        if (this.poeVersion !== version || this.league !== league) {
          // Another game's or league's prices must not read as these while this sync runs. Only a re-sync of the
          // same league keeps the last complete list readable.
          this.priceMap = new Map();
          this.syncedTypes = new Set();
          this.league = null;
          this.fullySynced = false;
          this.revision += 1;
        }
        this.setPoeVersion(version);
        keptLastPrices = Boolean((await this.syncPrices(league, { full }))?.failed);
      }
      return { ...this.getStatus(), league: this.league, syncFailed: keptLastPrices || this.priceMap.size === 0 };
    });
    return this.syncQueue;
  }

  /**
   * poe.ninja's leagues for a game: current economy leagues first, then old ones marked inactive.
   */
  async getLeagues(poeVersion) {
    const indexState = await this._getIndexState(poeVersion === 'poe2' ? 'poe2' : 'poe1');
    const toLeague = (league, active) => ({
      name: league.name,
      displayName: league.displayName || league.name,
      active,
      hardcore: Boolean(league.hardcore)
    });

    return [
      ...(indexState?.economyLeagues || []).map((league) => toLeague(league, true)),
      ...(indexState?.oldEconomyLeagues || []).map((league) => toLeague(league, false))
    ];
  }

  /**
   * The synced league's prices for the Currency page; see queryPriceEntries.
   */
  queryPrices(params) {
    return queryPriceEntries(this.priceMap.values(), this.syncedTypes, params);
  }

  /**
   * A kept list (see _toSnapshot) in the same shape as queryPrices, with its own Divine and Mirror prices.
   */
  static querySnapshot(snapshot, params) {
    const chaosValueOf = (itemName) => (
      toPriceNumber(snapshot.entries.find((entry) => normalizeLookupKey(entry.name) === itemName)?.chaosValue) || null
    );
    return {
      ...queryPriceEntries(snapshot.entries, snapshot.syncedTypes, params),
      rates: { divineChaos: chaosValueOf('divine orb'), mirrorChaos: chaosValueOf('mirror of kalandra') }
    };
  }

  /**
   * Index currency data into priceMap (or the map a sync is filling)
   */
  _indexCurrencyData(data, type, prices = this.priceMap) {
    const registryBatch = [];

    if (Array.isArray(data?.items)) {
      // Exchange API format:
      //   lines: [{ id, primaryValue, ... }]
      //   items: [{ id, name, image }]
      //   core: { primary: "divine", secondary: "chaos", rates: { chaos: 31.94 } }
      const divineToChaos = getExchangeDivineToChaos(data);
      const primary = data?.core?.primary || 'divine';

      const itemMap = new Map();
      if (data.items) {
        for (const item of data.items) {
          itemMap.set(item.id, item);
        }
      }

      if (data.lines) {
        for (const line of data.lines) {
          const itemInfo = itemMap.get(line.id);
          if (!itemInfo) continue;

          const primaryValue = Number(line.primaryValue) || 0;
          let chaosValue = 0;
          let divineValue = null;

          if (primary === 'chaos') {
            chaosValue = primaryValue;
            divineValue = divineToChaos ? roundPriceValue(chaosValue / divineToChaos) : null;
          } else {
            divineValue = roundPriceValue(primaryValue);
            chaosValue = divineToChaos ? Math.round(primaryValue * divineToChaos * 100) / 100 : 0;
          }

          const entry = {
            chaosValue,
            divineValue,
            // PoE1 lists catalysts and PoE2 its Vaal items inside their Currency overview, under their own item category.
            // Only there: PoE2's soul cores also read Vaal, in their own overview.
            category: itemInfo.category === 'Catalysts'
              ? 'catalyst'
              : (this.poeVersion === 'poe2' && type === 'Currency' && itemInfo.category === 'Vaal' ? 'vaal' : type.toLowerCase()),
            icon: toCdnIconUrl(itemInfo.image),
            tradeId: itemInfo.id || null,
            sparkline: getSparklineData(line),
            change: getSparklineChange(line)
          };
          this._addPrice(itemInfo.name, entry, prices);
          registryBatch.push({ name: itemInfo.name, ...entry });
        }
      }
    } else {
      // PoE1 format: { lines: [{ currencyTypeName, chaosEquivalent, ... }], currencyDetails: [...] }
      const detailsMap = new Map();
      if (data.currencyDetails) {
        for (const d of data.currencyDetails) {
          if (d.name) {
            detailsMap.set(d.name.toLowerCase().trim(), d);
          }
        }
      }
      const divineToChaos = getPoe1DivineToChaos(data);
      if (data.lines) {
        for (const line of data.lines) {
          const name = getPoe1CurrencyName(line);
          if (!name) continue;
          const details = detailsMap.get(name.toLowerCase().trim());
          const chaosValue = getPoe1LineChaosValue(line);
          const entry = {
            chaosValue,
            divineValue: getPoe1LineDivineValue(line, divineToChaos),
            category: type.toLowerCase(),
            icon: toCdnIconUrl(line.icon || details?.icon),
            tradeId: details?.tradeId || null,
            sparkline: getSparklineData(line),
            change: getSparklineChange(line)
          };
          this._addPrice(name, entry, prices);
          registryBatch.push({ name, ...entry });
        }
      }
    }

    // Feed discovered items into the currency registry
    registry.registerFromNinja(type, registryBatch);
  }

  /**
   * Index item data into priceMap (or the map a sync is filling)
   */
  _indexItemData(data, type, prices = this.priceMap) {
    if (!data.lines) return;
    const registryBatch = [];
    for (const line of data.lines) {
      const entry = {
        chaosValue: line.chaosValue || 0,
        divineValue: line.divineValue || 0,
        category: type.toLowerCase(),
        icon: toCdnIconUrl(line.icon),
        sparkline: getSparklineData(line),
        change: getSparklineChange(line),
        listingCount: line.listingCount || 0
      };
      this._addPrice(line.name, entry, prices);
      registryBatch.push({ name: line.name, ...entry });
    }
    // Feed discovered items into the currency registry
    registry.registerFromNinja(type, registryBatch);
  }

  _addPrice(name, data, prices = this.priceMap) {
    const key = normalizeLookupKey(name);
    if (!key) {
      return;
    }
    this._enforcePriceMapLimit(prices);
    prices.set(key, { name, ...data });
  }

  _evictOldest(map, count) {
    const keys = [...map.keys()];
    for (let i = 0; i < Math.min(count, keys.length); i++) {
      map.delete(keys[i]);
    }
  }

  _enforcePriceMapLimit(prices) {
    if (prices.size >= MAX_PRICE_MAP_SIZE) {
      this._evictOldest(prices, Math.ceil(MAX_PRICE_MAP_SIZE * 0.1));
    }
  }

  _enforceCacheLimit() {
    if (this.cache.size >= MAX_CACHE_SIZE) {
      this._evictOldest(this.cache, Math.ceil(MAX_CACHE_SIZE * 0.1));
    }
  }

  // ─── Lookup ─────────────────────────────────────────────────

  /**
   * Get the chaos value of an item by name
   * @param {string} itemName
   * @returns {number} chaos value, or 0 if unknown
   */
  getChaosValue(itemName) {
    const key = normalizeLookupKey(itemName);
    if (!key) {
      return 0;
    }

    const entry = this.priceMap.get(key);
    return entry?.chaosValue || 0;
  }

  listItems() {
    return [...this.priceMap.values()].map(({ name, icon, divineValue }) => ({ name, icon, divineValue }));
  }

  // The journal's item type for a priced item.
  getItemType(itemName) {
    return NINJA_ITEM_TYPES[this.getPriceInfo(itemName)?.category] || 'other';
  }

  /**
   * Get full price info for an item
   * @param {string} itemName
   * @returns {Object|null}
   */
  getPriceInfo(itemName) {
    const key = normalizeLookupKey(itemName);
    return key ? this.priceMap.get(key) || null : null;
  }

  /**
   * Price a list of items (from stash snapshot)
   * @param {Object[]} items - Normalized items from PoeApiClient
   * @returns {{ items: Object[], totalChaos: number, totalDivine: number }}
   */
  priceItems(items) {
    const divinePrice = this.getChaosValue('Divine Orb') || 1;
    let totalChaos = 0;

    const pricedItems = items.map(item => {
      const name = item.baseType || item.typeLine || item.name;
      const chaosValue = this.getChaosValue(name);
      const totalValue = chaosValue * (item.quantity || 1);
      totalChaos += totalValue;

      return {
        ...item,
        chaosValue,
        totalChaosValue: totalValue,
        divineValue: chaosValue / divinePrice,
        totalDivineValue: totalValue / divinePrice,
        priceSource: chaosValue > 0 ? 'poe.ninja' : 'unknown'
      };
    });

    // Sort by total value descending
    pricedItems.sort((a, b) => b.totalChaosValue - a.totalChaosValue);

    return {
      items: pricedItems,
      totalChaos,
      totalDivine: totalChaos / divinePrice,
      divinePrice,
      pricedCount: pricedItems.filter(i => i.chaosValue > 0).length,
      unpricedCount: pricedItems.filter(i => i.chaosValue === 0).length
    };
  }

  /**
   * Get cache status
   */
  getStatus() {
    return {
      itemCount: this.priceMap.size,
      lastSync: this.lastFullSync,
      cacheEntries: this.cache.size,
      poeVersion: this.poeVersion
    };
  }

  /**
   * Clear all caches
   */
  clearCache() {
    this.cacheGeneration += 1;
    this.revision += 1;
    this.cache.clear();
    this.priceMap.clear();
    this.syncedTypes = new Set();
    this.lastFullSync = null;
    this.league = null;
    this.fullySynced = false;
  }
}

module.exports = PriceService;
