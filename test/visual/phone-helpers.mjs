// Preparation and steps shared by the phone captures (row 7 of the T064 list). The phone reaches the actual core
// through its home listener on the LAN address, exactly as a phone does, asks to connect, and is let in once the person
// approves it on the computer beside the same code (B21e). Its access never leaves memory: nothing here prints or stores it.
import { mkdir, writeFile } from 'node:fs/promises';
import { answerPhone, openPairing as openPhonePairing, phoneRequests } from '../../engine/service/devices.mjs';
import path from 'node:path';
import { acceptRepositories, agentCredential, choice, createAgent, createCluster, createOverseer, post } from './seed.mjs';
import { openHome } from './settings-helpers.mjs';

// The pairing screen has no viewer to take its language or look from, so the person's shared Settings choice is what
// the phone reads once it is signed in. Set it to the language and look under capture before the phone opens.
export async function presentLikeViewer(ctx) {
  const settings = await ctx.world.call('GET', '/settings');
  await ctx.world.call('PATCH', '/settings', { language: ctx.language, look: ctx.look, expectedRevision: settings.revision }, { key: ctx.world.key() });
}

// Open home access in the core (what Add a phone does) and keep the grant in memory for the phone steps.
export async function openPhoneAccess(ctx, options = {}) {
  ctx.home = await openHome(ctx.world, options);
  return ctx.home;
}

// The phone opens the address Add a phone shows and asks to connect; it waits with the code the computer shows. Returns the request
// as the computer sees it.
export async function askInPage(ctx) {
  const home = ctx.world.core.http.home;
  openPhonePairing(home);
  await ctx.page.navigate(`${ctx.home.origin}/phone`);
  await ctx.visible('[data-phone-pairing="waiting"] [data-verification]', { timeout: 30000 });
  const [asked] = phoneRequests(home);
  return asked;
}

// The person answers the phone's request on the computer, beside the same code.
export function answerInPage(ctx, asked, decision) {
  return answerPhone(ctx.world.core.http.home, { id: asked.id, decision, binding: asked.binding });
}

// Ask, be approved, and wait until the signed-in shell shows.
export async function pairPhoneInPage(ctx) {
  await answerInPage(ctx, await askInPage(ctx), 'approve');
  await ctx.visible('.phone-nav', { timeout: 30000 });
}

// ---- what the phone shows -----------------------------------------------------------------------------------

// A task delivered for review: written the way the /task command writes it, with the lead's approval in the report.
export async function writeReviewTask(world, { project = 'shop', number = '001', title = 'Build the cart checkout', unit = 'executor-shop', lead = 'overlord-shop' } = {}) {
  const date = '2026-10-10 11:00';
  const directory = path.join(world.mind, 'user', 'projects', project, 'tasks');
  await mkdir(directory, { recursive: true });
  const text = [`id: ${number}`, `task-id: project:${project}:${number}`, `title: ${title}`, 'status: review', 'from: master', 'from-id: root:master',
    `to: ${unit}`, `to-id: project:${project}:${unit}`, `date: ${date}`, '', '## Request', title, '', '## Report', 'The delivery is ready for review.',
    `Approved for review by ${lead} on ${date}`, ''].join('\n');
  await writeFile(path.join(directory, `${number}-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.md`), text);
}

// An ask from an agent: its session asks to run one exact command (answered with Approve or Deny).
export async function buildAsk(world, unitId, command, cwd, { always = false } = {}) {
  const credential = agentCredential(world, unitId);
  const asked = await world.call('POST', '/approvals/request', { action: 'process.run', pattern: { command, cwd }, display: `Run ${command}`, alwaysAllowed: always }, { key: world.key(), credential });
  return asked.approval;
}

// An ask to push: shown on the phone with the computer-required guidance and no answer button.
export async function pushAsk(world, unitId, repository) {
  const credential = agentCredential(world, unitId);
  const asked = await world.call('POST', '/approvals/request', { action: 'git.push', pattern: { repository, args: ['push', 'origin', 'main'] }, display: 'Run git push origin main' }, { key: world.key(), credential });
  return asked.approval;
}

// The Hierarchy the phone shows: an Overseer, a shop cluster with an Overlord and Executors, and two clusters whose
// Executors have no Overlord (data and mobile).
export async function seedPhoneWorld(ctx, { ask = true, review = true } = {}) {
  const { world } = ctx;
  const clusters = await acceptRepositories(world, ['shop', 'api-gateway']);
  const byName = Object.fromEntries(clusters.map(cluster => [cluster.title, cluster]));
  const units = {
    overlordShop: await createAgent(world, byName.shop.id, 'overlord', choice),
    executorShop: await createAgent(world, byName.shop.id, 'executor', choice),
    overlordApi: await createAgent(world, byName['api-gateway'].id, 'overlord', choice),
    executorApi: await createAgent(world, byName['api-gateway'].id, 'executor', choice),
  };
  for (const title of ['data', 'mobile']) {
    const cluster = await createCluster(world, title);
    units[`executor_${title}`] = await createAgent(world, cluster.id, 'executor', choice);
  }
  await createOverseer(world, choice);
  const shopPath = world.fx.repositories.shop;
  const approvals = {};
  if (ask) {
    approvals.build = await buildAsk(world, units.executorShop.id, 'npm run build', shopPath);
    approvals.push = await pushAsk(world, units.executorShop.id, shopPath);
  }
  if (review) await writeReviewTask(world);
  return { clusters: byName, units, approvals, shopPath };
}

export { post };
