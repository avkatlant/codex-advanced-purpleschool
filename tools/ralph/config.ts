import { readFileSync } from 'node:fs';

export type Config = {
  phaseLabel: string; phaseBranch: string; maxIterations: number; maxFixAttempts: number; checks: string[][];
  review: { enabled: boolean; blockingPriorities: number[] };
};

export function loadConfig(path: string): Config {
  const config = JSON.parse(readFileSync(path, 'utf8'));
  if (typeof config.phaseLabel !== 'string' || !config.phaseLabel.trim()
    || typeof config.phaseBranch !== 'string' || !config.phaseBranch.trim()
    || !Number.isSafeInteger(config.maxIterations) || config.maxIterations < 1
    || !Number.isSafeInteger(config.maxFixAttempts) || config.maxFixAttempts < 1
    || !Array.isArray(config.checks) || !config.checks.length
    || !config.checks.every((command: unknown) => Array.isArray(command) && command.length
      && command.every(part => typeof part === 'string' && part.length))) throw new Error('Invalid Ralph config');
  const review = config.review === undefined ? { enabled: false, blockingPriorities: [0, 1] } : config.review;
  if (!review || typeof review.enabled !== 'boolean' || !Array.isArray(review.blockingPriorities)
    || !review.blockingPriorities.every((priority: unknown) => typeof priority === 'number' && [0, 1, 2, 3].includes(priority))) {
    throw new Error('Invalid Ralph review config');
  }
  return { ...config, review };
}

