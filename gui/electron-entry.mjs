import { electronCliArgs, startElectronApp } from './electron.mjs';

export async function runElectronEntry(electron, argv = process.argv, dependencies = {}) {
  const failLaunch = error => {
    console.error('ONEM1ND failed to start:', error);
    electron.app.exit(1);
  };
  try {
    const cliArgs = electronCliArgs(argv, { isPackaged: electron.app.isPackaged, kitPath: electron.app.getAppPath() });
    if (cliArgs) {
      const runCli = dependencies.runCli ?? (await import('../cli/index.mjs')).runCli;
      electron.app.exit(await runCli(cliArgs));
    } else {
      void (dependencies.startElectronApp ?? startElectronApp)(electron, argv.slice(electron.app.isPackaged ? 1 : 2)).catch(failLaunch);
    }
  } catch (error) {
    failLaunch(error);
  }
}
