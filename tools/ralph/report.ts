import { writeFileSync } from 'node:fs';

export type Report = { status: 'done' | 'blocked' | 'failed'; summary: string; commit_message: string };

export const reportSchema = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['done', 'blocked', 'failed'] },
    summary: { type: 'string' },
    commit_message: { type: 'string' },
  },
  required: ['status', 'summary', 'commit_message'],
  additionalProperties: false,
};

export function writeReportSchema(path: string): void {
  writeFileSync(path, `${JSON.stringify(reportSchema, null, 2)}\n`);
}

export function parseReport(source: string): Report {
  const value = JSON.parse(source);
  if (!value || Array.isArray(value) || typeof value !== 'object'
    || Object.keys(value).length !== 3
    || !['done', 'blocked', 'failed'].includes(value.status)
    || typeof value.summary !== 'string' || typeof value.commit_message !== 'string'
    || !reportSchema.required.every(key => Object.hasOwn(value, key))) {
    throw new Error('Invalid agent report: expected status, summary and commit_message only');
  }
  return value;
}
