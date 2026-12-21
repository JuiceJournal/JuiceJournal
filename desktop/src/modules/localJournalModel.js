// Sessions and their loot, kept on this machine. Returns the same shapes the server API used to, so the
// renderer reads them unchanged.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
    return;
  }

  root.localJournalModel = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function createLocalJournalModel() {
  const ITEM_TYPES = new Set([
    'currency', 'fragment', 'scarab', 'thread', 'astrolabe', 'map', 'divination_card', 'gem', 'unique', 'oil', 'incubator',
    'delirium_orb', 'catalyst', 'essence', 'fossil', 'beast', 'rune', 'tattoo', 'omen', 'soul_core', 'idol',
    'expedition', 'ultimatum', 'vaal', 'abyssal_bone', 'liquid_emotion', 'verisium', 'forgemark', 'base_type', 'other',
    'artifact', 'djinn_coin', 'allflame_ember', 'ducat', 'enshrouding_crystal', 'wombgift', 'vial', 'corpse', 'viscera', 'temple', 'scrying_orb', 'flask'
  ]);
  const LOOT_SOURCES = new Set(['manual', 'ocr', 'api', 'inventory']);
  const PERIOD_DAYS = { weekly: 7, monthly: 30 };
  const MAX_LOOT_QUANTITY = 1000000;
  const MAX_COST_CHAOS = 10000000;
  // 'farmType' is the cost the map started with; 'manual' is one the player set for this map.
  const COST_SOURCES = new Set(['farmType', 'manual']);
  const COST_UNITS = new Set(['chaos', 'divine']);

  function journalError(message, code) {
    return Object.assign(new Error(message), { code });
  }

  function toNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
  }

  function normalizeOptionalText(value, maxLength) {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    return trimmed ? trimmed.slice(0, maxLength) : null;
  }

  function toIsoDate(value) {
    const date = value ? new Date(value) : null;
    return date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
  }

  function normalizeJournal(journal) {
    return { sessions: Array.isArray(journal?.sessions) ? journal.sessions : [] };
  }

  // A finished run with no loot has no profit to report: its entry cost alone is not a loss. A stash diff's totals are
  // final and carry no loot entries, so a run whose profit is anything but minus its cost was calculated. A cost edit
  // moves the profit by the change, so the two are compared to a hundredth. A list row has the item count in place of
  // the entries.
  function isUncountedRun(session) {
    if (!session || session.status === 'active') {
      return false;
    }

    const hasLoot = Array.isArray(session.lootEntries) ? session.lootEntries.length > 0 : toNumber(session.lootCount) > 0;
    return !hasLoot
      && toNumber(session.totalLootChaos) === 0
      && Math.abs(toNumber(session.profitChaos) + toNumber(session.costChaos)) <= 0.01;
  }

  // List rows drop the loot entries but keep the item count the Sessions list shows, and say when nothing was counted.
  function withoutLoot(session) {
    const { lootEntries, ...summary } = session;
    return {
      ...summary,
      lootCount: (lootEntries || []).reduce((sum, loot) => sum + toNumber(loot.quantity), 0),
      noLoot: isUncountedRun(session)
    };
  }

  function sumLootChaos(lootEntries) {
    return lootEntries.reduce((sum, loot) => sum + toNumber(loot.chaosValue) * toNumber(loot.quantity), 0);
  }

  function replaceSession(journal, session) {
    return {
      ...journal,
      sessions: journal.sessions.map((candidate) => (candidate.id === session.id ? session : candidate))
    };
  }

  function matchesContext(session, { poeVersion, league } = {}) {
    return (!poeVersion || session.poeVersion === poeVersion) && (!league || session.league === league);
  }

  function clampInteger(value, fallback, min, max) {
    const number = Number.parseInt(value, 10);
    return Number.isFinite(number) ? Math.min(Math.max(number, min), max) : fallback;
  }

  function getActiveSession(journal) {
    return normalizeJournal(journal).sessions.find((session) => session.status === 'active') || null;
  }

  function getSession(journal, sessionId) {
    return normalizeJournal(journal).sessions.find((session) => session.id === sessionId) || null;
  }

  function requireSession(journal, sessionId) {
    const session = getSession(journal, sessionId);
    if (!session) {
      throw journalError('Session not found', 'SESSION_NOT_FOUND');
    }
    return session;
  }

  // The typed cost of a map that could not be converted to chaos yet, because the divine rate was unknown.
  function normalizeCostPending(value) {
    const amount = Number(value?.amount);
    return Number.isFinite(amount) && amount > 0 && amount <= MAX_COST_CHAOS && COST_UNITS.has(value.unit)
      ? { amount, unit: value.unit }
      : null;
  }

  // League names are kept to 50 characters; a lookup by league must use the same name the run keeps.
  function normalizeLeagueName(value) {
    return normalizeOptionalText(value, 50);
  }

  // `costEntry` is the farm type cost, as typed, that a farm type cost in chaos was converted from, so a move to
  // another league can convert a Divine cost again with that league's rate. Only a farm type cost has one.
  function withCostEntry(session, entry) {
    const { costEntry, ...rest } = session;
    const normalized = session.costSource === 'farmType' ? normalizeCostPending(entry) : null;
    return normalized ? { ...rest, costEntry: normalized } : rest;
  }

  function startSession(journal, input = {}, { id, now }) {
    const current = normalizeJournal(journal);
    if (getActiveSession(current)) {
      throw journalError('An active session already exists. Complete the current session first.', 'SESSION_ALREADY_ACTIVE');
    }

    const mapName = normalizeOptionalText(input.mapName, 100);
    if (!mapName) {
      throw journalError('Map name is required', 'SESSION_MAP_NAME_REQUIRED');
    }

    const timestamp = now.toISOString();
    const farmTypeId = normalizeOptionalText(input.farmTypeId ?? input.mapType, 50);
    const mapTier = Number.parseInt(input.mapTier, 10);
    const costChaos = Math.min(Math.max(0, toNumber(input.costChaos)), MAX_COST_CHAOS);
    const session = {
      id,
      mapName,
      mapTier: mapTier >= 1 && mapTier <= 21 ? mapTier : null,
      mapType: farmTypeId,
      farmTypeId,
      strategyTag: normalizeOptionalText(input.strategyTag, 50),
      notes: normalizeOptionalText(input.notes, 2000),
      league: normalizeOptionalText(input.league, 50) || 'Standard',
      poeVersion: input.poeVersion === 'poe2' ? 'poe2' : 'poe1',
      costChaos,
      costSource: COST_SOURCES.has(input.costSource) ? input.costSource : null,
      costPending: normalizeCostPending(input.costPending),
      durationSec: null,
      startedAt: toIsoDate(input.startedAt) || timestamp,
      endedAt: null,
      status: 'active',
      totalLootChaos: 0,
      // Profit is loot minus cost, so a map starts at minus its cost.
      profitChaos: 0 - costChaos,
      createdAt: timestamp,
      updatedAt: timestamp,
      lootEntries: []
    };

    const started = withCostEntry(session, input.costEntry);
    return { journal: { ...current, sessions: [started, ...current.sessions] }, session: started };
  }

  // Totals sent with the completion win; otherwise they come from the session's loot, as on the server.
  function endSession(journal, sessionId, completion = {}, { now }) {
    const current = normalizeJournal(journal);
    const session = getSession(current, sessionId);
    if (!session || session.status !== 'active') {
      throw journalError('No active session was found', 'ACTIVE_SESSION_NOT_FOUND');
    }

    const startedAtMs = Date.parse(session.startedAt);
    const endedAtMs = Math.max(Date.parse(toIsoDate(completion.endedAt) || now.toISOString()), startedAtMs);
    const hasTotals = [completion.totalLootChaos, completion.profitChaos]
      .every((value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)));
    const totalLootChaos = hasTotals ? Number(completion.totalLootChaos) : sumLootChaos(session.lootEntries || []);
    const ended = {
      ...session,
      status: 'completed',
      endedAt: new Date(endedAtMs).toISOString(),
      // The time between a run's end and its resume (see resumeSession) was not spent in the map.
      durationSec: Math.max(0, Math.floor((endedAtMs - startedAtMs) / 1000) - Math.max(0, toNumber(session.pausedSec))),
      totalLootChaos,
      profitChaos: hasTotals ? Number(completion.profitChaos) : totalLootChaos - toNumber(session.costChaos),
      updatedAt: now.toISOString()
    };

    return { journal: replaceSession(current, ended), session: ended };
  }

  // Opens a finished run again: the player is back in the same map, through a portal left in it. Its loot, cost and
  // start stay; the time since it ended is kept apart as pausedSec, so the run's length is the time in the map.
  function resumeSession(journal, sessionId, { now }) {
    const current = normalizeJournal(journal);
    if (getActiveSession(current)) {
      throw journalError('An active session already exists. Complete the current session first.', 'SESSION_ALREADY_ACTIVE');
    }
    const session = getSession(current, sessionId);
    if (!session || session.status !== 'completed') {
      throw journalError('No completed session was found', 'COMPLETED_SESSION_NOT_FOUND');
    }

    const endedAtMs = Date.parse(session.endedAt);
    const awaySec = Number.isFinite(endedAtMs) ? Math.max(0, Math.floor((now.getTime() - endedAtMs) / 1000)) : 0;
    const resumed = {
      ...session,
      status: 'active',
      endedAt: null,
      durationSec: null,
      pausedSec: Math.max(0, toNumber(session.pausedSec)) + awaySec,
      updatedAt: now.toISOString()
    };

    return { journal: replaceSession(current, resumed), session: resumed };
  }

  function updateSession(journal, sessionId, payload = {}, { now }) {
    const current = normalizeJournal(journal);
    const updated = { ...requireSession(current, sessionId), updatedAt: now.toISOString() };
    if (Object.prototype.hasOwnProperty.call(payload, 'strategyTag')) {
      updated.strategyTag = normalizeOptionalText(payload.strategyTag, 50);
    }
    if (Object.prototype.hasOwnProperty.call(payload, 'notes')) {
      updated.notes = normalizeOptionalText(payload.notes, 2000);
    }

    return { journal: replaceSession(current, updated), session: updated };
  }

  // Sets the cost of one map and moves its profit by the opposite of the change. That holds for every kind of session:
  // one whose totals came from a stash diff keeps them, and one whose totals follow the loot keeps profit == total - cost.
  // `pending` keeps a typed cost that could not be converted yet; without it the pending cost is cleared. `entry` is
  // the farm type cost a farm type cost was converted from (see withCostEntry).
  function updateCost(journal, sessionId, costChaos, { source = 'manual', now, pending = null, entry = null }) {
    if (typeof costChaos !== 'number' || !Number.isFinite(costChaos) || costChaos < 0 || costChaos > MAX_COST_CHAOS) {
      throw journalError('Cost must be a number from 0 to 10000000', 'COST_INVALID');
    }

    const current = normalizeJournal(journal);
    const session = requireSession(current, sessionId);
    const delta = costChaos - toNumber(session.costChaos);
    const updated = withCostEntry({
      ...session,
      costChaos,
      costSource: COST_SOURCES.has(source) ? source : 'manual',
      costPending: normalizeCostPending(pending),
      profitChaos: toNumber(session.profitChaos) - delta,
      updatedAt: now.toISOString()
    }, entry);

    return { journal: replaceSession(current, updated), session: updated, delta };
  }

  // Each entry needs an itemName. Adding loot recalculates the session totals like the server did, unless they came
  // from a stash diff (see retotalSession). `lootUnread` marks that the read that found this loot left new items unread.
  function addLoot(journal, sessionId, entries = [], { createId, now, lootUnread = false, unreadCandidates = [], unreadOther = false }) {
    const current = normalizeJournal(journal);
    const session = requireSession(current, sessionId);
    const timestamp = now.toISOString();
    const lootEntries = entries.map((entry) => {
      const itemName = normalizeOptionalText(entry?.itemName, 200);
      if (!itemName) {
        throw journalError('Item name is required', 'LOOT_ITEM_NAME_REQUIRED');
      }

      const divineValue = Number(entry.divineValue);
      const icon = normalizeOptionalText(entry.icon, 500);
      return {
        id: createId(),
        sessionId,
        itemName,
        itemType: ITEM_TYPES.has(entry.itemType) ? entry.itemType : 'other',
        quantity: Math.max(1, Number.parseInt(entry.quantity, 10) || 1),
        chaosValue: Math.max(0, toNumber(entry.chaosValue)),
        divineValue: Number.isFinite(divineValue) && divineValue >= 0 ? divineValue : null,
        source: LOOT_SOURCES.has(entry.source) ? entry.source : 'manual',
        ...(icon ? { icon } : {}),
        createdAt: timestamp,
        updatedAt: timestamp
      };
    });

    const allLoot = [...lootEntries, ...(session.lootEntries || [])];
    const { session: retotaled, totalsFollowLoot } = retotalSession(session, allLoot, timestamp);
    const updated = lootUnread ? withUnread(retotaled, unreadCandidates, unreadOther) : retotaled;

    return { journal: replaceSession(current, updated), lootEntries, session: updated, totalsFollowLoot };
  }

  // The read after a finished map found only items it could not name, so the run says some loot was not read.
  function markLootUnread(journal, sessionId, { now, unreadCandidates = [], unreadOther = false }) {
    const current = normalizeJournal(journal);
    const updated = { ...withUnread(requireSession(current, sessionId), unreadCandidates, unreadOther), updatedAt: now.toISOString() };
    return { journal: replaceSession(current, updated), session: updated };
  }

  // What the unread cells looked like is kept with the run until the player names them; ten at most. `lootUnreadOther`
  // says some unread loot had nothing to offer, so the run keeps saying so after the looks are settled.
  function withUnread(session, unreadCandidates, unreadOther = false) {
    const kept = Array.isArray(session.lootUnreadCandidates) ? session.lootUnreadCandidates : [];
    const added = (Array.isArray(unreadCandidates) ? unreadCandidates : [])
      .map((entry) => ({
        names: (Array.isArray(entry?.names) ? entry.names : []).map((name) => normalizeOptionalText(name, 200)).filter(Boolean).slice(0, 2),
        quantity: Math.min(1000000, Math.max(1, Number.parseInt(entry?.quantity, 10) || 1))
      }))
      .filter((entry) => entry.names.length > 0);
    const lootUnreadCandidates = [...kept, ...added].slice(0, 10);
    return {
      ...session,
      lootUnread: true,
      lootUnreadCandidates,
      ...(unreadOther || session.lootUnreadOther ? { lootUnreadOther: true } : {})
    };
  }

  // Where the unread look a name settles is in the run's list, or -1: the group at `index` when it holds `name`, else
  // the first that holds it. A group whose index moved since the window drew it is found by its name instead.
  function findUnreadCandidate(session, { index = null, name }) {
    const list = Array.isArray(session?.lootUnreadCandidates) ? session.lootUnreadCandidates : [];
    const holds = (entry) => Array.isArray(entry?.names) && entry.names.includes(name);
    return Number.isInteger(index) && holds(list[index]) ? index : list.findIndex(holds);
  }

  // The player named or dismissed an unread look, so its group goes.
  function dropUnreadCandidate(journal, sessionId, { index = null, name }, { now }) {
    const current = normalizeJournal(journal);
    const session = requireSession(current, sessionId);
    const list = Array.isArray(session.lootUnreadCandidates) ? session.lootUnreadCandidates : [];
    const target = findUnreadCandidate(session, { index, name });
    if (target === -1) {
      return { journal: current, session };
    }
    const updated = { ...session, lootUnreadCandidates: list.filter((entry, position) => position !== target), updatedAt: now.toISOString() };
    return { journal: replaceSession(current, updated), session: updated };
  }

  // The totals follow the loot only while they were derived from it. A PoE 1 stash diff passes its own totals to
  // endSession; those stay as stored. Its profit counts stash losses, so the profit has to match the loot as well.
  function retotalSession(session, nextLoot, timestamp) {
    const storedTotal = toNumber(session.totalLootChaos);
    const totalsFollowLoot = Math.abs(storedTotal - sumLootChaos(session.lootEntries || [])) <= 0.01
      && Math.abs(toNumber(session.profitChaos) - (storedTotal - toNumber(session.costChaos))) <= 0.01;
    const updated = { ...session, lootEntries: nextLoot, updatedAt: timestamp };
    if (totalsFollowLoot) {
      updated.totalLootChaos = sumLootChaos(nextLoot);
      updated.profitChaos = updated.totalLootChaos - toNumber(session.costChaos);
    }
    return { session: updated, totalsFollowLoot };
  }

  // Entries saved before loot had ids have none, so only a real id string can name one.
  function requireLootEntry(session, lootId) {
    const index = typeof lootId === 'string' && lootId
      ? (session.lootEntries || []).findIndex((loot) => loot.id === lootId)
      : -1;
    if (index === -1) {
      throw journalError('Loot entry not found', 'LOOT_NOT_FOUND');
    }
    return index;
  }

  function updateLoot(journal, sessionId, lootId, changes = {}, { now }) {
    const current = normalizeJournal(journal);
    const session = requireSession(current, sessionId);
    const index = requireLootEntry(session, lootId);
    // Typed text must be digits only, so "1e3" or "0x10" is not read as a number.
    const raw = changes?.quantity;
    const text = typeof raw === 'string' ? raw.trim() : '';
    const quantityNumber = typeof raw === 'number' ? raw : (/^\d+$/.test(text) ? Number(text) : NaN);
    if (!Number.isInteger(quantityNumber) || quantityNumber < 1 || quantityNumber > MAX_LOOT_QUANTITY) {
      throw journalError('Quantity must be a whole number from 1 to 1000000', 'LOOT_QUANTITY_INVALID');
    }

    const timestamp = now.toISOString();
    const lootEntry = { ...session.lootEntries[index], quantity: quantityNumber, updatedAt: timestamp };
    const nextLoot = session.lootEntries.map((loot, lootIndex) => (lootIndex === index ? lootEntry : loot));
    const { session: updated, totalsFollowLoot } = retotalSession(session, nextLoot, timestamp);

    return { journal: replaceSession(current, updated), session: updated, lootEntry, totalsFollowLoot };
  }

  function deleteLoot(journal, sessionId, lootId, { now }) {
    const current = normalizeJournal(journal);
    const session = requireSession(current, sessionId);
    const index = requireLootEntry(session, lootId);
    const lootEntry = session.lootEntries[index];
    const nextLoot = session.lootEntries.filter((loot, lootIndex) => lootIndex !== index);
    const { session: updated, totalsFollowLoot } = retotalSession(session, nextLoot, now.toISOString());

    return { journal: replaceSession(current, updated), session: updated, lootEntry, totalsFollowLoot };
  }

  // Moves a run to another league and prices its loot again with that league's prices. `priceOf(itemName)` answers
  // { chaosValue, divineValue, icon } from that league's list, or null for an item it has no price for: that item
  // counts 0, as unpriced loot does when it is read. Art is the same in every league, so an entry keeps its art when
  // the list has none. A run whose totals came from a stash diff cannot be priced again from its loot, so it is refused
  // and left as it is. The cost is the subject of movedCost. `byHand` says the player chose the league: the run keeps
  // `leagueSetByHand`, and a move that is not the player's own is refused for it from then on.
  function changeSessionLeague(journal, sessionId, league, { priceOf, now, byHand = false }) {
    const leagueName = normalizeLeagueName(league);
    if (!leagueName) {
      throw journalError('League is required', 'LEAGUE_INVALID');
    }

    const current = normalizeJournal(journal);
    const session = requireSession(current, sessionId);
    if (session.status !== 'active' && session.status !== 'completed') {
      throw journalError('Only an active or ended run can change its league', 'SESSION_NOT_MOVABLE');
    }
    if (session.leagueSetByHand && !byHand) {
      throw journalError('The player set this run\'s league', 'SESSION_LEAGUE_SET_BY_HAND');
    }

    const timestamp = now.toISOString();
    const nextLoot = (session.lootEntries || []).map((loot) => {
      const price = priceOf(loot.itemName) || null;
      const divineValue = price?.divineValue === null || price?.divineValue === undefined ? NaN : Number(price.divineValue);
      const icon = normalizeOptionalText(price?.icon, 500);
      return {
        ...loot,
        chaosValue: Math.max(0, toNumber(price?.chaosValue)),
        divineValue: Number.isFinite(divineValue) && divineValue >= 0 ? divineValue : null,
        ...(icon ? { icon } : {}),
        updatedAt: timestamp
      };
    });
    const { session: retotaled, totalsFollowLoot } = retotalSession(session, nextLoot, timestamp);
    if (!totalsFollowLoot) {
      throw journalError('This run\'s totals came from a stash diff', 'SESSION_TOTALS_FIXED');
    }

    const cost = movedCost(session, priceOf('Divine Orb')?.chaosValue);
    let updated = { ...retotaled, league: leagueName, ...(byHand ? { leagueSetByHand: true } : {}) };
    if (cost) {
      updated = withCostEntry({
        ...updated,
        costChaos: cost.costChaos,
        costPending: cost.costPending,
        profitChaos: toNumber(updated.totalLootChaos) - cost.costChaos
      }, cost.costEntry);
    }
    return { journal: replaceSession(current, updated), session: updated };
  }

  // The cost of a run moved to another league, or null when it stays: a cost in chaos (typed by hand, or a farm type
  // cost in chaos), none, or one still pending, which converts with the run's league when its rate is known. A farm
  // type cost in Divine converts again with the new league's rate; without one it waits as a pending cost, as it does
  // when a map starts without a rate. A farm type cost from before runs kept what it was converted from cannot be told
  // apart from chaos, so that run is refused rather than given a guessed cost.
  function movedCost(session, divineChaos) {
    if (session.costSource !== 'farmType' || toNumber(session.costChaos) === 0 || normalizeCostPending(session.costPending)) {
      return null;
    }
    const entry = normalizeCostPending(session.costEntry);
    if (!entry) {
      throw journalError('This run\'s entry cost cannot be converted to another league', 'SESSION_COST_UNKNOWN');
    }
    if (entry.unit !== 'divine') {
      return null;
    }
    const rate = Number(divineChaos);
    return Number.isFinite(rate) && rate > 0
      ? { costChaos: Math.min(Math.round(entry.amount * rate * 100) / 100, MAX_COST_CHAOS), costPending: null, costEntry: entry }
      : { costChaos: 0, costPending: entry, costEntry: null };
  }

  // Gives loot that counted 0 because its league had no price for it then (the first hours of a league) the price
  // `priceOf` has now, as changeSessionLeague reads it; priced loot keeps its price. Answers null when no entry gets a
  // price, or when the run's totals came from a stash diff and cannot follow its loot.
  function priceUnpricedLoot(journal, sessionId, { priceOf, now }) {
    const current = normalizeJournal(journal);
    const session = requireSession(current, sessionId);
    if (session.status !== 'active' && session.status !== 'completed') {
      return null;
    }
    const timestamp = now.toISOString();
    let priced = 0;
    const nextLoot = (session.lootEntries || []).map((loot) => {
      if (toNumber(loot.chaosValue) > 0) {
        return loot;
      }
      const price = priceOf(loot.itemName) || null;
      const chaosValue = toNumber(price?.chaosValue);
      if (!(chaosValue > 0)) {
        return loot;
      }
      priced += 1;
      const divineValue = price?.divineValue === null || price?.divineValue === undefined ? NaN : Number(price.divineValue);
      const icon = normalizeOptionalText(price?.icon, 500);
      return {
        ...loot,
        chaosValue,
        divineValue: Number.isFinite(divineValue) && divineValue >= 0 ? divineValue : null,
        ...(icon && !loot.icon ? { icon } : {}),
        updatedAt: timestamp
      };
    });
    if (priced === 0) {
      return null;
    }
    const { session: updated, totalsFollowLoot } = retotalSession(session, nextLoot, timestamp);
    if (!totalsFollowLoot) {
      return null;
    }
    return { journal: replaceSession(current, updated), session: updated, priced };
  }

  function listSessions(journal, params = {}) {
    const limit = clampInteger(params.limit, 20, 1, 100);
    const offset = clampInteger(params.offset, 0, 0, Number.MAX_SAFE_INTEGER);
    const matching = normalizeJournal(journal).sessions
      .filter((session) => (!params.status || session.status === params.status) && matchesContext(session, params))
      .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt));

    return {
      sessions: matching.slice(offset, offset + limit).map(withoutLoot),
      total: matching.length,
      limit,
      offset
    };
  }

  function listRecentLoot(journal, params = {}) {
    const limit = clampInteger(params.limit, 10, 1, 50);
    const lootEntries = normalizeJournal(journal).sessions
      .filter((session) => matchesContext(session, params))
      .flatMap((session) => (session.lootEntries || []).map((loot) => ({
        ...loot,
        session: {
          id: session.id,
          mapName: session.mapName,
          mapTier: session.mapTier,
          mapType: session.mapType,
          status: session.status,
          poeVersion: session.poeVersion,
          league: session.league,
          startedAt: session.startedAt,
          endedAt: session.endedAt
        }
      })))
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
      .slice(0, limit);

    return {
      lootEntries,
      count: lootEntries.length,
      poeVersion: params.poeVersion || null,
      league: params.league || null
    };
  }

  // Completed sessions started in the period. "daily" starts at local midnight.
  function getPersonalStats(journal, { period = 'daily', poeVersion, league, now }) {
    const start = new Date(now);
    if (period === 'daily') {
      start.setHours(0, 0, 0, 0);
    } else {
      start.setDate(start.getDate() - (PERIOD_DAYS[period] || PERIOD_DAYS.weekly));
    }

    const sessions = normalizeJournal(journal).sessions.filter((session) => {
      const startedAtMs = Date.parse(session.startedAt);
      return session.status === 'completed'
        && startedAtMs >= start.getTime()
        && startedAtMs <= now.getTime()
        && matchesContext(session, { poeVersion, league });
    });
    // Profit and its averages cover the runs whose loot was counted; the rest would each read as a loss of the entry cost.
    const counted = sessions.filter((session) => !isUncountedRun(session));
    const totalProfit = counted.reduce((sum, session) => sum + toNumber(session.profitChaos), 0);
    const totalDuration = sessions.reduce((sum, session) => sum + toNumber(session.durationSec), 0);
    const countedDuration = counted.reduce((sum, session) => sum + toNumber(session.durationSec), 0);

    return {
      period,
      poeVersion: poeVersion || null,
      league: league || null,
      dateRange: { start: start.toISOString(), end: now.toISOString() },
      summary: {
        totalSessions: sessions.length,
        totalCost: sessions.reduce((sum, session) => sum + toNumber(session.costChaos), 0),
        totalLoot: sessions.reduce((sum, session) => sum + toNumber(session.totalLootChaos), 0),
        totalProfit,
        totalDuration,
        avgProfitPerMap: counted.length ? totalProfit / counted.length : 0,
        avgProfitPerHour: countedDuration > 0 ? totalProfit / (countedDuration / 3600) : 0
      }
    };
  }

  // What each farm type earned the player in one game and league, over every ended run whose loot was counted: the
  // runs, their total and average profit, and profit per hour over the runs that have a length. Runs without a farm
  // type are one group under null. Groups come by profit per hour, best first, then by average profit; a group with no
  // run length has no hourly figure and comes after those that have one.
  function getFarmTypeStats(journal, { poeVersion, league } = {}) {
    const groups = new Map();
    for (const session of normalizeJournal(journal).sessions) {
      if (session.status !== 'completed' || isUncountedRun(session) || !matchesContext(session, { poeVersion, league })) {
        continue;
      }
      const farmTypeId = session.farmTypeId || session.mapType || null;
      const group = groups.get(farmTypeId) || { farmTypeId, runs: 0, totalProfit: 0, totalCost: 0, timedProfit: 0, timedSec: 0, bestProfit: null };
      const profit = toNumber(session.profitChaos);
      const durationSec = toNumber(session.durationSec);
      group.runs += 1;
      group.totalProfit += profit;
      group.totalCost += toNumber(session.costChaos);
      group.bestProfit = group.bestProfit === null ? profit : Math.max(group.bestProfit, profit);
      if (durationSec > 0) {
        group.timedProfit += profit;
        group.timedSec += durationSec;
      }
      groups.set(farmTypeId, group);
    }

    const farmTypes = [...groups.values()].map((group) => ({
      farmTypeId: group.farmTypeId,
      runs: group.runs,
      totalProfit: group.totalProfit,
      avgProfit: group.totalProfit / group.runs,
      avgCost: group.totalCost / group.runs,
      bestProfit: group.bestProfit,
      profitPerHour: group.timedSec > 0 ? group.timedProfit / (group.timedSec / 3600) : null
    }));
    farmTypes.sort((left, right) => {
      if ((left.profitPerHour === null) !== (right.profitPerHour === null)) {
        return left.profitPerHour === null ? 1 : -1;
      }
      return (right.profitPerHour ?? 0) - (left.profitPerHour ?? 0) || right.avgProfit - left.avgProfit;
    });
    return { poeVersion: poeVersion || null, league: league || null, farmTypes };
  }

  return {
    MAX_COST_CHAOS,
    addLoot,
    changeSessionLeague,
    markLootUnread,
    dropUnreadCandidate,
    findUnreadCandidate,
    deleteLoot,
    endSession,
    getActiveSession,
    getFarmTypeStats,
    getPersonalStats,
    getSession,
    isUncountedRun,
    listRecentLoot,
    listSessions,
    normalizeJournal,
    normalizeLeagueName,
    priceUnpricedLoot,
    resumeSession,
    startSession,
    updateCost,
    updateLoot,
    updateSession
  };
});
