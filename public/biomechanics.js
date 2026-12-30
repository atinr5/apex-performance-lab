/**
 * Advanced Biomechanics & Running Lab UI Module
 * Powered 100% by real Garmin Forerunner 265 Running Dynamics & Power
 * combined with AuraSync Dual-Device recovery telemetry (Fitbit Air v4 + Garmin).
 * ZERO mock data.
 */
(function () {
  const bioCharts = { gct: null, power: null, zones: null };

  function destroyCharts() {
    Object.keys(bioCharts).forEach((k) => {
      if (bioCharts[k]) {
        bioCharts[k].destroy();
        bioCharts[k] = null;
      }
    });
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmt(v, suffix = '') {
    if (v === null || v === undefined || v === '') return '—';
    return `${v}${suffix}`;
  }

  function deltaBadge(val, unit, lowerIsBetter = false) {
    if (val === null || val === undefined || val === 0) return '';
    const good = lowerIsBetter ? val < 0 : val > 0;
    const cls = good ? 'text-emerald-400 bg-emerald-500/10 border-emerald-500/25' : 'text-amber-300 bg-amber-500/10 border-amber-500/25';
    return `<span class="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded-full border ${cls}">${val > 0 ? '+' : ''}${val}${unit} vs prior</span>`;
  }

  function zoneBadge(zone) {
    if (!zone || zone === 'No Data') return 'bg-slate-800 text-slate-400 border-slate-700';
    if (/Elite|Optimal|Low Bounce/i.test(zone)) return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
    if (/Efficient|Solid/i.test(zone)) return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
    if (/Developing|Moderate/i.test(zone)) return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
    return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
  }

  function renderCharts(bio) {
    destroyCharts();
    if (!window.Chart || !bio) return;
    const runs = bio.runsTimeline || [];
    const labels = runs.map((r) => (r.date ? r.date.slice(5) : r.title.slice(0, 8)));

    const gctCanvas = document.getElementById('bio-gct-chart');
    if (gctCanvas && runs.length > 0) {
      bioCharts.gct = new Chart(gctCanvas.getContext('2d'), {
        type: 'line',
        data: {
          labels,
          datasets: [
            {
              label: 'Ground Contact Time (ms)',
              data: runs.map((r) => r.groundContactTimeMs),
              borderColor: '#f59e0b',
              backgroundColor: 'rgba(245, 158, 11, 0.12)',
              fill: true,
              tension: 0.35,
              pointRadius: 4,
              spanGaps: true,
              yAxisID: 'y',
            },
            {
              label: 'Vertical Ratio (%)',
              data: runs.map((r) => r.verticalRatioPct),
              borderColor: '#a78bfa',
              tension: 0.35,
              pointRadius: 4,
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
            x: { ticks: { color: '#94a3b8', font: { size: 10 } }, grid: { color: 'rgba(51,65,85,0.25)' } },
            y: { position: 'left', ticks: { color: '#fbbf24', font: { size: 10 } }, grid: { color: 'rgba(51,65,85,0.25)' } },
            y1: { position: 'right', ticks: { color: '#a78bfa', font: { size: 10 } }, grid: { drawOnChartArea: false } },
          },
        },
      });
    }

    const pwrCanvas = document.getElementById('bio-power-chart');
    if (pwrCanvas && runs.length > 0) {
      bioCharts.power = new Chart(pwrCanvas.getContext('2d'), {
        type: 'bar',
        data: {
          labels,
          datasets: [
            {
              type: 'bar',
              label: 'Avg Power (W)',
              data: runs.map((r) => r.avgPowerW),
              backgroundColor: 'rgba(56, 189, 248, 0.45)',
              borderColor: '#38bdf8',
              borderWidth: 1,
              borderRadius: 5,
              yAxisID: 'y',
            },
            {
              type: 'line',
              label: 'Cadence (spm)',
              data: runs.map((r) => r.cadence),
              borderColor: '#34d399',
              tension: 0.35,
              pointRadius: 3.5,
              spanGaps: true,
              yAxisID: 'y1',
            },
            {
              type: 'line',
              label: 'Efficiency (W/bpm)',
              data: runs.map((r) => r.efficiencyFactor),
              borderColor: '#fb7185',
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
            x: { ticks: { color: '#94a3b8', font: { size: 10 } }, grid: { color: 'rgba(51,65,85,0.25)' } },
            y: { position: 'left', ticks: { color: '#38bdf8', font: { size: 10 } }, grid: { color: 'rgba(51,65,85,0.25)' } },
            y1: { position: 'right', ticks: { color: '#34d399', font: { size: 10 } }, grid: { drawOnChartArea: false } },
            y2: { position: 'right', display: false },
          },
        },
      });
    }

    const zCanvas = document.getElementById('bio-zones-chart');
    if (zCanvas && bio.zones) {
      const hr = bio.zones.hr || {};
      const pw = bio.zones.power || {};
      bioCharts.zones = new Chart(zCanvas.getContext('2d'), {
        type: 'bar',
        data: {
          labels: ['Zone 1 (Easy)', 'Zone 2 (Aerobic)', 'Zone 3 (Tempo)', 'Zone 4 (Threshold)', 'Zone 5 (VO2 Max)'],
          datasets: [
            {
              label: 'Heart Rate Zones (min)',
              data: [hr.zone1 || 0, hr.zone2 || 0, hr.zone3 || 0, hr.zone4 || 0, hr.zone5 || 0],
              backgroundColor: 'rgba(244, 63, 94, 0.55)',
              borderColor: '#f43f5e',
              borderWidth: 1,
              borderRadius: 6,
            },
            {
              label: 'Power Zones (min)',
              data: [pw.zone1 || 0, pw.zone2 || 0, pw.zone3 || 0, pw.zone4 || 0, pw.zone5 || 0],
              backgroundColor: 'rgba(56, 189, 248, 0.55)',
              borderColor: '#38bdf8',
              borderWidth: 1,
              borderRadius: 6,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { labels: { color: '#cbd5e1', font: { size: 11 } } } },
          scales: {
            x: { ticks: { color: '#94a3b8', font: { size: 10 } }, grid: { color: 'rgba(51,65,85,0.25)' } },
            y: { beginAtZero: true, ticks: { color: '#94a3b8', font: { size: 10 } }, grid: { color: 'rgba(51,65,85,0.25)' } },
          },
        },
      });
    }
  }

  function render(auraData) {
    const root = document.getElementById('biomechanics-aurasync-root');
    if (!root) return;

    const bio = auraData && auraData.biomechanics;
    if (!bio || bio.runCount === 0) {
      root.innerHTML = `
        <div class="glass-card rounded-2xl p-6 text-center space-y-2 border border-slate-800">
          <div class="w-10 h-10 mx-auto rounded-xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-300">
            <i data-lucide="activity" class="w-5 h-5"></i>
          </div>
          <p class="text-sm font-semibold text-white">Syncing live Garmin Running Dynamics &amp; AuraSync...</p>
          <p class="text-xs text-slate-400">Real GCT, Vertical Oscillation, Vertical Ratio, Power, Cadence &amp; Dual-Device VO2 Max load automatically.</p>
        </div>
      `;
      if (window.lucide) lucide.createIcons();
      return;
    }

    const m = bio.metrics || {};
    const v = bio.vo2 || {};
    const fr = bio.fatigueRisk || { score: 0, level: 'Low', factors: [] };
    const pol = (bio.zones && bio.zones.polarization) || {};
    const frCls = fr.level === 'High'
      ? 'bg-rose-500/15 border-rose-500/40 text-rose-200'
      : fr.level === 'Moderate'
      ? 'bg-amber-500/15 border-amber-500/40 text-amber-200'
      : 'bg-emerald-500/15 border-emerald-500/35 text-emerald-200';

    const dynamicCards = [
      { label: 'Ground Contact Time', val: fmt(m.gct?.avg, ' ms'), sub: `Latest ${fmt(m.gct?.latest, ' ms')} · Best ${fmt(m.gct?.bestMin, ' ms')}`, pct: m.gct?.pct || 0, bar: 'bg-amber-400', zone: m.gct?.zone, delta: deltaBadge(m.gct?.deltaRecentVsPrior, ' ms', true), ref: 'Target < 260 ms' },
      { label: 'Vertical Ratio', val: fmt(m.verticalRatio?.avg, '%'), sub: `Latest ${fmt(m.verticalRatio?.latest, '%')} · Best ${fmt(m.verticalRatio?.bestMin, '%')}`, pct: m.verticalRatio?.pct || 0, bar: 'bg-purple-400', zone: m.verticalRatio?.zone, delta: deltaBadge(m.verticalRatio?.deltaRecentVsPrior, '%', true), ref: 'Target < 8.5%' },
      { label: 'Vertical Oscillation', val: fmt(m.verticalOscillation?.avg, ' cm'), sub: `Latest ${fmt(m.verticalOscillation?.latest, ' cm')} · Best ${fmt(m.verticalOscillation?.bestMin, ' cm')}`, pct: m.verticalOscillation?.pct || 0, bar: 'bg-cyan-400', zone: m.verticalOscillation?.zone, delta: deltaBadge(m.verticalOscillation?.deltaRecentVsPrior, ' cm', true), ref: 'Target 6–9 cm' },
      { label: 'Running Cadence', val: fmt(m.cadence?.avg, ' spm'), sub: `Latest ${fmt(m.cadence?.latest, ' spm')} · Peak ${fmt(m.cadence?.bestMax, ' spm')}`, pct: m.cadence?.pct || 0, bar: 'bg-emerald-400', zone: m.cadence?.zone, delta: deltaBadge(m.cadence?.deltaRecentVsPrior, ' spm', false), ref: 'Target 175–185 spm' },
      { label: 'Stride Length', val: fmt(m.strideLength?.avg, ' m'), sub: `Latest ${fmt(m.strideLength?.latest, ' m')} · Max ${fmt(m.strideLength?.bestMax, ' m')}`, pct: m.strideLength?.avg ? Math.min(100, Math.round((m.strideLength.avg / 1.35) * 100)) : 0, bar: 'bg-blue-400', zone: 'Measured', delta: deltaBadge(m.strideLength?.deltaRecentVsPrior, ' m', false), ref: 'Speed-dependent' },
      { label: 'Running Power (Avg / NP)', val: `${fmt(m.power?.avg)} / ${fmt(m.normPower?.avg)} W`, sub: `Peak ${fmt(m.maxPower?.bestMax, ' W')} across ${bio.runCount} runs`, pct: m.power?.avg ? Math.min(100, Math.round((m.power.avg / 350) * 100)) : 0, bar: 'bg-sky-400', zone: 'Garmin Power', delta: deltaBadge(m.power?.deltaRecentVsPrior, ' W', false), ref: 'Wrist-estimated power' },
      { label: 'Efficiency Factor', val: fmt(m.efficiencyFactor?.avg, ' W/bpm'), sub: `Latest ${fmt(m.efficiencyFactor?.latest, ' W/bpm')} · Best ${fmt(m.efficiencyFactor?.bestMax)}`, pct: m.efficiencyFactor?.avg ? Math.min(100, Math.round((m.efficiencyFactor.avg / 2.2) * 100)) : 0, bar: 'bg-rose-400', zone: 'Power : HR', delta: deltaBadge(m.efficiencyFactor?.deltaRecentVsPrior, '', false), ref: 'Higher = fitter' },
      { label: 'Running Economy', val: fmt(m.runningEconomy?.avg, ' m/beat'), sub: `Latest ${fmt(m.runningEconomy?.latest, ' m/beat')} · Best ${fmt(m.runningEconomy?.bestMax)}`, pct: m.runningEconomy?.avg ? Math.min(100, Math.round((m.runningEconomy.avg / 1.4) * 100)) : 0, bar: 'bg-teal-400', zone: 'Meters / Beat', delta: deltaBadge(m.runningEconomy?.deltaRecentVsPrior, '', false), ref: 'Higher = economical' },
    ];

    root.innerHTML = `
      <!-- Header Badges & Hero Dual-Device Summary -->
      <div class="glass-card rounded-2xl p-4 border border-emerald-500/25 flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <span class="px-2.5 py-1 rounded-full bg-blue-500/15 text-blue-300 border border-blue-500/30 font-bold">Garmin Running Dynamics</span>
          <span class="px-2.5 py-1 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 font-bold">Fitbit Air Recovery</span>
          <span class="px-2.5 py-1 rounded-full bg-slate-800 text-slate-300 border border-slate-700 font-mono">${bio.runCount} Real Runs · ${bio.totalRunKm} km Analyzed</span>
        </div>
        <div class="flex items-center gap-3 text-xs font-mono">
          <span class="text-slate-400">Dual VO2 Max:</span>
          <span class="text-blue-300 font-bold">G ${fmt(v.garmin)}</span>
          <span class="text-slate-600">|</span>
          <span class="text-indigo-300 font-bold">F ${fmt(v.fitbit)}</span>
          <span class="text-slate-600">→</span>
          <span class="px-2 py-0.5 rounded-lg bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-black">${fmt(v.consensus)} ml/kg/min</span>
        </div>
      </div>

      <!-- Biomechanical Fatigue & Injury Risk Engine -->
      <div class="rounded-2xl p-4 border ${frCls} flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div class="space-y-1">
          <div class="flex items-center gap-2 text-xs font-bold uppercase tracking-wider">
            <i data-lucide="shield-alert" class="w-4 h-4"></i>
            <span>Biomechanical Fatigue &amp; Injury Risk: ${esc(fr.level)} (${fr.score}/100)</span>
          </div>
          <p class="text-xs opacity-90">Fuses Garmin Running Dynamics drift (GCT, Vertical Ratio, Cadence) with AuraSync ACWR, Fitbit Air 7d Sleep Debt &amp; Skin Temp deviation.</p>
        </div>
        <div class="flex flex-wrap gap-2">
          ${(fr.factors || []).length > 0 ? fr.factors.map((f) => `
            <span class="px-2.5 py-1 rounded-xl text-[11px] font-medium bg-slate-950/60 border border-white/10">
              <strong class="text-white">${esc(f.factor)}:</strong> ${esc(f.detail)}
            </span>
          `).join('') : '<span class="px-3 py-1 rounded-xl text-[11px] font-semibold bg-emerald-500/20 text-emerald-200">No elevated biomechanical risk factors detected</span>'}
        </div>
      </div>

      <!-- Biomechanics Fueling & Tissue Repair (Live Nutrition Integration) -->
      ${(() => {
        const nut = auraData && auraData.nutrition ? auraData.nutrition : null;
        const fm = auraData && auraData.fuelMetrics ? auraData.fuelMetrics : null;
        const nt = (nut && nut.totals) || { calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 };
        const ng = (nut && nut.goals) || { calories: 2300, protein: 135, carbs: 260, fat: 72, waterLiters: 3 };
        const waterL = ((nut && nut.waterMl) || 0) / 1000;
        const hasMeals = Boolean(fm && fm.hasMeals);
        const effFactor = m.efficiency && m.efficiency.avg != null ? m.efficiency.avg : null;
        const pwrAvg = m.power && m.power.avg != null ? m.power.avg : null;
        return `
          <div class="apex-chart-card accent-amber space-y-3.5">
            <div class="flex flex-wrap items-center justify-between gap-2.5">
              <div class="flex items-center gap-3">
                <span class="apex-kpi-icon" style="--kpi-accent:#ffb830;--kpi-lip:#c28612"><i data-lucide="utensils" class="w-4 h-4"></i></span>
                <div>
                  <div class="text-sm font-bold text-white">Biomechanics Fueling &amp; Tissue Repair</div>
                  <div class="text-[11px] text-slate-400">How today’s logged nutrition supports tendon stiffness (GCT), Running Power (${pwrAvg ?? '—'} W) &amp; Efficiency (${effFactor ?? '—'} W/bpm)</div>
                </div>
              </div>
              <button data-nav-jump="nutrition" class="apex-sec-btn text-[11px] flex items-center gap-1" style="background:#ffb830;color:#081214;border:0;box-shadow:0 3px 0 #c28612">
                <span>${hasMeals ? 'Log More Fuel' : 'Open Nutrition Log'}</span>
                <i data-lucide="arrow-right" class="w-3.5 h-3.5"></i>
              </button>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div class="rounded-2xl p-3 bg-[#0a0e15] border border-white/8 space-y-1">
                <div class="flex justify-between text-[10px] font-bold uppercase"><span class="text-[#00f5b8]">Tendon &amp; Muscle Repair</span><span>${hasMeals ? `${fm.proteinPct}%` : '—'}</span></div>
                <div class="text-base font-extrabold text-white">${hasMeals ? `${nt.protein}g / ${ng.protein}g Protein` : 'No meals logged'}</div>
                <div class="text-[10.5px] text-slate-400">${hasMeals && fm.proteinPct < 75 ? 'Low protein slows repair after GCT load.' : 'Supports leg stiffness & lower-body recovery.'}</div>
              </div>
              <div class="rounded-2xl p-3 bg-[#0a0e15] border border-white/8 space-y-1">
                <div class="flex justify-between text-[10px] font-bold uppercase"><span class="text-[#38d9ff]">Power &amp; Stride Fuel</span><span>${hasMeals ? `${fm.carbPct}%` : '—'}</span></div>
                <div class="text-base font-extrabold text-white">${hasMeals ? `${nt.carbs}g / ${ng.carbs}g Carbs` : 'Awaiting log'}</div>
                <div class="text-[10.5px] text-slate-400">Sustains Running Power (${pwrAvg ?? '—'} W) &amp; tempo cadence.</div>
              </div>
              <div class="rounded-2xl p-3 bg-[#0a0e15] border border-white/8 space-y-1">
                <div class="flex justify-between text-[10px] font-bold uppercase"><span class="text-[#a58bff]">Cardiac Drift / Hydration</span><span>${fm ? `${fm.hydrationPct}%` : '—'}</span></div>
                <div class="text-base font-extrabold text-white">${waterL.toFixed(2)}L / ${ng.waterLiters}L Water</div>
                <div class="text-[10.5px] text-slate-400">Protects aerobic Efficiency Factor (${effFactor ?? '—'} W/bpm).</div>
              </div>
            </div>
          </div>
        `;
      })()}

      <!-- 8 Live Running Dynamics & Economy Cards -->
      <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        ${dynamicCards.map((c) => `
          <div class="glass-card rounded-2xl p-4 space-y-2 hover:border-slate-600 transition">
            <div class="flex items-center justify-between gap-2">
              <span class="text-[11px] font-semibold text-slate-400">${esc(c.label)}</span>
              <span class="text-[10px] font-bold px-2 py-0.5 rounded-full border ${zoneBadge(c.zone)}">${esc(c.zone || '—')}</span>
            </div>
            <div class="flex items-baseline justify-between gap-2 flex-wrap">
              <span class="text-xl font-black font-mono text-white">${esc(c.val)}</span>
              ${c.delta}
            </div>
            <div class="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
              <div class="h-full ${c.bar} rounded-full" style="width:${Math.max(0, Math.min(100, c.pct))}%"></div>
            </div>
            <div class="flex items-center justify-between text-[10px] text-slate-400">
              <span>${esc(c.sub)}</span>
              <span class="text-slate-500">${esc(c.ref)}</span>
            </div>
          </div>
        `).join('')}
      </div>

      <!-- 3 Live Biomechanics Charts -->
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div class="glass-card rounded-2xl p-5">
          <h3 class="text-sm font-bold text-white">GCT &amp; Vertical Ratio Trend</h3>
          <p class="text-[11px] text-slate-400 mb-3">Lower GCT &amp; Vertical Ratio indicate stiffer, more economical stride</p>
          <div class="relative h-60"><canvas id="bio-gct-chart"></canvas></div>
        </div>
        <div class="glass-card rounded-2xl p-5">
          <h3 class="text-sm font-bold text-white">Power, Cadence &amp; Efficiency</h3>
          <p class="text-[11px] text-slate-400 mb-3">Avg Power (W), Cadence (spm) &amp; Aerobic Efficiency (W/bpm)</p>
          <div class="relative h-60"><canvas id="bio-power-chart"></canvas></div>
        </div>
        <div class="glass-card rounded-2xl p-5">
          <div class="flex items-center justify-between mb-1">
            <h3 class="text-sm font-bold text-white">80/20 Zone Polarization</h3>
            <span class="text-[10px] font-mono text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 px-2 py-0.5 rounded-full">${pol.easyPct ?? '—'}% Easy · ${pol.modPct ?? '—'}% Mod · ${pol.hardPct ?? '—'}% Hard</span>
          </div>
          <p class="text-[11px] text-slate-400 mb-3">Aggregated Garmin HR Zones vs Running Power Zones (min)</p>
          <div class="relative h-60"><canvas id="bio-zones-chart"></canvas></div>
        </div>
      </div>

      <!-- VO2 Max Consensus & Race Predictions -->
      <div class="glass-card rounded-2xl p-5 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-bold text-white">VO2 Max Race Time Predictor</h3>
            <p class="text-[11px] text-slate-400">Jack Daniels VDOT physiological model derived strictly from live Garmin (${fmt(v.garmin)}) &amp; Fitbit Air (${fmt(v.fitbit)}${v.fitbitLevel ? ` · ${esc(v.fitbitLevel)}` : ''}) VO2 Max</p>
          </div>
          <span class="text-[10px] px-2.5 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-slate-300 font-semibold">Model Estimate from Live VO2</span>
        </div>
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 text-center">
          ${(bio.racePredictions || []).map((p) => `
            <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-3.5 space-y-1">
              <div class="text-[11px] uppercase font-bold tracking-wider text-slate-400">${esc(p.distance)}</div>
              <div class="text-2xl font-black font-mono text-emerald-400">${esc(p.consensusTime || '—')}</div>
              <div class="text-[10px] font-mono text-slate-400">G ${esc(p.garminTime || '—')} · F ${esc(p.fitbitTime || '—')}</div>
            </div>
          `).join('')}
        </div>
      </div>

      <!-- Per-Run Running Dynamics Table -->
      <div class="glass-card rounded-2xl p-5 space-y-3">
        <div class="flex items-center justify-between">
          <div>
            <h3 class="text-sm font-bold text-white">Per-Run Running Dynamics Log</h3>
            <p class="text-[11px] text-slate-400">Direct Garmin Forerunner 265 telemetry for every recent run</p>
          </div>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-left border-collapse text-xs">
            <thead>
              <tr class="border-b border-slate-800 text-[10px] uppercase tracking-wider text-slate-400">
                <th class="py-2 pr-3">Date</th>
                <th class="py-2 pr-3">Run</th>
                <th class="py-2 px-2">Dist</th>
                <th class="py-2 px-2">Pace</th>
                <th class="py-2 px-2">HR</th>
                <th class="py-2 px-2">Cadence</th>
                <th class="py-2 px-2">Stride</th>
                <th class="py-2 px-2">GCT</th>
                <th class="py-2 px-2">VO</th>
                <th class="py-2 px-2">VR%</th>
                <th class="py-2 px-2">Power</th>
                <th class="py-2 px-2">Eff (W/bpm)</th>
                <th class="py-2 px-2">TE (Aer/Ana)</th>
                <th class="py-2 pl-2 text-right">Load</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-800/60">
              ${[...(bio.runsTimeline || [])].reverse().map((r) => `
                <tr class="hover:bg-slate-800/35 transition">
                  <td class="py-2.5 pr-3 text-slate-400 font-mono whitespace-nowrap">${esc(r.date || '—')}</td>
                  <td class="py-2.5 pr-3 font-semibold text-white whitespace-nowrap">${esc(r.title)}</td>
                  <td class="py-2.5 px-2 font-mono text-slate-200 whitespace-nowrap">${r.distanceKm} km</td>
                  <td class="py-2.5 px-2 font-mono text-sky-300 whitespace-nowrap">${esc(r.avgPace)}</td>
                  <td class="py-2.5 px-2 font-mono text-rose-300 whitespace-nowrap">${fmt(r.avgHeartRate)}</td>
                  <td class="py-2.5 px-2 font-mono text-emerald-300 whitespace-nowrap">${fmt(r.cadence)}</td>
                  <td class="py-2.5 px-2 font-mono text-slate-200 whitespace-nowrap">${fmt(r.strideLengthM, 'm')}</td>
                  <td class="py-2.5 px-2 font-mono text-amber-300 whitespace-nowrap">${fmt(r.groundContactTimeMs, 'ms')}</td>
                  <td class="py-2.5 px-2 font-mono text-cyan-300 whitespace-nowrap">${fmt(r.verticalOscillationCm, 'cm')}</td>
                  <td class="py-2.5 px-2 font-mono text-purple-300 whitespace-nowrap">${fmt(r.verticalRatioPct, '%')}</td>
                  <td class="py-2.5 px-2 font-mono text-sky-200 whitespace-nowrap">${fmt(r.avgPowerW, 'W')}</td>
                  <td class="py-2.5 px-2 font-mono text-emerald-400 font-bold whitespace-nowrap">${fmt(r.efficiencyFactor)}</td>
                  <td class="py-2.5 px-2 font-mono text-slate-300 whitespace-nowrap">${fmt(r.aerobicTrainingEffect)} / ${fmt(r.anaerobicTrainingEffect)}</td>
                  <td class="py-2.5 pl-2 font-mono text-right font-bold text-white whitespace-nowrap">${fmt(r.load)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    if (window.lucide) lucide.createIcons();
    renderCharts(bio);
  }

  window.BiomechanicsModule = { render };
})();
