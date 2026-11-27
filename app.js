/* ============================================================
   AirGuard – Clean Air Assistant  |  app.js
   GenAI-powered with Google Gemini API
   ============================================================ */

'use strict';

// ============================================================
// STATE
// ============================================================
// API key is stored in localStorage only — never hardcoded in source.
// On first load the setup form asks the user to paste it once; it is
// then persisted locally and auto-filled on every subsequent visit.
const GEMINI_API_KEY = localStorage.getItem('airguard_key') || '';

const state = {
  profile: null,
  apiKey: GEMINI_API_KEY,
  aqiData: null,
  iaqAnswers: { purifier: 'no', cooking: 'no', plants: 'no', windows: 'no', voc: 'no' },
  chatHistory: [],
  impactPoints: 0,
  impactCO2: 0,
};

// ============================================================
// GEMINI API
// ============================================================
async function callGemini(prompt, systemInstruction = '') {
  if (!state.apiKey) {
    throw new Error('No API key set. Please add your Gemini API key in setup.');
  }
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${state.apiKey}`;

  const body = {
    system_instruction: systemInstruction
      ? { parts: [{ text: systemInstruction }] }
      : undefined,
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0.75, maxOutputTokens: 1500 },
  };

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `API error ${res.status}`);
  }
  const data = await res.json();
  return data.candidates?.[0]?.content?.parts?.[0]?.text || '(No response)';
}

async function callGeminiChat(messages) {
  if (!state.apiKey) throw new Error('No API key set.');
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${state.apiKey}`;

  const systemText = buildSystemPrompt();
  const body = {
    system_instruction: { parts: [{ text: systemText }] },
    contents: messages,
    generationConfig: { temperature: 0.7, maxOutputTokens: 1800 },
  };

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `API error ${res.status}`);
  }
  const data = await res.json();
  return data.candidates?.[0]?.content?.parts?.[0]?.text || '(No response)';
}

function buildSystemPrompt() {
  const p = state.profile || {};
  return `You are AirGuard, a compassionate and expert AI assistant helping families navigate severe winter smog and urban air pollution. 

User profile:
- City/Location: ${p.city || 'Unknown'}
- Household size: ${p.familySize || 'Unknown'}
- Living situation: ${p.living || 'Unknown'}
- Primary transport: ${p.transport || 'Unknown'}
- Vulnerable members: ${p.vulnerable ? p.vulnerable.join(', ') : 'None'}
- Current AQI: ${state.aqiData?.aqi ?? 'Unknown'}

Your communication style:
- Be warm, empathetic, and practical – not alarmist
- Give SPECIFIC, actionable advice tailored to the user's profile
- Always quantify health impact when possible (e.g., "reduces PM2.5 by 60%")
- Explain the WHY behind each recommendation in simple terms
- Mention local context when relevant to ${p.city || 'their city'}
- Use a mix of immediate actions (today) and longer-term changes
- Format responses with clear sections using **bold**, bullet points, and emoji for readability
- Keep responses focused and scannable – not walls of text`;
}

// ============================================================
// OPEN-METEO AIR QUALITY (Free, no key needed)
// ============================================================
async function fetchAirQuality(city) {
  try {
    // Step 1: Geocode city
    const geoRes = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`
    );
    const geoData = await geoRes.json();
    if (!geoData.results?.length) throw new Error('City not found');
    const { latitude, longitude, name, country } = geoData.results[0];

    // Step 2: Get air quality
    const aqRes = await fetch(
      `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${latitude}&longitude=${longitude}&current=pm10,pm2_5,carbon_monoxide,nitrogen_dioxide,ozone,european_aqi&hourly=pm2_5,european_aqi&forecast_days=1&timezone=auto`
    );
    const aqData = await aqRes.json();
    const c = aqData.current;
    const aqi = c.european_aqi ?? 50;

    return {
      city: `${name}, ${country}`,
      lat: latitude,
      lon: longitude,
      aqi: Math.round(aqi),
      pm25: c.pm2_5?.toFixed(1) ?? '--',
      pm10: c.pm10?.toFixed(1) ?? '--',
      no2: c.nitrogen_dioxide?.toFixed(1) ?? '--',
      o3: c.ozone?.toFixed(1) ?? '--',
      co: c.carbon_monoxide?.toFixed(0) ?? '--',
      updatedAt: new Date().toLocaleTimeString(),
    };
  } catch (e) {
    console.error('AQI fetch error:', e);
    return null;
  }
}

function getAqiCategory(aqi) {
  if (aqi <= 20) return { label: 'Good', cls: 'aqi-good', color: '#3fb950', advice: 'Air quality is excellent. Great day for outdoor activities!' };
  if (aqi <= 40) return { label: 'Fair', cls: 'aqi-moderate', color: '#8bc34a', advice: 'Air quality is fair. Sensitive individuals should limit prolonged outdoor exertion.' };
  if (aqi <= 60) return { label: 'Moderate', cls: 'aqi-moderate', color: '#e3b341', advice: 'Moderate air quality. Consider reducing outdoor exercise duration.' };
  if (aqi <= 80) return { label: 'Poor', cls: 'aqi-sensitive', color: '#f0883e', advice: 'Air quality is poor. Vulnerable groups should stay indoors. Everyone reduce outdoor activity.' };
  if (aqi <= 100) return { label: 'Very Poor', cls: 'aqi-unhealthy', color: '#f85149', advice: 'Very poor air quality. Avoid outdoor activities. Run air purifiers indoors.' };
  return { label: 'Extremely Poor', cls: 'aqi-hazardous', color: '#bc8cff', advice: '🚨 Hazardous air quality. Stay indoors. Seal windows. Wear N95 if going out.' };
}

// ============================================================
// RENDER AQI
// ============================================================
function renderAQI(data) {
  if (!data) {
    document.getElementById('aqi-status').textContent = 'Could not load air quality data. Check your internet connection.';
    return;
  }
  state.aqiData = data;
  const cat = getAqiCategory(data.aqi);

  document.getElementById('aqi-number').textContent = data.aqi;
  document.getElementById('aqi-city-name').textContent = data.city;
  document.getElementById('aqi-status').textContent = `${cat.label} · ${cat.advice}`;
  document.getElementById('aqi-status').style.color = cat.color;
  document.getElementById('aqi-updated').textContent = `Updated: ${data.updatedAt}`;

  const ring = document.getElementById('aqi-ring');
  ring.className = 'aqi-ring ' + cat.cls;

  // Alert banner
  const banner = document.getElementById('alert-banner');
  if (data.aqi > 60) {
    banner.classList.remove('hidden');
    document.getElementById('alert-text').textContent =
      `⚠️ AQI ${data.aqi} (${cat.label}) in ${data.city}. ${cat.advice}`;
  }

  // Pollutant cards
  const pc = document.getElementById('pollutant-cards');
  pc.innerHTML = [
    { name: 'PM2.5', value: data.pm25, unit: 'μg/m³' },
    { name: 'PM10', value: data.pm10, unit: 'μg/m³' },
    { name: 'NO₂', value: data.no2, unit: 'μg/m³' },
    { name: 'O₃', value: data.o3, unit: 'μg/m³' },
  ].map(p => `
    <div class="pollutant-card">
      <div class="pollutant-name">${p.name}</div>
      <div class="pollutant-value">${p.value}</div>
      <div class="pollutant-unit">${p.unit}</div>
    </div>
  `).join('');

  // Forecast skeleton → simple text
  document.getElementById('forecast-content').innerHTML = `
    <p style="color:var(--text2);font-size:0.875rem;">
      📍 <strong>${data.city}</strong><br>
      Today's AQI: <strong style="color:${cat.color}">${data.aqi} – ${cat.label}</strong><br>
      PM2.5: ${data.pm25} μg/m³ &nbsp;|&nbsp; PM10: ${data.pm10} μg/m³<br>
      <small style="color:var(--text2)">Source: Open-Meteo Air Quality API</small>
    </p>
  `;
}

// ============================================================
// MARKDOWN → HTML  (lightweight)
// ============================================================
function mdToHtml(text) {
  return text
    .replace(/^### (.+)/gm, '<h3>$1</h3>')
    .replace(/^## (.+)/gm, '<h2>$1</h2>')
    .replace(/^# (.+)/gm, '<h1>$1</h1>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/^- (.+)/gm, '<li>$1</li>')
    .replace(/(<li>.*<\/li>\n?)+/g, m => `<ul>${m}</ul>`)
    .replace(/^\d+\. (.+)/gm, '<li>$1</li>')
    .replace(/\n\n/g, '</p><p>')
    .replace(/^([^<\n].+)$/gm, (m, p) => p.startsWith('<') ? m : `<p>${m}</p>`)
    .replace(/<p><\/p>/g, '');
}

// ============================================================
// TOAST
// ============================================================
function toast(msg, type = 'info', duration = 4000) {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  document.getElementById('toast-container').appendChild(el);
  setTimeout(() => el.remove(), duration);
}

// ============================================================
// SETUP FORM
// ============================================================
function initSetupForm() {
  // Chip single-select groups
  document.querySelectorAll('.chip-group').forEach(group => {
    group.querySelectorAll('.chip').forEach(chip => {
      chip.addEventListener('click', () => {
        // Allow multi-select only for vulnerable group
        if (group.id === 'vulnerable-chips') {
          chip.classList.toggle('selected');
        } else {
          group.querySelectorAll('.chip').forEach(c => c.classList.remove('selected'));
          chip.classList.add('selected');
        }
      });
    });
  });

  document.getElementById('setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const city = document.getElementById('city-input').value.trim();
    if (!city) return;

    const living = document.querySelector('#living-chips .chip.selected')?.dataset.val || 'apartment';
    const transport = document.querySelector('#transport-chips .chip.selected')?.dataset.val || 'car-diesel';
    const vulnerable = [...document.querySelectorAll('#vulnerable-chips .chip.selected')].map(c => c.dataset.val);
    const familySize = document.getElementById('family-size').value;
    const apiKey = document.getElementById('api-key').value.trim() || GEMINI_API_KEY;

    state.profile = { city, living, transport, vulnerable, familySize };
    state.apiKey = apiKey;
    localStorage.setItem('airguard_key', apiKey);

    document.getElementById('setup-modal').classList.add('hidden');
    document.getElementById('app').classList.remove('hidden');

    toast(`Welcome! Loading air quality for ${city}...`, 'info');
    const aqData = await fetchAirQuality(city);
    renderAQI(aqData);
    updateQuickActionsForAQI(aqData);
  });

  // Pre-fill embedded key (or any previously saved key)
  const savedKey = localStorage.getItem('airguard_key') || GEMINI_API_KEY;
  document.getElementById('api-key').value = savedKey;
}

// ============================================================
// TAB NAVIGATION
// ============================================================
function initTabs() {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-content').forEach(c => c.classList.add('hidden'));
      btn.classList.add('active');
      document.getElementById(`tab-${tab}`).classList.remove('hidden');
    });
  });
}

// ============================================================
// UPDATE QUICK ACTIONS BY AQI
// ============================================================
function updateQuickActionsForAQI(data) {
  if (!data) return;
  const cat = getAqiCategory(data.aqi);
  if (data.aqi <= 40) {
    document.getElementById('quick-actions').innerHTML = `
      <li class="action-item"><span class="action-icon">🌳</span>
        <div><strong>Open windows for ventilation</strong><small>Air quality is good – let fresh air in</small></div></li>
      <li class="action-item"><span class="action-icon">🏃</span>
        <div><strong>Outdoor exercise is fine today</strong><small>Enjoy parks and outdoor spaces</small></div></li>
      <li class="action-item"><span class="action-icon">🌱</span>
        <div><strong>Water your indoor plants</strong><small>They're doing great air purification work</small></div></li>
    `;
  } else if (data.aqi > 80) {
    document.getElementById('quick-actions').innerHTML = `
      <li class="action-item"><span class="action-icon">🔒</span>
        <div><strong>Seal all windows & doors</strong><small>AQI ${data.aqi} – outdoor air is hazardous</small></div></li>
      <li class="action-item"><span class="action-icon">💨</span>
        <div><strong>Run all air purifiers on HIGH</strong><small>Critical day – max filtration needed</small></div></li>
      <li class="action-item"><span class="action-icon">🏥</span>
        <div><strong>Check on vulnerable family members</strong><small>Elderly, children, and respiratory patients most at risk</small></div></li>
    `;
  }
}

// ============================================================
// DASHBOARD – AI INSIGHT
// ============================================================
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('gen-insight-btn').addEventListener('click', async () => {
    if (!state.apiKey) { toast('Please add your Gemini API key to use AI features', 'error'); return; }
    const btn = document.getElementById('gen-insight-btn');
    const loading = document.getElementById('insight-loading');
    const output = document.getElementById('insight-text');

    btn.disabled = true;
    loading.classList.remove('hidden');
    output.innerHTML = '';

    try {
      const aqi = state.aqiData?.aqi ?? 'unknown';
      const p = state.profile || {};
      const prompt = `Generate a concise, helpful "Air Quality Insight of the Day" for a family in ${p.city || 'their city'} 
      where the current AQI is ${aqi}. 
      Their household: ${p.familySize} people, living in a ${p.living}, primary transport: ${p.transport}.
      ${p.vulnerable?.length ? `Vulnerable members: ${p.vulnerable.join(', ')}.` : ''}
      
      Include: 1) What today's AQI means for them specifically, 2) The #1 most impactful action they should take RIGHT NOW, 
      3) One surprising fact about air pollution relevant to their situation. 
      Keep it to 150-200 words, warm and actionable. Use emoji sparingly.`;

      const response = await callGemini(prompt, buildSystemPrompt());
      output.innerHTML = mdToHtml(response);
      btn.textContent = '🔄 Refresh Insight';
    } catch (err) {
      output.innerHTML = `<span style="color:var(--danger)">Error: ${err.message}</span>`;
    } finally {
      btn.disabled = false;
      loading.classList.add('hidden');
    }
  });

  // Refresh AQI
  document.getElementById('refresh-aqi').addEventListener('click', async () => {
    if (!state.profile) return;
    toast('Refreshing air quality data...', 'info', 2000);
    const data = await fetchAirQuality(state.profile.city);
    renderAQI(data);
  });
});

// ============================================================
// ROUTINES – Filter & AI Generate
// ============================================================
document.addEventListener('DOMContentLoaded', () => {
  // Filter buttons
  document.querySelectorAll('.filter-btn[data-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const filter = btn.dataset.filter;
      document.querySelectorAll('.routine-card').forEach(card => {
        card.style.display = (filter === 'all' || card.dataset.time === filter) ? '' : 'none';
      });
    });
  });

  // AI generate routine
  document.getElementById('gen-routines-btn').addEventListener('click', async () => {
    if (!state.apiKey) { toast('Please add your Gemini API key to use AI features', 'error'); return; }
    const loading = document.getElementById('routine-loading');
    loading.classList.remove('hidden');

    try {
      const p = state.profile || {};
      const aqi = state.aqiData?.aqi ?? '75';
      const prompt = `Create a personalised low-emission daily routine for a family in ${p.city}.
      Profile: ${p.familySize} people, ${p.living}, transport: ${p.transport}.
      ${p.vulnerable?.length ? `Vulnerable members: ${p.vulnerable.join(', ')}.` : ''}
      Current AQI: ${aqi}.
      
      Generate exactly 6 routine cards across morning, commute, home, and evening categories.
      Format each card as:
      
      CARD:
      TIME: [morning|commute|home|evening]
      TITLE: [Short action title]
      DESC: [2-3 sentence explanation]
      IMPACT: [Specific % or metric impact]
      BADGE: [green|yellow|red]
      
      Make them highly specific to their transport method (${p.transport}) and location (${p.city}).
      Focus on the most impactful, achievable changes.`;

      const response = await callGemini(prompt, buildSystemPrompt());
      const cards = parseRoutineCards(response);
      if (cards.length) appendRoutineCards(cards);
      else toast('Generated! Scroll down to see your personalised routine.', 'success');
    } catch (err) {
      toast(`AI error: ${err.message}`, 'error');
    } finally {
      loading.classList.add('hidden');
    }
  });
});

function parseRoutineCards(text) {
  const cards = [];
  const blocks = text.split('CARD:').slice(1);
  for (const block of blocks) {
    const get = (key) => {
      const m = block.match(new RegExp(`${key}:\\s*(.+)`));
      return m ? m[1].trim() : '';
    };
    cards.push({
      time: get('TIME') || 'home',
      title: get('TITLE'),
      desc: get('DESC'),
      impact: get('IMPACT'),
      badge: get('BADGE') || 'green',
    });
  }
  return cards.filter(c => c.title);
}

function appendRoutineCards(cards) {
  const grid = document.getElementById('routines-grid');
  // Add AI-generated section header
  const header = document.createElement('div');
  header.style.cssText = 'grid-column:1/-1;padding:0.5rem 0;border-top:1px solid var(--border);margin-top:0.5rem;';
  header.innerHTML = '<h4 style="color:var(--accent3);font-size:0.875rem;">✨ AI-Generated for You</h4>';
  grid.appendChild(header);

  cards.forEach(card => {
    const timeLabels = { morning: '🌅 Morning', commute: '🚌 Commute', home: '🏠 At Home', evening: '🌙 Evening' };
    const el = document.createElement('div');
    el.className = 'routine-card';
    el.dataset.time = card.time;
    el.innerHTML = `
      <div class="routine-time">${timeLabels[card.time] || card.time}</div>
      <h4>${card.title}</h4>
      <p>${card.desc}</p>
      <div class="impact-badge ${card.badge}">${card.impact}</div>
    `;
    grid.appendChild(el);
  });
  toast('✨ Personalised routine added!', 'success');
}

// ============================================================
// INDOOR AIR – Quiz & AI Advice
// ============================================================
document.addEventListener('DOMContentLoaded', () => {
  // Toggle buttons
  document.querySelectorAll('.toggle-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const q = btn.dataset.q;
      const val = btn.dataset.val;
      state.iaqAnswers[q] = val;
      document.querySelectorAll(`.toggle-btn[data-q="${q}"]`).forEach(b => {
        b.className = 'toggle-btn';
        if (b.dataset.val === 'yes' && val === 'yes') b.classList.add('active-yes');
        if (b.dataset.val === 'no'  && val === 'no' ) b.classList.add('active-no');
      });
    });
  });

  document.getElementById('calc-iaq-btn').addEventListener('click', () => {
    const a = state.iaqAnswers;
    let score = 0;
    if (a.purifier === 'yes') score += 30;
    if (a.cooking  === 'yes') score += 20;
    if (a.plants   === 'yes') score += 15;
    if (a.windows  === 'yes') score += 20;
    if (a.voc      === 'yes') score += 15;

    const scoreEl = document.getElementById('iaq-score');
    scoreEl.textContent = score + '/100';
    scoreEl.style.color = score >= 70 ? 'var(--good)' : score >= 40 ? 'var(--warn)' : 'var(--danger)';
    document.querySelector('.iaq-score-sub').textContent =
      score >= 70 ? '✅ Great air quality!' : score >= 40 ? '⚠️ Room to improve' : '🚨 Needs attention';
    toast(`Your IAQ Score: ${score}/100`, score >= 60 ? 'success' : 'info');
  });

  // AI IAQ advice
  document.getElementById('iaq-ai-btn').addEventListener('click', async () => {
    if (!state.apiKey) { toast('Please add your Gemini API key', 'error'); return; }
    const query = document.getElementById('iaq-query').value.trim();
    if (!query) { toast('Please describe your situation first', 'info'); return; }

    const loading = document.getElementById('iaq-ai-loading');
    const output = document.getElementById('iaq-ai-output');
    loading.classList.remove('hidden');
    output.classList.add('hidden');

    try {
      const a = state.iaqAnswers;
      const context = `User's IAQ profile: purifier=${a.purifier}, gas/electric cooking=${a.cooking}, plants=${a.plants}, sealed windows=${a.windows}, VOC-free products=${a.voc}`;
      const response = await callGemini(
        `${context}\n\nUser question: ${query}\n\nProvide specific, actionable indoor air quality advice. Use clear headings and bullet points. Quantify improvements where possible.`,
        buildSystemPrompt()
      );
      output.innerHTML = mdToHtml(response);
      output.classList.remove('hidden');
    } catch (err) {
      output.innerHTML = `<span style="color:var(--danger)">Error: ${err.message}</span>`;
      output.classList.remove('hidden');
    } finally {
      loading.classList.add('hidden');
    }
  });
});

// ============================================================
// AI CHAT
// ============================================================
document.addEventListener('DOMContentLoaded', () => {
  const chatInput = document.getElementById('chat-input');
  const sendBtn = document.getElementById('chat-send-btn');

  sendBtn.addEventListener('click', sendChatMessage);
  chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChatMessage(); }
  });

  document.querySelectorAll('.prompt-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      chatInput.value = chip.dataset.msg;
      sendChatMessage();
    });
  });
});

async function sendChatMessage() {
  const input = document.getElementById('chat-input');
  const msg = input.value.trim();
  if (!msg) return;

  if (!state.apiKey) {
    appendChatMsg('ai', '⚠️ Please add your Gemini API key in setup to use the AI Advisor. Click "🌬️ AirGuard" to restart setup.');
    return;
  }

  input.value = '';
  appendChatMsg('user', msg);

  // Add to history
  state.chatHistory.push({ role: 'user', parts: [{ text: msg }] });

  // Show typing indicator
  const typingId = appendTypingIndicator();

  try {
    const reply = await callGeminiChat(state.chatHistory);
    state.chatHistory.push({ role: 'model', parts: [{ text: reply }] });
    removeTypingIndicator(typingId);
    appendChatMsg('ai', reply, true);
  } catch (err) {
    removeTypingIndicator(typingId);
    appendChatMsg('ai', `Sorry, I encountered an error: ${err.message}`);
  }
}

function appendChatMsg(role, text, isMarkdown = false) {
  const container = document.getElementById('chat-messages');
  const div = document.createElement('div');
  div.className = `chat-msg ${role}`;
  const isAI = role === 'ai';
  div.innerHTML = `
    <div class="chat-avatar">${isAI ? '🌬️' : '👤'}</div>
    <div class="chat-bubble">${isMarkdown ? mdToHtml(text) : escapeHtml(text)}</div>
  `;
  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
  return div;
}

function appendTypingIndicator() {
  const container = document.getElementById('chat-messages');
  const id = 'typing-' + Date.now();
  const div = document.createElement('div');
  div.className = 'chat-msg ai typing-bubble';
  div.id = id;
  div.innerHTML = `
    <div class="chat-avatar">🌬️</div>
    <div class="chat-bubble"><span class="dot"></span><span class="dot"></span><span class="dot"></span></div>
  `;
  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
  return id;
}

function removeTypingIndicator(id) {
  document.getElementById(id)?.remove();
}

function escapeHtml(str) {
  return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ============================================================
// IMPACT TRACKER
// ============================================================
document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.tracker-check').forEach(checkbox => {
    checkbox.addEventListener('change', updateImpactMetrics);
  });

  document.getElementById('impact-ai-btn').addEventListener('click', async () => {
    if (!state.apiKey) { toast('Please add your Gemini API key', 'error'); return; }

    const loading = document.getElementById('impact-ai-loading');
    const output = document.getElementById('impact-ai-output');
    loading.classList.remove('hidden');
    output.classList.add('hidden');

    const checked = [...document.querySelectorAll('.tracker-check:checked')].map(c => {
      return c.nextElementSibling.querySelector('.t-text').textContent;
    });

    try {
      const p = state.profile || {};
      const prompt = `Analyse the environmental and health impact of these actions taken this week by a family of ${p.familySize} in ${p.city}:

Actions completed:
${checked.length ? checked.map(a => `- ${a}`).join('\n') : '- No actions tracked yet'}

Total Clean Air Points: ${state.impactPoints}
CO₂ Avoided: ${state.impactCO2.toFixed(1)} kg

Please provide:
1. **Your Personal Impact** – What these specific actions achieved for your household's health
2. **Community Ripple Effect** – How these choices influence your neighbourhood and city's air quality  
3. **Health Savings** – Estimated medical cost savings or health benefits (keep it science-backed)
4. **Next Week's Challenge** – 2-3 stretch goals tailored to their profile
5. **One Inspiring Fact** – A motivating statistic about collective action on air quality

Keep it warm, specific, and motivating. 200-250 words.`;

      const response = await callGemini(prompt, buildSystemPrompt());
      output.innerHTML = mdToHtml(response);
      output.classList.remove('hidden');
    } catch (err) {
      output.innerHTML = `<span style="color:var(--danger)">Error: ${err.message}</span>`;
      output.classList.remove('hidden');
    } finally {
      loading.classList.add('hidden');
    }
  });
});

function updateImpactMetrics() {
  let points = 0, co2 = 0;
  document.querySelectorAll('.tracker-check:checked').forEach(c => {
    points += parseInt(c.dataset.points || 0);
    co2    += parseFloat(c.dataset.co2 || 0);
  });
  state.impactPoints = points;
  state.impactCO2 = co2;
  document.getElementById('metric-points').textContent = points;
  document.getElementById('metric-co2').textContent = co2.toFixed(1);

  const levels = [
    [0,  'Starter 🌱'],
    [20, 'Aware 🌿'],
    [50, 'Green 🍃'],
    [80, 'Champion 🌳'],
    [120,'Hero 🌍'],
  ];
  let level = levels[0][1];
  for (const [threshold, name] of levels) {
    if (points >= threshold) level = name;
  }
  document.getElementById('metric-level').textContent = level;
}

// ============================================================
// INIT
// ============================================================
document.addEventListener('DOMContentLoaded', () => {
  initSetupForm();
  initTabs();

  // Logo click → reset (refresh page)
  document.querySelector('.logo').addEventListener('click', () => {
    if (confirm('Return to setup?')) location.reload();
  });

  console.log('🌬️ AirGuard initialised successfully');
});
