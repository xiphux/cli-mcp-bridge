import { spawn } from 'node:child_process';
import type { Readable } from 'node:stream';

/**
 * How long a process may take to clean up after SIGTERM. Some CLIs leave a
 * lock behind when killed outright, which blocks the calls after it.
 */
const KILL_GRACE_MS = 2000;

export interface Command {
  /** Absolute path. */
  file: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
  cwd: string;
  /** Ends the process when it aborts. */
  signal: AbortSignal;
  /** Bytes kept of each output stream. The rest is read and dropped. */
  keepBytes: number;
}

export interface Captured {
  text: string;
  /** What the process wrote, which may be more than was kept. */
  totalBytes: number;
}

export interface Outcome {
  stdout: Captured;
  stderr: Captured;
  /** Null if a signal ended the process. */
  exitCode: number | null;
  /** Whether the bridge ended the process. */
  terminated: boolean;
}

/**
 * Runs one process without a shell, in a process group of its own so that its
 * children end with it. `spawn` because `execFile` cannot create the group.
 * Rejects only if the process cannot be started.
 */
export function execute(command: Command): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    const child = spawn(command.file, command.args, {
      cwd: command.cwd,
      env: command.env,
      shell: false,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout = capture(child.stdout, command.keepBytes);
    const stderr = capture(child.stderr, command.keepBytes);
    let terminated = false;
    let killTimer: NodeJS.Timeout | undefined;

    const killSoon = () => {
      killTimer ??= setTimeout(() => {
        signalGroup(child.pid, 'SIGKILL');
        // A process that left the group may still hold these open.
        child.stdout.destroy();
        child.stderr.destroy();
      }, KILL_GRACE_MS);
    };
    const terminate = () => {
      terminated = true;
      signalGroup(child.pid, 'SIGTERM');
      killSoon();
    };

    child.once('error', (error) => {
      command.signal.removeEventListener('abort', terminate);
      reject(error);
    });
    // Children that outlive the main process get the same grace.
    child.once('exit', killSoon);
    child.once('close', (exitCode) => {
      command.signal.removeEventListener('abort', terminate);
      if (!terminated) {
        clearTimeout(killTimer);
        signalGroup(child.pid, 'SIGKILL');
      }
      resolve({ stdout: stdout(), stderr: stderr(), exitCode, terminated });
    });
    if (command.signal.aborted) terminate();
    else command.signal.addEventListener('abort', terminate, { once: true });
  });
}

function signalGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, signal);
  } catch {
    // The whole group has already ended.
  }
}

function capture(stream: Readable, keepBytes: number): () => Captured {
  const chunks: Buffer[] = [];
  let kept = 0;
  let totalBytes = 0;
  stream.on('data', (chunk: Buffer) => {
    totalBytes += chunk.length;
    if (kept >= keepBytes) return;
    const part = chunk.subarray(0, keepBytes - kept);
    chunks.push(part);
    kept += part.length;
  });
  return () => ({ text: Buffer.concat(chunks).toString('utf8'), totalBytes });
}
