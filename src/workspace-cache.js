/**
 * Best-effort JSON persistence for the v1.7 workspace repository detection cache
 * — REQUIREMENTS.md §31 and docs/ARCHITECTURE.md `src/workspace-cache.js`.
 *
 * The cache lives under the DSH state directory (see `src/index.js`), never in
 * the plugin configuration, and is never written through the config editor.
 * Loading and saving are both best-effort: a missing, malformed, unreadable, or
 * unwritable file degrades to "no cache" and never rejects the RPC.
 */

import * as defaultFs from 'node:fs/promises';
import { dirname } from 'node:path';

let temporarySequence = 0;

/**
 * Create a JSON-backed workspace repository cache.
 *
 * @param {object} options
 * @param {string} options.filePath absolute path of the JSON cache file
 * @param {object} [options.fs] optional `node:fs/promises`-shaped implementation
 * @returns {{ load(): Promise<object | undefined>, save(value: object): Promise<void> }}
 */
export function createJsonWorkspaceCache({ filePath, fs } = {}) {
  const fileSystem = fs !== null && typeof fs === 'object' ? fs : defaultFs;

  async function load() {
    try {
      const text = await fileSystem.readFile(filePath, 'utf8');
      const parsed = JSON.parse(text);

      // Only a plain object is a cache envelope; arrays, scalars, and null are
      // treated as a missing cache so the Host falls back to detection.
      return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed
        : undefined;
    } catch {
      return undefined;
    }
  }

  async function save(value) {
    let temporaryPath;

    try {
      await fileSystem.mkdir(dirname(filePath), { recursive: true });

      temporarySequence += 1;
      temporaryPath = `${filePath}.${process.pid}.${Date.now()}.${temporarySequence}.tmp`;

      const serialized = JSON.stringify(value);

      if (serialized === undefined) return;

      await fileSystem.writeFile(temporaryPath, serialized, 'utf8');
      await fileSystem.rename(temporaryPath, filePath);
      temporaryPath = undefined;
    } catch {
      // Best effort only: a failed write must never surface to the RPC caller.
      if (temporaryPath !== undefined) {
        try {
          if (typeof fileSystem.rm === 'function') {
            await fileSystem.rm(temporaryPath, { force: true });
          } else if (typeof fileSystem.unlink === 'function') {
            await fileSystem.unlink(temporaryPath);
          }
        } catch {
          /* leave the stray temp file behind rather than fail the RPC */
        }
      }
    }
  }

  return { load, save };
}
