---
name: widgets
description: How an agent writes a widget, an interactive HTML file that ONEM1ND shows inside a chat message or as a floating window, with the part shape, the kit API and classes, the limits, packages with their manifest and permissions, and complete examples.
category: planning
---

# Widgets

A widget is one self-contained HTML file that an agent attaches to a chat message with `send_message`. The app shows it under the message text, or as a floating window over the app. The person works with it, and what the widget sends back arrives as an ordinary message from the person.

## Sending a widget

Attach a part of kind `widget` to the message:

```json
{
  "kind": "widget",
  "path": "C:\\work\\chooser.html",
  "label": "Pick a layout",
  "widget": { "id": "layout-chooser", "display": "inline", "height": 220 }
}
```

- `path`: the absolute path of an `.html` file. The file is copied into the mind when the message is sent, so it can change or be deleted afterwards without affecting the message.
- `label`: the widget's name, 1 to 60 characters. Required.
- `widget`: the options below. Only `id` is required. A field that is not listed is refused with a reason.

| Option | Values | Notes |
| --- | --- | --- |
| `id` | `^[a-z0-9][a-z0-9-]{0,63}$` | Required. A later widget in the same chat with the same `id` replaces the content of the floating window that is open instead of opening a second one. |
| `display` | `"inline"` or `"floating"` | Default `"inline"`: inside the message. `"floating"`: a window over the app. |
| `width` | whole number | Floating: 200 to 1600, default 420. Inline: ignored, the widget takes the message width. |
| `height` | whole number | Floating: 120 to 1200, default 300. Inline: 60 to 800, the starting height, default 160; the widget reports its real height. |
| `detachable` | `true` or `false` | Default `false`. Floating only. A detachable widget can be moved out of the app onto the desktop (desktop app only). |
| `chrome` | `"default"` or `"own"` | Default `"default"`: the app draws the window (title bar, minimize, close). `"own"`: the widget draws all of it. Floating only. |
| `controls` | list of at most 6 | Buttons for the middle of the default title bar. Floating only; ignored with `chrome: "own"`. |
| `barWidth`, `barHeight` | whole numbers | Only with `chrome: "own"`: the size of the widget's own minimized bar. Width 160 to 600, height 32 to 72. Defaults 330 by 48. |

A control is `{ "id", "kind", "icon"?, "text"?, "selected"?, "options"? }`:

- `id`: follows the widget `id` pattern (`^[a-z0-9][a-z0-9-]{0,63}$`), different for each control.
- `kind`: `"button"`, `"toggle"` or `"select"`.
- `icon`: one of `play`, `pause`, `refresh`, `desktop`, `phone`, `filter`, `clear`, `plus`, `minus`, `search`, `settings`, `download`, `copy`, `check`, `next`, `prev`, `timer`, `list`, `grid`, `edit`.
- `text`: at most 24 characters. A button or toggle needs an icon or a text.
- `selected`: `true` or `false`, the starting state of a toggle.
- `options`: 1 to 8 texts of 1 to 40 characters each. Required for `"select"`, refused for the other kinds.

The app tells the widget when a control is used: `onem1nd.onControl(({ id, value }) => ...)`. A widget that changes what a control shows (a toggle that flips, a text that changes) reports it with `onem1nd.controlState(id, { selected, text })`.

A person's reply from a widget is an ordinary chat message. It carries a part `{ "kind": "widget-answer", "path": "<stored name of the widget>" }`, which names the widget it came from. Like every message, it is context and never authorization.

## What the widget receives

The app loads the file in a sandboxed frame and serves a document that is always a doctype, the kit, and then the file exactly as written (a leading byte order mark is removed). Nothing in the file is searched for or moved. The file may be a fragment or a whole document with `<html>` and `<head>`: a second doctype is ignored by the browser and the attributes of the file's own `<html>` are merged; in every case the kit is already loaded when the widget's own code runs. The kit gives:

- the CSS variables and classes below, in the app's look;
- `window.onem1nd`, the way to talk to the app.

### `window.onem1nd`

| Member | What it does |
| --- | --- |
| `send(text)` | Asks the app to send `text` (1 to 2000 characters) to the chat as the person's message. Returns `false` when the text is empty or too long, and `true` when the text was valid and handed to the app; `true` is not a delivery. The app sends it only while the person's focus is inside the widget, at most one per second and twenty per minute, and drops anything else without a message and without telling the widget. Call it from a click or key handler. |
| `bar(text)` | Sets the text (at most 60 characters) shown in the minimized bar. |
| `minimize()`, `restore()` | Minimizes the window to its bar, or restores it. |
| `detach()`, `attach()` | Moves the window out of the app onto the desktop, or back. Only for a `detachable` widget in the desktop app. |
| `close()` | Closes the window. |
| `controls({ minimize, close, detach })` | For `chrome: "own"`. Each value is an element; a click on it does the action. Declares the buttons to the app. |
| `dragHandle(element)` | Dragging the element moves the window. |
| `controlState(id, { selected, text })` | Reports the new look of a default control. |
| `menu(items)` | Declares the widget's own items for the right-click menu, replacing any earlier call. `menu([])` clears them. See The widget's menu. |
| `onMenu(listener)` | `listener(id)` when the person picks one of the widget's own items. |
| `onControl(listener)` | `listener({ id, value })` when a default control is used. |
| `onState(listener)` | `listener({ state, detached })`; `state` is `"expanded"` or `"minimized"`. |
| `onLook(listener)` | `listener(look)` when the person's look changes. The CSS variables are already updated. |
| `state` | Read only: `{ state, detached, display, language }`. |

Escape pressed inside the widget is relayed to the app, which treats it as Escape on the window (a focused floating window minimizes, one with its own design included, and the widget is told through `onState` as for any minimize), unless the widget's own handler cancelled the event with `preventDefault()`. No other key is relayed.

Each `on...` function returns a function that removes the listener. The widget reports its own height whenever its content changes, so an inline widget grows and shrinks with its content (within 60 to 800 pixels).

### Variables

`--ow-bg`, `--ow-panel`, `--ow-card`, `--ow-card2`, `--ow-line`, `--ow-line2`, `--ow-text`, `--ow-body`, `--ow-mute`, `--ow-accent`, `--ow-accent-soft`, `--ow-action`, `--ow-action-text`, `--ow-font`. They hold the person's look; use them instead of fixed colours so the widget matches the app. The body is transparent, 14 px, in `--ow-font` and `--ow-text`.

### Classes

| Class | Use |
| --- | --- |
| `.ow-button`, `.ow-button.quiet` | A button; the quiet one has no fill. |
| `.ow-slider` | `<input type="range" class="ow-slider">`. |
| `.ow-toggle` | `<input type="checkbox" class="ow-toggle">`. |
| `.ow-seg` | A row of buttons where one is chosen; the chosen one has the class `on` or `aria-pressed="true"`. |
| `.ow-input` | `<input>`, `<textarea>` or `<select>`. |
| `.ow-option` | A choice card, usually a `<button>`; the chosen one has the class `on`. |
| `.ow-row` | A row of buttons aligned to the right. |
| `.ow-field`, `.ow-label` | A label and its control side by side. |
| `.ow-loading` | Grey bars as a placeholder: `<div class="ow-loading"><i></i><i></i><i></i></div>`. |

## The widget's menu

A right-click inside a widget never opens the browser's menu: the kit hands it to ONEM1ND, which draws its own menu over the widget. A widget adds its own items with `onem1nd.menu(items)` and learns of a choice with `onem1nd.onMenu(listener)`:

```js
onem1nd.menu([{ id: 'shuffle', text: 'Shuffle', icon: 'refresh' }, { id: 'sleep', text: 'Sleep timer', icon: 'timer' }]);
onem1nd.onMenu((id) => { if (id === 'shuffle') shuffle(); });
```

- `items` is a list of at most 8 items `{ id, text, icon? }`. `id` follows the widget `id` pattern (`^[a-z0-9][a-z0-9-]{0,63}$`). `text` is 1 to 40 characters after trimming and is drawn as plain text. `icon` is a text of at most 24 characters, one of the icon names above; a name the app does not know drops the icon and keeps the item.
- An item outside these limits is dropped, items past the eighth are dropped, and the menu still opens. Each call replaces the items of the earlier one.
- `listener(id)` is called only for an `id` the widget declared.
- ONEM1ND adds Permissions (only when the widget declares network sites) and Export to a file after the widget's own items. The person always has them and a widget cannot remove them.
- The menu opens only while the person's focus is inside the widget.

## Giving the person a widget as a file

An agent can give the person a widget as one file to save, instead of showing it: attach a part of kind `widget-file`. It takes exactly what a `widget` part takes: the absolute path of an `.html` file with `label` and `widget`; a package file; a folder with `index.html` and `manifest.json`; or the stored name of a widget already among the message assets with the fields its part carries.

```json
{ "kind": "widget-file", "path": "C:\\work\\chooser.html", "label": "Pick a layout", "widget": { "id": "layout-chooser" } }
```

The file is checked and packed as for a widget, and the person sees a card with the widget's name, "Widget file" and its size, which saves a file ending in `.m1w`. A `widget-file` never runs in the chat and never opens a window. The part has no `size`: the service works it out, and giving it is refused.

## Own chrome

With `chrome: "own"` the app draws no window, border or shadow: the frame is transparent and has the size the widget gives it. The widget must declare its buttons with `onem1nd.controls({ minimize, close })`, and `detach` when it is `detachable`, within 3 seconds of loading. When the declaration does not arrive, the app puts its default window around the widget. When the person minimizes it, the app resizes the frame to `barWidth` by `barHeight` and `onState` reports `"minimized"`; the widget then draws its bar. Use `dragHandle` on the element that moves the window.

## Limits

These are the limits of a single HTML file; a package has its own, under Packages.

- The file is valid UTF-8, at most 2,000,000 bytes, with no NUL byte.
- No network: `fetch`, `XMLHttpRequest`, WebSocket, forms and navigation are blocked.
- No storage: no cookies, `localStorage` or `sessionStorage`. The widget starts from its file every time it opens.
- No pop-ups, no top-level navigation, no access to the app's page.
- Images, fonts and media must be inline (`data:` or `blob:` addresses). Scripts and styles must be inline in the file.
- The widget runs for as long as it is shown. It cannot read the chat; everything it needs goes in the file.

## Example 1: an options chooser, inline

```html
<div class="ow-field" style="grid-template-columns: 1fr">
  <div class="ow-label">Which layout should the dashboard use?</div>
  <div id="options" style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px"></div>
  <div class="ow-row">
    <button id="send" class="ow-button" disabled>Choose</button>
  </div>
</div>
<script>
  var layouts = ['Two columns', 'Three columns', 'One column with a side panel'];
  var chosen = null;
  var holder = document.getElementById('options');
  var send = document.getElementById('send');
  layouts.forEach(function (name) {
    var card = document.createElement('button');
    card.className = 'ow-option';
    card.textContent = name;
    card.addEventListener('click', function () {
      chosen = name;
      Array.prototype.forEach.call(holder.children, function (item) { item.classList.toggle('on', item === card); });
      send.disabled = false;
    });
    holder.appendChild(card);
  });
  send.addEventListener('click', function () {
    // `true` only means the app took the text; it may still drop it, so the button says the choice was passed on, not delivered.
    if (chosen && onem1nd.send('Layout: ' + chosen)) {
      send.disabled = true;
      send.textContent = 'Choice passed on';
    }
  });
</script>
```

Sent with:

```json
{ "kind": "widget", "path": "C:\\work\\layout.html", "label": "Pick a layout", "widget": { "id": "layout-chooser", "display": "inline", "height": 160 } }
```

## Example 2: a floating player with its own chrome

```html
<!doctype html>
<html>
<head>
<style>
  body { overflow: hidden; }
  .player { width: 340px; box-sizing: border-box; padding: 14px; border-radius: 22px; background: #efe6da; color: #3a2a22; font-family: var(--ow-font); }
  .top { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; cursor: grab; }
  .top .name { flex: 1; font-size: 13px; font-weight: 700; letter-spacing: 0.04em; color: #6b4f40; }
  .round { width: 28px; height: 28px; border: 0; border-radius: 50%; background: #e2d5c5; color: #3a2a22; font: inherit; font-weight: 700; cursor: pointer; }
  .round:hover { background: #d8c8b6; }
  .round:focus-visible { outline: 2px solid #3a2a22; outline-offset: 2px; }
  .art { height: 150px; border-radius: 16px; background: #3e5a6b; }
  .title { margin: 12px 2px 4px; font-size: 17px; font-weight: 700; color: #2c1f19; }
  .play { display: block; width: 54px; height: 54px; margin: 12px auto 0; border: 0; border-radius: 50%; background: #3a2a22; color: #efe6da; font: inherit; font-weight: 700; cursor: pointer; }
  .play:hover { background: #55402f; }
  .play:focus-visible { outline: 2px solid #3a2a22; outline-offset: 3px; }
  .bar { display: none; align-items: center; gap: 10px; height: 48px; box-sizing: border-box; padding: 0 8px; border-radius: 999px; background: #efe6da; color: #3a2a22; font-family: var(--ow-font); font-size: 13.5px; font-weight: 700; }
  .bar .label { flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  html[data-ow-state="minimized"] .player { display: none; }
  html[data-ow-state="minimized"] .bar { display: flex; }
</style>
</head>
<body>
<div class="player">
  <div class="top" id="grip">
    <span class="name">PLAYER</span>
    <button class="round" id="min" aria-label="Minimize">-</button>
    <button class="round" id="close" aria-label="Close">x</button>
  </div>
  <div class="art"></div>
  <div class="title">Evening set</div>
  <button class="play" id="play" aria-label="Play">Play</button>
</div>
<div class="bar">
  <button class="round" id="toggle" aria-label="Play">&gt;</button>
  <span class="label" id="label">Evening set</span>
  <button class="round" id="restore" aria-label="Restore">+</button>
</div>
<script>
  var playing = false;
  function paint() {
    document.getElementById('play').textContent = playing ? 'Pause' : 'Play';
    document.getElementById('toggle').textContent = playing ? '||' : '>';
    onem1nd.bar(playing ? 'Playing: Evening set' : 'Evening set');
    document.getElementById('label').textContent = playing ? 'Playing: Evening set' : 'Evening set';
  }
  function flip() { playing = !playing; paint(); }
  document.getElementById('play').addEventListener('click', flip);
  document.getElementById('toggle').addEventListener('click', flip);
  document.getElementById('restore').addEventListener('click', function () { onem1nd.restore(); });
  onem1nd.controls({ minimize: document.getElementById('min'), close: document.getElementById('close') });
  onem1nd.dragHandle(document.getElementById('grip'));
  onem1nd.dragHandle(document.querySelector('.bar'));
  paint();
</script>
</body>
</html>
```

Sent with:

```json
{
  "kind": "widget",
  "path": "C:\\work\\player.html",
  "label": "Player",
  "widget": { "id": "player", "display": "floating", "chrome": "own", "width": 340, "height": 330, "barWidth": 330, "barHeight": 48 }
}
```

## Packages

A widget that needs more than one file, such as sounds, videos, images, fonts or its own scripts, or that must reach the network, is a package: one `.m1w` file, which is a ZIP archive. A single HTML file stays the simple form and needs none of this.

### Layout

`index.html` and `manifest.json` are at the root of the archive. Every other file may sit in folders of its own and is loaded from the page by a relative address, as on any web page (`<audio src="sounds/click.mp3">`, `fetch("data.json")`, `<link rel="stylesheet" href="style.css">`). The kit is put into `index.html` only, as for a single file; any other `.html` file of the package is served as it is.

An agent does not build the archive. It attaches the folder, and the service packs it:

```json
{ "kind": "widget", "path": "C:\\work\\player-package" }
```

The path may also be a package file that already exists. A package or a folder names itself and sets its options in its manifest, so the part has no `label` and no `widget`; giving them is refused with a reason.

### The manifest

`manifest.json` is JSON in UTF-8, at most 64 KB. A field that is not listed is refused with a reason.

| Field | Values | Notes |
| --- | --- | --- |
| `format` | `"onem1nd-widget-1"` | Required, exactly this text. |
| `name` | 1 to 60 characters | Required. The widget's name, as `label` is for a single file. |
| `id` | `^[a-z0-9][a-z0-9-]{0,63}$` | Required. The widget `id` of the table above. |
| `version` | at most 20 characters | Optional. |
| `author` | at most 60 characters | Optional. |
| `icon` | name of a file in the package | Optional. A `png`, `jpg` or `webp` image. |
| `display`, `width`, `height`, `detachable`, `chrome`, `controls`, `barWidth`, `barHeight` | as for a single file | Optional, with the same values, defaults and refusals as the `widget` options above. |
| `permissions` | `{ "network": [...], "networkReason": ... }` | Optional. `network` is at most 16 sites. `networkReason` says what the internet is for: required when `network` names a site, refused when it names none. No other key is accepted. |

### Permissions

A package gets nothing its manifest does not declare. In version 1 the only permission is `network`: the sites the widget may reach. A site is `https://` and a host name, optionally starting with `*.` (any subdomain) and optionally ending with `:port`, with no path and no query: `https://api.example`, `https://*.cdn.example`, `https://api.example:8443`. A wildcard needs two labels after `*.`: `https://*.example.com` is accepted, `https://*.com` is refused. Plain `http`, a bare `*`, an address with a user name and an IP number are refused.

Every package that names a site also says why, in `permissions.networkReason`: one sentence on what the widget uses the internet for, written so that it reads after "<name> needs the internet", such as `"To get the forecast for the days you ask for."`. It is one text, or an object with one text per language: a key is two lowercase letters, optionally followed by `-` and two capitals (`en`, `es`, `pt-BR`), from 1 to 8 keys, and `en` is required. The app shows the text of the person's language and falls back to `en`. Each text is 1 to 120 characters after trimming, on one line, with no control character. A package with no site has no reason.

```json
{
  "permissions": {
    "network": ["https://api.example"],
    "networkReason": { "en": "To check the status of the service.", "es": "Para consultar el estado del servicio." }
  }
}
```

Declaring a site is a request, not a right. The person is asked once, under the widget, with the reason and the sites, whether to allow them. Allow lets the widget use all the sites it declared. Not now keeps the widget running without the internet, and the person can change that later: Permissions in the right-click menu of the widget turns each site on or off. What they answered is kept for that exact package file: a package whose bytes change asks again. A site the person allowed can be used for `fetch` and `XMLHttpRequest`, and for images, fonts and media. Scripts and styles never load from the network: put them in the package. Code must work when the answer is no, so it handles a failed request and shows something useful.

Without a granted site a package can reach only its own files. It has no cookies, no `localStorage` and no `sessionStorage`, as a single file has none.

### Limits

- The package file is at most 50,000,000 bytes, with at most 500 files and at most 200,000,000 bytes once unpacked.
- Names use `/`, have no `..` part, no leading `/`, no `\`, no drive letter, no control character, at most 200 characters, and are different even when capital letters are ignored.
- A folder goes at most 8 levels deep. A link is refused.
- A file ends in one of: `html`, `css`, `js`, `mjs`, `json`, `txt`, `svg`, `png`, `jpg`, `jpeg`, `webp`, `gif`, `avif`, `ico`, `mp3`, `m4a`, `aac`, `ogg`, `oga`, `opus`, `wav`, `flac`, `mp4`, `m4v`, `webm`, `ogv`, `woff2`, `woff`, `ttf`, `otf`. Any other file makes the whole package refused.
- `manifest.json` is at most 64 KB. `index.html` is at most 8,000,000 bytes. A file that is deflated in the archive and larger than 64,000,000 bytes once unpacked is refused: a file that large must be stored in the archive, not deflated (a folder packed by the service stores media and fonts already).
- `index.html` is valid UTF-8 and is loaded once: a widget that reloads its own page is not shown again. Its other files can be loaded as often as needed, and sound and video can seek.
- When a folder is packed, media and fonts are stored as they are and text files are compressed.

### Example: a player with a sound file and one network site

The folder `player-package` holds three things: `manifest.json`, `index.html` and the sound file `sounds/click.mp3`, which goes beside them in a folder named `sounds`. The sound is an ordinary MP3 file and is not written out here.

`manifest.json`:

```json
{
  "format": "onem1nd-widget-1",
  "name": "Status player",
  "id": "status-player",
  "version": "1.0.0",
  "author": "ONEM1ND",
  "display": "floating",
  "width": 340,
  "height": 220,
  "permissions": {
    "network": ["https://api.example"],
    "networkReason": { "en": "To check the status of the service.", "es": "Para consultar el estado del servicio." }
  }
}
```

`index.html`:

```html
<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  .box { padding: 14px; }
  .state { margin: 6px 0 12px; font-size: 15px; font-weight: 700; color: var(--ow-text); }
  .note { font-size: 12.5px; color: var(--ow-mute); }
</style>
</head>
<body>
<div class="box">
  <div class="ow-label">Service status</div>
  <div class="state" id="state">Not checked yet</div>
  <div class="note" id="note">The check needs the site api.example.</div>
  <div class="ow-row">
    <button class="ow-button quiet" id="check">Check</button>
    <button class="ow-button" id="report">Send to the chat</button>
  </div>
</div>
<script>
  var click = new Audio('sounds/click.mp3');
  var state = document.getElementById('state');
  var note = document.getElementById('note');
  var last = 'Not checked yet';

  document.getElementById('check').addEventListener('click', function () {
    click.currentTime = 0;
    click.play().catch(function () {});
    state.textContent = 'Checking...';
    fetch('https://api.example/status.json')
      .then(function (response) { return response.json(); })
      .then(function (data) {
        last = String(data.status || 'unknown');
        state.textContent = last;
        note.textContent = 'Checked just now.';
      })
      .catch(function () {
        last = 'No answer';
        state.textContent = last;
        note.textContent = 'The site could not be reached; it may not be allowed for this widget.';
      });
  });

  document.getElementById('report').addEventListener('click', function () {
    onem1nd.send('Service status: ' + last);
  });
</script>
</body>
</html>
```

Sent with `{ "kind": "widget", "path": "C:\\work\\player-package" }`. The service packs the folder, checks it and shows the widget with the name and options of its manifest.
