/* ONEM1ND widget kit. Defines window.onem1nd, the widget's side of the conversation with the app.
   Plain ES2020, no imports, no network, no storage. The host document answers with messages of the same shape. */
(function () {
  'use strict';

  var HOST = window.parent;
  var SENDS_MAX = 2000;
  var BAR_MAX = 60;
  var TOKEN = /^[a-z0-9][a-z0-9-]{0,40}$/;
  var MENU_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
  var MENU_MAX = 8;
  var MENU_TEXT_MAX = 40;
  var MENU_ICON_MAX = 24;
  var SAFE_VALUE = /^[#%(),.\/\w\s'"-]{1,200}$/;

  var current = { state: 'expanded', detached: false, display: 'inline', language: 'en' };
  var controlListeners = [];
  var stateListeners = [];
  var lookListeners = [];
  var menuListeners = [];
  var menuItems = [];
  var lastHeight = -1;
  var frame = 0;
  var dragging = false;

  function post(type, fields) {
    var message = { onem1nd: 1, type: type };
    if (fields) for (var key in fields) if (Object.prototype.hasOwnProperty.call(fields, key)) message[key] = fields[key];
    try { HOST.postMessage(message, '*'); } catch (error) { /* the host is gone; nothing else to do */ }
  }

  function call(list, value) {
    list.slice().forEach(function (listener) {
      try { listener(value); } catch (error) { /* a listener that throws does not stop the others */ }
    });
  }

  function listen(list, listener) {
    if (typeof listener !== 'function') return function () {};
    list.push(listener);
    return function () {
      var at = list.indexOf(listener);
      if (at >= 0) list.splice(at, 1);
    };
  }

  // The widget's own menu items: at most 8 of { id, text, icon? }. An entry outside the limits is dropped.
  function cleanMenu(items) {
    var kept = [];
    if (!Array.isArray(items)) return kept;
    for (var index = 0; index < items.length && kept.length < MENU_MAX; index += 1) {
      var entry = items[index];
      if (!entry || typeof entry !== 'object') continue;
      if (typeof entry.id !== 'string' || !MENU_ID.test(entry.id)) continue;
      if (typeof entry.text !== 'string') continue;
      var text = entry.text.trim();
      if (text.length < 1 || text.length > MENU_TEXT_MAX) continue;
      var item = { id: entry.id, text: text };
      if (entry.icon !== undefined) {
        if (typeof entry.icon !== 'string' || entry.icon.length > MENU_ICON_MAX) continue;
        item.icon = entry.icon;
      }
      kept.push(item);
    }
    return kept;
  }

  // A coordinate as a whole number inside the window.
  function inside(value, size) {
    var whole = Math.round(Number(value));
    if (!(whole >= 0)) whole = 0;
    if (size > 0 && whole > size - 1) whole = size - 1;
    return whole;
  }

  // A right-click, or the keyboard's menu key, is never the browser's menu: the host draws the menu over the frame.
  function onContextMenu(event) {
    event.preventDefault();
    // The host opens the menu only while this frame is the one that has the focus: a right-click is a click, so the frame takes it
    // first, even when nothing in the widget would have.
    try { window.focus(); } catch (error) { /* A window that cannot be focused still asks. */ }
    post('menu', {
      x: inside(event.clientX, window.innerWidth),
      y: inside(event.clientY, window.innerHeight),
      items: menuItems.map(function (item) {
        var copy = { id: item.id, text: item.text };
        if (item.icon !== undefined) copy.icon = item.icon;
        return copy;
      }),
    });
  }

  // Escape pressed inside the frame never reaches the host's document, so the kit relays it, unless the widget used it itself
  // (a handler that cancelled the event). The kit's listener is registered before the widget's own, so the event is read once its
  // dispatch has ended, after every handler of the widget had its turn. Nothing else the person types is relayed.
  function onKeyDown(event) {
    if (event.key !== 'Escape') return;
    window.setTimeout(() => { if (!event.defaultPrevented) post('escape'); }, 0);
  }

  // Look tokens arrive under the app's names ("bg", "panel", "accent-soft"); each one sets the matching --ow- variable.
  function applyLook(look) {
    if (!look || typeof look !== 'object') return;
    var root = document.documentElement;
    Object.keys(look).forEach(function (name) {
      var key = String(name).replace(/^--/, '').replace(/^ow-/, '');
      var value = look[name];
      if (!TOKEN.test(key) || typeof value !== 'string' || !SAFE_VALUE.test(value)) return;
      root.style.setProperty('--ow-' + key, value);
    });
    call(lookListeners, look);
  }

  function applyState(next) {
    if (!next || typeof next !== 'object') return;
    if (next.state === 'expanded' || next.state === 'minimized') current.state = next.state;
    if (typeof next.detached === 'boolean') current.detached = next.detached;
    document.documentElement.setAttribute('data-ow-state', current.state);
    call(stateListeners, { state: current.state, detached: current.detached });
  }

  function onMessage(event) {
    if (event.source !== HOST) return;
    var data = event.data;
    if (!data || data.onem1nd !== 1 || typeof data.type !== 'string') return;
    if (data.type === 'init') {
      if (data.display === 'inline' || data.display === 'floating') {
        current.display = data.display;
        document.documentElement.setAttribute('data-ow-display', data.display);
      }
      if (typeof data.language === 'string') current.language = data.language.slice(0, 16);
      if (data.chrome === 'default' || data.chrome === 'own') document.documentElement.setAttribute('data-ow-chrome', data.chrome);
      applyLook(data.look);
      applyState(data.state && typeof data.state === 'object' ? data.state : { state: data.state, detached: data.detached });
    } else if (data.type === 'look') {
      applyLook(data.look);
    } else if (data.type === 'state') {
      applyState(data);
    } else if (data.type === 'control') {
      if (typeof data.id === 'string') call(controlListeners, { id: data.id, value: data.value });
    } else if (data.type === 'menu-select') {
      // Only one of the declared items can be picked.
      if (typeof data.id === 'string' && menuItems.some(function (item) { return item.id === data.id; })) call(menuListeners, data.id);
    }
  }

  // The height the widget needs, reported when it changes. One report per frame at most.
  function reportSize() {
    frame = 0;
    var height = Math.ceil(document.documentElement.getBoundingClientRect().height);
    if (height === lastHeight || !(height >= 0)) return;
    lastHeight = height;
    post('size', { height: height });
  }

  function scheduleSize() {
    if (frame) return;
    frame = window.requestAnimationFrame(reportSize);
  }

  // The filled part of a slider's track follows its value.
  function fill(input) {
    var min = Number(input.min || 0);
    var max = Number(input.max || 100);
    var share = max > min ? ((Number(input.value) - min) / (max - min)) * 100 : 0;
    input.style.setProperty('--ow-fill', Math.max(0, Math.min(100, share)) + '%');
  }

  function fillAll(root) {
    var sliders = (root || document).querySelectorAll('input.ow-slider');
    for (var index = 0; index < sliders.length; index += 1) fill(sliders[index]);
  }

  function start() {
    document.documentElement.setAttribute('data-ow-state', current.state);
    fillAll(document);
    document.addEventListener('input', function (event) {
      if (event.target && event.target.classList && event.target.classList.contains('ow-slider')) fill(event.target);
    });
    if (typeof MutationObserver === 'function') {
      new MutationObserver(function () { fillAll(document); }).observe(document.body || document.documentElement, { childList: true, subtree: true });
    }
    if (typeof ResizeObserver === 'function') {
      var observer = new ResizeObserver(scheduleSize);
      observer.observe(document.documentElement);
      if (document.body) observer.observe(document.body);
    }
    scheduleSize();
  }

  function api() {
    var wire = function (element, action) {
      if (!element || typeof element.addEventListener !== 'function') return;
      var handler = function (event) {
        if (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') return;
        if (event.type === 'keydown') event.preventDefault();
        action();
      };
      element.addEventListener('click', handler);
      if (!/^(button|a|input)$/i.test(element.tagName)) {
        if (!element.hasAttribute('tabindex')) element.setAttribute('tabindex', '0');
        if (!element.hasAttribute('role')) element.setAttribute('role', 'button');
        element.addEventListener('keydown', handler);
      }
    };

    var self = {
      send: function (text) {
        if (typeof text !== 'string') return false;
        var clean = text.trim();
        if (!clean || clean.length > SENDS_MAX) return false;
        post('send', { text: clean });
        return true;
      },
      bar: function (text) { post('bar', { text: String(text == null ? '' : text).slice(0, BAR_MAX) }); },
      minimize: function () { post('minimize'); },
      restore: function () { post('restore'); },
      detach: function () { post('detach'); },
      attach: function () { post('attach'); },
      close: function () { post('close'); },
      controlState: function (id, fields) {
        var next = fields && typeof fields === 'object' ? fields : {};
        post('control-state', { id: String(id), selected: next.selected === true, text: next.text == null ? '' : String(next.text).slice(0, 24) });
      },
      // A widget with its own chrome names the elements that minimize, close and detach it; the host draws no container
      // around it once it has declared at least minimize and close.
      controls: function (elements) {
        var given = elements && typeof elements === 'object' ? elements : {};
        wire(given.minimize, function () { self.minimize(); });
        wire(given.close, function () { self.close(); });
        wire(given.detach, function () { if (current.detached) self.attach(); else self.detach(); });
        var declaration = {};
        if (given.minimize) declaration.minimize = true;
        if (given.close) declaration.close = true;
        if (given.detach) declaration.detach = true;
        post('controls', declaration);
      },
      // The element moves the window when it is dragged. The host receives the pointer position on the screen.
      dragHandle: function (element) {
        if (!element || typeof element.addEventListener !== 'function') return;
        element.style.touchAction = 'none';
        element.addEventListener('pointerdown', function (event) {
          if (event.button !== 0) return;
          // A button or field inside the handle keeps its own click.
          var inner = event.target && event.target.closest ? event.target.closest('button, a, input, select, textarea, [role="button"]') : null;
          if (inner && inner !== element) return;
          dragging = true;
          try { element.setPointerCapture(event.pointerId); } catch (error) { /* capture is only a convenience */ }
          post('drag', { phase: 'start', screenX: event.screenX, screenY: event.screenY });
          event.preventDefault();
        });
        element.addEventListener('pointermove', function (event) {
          if (dragging) post('drag', { phase: 'move', screenX: event.screenX, screenY: event.screenY });
        });
        var end = function (event) {
          if (!dragging) return;
          dragging = false;
          post('drag', { phase: 'end', screenX: event.screenX, screenY: event.screenY });
        };
        element.addEventListener('pointerup', end);
        element.addEventListener('pointercancel', end);
      },
      // Declares the widget's own menu items, replacing any earlier call; an empty list clears them.
      menu: function (items) { menuItems = cleanMenu(items); },
      onMenu: function (listener) { return listen(menuListeners, listener); },
      onControl: function (listener) { return listen(controlListeners, listener); },
      onState: function (listener) { return listen(stateListeners, listener); },
      onLook: function (listener) { return listen(lookListeners, listener); },
    };
    Object.defineProperty(self, 'state', {
      enumerable: true,
      get: function () { return { state: current.state, detached: current.detached, display: current.display, language: current.language }; },
    });
    return Object.freeze(self);
  }

  Object.defineProperty(window, 'onem1nd', { value: api(), writable: false, configurable: false });
  window.addEventListener('message', onMessage);
  // In the capture phase and before any script of the widget runs, so nothing in the widget can open the browser's own menu.
  window.addEventListener('contextmenu', onContextMenu, true);
  window.addEventListener('keydown', onKeyDown, false);

  function ready() {
    start();
    post('ready');
  }

  if (document.readyState === 'complete') ready();
  else window.addEventListener('load', ready);
}());
