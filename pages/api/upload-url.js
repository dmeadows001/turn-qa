// pages/api/upload-url.js
import { randomUUID } from 'crypto';
import { supabaseAdmin as _admin } from '@/lib/supabaseAdmin';
import { readCleanerSession } from '@/lib/session';

const admin = typeof _admin === 'function' ? _admin() : _admin;
const BUCKET = process.env.NEXT_PUBLIC_SUPABASE_STORAGE_BUCKET ||
  process.env.SUPABASE_STORAGE_BUCKET || 'photos';
const validUuid = value => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

function getBearerToken(req) {
  const m = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}
function sanitizeName(name) {
  return String(name || 'upload.jpg').trim().replace(/[^\w.\-]+/g, '_')
    .replace(/^_+|_+$/g, '').replace(/\.{2,}/g, '_').slice(0, 140) || 'upload.jpg';
}
async function getActor(req) {
  const token = getBearerToken(req);
  if (!token) {
    const session = readCleanerSession(req);
    return session?.cleaner_id ? { cleanerId: session.cleaner_id } : null;
  }
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user?.id) return null;
  const [manager, cleaner] = await Promise.all([
    admin.from('managers').select('id').eq('user_id', data.user.id).maybeSingle(),
    admin.from('cleaners').select('id').eq('id', data.user.id).maybeSingle(),
  ]);
  if (manager.error) throw manager.error;
  if (cleaner.error) throw cleaner.error;
  return { managerId: manager.data?.id, cleanerId: cleaner.data?.id };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST']);
    return res.status(405).json({ error: 'Method not allowed' });
  }
  try {
    const { turnId, shotId, filename, mime } = req.body || {};
    const tId = String(turnId || req.query.turnId || '').trim();
    const sId = String(shotId || 'misc').trim();
    if (!validUuid(tId) || (sId !== 'misc' && !validUuid(sId))) {
      return res.status(400).json({ error: 'Invalid turnId or shotId' });
    }
    const actor = await getActor(req);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    const { data: turn, error: turnError } = await admin.from('turns')
      .select('id, property_id, manager_id, cleaner_id, status').eq('id', tId).maybeSingle();
    if (turnError) throw turnError;
    if (!turn || !((actor.managerId && actor.managerId === turn.manager_id) ||
      (actor.cleanerId && actor.cleanerId === turn.cleaner_id))) {
      return res.status(403).json({ error: 'Not authorized for this turn' });
    }
    if (!['in_progress', 'needs_fix'].includes(turn.status)) {
      return res.status(409).json({ error: 'Turn is not open for uploads' });
    }
    // Preserve the existing misc path for uploads without a checklist shot.
    if (sId !== 'misc') {
      const { data: shot, error: shotError } = await admin.from('template_shots')
        .select('template_id').eq('id', sId).maybeSingle();
      if (shotError) throw shotError;
      if (!shot) return res.status(403).json({ error: 'Invalid checklist shot' });
      const { data: template, error: templateError } = await admin.from('property_templates')
        .select('property_id').eq('id', shot.template_id).maybeSingle();
      if (templateError) throw templateError;
      if (!template || !turn.property_id || template.property_id !== turn.property_id) {
        return res.status(403).json({ error: 'Shot does not belong to this property' });
      }
    }
    const key = `turns/${tId}/${sId}/${randomUUID()}_${sanitizeName(filename)}`;
    // Recheck ownership and status immediately before issuing upload capability.
    const { data: current, error: currentError } = await admin.from('turns')
      .select('manager_id, cleaner_id, property_id, status').eq('id', tId).maybeSingle();
    if (currentError) throw currentError;
    if (!current || current.property_id !== turn.property_id ||
      !((actor.managerId && actor.managerId === current.manager_id) ||
        (actor.cleanerId && actor.cleanerId === current.cleaner_id)) ||
      !['in_progress', 'needs_fix'].includes(current.status)) {
      return res.status(409).json({ error: 'Turn changed; refresh and retry' });
    }
    let signedUploadUrl = null;
    let uploadToken = null;
    try {
      const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(key, { upsert: false });
      if (!error) {
        signedUploadUrl = data?.signedUrl || null;
        uploadToken = data?.token || null;
      } else console.error('[upload-url] createSignedUploadUrl error:', error.message || error);
    } catch (error) {
      console.error('[upload-url] createSignedUploadUrl exception:', error?.message);
    }
    const uploadUrl = `/api/upload-proxy?path=${encodeURIComponent(key)}&bucket=${encodeURIComponent(BUCKET)}`;
    return res.json({ ok: true, bucket: BUCKET, path: key, mime: mime || 'image/jpeg',
      uploadUrl, signedUploadUrl, token: uploadToken, created_at: new Date().toISOString() });
  } catch (error) {
    console.error('[upload-url] fatal error', error?.message || error);
    return res.status(500).json({ error: 'Unable to authorize photo upload' });
  }
}
