import { supabaseAdmin as _admin } from '@/lib/supabaseAdmin';
import { readCleanerSession } from '@/lib/session';

const admin = typeof _admin === 'function' ? _admin() : _admin;
const BUCKET = process.env.NEXT_PUBLIC_SUPABASE_STORAGE_BUCKET ||
  process.env.SUPABASE_STORAGE_BUCKET || 'photos';

function validUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value || ''));
}
function getBearerToken(req) {
  const match = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}
async function getActor(req) {
  const token = getBearerToken(req);
  if (!token) {
    const session = readCleanerSession(req);
    return session?.cleaner_id ? { cleanerId: session.cleaner_id, managerId: null } : null;
  }
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user?.id) return null;
  const [manager, cleaner] = await Promise.all([
    admin.from('managers').select('id').eq('user_id', data.user.id).maybeSingle(),
    admin.from('cleaners').select('id').eq('id', data.user.id).maybeSingle(),
  ]);
  if (manager.error) throw manager.error;
  if (cleaner.error) throw cleaner.error;
  if (!manager.data?.id && !cleaner.data?.id) return null;
  return { managerId: manager.data?.id || null, cleanerId: cleaner.data?.id || null };
}
function authorizeTurn(actor, turn) {
  return !!((actor.managerId && actor.managerId === turn.manager_id) ||
    (actor.cleanerId && actor.cleanerId === turn.cleaner_id));
}
async function loadTurn(tid) {
  const { data, error } = await admin.from('turns')
    .select('id, property_id, manager_id, cleaner_id, status').eq('id', tid).maybeSingle();
  if (error) throw error;
  return data;
}
async function shotBelongsToProperty(sid, propertyId) {
  if (!sid) return true; // Preserve legacy misc uploads.
  const { data: shot, error: shotError } = await admin.from('template_shots')
    .select('template_id').eq('id', sid).maybeSingle();
  if (shotError) throw shotError;
  if (!shot || !propertyId) return false;
  const { data: template, error: templateError } = await admin.from('property_templates')
    .select('property_id').eq('id', shot.template_id).maybeSingle();
  if (templateError) throw templateError;
  return template?.property_id === propertyId;
}
async function findExisting(tid, storagePath) {
  const { data, error } = await admin.from('turn_photos')
    .select('id, storage_path, shot_id, is_fix').eq('turn_id', tid)
    .eq('storage_path', storagePath).limit(1).maybeSingle();
  if (error) throw error;
  return data;
}
function existingResponse(res, photo, sid, isFix) {
  if ((photo.shot_id || null) !== (sid || null) || !!photo.is_fix !== isFix) {
    return res.status(409).json({ error: 'Photo already registered with different metadata' });
  }
  return res.status(200).json({ ok: true, alreadyRegistered: true, photo });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST']);
    return res.status(405).json({ error: 'Method not allowed' });
  }
  try {
    const { turnId, shotId, path, isFix = false, width, height, bytes } = req.body || {};
    const tid = String(turnId || '').trim();
    const sid = String(shotId || '').trim();
    const storagePath = String(path || '').trim();
    if (!validUuid(tid) || (sid && !validUuid(sid)) || typeof isFix !== 'boolean') {
      return res.status(400).json({ error: 'Invalid turnId, shotId or isFix' });
    }
    const parts = storagePath.split('/');
    if (parts.length !== 4 || parts[0] !== 'turns' || parts[1] !== tid ||
        parts.some(part => !part || part === '.' || part === '..') ||
        /[\\?#%\x00-\x1f\x7f]/.test(storagePath)) {
      return res.status(400).json({ error: 'Invalid storage path' });
    }
    if (parts[2] !== (sid || 'misc')) {
      return res.status(400).json({ error: 'Photo path does not match shotId' });
    }
    const actor = await getActor(req);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    const turn = await loadTurn(tid);
    if (!turn || !authorizeTurn(actor, turn)) {
      return res.status(403).json({ error: 'Not authorized for this turn' });
    }
    const expectedStatus = isFix ? 'needs_fix' : 'in_progress';
    if (turn.status !== expectedStatus) {
      return res.status(409).json({ error: `Cannot register photo while turn is ${turn.status}` });
    }
    if (!(await shotBelongsToProperty(sid, turn.property_id))) {
      return res.status(403).json({ error: 'Shot does not belong to this property' });
    }
    const filename = parts[3];
    const folder = parts.slice(0, -1).join('/');
    const { data: objects, error: listError } = await admin.storage.from(BUCKET)
      .list(folder, { search: filename, limit: 100 });
    if (listError) throw listError;
    if (!(objects || []).some(object => object.name === filename)) {
      return res.status(409).json({ error: 'Photo upload not found in Storage' });
    }
    const existing = await findExisting(tid, storagePath);
    if (existing) return existingResponse(res, existing, sid, isFix);
    const row = { turn_id: tid, storage_path: storagePath, shot_id: sid || null, is_fix: isFix };
    for (const [key, value] of Object.entries({ width, height, bytes })) {
      if (Number.isInteger(value) && value >= 0) row[key] = value;
    }
    // Recheck immediately before insertion. A database transaction/lock is still
    // required to fully eliminate concurrent status changes.
    const current = await loadTurn(tid);
    if (!current || !authorizeTurn(actor, current) || current.property_id !== turn.property_id ||
        current.status !== expectedStatus) {
      return res.status(409).json({ error: 'Turn changed; refresh and retry' });
    }
    const { data: inserted, error: insertError } = await admin.from('turn_photos')
      .insert(row).select('id, storage_path, shot_id, is_fix').single();
    if (insertError) {
      if (insertError.code === '23505') {
        const duplicate = await findExisting(tid, storagePath);
        if (duplicate) return existingResponse(res, duplicate, sid, isFix);
      }
      throw insertError;
    }
    return res.status(201).json({ ok: true, alreadyRegistered: false, photo: inserted });
  } catch (error) {
    console.error('[register-turn-photo]', error);
    return res.status(500).json({ error: 'Unable to register photo' });
  }
}
