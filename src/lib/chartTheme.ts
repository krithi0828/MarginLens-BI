export function getChartColors(theme: 'light' | 'dark') {
  const isDark = theme === 'dark';
  return {
    grid: isDark ? 'rgba(148, 163, 184, 0.12)' : '#e2e8f0',
    axisTick: isDark ? '#94a3b8' : '#64748b',
    tick: isDark ? '#94a3b8' : '#64748b',
    axis: isDark ? 'rgba(148, 163, 184, 0.25)' : '#cbd5e1',
    tooltipStyle: {
      backgroundColor: isDark ? '#0b1220' : '#ffffff',
      borderColor: isDark ? 'rgba(56, 189, 248, 0.28)' : '#cbd5e1',
      borderRadius: '10px',
      fontSize: '12px',
      color: isDark ? '#f1f5f9' : '#0f172a',
      boxShadow: isDark
        ? '0 10px 25px -5px rgba(0, 0, 0, 0.6)'
        : '0 8px 20px -4px rgba(15, 23, 42, 0.12)',
    },
    tooltipLabelStyle: {
      color: isDark ? '#e2e8f0' : '#0f172a',
      fontWeight: 600,
    },
    tooltipItemStyle: {
      color: isDark ? '#cbd5e1' : '#334155',
    },
    electricBlue: '#3b82f6',
    cyan: '#06b6d4',
    cyanSoft: isDark ? 'rgba(34, 211, 238, 0.16)' : '#cffafe',
    blueSoft: isDark ? 'rgba(59, 130, 246, 0.2)' : '#dbeafe',
    emerald: '#10b981',
    emeraldSoft: isDark ? 'rgba(16, 185, 129, 0.18)' : '#dcfce7',
    slateLine: isDark ? '#e2e8f0' : '#0f172a',
  };
}
