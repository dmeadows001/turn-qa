// pages/api/turns/[id]/needs-fix.js
import { supabaseAdmin as _admin } from '@/lib/supabaseAdmin';
import { requireActiveSubscription } from '@/lib/requireActiveSubscription';
import { sendSmsMinimal } from '@/lib/sms';
const supa = typeof _admin === 'function' ? _admin() : _admin;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function authorizeManagerForTurn(turnId, managerId) {
  const { data: turn, error: turnErr } = await supa
    .from('turns')
    .select('id, property_id')
    .eq('id', turnId)
    .maybeSingle();

  if (turnErr) {
    return { ok: false, error: turnErr.message || 'Turn lookup failed' };
  }

  if (!turn) {
    return { ok: false, error: 'Turn not found' };
  }

  const { data: property, error: propErr } = await supa
    .from('properties')
    .select('id')
    .eq('id', turn.property_id)
    .eq('manager_id', managerId)
    .maybeSingle();

  if (propErr) {
    return { ok: false, error: propErr.message || 'Property lookup failed' };
  }

  if (!property) {
    return { ok: false, error: 'Not authorized (turn)' };
  }

  return { ok: true, turn };
}

function normalizeNotePayload(note) {
  const raw = note;

  if (raw && typeof raw === 'object') {
    const original = String(raw.original ?? '').trim();
    const translated = String(raw.translated ?? '').trim();
    const sent = String(raw.sent ?? (translated || original || '')).trim();

    const original_lang = String(raw.original_lang ?? raw.originalLang ?? '').trim() || null;
    const translated_lang = String(raw.translated_lang ?? raw.translatedLang ?? '').trim() || null;
    const sent_lang = String(raw.sent_lang ?? raw.sentLang ?? '').trim() || null;

    const legacy = sent || original || translated || '';

    return {
      legacy_note: legacy,
      manager_note_original: original || null,
      manager_note_original_lang: original_lang,
      manager_note_translated: translated || null,
      manager_note_translated_lang: translated_lang,
      manager_note_sent: sent || null,
      manager_note_sent_lang: sent_lang,

      // for qa_findings naming
      note_original: original || null,
      note_original_lang: original_lang,
      note_translated: translated || null,
      note_translated_lang: translated_lang,
      note_sent: sent || null,
      note_sent_lang: sent_lang,
    };
  }

  const s = String(raw ?? '').trim();
  return {
    legacy_note: s,
    manager_note_original: s || null,
    manager_note_original_lang: null,
    manager_note_translated: null,
    manager_note_translated_lang: null,
    manager_note_sent: s || null,
    manager_note_sent_lang: null,

    note_original: s || null,
    note_original_lang: null,
    note_translated: null,
    note_translated_lang: null,
    note_sent: s || null,
    note_sent_lang: null,
  };
}

function buildNormFromRow(row) {
  // If note is already an object, use existing behavior
  if (row?.note && typeof row.note === 'object') {
    return normalizeNotePayload(row.note);
  }

  // If bilingual fields are present at top-level, map them into the object shape
  const hasBilingual =
    row?.note_original != null ||
    row?.note_translated != null ||
    row?.note_original_lang != null ||
    row?.note_translated_lang != null ||
    row?.note_sent != null ||
    row?.note_sent_lang != null;

  if (hasBilingual) {
    const original = String(row?.note_original ?? '').trim();
    const translated = String(row?.note_translated ?? '').trim();

    // What cleaner sees (preferred): note_sent, else note (legacy), else translated/original
    const sent = String(
      row?.note_sent ??
      row?.note ??
      (translated || original || '')
    ).trim();

    const original_lang = String(row?.note_original_lang ?? '').trim() || null;
    const translated_lang = String(row?.note_translated_lang ?? '').trim() || null;
    const sent_lang = String(row?.note_sent_lang ?? '').trim() || null;

    return normalizeNotePayload({
      original,
      translated,
      sent,
      original_lang,
      translated_lang,
      sent_lang,
    });
  }

  // Fallback: treat note as legacy string
  return normalizeNotePayload(row?.note);
}

function normalizeE164(input) {
  const s = String(input ?? '').trim();
  if (!s) return '';
  // allow spaces/dashes/parentheses and strip them, but keep leading +
  const cleaned = s.startsWith('+')
    ? '+' + s.slice(1).replace(/[^\d]/g, '')
    : s.replace(/[^\d]/g, '');
  return cleaned;
}

function isLikelyE164(input) {
  const s = String(input ?? '').trim();
  // must start with + and be 8-15 digits total after +
  return /^\+\d{8,15}$/.test(s);
}

function rpcNote(norm) {
  return { note: norm.legacy_note, original: norm.note_original,
    original_lang: norm.note_original_lang, translated: norm.note_translated,
    translated_lang: norm.note_translated_lang, sent: norm.note_sent,
    sent_lang: norm.note_sent_lang };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST']);
    return res.status(405).json({ error: 'Method not allowed' });
  }
  try {
    const turnId = String(req.query.id || '').trim();
    if (!uuid.test(turnId)) return res.status(400).json({ error: 'Invalid turn id' });
    const access = await requireActiveSubscription(req, res);
    if (!access.ok) return;
    const { data: manager, error: managerErr } = await supa.from('managers')
      .select('id').eq('user_id', access.user.id).maybeSingle();
    if (managerErr) throw managerErr;
    if (!manager) return res.status(403).json({ error: 'Not authorized (manager only)' });
    const authz = await authorizeManagerForTurn(turnId, manager.id);
    if (!authz.ok) return res.status(403).json({ error: 'Not authorized (turn)' });
    let b = req.body || {};
    if (typeof b === 'string') {
      try { b = JSON.parse(b); } catch { return res.status(400).json({ error: 'Invalid JSON' }); }
    }
    if (!b || typeof b !== 'object' || Array.isArray(b)) return res.status(400).json({ error: 'Invalid request body' });
    const summary = normalizeNotePayload(b.summary ?? b.overall_note ?? '');
    const notify = Boolean(b.send_sms ?? b.notify ?? true);
    const rows = Array.isArray(b.notes) ? b.notes.map(n => ({
      photo_id: n?.photo_id ?? n?.photoId ?? null, path: String(n?.path || ''), norm: buildNormFromRow(n)
    })) : Array.isArray(b.photos) ? b.photos.map(n => ({
      photo_id: n?.id ?? null, path: String(n?.path || ''), norm: buildNormFromRow(n)
    })) : [];
    if (!rows.length) return res.status(400).json({ error: 'Select at least one photo' });
    const { data: photos, error: photoErr } = await supa.from('turn_photos')
      .select('id,path,storage_path,is_fix').eq('turn_id', turnId);
    if (photoErr) throw photoErr;
    const items = [];
    const seen = new Set();
    for (const row of rows) {
      const matches = (photos || []).filter(p => row.photo_id
        ? String(p.id) === String(row.photo_id)
        : row.path && (p.path === row.path || p.storage_path === row.path));
      if (matches.length !== 1 || matches[0].is_fix !== false)
        return res.status(409).json({ error: 'Select a valid original photo from this turn' });
      const photo = matches[0];
      if (seen.has(photo.id)) return res.status(409).json({ error: 'A photo was selected more than once' });
      seen.add(photo.id);
      if (!row.norm.legacy_note) return res.status(400).json({ error: 'Provide a note for each newly flagged photo' });
      items.push({ photo_id: photo.id, ...rpcNote(row.norm) });
    }
    const { data: saved, error: rpcErr } = await supa.rpc('request_turn_corrections', {
      p_turn_id: turnId, p_manager_id: manager.id, p_summary: rpcNote(summary), p_items: items
    });
    if (rpcErr) {
      const code = String(rpcErr.message || '').trim();
      const errors = {
        TURN_NOT_FOUND: [404, 'Turn not found'], PROPERTY_ACCESS_DENIED: [403, 'Not authorized (turn)'],
        TURN_NOT_SUBMITTED: [409, 'Only submitted turns can be reviewed'],
        INVALID_CORRECTION_ITEMS: [400, 'Invalid correction items'], NO_PHOTOS_SELECTED: [400, 'Select at least one photo'],
        PHOTO_ID_REQUIRED: [400, 'Photo ID required'], DUPLICATE_PHOTO: [409, 'A photo was selected more than once'],
        PHOTO_NOT_IN_TURN: [409, 'Select a valid original photo from this turn'], ORIGINAL_PHOTO_REQUIRED: [409, 'Select an original photo'],
        CORRECTION_ALREADY_EXISTS: [409, 'This photo already has a correction task. Review its existing correction instead.'],
        CORRECTION_NOTE_REQUIRED: [400, 'Provide a note for each newly flagged photo'], PHOTO_PATH_REQUIRED: [409, 'Selected photo has no storage path']
      };
      if (Object.prototype.hasOwnProperty.call(errors, code)) return res.status(errors[code][0]).json({ error: errors[code][1], code });
      if (rpcErr.code === '23505') return res.status(409).json({ error: 'A correction already exists' });
      throw rpcErr;
    }
    if (!saved?.ok) throw new Error('Unexpected correction RPC response');
    let warn = null;
    if (notify && process.env.DISABLE_SMS !== '1') {
      try {
        const { data: turn, error: turnErr } = await supa.from('turns')
          .select('cleaner_id,properties(name)').eq('id', turnId).maybeSingle();
        if (turnErr) throw turnErr;
        if (!turn?.cleaner_id) warn = 'No turnover cleaner; SMS skipped';
        else {
          const { data: cleaner, error: cleanerErr } = await supa.from('cleaners')
            .select('phone,sms_consent,phone_verified_at,sms_opt_out_at').eq('id', turn.cleaner_id).maybeSingle();
          if (cleanerErr) throw cleanerErr;
          const phone = normalizeE164(cleaner?.phone);
          if (!cleaner || cleaner.sms_consent !== true || !cleaner.phone_verified_at || cleaner.sms_opt_out_at || !isLikelyE164(phone)) {
            warn = 'Cleaner not eligible for SMS; SMS skipped';
          } else {
            const base = (process.env.APP_BASE_URL || process.env.NEXT_PUBLIC_APP_BASE_URL || process.env.NEXT_PUBLIC_SITE_URL || 'https://www.turnqa.com').replace(/\/+$/, '');
            const link = `${base}/turns/${encodeURIComponent(turnId)}/capture?tab=needs-fix`;
            const propertyName = turn.properties?.name;
            const body = `TurnQA: Updates needed${propertyName ? ` at ${propertyName}` : ''}.\n` +
              (summary.legacy_note ? `Note: ${summary.legacy_note}\n` : '') +
              `${saved.flagged} item(s) marked.\nResume here: ${link}\nReply STOP to opt out, HELP for help.`;
            await sendSmsMinimal({ to: phone, body });
          }
        }
      } catch (err) {
        console.warn('[needs-fix] review saved; notification failed', err?.message || err);
        warn = 'Review saved; SMS notification failed';
      }
    }
    return res.status(200).json({ ok: true, flagged: saved.flagged,
      findings_tried_to_insert: items.length, findings_inserted: saved.findings_inserted,
      findings_insert_error: null, review_round: saved.review_round,
      summary_used: Boolean(summary.legacy_note), warn });
  } catch (err) {
    console.error('[needs-fix] request failed', err?.message || err);
    return res.status(500).json({ error: 'Could not save correction request' });
  }
}
