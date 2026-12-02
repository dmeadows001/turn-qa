// pages/api/upload-proxy.js
import { supabaseAdmin as _admin } from '@/lib/supabaseAdmin';
import { readCleanerSession } from '@/lib/session';

export const config = { api: { bodyParser: false, sizeLimit: '10mb' } };
const admin = typeof _admin === 'function' ? _admin() : _admin;
const DEFAULT_BUCKET = process.env.NEXT_PUBLIC_SUPABASE_STORAGE_BUCKET ||
  process.env.SUPABASE_STORAGE_BUCKET || 'photos';
const MAX_ORIGINAL = 10 * 1024 * 1024;
const MAX_THUMB = 1024 * 1024;

function getBearerToken(req) {
  const m = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}
function validUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
function parsePath(raw) {
  const path = String(raw || '').replace(/^\/+/, '');
  const parts = path.split('/');
  if (parts.length < 4 || parts.some(p => !p || p === '.' || p === '..') ||
      /[\\%?#\x00-\x1f\x7f]/.test(path) || !validUuid(parts[1])) return null;
  const thumbnail = parts[0] === 'turn-thumbs';
  if ((!thumbnail && parts[0] !== 'turns') || (thumbnail && parts.length !== 4)) return null;
  return { path, turnId: parts[1], thumbnail,
    originalPath: thumbnail ? `turns/${parts.slice(1).join('/')}` : null };
}
async function readRawBody(req, limit) {
  const chunks = [];
  let total = 0;
  // Continue draining oversized requests without retaining their contents.
  for await (const chunk of req) {
    total += chunk.length;
    if (total <= limit) chunks.push(chunk);
    else chunks.length = 0;
  }
  return total > limit ? null : Buffer.concat(chunks);
}
async function resolveRoleFromBearer(token) {
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) return null;
  const [mgr, cln] = await Promise.all([
    admin.from('managers').select('id').eq('user_id', data.user.id).maybeSingle(),
    admin.from('cleaners').select('id').eq('id', data.user.id).maybeSingle(),
  ]);
  return { managerId: mgr.data?.id || null, cleanerId: cln.data?.id || null };
}
async function authorizeUpload(turnId, actor) {
  const { data: turn, error } = await admin.from('turns')
    .select('id, manager_id, cleaner_id, status').eq('id', turnId).maybeSingle();
  if (error) throw error;
  if (!turn || !((actor.managerId && turn.manager_id === actor.managerId) ||
      (actor.cleanerId && turn.cleaner_id === actor.cleanerId))) return 403;
  if (!['in_progress', 'needs_fix'].includes(turn.status)) return 409;
  return 200;
}
async function originalExistsInStorage(originalPath) {
  const segments = originalPath.split('/');
  const filename = segments.pop();
  const { data, error } = await admin.storage.from(DEFAULT_BUCKET).list(segments.join('/'), {
    search: filename, limit: 100,
  });
  if (error) throw error;
  return (data || []).some(entry => entry.name === filename);
}
export default async function handler(req, res) {
  if (req.method !== 'PUT') {
    res.setHeader('Allow', ['PUT']);
    return res.status(405).json({ error: 'Method not allowed' });
  }
  try {
    const bucket = String(req.query.bucket || '').trim() || DEFAULT_BUCKET;
    const parsed = parsePath(String(req.query.path || '').trim());
    if (bucket !== DEFAULT_BUCKET || !parsed) {
      return res.status(403).json({ error: 'Not authorized (bucket or path)' });
    }
    const token = getBearerToken(req);
    const session = !token ? readCleanerSession(req) : null;
    const actor = token ? await resolveRoleFromBearer(token) :
      session?.cleaner_id ? { cleanerId: session.cleaner_id, managerId: null } : null;
    if (!actor) return res.status(401).json({ error: 'Invalid or missing authentication' });
    if (!actor.managerId && !actor.cleanerId) return res.status(403).json({ error: 'Not authorized (no role)' });
    const check = await authorizeUpload(parsed.turnId, actor);
    if (check !== 200) return res.status(check).json({ error: check === 409 ? 'Turn is not open for uploads' : 'Not authorized (turn)' });
    const limit = parsed.thumbnail ? MAX_THUMB : MAX_ORIGINAL;
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) return res.status(413).json({ error: 'Photo exceeds upload size limit' });
    const contentType = String(req.headers['content-type'] || 'application/octet-stream');
    const body = await readRawBody(req, limit);
    if (!body || !body.length) return res.status(413).json({ error: 'Invalid photo size' });
    if (parsed.thumbnail) {
      if (!/^image\/jpeg(?:\s*;|$)/i.test(contentType) || body.length < 3 ||
          body[0] !== 0xff || body[1] !== 0xd8 || body[2] !== 0xff) {
        return res.status(415).json({ error: 'Invalid JPEG thumbnail' });
      }
      if (!(await originalExistsInStorage(parsed.originalPath))) {
        return res.status(403).json({ error: 'Not authorized (original photo missing)' });
      }
    }
    // Recheck after receiving the body to narrow the status-change race.
    const finalCheck = await authorizeUpload(parsed.turnId, actor);
    if (finalCheck !== 200) return res.status(finalCheck).json({ error: 'Turn is no longer available for uploads' });
    const { error } = await admin.storage.from(bucket).upload(parsed.path, body, {
      contentType, upsert: false,
    });
    if (error) {
      console.error('[upload-proxy] storage.upload error:', error.message || error);
      return res.status(500).json({ error: 'upload failed' });
    }
    return res.status(200).json({ ok: true, path: parsed.path });
  } catch (e) {
    console.error('[upload-proxy] fatal error', e?.message || e);
    return res.status(500).json({ error: 'upload-proxy failed' });
  }
}
