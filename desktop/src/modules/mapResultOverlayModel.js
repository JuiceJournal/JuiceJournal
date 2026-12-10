(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
    return;
  }

  root.mapResultOverlayModel = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function createMapResultOverlayModel() {
  function createHiddenState() {
    return {
      visible: false,
      pinned: false,
      result: null,
      tone: 'neutral'
    };
  }

  function normalizeTone(value) {
    return value === 'positive' || value === 'negative' || value === 'neutral'
      ? value
      : 'neutral';
  }

  function deriveMapResultOverlayState({
    overlayEnabled = false,
    completedResult = null,
    currentOverlayState = {},
    now = Date.now(),
    durationMs = 10_000
  } = {}) {
    if (overlayEnabled !== true) {
      return createHiddenState();
    }

    if (completedResult) {
      return {
        visible: true,
        pinned: false,
        result: completedResult,
        tone: normalizeTone(completedResult.profitState),
        dismissAt: now + durationMs
      };
    }

    if (currentOverlayState?.pinned && currentOverlayState?.result) {
      return {
        ...currentOverlayState,
        visible: true,
        tone: normalizeTone(currentOverlayState.tone || currentOverlayState.result?.profitState)
      };
    }

    if (currentOverlayState?.dismissAt && now < currentOverlayState.dismissAt && currentOverlayState?.result) {
      return {
        ...currentOverlayState,
        visible: true,
        pinned: false,
        tone: normalizeTone(currentOverlayState.tone || currentOverlayState.result?.profitState)
      };
    }

    return createHiddenState();
  }

  const MAX_DROPS = 3;
  const BASE_CARD_HEIGHT = 112;
  // Measured in the overlay: the list adds 4px of gap, 22px per row and 3px between rows. The window is clickable while
  // the card shows, so it grows by exactly that and leaves no extra transparent strip over the game.
  const DROP_LIST_GAP = 4;
  const DROP_ROW_HEIGHT = 22;
  const DROP_ROW_GAP = 3;
  // The note row under the card's lines, while its box is open: 4px of gap and a 28px row (input and Save button).
  const NOTE_ROW_GAP = 4;
  const NOTE_ROW_HEIGHT = 28;

  // The valuable drop alert's choices in Settings, in Divine Orbs a single item must be worth; 0 turns it off.
  const DROP_ALERT_DIVINE_OPTIONS = Object.freeze([0, 0.5, 1, 2, 5, 10]);
  const DEFAULT_DROP_ALERT_DIVINE = 1;

  // A stored threshold that is not one of the choices (none saved yet, or a hand-edited file) is the default.
  function normalizeDropAlertDivine(value) {
    const threshold = Number(value);
    return value !== null && value !== '' && DROP_ALERT_DIVINE_OPTIONS.includes(threshold) ? threshold : DEFAULT_DROP_ALERT_DIVINE;
  }

  // The least one item must be worth, in chaos, to be a valuable drop: the threshold at the run's own Divine rate. Without
  // a threshold or a Divine rate no drop is called valuable.
  function getValuableDropChaos(thresholdDivine, rates) {
    const threshold = Number(thresholdDivine);
    const divineChaos = Number(rates?.divineChaos);
    return threshold > 0 && divineChaos > 0 ? threshold * divineChaos : null;
  }

  // The drops the card lists: the first few top outputs that have a name and are worth something. A drop is valuable
  // when one of its items is worth valuableChaos or more, so a big stack of cheap currency never is.
  function getMapResultDrops(result, { valuableChaos = null } = {}) {
    const outputs = Array.isArray(result?.topOutputs) ? result.topOutputs : [];
    return outputs
      .filter((output) => output && typeof output.label === 'string' && output.label.trim() && Number(output.valueDelta) > 0)
      .slice(0, MAX_DROPS)
      .map((output) => {
        const quantity = Math.max(1, Math.floor(Number(output.quantityDelta)) || 1);
        const valueDelta = Number(output.valueDelta);
        return {
          label: output.label,
          quantity,
          valueDelta,
          icon: typeof output.icon === 'string' ? output.icon : '',
          valuable: valuableChaos > 0 && valueDelta / quantity >= valuableChaos
        };
      });
  }

  // The overlay window grows by one row per listed drop, and by the note row while the note box is open.
  function getMapResultCardHeight(result, { noteOpen = false } = {}) {
    const rows = getMapResultDrops(result).length;
    const dropsHeight = rows === 0
      ? 0
      : DROP_LIST_GAP + DROP_ROW_HEIGHT * rows + DROP_ROW_GAP * (rows - 1);
    return BASE_CARD_HEIGHT + dropsHeight + (noteOpen ? NOTE_ROW_GAP + NOTE_ROW_HEIGHT : 0);
  }

  return {
    DROP_ALERT_DIVINE_OPTIONS,
    DEFAULT_DROP_ALERT_DIVINE,
    deriveMapResultOverlayState,
    getMapResultDrops,
    getValuableDropChaos,
    normalizeDropAlertDivine,
    getMapResultCardHeight
  };
});
