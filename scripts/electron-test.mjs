import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const x11 = process.platform === 'linux' && Boolean(process.env.DISPLAY);
// Electron initializes Ozone before an application's JS can append switches.
// Pass the backend on the command line so Xvfb tests never use the host Wayland session.
const child = spawn(require('electron'), [...(x11 ? ['--ozone-platform=x11'] : []), ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, ...(x11 ? { ELECTRON_OZONE_PLATFORM_HINT: 'x11' } : {}) }
});
child.on('error', error => { console.error(error); process.exitCode = 1; });
child.on('exit', (code, signal) => { if (signal) process.kill(process.pid, signal); else process.exitCode = code ?? 1; });
