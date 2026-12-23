'use strict';
require('@smartspectra/node-sdk/preload');
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desk', {
  key: () => ipcRenderer.invoke('key'),
  openCaptions: () => ipcRenderer.invoke('open-captions'),
  followFile: () => ipcRenderer.invoke('follow-file'),
  unfollow: () => ipcRenderer.invoke('unfollow'),
  save: (text) => ipcRenderer.invoke('save', text),
  saveTest: (r) => ipcRenderer.invoke('save-test', r),
  awake: (on) => ipcRenderer.invoke('awake', on),
  onFeed: (cb) => ipcRenderer.on('feed', (_e, t) => cb(t)),
});
