/* ============================================================
   AirGuard – Clean Air Assistant  |  app.js
   GenAI via Vercel serverless proxy (/api/gemini)
   Real-time AQI via browser Geolocation + Open-Meteo
   ============================================================ */

'use strict';

// ============================================================
// STATE
// ============================================================
const state = {
  profile: null,
  aqiData: null,
  coords: null,           // { lat, lon } from geolocation
  iaqAnswers: { purifier: 'no', cooking: 'no', plants: 'no', windows: 'no', voc: 'no' },
  chatHistory: [],
  impactPoints: 0,
  impactCO2: 0,
};

// ============================================================
// AI PROXY  —  all calls go to /api/gemini (Vercel function)
//              which holds the key in env vars server-side
// ============================================================
async function callAI({ prompt, systemInstruction, messages, temperature, maxTokens }) {
  const res = await fetch('/api/gemini', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt, systemInstruction, messages, temperature, maxTokens }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Server error ${res.status}`);
  return data.text;
}

function buildSystemPrompt() {
  const p = state.profile || {};
  const loc = state.coords
    ? `${p.city || 'their location'} (lat ${state.coords.lat.toFixed(2)}, lon ${state.coords.lon.toFixed(2)})`
    : (p.city || 'Unknown location');
  return `You are AirGuard, a compassionate and expert AI assistant helping families navigate severe winter smog and urban air pollution.

User profile:
- Location: ${loc}
- Household size: ${p.familySize || 'Unknown'}
- Living situation: ${p.living || 'Unknown'}
- Primary transport: ${p.transport || 'Unknown'}
- Vulnerable members: ${p.vulnerable?.length ? p.vulnerable.join(', ') : 'None'}
- Current AQI: ${state.aqiData?.aqi ?? 'Unknown'}
- PM2.5: ${state.aqiData?.pm25 ?? 'Unknown'} μg/m³

Your style:
- Warm, empathetic, practical — not alarmist
- SPECIFIC and actionable, tailored to this user
- Always quantify health impact (e.g. "reduces PM2.5 by 60%")
- Explain the WHY in simple terms
- Use **bold**, bullet points, and emoji for readability
- Keep responses focused and scannable`;
}

// ============================================================
// GEOLOCATION  +  OPEN-METEO AIR QUALITY (free, no key)
// ============================================================
function getPosition(options = {}) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) reject(new Error('Geolocation not supported'));
    else navigator.geolocation.getCurrentPosition(resolve, reject, {
      timeout: 10000, maximumAge: 300000, ...options
    });
  });
}

async function reverseGeocode(lat, lon) {
  try {
    const r = await fetch(`https://geocoding-api.open-meteo.com/v1/reverse?latitude=${lat}&longitude=${lon}&count=1&language=en&format=json`);
    // Open-Meteo doesn't have a reverse endpoint, use a free one instead
    const r2 = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=json&zoom=10`, {
      headers: { 'Accept-Language': 'en', 'User-Agent': 'AirGuard/1.0' }
    });
    const d = await r2.json();
    return d?.address?.city || d?.address?.town || d?.address?.state || 'Your Location';
  } catch { return 'Your Location'; }
}

async function geocodeCity(city) {
  const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`);
  const d = await r.json();
  if (!d.results?.length) throw new Error(`City "${city}" not found`);
  const { latitude, longitude, name, country } = d.results[0];
  return { lat: latitude, lon: longitude, label: `${name}, ${country}` };
}

async function fetchAQIFromCoords(lat, lon, label) {
  const r = await fetch(
    `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}` +
    `&current=pm10,pm2_5,carbon_monoxide,nitrogen_dioxide,ozone,european_aqi&timezone=auto`
  );
  const d = await r.json();
  const c = d.current;
  return {
    city: label,
    lat, lon,
    aqi:  Math.round(c.european_aqi ?? 50),
    pm25: c.pm2_5?.toFixed(1) ?? '--',
    pm10: c.pm10?.toFixed(1) ?? '--',
    no2:  c.nitrogen_dioxide?.toFixed(1) ?? '--',
    o3:   c.ozone?.toFixed(1) ?? '--',
    co:   c.carbon_monoxide?.toFixed(0) ?? '--',
    updatedAt: new Date().toLocaleTimeString(),
  };
}

// Main entry: try geolocation first, fall back to city name
async function loadAQI(forceCity = null) {
  updateAQILoading(true);
  try {
    let lat, lon, label;
    if (!forceCity && state.coords) {
      // Already have coords
      ({ lat, lon } = state.coords);
      label = state.profile?.city || await reverseGeocode(lat, lon);
    } else if (!forceCity) {
      // Try geolocation
      try {
        const pos = await getPosition();
        lat = pos.coords.latitude;
        lon = pos.coords.longitude;
        state.coords = { lat, lon };
        label = await reverseGeocode(lat, lon);
        if (state.profile) state.profile.city = label;
        setLocationStatus(`📡 Using your exact location: ${label}`, 'green');
      } catch {
        // Fall back to city input
        const city = document.getElementById('city-input')?.value.trim() || state.profile?.city;
        if (!city) throw new Error('Please enter a city or allow location access.');
        const geo = await geocodeCity(city);
        lat = geo.lat; lon = geo.lon; label = geo.label;
        state.coords = { lat, lon };
      }
    } else {
      // Explicit city
      const geo = await geocodeCity(forceCity);
      lat = geo.lat; lon = geo.lon; label = geo.label;
      state.coords = { lat, lon };
    }

    const data = await fetchAQIFromCoords(lat, lon, label);
    renderAQI(data);
    updateQuickActionsForAQI(data);
  } catch (err) {
    document.getElementById('aqi-status').textContent = `⚠️ ${err.message}`;
    toast(err.message, 'error');
  } finally {
    updateAQILoading(false);
  }
}

function updateAQILoading(on) {
  const btn = document.getElementById('refresh-aqi');
  if (btn) btn.textContent = on ? '⏳ Loading...' : '🔄 Refresh';
}

function setLocationStatus(msg, color = '') {
  const el = document.getElementById('location-status');
  if (!el) return;
  el.textContent = msg;
  el.style.color = color === 'green' ? 'var(--accent2)' : color === 'red' ? 'var(--danger)' : '';
}

// ============================================================
// AQI RENDERING
// ============================================================
function getAqiCategory(aqi) {
  if (aqi <= 20) return { label: 'Good',           cls: 'aqi-good',          color: '#3fb950', advice: 'Air quality is excellent. Great day for outdoor activities!' };
  if (aqi <= 40) return { label: 'Fair',            cls: 'aqi-moderate',      color: '#8bc34a', advice: 'Air quality is fair. Sensitive individuals should limit prolonged outdoor exertion.' };
  if (aqi <= 60) return { label: 'Moderate',        cls: 'aqi-moderate',      color: '#e3b341', advice: 'Moderate air quality. Consider reducing outdoor exercise duration.' };
  if (aqi <= 80) return { label: 'Poor',            cls: 'aqi-sensitive',     color: '#f0883e', advice: 'Air quality is poor. Vulnerable groups should stay indoors.' };
  if (aqi <= 100) return { label: 'Very Poor',      cls: 'aqi-unhealthy',     color: '#f85149', advice: 'Very poor air quality. Avoid outdoors. Run air purifiers continuously.' };
  return { label: 'Extremely Poor', cls: 'aqi-hazardous', color: '#bc8cff', advice: '🚨 Hazardous! Stay indoors. Seal windows. Wear N95 if going out.' };
}

function renderAQI(data) {
  if (!data) return;
  state.aqiData = data;
  const cat = getAqiCategory(data.aqi);

  document.getElementById('aqi-number').textContent = data.aqi;
  document.getElementById('aqi-city-name').textContent = data.city;
  const statusEl = document.getElementById('aqi-status');
  statusEl.textContent = `${cat.label} · ${cat.advice}`;
  statusEl.style.color = cat.color;
  document.getElementById('aqi-updated').textContent = `📡 Live · Updated: ${data.updatedAt}`;
  document.getElementById('aqi-ring').className = 'aqi-ring ' + cat.cls;

  if (data.aqi > 60) {
    document.getElementById('alert-banner').classList.remove('hidden');
    document.getElementById('alert-text').textContent =
      `⚠️ AQI ${data.aqi} (${cat.label}) at your location. ${cat.advice}`;
  } else {
    document.getElementById('alert-banner').classList.add('hidden');
  }

  document.getElementById('pollutant-cards').innerHTML = [
    { name: 'PM2.5', value: data.pm25, unit: 'μg/m³' },
    { name: 'PM10',  value: data.pm10, unit: 'μg/m³' },
    { name: 'NO₂',   value: data.no2,  unit: 'μg/m³' },
    { name: 'O₃',    value: data.o3,   unit: 'μg/m³' },
  ].map(p => `
    <div class="pollutant-card">
      <div class="pollutant-name">${p.name}</div>
      <div class="pollutant-value">${p.value}</div>
      <div class="pollutant-unit">${p.unit}</div>
    </div>
  `).join('');

  document.getElementById('forecast-content').innerHTML = `
    <p style="font-size:0.875rem;line-height:1.7">
      📍 <strong>${data.city}</strong><br>
      AQI: <strong style="color:${cat.color}">${data.aqi} – ${cat.label}</strong><br>
      PM2.5: ${data.pm25} μg/m³ &nbsp;|&nbsp; PM10: ${data.pm10} μg/m³<br>
      NO₂: ${data.no2} μg/m³ &nbsp;|&nbsp; O₃: ${data.o3} μg/m³<br>
      <small style="color:var(--text2)">Source: Open-Meteo Air Quality API (live)</small>
    </p>`;
}

function updateQuickActionsForAQI(data) {
  if (!data) return;
  const list = document.getElementById('quick-actions');
  if (data.aqi <= 40) {
    list.innerHTML = `
      <li class="action-item"><span class="action-icon">🌳</span><div><strong>Open windows for ventilation</strong><small>Air quality is good – let fresh air in</small></div></li>
      <li class="action-item"><span class="action-icon">🏃</span><div><strong>Outdoor exercise is fine today</strong><small>Enjoy parks and outdoor spaces</small></div></li>
      <li class="action-item"><span class="action-icon">🌱</span><div><strong>Water your indoor plants</strong><small>They're doing great air purification work</small></div></li>`;
  } else if (data.aqi > 80) {
    list.innerHTML = `
      <li class="action-item"><span class="action-icon">🔒</span><div><strong>Seal all windows & doors</strong><small>AQI ${data.aqi} – outdoor air is hazardous</small></div></li>
      <li class="action-item"><span class="action-icon">💨</span><div><strong>Run all air purifiers on HIGH</strong><small>Critical smog day – max filtration needed</small></div></li>
      <li class="action-item"><span class="action-icon">🏥</span><div><strong>Check on vulnerable family members</strong><small>Elderly, children and respiratory patients most at risk</small></div></li>`;
  }
}

// ============================================================
// MARKDOWN → HTML
// ============================================================
function mdToHtml(text) {
  return text
    .replace(/^### (.+)/gm, '<h3>$1</h3>')
    .replace(/^## (.+)/gm,  '<h2>$1</h2>')
    .replace(/^# (.+)/gm,   '<h1>$1</h1>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g,     '<em>$1</em>')
    .replace(/`([^`]+)`/g,     '<code>$1</code>')
    .replace(/^- (.+)/gm,  '<li>$1</li>')
    .replace(/(<li>.*<\/li>\n?)+/g, m => `<ul>${m}</ul>`)
    .replace(/^\d+\. (.+)/gm, '<li>$1</li>')
    .replace(/\n\n/g, '</p><p>')
    .replace(/^([^<\n].+)$/gm, (m, p) => p.startsWith('<') ? m : `<p>${m}</p>`)
    .replace(/<p><\/p>/g, '');
}

function escapeHtml(s) {
  return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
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
  // Chip groups
  document.querySelectorAll('.chip-group').forEach(group => {
    group.querySelectorAll('.chip').forEach(chip => {
      chip.addEventListener('click', () => {
        if (group.id === 'vulnerable-chips') {
          chip.classList.toggle('selected');
        } else {
          group.querySelectorAll('.chip').forEach(c => c.classList.remove('selected'));
          chip.classList.add('selected');
        }
      });
    });
  });

  // Detect location button
  const detectBtn = document.getElementById('detect-location-btn');
  detectBtn.addEventListener('click', async () => {
    detectBtn.disabled = true;
    document.getElementById('locate-icon').textContent = '⏳';
    setLocationStatus('Requesting location access...', '');
    try {
      const pos = await getPosition();
      state.coords = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      const city = await reverseGeocode(state.coords.lat, state.coords.lon);
      document.getElementById('city-input').value = city;
      setLocationStatus(`✅ Location detected: ${city}`, 'green');
      document.getElementById('locate-icon').textContent = '✅';
    } catch (err) {
      setLocationStatus('⚠️ Location denied — please type your city instead.', 'red');
      document.getElementById('locate-icon').textContent = '📡';
    } finally {
      detectBtn.disabled = false;
    }
  });

  // Form submit
  document.getElementById('setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const city       = document.getElementById('city-input').value.trim();
    const familySize = document.getElementById('family-size').value;
    const living     = document.querySelector('#living-chips .chip.selected')?.dataset.val || 'apartment';
    const transport  = document.querySelector('#transport-chips .chip.selected')?.dataset.val || 'car-diesel';
    const vulnerable = [...document.querySelectorAll('#vulnerable-chips .chip.selected')].map(c => c.dataset.val);

    if (!city && !state.coords) {
      toast('Please enter your city or detect your location.', 'error');
      return;
    }

    state.profile = { city: city || 'Your Location', familySize, living, transport, vulnerable };

    const btn = document.getElementById('start-btn');
    btn.textContent = '⏳ Loading...';
    btn.disabled = true;

    document.getElementById('setup-modal').classList.add('hidden');
    document.getElementById('app').classList.remove('hidden');

    toast(`Welcome! Fetching real-time air quality...`, 'info');
    await loadAQI(state.coords ? null : city);

    btn.textContent = 'Start Breathing Better →';
    btn.disabled = false;
  });
}

// ============================================================
// TABS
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
// DASHBOARD — Refresh + Re-detect + AI Insight
// ============================================================
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('refresh-aqi').addEventListener('click', () => loadAQI());

  document.getElementById('reloc-aqi').addEventListener('click', async () => {
    state.coords = null;
    toast('Re-detecting location...', 'info', 2000);
    await loadAQI();
  });

  document.getElementById('gen-insight-btn').addEventListener('click', async () => {
    const btn     = document.getElementById('gen-insight-btn');
    const loading = document.getElementById('insight-loading');
    const output  = document.getElementById('insight-text');
    btn.disabled  = true;
    loading.classList.remove('hidden');
    output.innerHTML = '';
    try {
      const p = state.profile || {};
      const text = await callAI({
        systemInstruction: buildSystemPrompt(),
        prompt: `Generate a concise, helpful "Air Quality Insight of the Day" for a family at ${p.city || 'their location'} 
where the current AQI is ${state.aqiData?.aqi ?? 'unknown'} and PM2.5 is ${state.aqiData?.pm25 ?? 'unknown'} μg/m³.
Household: ${p.familySize} people, ${p.living}, transport: ${p.transport}.
${p.vulnerable?.length ? `Vulnerable members: ${p.vulnerable.join(', ')}.` : ''}

Include: 1) What today's AQI means specifically for them, 2) The #1 most impactful action RIGHT NOW, 
3) One surprising pollution fact relevant to their situation. 
150-200 words, warm and actionable. Use emoji sparingly.`,
      });
      output.innerHTML = mdToHtml(text);
      btn.textContent = '🔄 Refresh Insight';
    } catch (err) {
      output.innerHTML = `<span style="color:var(--danger)">Error: ${err.message}</span>`;
    } finally {
      btn.disabled = false;
      loading.classList.add('hidden');
    }
  });
});

// ============================================================
// ROUTINES — Filter + AI Generate
// ============================================================
document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.filter-btn[data-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const f = btn.dataset.filter;
      document.querySelectorAll('.routine-card').forEach(c => {
        c.style.display = (f === 'all' || c.dataset.time === f) ? '' : 'none';
      });
    });
  });

  document.getElementById('gen-routines-btn').addEventListener('click', async () => {
    const loading = document.getElementById('routine-loading');
    loading.classList.remove('hidden');
    try {
      const p = state.profile || {};
      const text = await callAI({
        systemInstruction: buildSystemPrompt(),
        prompt: `Create a personalised low-emission daily routine for a family in ${p.city}.
Profile: ${p.familySize} people, ${p.living}, transport: ${p.transport}.
${p.vulnerable?.length ? `Vulnerable: ${p.vulnerable.join(', ')}.` : ''}
Current AQI: ${state.aqiData?.aqi ?? 75}.

Generate exactly 6 routine cards across morning, commute, home, and evening categories.
Format each card EXACTLY as:

CARD:
TIME: [morning|commute|home|evening]
TITLE: [Short action title]
DESC: [2-3 sentence explanation]
IMPACT: [Specific % or metric impact]
BADGE: [green|yellow|red]

Make them specific to ${p.transport} transport and ${p.city} pollution patterns.`,
      });
      const cards = parseRoutineCards(text);
      if (cards.length) appendRoutineCards(cards);
    } catch (err) {
      toast(`AI error: ${err.message}`, 'error');
    } finally {
      loading.classList.add('hidden');
    }
  });
});

function parseRoutineCards(text) {
  return text.split('CARD:').slice(1).map(block => {
    const get = k => { const m = block.match(new RegExp(`${k}:\\s*(.+)`)); return m ? m[1].trim() : ''; };
    return { time: get('TIME') || 'home', title: get('TITLE'), desc: get('DESC'), impact: get('IMPACT'), badge: get('BADGE') || 'green' };
  }).filter(c => c.title);
}

function appendRoutineCards(cards) {
  const grid = document.getElementById('routines-grid');
  const hdr = document.createElement('div');
  hdr.style.cssText = 'grid-column:1/-1;padding:0.5rem 0;border-top:1px solid var(--border);margin-top:0.5rem;';
  hdr.innerHTML = '<h4 style="color:var(--accent3);font-size:0.875rem;">✨ AI-Generated for You</h4>';
  grid.appendChild(hdr);
  const times = { morning:'🌅 Morning', commute:'🚌 Commute', home:'🏠 At Home', evening:'🌙 Evening' };
  cards.forEach(c => {
    const el = document.createElement('div');
    el.className = 'routine-card'; el.dataset.time = c.time;
    el.innerHTML = `<div class="routine-time">${times[c.time] || c.time}</div><h4>${c.title}</h4><p>${c.desc}</p><div class="impact-badge ${c.badge}">${c.impact}</div>`;
    grid.appendChild(el);
  });
  toast('✨ Personalised routine added!', 'success');
}

// ============================================================
// INDOOR AIR — Quiz + AI Advice
// ============================================================
document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.toggle-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const q = btn.dataset.q, val = btn.dataset.val;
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
    const el = document.getElementById('iaq-score');
    el.textContent = score + '/100';
    el.style.color = score >= 70 ? 'var(--good)' : score >= 40 ? 'var(--warn)' : 'var(--danger)';
    document.querySelector('.iaq-score-sub').textContent =
      score >= 70 ? '✅ Great air quality!' : score >= 40 ? '⚠️ Room to improve' : '🚨 Needs attention';
    toast(`Your IAQ Score: ${score}/100`, score >= 60 ? 'success' : 'info');
  });

  document.getElementById('iaq-ai-btn').addEventListener('click', async () => {
    const query = document.getElementById('iaq-query').value.trim();
    if (!query) { toast('Please describe your situation first', 'info'); return; }
    const loading = document.getElementById('iaq-ai-loading');
    const output  = document.getElementById('iaq-ai-output');
    loading.classList.remove('hidden'); output.classList.add('hidden');
    try {
      const a = state.iaqAnswers;
      const text = await callAI({
        systemInstruction: buildSystemPrompt(),
        prompt: `IAQ profile: purifier=${a.purifier}, gas/electric cooking=${a.cooking}, plants=${a.plants}, sealed windows=${a.windows}, VOC-free products=${a.voc}\n\nUser question: ${query}\n\nProvide specific, actionable indoor air quality advice with clear headings, bullet points, and quantified improvements.`,
      });
      output.innerHTML = mdToHtml(text);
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
// CHAT
// ============================================================
document.addEventListener('DOMContentLoaded', () => {
  const input   = document.getElementById('chat-input');
  const sendBtn = document.getElementById('chat-send-btn');
  sendBtn.addEventListener('click', sendChatMessage);
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChatMessage(); } });
  document.querySelectorAll('.prompt-chip').forEach(c => {
    c.addEventListener('click', () => { input.value = c.dataset.msg; sendChatMessage(); });
  });
});

async function sendChatMessage() {
  const input = document.getElementById('chat-input');
  const msg   = input.value.trim();
  if (!msg) return;
  input.value = '';
  appendChatMsg('user', msg);
  state.chatHistory.push({ role: 'user', parts: [{ text: msg }] });
  const typingId = appendTypingIndicator();
  try {
    const reply = await callAI({ systemInstruction: buildSystemPrompt(), messages: state.chatHistory });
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
  div.innerHTML = `
    <div class="chat-avatar">${role === 'ai' ? '🌬️' : '👤'}</div>
    <div class="chat-bubble">${isMarkdown ? mdToHtml(text) : escapeHtml(text)}</div>`;
  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
}

function appendTypingIndicator() {
  const id  = 'typing-' + Date.now();
  const div = document.createElement('div');
  div.className = 'chat-msg ai typing-bubble'; div.id = id;
  div.innerHTML = `<div class="chat-avatar">🌬️</div><div class="chat-bubble"><span class="dot"></span><span class="dot"></span><span class="dot"></span></div>`;
  document.getElementById('chat-messages').appendChild(div);
  document.getElementById('chat-messages').scrollTop = 9999;
  return id;
}
function removeTypingIndicator(id) { document.getElementById(id)?.remove(); }

// ============================================================
// IMPACT TRACKER
// ============================================================
document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.tracker-check').forEach(c => c.addEventListener('change', updateImpactMetrics));

  document.getElementById('impact-ai-btn').addEventListener('click', async () => {
    const loading = document.getElementById('impact-ai-loading');
    const output  = document.getElementById('impact-ai-output');
    loading.classList.remove('hidden'); output.classList.add('hidden');
    const checked = [...document.querySelectorAll('.tracker-check:checked')]
      .map(c => c.nextElementSibling.querySelector('.t-text').textContent);
    try {
      const p = state.profile || {};
      const text = await callAI({
        systemInstruction: buildSystemPrompt(),
        prompt: `Analyse the environmental and health impact of these actions taken this week by a family of ${p.familySize} in ${p.city}:

Actions completed:
${checked.length ? checked.map(a => `- ${a}`).join('\n') : '- No actions tracked yet'}

Total Clean Air Points: ${state.impactPoints}
CO₂ Avoided: ${state.impactCO2.toFixed(1)} kg

Provide:
1. **Personal Impact** – Health outcomes for this household
2. **Community Ripple Effect** – Neighbourhood and city-level influence
3. **Health Savings** – Estimated medical cost savings (science-backed)
4. **Next Week's Challenge** – 2-3 stretch goals tailored to their profile
5. **Inspiring Fact** – Motivating statistic about collective air quality action

200-250 words. Warm and motivating.`,
      });
      output.innerHTML = mdToHtml(text);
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
  let pts = 0, co2 = 0;
  document.querySelectorAll('.tracker-check:checked').forEach(c => {
    pts += parseInt(c.dataset.points || 0);
    co2 += parseFloat(c.dataset.co2 || 0);
  });
  state.impactPoints = pts; state.impactCO2 = co2;
  document.getElementById('metric-points').textContent = pts;
  document.getElementById('metric-co2').textContent    = co2.toFixed(1);
  const levels = [[0,'Starter 🌱'],[20,'Aware 🌿'],[50,'Green 🍃'],[80,'Champion 🌳'],[120,'Hero 🌍']];
  let level = levels[0][1];
  for (const [t, n] of levels) { if (pts >= t) level = n; }
  document.getElementById('metric-level').textContent = level;
}

// ============================================================
// INIT
// ============================================================
document.addEventListener('DOMContentLoaded', () => {
  initSetupForm();
  initTabs();
  document.querySelector('.logo').addEventListener('click', () => {
    if (confirm('Return to setup?')) location.reload();
  });
  console.log('🌬️ AirGuard initialised — API via Vercel proxy, AQI via geolocation');
});
