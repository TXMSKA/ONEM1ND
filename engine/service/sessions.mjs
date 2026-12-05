// Sessions in a conversation (B21b). A conversation is the unit's direct chat and keeps every message; a session is one run of
// an agent in it, with the setup it started with (provider, model, effort, preset, instructions, works in) and its own states.
// Changing who answers starts the next session in the same chat; the messages above stay. This module holds the rules that need
// no I/O: the effort a launch runs with, the setup snapshot a session keeps, the order of a unit's sessions and its live state.

export const EFFORT_AUTO = 'auto';
// The levels a provider can take, lowest first. A provider names its own subset; Local (Lyra) takes none.
export const EFFORT_LEVELS = Object.freeze(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
export const INSTRUCTIONS_MAX = 4000;

// The level a task runs with under Auto: the one the agent or the Overseer that gave the task set, when the model offers it;
// otherwise the model's everyday level (medium when offered, else the middle of what it offers).
export function autoEffort(efforts = [], wanted = null) {
  const offered = efforts.filter(value => typeof value === 'string' && value && value !== EFFORT_AUTO);
  if (!offered.length) return null;
  if (wanted && offered.includes(wanted)) return wanted;
  if (offered.includes('medium')) return 'medium';
  return offered[Math.floor((offered.length - 1) / 2)];
}

// The effort one launch runs with. Manual fixes one level for every task; Auto takes the task's level. Returns the concrete
// level and how it was chosen, so each turn can name it.
export function launchEffort(choice, model, wanted = null) {
  if (!choice || choice.client === 'lyra' || choice.effort === null) return { effort: null, effortMode: null };
  if (choice.effort !== EFFORT_AUTO) return { effort: choice.effort, effortMode: 'manual' };
  const effort = autoEffort(model?.efforts ?? [], wanted);
  return { effort, effortMode: 'auto' };
}

// A choice of Runs in may carry Auto for any provider that takes an effort and offers at least one level.
export function acceptsAuto(choice, model) {
  return choice?.client !== 'lyra' && choice?.effort === EFFORT_AUTO && Array.isArray(model?.efforts) && model.efforts.some(value => value !== EFFORT_AUTO);
}

export function validInstructions(value) {
  return value === null || value === undefined || typeof value === 'string' && value.length <= INSTRUCTIONS_MAX && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);
}

// What a session keeps of how it started: who answers and where. It never changes after the session starts.
export function sessionSetup({ runsIn = null, effort = null, effortMode = null, role = null, roleName = null, templateId = null, instructions = null, worksIn = null } = {}) {
  return {
    provider: runsIn?.client ?? null,
    account: typeof runsIn?.account === 'string' ? runsIn.account : null,
    model: runsIn?.model ?? null,
    mode: runsIn?.mode ?? null,
    effort, effortMode,
    preset: templateId ?? role ?? null,
    role, roleName: roleName ?? null,
    instructions: typeof instructions === 'string' && instructions.trim() ? instructions.slice(0, INSTRUCTIONS_MAX) : null,
    worksIn: worksIn ?? null,
  };
}

// A unit's sessions in the order they started, numbered from 1, each with when it ended and why.
export function conversationSessions(sessions = [], unitId) {
  return sessions.filter(session => session?.unitId === unitId)
    .sort((left, right) => String(left.registeredAt ?? '').localeCompare(String(right.registeredAt ?? '')) || String(left.id).localeCompare(String(right.id)))
    .map((session, index) => ({ ...session, ordinal: index + 1, startedAt: session.registeredAt ?? null,
      endedAt: session.state === 'stopped' ? session.endedAt ?? null : null, endReason: session.state === 'stopped' ? session.endReason ?? null : null }));
}

const SIGNED_OUT = new Set(['native_login_unverified', 'client_signed_out', 'not_authenticated']);
const LIMITED = new Set(['usage_limit', 'quota_exhausted', 'rate_limited']);

function quotaReached(quota) {
  return Boolean(quota && (quota.exhausted === true || typeof quota.remaining === 'number' && quota.remaining <= 0));
}

// The one state a conversation shows in its state line and as the mark on its row and its canvas card, with the moment it
// began. `launch` is the latest start request of the unit and its outcome; `waiting` the items that wait on the person.
// Kinds: working, waiting, waiting-on (another agent's turn in the folder), stopped, failed, signedout, limit, ready, new (no session yet).
// A working state says where its turn stands in `phase`: starting (the program is being started, with the request that can be cancelled),
// thinking, running (with the command) or answering (the reply is being written). A stopped one a restart cut carries `cut` (what it cut).
export const START_WINDOW_MS = 120000;
// A protocol check of the conversation (boards 9-1b, 9-2a): while the agent analyses or runs protocols the state is working with phase `analysing`; it never hides a failure, a limit,
// a wait or a start. The findings a check kept are a wait of the person (`waiting`, detail `findings`, with `count`).
export function liveState(input = {}) {
  const live = baseLiveState(input);
  if (input.check && ['analysing', 'running'].includes(input.check.state) && ['working', 'ready'].includes(live.kind) && live.phase !== 'starting') return { ...live, kind: 'working', phase: 'analysing', checkId: input.check.id };
  return live;
}
// The order in which the states of one conversation hide each other, first wins. It is written once, here, and tested pair by pair (service-live-states):
//   1. signedout, limit, failed: what went wrong is never hidden by a wait, findings, a check, a step or a stop;
//   2. waiting on the person (an approval, a review, a question): the agent cannot go on;
//   3. waiting-on (another agent writes in the folder) for a message or a start held with no session open, when it is newer than any stop: it is what happens now
//      and the stop is past (board 4-03h, 8-1); then starting: the program is being brought up;
//   4. stopped: a session that ended is not turned into findings, an older folder wait, a check or a step;
//   5. findings a check kept (a wait of the person, detail `findings`), then waiting-on for an open session;
//   6. working (quiet, or with its phase and step), ready, new. A check adds the phase `analysing` to working and ready only (liveState above).
function baseLiveState({ unit = null, sessions = [], waiting = [], launch = null, limitWait = null, writerWait = null, cut = null, now = null, turnOf = null } = {}) {
  const own = conversationSessions(sessions, unit?.id);
  const latest = own.at(-1) ?? null;
  const open = own.filter(session => session.state !== 'stopped').at(-1) ?? null;
  const client = open?.client ?? latest?.client ?? unit?.runsIn?.client ?? launch?.client ?? null;
  const ask = waiting.filter(item => item?.unitId === unit?.id && item.state !== 'expired')
    .sort((left, right) => String(left.since ?? '').localeCompare(String(right.since ?? '')))[0] ?? null;
  const quota = open?.quota ?? latest?.quota ?? null;
  const turnNow = open && turnOf ? turnOf(open.id) : null;
  const launchAt = launch?.at ?? null, newerLaunch = launchAt && (!latest || String(launchAt) > String(latest.registeredAt ?? ''));
  const failure = newerLaunch && launch.state === 'failed' ? launch.error ?? { code: 'launch_failed' } : null;
  // A turn that failed, or a program that ended during one, says its cause on the session it happened to (D22).
  const broke = !failure && !newerLaunch ? (open ?? latest)?.failure ?? null : null;
  // 1.
  if (failure && SIGNED_OUT.has(failure.code)) return { kind: 'signedout', at: launchAt, client, detail: failure.code };
  if (quotaReached(quota) || failure && LIMITED.has(failure.code)) {
    // A wait the service keeps (B21c) says until when; the session starts again by itself then.
    return { kind: 'limit', at: quota?.observedAt ?? launchAt ?? latest?.registeredAt ?? null, client,
      resetAt: quota?.resetAt ?? quota?.resetsAt ?? failure?.resetAt ?? limitWait?.resetAt ?? null, ...(limitWait ? { waitUntil: limitWait.resetAt } : {}) };
  }
  if (broke && SIGNED_OUT.has(broke.code)) return { kind: 'signedout', at: broke.at, client, detail: broke.code };
  if (broke && LIMITED.has(broke.code)) return { kind: 'limit', at: broke.at, client, resetAt: quota?.resetAt ?? limitWait?.resetAt ?? null, ...(limitWait ? { waitUntil: limitWait.resetAt } : {}) };
  if (failure) return { kind: 'failed', at: launchAt, client, detail: failure.code ?? 'launch_failed', message: failure.message ?? null };
  if (broke) return { kind: 'failed', at: broke.at, client, sessionId: (open ?? latest).id, detail: broke.code, message: broke.text ?? null };
  if (open && open.state === 'failed') return { kind: 'failed', at: open.endedAt ?? null, client, sessionId: open.id, detail: open.endReason ?? 'session_failed' };
  // 2.
  if (ask && ask.kind !== 'findings') return waitForPerson(ask, client);
  // 3. The held message or start of an agent with no session open, newer than any stop, waits for the writer.
  if (writerWait && !open && !(latest && String(writerWait.at ?? '') < String(latest.endedAt ?? ''))) return folderWait(writerWait, client);
  // The program of a start request is not up yet: the chat says so and Stop cancels the request. A request that took longer than the window is not shown.
  if (!open && newerLaunch && ['queued', 'started'].includes(launch.state) && (now === null || !Number.isFinite(Date.parse(launchAt)) || now - Date.parse(launchAt) < START_WINDOW_MS)) {
    return { kind: 'working', phase: 'starting', at: launchAt, client, requestId: launch.requestId ?? null };
  }
  // 4.
  if (!open && latest) {
    return { kind: 'stopped', at: latest.endedAt ?? null, client, sessionId: latest.id, detail: latest.endReason ?? null, ordinal: latest.ordinal,
      ...(cut && cut.sessionId === latest.id && cut.kind ? { cut: { kind: cut.kind, ...(cut.what ? { what: cut.what } : {}) } } : {}) };
  }
  // 5.
  if (ask) return waitForPerson(ask, client);
  // A message held for the agent that writes in the same folder (E:9.1): the unit waits for it, and the state names it.
  if (writerWait) return folderWait(writerWait, client);
  // 6.
  if (open?.quietSince) return { kind: 'working', quiet: true, at: open.quietSince, client, sessionId: open.id };
  if (open && ['busy', 'active'].includes(open.activity)) return { kind: 'working', at: open.activityAt ?? open.registeredAt ?? null, client, sessionId: open.id,
    ...(turnNow?.phase ? { phase: turnNow.phase, ...(turnNow.command ? { command: turnNow.command } : {}), ...(turnNow.step ? { step: turnNow.step } : {}), ...(turnNow.steps ? { steps: turnNow.steps } : {}) } : {}) };
  if (open) return { kind: 'ready', at: open.registeredAt ?? null, client, sessionId: open.id };
  return { kind: 'new', at: null, client };
}

const folderWait = (writerWait, client) => ({ kind: 'waiting-on', at: writerWait.at ?? null, client, waitingOn: writerWait.unitId ?? null, folder: writerWait.folder ?? null, reason: 'writer', why: writerWait.why ?? 'one_writer' });
const waitForPerson = (ask, client) => ({ kind: 'waiting', at: ask.since ?? null, client, waitingId: ask.id ?? null, detail: ask.kind ?? null, title: ask.title ?? null, ...(ask.kind === 'findings' ? { count: ask.count ?? null } : {}) });

// The latest start request of each unit with the outcome of its newest result.
export function latestLaunches(requests = [], results = []) {
  const outcome = new Map();
  for (const result of results) {
    if (!result?.requestId) continue;
    const known = outcome.get(result.requestId);
    if (!known || String(result.at ?? '') >= String(known.at ?? '')) outcome.set(result.requestId, result);
  }
  const byUnit = new Map();
  for (const request of requests) {
    if (!request?.unitId || !request.id) continue;
    const result = outcome.get(request.id) ?? null;
    const entry = { requestId: request.id, unitId: request.unitId, client: request.client ?? null, at: result?.at ?? request.createdAt ?? null,
      state: result?.state ?? 'queued', error: result?.error ?? null, effort: request.effort ?? null, effortMode: request.effortMode ?? null };
    const known = byUnit.get(request.unitId);
    if (!known || String(request.createdAt ?? '') >= String(known.createdAt ?? '')) byUnit.set(request.unitId, { ...entry, createdAt: request.createdAt ?? null });
  }
  return byUnit;
}
