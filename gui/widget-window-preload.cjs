const { contextBridge, ipcRenderer } = require('electron');

// The page of a widget window over the desktop: what it may ask of the main process, and nothing else. Every channel is scoped to
// this window; the main process takes a message only from the window it belongs to.
const scope = 'hivem1nd:widget-window:';
const post = (name, ...values) => ipcRenderer.send(scope + name, ...values);

const listen = (name, listener) => {
  if (typeof listener !== 'function') return () => {};
  const receive = (_event, message) => listener(message);
  ipcRenderer.on(scope + name, receive);
  return () => ipcRenderer.removeListener(scope + name, receive);
};

contextBridge.exposeInMainWorld('onem1ndWidgetWindow', {
  spec: () => ipcRenderer.invoke(scope + 'spec'),
  attach: () => post('attach'),
  close: () => post('close'),
  minimize: () => post('minimize'),
  restore: () => post('restore'),
  send: (text) => post('send', typeof text === 'string' ? text : ''),
  bar: (text) => post('bar', typeof text === 'string' ? text : ''),
  move: (dx, dy) => post('move', Number(dx), Number(dy)),
  resize: (width, height) => post('resize', Number(width), Number(height)),
  hit: (inside) => post('hit', inside === true),
  controlState: (change) => post('control-state', {
    id: String(change?.id ?? ''), selected: change?.selected === true, text: typeof change?.text === 'string' ? change.text : '',
  }),
  mounted: (report) => {
    if (!report || typeof report !== 'object' || Array.isArray(report)) return;
    if (!Number.isSafeInteger(report.load) || report.load < 1 || !Number.isSafeInteger(report.seq) || report.seq < 1) return;
    const mark = { load: report.load, seq: report.seq };
    if (Object.hasOwn(report, 'address')) {
      if (!Number.isSafeInteger(report.address) || report.address < 0) return;
      mark.address = report.address;
    }
    post('mounted', mark);
  },
  // The widget's right-click menu, drawn natively by the main process on this window. The answer says what the person chose.
  menu: (request) => ipcRenderer.invoke(scope + 'menu', { items: Array.isArray(request?.items) ? request.items : [], labels: request?.labels ?? {} }),
  // The app window gave this widget a new frame address: what it allowed changed.
  onFrame: (listener) => listen('frame', listener),
  onDrop: (listener) => listen('drop', listener),
});
