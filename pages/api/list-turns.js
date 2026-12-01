// pages/api/list-turns.js
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { requireActiveSubscription } from '@/lib/requireActiveSubscription';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', ['GET']);
    return res.status(405).json({ error: 'Method not allowed' });
  }
  try {
    const gate = await requireActiveSubscription(req, res);
    if (!gate.ok) return;
    const admin = supabaseAdmin();
    const { data: managers, error: managerError } = await admin
      .from('managers').select('id').eq('user_id', gate.user.id);
    if (managerError) throw managerError;
    const managerIds = (managers || []).map(m => m.id);
    if (!managerIds.length) return res.status(403).json({ error: 'Manager access required' });

    const { status, from, to, limit: limitParam, property_id: pid } = req.query;
    if ([status, from, to, limitParam, pid].some(v => Array.isArray(v))) {
      return res.status(400).json({ error: 'Invalid query parameters' });
    }
    if (pid !== undefined && !UUID.test(pid)) {
      return res.status(400).json({ error: 'Invalid property ID' });
    }
    if ([from, to].some(v => v && !Number.isFinite(Date.parse(v)))) {
      return res.status(400).json({ error: 'Invalid date filter' });
    }
    const requestedLimit = Number(limitParam ?? 200);
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(Math.max(Math.floor(requestedLimit), 1), 1000) : 200;

    // Scope the query to the current property owner in the same database
    // statement as the turn lookup. Do not rely on a client-supplied ID.
    let query = admin.from('turns').select(`
      id, created_at, submitted_at, approved_at, status, property_id,
      properties!inner(name, manager_id)
    `).in('properties.manager_id', managerIds)
      .order('created_at', { ascending: false }).limit(limit);
    if (pid) query = query.eq('property_id', pid);
    if (status) query = query.eq('status', status);
    if (from) query = query.gte('created_at', from);
    if (to) query = query.lte('created_at', to);
    const { data, error } = await query;
    if (error) throw error;
    const turns = data || [];
    const firstFix = new Map();
    // Page through events so the API row cap cannot silently omit history.
    const ids = turns.map(t => t.id);
    for (let i = 0; i < ids.length; i += 100) {
      const batch = ids.slice(i, i + 100);
      for (let offset = 0; ; offset += 100) {
        const { data: events, error: eventError } = await admin
          .from('turn_events').select('turn_id, created_at')
          .in('turn_id', batch).eq('event', 'needs_fix')
          .order('created_at', { ascending: true }).order('turn_id', { ascending: true })
          .range(offset, offset + 99);
        if (eventError) throw eventError;
        for (const event of events || []) {
          if (event.created_at && !firstFix.has(event.turn_id)) firstFix.set(event.turn_id, event.created_at);
        }
        if (!events || events.length < 100) break;
      }
    }
    return res.status(200).json({ rows: turns.map(t => ({
      id: t.id, created_at: t.created_at, submitted_at: t.submitted_at,
      approved_at: t.approved_at, needs_fix_at: firstFix.get(t.id) ?? null,
      status: t.status, property_id: t.property_id,
      property_name: t.properties?.name || '(unnamed)',
    })) });
  } catch (error) {
    console.error('[list-turns] failed', error?.message || String(error));
    return res.status(500).json({ error: 'Could not load turns' });
  }
}
