const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("hivem1nd", { // Compatibility: retain the installed renderer bridge and IPC channel identity.
  browseFolder: () => ipcRenderer.invoke("hivem1nd:browse-folder"), // Compatibility: retain the installed renderer bridge and IPC channel identity.
  serviceStatus: () => ipcRenderer.invoke('hivem1nd:service-status'), // Compatibility: retain the installed renderer bridge and IPC channel identity.
  recoverService: () => ipcRenderer.invoke('hivem1nd:recover-service'), // Compatibility: retain the installed renderer bridge and IPC channel identity.
  embeddedUpdate: (state) => ipcRenderer.invoke('hivem1nd:embedded-update', state),
  notify: (notice) => ipcRenderer.invoke('hivem1nd:notify', notice),
  setBadge: (count) => ipcRenderer.invoke('hivem1nd:set-badge', count),
  setTray: (counts) => ipcRenderer.invoke('hivem1nd:set-tray', counts),
  openFolder: (folder) => ipcRenderer.invoke('hivem1nd:open-folder', folder),
  folderIsEmpty: (folder) => ipcRenderer.invoke('hivem1nd:folder-is-empty', folder),
  onNoticeOpen: (listener) => {
    if (typeof listener !== 'function') return () => {};
    const receive = (_event, target) => listener(target);
    ipcRenderer.on('hivem1nd:notice-open', receive);
    return () => ipcRenderer.removeListener('hivem1nd:notice-open', receive);
  },
  embeddedEvent: (event) => ipcRenderer.send('hivem1nd:embedded-event', event),
  onEmbeddedStatus: (listener) => {
    if (typeof listener !== 'function') return () => {};
    const receive = (_event, status) => listener(status);
    ipcRenderer.on('hivem1nd:embedded-status', receive);
    return () => ipcRenderer.removeListener('hivem1nd:embedded-status', receive);
  },
  widgets: {
    detach: (spec) => ipcRenderer.invoke('hivem1nd:widget-detach', spec),
    attach: (id, token) => ipcRenderer.invoke('hivem1nd:widget-attach', id, ...(token === undefined ? [] : [token])),
    close: (id, token) => ipcRenderer.invoke('hivem1nd:widget-close', id, ...(token === undefined ? [] : [token])),
    save: (request) => ipcRenderer.invoke('hivem1nd:widget-save', request),
    reveal: (id) => ipcRenderer.invoke('hivem1nd:widget-reveal', id),
    reload: (request) => ipcRenderer.invoke('hivem1nd:widget-reload', request),
    held: (notice) => ipcRenderer.send('hivem1nd:widget-held', notice),
    onEvent: (listener) => {
      if (typeof listener !== 'function') return () => {};
      const receive = (_event, message) => listener(message);
      ipcRenderer.on('hivem1nd:widget-event', receive);
      return () => ipcRenderer.removeListener('hivem1nd:widget-event', receive);
    },
  },
});
