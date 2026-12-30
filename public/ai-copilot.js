/**
 * Apex Lab + AuraSync — Global AI Copilot & Feature Briefings
 * Adds real-data AI intelligence across Overview, AuraSync, Workout Log,
 * Biomechanics, Training Plan, Athletes Roster, Strava Sync, and Session Detail.
 */
(function () {
  const aiState = {
    open: false,
    messages: [],
    provider: 'Local AI Engine',
    showKeyBox: false,
  };

  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderMarkdownLight(text) {
    return escapeHtml(text)
      .replace(/\*\*(.+?)\*\*/g, '<strong class="text-white">$1</strong>')
      .replace(/\*(.+?)\*/g, '<em class="text-slate-300">$1</em>')
      .replace(/\n/g, '<br/>');
  }

  function toneKey(tone) {
    const map = {
      emerald: 'mint',
      teal: 'mint',
      rose: 'coral',
      orange: 'coral',
      amber: 'amber',
      sky: 'cyan',
      cyan: 'cyan',
      violet: 'iris',
    };
    return map[tone] || 'iris';
  }

  function getContext() {
    return typeof window.getApexAIContext === 'function' ? window.getApexAIContext() : {};
  }

  async function renderBriefing(feature, containerId) {
    const el = document.getElementById(containerId);
    if (!el) return;
    const ctx = getContext();
    try {
      const res = await fetch('/api/ai/briefing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ feature, ...ctx }),
      });
      const json = await res.json();
      if (!json || !json.success || !Array.isArray(json.cards) || json.cards.length === 0) {
        el.innerHTML = '';
        return;
      }
      aiState.provider = json.provider || aiState.provider;
      el.innerHTML = `
        <div class="apex-ai-brief">
          <div class="apex-ai-brief-head">
            <div class="flex flex-wrap items-center gap-2.5">
              <span class="apex-ai-icon">
                <i data-lucide="sparkles" class="w-4 h-4"></i>
              </span>
              <span class="apex-ai-title">AI Insights <span class="apex-ai-dot">•</span> ${escapeHtml(feature)}</span>
              <span class="apex-ai-provider">${escapeHtml(json.provider)}</span>
            </div>
            <button data-ai-open="1" class="apex-ai-link text-xs flex items-center gap-1">
              Ask AI Coach <i data-lucide="arrow-right" class="w-3.5 h-3.5"></i>
            </button>
          </div>
          ${json.headline ? `<p class="apex-ai-headline">${escapeHtml(json.headline)}</p>` : ''}
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-${Math.min(4, json.cards.length)} gap-3.5">
            ${json.cards.map((c) => {
              const tk = toneKey(c.tone);
              return `
                <div class="apex-ai-tile tone-${tk}">
                  <div class="apex-ai-tile-label">${escapeHtml(c.label)}</div>
                  <div class="apex-ai-tile-title">${escapeHtml(c.title)}</div>
                  <p class="apex-ai-tile-text">${escapeHtml(c.text)}</p>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
      if (window.lucide) lucide.createIcons();
    } catch (_) {
      // Keep UI quiet on transient failure
    }
  }

  function renderDrawer() {
    const drawer = document.getElementById('ai-copilot-drawer');
    if (!drawer) return;
    drawer.classList.toggle('hidden', !aiState.open);
    drawer.classList.toggle('flex', aiState.open);
    if (!aiState.open) return;

    const msgBox = document.getElementById('ai-chat-messages');
    const provBadge = document.getElementById('ai-drawer-provider');
    const keyBox = document.getElementById('ai-drawer-key-box');
    if (provBadge) provBadge.textContent = aiState.provider;
    if (keyBox) keyBox.classList.toggle('hidden', !aiState.showKeyBox);

    if (msgBox) {
      if (aiState.messages.length === 0) {
        msgBox.innerHTML = `
          <div class="text-xs text-slate-400 bg-slate-900/70 border border-slate-800 rounded-xl p-3.5 space-y-1.5">
            <div class="font-semibold text-white">Hi! I’m your Apex AI Coach.</div>
            <p>I read your live <strong>Garmin</strong>, <strong>Strava</strong>, <strong>AuraSync</strong>, and <strong>extracted exercise</strong> data. Ask me anything below or pick a quick prompt.</p>
          </div>
        `;
      } else {
        msgBox.innerHTML = aiState.messages.map((m) => `
          <div class="flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}">
            <div class="max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${m.role === 'user' ? 'bg-violet-600 text-white' : 'bg-slate-900 border border-slate-800 text-slate-200'}">
              ${m.role === 'user' ? escapeHtml(m.text) : renderMarkdownLight(m.text)}
              ${m.provider ? `<div class="text-[9px] text-slate-500 mt-1.5 font-mono">${escapeHtml(m.provider)}</div>` : ''}
            </div>
          </div>
        `).join('');
        msgBox.scrollTop = msgBox.scrollHeight;
      }
    }
    if (window.lucide) lucide.createIcons();
  }

  async function sendChat(text) {
    const q = String(text || '').trim();
    if (!q) return;
    aiState.open = true;
    aiState.messages.push({ role: 'user', text: q });
    renderDrawer();
    const input = document.getElementById('ai-chat-input');
    if (input) input.value = '';

    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: q, ...getContext() }),
      });
      const json = await res.json();
      if (json && json.success) {
        aiState.provider = json.provider || aiState.provider;
        aiState.messages.push({ role: 'assistant', text: json.reply, provider: json.provider });
      } else {
        aiState.messages.push({ role: 'assistant', text: json.error || 'Could not generate response.' });
      }
    } catch (err) {
      aiState.messages.push({ role: 'assistant', text: `Error: ${err.message}` });
    }
    renderDrawer();
  }

  async function generatePlan() {
    const btn = document.getElementById('ai-generate-plan-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Generating...'; }
    try {
      const res = await fetch('/api/ai/generate-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(getContext()),
      });
      const json = await res.json();
      if (!json.success || !Array.isArray(json.plan)) throw new Error(json.error || 'Failed to generate plan');
      if (typeof window.applyAIWeeklyPlan === 'function') {
        window.applyAIWeeklyPlan(json.plan, json.summary, json.provider);
      }
    } catch (err) {
      if (typeof window.showToast === 'function') window.showToast(`AI Plan error: ${err.message}`, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '<i data-lucide="sparkles" class="w-3.5 h-3.5"></i><span>Generate AI Week</span>';
        if (window.lucide) lucide.createIcons();
      }
    }
  }

  async function analyzeSession(session) {
    const out = document.getElementById('session-ai-analysis');
    if (!out || !session) return;
    out.classList.remove('hidden');
    out.innerHTML = '<div class="text-xs text-violet-300 flex items-center gap-2"><i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i> Analyzing workout with AI...</div>';
    if (window.lucide) lucide.createIcons();
    try {
      const res = await fetch('/api/ai/analyze-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session, ...getContext() }),
      });
      const json = await res.json();
      if (!json.success) throw new Error(json.error || 'Analysis failed');
      out.innerHTML = `
        <div class="flex items-center justify-between mb-1.5">
          <span class="text-[10px] font-bold uppercase tracking-wider text-violet-300">AI Workout Analysis</span>
          <span class="text-[10px] font-mono text-slate-400">${escapeHtml(json.provider)}</span>
        </div>
        <div class="text-xs text-slate-200 leading-relaxed">${renderMarkdownLight(json.text)}</div>
      `;
    } catch (err) {
      out.innerHTML = `<span class="text-xs text-rose-300">Analysis failed: ${escapeHtml(err.message)}</span>`;
    }
  }

  function bindEvents() {
    document.addEventListener('click', (e) => {
      if (e.target.closest('[data-ai-open]')) {
        aiState.open = true;
        renderDrawer();
        return;
      }
      if (e.target.closest('[data-ai-close]')) {
        aiState.open = false;
        renderDrawer();
        return;
      }
      const promptBtn = e.target.closest('[data-ai-prompt]');
      if (promptBtn) {
        sendChat(promptBtn.dataset.aiPrompt);
        return;
      }
      if (e.target.closest('[data-ai-toggle-key]')) {
        aiState.showKeyBox = !aiState.showKeyBox;
        renderDrawer();
        return;
      }
      if (e.target.closest('#ai-generate-plan-btn')) {
        generatePlan();
        return;
      }
      const sesBtn = e.target.closest('[data-ai-analyze-session]');
      if (sesBtn && typeof window.getInspectedSession === 'function') {
        analyzeSession(window.getInspectedSession());
      }
    });

    const chatForm = document.getElementById('ai-chat-form');
    if (chatForm) {
      chatForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const input = document.getElementById('ai-chat-input');
        sendChat(input ? input.value : '');
      });
    }

    const keyForm = document.getElementById('ai-drawer-key-form');
    if (keyForm) {
      keyForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(keyForm);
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
          aiState.provider = json.aiProvider;
          aiState.showKeyBox = false;
          if (typeof window.showToast === 'function') window.showToast(`AI Engine updated to ${json.aiProvider}`);
          renderDrawer();
        }
      });
    }
  }

  window.ApexAI = {
    init: bindEvents,
    renderBriefing,
    openChat: () => { aiState.open = true; renderDrawer(); },
    ask: sendChat,
    generatePlan,
    analyzeSession,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => window.ApexAI.init());
  } else {
    window.ApexAI.init();
  }
})();
