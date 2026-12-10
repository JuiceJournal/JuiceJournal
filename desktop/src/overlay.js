(function initializeOverlay(root) {
  var el = {
    card: document.querySelector('[data-overlay-state]'),
    kickerLabel: document.querySelector('[data-overlay-kicker-label]'),
    note: document.querySelector('[data-overlay-note]'),
    pin: document.querySelector('[data-overlay-pin]'),
    dismiss: document.querySelector('[data-overlay-dismiss]'),
    resultNoteForm: document.querySelector('[data-overlay-result-note-form]'),
    resultNoteInput: document.querySelector('[data-overlay-result-note]'),
    resultNoteSave: document.querySelector('[data-overlay-result-note-save]'),
    primary: document.querySelector('[data-overlay-primary]'),
    drops: document.querySelector('[data-overlay-drops]'),
    secondary: document.querySelector('[data-overlay-secondary]'),
    meta: document.querySelector('[data-overlay-meta]'),
    startForm: document.querySelector('[data-overlay-start-form]'),
    startFarmTypes: document.querySelector('[data-overlay-start-farm-types]'),
    startCostNote: document.querySelector('[data-overlay-start-cost-note]'),
    startCostInput: document.querySelector('[data-overlay-start-cost-input]'),
    startCostUnits: document.querySelector('[data-overlay-start-cost-units]'),
    startNoteInput: document.querySelector('[data-overlay-start-note]'),
    startSubmit: document.querySelector('[data-overlay-start-submit]'),
    startCancel: document.querySelector('[data-overlay-start-cancel]'),
    characterForm: document.querySelector('[data-overlay-character-form]'),
    characters: document.querySelector('[data-overlay-characters]'),
    characterKeep: document.querySelector('[data-overlay-character-keep]'),
    characterMore: document.querySelector('[data-overlay-character-more]')
  };

  var lastRenderedMode = 'runtime';
  // The overlay takes the keyboard only for the cost box, so the rest of the prompt is mouse-only: the map name comes
  // from the prompt state and the farm type is picked from buttons.
  var startPromptKey = null;
  var renderedChipsKey = null;
  // The farm types picked, in click order; several are saved as one combined farm type when the map starts.
  var selectedFarmTypeIds = [];
  var startFarmTypeOptions = [];
  // The cost box starts from the selected farm type's cost; only a change is saved.
  var startCostUnit = 'chaos';
  var startCostBaseline = { text: '', unit: 'chaos' };
  var startCostError = '';
  var startCostTyping = false;
  // The note box lends the keyboard like the cost box; a note belongs to one start card and is emptied with the next.
  var startNoteTyping = false;
  // The result card's note row is open while main says so; opening it fills the box with the run's note, and a state
  // push never rewrites what is typed. The last state lets a saved note show at once.
  var resultNoteOpen = false;
  var resultNoteError = false;
  var lastState = null;
  var renderedCharactersKey = null;
  var promptedCharacterId = '';
  // The character prompt on the card, and whether its More chip was pressed.
  var shownCharacterPrompt = null;
  var charactersPromptKey = null;
  var charactersExpanded = false;
  // Main pushes state only on events, so a running map or session counts up here: one 1 Hz timer that only
  // swaps the meta text (no transition), and only while the state has a clock and the card is shown.
  var clockTimer = null;
  var clockState = null;
  var appliedLanguage = '';

  // Main sends the language with every state push, so a prompt's labels are current whenever it shows.
  function applyLanguage(language) {
    if (!language || language === appliedLanguage || typeof root.applyTranslations !== 'function') return;
    appliedLanguage = language;
    root._appState = { language: language };
    root.applyTranslations();
  }

  function setText(element, value) {
    if (element) { element.textContent = value || ''; }
  }

  // The kicker is uppercase. The app's name keeps English capitals; a translated label follows the page's language.
  function setKicker(value, english = false) {
    setText(el.kickerLabel, value);
    if (english) {
      el.kickerLabel?.setAttribute('lang', 'en');
    } else {
      el.kickerLabel?.removeAttribute('lang');
    }
  }

  // Game art for the top drops. The overlay CSP only allows local images: bundled files for the core currencies
  // (same names and same-game rule as the main window's loot rows), else the main-process icon cache as a file://
  // URL, keyed by the remote URL; '' while loading or when the icon is unavailable.
  var cachedIconSources = Object.create(null);
  // The art slots of the rows on screen that still wait for a remote icon, by icon URL. Every render starts
  // a new list, so an icon that arrives late never fills a row of an earlier result.
  var pendingDropSlots = Object.create(null);
  var LOCAL_ICON_KEYS = {
    'chaos orb': 'chaos', 'divine orb': 'divine', 'exalted orb': 'exalted', 'mirror of kalandra': 'mirror',
    'vaal orb': 'vaal', 'orb of alchemy': 'alchemy', 'orb of fusing': 'fusing', 'chromatic orb': 'chromatic',
    'orb of alteration': 'alteration', "jeweller's orb": 'jewellers', 'orb of scouring': 'scouring',
    'blessed orb': 'blessed', 'regal orb': 'regal', 'orb of regret': 'regret', "gemcutter's prism": 'gcp',
    'orb of chance': 'chance', 'orb of transmutation': 'transmute'
  };
  var POE2_ICON_FILES = {
    chaos: 'chaos.png', divine: 'divine.webp', mirror: 'mirror.png', exalted: 'exalted.png', regal: 'regal.png', transmute: 'transmute.png'
  };
  var CURRENCY_NAMES = { chaos: 'Chaos Orb', divine: 'Divine Orb', mirror: 'Mirror of Kalandra' };
  var CURRENCY_TEXT_SUFFIX = { chaos: 'c', divine: ' div', mirror: ' mirror' };
  var MEME_LABELS = { bricked: 'Bricked', pog: 'Pog', juiced: 'Juiced', mirror: 'Mirror tier' };
  var SEPARATOR = ' \u00b7 ';
  // Map results store these English fallbacks, so they are translated when shown.
  var STORED_FARM_TYPE_KEYS = { 'No farm type': 'dashboard.noFarmType', 'Unknown farm type': 'dashboard.unknownFarmType' };

  function getLocalIconPath(key, poeVersion) {
    if (!key) return '';
    if (poeVersion === 'poe2') return POE2_ICON_FILES[key] ? 'assets/currency/poe2/' + POE2_ICON_FILES[key] : '';
    return key === 'transmute' ? '' : 'assets/currency/poe1/' + key + '.png';
  }

  function getLocalItemIconPath(label, poeVersion) {
    var key = LOCAL_ICON_KEYS[String(label || '').trim().replace(/\s+/g, ' ').toLowerCase()];
    return getLocalIconPath(key, poeVersion);
  }

  // A farm id or label resolves to the data-farm-type that gives the name its league content colour.
  function getFarmTypeId(value) {
    var model = root.farmTypeModel;
    return model && typeof model.resolveFarmTypeId === 'function' ? model.resolveFarmTypeId(value) : null;
  }

  // A player's own farm type also names its palette colour and icon.
  function describeFarmType(value) {
    var model = root.farmTypeModel;
    return (model && typeof model.describeFarmType === 'function' && model.describeFarmType(value)) || {};
  }

  // A combo names its parts; the stylesheet cuts its chip into one slice per part, in that part's colour.
  function getFarmTypeParts(value) {
    var model = root.farmTypeModel;
    return (model && typeof model.getFarmTypeParts === 'function' && model.getFarmTypeParts(value)) || [];
  }

  function getFarmPartsAttr(value) {
    var parts = getFarmTypeParts(value);
    return parts.length
      ? ' data-farm-parts="' + parts.length + '"' + parts.map(function (part, index) {
        return ' data-farm-c' + (index + 1) + '="' + part.colorKey + '"';
      }).join('')
      : '';
  }

  // As many farm types as a combo takes can be picked at once. Without the farm type model nothing is combined.
  function getComboMaxParts() {
    var model = root.farmTypeModel;
    return (model && model.FARM_COMBO_MAX_PARTS) || 1;
  }

  function isComboFarmType(farmTypeId) {
    return getFarmTypeParts(farmTypeId).length > 0;
  }

  function getFarmTypeIconHTML(value) {
    var icon = describeFarmType(value).icon;
    return icon
      ? '<svg class="jj-farm-icon" width="13" height="13" aria-hidden="true"><use href="assets/icons.svg#' + icon + '"/></svg>'
      : '';
  }

  // The primary line is a name plus an optional value element, so the value can carry the profit tier colour.
  function setPrimary(name, valueElement, farmTypeId) {
    if (!el.primary) return;
    var nameSpan = document.createElement('span');
    nameSpan.className = 'jj-primary-name';
    var farmColor = farmTypeId ? describeFarmType(farmTypeId).color : '';
    if (farmTypeId) { nameSpan.setAttribute('data-farm-type', farmTypeId); }
    if (farmColor) { nameSpan.setAttribute('data-farm-color', farmColor); }
    var farmParts = farmTypeId ? getFarmTypeParts(farmTypeId) : [];
    if (farmParts.length) { nameSpan.setAttribute('data-farm-parts', String(farmParts.length)); }
    farmParts.forEach(function (part, index) { nameSpan.setAttribute('data-farm-c' + (index + 1), part.colorKey); });
    nameSpan.textContent = name || '';
    var farmIconHTML = farmTypeId ? getFarmTypeIconHTML(farmTypeId) : '';
    if (farmIconHTML) { nameSpan.insertAdjacentHTML('afterbegin', farmIconHTML); }
    el.primary.replaceChildren(nameSpan);
    if (valueElement) {
      el.primary.append(' ');
      el.primary.appendChild(valueElement);
    }
  }

  // The headline value: the signed amount in the run's currency, then that currency's bundled icon.
  function createProfitValue(chaosValue, rates, poeVersion) {
    var model = root.profitCurrencyModel;
    var span = document.createElement('span');
    span.className = 'jj-value';
    if (!model || typeof model.formatCurrencyAmount !== 'function') {
      span.textContent = formatSignedProfit(chaosValue, rates);
      return span;
    }
    var selected = model.selectProfitCurrency(chaosValue, rates || {});
    span.textContent = model.formatCurrencyAmount(selected.value, selected.type, { signed: true });
    span.appendChild(createCurrencyIcon(span, selected.type, poeVersion, 'jj-value-icon'));
    return span;
  }

  function createCurrencyIcon(span, type, poeVersion, className) {
    var icon = document.createElement('img');
    icon.className = className;
    icon.alt = CURRENCY_NAMES[type] || '';
    icon.draggable = false;
    // If the bundled image cannot load, the currency is named in text instead ("+540c", "+2.00 div").
    icon.addEventListener('error', function () {
      icon.remove();
      span.textContent += CURRENCY_TEXT_SUFFIX[type] || 'c';
    });
    icon.src = getLocalIconPath(type, poeVersion);
    return icon;
  }

  // A drop's worth: the same amount and currency icon as the headline, small.
  function createDropValue(chaosValue, rates, poeVersion) {
    var model = root.profitCurrencyModel;
    var span = document.createElement('span');
    span.className = 'jj-drop-value';
    if (!model || typeof model.formatCurrencyAmount !== 'function') {
      span.textContent = formatSignedProfit(chaosValue, rates);
      return span;
    }
    var selected = model.selectProfitCurrency(chaosValue, rates || {});
    // A drop is listed for any worth, so a tiny one reads "<0.01" rather than "0".
    span.textContent = model.formatCurrencyAmount(selected.value, selected.type, { signed: true, markTiny: true });
    span.appendChild(createCurrencyIcon(span, selected.type, poeVersion, 'jj-mini'));
    return span;
  }

  // The result meta: the tier's flask reaction and its name (big runs and losses only), then the duration.
  function setResultMeta(tier, durationText) {
    if (!el.meta) return;
    var model = root.profitTierModel;
    var meme = tier && model && typeof model.getProfitTierMeme === 'function' ? model.getProfitTierMeme(tier) : null;
    if (!meme) {
      setText(el.meta, durationText);
      return;
    }
    var icon = document.createElement('img');
    icon.className = 'jj-meme-icon';
    icon.src = 'assets/brand/reactions/' + meme + '.svg';
    icon.alt = '';
    icon.draggable = false;
    el.meta.replaceChildren(icon, MEME_LABELS[meme] + (durationText ? SEPARATOR + durationText : ''));
  }

  function setSecondary(text) {
    if (!el.secondary) return;
    el.secondary.textContent = text || '';
  }

  // Game art sits in a small slot well, as content; it is never recoloured.
  function fillSlot(slot, iconSrc) {
    var icon = document.createElement('img');
    icon.src = iconSrc;
    icon.alt = '';
    icon.draggable = false;
    slot.appendChild(icon);
  }

  function loadCachedIcon(iconUrl) {
    var api = root.electronAPI;
    if (!api || typeof api.getCachedIcon !== 'function') return;
    cachedIconSources[iconUrl] = '';
    api.getCachedIcon(iconUrl).then(function (src) {
      if (typeof src !== 'string' || src.indexOf('file:') !== 0) return;
      cachedIconSources[iconUrl] = src;
      (pendingDropSlots[iconUrl] || []).forEach(function (slot) { fillSlot(slot, src); });
      delete pendingDropSlots[iconUrl];
    }).catch(function () {});
  }

  // One row per drop: art, name with its count, worth. Names are item text, so they only ever go in as textContent.
  function setDrops(drops, rates, poeVersion) {
    pendingDropSlots = Object.create(null);
    if (!el.drops) return;
    el.drops.hidden = drops.length === 0;
    el.drops.replaceChildren.apply(el.drops, drops.map(function (drop) {
      var row = document.createElement('div');
      row.className = drop.valuable ? 'jj-drop is-valuable' : 'jj-drop';
      // Rows are drawn again with the card, so the glow goes on from where it was rather than starting over.
      if (drop.valuable) row.style.animationDelay = -(Date.now() - valuableDropSince) + 'ms';
      var slot = document.createElement('span');
      slot.className = 'jj-slot';
      var localIcon = getLocalItemIconPath(drop.label, poeVersion);
      if (localIcon) {
        fillSlot(slot, localIcon);
      } else if (drop.icon) {
        if (cachedIconSources[drop.icon]) {
          fillSlot(slot, cachedIconSources[drop.icon]);
        } else {
          (pendingDropSlots[drop.icon] = pendingDropSlots[drop.icon] || []).push(slot);
          if (!(drop.icon in cachedIconSources)) loadCachedIcon(drop.icon);
        }
      }
      var name = document.createElement('span');
      name.className = 'jj-drop-name';
      // The label gives way with an ellipsis; the count after it always stays whole.
      var label = document.createElement('span');
      label.className = 'jj-drop-label';
      label.textContent = drop.label;
      var quantity = document.createElement('span');
      quantity.className = 'jj-drop-qty';
      quantity.textContent = '\u00d7' + drop.quantity;
      name.append(label, quantity);
      row.append(slot, name, createDropValue(drop.valueDelta, rates, poeVersion));
      return row;
    }));
  }

  function escapeHTML(value) {
    return String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function normalizeFarmTypeOptions(value) {
    if (!Array.isArray(value)) return [];
    return value.map(function (entry) {
      if (!entry || typeof entry !== 'object') return null;
      var id = String(entry.id || '').trim();
      var cost = String(entry.cost || '').trim();
      var option = { id: id, label: String(entry.label || id).trim(), cost: cost };
      if (cost && typeof entry.costAmount === 'number' && isFinite(entry.costAmount)) {
        option.costAmount = entry.costAmount;
        option.costUnit = entry.costUnit === 'divine' ? 'divine' : 'chaos';
      }
      return id ? option : null;
    }).filter(Boolean);
  }

  function formatSignedProfit(value, rates) {
    var model = root.profitCurrencyModel;
    if (model && typeof model.formatProfitCurrencyText === 'function') {
      return model.formatProfitCurrencyText(value, rates || {}, { signed: true });
    }
    var rounded = Math.round(Number(value || 0));
    var prefix = rounded > 0 ? '+' : rounded < 0 ? '-' : '';
    return prefix + Math.abs(rounded) + 'c';
  }

  function formatDuration(seconds) {
    var s = Math.max(0, Number(seconds || 0) | 0);
    if (!s) return '';
    var m = (s / 60) | 0;
    var sec = s % 60;
    var minutesUnit = root.t('misc.durationMin');
    var secondsUnit = root.t('misc.durationSec');
    return m ? m + minutesUnit + ' ' + (sec < 10 ? '0' : '') + sec + secondsUnit : sec + secondsUnit;
  }

  function deriveState(input) {
    if (input && typeof input === 'object' && typeof input.visibility === 'string') return input;
    var model = root.overlayStateModel;
    if (model && typeof model.deriveOverlayState === 'function') {
      return model.deriveOverlayState(input || {});
    }
    return { visibility: 'waiting', primaryLine: root.t('overlay.waitingForGame'), secondaryLine: root.t('overlay.waitingForSession'), metaLine: '' };
  }

  /* ── Mode: Runtime / Waiting ── */
  function renderRuntimeMode(state) {
    setKicker('Juice Journal', true);
    setPrimary(state.primaryLine || root.t('overlay.waitingForGame'));
    setSecondary(state.secondaryLine || '');
    setText(el.meta, state.metaLine || '');
  }

  // The result and drops the alert last went off for, and when. The card is drawn again for a pin, a note or a language
  // change; those neither ring again nor start the glow over.
  var valuableDropKey = null;
  var valuableDropSince = 0;
  var chimeContext = null;

  // A short rising chime, made here so the overlay ships no sound file.
  function playDropChime() {
    var AudioContextClass = root.AudioContext || root.webkitAudioContext;
    if (!AudioContextClass) return;
    try {
      chimeContext = chimeContext || new AudioContextClass();
      var start = chimeContext.currentTime + 0.02;
      [880, 1318.5].forEach(function (frequency, index) {
        var tone = chimeContext.createOscillator();
        var gain = chimeContext.createGain();
        var at = start + index * 0.12;
        tone.type = 'sine';
        tone.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(0.18, at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.45);
        tone.connect(gain).connect(chimeContext.destination);
        tone.start(at);
        tone.stop(at + 0.5);
      });
    } catch (error) {
      // No sound device: the glow still marks the drop.
    }
  }

  /* ── Mode: Map Result ── */
  function renderMapResultMode(state) {
    var result = (state.mapResult && state.mapResult.result) || {};
    var rates = result.profitCurrencyRates || result.currencyRates || (state.mapResult && state.mapResult.profitCurrencyRates) || {};
    var poeVersion = result.poeVersion === 'poe2' ? 'poe2' : 'poe1';
    var overlayModel = root.mapResultOverlayModel;
    var valuableChaos = overlayModel && typeof overlayModel.getValuableDropChaos === 'function'
      ? overlayModel.getValuableDropChaos(state.dropAlertDivine, rates)
      : null;
    var drops = overlayModel && typeof overlayModel.getMapResultDrops === 'function' ? overlayModel.getMapResultDrops(result, { valuableChaos: valuableChaos }) : [];
    var valuable = drops.filter(function (drop) { return drop.valuable; });
    var itemCount = Math.max(0, parseInt(result.lootItemCount, 10) || 0);
    // A player can name a farm type anything, "constructor" included.
    var farmTypeKey = Object.prototype.hasOwnProperty.call(STORED_FARM_TYPE_KEYS, result.farmType) ? STORED_FARM_TYPE_KEYS[result.farmType] : null;
    setKicker(root.t(result.lootUncounted ? 'overlay.mapCompleteUncounted' : (valuable.length ? 'overlay.valuableDrop' : 'overlay.mapComplete')));
    if (el.card) {
      if (valuable.length) {
        el.card.setAttribute('data-valuable-drop', '');
      } else {
        el.card.removeAttribute('data-valuable-drop');
      }
    }
    var valuableKey = valuable.length ? String(result.id || '') + '|' + valuable.map(function (drop) { return drop.label; }).join('|') : null;
    if (valuableKey && valuableKey !== valuableDropKey && state.visibility !== 'hidden') {
      valuableDropKey = valuableKey;
      valuableDropSince = Date.now();
      if (state.dropAlertSound === true) playDropChime();
    }
    setPrimary(
      farmTypeKey ? root.t(farmTypeKey) : (result.farmType || root.t('overlay.completedMap')),
      result.noLoot ? null : createProfitValue(result.netProfit, rates, poeVersion),
      getFarmTypeId(result.farmTypeId || result.farmType)
    );
    setDrops(drops, rates, poeVersion);
    var lootMapCount = parseInt(result.lootMapCount, 10) || 0;
    var mapsNote = lootMapCount > 1 ? root.t('overlay.lootFromMaps', { count: lootMapCount }) : '';
    // New items the read could not name are not in the total, so the card says so.
    var unreadNote = result.lootUnread ? root.t('overlay.lootUnread') : '';
    if (drops.length) {
      // The rows carry the loot, so the left of the secondary row only says how many maps it covers.
      setSecondary([mapsNote, unreadNote].filter(Boolean).join(' · '));
    } else {
      var emptyLine = result.lootUncounted ? 'overlay.openInventoryBeforeNextMap' : (result.lootPending ? 'overlay.openInventoryForLoot' : 'overlay.noLootScanned');
      var lootLine = itemCount ? root.t(itemCount === 1 ? 'overlay.itemScanned' : 'overlay.itemsScanned', { count: itemCount }) : root.t(emptyLine);
      setSecondary([lootLine, unreadNote, mapsNote].filter(Boolean).join(' · '));
    }
    setResultMeta(getMapResultTier(state), formatDuration(result.durationSeconds));
  }

  function getMapResultTier(state) {
    var model = root.profitTierModel;
    var result = (state.mapResult && state.mapResult.result) || {};
    if (!model || typeof model.getProfitTier !== 'function' || result.profitUnavailable || result.noLoot) return '';
    var rates = result.profitCurrencyRates || result.currencyRates || (state.mapResult && state.mapResult.profitCurrencyRates) || {};
    return model.getProfitTier(result.netProfit, rates);
  }

  // The card edits a note that fits its one-line box; a longer or multi-line note written in Sessions is left alone.
  var NOTE_MAX_LENGTH = 200;

  function isOneLineNote(notes) {
    if (notes === null || notes === undefined || notes === '') return true;
    return typeof notes === 'string' && notes.length <= NOTE_MAX_LENGTH && !/[\r\n]/.test(notes);
  }

  // The Note button needs the run the card shows. The row under it is open while main says so; main also pins the card
  // and lends the keyboard then.
  function renderResultNote(state) {
    var mapResult = (state.mapResult && typeof state.mapResult === 'object') ? state.mapResult : {};
    var shown = state.mode === 'map-result' && state.visibility !== 'hidden';
    var editable = shown && typeof mapResult.sessionId === 'string' && mapResult.sessionId !== '' && isOneLineNote(mapResult.notes);
    var notes = typeof mapResult.notes === 'string' ? mapResult.notes : '';
    if (el.note) {
      el.note.hidden = !editable;
      // The button is a pencil, named Note in the page. Hovering says whether it adds a note or edits one.
      var noteLabel = root.t(notes ? 'overlay.editNote' : 'overlay.note');
      el.note.setAttribute('title', noteLabel);
      if (notes) {
        el.note.setAttribute('data-has-note', '');
      } else {
        el.note.removeAttribute('data-has-note');
      }
    }
    var open = editable && mapResult.noteOpen === true;
    if (open && !resultNoteOpen && el.resultNoteInput) {
      el.resultNoteInput.value = notes;
      el.resultNoteInput.disabled = false;
    }
    if (!open) resultNoteError = false;
    if (el.resultNoteInput) {
      if (resultNoteError) {
        el.resultNoteInput.setAttribute('data-tone', 'error');
      } else {
        el.resultNoteInput.removeAttribute('data-tone');
      }
    }
    if (el.resultNoteForm) el.resultNoteForm.hidden = !open;
    // A failed save says so where the loot line is, so the card keeps the height main gave it.
    if (resultNoteError) setSecondary(root.t('overlay.noteSaveError'));
    resultNoteOpen = open;
  }

  /* ── Mode: Inventory Status ── */
  function renderInventoryStatusMode(state) {
    setKicker(root.t('overlay.inventory'));
    setPrimary(state.primaryLine || '');
    setSecondary(state.secondaryLine || '');
    setText(el.meta, '');
  }

  /* ── Mode: First-map steps ── */
  // Main sends the step; its message is split like a status card's, first sentence on top.
  function renderCoachMode(state) {
    var coach = state.coach || {};
    var parts = root.t('coach.msg.' + coach.message).split('. ');
    setKicker(root.t('coach.kicker', { step: coach.index, total: coach.total }));
    if (el.card && el.card.style) {
      el.card.style.setProperty('--coach-progress', String(coach.total ? coach.index / coach.total : 0));
    }
    setPrimary(parts[0] + (parts.length > 1 ? '.' : ''));
    setSecondary(parts.slice(1).join('. '));
    setText(el.meta, '');
  }

  /* ── Mode: Start Map Prompt ── */
  function renderStartMapPrompt(state) {
    var prompt = (state.startMapPrompt && typeof state.startMapPrompt === 'object') ? state.startMapPrompt : {};
    setKicker(root.t('overlay.newMap'));
    setPrimary(prompt.mapName || state.primaryLine || root.t('misc.unknownMap'));
    setSecondary(state.secondaryLine || '');
    // "starts in 6s" while the prompt counts down to starting the map on its own.
    setText(el.meta, state.metaLine || '');
  }

  function renderStartMapForm(state) {
    if (!el.startForm) return;
    var showForm = state.mode === 'start-map-prompt' && state.visibility !== 'hidden';
    el.startForm.hidden = !showForm;
    if (!showForm) return;
    var prompt = (state.startMapPrompt && typeof state.startMapPrompt === 'object') ? state.startMapPrompt : {};
    var opts = normalizeFarmTypeOptions(prompt.farmTypeOptions);
    // A new prompt (entering the prompt mode, or another map entry) resets the selection to its default and takes
    // clicks again. Working on the card stops its countdown but keeps it the same prompt.
    var promptKey = String(prompt.mapName || '') + '|' + String(prompt.farmTypeId || '') + '|' + String(prompt.createdAt || prompt.expiresAt || '');
    var newPrompt = lastRenderedMode !== 'start-map-prompt' || promptKey !== startPromptKey;
    if (newPrompt) {
      startPromptKey = promptKey;
      renderedChipsKey = null;
      selectedFarmTypeIds = opts.some(function (e) { return e.id === prompt.farmTypeId; }) ? [prompt.farmTypeId] : [];
    }
    // Rebuild the buttons only when they change, so state pushes cannot swallow a click in progress.
    var noFarmType = root.t('dashboard.noFarmType');
    var chipsKey = JSON.stringify([noFarmType, opts]);
    if (el.startFarmTypes && chipsKey !== renderedChipsKey) {
      renderedChipsKey = chipsKey;
      el.startFarmTypes.innerHTML = [{ id: '', label: noFarmType }].concat(opts).map(function (e) {
        var farmTypeId = getFarmTypeId(e.id);
        var farmColor = farmTypeId ? describeFarmType(farmTypeId).color : '';
        var chip = getChipState(e.id);
        return '<button class="jj-chip" type="button" data-farm-type-id="' + escapeHTML(e.id) + '"' +
          (farmTypeId ? ' data-farm-type="' + farmTypeId + '"' : '') +
          (farmColor ? ' data-farm-color="' + farmColor + '"' : '') +
          (farmTypeId ? getFarmPartsAttr(farmTypeId) : '') +
          (chip.locked ? ' data-combo-full disabled' : '') + ' aria-pressed="' +
          (chip.picked ? 'true' : 'false') + '">' +
          (farmTypeId ? getFarmTypeIconHTML(farmTypeId) : '') + escapeHTML(e.label) +
          (e.cost ? '<span class="jj-chip-cost">' + escapeHTML(e.cost) + '</span>' : '') + '</button>';
      }).join('');
    }
    startFarmTypeOptions = opts;
    if (newPrompt) {
      fillStartCost();
      if (el.startNoteInput) el.startNoteInput.value = '';
      startNoteTyping = false;
      setStartMapPromptBusy(false);
    } else {
      renderStartCostNote();
    }
  }

  // No farm type is pressed while nothing is picked. Once a combo is full, the other plain farm types wait until one is
  // taken off; a combo stays open, as it is picked alone.
  function getChipState(farmTypeId) {
    var picked = farmTypeId ? selectedFarmTypeIds.indexOf(farmTypeId) !== -1 : !selectedFarmTypeIds.length;
    var full = getComboMaxParts() > 1 && selectedFarmTypeIds.length >= getComboMaxParts();
    return { picked: picked, locked: full && Boolean(farmTypeId) && !picked && !isComboFarmType(farmTypeId) };
  }

  function renderFarmTypeChips(busy) {
    if (!el.startFarmTypes) return;
    Array.prototype.forEach.call(el.startFarmTypes.querySelectorAll('[data-farm-type-id]'), function (button) {
      var chip = getChipState(button.getAttribute('data-farm-type-id') || '');
      button.setAttribute('aria-pressed', chip.picked ? 'true' : 'false');
      if (chip.locked) {
        button.setAttribute('data-combo-full', '');
      } else {
        button.removeAttribute('data-combo-full');
      }
      button.disabled = busy || chip.locked;
    });
  }

  function isSameFarmTypePick(farmTypeId) {
    var parts = getFarmTypeParts(farmTypeId);
    return parts.length === selectedFarmTypeIds.length && parts.every(function (part) {
      return selectedFarmTypeIds.indexOf(part.id) !== -1;
    });
  }

  // One farm type picked is its own option; several are the combo of the same parts on the card, if there is one.
  function getSelectedStartOption() {
    if (selectedFarmTypeIds.length > 1) {
      return startFarmTypeOptions.filter(function (e) { return isSameFarmTypePick(e.id); })[0] || null;
    }
    return startFarmTypeOptions.filter(function (e) { return e.id === selectedFarmTypeIds[0]; })[0] || null;
  }

  // The box shows the selected farm type's cost as typed; a cost is kept per farm type, so No farm type has none.
  // A new combo starts empty.
  function fillStartCost() {
    var selected = getSelectedStartOption();
    var hasAmount = Boolean(selected) && typeof selected.costAmount === 'number';
    startCostUnit = hasAmount && selected.costUnit === 'divine' ? 'divine' : 'chaos';
    startCostBaseline = { text: hasAmount ? String(selected.costAmount) : '', unit: startCostUnit };
    startCostError = '';
    if (el.startCostInput) {
      el.startCostInput.value = startCostBaseline.text;
      el.startCostInput.disabled = !selectedFarmTypeIds.length;
    }
    renderStartCostUnits();
    renderStartCostNote();
  }

  function renderStartCostUnits() {
    if (!el.startCostUnits) return;
    var noFarmType = !selectedFarmTypeIds.length;
    Array.prototype.forEach.call(el.startCostUnits.querySelectorAll('[data-cost-unit]'), function (button) {
      button.setAttribute('aria-pressed', button.getAttribute('data-cost-unit') === startCostUnit ? 'true' : 'false');
      button.disabled = noFarmType;
    });
  }

  // One line under the box: an error, the keys while typing, or what is missing.
  function renderStartCostNote() {
    if (!el.startCostNote) return;
    var selected = getSelectedStartOption();
    var key = startCostError
      || (!selectedFarmTypeIds.length ? 'overlay.entryCostPickFarmType' : '')
      || (startCostTyping ? 'overlay.entryCostKeys' : '')
      || (selectedFarmTypeIds.length > 1 ? 'overlay.comboSaveNote' : '')
      || (selected && selected.cost ? '' : 'overlay.noEntryCost');
    el.startCostNote.hidden = !key;
    el.startCostNote.textContent = key ? root.t(key) : '';
    el.startCostNote.setAttribute('data-tone', startCostError ? 'error' : 'hint');
  }

  // The same rule as the Dashboard field: empty is 0, a comma is a decimal point, and 10000 is the most.
  function parseStartCost(text) {
    var value = String(text || '').trim().replace(',', '.');
    if (!value) return 0;
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) return null;
    var amount = Number(value);
    return amount <= 10000 ? amount : null;
  }

  function engageStartMapPrompt(keyboard) {
    if (typeof root.electronAPI === 'undefined' || typeof root.electronAPI.engageStartMapPromptOverlay !== 'function') {
      return Promise.resolve(false);
    }
    return root.electronAPI.engageStartMapPromptOverlay({ keyboard: Boolean(keyboard) });
  }

  // The keyboard goes to the cost box or the note box only while it is wanted there.
  function focusStartInput(input) {
    engageStartMapPrompt(true).then(function (engaged) {
      if (engaged && input && !input.disabled) input.focus();
    });
  }

  // A click adds a plain farm type or takes it off again; the only one picked stays, so No farm type takes it off.
  // A combo is picked alone and gives way to the next farm type clicked.
  function getNextFarmTypePick(current, farmTypeId) {
    if (!farmTypeId) return [];
    if (getComboMaxParts() < 2 || isComboFarmType(farmTypeId) || current.some(isComboFarmType)) return [farmTypeId];
    if (current.indexOf(farmTypeId) !== -1) {
      return current.length > 1 ? current.filter(function (id) { return id !== farmTypeId; }) : current;
    }
    return current.length < getComboMaxParts() ? current.concat([farmTypeId]) : current;
  }

  function selectFarmType(farmTypeId) {
    var next = getNextFarmTypePick(selectedFarmTypeIds, farmTypeId);
    // The same pick keeps what was typed for it.
    if (next.join('\n') === selectedFarmTypeIds.join('\n')) return;
    selectedFarmTypeIds = next;
    renderFarmTypeChips(false);
    fillStartCost();
  }

  /* ── Mode: Character Prompt ── */
  function renderCharacterPrompt(state) {
    setKicker(root.t('dashboard.playingAs'));
    setPrimary(state.primaryLine || '');
    setSecondary(state.secondaryLine || '');
    setText(el.meta, state.metaLine || '');
  }

  function renderCharacterForm(state) {
    if (!el.characterForm) return;
    var prompt = state.mode === 'character-prompt' && state.visibility !== 'hidden' ? state.characterPrompt : null;
    el.characterForm.hidden = !prompt;
    shownCharacterPrompt = prompt;
    if (!prompt) {
      renderedCharactersKey = null;
      charactersPromptKey = null;
      return;
    }
    promptedCharacterId = prompt.selectedId || '';
    // A new prompt starts with its first chips again.
    var promptKey = JSON.stringify([prompt.selectedId, prompt.characters, prompt.shownCount]);
    if (promptKey !== charactersPromptKey) {
      charactersPromptKey = promptKey;
      charactersExpanded = false;
    }
    drawCharacterChips(prompt, promptKey);
  }

  function drawCharacterChips(prompt, promptKey) {
    // Same rule as the farm type chips: rebuild only on change so a state push cannot swallow a click.
    var charactersKey = JSON.stringify([promptKey, charactersExpanded]);
    if (el.characters && charactersKey !== renderedCharactersKey) {
      renderedCharactersKey = charactersKey;
      var characters = prompt.characters || [];
      var shown = charactersExpanded ? characters : characters.slice(0, prompt.shownCount);
      el.characters.innerHTML = shown.map(function (c) {
        return '<button class="jj-chip" type="button" data-character-id="' + escapeHTML(c.id) + '" aria-pressed="' +
          (c.id === prompt.selectedId ? 'true' : 'false') + '">' + escapeHTML(c.name) + (c.level ? ' ' + c.level : '') +
          (c.league ? '<span class="jj-chip-league">· ' + escapeHTML(c.league) + '</span>' : '') + '</button>';
      }).join('');
      if (el.characterMore) el.characterMore.hidden = shown.length >= characters.length;
    }
  }

  // More shows the whole list in the same card; it scrolls inside the chips.
  function showAllCharacters() {
    if (!shownCharacterPrompt) return;
    charactersExpanded = true;
    drawCharacterChips(shownCharacterPrompt, charactersPromptKey);
  }

  function chooseCharacter(characterId) {
    if (!characterId || typeof root.electronAPI === 'undefined' || typeof root.electronAPI.chooseCharacterPromptOverlay !== 'function') return;
    root.electronAPI.chooseCharacterPromptOverlay({ characterId: characterId });
  }

  function tickClock() {
    var model = root.overlayStateModel;
    if (clockState && model && typeof model.formatOverlayClock === 'function') {
      setText(el.meta, model.formatOverlayClock(clockState, Date.now(), appliedLanguage));
    }
    // At 0 the app starts the map itself, so a click then would be lost: the card stops taking them.
    if (clockState && clockState.action === 'start' && clockState.expiresAt <= Date.now()) {
      setStartMapPromptBusy(true);
    }
  }

  function syncClock(state, visibility) {
    clockState = visibility !== 'hidden' && state.clock && typeof state.clock === 'object' ? state.clock : null;
    if (clockState && !clockTimer) {
      clockTimer = setInterval(tickClock, 1000);
    } else if (!clockState && clockTimer) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
  }

  /* ── Main render ── */
  function renderState(input) {
    if (input && root.farmTypeModel && typeof root.farmTypeModel.setCustomFarmTypes === 'function') {
      root.farmTypeModel.setCustomFarmTypes(input.customFarmTypes);
    }
    var state = deriveState(input);
    lastState = state;
    applyLanguage(state.language);
    var visibility = state.visibility || 'waiting';
    var mode = state.mode || 'runtime';
    var tone = (state.mapResult && state.mapResult.tone) || state.tone || 'neutral';
    // A map that could not be counted has no profit tone; the warning colour says so.
    if (mode === 'map-result' && state.mapResult && state.mapResult.result && state.mapResult.result.lootUncounted) {
      tone = 'uncounted';
    }

    if (el.card) {
      el.card.dataset.overlayState = visibility;
      el.card.dataset.overlayMode = mode;
      el.card.dataset.overlayTone = tone;
      var profitTier = mode === 'map-result' ? getMapResultTier(state) : '';
      if (profitTier) {
        el.card.dataset.profitTier = profitTier;
      } else {
        delete el.card.dataset.profitTier;
      }
      el.card.hidden = visibility === 'hidden';
    }

    if (mode !== 'map-result') {
      setDrops([]);
      if (el.card) el.card.removeAttribute('data-valuable-drop');
    }
    if (mode === 'map-result') {
      renderMapResultMode(state);
    } else if (mode === 'start-map-prompt') {
      renderStartMapPrompt(state);
    } else if (mode === 'character-prompt') {
      renderCharacterPrompt(state);
    } else if (mode === 'inventory-status') {
      renderInventoryStatusMode(state);
    } else if (mode === 'coach') {
      renderCoachMode(state);
    } else {
      renderRuntimeMode(state);
    }

    renderStartMapForm(state);
    renderCharacterForm(state);
    renderResultNote(state);
    syncClock(state, visibility);

    if (el.pin) {
      var showPin = mode === 'map-result' && visibility !== 'hidden';
      var pinned = showPin && Boolean(state.mapResult && state.mapResult.pinned);
      el.pin.hidden = !showPin;
      el.pin.setAttribute('aria-pressed', pinned ? 'true' : 'false');
      // The label says it too, so the pinned state is not shown by colour alone.
      setText(el.pin, root.t(pinned ? 'overlay.pinned' : 'overlay.pin'));
      if (el.dismiss) el.dismiss.hidden = !showPin;
    }

    lastRenderedMode = mode;
  }

  /* ── IPC helpers ── */
  // A changed cost goes with the farm type; an unreadable one keeps the card up and says why. Several farm types go
  // as their ids, for main to find or make their combo.
  function getStartMapPromptPayload() {
    var payload = selectedFarmTypeIds.length > 1
      ? { farmTypeIds: selectedFarmTypeIds.slice() }
      : { farmTypeId: selectedFarmTypeIds[0] || null };
    // The note goes with the map even when no farm type is picked; main trims it and drops an empty one.
    var note = el.startNoteInput ? String(el.startNoteInput.value || '').trim() : '';
    if (note) payload.note = note;
    if (!el.startCostInput || !selectedFarmTypeIds.length) return payload;
    var text = String(el.startCostInput.value || '').trim();
    if (text === startCostBaseline.text && startCostUnit === startCostBaseline.unit) return payload;
    var amount = parseStartCost(text);
    if (amount === null) {
      startCostError = 'dashboard.entryCostInvalid';
      renderStartCostNote();
      return null;
    }
    payload.cost = { amount: amount, unit: startCostUnit };
    return payload;
  }

  function setStartMapPromptBusy(busy) {
    renderFarmTypeChips(busy);
    [el.startSubmit, el.startCancel].filter(Boolean).forEach(function (e) { e.disabled = busy; });
    var units = el.startCostUnits ? Array.prototype.slice.call(el.startCostUnits.querySelectorAll('button')) : [];
    var noFarmType = !selectedFarmTypeIds.length;
    units.concat([el.startCostInput]).filter(Boolean).forEach(function (e) { e.disabled = busy || noFarmType; });
    if (el.startNoteInput) el.startNoteInput.disabled = busy;
  }

  /* ── Event bindings ── */
  if (el.pin) {
    el.pin.addEventListener('click', function () {
      if (typeof root.electronAPI === 'undefined' || typeof root.electronAPI.toggleMapResultOverlayPin !== 'function') return;
      el.pin.disabled = true;
      root.electronAPI.toggleMapResultOverlayPin().finally(function () { el.pin.disabled = false; });
    });
  }

  if (el.dismiss) {
    el.dismiss.addEventListener('click', function () {
      if (typeof root.electronAPI === 'undefined' || typeof root.electronAPI.dismissMapResultOverlay !== 'function') return;
      el.dismiss.disabled = true;
      root.electronAPI.dismissMapResultOverlay().finally(function () { el.dismiss.disabled = false; });
    });
  }

  // Note opens the row under the card's lines. Main pins the card so it stays while the player types, and lends the
  // keyboard; the row itself opens from the state main pushes.
  if (el.note) {
    el.note.addEventListener('click', function () {
      if (typeof root.electronAPI === 'undefined' || typeof root.electronAPI.engageMapResultOverlayNote !== 'function') return;
      root.electronAPI.engageMapResultOverlayNote().then(function (engaged) {
        if (engaged && el.resultNoteInput && !el.resultNoteInput.disabled) el.resultNoteInput.focus();
      });
    });
  }

  if (el.resultNoteForm) {
    el.resultNoteForm.addEventListener('submit', function (event) {
      event.preventDefault();
      if (typeof root.electronAPI === 'undefined' || typeof root.electronAPI.saveMapResultOverlayNote !== 'function') return;
      var input = el.resultNoteInput;
      var setBusy = function (busy) {
        if (input) input.disabled = busy;
        if (el.resultNoteSave) el.resultNoteSave.disabled = busy;
      };
      setBusy(true);
      // The box stays open, still holding what was typed.
      var fail = function () {
        setBusy(false);
        resultNoteError = true;
        if (lastState) renderState(lastState);
        if (input) input.focus();
      };
      root.electronAPI.saveMapResultOverlayNote({ note: input ? String(input.value || '') : '' }).then(function (result) {
        if (!result || result.ok !== true) {
          fail();
          return;
        }
        setBusy(false);
        resultNoteError = false;
        // Main closes the row and pushes the new note; this shows it without waiting for that push.
        if (lastState && lastState.mapResult) {
          renderState(Object.assign({}, lastState, { mapResult: Object.assign({}, lastState.mapResult, { notes: result.notes || null, noteOpen: false }) }));
        }
      }, fail);
    });
  }

  // Esc closes the row without saving and gives the keyboard back to the game.
  if (el.resultNoteInput) {
    el.resultNoteInput.addEventListener('input', function () {
      if (!resultNoteError) return;
      resultNoteError = false;
      if (lastState) renderState(lastState);
    });
    el.resultNoteInput.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      el.resultNoteInput.blur();
      if (typeof root.electronAPI !== 'undefined' && typeof root.electronAPI.releaseMapResultOverlayNote === 'function') {
        root.electronAPI.releaseMapResultOverlayNote();
      }
    });
  }

  if (el.startFarmTypes) {
    el.startFarmTypes.addEventListener('click', function (event) {
      var button = event.target && event.target.closest ? event.target.closest('[data-farm-type-id]') : null;
      if (!button) return;
      selectFarmType(button.getAttribute('data-farm-type-id') || '');
      engageStartMapPrompt(false);
    });
  }

  if (el.startCostInput) {
    el.startCostInput.addEventListener('mousedown', function () { focusStartInput(el.startCostInput); });
    el.startCostInput.addEventListener('focus', function () {
      startCostTyping = true;
      renderStartCostNote();
    });
    el.startCostInput.addEventListener('blur', function () {
      startCostTyping = false;
      renderStartCostNote();
    });
    el.startCostInput.addEventListener('input', function () {
      if (!startCostError) return;
      startCostError = '';
      renderStartCostNote();
    });
    // Enter submits the form; Esc gives the keyboard back to the game and leaves the card waiting.
    el.startCostInput.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      el.startCostInput.blur();
      if (typeof root.electronAPI !== 'undefined' && typeof root.electronAPI.releaseStartMapPromptKeyboard === 'function') {
        root.electronAPI.releaseStartMapPromptKeyboard();
      }
    });
  }

  if (el.startCostUnits) {
    // A unit click leaves the keyboard where it is. Taken from the game, the keys of the next fight would be typed
    // into the box and Enter would start the map with them as its cost. Pressing a unit does not move the focus, so a
    // box the player is typing in keeps it.
    el.startCostUnits.addEventListener('mousedown', function (event) {
      event.preventDefault();
    });
    el.startCostUnits.addEventListener('click', function (event) {
      var button = event.target && event.target.closest ? event.target.closest('[data-cost-unit]') : null;
      if (!button || button.disabled) return;
      startCostUnit = button.getAttribute('data-cost-unit') === 'divine' ? 'divine' : 'chaos';
      renderStartCostUnits();
      // The box already holds the card while the player types in it, and asking main would end the typing.
      if (!startCostTyping && !startNoteTyping) engageStartMapPrompt(false);
    });
  }

  // Enter in the note box submits the form, as in the cost box; Esc gives the keyboard back to the game.
  if (el.startNoteInput) {
    el.startNoteInput.addEventListener('mousedown', function () { focusStartInput(el.startNoteInput); });
    el.startNoteInput.addEventListener('focus', function () { startNoteTyping = true; });
    el.startNoteInput.addEventListener('blur', function () { startNoteTyping = false; });
    el.startNoteInput.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      el.startNoteInput.blur();
      if (typeof root.electronAPI !== 'undefined' && typeof root.electronAPI.releaseStartMapPromptKeyboard === 'function') {
        root.electronAPI.releaseStartMapPromptKeyboard();
      }
    });
  }

  if (el.startForm) {
    el.startForm.addEventListener('submit', function (event) {
      event.preventDefault();
      if (typeof root.electronAPI === 'undefined' || typeof root.electronAPI.confirmStartMapPromptOverlay !== 'function') return;
      var payload = getStartMapPromptPayload();
      if (!payload) return;
      setStartMapPromptBusy(true);
      root.electronAPI.confirmStartMapPromptOverlay(payload).then(function (result) {
        setStartMapPromptBusy(false);
        if (result && result.ok === false && result.combo) {
          startCostError = result.error === 'LIMIT_REACHED' ? 'overlay.comboLimitReached' : 'overlay.comboSaveError';
          renderStartCostNote();
        } else if (result && result.ok === false) {
          startCostError = 'dashboard.entryCostSaveError';
          renderStartCostNote();
          // The box still has the keyboard, so the player can fix the amount.
          if (el.startCostInput && !el.startCostInput.disabled) el.startCostInput.focus();
        }
      }, function () { setStartMapPromptBusy(false); });
    });
  }

  if (el.startCancel) {
    el.startCancel.addEventListener('click', function () {
      if (typeof root.electronAPI === 'undefined' || typeof root.electronAPI.cancelStartMapPromptOverlay !== 'function') return;
      setStartMapPromptBusy(true);
      root.electronAPI.cancelStartMapPromptOverlay().finally(function () { setStartMapPromptBusy(false); });
    });
  }

  if (el.characterMore) {
    el.characterMore.addEventListener('click', showAllCharacters);
  }

  if (el.characters) {
    el.characters.addEventListener('click', function (event) {
      var button = event.target && event.target.closest ? event.target.closest('[data-character-id]') : null;
      if (button) chooseCharacter(button.getAttribute('data-character-id'));
    });
  }

  if (el.characterKeep) {
    el.characterKeep.addEventListener('click', function () {
      chooseCharacter(promptedCharacterId);
    });
  }

  /* ── Public API ── */
  root.JuiceOverlay = { renderState: renderState };

  if (root.electronAPI && typeof root.electronAPI.onOverlayState === 'function') {
    root.electronAPI.onOverlayState(renderState);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { renderState(root.__JUICE_OVERLAY_INITIAL_STATE__ || null); }, { once: true });
  } else {
    renderState(root.__JUICE_OVERLAY_INITIAL_STATE__ || null);
  }
})(window);
