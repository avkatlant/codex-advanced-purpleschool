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

export async function mustRun(context: Context, command: Command): Promise<string> {
  const result = await runCommand(context, command);
  if (result.code !== 0) throw new Error(`${formatCommand(command)}: ${result.stderr || result.stdout}`);
  return result.stdout.trim();
}
