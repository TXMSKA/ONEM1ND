import { desktopScene, jsonReply, pauseResponse } from './desktop-cover-helpers.mjs';

export async function captureRecovery(t, browser, fixture, output, language) {
  for (const stopped of [false, true]) await t.test('opening read timeout ' + stopped + ' ' + language, async context => {
    const scene = await desktopScene(context, browser, fixture, language, output, { route(request, url) {
      if (url.pathname === '/api/v1/view') return jsonReply({ error: { code: 'timeout' } }, 504);
      if (url.pathname === '/' && request.method === 'HEAD') return stopped ? 'fail' : jsonReply({});
    } });
    const expected = stopped ? 'onem1nd service install' : '30 s';
    await scene.page.waitFor(text => document.querySelector('[data-opening-cause]')?.textContent.toLowerCase().includes(text), { args: [expected] });
    await scene.shot(stopped ? 'opening-service-stopped' : 'opening-timeout', '.opening-failure [data-opening-cause]');
  });
  await t.test('service status after the desktop loses its stream ' + language, async context => {
    const status = pauseResponse();
    let dropped = false;
    const scene = await desktopScene(context, browser, fixture, language, output, { route: async (request, url) => {
      if (url.pathname === '/api/v1/viewer/recovery') return jsonReply({ contract: 'hivem1nd-gui-v3',
        data: { origin: fixture.origin + '/', token: 'visual-recovery' }, meta: { requestId: 'visual', readAt: new Date().toISOString(), eventCursor: '1', sync: 'local' } });
      if (dropped && url.pathname === '/api/v1/events') return jsonReply({ error: { code: 'service_unavailable' } }, 503);
      if (url.pathname === '/status') {
        await status.promise;
        return jsonReply({ error: { code: 'service_unavailable' } }, 503);
      }
    } });
    try {
      await scene.visible('[data-conversation="root:overseer"]');
      dropped = true;
      fixture.control.dropStreams();
      await scene.shot('service-reconnecting', '[data-service-banner="reconnecting"]');
    } finally { status.release(); }
    await scene.shot('service-unavailable', '[data-service-banner="unavailable"]');
    await scene.action('service-details');
    await scene.page.waitFor(() => document.querySelector('dialog[open][data-service-details]')?.textContent.includes('service_unavailable'));
    await scene.shot('service-error-details', 'dialog[open][data-service-details]');
  });
}
