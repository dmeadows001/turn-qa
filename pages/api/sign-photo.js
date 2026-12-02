// pages/api/sign-photo.js
import { supabaseAdmin } from '../../lib/supabase';
import { readCleanerSession } from '../../lib/session';

function getBearerToken(req) {
  const m = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

export default async function handler(req, res) {
  try {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const body = (typeof req.body === 'string' ? JSON.parse(req.body) : req.body) || {};
    const path = String(body.path || '').replace(/^photos\//, '');
    const expires = Math.min(Math.max(parseInt(body.expires || 300, 10) || 300, 30), 3600);
    if (!path) return res.status(400).json({ error: 'Missing path' });
    const parts = path.split('/');
    if (parts.some(p => !p || p === '.' || p === '..') || /[\\%?#]/.test(path)) {
      return res.status(403).json({ error: 'Not authorized (bad path)' });
    }
    const token = getBearerToken(req);
    let managerId = null;
    let cleanerId = null;
    if (token) {
      const { data, error } = await supabaseAdmin.auth.getUser(token);
      if (error || !data?.user) return res.status(401).json({ error: 'Invalid/expired token' });
      const [mgr, cln] = await Promise.all([
        supabaseAdmin.from('managers').select('id').eq('user_id', data.user.id).maybeSingle(),
        supabaseAdmin.from('cleaners').select('id').eq('id', data.user.id).maybeSingle(),
      ]);
      managerId = mgr.data?.id || null;
      cleanerId = cln.data?.id || null;
      if (!managerId && !cleanerId) return res.status(403).json({ error: 'Not authorized (no role)' });
    } else {
      cleanerId = readCleanerSession(req)?.cleaner_id || null;
      if (!cleanerId) return res.status(401).json({ error: 'Missing Authorization token' });
    }
    const sign = async () => {
      const { data, error } = await supabaseAdmin.storage.from('photos').createSignedUrl(path, expires);
      if (error) throw error;
      return res.status(200).json({ url: data.signedUrl });
    };
    if (parts[0] === 'turns' || parts[0] === 'turn-thumbs') {
      const original = parts[0] === 'turn-thumbs' ? `turns/${parts.slice(1).join('/')}` : path;
      const { data: tp, error } = await supabaseAdmin.from('turn_photos')
        .select('turn_id, storage_path').eq('storage_path', original).maybeSingle();
      if (error || !tp?.turn_id) return res.status(403).json({ error: 'Not authorized (unregistered turn photo)' });
      const { data: turn, error: turnErr } = await supabaseAdmin.from('turns')
        .select('id, manager_id, cleaner_id').eq('id', tp.turn_id).single();
      if (turnErr || !turn || !((managerId && turn.manager_id === managerId) || (cleanerId && turn.cleaner_id === cleanerId))) {
        return res.status(403).json({ error: 'Not authorized (turn)' });
      }
      return await sign();
    }
    if (parts[0] === 'refs' || parts[0] === 'ref-thumbs') {
      if (parts.length !== 3) return res.status(403).json({ error: 'Not authorized (bad refs path)' });
      const shotId = parts[1];
      const original = `refs/${shotId}/${parts[2]}`;
      const { data: shot, error: shotErr } = await supabaseAdmin.from('template_shots')
        .select('id, template_id, reference_paths').eq('id', shotId).single();
      if (shotErr || !shot || !Array.isArray(shot.reference_paths) || !shot.reference_paths.includes(original)) {
        return res.status(403).json({ error: 'Not authorized (unregistered reference)' });
      }
      const { data: tpl, error: tplErr } = await supabaseAdmin.from('property_templates')
        .select('id, property_id').eq('id', shot.template_id).single();
      if (tplErr || !tpl) return res.status(403).json({ error: 'Not authorized (template)' });
      const { data: prop, error: propErr } = await supabaseAdmin.from('properties')
        .select('id, manager_id').eq('id', tpl.property_id).single();
      if (propErr || !prop) return res.status(403).json({ error: 'Not authorized (property)' });
      const managerOk = managerId && prop.manager_id === managerId;
      let cleanerOk = false;
      if (!managerOk && cleanerId) {
        // Select property_id rather than assuming the assignment table has an id column.
        const assignments = await Promise.all(['cleaner_properties', 'property_cleaners'].map(table =>
          supabaseAdmin.from(table).select('property_id').eq('cleaner_id', cleanerId).eq('property_id', prop.id).limit(1).maybeSingle()
        ));
        cleanerOk = assignments.some(result => !result.error && result.data?.property_id === prop.id);
      }
      if (!managerOk && !cleanerOk) return res.status(403).json({ error: 'Not authorized (refs)' });
      return await sign();
    }
    return res.status(403).json({ error: 'Not authorized (unknown path type)' });
  } catch (e) {
    console.error('sign-photo error:', e);
    return res.status(500).json({ error: 'sign-photo failed' });
  }
}
