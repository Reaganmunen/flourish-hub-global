// src/utils/newsletterAI.js
// Writes the creative parts of each issue (edition name, subject, opening note, one-line
// teasers, a reflection question, a small practice, a sign-off) with a FREE-tier AI model, using ONLY the
// real items passed in. Links, dates, prices and images never come from the AI - the
// template fills those from the database - so it can't invent a wrong date or URL.
//
// If no key is set or the call fails, fallbackCopy() produces plain but perfectly usable
// copy, so an issue is never blocked by the AI.
//
// Providers (all have a free tier, no card needed) - set ONE key:
//   GEMINI_API_KEY=...        Google AI Studio (https://aistudio.google.com/apikey)   <- recommended
//   GROQ_API_KEY=...          Groq (https://console.groq.com/keys)
//   OPENROUTER_API_KEY=...    OpenRouter, free ":free" models (https://openrouter.ai/keys)
// Optional:
//   NEWSLETTER_AI_PROVIDER=gemini|groq|openrouter   (auto-detected from whichever key is set)
//   NEWSLETTER_AI_MODEL=...                         (override the default model for that provider)

const OPENING_STYLES = [
  'open with a short, vivid image or scene from everyday life that leads into the theme',
  'open with a gentle question that invites the reader to pause',
  'open with a one-sentence observation about the season or the week, then turn warm and personal',
  'open with a small, honest admission or reminder that makes the reader feel less alone',
  'open with a metaphor drawn from growth (gardens, roots, seasons, paths) used lightly',
];

const FALLBACK_SECTION_TITLES = {
  posts: 'Fresh reading',
  podcasts: 'Listen in',
  events: 'Come along',
  books: 'On the shelf',
};

const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

function allItems(content) {
  return (content.sections || []).flatMap((s) => s.items || []);
}

function fallbackCopy({ kind, number, content }) {
  const items = allItems(content);
  const lead = items[0];
  const blurbs = {};
  items.forEach((i) => { blurbs[i.id] = clip(i.text, 150); });
  const isSpotlight = kind === 'event_spotlight';
  return {
    edition_name: isSpotlight ? 'Save the date' : `Edition ${number}`,
    subject: isSpotlight && lead ? `Coming up: ${clip(lead.title, 60)}` : lead ? `New from FlourishHub: ${clip(lead.title, 55)}` : 'News from FlourishHub',
    preheader: isSpotlight ? 'A date worth keeping free.' : 'A short note on what is new this week.',
    opening: [
      'Thank you for being part of this community. Here is a short round-up of what is new at FlourishHub.',
    ],
    item_blurbs: blurbs,
    section_titles: FALLBACK_SECTION_TITLES,
    reflection: 'What is one small thing you could do this week that your future self would thank you for?',
    micro_practice: 'Take two minutes today to write down one thing that went well, and why.',
    closing: 'With warmth, the FlourishHub team',
    ai: false,
  };
}

function buildPrompt({ kind, number, content }) {
  const style = OPENING_STYLES[number % OPENING_STYLES.length];
  const items = allItems(content).map((i) => ({
    id: i.id,
    kind: i.kicker,
    title: i.title,
    when: i.when || undefined,
    where: i.where || undefined,
    text: clip(i.text, 400),
  }));
  const task = kind === 'event_spotlight'
    ? 'This issue spotlights ONE upcoming event or campaign. Make the reader want to save the date.'
    : 'This issue is the regular digest of what is new on the FlourishHub website.';

  const system = [
    'You write the email newsletter for FlourishHub, "The Centre for Human Flourishing" - a Kenyan-rooted coaching and personal-growth organisation led by Dr. Jackylene Wegoki Gitari (author of "Rise and Flourish", host of the podcast "The Flourishing Table").',
    'Voice: warm, grounded, hopeful, plain-spoken. Short sentences. Human, never corporate, never preachy. No hype words, no clickbait, no exclamation-mark overload (one at most), no emojis in the subject line.',
    'Use British English spelling.',
    'Hard rules: use ONLY facts present in the items provided. Never invent dates, prices, places, quotes, statistics, names, links or promises. Do not mention that you are an AI. Do not include URLs.',
    'Reply with a single JSON object and nothing else (no markdown fences).',
  ].join('\n');

  const user = `${task}
Edition number: ${number}.
Creative direction for the opening note: ${style}.

Items in this issue (JSON):
${JSON.stringify(items, null, 1)}

Return JSON with exactly these keys:
{
  "edition_name": "a short, evocative 2-4 word name for this issue's theme (e.g. 'The Slow Growth Edition'), drawn from the items' common thread",
  "subject": "email subject line, max 60 characters, specific and curiosity-inviting, no all-caps",
  "preheader": "inbox preview text, max 90 characters, adds to (does not repeat) the subject",
  "opening": ["1 to 2 short paragraphs (max 55 words each) greeting the reader and tying the issue together. Do not write a greeting like 'Dear X' - the template adds 'Hello <name>' already."],
  "item_blurbs": { "<item id>": "one or two sentences, max 28 words, a teaser that makes the reader curious, based only on that item's text" },
  "section_titles": { "posts": "...", "podcasts": "...", "events": "...", "books": "..." },
  "reflection": "one thoughtful question for the reader, connected to the issue's theme, max 30 words",
  "micro_practice": "one tiny, concrete thing to try this week, max 35 words",
  "closing": "a warm one-line sign-off, max 20 words, ending with the sender being 'the FlourishHub team'"
}
Include a blurb for every item id listed. section_titles are 2-3 word friendly headings in the same voice.`;
  return { system, user };
}

function extractJson(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('no JSON in AI reply');
  return JSON.parse(text.slice(start, end + 1));
}

/** Merge AI output over fallback so any missing/bad field still has something sensible. */
function sanitise(raw, fb, content) {
  const str = (v, max) => (typeof v === 'string' && v.trim() ? clip(v, max) : null);
  const out = { ...fb, ai: true };
  out.edition_name = str(raw.edition_name, 50) || fb.edition_name;
  out.subject = str(raw.subject, 90) || fb.subject;
  out.preheader = str(raw.preheader, 140) || fb.preheader;
  const opening = (Array.isArray(raw.opening) ? raw.opening : [raw.opening]).map((p) => str(p, 500)).filter(Boolean).slice(0, 2);
  if (opening.length) out.opening = opening;
  out.item_blurbs = { ...fb.item_blurbs };
  if (raw.item_blurbs && typeof raw.item_blurbs === 'object') {
    for (const i of allItems(content)) {
      const b = str(raw.item_blurbs[i.id], 260);
      if (b) out.item_blurbs[i.id] = b;
    }
  }
  out.section_titles = { ...fb.section_titles };
  if (raw.section_titles && typeof raw.section_titles === 'object') {
    for (const k of Object.keys(fb.section_titles)) {
      const t = str(raw.section_titles[k], 30);
      if (t) out.section_titles[k] = t;
    }
  }
  out.reflection = str(raw.reflection, 280) || fb.reflection;
  out.micro_practice = str(raw.micro_practice, 320) || fb.micro_practice;
  out.closing = str(raw.closing, 160) || fb.closing;
  return out;
}

const DEFAULT_MODELS = {
  gemini: 'gemini-2.5-flash',
  groq: 'llama-3.3-70b-versatile',
  openrouter: 'meta-llama/llama-3.3-70b-instruct:free',
};

function provider() {
  const want = String(process.env.NEWSLETTER_AI_PROVIDER || '').toLowerCase();
  const keys = { gemini: process.env.GEMINI_API_KEY, groq: process.env.GROQ_API_KEY, openrouter: process.env.OPENROUTER_API_KEY };
  if (want && keys[want]) return want;
  return Object.keys(keys).find((k) => keys[k]) || null;
}

const configured = () => !!provider();

async function postJson(url, headers, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error(`AI provider ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

/** Ask the chosen provider for the JSON text. */
async function complete(prov, { system, user }) {
  const model = process.env.NEWSLETTER_AI_MODEL || DEFAULT_MODELS[prov];
  if (prov === 'gemini') {
    const data = await postJson(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      { 'x-goog-api-key': process.env.GEMINI_API_KEY },
      {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: { temperature: 0.9, maxOutputTokens: 4000, responseMimeType: 'application/json' },
      }
    );
    const parts = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
    return parts.map((p) => p.text || '').join('');
  }
  // Groq and OpenRouter speak the same OpenAI-style chat API.
  const url = prov === 'groq' ? 'https://api.groq.com/openai/v1/chat/completions' : 'https://openrouter.ai/api/v1/chat/completions';
  const key = prov === 'groq' ? process.env.GROQ_API_KEY : process.env.OPENROUTER_API_KEY;
  const body = {
    model, temperature: 0.9, max_tokens: 2000,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
  };
  if (prov === 'groq') body.response_format = { type: 'json_object' };
  const data = await postJson(url, { authorization: `Bearer ${key}` }, body);
  return (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
}

/** Never throws. Returns the copy object (see keys above) plus `ai: true|false`. */
async function writeCopy({ kind, number, content }) {
  const fb = fallbackCopy({ kind, number, content });
  const prov = provider();
  if (!prov) return fb;
  try {
    const text = await complete(prov, buildPrompt({ kind, number, content }));
    return sanitise(extractJson(text), fb, content);
  } catch (err) {
    console.error('Newsletter AI copy failed, using fallback copy:', err.message);
    return fb;
  }
}

module.exports = { writeCopy, fallbackCopy, configured };
