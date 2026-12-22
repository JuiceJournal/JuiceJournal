const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const overlayHtml = fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay.html'), 'utf8');
const overlayCss = overlayHtml.slice(overlayHtml.indexOf('<style>'), overlayHtml.indexOf('</style>'));

test('overlay uses the bundled fonts and design tokens', () => {
  assert.match(overlayHtml, /<link rel="stylesheet" href="assets\/fonts\/fonts\.css">/);
  assert.match(overlayHtml, /<link rel="stylesheet" href="tokens\.css">/);
  assert.match(overlayHtml, /<script src="modules\/profitTierModel\.js"><\/script>/);
  assert.doesNotMatch(overlayCss, /"Inter"/);
  assert.deepEqual(overlayCss.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(\s*\d/g) || [], []);
});

test('overlay card follows the over-game readability rules', () => {
  // backdrop-filter does nothing over another window and costs compositing; the plate is opaque instead.
  assert.doesNotMatch(overlayCss, /backdrop-filter\s*:/);
  assert.doesNotMatch(overlayCss, /animation:[^;]*infinite/);

  const fontSizes = [...overlayCss.matchAll(/font-size:\s*([\d.]+)px/g)].map((match) => Number(match[1]));
  assert.ok(fontSizes.length > 0);
  assert.ok(Math.min(...fontSizes) >= 11, `Smallest overlay font is ${Math.min(...fontSizes)}px`);

  const targetHeights = [...overlayCss.matchAll(/min-height:\s*(\d+)px/g)].map((match) => Number(match[1]))
    .filter((height) => height !== 18);
  assert.ok(Math.min(...targetHeights) >= 28, 'Overlay click targets should be at least 28px tall');
});

function getContrastRatio(foreground, background) {
  const luminance = (hex) => {
    const [r, g, b] = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255)
      .map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

test('a selected chip shows a check mark, and a selected farm chip keeps its colour on the raised plate', () => {
  assert.match(overlayCss, /\.jj-chip\[aria-pressed="true"\]::before\s*\{[^}]*border:\s*solid currentColor/);

  const pressedFarmRule = overlayCss.match(/\.jj-chip\[data-farm-type\]\[aria-pressed="true"\]\s*\{([^}]*)\}/);
  assert.ok(pressedFarmRule, 'Expected a rule for the selected farm chip');
  assert.match(pressedFarmRule[1], /background:\s*var\(--plate-raised\)/);
  assert.match(pressedFarmRule[1], /box-shadow:\s*inset 0 0 0 2px var\(--farm-color\)/);

  const tokensCss = fs.readFileSync(path.join(__dirname, '..', 'src', 'tokens.css'), 'utf8');
  const plateRaised = tokensCss.match(/--plate-raised:\s*(#[0-9a-fA-F]{6});/)[1];
  const farmColors = [...tokensCss.matchAll(/--(farm-[a-z]+):\s*(#[0-9a-fA-F]{6});/g)];
  assert.ok(farmColors.length > 0);
  for (const [, name, color] of farmColors) {
    const ratio = getContrastRatio(color, plateRaised);
    assert.ok(ratio >= 4.5, `--${name} on --plate-raised is ${ratio.toFixed(2)}:1`);
  }
});

test('the result card and prompts slide in once, with no exit animation and none under reduced motion', () => {
  const reducedMotion = overlayCss.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([^{}]*)\{\s*animation:\s*none;\s*\}\s*\}/);
  assert.ok(reducedMotion, 'a reduced-motion block sets animation: none');
  for (const mode of ['map-result', 'start-map-prompt', 'character-prompt']) {
    const selector = `[data-overlay-mode="${mode}"][data-overlay-state="visible"]`;
    assert.ok(overlayCss.indexOf(selector) < overlayCss.indexOf('animation: jj-slide-in'), `${mode} slides in`);
    assert.ok(reducedMotion[1].includes(selector), `${mode} does not move under reduced motion`);
  }
  assert.doesNotMatch(overlayHtml, /data-overlay-exiting|jj-slide-out/);
  assert.match(overlayCss, /\.jj-btn:active:not\(:disabled\),\s*\.jj-form-btn:active:not\(:disabled\),\s*\.jj-chip:active:not\(:disabled\)\s*\{\s*transform:\s*translateY\(1px\);/);
});

test('the drop rows keep the over-game rules: 22px slot, 13px currency icon, muted count, ellipsis name', () => {
  const rule = (selector) => {
    const escaped = selector.replace(/[.[\]]/g, '\\$&');
    return overlayCss.match(new RegExp('\\n\\s*' + escaped + '\\s*\\{([^}]*)\\}'))[1];
  };
  assert.match(rule('.jj-drop'), /grid-template-columns:\s*22px minmax\(0, 1fr\) auto/);
  assert.match(rule('.jj-drop .jj-slot'), /width:\s*22px;\s*height:\s*22px/);
  assert.match(rule('.jj-mini'), /width:\s*13px;\s*height:\s*13px/);
  assert.match(rule('.jj-drop-name'), /min-width:\s*0/);
  assert.match(rule('.jj-drop-label'), /text-overflow:\s*ellipsis/);
  assert.match(rule('.jj-drop-label'), /white-space:\s*nowrap/);
  assert.match(rule('.jj-drop-qty'), /color:\s*var\(--text-muted\)/);
  assert.match(rule('.jj-drop-qty'), /flex-shrink:\s*0/, 'the count stays whole while the name gives way');
  assert.match(rule('.jj-drop-value'), /color:\s*var\(--text-bright\)/);
  assert.match(rule('.jj-drops[hidden]'), /display:\s*none/);
  assert.doesNotMatch(overlayCss.slice(overlayCss.indexOf('.jj-drops {'), overlayCss.indexOf('.jj-meta {')), /filter\s*:/, 'game art is never recoloured');
  assert.ok(overlayHtml.indexOf('modules/mapResultOverlayModel.js') > 0);
  assert.ok(overlayHtml.indexOf('modules/mapResultOverlayModel.js') < overlayHtml.indexOf('src="overlay.js"'));
});

test('game art on the result card stays 20px or smaller in the 112px window', () => {
  for (const selector of ['.jj-value-icon', '.jj-slot', '.jj-meme-icon']) {
    const rule = overlayCss.match(new RegExp(`\\n\\s*${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`))[1];
    for (const [, size] of rule.matchAll(/(?:width|height):\s*(\d+)px/g)) {
      assert.ok(Number(size) <= 20, `${selector} is ${size}px`);
    }
  }
});

test('an uncounted map result uses the warning colour', () => {
  assert.match(overlayCss, /\[data-overlay-mode="map-result"\]\[data-overlay-tone="uncounted"\]\s*\{\s*--tone:\s*var\(--gold\);\s*\}/);
});

test('the active map line wraps to two lines and the time beside it stays whole', () => {
  const rule = (selector) => overlayCss.match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`))[1];
  // A grid row is never narrower than its content unless it says so, and the time must not leave the card.
  assert.match(rule('\\.jj-secondary-row'), /min-width:\s*0;/);
  assert.match(rule('\\.jj-meta'), /flex-shrink:\s*0;/);
  const wrapped = rule('\\[data-overlay-mode="runtime"\\] \\.jj-secondary,\\s*\\[data-overlay-mode="inventory-status"\\] \\.jj-secondary');
  assert.match(wrapped, /-webkit-line-clamp:\s*2;/);
  assert.match(wrapped, /white-space:\s*normal;/);
  assert.match(wrapped, /overflow-wrap:\s*anywhere;/);
});
