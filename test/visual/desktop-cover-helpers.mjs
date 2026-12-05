import path from 'node:path';

// Fixture replies can hold a read or supply a reported condition. Navigation, menus,
// dialogs, language and the visible outcome all belong to the normal desktop entry.
export function pauseResponse() {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
}

export function jsonReply(body, status = 200) {
  return { fulfill: { status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } };
}

export async function desktopScene(context, browser, fixture, language, output, { route, bridge, signedOut, phone = false, width = phone ? 390 : 1440 } = {}) {
  const page = await browser.newPage();
  context.after(() => page.close());
  const height = phone ? 844 : 900;
  const entry = new URL(phone ? fixture.phoneUrl : fixture.desktopUrl);
  await page.setViewport(width, height, { language, mobile: phone });
  if (bridge) await page.send('Page.addScriptToEvaluateOnNewDocument', { source: bridge });
  await page.route(() => true, async request => {
    const url = new URL(request.url);
    if (url.origin !== entry.origin) return 'fail';
    const response = await route?.(request, url);
    if (response) return response;
    if (request.method === 'GET' && ['/api/v1/settings', '/api/v1/viewer'].includes(url.pathname)) {
      const reply = await fetch(url, { headers: request.headers });
      const data = await reply.json();
      if (reply.ok) {
        if (url.pathname.endsWith('/viewer')) data.data.language = language;
        else data.data.settings.language = language;
      }
      return jsonReply(data, reply.status);
    }
    return 'continue';
  });
  if (signedOut) entry.hash = '';
  await page.navigate(entry.href);
  const visible = selector => page.waitFor(sel => {
    const node = [...document.querySelectorAll(sel)].find(node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden');
    if (!node) return false;
    node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const rect = node.getBoundingClientRect();
    return rect.right > 0 && rect.bottom > 0 && rect.left < innerWidth && rect.top < innerHeight;
  }, { args: [selector], message: selector, timeout: 30000 });
  const shot = async (name, selector) => {
    await visible(selector);
    await page.waitFor(lang => document.documentElement.lang === lang, { args: [language] });
    await page.eval(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await visible(selector);
    await page.screenshot(path.join(output, name + '-' + width + '-' + language + '.png'), [width, height]);
  };
  const click = async selector => { await visible(selector); await page.click(selector); };
  const action = id => click('[data-action="' + id + '"]');
  const settings = async () => { await action('bar-more'); await action('context-settings'); };
  return { page, visible, click, action, shot, settings };
}
