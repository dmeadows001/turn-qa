// pages/api/reference-photo.js
import { randomUUID } from 'crypto';
import { supabaseAdmin as _admin } from '@/lib/supabaseAdmin';
import { requireActiveSubscription } from '@/lib/requireActiveSubscription';

const admin = typeof _admin === 'function' ? _admin() : _admin;
const BUCKET = 'photos';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validUuid = v => typeof v === 'string' && uuid.test(v);
function validPath(path, shotId) {
  if (typeof path !== 'string') return false;
  const p = path.split('/');
  return p.length === 3 && p[0] === 'refs' && p[1] === shotId &&
    /^[\w.-]{1,220}$/.test(p[2]) && p[2] !== '.' && p[2] !== '..';
}
const thumbPath = path => path.replace(/^refs\//, 'ref-thumbs/');

async function ownedShot(shotId, managerId) {
  const { data: shot, error: se } = await admin.from('template_shots')
    .select('id, template_id, reference_paths').eq('id', shotId).maybeSingle();
  if (se) throw se;
  if (!shot) return null;
  const { data: template, error: te } = await admin.from('property_templates')
    .select('id, property_id').eq('id', shot.template_id).maybeSingle();
  if (te) throw te;
  if (!template) return null;
  const { data: property, error: pe } = await admin.from('properties')
    .select('id, manager_id, is_active, is_archived').eq('id', template.property_id)
    .eq('manager_id', managerId).maybeSingle();
  if (pe) throw pe;
  if (!property || property.is_archived || property.is_active === false) return null;
  return shot;
}

async function exists(path) {
  const parts = path.split('/');
  const name = parts.pop();
  const { data, error } = await admin.storage.from(BUCKET).list(parts.join('/'), { search: name, limit: 100 });
  if (error) throw error;
  return (data || []).some(item => item.name === name && item.id);
}

async function signedUpload(path) {
  const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(path, { upsert: false });
  if (error) throw error;
  if (!data?.token || !data?.signedUrl) throw new Error('Missing signed upload credentials');
  return { path, token: data.token, signedUploadUrl: data.signedUrl };
}

// Optimistic compare-and-swap prevents concurrent edits from silently losing references.
async function changeRefs(shotId, managerId, path, add) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const shot = await ownedShot(shotId, managerId);
    if (!shot) return { denied: true };
    const old = shot.reference_paths;
    if (old !== null && !Array.isArray(old)) throw new Error('Invalid reference list');
    const refs = old || [];
    if (add && refs.includes(path)) return { refs };
    if (!add && !refs.includes(path)) return { missing: true };
    const next = add ? [...refs, path] : refs.filter(p => p !== path);
    // reference_paths is a PostgreSQL array or JSON array; use the actual
    // column type's textual equality representation via the filter below.
    let query = admin.from('template_shots').update({ reference_paths: next })
      .eq('id', shotId).eq('template_id', shot.template_id);
    if (old === null) query = query.is('reference_paths', null);
    else {
      // PostgREST accepts PostgreSQL array literals for array columns.
      const literal = '{' + old.map(v => '"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"').join(',') + '}';
      query = query.eq('reference_paths', literal);
    }
    const { data, error } = await query.select('reference_paths').maybeSingle();
    if (error) throw error;
    if (data) return { refs: data.reference_paths || [] };
  }
  return { conflict: true };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  try {
    const access = await requireActiveSubscription(req, res);
    if (!access.ok) return;
    const { action, shotId, path, filename } = req.body || {};
    if (!validUuid(shotId) || !['authorize', 'register', 'delete'].includes(action)) {
      return res.status(400).json({ error: 'Valid action and shotId required' });
    }
    const { data: manager, error: me } = await admin.from('managers').select('id')
      .eq('user_id', access.user.id).maybeSingle();
    if (me) throw me;
    if (!manager || !(await ownedShot(shotId, manager.id))) {
      return res.status(403).json({ error: 'Not authorized for this checklist item' });
    }
    if (action === 'authorize') {
      const name = String(filename || 'photo.jpg').replace(/[^\w.-]/g, '_').slice(0, 140) || 'photo.jpg';
      const originalPath = `refs/${shotId}/${randomUUID()}-${name}`;
      const original = await signedUpload(originalPath);
      let thumbnail = null;
      try { thumbnail = await signedUpload(thumbPath(originalPath)); }
      catch (error) { console.warn('[reference-photo] thumbnail authorization failed', error?.code); }
      return res.status(200).json({ ok: true, bucket: BUCKET, original, thumbnail });
    }
    if (!validPath(path, shotId)) return res.status(400).json({ error: 'Invalid reference path' });
    if (action === 'register' && !(await exists(path))) {
      return res.status(409).json({ error: 'Reference upload not found' });
    }
    const result = await changeRefs(shotId, manager.id, path, action === 'register');
    if (result.denied) return res.status(403).json({ error: 'Access denied' });
    if (result.missing) return res.status(404).json({ error: 'Registered reference not found' });
    if (result.conflict) return res.status(409).json({ error: 'Checklist changed; refresh and retry' });
    if (action === 'delete') {
      try {
        const { error } = await admin.storage.from(BUCKET).remove([path, thumbPath(path)]);
        if (error) throw error;
      } catch (error) {
        console.error('[reference-photo] storage cleanup pending', error?.code);
        return res.status(200).json({ ok: true, reference_paths: result.refs, storageCleanupPending: true });
      }
    }
    return res.status(200).json({ ok: true, reference_paths: result.refs });
  } catch (error) {
    console.error('[reference-photo] request failed', error?.code || error?.message);
    return res.status(500).json({ error: 'Unable to manage reference photo; please retry' });
  }
}
