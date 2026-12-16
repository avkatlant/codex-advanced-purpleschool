import timers from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';

export type Context = { cwd: string; logPath?: string };
export type Command = readonly string[];
export type Result = { code: number; stdout: string; stderr: string };
type Options = {
  input?: string; stdoutPath?: string; stderrPath?: string;
  env?: Record<string, string>; capture?: boolean;
};

export function formatCommand(command: Command): string {
  return command.map(part => JSON.stringify(part)).join(' ');
}

export function log(context: Context, message: string): void {
  console.log(message);
  if (context.logPath) appendFileSync(context.logPath, `${message}\n`);
}

export async function runCommand(context: Context, command: Command, options: Options = {}): Promise<Result> {
  const started = Date.now();
  return new Promise(resolve => {
    let stdout = '', stderr = '', error = '';
    const child = spawn(command[0], command.slice(1), {
      cwd: context.cwd, env: { ...process.env, ...options.env }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdout.on('data', data => {
      if (options.capture !== false) stdout += data.toString();
      if (options.stdoutPath) appendFileSync(options.stdoutPath, data);
    });
    child.stderr.on('data', data => {
      if (options.capture !== false) stderr += data.toString();
      if (options.stderrPath) appendFileSync(options.stderrPath, data);
    });
    child.on('error', value => { error = value.message; });
    child.stdin.on('error', value => { error = value.message; });
    child.on('close', (code, signal) => {
      const resultCode = error ? 1 : (code ?? 1);
      const diagnostic = error || (signal ? `signal=${signal}` : '');
      if (diagnostic && options.stderrPath) appendFileSync(options.stderrPath, `${diagnostic}\n`);
      log(context, `${formatCommand(command)} exit=${resultCode} duration_ms=${Date.now() - started}`);
      resolve({ code: resultCode, stdout, stderr: stderr + diagnostic });
    });
    child.stdin.end(options.input);
  });
}

export class NetworkError extends Error {
  retryAfterMs = 0;
}
export class AuthenticationError extends Error {}

export async function retryNetwork<T>(context: Context, operation: (retry: boolean) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation(attempt > 0);
    } catch (error) {
      if (!(error instanceof NetworkError) || attempt >= 5) throw error;
      const delay = Math.max(error.retryAfterMs, 5000 * 2 ** attempt) + Math.floor(Math.random() * 1000);
      log(context, `network_error: ${error.message.trim()} — повтор ${attempt + 1}/5 через ${delay} мс`);
      await timers.setTimeout(delay);
    }
  }
}

export async function mustRun(context: Context, command: Command, options: Options & { once?: boolean } = {}): Promise<string> {
  const [tool, action, verb] = command;
  const read = tool === 'git' ? ['fetch', 'ls-remote'].includes(action)
    : tool === 'gh' && ['list', 'view'].includes(verb);
  const execute = async () => {
    const result = await runCommand(context, command, options);
    if (result.code === 0) return result.stdout.trim();
    const detail = result.stderr || result.stdout;
    const message = `${formatCommand(command)}: ${detail}`;
    if (tool === 'gh' || read || (tool === 'git' && action === 'push')) {
      if (/permission denied \(publickey|authentication failed|bad credentials|HTTP 401/i.test(detail)) {
        throw new AuthenticationError(message);
      }
      const retryAfter = /retry-after:\s*(\d+)/i.exec(detail);
      if (retryAfter && /(?:HTTP (?:429|403)|rate limit)/i.test(detail) && Number(retryAfter[1]) <= 2147482) {
        const error = new NetworkError(message);
        error.retryAfterMs = Number(retryAfter[1]) * 1000;
        throw error;
      }
      if (!/non-fast-forward|\[rejected\]|host key verification failed|repository not found/i.test(detail)
        && /handshake timeout|connection (closed by|reset|timed out)|operation timed out|i\/o timeout|temporary failure in name resolution|could not resolve (host|hostname)|unexpected EOF|HTTP(?:\/\S+)? 50[234]\b|error connecting to api\.github\.com/i.test(detail)) {
        throw new NetworkError(message);
      }
    }
    throw new Error(message);
  };
  return read && !options.once ? retryNetwork(context, execute) : execute();
}
