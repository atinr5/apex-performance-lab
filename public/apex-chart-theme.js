/**
 * Global STRIV-Style Chart.js Theme & Color Remapper
 * Automatically styles EVERY chart across Overview, AuraSync, Dual Analytics,
 * Biomechanics, and Exercises with Archivo typography, dark tooltips,
 * capsule rounded bars, smooth spring-like easing, and the 5-color palette:
 *   Volt #ccff00 | Violet #b79dff | Orange #ff7a45 | Yellow #ffc933 | Blue #55ccff
 */
(function () {
  if (!window.Chart) return;

  const COLOR_MAP = {
    '#10b981': '#00f5b8',
    '#34d399': '#00f5b8',
    '#00f5a0': '#00f5b8',
    '#00F5A0': '#00f5b8',
    '#00f2fe': '#38d9ff',
    '#00F2FE': '#38d9ff',
    '#38bdf8': '#38d9ff',
    '#60a5fa': '#38d9ff',
    '#3b82f6': '#38d9ff',
    '#3B82F6': '#38d9ff',
    '#8b5cf6': '#a58bff',
    '#8B5CF6': '#a58bff',
    '#a78bfa': '#a58bff',
    '#6366f1': '#a58bff',
    '#818cf8': '#a58bff',
    '#f59e0b': '#ffb830',
    '#fbbf24': '#ffb830',
    '#f97316': '#ff5d6c',
    '#fb7185': '#ff5d6c',
    '#f43f5e': '#ff5d6c',
    '#ef4444': '#ff5d6c',
  };

  function remapColor(c) {
    if (typeof c !== 'string') return c;
    const lower = c.trim().toLowerCase();
    for (const [k, v] of Object.entries(COLOR_MAP)) {
      if (lower === k.toLowerCase()) return v;
    }
    if (lower.includes('16, 185, 129') || lower.includes('16,185,129') || lower.includes('0, 245, 160')) {
      return c.replace(/\([^)]*\)/, (m) => m.replace(/[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+/, '0, 245, 184'));
    }
    if (lower.includes('56, 189, 248') || lower.includes('56,189,248')) {
      return c.replace(/\([^)]*\)/, (m) => m.replace(/[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+/, '56, 217, 255'));
    }
    if (lower.includes('99, 102, 241') || lower.includes('139, 92, 246') || lower.includes('167, 139, 250')) {
      return c.replace(/\([^)]*\)/, (m) => m.replace(/[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+/, '165, 139, 255'));
    }
    if (lower.includes('245, 158, 11') || lower.includes('251, 191, 36')) {
      return c.replace(/\([^)]*\)/, (m) => m.replace(/[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+/, '255, 184, 48'));
    }
    if (lower.includes('244, 63, 94') || lower.includes('251, 113, 133') || lower.includes('249, 115, 22')) {
      return c.replace(/\([^)]*\)/, (m) => m.replace(/[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+/, '255, 93, 108'));
    }
    return c;
  }

  // Global Chart.js defaults matching Apex Performance Lab identity
  Chart.defaults.font.family = "'Plus Jakarta Sans', system-ui, -apple-system, sans-serif";
  Chart.defaults.font.weight = 600;
  Chart.defaults.color = '#93a4b8';
  Chart.defaults.borderColor = 'rgba(238, 244, 248, 0.08)';
  Chart.defaults.animation = { duration: 820, easing: 'easeOutQuart' };
  Chart.defaults.plugins.tooltip = {
    ...Chart.defaults.plugins.tooltip,
    backgroundColor: '#0f131b',
    titleColor: '#00f5b8',
    bodyColor: '#eef4f8',
    borderColor: 'rgba(238, 244, 248, 0.16)',
    borderWidth: 1,
    padding: 12,
    cornerRadius: 14,
    displayColors: true,
    boxPadding: 5,
    titleFont: { family: "'Space Grotesk', system-ui, sans-serif", size: 12, weight: 700 },
    bodyFont: { family: "'Plus Jakarta Sans', system-ui, sans-serif", size: 12, weight: 600 },
  };
  Chart.defaults.plugins.legend.labels = {
    ...Chart.defaults.plugins.legend.labels,
    color: '#d9e3ee',
    usePointStyle: true,
    pointStyle: 'circle',
    boxWidth: 8,
    boxHeight: 8,
    padding: 14,
    font: { family: "'Plus Jakarta Sans', system-ui, sans-serif", size: 11, weight: 700 },
  };

  // Wrap Chart constructor so EVERY existing dataset gets auto-styled cleanly
  const OrigChart = window.Chart;
  const WrappedChart = function (item, config) {
    if (config && config.data && Array.isArray(config.data.datasets)) {
      const isBar = config.type === 'bar';
      const isDoughnut = config.type === 'doughnut' || config.type === 'pie';
      const isRadar = config.type === 'radar';
      config.data.datasets.forEach((ds) => {
        if (Array.isArray(ds.backgroundColor)) ds.backgroundColor = ds.backgroundColor.map(remapColor);
        else ds.backgroundColor = remapColor(ds.backgroundColor);
        if (Array.isArray(ds.borderColor)) ds.borderColor = ds.borderColor.map(remapColor);
        else ds.borderColor = remapColor(ds.borderColor);
        if (Array.isArray(ds.pointBackgroundColor)) ds.pointBackgroundColor = ds.pointBackgroundColor.map(remapColor);
        else ds.pointBackgroundColor = remapColor(ds.pointBackgroundColor);

        if (isBar || ds.type === 'bar') {
          ds.borderRadius = ds.borderRadius ?? 10;
          ds.borderSkipped = false;
        } else if (isDoughnut) {
          ds.borderColor = '#0f131b';
          ds.borderWidth = 3;
          ds.hoverOffset = 8;
        } else if (isRadar) {
          ds.borderWidth = 2.5;
          ds.pointRadius = 4;
          ds.pointHoverRadius = 6;
        } else {
          ds.borderWidth = Math.max(ds.borderWidth || 2.5, 2.5);
          ds.tension = ds.tension ?? 0.36;
          ds.pointHoverRadius = 6;
        }
      });
    }

    if (config && config.options) {
      if (config.options.scales) {
        Object.values(config.options.scales).forEach((sc) => {
          if (!sc) return;
          if (sc.grid && sc.grid.display !== false && sc.grid.drawOnChartArea !== false) {
            sc.grid.color = 'rgba(238, 244, 248, 0.07)';
          }
          if (sc.ticks) {
            sc.ticks.color = remapColor(sc.ticks.color) || '#93a4b8';
            sc.ticks.font = { ...(sc.ticks.font || {}), family: "'Plus Jakarta Sans', system-ui, sans-serif", weight: 650 };
          }
          if (sc.pointLabels) {
            sc.pointLabels.color = '#eef4f8';
            sc.pointLabels.font = { family: "'Space Grotesk', system-ui, sans-serif", size: 11, weight: 700 };
          }
          if (sc.angleLines) sc.angleLines.color = 'rgba(238, 244, 248, 0.1)';
        });
      }
      config.options.plugins = config.options.plugins || {};
      config.options.plugins.tooltip = {
        ...Chart.defaults.plugins.tooltip,
        ...(config.options.plugins.tooltip || {}),
      };
    }

    return new OrigChart(item, config);
  };
  Object.setPrototypeOf(WrappedChart, OrigChart);
  WrappedChart.prototype = OrigChart.prototype;
  Object.assign(WrappedChart, OrigChart);
  window.Chart = WrappedChart;
})();
