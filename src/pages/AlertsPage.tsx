import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, AlertTriangle, Bell, Check, Info, ScanSearch, Search } from 'lucide-react';
import { useToast } from '../components/ToastContext.tsx';
import {
  EmptyState,
  PageHeader,
  primaryBtnClass,
  StatusBanner,
  surfaceCardClass,
  inputControlClass,
} from '../components/ui/EnterprisePrimitives.tsx';
import { useAuth } from '../context/AuthContext.tsx';

export const AlertsPage: React.FC = () => {
  const { activeBusiness, apiFetch } = useAuth();
  const { pushToast } = useToast();
  const [alerts, setAlerts] = useState<any[]>([]);
  const [emailConfigured, setEmailConfigured] = useState(false);
  const [filter, setFilter] = useState<'all' | 'unread' | 'critical' | 'warning'>('all');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!activeBusiness) return;
    try {
      const res = await apiFetch(`/api/notifications?businessId=${activeBusiness.id}`);
      setAlerts(res.notifications || []);
      setEmailConfigured(Boolean(res.emailProviderConfigured));
    } catch (err: any) {
      setError(err?.message || 'Failed to load alerts.');
    }
  }, [activeBusiness, apiFetch]);

  useEffect(() => {
    load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return alerts.filter((a) => {
      if (filter === 'unread' && a.isRead) return false;
      if (filter === 'critical' && a.severity !== 'critical') return false;
      if (filter === 'warning' && a.severity !== 'warning') return false;
      if (q) {
        return (
          String(a.title || '').toLowerCase().includes(q) ||
          String(a.message || '').toLowerCase().includes(q) ||
          String(a.alertType || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [alerts, filter, search]);

  if (!activeBusiness) return null;

  const handleScan = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch('/api/notifications/scan', {
        method: 'POST',
        body: JSON.stringify({ businessId: activeBusiness.id }),
      });
      setAlerts(res.notifications || []);
      pushToast({
        variant: 'info',
        title: 'Scan Complete',
        message: `${res.notifications?.length ?? 0} workspace alert(s) evaluated.`,
      });
    } catch (err: any) {
      const msg = err?.message || 'Alert scan failed.';
      setError(msg);
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleMarkRead = async (id: number) => {
    await apiFetch(`/api/notifications/${id}/read`, { method: 'PATCH' });
    pushToast({ variant: 'success', message: 'Alert acknowledged.' });
    await load();
  };

  return (
    <div className="space-y-6">
      <PageHeader
        kicker="Automated Risk Monitoring"
        title="Alerts & Risk Notifications"
        subtitle="Automated checks across stock shortages, overstocking, low margins, competitor price undercuts, and model drift."
        actions={
          <button type="button" disabled={busy} onClick={handleScan} className={primaryBtnClass}>
            <ScanSearch className="w-3.5 h-3.5" />
            <span>{busy ? 'Scanning...' : 'Scan Business Data Now'}</span>
          </button>
        }
      />

      <StatusBanner type={emailConfigured ? 'success' : 'info'}>
        <strong>Email Delivery Status:</strong>{' '}
        {emailConfigured
          ? 'SMTP email provider configured and active.'
          : 'In-app alerts active. External email notifications require configuring SMTP_HOST, SMTP_USER, and SMTP_PASS in server secrets.'}
      </StatusBanner>

      {error && <StatusBanner type="error">{error}</StatusBanner>}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(['all', 'unread', 'critical', 'warning'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors capitalize ${
                filter === tab
                  ? 'bg-gradient-to-r from-blue-600 to-cyan-600 text-white border-transparent'
                  : 'bg-white dark:bg-[#0d1424] border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
        <div className="relative w-full sm:w-64">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search alerts..."
            className={`${inputControlClass} pl-8 py-1.5 text-xs`}
          />
        </div>
      </div>

      <div className={`${surfaceCardClass} divide-y divide-slate-100 dark:divide-slate-800/80`}>
        {filtered.length === 0 ? (
          <EmptyState
            icon={Bell}
            title="No Matching Alerts"
            description="Click Scan Business Data Now to inspect inventory, margins, and model health."
          />
        ) : (
          filtered.map((a) => {
            const Icon =
              a.severity === 'critical'
                ? AlertCircle
                : a.severity === 'warning'
                  ? AlertTriangle
                  : Info;
            return (
              <div
                key={a.id}
                className={`p-5 flex items-start justify-between gap-4 ${
                  a.isRead ? 'opacity-70' : ''
                }`}
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span
                      className={`inline-flex items-center gap-1 font-semibold uppercase ${
                        a.severity === 'critical'
                          ? 'text-rose-600 dark:text-rose-400'
                          : a.severity === 'warning'
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-blue-600 dark:text-cyan-400'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      {a.severity}
                    </span>
                    <span className="text-slate-400">·</span>
                    <span className="text-slate-500 dark:text-slate-400">
                      {a.alertType.replace(/_/g, ' ')}
                    </span>
                    <span className="text-slate-400">·</span>
                    <span className="text-slate-400 font-mono-tabular">
                      {new Date(a.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <h3 className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {a.title}
                  </h3>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    {a.message}
                  </p>
                </div>
                {!a.isRead && (
                  <button
                    type="button"
                    onClick={() => handleMarkRead(a.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-[#131d33] shrink-0"
                  >
                    <Check className="w-3 h-3" />
                    <span>Acknowledge</span>
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
