// The picture of a board (decision 21, board 4-07c): when an agent answers with a board, the person sees its first screen, and the card of the
// board under it. The screen is drawn by the repository's own format-4 renderer (`renderScreen` of features/blueprint/review/sketch-format.mjs,
// the one the review uses) into an SVG, and the hidden Edge of agent-browser.mjs turns that SVG into a PNG. It needs only the service: no window.
// Without Edge, or when the drawing fails, the card shows without a picture and nothing else fails.
import path from 'node:path';
import { renderScreen } from '../../features/blueprint/review/sketch-format.mjs';
import { AgentBrowser } from './agent-browser.mjs';

export const PICTURE_MAX_SIDE = 1600;
export const PICTURES_PER_MESSAGE = 3;
const SVG_MAX_BYTES = 8_000_000;
const ASSET_MAX_BYTES = 5_000_000;
const MIME = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

// The screen a board opens on: the first of its first page, else its first screen.
export function firstScreen(document) {
  const screens = Array.isArray(document?.screens) ? document.screens : [];
  const first = document?.pages?.[0]?.order?.[0];
  return screens.find(screen => screen.id === first) ?? screens[0] ?? null;
}

const num = value => String(Math.round(value * 100) / 100);

// The SVG of a screen, with the pictures it uses inlined (`readAsset(name)` gives their bytes or null; a missing one leaves its box empty),
// and the size it is drawn at. `scale` shrinks a screen larger than PICTURE_MAX_SIDE.
export async function screenSvg(screen, { readAsset = async () => null } = {}) {
  const drawn = renderScreen(screen, { assets: 'asset:' });
  let missing = 0;
  const names = [...new Set([...drawn.svg.matchAll(/href="asset:\/([A-Za-z0-9._-]+)"/g)].map(match => match[1]))];
  const inlined = new Map();
  for (const name of names) {
    const type = MIME[name.split('.').at(-1)];
    let bytes = null;
    try { bytes = type ? await readAsset(name) : null; } catch { bytes = null; }
    if (bytes && bytes.length <= ASSET_MAX_BYTES) inlined.set(name, `data:${type};base64,${Buffer.from(bytes).toString('base64')}`);
    else missing += 1;
  }
  let body = drawn.svg;
  // A picture that could not be read is left out: its box stays empty.
  body = body.replace(/<image href="asset:\/([A-Za-z0-9._-]+)"[^>]*\/>/g, (whole, name) => inlined.has(name) ? whole.replace(`asset:/${name}`, inlined.get(name)) : '');
  const scale = Math.min(1, PICTURE_MAX_SIDE / Math.max(screen.w, screen.h));
  const width = Math.max(1, Math.round(screen.w * scale)), height = Math.max(1, Math.round(screen.h * scale));
  // The classes of the page's own style: the invisible hit areas of the editor draw nothing.
  const style = '.sk-hit{fill:transparent}.sk-grab{fill:none;stroke:transparent}.sk-text{font-family:"Segoe UI",Arial,sans-serif}';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${num(screen.w)} ${num(screen.h)}"><style>${style}</style>${body}</svg>`;
  return { svg, width, height, missing };
}

// The PNG of a board's first screen, or null. `document` is the board's format-4 document; `readAsset(name)` reads a picture from the board's own
// asset folder; `browser` is an open AgentBrowser to draw in (its page is not touched), else Edge is started for this one picture and closed.
export async function pictureOfBoard(document, { readAsset, browser = null, directory, executable } = {}) {
  const screen = firstScreen(document);
  if (!screen || !(screen.w > 0) || !(screen.h > 0)) return null;
  let own = null;
  try {
    const { svg, width, height } = await screenSvg(screen, { readAsset });
    if (Buffer.byteLength(svg) > SVG_MAX_BYTES) return null;
    const address = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
    const target = browser && !browser.closed ? browser : (own = await AgentBrowser.launch({ directory: path.join(directory, 'boards'), executable, check: async value => value, viewport: { width, height } }));
    return await target.render(address, { width, height });
  } catch { return null; } finally { await own?.close().catch(() => undefined); }
}
