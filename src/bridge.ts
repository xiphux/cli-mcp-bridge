import { ArgumentError } from './arguments.ts';
import type { Config, Tool } from './config.ts';
import { type Captured, execute } from './execute.ts';
import { Queue } from './queue.ts';
import { Redactor } from './redact.ts';

export interface ToolResult {
  text: string;
  isError: boolean;
}

/** One line of the log. Output is left out, since it may be private. */
export interface LogEntry {
  tool: string;
  outcome: 'ok' | 'failed' | 'timeout' | 'cancelled' | 'rejected';
  /** Absent if they did not fit the definition. */
  params?: unknown;
  reason?: string;
  exit_code?: number | null;
  duration_ms: number;
}

const TIMEOUT = Symbol('timeout');

/** Runs tool calls: checks the arguments, waits for a slot, reports back. */
export class Bridge {
  readonly #config: Config;
  readonly #log: (entry: LogEntry) => void;
  readonly #redactor: Redactor;
  readonly #queues = new Map<string, Queue>();
  readonly #stop = new AbortController();

  constructor(config: Config, log: (entry: LogEntry) => void) {
    this.#config = config;
    this.#log = log;
    this.#redactor = new Redactor(config.secrets);
    for (const { cli } of config.tools.values()) {
      if (!this.#queues.has(cli.name)) {
        this.#queues.set(cli.name, new Queue(cli.maxConcurrent));
      }
    }
  }

  get tools(): Iterable<Tool> {
    return this.#config.tools.values();
  }

  /** Ends running processes and refuses waiting calls. */
  stop(): void {
    this.#stop.abort();
  }

  /**
   * `cancelled` tells that the client is gone. It only keeps a waiting call
   * from starting: a write that is under way is left to finish.
   */
  async call(
    tool: Tool,
    input: unknown,
    cancelled: AbortSignal,
  ): Promise<ToolResult> {
    const started = performance.now();
    const finish = (
      result: ToolResult,
      entry: Omit<LogEntry, 'tool' | 'duration_ms'>,
    ) => {
      const duration_ms = Math.round(performance.now() - started);
      this.#log({ tool: tool.name, ...entry, duration_ms });
      return result;
    };

    let args: string[];
    try {
      args = tool.arguments.build(input);
    } catch (error) {
      if (!(error instanceof ArgumentError)) throw error;
      const reason = this.#redactor.redact(error.message);
      return finish(failure(`Invalid arguments: ${reason}. Nothing was run.`), {
        outcome: 'rejected',
        reason,
      });
    }
    const params = this.#redactParams(input);

    const { cli } = tool;
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(TIMEOUT), cli.timeoutMs);
    const ending = AbortSignal.any([deadline.signal, this.#stop.signal]);
    let isStarted = false;
    try {
      const outcome = await this.#queueOf(tool).run(
        AbortSignal.any([ending, cancelled]),
        () => {
          isStarted = true;
          return execute({
            file: cli.command,
            args,
            env: cli.env,
            cwd: this.#config.workingDirectory,
            signal: ending,
            // Enough to recognize a secret that straddles the limit.
            keepBytes: cli.maxOutputBytes + this.#redactor.longest,
          });
        },
      );
      const exit_code = outcome.exitCode;
      if (outcome.terminated) {
        return finish(failure(interrupted(tool, deadline.signal.aborted)), {
          outcome: deadline.signal.aborted ? 'timeout' : 'cancelled',
          params,
          exit_code,
        });
      }
      const stdout = this.#present(outcome.stdout, cli.maxOutputBytes);
      if (exit_code === 0) {
        return finish(
          { text: stdout, isError: false },
          { outcome: 'ok', params, exit_code },
        );
      }
      const stderr = this.#present(outcome.stderr, cli.maxOutputBytes);
      const status =
        exit_code === null
          ? 'was ended by a signal'
          : `exited with ${exit_code}`;
      return finish(
        failure(`The command ${status}.\n${stderr.trim() || stdout}`.trim()),
        { outcome: 'failed', params, exit_code },
      );
    } catch (error) {
      if (isStarted) {
        const reason = this.#redactor.redact(String(error));
        return finish(failure('The command could not be started.'), {
          outcome: 'failed',
          params,
          reason,
        });
      }
      const timedOut = deadline.signal.aborted;
      return finish(
        failure(
          timedOut
            ? `Timed out after ${cli.timeoutMs / 1000} s waiting for earlier calls. The command was not run.`
            : 'Cancelled before the command was run.',
        ),
        {
          outcome: timedOut ? 'timeout' : 'cancelled',
          params,
          reason: 'not started',
        },
      );
    } finally {
      clearTimeout(timer);
    }
  }

  #queueOf(tool: Tool): Queue {
    const queue = this.#queues.get(tool.cli.name);
    if (!queue) throw new Error(`no queue for ${tool.cli.name}`);
    return queue;
  }

  /** Output as the client sees it: redacted first, and only then cut. */
  #present({ text, totalBytes }: Captured, limit: number): string {
    const redacted = this.#redactor.redact(text);
    if (totalBytes <= limit) return redacted;
    // The kept text may end inside a secret, which is then not recognized.
    const safe = Math.max(0, redacted.length - this.#redactor.longest);
    const shown = redacted.slice(0, Math.min(limit, safe)).toWellFormed();
    return `${shown}\n[Output truncated: the command wrote ${totalBytes} bytes, and the limit is ${limit}.]`;
  }

  /** Only for input that passed the checks, so it is a flat object. */
  #redactParams(input: unknown): unknown {
    return Object.fromEntries(
      Object.entries(input as object).map(([name, value]) => [
        name,
        typeof value === 'string' ? this.#redactor.redact(value) : value,
      ]),
    );
  }
}

function failure(text: string): ToolResult {
  return { text, isError: true };
}

/** Some CLIs save a change locally and send it with a later command. */
function interrupted(tool: Tool, timedOut: boolean): string {
  const what = timedOut
    ? `Timed out after ${tool.cli.timeoutMs / 1000} s, and the command was stopped.`
    : 'The bridge is shutting down, and the command was stopped.';
  if (tool.readOnly) return what;
  return `${what} The result is unknown: the change may have been made, or may still take effect later. Check the current state before trying again.`;
}
