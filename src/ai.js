// Reads an uploaded document with Claude and pulls out type, reference numbers and deadline dates.
const { CATEGORIES, guessCategory } = require('./categories');

const MODEL = process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5';
const MAX_AI_BYTES = 25 * 1024 * 1024; // larger files are saved without AI reading

const TOOL = {
  name: 'record_document',
  description: 'Record the key details extracted from the document.',
  input_schema: {
    type: 'object',
    properties: {
      doc_type: { type: 'string', description: 'Short document type, e.g. "Vehicle Insurance", "Fitness Certificate", "Road Permit", "Pollution Certificate", "Fire NOC", "Factory Licence", "ISO 9001 Certificate", "Rental Agreement", "AMC Contract", "Bank Guarantee".' },
      title: { type: 'string', description: 'Clear title for a file list, including the main identifier, e.g. "Vehicle Insurance - TN 18 AB 1234" or "Fire NOC - Ponneri Plant". Max 80 chars.' },
      category: { type: 'string', enum: CATEGORIES },
      subject: { type: 'string', description: 'What/who the document covers: vehicle registration number, machine, premises, person or contract party. Empty if none.' },
      reference_no: { type: 'string', description: 'Policy / certificate / licence / agreement number. Empty if none.' },
      issuer: { type: 'string', description: 'Issuing company or authority, e.g. insurer name, RTO, department. Empty if none.' },
      issue_date: { type: 'string', description: 'Valid-from / issue / start date as YYYY-MM-DD, or empty.' },
      expiry_date: { type: 'string', description: 'The VALID TILL date as YYYY-MM-DD: the last date the document is valid ("valid up to", "valid till", "validity", "period of insurance ... to", "expiry", "renewal due", "agreement ends"). If a validity period is given as from-to, use the "to" date. If several, pick the one that needs action first. Empty if the document has no end of validity.' },
      deadline_label: { type: 'string', description: 'What the deadline means in 2-4 words, e.g. "Policy expiry", "Fitness valid till", "Renewal due", "Agreement ends". Empty if no deadline.' },
      other_deadlines: {
        type: 'array',
        description: 'Any other dated obligations in the document (e.g. PUC expiry printed on an insurance copy, next inspection date). Max 5.',
        items: { type: 'object', properties: { label: { type: 'string' }, date: { type: 'string', description: 'YYYY-MM-DD' } }, required: ['label', 'date'] },
      },
      summary: { type: 'string', description: 'One or two plain sentences on what the document is and any amount/coverage worth knowing. Max 300 chars.' },
    },
    required: ['doc_type', 'title', 'category', 'expiry_date', 'summary'],
  },
};

const PROMPT = `This document belongs to Bharat Steel (Chennai) Pvt. Ltd., an Indian steel company, and is being filed in its internal document register.
Read it (including scanned pages and stamps) and call record_document with the details.
Rules:
- Dates must be YYYY-MM-DD. Indian documents usually write dates as DD/MM/YYYY; convert carefully.
- expiry_date is the VALID TILL date. For insurance, use the policy end date ("to"/"expiry", often "midnight of"). For certificates, licences, permits, FC and PUC, use the "valid up to"/"valid till"/validity end date. If only a validity period is printed (e.g. "valid for 1 year from 10-03-2026"), calculate the end date.
- Never invent a date. If the document has no expiry or deadline, leave expiry_date empty.
- Use the vehicle registration number (e.g. TN 18 AB 1234) as subject for vehicle documents.`;

const isoOrNull = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) && !isNaN(Date.parse(v)) ? v.trim() : null);
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '') || null;

function normalise(input) {
  const i = input || {};
  return {
    doc_type: str(i.doc_type, 80),
    title: str(i.title, 200),
    category: CATEGORIES.includes(i.category) && i.category !== 'Other' ? i.category : guessCategory(i.doc_type, i.title, i.summary),
    subject: str(i.subject, 120),
    reference_no: str(i.reference_no, 120),
    issuer: str(i.issuer, 160),
    issue_date: isoOrNull(i.issue_date),
    expiry_date: isoOrNull(i.expiry_date),
    deadline_label: str(i.deadline_label, 60),
    other_deadlines: Array.isArray(i.other_deadlines)
      ? i.other_deadlines.map((d) => ({ label: str(d && d.label, 60), date: isoOrNull(d && d.date) })).filter((d) => d.label && d.date).slice(0, 5)
      : [],
    summary: str(i.summary, 400),
  };
}

// buffer: file bytes; contentType: application/pdf | image/jpeg | image/png
async function readDocument(buffer, contentType) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('ANTHROPIC_API_KEY is not set');
  if (buffer.length > MAX_AI_BYTES) throw new Error('File too large for automatic reading');
  const data = buffer.toString('base64');
  const fileBlock = contentType === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
    : { type: 'image', source: { type: 'base64', media_type: contentType, data } };

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 1500,
      tools: [TOOL],
      tool_choice: { type: 'tool', name: TOOL.name },
      messages: [{ role: 'user', content: [fileBlock, { type: 'text', text: PROMPT }] }],
    }),
    signal: AbortSignal.timeout(50000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`AI read failed (${res.status}): ${body?.error?.message || 'unknown error'}`);
  const call = (body.content || []).find((c) => c.type === 'tool_use' && c.name === TOOL.name);
  if (!call) throw new Error('AI did not return document details');
  return normalise(call.input);
}

module.exports = { readDocument, normalise, MODEL };
