import type { ReviewReport } from './review.ts';
export type ReviewVerdict = { blocking: boolean; previous?: ReviewReport };
export function renderReviewComment(report: ReviewReport, round: number, verdict: ReviewVerdict): string {
  const key = (item: ReviewReport['findings'][number]) => JSON.stringify([item.file, item.priority, item.title]);
  const current = new Set(report.findings.map(key));
  const previous = verdict.previous;
  const history = previous ? [
    ...previous.findings.map(item => `- ${current.has(key(item)) ? 'Осталось' : 'Больше не обнаружено'}: P${item.priority} ${item.file}:${item.line} — ${item.title}`),
    ...previous.criteria.filter(item => !item.met).map(item => {
      const now = report.criteria.find(next => next.criterion === item.criterion);
      return `- ${now?.met ? 'Исправлено' : 'Не подтверждено исправление'}: ${item.criterion}`;
    }),
  ].join('\n') : '';
  return `## Ревью, раунд ${round}: ${verdict.blocking ? 'changes' : 'approve'}\n\n${report.summary}\n\n`
    + `Критерии готовности:\n${report.criteria.map(item => `- ${item.met ? '✓' : '✗'} ${item.criterion} — ${item.evidence.replace(/\s+/g, ' ')}`).join('\n') || '- Нет'}\n\n`
    + [...report.findings].sort((a, b) => a.priority - b.priority)
      .map(item => `- P${item.priority}: "${item.file}:${item.line}" — ${item.title}\n  ${item.body}`).join('\n')
    + (history ? `\n\nПредыдущий раунд:\n${history}` : '')
    + `\n\n${verdict.blocking ? 'возвращено исполнителю' : 'принято, вливается в ветку фазы'}\n`;
}
