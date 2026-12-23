'use strict';
const { app, BrowserWindow, ipcMain, dialog, session, powerSaveBlocker } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { StringDecoder } = require('node:string_decoder');

const PAGE = path.join(__dirname, '..', 'app', 'index.html');
const PAGE_URL = pathToFileURL(PAGE).href;
let win, watcher = null;
const stopWatch = () => { if (watcher) { clearInterval(watcher); watcher = null; } };
const trusted = (e) => win && e.sender === win.webContents;

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((wc, permission, done, d) =>
    done(permission === 'media' && (d?.requestingUrl || wc.getURL()).startsWith(PAGE_URL) && !(d?.mediaTypes || []).includes('audio')));
  win = new BrowserWindow({
    width: 1180, height: 800, minWidth: 560, minHeight: 480, backgroundColor: '#f4f1e8',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false },
  });
  win.removeMenu();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // The app must still work in practice mode if the native runtime cannot load.
  try { require('@smartspectra/node-sdk/main').bindSmartSpectraIpc(win); }
  catch (err) { console.warn('Camera sensing unavailable:', err.message); }
  win.loadFile(PAGE);
  win.on('closed', () => { stopWatch(); win = null; });
});
app.on('window-all-closed', () => app.quit());

ipcMain.handle('key', (e) => (trusted(e) ? process.env.SMARTSPECTRA_API_KEY || '' : ''));
ipcMain.handle('open-captions', async (e) => {
  if (!trusted(e)) return null;
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Captions', extensions: ['vtt', 'srt'] }] });
  if (r.canceled) return null;
  return { name: path.basename(r.filePaths[0]), text: await fs.promises.readFile(r.filePaths[0], 'utf8') };
});
ipcMain.handle('follow-file', async (e) => {
  if (!trusted(e)) return null;
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Live caption text', extensions: ['txt'] }] });
  if (r.canceled) return null;
  stopWatch();
  const file = r.filePaths[0];
  let pos = (await fs.promises.stat(file)).size, busy = false, dec = new StringDecoder('utf8');
  watcher = setInterval(async () => {
    if (busy || !win) return; busy = true;
    try {
      const { size } = await fs.promises.stat(file);
      if (size < pos) { pos = 0; dec = new StringDecoder('utf8'); }
      if (size > pos) {
        const h = await fs.promises.open(file), buf = Buffer.alloc(Math.min(size - pos, 1 << 20));
        try { const { bytesRead } = await h.read(buf, 0, buf.length, pos); pos += bytesRead; win?.webContents.send('feed', dec.write(buf.subarray(0, bytesRead))); }
        finally { await h.close(); }
      }
    } catch { /* The caption program may be replacing the file. Try again. */ } finally { busy = false; }
  }, 250);
  return { name: path.basename(file) };
});
ipcMain.handle('unfollow', (e) => { if (trusted(e)) stopWatch(); });
// A sleeping screen stops the camera in the middle of a talk.
let blocker = null;
ipcMain.handle('awake', (e, on) => {
  if (!trusted(e)) return;
  if (on && blocker === null) blocker = powerSaveBlocker.start('prevent-display-sleep');
  if (!on && blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; }
});
ipcMain.handle('save-test', async (e, r) => {
  if (!trusted(e)) return;
  await fs.promises.writeFile(path.join(__dirname, '..', 'test-result.json'), JSON.stringify(r), 'utf8');
});
ipcMain.handle('save', async (e, text) => {
  if (!trusted(e) || typeof text !== 'string') return false;
  const r = await dialog.showSaveDialog(win, { defaultPath: 'transcript.txt' });
  if (r.canceled) return false;
  await fs.promises.writeFile(r.filePath, text, 'utf8'); return true;
});
