// Vercel Serverless Function — /api/gemini.js
// Proxies all Gemini API calls so the key stays in Vercel env vars,
// never in client-side source code.

export default async function handler(req, res) {
  // CORS headers (needed when calling from browser)
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'GEMINI_API_KEY environment variable not set on server.' });
  }

  const { prompt, systemInstruction, messages, temperature = 0.75, maxTokens = 1800 } = req.body || {};

  // Build contents — support single-turn (prompt) and multi-turn (messages)
  const contents = messages
    ? messages
    : [{ role: 'user', parts: [{ text: prompt }] }];

  const body = {
    ...(systemInstruction && {
      system_instruction: { parts: [{ text: systemInstruction }] },
    }),
    contents,
    generationConfig: { temperature, maxOutputTokens: maxTokens },
  };

  try {
    const upstream = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }
    );

    const data = await upstream.json();

    if (!upstream.ok) {
      return res.status(upstream.status).json({ error: data?.error?.message || 'Gemini API error' });
    }

    const text = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
    return res.status(200).json({ text });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
