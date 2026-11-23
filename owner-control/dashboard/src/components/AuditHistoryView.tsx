import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { AuditEventRecord, AuditOutcome } from '../types';
import { AuditOutcomeLabel, formatTimestamp } from './StatusIndicator';

export function AuditHistoryView({ auditLogs }: { auditLogs: AuditEventRecord[] }) {
  const [outcomeFilter, setOutcomeFilter] = useState<'all' | AuditOutcome>('all');
  const [search, setSearch] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return auditLogs.filter((evt) => {
      if (outcomeFilter !== 'all' && evt.outcome !== outcomeFilter) return false;
      if (!q) return true;
      return (
        evt.action.toLowerCase().includes(q) ||
        evt.actorEmail.toLowerCase().includes(q) ||
        evt.targetId.toLowerCase().includes(q) ||
        evt.detail.toLowerCase().includes(q)
      );
    });
  }, [auditLogs, outcomeFilter, search]);

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <select
          aria-label="Filter audit events by outcome"
          value={outcomeFilter}
          onChange={(e) => setOutcomeFilter(e.target.value as 'all' | AuditOutcome)}
          className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-800 dark:text-slate-200"
        >
          <option value="all">All Outcomes</option>
          <option value="allowed">Allowed</option>
          <option value="denied">Denied</option>
          <option value="error">Error</option>
        </select>

        <div className="relative">
          <Search
            className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter action, actor, target, detail…"
            className="w-full sm:w-80 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-8 pr-3 py-1.5 text-xs text-slate-800 dark:text-slate-200 placeholder:text-slate-400"
          />
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            No audit records match your search filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-4">Timestamp</th>
                  <th className="py-3 px-4">Outcome</th>
                  <th className="py-3 px-4">Action</th>
                  <th className="py-3 px-4">Actor</th>
                  <th className="py-3 px-4">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                {filtered.map((evt) => (
                  <tr
                    key={evt.id}
                    className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30"
                  >
                    <td className="py-3 px-4 align-top font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {formatTimestamp(evt.timestamp)}
                    </td>
                    <td className="py-3 px-4 align-top whitespace-nowrap">
                      <AuditOutcomeLabel outcome={evt.outcome} />
                    </td>
                    <td className="py-3 px-4 align-top font-mono font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {evt.action}
                    </td>
                    <td className="py-3 px-4 align-top">
                      <div className="text-slate-800 dark:text-slate-200">
                        {evt.actorEmail}
                      </div>
                      <div className="font-mono text-[11px] text-slate-400">
                        {evt.targetType}:{evt.targetId}
                      </div>
                    </td>
                    <td className="py-3 px-4 align-top text-slate-600 dark:text-slate-300 max-w-md">
                      {evt.detail}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
