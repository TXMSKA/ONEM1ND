import { element, icon, pathIcon } from './components.mjs';
import { formatShortTime, formatShortDate } from './i18n.mjs';

const copy = {
  en: {
    sync: 'Sync', account: 'Cosmic account', connected: 'Connected', loading: 'Loading…',
    plan: 'Plan', included: 'Relay+ included', lastSync: 'Last sync', current: 'Up to date',
    openFailed: 'The data could not be opened.', actionFailed: 'The request could not be completed.',
    approvalEnded: 'Approval did not finish.', word: 'Word',
    signedOutState: 'Signed out', signIn: 'Sign in',
    cancel: 'Cancel', retry: 'Retry', tryAgain: 'Try again', openAgain: 'Open again', back: 'Back', signOut: 'Sign out',
    browserSub: 'Continue in the browser', browserState: 'Waiting for the browser',
    browserBody: 'The Cosmic page opened in the browser. Relay+ continues by itself when sign-in finishes.',
    browserHint: 'If the browser did not open, go to:', browserPrivacy: 'The email and any code are entered on the Cosmic page only.',
    consentSub: 'Cosmic updated its Terms or Privacy policy.', consentState: 'Paused',
    consentBody: 'Accept them in the browser to continue. Relay+ is paused until then.', opening: 'Opening the browser...',
    terms: 'Terms', privacy: 'Privacy',
    lockedSub: 'This device does not have the data key yet.', lockedState: 'Data locked',
    openWith: 'Open the data with:', chPassword: 'Password', chDevice: 'Device', chPhrase: 'Phrase',
    passwordLabel: 'Cosmic password', forgot: 'Forgot password?', openData: 'Open data',
    lockedNote: 'Without the password, another device or the phrase, the data cannot be recovered.',
    forgotSub: 'Setting a new password', forgotState: 'Opening the browser', forgotBody: 'Open the data from another device or with the recovery phrase, then set a new password.',
    forgotOpening: 'Opening the browser to set a new password...', forgotAfter: 'When it is done, come back here and enter the new password.',
    approvalSub: 'Approve from another device', approvalState: 'Waiting for approval',
    approvalBody: 'Open Cosmic on a device where the data is open. A window opens on that device and shows this same code.',
    approvalCompare: 'Only approve a request started here. The other device must show this same code.',
    approvalWaiting: 'Waiting for the other device...', usePhrase: 'Use phrase',
    phraseSub: 'Recovery phrase', phraseLead: 'Enter the 24 words of the recovery phrase, in order. Create the phrase on the Cosmic account site.',
    phraseNote: 'Words show as dots while they are typed and are not shown again.',
    noPlanState: 'Local network only', noPlanSub: 'Does not include Relay+', noPlanTitle: 'No sync over the internet',
    noPlanBody: 'This plan does not include Relay+. Devices on the same local network keep syncing.',
    offlineState: 'Offline', offlineTitle: 'The service cannot be reached', offlineBody: 'Changes wait on this device and are sent when the connection returns.', notSyncing: 'Not syncing',
    errorTitle: 'Sign-in did not finish', errorSub: 'Nothing changed on this device.', errorState: 'Not signed in',
  },
  es: {
    sync: 'Sincronización', account: 'Cuenta de Cosmic', connected: 'Conectado', loading: 'Cargando…',
    plan: 'Plan', included: 'Relay+ incluido', lastSync: 'Última sincronización', current: 'Al día',
    openFailed: 'No se pudieron abrir los datos.', actionFailed: 'No se pudo completar la solicitud.',
    approvalEnded: 'No se completó la aprobación.', word: 'Palabra',
    signedOutState: 'Sin sesión', signIn: 'Iniciar sesión',
    cancel: 'Cancelar', retry: 'Reintentar', tryAgain: 'Reintentar', openAgain: 'Reabrir', back: 'Volver', signOut: 'Cerrar sesión',
    browserSub: 'Continuar en el navegador', browserState: 'Esperando al navegador',
    browserBody: 'La página de Cosmic se abrió en el navegador. Relay+ sigue solo al terminar el inicio de sesión.',
    browserHint: 'Si el navegador no se abrió, ir a:', browserPrivacy: 'El correo y cualquier código se ingresan solo en la página de Cosmic.',
    consentSub: 'Cosmic actualizó los Términos o la Política de privacidad.', consentState: 'En pausa',
    consentBody: 'Aceptarlos en el navegador para continuar. Relay+ queda en pausa hasta entonces.', opening: 'Abriendo el navegador...',
    terms: 'Términos', privacy: 'Privacidad',
    lockedSub: 'Este dispositivo todavía no tiene la clave de los datos.', lockedState: 'Datos bloqueados',
    openWith: 'Abrir los datos con:', chPassword: 'Contraseña', chDevice: 'Dispositivo', chPhrase: 'Frase',
    passwordLabel: 'Contraseña de Cosmic', forgot: '¿Contraseña olvidada?', openData: 'Abrir datos',
    lockedNote: 'Sin la contraseña, otro dispositivo o la frase, los datos no se pueden recuperar.',
    forgotSub: 'Creando una contraseña nueva', forgotState: 'Abriendo el navegador', forgotBody: 'Abrir los datos desde otro dispositivo o con la frase de recuperación y crear una contraseña nueva.',
    forgotOpening: 'Abriendo el navegador para crear una contraseña nueva...', forgotAfter: 'Al terminar, volver aquí e ingresar la contraseña nueva.',
    approvalSub: 'Aprobar desde otro dispositivo', approvalState: 'Esperando la aprobación',
    approvalBody: 'Abrir Cosmic en un dispositivo con los datos abiertos. En ese dispositivo se abre una ventana con este mismo código.',
    approvalCompare: 'Aprobar solo una solicitud iniciada aquí. El otro dispositivo debe mostrar este mismo código.',
    approvalWaiting: 'Esperando el otro dispositivo...', usePhrase: 'Usar frase',
    phraseSub: 'Frase de recuperación', phraseLead: 'Ingresar las 24 palabras de la frase de recuperación, en orden. La frase se crea en el sitio de la cuenta de Cosmic.',
    phraseNote: 'Las palabras se ven como puntos al escribirlas y no se vuelven a mostrar.',
    noPlanState: 'Solo red local', noPlanSub: 'No incluye Relay+', noPlanTitle: 'Sin sincronización por internet',
    noPlanBody: 'Este plan no incluye Relay+. Los dispositivos de la misma red local se siguen sincronizando.',
    offlineState: 'Sin conexión', offlineTitle: 'No se puede acceder al servicio', offlineBody: 'Los cambios esperan en este dispositivo y se envían cuando vuelve la conexión.', notSyncing: 'Sin sincronizar',
    errorTitle: 'No se pudo iniciar sesión', errorSub: 'No cambió nada en este dispositivo.', errorState: 'Sin sesión',
  },
};

function usageText(language, bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log(Math.max(1, bytes)) / Math.log(1024))));
  return new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(bytes / 1024 ** index) + ' ' + units[index];
}

export function renderSettingsAccount(document, language, model = {}, onAction) {
  const { state = 'signed-out', status = {}, approval, attempt } = model;
  const es = language === 'es', t = es ? copy.es : copy.en;
  const el = (tag, attributes, ...children) => element(document, tag, attributes, ...children);
  const p = (text, className = '') => el('p', { text, class: className });
  function button(action, label, className = 'btn secondary', handler = () => onAction?.(action), enabled = true) {
    return el('button', { class: className, type: 'button', text: label, 'data-action': 'relay-' + action,
      'data-relay-action': action, onclick: handler, disabled: enabled && !model.busy ? null : '' });
  }
  const card = el('div', { class: 'dv-box relay-account-card', 'data-relay-state': state });
  function row(glyph, title, sub, mark, label, action) {
    card.append(el('div', { class: 'relay-account-row', 'data-relay-row': glyph },
      el('span', { class: 'dv-av relay-account-icon' }, glyph === 'lock' ? pathIcon(document, 'M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3') : icon(document, glyph)),
      el('div', { class: 'relay-account-identity' }, el('strong', { text: title, title }), sub ? el('span', { text: sub, title: sub }) : null),
      el('span', { class: 'relay-account-status', 'data-mark': mark }, label ? el('i', { 'aria-hidden': 'true' }) : null, label),
      el('div', { class: 'relay-account-actions' }, action)));
  }
  const body = (...nodes) => card.append(el('div', { class: 'relay-account-body' }, ...nodes));
  const wait = value => el('div', { class: 'relay-account-wait', role: 'status' }, icon(document, 'refresh'), value);
  const signOut = () => button('sign-out', t.signOut);
  const account = status.account ?? {}, email = account.email || t.account;
  const methods = status.methods ?? status.sync?.methods ?? {};
  function secretInput(id, label) {
    // Keep unfinished typing in its live input when the shell repaints. A view or account change discards the input.
    const previous = document.getElementById?.(id);
    const input = previous?.getAttribute('data-relay-owner') === (status.accountId ?? email)
      ? previous : el('input', { type: 'password', id, 'data-action': id, 'data-relay-owner': status.accountId ?? email,
        autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', required: '' });
    input.setAttribute('aria-label', label);
    return input;
  }
  function submit(action, inputs) {
    const values = inputs.map(field => field.value ?? '');
    const missing = values.findIndex(value => action === 'unlock' ? !value : !value.trim() || /\s/.test(value.trim()));
    if (missing !== -1) { inputs[missing].focus?.(); return; }
    const secret = action === 'unlock' ? values[0] : values.map(word => word.trim()).join(' ');
    for (const field of inputs) field.value = '';
    return onAction?.(action, secret);
  }
  const form = (action, inputs, ...content) => el('form', { class: 'relay-account-form', autocomplete: 'off',
    onsubmit: event => { event.preventDefault(); return submit(action, inputs); } }, ...content);
  function submitButton(action, inputs) {
    const control = button(action, t.openData, 'btn primary', event => { event?.preventDefault?.(); return submit(action, inputs); });
    control.setAttribute('type', 'submit');
    return control;
  }
  if (state === 'loading') {
    body(wait(t.loading));
  } else if (state === 'signed-out') {
    row('refresh', t.account, '', 'idle', t.signedOutState, button('sign-in', t.signIn, 'btn primary'));
  } else if (state === 'waiting-browser') {
    row('refresh', t.account, t.browserSub, 'waiting', t.browserState, button('cancel-sign-in', t.cancel, undefined, undefined, !!attempt?.attemptId));
    body(p(t.browserBody), attempt?.url && p(t.browserHint, 'relay-account-mute'),
      attempt?.url && el('code', { class: 'relay-account-url', text: attempt.url }),
      attempt?.url && button('open-again', t.openAgain), p(t.browserPrivacy, 'relay-account-mute'));
  } else if (state === 'consent') {
    row('person', email, t.consentSub, 'waiting', t.consentState, signOut());
    const policies = status.policies ?? status.sync?.policies ?? [];
    body(p(t.consentBody), wait(t.opening), el('div', { class: 'relay-account-policies' }, policies.map(policy => {
      const link = button('policy', t[policy.id] ?? policy.id, 'relay-account-policy', () => onAction?.('policy', policy.id));
      link.append(icon(document, 'detach'));
      return link;
    })), button('open-again', t.openAgain));
  } else if (state === 'password') {
    row('lock', email, t.lockedSub, 'waiting', t.lockedState, signOut());
    const password = secretInput('relay-account-password', t.passwordLabel);
    const forgot = button('forgot', t.forgot, 'relay-account-link');
    forgot.append(icon(document, 'detach'));
    const choices = el('div', { class: 'relay-account-choices' },
      button('password', t.chPassword, 'relay-choice selected', undefined, methods.password !== false),
      button('request-approval', t.chDevice, 'relay-choice', undefined, methods.approval !== false),
      button('phrase', t.chPhrase, 'relay-choice', undefined, methods.phrase !== false));
    body(p(t.openWith), choices, methods.password !== false ? form('unlock', [password],
      el('label', { for: 'relay-account-password', text: t.passwordLabel }),
      el('div', { class: 'relay-account-password' }, password, submitButton('unlock', [password]), forgot)) : null,
      p(t.lockedNote, 'relay-account-mute'));
  } else if (state === 'forgot') {
    row('lock', email, t.forgotSub, 'waiting', t.forgotState);
    body(p(t.forgotBody), wait(t.forgotOpening), p(t.forgotAfter),
      el('div', { class: 'relay-account-choices' }, button('open-again', t.openAgain), button('back', t.back, 'relay-account-back')));
  } else if (state === 'approval') {
    row('lock', email, t.approvalSub, 'waiting', t.approvalState, button('cancel-approval', t.cancel));
    const end = new Date(approval?.expiresAt).getTime();
    const minutes = Math.max(0, Math.ceil((end - (model.now ?? Date.now())) / 60_000));
    const expiry = minutes === 1 ? (es ? 'Vence en 1 minuto.' : 'Expires in 1 minute.')
      : es ? 'Vence en ' + minutes + ' minutos.' : 'Expires in ' + minutes + ' minutes.';
    body(p(t.approvalBody), approval?.code && el('code', { class: 'relay-account-code', text: approval.code }),
      p(t.approvalCompare), wait(t.approvalWaiting), approval?.expiresAt && Number.isFinite(end) ? p(expiry, 'relay-account-mute') : null,
      methods.phrase !== false && button('phrase', t.usePhrase, 'relay-account-link'));
  } else if (state === 'phrase') {
    row('lock', email, t.phraseSub, 'waiting', t.lockedState, button('back', t.cancel));
    const words = Array.from({ length: 24 }, (_, i) => secretInput('relay-account-word-' + (i + 1), t.word + ' ' + (i + 1)));
    body(p(t.phraseLead), form('recover', words, el('div', { class: 'relay-account-words' },
      words.map((word, i) => el('label', {}, el('span', { text: i + 1 }), word))),
      p(t.phraseNote, 'relay-account-mute'), submitButton('recover', words)));
  } else if (state === 'error') {
    row('alert', t.errorTitle, t.errorSub, 'failed', t.errorState, button('sign-in', t.tryAgain, 'btn primary'));
  } else {
    const local = state === 'read-only', offline = state === 'offline';
    const name = account.displayName;
    row('person', name || email, name ? account.email : '', local ? 'waiting' : offline ? 'idle' : 'ready',
      local ? t.noPlanState : offline ? t.offlineState : t.connected, signOut());
    const names = (status.plans ?? []).map(plan => plan.label).filter(Boolean).join(', ');
    const title = names ? (es ? 'Plan ' + names : names + ' plan') : t.plan;
    const { usedBytes, poolBytes } = status.usage ?? {};
    let usage;
    if (!local && Number.isFinite(usedBytes)) {
      const used = usageText(language, usedBytes);
      const pool = Number.isFinite(poolBytes) ? usageText(language, poolBytes) : null;
      const amount = pool ? used + (es ? ' de ' : ' of ') + pool : used;
      const label = amount + (es ? ' usados' : ' used');
      usage = el('div', { class: 'relay-account-usage' }, el('span', { text: label }),
        pool && el('progress', { 'aria-label': label, max: Math.max(1, poolBytes), value: usedBytes }));
    }
    if (names || local || usage) row('refresh', title, local ? t.noPlanSub : t.included, null, '', usage);
    if (local) row('alert', t.noPlanTitle, t.noPlanBody);
    else {
      const last = status.lastSync;
      const sameDay = last && new Date(last).toDateString() === new Date(model.now ?? Date.now()).toDateString();
      const when = last ? (sameDay ? (es ? 'Hoy a las ' : 'Today at ') + formatShortTime(language, last) : formatShortDate(language, last)) : '';
      const synced = !offline && status.sync?.enabled !== false && status.sync?.state === 'ready';
      row(synced ? 'check' : 'nonet', t.lastSync, when, synced ? 'ready' : 'idle', synced ? t.current : t.notSyncing);
      if (offline) row('nonet', t.offlineTitle, t.offlineBody, null, '', button('retry', t.retry));
    }
  }
  if (model.notice) card.append(el('div', { class: 'relay-account-notice', role: 'alert', text: t[model.notice] }));
  return el('div', { class: 'relay-account-group' }, el('h3', { class: 'relay-account-heading', text: t.sync }), card);
}
