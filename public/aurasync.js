/**
 * AuraSync Physio OS — Native Real-Data Module for Apex Performance Lab
 * Zero mock data: displays live telemetry from Garmin Personal API,
 * Google Health, and Fitbit Web API. Unavailable metrics render honestly as "—".
 */
(function () {
  let asState = {
    dateKey: 'today',
    subTab: 'all',
    data: null,
    config: null,
    isSyncing: false,
    charts: { weekly: null, stress: null, vo2: null, dualRhr: null, dualHrv: null },
    notice: null,
  };

  function ringSvg(percent, color, size = 156, stroke = 12, bgColor = 'rgba(30,41,59,0.75)') {
    const r = (size - stroke) / 2;
    const c = 2 * Math.PI * r;
    const hasVal = typeof percent === 'number' && !Number.isNaN(percent);
    const pct = hasVal ? Math.max(0, Math.min(100, percent)) : 0;
    const offset = c - (pct / 100) * c;
    return `
      <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" class="-rotate-90 drop-shadow">
        <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${bgColor}" stroke-width="${stroke}" />
        ${hasVal ? `
          <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${color}" stroke-width="${stroke}"
            stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${offset}"
            style="transition: stroke-dashoffset 0.9s cubic-bezier(0.16, 1, 0.3, 1);" />
        ` : ''}
      </svg>
    `;
  }

  function formatHoursMin(hours) {
    if (typeof hours !== 'number') return '—';
    const h = Math.floor(hours);
    const m = Math.round((hours - h) * 60);
    return `${h}h ${m}m`;
  }

  function fmt(v, suffix = '') {
    if (v === null || v === undefined || v === '') return '—';
    return `${v}${suffix}`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function stateStyles(st) {
    if (st === 'green') {
      return {
        color: '#00f5b8',
        pill: 'bg-[#00f5b8] text-[#081214] border-transparent font-extrabold',
        label: 'Green Recovery',
        glow: 'from-[#00f5b8]/10',
      };
    }
    if (st === 'red') {
      return {
        color: '#ff5d6c',
        pill: 'bg-[#ff5d6c] text-[#081214] border-transparent font-extrabold',
        label: 'Red Recovery',
        glow: 'from-[#ff5d6c]/10',
      };
    }
    if (st === 'yellow') {
      return {
        color: '#ffb830',
        pill: 'bg-[#ffb830] text-[#081214] border-transparent font-extrabold',
        label: 'Yellow Recovery',
        glow: 'from-[#ffb830]/10',
      };
    }
    return {
      color: '#64748b',
      pill: 'bg-slate-800 text-slate-300 border-slate-700',
      label: 'Awaiting Data',
      glow: 'from-slate-800/30',
    };
  }

  function destroyCharts() {
    ['weekly', 'stress', 'vo2', 'dualRhr', 'dualHrv'].forEach(k => {
      if (asState.charts[k]) {
        asState.charts[k].destroy();
        asState.charts[k] = null;
      }
    });
  }

  function notifyHostBadges(d) {
    if (typeof window.updateAuraSyncBadges === 'function') {
      window.updateAuraSyncBadges(d);
    }
  }

  async function fetchConfig() {
    try {
      const res = await fetch('/api/settings');
      const json = await res.json();
      if (json && json.config) asState.config = json.config;
    } catch (_) {}
  }

  async function fetchData(dateKey = asState.dateKey, forcePost = false) {
    asState.dateKey = dateKey;
    if (forcePost) asState.isSyncing = true;
    render();
    try {
      const res = await fetch(forcePost ? '/api/sync' : `/api/sync?date=${encodeURIComponent(dateKey)}`, {
        method: forcePost ? 'POST' : 'GET',
      });
      const json = await res.json();
      if (json && json.data) {
        asState.data = json.data;
        notifyHostBadges(json.data);
        if (forcePost) {
          asState.notice = {
            ok: Boolean(json.data.garmin?.connected || json.data.fitbit?.connected),
            msg: json.data.garmin?.connected
              ? `Synced live data from ${json.data.garmin.deviceName || 'Garmin'} (${json.data.date}).`
              : (json.data.garmin?.error || 'Could not reach live Garmin API.'),
          };
          if (typeof window.showToast === 'function') {
            window.showToast(asState.notice.msg, asState.notice.ok ? 'success' : 'error');
          }
        }
      }
    } catch (err) {
      asState.notice = { ok: false, msg: `Sync error: ${err.message}` };
    } finally {
      asState.isSyncing = false;
      render();
    }
  }

  function renderCharts(d) {
    destroyCharts();
    if (!window.Chart) return;

    const hist = d.historicalWeekly || [];
    const weeklyCanvas = document.getElementById('as-weekly-chart');
    if (weeklyCanvas && hist.length > 0) {
      asState.charts.weekly = new Chart(weeklyCanvas.getContext('2d'), {
        type: 'bar',
        data: {
          labels: hist.map(x => x.day),
          datasets: [
            {
              type: 'bar',
              label: 'Activity Load',
              data: hist.map(x => x.load ?? 0),
              backgroundColor: 'rgba(16, 185, 129, 0.5)',
              borderColor: '#10b981',
              borderWidth: 1,
              borderRadius: 6,
              yAxisID: 'y',
            },
            {
              type: 'line',
              label: 'Resting HR (bpm)',
              data: hist.map(x => x.rhr),
              borderColor: '#fb7185',
              backgroundColor: 'rgba(251, 113, 133, 0.12)',
              tension: 0.35,
              pointRadius: 3,
              spanGaps: true,
              yAxisID: 'y1',
            },
            {
              type: 'line',
              label: 'Recovery %',
              data: hist.map(x => x.recovery),
              borderColor: '#38bdf8',
              borderDash: [4, 4],
              tension: 0.35,
              pointRadius: 2.5,
              spanGaps: true,
              yAxisID: 'y1',
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: { legend: { labels: { color: '#cbd5e1', font: { size: 11 } } } },
          scales: {
            x: { ticks: { color: '#94a3b8', font: { size: 11 } }, grid: { color: 'rgba(51,65,85,0.25)' } },
            y: { position: 'left', beginAtZero: true, ticks: { color: '#34d399', font: { size: 11 } }, grid: { color: 'rgba(51,65,85,0.25)' } },
            y1: { position: 'right', min: 0, max: 100, ticks: { color: '#94a3b8', font: { size: 11 } }, grid: { drawOnChartArea: false } },
          },
        },
      });
    }

    const stressCanvas = document.getElementById('as-stress-chart');
    if (stressCanvas && hist.length > 0) {
      asState.charts.stress = new Chart(stressCanvas.getContext('2d'), {
        type: 'line',
        data: {
          labels: hist.map(x => x.day),
          datasets: [
            {
              label: 'Avg Stress (Garmin)',
              data: hist.map(x => x.stress),
              borderColor: '#f59e0b',
              backgroundColor: 'rgba(245, 158, 11, 0.12)',
              fill: true,
              tension: 0.35,
              pointRadius: 3,
              spanGaps: true,
            },
            {
              label: 'Body Battery',
              data: hist.map(x => x.bodyBattery),
              borderColor: '#00F5A0',
              backgroundColor: 'rgba(0, 245, 160, 0.08)',
              tension: 0.35,
              pointRadius: 3,
              spanGaps: true,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: { legend: { labels: { color: '#cbd5e1', font: { size: 11 } } } },
          scales: {
            x: { ticks: { color: '#94a3b8', font: { size: 11 } }, grid: { color: 'rgba(51,65,85,0.25)' } },
            y: { min: 0, max: 100, ticks: { color: '#94a3b8', font: { size: 11 } }, grid: { color: 'rgba(51,65,85,0.25)' } },
          },
        },
      });
    }

    const vo2Hist = (d.garmin && d.garmin.vo2MaxHistory) || [];
    const vo2Canvas = document.getElementById('as-vo2-chart');
    if (vo2Canvas && vo2Hist.length > 0) {
      asState.charts.vo2 = new Chart(vo2Canvas.getContext('2d'), {
        type: 'line',
        data: {
          labels: vo2Hist.map(v => v.date ? v.date.slice(5) : ''),
          datasets: [{
            label: 'VO2 Max (ml/kg/min)',
            data: vo2Hist.map(v => v.value),
            borderColor: '#38bdf8',
            backgroundColor: 'rgba(56, 189, 248, 0.14)',
            fill: true,
            tension: 0.3,
            pointRadius: 4,
            pointBackgroundColor: '#38bdf8',
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { labels: { color: '#cbd5e1', font: { size: 11 } } } },
          scales: {
            x: { ticks: { color: '#94a3b8', font: { size: 11 } }, grid: { color: 'rgba(51,65,85,0.25)' } },
            y: { ticks: { color: '#38bdf8', font: { size: 11 } }, grid: { color: 'rgba(51,65,85,0.25)' } },
          },
        },
      });
    }

    const timeline = (d.dualAnalytics && d.dualAnalytics.mergedTimeline) || [];
    const dualRhrCanvas = document.getElementById('as-dual-rhr-chart');
    if (dualRhrCanvas && timeline.length > 0) {
      asState.charts.dualRhr = new Chart(dualRhrCanvas.getContext('2d'), {
        type: 'bar',
        data: {
          labels: timeline.map(x => x.day),
          datasets: [
            {
              type: 'bar',
              label: 'Fitbit Air Steps',
              data: timeline.map(x => x.fitbitSteps),
              backgroundColor: 'rgba(99, 102, 241, 0.45)',
              borderColor: '#818cf8',
              borderWidth: 1,
              borderRadius: 5,
              yAxisID: 'y',
            },
            {
              type: 'bar',
              label: 'Garmin Steps',
              data: timeline.map(x => x.garminSteps),
              backgroundColor: 'rgba(56, 189, 248, 0.45)',
              borderColor: '#38bdf8',
              borderWidth: 1,
              borderRadius: 5,
              yAxisID: 'y',
            },
            {
              type: 'line',
              label: 'Fitbit RHR',
              data: timeline.map(x => x.fitbitRhr),
              borderColor: '#a78bfa',
              tension: 0.3,
              pointRadius: 3,
              spanGaps: true,
              yAxisID: 'y1',
            },
            {
              type: 'line',
              label: 'Garmin RHR',
              data: timeline.map(x => x.garminRhr),
              borderColor: '#fb7185',
              borderDash: [4, 3],
              tension: 0.3,
              pointRadius: 3,
              spanGaps: true,
              yAxisID: 'y1',
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: { legend: { labels: { color: '#cbd5e1', font: { size: 11 } } } },
          scales: {
            x: { ticks: { color: '#94a3b8', font: { size: 11 } }, grid: { color: 'rgba(51,65,85,0.25)' } },
            y: { position: 'left', beginAtZero: true, ticks: { color: '#818cf8', font: { size: 11 } }, grid: { color: 'rgba(51,65,85,0.25)' } },
            y1: { position: 'right', ticks: { color: '#fb7185', font: { size: 11 } }, grid: { drawOnChartArea: false } },
          },
        },
      });
    }

    const dualHrvCanvas = document.getElementById('as-dual-hrv-chart');
    if (dualHrvCanvas && timeline.length > 0) {
      asState.charts.dualHrv = new Chart(dualHrvCanvas.getContext('2d'), {
        type: 'line',
        data: {
          labels: timeline.map(x => x.day),
          datasets: [
            {
              label: 'HRV Avg (ms)',
              data: timeline.map(x => x.fitbitHrv),
              borderColor: '#00F5A0',
              backgroundColor: 'rgba(0, 245, 160, 0.1)',
              fill: true,
              tension: 0.35,
              pointRadius: 3,
              spanGaps: true,
              yAxisID: 'y',
            },
            {
              label: 'Sleep (hrs)',
              data: timeline.map(x => x.fitbitSleepHours),
              borderColor: '#8B5CF6',
              tension: 0.35,
              pointRadius: 3,
              spanGaps: true,
              yAxisID: 'y1',
            },
            {
              label: 'Skin Temp Δ°C',
              data: timeline.map(x => x.fitbitSkinTempDelta),
              borderColor: '#f59e0b',
              borderDash: [4, 3],
              tension: 0.35,
              pointRadius: 3,
              spanGaps: true,
              yAxisID: 'y2',
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: { legend: { labels: { color: '#cbd5e1', font: { size: 11 } } } },
          scales: {
            x: { ticks: { color: '#94a3b8', font: { size: 11 } }, grid: { color: 'rgba(51,65,85,0.25)' } },
            y: { position: 'left', ticks: { color: '#00F5A0', font: { size: 11 } }, grid: { color: 'rgba(51,65,85,0.25)' } },
            y1: { position: 'right', min: 0, max: 10, ticks: { color: '#a78bfa', font: { size: 11 } }, grid: { drawOnChartArea: false } },
            y2: { position: 'right', display: false, min: -2, max: 2 },
          },
        },
      });
    }
  }

  function render() {
    const root = document.getElementById('aurasync-native-root');
    if (!root) return;

    const d = asState.data;
    if (!d) {
      root.innerHTML = `
        <div class="glass-card rounded-2xl p-10 text-center space-y-3">
          <div class="w-10 h-10 mx-auto rounded-xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center text-cyan-300">
            <i data-lucide="loader-2" class="w-5 h-5 animate-spin"></i>
          </div>
          <p class="text-sm font-medium text-slate-200">Fetching live telemetry from Garmin &amp; Google Health / Fitbit...</p>
          <p class="text-xs text-slate-400">Real data only — no mocked metrics</p>
        </div>
      `;
      if (window.lucide) lucide.createIcons();
      return;
    }

    const rec = d.recovery || {};
    const str = d.strain || {};
    const slp = d.sleep || null;
    const garmin = d.garmin || {};
    const fitbit = d.fitbit || {};
    const fbSleep = fitbit.sleep || null;
    const fbAct = fitbit.activity || null;
    const stStyle = stateStyles(rec.state);
    const hasFitbit = Boolean(fitbit.connected);
    const garminName = garmin.deviceName || 'Garmin Watch';
    const tab = asState.subTab;

    const totalZoneMin =
      (str.hrZoneMinutes?.zone1 || 0) +
      (str.hrZoneMinutes?.zone2 || 0) +
      (str.hrZoneMinutes?.zone3 || 0) +
      (str.hrZoneMinutes?.zone4 || 0) +
      (str.hrZoneMinutes?.zone5 || 0);

    const hrvDelta = (typeof rec.hrvRmssd === 'number' && typeof rec.hrvBaseline === 'number') ? Number((rec.hrvRmssd - rec.hrvBaseline).toFixed(1)) : null;
    const rhrDelta = (typeof rec.restingHeartRate === 'number' && typeof rec.rhrBaseline === 'number') ? Number((rec.restingHeartRate - rec.rhrBaseline).toFixed(1)) : null;
    const fbLabel = fitbit.deviceName || 'Fitbit Air';

    const vitals = [
      {
        name: 'Resting Heart Rate',
        val: rec.restingHeartRate !== null ? `${rec.restingHeartRate}` : '—',
        unit: rec.restingHeartRate !== null ? 'bpm' : '',
        ref: rec.rhrBaseline !== null ? `Avg: ${rec.rhrBaseline} bpm` : 'No baseline yet',
        status: rhrDelta === null ? 'No Baseline' : rhrDelta <= 1.5 ? 'Optimal' : 'Elevated',
        ok: rhrDelta === null ? null : rhrDelta <= 1.5,
        icon: 'heart',
        src: rec.rhrSource || garminName,
        cls: 'text-rose-400',
      },
      {
        name: 'Heart Rate Variability',
        val: rec.hrvRmssd !== null ? `${rec.hrvRmssd}` : '—',
        unit: rec.hrvRmssd !== null ? 'ms' : '',
        ref: rec.hrvDate ? `${rec.hrvDate}${rec.hrvBaseline !== null ? ` · Avg ${rec.hrvBaseline}` : ''}` : 'No HRV recorded',
        status: rec.hrvRmssd === null ? 'No Data' : rec.hrvBaseline === null ? 'Recorded' : hrvDelta >= -2 ? 'In Range' : 'Below Baseline',
        ok: rec.hrvRmssd === null ? null : rec.hrvBaseline === null ? true : hrvDelta >= -2,
        icon: 'activity',
        src: rec.hrvSource || fbLabel,
        cls: 'text-emerald-400',
      },
      {
        name: 'Blood Oxygen (SpO2)',
        val: rec.bloodOxygenSpO2 !== null ? `${rec.bloodOxygenSpO2}` : '—',
        unit: rec.bloodOxygenSpO2 !== null ? '%' : '',
        ref: d.dualAnalytics?.advanced?.spo2Lower != null ? `Range: ${d.dualAnalytics.advanced.spo2Lower}–${d.dualAnalytics.advanced.spo2Upper}%` : 'Ref: 95 – 100%',
        status: rec.bloodOxygenSpO2 !== null ? (rec.bloodOxygenSpO2 >= 95 ? 'Optimal' : 'Watch') : 'No Data',
        ok: rec.bloodOxygenSpO2 !== null ? rec.bloodOxygenSpO2 >= 95 : null,
        icon: 'droplet',
        src: rec.spo2Source || fbLabel,
        cls: 'text-sky-400',
      },
      {
        name: 'Respiratory Rate',
        val: rec.respiratoryRate !== null ? `${rec.respiratoryRate}` : '—',
        unit: rec.respiratoryRate !== null ? 'rpm' : '',
        ref: d.dualAnalytics?.advanced?.brBaseline != null ? `Avg: ${d.dualAnalytics.advanced.brBaseline} rpm` : 'Ref: 13 – 16 rpm',
        status: rec.respiratoryRate !== null ? 'Live' : 'No Data',
        ok: rec.respiratoryRate !== null ? (rec.respiratoryRate >= 11 && rec.respiratoryRate <= 20) : null,
        icon: 'wind',
        src: rec.respSource || fbLabel,
        cls: 'text-cyan-400',
      },
      {
        name: 'Avg Stress (Garmin)',
        val: garmin.avgStress !== null && garmin.avgStress !== undefined ? `${garmin.avgStress}` : '—',
        unit: garmin.avgStress !== null && garmin.avgStress !== undefined ? '/100' : '',
        ref: garmin.maxStress !== null && garmin.maxStress !== undefined ? `Peak: ${garmin.maxStress}` : 'No stress reading',
        status: garmin.avgStress === null ? 'No Data' : garmin.avgStress <= 50 ? 'Balanced' : 'High',
        ok: garmin.avgStress === null ? null : garmin.avgStress <= 50,
        icon: 'gauge',
        src: garminName,
        cls: 'text-amber-400',
      },
    ];

    root.innerHTML = `
      <!-- Device Status & Controls -->
      <div class="glass-card rounded-2xl p-4 border border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <div class="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700/80 text-slate-200">
            <i data-lucide="watch" class="w-3.5 h-3.5 text-sky-400"></i>
            <span class="font-semibold">${escapeHtml(garminName)}</span>
            <span class="text-slate-400 border-l border-slate-700 pl-2">${garmin.connected ? 'Live API' : 'Offline'}</span>
            <span class="w-2 h-2 rounded-full ${garmin.connected ? 'bg-emerald-400' : 'bg-rose-400'}"></span>
          </div>

          ${hasFitbit ? `
            <div class="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700/80 text-slate-200">
              <i data-lucide="moon" class="w-3.5 h-3.5 text-indigo-400"></i>
              <span class="font-semibold">${escapeHtml(fitbit.deviceName || 'Fitbit Air Wearable')}</span>
              <span class="text-slate-400 border-l border-slate-700 pl-2">${fitbit.source === 'google_health_v4' ? 'Google Health v4' : fitbit.source === 'fitbit_api' ? 'Fitbit API' : 'Google Health'}${typeof fitbit.batteryLevel === 'number' ? ` · ${fitbit.batteryLevel}%` : ''}</span>
              <span class="w-2 h-2 rounded-full bg-emerald-400"></span>
            </div>
          ` : `
            <a href="/api/auth/google/reconnect" class="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-400/40 text-indigo-200 font-semibold transition">
              <i data-lucide="moon" class="w-3.5 h-3.5"></i>
              <span>${d.googleApiStatus?.needsV4Scopes ? 'Reconnect Clean v4' : 'Connect Google Health v4'}</span>
            </a>
          `}

          <span class="px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 text-[10px] font-bold uppercase tracking-wider">Real Data Only</span>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <div class="inline-flex rounded-xl bg-slate-900 border border-slate-700/80 p-0.5 text-xs font-medium">
            <button data-as-date="today" class="px-2.5 py-1 rounded-lg transition ${asState.dateKey === 'today' ? 'bg-emerald-500/20 text-emerald-300' : 'text-slate-400 hover:text-white'}">Today</button>
            <button data-as-date="yesterday" class="px-2.5 py-1 rounded-lg transition ${asState.dateKey === 'yesterday' ? 'bg-emerald-500/20 text-emerald-300' : 'text-slate-400 hover:text-white'}">Yesterday</button>
          </div>

          <button data-as-action="refresh" ${asState.isSyncing ? 'disabled' : ''} class="apex-sec-btn flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap">
            <i data-lucide="refresh-cw" class="w-3.5 h-3.5 text-[#38d9ff] ${asState.isSyncing ? 'animate-spin' : ''}"></i>
            <span>${asState.isSyncing ? 'Syncing...' : 'Sync Live'}</span>
          </button>

          <button data-as-action="import-athlete" class="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs flex items-center gap-1.5 transition whitespace-nowrap">
            <i data-lucide="download-cloud" class="w-3.5 h-3.5"></i>
            <span>Sync to Athlete</span>
          </button>

          <button data-as-action="open-settings" class="apex-sec-btn flex items-center gap-1.5 whitespace-nowrap" style="background:#38d9ff;color:#081214;border:0;box-shadow:0 3px 0 #1e96b8">
            <i data-lucide="key" class="w-3.5 h-3.5"></i>
            <span>API Keys</span>
          </button>
        </div>
      </div>

      ${d.googleApiStatus && d.googleApiStatus.linked && d.googleApiStatus.tokenExpired ? `
        <div class="rounded-2xl p-4 bg-amber-500/15 border border-amber-500/40 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-200">
          <div class="flex items-center gap-3">
            <i data-lucide="alert-triangle" class="w-5 h-5 text-amber-400 shrink-0"></i>
            <div>
              <div class="font-bold text-white">Google Health / Fitbit Token Expired</div>
              <div class="text-amber-200/90 mt-0.5">Real sleep and wearable metrics are hidden until you reconnect Google Health or enter a Fitbit Web API token.</div>
            </div>
          </div>
          <a href="/api/auth/google" class="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold flex items-center gap-1.5 whitespace-nowrap">
            <span>Reconnect Google Health</span>
            <i data-lucide="log-in" class="w-3.5 h-3.5"></i>
          </a>
        </div>
      ` : ''}

      ${d.googleApiStatus && d.googleApiStatus.linked && d.googleApiStatus.needsV4Scopes ? `
        <div class="rounded-2xl p-4 bg-indigo-500/15 border border-indigo-400/45 flex flex-wrap items-center justify-between gap-3 text-xs text-indigo-100">
          <div class="flex items-center gap-3">
            <i data-lucide="sparkles" class="w-5 h-5 text-indigo-300 shrink-0"></i>
            <div>
              <div class="font-bold text-white">Upgrade Google Health to API v4 (Fitbit Air Live Data)</div>
              <div class="text-indigo-200/90 mt-0.5">Your Google Fitbit Air syncs to the new <strong>Google Health API v4</strong> (<code class="text-cyan-300">health.googleapis.com</code>), not the deprecated Google Fit API. Re-authorize once to pull live sleep, HRV, SpO2, steps &amp; resting HR.</div>
            </div>
          </div>
          <a href="/api/auth/google/reconnect" class="px-4 py-2 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white font-bold flex items-center gap-1.5 whitespace-nowrap">
            <span>Reconnect Clean Google Health v4</span>
            <i data-lucide="log-in" class="w-3.5 h-3.5"></i>
          </a>
        </div>
      ` : ''}

      ${d.googleApiStatus && d.googleApiStatus.linked && !d.googleApiStatus.apiEnabled ? `
        <div class="rounded-2xl p-4 bg-amber-500/15 border border-amber-500/40 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-200">
          <div class="flex items-center gap-3">
            <i data-lucide="alert-triangle" class="w-5 h-5 text-amber-400 shrink-0"></i>
            <div>
              <div class="font-bold text-white">Google Health API Disabled</div>
              <div class="text-amber-200/90 mt-0.5">Enable <code>health.googleapis.com</code> in Google Cloud to pull live Fitbit Air Wearable data.</div>
            </div>
          </div>
          <a href="${escapeHtml(d.googleApiStatus.enableUrl || '#')}" target="_blank" rel="noreferrer" class="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold flex items-center gap-1.5 whitespace-nowrap">
            <span>Enable Google Health API</span>
            <i data-lucide="external-link" class="w-3.5 h-3.5"></i>
          </a>
        </div>
      ` : ''}

      ${asState.notice ? `
        <div class="rounded-2xl px-4 py-3 border text-xs flex items-center justify-between ${asState.notice.ok ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300' : 'bg-rose-500/10 border-rose-500/30 text-rose-300'}">
          <span class="flex items-center gap-2">
            <i data-lucide="${asState.notice.ok ? 'check-circle-2' : 'alert-triangle'}" class="w-4 h-4"></i>
            ${escapeHtml(asState.notice.msg)}
          </span>
          <button data-as-action="dismiss-notice" class="underline opacity-80 hover:opacity-100">Dismiss</button>
        </div>
      ` : ''}

      <!-- Aura Neural Engine Banner -->
      <div class="apex-neural-banner">
        <div class="apex-neural-icon">
          <i data-lucide="sparkles" class="w-5 h-5"></i>
        </div>
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-2">
            <span class="apex-neural-title">Aura Neural Engine • Live Summary</span>
            <span class="apex-ai-provider">${escapeHtml(d.date)}${d.athleteName ? ` • ${escapeHtml(d.athleteName)}` : ''}</span>
          </div>
          <p class="text-sm text-[#e4ecf5] mt-1.5 leading-snug font-medium">${escapeHtml(rec.readinessSummary || '')}</p>
        </div>
      </div>

      <!-- Sub-navigation Tabs -->
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="apex-subtab-bar">
          ${[
            { id: 'all', label: 'All Intelligence', icon: 'layers', activeCls: 'is-tab-mint' },
            { id: 'dual', label: 'Tally & Advanced', icon: 'git-compare', activeCls: 'is-tab-mint' },
            { id: 'garmin', label: garminName, icon: 'activity', activeCls: 'is-tab-cyan' },
            { id: 'fitbit', label: fitbit.deviceName || 'Fitbit Air', icon: 'moon', activeCls: 'is-tab-iris' },
            { id: 'trends', label: 'Biometric Trends', icon: 'trending-up', activeCls: 'is-tab-amber' },
          ].map(t => `
            <button data-as-tab="${t.id}" class="flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-semibold transition ${tab === t.id ? t.activeCls : 'text-slate-400 hover:text-white'}">
              <i data-lucide="${t.icon}" class="w-3.5 h-3.5"></i>
              <span>${escapeHtml(t.label)}</span>
            </button>
          `).join('')}
        </div>
        <span class="inline-flex items-center gap-1.5 text-[11px] font-medium text-cyan-300 bg-cyan-500/10 border border-cyan-500/25 px-3 py-1 rounded-full">
          <i data-lucide="mouse-pointer-click" class="w-3.5 h-3.5"></i>
          Click any card for deep analytics
        </span>
      </div>

      <!-- Core Physiological Triad -->
      ${tab === 'all' || tab === 'garmin' ? `
        <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
          <!-- Recovery Card -->
          <div data-as-modal="recovery" class="glass-card rounded-2xl p-5 bg-gradient-to-b ${stStyle.glow} to-transparent hover:border-slate-600 cursor-pointer transition space-y-4">
            <div class="flex items-center justify-between">
              <span class="text-xs font-bold uppercase tracking-widest text-slate-400">Recovery</span>
              <span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${stStyle.pill}">${stStyle.label}</span>
            </div>
            <div class="relative flex items-center justify-center">
              ${ringSvg(rec.score, stStyle.color)}
              <div class="absolute inset-0 flex flex-col items-center justify-center">
                <span class="text-4xl font-black font-mono text-white">${rec.score !== null && rec.score !== undefined ? `${rec.score}<span class="text-lg text-slate-400">%</span>` : '—'}</span>
                <span class="text-[10px] font-bold uppercase tracking-widest text-slate-400 mt-0.5">Readiness</span>
              </div>
            </div>
            <div class="grid grid-cols-2 gap-2.5 text-xs">
              <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-2.5">
                <div class="flex justify-between text-slate-400 text-[11px]"><span>HRV (${rec.hrvSource ? escapeHtml(rec.hrvSource.replace(' Wearable','')) : 'RMSSD'})</span>${hrvDelta !== null ? `<span class="font-mono font-bold ${hrvDelta >= 0 ? 'text-emerald-400' : 'text-amber-400'}">${hrvDelta >= 0 ? '+' : ''}${hrvDelta}</span>` : ''}</div>
                <div class="text-lg font-bold font-mono text-white mt-0.5">${fmt(rec.hrvRmssd, ' ms')}</div>
                <div class="text-[10px] text-slate-500">${rec.hrvBaseline !== null ? `Avg ${rec.hrvBaseline} ms` : (rec.hrvDate ? escapeHtml(rec.hrvDate) : 'No HRV data')}${rec.hrvDate ? ` · ${escapeHtml(rec.hrvDate.slice(5))}` : ''}</div>
              </div>
              <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-2.5">
                <div class="flex justify-between text-slate-400 text-[11px]"><span>Resting HR</span>${rhrDelta !== null ? `<span class="font-mono font-bold ${rhrDelta <= 0 ? 'text-emerald-400' : 'text-amber-400'}">${rhrDelta >= 0 ? '+' : ''}${rhrDelta}</span>` : ''}</div>
                <div class="text-lg font-bold font-mono text-white mt-0.5">${fmt(rec.restingHeartRate, ' bpm')}</div>
                <div class="text-[10px] text-slate-500">${rec.rhrBaseline !== null ? `Avg ${rec.rhrBaseline} bpm` : 'No baseline'}${rec.rhrSource ? ` · ${escapeHtml(rec.rhrSource.replace(' Wearable',''))}` : ''}</div>
              </div>
            </div>
            <div class="grid grid-cols-4 gap-1.5 text-center bg-slate-900/60 border border-slate-800/80 rounded-xl p-2 text-[10px]">
              <div><span class="text-slate-400 block">Resp.</span><strong class="text-white font-mono">${fmt(rec.respiratoryRate, '')}</strong></div>
              <div><span class="text-slate-400 block">Stress</span><strong class="text-white font-mono">${fmt(garmin.avgStress)}</strong></div>
              <div><span class="text-slate-400 block">SpO2</span><strong class="text-white font-mono">${fmt(rec.bloodOxygenSpO2, '%')}</strong></div>
              <div><span class="text-slate-400 block">Skin Δ</span><strong class="${typeof rec.skinTempZScore === 'number' && rec.skinTempZScore >= 1 ? 'text-amber-300' : 'text-white'} font-mono">${typeof rec.skinTempOffset === 'number' ? `${rec.skinTempOffset >= 0 ? '+' : ''}${rec.skinTempOffset}°` : '—'}</strong></div>
            </div>
          </div>

          <!-- Day Strain Card -->
          <div data-as-modal="strain" class="glass-card rounded-2xl p-5 bg-gradient-to-b from-sky-500/10 to-transparent hover:border-slate-600 cursor-pointer transition space-y-4">
            <div class="flex items-center justify-between">
              <span class="text-xs font-bold uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
                <i data-lucide="zap" class="w-3.5 h-3.5 text-sky-400"></i> Day Strain
              </span>
              <span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-sky-500/15 text-sky-300 border border-sky-500/30">${str.targetMin !== null ? `Target: ${str.targetMin} – ${str.targetMax}` : 'Live Load'}</span>
            </div>
            <div class="relative flex items-center justify-center">
              ${ringSvg(typeof str.current === 'number' ? (str.current / 21) * 100 : null, '#38d9ff')}
              <div class="absolute inset-0 flex flex-col items-center justify-center">
                <span class="text-4xl font-black font-mono text-white">${typeof str.current === 'number' ? str.current.toFixed(1) : '—'}</span>
                <span class="text-[10px] font-bold uppercase tracking-wider text-slate-400 mt-0.5">/ 21.0 Max</span>
              </div>
            </div>
            <div class="grid grid-cols-2 gap-2.5 text-xs">
              <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-2.5">
                <div class="text-slate-400 text-[11px] flex items-center gap-1"><i data-lucide="flame" class="w-3 h-3 text-amber-400"></i> Active Burn</div>
                <div class="text-lg font-bold font-mono text-white mt-0.5">${fmt(str.activeCalories, ' kcal')}</div>
              </div>
              <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-2.5">
                <div class="text-slate-400 text-[11px] flex items-center gap-1"><i data-lucide="compass" class="w-3 h-3 text-cyan-400"></i> Total Burn</div>
                <div class="text-lg font-bold font-mono text-white mt-0.5">${fmt(str.totalCalories, ' kcal')}</div>
              </div>
            </div>
            <div class="bg-slate-900/60 border border-slate-800/80 rounded-xl p-2.5 space-y-1.5">
              <div class="flex justify-between text-[11px] text-slate-400">
                <span>HR Zones (${totalZoneMin}m logged)</span>
                <span class="text-rose-400 font-semibold">Peak: ${fmt(str.maxHeartRate, ' bpm')}</span>
              </div>
              <div class="h-2 rounded-full overflow-hidden flex gap-0.5 bg-slate-800">
                ${totalZoneMin > 0 ? [
                  { v: str.hrZoneMinutes?.zone1 || 0, c: '#60a5fa' },
                  { v: str.hrZoneMinutes?.zone2 || 0, c: '#34d399' },
                  { v: str.hrZoneMinutes?.zone3 || 0, c: '#fbbf24' },
                  { v: str.hrZoneMinutes?.zone4 || 0, c: '#f97316' },
                  { v: str.hrZoneMinutes?.zone5 || 0, c: '#f43f5e' },
                ].map(z => `<div style="width:${(z.v / totalZoneMin) * 100}%;background:${z.c}" class="h-full"></div>`).join('') : ''}
              </div>
            </div>
          </div>

          <!-- Sleep Performance Card -->
          <div data-as-modal="sleep" class="glass-card rounded-2xl p-5 bg-gradient-to-b from-purple-500/10 to-transparent hover:border-slate-600 cursor-pointer transition space-y-4">
            <div class="flex items-center justify-between">
              <span class="text-xs font-bold uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
                <i data-lucide="moon" class="w-3.5 h-3.5 text-purple-400"></i> Sleep Performance
              </span>
              <span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-purple-500/15 text-purple-300 border border-purple-500/30">${slp && slp.efficiencyPercent !== null ? `${slp.efficiencyPercent}% Efficiency` : 'No Data'}</span>
            </div>
            ${slp ? `
              <div class="relative flex items-center justify-center">
                ${ringSvg(slp.performanceScore, '#a58bff')}
                <div class="absolute inset-0 flex flex-col items-center justify-center">
                  <span class="text-4xl font-black font-mono text-white">${slp.performanceScore !== null ? `${slp.performanceScore}<span class="text-lg text-slate-400">%</span>` : '—'}</span>
                  <span class="text-[10px] font-bold uppercase tracking-widest text-slate-400 mt-0.5">Need Met</span>
                </div>
              </div>
              <div class="grid grid-cols-2 gap-2.5 text-xs">
                <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-2.5">
                  <div class="text-slate-400 text-[11px]">Time Asleep</div>
                  <div class="text-lg font-bold font-mono text-white mt-0.5">${formatHoursMin(slp.hoursSlept)}</div>
                </div>
                <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-2.5">
                  <div class="text-slate-400 text-[11px] flex justify-between"><span>Needed</span><span class="text-amber-400">+${slp.sleepDebtMinutes || 0}m</span></div>
                  <div class="text-lg font-bold font-mono text-white mt-0.5">${formatHoursMin(slp.hoursNeeded)}</div>
                </div>
              </div>
              <div class="bg-slate-900/60 border border-slate-800/80 rounded-xl p-2.5 space-y-1.5">
                <div class="flex justify-between text-[11px]">
                  <span class="text-purple-300 font-semibold">Restorative (${fmt(slp.restorativeSleepPercent, '%')})</span>
                  <span class="text-slate-400 font-mono">${escapeHtml(slp.bedtime || '—')} → ${escapeHtml(slp.wakeTime || '—')}</span>
                </div>
                <div class="h-2 rounded-full overflow-hidden flex gap-0.5 bg-slate-800">
                  ${(slp.stages || []).map(st => `<div style="width:${st.percentage}%;background:${st.color}" class="h-full"></div>`).join('')}
                </div>
              </div>
            ` : `
              <div class="py-10 text-center space-y-2">
                <i data-lucide="moon-star" class="w-10 h-10 text-slate-600 mx-auto"></i>
                <p class="text-sm font-semibold text-slate-200">No sleep data for ${escapeHtml(d.date)}</p>
                <p class="text-xs text-slate-400 max-w-xs mx-auto">Reconnect Google Health or add a Fitbit Web API token in API Keys to load real sleep stages.</p>
              </div>
            `}
          </div>
        </div>

        <!-- 5-Vitals Health Monitor -->
        <div data-as-modal="vitals" class="glass-card rounded-2xl p-5 hover:border-slate-600 cursor-pointer transition space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <i data-lucide="shield-check" class="w-4 h-4 text-emerald-400"></i>
              <h3 class="text-sm font-bold text-white uppercase tracking-wide">Health Monitor &amp; Live Baselines</h3>
            </div>
            <span class="text-xs px-2.5 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700 font-medium">${hasFitbit ? 'Dual-Device Live Telemetry' : 'Garmin Direct Telemetry'}</span>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            ${vitals.map(v => `
              <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-3.5 space-y-1.5">
                <div class="flex items-center justify-between">
                  <i data-lucide="${v.icon}" class="w-4 h-4 ${v.cls}"></i>
                  <span class="text-[10px] font-semibold px-2 py-0.5 rounded-full ${v.ok === true ? 'bg-emerald-500/15 text-emerald-300' : v.ok === false ? 'bg-amber-500/15 text-amber-300' : 'bg-slate-800 text-slate-400'}">${v.status}</span>
                </div>
                <div class="text-[11px] text-slate-400">${v.name}</div>
                <div class="text-xl font-black font-mono text-white">${v.val} <span class="text-xs font-normal text-slate-400">${v.unit}</span></div>
                <div class="flex justify-between text-[10px] text-slate-500 pt-1 border-t border-slate-800/80">
                  <span>${v.ref}</span>
                  <span>${escapeHtml(v.src)}</span>
                </div>
              </div>
            `).join('')}
          </div>
        </div>

        <!-- Fuel & Recovery Balance (Live Nutrition Integration) -->
        ${(() => {
          const nut = d.nutrition || null;
          const fm = d.fuelMetrics || null;
          const nt = (nut && nut.totals) || { calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 };
          const ng = (nut && nut.goals) || { calories: 2300, protein: 135, carbs: 260, fat: 72, waterLiters: 3 };
          const waterL = ((nut && nut.waterMl) || 0) / 1000;
          const hasMeals = Boolean(fm && fm.hasMeals);
          const status = (fm && fm.fuelingStatus) || 'No Meal Logs';
          const statusCol = status === 'Well Fueled' ? '#00f5b8' : status === 'High Deficit' ? '#ff5d6c' : status === 'No Meal Logs' ? '#93a4b8' : '#ffb830';
          return `
            <div class="apex-chart-card accent-amber space-y-4">
              <div class="flex flex-wrap items-center justify-between gap-3">
                <div class="flex items-center gap-3">
                  <span class="apex-kpi-icon" style="--kpi-accent:#ffb830;--kpi-lip:#c28612"><i data-lucide="utensils" class="w-4 h-4"></i></span>
                  <div>
                    <h3 class="text-sm font-bold text-white flex flex-wrap items-center gap-2">
                      <span>Fuel &amp; Recovery Balance</span>
                      <span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold text-[#081214]" style="background:${statusCol}">${escapeHtml(status)}</span>
                    </h3>
                    <p class="text-[11px] text-slate-400">Live Indian food intake cross-checked against Fitbit Air / Garmin burn, sleep debt &amp; ACWR</p>
                  </div>
                </div>
                <button data-nav-jump="nutrition" class="apex-sec-btn text-xs flex items-center gap-1.5" style="background:#ffb830;color:#081214;border:0;box-shadow:0 3px 0 #c28612">
                  <span>Open Nutrition Log</span>
                  <i data-lucide="arrow-right" class="w-3.5 h-3.5"></i>
                </button>
              </div>
              <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <div class="rounded-2xl p-3.5 bg-[#0a0e15] border border-white/8 space-y-1">
                  <div class="text-[10px] font-bold uppercase text-[#ffb830]">Energy Balance</div>
                  <div class="text-xl font-extrabold font-mono text-white">${hasMeals && fm.energyBalance !== null ? `${fm.energyBalance >= 0 ? '+' : ''}${fm.energyBalance}` : '—'} <span class="text-[11px] text-slate-400 font-normal">kcal</span></div>
                  <div class="text-[10.5px] text-slate-400">${hasMeals ? `${nt.calories.toLocaleString()} in vs ${fm.burnedCalories ? fm.burnedCalories.toLocaleString() : '—'} burn` : 'Log a meal to calculate'}</div>
                </div>
                <div class="rounded-2xl p-3.5 bg-[#0a0e15] border border-white/8 space-y-1">
                  <div class="text-[10px] font-bold uppercase text-[#00f5b8]">Protein Repair</div>
                  <div class="text-xl font-extrabold font-mono text-white">${hasMeals ? nt.protein : '—'} <span class="text-[11px] text-slate-400 font-normal">/ ${ng.protein}g</span></div>
                  <div class="h-1.5 rounded-full bg-white/10 overflow-hidden"><i class="block h-full bg-[#00f5b8] rounded-full" style="width:${Math.min(100, (fm && fm.proteinPct) || 0)}%"></i></div>
                </div>
                <div class="rounded-2xl p-3.5 bg-[#0a0e15] border border-white/8 space-y-1">
                  <div class="text-[10px] font-bold uppercase text-[#38d9ff]">Glycogen Carbs</div>
                  <div class="text-xl font-extrabold font-mono text-white">${hasMeals ? nt.carbs : '—'} <span class="text-[11px] text-slate-400 font-normal">/ ${ng.carbs}g</span></div>
                  <div class="h-1.5 rounded-full bg-white/10 overflow-hidden"><i class="block h-full bg-[#38d9ff] rounded-full" style="width:${Math.min(100, (fm && fm.carbPct) || 0)}%"></i></div>
                </div>
                <div class="rounded-2xl p-3.5 bg-[#0a0e15] border border-white/8 space-y-1">
                  <div class="text-[10px] font-bold uppercase text-[#a58bff]">Hydration</div>
                  <div class="text-xl font-extrabold font-mono text-white">${waterL.toFixed(2)} <span class="text-[11px] text-slate-400 font-normal">/ ${ng.waterLiters}L</span></div>
                  <div class="h-1.5 rounded-full bg-white/10 overflow-hidden"><i class="block h-full bg-[#a58bff] rounded-full" style="width:${Math.min(100, (fm && fm.hydrationPct) || 0)}%"></i></div>
                </div>
              </div>
              ${hasMeals ? `<div class="text-[11.5px] text-slate-300 bg-[#080c12] rounded-xl px-3.5 py-2 border-l-2 border-[#ffb830]">${fm.proteinPct < 75 ? 'Protein intake is trailing today’s recovery target — consider adding paneer, eggs, dal, soya chunks, chicken, or a whey scoop.' : fm.hydrationPct < 60 ? 'Hydration is below target — add electrolytes/chaas or coconut water to stabilize HRV & resting HR.' : 'Solid macro & hydration support for your autonomic recovery today.'}</div>` : ''}
            </div>
          `;
        })()}
      ` : ''}

      <!-- Device Deep Dives -->
      <div class="grid grid-cols-1 ${tab === 'all' ? 'lg:grid-cols-2' : ''} gap-5">
        ${tab === 'all' || tab === 'garmin' ? `
          <div class="glass-card rounded-2xl p-5 space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800">
              <div class="flex items-center gap-3">
                <div class="w-10 h-10 rounded-xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400">
                  <i data-lucide="watch" class="w-5 h-5"></i>
                </div>
                <div>
                  <h3 class="text-sm font-bold text-white flex items-center gap-2">
                    ${escapeHtml(garminName)}
                    <span class="text-[10px] uppercase font-bold px-2 py-0.5 rounded-full ${garmin.connected ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30' : 'bg-rose-500/15 text-rose-300 border border-rose-500/30'}">${garmin.connected ? 'Live' : 'Disconnected'}</span>
                  </h3>
                  <p class="text-[11px] text-slate-400">${escapeHtml(garmin.trainingStatus || 'No training status yet')}</p>
                </div>
              </div>
              <span class="text-xs font-mono text-slate-400">${garmin.stepsGoal ? `Goal: ${garmin.stepsGoal.toLocaleString()} steps` : ''}</span>
            </div>

            <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center">
              <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-3">
                <span class="text-[10px] uppercase text-slate-400 font-semibold">Body Battery</span>
                <div class="text-2xl font-black font-mono text-emerald-400 mt-0.5">${fmt(garmin.bodyBattery)}</div>
              </div>
              <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-3">
                <span class="text-[10px] uppercase text-slate-400 font-semibold">VO2 Max</span>
                <div class="text-2xl font-black font-mono text-sky-400 mt-0.5">${fmt(garmin.vo2Max)}</div>
              </div>
              <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-3">
                <span class="text-[10px] uppercase text-slate-400 font-semibold">7d Load</span>
                <div class="text-2xl font-black font-mono text-amber-400 mt-0.5">${fmt(garmin.acuteLoad)}</div>
              </div>
              <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-3">
                <span class="text-[10px] uppercase text-slate-400 font-semibold">Steps</span>
                <div class="text-2xl font-black font-mono text-white mt-0.5">${garmin.steps !== null && garmin.steps !== undefined ? Number(garmin.steps).toLocaleString() : '—'}</div>
              </div>
            </div>

            <div class="space-y-2">
              <div class="text-xs font-bold uppercase tracking-wider text-slate-400">Real Garmin Activities (${(garmin.workouts || []).length})</div>
              <div class="space-y-2 max-h-80 overflow-y-auto pr-1">
                ${(garmin.workouts || []).map((w, idx) => `
                  <button data-as-workout="${idx}" class="w-full text-left bg-slate-900/80 hover:bg-slate-800/80 border border-slate-800 hover:border-blue-500/40 rounded-xl p-3 flex items-center justify-between gap-3 transition">
                    <div class="min-w-0">
                      <div class="flex items-center gap-2">
                        <span class="text-[10px] uppercase font-bold px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-300">${escapeHtml(w.type)}</span>
                        <span class="font-semibold text-sm text-white truncate">${escapeHtml(w.title)}</span>
                      </div>
                      <div class="text-[11px] text-slate-400 mt-1">${escapeHtml(w.date || '')} · ${w.durationMinutes}m${w.distanceKm ? ` · ${w.distanceKm} km` : ''}${w.avgHeartRate ? ` · Avg ${w.avgHeartRate} bpm` : ''}${w.caloriesBurned ? ` · ${w.caloriesBurned} kcal` : ''}</div>
                    </div>
                    <div class="text-right shrink-0">
                      <div class="text-sm font-black font-mono text-cyan-400">${w.load !== null ? w.load : (w.strainContribution !== null ? `+${w.strainContribution}` : '—')}</div>
                      <div class="text-[10px] text-slate-500">${w.load !== null ? 'load' : 'strain'}</div>
                    </div>
                  </button>
                `).join('') || '<p class="text-xs text-slate-400 py-6 text-center">No Garmin activities returned by API.</p>'}
              </div>
            </div>
          </div>
        ` : ''}

        ${tab === 'all' || tab === 'fitbit' ? `
          <div data-as-modal="fitbit" class="glass-card rounded-2xl p-5 hover:border-indigo-500/40 cursor-pointer transition space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800">
              <div class="flex items-center gap-3">
                <div class="w-10 h-10 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
                  <i data-lucide="moon" class="w-5 h-5"></i>
                </div>
                <div>
                  <h3 class="text-sm font-bold text-white flex items-center gap-2">
                    ${escapeHtml(fitbit.deviceName || 'Fitbit Air Wearable')}
                    <span class="text-[10px] uppercase font-bold px-2 py-0.5 rounded-full ${hasFitbit ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30' : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'}">${hasFitbit ? 'Connected' : 'Reconnect Needed'}</span>
                  </h3>
                  <p class="text-[11px] text-slate-400">${escapeHtml(fitbit.statusMessage || 'Sleep Architecture & Wearable Activity')}</p>
                </div>
              </div>
            </div>

            ${fbSleep ? `
              <div class="rounded-xl p-4 bg-gradient-to-r from-indigo-950/50 via-purple-950/25 to-slate-900/70 border border-indigo-500/25 space-y-3">
                <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span class="font-bold uppercase tracking-wider text-indigo-300 flex items-center gap-1.5">
                    <i data-lucide="sparkles" class="w-3.5 h-3.5"></i> Real Sleep Architecture
                  </span>
                  <span class="font-mono text-slate-300">${escapeHtml(fbSleep.bedtime || '—')} — ${escapeHtml(fbSleep.wakeTime || '—')}</span>
                </div>
                <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div class="bg-slate-900/70 border border-slate-800 rounded-xl p-2.5"><span class="text-[10px] text-slate-400 uppercase font-semibold">Sleep Score</span><div class="text-xl font-black font-mono text-indigo-300 mt-0.5">${fmt(fbSleep.performanceScore)}</div></div>
                  <div class="bg-slate-900/70 border border-slate-800 rounded-xl p-2.5"><span class="text-[10px] text-slate-400 uppercase font-semibold">Time Asleep</span><div class="text-xl font-black font-mono text-white mt-0.5">${formatHoursMin(fbSleep.hoursSlept)}</div></div>
                  <div class="bg-slate-900/70 border border-slate-800 rounded-xl p-2.5"><span class="text-[10px] text-slate-400 uppercase font-semibold">Restorative</span><div class="text-xl font-black font-mono text-purple-300 mt-0.5">${fmt(fbSleep.restorativeSleepPercent, '%')}</div></div>
                  <div class="bg-slate-900/70 border border-slate-800 rounded-xl p-2.5"><span class="text-[10px] text-slate-400 uppercase font-semibold">Efficiency</span><div class="text-xl font-black font-mono text-cyan-300 mt-0.5">${fmt(fbSleep.efficiencyPercent, '%')}</div></div>
                </div>
                ${(fbSleep.stages || []).length > 0 ? `
                  <div class="space-y-1.5">
                    <div class="h-3 w-full rounded-full bg-slate-800 overflow-hidden flex gap-0.5 p-0.5">
                      ${fbSleep.stages.map(st => `<div style="width:${st.percentage}%;background:${st.color}" class="h-full rounded-sm"></div>`).join('')}
                    </div>
                    <div class="flex flex-wrap justify-between gap-2 text-[10px] text-slate-400">
                      ${fbSleep.stages.map(st => `<span class="flex items-center gap-1"><span class="w-2 h-2 rounded-full" style="background:${st.color}"></span>${escapeHtml(st.stage)}: <strong class="text-slate-200">${st.durationMinutes}m</strong> (${st.percentage}%)</span>`).join('')}
                    </div>
                  </div>
                ` : ''}
              </div>
            ` : `
              <div class="rounded-xl p-6 bg-slate-900/60 border border-slate-800 text-center space-y-2.5">
                <i data-lucide="moon" class="w-8 h-8 text-indigo-400/60 mx-auto"></i>
                <p class="text-xs font-semibold text-slate-200">No live Fitbit Air sleep data loaded for ${escapeHtml(d.date)}</p>
                <p class="text-[11px] text-slate-400 max-w-md mx-auto">${escapeHtml(fitbit.statusMessage || 'Reconnect Google Health API v4 to pull live sleep stages, HRV, SpO2, steps & resting HR.')}</p>
                <div class="flex flex-wrap justify-center gap-2 pt-1">
                  <a href="/api/auth/google/reconnect" class="px-3.5 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-[11px] font-bold">Reconnect Clean Google Health v4</a>
                  <button data-as-action="open-settings" class="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px] font-semibold">API Keys</button>
                </div>
              </div>
            `}

            ${fbAct ? `
              <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-3">
                  <div class="text-[11px] text-slate-400 flex justify-between"><span>Steps</span><i data-lucide="footprints" class="w-3.5 h-3.5 text-emerald-400"></i></div>
                  <div class="text-xl font-black font-mono text-white mt-1">${fbAct.dailySteps !== null ? Number(fbAct.dailySteps).toLocaleString() : '—'}</div>
                </div>
                <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-3">
                  <div class="text-[11px] text-slate-400 flex justify-between"><span>Zone Mins</span><i data-lucide="activity" class="w-3.5 h-3.5 text-cyan-400"></i></div>
                  <div class="text-xl font-black font-mono text-cyan-300 mt-1">${fmt(fbAct.activeZoneMinutes, 'm')}</div>
                </div>
                <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-3">
                  <div class="text-[11px] text-slate-400 flex justify-between"><span>Wearable RHR</span><i data-lucide="heart" class="w-3.5 h-3.5 text-rose-400"></i></div>
                  <div class="text-xl font-black font-mono text-rose-400 mt-1">${fmt(fbAct.restingHeartRate)}</div>
                </div>
                <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-3">
                  <div class="text-[11px] text-slate-400 flex justify-between"><span>Daily Burn</span><i data-lucide="flame" class="w-3.5 h-3.5 text-amber-400"></i></div>
                  <div class="text-xl font-black font-mono text-amber-400 mt-1">${fmt(fbAct.caloriesBurned)}</div>
                </div>
              </div>
            ` : ''}

            ${fitbit.biometrics && (fitbit.biometrics.hrvRmssd !== null || fitbit.biometrics.spo2 !== null || fitbit.biometrics.breathingRate !== null) ? `
              <div class="grid grid-cols-3 gap-2.5 text-center">
                <div class="bg-slate-900/70 border border-slate-800 rounded-xl p-2.5">
                  <span class="text-[10px] uppercase text-slate-400 font-semibold">Fitbit HRV</span>
                  <div class="text-lg font-black font-mono text-emerald-400 mt-0.5">${fmt(fitbit.biometrics.hrvRmssd, ' ms')}</div>
                </div>
                <div class="bg-slate-900/70 border border-slate-800 rounded-xl p-2.5">
                  <span class="text-[10px] uppercase text-slate-400 font-semibold">Fitbit SpO2</span>
                  <div class="text-lg font-black font-mono text-sky-400 mt-0.5">${fmt(fitbit.biometrics.spo2, '%')}</div>
                </div>
                <div class="bg-slate-900/70 border border-slate-800 rounded-xl p-2.5">
                  <span class="text-[10px] uppercase text-slate-400 font-semibold">Resp. Rate</span>
                  <div class="text-lg font-black font-mono text-cyan-300 mt-0.5">${fmt(fitbit.biometrics.breathingRate, ' rpm')}</div>
                </div>
              </div>
            ` : ''}
          </div>
        ` : ''}
      </div>

      ${(tab === 'all' || tab === 'dual') && d.dualAnalytics ? (() => {
        const da = d.dualAnalytics;
        const adv = da.advanced || {};
        const wd = da.watchdog || { status: 'All Clear', signals: [] };
        const ur = da.unifiedReadiness || {};
        const wdCls = wd.alertCount > 0
          ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
          : wd.watchCount > 0
          ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
          : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35';
        const badgeCls = (st) => {
          if (st === 'aligned') return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
          if (st === 'variance' || st === 'wear_gap' || st === 'model_gap') return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
          if (st === 'divergent') return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
          return 'bg-slate-800 text-slate-400 border-slate-700';
        };
        return `
          <!-- Dual-Device Tally & Cross-Sensor Reconciliation -->
          <div class="apex-chart-card accent-mint space-y-5">
            <div class="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
              <div class="flex items-center gap-3">
                <div class="apex-neural-icon" style="width:40px;height:40px;border-radius:14px">
                  <i data-lucide="git-compare" class="w-5 h-5"></i>
                </div>
                <div>
                  <h3 class="text-sm font-bold text-white flex flex-wrap items-center gap-2">
                    <span>Dual-Device Tally &amp; Reconciliation</span>
                    <span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-300 border border-blue-500/30">${escapeHtml(da.devices?.garmin || 'Garmin')}</span>
                    <span class="text-[10px] text-slate-500">vs</span>
                    <span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">${escapeHtml(da.devices?.fitbit || 'Fitbit Air')}</span>
                  </h3>
                  <p class="text-[11px] text-slate-400">Real cross-sensor verification, reconciled totals &amp; combined physiological analytics (${escapeHtml(da.targetDate || d.date)})</p>
                </div>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                ${da.sensorAgreementScore !== null ? `
                  <span class="px-3 py-1 rounded-full text-[11px] font-bold bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 font-mono">
                    Agreement: ${da.sensorAgreementScore}%
                  </span>
                ` : ''}
                <span class="px-3 py-1 rounded-full text-[11px] font-bold border ${wdCls}">
                  Watchdog: ${escapeHtml(wd.status)}
                </span>
              </div>
            </div>

            <!-- Reconciled Tally Table -->
            <div class="overflow-x-auto">
              <table class="w-full text-left text-xs border-collapse">
                <thead>
                  <tr class="text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-800">
                    <th class="py-2 pr-3">Metric</th>
                    <th class="py-2 px-3 text-blue-300">${escapeHtml(da.devices?.garmin || 'Garmin')}</th>
                    <th class="py-2 px-3 text-indigo-300">${escapeHtml(da.devices?.fitbit || 'Fitbit Air')}</th>
                    <th class="py-2 px-3">Delta (F−G)</th>
                    <th class="py-2 px-3 text-emerald-300">Consensus</th>
                    <th class="py-2 px-3">Status</th>
                    <th class="py-2 pl-3 hidden md:table-cell">Note</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-800/70">
                  ${(da.tally || []).map(row => `
                    <tr class="hover:bg-slate-800/35 transition">
                      <td class="py-2.5 pr-3 font-semibold text-white whitespace-nowrap">${escapeHtml(row.metric)}</td>
                      <td class="py-2.5 px-3 font-mono text-slate-200 whitespace-nowrap">${row.garmin !== null ? `${row.garmin.toLocaleString()} <span class="text-[10px] text-slate-500">${escapeHtml(row.unit)}</span>` : '—'}</td>
                      <td class="py-2.5 px-3 font-mono text-slate-200 whitespace-nowrap">${row.fitbit !== null ? `${row.fitbit.toLocaleString()} <span class="text-[10px] text-slate-500">${escapeHtml(row.unit)}</span>` : '—'}</td>
                      <td class="py-2.5 px-3 font-mono whitespace-nowrap ${row.delta === null ? 'text-slate-500' : Math.abs(row.delta) === 0 ? 'text-emerald-400' : 'text-amber-300'}">${row.delta !== null ? `${row.delta > 0 ? '+' : ''}${row.delta.toLocaleString()}` : '—'}</td>
                      <td class="py-2.5 px-3 font-mono font-bold text-emerald-300 whitespace-nowrap">${row.consensus !== null ? `${row.consensus.toLocaleString()} <span class="text-[10px] text-emerald-400/70">${escapeHtml(row.unit)}</span>` : '—'}</td>
                      <td class="py-2.5 px-3 whitespace-nowrap"><span class="px-2 py-0.5 rounded-full text-[10px] font-bold border ${badgeCls(row.status)}">${escapeHtml(row.statusLabel)}</span></td>
                      <td class="py-2.5 pl-3 text-[11px] text-slate-400 hidden md:table-cell">${escapeHtml(row.note || '')}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>

            <!-- Advanced Derived Metrics Grid -->
            <div class="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
              <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-3.5 space-y-1">
                <div class="text-[10px] uppercase font-bold text-slate-400">ACWR (7d / 28d Load)</div>
                <div class="text-2xl font-black font-mono ${adv.acwr === null ? 'text-slate-500' : adv.acwr >= 0.8 && adv.acwr <= 1.3 ? 'text-emerald-400' : 'text-amber-400'}">${fmt(adv.acwr)}</div>
                <div class="text-[11px] font-semibold text-slate-200">${escapeHtml(adv.acwrZone || '—')}</div>
                <div class="text-[10px] text-slate-500">${adv.acute7dLoad ?? '—'} acute · ${adv.chronicWeeklyLoad ?? '—'} avg/wk</div>
              </div>
              <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-3.5 space-y-1">
                <div class="text-[10px] uppercase font-bold text-slate-400">Cardiac Sleep Dip</div>
                <div class="text-2xl font-black font-mono text-sky-400">${adv.cardiacDipPercent !== null && adv.cardiacDipPercent !== undefined ? `${adv.cardiacDipPercent}%` : '—'}</div>
                <div class="text-[11px] text-slate-300">Non-REM HR: <strong class="font-mono text-white">${fmt(adv.nonRemSleepHr, ' bpm')}</strong></div>
                <div class="text-[10px] text-slate-500">Healthy nocturnal dip: 10–20%</div>
              </div>
              <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-3.5 space-y-1">
                <div class="text-[10px] uppercase font-bold text-slate-400">HRV Entropy &amp; Deep</div>
                <div class="text-2xl font-black font-mono text-emerald-400">${fmt(adv.hrvEntropy)}</div>
                <div class="text-[11px] text-slate-300">Deep RMSSD: <strong class="font-mono text-white">${fmt(adv.hrvDeepRmssd, ' ms')}</strong></div>
                <div class="text-[10px] text-slate-500">Z-score: ${adv.hrvZScore !== null && adv.hrvZScore !== undefined ? `${adv.hrvZScore > 0 ? '+' : ''}${adv.hrvZScore}σ` : 'building baseline'}</div>
              </div>
              <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-3.5 space-y-1">
                <div class="text-[10px] uppercase font-bold text-slate-400">Skin Temp Deviation</div>
                <div class="text-2xl font-black font-mono ${adv.skinTempZScore >= 1.0 ? 'text-amber-400' : 'text-cyan-300'}">${adv.skinTempDeltaC !== null && adv.skinTempDeltaC !== undefined ? `${adv.skinTempDeltaC >= 0 ? '+' : ''}${adv.skinTempDeltaC}°C` : '—'}</div>
                <div class="text-[11px] text-slate-300">Z-score: <strong class="font-mono text-white">${adv.skinTempZScore !== null && adv.skinTempZScore !== undefined ? `${adv.skinTempZScore > 0 ? '+' : ''}${adv.skinTempZScore}σ` : '—'}</strong></div>
                <div class="text-[10px] text-slate-500">Baseline: ${fmt(adv.skinTempBaselineC, '°C')}</div>
              </div>
              <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-3.5 space-y-1">
                <div class="text-[10px] uppercase font-bold text-slate-400">7d Sleep Debt</div>
                <div class="text-2xl font-black font-mono ${adv.sleepDebt7dMinutes > 180 ? 'text-rose-400' : adv.sleepDebt7dMinutes > 60 ? 'text-amber-400' : 'text-emerald-400'}">${adv.sleepDebt7dMinutes !== null && adv.sleepDebt7dMinutes !== undefined ? `${adv.sleepDebt7dMinutes > 0 ? '-' : '+'}${Math.abs(Math.round(adv.sleepDebt7dMinutes / 6) / 10)}h` : '—'}</div>
                <div class="text-[11px] text-slate-300">7d Avg: <strong class="font-mono text-white">${fmt(adv.sleepAvg7dHours, 'h')}</strong></div>
                <div class="text-[10px] text-slate-500">Target: 8.0h / night</div>
              </div>
              <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-3.5 space-y-1">
                <div class="text-[10px] uppercase font-bold text-slate-400">Sleep Consistency</div>
                <div class="text-2xl font-black font-mono text-purple-300">${adv.sleepConsistencyScore !== null && adv.sleepConsistencyScore !== undefined ? `${adv.sleepConsistencyScore}%` : '—'}</div>
                <div class="text-[11px] text-slate-300">Midpoint: <strong class="font-mono text-white">${escapeHtml(adv.sleepMidpoint || '—')}</strong></div>
                <div class="text-[10px] text-slate-500">Drift: ±${adv.sleepMidpointStdMinutes ?? '—'} min</div>
              </div>
              <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-3.5 space-y-1">
                <div class="text-[10px] uppercase font-bold text-slate-400">Nocturnal SpO2 Range</div>
                <div class="text-2xl font-black font-mono text-sky-300">${fmt(da.reconciled?.spo2, '%')}</div>
                <div class="text-[11px] text-slate-300">Range: <strong class="font-mono text-white">${adv.spo2Lower !== null ? `${adv.spo2Lower}–${adv.spo2Upper}%` : '—'}</strong></div>
                <div class="text-[10px] text-slate-500">BR Δ: ${adv.brDelta !== null && adv.brDelta !== undefined ? `${adv.brDelta >= 0 ? '+' : ''}${adv.brDelta} rpm` : 'building baseline'}</div>
              </div>
              <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-3.5 space-y-1">
                <div class="text-[10px] uppercase font-bold text-slate-400">Fitbit Air Extras</div>
                <div class="text-2xl font-black font-mono text-indigo-300">${adv.fitbitDistanceKm !== null && adv.fitbitDistanceKm !== undefined ? `${adv.fitbitDistanceKm} km` : '—'}</div>
                <div class="text-[11px] text-slate-300">Fitness: <strong class="text-white">${escapeHtml(adv.fitbitCardioFitnessLevel || '—')}</strong></div>
                <div class="text-[10px] text-slate-500">Floors: ${fmt(adv.fitbitFloors)} · Frag: ${fmt(adv.sleepFragmentationPerHr, '/h')}</div>
              </div>
            </div>

            <!-- Watchdog Signals & Unified Readiness Contributors -->
            <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div class="bg-slate-900/70 border border-slate-800 rounded-xl p-4 space-y-2.5">
                <div class="flex items-center justify-between text-xs font-bold text-white">
                  <span class="flex items-center gap-1.5"><i data-lucide="shield-alert" class="w-4 h-4 text-amber-400"></i> Autonomic &amp; Illness Watchdog</span>
                  <span class="text-[10px] px-2 py-0.5 rounded-full border ${wdCls}">${escapeHtml(wd.status)}</span>
                </div>
                ${(wd.signals || []).length > 0 ? wd.signals.map(sig => `
                  <div class="flex items-center justify-between text-xs px-3 py-2 rounded-lg border ${sig.level === 'alert' ? 'bg-rose-500/10 border-rose-500/30 text-rose-200' : 'bg-amber-500/10 border-amber-500/25 text-amber-200'}">
                    <span class="font-bold">${escapeHtml(sig.metric)}</span>
                    <span class="font-mono text-[11px]">${escapeHtml(sig.detail)}</span>
                  </div>
                `).join('') : '<p class="text-xs text-emerald-300/90 py-2">All physiological signals within healthy baseline range.</p>'}
              </div>
              <div class="bg-slate-900/70 border border-slate-800 rounded-xl p-4 space-y-2">
                <div class="flex items-center justify-between text-xs font-bold text-white">
                  <span class="flex items-center gap-1.5"><i data-lucide="sliders" class="w-4 h-4 text-cyan-400"></i> Unified Readiness Breakdown (${fmt(ur.score, '%')})</span>
                  <span class="text-[10px] text-cyan-300 font-mono">Strain Target: ${escapeHtml(ur.recommendedStrain || '—')}</span>
                </div>
                ${(ur.components || []).map(c => `
                  <div class="space-y-1 text-[11px]">
                    <div class="flex justify-between"><span class="text-slate-300">${escapeHtml(c.label)} <span class="text-slate-500">(${Math.round(c.weight * 100)}%)</span></span><span class="font-mono text-white font-bold">${c.score}% · ${escapeHtml(c.detail)}</span></div>
                    <div class="h-1.5 rounded-full bg-slate-800 overflow-hidden"><div class="h-full ${c.score >= 67 ? 'bg-emerald-400' : c.score >= 40 ? 'bg-amber-400' : 'bg-rose-400'}" style="width:${c.score}%"></div></div>
                  </div>
                `).join('')}
              </div>
            </div>

            ${tab === 'dual' ? `
              <div class="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-1">
                <div class="bg-slate-900/60 border border-slate-800 rounded-xl p-4">
                  <h4 class="text-xs font-bold text-white">Dual-Device RHR &amp; Steps Reconciliation (14d)</h4>
                  <p class="text-[11px] text-slate-400 mb-3">Side-by-side Fitbit Air vs Garmin wear-time &amp; resting HR</p>
                  <div class="relative h-64"><canvas id="as-dual-rhr-chart"></canvas></div>
                </div>
                <div class="bg-slate-900/60 border border-slate-800 rounded-xl p-4">
                  <h4 class="text-xs font-bold text-white">HRV, Sleep &amp; Skin Temp Trend (14d)</h4>
                  <p class="text-[11px] text-slate-400 mb-3">Live Google Health API v4 nocturnal recovery signals</p>
                  <div class="relative h-64"><canvas id="as-dual-hrv-chart"></canvas></div>
                </div>
              </div>
            ` : ''}
          </div>
        `;
      })() : ''}

      <!-- Real Biometric Trend Charts -->
      ${tab === 'all' || tab === 'trends' ? `
        <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div class="glass-card rounded-2xl p-5">
            <h3 class="text-sm font-bold text-white">Activity Load &amp; Resting HR</h3>
            <p class="text-xs text-slate-400 mb-4">Real daily Garmin summaries &amp; activity load</p>
            ${(d.historicalWeekly || []).length > 0 ? `<div class="relative h-64"><canvas id="as-weekly-chart"></canvas></div>` : `<div class="h-64 flex items-center justify-center text-xs text-slate-500">No Garmin history available.</div>`}
          </div>
          <div class="glass-card rounded-2xl p-5">
            <h3 class="text-sm font-bold text-white">Stress &amp; Body Battery Trend</h3>
            <p class="text-xs text-slate-400 mb-4">Real daily Garmin stress average vs Body Battery</p>
            ${(d.historicalWeekly || []).length > 0 ? `<div class="relative h-64"><canvas id="as-stress-chart"></canvas></div>` : `<div class="h-64 flex items-center justify-center text-xs text-slate-500">No stress history available.</div>`}
          </div>
          <div class="glass-card rounded-2xl p-5">
            <h3 class="text-sm font-bold text-white">VO2 Max Progression</h3>
            <p class="text-xs text-slate-400 mb-4">Real Garmin MaxMet estimates (last 90 days)</p>
            ${(garmin.vo2MaxHistory || []).length > 0 ? `<div class="relative h-64"><canvas id="as-vo2-chart"></canvas></div>` : `<div class="h-64 flex items-center justify-center text-xs text-slate-500">No VO2 Max history available.</div>`}
          </div>
        </div>
      ` : ''}
    `;

    if (window.lucide) lucide.createIcons();
    renderCharts(d);
  }

  function openMetricModal(type, workoutIdx = null) {
    const d = asState.data;
    if (!d) return;
    const modal = document.getElementById('aurasync-detail-modal');
    const title = document.getElementById('as-modal-title');
    const sub = document.getElementById('as-modal-sub');
    const body = document.getElementById('as-modal-body');
    if (!modal || !body) return;

    const rec = d.recovery || {};
    const str = d.strain || {};
    const slp = d.sleep || null;
    const fitbit = d.fitbit || {};
    const fbSleep = fitbit.sleep || null;
    const fbAct = fitbit.activity || null;

    if (type === 'recovery') {
      const ur = (d.dualAnalytics && d.dualAnalytics.unifiedReadiness) || {};
      const wd = (d.dualAnalytics && d.dualAnalytics.watchdog) || { status: 'All Clear', signals: [] };
      const adv = (d.dualAnalytics && d.dualAnalytics.advanced) || {};
      title.textContent = 'Dual-Device Recovery & Live Baselines';
      sub.textContent = `Reconciled from Garmin + ${fitbit.deviceName || 'Fitbit Air'} (${d.date})`;
      body.innerHTML = `
        <div class="grid grid-cols-2 sm:grid-cols-3 gap-3 text-center">
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-3.5">
            <div class="text-[11px] text-slate-400">Unified Recovery</div>
            <div class="text-3xl font-black font-mono text-emerald-400 mt-1">${fmt(rec.score, '%')}</div>
            <div class="text-[10px] text-cyan-300 font-mono mt-0.5">Strain: ${escapeHtml(ur.recommendedStrain || '—')}</div>
          </div>
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-3.5">
            <div class="text-[11px] text-slate-400">HRV (${escapeHtml(rec.hrvSource || 'RMSSD')})</div>
            <div class="text-3xl font-black font-mono text-white mt-1">${fmt(rec.hrvRmssd, ' ms')}</div>
            <div class="text-[10px] text-slate-400 mt-0.5">${rec.hrvDeepRmssd !== null ? `Deep ${rec.hrvDeepRmssd} ms · Ent ${rec.hrvEntropy ?? '—'}` : (rec.hrv5MinHigh ? `Peak ${rec.hrv5MinHigh} ms` : (rec.hrvDate || 'No data'))}</div>
          </div>
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-3.5">
            <div class="text-[11px] text-slate-400">Resting HR (${escapeHtml(rec.rhrSource || 'Live')})</div>
            <div class="text-3xl font-black font-mono text-rose-400 mt-1">${fmt(rec.restingHeartRate, ' bpm')}</div>
            <div class="text-[10px] text-slate-400 mt-0.5">${rec.rhrBaseline !== null ? `Avg ${rec.rhrBaseline} bpm` : 'No baseline'}</div>
          </div>
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-3">
            <div class="text-[11px] text-slate-400">Skin Temp Δ</div>
            <div class="text-xl font-black font-mono ${rec.skinTempZScore >= 1 ? 'text-amber-400' : 'text-cyan-300'} mt-0.5">${typeof rec.skinTempOffset === 'number' ? `${rec.skinTempOffset >= 0 ? '+' : ''}${rec.skinTempOffset}°C` : '—'}</div>
            <div class="text-[10px] text-slate-500">${typeof rec.skinTempZScore === 'number' ? `${rec.skinTempZScore > 0 ? '+' : ''}${rec.skinTempZScore}σ vs 30d` : '—'}</div>
          </div>
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-3">
            <div class="text-[11px] text-slate-400">SpO2 (${escapeHtml(rec.spo2Source || 'Live')})</div>
            <div class="text-xl font-black font-mono text-sky-400 mt-0.5">${fmt(rec.bloodOxygenSpO2, '%')}</div>
            <div class="text-[10px] text-slate-500">${adv.spo2Lower != null ? `${adv.spo2Lower}–${adv.spo2Upper}%` : 'Nocturnal'}</div>
          </div>
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-3">
            <div class="text-[11px] text-slate-400">Resp. Rate (${escapeHtml(rec.respSource || 'Live')})</div>
            <div class="text-xl font-black font-mono text-cyan-300 mt-0.5">${fmt(rec.respiratoryRate, ' rpm')}</div>
            <div class="text-[10px] text-slate-500">${adv.brBaseline != null ? `Avg ${adv.brBaseline} rpm` : 'Nocturnal'}</div>
          </div>
        </div>
        ${(ur.components || []).length > 0 ? `
          <div class="bg-slate-900/70 border border-slate-800 rounded-xl p-4 space-y-2">
            <div class="text-xs font-bold text-white mb-1">Weighted Readiness Contributors</div>
            ${ur.components.map(c => `
              <div class="space-y-1 text-[11px]">
                <div class="flex justify-between"><span class="text-slate-300">${escapeHtml(c.label)} <span class="text-slate-500">(${Math.round(c.weight * 100)}%)</span></span><span class="font-mono text-white font-bold">${c.score}% · ${escapeHtml(c.detail)}</span></div>
                <div class="h-1.5 rounded-full bg-slate-800 overflow-hidden"><div class="h-full ${c.score >= 67 ? 'bg-emerald-400' : c.score >= 40 ? 'bg-amber-400' : 'bg-rose-400'}" style="width:${c.score}%"></div></div>
              </div>
            `).join('')}
          </div>
        ` : ''}
        ${(wd.signals || []).length > 0 ? `
          <div class="space-y-1.5">
            ${wd.signals.map(sig => `
              <div class="flex items-center justify-between text-xs px-3 py-2 rounded-lg border ${sig.level === 'alert' ? 'bg-rose-500/10 border-rose-500/30 text-rose-200' : 'bg-amber-500/10 border-amber-500/25 text-amber-200'}">
                <span class="font-bold">Watchdog · ${escapeHtml(sig.metric)}</span>
                <span class="font-mono text-[11px]">${escapeHtml(sig.detail)}</span>
              </div>
            `).join('')}
          </div>
        ` : ''}
        <p class="text-xs text-slate-300 bg-slate-900/70 border border-slate-800 rounded-xl p-4 leading-relaxed">${escapeHtml(rec.readinessSummary || '')}</p>
      `;
    } else if (type === 'strain') {
      title.textContent = 'Cardiovascular Strain & Real HR Zones';
      sub.textContent = `From Garmin activities & daily summary (${d.date})`;
      const zones = [
        { name: 'Zone 5: VO2 Max (90–100%)', m: str.hrZoneMinutes?.zone5 || 0, c: 'bg-rose-500' },
        { name: 'Zone 4: Threshold (80–90%)', m: str.hrZoneMinutes?.zone4 || 0, c: 'bg-orange-500' },
        { name: 'Zone 3: Aerobic (70–80%)', m: str.hrZoneMinutes?.zone3 || 0, c: 'bg-amber-400' },
        { name: 'Zone 2: Endurance (60–70%)', m: str.hrZoneMinutes?.zone2 || 0, c: 'bg-emerald-400' },
        { name: 'Zone 1: Recovery (50–60%)', m: str.hrZoneMinutes?.zone1 || 0, c: 'bg-blue-400' },
      ];
      body.innerHTML = `
        <div class="grid grid-cols-3 gap-3 text-center">
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-4"><div class="text-xs text-slate-400">Day Strain</div><div class="text-3xl font-black font-mono text-cyan-400 mt-1">${typeof str.current === 'number' ? str.current.toFixed(1) : '—'}</div></div>
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-4"><div class="text-xs text-slate-400">Active Burn</div><div class="text-3xl font-black font-mono text-amber-400 mt-1">${fmt(str.activeCalories)}</div></div>
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-4"><div class="text-xs text-slate-400">Max HR</div><div class="text-3xl font-black font-mono text-rose-400 mt-1">${fmt(str.maxHeartRate)}</div></div>
        </div>
        <div class="space-y-2.5 bg-slate-900/70 border border-slate-800 rounded-xl p-4">
          ${zones.map(z => `
            <div class="space-y-1 text-xs">
              <div class="flex justify-between"><span class="text-slate-300">${z.name}</span><span class="font-mono text-white font-bold">${z.m} min</span></div>
              <div class="h-2 rounded-full bg-slate-800 overflow-hidden"><div class="h-full ${z.c}" style="width:${Math.min(100, (z.m / 60) * 100)}%"></div></div>
            </div>
          `).join('')}
        </div>
      `;
    } else if (type === 'sleep' || type === 'fitbit') {
      const targetSleep = type === 'fitbit' ? fbSleep : slp;
      title.textContent = type === 'fitbit' ? 'Fitbit Air Wearable: Real Sleep & Activity' : 'Sleep Architecture & Restorative Stages';
      sub.textContent = targetSleep ? `Source: ${targetSleep.source}` : (fitbit.statusMessage || 'No sleep recorded for this date');
      if (!targetSleep) {
        body.innerHTML = `<p class="text-xs text-slate-300 bg-slate-900/70 border border-slate-800 rounded-xl p-5 text-center">${escapeHtml(fitbit.statusMessage || 'No sleep data available.')}</p>`;
      } else {
        body.innerHTML = `
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
            <div class="bg-slate-900 border border-slate-800 rounded-xl p-3.5"><div class="text-xs text-slate-400">Score</div><div class="text-2xl font-black font-mono text-indigo-300 mt-1">${fmt(targetSleep.performanceScore, '%')}</div></div>
            <div class="bg-slate-900 border border-slate-800 rounded-xl p-3.5"><div class="text-xs text-slate-400">Asleep</div><div class="text-2xl font-black font-mono text-white mt-1">${formatHoursMin(targetSleep.hoursSlept)}</div></div>
            <div class="bg-slate-900 border border-slate-800 rounded-xl p-3.5"><div class="text-xs text-slate-400">Restorative</div><div class="text-2xl font-black font-mono text-purple-300 mt-1">${fmt(targetSleep.restorativeSleepPercent, '%')}</div></div>
            <div class="bg-slate-900 border border-slate-800 rounded-xl p-3.5"><div class="text-xs text-slate-400">Efficiency</div><div class="text-2xl font-black font-mono text-cyan-300 mt-1">${fmt(targetSleep.efficiencyPercent, '%')}</div></div>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            ${(targetSleep.stages || []).map(st => `
              <div class="bg-slate-900 border border-slate-800 rounded-xl p-3 flex items-center justify-between text-xs">
                <span class="flex items-center gap-2 font-semibold text-white"><span class="w-2.5 h-2.5 rounded-full" style="background:${st.color}"></span>${escapeHtml(st.stage)}</span>
                <span class="font-mono text-slate-200 font-bold">${st.durationMinutes} min (${st.percentage}%)</span>
              </div>
            `).join('')}
          </div>
        `;
      }
      if (type === 'fitbit' && fbAct) {
        body.innerHTML += `
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center pt-1">
            <div class="bg-slate-900/70 border border-slate-800 rounded-xl p-3"><div class="text-[11px] text-slate-400">Steps</div><div class="text-lg font-black font-mono text-emerald-400">${fbAct.dailySteps !== null ? Number(fbAct.dailySteps).toLocaleString() : '—'}</div></div>
            <div class="bg-slate-900/70 border border-slate-800 rounded-xl p-3"><div class="text-[11px] text-slate-400">Zone Mins</div><div class="text-lg font-black font-mono text-cyan-300">${fmt(fbAct.activeZoneMinutes, ' min')}</div></div>
            <div class="bg-slate-900/70 border border-slate-800 rounded-xl p-3"><div class="text-[11px] text-slate-400">Resting HR</div><div class="text-lg font-black font-mono text-rose-400">${fmt(fbAct.restingHeartRate, ' bpm')}</div></div>
            <div class="bg-slate-900/70 border border-slate-800 rounded-xl p-3"><div class="text-[11px] text-slate-400">Daily Burn</div><div class="text-lg font-black font-mono text-amber-400">${fmt(fbAct.caloriesBurned, ' kcal')}</div></div>
          </div>
        `;
      }
    } else if (type === 'vitals') {
      title.textContent = 'Live Clinical Vitals';
      sub.textContent = `Real readings returned by Garmin API (${d.date})`;
      body.innerHTML = `
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-4"><span class="text-slate-400">Resting Heart Rate</span><div class="text-2xl font-black font-mono text-rose-400 mt-1">${fmt(rec.restingHeartRate, ' bpm')}</div></div>
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-4"><span class="text-slate-400">HRV (RMSSD)</span><div class="text-2xl font-black font-mono text-emerald-400 mt-1">${fmt(rec.hrvRmssd, ' ms')}</div><div class="text-[11px] text-slate-500">${rec.hrvDate || 'No HRV reading'}</div></div>
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-4"><span class="text-slate-400">Blood Oxygen (SpO2)</span><div class="text-2xl font-black font-mono text-sky-400 mt-1">${fmt(rec.bloodOxygenSpO2, '%')}</div></div>
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-4"><span class="text-slate-400">Respiratory Rate</span><div class="text-2xl font-black font-mono text-cyan-400 mt-1">${fmt(rec.respiratoryRate, ' rpm')}</div></div>
        </div>
      `;
    } else if (type === 'workout') {
      const w = (d.garmin?.workouts || [])[workoutIdx ?? 0];
      if (!w) return;
      title.textContent = w.title || 'Garmin Workout Telemetry';
      sub.textContent = `${d.garmin?.deviceName || 'Garmin'} • ${w.type} • ${w.date || ''}`;
      body.innerHTML = `
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-3"><div class="text-[11px] text-slate-400">Distance</div><div class="text-xl font-black font-mono text-white">${w.distanceKm ? `${w.distanceKm} km` : '—'}</div></div>
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-3"><div class="text-[11px] text-slate-400">Avg Pace</div><div class="text-xl font-black font-mono text-white">${escapeHtml(w.avgPace)}</div></div>
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-3"><div class="text-[11px] text-slate-400">Avg / Max HR</div><div class="text-xl font-black font-mono text-rose-400">${fmt(w.avgHeartRate)} / ${fmt(w.maxHeartRate)}</div></div>
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-3"><div class="text-[11px] text-slate-400">Training Load</div><div class="text-xl font-black font-mono text-cyan-400">${fmt(w.load)}</div></div>
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-3"><div class="text-[11px] text-slate-400">Duration</div><div class="text-xl font-black font-mono text-white">${w.durationMinutes}m</div></div>
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-3"><div class="text-[11px] text-slate-400">Calories</div><div class="text-xl font-black font-mono text-amber-400">${fmt(w.caloriesBurned)}</div></div>
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-3"><div class="text-[11px] text-slate-400">Aerobic TE</div><div class="text-xl font-black font-mono text-emerald-400">${fmt(w.aerobicTrainingEffect)}</div></div>
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-3"><div class="text-[11px] text-slate-400">VO2 Max</div><div class="text-xl font-black font-mono text-purple-300">${fmt(w.vo2Max)}</div></div>
        </div>
      `;
    }

    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }

  async function openSettingsModal() {
    await fetchConfig();
    const cfg = asState.config || {};
    const f = document.getElementById('as-settings-form');
    if (f) {
      if (f.garminApiKey) {
        f.garminApiKey.value = '';
        f.garminApiKey.placeholder = cfg.garminKeySaved ? 'API key saved (leave blank to keep)' : 'GCDC_...';
      }
      if (f.garminAccessToken) {
        f.garminAccessToken.value = '';
        f.garminAccessToken.placeholder = cfg.garminTokenSaved ? 'Access token saved (leave blank to keep)' : 'Paste OAuth token if applicable';
      }
      if (f.garminApiUrl) {
        f.garminApiUrl.value = cfg.garminApiUrl || 'https://apis.garmin.com';
      }
    }
    const diag = document.getElementById('as-settings-diag');
    if (diag) diag.classList.add('hidden');
    const modal = document.getElementById('aurasync-settings-modal');
    if (modal) {
      modal.classList.remove('hidden');
      modal.classList.add('flex');
    }
  }

  function showDiag(ok, text) {
    const diag = document.getElementById('as-settings-diag');
    if (!diag) return;
    diag.textContent = text;
    diag.className = `p-3 rounded-xl border text-xs ${ok ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300' : 'bg-rose-500/10 border-rose-500/30 text-rose-300'}`;
  }

  function bindEvents() {
    document.addEventListener('click', (e) => {
      const dateBtn = e.target.closest('[data-as-date]');
      if (dateBtn) {
        fetchData(dateBtn.dataset.asDate, false);
        return;
      }
      const tabBtn = e.target.closest('[data-as-tab]');
      if (tabBtn) {
        asState.subTab = tabBtn.dataset.asTab;
        render();
        return;
      }
      const actBtn = e.target.closest('[data-as-action]');
      if (actBtn) {
        const a = actBtn.dataset.asAction;
        if (a === 'refresh') fetchData(asState.dateKey, true);
        else if (a === 'import-athlete' && typeof window.syncAuraSyncToAthlete === 'function') window.syncAuraSyncToAthlete();
        else if (a === 'open-settings') openSettingsModal();
        else if (a === 'dismiss-notice') { asState.notice = null; render(); }
        return;
      }
      const workoutBtn = e.target.closest('[data-as-workout]');
      if (workoutBtn) {
        openMetricModal('workout', Number(workoutBtn.dataset.asWorkout));
        return;
      }
      const modalCard = e.target.closest('[data-as-modal]');
      if (modalCard) {
        openMetricModal(modalCard.dataset.asModal);
        return;
      }
    });

    const settingsForm = document.getElementById('as-settings-form');
    if (settingsForm) {
      settingsForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(settingsForm);
        const payload = {
          garminApiKey: fd.get('garminApiKey'),
          garminAccessToken: fd.get('garminAccessToken'),
          garminApiUrl: fd.get('garminApiUrl'),
        };
        try {
          const res = await fetch('/api/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const json = await res.json();
          if (json.success) {
            asState.config = json.config;
            showDiag(true, 'Credentials saved! Refreshing live telemetry...');
            await fetchData(asState.dateKey, false);
          } else {
            showDiag(false, json.error || 'Failed to save credentials');
          }
        } catch (err) {
          showDiag(false, err.message);
        }
      });
    }

    const testGarminBtn = document.getElementById('as-test-garmin-btn');
    if (testGarminBtn) {
      testGarminBtn.addEventListener('click', async () => {
        showDiag(true, 'Testing Garmin Personal API connection...');
        const res = await fetch('/api/garmin').then(r => r.json()).catch(e => ({ success: false, message: e.message }));
        showDiag(res.success, res.message || (res.success ? 'Garmin Connected' : 'Garmin Failed'));
      });
    }

    const testGoogleBtn = document.getElementById('as-test-google-btn');
    if (testGoogleBtn) {
      testGoogleBtn.addEventListener('click', async () => {
        showDiag(true, 'Testing Google Health connection...');
        const res = await fetch('/api/google-health').then(r => r.json()).catch(e => ({ success: false, message: e.message }));
        showDiag(res.success, res.message || (res.success ? 'Google Health Connected' : 'Google Health Failed'));
      });
    }

    const testFitbitBtn = document.getElementById('as-test-fitbit-btn');
    if (testFitbitBtn) {
      testFitbitBtn.addEventListener('click', async () => {
        showDiag(true, 'Testing Direct Fitbit Web API connection...');
        const res = await fetch('/api/fitbit').then(r => r.json()).catch(e => ({ success: false, message: e.message }));
        showDiag(res.success, res.message || (res.success ? 'Fitbit Connected' : 'Fitbit Not Connected'));
      });
    }
  }

  window.AuraSyncModule = {
    init() {
      bindEvents();
      fetchConfig();
    },
    renderView() {
      if (asState.data) render();
      else fetchData(asState.dateKey, false);
    },
    setData(data) {
      asState.data = data;
      const sec = document.getElementById('view-aurasync');
      if (sec && !sec.classList.contains('hidden')) render();
    },
    openSettingsModal,
    refresh() {
      return fetchData(asState.dateKey, true);
    },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => window.AuraSyncModule.init());
  } else {
    window.AuraSyncModule.init();
  }
})();
