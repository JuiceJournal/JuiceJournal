const test = require('node:test');
const assert = require('node:assert/strict');

const { IconConverter } = require('../src/modules/iconConverter');

const PNG = Buffer.from('a png');

function createWindows(executeJavaScript) {
  const windows = [];
  const createWindow = () => {
    const window = {
      destroyed: false,
      loaded: [],
      scripts: [],
      loadURL: async (url) => { window.loaded.push(url); },
      isDestroyed: () => window.destroyed,
      destroy: () => { window.destroyed = true; },
      webContents: {
        executeJavaScript: (script) => {
          window.scripts.push(script);
          return executeJavaScript(windows.length);
        }
      }
    };
    windows.push(window);
    return window;
  };
  return { windows, createWindow };
}

const answerPng = async () => `data:image/png;base64,${PNG.toString('base64')}`;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('icons that arrive together share one empty hidden page, which closes when no more come', async () => {
  const { windows, createWindow } = createWindows(answerPng);
  const converter = new IconConverter({ createWindow, idleCloseMs: 20 });

  const results = await Promise.all([converter.toPng(Buffer.from('one')), converter.toPng(Buffer.from('two'))]);

  assert.deepEqual(results, [PNG, PNG]);
  assert.equal(windows.length, 1);
  assert.deepEqual(windows[0].loaded, ['about:blank']);
  assert.ok(windows[0].scripts[0].includes(Buffer.from('one').toString('base64')));
  assert.equal(windows[0].destroyed, false);
  await wait(60);
  assert.equal(windows[0].destroyed, true);

  assert.deepEqual(await converter.toPng(Buffer.from('three')), PNG);
  assert.equal(windows.length, 2);
  await wait(60);
});

test('an icon that does not decode is refused, and the page stays for the next one', async () => {
  let calls = 0;
  const { windows, createWindow } = createWindows(async () => {
    calls += 1;
    if (calls === 1) throw new Error('The source image could not be decoded.');
    return calls === 2 ? 'data:,' : answerPng();
  });
  const converter = new IconConverter({ createWindow, idleCloseMs: 5 });

  await assert.rejects(converter.toPng(Buffer.from('broken')), /could not be decoded/);
  await assert.rejects(converter.toPng(Buffer.from('empty')), /gave no PNG/);
  assert.deepEqual(await converter.toPng(Buffer.from('fine')), PNG);
  assert.equal(windows.length, 1);
  await wait(30);
});

test('a page that stops answering is closed, and the next icon gets a new one', async () => {
  const { windows, createWindow } = createWindows((count) => (count === 1 ? new Promise(() => {}) : answerPng()));
  const converter = new IconConverter({ createWindow, idleCloseMs: 5, timeoutMs: 20 });

  await assert.rejects(converter.toPng(Buffer.from('stuck')), /timed out/);
  assert.equal(windows[0].destroyed, true);
  assert.deepEqual(await converter.toPng(Buffer.from('next')), PNG);
  assert.equal(windows.length, 2);
  await wait(30);
});
