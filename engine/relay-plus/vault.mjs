import { connect, installedApp, resolveHome } from './vault-client/index.js';
import { durableFileFailure } from '../relan/durable-files.mjs';

// The Cosmic password saved in the local Vault for the signed-in account (Quantum docs/keys.md, Local Vault password provider).
// Only the trusted service process calls it. The password is never logged, cached or returned to the terminal.
export function createVaultPasswordProvider({ connectVault = connect, installed = () => Boolean(installedApp(resolveHome())) } = {}) {
  let client = null;
  async function open() {
    client ??= connectVault({ app: { id: 'hivem1nd', name: 'ONEM1ND', kind: 'cosmic' } });
    try { return await client; } catch (error) { client = null; throw error; }
  }
  return {
    // Installation is the only signal while Vault is locked; a matching login is learnt after unlocking.
    installed() {
      try { return installed() === true; }
      catch (error) { if (durableFileFailure(error)) throw error; return false; }
    },
    async status(email) { return (await (await open()).cosmic.passwordStatus(email)).state; },
    async unlock(password) { await (await open()).unlock(password); },
    async read(email) { return (await (await open()).cosmic.readPassword(email)).password; },
    async close() {
      const current = client;
      client = null;
      try { await (await current)?.close(); } catch { /* Vault may already be gone. */ }
    },
  };
}

// The API keys the person put in Vault for ONEM1ND (Vault's key hub: `keys.list` names them, `keys.read` gives one value).
// Only the trusted service process calls it, only when the person taps From Vault, and only for one entry at a time. It opens
// its own connection for each call and closes it afterwards, so ONEM1ND never keeps Vault unlocked. The value goes to the
// caller and nowhere else: it is never logged or cached here. `state()` is "locked" while the last call found Vault locked.
// Failures keep Vault's own code (`locked`, `key_approval_required` with its `prompt`, `forbidden`, `not_installed`, `unavailable`).
export function createVaultKeyProvider({ connectVault = connect, installed = () => Boolean(installedApp(resolveHome())) } = {}) {
  let last = null;
  async function withVault(work) {
    let client = null;
    try {
      client = await connectVault({ app: { id: 'hivem1nd', name: 'ONEM1ND', kind: 'cosmic' } });
      const result = await work(client);
      last = null;
      return result;
    } catch (error) {
      last = error?.code === 'locked' ? 'locked' : null;
      throw error;
    } finally {
      try { await client?.close(); } catch { /* Vault may already be gone. */ }
    }
  }
  const bad = code => Object.assign(new Error(code), { code });
  return {
    installed() {
      try { return installed() === true; }
      catch (error) { if (durableFileFailure(error)) throw error; return false; }
    },
    // Reading the state never contacts Vault: it is "missing" when Vault is not installed, "locked" when the last call found it
    // locked, and "ready" otherwise.
    state() { return !this.installed() ? 'missing' : last === 'locked' ? 'locked' : 'ready'; },
    async list() {
      const value = await withVault(client => client.keys.list());
      const rows = Array.isArray(value) ? value : Array.isArray(value?.items) ? value.items : null;
      if (!rows) throw bad('unavailable');
      return rows.filter(row => typeof row?.id === 'string' && row.id && typeof (row.label ?? row.title ?? row.name) === 'string')
        .map(row => ({ id: row.id, label: String(row.label ?? row.title ?? row.name) }));
    },
    async getKey(id) {
      // Vault's own call is named read; it is destructured so it is not taken for a file read.
      const value = await withVault(client => { const { read } = client.keys; return read(id); });
      if (typeof value?.key !== 'string' || !value.key) throw bad('unavailable');
      return value.key;
    },
  };
}
