/**
 * Icon Converter
 * Turns WebP item art into PNG. poe.ninja serves Path of Exile 2 art as WebP since Conquerors of Wraeclast, and the
 * inventory reader loads art with nativeImage, which opens PNG and JPEG only.
 *
 * Chromium does the decoding, in a hidden sandboxed window with an empty page. It opens for the first icon and closes
 * once no icon has come for a while: a league's art arrives in one go and is then kept on disk.
 */

const IDLE_CLOSE_MS = 30 * 1000;
const CONVERT_TIMEOUT_MS = 15 * 1000;
const MAX_SIDE = 1024;
const PNG_DATA_URL = 'data:image/png;base64,';

// Runs in the hidden page. Base64 has no character that could end the string.
function buildConvertScript(base64) {
  return `(async () => {
    const bytes = Uint8Array.from(atob('${base64}'), (char) => char.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/webp' }));
    if (image.width > ${MAX_SIDE} || image.height > ${MAX_SIDE}) throw new Error('Icon too large');
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext('2d').drawImage(image, 0, 0);
    return canvas.toDataURL('image/png');
  })()`;
}

class IconConverter {
  /**
   * @param {Object} options
   * @param {Function} options.createWindow - () => BrowserWindow, hidden and sandboxed
   */
  constructor({ createWindow, idleCloseMs = IDLE_CLOSE_MS, timeoutMs = CONVERT_TIMEOUT_MS }) {
    this.createWindow = createWindow;
    this.idleCloseMs = idleCloseMs;
    this.timeoutMs = timeoutMs;
    // { window, ready } while the window is open.
    this.page = null;
    this.active = 0;
    this.idleTimer = null;
  }

  /**
   * The PNG of a WebP image. Rejects when it cannot be decoded.
   */
  async toPng(data) {
    clearTimeout(this.idleTimer);
    this.active += 1;
    const page = this._openPage();
    let timer = null;
    try {
      const timeout = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          // A page that stopped answering would hold every later icon too.
          this._closePage(page);
          reject(new Error('Icon conversion timed out'));
        }, this.timeoutMs);
      });
      const convert = page.ready.then(() => page.window.webContents.executeJavaScript(buildConvertScript(data.toString('base64'))));
      const dataUrl = await Promise.race([convert, timeout]);
      if (typeof dataUrl !== 'string' || !dataUrl.startsWith(PNG_DATA_URL)) {
        throw new Error('Icon conversion gave no PNG');
      }
      return Buffer.from(dataUrl.slice(PNG_DATA_URL.length), 'base64');
    } finally {
      clearTimeout(timer);
      this.active -= 1;
      if (this.active === 0) {
        this.idleTimer = setTimeout(() => this._closePage(this.page), this.idleCloseMs);
        this.idleTimer.unref?.();
      }
    }
  }

  _openPage() {
    if (!this.page || this.page.window.isDestroyed()) {
      const window = this.createWindow();
      this.page = { window, ready: window.loadURL('about:blank') };
    }
    return this.page;
  }

  _closePage(page) {
    if (!page) {
      return;
    }
    if (this.page === page) {
      this.page = null;
    }
    if (!page.window.isDestroyed()) {
      page.window.destroy();
    }
  }
}

module.exports = { IconConverter };
