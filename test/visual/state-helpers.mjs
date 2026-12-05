import path from 'node:path';

// A follow-up starts on the preceding captured screen and uses its real controls.
export async function captureState(page, output, name, width, height, language, selector, { clicks = [], field, value } = {}) {
  for (const target of clicks) {
    await page.waitFor(css => document.querySelector(css)?.getClientRects().length, { args: [target], message: target });
    await page.click(target);
  }
  if (field) await page.fill(field, value);
  await page.waitFor(css => {
    const node = document.querySelector(css);
    if (!node?.getClientRects().length) return false;
    node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const rect = node.getBoundingClientRect();
    return rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth;
  }, { args: [selector], message: name });
  await page.waitFor(async css => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return Boolean(document.querySelector(css)?.getClientRects().length);
  }, { args: [selector], message: name });
  await page.screenshot(path.join(output, `${name}-${width}-${language}.png`), [width, height]);
}
