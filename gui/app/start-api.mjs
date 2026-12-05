import{createOperation,request}from'./api.mjs';
import{element,icon}from'./components.mjs';
import{clientLabel,connectedChoices,initialRunsIn,launchable,repositorySelection}from'./clusters.mjs';
import{lyraGrant,startText}from'./start-copy.mjs';
import{askIcon}from'./ask-card.mjs';
async function write(api,path,body,params,retained){
  const operation=retained??createOperation({method:'POST',path,body,params});
  try{return{...await request(api,operation.method,operation.path,{operation}),operation};}
  catch(error){if(error&&typeof error==='object'&&error.operation==null)error.operation=operation;throw error;}
}
async function patch(api,path,body,params,retained){
  const operation=retained??createOperation({method:'PATCH',path,body,params});
  try{return{...await request(api,operation.method,operation.path,{operation}),operation};}
  catch(error){if(error&&typeof error==='object'&&error.operation==null)error.operation=operation;throw error;}
}
export const getClusters=(api,query={})=>request(api,'GET','/clusters',{query});
export const getClusterGit=(api,clusterId,machine)=>request(api,'GET','/clusters/:clusterId/git',{params:{clusterId},query:{machine}});
export const getClusterChanges=(api,clusterId,machine,query={})=>request(api,'GET','/clusters/:clusterId/changes',{params:{clusterId},query:{...query,machine}});
export const getSessionContext=(api,sessionId)=>request(api,'GET','/sessions/:sessionId/context',{params:{sessionId}});
export const getSessionCheckout=(api,sessionId)=>request(api,'GET','/sessions/:sessionId/checkout',{params:{sessionId}});
export const getSessionWork=(api,sessionId,query={})=>request(api,'GET','/sessions/:sessionId/work',{params:{sessionId},query});
export const getSessionTranscript=(api,sessionId,query={})=>request(api,'GET','/sessions/:sessionId/transcript',{params:{sessionId},query});
export const getRun=(api,runId)=>request(api,'GET','/runs/:runId',{params:{runId}});
export const getRunLog=(api,runId,query={})=>request(api,'GET','/runs/:runId/log',{params:{runId},query});
export function createCluster(api,input,retained=null){
  const{title,parentId,link,machine}=input;return write(api,'/clusters',{title,parentId,link,machine,confirmed:true},undefined,retained);
}
export function answerRepositoryOffer(api,offerId,input,retained=null){
  const{machine,repositoryIds,confirmed,expectedRevision}=input;return write(api,'/discovery/offers/:offerId/answer',{machine,repositoryIds,confirmed,expectedRevision},{offerId},retained);
}
// The extra account homes found on this machine wait for an answer: confirm adds one (with its label), skip leaves it out for good.
export const getAccountOffers=(api)=>request(api,'GET','/settings/accounts');
export function answerAccountOffer(api,action,input,retained=null){
  if(!['confirm','skip'].includes(action))throw new Error('Unknown account answer: '+action);
  const body=action==='confirm'?{client:input.client,home:input.home,label:input.label}:{client:input.client,home:input.home};
  return write(api,'/settings/accounts/'+action,body,undefined,retained);
}
export function createClusterAgent(api,clusterId,input,retained=null){
  const{machine,role,runsIn,useAsDefault,expectedRevision}=input;
  // Only a custom role carries a name and a description; the service refuses them on any other role.
  const custom=role==='custom'?{roleName:input.roleName,roleDescription:input.roleDescription}:{};
  // A lead is sent only when one was chosen on the Map; without it the service takes the cluster's own.
  const lead=input.leadId?{leadId:input.leadId}:{};
  return write(api,'/clusters/:clusterId/agents',{machine,role,runsIn,useAsDefault,expectedRevision,...custom,...lead},{clusterId},retained);
}
export function createOverseer(api,input,retained=null){
  const{machine,runsIn,fresh,expectedRevision}=input;return write(api,'/overseer',{machine,runsIn,fresh,expectedRevision},undefined,retained);
}
// A service such as the Incubator or Genesis is a unit of the root scope, named after its role. Where it runs is chosen right after, with setRunsIn.
export function createService(api,input,retained=null){
  const{machine,role}=input;return write(api,'/units',{unit:role,role,scope:{kind:'root'},machine},undefined,retained);
}
export function setRunsIn(api,unitId,input,retained=null){
  const{machine,runsIn,useAsDefault,expectedRevision,instructions}=input;return patch(api,'/units/:unitId/runs-in',{machine,runsIn,useAsDefault,expectedRevision,...(instructions===undefined?{}:{instructions})},{unitId},retained);
}
export function changeContext(api,sessionId,input,retained=null){
  const{action,expectedRevision}=input;return write(api,'/sessions/:sessionId/context',{action,expectedRevision},{sessionId},retained);
}
export function createPlan(api,input,retained=null){
  const{machine,clusterId,chatId,title,branch,mode,tasks,roles,expectedChatRevision}=input;
  return write(api,'/plans',{machine,clusterId,chatId,title,branch,mode,tasks,roles,expectedChatRevision},undefined,retained);
}
export function editPlan(api,planId,input,retained=null){
  const body={expectedRevision:input.expectedRevision};for(const key of['title','branch','mode','tasks','roles'])if(Object.hasOwn(input,key))body[key]=input[key];
  return patch(api,'/plans/:planId',body,{planId},retained);
}
export const runPlan=(api,planId,expectedRevision,retained=null)=>write(api,'/plans/:planId/run',{confirmed:true,expectedRevision},{planId},retained);
export function controlPlan(api,runId,input,retained=null){
  const body={action:input.action,expectedRevision:input.expectedRevision};
  for(const key of['attemptId','role','assignment','messageId','recipientId'])if(Object.hasOwn(input,key))body[key]=input[key];
  return write(api,'/runs/:runId/control',body,{runId},retained);
}
export function grantAutomaticWork(api,input,retained=null){
  const body=retained?undefined:{machine:input.machine,unitId:input.unitId,client:input.client,action:'native.ask-first',expectedRevision:input.expectedRevision};
  return write(api,'/settings/permissions',body,undefined,retained);
}
export async function revokeAutomaticWork(api,permissionId,input,retained=null){
  const operation=retained??createOperation({method:'DELETE',path:'/settings/permissions/:permissionId',params:{permissionId},body:{machine:input.machine,expectedRevision:input.expectedRevision}});
  try{return{...await request(api,operation.method,operation.path,{operation}),operation};}
  catch(error){if(error&&typeof error==='object'&&error.operation==null)error.operation=operation;throw error;}
}
export const stopSessionStep=(api,sessionId,retained=null)=>write(api,'/sessions/:sessionId/stop-step',{},{sessionId},retained);
export const openClusterEditor=(api,clusterId,machine,retained=null)=>write(api,'/clusters/:clusterId/open-editor',{machine},{clusterId},retained);
export function createClusterLink(api,input,retained=null){
  const{machine,kind,path,expectedReportRevision}=input;
  return write(api,'/cluster-links',{machine,kind,path,expectedReportRevision},undefined,retained);
}
export async function removeClusterLink(api,clusterId,input,retained=null){
  const{machine,expectedRevision}=input;
  const operation=retained??createOperation({method:'DELETE',path:'/cluster-links/:clusterId',params:{clusterId},body:{machine,confirmed:true,expectedRevision}});
  try{return{...await request(api,operation.method,operation.path,{operation}),operation};}
  catch(error){if(error&&typeof error==='object'&&error.operation==null)error.operation=operation;throw error;}
}

// ---- First open and the offers after it (B07). They live here because the browser modules the service serves are listed in a file this
// step does not own; a separate onboarding module would not load.
// First open and the offers that follow it, drawn inside the Overseer conversation (frames "First open" and "The Overseer offers the rest").
// This module holds what can be decided without the service: the agents on offer, the provisional choice held on this computer,
// and the drawing. The calls to the service and the redraws are in main.mjs.

const RUNNABLE = Object.freeze(['claude', 'codex', 'cursor']);
export const STALE_CODES = Object.freeze(['revision_conflict', 'discovery_not_found', 'cluster_changed', 'account_unavailable']);

// The agents found on this computer, in the order of the frame. Only a connected client that can be launched is selectable; a client that
// was found without a sign-in, or that cannot be confined, is listed with the reason, and Lyra is listed with its own reason when it is not ready.
export function agentOptions({ clients = [], items = [], language = 'en' } = {}) {
  const t = (key, values) => startText(language, key, values);
  const connected = connectedChoices(clients), options = [];
  for (const id of RUNNABLE) {
    const client = connected.find(item => item.id === id), found = items.find(item => item?.id === id && item.found === true);
    if (!client && !found) continue;
    const choice = client ? initialRunsIn([client]) : null;
    options.push({ id, title: clientLabel(id, language), icon: 'executor', choice, available: Boolean(choice && launchable(client)),
      note: !client ? t('notSignedIn') : choice && launchable(client) ? t('signedIn') : t('scopeUnavailable') });
  }
  const lyra = connected.find(item => item.id === 'lyra'), lyraItem = items.find(item => item?.id === 'lyra');
  if (lyra || lyraItem) {
    const choice = lyra ? initialRunsIn([lyra]) : null;
    options.push({ id: 'lyra', title: clientLabel('lyra', language), icon: 'genesis', choice, available: Boolean(choice && launchable(lyra)),
      note: choice && launchable(lyra) ? null : lyraGrant(language, lyraItem) || t('lyraUnavailable') });
  }
  return options;
}

// The option already marked when the choice opens: the stored default when it can run, otherwise the first agent that can.
export function defaultSelection(options, preferred = null) {
  const usable = options.filter(option => option.available);
  return (usable.find(option => option.id === preferred?.client) ?? usable[0])?.id ?? null;
}

// What is held on this computer while it is not yet known whether it creates a M1ND or joins one that exists. Nothing here is sent to the
// service or published; the Overseer is created from it once the entry resolves.
const HELD_FORMAT = 'onboarding-overseer-v1';
const heldKey = folder => `hivem1nd:onboarding:${folder}`;
export function readHeldChoice(storage, folder) {
  try {
    const raw = storage?.getItem(heldKey(folder));
    const record = raw ? JSON.parse(raw) : null;
    return record?.format === HELD_FORMAT && record.runsIn && typeof record.runsIn === 'object' ? record : null;
  } catch { return null; }
}
export function holdChoice(storage, folder, runsIn) {
  try { storage.setItem(heldKey(folder), JSON.stringify({ format: HELD_FORMAT, runsIn, fresh: true })); return true; } catch { return false; }
}
export function releaseHeldChoice(storage, folder) {
  try { if (typeof storage?.removeItem === 'function') storage.removeItem(heldKey(folder)); else storage?.setItem(heldKey(folder), ''); } catch { /* A viewer without storage keeps nothing to release. */ }
}

// The repositories of an offer by folder, as the count and the folders the sentence names.
export function offerCounts(offer) {
  const ids = repositorySelection(offer);
  return { count: ids.size, folders: (offer?.groups ?? []).filter(group => group.repositories?.length).length };
}

// A computer that may join an existing M1ND holds its choice instead of creating the Overseer. The entry flow sets app.joinCandidate while
// create-versus-join is open; nothing reads it from the service yet.
export const joinPending = app => app?.joinCandidate === true;

export function accountFolder(offer) { return String(offer?.home ?? '').split(/[\\/]/).filter(Boolean).pop() ?? ''; }

const onboardingButton = (document, label, action, onclick, kind = '', extra = {}) => element(document, 'button', { type: 'button', class: `o-btn${kind ? ` ${kind}` : ''}`, 'data-action': action, text: label, onclick, ...extra });

function header(document, language) {
  return element(document, 'header', { class: 'o-ch', 'data-conversation-header': 'onboarding:overseer' },
    element(document, 'span', { class: 'o-av', 'aria-hidden': 'true' }, icon(document, 'crown')),
    element(document, 'div', { class: 'o-rt' }, element(document, 'h2', { class: 'o-cn', text: startText(language, 'overseer') }), element(document, 'p', { class: 'o-cs', text: startText(language, 'notStarted') })));
}

// One agent choice, in the conversation of the Overseer that does not exist yet. No window: Start is the only action.
export function renderFirstOpen(document, model, actions) {
  const t = (key, values) => startText(model.language, key, values);
  const usable = model.options.filter(option => option.available);
  const root = element(document, 'div', { class: 'o-onboarding', 'data-onboarding': 'first-open' }, header(document, model.language));
  const pick = element(document, 'div', { class: 'o-pick', 'data-name': 'Agent for the Overseer', 'data-onboarding-pick': 'true', role: 'group', 'aria-labelledby': 'onboarding-pick-title' },
    element(document, 'p', { class: 'o-pick-t', id: 'onboarding-pick-title', text: t('overseerAgentTitle') }),
    element(document, 'p', { class: 'o-pick-b', text: t('overseerAgentHint') }));
  if (!model.options.length) {
    pick.append(element(document, 'p', { class: 'o-pick-b', 'data-onboarding-empty': 'true', text: t('noAgentsFound') }));
    if (actions.onConnect) pick.append(element(document, 'div', { class: 'o-acts' }, onboardingButton(document, t('connectAgent'), 'connect-agent', actions.onConnect)));
  } else {
    const group = element(document, 'div', { class: 'o-opts', role: 'radiogroup', 'aria-labelledby': 'onboarding-pick-title' });
    for (const option of model.options) {
      const checked = option.id === model.selected, disabled = !option.available || model.busy || model.held;
      const node = element(document, 'button', { type: 'button', class: 'o-opt', role: 'radio', 'aria-checked': String(checked), 'data-onboarding-option': option.id, 'data-action': `onboarding-option-${option.id}`,
        'aria-disabled': disabled ? 'true' : null, tabindex: checked ? '0' : '-1', 'data-available': String(option.available),
        onclick: () => { if (!disabled) actions.onSelect(option.id); } },
      element(document, 'span', { class: 'o-radio', 'aria-hidden': 'true' }, checked ? element(document, 'i') : null),
      element(document, 'span', { class: 'o-av', 'aria-hidden': 'true' }, icon(document, option.icon)),
      element(document, 'span', { class: 'o-rt' }, element(document, 'span', { class: 'o-rn', text: option.title }), option.note ? element(document, 'span', { class: 'o-rp', text: option.note }) : null));
      group.append(node);
    }
    // Arrows move the choice among the agents that can run, the way a radio group does.
    group.addEventListener('keydown', event => {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
      if (!step || model.busy || model.held || !usable.length) return;
      event.preventDefault?.();
      const at = usable.findIndex(option => option.id === model.selected);
      actions.onSelect(usable[(at + step + usable.length) % usable.length].id, true);
    });
    pick.append(group);
    if (model.held) pick.append(element(document, 'p', { class: 'o-pick-b', role: 'status', 'data-onboarding-held': 'true', text: t('startHeld') }));
    if (model.error) pick.append(element(document, 'p', { class: 'field-error', role: 'alert', 'data-start-error': 'true', 'data-onboarding-error': 'true', text: model.error }));
    if (!usable.length) pick.append(element(document, 'p', { class: 'o-pick-b', 'data-onboarding-empty': 'true', text: t('noConnectedAgent') }),
      actions.onConnect ? element(document, 'div', { class: 'o-acts' }, onboardingButton(document, t('connectAgent'), 'connect-agent', actions.onConnect)) : null);
    else if (!model.held) {
      const start = onboardingButton(document, model.error ? t('retry') : t('start'), 'start-overseer', actions.onStart, 'primary', { 'aria-busy': model.busy ? 'true' : null });
      // Busy keeps the button enabled so focus stays on it; the click is ignored while the creation runs.
      if (!model.selected) start.disabled = true;
      pick.append(element(document, 'div', { class: 'o-acts' }, start));
    }
  }
  root.append(element(document, 'div', { class: 'o-tr' }, pick));
  return root;
}

// What the chooser remembers while the shell draws again after each tick: the folders that are open, the search, where the list was
// scrolled and which box had the focus. One entry per offer, dropped when the chooser closes.
const CHOOSER = new Map();
const chooserState = id => { if (!CHOOSER.has(id)) CHOOSER.set(id, { open: new Set(), query: '', scroll: 0, focus: null }); return CHOOSER.get(id); };

// The chooser (board 3-2b to 3-2e): a modal with a search, the folders found (a box of three states, name and path, "on of total",
// a chevron) each with its repositories under it, a hint, Cancel and Add N. Ticking changes the Set the shell keeps (`model.selected`).
function repositoryChooser(document, model, actions, t) {
  const state = chooserState(model.offer.id ?? 'offer'), selected = model.selected;
  const folders = model.offer.groups.filter(item => item.repositories.length);
  const dialog = element(document, 'div', { class: 'o-chooser-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'o-chooser-title', tabindex: '-1', 'data-offer-dialog': 'true' });
  const scrim = element(document, 'div', { class: 'o-chooser', 'data-offer-chooser': 'true' }, dialog);
  const box = (on, all, attributes, onchange) => {
    const input = element(document, 'input', { type: 'checkbox', class: 'o-box', ...attributes, onchange: () => onchange(input.checked) });
    input.checked = on === all && all > 0; input.indeterminate = on > 0 && on < all;
    return input;
  };
  const search = element(document, 'input', { type: 'search', class: 'o-search-input', 'data-offer-search': 'true', placeholder: t('chooserSearch'), 'aria-label': t('chooserSearch') });
  search.value = state.query;
  const list = element(document, 'div', { class: 'nx-box', role: 'group', 'aria-label': t('repositories'), 'data-offer-list': 'true' });
  const paint = () => {
    const query = state.query.trim().toLowerCase(), rows = [];
    for (const group of folders) {
      const shown = group.repositories.filter(repo => String(repo.name).toLowerCase().includes(query));
      if (query && !shown.length) continue;
      const ids = group.repositories.map(repo => repo.id), on = ids.filter(id => selected.has(id)).length, open = Boolean(query) || state.open.has(group.id);
      const toggle = element(document, 'button', { type: 'button', class: 'nx-chev', 'data-action': `expand-${group.id}`, 'aria-expanded': String(open), 'aria-label': group.title,
        onclick: () => { if (query) return; if (state.open.has(group.id)) state.open.delete(group.id); else state.open.add(group.id); paint(); } }, icon(document, 'chevron'));
      const check = box(on, ids.length, { 'data-discovery-folder': group.id, 'data-offer-folder': group.id, 'aria-label': group.title }, value => {
        // The folder sets all its repositories; the Set is changed in place and the shell is told once, with the last one.
        state.focus = `[data-offer-folder="${group.id}"]`;
        for (const id of ids.slice(0, -1)) { if (value) selected.add(id); else selected.delete(id); }
        actions.onToggle(ids.at(-1), value);
      });
      rows.push(element(document, 'div', { class: 'nx-row', 'data-offer-row': 'folder' }, check,
        element(document, 'span', { class: 'nx-name' }, element(document, 'b', { text: group.title }), group.path ? element(document, 'small', { class: 'dv-mono', text: group.path }) : null),
        element(document, 'span', { class: 'nx-end' }, t('chooserOf', { on, total: ids.length }), toggle)));
      if (open) for (const repo of shown) {
        const one = box(selected.has(repo.id) ? 1 : 0, 1, { 'data-offer-repository': repo.id, 'data-action': `offer-repository-${repo.id}`, 'aria-label': repo.name },
          value => { state.focus = `[data-offer-repository="${repo.id}"]`; actions.onToggle(repo.id, value); });
        rows.push(element(document, 'div', { class: 'nx-row nx-repo', 'data-offer-row': 'repository' }, one,
          element(document, 'span', { class: 'nx-name' }, element(document, 'b', { text: repo.name }),
            ...(repo.worktrees ?? []).map(tree => element(document, 'small', { class: 'dv-mono', text: [tree.path, tree.branch].filter(Boolean).join(' · ') })))));
      }
    }
    if (!rows.length) rows.push(element(document, 'p', { class: 'nx-hint', 'data-offer-none': 'true', text: t('chooserNone') }));
    list.replaceChildren(...rows);
    list.className = rows.length > 8 ? 'nx-box scrolls' : 'nx-box';
  };
  const field = element(document, 'label', { class: 'o-search', 'data-query': String(Boolean(state.query)) }, icon(document, 'search'), search);
  search.addEventListener('input', () => { state.query = search.value; state.scroll = 0; field.setAttribute('data-query', String(Boolean(state.query))); paint(); });
  list.addEventListener('scroll', () => { state.scroll = list.scrollTop; });
  paint();
  const add = onboardingButton(document, selected.size ? t('chooserAdd', { count: selected.size }) : t('chooserAddNone'), 'offer-add-selected', actions.onAddSelected, 'primary', { 'aria-busy': model.busy ? 'true' : null });
  if (!selected.size || model.busy) add.disabled = true;
  dialog.append(element(document, 'div', { class: 'o-dt', id: 'o-chooser-title', text: t('chooserTitle') }),
    element(document, 'div', { class: 'nx-stack' }, field, list, element(document, 'p', { class: 'nx-hint', text: t('chooserHint') })),
    element(document, 'div', { class: 'o-acts' }, onboardingButton(document, t('chooserCancel'), 'offer-back', actions.onBack), add));
  dialog.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault?.(); actions.onBack?.(); } });
  // The shell draws the card again after every tick: the list is put back where it was and the box that was ticked takes the focus.
  Promise.resolve().then(() => { try { list.scrollTop = state.scroll; (state.focus ? dialog.querySelector?.(state.focus) : dialog)?.focus?.(); } catch { /* A viewer with no layout keeps nothing to restore. */ } });
  return scrim;
}

// The B07 offers are the one ask card (B21a): the Overseer asks, to pick repositories or to approve an account.
const askFrom = (document, who) => element(document, 'div', { class: 'ask-from' }, element(document, 'span', { class: 'ask-fav', 'aria-hidden': 'true' }, askIcon(document, 'crown', 'icon')),
  element(document, 'span', { class: 'ask-who' }, element(document, 'b', { text: who })));

function repositoryCard(document, model, actions, t) {
  const { count, folders } = offerCounts(model.offer);
  const card = element(document, 'div', { class: 'o-msg wide ask-card', 'data-ask-shape': 'pick', 'data-offer': 'repositories', 'data-offer-id': model.offer.id },
    askFrom(document, t('overseer')), element(document, 'p', { class: 'ask-title', text: t(count === 1 ? 'repositoryOfferOne' : 'repositoriesOffer', { count, folders: t(folders === 1 ? 'offerFolderOne' : 'offerFolders', { count: folders }) }) }),
    element(document, 'p', { class: 'ask-purpose', text: t('repositoriesPurpose') }));
  const busy = model.busy ? { 'aria-busy': 'true' } : {};
  const acts = element(document, 'div', { class: 'o-acts' },
    onboardingButton(document, t(count === 1 ? 'addRepositoryOne' : 'addAllRepositories', { count }), 'offer-add-all', actions.onAddAll, 'primary', busy),
    onboardingButton(document, t('chooseRepositories'), 'offer-choose', actions.onChoose, '', busy),
    onboardingButton(document, t('notNow'), 'offer-not-now', actions.onDismiss, 'quiet', busy));
  if (model.busy) for (const node of acts.children) node.disabled = true;
  card.append(acts);
  // Choose opens the chooser over the conversation; the short offer stays under it.
  if (model.mode === 'choose') card.append(repositoryChooser(document, model, actions, t));
  else CHOOSER.delete(model.offer.id ?? 'offer');
  return card;
}

function accountCard(document, model, actions, t, language) {
  const offer = model.offer;
  const card = element(document, 'div', { class: 'o-msg wide ask-card', 'data-ask-shape': 'approve', 'data-offer': 'account', 'data-offer-home': offer.home },
    askFrom(document, t('overseer')), element(document, 'p', { class: 'o-offer-title ask-title', text: t('accountOfferTitle', { client: clientLabel(offer.client, language) }) }),
    element(document, 'p', { text: t('accountOfferBody', { folder: accountFolder(offer) }) }));
  const busy = model.busy ? { 'aria-busy': 'true' } : {};
  const add = onboardingButton(document, t('accountOfferAdd'), 'account-add', actions.onAdd, 'primary', busy), skip = onboardingButton(document, t('accountOfferSkip'), 'account-skip', actions.onSkip, 'quiet', busy);
  if (model.busy) { add.disabled = true; skip.disabled = true; }
  card.append(element(document, 'div', { class: 'o-acts' }, add, skip));
  return card;
}

// What was found, as action cards under the conversation: the repositories (add all, choose, not now) and each extra account. A card
// that failed says so and offers Retry; one that was out of date says the list was refreshed. Nothing is added without an answer.
export function renderOffers(document, { language, repository = null, accounts = [], notes = [] }, actions) {
  const t = (key, values) => startText(language, key, values);
  const cards = [];
  const failure = (error, retry) => error ? element(document, 'div', { class: 'o-offer-error' },
    element(document, 'p', { class: 'field-error', role: 'alert', 'data-offer-error': error, text: error === 'stale' ? t('offerStale') : t('offerFailed') }),
    error === 'failed' ? element(document, 'div', { class: 'o-acts' }, onboardingButton(document, t('retry'), 'offer-retry', retry)) : null) : null;
  for (const note of notes) cards.push(element(document, 'p', { class: 'o-offer-note', role: 'status', 'data-offer-note': note.key, text: t(note.key, note.values) }));
  if (repository?.offer) {
    const card = repositoryCard(document, repository, actions.repository, t);
    card.append(...[failure(repository.error, actions.repository.onRetry)].filter(Boolean));
    cards.push(card);
  } else if (repository?.error) cards.push(element(document, 'div', { class: 'o-msg wide', 'data-offer': 'repositories' }, failure(repository.error, actions.repository.onRetry)));
  for (const account of accounts) {
    const card = accountCard(document, account, actions.account(account.offer), t, language);
    card.append(...[failure(account.error, actions.account(account.offer).onRetry)].filter(Boolean));
    cards.push(card);
  }
  return cards.length ? element(document, 'section', { class: 'o-offers', 'data-onboarding-offers': 'true', 'aria-label': t('overseer') }, ...cards) : null;
}

// ---- New conversation (B08). The role templates the service offers, and the one request that makes the unit and its direct chat.
export const getRoleTemplates=(api)=>request(api,'GET','/role-templates');
export function createConversation(api,input,retained=null){
  const body={};
  for(const key of['templateId','templateRevision','repositoryId','agentChoice','expectedRepositoryRevision','leadId','position','expectedLayoutRevision','instructions'])if(Object.hasOwn(input,key)&&input[key]!==undefined&&!(key==='instructions'&&input[key]===null))body[key]=input[key];
  return write(api,'/conversations',body,undefined,retained);
}
