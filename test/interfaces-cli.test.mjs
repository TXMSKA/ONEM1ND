import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { helpText, parseArgs, runCli, runTerminalSetup } from "../cli/index.mjs";
import { createWindowOptions, parseElectronOptions, startElectronApp } from "../gui/electron.mjs";
import { secureWebPreferences } from "../gui/electron-preferences.mjs";
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { createSetupSession } from "../engine/setup.mjs";
import { defaultMind } from "../engine/service/paths.mjs";
import { stubAclRunner } from "../engine/service/security.mjs";

const KIT_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test('Electron recovery accepts only the verified main viewer frame and preload exposes no arbitrary launcher', async () => {
  const handlers = new Map();
  const windows = [];
  let recovered = 0;
  class Window extends EventEmitter {
    constructor() {
      super(); windows.push(this); this.visible = false;
      this.webContents = new EventEmitter(); this.webContents.mainFrame = { url: '' };
      this.webContents.setWindowOpenHandler = (handler) => { this.openHandler = handler; };
    }
    static fromWebContents(sender) { return windows.find(window => window.webContents === sender); }
    isDestroyed() { return false; }
    isVisible() { return this.visible; }
    show() { this.visible = true; }
    focus() {}
    async loadURL(url) { this.webContents.mainFrame.url = url; }
  }
  const app = Object.assign(new EventEmitter(), { getPath: () => os.tmpdir(), getAppPath: () => KIT_PATH,
    requestSingleInstanceLock: () => true, whenReady: async () => {}, quit() {} });
  const viewerUrl = 'http://127.0.0.1:43123/gui/viewer';
  const opened = [];
  await startElectronApp({ app, BrowserWindow: Window, dialog: {}, ipcMain: { handle(name, handler) { handlers.set(name, handler); } },
    shell: { async openExternal(url) { opened.push(url); } },
    session: { defaultSession: { setPermissionCheckHandler() {}, setPermissionRequestHandler() {} } } }, [], {
    async startConfiguredViewer() { return { viewerUrl, recovery: { async serviceStatus() { return { state: 'stopped' }; },
      async recover() { recovered++; return { origin: 'http://127.0.0.1:43123', viewerId: 'renewed' }; }, async stop() {} } }; },
    async createWizardServer({ sessionOptions }) { await sessionOptions.serviceStart({}); return { url: 'http://127.0.0.1:12345/', origin: 'http://127.0.0.1:12345', async close() {} }; },
  });
  const window = windows[0];
  const invoke = handlers.get('hivem1nd:recover-service'); // Compatibility: browser storage and desktop bridge names remain stable.
  const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
  await assert.rejects(invoke(event), /verified local Map/);
  const navigate = (url) => { let blocked = false; window.webContents.emit('will-navigate', { preventDefault() { blocked = true; } }, url); return blocked; };
  assert.equal(navigate('https://example.test/from-setup'), true);
  assert.deepEqual(opened, [], 'The setup page opens nothing outside.');
  window.webContents.mainFrame.url = viewerUrl;
  await assert.rejects(invoke({ ...event, senderFrame: { url: viewerUrl } }), /verified local Map/);
  await assert.rejects(invoke({ ...event, sender: {} }), /verified local Map/);
  assert.equal((await handlers.get('hivem1nd:service-status')(event)).state, 'stopped'); // Compatibility: browser storage and desktop bridge names remain stable.
  assert.equal((await invoke(event)).viewerId, 'renewed');
  assert.equal(recovered, 1);
  // From the Map, a plain web link leaves for the system browser while the window stays.
  for (const url of ['https://example.test/doc?q=1', 'javascript:alert(1)', 'file:///C:/Windows/win.ini', 'https://user:secret@example.test/', `https://example.test/${'a'.repeat(2048)}`]) assert.equal(navigate(url), true, url);
  assert.equal(navigate(viewerUrl), false);
  assert.deepEqual(window.openHandler({ url: 'http://example.test/new' }), { action: 'deny' });
  assert.deepEqual(window.openHandler({ url: 'mailto:a@example.test' }), { action: 'deny' });
  assert.deepEqual(opened, ['https://example.test/doc?q=1', 'http://example.test/new']);
  const preload = await readFile(new URL('../gui/preload.cjs', import.meta.url), 'utf8');
  assert.match(preload, /recoverService: \(\) => ipcRenderer.invoke\('hivem1nd:recover-service'\)/); // Compatibility: browser storage and desktop bridge names remain stable.
  assert.doesNotMatch(preload, /postMessage|localStorage|sessionStorage|console\.|exec|spawn/);
});

function sink() {
  let value = "";
  return {
    stream: { write(chunk) { value += chunk; } },
    read() { return value; },
  };
}

test("help documents every v1 command", async () => {
  const output = sink();
  const errors = sink();
  const code = await runCli(["--help"], { stdout: output.stream, stderr: errors.stream });
  assert.equal(code, 0);
  assert.equal(errors.read(), "");
  for (const command of ["init", "evolve", "check", "pylon", "swarm"]) {
    assert.match(output.read(), new RegExp(`\\b${command}\\b`));
  }
  assert.match((await helpText()), /--gui/);
  assert.match((await helpText()), /--check-only/);
});

test("invalid commands and parameters return usage errors", async () => {
  for (const argv of [
    ["unknown"],
    ["init", "--state", "main"],
    ["init", "--language", "fr"],
    ["pylon"],
    ["pylon", ".", "extra"],
    ["swarm", "--mystery"],
  ]) {
    const output = sink();
    const errors = sink();
    const code = await runCli(argv, { stdout: output.stream, stderr: errors.stream });
    assert.equal(code, 2, argv.join(" "));
    assert.match(errors.read(), /^Usage error:/);
    assert.equal(output.read(), "");
  }
});

test("parser rejects conflicting and repeated boolean options", () => {
  assert.throws(() => parseArgs(["pylon", ".", "--ai-files", "--no-ai-files"]), /Conflicting or repeated/);
  assert.throws(() => parseArgs(["init", "--resume", "--resume"]), /Conflicting or repeated/);
});

test("lifecycle receives isolated paths and injected environment", async () => {
  const output = sink();
  const scratch = path.join(os.tmpdir(), "onem1nd-interface-test");
  const env = { ONEM1ND_TEST: "1" };
  let received;
  const code = await runCli(["swarm", "--home-dir", scratch, "--mind-path", scratch, "--hostname", "TEST"], {
    stdout: output.stream,
    stderr: sink().stream,
    env,
    lifecycle: {
      async swarm(options) {
        received = options;
        return { action: "swarm", units: [] };
      },
    },
  });
  assert.equal(code, 0);
  assert.equal(received.homeDir, path.resolve(scratch));
  assert.equal(received.mindPath, path.resolve(scratch));
  assert.equal(received.hostname, "TEST");
  assert.equal(received.env, env);
  const expectedKit = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  assert.equal(path.normalize(received.kitPath), path.normalize(expectedKit));
  assert.equal(output.read(), "Units\n(none)\n\nTasks\n(none)\n\nInboxes\n(none)\n");
});

test("Electron defaults stay inside the selected test home", () => {
  const testHome = path.join(os.tmpdir(), "onem1nd-electron-home");
  const overrideHome = path.join(os.tmpdir(), "onem1nd-electron-override");
  const expected = (home) => defaultMind({ platform: process.platform, env: {}, home });
  assert.equal(parseElectronOptions([], testHome, {}).mindPath, expected(testHome));
  const options = parseElectronOptions(["--home-dir", overrideHome], testHome, {});
  assert.equal(options.homeDir, path.resolve(overrideHome));
  assert.equal(options.mindPath, expected(path.resolve(overrideHome)));
  const userData = path.join(os.tmpdir(), "onem1nd-electron-profile");
  assert.equal(parseElectronOptions(['--user-data-dir=' + userData], testHome, {}).userDataDir, path.resolve(userData));
  const selected = path.join(testHome, 'explicit');
  assert.equal(parseElectronOptions(['--mind-path', selected], testHome, {}).mindPath, path.resolve(selected));
});

test("evolve accepts repeatable explicit conflict choices", () => {
  assert.deepEqual(
    parseArgs(["evolve", "--conflict", "C:/mind/rules.md=keep", "--conflict", "C:/mind/files.md=replace"]).options.conflicts,
    { "C:/mind/rules.md": "keep", "C:/mind/files.md": "replace" },
  );
  assert.throws(() => parseArgs(["evolve", "--check-only", "--conflict", "rules.md=keep"]), /cannot be used/);
});

test("evolve cancellation does not claim migrations were untouched", async () => {
  let cancellation = "";
  const cancelled = Symbol("cancelled");
  const code = await runCli(["evolve", "--mind-path", "."], {
    stdin: { isTTY: true },
    stdout: { ...sink().stream, isTTY: true },
    stderr: sink().stream,
    lifecycle: {
      async evolve() {
        return {
          action: "evolve",
          completed: false,
          conflicts: [{ path: "C:/mind/rules.md", reason: "Existing file", choices: ["keep", "replace"] }],
        };
      },
    },
    prompts: {
      async select() { return cancelled; },
      isCancel(value) { return value === cancelled; },
      cancel(message) { cancellation = message; },
    },
  });
  assert.equal(code, 130);
  assert.equal(cancellation, "Update cancelled.");
});

test("evolve without a terminal lists the conflicts and never prompts", async () => {
  const conflicts = [
    { path: "C:/mind/rules.md", reason: "An unowned file already exists at this path.", choices: ["keep", "replace"] },
    { path: "C:/home/.agents/skills/report", reason: "A link stands here.", choices: ["replace", "omit"], link: true },
  ];
  let prompted = false;
  const prompts = new Proxy({}, { get() { prompted = true; return () => {}; } });
  const lifecycle = { async evolve() { return { action: "evolve", completed: false, conflicts }; } };
  for (const [stdin, stdout] of [
    [{ isTTY: false }, sink().stream],
    [{ isTTY: true }, sink().stream],
    [{ isTTY: false }, { ...sink().stream, isTTY: true }],
  ]) {
    assert.equal(await runCli(["evolve", "--mind-path", "."], { stdin, stdout, stderr: sink().stream, lifecycle, prompts }), 1);
  }
  assert.equal(prompted, false);

  const output = sink();
  assert.equal(await runCli(["evolve", "--mind-path", "."], { stdin: { isTTY: false }, stdout: output.stream, stderr: sink().stream, lifecycle, prompts }), 1);
  assert.equal(output.read(), [
    "Evolution needs conflict choices before it can continue.",
    "C:/mind/rules.md: An unowned file already exists at this path.",
    "  Choices: keep, replace",
    "C:/home/.agents/skills/report: A link stands here.",
    "  Choices: replace, omit",
    "Run evolve again with --conflict <path>=<choice> for each file.",
    "",
  ].join("\n"));

  const json = sink();
  assert.equal(await runCli(["evolve", "--mind-path", ".", "--json"], { stdin: { isTTY: false }, stdout: json.stream, stderr: sink().stream, lifecycle, prompts }), 1);
  assert.deepEqual(JSON.parse(json.read()).conflicts, conflicts);
  assert.equal(prompted, false);
});

test("Electron renderer has no Node access and uses a sandbox", () => {
  assert.deepEqual(secureWebPreferences, {
    contextIsolation: true,
    devTools: false,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
  });
  assert.deepEqual(createWindowOptions("icon.ico").webPreferences, secureWebPreferences);
  assert.equal(createWindowOptions("icon.ico").icon, "icon.ico");
});

test("Electron shows the window after the local wizard finishes loading", async () => {
  const source = await readFile(new URL("../gui/electron.mjs", import.meta.url), "utf8");
  // The one abort of that load that a Map opening over it causes is caught; the window is shown after either.
  assert.match(source, /await createdWindow\.loadURL\(wizard\.url\);\s+\} catch \(error\) \{[^}]*\}\s+if \(!hidden && !createdWindow\.isDestroyed\(\) && !createdWindow\.isVisible\(\)\) createdWindow\.show\(\);/);
});

test("terminal setup renders descriptors and installs only after preview", async () => {
  const steps = [
 {id:'install',number:1,total:4,language:'es',title:'Instalar ONEM1ND',fields:[],values:{}},
 {id:'location',number:2,total:4,language:'es',title:'Dónde se guarda la M1ND',fields:[{id:'mindPath',type:'text',label:'Carpeta',required:true}],values:{mindPath:'C:/fixture/M1ND'}},
 {id:'service',number:3,total:4,language:'es',title:'Iniciando el servicio Relay',fields:[],values:{}},
 {id:'ready',number:4,total:4,language:'es',title:'ONEM1ND está en ejecución',description:'Listo.',fields:[],values:{},done:true,result:{completed:true,message:'Listo.',attachPrompts:[{agent:'otro',text:'Adjuntar'}]}}
 ];
  let index = 0;
  const answers = [];
  let installed = false;
  let intro = "";
  const session = {
    async getStep() { return steps[index]; },
    async answer(values) { answers.push(values); if (steps[index].number !== 3) index += 1; },
    async preview() { return { files: [{ action: "create", path: "C:/mind/user/VERSION" }], warnings: [], conflicts: [] }; },
    async install() { installed = true; index += 1; return { completed: true }; },
  };
  const notes = [];
  const stepLogs = [];
  const infoLogs = [];
  const warnLogs = [];
  const prompts = {
    intro(message) { intro = message; },
    outro() {},
    note(message, title) { notes.push({ message, title }); },
    log: { step(message) { stepLogs.push(message); }, info(message) { infoLogs.push(message); }, warn(message) { warnLogs.push(message); } },
    isCancel() { return false; },
    cancel() {},
    async group(group) {
      const result = {};
      for (const [key, prompt] of Object.entries(group)) result[key] = await prompt({ results: result });
      return result;
    },
    async text(options) { return options.initialValue ?? "value"; },
    async multiline(options) { return options.initialValue ?? "value"; },
    async select(options) { return options.initialValue ?? options.options[0].value; },
    async multiselect(options) { return options.initialValues ?? options.options.map((option) => option.value); },
    async confirm() { return true; },
    spinner() { return { start() {}, stop() {} }; },
  };
  const result = await runTerminalSetup(session, prompts);
  assert.equal(result.completed, true);
  assert.equal(installed, true);
  assert.match(intro, /ONEM1ND/);
  assert.doesNotMatch(intro, /⬡/);
  assert.ok(stepLogs.includes("Paso 1/4 · Instalar ONEM1ND"));
  assert.equal(notes.some((note) => note.message === ""), false);
  assert.deepEqual(answers.at(-1), { confirm: true, conflicts: {} });
  assert.ok(notes.some((note) => note.title === "Vista previa"));
  assert.ok(notes.some((note) => note.title === "otro" && note.message === "Adjuntar"));
});

test("a descriptor field of type number prompts as text and is sent as a number", async () => {
  const steps = [
    { number: 1, language: "en", title: "Count", fields: [{ id: "count", type: "number", label: "Count", required: false }], values: {} },
    { id: "ready", number: 4, language: "en", title: "Done", description: "Done.", fields: [], values: {}, done: true, result: { message: "Done." } },
  ];
  let index = 0;
  const answers = [];
  const session = {
    async getStep() { return steps[index]; },
    async answer(values) { answers.push(values); index += 1; return steps[index]; },
  };
  const prompts = {
    intro() {},
    outro() {},
    note() {},
    log: { step() {}, info() {}, warn() {} },
    isCancel() { return false; },
    cancel() {},
    async group(group) {
      const result = {};
      for (const [key, prompt] of Object.entries(group)) result[key] = await prompt({ results: result });
      return result;
    },
    async text() { return "3"; },
    spinner() { return { start() {}, stop() {} }; },
  };

  const result = await runTerminalSetup(session, prompts);

  assert.equal(result.message, "Done.");
  assert.equal(answers[0].count, 3);
  assert.equal(typeof answers[0].count, "number");
});

test('terminal setup follows four stages and leaves discovered repositories for explicit import',async context=>{
 const fixture=await makeTerminalProjectsFixture();context.after(()=>rm(fixture.root,{recursive:true,force:true}));const session=await createSetupSession({kitPath:KIT_PATH,...fixture,hostname:'TERMINALBOX',language:'en',env:{PATH:''},resume:false,aclRunner:stubAclRunner()});const steps=[];const prompts={intro(){},outro(){},note(_message,title){if(title?.startsWith('Step '))steps.push(title);},log:{step(value){steps.push(value);},info(){},warn(){}},isCancel(){return false;},cancel(){},async group(group){const result={};for(const [key,prompt]of Object.entries(group))result[key]=await prompt({results:result});return result;},async text(options){return options.initialValue;},async confirm(){return true;},spinner(){return {start(){},stop(){}};}};const result=await runTerminalSetup(session,prompts);assert.equal(result.completed,true);assert.deepEqual(steps.map(value=>value.match(/Step (\d)\/4/)[1]),['1','2','3']);const ready=await session.getStep();const projects=ready.summary.find(row=>row.id==='projects');assert.equal(projects.repositories,3);assert.equal(projects.folders,2);const routes=await readFile(path.join(fixture.mindPath,'user','routes.md'),'utf8');for(const name of ['repo1','repo2','repo3'])assert.doesNotMatch(routes,new RegExp('- '+name));
});

async function makeTerminalProjectsFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "onem1nd-terminal-projects-"));
  const homeDir = path.join(root, "home");
  const mindPath = path.join(root, "mind");
  await mkdir(path.join(homeDir, "GitHub", "repo1", ".git"), { recursive: true });
  await mkdir(path.join(homeDir, "GitHub", "repo2", ".git"), { recursive: true });
  await mkdir(path.join(homeDir, "Unity", "repo3", ".git"), { recursive: true });
  for (const directory of [path.join(homeDir, 'GitHub', 'repo1'), path.join(homeDir, 'GitHub', 'repo2'), path.join(homeDir, 'Unity', 'repo3')]) {
    execFileSync('git', ['init', '-b', 'main'], { cwd: directory, windowsHide: true, shell: false, timeout: 30000, stdio: 'ignore' });
  }
  await mkdir(mindPath, { recursive: true });
  return { root, homeDir, mindPath };
}

test("swarm output is human-readable and JSON remains opt-in", async () => {
  const result = {
    action: "swarm",
    units: [{ unit: "executor-app", state: "in", machine: "TEST", date: "2026-09-15", context: "Working\nMore", path: "C:/private/state.md" }],
    tasks: { open: 1, review: 0, done: 0, projects: [{ project: "app", open: 1, review: 0, done: 0, items: [{ id: "007", slug: "ship", status: "open", path: "C:/private/task.md" }] }] },
    inboxes: { unread: 2, units: [{ unit: "executor-app", count: 2, path: "C:/private/inbox" }] },
  };
  const lifecycle = { async swarm() { return result; } };
  const human = sink();
  assert.equal(await runCli(["swarm", "--mind-path", "."], { stdout: human.stream, stderr: sink().stream, lifecycle }), 0);
  assert.match(human.read(), /^Units\nexecutor-app \| in/);
  assert.match(human.read(), /Tasks\napp \| open 1 \| review 0 \| done 0\n007 ship \| open/);
  assert.match(human.read(), /Inboxes\nexecutor-app \| 2 unread/);
  assert.doesNotMatch(human.read(), /C:\/private/);

  const json = sink();
  assert.equal(await runCli(["swarm", "--mind-path", ".", "--json"], { stdout: json.stream, stderr: sink().stream, lifecycle }), 0);
  assert.deepEqual(JSON.parse(json.read()), result);
});

test("check output has one line per finding and JSON remains opt-in", async () => {
  const result = {
    action: "status",
    machine: "TEST",
    machineRecord: true,
    missing: [{ name: "helper", type: "role", agents: ["codex"] }],
    update: { checked: false, currentVersion: "1.0.0", latestVersion: "1.1.0", updateAvailable: true },
    cwd: "C:/private/repos/app",
    project: { name: "app", path: "C:/private/repos/app", unread: 2, open: 1 },
    repository: null,
    executive: { unread: 0, open: 0 },
    warnings: [],
  };
  const lifecycle = { async check() { return result; } };
  const human = sink();
  assert.equal(await runCli(["check", "--mind-path", "."], { stdout: human.stream, stderr: sink().stream, lifecycle }), 0);
  assert.equal(
    human.read(),
    "Not installed on this device: helper. Run /evolve to install.\nONEM1ND 1.1.0 is available. Run /evolve to update.\napp: 2 unread messages, 1 open task.\n",
  );

  const quiet = sink();
  const clean = { ...result, missing: [], update: { ...result.update, updateAvailable: false }, project: { ...result.project, unread: 0, open: 0 } };
  assert.equal(await runCli(["check", "--mind-path", "."], { stdout: quiet.stream, stderr: sink().stream, lifecycle: { async check() { return clean; } } }), 0);
  assert.equal(quiet.read(), "");

  const json = sink();
  assert.equal(await runCli(["check", "--mind-path", ".", "--json"], { stdout: json.stream, stderr: sink().stream, lifecycle }), 0);
  assert.deepEqual(JSON.parse(json.read()), result);
});

test("evolve asks for Relay setup and prints one line per client", async () => {
  let received;
  const relay = [
    { client: "claude", status: "configured", restart: true },
    { client: "codex", status: "already-configured" },
    { client: "cursor", status: "not-available" },
    { client: "opencode", status: "failed", reason: "Client MCP configuration contains invalid JSON; no files were changed." },
    { client: "copilot", status: "refreshed", restart: true },
  ];
  const lifecycle = { async evolve(options) { received = options; return { action: "evolve", completed: true, changed: false, toVersion: "2.0.0", relay }; } };
  const output = sink();
  assert.equal(await runCli(["evolve", "--mind-path", "."], { stdin: { isTTY: false }, stdout: output.stream, stderr: sink().stream, lifecycle }), 0);
  assert.equal(received.relaySetup, true);
  assert.deepEqual(output.read().split("\n").filter((line) => /^(claude|codex|cursor|opencode|copilot):/.test(line)), [
    "claude: Relay configured now. Restart it to load Relay.",
    "codex: Relay already configured.",
    "cursor: not available on this device.",
    "opencode: Relay not configured. Client MCP configuration contains invalid JSON; no files were changed.",
    "copilot: Relay hooks brought up to date. Restart it to load them.",
  ]);
});

test("init gives the setup session the Relay setup option, in the terminal and in the browser wizard", async () => {
  let wizardOptions;
  const wizard = { async createWizardServer({ sessionOptions }) { wizardOptions = sessionOptions; return { url: "http://127.0.0.1" }; } };
  assert.equal(await runCli(["init", "--gui"], { stdout: sink().stream, stderr: sink().stream, wizard, openUrl: async () => {}, waitForServer: async () => {} }), 0);
  assert.equal(wizardOptions.relaySetup, true);

  let sessionOptions;
  const setup = { async createSetupSession(options) { sessionOptions = options; return {}; } };
  await runCli(["init"], { stdout: sink().stream, stderr: sink().stream, setup, prompts: new Proxy({}, { get() { throw new Error("stop"); } }) }).catch(() => {});
  assert.equal(sessionOptions.relaySetup, true);
});

test("init makes both shortcuts unless --no-desktop-shortcut is given, which only init accepts", async () => {
  assert.equal(parseArgs(["init"]).options.desktopShortcut, undefined);
  assert.equal(parseArgs(["init", "--no-desktop-shortcut"]).options.desktopShortcut, false);
  assert.throws(() => parseArgs(["init", "--no-desktop-shortcut", "--no-desktop-shortcut"]), /Conflicting or repeated/);
  assert.throws(() => parseArgs(["evolve", "--no-desktop-shortcut"]), /not valid for evolve/);
  assert.match(await helpText(), /--no-desktop-shortcut/);
  const received = [];
  for (const argv of [["init", "--gui"], ["init", "--gui", "--no-desktop-shortcut"]]) {
    const wizard = { async createWizardServer({ sessionOptions }) { received.push(sessionOptions); return { url: "http://127.0.0.1" }; } };
    assert.equal(await runCli(argv, { stdout: sink().stream, stderr: sink().stream, wizard, openUrl: async () => {}, waitForServer: async () => {} }), 0);
  }
  assert.deepEqual(received.map((options) => [options.shortcuts, options.desktopShortcut]), [[true, undefined], [true, false]]);
});

test("ordinary evolve enables the real service phases and preserves injected registration boundaries", async () => {
  let received;
  const serviceRunner = async () => {};
  const serviceStart = async () => ({ viewerUrl: "http://127.0.0.1:1234" });
  const serviceQuery = async () => ({ present: false });
  const serviceAclRunner = {};
  const lifecycle = { async evolve(options) { received = options; return { action: "evolve", completed: true, changed: false }; } };
  const dependencies = { lifecycle, serviceRunner, serviceStart, serviceQuery, serviceAclRunner, serviceSid: "S-1-5-21-1", stdout: sink().stream, stderr: sink().stream };
  assert.equal(await runCli(["evolve", "--mind-path", "."], dependencies), 0);
  assert.equal(received.serviceDryRun, false);
  assert.equal(received.serviceRunner, serviceRunner);
  assert.equal(received.serviceStart, serviceStart);
  assert.equal(received.serviceQuery, serviceQuery);
  assert.equal(received.aclRunner, serviceAclRunner);
  assert.equal(received.sid, "S-1-5-21-1");
  assert.equal(await runCli(["evolve", "--mind-path", ".", "--dry-run"], dependencies), 0);
  assert.equal(received.serviceDryRun, true);
  assert.equal(received.serviceRunner, undefined);
});

test("the ordinary GUI installer opens the completed service viewer through its same injected opener", async () => {
  const opened = [];
  let complete;
  const code = await runCli(["init", "--gui"], {
    stdout: sink().stream,
    stderr: sink().stream,
    wizard: { async createWizardServer(options) { complete = options.openCompletedViewer; return { url: "http://127.0.0.1:1234/setup" }; } },
    openUrl: async (url) => { opened.push(url); },
    waitForServer: async () => { await complete("http://127.0.0.1:1234/gui/viewer"); },
  });
  assert.equal(code, 0);
  assert.deepEqual(opened, ["http://127.0.0.1:1234/setup", "http://127.0.0.1:1234/gui/viewer"]);
});

test("service install and uninstall delegate ownership checks and preserve selected setup paths", async () => {
  let received;
  const opened = [];
  const serviceStart = async () => ({ viewerUrl: "http://127.0.0.1:1234/gui/viewer" });
  const dependencies = {
    stdout: sink().stream, stderr: sink().stream,
    serviceStart,
    registrationRunner: async () => { throw new Error("The fixture cannot run an OS command."); },
    registrationQuery: async () => ({ present: false }),
    openUrl: async (url) => { opened.push(url); },
    serviceInstall: {
      async configureOwnedService(options) { received = options; return { status: "started", viewerUrl: "http://127.0.0.1:1234/gui/viewer" }; },
      async removeOwnedRegistration(options) { received = options; return { removed: true, commands: ["owned registration"] }; },
      planRegistration() { return {}; },
    },
    sid: "S-1-5-21-1",
  };
  const common = ["--mind-path", ".", "--home-dir", "isolated-home", "--hostname", "QA", "--origin-path", "isolated-origin"];
  assert.equal(await runCli(["service", "install", ...common], dependencies), 0);
  assert.equal(received.dryRun, false);
  assert.equal(received.requireOrigin, true);
  assert.equal(received.hostname, "QA");
  assert.equal(received.start, serviceStart);
  assert.equal(received.query, dependencies.registrationQuery);
  assert.deepEqual(opened, ["http://127.0.0.1:1234/gui/viewer"]);
  assert.equal(await runCli(["service", "uninstall", ...common], dependencies), 0);
  assert.equal(received.dryRun, false);
  assert.equal(received.run, dependencies.registrationRunner);
});

test("service install starts the runtime without a logon registration", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "onem1nd-cli-startup-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const platform of ["win32", "linux"]) {
    const home = path.join(root, platform, "home");
    const cosmic = path.join(root, platform, "Cosmic");
    const mind = path.join(root, platform, "mind");
    const origin = path.join(root, platform, "origin");
    const output = sink();
    const errors = sink();
    const opened = [];
    let starts = 0;
    const code = await runCli(["service", "install", "--mind-path", mind, "--cosmic-path", cosmic,
      "--home-dir", home, "--hostname", "TESTBOX", "--origin-path", origin], {
      platform, env: {}, stdout: output.stream, stderr: errors.stream, aclRunner: stubAclRunner(),
      registrationRunner: async () => assert.fail("Setup must not register startup"),
      registrationQuery: async () => assert.fail("Setup must not query startup"),
      async serviceStart(config) {
        starts += 1;
        assert.equal(config.startWithWindows, false);
        return { viewerUrl: "http://127.0.0.1:9/gui/viewer" };
      },
      async openUrl(url) { opened.push(url); },
    });
    assert.equal(code, 0);
    assert.equal(errors.read(), "");
    assert.equal(JSON.parse(output.read()).status, "started");
    assert.equal(starts, 1);
    assert.deepEqual(opened, ["http://127.0.0.1:9/gui/viewer"]);
  }
});

test("terminal setup retries a failed service phase and opens the completed viewer only after success", async () => {
  let installs = 0;
  let outros = 0;
  const warnings = [];
  const opened = [];
  const stops = [];
  const session = {
    async getStep() { return installs < 2 ? { id: "service", number: 3, title: "Install", language: "en" } : { id: "ready", number: 4, done: true, language: "en", result: { completed: true, message: "Installed" } }; },
    async preview() { return { files: [], conflicts: [] }; },
    async answer() {},
    async install() { installs += 1; return installs === 1 ? { completed: false, service: { error: "Service unavailable" } } : { completed: true, viewerUrl: "http://127.0.0.1:1234/gui/viewer" }; },
  };
  const prompts = {
    intro() {}, note() {}, cancel() {}, isCancel() { return false; },
    outro() { outros += 1; },
    log: { step() {}, info() {}, warn(text) { warnings.push(text); } },
    async confirm() { return true; },
    spinner() { return { start() {}, stop(text) { stops.push(text); } }; },
  };
  const code = await runCli(["init"], { setup: { async createSetupSession() { return session; } }, prompts, stdout: sink().stream, stderr: sink().stream, openUrl: async (url) => { opened.push(url); } });
  assert.equal(code, 0);
  assert.equal(installs, 2);
  assert.equal(outros, 1);
  assert.deepEqual(warnings, ["Service unavailable"]);
  assert.equal(stops.length, 2);
  assert.notEqual(stops[0], stops[1]);
  assert.deepEqual(opened, ["http://127.0.0.1:1234/gui/viewer"]);
});

test('the hidden mode never shows or focuses a window and saves PNG captures of the window and its app views', async () => {
  const testHome = path.join(os.tmpdir(), 'onem1nd-electron-home');
  assert.equal(parseElectronOptions([], testHome, {}).hidden, undefined);
  const captureDir = path.join(os.tmpdir(), `hidden-capture-${process.pid}`);
  const parsed = parseElectronOptions(['--hidden', '--capture-dir', captureDir], testHome, {});
  assert.equal(parsed.hidden, true);
  assert.equal(parsed.captureDir, path.resolve(captureDir));
  assert.throws(() => parseElectronOptions(['--capture-dir', captureDir], testHome, {}), /requires --hidden/);
  assert.equal(createWindowOptions('icon.ico', undefined, true).focusable, false);
  assert.equal(createWindowOptions('icon.ico').focusable, undefined);
  const calls = [];
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const contents = () => Object.assign(new EventEmitter(), { mainFrame: { url: '' }, setWindowOpenHandler() {}, async capturePage(rect, opts) { calls.push(['capture', rect, opts]); return { toPNG: () => png }; } });
  class Window extends EventEmitter {
    constructor(options) { super(); this.options = options; this.webContents = contents(); }
    isDestroyed() { return false; }
    isVisible() { return false; }
    show() { calls.push('show'); }
    focus() { calls.push('focus'); }
    async loadURL() { this.emit('ready-to-show'); }
  }
  const windows = [];
  const app = Object.assign(new EventEmitter(), { getPath: () => os.tmpdir(), getAppPath: () => KIT_PATH,
    requestSingleInstanceLock: () => true, whenReady: async () => {}, quit() {} });
  const handle = await startElectronApp({ app, BrowserWindow: class extends Window { constructor(options) { super(options); windows.push(this); } }, dialog: {},
    ipcMain: { handle() {} }, session: { defaultSession: { setPermissionCheckHandler() {}, setPermissionRequestHandler() {} } } },
  ['--hidden', '--capture-dir', captureDir], {
    async createWizardServer() { return { url: 'http://127.0.0.1:12345/', origin: 'http://127.0.0.1:12345', async close() {} }; },
  });
  assert.equal(windows[0].options.show, false);
  assert.equal(windows[0].options.focusable, false);
  app.emit('second-instance');
  app.emit('activate');
  assert.deepEqual(calls, [['capture', undefined, { stayHidden: true, stayAwake: true }]]);
  assert.deepEqual((await handle.capture(captureDir, 'second')).map(file => path.basename(file)), ['second-window.png']);
  for (const name of ['load-window.png', 'second-window.png']) assert.deepEqual(await readFile(path.join(captureDir, name)), png);
  await rm(captureDir, { recursive: true, force: true });
});
