import React, { useState } from 'react';
import { ChevronLeft, ChevronRight, HelpCircle, LucideIcon } from 'lucide-react';

export const surfaceCardClass =
  'bg-white dark:bg-[#0d1424] border border-slate-200/90 dark:border-slate-800/90 rounded-xl shadow-xs dark:shadow-[0_1px_0_0_rgba(255,255,255,0.03)_inset,0_10px_28px_-14px_rgba(0,0,0,0.65)]';

export const inputControlClass =
  'w-full px-3 py-2 text-sm bg-white dark:bg-[#080d19] border border-slate-300 dark:border-slate-700/80 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-blue-500 dark:focus:border-cyan-400/70 transition-colors';

export const primaryBtnClass =
  'inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 text-white rounded-lg shadow-xs transition-all whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed';

export const secondaryBtnClass =
  'inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-[#11192b] text-slate-700 dark:text-slate-200 rounded-lg hover:bg-slate-50 dark:hover:bg-[#162138] hover:border-slate-300 dark:hover:border-slate-600 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed';

export const PageHeader: React.FC<{
  title: string;
  subtitle: string;
  kicker?: string;
  actions?: React.ReactNode;
}> = ({ title, subtitle, kicker, actions }) => (
  <div className="flex flex-wrap items-start justify-between gap-4 pb-1">
    <div className="min-w-0">
      {kicker && (
        <p className="text-[11px] font-medium text-blue-600 dark:text-cyan-400 tracking-wide mb-1">
          {kicker}
        </p>
      )}
      <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50 text-balance">
        {title}
      </h1>
      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-3xl leading-relaxed">
        {subtitle}
      </p>
    </div>
    {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
  </div>
);

export const InfoTooltip: React.FC<{ text: string }> = ({ text }) => {
  const [open, setOpen] = useState(false);
  return (
    <span
      className="relative inline-flex items-center align-middle ml-1"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        onBlur={() => setOpen(false)}
        aria-label={text}
        className="text-slate-400 hover:text-blue-600 dark:hover:text-cyan-400 transition-colors"
      >
        <HelpCircle className="w-3.5 h-3.5" />
      </button>
      {open && (
        <span
          role="tooltip"
          className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-56 p-2.5 rounded-lg bg-slate-900 dark:bg-[#070b14] text-[11px] leading-snug text-slate-100 border border-slate-700/80 shadow-xl z-40 pointer-events-none"
        >
          {text}
        </span>
      )}
    </span>
  );
};

export const KpiCard: React.FC<{
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  icon?: LucideIcon;
  tooltip?: string;
  tone?: 'default' | 'positive' | 'warning' | 'danger' | 'accent';
}> = ({ label, value, sub, icon: Icon, tooltip, tone = 'default' }) => {
  const valueColor =
    tone === 'positive'
      ? 'text-emerald-600 dark:text-emerald-400'
      : tone === 'warning'
        ? 'text-amber-600 dark:text-amber-400'
        : tone === 'danger'
          ? 'text-rose-600 dark:text-rose-400'
          : tone === 'accent'
            ? 'text-blue-700 dark:text-cyan-300'
            : 'text-slate-900 dark:text-slate-50';

  return (
    <div className={`${surfaceCardClass} p-4 sm:p-5 flex flex-col justify-between`}>
      <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
        <span className="truncate font-medium">
          {label}
          {tooltip && <InfoTooltip text={tooltip} />}
        </span>
        {Icon && (
          <Icon className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" />
        )}
      </div>
      <div className={`mt-2 text-xl sm:text-2xl font-semibold font-mono-tabular ${valueColor}`}>
        {value}
      </div>
      {sub && (
        <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 truncate">{sub}</p>
      )}
    </div>
  );
};

export const StatusBanner: React.FC<{
  type: 'error' | 'success' | 'warning' | 'info';
  children: React.ReactNode;
}> = ({ type, children }) => {
  const classes =
    type === 'error'
      ? 'bg-rose-50 dark:bg-rose-950/35 border-rose-200 dark:border-rose-900/70 text-rose-800 dark:text-rose-300'
      : type === 'success'
        ? 'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-900/70 text-emerald-800 dark:text-emerald-300'
        : type === 'warning'
          ? 'bg-amber-50 dark:bg-amber-950/35 border-amber-200 dark:border-amber-900/70 text-amber-800 dark:text-amber-200'
          : 'bg-blue-50 dark:bg-cyan-950/25 border-blue-200 dark:border-cyan-900/60 text-blue-900 dark:text-cyan-200';
  return <div className={`px-4 py-3 rounded-xl border text-xs leading-relaxed ${classes}`}>{children}</div>;
};

export const EmptyState: React.FC<{
  icon: LucideIcon;
  title: string;
  description: string;
  action?: React.ReactNode;
}> = ({ icon: Icon, title, description, action }) => (
  <div className="py-12 px-6 text-center">
    <div className="w-11 h-11 rounded-xl bg-slate-100 dark:bg-[#121b2e] border border-slate-200 dark:border-slate-800 flex items-center justify-center mx-auto">
      <Icon className="w-5 h-5 text-slate-400 dark:text-cyan-400/80" />
    </div>
    <h3 className="mt-3.5 text-sm font-semibold text-slate-900 dark:text-slate-100">{title}</h3>
    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
      {description}
    </p>
    {action && <div className="mt-5 flex flex-wrap justify-center gap-2.5">{action}</div>}
  </div>
);

export const TableSkeleton: React.FC<{ rows?: number; cols?: number }> = ({
  rows = 5,
  cols = 6,
}) => (
  <>
    {Array.from({ length: rows }).map((_, r) => (
      <tr key={r} className="animate-pulse">
        {Array.from({ length: cols }).map((__, c) => (
          <td key={c} className="py-3.5 px-4">
            <div className="h-3.5 bg-slate-200/80 dark:bg-slate-800/80 rounded w-full max-w-[120px]" />
          </td>
        ))}
      </tr>
    ))}
  </>
);

export const PaginationBar: React.FC<{
  page: number;
  totalItems: number;
  pageSize: number;
  onPageChange: (nextPage: number) => void;
}> = ({ page, totalItems, pageSize, onPageChange }) => {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  if (totalItems <= pageSize) return null;
  const start = (page - 1) * pageSize + 1;
  const end = Math.min(totalItems, page * pageSize);

  return (
    <div className="px-4 py-3 border-t border-slate-200/80 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
      <span className="font-mono-tabular">
        Showing {start}–{end} of {totalItems}
      </span>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
        >
          <ChevronLeft className="w-3.5 h-3.5" />
          <span>Prev</span>
        </button>
        <span className="px-2 font-mono-tabular text-slate-700 dark:text-slate-300">
          {page} / {totalPages}
        </span>
        <button
          type="button"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
        >
          <span>Next</span>
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};

export const ConfirmModal: React.FC<{
  open: boolean;
  title: string;
  description: React.ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}> = ({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  danger = false,
  busy = false,
  onCancel,
  onConfirm,
}) => {
  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className={`${surfaceCardClass} max-w-md w-full p-6 space-y-4`}>
        <h3 className="text-base font-semibold text-slate-900 dark:text-slate-50">{title}</h3>
        <div className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          {description}
        </div>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200/80 dark:border-slate-800">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className={secondaryBtnClass}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={`px-4 py-2 text-xs font-medium text-white rounded-lg transition-colors disabled:opacity-50 ${
              danger
                ? 'bg-rose-600 hover:bg-rose-500'
                : 'bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500'
            }`}
          >
            {busy ? 'Processing...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
