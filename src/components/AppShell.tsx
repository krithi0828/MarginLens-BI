import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bell,
  Boxes,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Database,
  FileSpreadsheet,
  FlaskConical,
  Globe,
  LayoutDashboard,
  LineChart,
  LogOut,
  Menu,
  Moon,
  Package,
  Percent,
  Plus,
  Settings,
  Sliders,
  Sun,
  User as UserIcon,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';

export const NAV_ITEMS = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, group: 'Overview' },
  { id: 'datasets', label: 'Upload Data', icon: Database, group: 'Overview' },
  { id: 'products', label: 'Products', icon: Package, group: 'Operations' },
  { id: 'inventory', label: 'Inventory', icon: Boxes, group: 'Operations' },
  { id: 'profitability', label: 'Profit Analysis', icon: BarChart3, group: 'Operations' },
  { id: 'pricing', label: 'Pricing Intelligence', icon: Sliders, group: 'Intelligence & ML' },
  { id: 'forecasting', label: 'Future Sales Prediction', icon: LineChart, group: 'Intelligence & ML' },
  { id: 'competitors', label: 'Competitor Price Comparison', icon: Globe, group: 'Intelligence & ML' },
  { id: 'customers', label: 'Customer Groups', icon: Users, group: 'Intelligence & ML' },
  { id: 'promotions', label: 'Promotional Discounts', icon: Percent, group: 'Intelligence & ML' },
  { id: 'simulation', label: 'Simulation Studio', icon: FlaskConical, group: 'Intelligence & ML' },
  { id: 'monitoring', label: 'Prediction Performance', icon: Activity, group: 'Intelligence & ML' },
  { id: 'reports', label: 'Reports & Exports', icon: FileSpreadsheet, group: 'Settings' },
  { id: 'settings', label: 'Settings', icon: Settings, group: 'Settings' },
] as const;

const NAV_GROUPS = ['Overview', 'Operations', 'Intelligence & ML', 'Settings'] as const;

interface NotificationPreview {
  id: number;
  severity: string;
  title: string;
  message: string;
  isRead: boolean;
  createdAt: string;
}

interface AppShellProps {
  activeTab: string;
  onSelectTab: (id: string) => void;
  onNewBusiness: () => void;
  children: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({
  activeTab,
  onSelectTab,
  onNewBusiness,
  children,
}) => {
  const {
    user,
    businesses,
    activeBusiness,
    setActiveBusinessId,
    theme,
    toggleTheme,
    apiFetch,
    logout,
  } = useAuth();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationPreview[]>([]);
  const [notifLoading, setNotifLoading] = useState(false);

  const notifRef = useRef<HTMLDivElement | null>(null);
  const profileRef = useRef<HTMLDivElement | null>(null);

  const activeNav = NAV_ITEMS.find((i) => i.id === activeTab) || NAV_ITEMS[0];

  const loadNotifications = useCallback(async () => {
    if (!activeBusiness) {
      setNotifications([]);
      return;
    }
    setNotifLoading(true);
    try {
      const res = await apiFetch<{ notifications: NotificationPreview[] }>(
        `/api/notifications?businessId=${activeBusiness.id}`,
      );
      setNotifications(res.notifications || []);
    } catch {
      // Fail silently in shell header
    } finally {
      setNotifLoading(false);
    }
  }, [activeBusiness, apiFetch]);

  useEffect(() => {
    loadNotifications();
  }, [loadNotifications, activeTab]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
        setProfileOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setNotifOpen(false);
        setProfileOpen(false);
        setMobileOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, []);

  const unreadCount = notifications.filter((n) => !n.isRead).length;

  const handleMarkRead = async (id: number) => {
    try {
      await apiFetch(`/api/notifications/${id}/read`, { method: 'PATCH' });
      setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, isRead: true } : n)));
    } catch {
      // Ignore transient error in popover
    }
  };

  const userInitials = (user?.displayName || user?.email || 'ML')
    .split(/\s+|@/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || '')
    .join('');

  const renderSidebarLinks = (isMobile = false) => (
    <nav className="flex-1 px-2.5 py-3 space-y-4 overflow-y-auto" aria-label="Primary Navigation">
      {NAV_GROUPS.map((group) => {
        const items = NAV_ITEMS.filter((item) => item.group === group);
        return (
          <div key={group} className="space-y-1">
            {(!collapsed || isMobile) && (
              <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                {group}
              </div>
            )}
            {items.map((item) => {
              const Icon = item.icon;
              const active = item.id === activeTab;
              const showBadge = false;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    onSelectTab(item.id);
                    if (isMobile) setMobileOpen(false);
                  }}
                  aria-current={active ? 'page' : undefined}
                  className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-all whitespace-nowrap ${
                    active
                      ? 'bg-gradient-to-r from-blue-600 to-cyan-600 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#131d33] hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                  title={collapsed && !isMobile ? item.label : undefined}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" />
                    {(!collapsed || isMobile) && <span className="truncate">{item.label}</span>}
                  </span>
                  {showBadge && (!collapsed || isMobile) && (
                    <span
                      className={`px-1.5 py-0.5 text-[10px] font-mono-tabular rounded-full ${
                        active
                          ? 'bg-white/20 text-white'
                          : 'bg-rose-100 dark:bg-rose-950/70 text-rose-700 dark:text-rose-300'
                      }`}
                    >
                      {unreadCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        );
      })}
    </nav>
  );

  return (
    <div className="min-h-screen flex bg-[#f5f7fb] dark:bg-[#070b14] text-slate-900 dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside
        className={`hidden lg:flex flex-col border-r border-slate-200 dark:border-slate-800/80 bg-white dark:bg-[#0a101d] transition-all duration-200 shrink-0 ${
          collapsed ? 'w-16' : 'w-64'
        }`}
      >
        <div className="h-14 px-3.5 border-b border-slate-200 dark:border-slate-800/80 flex items-center justify-between">
          {!collapsed && (
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-blue-600 to-cyan-500 flex items-center justify-center text-white text-xs font-bold shadow-xs shrink-0">
                ML
              </div>
              <span className="text-sm font-bold tracking-tight text-slate-900 dark:text-slate-50 whitespace-nowrap">
                MarginLens <span className="text-blue-600 dark:text-cyan-400">BI</span>
              </span>
            </div>
          )}
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            className="p-1.5 rounded-md text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#131d33] hover:text-slate-900 dark:hover:text-slate-100 transition-colors"
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
          </button>
        </div>
        {renderSidebarLinks(false)}
        <div className="p-2.5 border-t border-slate-200 dark:border-slate-800/80">
          <button
            type="button"
            onClick={logout}
            className="w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-slate-100 dark:hover:bg-[#131d33] rounded-lg transition-colors"
            title={collapsed ? 'Sign Out' : undefined}
          >
            <LogOut className="w-4 h-4 shrink-0" />
            {!collapsed && <span>Sign Out</span>}
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/75 backdrop-blur-xs"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative w-68 max-w-[82vw] bg-white dark:bg-[#0a101d] border-r border-slate-200 dark:border-slate-800 flex flex-col z-10">
            <div className="h-14 px-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-blue-600 to-cyan-500 flex items-center justify-center text-white text-xs font-bold">
                  ML
                </div>
                <span className="text-sm font-bold text-slate-900 dark:text-slate-50">
                  MarginLens <span className="text-blue-600 dark:text-cyan-400">BI</span>
                </span>
              </div>
              <button
                type="button"
                onClick={() => setMobileOpen(false)}
                aria-label="Close navigation"
                className="p-1.5 rounded-md text-slate-500 hover:bg-slate-100 dark:hover:bg-[#131d33]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {renderSidebarLinks(true)}
            <div className="p-3 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={logout}
                className="w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-rose-500 rounded-lg"
              >
                <LogOut className="w-4 h-4" />
                <span>Sign Out</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-30 h-14 px-4 sm:px-6 bg-white/95 dark:bg-[#0a101d]/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800/80 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#131d33]"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-xs min-w-0">
              <span className="hidden sm:inline text-slate-500 dark:text-slate-400 truncate max-w-[180px]">
                {activeBusiness?.name}
              </span>
              <span className="hidden sm:inline text-slate-300 dark:text-slate-700">/</span>
              <span className="font-semibold text-slate-900 dark:text-slate-50 truncate">
                {activeNav.label}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <select
              value={activeBusiness?.id || ''}
              onChange={(e) => setActiveBusinessId(Number(e.target.value))}
              className="max-w-[160px] sm:max-w-[210px] px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-[#11192b] border border-slate-200 dark:border-slate-700/80 rounded-lg text-slate-800 dark:text-slate-100 truncate focus:outline-none focus:border-blue-500 dark:focus:border-cyan-400"
              aria-label="Switch business workspace"
            >
              {businesses.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.isDemo ? `[DEMO] ${b.name}` : b.name}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={onNewBusiness}
              className="p-1.5 border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-[#11192b] rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#162138] transition-colors"
              title="Create new business workspace"
              aria-label="Create new business workspace"
            >
              <Plus className="w-4 h-4" />
            </button>

            {/* Notifications Popover */}
            <div className="relative" ref={notifRef}>
              <button
                type="button"
                onClick={() => {
                  setNotifOpen((v) => !v);
                  setProfileOpen(false);
                }}
                className="relative p-1.5 border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-[#11192b] rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#162138] transition-colors"
                aria-label="Notifications"
                aria-expanded={notifOpen}
              >
                <Bell className="w-4 h-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-rose-600 text-white text-[10px] font-mono-tabular font-semibold flex items-center justify-center">
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 sm:w-96 bg-white dark:bg-[#0d1424] border border-slate-200 dark:border-slate-700/90 rounded-xl shadow-2xl z-50 overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Workspace Alerts ({unreadCount} unread)
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setNotifOpen(false);
                        onSelectTab('alerts');
                      }}
                      className="text-[11px] font-medium text-blue-600 dark:text-cyan-400 hover:underline"
                    >
                      Open Alerts Console
                    </button>
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
                    {notifLoading && notifications.length === 0 ? (
                      <div className="p-4 text-xs text-slate-500 text-center">Loading alerts...</div>
                    ) : notifications.length === 0 ? (
                      <div className="p-5 text-xs text-slate-500 dark:text-slate-400 text-center">
                        No alerts generated for this workspace yet.
                      </div>
                    ) : (
                      notifications.slice(0, 5).map((n) => (
                        <div
                          key={n.id}
                          className={`p-3 flex items-start justify-between gap-2.5 text-xs ${
                            n.isRead ? 'opacity-65' : 'bg-blue-50/40 dark:bg-cyan-950/15'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              {n.severity === 'critical' && (
                                <AlertTriangle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                              )}
                              <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                                {n.title}
                              </span>
                            </div>
                            <p className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-400 line-clamp-2">
                              {n.message}
                            </p>
                          </div>
                          {!n.isRead && (
                            <button
                              type="button"
                              onClick={() => handleMarkRead(n.id)}
                              title="Mark read"
                              className="p-1 rounded border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-emerald-500 shrink-0"
                            >
                              <Check className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={toggleTheme}
              className="p-1.5 border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-[#11192b] rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#162138] transition-colors"
              aria-label="Toggle color theme"
              title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            >
              {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
            </button>

            {/* User Profile Dropdown */}
            <div className="relative" ref={profileRef}>
              <button
                type="button"
                onClick={() => {
                  setProfileOpen((v) => !v);
                  setNotifOpen(false);
                }}
                className="flex items-center gap-2 pl-1.5 pr-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-[#11192b] hover:bg-slate-50 dark:hover:bg-[#162138] transition-colors"
                aria-label="User profile menu"
                aria-expanded={profileOpen}
              >
                <span className="w-6 h-6 rounded-md bg-gradient-to-br from-blue-600 to-cyan-600 text-white text-[10px] font-semibold flex items-center justify-center shrink-0">
                  {userInitials}
                </span>
                <span className="hidden md:inline text-xs font-medium text-slate-700 dark:text-slate-200 truncate max-w-[120px]">
                  {user?.displayName || user?.email}
                </span>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              </button>

              {profileOpen && (
                <div className="absolute right-0 mt-2 w-60 bg-white dark:bg-[#0d1424] border border-slate-200 dark:border-slate-700/90 rounded-xl shadow-2xl z-50 overflow-hidden">
                  <div className="px-3.5 py-3 border-b border-slate-200 dark:border-slate-800">
                    <div className="flex items-center gap-2">
                      <UserIcon className="w-3.5 h-3.5 text-blue-600 dark:text-cyan-400 shrink-0" />
                      <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {user?.displayName || 'Workspace Owner'}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {user?.email}
                    </p>
                  </div>
                  <div className="p-1.5 space-y-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        setProfileOpen(false);
                        onSelectTab('settings');
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#131d33]"
                    >
                      <Settings className="w-3.5 h-3.5 text-slate-400" />
                      <span>Workspace Settings</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setProfileOpen(false);
                        onSelectTab('reports');
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#131d33]"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-slate-400" />
                      <span>Exports &amp; Reports</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setProfileOpen(false);
                        onSelectTab('alerts');
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#131d33]"
                    >
                      <Bell className="w-3.5 h-3.5 text-slate-400" />
                      <span>Alerts &amp; Risk Feed</span>
                    </button>
                  </div>
                  <div className="p-1.5 border-t border-slate-200 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => {
                        setProfileOpen(false);
                        logout();
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>Sign Out</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        {activeBusiness?.isDemo && (
          <div className="px-6 py-2 bg-amber-50 dark:bg-amber-950/35 border-b border-amber-200 dark:border-amber-900/70 text-xs text-amber-800 dark:text-amber-200">
            <strong>DEMONSTRATION WORKSPACE:</strong> This workspace contains isolated synthetic
            demonstration records for exploring features without mixing with your real business data.
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
          {children}
        </main>
      </div>
    </div>
  );
};
