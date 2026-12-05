import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

const engine = path.resolve(import.meta.dirname, '../engine');
const helper = 'relan/durable-files.mjs';

// Each entry authorizes one occurrence of an operation in its enclosing function.
// The source operand is part of the entry. A second use, or a different target in
// the same module, is a new finding. The comments name the reviewed file families.
const exceptions = {
  // Kit adapter descriptions, feature templates, agent executables and directory discovery.
  'discovery.mjs': [
    "loadAdapters: readdir(directory)",
    "loadAdapters: readFile(path.join(directory, name), 'utf8')",
    "discoverOtherMinds: readdir(parent, { withFileTypes: true })",
    "findBinary: access(candidate)",
    "findBinary: access(upperCandidate)",
    "discoverNamedEntries: readdir(directory, { withFileTypes: true })",
    "isDirectory: lstat(directory)",
    "pathExists: lstat(filePath)",
    "readFileIfPresent: readFile(filePath, 'utf8')",
    "lstatTolerant: lstat(directory)",
    "readdirTolerant: readdir(directory, { withFileTypes: true })",
  ],
  // Shell icon and desktop.ini.
  'folder-icon.mjs': [
    "applyFolderIcon: lstat(file)",
    "applyFolderIcon: lstat(path.join(folder, FOLDER_ICON.replaceAll('\\\\', path.sep)))",
    "applyFolderIcon: readFile(file)",
    "applyFolderIcon: writeFile(file, next)",
  ],
  // Installer manifests, shipped copies and install-directory traversal.
  'install.mjs': [
    "planKitCopy: readFile(path.join(sourceRoot, 'package.json'), 'utf8')",
    "copyRuntimeDependencies: readFile(path.join(directory, 'package.json'), 'utf8')",
    "walkDependency: readdir(directory, { withFileTypes: true })",
    "walkDependency: readFile(source)",
    "walk: readdir(directory, { withFileTypes: true })",
    "walk: readFile(source)",
    "readRootAssets: readdir(knowledgeDirectory, { withFileTypes: true })",
    "readRootAssets: readdir(directory, { withFileTypes: true })",
    "readRootAssets: readFile(sourcePath, 'utf8')",
    "readFeatureEntries: readdir(directory, { withFileTypes: true })",
    "readFeatureEntries: readFile(sourcePath, 'utf8')",
    "readFeatureDirectory: readdir(directory, { withFileTypes: true })",
    "readFeatureDirectory: readFile(mainPath, 'utf8')",
    "collectSupport: readdir(directory, { withFileTypes: true })",
    "collectSupport: readFile(source)",
    "resolvePackageDirectory: stat(path.join(candidate, 'package.json'))",
    "isDirectory: lstat(directory)",
    "removeEmptyDirectory: lstat(directory)",
    "removeEmptyDirectory: rmdir(directory)",
  ],
  // Installed browser executable lookup.
  'launcher.mjs': [
    "appWindowCommand: existsSync as exists in export function appWindowCommand(url, { platform = process.platform, env = process.env, exists = existsSync } = {}) {",
    "appWindowCommand: existsSync in export function appWindowCommand(url, { platform = process.platform, env = process.env, exists = existsSync } = {}) {",
    "appWindowCommand: existsSync as exists(command)",
  ],
  // Migration copies and verification of source and destination.
  'legacy-copy.mjs': [
    "visit: readdir(directory, { withFileTypes: true })",
    "visit: lstat(input)",
    "visit: readFile(input)",
    "copyLegacyTree: realpath(sourcePath)",
    "copyLegacyTree: lstat(source)",
    "copyLegacyTree: mkdir(destination, { recursive: true })",
    "copyLegacyTree: mkdir(destination, { recursive: false })",
    "copyLegacyTree: mkdir(output, { recursive: true })",
    "copyLegacyTree: readFile(input)",
    "copyLegacyTree: copyFile(input, output, constants.COPYFILE_EXCL)",
    "copyLegacyTree: readFile(output)",
  ],
  // Repository/worktree metadata, client locations and directory setup.
  'lifecycle.mjs': [
    "isSameDirectory: fs.realpath(left)",
    "isSameDirectory: fs.realpath(right)",
    "ensureStateDirectories: fs.mkdir(directoryPath, { recursive: true })",
    "pylon: fs.realpath(requestedPath)",
    "pylon: fs.realpath(path.resolve(rootResult.stdout))",
    "pylon: fs.realpath(path.resolve(repoPath, commonPath))",
    "pylon: fs.readdir(statePath)",
    "pylon: fs.rmdir(statePath)",
  ],
  // Project directory confinement, junction creation and removal.
  'records.mjs': [
    "removeSymbolicLink: readlink(destination)",
    "restoreSymbolicLink: symlink(link.target, link.path, process.platform === 'win32' ? 'junction' : undefined)",
    "assertSafePath: realpath(selectedRoot)",
    "assertSafePath: realpath(cursor)",
    "ensureSafeDirectory: mkdir(selectedRoot, { recursive: true })",
    "ensureSafeDirectory: realpath(selectedRoot)",
    "ensureSafeDirectory: mkdir(cursor)",
    "ensureSafeDirectory: realpath(cursor)",
  ],
  // Setup progress directory counts.
  'setup-progress.mjs': [
    "countChanges: readdir(directory)",
    "visit: readdir(path.join(mindPath, ...relative.split('/')), { withFileTypes: true })",
  ],
  // OS shortcut deployment, removal and shell directories.
  'shortcuts.mjs': [
    "bytesOf: lstat(file)",
    "bytesOf: readFile(file)",
    "applyShortcuts: lstat(item.startMenuRoot)",
    "applyShortcuts: mkdir(path.dirname(item.file))",
    "applyShortcuts: lstat(path.dirname(item.file))",
    "removeOwnedShortcuts: unlink(file)",
  ],
  // Removal and traversal of installation directories.
  'uninstall.mjs': [
    "removeEmptyDirectories: readdir(directory)",
    "removeEmptyDirectories: rmdir(directory)",
  ],
  // Version in the shipped package manifest.
  'version.mjs': [
    "<module>: readFileSync(new URL('../package.json', import.meta.url), 'utf8')",
  ],
  // Calls the mind reader backed by the durable-file helper.
  'view.mjs': [
    "readChat: reader.read(filePath)",
    "readTask: reader.read(filePath)",
    "readMessage: reader.read(filePath)",
    "readProduct: reader.read(filePath, { optional: true })",
    "readView: reader.read(path.join(machinesPath, fileName))",
    "readView: reader.read(path.join(userPath, \"VERSION\"), { optional: true })",
  ],
  // Caller-supplied archive byte source.
  'zip.mjs': [
    "bytesOf: source.read(out, done, length - done, offset + done)",
  ],
  // Creates the M1ND directory.
  'relan/cli.mjs': [
    "initializeRelan: mkdir(path.join(selected.mindPath, 'user'), { recursive: true })",
  ],
  // Creates and watches the replica directories. checkpoint.read invokes the enrollment loader.
  'relan/runtime.mjs': [
    "makeNetwork: checkpoint.read()",
    "makeNetwork: mkdir(origin.paths.origin, { recursive: true })",
    "makeNetwork: watch(origin.paths.origin, listener)",
    "watchMedium: watch(medium, listener)",
  ],
  // Installed Codex server and its directory.
  'relay/codex-wake.mjs': [
    "findCodexAppToolsServer: readdir(root, { withFileTypes: true })",
    "findCodexAppToolsServer: stat(server)",
  ],
  // External Cursor executable, conversation directory and meta.json discovery.
  'relay/cursor-wake.mjs': [
    "cursorAgentCommand: existsSync as exists in exists = existsSync, list = readdir } = {}) {",
    "cursorAgentCommand: existsSync in exists = existsSync, list = readdir } = {}) {",
    "cursorAgentCommand: readdir as list in exists = existsSync, list = readdir } = {}) {",
    "cursorAgentCommand: readdir in exists = existsSync, list = readdir } = {}) {",
    "cursorAgentCommand: existsSync as exists(path.win32.join(root, 'node.exe'))",
    "cursorAgentCommand: readdir as list(path.win32.join(root, 'versions'))",
    "cursorAgentCommand: existsSync as exists(node)",
    "cursorAgentCommand: existsSync as exists(script)",
    "cursorAgentCommand: statSync(directory, { throwIfNoEntry: false })",
    "findCursorChat: readdir as list in export async function findCursorChat({ chatId, env = process.env, platform = process.platform, list = readdir,",
    "findCursorChat: readdir in export async function findCursorChat({ chatId, env = process.env, platform = process.platform, list = readdir,",
    "findCursorChat: readFile as read in read = readFile, exists = existsSync, directory = isDirectory } = {}) {",
    "findCursorChat: readFile in read = readFile, exists = existsSync, directory = isDirectory } = {}) {",
    "findCursorChat: existsSync as exists in read = readFile, exists = existsSync, directory = isDirectory } = {}) {",
    "findCursorChat: existsSync in read = readFile, exists = existsSync, directory = isDirectory } = {}) {",
    "findCursorChat: existsSync as exists(path.join(chats, cursorCwdHash(override), chatId))",
    "findCursorChat: readdir as list(chats)",
    "findCursorChat: readFile as read(path.join(chats, folder, chatId, 'meta.json'), 'utf8')",
  ],
  // Vault IPC password request.
  'relay-plus/runtime.mjs': [
    "useVault: vault.read(email)",
  ],
  // The hidden browser of the agents (P21): Edge is looked for by path, and its throwaway profile lives under the service's local folder and is removed with the browser.
  'service/agent-browser.mjs': [
    "checkAddress: mkdir(directory, { recursive: true })",
    "checkAddress: mkdtemp(path.join(directory, 'profile-'))",
    "checkAddress: rm(this.profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })",
    "findEdge: existsSync(env.ONEM1ND_EDGE)",
    "findEdge: existsSync(candidate)",
  ],
  // External agent home discovery and login-file presence.
  'service/accounts.mjs': [
    "hasLogin: fsApi.stat(path.join(home, name))",
    "detectAccounts: readdir in export async function detectAccounts({ homeDir, known = [], skipped = [], fs: fsApi = { readdir, stat } } = {}) {",
    "detectAccounts: stat in export async function detectAccounts({ homeDir, known = [], skipped = [], fs: fsApi = { readdir, stat } } = {}) {",
    "detectAccounts: fsApi.readdir(homeDir, { withFileTypes: true })",
    "addAccount: stat(home)",
  ],
  // Host executable and wrapper discovery, remote origin heartbeat, temporary process workspaces and directory traversal.
  'service/adapters.mjs': [
    "currentBeat: readFile(path.join(context.paths.origin, 'machines', machine, 'service.json'), 'utf8')",
    "regularFile: lstat(file)",
    "discoverCodex: readdir(bin, { withFileTypes: true })",
    "discoverCodex: lstat(directory)",
    "discoverCodex: lstat(file)",
    "unwrapLaunch: readFile(file, 'utf8')",
    "unwrapLaunch: lstat(exe)",
    "unwrapLaunch: lstat(bundled)",
    "launchPlanSession: mkdir(directory, { recursive: true })",
    "probeNativeChoices: mkdir(directory, { recursive: true })",
    "probeNativeChoices: rm(directory, { recursive: true, force: true })",
    "findExecutable: lstat(candidate)",
    // Whether the person's working folder is still there, to name the cause of a failed start. Outside the store.
    "interruptTurn: existsSync(request.cwd)",
  ],
  // Temporary addition source checkout, verification and cleanup.
  'service/addition-source.mjs': [
    "additionStagingRoot: mkdir(root, { recursive: true })",
    "uploadedEntries: lstat(target)",
    "uploadedEntries: readFile(target)",
    "acquireAdditionSource: mkdir(directory, { recursive: true })",
    "disposeAdditionSource: rm(target, { recursive: true, force: true })",
  ],
  // Addition acquisition checkout and manifest inputs, install-directory and repository metadata.
  'service/additions.mjs': [
    "visit: readdir(directory, { withFileTypes: true })",
    "visit: lstat(absolute)",
    "visit: readFile(absolute)",
    "verifiedSource: readFile(path.join(directory, 'manifest.json'))",
    "candidateFiles: readFile(path.join(acquisition.directory, 'tree', ...file.path.split('/')))",
    "ensureCheckoutRepository: lstat(path.join(directory, '.git'))",
    "applyAdditions: lstat(destination)",
    "pruneAdditionDirectories: rmdir(directory)",
  ],
  // Confinement check for external project files.
  'service/app-agents.mjs': [
    "projectFile: lstat(file)",
    "projectFile: realpath(file)",
    "projectFile: realpath(project.localPath)",
  ],
  // Files and scratch in a user-selected project, asset-directory inspection and traversal.
  'service/app-bridge.mjs': [
    "observationScopes: opendir(file)",
  ],
  // Files and directory metadata explicitly requested for external read access, and ask-directory enumeration.
  'service/asks.mjs': [
    "entryOf: lstat(file)",
    "measure: readdir(directory, { withFileTypes: true })",
    "readGrantedFile: open(file.path, 'r')",
    "readGrantedFile: handle.readFile()",
  ],
  // Shipped chat assets, chat directory creation and mailbox enumeration.
  'service/chats.mjs': [
    "inlineKit: readFile(path.join(kit, name), 'utf8')",
    "ensureChatDir: mkdir(path.dirname(chatPath(context, id)), { recursive: true })",
  ],
  // External live service discovery and active.json handshake.
  'service/client.mjs': [
    "connectService: lstat(mindPath)",
    "connectService: lstat(path.join(mindPath, 'user'))",
    "serviceMind: lstat(installation)",
    "serviceMind: readFile(path.join(root, 'active.json'), 'utf8')",
  ],
  // User project, worktree, Git index and scoped files. editorLauncher.open is the editor launcher.
  'service/cluster-git.mjs': [
    "readRepositoryIdentity: realpath(directory)",
    "readRepositoryIdentity: lstat(root)",
    "readRepositoryIdentity: realpath(top)",
    "readRepositoryIdentity: realpath(path.resolve(root, common))",
    "readRepositoryIdentity: realpath(candidate)",
    "readRepositoryIdentity: realpath(path.resolve(actual, candidateCommon))",
    "directoryIdentity: lstat(directory, { bigint: true })",
    "openClusterEditor: editorLauncher.open({ requestId, path: mapping.localPath, machine: input.machine, clusterId, shell: false, windowsHide: true })",
    "planGitState: readFile(indexPath)",
    "reviewedFiles: readFile(target.path)",
  ],
  // Project directory confinement and cluster directory enumeration.
  'service/clusters.mjs': [
    "resolveClusterLink: lstat(mapping.localPath)",
    "resolveClusterLink: realpath(mapping.localPath)",
    "prepareRepositoryClusters: realpath(projectPath)",
  ],
  // External project files, local paths for confinement and project directory traversal.
  'service/editors.mjs': [
    "contained: realpath(root)",
    "contained: realpath(file)",
    "loadLibrary: lstat(project.localPath)",
  ],
  // Descriptor-bound access to the selected external project file or Git index, and ancestor confinement.
  'service/file-access.mjs': [
    "prepareLaunchScope: mkdir(directory, { recursive: true })",
    "verifiedFilePath: lstat(ancestor, { bigint: true })",
    "verifiedFilePath: realpath(ancestor)",
    "readScopedFile: open(target.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))",
    "readScopedFile: handle.stat({ bigint: true })",
    "readScopedFile: handle.readFile()",
    "writeScopedFile: readFile(target.path)",
    "writeScopedFile: open(target.path, flags, 0o600)",
    "writeScopedFile: handle.stat({ bigint: true })",
    "writeScopedFile: readFile(target.path)",
    "writeScopedFile: handle.writeFile(bytes)",
    "writeScopedFile: handle.truncate(bytes.length)",
    "gitSnapshot: readFile(indexFile)",
    "gitSnapshot: readFile(target.path)",
    // The empty folder of an agent that has none, under the local directory. There is no durable mkdir: it is retried.
    "prepareLaunchScope: mkdir(launchCwd, { recursive: true })",
  ],
  // Static web asset reads, origin machine directory metadata and ephemeral bootstrap handshake.
  'service/http.mjs': [
    "readStaticFile: realpath(assetDir)",
    "readStaticFile: lstat(target)",
    "readStaticFile: realpath(target)",
    "readStaticFile: readFile(final)",
    "joinedDates: lstat(path.join(origin, 'machines', id))",
    "requireBootstrap: readFile(state.file, 'utf8')",
  ],
  // OS service launcher deployment and removal.
  'service/install.mjs': [
    "queryRegistration: readFile(plan.file)",
    "installService: mkdir(path.dirname(plan.file), { recursive: true })",
    "installService: writeFile(plan.file, plan.platform === 'win32' ? Buffer.from(`\\uFEFF${plan.body}`, 'utf16le') : Buffer.from(plan.body), { mode: 0o600 })",
    "removeOwnedRegistration: readFile(current.path)",
    "removeOwnedRegistration: unlink(current.path)",
  ],
  // Directory watching, names and change metadata.
  'service/local-watch.mjs': [
    "bindDirectory: watch(directory, listener)",
    "directoryStats: lstat(directory)",
  ],
  // External live Lyra service and ephemeral bootstrap handshake, including its reader adapter.
  'service/lyra.mjs': [
    "privateRead: open(file, 'r')",
    "privateRead: handle.stat()",
    "privateRead: handle.readFile('utf8')",
    "privateRead: lstat(file)",
    "responseJson: reader.read()",
    "discoverLyra: readFile(file, 'utf8')",
    "measureLyraContext: reader.read()",
  ],
  // Directory confinement and ancestor symlink checks.
  'service/paths.mjs': [
    "resolveExisting: realpath(current)",
    // assertNoLinks: one realpath of the parent folder answers for its ancestors when it resolves to its own spelling.
    "resolvesToItself: realpath(directory)",
  ],
  // Operating system process information in /proc.
  'service/process-handle.mjs': [
    "linuxDriver: readFile(`/proc/${pid}/stat`, 'utf8')",
    "linuxDriver: readdir('/proc')",
  ],
  // Directory enumeration, M1ND directory check and replicated origin service heartbeats.
  'service/projection.mjs': [
    "loadMindFiles: lstat(mind)",
    "readMachines: readdir(path.join(origin, 'machines'), { withFileTypes: true })",
    "readMachines: readFile(relative, 'utf8')",
  ],
  // Shipped kit role templates.
  'service/role-templates.mjs': [
    "readRoleSource: lstat(file)",
    "readRoleSource: readFile(file)",
  ],
  // Directory enumeration and descriptor-bound access to a user-selected external project file.
  'service/runs.mjs': [
    "planFileOperation: readFile(target.path)",
    "planFileOperation: readFile(target.path)",
    "planFileOperation: open as openFile(target.path, constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0) | (target.exists ? 0 : constants.O_CREAT | constants.O_EXCL), 0o600)",
    "planFileOperation: handle.stat({ bigint: true })",
    "planFileOperation: handle.writeFile(bytes)",
    "planFileOperation: handle.truncate(bytes.length)",
  ],
  // Native ACL preparation/checks, temporary ACL output, bounded diagnostic logs and directory traversal.
  'service/security.mjs': [
    "createAclRunner: statSync(target)",
    "createAclRunner: unlinkSync(saved)",
    "protectLocalFile: mkdir(path.dirname(file), { recursive: true })",
    "protectLocalFile: stat(file)",
    "protectLocalFile: chmod(path.dirname(file), 0o700)",
    "protectLocalFile: chmod(file, info.isDirectory() ? 0o700 : 0o600)",
    "verifyLocalPermissions: stat(file)",
    "protectBootstrapFiles: mkdir(directory, { recursive: true })",
    "protectBootstrapFiles: chmod(directory, 0o700)",
    "protectBootstrapFiles: chmod(file, 0o600)",
    "remember: lstatSync(file)",
    "remember: appendFileSync(file, `${JSON.stringify(event)}\\n`, { mode: 0o600 })",
    "remember: readFileSync(file, 'utf8')",
    "remember: writeFileSync(file, `${lines.slice(-SECURITY_RETENTION).join('\\n')}\\n`, { mode: 0o600 })",
    "readAclText: readFileSync(file)",
    "assertLocalTarget: lstatSync(target)",
    // The temporary access list of a second reading, removed like the first; and another application's file and folders
    // looked at for who reaches them, which fails closed.
    "createAclRunner: unlinkSync(saved)",
    "verifyReach: stat(target)",
  ],
  // Live service lock and one-use bootstrap/shutdown IPC, replicated origin heartbeat, diagnostic log, directories and calls to the Relay adapter.
  'service/service.mjs': [
    "startService: readFile(lockPath(options))",
    "configuredProjects: lstat(localPath)",
    "configuredProjects: realpath(localPath)",
    "attachOrStart: readFile(lockPath(options))",
    "restartService: readFile(lockPath(handle.options))",
    "restartService: unlink(bootstrapPath(options))",
    "restartService: unlink(file)",
    "acquireServiceLock: readFile(file)",
    // Shared wake consent. A failed read leaves it in adoptWake's retry list.
    "readPolicyFile: readFile(file, 'utf8')",
    "acquireServiceLock: readFile(file)",
    "bridgeOperations: relay.read(binding)",
    "stopService: readFile(lockPath(handle.options))",
    "stopService: unlink(lockPath(handle.options))",
    "stopService: unlink(bootstrapPath(handle.options))",
    "stopService: unlink(activePath(handle.options))",
    "stopService: readFile(shutdownPath(handle.options))",
    "stopService: unlink(shutdownPath(handle.options))",
    "readOwnedServiceBridge: readFile(file)",
    "readOwnedServiceBridge: readFile(lockPath(selected))",
    "readOwnedServiceBridge: readFile(file)",
    "stopConfiguredService: readFile(target)",
    "openServiceSync: mkdir(path.join(paths.origin, 'machines'), { recursive: true })",
    "watchHeldLocks: mkdir(path.join(localDirectory, 'diagnostics'), { recursive: true })",
    "watchHeldLocks: appendFile(path.join(localDirectory, 'diagnostics', 'held-locks.log'), `${lines}\\n`)",
    "mirrorBeat: readFile(source)",
    "publishBootstrap: unlink(state.file)",
    "readOptionalJson: readFile(file, 'utf8')",
    "rollback: unlink(handle.bootstrapState.file)",
    "rollback: readFile(shutdownPath(handle.options))",
    "rollback: unlink(shutdownPath(handle.options))",
    "rollback: readFile(lockPath(handle.options))",
    "rollback: unlink(lockPath(handle.options))",
    "writeServiceRootFile: mkdir(path.dirname(resolved), { recursive: true })",
    "writeServiceRootFile: open(resolved, 'wx')",
    "writeServiceRootFile: handle.writeFile(bytes)",
    "writeServiceRootFile: unlink(resolved)",
    "writeServiceRootFile: writeFile(temporary, bytes, { flag: 'wx' })",
    "writeServiceRootFile: rename(temporary, resolved)",
    "writeServiceRootFile: unlink(temporary)",
  ],
  // Work copies of an agent (P20), in the folder of the person's project: the home of the copies is made inside it, the copy is a Git
  // worktree whose real path is read, and a copy Git could not remove is taken away whole. The service's own records use the helper.
  'service/work-copies.mjs': [
    "createCopy: mkdir(path.join(folder, HOME), { recursive: true })",
    "createCopy: realpath(place)",
    "removeCopy: rm(record.path, { recursive: true, force: true })",
  ],
  // External project worktree and Git directory confinement.
  'service/session-checkout.mjs': [
    "checkout: realpath(path.resolve(root.realPath, gitDir))",
  ],
  // External client and project path discovery and directory enumeration.
  'service/settings.mjs': [
    "accountSetupStates: lstat(home)",
    "agentItems: lstat(foundPaths[adapter.id])",
    "executeOwned: lstat(input.path)",
    "discoveryOffer: lstat(candidate)",
    "createClusterLink: lstat(input.path)",
    "createClusterLink: realpath(input.path)",
  ],
  // Lyra and Ollama found with Find in Settings > Local (G4): the saved path is checked to be a file, as agentItems checks an agent's.
  'service/local-choice.mjs': [
    "foundByFind: lstat(file)",
  ],
  // Receipt directory enumeration and local directory creation.
  'service/store.mjs': [
    "openReceiptDirectory: opendir(directory)",
    // Setup's pending proof needs the original error if the checkpoint rename was interrupted.
    "publishMigrationProgress: rename(temporary, target)",
    "prepareChangeUndo: mkdir(directory, { recursive: true })",
    "prepareChangeUndo: mkdir(transactions, { recursive: true })",
  ],
  // Replicated service heartbeat.
  'service/units.mjs': [
    "readBeat: readFile(path.join(context.paths.origin, 'machines', machine, 'service.json'), 'utf8')",
  ],
  // Directory notification adapter.
  'service/watch.mjs': [
    "createWatch: watch as watchImpl in export function createWatch({ bus = null, now = () => Date.now(), watchImpl = watchFile } = {}) {",
    "createWatch: watch as watchFile in export function createWatch({ bus = null, now = () => Date.now(), watchImpl = watchFile } = {}) {",
    "createWatch: watch as watchImpl in return { bus, now, watchImpl, viewers: new Map(), byToken: new Map(), activity: [], handles: new Map() };",
  ],
  // Package source assets and directory traversal.
  'service/widget-package.mjs': [
    "walk: readdir(folder)",
    "walk: lstat(file)",
    "packFolder: readFile(item.file)",
  ],
  // The installer's Lyra and Ollama step (2026-12-03): a download written to a folder of its own under TEMP and removed after the run, the
  // unpacked Lyra beside its install folder and moved into place only when it is whole, Ollama's own marker file, and the presence checks.
  // The download is streamed, so it cannot go through the whole-file helper.
  'setup-programs.mjs': [
    "exists: access(file)",
    "downloadVerified: createWriteStream(target, { flags: 'wx', mode: 0o600 })",
    "extractZip: mkdir(destination, { recursive: true })",
    "installOllama: mkdir(path.join(base, 'Ollama'), { recursive: true })",
    "installOllama: writeFile(path.join(base, 'Ollama', 'upgraded'), '')",
    "installLyra: rm(unpacked, { recursive: true, force: true })",
    "installLyra: rm(unpacked, { recursive: true, force: true })",
    // What an earlier failed `lyra install` left (it carries the pending marker) is replaced, and the marker goes when the install succeeded.
    "installLyra: rm(folder, { recursive: true, force: true })",
    "installLyra: writeFile(path.join(unpacked, LYRA_PENDING), '')",
    "installLyra: rm(path.join(folder, LYRA_PENDING), { force: true })",
    "installLyra: rename(unpacked, folder)",
    "downloadAndInstall: mkdtemp(path.join(options.tempRoot ?? os.tmpdir(), 'onem1nd-program-'))",
    "downloadAndInstall: rm(directory, { recursive: true, force: true })",
    // One install of a program at a time, setup's or Settings' (G4): the lock file next to the program's folder, created only when it is
    // not there, read to see whose it is, and removed by its install or when its process is gone.
    "lockHolder: readFile(file, 'utf8')",
    "lockHolder: stat(file)",
    "takeInstallLock: mkdir(path.dirname(file), { recursive: true })",
    "takeInstallLock: writeFile(file, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), { flag: 'wx' })",
    "takeInstallLock: rm(file, { force: true })",
    "takeInstallLock: rm(file, { force: true })",
  ],
  // Converter executable discovery and temporary conversion input/output.
  'sync/media.mjs': [
    "findConverter: stat(candidate)",
    "convertOne: mkdir(directory, { recursive: true })",
    "convertOne: writeFile(source, input.bytes)",
    "convertOne: readFile(output)",
    "convertOne: rm(source, { force: true })",
    "convertOne: rm(output, { force: true })",
  ],
  // Watches and lists replicated machine directories.
  'sync/origin.mjs': [
    "watchOrigin: watch(directory, listener)",
    "listMachineNames: readdir(directory, { withFileTypes: true })",
  ],
  // Live process claim creation, lookup and release.
  'sync/ownership.mjs': [
    "claimDirectory: mkdir(claims, { recursive: true })",
    "claimDirectory: unlink(file)",
    "claimDirectory: readdir(claims)",
    "claimDirectory: readFile(claimFile, 'utf8')",
  ],
  // Transport-owned packs, upload reclamation and replica directory traversal.
  'sync/replicate.mjs': [
    "openFolderTransport: lstat(file)",
    "openFolderTransport: open(file, 'r')",
    "openFolderTransport: handle.readFile()",
    "openFolderTransport: mkdir(machines, { recursive: true })",
    "openFolderTransport: opendir(machines)",
    "openFolderTransport: opendir(packs)",
    "openFolderTransport: lstat(file)",
    "openFolderTransport: unlink(file)",
    "openFolderTransport: readdir(directory, { withFileTypes: true })",
  ],
  // Installed DPAPI helper and compiler discovery.
  'relay-plus/cosmic-keys/dpapi.mjs': [
    "executable: existsSync(helper)",
    "executable: existsSync(path.join(framework, folder, \"v4.0.30319\", \"csc.exe\"))",
    "executable: existsSync(helper)",
  ],
  // Compiler and build input timestamps, output directory and generated executable.
  'relay-plus/cosmic-keys/scripts/build-windows-helper.mjs': [
    "<module>: existsSync(path.join(folder, \"csc.exe\"))",
    "<module>: existsSync(output)",
    "<module>: statSync(file)",
    "<module>: statSync(output)",
    "<module>: mkdirSync(path.dirname(output), { recursive: true })",
    "<module>: existsSync(temporary)",
    "<module>: renameSync(temporary, output)",
    "<module>: existsSync(output)",
    "<module>: rmSync(temporary, { force: true })",
  ],
  // A project's own settings and subagent files, outside the store: read to ask the person about them. Nothing is written
  // there; a file that cannot be read counts as unreadable and asks.
  'service/folder-settings.mjs': [
    "settingsFile: stat(file)",
    "settingsFile: readFile(file)",
    "markdownFiles: readdir(folder, { withFileTypes: true })",
    "worktreeAgents: stat(file)",
    "worktreeAgents: readFile(file)",
  ],
  // A project's instruction, rule, skill and subagent files, outside the store: read to hand them to the program, links
  // checked to stay inside the project. A file that cannot be read is not handed over.
  'service/launch-instructions.mjs': [
    "instructionFile: lstat(file)",
    "instructionFile: realpath(file)",
    "instructionFile: realpath(root)",
    "instructionFile: stat(real)",
    "instructionFile: readFile(real, 'utf8')",
    "imported: readFile(source, 'utf8')",
    "projectFile: lstat(file)",
    "projectFile: realpath(file)",
    "projectFile: realpath(root)",
    "projectFile: readFile(real, 'utf8')",
    "markdownFiles: readdir(folder, { withFileTypes: true })",
  ],
  // The files of the programs, of the person and of the project that decide a launch, all outside the store: commands and
  // scripts, repository roots, long folder names, output styles, account configuration and kept conversations. Read only;
  // a failed read changes nothing on disk.
  'service/native-launch.mjs': [
    "commandFiles: stat(file)",
    "commandFiles: realpath(file)",
    "commandFiles: readFile(real, 'utf8')",
    "isKitProgram: readFile(path.join(path.dirname(path.dirname(file.path)), 'package.json'), 'utf8')",
    "isKitProgram: stat(file.path)",
    "isKitProgram: readFile(file.path, 'utf8')",
    "longPath: realpathSync.native(folder)",
    "repositoryRoot: stat(path.join(current, '.git'))",
    "userMcpServers: stat(file)",
    "userMcpServers: readFile(file, 'utf8')",
    "claudeConversation: readdir(projects, { withFileTypes: true })",
    "claudeConversation: stat(path.join(projects, folder.name, `${id}.jsonl`))",
    "personalConfigs: readFileSync(file, 'utf8')",
    "personalConfigs: statSync(file)",
    "holdsStyle: readdirSync(folder)",
    "personalMemory: realpathSync(full)",
    "personalMemory: realpathSync.native(full)",
  ],
};

// Each row pins the line and operation. A locked or half-written shared record
// may be skipped for this pass if no write targets it and no destructive
// decision treats it as empty. The next pass reads it again. The evidence also
// identifies fail-closed reads, directory probes and independent writes.
const reviewedSites = [
  ["relay-plus/cosmic-keys/files.mjs:44", "takeOver: realpath(path.dirname(lock))",
    "Resolves the existing lock parent to derive the same recovery database name for both writers at relay-plus/cosmic-keys/files.mjs:44-50."],
  ["relay-plus/cosmic-keys/files.mjs:52", "takeOver: mkdir(path.dirname(guard), { recursive: true, mode: 0o700 })",
    "Creates the sibling recovery directory between link checks at relay-plus/cosmic-keys/files.mjs:49-53. Successive stale owners leave the data folder empty in test/relay-plus-cosmic-lock.test.mjs:8."],
  ["install.mjs:897", "planRuleFile: readlink(symlinkAncestor)",
    "Captures the link target shown in the install plan so replacement can reject a retargeted link."],
  ["install.mjs:1008", "addPlannedFile: readlink(symlinkAncestor)",
    "Captures the link target shown in the install plan so replacement can reject a retargeted link."],
  ["records.mjs:300", "removeSymbolicLink: readlink(retired)",
    "Checks or restores the captured entry without following the public link."],
  ["records.mjs:334", "detachEntry: rename(file, retired)",
    "A unique sibling captures the exact directory entry. A retained sibling prevents a retry from moving a newer file."],
  ["records.mjs:344", "unlinkLink: unlink(file)",
    "Removes the privately captured link. The link type and target were checked on the captured entry."],
  ["records.mjs:347", "unlinkLink: rmdir(file)",
    "Directory-link fallback for the same privately captured entry on Windows."],
  ["records.mjs:355", "restoreDetached: readlink(retired)",
    "Checks or restores the captured entry without following the public link."],
  ["setup.mjs:900", "createSetupSession: rename(from, stage)",
    "Moves the source to a journaled sibling. The staged bytes are validated before exclusive publication."],
  ["setup.mjs:907", "createSetupSession: lstat(stage, { bigint: true })",
    "Quarantine resume compares the staged inode and destination inode before claiming the move."],
  ["setup.mjs:907", "createSetupSession: lstat(target, { bigint: true })",
    "Verifies that a destination already present on resume is the staged inode."],
  ["setup.mjs:1642", "clearSetupReservation: rmdir(marker)",
    "Removes only the exact PID and UUID marker of a departing or confirmed dead writer after checking for links."],
  ["setup.mjs:1644", "clearSetupReservation: rmdir(directory)",
    "Prunes only the empty reservation. A successor with a marker keeps ownership."],
  ["setup.mjs:1652", "withSetupWriter: mkdir(directory, { recursive: true, mode: 0o700 })",
    "Creates the private, checked local staging directory for a setup writer."],
  ["setup.mjs:1662", "withSetupWriter: mkdir(candidate, { mode: 0o700 })",
    "Reserves a fresh PID and UUID directory beside the local checkpoint."],
  ["setup.mjs:1666", "withSetupWriter: mkdir(path.join(candidate, owner), { mode: 0o700 })",
    "Populates the reservation with its unique owner before publication."],
  ["setup.mjs:1670", "withSetupWriter: rename(candidate, lock)",
    "Atomically publishes a populated directory. An occupied nonempty directory survives a competing rename."],
  ["uninstall.mjs:348", "removeMindFolder: rmdir(directory)",
    "Only inventoried directories are pruned. A nonempty directory is kept."],
  ["relay/config.mjs:516", "removeConfigRevision: rm(file)",
    "The removal compares the expected configuration bytes before removing the file."],
  ["relay/store.mjs:792", "removeArchivedSource: link as linkFile(source, pin)",
    "Pins the source inode before cleanup of an independent archive copy so late changes can be recovered."],
  ["relay/store.mjs:812", "removeArchivedSource: link as linkFile(pin, source)",
    "Restores the pinned inode after a mismatch using exclusive publication at the original path."],
  ["relay/store.mjs:822", "removeArchivedSource: unlink(pin)",
    "Drops the private pin after the archive cleanup has verified the source or restored it."],
  ["sync/store.mjs:437", "removeSyncRevision: handle.readFile()",
    "Reads the validated revision through the handle held by readDurableFile until the digest comparison finishes. The Windows replacement is refused until release in test/r5-sync.test.mjs:88."],
  ["sync/store.mjs:440", "removeSyncRevision: unlink(file)",
    "Every unlink attempt rereads the confined file and compares its digest with the intended revision. Fixed cases 214 and 215 restore a different revision during the first failed unlink."],
  ["setup.mjs:337", "createSetupSession: readFile(path.join(this.kitPath, 'package.json'), 'utf8')",
    "Same operation and operand. Kit version read and parsed before setup mode is set at setup.mjs:339-341."],
  ["setup.mjs:359", "createSetupSession: lstat(candidate)",
    "Same operation and operand. Failed metadata blocks the folder preview at setup.mjs:361-370."],
  ["setup.mjs:401", "createSetupSession: readFile(path.join(this.mindPath, entry.path), 'utf8')",
    "Join preview displays the most recently checked machine at setup.mjs:402-409."],
  ["setup.mjs:396", "createSetupSession: readFile(path.join(this.mindPath, entry.path), 'utf8')",
    "Join preview counts units from their state records at setup.mjs:397-400."],
  ["setup.mjs:554", "createSetupSession: readFile(file)",
    "Reads the same local path as bytes for a revision hash. The link check and confirmed-absence handling still apply. Parsing and schema validation occur on resume or before writing."],
  ["setup.mjs:556", "createSetupSession: lstat(file)",
    "Same operation and operand. Confirms absence after ENOENT. A present file makes the read fail before setup can recreate the record."],
  ["setup.mjs:680", "createSetupSession: readFile(file)",
    "Same operation and operand. Proof reconciliation requires a matching hash or aborts at setup.mjs:682-700."],
  ["setup.mjs:694", "createSetupSession: readFile(target)",
    "Same operation and operand. A failed read or hash mismatch aborts proof reconciliation at setup.mjs:696."],
  ["setup.mjs:695", "createSetupSession: lstat(source)",
    "Same operation and operand. Only native ENOENT plus a verified copy removes a proof entry at setup.mjs:696-698. Other errors abort."],
  ["setup.mjs:710", "createSetupSession: readFile(source)",
    "Same operation and operand. Locked source aborts. Verified source or destination bytes govern proof reconciliation at setup.mjs:712-723."],
  ["setup.mjs:711", "createSetupSession: readFile(target)",
    "Same operation and operand. Locked destination aborts. A missing destination allows retry only with verified source bytes at setup.mjs:712-723."],
  ["setup.mjs:732", "createSetupSession: readFile(from)",
    "Same operation and operand. Errors halt person-move verification. Only ENOENT with a verified destination changes the proof at setup.mjs:734-739."],
  ["setup.mjs:733", "createSetupSession: readFile(to)",
    "Same operation and operand. Destination bytes must match the recorded hash before updating proof at setup.mjs:735-739."],
  ["setup.mjs:744", "createSetupSession: lstat(this.mindPath)",
    "Same operation and operand. Only ENOENT before the initial copy is tolerated at setup.mjs:746-749. Other errors abort verification."],
  ["setup.mjs:758", "createSetupSession: readFile(file)",
    "Same operation and operand. Absence or hash mismatch blocks resume at setup.mjs:760-763."],
  ["setup.mjs:766", "createSetupSession: readFile(file)",
    "Same operation and operand. Missing or changed service state aborts resume at setup.mjs:768."],
  ["setup.mjs:826", "createSetupSession: lstat(this.mindPath)",
    "Same operation and operand. Only ENOENT allows copy planning. A failed lookup or existing folder blocks at setup.mjs:828-829."],
  ["setup.mjs:926", "createSetupSession: mkdir(path.dirname(this.mindPath), { recursive: true })",
    "Same operation and operand. Creates the parent container before the separate destination check at setup.mjs:928-929."],
  ["setup.mjs:927", "createSetupSession: lstat(this.mindPath)",
    "Same operation and operand. Only ENOENT starts a fresh copy. Resume and copy are delegated with inventory at setup.mjs:929-935."],
  ["setup.mjs:956", "createSetupSession: readdir(directory)",
    "Same operation and operand. Only ENOENT omits a bucket. Busy listings abort before quarantine at setup.mjs:958-962."],
  ["setup.mjs:960", "createSetupSession: lstat(from)",
    "Same operation and operand. A failed or non-file lookup aborts before quarantine at setup.mjs:962-966."],
  ["setup.mjs:971", "createSetupSession: readFile(progress)",
    "Same operation and operand. A failed read or mismatch stops the progress-file move at setup.mjs:973-977."],
  ["setup.mjs:1427", "createSetupSession: readFile(path.join(this.kitPath, 'package.json'), 'utf8')",
    "Same operation and operand. Kit manifest must parse before install planning at setup.mjs:1429-1435."],
  ["setup.mjs:1530", "createSetupSession: lstat(path.join(root, ...file))",
    "Same operation and operand. Only an absent launcher permits fallback. A failed lookup or an invalid launcher stops the shortcut pass. The regression is at test/relay-destructive-after-skip.test.mjs:355."],
  ["setup.mjs:1562", "createSetupSession: mkdir(path.dirname(file), { recursive: true })",
    "Same operation and operand. Creates the containing directory only after the settings absence check at setup.mjs:1562-1564."],
  ["setup.mjs:1744", "runSetupMigrations: readdir(directory)",
    "Same operation and operand. A failed kit listing aborts migration selection at setup.mjs:1745-1754."],
  ["setup.mjs:1745", "runSetupMigrations: readFile(path.join(session.kitPath, 'package.json'), 'utf8')",
    "Same operation and operand. A failed kit manifest read or parse aborts migration selection at setup.mjs:1745-1754."],
  ["setup.mjs:1774", "runSetupMigrations: readFile(file)",
    "Same operation and operand. Only ENOENT supplies an absent prior hash. Other errors abort before saving a pending proof at setup.mjs:1775-1779."],
  ["setup.mjs:1810", "verifyInterruptedCoordinatorMigration: readFile(file)",
    "Same operation and operand. A failed read or hash mismatch aborts before the proof update at setup.mjs:1811-1817."],
  ["setup.mjs:2054", "isDirectoryPath: lstat(value)",
    "Same operation and operand. Only ENOENT returns false at setup.mjs:2055-2060. Other lookup errors propagate."],
  ["setup.mjs:2063", "validateDestinationType: lstat(destination)",
    "Same operation and operand. Destination validation propagates errors other than ENOENT at setup.mjs:2065-2069."],
  ["setup.mjs:2086", "requireDirectory: lstat(value)",
    "Same operation and operand. Required directory validation throws for absent, unsafe and unreadable paths at setup.mjs:2087-2092."],
  ["relay/config.mjs:417", "findOpenCodeConfig: existsSync(candidate)",
    "The permissive probe serves diagnostic discovery. Uninstall ownership and removal use the checked lookup at relay/config.mjs:759-767 and relay/config.mjs:951-958. Regression at test/relay-destructive-after-skip.test.mjs:645."],
  ["relay/config.mjs:418", "findOpenCodeConfig: lstatSync(candidate)",
    "Strict OpenCode discovery permits fallback only after ENOENT. Regression at test/relay-destructive-after-skip.test.mjs:270. Removal checks precedence before changing the target, before changing ownership, and before reporting success at relay/config.mjs:584-593 and relay/config.mjs:796-810. Regressions at test/close3-relay.test.mjs:135 and test/close3-relay.test.mjs:155."],
  ["relay/config.mjs:484", "readRegular: lstat(filePath)",
    "An unsafe or inaccessible file aborts before a write at relay/config.mjs:472-476 and relay/config.mjs:503-516."],
  ["relay/config.mjs:487", "readRegular: readFile(filePath, 'utf8')",
    "Diagnostic reads may omit a name that vanished after stat. Configuration writes use a complete read and uninstall ownership uses the checked byte snapshot at relay/config.mjs:759-767 and relay/config.mjs:951-958. Regression at test/relay-destructive-after-skip.test.mjs:285."],
  ["relay/config.mjs:500", "ensureSafeParents: lstat(current)",
    "Only ENOENT permits directory creation and all other errors abort at relay/config.mjs:489-492."],
  ["relay/config.mjs:504", "ensureSafeParents: mkdir(current)",
    "Creates only a missing parent at relay/config.mjs:490-492."],
  ["relay/config.mjs:521", "atomicConfigWrite: mkdir(homeDir, { recursive: true })",
    "Creates only the configured root directory. The root's type is verified at relay/config.mjs:500-501."],
  ["relay/config.mjs:522", "atomicConfigWrite: lstat(homeDir)",
    "An unreadable or unsafe root blocks the write before staging at relay/config.mjs:501-514."],
  ["relay/config.mjs:532", "atomicConfigWrite: lstat(backupPath)",
    "An unreadable backup aborts replacement and only native absence permits a copy at relay/config.mjs:509-510."],
  ["relay/config.mjs:541", "atomicConfigWrite: writeFile(temporary, content, { flag: 'wx', encoding: 'utf8', mode: 0o600 })",
    "Exclusive staging touches a separate path after prior bytes were read at relay/config.mjs:503-514."],
  ["relay/config.mjs:549", "atomicConfigWrite: rename(temporary, filePath)",
    "Renames the checked stage after a successful prior read and protection at relay/config.mjs:503-515."],
  ["relay/config.mjs:552", "atomicConfigWrite: rm(temporary, { force: true })",
    "Failure cleanup removes only the stage at relay/config.mjs:512-519."],
  ["relay/config.mjs:570", "readConfigBytes: lstat(file)",
    "Only ENOENT from the checked lookup identifies absence. Failures after a positive lookup propagate before uninstall can report removal at relay/config.mjs:759-767 and relay/config.mjs:796-810."],
  ["relay/config.mjs:574", "readConfigBytes: readFile(file)",
    "Configuration snapshots reject zero bytes and inconsistent lengths. Uninstall checks the removal plan and rereads the effective OpenCode configuration before completion at relay/config.mjs:793-810. Regression at test/relay-destructive-after-skip.test.mjs:645."],
  ["relay/config.mjs:596", "applyClientConfigChanges: lstat(parent)",
    "Only ENOENT identifies directories created by the transaction at relay/config.mjs:556-557. Failed lookup aborts."],
  ["relay/config.mjs:597", "applyClientConfigChanges: mkdir(path.dirname(change.path), { recursive: true })",
    "Creates only parent directories after all input snapshots pass at relay/config.mjs:546-557."],
  ["relay/config.mjs:626", "applyClientConfigChanges: rmdir(directory)",
    "Removes only newly created empty directories at relay/config.mjs:556-557 and relay/config.mjs:585-586."],
  ["relay/config.mjs:1034", "readJsonOrNull: readFile(file, 'utf8')",
    "Only optional diagnostic metadata is read at relay/config.mjs:1033-1035 and 1068-1074."],
  ["relay/config.mjs:1048", "walk: readdir(directory, { withFileTypes: true })",
    "Only optional plugin hook files are enumerated at relay/config.mjs:1043-1057."],
  ["relay/config.mjs:1054", "walk: existsSync(file)",
    "Only optional plugin hook files are enumerated at relay/config.mjs:1043-1057."],
  ["relay/config.mjs:1084", "diagnoseRelayClients: access in const { access } = await import('node:fs/promises');",
    "Executable availability is only reported by diagnoseRelayClients at relay/config.mjs:1083-1099."],
  ["relay/config.mjs:1084", "diagnoseRelayClients: filesystem module reference",
    "Executable availability is only reported by diagnoseRelayClients at relay/config.mjs:1083-1099."],
  ["relay/config.mjs:1096", "diagnoseRelayClients: access(candidate)",
    "Executable availability is only reported by diagnoseRelayClients at relay/config.mjs:1083-1099."],
  ["relay/store.mjs:393", "lstatOrNull: lstat(filePath)",
    "Only ENOENT becomes null. Conditional wake removal and legacy cleanup verify file identity at relay/store.mjs:1401-1410 and relay/store.mjs:1436-1437."],
  ["relay/store.mjs:481", "routesText: readFile(routesFile, 'utf8')",
    "Strict routes reads abort on missing or transient inputs at relay/store.mjs:478-481. Permissive reads may use the last successful routes text."],
  ["relay/store.mjs:518", "readRegularFileSafe: open(filePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0))",
    "A failed descriptor open marks the registration scan incomplete and suppresses cache publication. The regression is at test/relay-destructive-after-skip.test.mjs:60."],
  ["relay/store.mjs:537", "readRegularFileSafe: handle.stat()",
    "A failed descriptor stat marks the registration scan incomplete and supplies no ownership proof for lock recovery. The regression is at test/relay-destructive-after-skip.test.mjs:60."],
  ["relay/store.mjs:545", "readRegularFileSafe: handle.read(buffer, size, buffer.length - size, null)",
    "A failed descriptor read marks the scan incomplete. Archive replacement also requires stable bytes with a valid message. The regression is at test/relay-destructive-after-skip.test.mjs:60."],
  ["relay/store.mjs:552", "readRegularFileSafe: handle.stat()",
    "A changed descriptor throws at relay/store.mjs:547-548, and the inbox skips transient read races at relay/store.mjs:2262-2270."],
  ["relay/store.mjs:569", "readRegularFileSafe: handle.close()",
    "A failed descriptor close propagates before returning bytes at relay/store.mjs:562-565."],
  ["relay/store.mjs:620", "assertRoot: realpath(mindPath)",
    "An unresolved mind root throws at relay/store.mjs:609-614 before Relay storage is used."],
  ["relay/store.mjs:641", "safePath: realpath(cursor)",
    "The root is cached only after a successful canonical directory lookup at relay/store.mjs:631-636."],
  ["relay/store.mjs:664", "safePath: realpath(cursor)",
    "An NTFS race only counts as missing after revalidating the parent and probing the leaf again at relay/store.mjs:658-668."],
  ["relay/store.mjs:711", "ensureDirectory: mkdir(cursor)",
    "Creates a directory only, then verifies the path at relay/store.mjs:704-708."],
  ["relay/store.mjs:723", "publishExclusive: open(temporary, 'wx', 0o600)",
    "Exclusive open creates a unique stage for an exclusive link at relay/store.mjs:715-722."],
  ["relay/store.mjs:724", "publishExclusive: handle.writeFile(bytes)",
    "The unique publication stage is written and closed before the link at relay/store.mjs:715-722."],
  ["relay/store.mjs:724", "publishExclusive: handle.sync()",
    "The unique publication stage is written and closed before the link at relay/store.mjs:715-722."],
  ["relay/store.mjs:724", "publishExclusive: handle.close()",
    "The unique publication stage is written and closed before the link at relay/store.mjs:715-722."],
  ["relay/store.mjs:728", "publishExclusive: link as linkFile(temporary, destination)",
    "Exclusive link loses to an existing destination at relay/store.mjs:720-723."],
  ["relay/store.mjs:731", "publishExclusive: unlink(temporary)",
    "Cleanup targets only the exclusive publication stage at relay/store.mjs:715-725."],
  ["relay/store.mjs:754", "replaceFile: open(temporary, 'wx', 0o600)",
    "Replacement stages bytes in an exclusive temporary file before checking the reviewed destination."],
  ["relay/store.mjs:755", "replaceFile: handle.writeFile(bytes)",
    "Only the exclusive temporary file receives the new bytes before destination verification."],
  ["relay/store.mjs:755", "replaceFile: handle.sync()",
    "Syncs the exclusive temporary file before checking the destination."],
  ["relay/store.mjs:755", "replaceFile: handle.close()",
    "Closes the exclusive temporary file before checking the destination."],
  ["relay/store.mjs:760", "replaceFile: rename(temporary, destination)",
    "Link membership and attempts require a complete valid snapshot and the same bytes immediately before every rename. The regression is at test/relay-destructive-after-skip.test.mjs:86."],
  ["relay/store.mjs:769", "replaceFile: unlink(temporary)",
    "Failure cleans up the temporary file and preserves the destination snapshot."],
  ["relay/store.mjs:801", "removeArchivedSource: unlink(source)",
    "Callers remove the source after retaining an archive twin at relay/store.mjs:805-814, relay/store.mjs:830-833 and relay/store.mjs:851-872."],
  ["relay/store.mjs:861", "archiveOriginal: unlink(destination)",
    "The archive is unlinked only after stable, parseable bytes match a prefix of the complete message. The regression is at test/relay-destructive-after-skip.test.mjs:94."],
  ["relay/store.mjs:881", "archiveOriginal: link as linkFile(source, destination)",
    "Exclusive link refuses an existing archive. Collision handling checks the winner bytes at relay/store.mjs:851-858."],
  ["relay/store.mjs:909", "listDirectoryNames: readdir(directory)",
    "Listing errors propagate. Strict lookups scan the source files before trusting a persisted summary at relay/store.mjs:1107-1142. Regression at test/relay-destructive-after-skip.test.mjs:229."],
  ["relay/store.mjs:1017", "createRelay: realpath(mindPath)",
    "A failed canonical root lookup aborts Relay creation at relay/store.mjs:992-993."],
  ["relay/store.mjs:1287", "prepareWakeBucket: mkdir(localRoot, { recursive: true })",
    "Creates the machine-local bucket root before returning its paths at relay/store.mjs:1254-1257."],
  ["relay/store.mjs:1473", "writeWakeRecord: open(temporary, 'wx', 0o600)",
    "Exclusive open creates a separate stage for checked wake replacement at relay/store.mjs:1414-1431."],
  ["relay/store.mjs:1474", "writeWakeRecord: handle.writeFile(bytes)",
    "Only the new wake stage is written, synced and closed at relay/store.mjs:1414-1417."],
  ["relay/store.mjs:1474", "writeWakeRecord: handle.sync()",
    "Only the new wake stage is written, synced and closed at relay/store.mjs:1414-1417."],
  ["relay/store.mjs:1474", "writeWakeRecord: handle.close()",
    "Only the new wake stage is written, synced and closed at relay/store.mjs:1414-1417."],
  ["relay/store.mjs:1493", "writeWakeRecord: rename(temporary, destination)",
    "A complete read precedes each replacement. Policy revocation is checked under the record lock at relay/store.mjs:1421-1431. Regressions at test/close3-relay.test.mjs:31 and test/relay-destructive-after-skip.test.mjs:108."],
  ["relay/store.mjs:1513", "writeWakeRecord: unlink(temporary)",
    "Failure cleanup targets only the checked wake stage at relay/store.mjs:1441-1445."],
  ["relay/store.mjs:1536", "removeWakeRecord: unlink(target)",
    "Removal verifies the full record and filesystem revision at relay/store.mjs:1451-1462. Reclaim requires durable completion, local proof of exit, or exclusive cancellation before activation. The reclaim lock rechecks the owner at relay/store.mjs:1662-1673. Regressions at test/close2-store.test.mjs:145, test/close3-store.test.mjs:114 and test/relay-destructive-after-skip.test.mjs:139."],
  ["relay/store.mjs:1564", "removeLegacyWakeRecords: unlink(file)",
    "Cleanup verifies a complete legacy owner and an unchanged file at relay/store.mjs:1476-1489. Regression at test/relay-destructive-after-skip.test.mjs:238."],
  ["relay/store.mjs:1663", "withWakeLockKey: open(lockPath, 'wx', 0o600)",
    "Exclusive creation reserves the checked name. Shared record writers hold the SQLite read transaction on the sibling .stage file until owner publication or failed acquisition cleanup. The dead and live process cuts are at test/r2-lock.test.mjs:37 and :45."],
  ["relay/store.mjs:1668", "withWakeLockKey: open(stage, 'wx', 0o600)",
    "An exclusive private stage receives only this attempt's owner bytes while the shared name excludes competitors. Covered by fixed R2-LOCK."],
  ["relay/store.mjs:1670", "withWakeLockKey: staged.writeFile(bytes)",
    "The descriptor belongs to the exclusive private stage. The owner is synced and closed before its exclusive link at relay/store.mjs:1603."],
  ["relay/store.mjs:1671", "withWakeLockKey: handle.stat()",
    "Capture the reserved inode before closing it. Its identity is rechecked before unlink at relay/store.mjs:1599-1600."],
  ["relay/store.mjs:1672", "withWakeLockKey: handle.close()",
    "Close the reserved descriptor after the owner stage has been synced. The transaction still excludes empty-slot recovery."],
  ["relay/store.mjs:1676", "withWakeLockKey: unlink(lockPath)",
    "The read transaction excludes recovery and the same regular inode was just verified. Only the exclusive link winner can activate."],
  ["relay/store.mjs:1679", "withWakeLockKey: link as linkFile(stage, lockPath)",
    "Publish the closed and synced owner only into an available name. Both registrations and policies use this acquisition. Regressions at test/close3-store.test.mjs:90 and test/r2-lock.test.mjs:37."],
  ["relay/store.mjs:1680", "withWakeLockKey: unlink(stage)",
    "The attempt removes only its uniquely named, exclusively created private stage."],
  ["relay/store.mjs:1682", "withWakeLockKey: handle.writeFile(bytes)",
    "Local locks write only through their own exclusive descriptor. Regression at test/relay-destructive-after-skip.test.mjs:177."],
  ["relay/store.mjs:1683", "withWakeLockKey: handle.sync()",
    "The local owner is synced before admission."],
  ["relay/store.mjs:1684", "withWakeLockKey: handle.close()",
    "Close the local descriptor before entering the operation."],
  ["relay/store.mjs:1689", "withWakeLockKey: handle.stat()",
    "Capture the failed reservation's identity for conditional cleanup."],
  ["relay/store.mjs:1690", "withWakeLockKey: handle.close()",
    "Close the failed exclusive descriptor before cleanup."],
  ["relay/store.mjs:1693", "withWakeLockKey: unlink(lockPath)",
    "Failure cleanup requires a safe parent and the same regular file created by the failed acquisition. The shared read transaction is still held."],
  ["relay/store.mjs:1716", "withWakeLockKey: unlink(lockPath)",
    "Only an exclusive staging transaction can remove the same regular, still-empty reservation. A live writer retains its kernel lock until publication. Regressions at test/r2-lock.test.mjs:37 and :45."],
  ["relay/store.mjs:2087", "storedParts: readFile(assetFile(part.path))",
    "Package read failure aborts preparation. The package hash and permissions must match at relay/store.mjs:2001-2005."],
  ["relay/store.mjs:2098", "storedParts: readFile(assetFile(part.path))",
    "Verified attachment bytes determine size at relay/store.mjs:2012-2014. Read failures propagate."],
  ["relay/store.mjs:2110", "storedParts: readFile(file)",
    "Read and package verification must succeed before publication at relay/store.mjs:2022-2032."],
  ["relay/store.mjs:2125", "storedParts: readFile(file)",
    "Read and UTF-8 validation precede publication at relay/store.mjs:2037-2045."],
  ["relay/store.mjs:2140", "storedParts: readFile(file)",
    "Read and full-image verification must succeed before publication at relay/store.mjs:2049-2056."],
  ["relay/store.mjs:2760", "archivedFiles: readFile(file, 'utf8')",
    "A locked state produces an issue and skips that unit at relay/store.mjs:2666-2676. A readable state is summarized at relay/store.mjs:2677-2691."],
  ["relay/store.mjs:3065", "retireStale: unlink(source)",
    "Scoped retirement confirms the holder and rereads the byte-matched source after publication at relay/store.mjs:2949-2955. Regression at test/relay-destructive-after-skip.test.mjs:217."],
  ["relay/store.mjs:3066", "retireStale: rename(source, destination)",
    "Unscoped retirement requires a confined source, an absent destination and a complete unchanged holder lookup at relay/store.mjs:2946-2956. Regression at test/relay-destructive-after-skip.test.mjs:217."],
  ["relay/store.mjs:3151", "directoryNames: readdir(directory, { withFileTypes: true })",
    "A failed enumeration propagates. Only remaining regular directories are included at relay/store.mjs:3033-3041."],
  ["relay/wake.mjs:427", "withSourceBudget: persistence.withLock(`actor-submit-${key}`, operation)",
    "Actor renewal, close and delivery share the source lock at relay/wake.mjs:1387,1415,1451. Acquisition failure leaves the operation pending. Regression at test/relay-destructive-after-skip.test.mjs:607."],
  ["relay/wake.mjs:430", "registered: persistence.resolveBinding(binding, completeRead)",
    "Missing or unreadable registration blocks enable or lease updates at relay/wake.mjs:429-430 and relay/wake.mjs:1323."],
  ["relay/wake.mjs:437", "canonicalBinding: persistence.resolveBinding(binding, { requireComplete })",
    "A missing registration falls back to stored identities at relay/wake.mjs:439-446. This lookup does not replace registration data."],
  ["relay/wake.mjs:440", "canonicalBinding: persistence.read('policies', legacyHash(binding), requireComplete)",
    "A failed policy read propagates from relay/store.mjs:1217-1224 before alias fallback at relay/wake.mjs:440-446."],
  ["relay/wake.mjs:444", "canonicalBinding: persistence.list('policies', requireComplete ? completePolicies : undefined)",
    "Mutators require a complete policy enumeration before falling back to a legacy binding. Inspection can still skip unreadable records. The regression is at test/relay-destructive-after-skip.test.mjs:334."],
  ["relay/wake.mjs:452", "withAliasLocks: persistence.withLock(`${prefix}-${keys[index]}`, operation)",
    "Acquires local alias locks before rereading both inputs at relay/wake.mjs:502-514. An acquisition failure never invokes the mutation."],
  ["relay/wake.mjs:456", "readAlias: persistence.read('policies', key, requireComplete)",
    "A failed read or malformed shape aborts alias mutation at relay/wake.mjs:455-460 and relay/wake.mjs:512-517. The running worker retries unreadable policy and renews its lease at relay/wake.mjs:1281-1297. Regression at test/relay-destructive-after-skip.test.mjs:524."],
  ["relay/wake.mjs:470", "readAliases: persistence.read('run-policies', key, requireComplete)",
    "Strict reads also validate a fallback run policy before merging consent at relay/wake.mjs:469-474."],
  ["relay/wake.mjs:477", "readAliases: persistence.list('run-policies', requireComplete ? completePolicies : undefined)",
    "Alias mutation requires all run policies to be readable and valid before merging counters. The regression is at test/relay-destructive-after-skip.test.mjs:349."],
  ["relay/wake.mjs:486", "readRunLeases: persistence.read('run-leases', key, requireComplete)",
    "Lease relocation, renewal and close require a complete and validated run lease before mutation at relay/wake.mjs:485-492 and relay/wake.mjs:1373-1380."],
  ["relay/wake.mjs:496", "writeAliases: persistence.read('policies', key, true)",
    "A locked or half-written ordinary policy raises before write selection at relay/wake.mjs:496-498."],
  ["relay/wake.mjs:497", "writeAliases: persistence.write('run-policies', key, stored)",
    "An unreadable run policy prevents that write. The write occurs only after both probes return successfully at relay/wake.mjs:495-496."],
  ["relay/wake.mjs:497", "writeAliases: persistence.read('run-policies', key, true)",
    "An unreadable run policy prevents that write. The write occurs only after both probes return successfully at relay/wake.mjs:495-496."],
  ["relay/wake.mjs:498", "writeAliases: persistence.write('policies', key, stored, explicitConsent)",
    "Only explicit enable authorizes restoring a revoked policy at relay/wake.mjs:645-653 and relay/store.mjs:1423-1427."],
  ["relay/wake.mjs:499", "writeAliases: persistence.write('policies', legacyHash(binding), { ...stored, key: legacyHash(binding) }, explicitConsent)",
    "The same explicit consent is required for both persisted aliases at relay/wake.mjs:498-499 and relay/store.mjs:1423-1427."],
  ["relay/wake.mjs:522", "readWorker: persistence.read('workers', key, requireComplete)",
    "Diagnostic status can read permissively. Acquisition, renewal and release require a complete lease with the expected identity and valid expiry at relay/wake.mjs:521-537 and relay/wake.mjs:972-980. Regression at test/relay-destructive-after-skip.test.mjs:549."],
  ["relay/wake.mjs:532", "mutateWorker: persistence.withLock(`worker-${key}`, operation)",
    "Locks and rereads before worker mutation at relay/wake.mjs:532-536."],
  ["relay/wake.mjs:536", "mutateWorker: persistence.remove('workers', key)",
    "Deletion requires a successful worker read and explicit updater result at relay/wake.mjs:532-534."],
  ["relay/wake.mjs:537", "mutateWorker: persistence.write('workers', key, next)",
    "Replacement requires a successful worker read and updater result at relay/wake.mjs:532-536."],
  ["relay/wake.mjs:551", "inspect: persistence.resolveBinding(binding)",
    "An ambiguous registration read produces status with no registration at relay/wake.mjs:550-555. Status only summarizes."],
  ["relay/wake.mjs:637", "enable: persistence.list('policies', completePolicies)",
    "Enable requires the complete consent list before computing the day's count or replacing the consent. The regression is at test/relay-destructive-after-skip.test.mjs:363."],
  ["relay/wake.mjs:668", "takeOver: persistence.latestUnitRegistration({ unit: binding.unit, unitId: binding.unitId, client: binding.client, machine: binding.machine }, completeRead)",
    "No usable newest registration means no takeover at relay/wake.mjs:668-670. This path does not replace the registration."],
  ["relay/wake.mjs:671", "takeOver: persistence.withLock(`takeover-${lock}`, operation)",
    "Acquires the takeover lock before reading the target policy at relay/wake.mjs:671-675."],
  ["relay/wake.mjs:678", "takeOver: persistence.list('policies', completePolicies)",
    "Takeover requires the complete consent list before transferring the policy or disabling earlier consents. The regression is at test/relay-destructive-after-skip.test.mjs:372."],
  ["relay/wake.mjs:683", "takeOver: persistence.resolveBinding(other, completeRead)",
    "No matching registration skips that source before it can be disabled at relay/wake.mjs:682-695."],
  ["relay/wake.mjs:838", "cursorStop: persistence.resolveBinding(binding, completeRead)",
    "A missing registration avoids stale stop processing at relay/wake.mjs:837-851."],
  ["relay/wake.mjs:865", "findEnabledBinding: persistence.latestRegistration({ nativeSessionId, client, machine })",
    "Missing registration returns no wake binding at relay/wake.mjs:865-872. Later hook calls resolve again."],
  ["relay/wake.mjs:881", "workerStates: persistence.list('policies')",
    "Unreadable listed policies are omitted from diagnosis. Listing and conditional pruning are checked at relay/store.mjs:1283-1355."],
  ["relay/wake.mjs:980", "leaseAcquire: persistence.write('workers', key, next)",
    "Both worker aliases are checked under lock. Only valid stale leases or confirmed absence permit publication at relay/wake.mjs:972-980. Regression at test/relay-destructive-after-skip.test.mjs:549."],
  ["relay/wake.mjs:1008", "superseded: persistence.latestUnitRegistration({ unit: binding.unit, unitId: binding.unitId, client: binding.client, machine: binding.machine }, completeRead)",
    "Missing newest registration stops takeover at relay/wake.mjs:1008-1011."],
  ["relay/wake.mjs:1122", "releaseUnsubmittedClaim: persistence.resolveBinding(binding)",
    "Missing registration releases only an unsubmitted delivery claim. The claim is independently read and checked at relay/wake.mjs:1104-1115."],
  ["relay/wake.mjs:1185", "iteration: persistence.resolveBinding(binding, completeRead)",
    "A skipped binding read bypasses the count of confirmed registration absences. The worker renews its lease and retries at relay/wake.mjs:1281-1297. Regression at test/relay-destructive-after-skip.test.mjs:384."],
  ["relay/wake.mjs:1247", "run: persistence.resolveBinding(binding, completeRead)",
    "Missing registration stops startup before legacy cleanup and lease acquisition at relay/wake.mjs:1246-1252."],
  ["relay/wake.mjs:1249", "run: persistence.removeLegacy()",
    "Legacy cleanup validates per-record ownership and skips failed reads at relay/store.mjs:1420-1438."],
  ["relay/wake.mjs:1325", "renewRunLease: persistence.latestUnitRegistration({ unit: binding.unit, unitId: binding.unitId, client: binding.client, machine: binding.machine }, completeRead)",
    "Only an observed newer matching conversation can move a lease at relay/wake.mjs:1325-1347."],
  ["relay/wake.mjs:1329", "renewRunLease: persistence.withLock(`run-${locks[0]}`, operation)",
    "Acquires the first run lock in sorted order before reading either lease for relocation."],
  ["relay/wake.mjs:1329", "renewRunLease: persistence.withLock(`run-${locks[1]}`, operation)",
    "Acquires the second run lock in sorted order before reading either lease for relocation."],
  ["relay/wake.mjs:1334", "renewRunLease: persistence.read('run-policies', nextKey, true)",
    "A failed read stops relocation before publishing either destination."],
  ["relay/wake.mjs:1344", "renewRunLease: persistence.write('run-policies', nextKey, combined)",
    "Local run policy write follows the successful source and destination policy reads at relay/wake.mjs:1329-1342."],
  ["relay/wake.mjs:1347", "renewRunLease: persistence.write('run-leases', nextKey, { binding: nextBinding, runs })",
    "Read and validate both leases under both run locks before replacing a destination, merging its existing runs. The regression is at test/relay-destructive-after-skip.test.mjs:409."],
  ["relay/wake.mjs:1348", "renewRunLease: persistence.remove('run-leases', previousKey)",
    "Removes the successfully read source only after writing the destination at relay/wake.mjs:1327-1346."],
  ["relay/wake.mjs:1355", "renewRunLease: persistence.withLock(`run-${key}`, operation)",
    "Locks the lease before rereading it at relay/wake.mjs:1353-1356."],
  ["relay/wake.mjs:1360", "renewRunLease: persistence.read('run-policies', key, true)",
    "Only absent policy records lead to new run-policy creation at relay/wake.mjs:1357-1361. Read errors propagate."],
  ["relay/wake.mjs:1361", "renewRunLease: persistence.list('policies', completePolicies)",
    "Both policy lists must be complete before the new run policy inherits counters and caps. The two regressions are at test/relay-destructive-after-skip.test.mjs:428."],
  ["relay/wake.mjs:1361", "renewRunLease: persistence.list('run-policies', completePolicies)",
    "Both policy lists must be complete before the new run policy inherits counters and caps. The two regressions are at test/relay-destructive-after-skip.test.mjs:428."],
  ["relay/wake.mjs:1364", "renewRunLease: persistence.write('run-policies', key, { kind: 'relay-wake-policy', version: 1, binding, key, generation: randomUUID(), enabled: true, ...policyWindow({}, now), manualConsent: false, wakeCount: 0, deliveries: {}, disabledAt: null, disabledReason: null, pausedReason: null, ...(source?.day ? { day: source.day } : {}), maxDailyHandoffs: Math.min(DEFAULT_DAILY_HANDOFFS, ...sources.map(dailyCap)), activity: { value: 'idle', observedAt: iso(now) }, lastError: null, consecutiveErrors: 0, retryAt: null, cooldownUntil: null })",
    "New run-policy write requires an absent destination after the reads at relay/wake.mjs:1357. Incomplete source counters are tracked at relay/wake.mjs:1358."],
  ["relay/wake.mjs:1370", "renewRunLease: persistence.write('run-leases', key, leases)",
    "Writes the lease only after the successful locked read and ownership checks at relay/wake.mjs:1353-1356."],
  ["relay/wake.mjs:1375", "releaseRunLease: persistence.list('run-leases')",
    "A skipped lease is never visited or removed. Readable listed leases are reread under lock at relay/wake.mjs:1374-1379."],
  ["relay/wake.mjs:1377", "releaseRunLease: persistence.withLock(`run-${key}`, operation)",
    "Lock is acquired before lease reread at relay/wake.mjs:1375."],
  ["relay/wake.mjs:1381", "releaseRunLease: persistence.write('run-leases', key, latest)",
    "Writes remaining runs only after a successful locked reread at relay/wake.mjs:1375-1378."],
  ["relay/wake.mjs:1382", "releaseRunLease: persistence.remove('run-leases', key)",
    "Deletes a lease only after a successful locked reread and removing its last run at relay/wake.mjs:1375-1379."],
  ["relay/wake.mjs:1385", "releaseRunLease: persistence.list('run-policies')",
    "Enumeration only identifies candidates. Every actor policy is reread under the renewal lock at relay/wake.mjs:1383-1396. Regression at test/relay-destructive-after-skip.test.mjs:607."],
  ["relay/wake.mjs:1390", "releaseRunLease: persistence.read('run-policies', key, true)",
    "A checked reread under the renewal lock establishes the current policy and exact actor identity before removal at relay/wake.mjs:1387-1396. Regression at test/relay-destructive-after-skip.test.mjs:607."],
  ["relay/wake.mjs:1398", "releaseRunLease: persistence.write('run-policies', key, latest)",
    "Only removes the requested run from a validated current policy under the renewal lock, preserving the other runs at relay/wake.mjs:1387-1404. Regression at test/relay-destructive-after-skip.test.mjs:607."],
  ["relay/wake.mjs:1419", "sources: persistence.list('policies', completePolicies)",
    "Both policy lists must be complete and valid before an actor submits or changes counters. The worker retries a skipped poll. The two regressions are at test/relay-destructive-after-skip.test.mjs:438."],
  ["relay/wake.mjs:1419", "sources: persistence.list('run-policies', completePolicies)",
    "Both policy lists must be complete and valid before an actor submits or changes counters. The worker retries a skipped poll. The two regressions are at test/relay-destructive-after-skip.test.mjs:438."],
  ["relay/wake.mjs:1422", "sources: persistence.read('run-policies', key, true)",
    "Only absence creates a new run-policy record. Locked or malformed reads abort before relay/wake.mjs:1419."],
  ["relay/wake.mjs:1425", "sources: persistence.write('run-policies', key, record)",
    "Writes a verified existing or absent run policy under the source lock at relay/wake.mjs:1415-1419."],
  ["relay/wake.mjs:1506", "trackActor: persistence.write('run-policies', key, latest.own)",
    "Writes a successfully reread own record under the source lock at relay/wake.mjs:1493-1503. Source omissions are tracked at relay/wake.mjs:1426-1432."],
  ["relay/wake.mjs:1516", "trackActor: persistence.read('run-policies', key)",
    "Read failure exits before delivery finalization at relay/wake.mjs:1513-1524."],
  ["relay/wake.mjs:1520", "trackActor: persistence.write('run-policies', key, fresh)",
    "Writes only after a fresh own-record read at relay/wake.mjs:1513-1517."],
  ["relay/wake.mjs:1526", "trackActor: persistence.write('run-policies', key, fresh)",
    "The saved delivery precedes its receipt at relay/wake.mjs:1526-1527. Receipt retries use that state before checking the remaining budget at relay/wake.mjs:1500-1502. Regression at test/close4-fixes.test.mjs:13."],
  ["measure.mjs:44", "sizeOf: fs.lstat(filePath)",
    "An unstatable entry is omitted from size checks at measure.mjs:248-281. The next survey repeats the lookup."],
  ["measure.mjs:53", "names: fs.readdir(directory, { withFileTypes: true })",
    "An unreadable directory is omitted from survey traversal at measure.mjs:206 and measure.mjs:250-280."],
  ["measure.mjs:75", "readText: fs.readFile(filePath, \"utf8\")",
    "Skipped text suppresses model or freshness findings at measure.mjs:127-136 and measure.mjs:267-272."],
  ["measure.mjs:157", "measureStates: fs.readFile(filePath, \"utf8\")",
    "Unreadable state is excluded from the stale-state report at measure.mjs:165-186. The survey only returns findings."],
  ["relay/local-wake.mjs:26", "legacySessions: readdir(directory)",
    "Only ENOENT omits the session directory at relay/local-wake.mjs:25. Lock errors abort before migration planning."],
  ["relay/local-wake.mjs:32", "legacySessions: lstat(file)",
    "A failed stat or non-regular file stops legacy session selection at relay/local-wake.mjs:31-32."],
  ["relay/local-wake.mjs:33", "legacySessions: readFile(file, 'utf8')",
    "A failed read or parse exits before returning the legacy session list at relay/local-wake.mjs:33-64."],
  ["relay/local-wake.mjs:52", "legacySessions: readdir(statuses)",
    "Only ENOENT defaults to no status records. This preserves the session in the active list at relay/local-wake.mjs:52-64."],
  ["relay/local-wake.mjs:58", "legacySessions: readFile(statusFile, 'utf8')",
    "A failed status read or parse aborts before marking a session stopped at relay/local-wake.mjs:58-64."],
  ["relay/local-wake.mjs:97", "requireLegacyClosure: readFile(file, 'utf8')",
    "Only a missing handoff returns. I/O and parse errors stop before closure acknowledgment or replacement at relay/local-wake.mjs:97-104."],
  ["relay/local-wake.mjs:114", "assertLegacyWakeClosure: lstatSync(entry)",
    "The checked stat rejects links, invalid file types and unsuccessful lookups other than ENOENT before forking at relay/local-wake.mjs:108-125 and relay/local-wake.mjs:201-202. Regression at test/relay-destructive-after-skip.test.mjs:581."],
  ["relay/local-wake.mjs:123", "assertLegacyWakeClosure: readFileSync(file, 'utf8')",
    "A closure file found by stat must still read and parse successfully before launch at relay/local-wake.mjs:122-125 and relay/local-wake.mjs:201-202. Regression at test/relay-destructive-after-skip.test.mjs:581."],
  ["relay/claude-wake.mjs:39", "claudeStopHookInstalled: readFileSync(path.join(root, 'settings.json'), 'utf8')",
    "An unreadable settings file makes the hook probe false. The caller reports unknown activity and a warning at relay/claude-wake.mjs:21-23. A later probe rereads it."],
  ["relay/person.mjs:17", "enabledWakeUnits: readdir(folder)",
    "Enumeration failure omits awake indicators for this listing at relay/person.mjs:42-46. A later listing enumerates again."],
  ["relay/person.mjs:22", "enabledWakeUnits: readFile(path.join(folder, name), 'utf8')",
    "Locked or truncated policy skips the unit's awake indicator at relay/person.mjs:21-24 and relay/person.mjs:42-46. The policy stays in place."],
];

const fsLiteral = /(['"\x60])(?:node:)?fs(?:\/promises)?\1/g;
const fsImport = /\bimport\s+([$\w*,{}\s]+?)\s+from\s*(['"])(?:node:)?fs(?:\/promises)?\2/g;
const fileMethod = /^(?:open|read|readFile|writeFile|readv|writev|truncate|stat|lstat|rename|unlink|rm|readdir)$/;
const identifier = /^[a-zA-Z_$][\w$]*$/;

function rawUses(source, relative) {
  const bindings = new Map();
  const code = source.replace(fsImport, (match, names) => {
    for (const part of names.replace(/[{}]/g, '').split(',')) {
      const [imported, alias] = part.trim().split(/\s+as\s+/);
      if (imported && imported !== 'constants') bindings.set(alias ?? imported, imported);
    }
    return match.replace(/[^\n]/g, ' ');
  });
  if (relative === 'relay/config.mjs' && /const\s+\{\s*access\s*\}\s*=\s*await import\(['"]node:fs\/promises['"]\)/.test(code)) {
    bindings.set('access', 'access');
  }
  const tokens = [];
  const lex = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'|[\w$]+|[^\s]/g;
  for (const match of code.matchAll(lex)) {
    if (!match[0].startsWith('//') && !match[0].startsWith('/*')) tokens.push({ value: match[0], at: match.index });
  }
  const uses = [];
  const add = (at, expression) => {
    const before = code.slice(0, at);
    const scope = [...before.matchAll(/^\s*(?:export\s+)?(?:async\s+)?function\s+([\w$]+)\s*\(/gm)].at(-1)?.[1] ?? '<module>';
    uses.push({ line: before.split('\n').length, expression: scope + ': ' + expression });
  };
  function call(index, endName, expression) {
    const start = tokens[index].at;
    const open = tokens[endName + 1];
    if (open?.value !== '(') {
      const line = code.slice(code.lastIndexOf('\n', start - 1) + 1, code.indexOf('\n', start)).trim();
      add(start, expression + ' in ' + line);
      return;
    }
    let depth = 0;
    for (let j = endName + 1; j < tokens.length; j++) {
      const { value, at } = tokens[j];
      if (value === '(' || value === '[' || value === '{') depth++;
      if (value === ')' || value === ']' || value === '}') depth--;
      // Listener bodies are independently scanned. The exception pins the watched path.
      if (depth === 1 && value === ',' && /\b(?:watch(?:File)?|withLock)$/.test(expression)) {
        const callback = expression.endsWith('withLock') ? 'operation' : 'listener';
        add(start, expression + code.slice(open.at, at) + ', ' + callback + ')');
        return;
      }
      if (depth === 0) {
        add(start, expression + code.slice(open.at, at + 1).replace(/\s+/g, ' '));
        return;
      }
    }
    add(start, expression + ' (unclosed call)');
  }
  // Track copies and injected defaults as well as ESM aliases.
  for (let i = 2; i < tokens.length; i++) {
    const name = tokens[i].value;
    if (bindings.has(name) && tokens[i-1].value === '=' && identifier.test(tokens[i-2].value)
      && !['(', '.', '['].includes(tokens[i+1]?.value)) bindings.set(tokens[i-2].value, bindings.get(name));
  }
  for (let i = 0; i < tokens.length; i++) {
    const { value } = tokens[i];
    const next = tokens[i+1]?.value;
    const reviewedAdapter = relative === 'relay/wake.mjs' && value === 'persistence'
      || relative === 'relay/store.mjs' && value === 'handle';
    if (identifier.test(value) && next === '[' && (reviewedAdapter || fileMethod.test(tokens[i+2]?.value?.replace(/^['"]|['"]$/g, ''))) && tokens[i+3]?.value === ']') {
      add(tokens[i].at, value + '[' + tokens[i+2].value + ']');
    }
    if (bindings.has(value) && tokens[i-1]?.value !== '.') {
      const imported = bindings.get(value);
      const name = imported === value || imported === '*' || imported === 'promises' ? value : imported + ' as ' + value;
      if (next === '.' && tokens[i+2]) {
        const method = tokens[i+2].value;
        if (method !== 'constants') call(i, i+2, name + '.' + method);
      } else call(i, i, name);
    } else if (identifier.test(value) && (next === '.' || next === '?' && tokens[i+2]?.value === '.')) {
      const j = next === '.' ? i+2 : i+3;
      if ((reviewedAdapter || fileMethod.test(tokens[j]?.value)) && tokens[j+1]?.value === '(') call(i, j, value + '.' + tokens[j].value);
    }
  }
  // A require(), import(), re-export or side-effect import has no approved binding.
  for (const match of code.matchAll(fsLiteral)) add(match.index, 'filesystem module reference');
  return uses;
}

function violations(relative, source, checkExceptions = false) {
  if (relative === helper || relative.startsWith('relay-plus/vault-client/')) return [];
  const permitted = [...(exceptions[relative] ?? [])];
  const permittedSites = reviewedSites.filter(([location]) => location.startsWith(relative + ':'))
    .map(([location, expression]) => `${location} ${expression}`);
  const findings = [];
  for (const { expression, line } of rawUses(source, relative)) {
    const site = relative + ':' + line + ' ' + expression;
    const siteIndex = permittedSites.indexOf(site);
    if (siteIndex !== -1) {
      permittedSites.splice(siteIndex, 1);
      continue;
    }
    const index = permitted.indexOf(expression);
    if (index === -1) findings.push(site);
    else permitted.splice(index, 1);
  }
  if (checkExceptions) {
    findings.push(...permitted.map(item => relative + ' unused exception: ' + item));
    findings.push(...permittedSites.map(site => site + ' unused site exception'));
  }
  return findings;
}

// The native sources are small. A content change triggers review of their file access.
// Normalize text line endings so identical checkouts pass on Windows and Unix.
const native = {
  'make-shortcut.vbs': '7a6c49f17dc69aa8c6c4d400d1dd5eb16b02e008d510ffc716064b894337df1f', // Writes one installer-owned Windows shortcut.
  'relay-plus/cosmic-keys/helpers/windows/cosmic-keys.cs': '9171d3d1a9e636e62d003f0e6a36440845800adbd4d397f746652b21b0860726', // DPAPI conversion through stdin/stdout only.
  'relay-plus/cosmic-keys/bin/windows/cosmic-keys.exe': '2a47d13dfa6ce01a692caa0bee6bc99f8ba6439f6a235ca7ba2fe92da7f247de', // Compiled form of the reviewed native DPAPI helper.
};

test('only reviewed filesystem call sites bypass the durable-file helper', async () => {
  const findings = [];
  const files = new Set();
  for (const entry of await readdir(engine, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const absolute = path.join(entry.parentPath, entry.name);
    const relative = path.relative(engine, absolute).split(path.sep).join('/');
    files.add(relative);
    // vault-client/README.md requires replacement from Vault's build; its files are Vault's.
    if (relative.startsWith('relay-plus/vault-client/') || relative === helper) continue;
    if (Object.hasOwn(native, relative)) {
      const bytes = await readFile(absolute);
      const content = relative.endsWith('.exe') ? bytes : bytes.toString('utf8').replace(/\r\n/g, '\n');
      if (createHash('sha256').update(content).digest('hex') !== native[relative]) findings.push(relative + ' native file changed');
    } else if (/\.[cm]?js$/.test(relative)) {
      findings.push(...violations(relative, await readFile(absolute, 'utf8'), true));
    } else if (!/\.(?:json|md)$/.test(relative)) findings.push(relative + ' unreviewed file type');
  }
  for (const relative of [...Object.keys(exceptions), ...Object.keys(native), helper]) {
    if (!files.has(relative)) findings.push(relative + ' missing reviewed file');
  }
  assert.deepEqual(findings.sort(), []);
});

test('filesystem references fail closed, including in modules with reviewed exceptions', () => {
  const allowed = "import { stat } from 'node:fs/promises';\nasync function findConverter() { await stat(candidate); }";
  assert.deepEqual(violations('sync/media.mjs', allowed), []);
  assert.equal(violations('sync/media.mjs', allowed.replace('await stat(candidate);', 'await stat(candidate); await stat(candidate);')).length, 1);
  assert.equal(violations('sync/media.mjs', allowed.replace('stat(candidate)', 'stat(networkRecord)')).length, 1);
  for (const source of [
    "import { readFile as load } from 'fs/promises'; await load(file);",
    "import fs from 'node:fs'; const { promises: io } = fs; await io.rename(temp, file);",
    "import * as disk from 'node:fs/promises'; const move = disk['rename'];",
    "const io = await import(\n'node:fs/promises'\n);",
    "const { stat } = require('fs');",
    "export { unlink } from 'node:fs/promises';",
    "export *\nfrom 'fs';",
    "import { promises } from 'fs'; const io = promises; io.rm(file);",
    "import { readFile } from 'fs'; const callback = readFile;",
    "await readDurableFile(filename, { read: fd => fd.readFile('utf8') });",
    "await readDurableFile(filename, { read: fd => fd['writeFile'](bytes) });",
    "import { watch } from 'node:fs'; function start() { watch(origin.paths.origin, wake); watch(file, wake); }",
  ]) assert.ok(violations('relan/runtime.mjs', source).length, source);
});

test('the restored modules reject added filesystem calls even at an existing read site', async () => {
  const relative = 'relay/claude-wake.mjs';
  const source = await readFile(path.join(engine, relative), 'utf8');
  const reviewed = source.split('\n')[38];
  const newRead = "readFileSync(path.join(root, 'other.json'), 'utf8')";
  assert.deepEqual(violations(relative, source), []);
  assert.equal(violations(relative, source.replace(reviewed, reviewed + ' ' + newRead)).length, 1);
  assert.equal(violations(relative, source.replace(reviewed, reviewed + '\n' + newRead)).length, 1);
  assert.equal(violations(relative, '\n' + source).length, 1);
  assert.equal(violations('relay/wake.mjs', "await persistence['write']('policies', key, record);").length, 1);
});
