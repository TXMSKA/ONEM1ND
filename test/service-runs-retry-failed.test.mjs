import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createPlan, startPlan, readPlan } from '../engine/service/plans.mjs';
import { callPlanTool, controlRun, drainRunLaunches, readRun } from '../engine/service/runs.mjs';
import { drainRunProcesses } from '../engine/service/run-processes.mjs';
import { readDetail } from '../engine/service/projection.mjs';
import { patchCluster } from '../engine/service/clusters.mjs';
import { createClusterLink, readMachineSettings } from '../engine/service/settings.mjs';
import { makePlanFixture } from './service-plans.test.mjs';

// P19 follow-up, board 7-6e: a task that failed has the same Retry as a stalled one, and the control runs that task again.
// The setup is the one of the run tests of an execution plan (a repository cluster, a Git that is a fake): the builder is dispatched, then reports that the task failed.
async function failedTask(t) {
  const state = await makePlanFixture(t), directory = path.join(state.root, 'repository');
  await mkdir(path.join(directory, '.git'), { recursive: true });
  const indexFile = path.join(directory, '.git', 'index'); await writeFile(indexFile, 'foreign staged bytes');
  const git = { branch: 'main', head: 'a'.repeat(40), parent: null, commits: 0, switches: 0 };
  let loseCommitResponse = true;
  const foreign = `100644 ${'f'.repeat(40)} 0\tforeign.txt\0`;
  state.context.gitRunner = async (_command, args, options) => {
    assert.equal(options.shell, false);
    if (args.includes('config')) return args.includes('--list') ? { stdout: 'reviewed-config' } : { stdout: '', code: 1 };
    if (args.includes('rev-parse')) return { stdout: args.includes('--show-toplevel') ? `${directory}\n` : args.includes('--git-common-dir') ? `${path.join(directory, '.git')}\n` : args.includes('--git-path') ? '.git/index\n' : `${git.head}\n` };
    if (args.includes('worktree')) return { stdout: `worktree ${directory}\0HEAD ${git.head}\0branch refs/heads/${git.branch}\0\0` };
    if (args.includes('symbolic-ref')) return { stdout: `${git.branch}\n` };
    if (args.includes('show-ref')) return { stdout: '', code: 1 };
    if (args.includes('check-ref-format')) return { stdout: args.at(-1) };
    if (args.includes('switch')) { assert.equal(args.some(arg => arg.startsWith('core.hooksPath=')), false); git.switches++; git.branch = args.at(-1); return { stdout: '' }; }
    if (args.includes('diff')) return { stdout: 'result.txt\0' };
    if (args.includes('ls-files')) return { stdout: args.includes('--others') ? '' : foreign };
    if (args.includes('hash-object')) return { stdout: 'c'.repeat(40) + '\n' };
    if (args.includes('ls-tree')) return { stdout: `100644 blob ${'c'.repeat(40)}\tresult.txt\0` };
    if (args.includes('add')) { assert.deepEqual(args.slice(args.lastIndexOf('--') + 1), ['result.txt']); return { stdout: '' }; }
    if (args.includes('commit')) { assert.equal(args.some(arg => arg.startsWith('core.hooksPath=')), false); assert.ok(args.includes('--only')); git.commits++; git.parent = git.head; git.head = 'b'.repeat(40); if (loseCommitResponse) { loseCommitResponse = false; throw new Error('Lost commit response'); } return { stdout: '' }; }
    if (args.includes('show')) return { stdout: args.includes('-s') ? `${git.parent}\0Complete task ${state.taskId}\n` : 'Built\n' };
    if (args.includes('diff-tree')) return { stdout: 'result.txt\0' };
    throw new Error('Unexpected Git operation');
  };
  const report = await readMachineSettings(state.context, state.machine, 'projects');
  const mapping = await createClusterLink(state.context, { machine: state.machine, kind: 'repository', path: directory, expectedReportRevision: report.revision });
  const cluster = await patchCluster(state.context, state.cluster.id, { machine: state.machine, link: mapping.link, expectedRevision: state.cluster.revision });
  await writeFile(path.join(state.paths.localDirectory, 'client-permissions.json'), JSON.stringify({ permissions: [{ id: randomUUID(), machine: state.machine, client: 'codex', actions: ['git.commit', 'git.push'], scope: 'hivem1nd-started-sessions', grantedAt: new Date(state.clock.now).toISOString(), grantedBy: 'root:master' }] })); // Compatibility: existing permission grants retain their scope identity.
  state.input.mode = 'execution'; state.input.expectedChatRevision = (await readDetail(state.context, 'chats', cluster.chatId)).revision;
  const plan = await createPlan(state.context, state.input);
  const started = await startPlan(state.context, plan.id, { confirmed: true, expectedRevision: plan.revision }); await drainRunLaunches(state.context);
  let run = await readRun(state.context, started.runId); const coordinator = run.attempts[0];
  const actor = { ...state.context, principal: { audience: 'agent', unitId: state.units[0].id, sessionId: coordinator.sessionId } };
  const dispatched = await callPlanTool(actor, 'plan_dispatch', { runId: run.id, role: 'builder', taskId: state.taskId, expectedRevision: run.revision, requestId: randomUUID() }); await drainRunLaunches(state.context);
  run = await readRun(state.context, run.id); const builder = run.attempts.find(attempt => attempt.id === dispatched.attemptId);
  const worker = { ...actor, principal: { ...actor.principal, sessionId: builder.sessionId } };
  await callPlanTool(worker, 'plan_report', { runId: run.id, attemptId: builder.id, outcome: 'failed', summary: 'The build does not run.', requestId: randomUUID() });
  await drainRunProcesses(state.context);
  return { ...state, plan, run: await readRun(state.context, run.id), builder, actor };
}

test('a task that failed is retried by the control: a new attempt, the task to do again, the run open', async t => {
  const state = await failedTask(t);
  assert.equal((await readPlan(state.context, state.plan.id)).tasks[0].state, 'failed');
  const failed = state.run.attempts.find(attempt => attempt.id === state.builder.id);
  assert.equal(failed.resolved, true); assert.notEqual(state.run.state, 'open');
  const launches = state.launches.length;
  await controlRun(state.context, state.run.id, { action: 'retry_task', attemptId: failed.id, expectedRevision: state.run.revision });
  await drainRunLaunches(state.context);
  const run = await readRun(state.context, state.run.id);
  assert.equal(run.state, 'open'); assert.equal(run.closedAt, null);
  assert.equal(run.attempts.some(attempt => attempt.id === failed.id), false);
  const fresh = run.attempts.find(attempt => attempt.role === 'builder');
  assert.deepEqual([fresh.taskId, fresh.resolved, fresh.id === failed.id], [state.taskId, false, false]);
  // the plan is supervised again: a coordinator is started with the builder, so it can dispatch the tasks after this one (decision 24)
  assert.deepEqual(run.attempts.filter(attempt => !attempt.resolved).map(attempt => attempt.role).sort(), ['builder', 'coordinator']);
  assert.equal(state.launches.length, launches + 2);
  const task = (await readPlan(state.context, state.plan.id)).tasks[0];
  // the failure is gone: the task is to do again, or already busy once the new attempt confirmed its start
  assert.ok(['todo', 'busy'].includes(task.state), task.state); assert.equal(task.step, null);
});

test('Retry names an attempt that failed: a stale revision, another attempt and a task that did not fail are refused', async t => {
  const state = await failedTask(t);
  const failed = state.run.attempts.find(attempt => attempt.id === state.builder.id), refused = error => ['run_closed', 'invalid_run_event'].includes(error.code);
  await assert.rejects(controlRun(state.context, state.run.id, { action: 'retry_task', attemptId: failed.id, expectedRevision: 'f'.repeat(64) }), { code: 'plan_changed' });
  await assert.rejects(controlRun(state.context, state.run.id, { action: 'retry_task', attemptId: randomUUID(), expectedRevision: state.run.revision }), refused);
  const coordinator = state.run.attempts.find(attempt => attempt.role === 'coordinator');
  await assert.rejects(controlRun(state.context, state.run.id, { action: 'retry_task', attemptId: coordinator.id, expectedRevision: state.run.revision }), refused);
  assert.equal((await readPlan(state.context, state.plan.id)).tasks[0].state, 'failed');
});

test('two Retry clicks at once give one builder attempt and one coordinator, the second is refused', async t => {
  const state = await failedTask(t);
  const failed = state.run.attempts.find(attempt => attempt.id === state.builder.id), click = { action: 'retry_task', attemptId: failed.id, expectedRevision: state.run.revision };
  const clicks = await Promise.allSettled([controlRun(state.context, state.run.id, click), controlRun(state.context, state.run.id, click)]);
  await drainRunLaunches(state.context);
  assert.equal(clicks.filter(item => item.status === 'fulfilled').length, 1);
  assert.ok(clicks.filter(item => item.status === 'rejected').every(item => ['plan_changed', 'invalid_run_event'].includes(item.reason.code)));
  const run = await readRun(state.context, state.run.id), open = run.attempts.filter(attempt => !attempt.resolved);
  assert.deepEqual(open.map(attempt => attempt.role).sort(), ['builder', 'coordinator']);
});
