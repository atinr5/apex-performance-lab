/**
 * Apex Lab — AI Exercise List, Trends & Logs Module
 *
 * Extracts exercises from real Strava workout descriptions (or pasted real text)
 * using Gemini AI, OpenAI, or the built-in Local NLP AI Engine.
 * Zero mock data: displays honest empty states when no descriptions exist yet.
 */
(function () {
  let exState = {
    data: null,
    selectedExercise: null,
    search: '',
    muscleFilter: 'All',
    sort: 'sessions',
    isExtracting: false,
    showAiConfig: false,
    banner: null,
    charts: { trend: null, muscle: null },
  };

  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function muscleBadge(mg) {
    const map = {
      Chest: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
      Back: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
      Legs: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
      Shoulders: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
      Arms: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
      Core: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
      'Full Body / Conditioning': 'bg-orange-500/15 text-orange-300 border-orange-500/30',
    };
    return `<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold border ${map[mg] || 'bg-slate-800 text-slate-300 border-slate-700'}">${escapeHtml(mg || 'General')}</span>`;
  }

  function trendBadge(t) {
    if (t === 'up') return '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-300">↑ Progressing</span>';
    if (t === 'down') return '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 text-rose-300">↓ Down</span>';
    return '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-800 text-slate-400">→ Baseline</span>';
  }

  function destroyCharts() {
    if (exState.charts.trend) { exState.charts.trend.destroy(); exState.charts.trend = null; }
    if (exState.charts.muscle) { exState.charts.muscle.destroy(); exState.charts.muscle = null; }
  }

  function getRecoveryScore() {
    return typeof window.getLatestRecoveryScore === 'function' ? window.getLatestRecoveryScore() : null;
  }

  async function loadExercises() {
    try {
      const rec = getRecoveryScore();
      const q = rec !== null ? `?recovery=${encodeURIComponent(rec)}` : '';
      const res = await fetch(`/api/exercises${q}`);
      const json = await res.json();
      if (json && json.success) {
        exState.data = json;
        if (!exState.selectedExercise && json.exercises && json.exercises.length > 0) {
          exState.selectedExercise = json.exercises[0].exerciseName;
        }
      }
    } catch (err) {
      exState.banner = { ok: false, msg: `Failed to load exercises: ${err.message}` };
    }
    render();
  }

  async function runStravaExtraction() {
    exState.isExtracting = true;
    exState.banner = null;
    render();
    try {
      const rec = getRecoveryScore();
      const res = await fetch('/api/exercises/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ perPage: 30, recoveryScore: rec }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || `HTTP ${res.status}`);
      exState.data = json;
      if (json.exercises && json.exercises.length > 0) {
        exState.selectedExercise = json.exercises[0].exerciseName;
      }
      if (json.warnings && json.warnings.length > 0) {
        exState.banner = { ok: false, msg: json.warnings.join(' ') };
      } else {
        exState.banner = {
          ok: true,
          msg: `Scanned ${json.scannedActivities} Strava workouts (${json.descriptionsFound} with descriptions) using ${json.aiProvider} · +${json.addedLogs} new exercise entries.`,
        };
        if (typeof window.showToast === 'function') window.showToast(exState.banner.msg);
      }
    } catch (err) {
      exState.banner = { ok: false, msg: err.message };
    } finally {
      exState.isExtracting = false;
      render();
    }
  }

  function renderCharts(d) {
    destroyCharts();
    if (!window.Chart || !d) return;

    const trendCanvas = document.getElementById('ex-trend-chart');
    const selected = (d.exercises || []).find((e) => e.exerciseName === exState.selectedExercise);
    if (trendCanvas && selected && selected.history && selected.history.length > 0) {
      const hist = selected.history;
      const hasE1rm = hist.some((h) => typeof h.e1rm === 'number');
      const hasWeight = hist.some((h) => typeof h.weight === 'number');
      const hasVolume = hist.some((h) => typeof h.volume === 'number');
      exState.charts.trend = new Chart(trendCanvas.getContext('2d'), {
        type: 'bar',
        data: {
          labels: hist.map((h) => (h.date || '').slice(5) || '—'),
          datasets: [
            ...(hasVolume ? [{
              type: 'bar',
              label: `Volume (${selected.unit || 'kg'})`,
              data: hist.map((h) => h.volume || 0),
              backgroundColor: 'rgba(16, 185, 129, 0.35)',
              borderColor: '#10b981',
              borderWidth: 1,
              borderRadius: 6,
              yAxisID: 'y1',
            }] : []),
            {
              type: 'line',
              label: hasE1rm ? `Est. 1RM (${selected.unit || 'kg'})` : hasWeight ? `Weight (${selected.unit || 'kg'})` : 'Sets / Reps',
              data: hist.map((h) => hasE1rm ? h.e1rm : hasWeight ? h.weight : (h.reps || h.sets || 1)),
              borderColor: '#38bdf8',
              backgroundColor: 'rgba(56, 189, 248, 0.14)',
              tension: 0.35,
              pointRadius: 4,
              pointBackgroundColor: '#38bdf8',
              spanGaps: true,
              yAxisID: 'y',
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
            y: { position: 'left', beginAtZero: !hasWeight, ticks: { color: '#38bdf8', font: { size: 11 } }, grid: { color: 'rgba(51,65,85,0.25)' } },
            ...(hasVolume ? { y1: { position: 'right', beginAtZero: true, ticks: { color: '#34d399', font: { size: 11 } }, grid: { drawOnChartArea: false } } } : {}),
          },
        },
      });
    }

    const muscleCanvas = document.getElementById('ex-muscle-chart');
    const dist = d.muscleDistribution || [];
    if (muscleCanvas && dist.length > 0) {
      exState.charts.muscle = new Chart(muscleCanvas.getContext('2d'), {
        type: 'doughnut',
        data: {
          labels: dist.map((x) => x.muscleGroup),
          datasets: [{
            data: dist.map((x) => x.sets),
            backgroundColor: ['#f43f5e', '#38bdf8', '#10b981', '#f59e0b', '#a78bfa', '#06b6d4', '#fb923c', '#64748b'],
            borderColor: '#0f172a',
            borderWidth: 2,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '62%',
          plugins: { legend: { position: 'bottom', labels: { color: '#cbd5e1', boxWidth: 10, padding: 10, font: { size: 11 } } } },
        },
      });
    }
  }

  function render() {
    const root = document.getElementById('exercises-native-root');
    if (!root) return;

    const d = exState.data;
    if (!d) {
      root.innerHTML = `<div class="glass-card rounded-2xl p-8 text-center text-xs text-slate-400">Loading AI exercise analytics...</div>`;
      return;
    }

    const allExercises = d.exercises || [];
    const muscleGroups = ['All', ...new Set(allExercises.map((e) => e.muscleGroup))];
    const q = exState.search.trim().toLowerCase();

    let filtered = allExercises.filter((e) => {
      if (exState.muscleFilter !== 'All' && e.muscleGroup !== exState.muscleFilter) return false;
      if (q && !e.exerciseName.toLowerCase().includes(q) && !e.muscleGroup.toLowerCase().includes(q)) return false;
      return true;
    });

    if (exState.sort === 'volume') filtered.sort((a, b) => (b.totalVolume || 0) - (a.totalVolume || 0));
    else if (exState.sort === 'recent') filtered.sort((a, b) => String(b.lastDate || '').localeCompare(String(a.lastDate || '')));
    else if (exState.sort === 'weight') filtered.sort((a, b) => (b.bestWeight || 0) - (a.bestWeight || 0));
    else filtered.sort((a, b) => b.sessions - a.sessions);

    const selected = allExercises.find((e) => e.exerciseName === exState.selectedExercise) || allExercises[0] || null;
    const allLogs = d.logs || [];

    root.innerHTML = `
      <!-- Top AI Action Strip -->
      <div class="apex-neural-banner flex-wrap justify-between">
        <div class="flex items-center gap-3.5 min-w-0">
          <div class="apex-neural-icon" style="background:#a58bff;box-shadow:0 4px 0 #6c4fd6">
            <i data-lucide="brain-circuit" class="w-5 h-5"></i>
          </div>
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <h2 class="text-sm font-extrabold text-white">AI Exercise Intelligence</h2>
              <span class="apex-ai-provider">${escapeHtml(d.aiProvider || 'Local NLP AI Engine')}</span>
              <span class="text-[11px] text-slate-400 font-semibold">${d.uniqueExercises} exercises · ${d.totalLogs} logged entries</span>
            </div>
            <p class="text-xs text-slate-300 mt-0.5">Extracts real exercise names, sets, reps, weights &amp; progression from Strava workout descriptions.</p>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <button data-ex-action="extract-strava" ${exState.isExtracting ? 'disabled' : ''} class="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 transition disabled:opacity-50 whitespace-nowrap">
            <i data-lucide="sparkles" class="w-3.5 h-3.5 ${exState.isExtracting ? 'animate-spin' : ''}"></i>
            <span>${exState.isExtracting ? 'Analyzing Strava...' : 'Extract from Strava'}</span>
          </button>
          <button data-ex-action="toggle-ai-cfg" class="apex-sec-btn flex items-center gap-1.5 whitespace-nowrap">
            <i data-lucide="key" class="w-3.5 h-3.5 text-[#a58bff]"></i>
            <span>AI Engine Key</span>
          </button>
        </div>
      </div>

      ${exState.showAiConfig ? `
        <div class="glass-card rounded-2xl p-4 border border-violet-500/30 space-y-3">
          <div class="flex items-center justify-between">
            <span class="text-xs font-bold uppercase tracking-wider text-violet-300">Optional LLM Upgrade (Gemini or OpenAI)</span>
            <span class="text-[11px] text-slate-400">Leave blank to use built-in Local NLP AI Engine</span>
          </div>
          <form id="ex-ai-config-form" class="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <input name="geminiApiKey" type="password" placeholder="Gemini API Key (AIza...)" class="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono focus:outline-none focus:border-violet-400" />
            <input name="openaiApiKey" type="password" placeholder="OpenAI API Key (sk-...)" class="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono focus:outline-none focus:border-violet-400" />
            <button type="submit" class="px-4 py-2 rounded-xl bg-violet-500 hover:bg-violet-400 text-white font-bold">Save AI Key</button>
          </form>
        </div>
      ` : ''}

      ${exState.banner ? `
        <div class="rounded-2xl px-4 py-3 border text-xs flex items-center justify-between gap-3 ${exState.banner.ok ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300' : 'bg-amber-500/10 border-amber-500/35 text-amber-200'}">
          <span class="flex items-center gap-2"><i data-lucide="${exState.banner.ok ? 'check-circle-2' : 'alert-triangle'}" class="w-4 h-4 shrink-0"></i>${escapeHtml(exState.banner.msg)}</span>
          <button data-ex-action="dismiss-banner" class="underline opacity-80 hover:opacity-100 shrink-0">Dismiss</button>
        </div>
      ` : ''}

      <!-- AI Insights Cards -->
      ${(d.insights || []).length > 0 ? `
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          ${d.insights.map((ins) => {
            const tk = ins.type === 'success' ? 'mint' : ins.type === 'warning' ? 'amber' : 'iris';
            return `
            <div class="apex-ai-tile tone-${tk}">
              <div class="apex-ai-tile-label">${escapeHtml(ins.title)}</div>
              <p class="apex-ai-tile-text mt-1">${escapeHtml(ins.text)}</p>
            </div>
          `;
          }).join('')}
        </div>
      ` : ''}

      <!-- Charts Row -->
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div class="glass-card rounded-2xl p-5 lg:col-span-2">
          <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h3 class="text-sm font-bold text-white">${selected ? `${escapeHtml(selected.exerciseName)} — Progression Trend` : 'Exercise Progression Trend'}</h3>
              <p class="text-xs text-slate-400">${selected ? `${selected.muscleGroup} · ${selected.sessions} sessions · Best ${selected.bestWeight != null ? `${selected.bestWeight} ${selected.unit || 'kg'}` : '—'}${selected.bestE1RM != null ? ` · e1RM ${selected.bestE1RM} ${selected.unit || 'kg'}` : ''}` : 'Select an exercise below or extract descriptions from Strava'}</p>
            </div>
            ${selected ? trendBadge(selected.trend) : ''}
          </div>
          ${selected && selected.history && selected.history.length > 0
            ? `<div class="relative h-64"><canvas id="ex-trend-chart"></canvas></div>`
            : `<div class="h-64 flex flex-col items-center justify-center text-xs text-slate-400 gap-2"><i data-lucide="line-chart" class="w-8 h-8 text-slate-600"></i><span>No extracted exercise trend data yet.</span></div>`}
        </div>

        <div class="glass-card rounded-2xl p-5">
          <h3 class="text-sm font-bold text-white">Muscle Group Split</h3>
          <p class="text-xs text-slate-400 mb-3">Logged set distribution</p>
          ${(d.muscleDistribution || []).length > 0
            ? `<div class="relative h-64"><canvas id="ex-muscle-chart"></canvas></div>`
            : `<div class="h-64 flex flex-col items-center justify-center text-xs text-slate-400 gap-2"><i data-lucide="pie-chart" class="w-8 h-8 text-slate-600"></i><span>No sets categorized yet.</span></div>`}
        </div>
      </div>

      <!-- Exercise Directory + Analyze Real Description Box -->
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <!-- Exercise List -->
        <div class="glass-card rounded-2xl p-5 lg:col-span-2 space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 class="text-sm font-bold text-white">Exercise List (${filtered.length})</h3>
            <div class="flex flex-wrap items-center gap-2 text-xs">
              <input id="ex-search-input" value="${escapeHtml(exState.search)}" placeholder="Search exercise..." class="px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-white placeholder-slate-500 focus:outline-none focus:border-violet-400" />
              <select id="ex-muscle-filter" class="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-slate-200 focus:outline-none">
                ${muscleGroups.map((m) => `<option value="${escapeHtml(m)}" ${exState.muscleFilter === m ? 'selected' : ''}>${escapeHtml(m)}</option>`).join('')}
              </select>
              <select id="ex-sort-select" class="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-slate-200 focus:outline-none">
                <option value="sessions" ${exState.sort === 'sessions' ? 'selected' : ''}>Most Logged</option>
                <option value="recent" ${exState.sort === 'recent' ? 'selected' : ''}>Most Recent</option>
                <option value="weight" ${exState.sort === 'weight' ? 'selected' : ''}>Heaviest</option>
                <option value="volume" ${exState.sort === 'volume' ? 'selected' : ''}>Highest Volume</option>
              </select>
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-96 overflow-y-auto pr-1">
            ${filtered.length > 0 ? filtered.map((e) => `
              <button data-ex-select="${escapeHtml(e.exerciseName)}" class="text-left rounded-xl p-3.5 border transition ${e.exerciseName === (selected && selected.exerciseName) ? 'bg-violet-500/15 border-violet-500/50' : 'bg-slate-900/80 border-slate-800 hover:border-slate-600'}">
                <div class="flex items-start justify-between gap-2">
                  <div class="font-bold text-sm text-white leading-snug">${escapeHtml(e.exerciseName)}</div>
                  ${trendBadge(e.trend)}
                </div>
                <div class="flex flex-wrap items-center gap-1.5 mt-1.5">
                  ${muscleBadge(e.muscleGroup)}
                  ${e.sources.map((s) => `<span class="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-medium">${escapeHtml(s)}</span>`).join('')}
                </div>
                <div class="grid grid-cols-3 gap-2 mt-2.5 pt-2 border-t border-slate-800/80 text-[11px]">
                  <div><span class="text-slate-400 block">Sessions</span><strong class="text-white font-mono">${e.sessions}</strong></div>
                  <div><span class="text-slate-400 block">Best</span><strong class="text-sky-300 font-mono">${e.bestWeight != null ? `${e.bestWeight}${e.unit || 'kg'}` : '—'}</strong></div>
                  <div><span class="text-slate-400 block">Volume</span><strong class="text-emerald-400 font-mono">${e.totalVolume > 0 ? e.totalVolume.toLocaleString() : '—'}</strong></div>
                </div>
              </button>
            `).join('') : `
              <div class="sm:col-span-2 py-10 text-center space-y-2">
                <i data-lucide="dumbbell" class="w-9 h-9 text-slate-600 mx-auto"></i>
                <p class="text-sm font-semibold text-slate-300">No exercises extracted yet</p>
                <p class="text-xs text-slate-400 max-w-md mx-auto">Click <strong>Extract from Strava</strong> (requires <code class="text-orange-300">activity:read_all</code> scope) or paste a real workout description on the right.</p>
              </div>
            `}
          </div>
        </div>

        <!-- Analyze Real Workout Description -->
        <div class="glass-card rounded-2xl p-5 space-y-3">
          <div>
            <h3 class="text-sm font-bold text-white flex items-center gap-1.5">
              <i data-lucide="file-text" class="w-4 h-4 text-violet-400"></i> Analyze Workout Description
            </h3>
            <p class="text-xs text-slate-400 mt-0.5">Paste a real workout log (Strava, Hevy, Strong, or notes) to extract exercises &amp; save to your logs.</p>
          </div>
          <form id="ex-paste-form" class="space-y-2.5 text-xs">
            <div class="grid grid-cols-2 gap-2">
              <input name="title" placeholder="Workout Title" class="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white focus:outline-none focus:border-violet-400" />
              <input name="date" type="date" value="${new Date().toISOString().slice(0, 10)}" class="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white focus:outline-none focus:border-violet-400" />
            </div>
            <textarea name="text" rows="7" placeholder="Paste real workout description, e.g.&#10;Barbell Bench Press: 4x8 @ 60kg&#10;Romanian Deadlift: 3x10 @ 70kg&#10;Pull-Ups: 3x8&#10;Plank: 3x60s" class="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono text-[11px] focus:outline-none focus:border-violet-400"></textarea>
            <button type="submit" class="w-full py-2.5 rounded-xl bg-violet-500 hover:bg-violet-400 text-white font-bold flex items-center justify-center gap-1.5 transition">
              <i data-lucide="sparkles" class="w-3.5 h-3.5"></i>
              <span>Extract &amp; Save Exercises</span>
            </button>
          </form>
        </div>
      </div>

      <!-- Chronological Exercise Logs Table -->
      <div class="glass-card rounded-2xl p-5 space-y-3">
        <div class="flex items-center justify-between">
          <div>
            <h3 class="text-sm font-bold text-white">Exercise Logs (${allLogs.length})</h3>
            <p class="text-xs text-slate-400">Every extracted exercise entry linked to its workout date &amp; source</p>
          </div>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-left border-collapse text-xs">
            <thead>
              <tr class="border-b border-slate-800 uppercase text-slate-400">
                <th class="py-2 pr-3">Date</th>
                <th class="py-2 pr-3">Exercise</th>
                <th class="py-2 pr-3">Muscle</th>
                <th class="py-2 pr-3">Workout</th>
                <th class="py-2 pr-3">Sets × Reps</th>
                <th class="py-2 pr-3">Weight</th>
                <th class="py-2 pr-3">e1RM</th>
                <th class="py-2 pr-3">Source</th>
                <th class="py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-800/60">
              ${allLogs.length > 0 ? allLogs.slice(0, 100).map((l) => `
                <tr class="hover:bg-slate-800/40">
                  <td class="py-2.5 pr-3 text-slate-400 whitespace-nowrap">${escapeHtml(l.date)}</td>
                  <td class="py-2.5 pr-3 font-semibold text-white">${escapeHtml(l.exerciseName)}</td>
                  <td class="py-2.5 pr-3">${muscleBadge(l.muscleGroup)}</td>
                  <td class="py-2.5 pr-3 text-slate-300 max-w-[180px] truncate">${escapeHtml(l.workoutTitle)}</td>
                  <td class="py-2.5 pr-3 font-mono text-slate-200">${l.repScheme ? `${l.sets ? `${l.sets} sets · ` : ''}${escapeHtml(l.repScheme)}` : (l.sets != null && l.reps != null ? `${l.sets} × ${l.reps}` : l.durationSec ? `${l.sets || 1} × ${l.durationSec}s` : l.sets != null ? `${l.sets} sets` : '—')}</td>
                  <td class="py-2.5 pr-3 font-mono text-sky-300">${l.weight != null ? `${l.weight} ${l.unit || 'kg'}` : '—'}</td>
                  <td class="py-2.5 pr-3 font-mono text-emerald-400">${l.e1rm != null ? `${l.e1rm} ${l.unit || 'kg'}` : '—'}</td>
                  <td class="py-2.5 pr-3"><span class="px-1.5 py-0.5 rounded text-[10px] font-semibold ${l.source === 'Strava' ? 'bg-orange-500/15 text-orange-300' : 'bg-slate-800 text-slate-300'}">${escapeHtml(l.source)}</span></td>
                  <td class="py-2.5 text-right"><button data-ex-del="${escapeHtml(l.id)}" class="p-1 text-slate-400 hover:text-rose-400" title="Delete log"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button></td>
                </tr>
              `).join('') : `<tr><td colspan="9" class="py-8 text-center text-slate-400">No exercise logs yet.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;

    if (window.lucide) lucide.createIcons();
    renderCharts(d);

    const searchEl = document.getElementById('ex-search-input');
    if (searchEl) searchEl.addEventListener('input', (e) => { exState.search = e.target.value; render(); });
    const mfEl = document.getElementById('ex-muscle-filter');
    if (mfEl) mfEl.addEventListener('change', (e) => { exState.muscleFilter = e.target.value; render(); });
    const sortEl = document.getElementById('ex-sort-select');
    if (sortEl) sortEl.addEventListener('change', (e) => { exState.sort = e.target.value; render(); });

    const pasteForm = document.getElementById('ex-paste-form');
    if (pasteForm) {
      pasteForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(pasteForm);
        const text = fd.get('text');
        if (!text || !String(text).trim()) return;
        try {
          const res = await fetch('/api/exercises/analyze-text', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              text,
              title: fd.get('title'),
              date: fd.get('date'),
              source: 'Manual',
              save: true,
              recoveryScore: getRecoveryScore(),
            }),
          });
          const json = await res.json();
          if (!res.ok || !json.success) throw new Error(json.error || 'Analysis failed');
          exState.data = json;
          if (json.extracted && json.extracted.length > 0) {
            exState.selectedExercise = json.extracted[0].exerciseName;
          }
          exState.banner = {
            ok: json.addedLogs > 0,
            msg: json.addedLogs > 0
              ? `Extracted & saved ${json.addedLogs} exercises using ${json.aiProvider}!`
              : 'No recognizable exercise names found in that text.',
          };
          if (typeof window.showToast === 'function' && json.addedLogs > 0) window.showToast(exState.banner.msg);
          render();
        } catch (err) {
          exState.banner = { ok: false, msg: err.message };
          render();
        }
      });
    }

    const aiCfgForm = document.getElementById('ex-ai-config-form');
    if (aiCfgForm) {
      aiCfgForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(aiCfgForm);
        try {
          const res = await fetch('/api/exercises/ai-config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              geminiApiKey: fd.get('geminiApiKey'),
              openaiApiKey: fd.get('openaiApiKey'),
            }),
          });
          const json = await res.json();
          if (json.success) {
            exState.showAiConfig = false;
            exState.banner = { ok: true, msg: `AI Engine updated to ${json.aiProvider}.` };
            await loadExercises();
          }
        } catch (err) {
          exState.banner = { ok: false, msg: err.message };
          render();
        }
      });
    }
  }

  function bindEvents() {
    document.addEventListener('click', async (e) => {
      const selBtn = e.target.closest('[data-ex-select]');
      if (selBtn) {
        exState.selectedExercise = selBtn.dataset.exSelect;
        render();
        return;
      }
      const actBtn = e.target.closest('[data-ex-action]');
      if (actBtn) {
        const a = actBtn.dataset.exAction;
        if (a === 'extract-strava') runStravaExtraction();
        else if (a === 'toggle-ai-cfg') { exState.showAiConfig = !exState.showAiConfig; render(); }
        else if (a === 'dismiss-banner') { exState.banner = null; render(); }
        return;
      }
      const delBtn = e.target.closest('[data-ex-del]');
      if (delBtn) {
        try {
          const res = await fetch(`/api/exercises/logs/${encodeURIComponent(delBtn.dataset.exDel)}`, { method: 'DELETE' });
          const json = await res.json();
          if (json.success) {
            exState.data = { ...exState.data, ...json };
            if (typeof window.showToast === 'function') window.showToast('Exercise log deleted');
            render();
          }
        } catch (_) {}
      }
    });
  }

  window.ExercisesModule = {
    init: bindEvents,
    renderView: loadExercises,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => window.ExercisesModule.init());
  } else {
    window.ExercisesModule.init();
  }
})();
