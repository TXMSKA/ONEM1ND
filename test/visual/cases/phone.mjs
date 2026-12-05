// Flow board, row 7: the phone. The phone opens the home listener the way a handset does, asks to connect, and is let in once
// the person approves it on the computer beside the same code (B21e). With the code entry gone, 7.1 to 7.3 show the ask itself:
// waiting with its code, declined on the computer, and cancelled on the phone. The code is drawn per ask, so it is masked.
import { closeHome } from '../../../engine/service/home.mjs';
import { until } from '../chrome.mjs';
import { answerInPage, askInPage, openPhoneAccess, pairPhoneInPage, presentLikeViewer, seedPhoneWorld } from '../phone-helpers.mjs';

async function prepare(ctx, options = {}) {
  await seedPhoneWorld(ctx, options);
  await presentLikeViewer(ctx);
  await openPhoneAccess(ctx);
}

export const cases = {
  '7.1': {
    entry: 'none',
    seed: ctx => prepare(ctx, { ask: false, review: false }),
    async reach(ctx) {
      await askInPage(ctx);
      ctx.mask('.ph-code .ask-vc');
    },
  },

  '7.2': {
    entry: 'none',
    seed: ctx => prepare(ctx, { ask: false, review: false }),
    async reach(ctx) {
      await answerInPage(ctx, await askInPage(ctx), 'decline');
      await ctx.visible('[data-phone-pair-end="declined"]', { timeout: 20000 });
    },
  },

  '7.3': {
    entry: 'none',
    seed: ctx => prepare(ctx, { ask: false, review: false }),
    async reach(ctx) {
      await askInPage(ctx);
      await ctx.page.click('[data-action="phone-pair-cancel"]');
      await ctx.visible('[data-phone-pair-end="cancelled"]', { timeout: 20000 });
    },
  },

  '7.4': {
    entry: 'none',
    seed: ctx => prepare(ctx),
    async reach(ctx) {
      await pairPhoneInPage(ctx);
      await ctx.visible('.phone-nav', { text: ctx.es ? 'Jerarquía' : 'Hierarchy', timeout: 30000 });
      await ctx.visible('[data-row]');
    },
  },

  '7.5': {
    entry: 'none',
    async seed(ctx) {
      const seeded = await seedPhoneWorld(ctx);
      const chat = await ctx.world.call('POST', '/chats', { members: [seeded.units.executorShop.id] });
      await ctx.world.call('POST', `/chats/${chat.id}/messages`, { body: 'The checkout is ready for a look.' });
      ctx.chat = chat;
      await presentLikeViewer(ctx);
      await openPhoneAccess(ctx);
    },
    async reach(ctx) {
      await pairPhoneInPage(ctx);
      await ctx.page.click('[data-action="phone-chats"]');
      await ctx.page.eval(id => document.querySelector(`[data-row][data-id="${id}"]`)?.scrollIntoView({ block: 'center' }), ctx.chat.id);
      try {
        await ctx.visible(`[data-row][data-id="${ctx.chat.id}"]`, { timeout: 30000 });
      } catch (error) {
        const rows = await ctx.page.eval(() => [...document.querySelectorAll('[data-row]')].slice(0, 8).map(node => `${node.getAttribute('data-id') ?? ''} ${node.textContent.replace(/\s+/g, ' ').trim().slice(0, 40)}`).join(' | ') || 'none');
        throw new Error(`${error.message} | rows: ${rows}`.replace(/\s+/g, ' '));
      }
      await ctx.page.click(`[data-row][data-id="${ctx.chat.id}"]`);
      await ctx.visible(`.transcript[data-chat="${ctx.chat.id}"] [data-message]`, { text: 'The checkout is ready for a look.', timeout: 30000 });
    },
  },

  '7.6': {
    entry: 'none',
    seed: ctx => prepare(ctx),
    async reach(ctx) {
      await pairPhoneInPage(ctx);
      await ctx.page.click('[data-action="phone-waiting"]');
      await ctx.visible('[data-waiting-item]', { timeout: 30000 });
      await ctx.page.click('[data-waiting-item]');
      await ctx.visible('[data-waiting-record] [data-approval], [data-waiting-record] [data-task]', { timeout: 30000 });
    },
  },

  '7.7': {
    entry: 'none',
    seed: ctx => prepare(ctx, { ask: false, review: false }),
    async reach(ctx) {
      let streamConnected = false;
      ctx.page.on('Network.responseReceived', ({ response }) => {
        if (response.status === 200 && new URL(response.url).pathname === '/api/v1/events') streamConnected = true;
      });
      await pairPhoneInPage(ctx);
      await until(() => streamConnected, { timeout: 30000, message: 'the phone event stream to connect' });
      await closeHome(ctx.world.core.http.home, { reason: 'closed' });
      try {
        await ctx.visible('[data-phone-state="ended"]', { timeout: 20000 });
      } catch (error) {
        const note = await ctx.page.eval(() => `state=${document.querySelector('[data-phone-state]')?.getAttribute('data-phone-state') ?? 'none'} h1=${document.querySelector('h1, h2')?.textContent?.trim() ?? ''}`);
        throw new Error(`${error.message} | ${note}`.replace(/\s+/g, ' '));
      }
    },
  },
};
