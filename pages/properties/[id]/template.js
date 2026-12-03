// pages/properties/[id]/template.js
import { useEffect, useState, useRef } from 'react';
import { useRouter } from 'next/router';
import { supabaseBrowser } from '@/lib/supabaseBrowser';
import ChromeDark from '../../../components/ChromeDark';
import { ui } from '../../../lib/theme';

const supabase = supabaseBrowser();

// Create a lightweight thumbnail for reference photos.
// The original image remains unchanged.
async function createReferenceThumbnail(file) {
  const image = await createImageBitmap(file);

  try {
    const maxSize = 240;
    const scale = Math.min(
      1,
      maxSize / Math.max(image.width, image.height)
    );

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));

    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');

    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob(
        (result) => {
          if (result) resolve(result);
          else reject(new Error('Thumbnail creation failed'));
        },
        'image/jpeg',
        0.72
      );
    });

    return blob;
  } finally {
    image.close();
  }
}

// Opinionated areas; tweak as needed
const AREAS = [
  ['general', 'General'],
  ['kitchen', 'Kitchen'],
  ['bathroom', 'Bathroom'],
  ['bedroom', 'Bedroom'],
  ['living_room', 'Living room'],
  ['laundry', 'Laundry'],
  ['exterior', 'Exterior'],
  ['other', 'Other'],
];

function GettingStartedModal({ storageKey, title, children, open, setOpen }) {
  const [dontShow, setDontShow] = useState(false);

  function safeGetLS(key) {
    try { return window.localStorage.getItem(key); } catch { return null; }
  }
  function safeSetLS(key, val) {
    try { window.localStorage.setItem(key, val); } catch {}
  }

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const seen = safeGetLS(storageKey);
      if (!seen) setOpen(true);
    } catch {
      setOpen(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);

  function dismiss(persist = true) {
    // persist only if caller wants to AND checkbox checked
    if (persist && dontShow) safeSetLS(storageKey, '1');
    setOpen(false);
  }

  if (!open) return null;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(2, 6, 23, 0.72)',
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onClick={() => {
        // click outside closes (same as dismiss, but doesn't persist unless checkbox checked)
        dismiss(false);
      }}
    >
      <div
        style={{ ...ui.card, maxWidth: 780, width: '100%' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'start' }}>
          <div>
            <h2 style={{ margin: 0 }}>Getting Started</h2>
            <div style={{ ...ui.subtle, marginTop: 6 }}>{title}</div>
          </div>
          <button
            type="button"
            onClick={() => dismiss(true)}
            style={ui.btnSecondary}
            aria-label="Dismiss"
          >
            ✕
          </button>
        </div>

        <div style={{ marginTop: 14, color: '#cbd5e1', lineHeight: 1.45 }}>
          {children}
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', marginTop: 16, flexWrap: 'wrap' }}>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer', color: '#cbd5e1' }}>
            <input
              type="checkbox"
              checked={dontShow}
              onChange={(e) => setDontShow(e.target.checked)}
              style={{ transform: 'scale(1.05)' }}
            />
            Don&apos;t show this again
          </label>

          <button
            type="button"
            onClick={() => dismiss(true)}
            style={ui.btnPrimary}
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}

export default function TemplateBuilder() {
  const router = useRouter();
  const { id: propertyId } = router.query;
    // Verify subscription before loading property or checklist data.
  const [subscriptionAccess, setSubscriptionAccess] = useState('checking');
  const [subscriptionError, setSubscriptionError] = useState('');
  const [subscriptionRetry, setSubscriptionRetry] = useState(0);

  useEffect(() => {
    if (!router.isReady) return;

    let cancelled = false;

    setSubscriptionAccess('checking');
    setSubscriptionError('');

    (async () => {
      try {
        const { data, error } = await supabase.auth.getSession();

        if (cancelled) return;
        if (error) throw error;

        const token = data?.session?.access_token;

        if (!token) {
          router.replace('/login');
          return;
        }

        const response = await fetch('/api/billing/status', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
          },
          credentials: 'include',
          cache: 'no-store',
        });

        if (cancelled) return;

        if (response.status === 401) {
          router.replace('/login');
          return;
        }

        const result = await response.json().catch(() => ({}));

        if (!response.ok) {
          throw new Error(
            result.error || `Subscription check failed (${response.status})`
          );
        }

        if (result.allowed !== true) {
          router.replace('/billing?reason=expired');
          return;
        }

        setSubscriptionAccess('allowed');
      } catch (error) {
        if (cancelled) return;

        console.error('[template subscription check]', error);

        setSubscriptionError(
          error?.message || 'Unable to verify subscription.'
        );

        setSubscriptionAccess('error');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [router.isReady, subscriptionRetry, router]);

  const [loading, setLoading]   = useState(true);
  const [msg, setMsg]           = useState('');
  const [property, setProperty] = useState(null);
  const [template, setTemplate] = useState(null);
  const [shots, setShots]       = useState([]);
  const [newLabel, setNewLabel] = useState('');
  const [newArea, setNewArea]   = useState('general');
  const [newRequired, setNewRequired] = useState(1);

  // ✅ Getting Started (Help) state
  const [showGettingStarted, setShowGettingStarted] = useState(false);

  function openGettingStarted() {
    setShowGettingStarted(true);
  }

  // one hidden file input per shot for reference uploads
  const refInputs = useRef({});
  const [pendingRefs, setPendingRefs] = useState({});
  const refJobs = useRef(new Map());
  const refLocks = useRef(new Set());
  const localPreviews = useRef(new Map());
  useEffect(() => {
    const warn = e => { if (refJobs.current.size) { e.preventDefault(); e.returnValue = ''; } };
    const routeWarn = () => {
      if (refJobs.current.size && !window.confirm('Reference photos are not saved yet. Leave this page?')) {
        router.events.emit('routeChangeError');
        throw new Error('Navigation cancelled');
      }
    };
    window.addEventListener('beforeunload', warn);
    router.events.on('routeChangeStart', routeWarn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      router.events.off('routeChangeStart', routeWarn);
      localPreviews.current.forEach(url => URL.revokeObjectURL(url));
    };
  }, [router]);

  function patchRef(id, changes) {
    setPendingRefs(prev => ({ ...prev, [id]: { ...prev[id], ...changes } }));
  }
  function clearRef(id, keepPreview = false) {
    refJobs.current.delete(id);
    if (!keepPreview) {
      URL.revokeObjectURL(localPreviews.current.get(id));
      localPreviews.current.delete(id);
    }
    setPendingRefs(prev => { const next = { ...prev }; delete next[id]; return next; });
  }
  function uploadReferenceOriginal(target, file, id) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', target.signedUploadUrl, true);
      xhr.setRequestHeader('x-upsert', 'false');
      xhr.timeout = 180000;
      xhr.upload.onprogress = e => {
        if (e.lengthComputable && e.total) patchRef(id, { percent: Math.min(99, Math.round(e.loaded / e.total * 100)) });
      };
      xhr.onload = () => xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status})`));
      xhr.onerror = () => reject(new Error('Network upload failed'));
      xhr.ontimeout = () => reject(new Error('Upload timed out'));
      xhr.onabort = () => reject(new Error('Upload cancelled'));
      const body = new FormData();
      body.append('cacheControl', '3600');
      body.append('', file);
      xhr.send(body);
    });
  }

  // drag state
  const [draggingId, setDraggingId] = useState(null);
  // UI-only: collapsed checklist cards. All cards start expanded for easy editing.
  const [collapsedCards, setCollapsedCards] = useState({});
  function toggleCard(id) {
    setCollapsedCards((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  // thumbnail signing cache (for reference photos)
  const [thumbByPath, setThumbByPath] = useState({});
  const requestedThumbsRef = useRef(new Set());

  // ✅ Cache auth token briefly to avoid calling getSession repeatedly during thumb signing
  const authTokenRef = useRef({ token: null, fetchedAt: 0 });

  async function getAccessToken() {
    const now = Date.now();
    if (authTokenRef.current.token && (now - authTokenRef.current.fetchedAt) < 30_000) {
      return authTokenRef.current.token;
    }
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token || null;
    authTokenRef.current = { token, fetchedAt: now };
    return token;
  }

  async function signPath(path) {
    const token = await getAccessToken();
    if (!token) throw new Error('Not signed in (missing session). Please refresh and log in again.');

    const resp = await fetch('/api/sign-photo', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ path, expires: 600 }),
    });

    if (!resp.ok) {
      let detail = '';
      try {
        const j = await resp.json();
        detail = j?.error ? ` (${j.error})` : '';
      } catch {}
      throw new Error(`sign failed${detail}`);
    }

    const json = await resp.json();
    return json.url;
  }

  // Open a signed URL in a way that works on mobile (Safari popup rules)
  async function openSignedPath(path) {
    try {
      const win = window.open('', '_blank');
      if (!win) {
        const url = await signPath(path);
        if (url) window.location.href = url;
        return;
      }
      const url = await signPath(path);
      if (!url) {
        win.close();
        return;
      }
      win.location = url;
    } catch (e) {
      console.error('openSignedPath error:', e);
    }
  }

  function ensureThumb(path) {
  if (!path || requestedThumbsRef.current.has(path) || thumbByPath[path]) return;

  requestedThumbsRef.current.add(path);

  (async () => {
    let url = null;

    // Try the optimized thumbnail first for reference photos.
    if (path.startsWith('refs/')) {
      const thumbPath = path.replace(/^refs\//, 'ref-thumbs/');

      try {
        const thumbUrl = await signPath(thumbPath);

        if (thumbUrl) {
          // A signed URL can exist even when the file does not.
          // Verify that the image actually loads.
          await new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = resolve;
            img.onerror = reject;
            img.src = thumbUrl;
          });

          url = thumbUrl;
        }
      } catch (e) {
        // Older references may not have optimized thumbnails.
        // Fall back to the original photo.
      }
    }

    // Original photo fallback, also used for non-reference photos.
    if (!url) {
      url = await signPath(path);
    }

    if (url) {
      setThumbByPath((prev) =>
        prev[path] ? prev : { ...prev, [path]: url }
      );
    }
  })().catch((error) => {
    console.warn('Thumbnail loading failed:', error);
    requestedThumbsRef.current.delete(path);
  });
}

   useEffect(() => {
    if (!propertyId || subscriptionAccess !== 'allowed') return;
    (async () => {
      try {
        setLoading(true);
        setMsg('Loading…');

        // 1) Load property
        const { data: prop, error: pErr } = await supabase
          .from('properties')
          .select('id, name')
          .eq('id', propertyId)
          .single();
        if (pErr) throw pErr;
        setProperty(prop);

        // 2) Ensure a template exists for this property
        let { data: tpl, error: tErr } = await supabase
          .from('property_templates')
          .select('id, property_id, name')
          .eq('property_id', propertyId)
          .limit(1)
          .maybeSingle();
        if (tErr) throw tErr;

        if (!tpl) {
          const { data: created, error: cErr } = await supabase
            .from('property_templates')
            .insert({ property_id: propertyId, name: 'Default' })
            .select('id, property_id, name')
            .single();
          if (cErr) throw cErr;
          tpl = created;
        }
        setTemplate(tpl);

        // 3) Load template shots
        const { data: s, error: sErr } = await supabase
          .from('template_shots')
          .select(
            'id, template_id, label, min_count, area_key, reference_paths, created_at, sort_index'
          )
          .eq('template_id', tpl.id)
          .order('sort_index', { ascending: true, nullsFirst: true })
          .order('created_at', { ascending: true });
        if (sErr) throw sErr;

        const ordered = (s || []).map((shot, idx) => ({
          ...shot,
          sort_index:
            typeof shot.sort_index === 'number' ? shot.sort_index : idx,
          reference_paths: Array.isArray(shot.reference_paths)
            ? shot.reference_paths
            : [],
        }));

        setShots(ordered);
        setMsg('');
      } catch (e) {
        console.error(e);
        setMsg(e.message || 'Failed to load template');
      } finally {
        setLoading(false);
      }
    })();
    }, [propertyId, subscriptionAccess]);

  // persist order (UPDATE only → RLS-friendly)
  async function persistSortOrder(nextShots) {
    try {
      for (const s of nextShots) {
        const { error } = await supabase
          .from('template_shots')
          .update({ sort_index: s.sort_index })
          .eq('id', s.id);
        if (error) throw error;
      }
      setMsg('Order saved.');
      setTimeout(() => setMsg(''), 1000);
    } catch (e) {
      console.error('Reorder failed:', e);
      setMsg(e.message || 'Reorder failed.');
    }
  }

  // drag handlers (desktop)
  function handleDragStart(id) {
    setDraggingId(id);
  }

  function handleDragEnd() {
    setDraggingId(null);
  }

  function handleRowDrop(targetId) {
    if (!draggingId || draggingId === targetId) return;

    setShots((prev) => {
      const list = [...prev];
      const fromIndex = list.findIndex((s) => s.id === draggingId);
      const toIndex = list.findIndex((s) => s.id === targetId);
      if (fromIndex === -1 || toIndex === -1) return prev;

      const [moved] = list.splice(fromIndex, 1);
      list.splice(toIndex, 0, moved);

      const withIndex = list.map((s, idx) => ({ ...s, sort_index: idx }));
      persistSortOrder(withIndex);
      return withIndex;
    });

    setDraggingId(null);
  }

  // tap-based move for mobile (Up / Down buttons)
  function moveShot(id, delta) {
    setShots((prev) => {
      const list = [...prev];
      const idx = list.findIndex((s) => s.id === id);
      if (idx === -1) return prev;
      const target = idx + delta;
      if (target < 0 || target >= list.length) return prev;

      const [item] = list.splice(idx, 1);
      list.splice(target, 0, item);

      const withIndex = list.map((s, i) => ({ ...s, sort_index: i }));
      persistSortOrder(withIndex);
      return withIndex;
    });
  }

  async function addShot(e) {
    e?.preventDefault?.();
    try {
      setMsg('');
      const label = newLabel.trim();
      const required = Math.max(1, parseInt(newRequired || 1, 10));
      if (!template?.id) throw new Error('Template not ready.');
      if (!label) throw new Error('Enter a label for the checklist item.');

      const currentMaxIndex = shots.length
        ? Math.max(
            ...shots.map((s) =>
              typeof s.sort_index === 'number' ? s.sort_index : 0
            )
          )
        : 0;
      const nextIndex = currentMaxIndex + 1;

      const { data: created, error } = await supabase
        .from('template_shots')
        .insert({
          template_id: template.id,
          label,
          area_key: newArea,
          min_count: required,
          sort_index: nextIndex,
        })
        .select(
          'id, template_id, label, min_count, area_key, reference_paths, created_at, sort_index'
        )
        .single();
      if (error) throw error;

      const normalized = {
        ...created,
        sort_index:
          typeof created.sort_index === 'number'
            ? created.sort_index
            : nextIndex,
        reference_paths: Array.isArray(created.reference_paths)
          ? created.reference_paths
          : [],
      };

      setShots((prev) =>
        [...prev, normalized].sort(
          (a, b) => (a.sort_index ?? 0) - (b.sort_index ?? 0)
        )
      );
      setNewLabel('');
      setNewArea('general');
      setNewRequired(1);
      setMsg('Added.');
      setTimeout(() => setMsg(''), 1200);
    } catch (e) {
      console.error(e);
      setMsg(e.message || 'Could not add item');
    }
  }

  async function updateLabel(id, label) {
    try {
      setShots((prev) => prev.map((s) => (s.id === id ? { ...s, label } : s)));
      const { error } = await supabase
        .from('template_shots')
        .update({ label })
        .eq('id', id);
      if (error) throw error;
    } catch (e) {
      console.error(e);
      setMsg(e.message || 'Update failed');
    }
  }

  async function updateArea(id, area_key) {
    try {
      setShots((prev) =>
        prev.map((s) => (s.id === id ? { ...s, area_key } : s))
      );
      const { error } = await supabase
        .from('template_shots')
        .update({ area_key })
        .eq('id', id);
      if (error) throw error;
    } catch (e) {
      console.error(e);
      setMsg(e.message || 'Update failed');
    }
  }

  async function updateRequired(id, val) {
    const required = Math.max(1, parseInt(val || 1, 10));
    try {
      setShots((prev) =>
        prev.map((s) => (s.id === id ? { ...s, min_count: required } : s))
      );
      const { error } = await supabase
        .from('template_shots')
        .update({ min_count: required })
        .eq('id', id);
      if (error) throw error;
    } catch (e) {
      console.error(e);
      setMsg(e.message || 'Update failed');
    }
  }

  async function deleteShot(id) {
    if (refLocks.current.has(id) || [...refJobs.current.values()].some(j => j.shotId === id)) return;
    try {
      setShots((prev) => prev.filter((s) => s.id !== id));
      const { error } = await supabase
        .from('template_shots')
        .delete()
        .eq('id', id);
      if (error) throw error;
    } catch (e) {
      console.error(e);
      setMsg(e.message || 'Delete failed');
    }
  }

  // Reference photo mutations are authorized by the server.
  async function referenceAction(action, shotId, extra = {}) {
    const token = await getAccessToken();
    if (!token) throw new Error('Please sign in again.');
    const response = await fetch('/api/reference-photo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      credentials: 'include',
      body: JSON.stringify({ action, shotId, ...extra }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok) throw new Error(result.error || 'Reference photo request failed');
    return result;
  }

  function handleRefFileChange(shot, event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || refLocks.current.has(shot.id) || [...refJobs.current.values()].some(j => j.shotId === shot.id)) return;
    const id = crypto.randomUUID();
    const preview = URL.createObjectURL(file);
    localPreviews.current.set(id, preview);
    refJobs.current.set(id, { shotId: shot.id, file, preview });
    patchRef(id, { shotId: shot.id, preview, status: 'Preparing upload', percent: 0 });
    void startReferenceUpload(id);
  }

  async function startReferenceUpload(id) {
    const job = refJobs.current.get(id);
    if (!job || refLocks.current.has(job.shotId)) return;
    const { shotId, file, preview } = job;
    refLocks.current.add(shotId);
    patchRef(id, { status: 'Preparing upload', percent: 0, error: '' });
    try {
      if (!job.target) job.target = await referenceAction('authorize', shotId, { filename: file.name });
      const { bucket, original, thumbnail } = job.target;
      if (!job.uploaded) {
        patchRef(id, { status: 'Uploading' });
        try { await uploadReferenceOriginal(original, file, id); }
        catch (error) { job.target = null; throw error; }
        job.uploaded = true;
      }
      patchRef(id, { status: 'Saving photo', percent: 99 });
      const result = await referenceAction('register', shotId, { path: original.path });
      setThumbByPath(prev => ({ ...prev, [original.path]: preview }));
      setShots(prev => prev.map(s => s.id === shotId ? { ...s, reference_paths: result.reference_paths } : s));
      clearRef(id, true);
      setMsg('Reference photo added.');
      // Optional thumbnail must not delay the original or its registration.
      if (thumbnail) void (async () => {
        try {
          const blob = await createReferenceThumbnail(file);
          const { error } = await supabase.storage.from(bucket).uploadToSignedUrl(thumbnail.path, thumbnail.token, blob, { contentType: 'image/jpeg', cacheControl: '3600', upsert: false });
          if (error) throw error;
        } catch (error) { console.warn('Reference thumbnail upload failed:', error); }
      })();
    } catch (error) {
      patchRef(id, { status: 'Failed', error: error.message || 'Upload failed' });
    } finally { refLocks.current.delete(shotId); }
  }

  async function handleDeleteRefPhoto(shotId, pathToRemove) {
    if (refLocks.current.has(shotId)) return;
    refLocks.current.add(shotId);
    try {
      const result = await referenceAction('delete', shotId, { path: pathToRemove });
      setShots(prev => prev.map(s => s.id === shotId ? { ...s, reference_paths: result.reference_paths } : s));
      requestedThumbsRef.current.delete(pathToRemove);
      setThumbByPath(prev => {
        const next = { ...prev };
        delete next[pathToRemove];
        return next;
      });
      setMsg(result.storageCleanupPending ? 'Reference removed; storage cleanup pending.' : 'Reference photo deleted.');
    } catch (e) {
      console.error(e);
      setMsg(e.message || 'Failed to delete reference photo');
    } finally { refLocks.current.delete(shotId); }
  }

  // -------------- Render --------------

  // Never display the checklist before subscription verification.
  if (subscriptionAccess !== 'allowed') {
    return (
      <ChromeDark title="Property">
        <section style={ui.sectionGrid}>
          <div style={ui.card}>
            {subscriptionAccess === 'error' ? (
              <>
                <h2>Subscription check unavailable</h2>
                <p>
                  {subscriptionError ||
                    'We could not verify your subscription. Please try again.'}
                </p>
                <button
                  type="button"
                  style={ui.btnPrimary}
                  onClick={() => setSubscriptionRetry((n) => n + 1)}
                >
                  Retry
                </button>
              </>
            ) : (
              <div>Checking your subscription…</div>
            )}
          </div>
        </section>
      </ChromeDark>
    );
  }

  if (loading) {
    return (
      <ChromeDark title="Property">
        <section style={ui.sectionGrid}>
          <div style={ui.card}>Loading…</div>
        </section>
      </ChromeDark>
    );
  }

  if (!property || !template) {
    return (
      <ChromeDark title="Property">
        <section style={ui.sectionGrid}>
          <div style={ui.card}>
            Could not load this property/template.
          </div>
        </section>
      </ChromeDark>
    );
  }

  return (
    <ChromeDark title={property.name}>
      <GettingStartedModal
        storageKey="turnqa_gs_manager_template_v1"
        title="Build your TurnQA photo checklist"
        open={showGettingStarted}
        setOpen={setShowGettingStarted}
      >
        <div style={{ marginBottom: 10 }}>
          To get started, choose an area (like <b>Kitchen</b>) and describe the photo you need, like
          “Overall kitchen shot” or “Photo of refrigerator”.
        </div>
        <div style={{ marginBottom: 10 }}>
          Add as many photo requests as you need. Each request can include reference photos to show the cleaner the expected result.
        </div>
        <div style={ui.subtle}>
          Tip: Set “Minimum photos” to 2 when you need two different angles of the same space.
        </div>
      </GettingStartedModal>

      <section style={ui.sectionGrid}>
        {/* Builder */}
        <div style={ui.card}>
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, minWidth: 0 }}>
            <h2 style={{ margin: 0, minWidth: 0, overflowWrap: 'anywhere', lineHeight: 1.3 }}>
              Checklist for <span style={{ color: '#cbd5e1' }}>{property.name}</span>
            </h2>
            <button
              type="button"
              onClick={openGettingStarted}
              style={{ ...ui.btnSecondary, flexShrink: 0, padding: '7px 10px', borderRadius: 999, border: '1px solid #334155', background: '#0f172a', color: '#cbd5e1' }}
              title="Help / Getting Started"
              aria-label="Help / Getting Started"
            >
              ❓ Help
            </button>
          </div>

          <div style={{ ...ui.subtle, marginTop: 10, lineHeight: 1.5 }}>
            Create a photo checklist for your cleaner. Each item tells them what to photograph and how many photos to take.
          </div>

          {/* Add new item: labeled fields work on both mobile and desktop. */}
          <form onSubmit={addShot} style={{ marginTop: 18, padding: 14, border: '1px solid #334155', borderRadius: 12, background: '#0b1220' }}>
            <div style={{ fontWeight: 700, color: '#e2e8f0', marginBottom: 6 }}>Add a photo request</div>
            <div style={{ ...ui.subtle, marginBottom: 14 }}>Example: Kitchen → Overall kitchen view → 2 photos.</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 210px), 1fr))', gap: 12, minWidth: 0 }}>
              <div style={{ minWidth: 0 }}>
                <label htmlFor="new-shot-area" style={{ ...ui.label, display: 'block', marginBottom: 6 }}>1. Area</label>
                <select id="new-shot-area" style={{ ...ui.input, width: '100%', minWidth: 0, boxSizing: 'border-box', background: '#0b1220', cursor: 'pointer' }} value={newArea} onChange={(e) => setNewArea(e.target.value)}>
                  {AREAS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                </select>
              </div>
              <div style={{ minWidth: 0 }}>
                <label htmlFor="new-shot-label" style={{ ...ui.label, display: 'block', marginBottom: 6 }}>2. What should the cleaner photograph?</label>
                <input id="new-shot-label" type="text" placeholder="e.g., Overall kitchen view" style={{ ...ui.input, width: '100%', minWidth: 0, boxSizing: 'border-box' }} value={newLabel} onChange={(e) => setNewLabel(e.target.value)} />
              </div>
              <div style={{ minWidth: 0 }}>
                <label htmlFor="new-shot-required" style={{ ...ui.label, display: 'block', marginBottom: 6 }}>3. Minimum photos</label>
                <input id="new-shot-required" type="number" min={1} step={1} style={{ ...ui.input, width: '100%', minWidth: 0, boxSizing: 'border-box' }} value={newRequired} onChange={(e) => setNewRequired(e.target.value)} />
              </div>
            </div>
            <button type="submit" style={{ ...ui.btnPrimary, marginTop: 14 }}>+ Add photo request</button>
          </form>

          {msg && (
            <div
              style={{
                marginTop: 10,
                color: msg.match(/Added|Saved|Updated|Order saved/i)
                  ? '#22c55e'
                  : '#fca5a5',
              }}
            >
              {msg}
            </div>
          )}

        {/* Existing items */}
        <div style={{ marginTop: 18, minWidth: 0 }}>
          {shots.length === 0 ? (
            <div style={ui.muted}>
              No photo requests yet. Choose an area, describe the photo, and tap “Add photo request” above.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              {shots.map((s, idx) => {
                const refCount = Array.isArray(s.reference_paths)
                  ? s.reference_paths.length
                  : 0;
                const pending = Object.entries(pendingRefs).filter(([, p]) => p.shotId === s.id);
                const busy = pending.length > 0;
                const isDragging = draggingId === s.id;
                const isCollapsed = !!collapsedCards[s.id];
                const areaName = AREAS.find(([key]) => key === s.area_key)?.[1] || 'General';
        
                return (
                  <div
                    key={s.id}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => handleRowDrop(s.id)}
                    style={{
                      background: isDragging ? '#142033' : '#17263a',
                      border: '2px solid #405b78',
                      borderLeft: '5px solid #38bdf8',
                      borderRadius: 14,
                      padding: 16,
                      minWidth: 0,
                      opacity: isDragging ? 0.85 : 1,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: isCollapsed ? 0 : 14 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: '1 1 180px' }}>
                        <span draggable onDragStart={() => handleDragStart(s.id)} onDragEnd={handleDragEnd} title="Drag to reorder" style={{ cursor: 'grab', color: '#94a3b8', fontSize: 22, touchAction: 'none', flexShrink: 0 }}>⋮⋮</span>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.04em', color: '#93c5fd', marginBottom: 5 }}>PHOTO SECTION {idx + 1} OF {shots.length}</div>
                          <div style={{ fontSize: 20, lineHeight: 1.3, fontWeight: 700, color: '#f1f5f9', overflowWrap: 'anywhere' }}>{areaName} — {s.label || 'Unnamed photo request'}</div>
                          <div style={{ ...ui.subtle, color: '#cbd5e1', marginTop: 6 }}>{s.min_count || 1} required photo{(s.min_count || 1) === 1 ? '' : 's'} · {refCount} reference photo{refCount === 1 ? '' : 's'}{busy ? ' · Photo pending' : ''}</div>
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                        <button type="button" onClick={() => moveShot(s.id, -1)} disabled={idx === 0} style={{ ...ui.btnSecondary, padding: '7px 10px', opacity: idx === 0 ? 0.4 : 1 }} title="Move up" aria-label="Move photo request up">▲</button>
                        <button type="button" onClick={() => moveShot(s.id, 1)} disabled={idx === shots.length - 1} style={{ ...ui.btnSecondary, padding: '7px 10px', opacity: idx === shots.length - 1 ? 0.4 : 1 }} title="Move down" aria-label="Move photo request down">▼</button>
                        <button type="button" onClick={() => toggleCard(s.id)} style={{ ...ui.btnSecondary, padding: '7px 10px' }} aria-expanded={!isCollapsed} aria-label={isCollapsed ? 'Expand photo request' : 'Collapse photo request'}>{isCollapsed ? 'Edit ▾' : 'Hide ▴'}</button>
                      </div>
                    </div>
                    {!isCollapsed && <>
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 210px), 1fr))',
                        gap: 12,
                        minWidth: 0,
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <label style={{ ...ui.label, display: 'block', marginBottom: 5 }}>
                          What should the cleaner photograph?
                        </label>
                        <input
                          type="text"
                          value={s.label || ''}
                          onChange={(e) => updateLabel(s.id, e.target.value)}
                          style={{ ...ui.input, width: '100%', minWidth: 0, boxSizing: 'border-box' }}
                        />
                      </div>
        
                      <div style={{ minWidth: 0 }}>
                        <label style={{ ...ui.label, display: 'block', marginBottom: 5 }}>
                          Area
                        </label>
                        <select
                          value={s.area_key || 'general'}
                          onChange={(e) => updateArea(s.id, e.target.value)}
                          style={{
                            ...ui.input,
                            width: '100%',
                            minWidth: 0,
                            boxSizing: 'border-box',
                            background: '#0b1220',
                            cursor: 'pointer',
                          }}
                        >
                          {AREAS.map(([v, label]) => (
                            <option key={v} value={v}>{label}</option>
                          ))}
                        </select>
                      </div>
        
                      <div style={{ minWidth: 0 }}>
                        <label style={{ ...ui.label, display: 'block', marginBottom: 5 }}>
                          Minimum photos
                        </label>
                        <input
                          type="number"
                          min={1}
                          step={1}
                          value={s.min_count || 1}
                          onChange={(e) => updateRequired(s.id, e.target.value)}
                          style={{ ...ui.input, width: '100%', minWidth: 0, boxSizing: 'border-box' }}
                        />
                      </div>
                    </div>
        
                    <div
                      style={{
                        marginTop: 16,
                        padding: 14,
                        border: '1px solid #405b78',
                        borderRadius: 12,
                        background: '#0d1929',
                        minWidth: 0,
                      }}
                    >
                      <div style={{ fontSize: 13, fontWeight: 600, color: '#cbd5e1', marginBottom: 10 }}>
                        Reference photos ({refCount})
                      </div>
        
                      {refCount > 0 ? (
                        <div
                          style={{
                            display: 'flex',
                            flexWrap: 'wrap',
                            gap: 10,
                            marginBottom: 12,
                          }}
                        >
                          {s.reference_paths.map((path) => {
                            if (!thumbByPath[path]) ensureThumb(path);
                            const thumb = thumbByPath[path] || null;
        
                            return (
                              <div
                                key={path}
                                style={{
                                  position: 'relative',
                                  width: 82,
                                  height: 82,
                                  borderRadius: 9,
                                  border: '1px solid #374151',
                                  background: '#020617',
                                  overflow: 'hidden',
                                  flexShrink: 0,
                                  cursor: 'pointer',
                                }}
                                onClick={(e) => {
                                  if (e.target.closest('button')) return;
                                  openSignedPath(path);
                                }}
                              >
                                {thumb ? (
                                  <img
                                    src={thumb}
                                    alt="Reference"
                                    style={{
                                      width: '100%',
                                      height: '100%',
                                      objectFit: 'cover',
                                    }}
                                  />
                                ) : (
                                  <div
                                    style={{
                                      width: '100%',
                                      height: '100%',
                                      background: '#0f172a',
                                    }}
                                  />
                                )}
        
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => handleDeleteRefPhoto(s.id, path)}
                                  style={{
                                    position: 'absolute',
                                    top: 3,
                                    right: 3,
                                    width: 22,
                                    height: 22,
                                    borderRadius: '50%',
                                    border: 'none',
                                    background: '#7f1d1d',
                                    color: '#fee2e2',
                                    cursor: 'pointer',
                                  }}
                                  title="Delete reference photo"
                                  aria-label="Delete reference photo"
                                >
                                  ✕
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <div style={{ ...ui.subtle, marginBottom: 10 }}>
                          No reference photos yet.
                        </div>
                      )}
        
                      {pending.map(([id, p]) => (
                        <div key={id} style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 12, maxWidth: 400 }}>
                          <img src={p.preview} alt="New reference preview" style={{ width: 82, height: 82, objectFit: 'cover', borderRadius: 9 }} />
                          <div style={{ flex: 1, minWidth: 0 }} aria-live="polite">
                            <div style={{ fontSize: 13, color: p.status === 'Failed' ? '#fca5a5' : '#cbd5e1' }}>{p.status}{p.status === 'Uploading' ? ` ${p.percent}%` : '…'}</div>
                            {p.status !== 'Failed' ? <progress max={100} value={p.percent} style={{ width: '100%', accentColor: '#0ea5e9' }} /> : <>
                              <div style={{ fontSize: 12, color: '#fca5a5', overflowWrap: 'anywhere' }}>{p.error}</div>
                              <button type="button" style={ui.btnSecondary} onClick={() => startReferenceUpload(id)}>Retry</button>{' '}
                              <button type="button" style={ui.btnSecondary} onClick={() => clearRef(id)}>Dismiss</button>
                            </>}
                          </div>
                        </div>
                      ))}
                      <input
                        type="file"
                        accept="image/*"
                        style={{ display: 'none' }}
                        ref={(el) => { refInputs.current[s.id] = el; }}
                        onChange={(e) => handleRefFileChange(s, e)}
                      />
        
                      <button
                        type="button"
                        style={{ ...ui.btnSecondary, maxWidth: '100%', whiteSpace: 'normal' }}
                        disabled={busy}
                        onClick={() => refInputs.current[s.id]?.click()}
                      >
                        + Add reference photo
                      </button>
                    </div>
        
                    <div
                      style={{
                        marginTop: 16,
                        paddingTop: 12,
                        borderTop: '1px solid #405b78',
                        display: 'flex',
                        justifyContent: 'flex-end',
                      }}
                    >
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => deleteShot(s.id)}
                        style={{
                          ...ui.btnSecondary,
                          color: '#fca5a5',
                          borderColor: '#7f1d1d',
                        }}
                      >
                        Delete photo request
                      </button>
                    </div>
                    </>}
                  </div>
                );
                           })}
            </div>
          )}
        </div>
      </div>

        {/* ✅ Next steps card (this is what fixes your JSX nesting issue) */}
        <div style={ui.card}>
          <div style={{ ...ui.row }}>
  <button
    type="button"
    onClick={() => router.push(`/properties/${property.id}/invite`)}
    style={ui.btnPrimary}
  >
    Invite cleaner
  </button>

  <button
    type="button"
    onClick={async () => {
      try {
        setMsg('');
        const r = await fetch('/api/preview-turn', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ property_id: property.id }),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j?.error || 'Failed to create preview turn');

        router.push(`/turns/${j.turn_id}/checklist`);
      } catch (e) {
        setMsg(e.message || 'Preview failed');
      }
    }}
    style={ui.btnSecondary}
  >
    Preview as cleaner (no data saved)
  </button>

  <button
    type="button"
    onClick={() => router.push('/dashboard')}
    style={ui.btnSecondary}
  >
    Back to dashboard
  </button>
</div>


          <div style={{ ...ui.subtle, marginTop: 10 }}>
            When a cleaner submits a turn, you’ll review it under <b>Manager → Turns</b>.
          </div>
        </div>
      </section>
    </ChromeDark>
  );
}
