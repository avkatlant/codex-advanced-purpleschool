import { join } from 'node:path';
import { assertClean } from './git.ts';
import { runChecks } from './checks.ts';
import type { Context, Command } from './exec.ts';
export async function preflight(context: Context, checks: Command[], directory: string): Promise<boolean> {
  await assertClean(context);
  const green = await runChecks(context, checks, join(directory, 'preflight.log'), false);
  await assertClean(context);
  return green;
}
