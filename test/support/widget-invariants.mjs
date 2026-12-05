const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export const deadline = 'P12 visible at notice delivery';
export const staleAddress = "P11 mounted address or stamp differs from the record's newest";
export const missingWindow = 'P11 live detached entry has no visible window after drain';
export const repeatedShow = 'P11 repeated show without an intervening hide';

// Addresses are inert and unique per mint. Their stamps come from the envelope received by
// the page. The DOM double has no stamp attribute and a mounted acknowledgement proves no DOM state.
export function mountedAddress(document, deliveries) {
  const nodes = document?.querySelectorAll('iframe') ?? [];
  if (nodes.length !== 1) return {};
  const url = nodes[0].getAttribute('src');
  const message = deliveries.findLast(item => item.frameUrl === url);
  return { url, stamp: message?.addressAt };
}

// A ready answer belongs to one load of one token. File/grant maxima include reloads,
// even though only detach/held can name the held file. A same-site refresh need not hide.
function facts(window, { frames, liveToken, windows, tokens }) {
  const { received, file, token } = window.open;
  const newest = (messages, field) => messages.reduce((a, b) => a.at[field] > b.at[field] ? a : b);
  const told = newest(received.filter(m => 'assetId' in m), 'file');
  const address = newest(received.filter(m => m.frameUrl), 'address');
  const grant = newest(received, 'grant').at.grant;
  const { url, stamp } = mountedAddress(window.document, window.deliveries);
  const mounted = frames.get(url);
  const recordAddress = received.find(m => m.frameUrl === url && m.at.address === stamp);
  return {
    mount: Boolean(recordAddress && Number.isSafeInteger(stamp) && stamp >= 0 &&
      mounted?.entry === window.open.entry && mounted.file === file && window.assetId === file.id &&
      equal(mounted.granted, recordAddress.granted)),
    confirmedGrant: stamp >= grant,
    recordGrant: address.at.address >= grant,
    file: told.assetId === file.id && told.at.file === newest(received, 'file').at.file,
    token: token === liveToken && windows.has(window) && tokens.get(token) === window.open.owner,
    live: told.assetId != null && window.loads > 0 && received.some(m => m.count === window.loads),
  };
}

export function checkVisible(window, point, model, check) {
  if (!window.visible) return;
  const missing = Object.entries(facts(window, model)).filter(([, valid]) => !valid).map(([name]) => name);
  check(!missing.length, point + ' (' + missing.join(', ') + ')');
}

export function checkShowAfterHide(window, check) {
  check(!window.visible, repeatedShow);
}

export function isStaleShow(window) {
  const owner = window.open.entry;
  return owner.removed || window.frame?.file.id !== owner.assetId ||
    (owner.accessAssetId === owner.assetId && !equal(window.frame?.granted, owner.access?.granted));
}

export function checkStaleAfterDrain(window, owner, sawStaleShow, check) {
  if (!sawStaleShow || !window?.visible) return;
  check(owner && window.open.entry === owner && window.open.token === owner.token &&
    window.frame?.file.id === owner.assetId && equal(window.frame?.granted, owner.access?.granted),
    'P12 stale show has no current replacement after drain');
}

export function checkDetachedWindow(window, owner, current, network, host, check) {
  check(window?.visible, missingWindow);
  check(window?.frame?.file === current && window.assetId === current.id &&
    equal(window.frame.granted, network) && equal(window.frame.granted, owner.access?.granted),
    'P11 shown window is not current in file and grant');
  if (window) {
    const addresses = window.open.received.filter(message => message.frameUrl);
    const newest = addresses.reduce((a, b) => a.at.address >= b.at.address ? a : b);
    const mounted = mountedAddress(window.document, window.deliveries);
    // A spec ask resets confirmation. Read the actual record only after the last
    // visibility sample, and cross-check it with the addresses delivered to H.
    const record = host.specFor({ sender: window.webContents });
    check(mounted.url === record.frameUrl && mounted.stamp === record.addressAt &&
      record.frameUrl === newest.frameUrl && record.addressAt === newest.at.address, staleAddress);
  }
}
