import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { COMPANION_APPROVAL_MS } from '../../../packages/shared-types/student-companion.ts';

const zenity = '/usr/bin/zenity';

// The Linux/WSLg desktop is a separate approval channel from the requesting web
// page. A headless companion must never fall back to approving an HTTP request.
export function desktopApproval() {
  const { DISPLAY, XAUTHORITY, HOME } = process.env;
  if (!DISPLAY || !existsSync(zenity)) return undefined;

  return (origin: string, match: string, signal: AbortSignal): Promise<boolean> =>
    new Promise((resolve, reject) => {
      if (signal.aborted) return resolve(false);
      const message = [
        `Allow ${origin} to check your student pass on this device for up to one hour?`,
        `Only allow if checkout shows ${match} and you started this purchase.`,
        'You will still approve payment in your wallet.',
      ].join('\n\n');
      execFile(zenity, [
        '--question', '--default-cancel', '--no-markup', '--width=390',
        '--title=Portkey Student', '--ok-label=Allow', '--cancel-label=Cancel',
        `--timeout=${COMPANION_APPROVAL_MS / 1000}`, `--text=${message}`,
      ], {
        signal,
        // Never inherit the companion's wallet or operator credentials.
        env: { DISPLAY, XAUTHORITY, HOME, PATH: '/usr/bin:/bin' },
      }, (error, _stdout, stderr) => {
        if (signal.aborted || error?.code === 5) return resolve(false);
        if (error?.code === 1 && !/cannot open display|unable to init server/i.test(stderr)) return resolve(false);
        if (error) return reject(new Error('Device approval unavailable.'));
        resolve(true);
      });
    });
}
