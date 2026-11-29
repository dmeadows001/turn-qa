// pages/api/list-cleaner-turns.js
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { readCleanerSession } from '@/lib/session';

const supa = supabaseAdmin();

async function selectTurnsTolerant(cleanerId) {
  let resp = await supa
    .from('turns')
    .select(`id, status, created_at, submitted_at, approved_at,
      needs_fix_at, property_id, properties:properties ( name )`)
    .eq('cleaner_id', cleanerId)
    .order('created_at', { ascending: false })
    .limit(200);

  if (resp.error) {
    const msg = (resp.error.message || '').toLowerCase();
    const missingNeedsFix = msg.includes('column') &&
      msg.includes('needs_fix_at') && msg.includes('does not exist');
    if (!missingNeedsFix) throw resp.error;

    resp = await supa
      .from('turns')
      .select(`id, status, created_at, submitted_at, approved_at,
        property_id, manager_notes, properties:properties ( name )`)
      .eq('cleaner_id', cleanerId)
      .order('created_at', { ascending: false })
      .limit(200);
    if (resp.error) throw resp.error;
  }

  return (resp.data || []).map(r => ({
    id: r.id,
    status: r.status || '',
    created_at: r.created_at,
    submitted_at: r.submitted_at,
    approved_at: r.approved_at,
    needs_fix_at: r.needs_fix_at ?? null,
    property_id: r.property_id,
    property_name: r.properties?.name || '(unnamed)',
  }));
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  if (req.method !== 'GET') {
    res.setHeader('Allow', ['GET']);
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  try {
    const session = await readCleanerSession(req);
    if (!session?.cleaner_id || !session?.phone) {
      return res.status(401).json({ error: 'Please verify your phone number again.' });
    }

    // Confirm the signed session still matches the current cleaner account.
    const { data: cleaner, error } = await supa
      .from('cleaners')
      .select('id, phone, phone_verified_at')
      .eq('id', session.cleaner_id)
      .eq('phone', session.phone)
      .maybeSingle();
    if (error) throw error;
    if (!cleaner?.id || !cleaner.phone_verified_at) {
      return res.status(401).json({ error: 'Please verify your phone number again.' });
    }

    // Never use phone or cleaner_id supplied in the query string.
    const rows = await selectTurnsTolerant(cleaner.id);
    return res.json({ rows });
  } catch (e) {
    console.error('list-cleaner-turns error', e);
    return res.status(500).json({ error: 'Unable to load turns. Please try again.' });
  }
}
