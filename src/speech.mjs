import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./recognize.py', import.meta.url));

export function localSpeechRecognizer(python) {
  if (!python) return null;
  let active = 0;
  return pcm => {
    if (active >= 2) return Promise.reject(new Error('Speech recognition is busy.'));
    active++;
    return new Promise((resolve, reject) => {
      const child = execFile(python, [script], { timeout: 6000, maxBuffer: 1024 }, (error, output) => {
        active--;
        if (error) reject(new Error('Speech recognition could not complete.'));
        else resolve(output.trim());
      });
      child.stdin.on('error', () => {});
      child.stdin.end(pcm);
    });
  };
}
