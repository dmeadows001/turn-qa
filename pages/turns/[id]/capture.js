// pages/turns/[id]/capture.js
import { useRouter } from 'next/router';
import { useEffect, useRef, useState } from 'react';
import ChromeDark from '../../../components/ChromeDark';
import CleanerMenu from '../../../components/CleanerMenu';
import { ui } from '../../../lib/theme';

// Generate a lightweight preview without changing the original uploaded photo.
// Mirrors the existing reference-photo thumbnail technique (240px JPEG, 72%).
async function createTurnThumbnail(file) {
  const image = await createImageBitmap(file);
  try {
    const maxSize = 240;
    const scale = Math.min(1, maxSize / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Thumbnail canvas unavailable');
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => blob ? resolve(blob) : reject(new Error('Thumbnail encoding failed')),
        'image/jpeg',
        0.72
      );
    });
  } finally {
    image.close();
  }
}

// Fallback default shots if no template is linked to this turn
const DEFAULT_SHOTS = [
  { shot_id: 'fallback-entry_overall',  area_key: 'entry_overall',       label: 'Entry - Overall',           min_count: 1 },
  { shot_id: 'fallback-living_overall', area_key: 'living_overall',      label: 'Living - Overall',          min_count: 1 },
  { shot_id: 'fallback-living_under',   area_key: 'living_under_tables', label: 'Living - Under Tables',     min_count: 1 },
  { shot_id: 'fallback-kitchen',        area_key: 'kitchen_overall',     label: 'Kitchen - Overall',         min_count: 2 },
  { shot_id: 'fallback-bathroom',       area_key: 'bathroom_overall',    label: 'Bathroom - Overall',        min_count: 2 },
  { shot_id: 'fallback-bedroom',        area_key: 'bedroom_overall',     label: 'Bedroom - Overall',         min_count: 1 }
];

// Re-usable button variants that honor theme.js
function ThemedButton({ children, onClick, disabled=false, loading=false, kind='primary', full=false, ariaLabel }) {
  const base = {
    ...ui.button,
    width: full ? '100%' : ui.button.width,
    cursor: loading || disabled ? 'default' : 'pointer',
    opacity: loading ? 0.85 : 1,
    transform: loading ? 'scale(0.99)' : 'none',
  };
  const secondary = {
    padding: '10px 14px',
    borderRadius: 10,
    border: ui.btnSecondary.border,
    background: ui.btnSecondary.background,
    color: ui.btnSecondary.color,
    fontWeight: ui.btnSecondary.fontWeight,
  };
  const style = kind === 'primary' ? base : { ...base, ...secondary };

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel}
      aria-busy={loading ? 'true' : 'false'}
      disabled={disabled || loading}
      style={style}
    >
      {loading ? 'Working…' : children}
    </button>
  );
}

// ✅ IMPORTANT: allow min_count = 0 (don’t treat it as falsy)
function getMinCount(s) {
  const n = Number(s?.min_count);
  return Number.isFinite(n) ? n : 1;
}

// Display the checklist area and request together without changing stored labels.
function getSectionHeading(shot) {
  const key = String(shot?.area_key || '').trim();
  const label = String(shot?.label || '').trim();
  if (!key || key === 'existing_uploads' || shot?.shot_id === '__extras__') return label || 'Photo';
  const area = key.replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  // Legacy/default labels already include their area; avoid duplicating it.
  if (/^fallback-|^default-/.test(String(shot?.shot_id || ''))) return label || area;
  const prefix = label.split(/\s+[-–—]\s+/)[0];
  if (prefix.toLowerCase() === area.toLowerCase()) return label;
  return label ? `${area} — ${label}` : area;
}

export default function CapturePage() {
  const { query } = useRouter();
  return <Capture key={typeof query.id === 'string' ? query.id : 'loading'} />;
}

function Capture() {
  const { query } = useRouter();
  const turnId = typeof query.id === 'string' ? query.id : '';
  const tab = typeof query.tab === 'string' ? query.tab : 'capture'; // 'needs-fix' when coming from SMS

  // --- Guard: define isFixMode so incidental references don't crash (e.g., in alerts/traces) ---
  const isFixMode = (() => {
    try {
      const sp = new URLSearchParams(window.location.search);
      const t = String(sp.get('tab') || '').toLowerCase();
      return t === 'needs-fix' || t === 'needs_fix' || t === 'fix';
    } catch {
      return false;
    }
  })();
  if (typeof window !== 'undefined') {
    window.__CAPTURE_DEBUG__ = window.__CAPTURE_DEBUG__ || {};
    window.__CAPTURE_DEBUG__.isFixMode = isFixMode;
  }

  // Verify access before mounting the capture workflow.
  const [access, setAccess] = useState({ id: '', status: 'loading' });
  const accessStatus = access.id === turnId ? access.status : 'loading';
  useEffect(() => {
    if (!turnId) return;
    const controller = new AbortController();
    let cancelled = false;
    setAccess({ id: turnId, status: 'loading' });
    (async () => {
      try {
        const r = await fetch(`/api/get-turn?id=${encodeURIComponent(turnId)}`, {
          headers: authHeaders(), cache: 'no-store', signal: controller.signal,
        });
        if (cancelled) return;
        if (!r.ok) {
          setAccess({ id: turnId, status: r.status === 401 ? 'signin' : [403, 404].includes(r.status) ? 'denied' : 'error' });
          return;
        }
        const j = await r.json();
        if (cancelled) return;
        if (!j.turn || j.turn.id !== turnId) {
          setAccess({ id: turnId, status: 'error' });
          return;
        }
        if (!isFixMode && j.turn.status === 'in_progress' && new URLSearchParams(window.location.search).get('from') !== 'capture') {
          let dest = `/capture?turn=${encodeURIComponent(turnId)}`;
          if (new URLSearchParams(window.location.search).get('debug') === '1') dest += '&debug=1';
          window.location.replace(dest);
          return;
        }
        setAccess({ id: turnId, status: 'allowed' });
      } catch {
        if (!cancelled) setAccess({ id: turnId, status: 'error' });
      }
    })();
    return () => { cancelled = true; controller.abort(); };
  }, [turnId, tab]);

  // -------- State --------
  const [shots, setShots] = useState(null);
  // files we render per-shot; each file: {name, url (storage path), width, height, shotId, preview?, isFix?, cleanerNote?, capturedAt?}
  const [uploadsByShot, setUploadsByShot] = useState({});
  const [deletingPaths, setDeletingPaths] = useState({});

  // Tracks correction photos created in the current needs-fix cycle across refreshes.
  // This is UI state only; the server independently enforces deletion permissions.
  const fixDraftKey = `turnqa_fix_drafts_${turnId}`;
  function readFixDrafts() {
    try { return JSON.parse(window.localStorage.getItem(fixDraftKey) || '[]'); }
    catch { return []; }
  }
  function addFixDraft(path) {
    try {
      const paths = new Set(readFixDrafts());
      paths.add(path);
      window.localStorage.setItem(fixDraftKey, JSON.stringify([...paths]));
    } catch {}
  }
  function removeFixDraft(path) {
    try { window.localStorage.setItem(fixDraftKey, JSON.stringify(readFixDrafts().filter(p => p !== path))); }
    catch {}
  }
  function clearFixDrafts() {
    try { window.localStorage.removeItem(fixDraftKey); } catch {}
  }
  const fixTaskDraftKey = `turnqa_fix_task_links_${turnId}`;
  function readFixTaskLinks() {
    try { return JSON.parse(window.localStorage.getItem(fixTaskDraftKey) || '{}') || {}; }
    catch { return {}; }
  }
  function saveFixTaskLink(path, taskId) {
    if (!path || !taskId) return;
    try {
      window.localStorage.setItem(fixTaskDraftKey, JSON.stringify({ ...readFixTaskLinks(), [path]: taskId }));
    } catch {}
  }
  function clearFixTaskLinks() {
    try { window.localStorage.removeItem(fixTaskDraftKey); } catch {}
  }

  const fixNotesDraftKey = `turnqa_fix_notes_${turnId}`;

  
  // Track background photo uploads and their progress.
  const [uploadProgressById, setUploadProgressById] = useState({});
  const pendingUploadsRef = useRef(new Map());

  // Track photos removed while a background upload is running.
  const removedUploadIdsRef = useRef(new Set());
  const uploadFilesRef = useRef(new Map()); // Retain File objects for retry while page is open
  const activeXhrsRef = useRef(new Map()); // Cancel removed uploads

  
  const [submitting, setSubmitting] = useState(false);
  const [templateRules, setTemplateRules] = useState({ property: '', template: '' });

    // -------- Getting Started modal (Cleaner) --------
  const [showGettingStarted, setShowGettingStarted] = useState(false);
  const [dontShowAgain, setDontShowAgain] = useState(false);

  // Different keys for capture vs needs-fix so we can show different instructions
  const gettingStartedKey = (() => {
    const t = String(tab || '').toLowerCase();
    if (t === 'needs-fix' || t === 'needs_fix' || t === 'fix') return 'turnqa_gs_cleaner_needsfix_v1';
    return 'turnqa_gs_cleaner_capture_v1';
  })();

  function safeGetLS(key) {
    try { return window.localStorage.getItem(key); } catch { return null; }
  }
  function safeSetLS(key, val) {
    try { window.localStorage.setItem(key, val); } catch {}
  }

  // Signed thumbnail cache for existing/new photos
  const [thumbByPath, setThumbByPath] = useState({});
  const requestedThumbsRef = useRef(new Set());

  // Lightbox state for reference photos
  const [refLightbox, setRefLightbox] = useState({
    open: false,
    urls: [],
    index: 0,
  });

  // Needs-fix (manager) notes to show to cleaner, by storage path
  const [fixNotes, setFixNotes] = useState({ byPath: {}, overall: '', count: 0 });
  const [activeTasks, setActiveTasks] = useState([]);
  const [correctionDecisions, setCorrectionDecisions] = useState([]);
  const [tasksLoading, setTasksLoading] = useState(true);
  const [tasksError, setTasksError] = useState('');
  const [pickerTaskId, setPickerTaskId] = useState(null);
  const uploadTaskRef = useRef(new Map());
  const [hideFixBanner, setHideFixBanner] = useState(false);

  // Cleaner overall reply (optional) — bilingual (ES original + EN translated)
  const [replyOriginal, setReplyOriginal] = useState('');
  const [replyTranslated, setReplyTranslated] = useState('');
  const [isTranslatingReply, setIsTranslatingReply] = useState(false);
  const [translateReplyError, setTranslateReplyError] = useState('');

  // Per-new-photo cleaner notes (keyed by storage path)
  // shape: { [path]: { original: string, translated: string, isTranslating?: boolean, error?: string } }
  const [cleanerNoteByNewPath, setCleanerNoteByNewPath] = useState({});
  useEffect(() => {
    if (!turnId || !isFixMode) return;
    try {
      const notes = JSON.parse(window.localStorage.getItem(fixNotesDraftKey) || '{}');
      if (notes && typeof notes === 'object') setCleanerNoteByNewPath(notes);
    } catch {}
  }, [turnId, isFixMode]);
  useEffect(() => {
    if (!turnId || !isFixMode) return;
    try { window.localStorage.setItem(fixNotesDraftKey, JSON.stringify(cleanerNoteByNewPath)); } catch {}
  }, [turnId, isFixMode, cleanerNoteByNewPath]);


  // --- AI scan state ---
  // scanStatus: 'idle' | 'running' | 'ready'
  const [scanStatus, setScanStatus] = useState('idle');
  const [scanMessage, setScanMessage] = useState('');
  const [scanIssues, setScanIssues] = useState([]); // array of strings (summary list)
  const [scanProgress, setScanProgress] = useState(0); // 0–100 while scanning
  const [scanIssuesByArea, setScanIssuesByArea] = useState({}); // { areaKey: [msg, ...] }

  // --- Camera-only picker state ---
  const [pickerShot, setPickerShot] = useState(null); // which shot_id is currently picking (kept so addFiles knows where to put it)
  const cameraInputRef = useRef(null);

  // ------- helpers -------
  const smallMeta = { fontSize: 12, color: '#94a3b8' };
  // Update the status and progress of an individual photo upload.
  function updateUploadProgress(uploadId, status, percent = 0) {
    setUploadProgressById(prev => ({
      ...prev,
      [uploadId]: {
        status,
        percent: Math.max(0, Math.min(100, Math.round(percent))),
      },
    }));
  }
  
  // Upload a photo with real byte-level progress reporting.
  function uploadWithProgress(url, options, uploadId) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
  
      xhr.open(options.method || 'PUT', url, true);
      activeXhrsRef.current.set(uploadId, xhr);
  
      Object.entries(options.headers || {}).forEach(([key, value]) => {
        xhr.setRequestHeader(key, value);
      });
  
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          const percent = Math.round(
            (event.loaded / event.total) * 100
          );
  
          // Keep 100% reserved for confirmed upload success.
          if (!removedUploadIdsRef.current.has(uploadId)) {
            updateUploadProgress(uploadId, 'uploading', Math.min(percent, 99));
          }
        }
      };
  
      xhr.onload = () => {
        if (activeXhrsRef.current.get(uploadId) === xhr) activeXhrsRef.current.delete(uploadId);
        resolve({
          ok: xhr.status >= 200 && xhr.status < 300,
          status: xhr.status,
          text: xhr.responseText || '',
        });
      };
  
      xhr.onerror = () => {
        if (activeXhrsRef.current.get(uploadId) === xhr) activeXhrsRef.current.delete(uploadId);
        reject(new Error('Network upload failed'));
      };
      xhr.onabort = () => {
        if (activeXhrsRef.current.get(uploadId) === xhr) activeXhrsRef.current.delete(uploadId);
        reject(new Error('Upload was cancelled'));
      };
      xhr.ontimeout = () => {
        if (activeXhrsRef.current.get(uploadId) === xhr) activeXhrsRef.current.delete(uploadId);
        reject(new Error('Upload timed out'));
      };
  
      xhr.send(options.body);
    });
  }


  // Give every photo upload its own unique tracking ID.
  function createUploadId() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
      return crypto.randomUUID();
    }
  
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  // Read the current upload status for a photo.
  function getPhotoUploadStatus(photo) {
    if (!photo?.uploadId) {
      return { status: 'uploaded', percent: 100 };
    }
  
    return uploadProgressById[photo.uploadId] || {
      status: 'pending',
      percent: 0,
    };
  }

  // Display a captured photo immediately, before its upload finishes.
  function addPendingPhoto(shotId, photo) {
    setUploadsByShot(prev => ({
      ...prev,
      [shotId]: [
        ...(prev[shotId] || []),
        photo,
      ],
    }));
  }

  // Update an existing photo when its background upload completes.
  function updatePendingPhoto(shotId, uploadId, changes) {
    setUploadsByShot(prev => ({
      ...prev,
      [shotId]: (prev[shotId] || []).map(photo =>
        photo.uploadId === uploadId
          ? { ...photo, ...changes }
          : photo
      ),
    }));
  }
    
  // ---- Optional manager auth header (does NOT break cleaners) ----
  function getSupabaseAccessToken() {
    try {
      const raw = window.localStorage.getItem('turnqa-auth');
      if (!raw) return null;

      const parsed = JSON.parse(raw);

      // Common Supabase shapes across versions
      const token =
        parsed?.currentSession?.access_token ||
        parsed?.access_token ||
        parsed?.data?.session?.access_token ||
        null;

      return typeof token === 'string' && token.length > 20 ? token : null;
    } catch {
      return null;
    }
  }

  function authHeaders() {
    try {
      const token = getSupabaseAccessToken();
      return token ? { Authorization: `Bearer ${token}` } : {};
    } catch {
      return {};
    }
  }

  
  function formatCapturedAt(ts) {
    if (!ts) return '';
    try {
      const d = new Date(ts);
      if (Number.isNaN(d.getTime())) return '';
      return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    } catch {
      return '';
    }
  }

  async function signPath(path) {
    const resp = await fetch('/api/sign-photo', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders(), // ✅ optional Bearer token (managers)
      },
      body: JSON.stringify({ path, expires: 600 })
    });
    if (!resp.ok) throw new Error('sign failed');
    const json = await resp.json();
    return json.url;
  }

  // Open a signed URL in a way that works on mobile (Safari popup rules)
  async function openSignedPath(path) {
    try {
      // Open a blank tab/window synchronously
      const win = window.open('', '_blank');
      if (!win) {
        // Fallback: same tab if popup blocked
        const url = await signPath(path);
        if (url) window.location.href = url;
        return;
      }
      // Now fetch signed URL asynchronously and point the tab at it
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

  // Mobile-safe flagged-photo viewer: never open an empty browser tab.
  const [flaggedViewer, setFlaggedViewer] = useState({
    open: false, path: '', url: '', loading: false, error: ''
  });
  async function viewFlaggedPhoto(path) {
    if (!path) {
      setFlaggedViewer({ open: true, path: '', url: '', loading: false, error: 'No photo path was supplied by the manager.' });
      return;
    }
    setFlaggedViewer({ open: true, path, url: '', loading: true, error: '' });
    try {
      const response = await fetch('/api/sign-photo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ path, expires: 600 })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || data.message || `Photo access failed (HTTP ${response.status})`);
      if (!data.url) throw new Error('The photo service did not return a signed URL.');
      setFlaggedViewer({ open: true, path, url: data.url, loading: false, error: '' });
    } catch (error) {
      setFlaggedViewer({ open: true, path, url: '', loading: false, error: error.message || 'Unable to load photo.' });
    }
  }

  // Lightbox helpers for reference photos
  async function openRefLightbox(paths, startIndex = 0) {
    const list = Array.isArray(paths) ? paths.filter(Boolean) : [];
    if (!list.length) return;
    try {
      const urls = [];
      for (const p of list) {
        try {
          const u = await signPath(p);
          if (u) urls.push(u);
        } catch {
          // ignore single failure
        }
      }
      if (!urls.length) return;
      setRefLightbox({
        open: true,
        urls,
        index: Math.min(startIndex, urls.length - 1),
      });
    } catch (e) {
      console.error('openRefLightbox error:', e);
    }
  }

  function closeRefLightbox() {
    setRefLightbox(prev => ({ ...prev, open: false }));
  }

  function nextRefLightbox(e) {
    if (e) e.stopPropagation();
    setRefLightbox(prev => {
      if (!prev.urls.length) return prev;
      const nextIndex = (prev.index + 1) % prev.urls.length;
      return { ...prev, index: nextIndex };
    });
  }

  function prevRefLightbox(e) {
    if (e) e.stopPropagation();
    setRefLightbox(prev => {
      if (!prev.urls.length) return prev;
      const nextIndex = (prev.index - 1 + prev.urls.length) % prev.urls.length;
      return { ...prev, index: nextIndex };
    });
  }

  // Keyboard support for the lightbox
  useEffect(() => {
    if (!refLightbox.open) return;
    function onKey(e) {
      if (e.key === 'Escape') {
        closeRefLightbox();
      } else if (e.key === 'ArrowRight') {
        nextRefLightbox();
      } else if (e.key === 'ArrowLeft') {
        prevRefLightbox();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [refLightbox.open]);

  // Warn before closing/reloading the page while transfers are active.
  useEffect(() => {
    const warn = (event) => {
      const hasUnsavedPhotos = Object.values(uploadsByShot || {}).flat().some(
        photo => photo.uploadId && getPhotoUploadStatus(photo).status !== 'uploaded'
      );
      if (pendingUploadsRef.current.size === 0 && !hasUnsavedPhotos) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [uploadsByShot, uploadProgressById]);

  // --- Image dimension helper (safe if load fails) ---
  async function getDims(file) {
    return new Promise((resolve) => {
      try {
        const img = new Image();
        img.onload = () => {
          const dims = { width: img.naturalWidth || 0, height: img.naturalHeight || 0 };
          URL.revokeObjectURL(img.src);
          resolve(dims);
        };
        img.onerror = () => {
          URL.revokeObjectURL(img.src);
          resolve({ width: 0, height: 0 });
        };
        img.src = URL.createObjectURL(file);
      } catch {
        resolve({ width: 0, height: 0 });
      }
    });
  }

  // Prefer lightweight Storage thumbnails when displaying saved photos.
  // Full-resolution originals remain available through the View action.
  function ensureThumb(path) {
    if (!path || requestedThumbsRef.current.has(path) || thumbByPath[path]) return;
    requestedThumbsRef.current.add(path);

    (async () => {
      let url = null;
      let thumbnailPath = null;

      if (path.startsWith('refs/')) {
        thumbnailPath = path.replace(/^refs\//, 'ref-thumbs/');
      } else if (path.startsWith('turns/')) {
        thumbnailPath = path.replace(/^turns\//, 'turn-thumbs/');
      }

      if (thumbnailPath) {
        try {
          const candidate = await signPath(thumbnailPath);
          if (candidate) {
            // A signed URL can be issued even if an older thumbnail is missing.
            // Confirm it actually loads before choosing it over the original.
            await new Promise((resolve, reject) => {
              const img = new Image();
              img.onload = resolve;
              img.onerror = reject;
              img.src = candidate;
            });
            url = candidate;
          }
        } catch {
          // Older photos may predate thumbnail generation.
        }
      }

      if (!url) url = await signPath(path);
      if (url) {
        setThumbByPath(prev => prev[path] ? prev : { ...prev, [path]: url });
      }
    })().catch(error => {
      console.warn('Thumbnail loading failed:', error);
      requestedThumbsRef.current.delete(path);
    });
  }

  // ✅ Camera-only: open camera immediately (no bottom-sheet choice)
  function openPicker(shotId, taskId = null) {
    setPickerTaskId(taskId);
    setPickerShot(shotId);
    const el = cameraInputRef.current;
    if (el) el.click();
  }

  // handle file selection from camera input
  function handleGlobalFileChange(e) {
    const files = e.target.files;
    if (files && files.length && pickerShot) {
      addFiles(pickerShot, files, isFixMode ? pickerTaskId : null);
    }
    // reset input so same file can be re-selected
    try { e.target.value = ''; } catch {}
    setPickerShot(null);
    setPickerTaskId(null);
  }

  function openGettingStarted() {
    setDontShowAgain(false);      // default unchecked when opened manually
    setShowGettingStarted(true);
  }

  // --- Translate helper for cleaner reply (Spanish -> English) ---
  async function translateReplyToEnglish() {
    setTranslateReplyError('');
    const text = String(replyOriginal || '').trim();
    if (!text) return;

    setIsTranslatingReply(true);
    try {
      const r = await fetch('/api/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, targetLang: 'en' }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.error || 'Translate failed');

      setReplyTranslated(String(j?.translatedText || '').trim());
    } catch (e) {
      setTranslateReplyError(e?.message || 'Translate failed');
    } finally {
      setIsTranslatingReply(false);
    }
  }

  // --- Translate helper for per-photo note (Spanish -> English) ---
  // New photos use stable uploadId as note key; persisted photos retain storage path.
  async function translatePhotoNoteToEnglish(path) {
    if (!path) return;
    const text = String(cleanerNoteByNewPath[path]?.original || '').trim();
    if (!text) return;

    // set loading + clear error
    setCleanerNoteByNewPath(prev => ({
      ...prev,
      [path]: { ...(prev[path] || {}), isTranslating: true, error: '' }
    }));

    try {
      const r = await fetch('/api/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, targetLang: 'en' }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.error || 'Translate failed');

      setCleanerNoteByNewPath(prev => ({
        ...prev,
        [path]: {
          ...(prev[path] || {}),
          translated: String(j?.translatedText || '').trim(),
          isTranslating: false,
          error: '',
        }
      }));
    } catch (e) {
      setCleanerNoteByNewPath(prev => ({
        ...prev,
        [path]: {
          ...(prev[path] || {}),
          isTranslating: false,
          error: e?.message || 'Translate failed',
        }
      }));
    }
  }

  // --- Load existing photos for this turn (ensures we only bucket into *visible* shots) ---
  useEffect(() => {
    async function loadExisting() {
      if (!turnId || accessStatus !== 'allowed' || !Array.isArray(shots)) return;
      try {
        const r = await fetch(`/api/list-turn-photos?id=${turnId}`, {
          headers: { ...authHeaders() }, // ✅ optional Bearer token (managers)
        });
        if (!r.ok) {
          setAccess({ id: turnId, status: r.status === 401 ? 'signin' : [403, 404].includes(r.status) ? 'denied' : 'error' });
          return;
        }
        const j = await r.json();
        const items = Array.isArray(j.photos) ? j.photos : [];

        if (typeof window !== 'undefined') {
          window.__CAPTURE_DEBUG__ = window.__CAPTURE_DEBUG__ || {};
          window.__CAPTURE_DEBUG__.rawPhotos = items;
          console.log('[capture] /api/list-turn-photos items:', items);
        }

        // Build quick lookups for currently visible shots
        const shotIdSet = new Set(shots.map(s => s.shot_id));
        const areaToShotId = new Map(
          shots.map(s => [String(s.area_key || '').toLowerCase(), s.shot_id])
        );

        // Group by *currently visible* shot; otherwise bucket to __extras__
        const byShot = {};

        for (const it of items) {
          const path = it.path || '';
          if (!path) continue; // only skip truly empty paths

          let targetShot = null;
          // 1) Prefer a valid shot_id if it exists in current shots
          if (it.shot_id && shotIdSet.has(it.shot_id)) {
            targetShot = it.shot_id;
          } else {
            // 2) Else soft-match by area_key only if that area exists in current shots
            const ak = String(it.area_key || '').toLowerCase();
            if (ak && areaToShotId.has(ak)) {
              targetShot = areaToShotId.get(ak);
            }
          }

          // 3) If still not mapped to a visible shot, bucket to __extras__
          if (!targetShot) targetShot = '__extras__';

          // Decide if this row is a FIX photo
          const isFixRow =
            !!(it.is_fix ?? it.isFix ?? it.fix) ||
            (!!it.cleaner_note && it.needs_fix === false);

          // Best-effort captured timestamp from API fields (non-breaking)
          const capturedAt =
            it.captured_at ||
            it.taken_at ||
            it.created_at ||
            it.inserted_at ||
            it.updated_at ||
            null;

          const file = {
            isNewFixDraft: isFixRow && readFixDrafts().includes(path),
            photoId: it.id || it.photo_id || null,
            correctionTaskId: it.correction_task_id || readFixTaskLinks()[path] || null,
            name: path.split('/').pop() || 'photo.jpg',
            url: path,
            width: null,
            height: null,
            shotId: targetShot,
            preview: null,
            isFix: isFixRow,
            cleanerNote: it.cleaner_note ?? it.cleanerNote ?? null,
            managerNote: it.manager_note ?? it.manager_notes ?? it.note ?? null,
            capturedAt: capturedAt,
          };

          (byShot[targetShot] ||= []).push(file);
        }

        setUploadsByShot(prev => {
          const merged = { ...byShot };
          // Do not discard photos captured while the initial fetch was in flight.
          Object.entries(prev).forEach(([shotId, photos]) => {
            const known = new Set((merged[shotId] || []).map(f => f.url));
            const local = (photos || []).filter(f => !!f.uploadId && !known.has(f.url));
            if (local.length) merged[shotId] = [...(merged[shotId] || []), ...local];
          });
          return merged;
        });

        // kick off signing for thumbnails we’ll render
        Object.values(byShot).flat().forEach(f => ensureThumb(f.url));

        // Debug overlay hooks (if you’re using debug=1)
        if (typeof window !== 'undefined' && window.__CAPTURE_DEBUG__) {
          window.__CAPTURE_DEBUG__.byShot = byShot;
        }
      } catch {
        // ignore
      }
    }
    loadExisting();
  }, [turnId, shots, accessStatus]);

  // -------- Load template (required shots) --------
  useEffect(() => {
    let cancelled = false;
    async function loadTemplate() {
      if (!turnId || accessStatus !== 'allowed') return;
      try {
        const r = await fetch(`/api/turn-template?turnId=${turnId}`, { headers: authHeaders(), cache: 'no-store' });
        if (cancelled) return;
        if (!r.ok) {
          setAccess({ id: turnId, status: r.status === 401 ? 'signin' : [403, 404].includes(r.status) ? 'denied' : 'error' });
          return;
        }
        const json = await r.json();
        if (cancelled) return;
        if (!Array.isArray(json.shots)) throw new Error("Invalid checklist response");

        let nextShots = [];
        if (Array.isArray(json.shots) && json.shots.length) {
          nextShots = json.shots.map(s => ({
            shot_id: s.shot_id,
            area_key: s.area_key,
            label: s.label,
            min_count: (Number.isFinite(Number(s.min_count)) ? Number(s.min_count) : 1),
            notes: s.notes || '',
            rules_text: s.rules_text || '',
            // NEW: reference listing / staging photos for this shot (optional)
            reference_paths: Array.isArray(s.reference_paths || s.referencePhotos)
              ? (s.reference_paths || s.referencePhotos)
              : []
          }));
        } else {
          nextShots = DEFAULT_SHOTS;
        }

        // Guarantee at least one visible section
        if (!nextShots.length) {
          nextShots = [{
            shot_id: '__extras__',
            area_key: 'existing_uploads',
            label: 'Additional uploads',
            min_count: 0,
            notes: 'Previously uploaded',
            rules_text: ''
          }];
        }

        setTemplateRules(json.rules || { property: '', template: '' });
        setShots(nextShots);

        // optional debug
        if (typeof window !== 'undefined') {
          window.__CAPTURE_DEBUG__ = window.__CAPTURE_DEBUG__ || {};
          window.__CAPTURE_DEBUG__.shots = nextShots;
        }
      } catch {
        if (!cancelled) setAccess({ id: turnId, status: 'error' });
      }
    }
    loadTemplate();
    return () => { cancelled = true; };
  }, [turnId, accessStatus]);

  // --- Fetch needs-fix notes (overall + per-photo) for the banner ---
  useEffect(() => {
    if (!turnId || accessStatus !== 'allowed') return;
    (async () => {
      try {
        const r = await fetch(`/api/turns/${turnId}/notes`);
        if (!r.ok) return;
        const j = await r.json().catch(() => ({}));
        const overall =
          j.overall_note || j?.notes?.overall || j.overall || '';
        const list =
          (Array.isArray(j.items) ? j.items :
          Array.isArray(j?.notes?.items) ? j.notes.items :
          Array.isArray(j.photos) ? j.photos : []);
        const byPath = {};
        list.forEach(it => { if (it?.path && (it.note || it.notes)) byPath[it.path] = it.note || it.notes; });
        setFixNotes({ byPath, overall: String(overall || ''), count: Object.keys(byPath).length });
      } catch {}
    })();
  }, [turnId, accessStatus]);

  // Active findings are the ONLY source of outstanding correction tasks.
  // The older /notes endpoint may include historical notes and must not drive this UI.
  useEffect(() => {
    if (!turnId || accessStatus !== 'allowed' || !isFixMode) return;
    let cancelled = false;
    setTasksLoading(true);
    setTasksError('');
    (async () => {
      try {
        const response = await fetch(`/api/turns/${encodeURIComponent(turnId)}/findings`);
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || 'Could not load outstanding corrections');
        const rows = Array.isArray(payload.findings) ? payload.findings : [];
        const tasks = rows.map((r, index) => ({
          ...r,
          correction_task_id: r.correction_task_id || r.id || null,
          key: r.correction_task_id || r.id || `legacy-${index}`,
          managerText: r.note_sent || r.note_translated || r.note_original || r.note || '',
        }));
        // Rejection feedback is stored separately from the original finding.
        // Overlay the newest rejected decision so the cleaner sees the current
        // instruction without losing the original finding's audit trail.
        const decisionResponse = await fetch(`/api/turns/${encodeURIComponent(turnId)}/correction-decision`);
        if (!decisionResponse.ok) throw new Error('Could not load correction feedback');
        const decisionPayload = await decisionResponse.json();
        if (!cancelled) setCorrectionDecisions(Array.isArray(decisionPayload.decisions) ? decisionPayload.decisions : []);
        const latestByTask = new Map();
        for (const d of (decisionPayload.decisions || [])) latestByTask.set(d.correction_task_id, d);
        const updatedTasks = tasks.map(t => {
          const d = latestByTask.get(t.correction_task_id);
          return d?.decision === 'rejected' ? {
            ...t, managerText: d.note_sent || d.note_translated || d.note_original || d.note || t.managerText,
          } : t;
        });
        if (!cancelled) setActiveTasks(updatedTasks);
      } catch (error) {
        if (!cancelled) setTasksError(error.message || 'Unable to load correction tasks');
      } finally {
        if (!cancelled) setTasksLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [turnId, isFixMode, accessStatus]);

  // Show Getting Started modal (only if user hasn't dismissed it before)
  useEffect(() => {
    if (!turnId || accessStatus !== 'allowed') return;
    if (typeof window === 'undefined') return;

    const already = safeGetLS(gettingStartedKey) === '1';
    if (!already) {
      setShowGettingStarted(true);
    }
  }, [turnId, gettingStartedKey, accessStatus]);

  // -------- Add files (quality + upload to Storage) --------

  // Each photo is shown immediately; uploads run independently in the background.
  async function addFiles(shotId, fileList, taskId = null) {
    const files = Array.from(fileList || []);
    for (const f of files) {
      // Create the local preview before any network request.
      const uploadId = createUploadId();
      if (taskId) uploadTaskRef.current.set(uploadId, taskId);
      const preview = URL.createObjectURL(f);
      const capturedAt = new Date().toISOString();
      const localPath = `pending:${uploadId}`;
      setScanStatus('idle');
      setScanIssues([]);
      setScanIssuesByArea({});
      setScanMessage('');
      addPendingPhoto(shotId, {
        uploadId, name: f.name, shotId, url: localPath,
        width: null, height: null, preview, isFix: isFixMode, capturedAt,
        correctionTaskId: taskId,
      });
      updateUploadProgress(uploadId, 'uploading', 0);
      uploadFilesRef.current.set(uploadId, f);

      // Validation and transfer run in the background, without holding the camera UI.
      startPhotoUpload(shotId, uploadId, f);
    }
  }

  function startPhotoUpload(shotId, uploadId, file) {
    // Mark immediately, so navigation protection includes the URL request.
    pendingUploadsRef.current.set(uploadId, true);
    updateUploadProgress(uploadId, 'uploading', 0);

    const task = (async () => {
      try {
        const dims = await getDims(file);
        if (removedUploadIdsRef.current.has(uploadId)) return;
        const longest = Math.max(dims.width, dims.height);
        if (longest > 0 && longest < 1024) {
          throw new Error(`Photo too small: ${dims.width}×${dims.height}; minimum longest side is 1024px.`);
        }
        if (file.size > 6 * 1024 * 1024) {
          throw new Error('Photo exceeds the 6MB upload limit. Retake with a smaller file.');
        }
        updatePendingPhoto(shotId, uploadId, { width: dims.width, height: dims.height });

        const resp = await fetch('/api/upload-url', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            turnId, shotId, filename: file.name, mime: file.type || 'image/jpeg',
          }),
        });
        if (!resp.ok) throw new Error(`Upload URL request failed (${resp.status})`);
        const meta = await resp.json();
        const finalPath = meta.path || meta.storage_path || '';
        if (!finalPath) throw new Error('Upload target missing (no storage path).');
        if (removedUploadIdsRef.current.has(uploadId)) return;

        const traceId = Math.random().toString(36).slice(2, 8);
        const tried = [];
        let done = false;
        const trace = (obj) => {
          try {
            if (typeof window !== 'undefined' && window.__CAPTURE_DEBUG__) {
              window.__CAPTURE_DEBUG__.lastUpload = {
                ...(window.__CAPTURE_DEBUG__.lastUpload || {}),
                [traceId]: { name: file.name, path: finalPath, ...obj },
              };
            }
          } catch {}
          console.debug('[capture upload]', traceId, obj);
        };

        // Keep the original preferred proxy PUT and signed POST fallback.
        if (meta.uploadUrl) {
          try {
            const up = await uploadWithProgress(meta.uploadUrl, {
              method: 'PUT',
              headers: { 'Content-Type': meta.mime || 'application/octet-stream' },
              body: file,
            }, uploadId);
            tried.push(`proxy:${up.status}`);
            if (up.ok) {
              done = true;
              trace({ via: 'proxy', status: up.status });
            } else {
              trace({ via: 'proxy', status: up.status, err: (up.text || '').slice(0, 200) });
            }
          } catch (e) {
            tried.push(`proxy:${e?.message || 'network error'}`);
            trace({ via: 'proxy', err: e?.message || 'network error' });
          }
        }

        if (!done && meta.signedUploadUrl && !removedUploadIdsRef.current.has(uploadId)) {
          updateUploadProgress(uploadId, 'uploading', 0);
          const fd = new FormData();
          fd.append('file', file);
          if (meta.token) fd.append('token', meta.token);
          try {
            const up2 = await uploadWithProgress(meta.signedUploadUrl, {
              method: 'POST', body: fd,
            }, uploadId);
            tried.push(`signed:${up2.status}`);
            if (up2.ok) {
              done = true;
              trace({ via: 'signed', status: up2.status });
            } else {
              trace({ via: 'signed', status: up2.status, err: (up2.text || '').slice(0, 200) });
            }
          } catch (e) {
            tried.push(`signed:${e?.message || 'network error'}`);
            trace({ via: 'signed', err: e?.message || 'network error' });
          }
        }

        if (removedUploadIdsRef.current.has(uploadId)) return;
        if (!done) throw new Error(`All upload paths failed (${tried.join(', ')}).`);
        updateUploadProgress(uploadId, 'registering', 99);
        const shotIsUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(shotId));
        const reg = await fetch('/api/register-turn-photo', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: JSON.stringify({
            turnId, shotId: shotIsUuid ? shotId : '',
            path: finalPath, isFix: isFixMode,
            width: dims.width, height: dims.height, bytes: file.size,
          }),
        });
        const regBody = await reg.json().catch(() => ({}));
        if (!reg.ok) throw new Error(regBody.error || `Photo registration failed (${reg.status})`);
        if (removedUploadIdsRef.current.has(uploadId)) return;
        if (isFixMode) {
          addFixDraft(finalPath);
          saveFixTaskLink(finalPath, uploadTaskRef.current.get(uploadId));
          setCleanerNoteByNewPath(prev => {
            if (!prev[uploadId]) return prev;
            const next = { ...prev, [finalPath]: prev[uploadId] };
            delete next[uploadId];
            return next;
          });
        }
        updatePendingPhoto(shotId, uploadId, {
          url: finalPath, isNewFixDraft: isFixMode, registered: true,
          correctionTaskId: uploadTaskRef.current.get(uploadId) || null,
        });
        updateUploadProgress(uploadId, 'uploaded', 100);

        // Best-effort thumbnail upload AFTER the original is registered.
        // Do not block cleaner submission, change progress, or mark the original as failed.
        // The proxy checks that the matching original exists and that this cleaner is authorized.
        if (finalPath.startsWith('turns/')) {
          const thumbPath = finalPath.replace(/^turns\//, 'turn-thumbs/');
          void (async () => {
            try {
              const thumbnail = await createTurnThumbnail(file);
              if (thumbnail.size > 1024 * 1024) throw new Error('Thumbnail exceeds 1 MB');
              const controller = new AbortController();
              const timeout = setTimeout(() => controller.abort(), 10000);
              try {
                const response = await fetch(
                  `/api/upload-proxy?path=${encodeURIComponent(thumbPath)}&bucket=${encodeURIComponent(meta.bucket || 'photos')}`,
                  {
                    method: 'PUT',
                    headers: { 'Content-Type': 'image/jpeg', ...authHeaders() },
                    body: thumbnail,
                    signal: controller.signal,
                  }
                );
                if (!response.ok) {
                  throw new Error(`Thumbnail upload failed (${response.status})`);
                }
              } finally {
                clearTimeout(timeout);
              }
            } catch (error) {
              console.warn('[capture] Optional turnover thumbnail failed:', error?.message || error);
            }
          })();
        }

        uploadFilesRef.current.delete(uploadId);
        uploadTaskRef.current.delete(uploadId);
      } catch (e) {
        if (!removedUploadIdsRef.current.has(uploadId)) {
          console.warn('[capture addFiles] upload error:', e?.message || e);
          updateUploadProgress(uploadId, 'failed', 0);
        }
      } finally {
        pendingUploadsRef.current.delete(uploadId);
      }
    })();
    // Keep a reference for debugging; the Map entry is removed in finally.
    return task;
  }

  function retryPhotoUpload(shotId, photo) {
    const uploadId = photo?.uploadId;
    if (!uploadId || pendingUploadsRef.current.has(uploadId)) return;
    const file = uploadFilesRef.current.get(uploadId);
    if (!file) {
      alert('The original photo is no longer available. Please retake it.');
      return;
    }
    startPhotoUpload(shotId, uploadId, file);
  }

  // Remove initial-capture drafts; never delete correction photos or submitted originals.
  async function removePhoto(shotId, fileToRemove) {
    if (isFixMode && (fileToRemove.isFix || !fileToRemove.uploadId)) {
      alert('Saved correction and original photos are protected. Add another correction photo instead.');
      return;
    }
    const uploadId = fileToRemove.uploadId;
    const path = fileToRemove.url || '';
    const isStored = path.startsWith(`turns/${turnId}/`);
    if (deletingPaths[path]) return;

    if (uploadId && pendingUploadsRef.current.has(uploadId) && isStored) {
      alert('Please wait until this photo finishes uploading before removing it.');
      return;
    }
    if (uploadId && pendingUploadsRef.current.has(uploadId)) {
      // Abort an unfinished transfer. Registration may race; keep the card until
      // the transfer finishes rather than pretending a stored object was removed.
      removedUploadIdsRef.current.add(uploadId);
      const xhr = activeXhrsRef.current.get(uploadId);
      if (xhr) xhr.abort();
    }

    if (isStored) {
      setDeletingPaths(prev => ({ ...prev, [path]: true }));
      try {
        const response = await fetch('/api/delete-turn-photo', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: JSON.stringify({ turnId, path }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || `Delete failed (${response.status})`);
      } catch (error) {
        alert(`Unable to remove photo: ${error.message || error}`);
        setDeletingPaths(prev => { const next = { ...prev }; delete next[path]; return next; });
        return;
      }
      removeFixDraft(path);
    }

    if (uploadId) {
      removedUploadIdsRef.current.add(uploadId);
      uploadFilesRef.current.delete(uploadId);
      setUploadProgressById(prev => {
        const next = { ...prev }; delete next[uploadId]; return next;
      });
    }
    try { if (fileToRemove.preview) URL.revokeObjectURL(fileToRemove.preview); } catch {}
    setUploadsByShot(prev => ({
      ...prev,
      [shotId]: (prev[shotId] || []).filter(f =>
        uploadId ? f.uploadId !== uploadId : f.url !== path),
    }));
    setCleanerNoteByNewPath(prev => {
      const next = { ...prev };
      delete next[uploadId || path];
      return next;
    });
    setDeletingPaths(prev => { const next = { ...prev }; delete next[path]; return next; });
    setScanStatus('idle');
  }

  // -------- AI Scan: PRECHECK + VISION + mark scan-done --------
  async function runAiScan() {
    // Do not scan photos that are still uploading or have failed.
    const incompleteUploads = Object.values(uploadsByShot || {})
      .flat()
      .filter(photo => {
        const { status } = getPhotoUploadStatus(photo);
        return status !== 'uploaded';
      });
    
    if (incompleteUploads.length > 0 || pendingUploadsRef.current.size > 0) {
      const failedCount = incompleteUploads.filter(
        photo => getPhotoUploadStatus(photo).status === 'failed'
      ).length;
    
      alert(
        failedCount > 0
          ? `${failedCount} photo upload(s) failed. Remove or retry them before running the AI scan.`
          : `Please wait for ${Math.max(incompleteUploads.length, pendingUploadsRef.current.size)} photo upload(s) to finish before running the AI scan.`
      );
      return;
    }
    if (!turnId) return;
    if (!Array.isArray(shots) || shots.length === 0) {
      alert('No checklist sections are loaded yet. Please wait a moment and try again.');
      return;
    }

    // Flatten all current photos from uploadsByShot
    const allFiles = [];
    const uploads = uploadsByShot || {};
    const shotsArr = Array.isArray(shots) ? shots : [];

    shotsArr.forEach(s => {
      const files = uploads[s.shot_id] || [];
      files.forEach(f => {
        allFiles.push({ file: f, shot: s });
      });
    });

    if (!allFiles.length) {
      alert('No photos to scan yet. Please add at least one photo first.');
      return;
    }

    setScanStatus('running');
    setScanMessage('Running AI Scan…');
    setScanIssues([]);
    setScanIssuesByArea({});
    setScanProgress(5);

    let progress = 5;
    const timer = setInterval(() => {
      // creep toward 90% while we wait for the backend
      progress = Math.min(progress + Math.random() * 12, 90);
      setScanProgress(progress);
    }, 400);

    try {
      // 1) Build payload for pre-check
      const uploadsByArea = {};
      const requiredList = shotsArr.map(s => ({
        key: s.area_key || s.shot_id,
        title: s.label,
        minPhotos: getMinCount(s),
      }));

      for (const { file, shot } of allFiles) {
        const key = shot.area_key || shot.shot_id || 'unknown';
        if (!uploadsByArea[key]) uploadsByArea[key] = [];
        uploadsByArea[key].push({
          name: file.name || (file.url ? file.url.split('/').pop() : 'photo'),
        });
      }

      const preResp = await fetch('/api/vision-precheck', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uploadsByArea,
          required: requiredList,
        }),
      });
      const preJson = await preResp.json().catch(() => ({}));
      const preFlags = Array.isArray(preJson.flags) ? preJson.flags : [];

      // 2) Build payload for vision-scan
      const scanItems = allFiles.map(({ file, shot }) => ({
        url: file.url,
        area_key: shot.area_key || shot.shot_id || 'unknown',
        label: shot.label,
        notes: shot.notes || '',
      }));

      const scanResp = await fetch('/api/vision-scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: scanItems }),
      });
      const scanJson = await scanResp.json().catch(() => ({}));
      const results = Array.isArray(scanJson.results) ? scanJson.results : [];

      // Build both the flat summary list and a per-area map
      const visionIssues = [];
      const issuesByArea = {};

      for (const r of results) {
        const rawArea = r.area_key || r.area || '';
        const areaLabel = rawArea || 'Area';
        const areaKey = (rawArea || '').toLowerCase() || 'unknown-area';

        const issues = Array.isArray(r.issues) ? r.issues : [];
        if (!issuesByArea[areaKey]) issuesByArea[areaKey] = [];

        for (const issue of issues) {
          if (!issue || !issue.label) continue;
          const sev = issue.severity || 'info';

          // Full message (for summary at bottom)
          const summaryMsg = `${areaLabel}: ${issue.label} (${sev})`;
          visionIssues.push(summaryMsg);

          // Short message for per-area box
          const shortMsg = `${issue.label} (${sev})`;
          issuesByArea[areaKey].push(shortMsg);
        }
      }

      setScanIssuesByArea(issuesByArea);

      const allIssues = [...preFlags, ...visionIssues];

      // 3) Mark scan-done in the DB
      try {
        await fetch(`/api/turns/${encodeURIComponent(turnId)}/scan-done`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passed: allIssues.length === 0 }),
        });
      } catch (e) {
        console.warn('scan-done failed (non-fatal):', e?.message || e);
      }

      // Finish the progress bar smoothly
      setScanProgress(100);

      const hasVisionIssues = visionIssues.length > 0;

      if (!hasVisionIssues) {
        // No per-photo AI issues → show the happy message
        setScanStatus('ready');
        setScanIssues([]); // no warning bullets needed
        setScanMessage('🎉 Congratulations: AI Scan found no issues.');
      } else {
        // At least one real AI photo issue → show warning + bullets (preFlags + visionIssues)
        setScanStatus('ready');
        setScanIssues(allIssues);
        setScanMessage(
          'WARNING: AI Scan found potential issues. Please see the AI notes above.\n\n' +
          allIssues.map(x => `• ${x}`).join('\n')
        );
      }
    } catch (e) {
      console.error('runAiScan error:', e);
      setScanStatus('idle');
      setScanProgress(0);
      setScanIssuesByArea({});
      setScanMessage('AI Scan failed. You can still submit, but consider trying again if you need the extra check.');
    } finally {
      clearInterval(timer);
    }
  }

  // -------- Submit initial turn --------
  async function submitAll() {
    if (submitting) return;
    // Prevent submission while photos are uploading or have failed.
    const incompleteUploads = Object.values(uploadsByShot || {})
      .flat()
      .filter(photo => getPhotoUploadStatus(photo).status !== 'uploaded');
    
    if (incompleteUploads.length > 0 || pendingUploadsRef.current.size > 0) {
      const failedCount = incompleteUploads.filter(
        photo => getPhotoUploadStatus(photo).status === 'failed'
      ).length;
    
      alert(
        failedCount > 0
          ? `${failedCount} photo upload(s) failed. Remove or retry them before submitting.`
          : `Please wait for ${Math.max(incompleteUploads.length, pendingUploadsRef.current.size)} photo upload(s) to finish before submitting.`
      );
      return;
    }
    // minimal: ensure each shot meets min_count
    const unmet = (shots || []).filter(s => getMinCount(s) > (uploadsByShot[s.shot_id] || []).filter(f => getPhotoUploadStatus(f).status === 'uploaded').length);
    if (unmet.length) {
      alert('Please add required photos before submitting:\n' + unmet.map(a => `• ${a.label}`).join('\n'));
      return;
    }

    // If AI Scan never ran, warn but allow override
    if (scanStatus === 'idle') {
      const cont = window.confirm(
        'AI Scan has not been run for this turn.\n\n' +
        'AI Scan can help catch missing photos or issues before your manager sees them.\n\n' +
        'Click OK to submit anyway, or Cancel to go back and run AI Scan first.'
      );
      if (!cont) return;
    }

    // If AI Scan ran and reported issues, show WARNING confirm
    if (scanIssues.length) {
      const cont = window.confirm(
        'WARNING: AI Scan reported potential issues:\n\n' +
        scanIssues.map(x => `• ${x}`).join('\n') +
        '\n\nClick OK to confirm you have reviewed these and still want to submit.'
      );
      if (!cont) return;
    }

    setSubmitting(true);
    try {
      const photos = Object.values(uploadsByShot).flat().map(f => ({
        url: f.url, shotId: f.shotId, area_key: null
      }));
      const resp = await fetch('/api/submit-turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ turnId, photos })
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        alert('Submit failed: ' + (err.error || resp.statusText));
        return;
      }
      window.location.href = `/turns/${turnId}/done`;
    } finally {
      setTimeout(() => setSubmitting(false), 300);
    }
  }

  // -------- Submit ONLY fixes (new photos + per-photo notes) --------
  async function submitFixes() {
    if (submitting) return;
    // Prevent submitting fixes while photo uploads are incomplete.
    const incompleteUploads = Object.values(uploadsByShot || {})
      .flat()
      .filter(photo => getPhotoUploadStatus(photo).status !== 'uploaded');
    
    if (incompleteUploads.length > 0 || pendingUploadsRef.current.size > 0) {
      const failedCount = incompleteUploads.filter(
        photo => getPhotoUploadStatus(photo).status === 'failed'
      ).length;
    
      alert(
        failedCount > 0
          ? `${failedCount} photo upload(s) failed. Remove or retry them before submitting fixes.`
          : `Please wait for ${Math.max(incompleteUploads.length, pendingUploadsRef.current.size)} photo upload(s) to finish before submitting fixes.`
      );
      return;
    }

    if (tasksLoading || tasksError || !activeTasks.length) {
      alert(tasksError || 'Outstanding correction tasks are not ready. Refresh and try again.');
      return;
    }
    const allFiles = Object.values(uploadsByShot).flat();
    const newFixFiles = allFiles.filter(f =>
      !!f.isFix && (!!f.preview || !!f.isNewFixDraft) &&
      getPhotoUploadStatus(f).status === 'uploaded'
    );
    const validTaskIds = new Set(activeTasks.map(t => t.correction_task_id).filter(Boolean));
    const newPhotos = newFixFiles.map(f => {
      const noteObj = cleanerNoteByNewPath[f.url] || cleanerNoteByNewPath[f.uploadId] || {};
      const no = String(noteObj.original || '').trim();
      const nt = String(noteObj.translated || '').trim();
      const taskId = f.correctionTaskId || (validTaskIds.size === 1 ? [...validTaskIds][0] : null);
      return {
        url: f.url,
        shotId: f.shotId,
        correction_task_id: taskId,
        note: nt || no || null,
        note_original: no || null,
        note_translated: nt || null,
        note_original_lang: no ? 'es' : null,
        note_translated_lang: nt ? 'en' : null,
      };
    });
    if (newPhotos.some(p => !p.correction_task_id || !validTaskIds.has(p.correction_task_id))) {
      alert('A correction photo is not linked to an active task. Please refresh and retake that photo.');
      return;
    }
    const submittedIds = new Set(newPhotos.map(p => p.correction_task_id));
    if (validTaskIds.size !== submittedIds.size) {
      alert('Please upload at least one correction photo for EACH outstanding task.');
      return;
    }

    const ro = (replyOriginal || '').trim();      // Spanish original
    const rt = (replyTranslated || '').trim();    // English translated (editable)

    // What gets sent/displayed to the manager
    const replySent = (rt || ro || '').trim();

    // ✅ Hard stop: must have at least one NEW FIX photo
    if (newPhotos.length === 0) {
      alert('Please add at least one NEW FIX photo before submitting fixes.');
      return;
    }

    setSubmitting(true);
    try {
      const resp = await fetch('/api/turns/submit-fix', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          turn_id: turnId,

          // Legacy (manager-facing): prefer English if present
          reply: replySent,

          // New bilingual fields for history
          reply_original: ro || null,
          reply_translated: rt || null,
          reply_original_lang: ro ? 'es' : null,
          reply_translated_lang: rt ? 'en' : null,

          photos: newPhotos,
        })
      });

      const json = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        alert('Submit fixes failed: ' + (json.error || resp.statusText));
        return;
      }

      clearFixDrafts();
      clearFixTaskLinks();
      try { window.localStorage.removeItem(fixNotesDraftKey); } catch {}
      alert('Fixes submitted for review ✅');
      window.location.href = '/capture';
    } finally {
      setTimeout(() => setSubmitting(false), 200);
    }
  }

  // -------- Render --------
  const debugOn = (() => {
    try { return new URLSearchParams(window.location.search).get('debug') === '1'; }
    catch { return false; }
  })();

  if (!turnId || accessStatus !== 'allowed' || !Array.isArray(shots)) {
    const denied = accessStatus === 'denied';
    const signin = accessStatus === 'signin';
    const failed = accessStatus === 'error';
    const blocked = denied || signin || failed;
    return (
      <ChromeDark title="Start Taking Photos" headerAction={<CleanerMenu />}>
        <section style={ui.sectionGrid}>
          <div style={{ ...ui.card, textAlign: 'center', padding: 32 }}>
            <h2 style={{ color: denied ? '#f87171' : '#e5e7eb' }}>
              {denied ? 'Access denied' : signin ? 'Sign in required' : failed ? 'Unable to load turnover' : 'Loading…'}
            </h2>
            {blocked && <>
              <p style={{ color: '#cbd5e1' }}>
                {denied ? 'You are not authorized to access this turnover.' : signin ? 'Please verify your phone to continue.' : 'Please try again. Your checklist could not be loaded.'}
              </p>
              {failed && <ThemedButton onClick={() => window.location.reload()}>Try again</ThemedButton>}
              <div style={{ marginTop: 12 }}>
                <ThemedButton onClick={() => { window.location.href = '/cleaner/turns'; }}>Return to My Turns</ThemedButton>
              </div>
            </>}
          </div>
        </section>
      </ChromeDark>
    );
  }

  const hasFixes = isFixMode ? activeTasks.length > 0 : (fixNotes?.count || 0) > 0;
  const renderShots = Array.isArray(shots) ? shots : [];

  const hasNewFixPhoto = Object.values(uploadsByShot || {})
    .flat()
    .some(f => !!f.isFix && (!!f.preview || !!f.isNewFixDraft) && getPhotoUploadStatus(f).status === 'uploaded');
  const taskPhotoCounts = Object.values(uploadsByShot || {}).flat()
    .filter(f => f.isFix && (f.preview || f.isNewFixDraft) && getPhotoUploadStatus(f).status === 'uploaded')
    .reduce((acc, f) => {
      const id = f.correctionTaskId || (activeTasks.length === 1 ? activeTasks[0].correction_task_id : null);
      if (id) acc[id] = (acc[id] || 0) + 1;
      return acc;
    }, {});
  const allTasksHavePhotos = activeTasks.length > 0 && activeTasks.every(t => taskPhotoCounts[t.correction_task_id] > 0);

  return (
    <ChromeDark title="Start Taking Photos" headerAction={<CleanerMenu />}>
      <div style={{ padding: '8px 16px 12px' }}>
        <span style={{ color: '#cbd5e1', fontSize: 13 }}>
          {templateRules?.property ? `Property: ${templateRules.property} · ` : ''}
          {isFixMode ? 'Correction review' : 'Photo capture'}
          {turnId ? ` · Turn ${turnId.slice(0, 8)}` : ''}
        </span>
      </div>
      <section style={ui.sectionGrid}>
        <div style={ui.card}>
          {/* Getting Started modal (Cleaner) */}
          {showGettingStarted && (
            <div
              style={{
                position: 'fixed',
                inset: 0,
                zIndex: 10050,
                background: 'rgba(0,0,0,0.72)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 16
              }}
              onClick={() => {
                // click outside closes (same as dismiss, but doesn't persist unless checkbox checked)
                setShowGettingStarted(false);
              }}
            >
              <div
                onClick={(e) => e.stopPropagation()}
                style={{
                  width: 'min(720px, 100%)',
                  borderRadius: 16,
                  border: '1px solid #334155',
                  background: '#0b1220',
                  boxShadow: '0 20px 80px rgba(0,0,0,0.6)',
                  padding: 16
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center' }}>
                  <div style={{ fontSize: 18, fontWeight: 800, color: '#e5e7eb' }}>
                    Getting Started
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setShowGettingStarted(false);
                      if (dontShowAgain) safeSetLS(gettingStartedKey, '1');
                    }}
                    style={{
                      ...ui.btnSecondary,
                      padding: '6px 10px',
                      borderRadius: 999,
                      border: '1px solid #334155',
                      background: '#0f172a',
                      color: '#cbd5e1'
                    }}
                  >
                    ✕
                  </button>
                </div>

                {String(tab || '').toLowerCase() === 'needs-fix' ? (
                  <div style={{ marginTop: 12, color: '#cbd5e1', fontSize: 14, lineHeight: 1.5 }}>
                    <div style={{ fontWeight: 800, marginBottom: 6 }}>You’re in “Needs Fix” mode</div>
                    <ul style={{ margin: 0, paddingLeft: 18 }}>
                      <li>Look for photos marked <b style={{ color: '#fcd34d' }}>Needs fix</b> (your manager left notes).</li>
                      <li>Tap <b>Add Correction Photo</b> and upload a new “FIX” photo for the issue you corrected.</li>
                      <li>Optional: add a note to the manager (Spanish → Translate to English).</li>
                      <li>When you’re done, tap <b>Submit Fixes</b> to send the updates back for review.</li>
                    </ul>
                  </div>
                ) : (
                  <div style={{ marginTop: 12, color: '#cbd5e1', fontSize: 14, lineHeight: 1.5 }}>
                    <div style={{ fontWeight: 800, marginBottom: 6 }}>Capture flow (new turn)</div>
                    <ul style={{ margin: 0, paddingLeft: 18 }}>
                      <li>For each section, tap <b>Add photo</b> and take clear, well-lit pictures.</li>
                      <li>Try to match any <b>reference photos</b> shown (how the area should look).</li>
                      <li>When finished, tap <b>Run AI Scan</b> to catch issues before submitting.</li>
                      <li>Tap <b>Submit Turn</b> when all required photos are uploaded.</li>
                    </ul>
                  </div>
                )}

                <div style={{ marginTop: 14, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', userSelect: 'none' }}>
                    <input
                      type="checkbox"
                      checked={dontShowAgain}
                      onChange={(e) => setDontShowAgain(!!e.target.checked)}
                      style={{ transform: 'scale(1.1)' }}
                    />
                    <span style={{ color: '#94a3b8', fontSize: 13 }}>Don’t show this again</span>
                  </label>

                  <div style={{ flex: 1 }} />

                  <button
                    type="button"
                    onClick={() => {
                      setShowGettingStarted(false);
                      if (dontShowAgain) safeSetLS(gettingStartedKey, '1');
                    }}
                    style={{
                      ...ui.btnPrimary,
                      padding: '10px 14px',
                      borderRadius: 12
                    }}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Property name + Help */}
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <h2 style={{ textAlign:'center', margin:'0 0 4px', color: ui.title?.color || '#fff', fontWeight:700 }}>
              {templateRules?.property || ''}
            </h2>

            <button
              type="button"
              onClick={openGettingStarted}
              style={{
                position: 'absolute',
                right: 0,
                top: '50%',
                transform: 'translateY(-50%)',
                ...ui.btnSecondary,
                padding: '6px 10px',
                borderRadius: 999,
                border: '1px solid #334155',
                background: '#0f172a',
                color: '#cbd5e1'
              }}
              title="Help / Getting Started"
              aria-label="Help / Getting Started"
            >
              ❓ Help
            </button>
          </div>

          {/* Needs-fix banner (if any) */}
          {!isFixMode && hasFixes && !hideFixBanner && (
            <div
              style={{
                marginTop: 10, padding: '10px 12px',
                border: '1px solid #d97706', background: '#4a2f04',
                color: '#fcd34d', borderRadius: 10,
              }}
            >
              <div style={{ fontWeight: 700, marginBottom: 4 }}>
                {fixNotes.count} {fixNotes.count === 1 ? 'photo needs' : 'photos need'} fixes
              </div>
              {fixNotes.overall ? (
                <div style={{ fontSize: 13, lineHeight: 1.35 }}>{fixNotes.overall}</div>
              ) : null}
              <div style={{ marginTop: 8 }}>
                <button
                  type="button"
                  onClick={() => setHideFixBanner(true)}
                  style={{ ...ui.btnSecondary, padding: '6px 10px' }}
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {/* Keep the page open until all transfers finish. */}
          {Object.values(uploadsByShot || {}).flat().some(
            f => f.uploadId && getPhotoUploadStatus(f).status !== 'uploaded'
          ) && (
            <div style={{ marginTop: 10, padding: '10px 12px', borderRadius: 8,
              border: '1px solid #2563eb', background: '#0f1e36',
              color: '#bfdbfe', fontSize: 13 }}>
              Photos are being uploaded or need attention. You can keep taking photos,
              but please keep this page open until all uploads say Uploaded.
            </div>
          )}

          {/* Focused correction tasks: never render historical photo sections here. */}
          {isFixMode && (
            <div style={{ marginTop: 16 }}>
              <h3 style={{ marginBottom: 8 }}>Outstanding corrections ({activeTasks.length})</h3>
              {tasksLoading && <p>Loading manager feedback…</p>}
              {tasksError && <p style={{ color: '#fca5a5' }}>{tasksError}</p>}
              {!tasksLoading && !tasksError && !activeTasks.length &&
                <p>No active corrections were found. Please contact your manager before submitting.</p>}
              {activeTasks.map((task, index) => {
                const source = Object.values(uploadsByShot).flat().find(f =>
                  (task.photo_id && f.photoId === task.photo_id) || f.url === task.path
                );
                const shot = renderShots.find(s => s.shot_id === source?.shotId) ||
                  renderShots.find(s => String(s.area_key || '').toLowerCase() === String(task.area_key || '').toLowerCase());
                const shotId = shot?.shot_id || source?.shotId || '__extras__';
                const photos = Object.values(uploadsByShot).flat().filter(f =>
                  f.isFix && (f.preview || f.isNewFixDraft) &&
                  (f.correctionTaskId === task.correction_task_id ||
                    (activeTasks.length === 1 && !f.correctionTaskId))
                );
                // Historical correction attempts are read-only. Match by stable task ID or
                // the photo IDs recorded in correction decisions; never treat them as drafts.
                const taskDecisions = correctionDecisions.filter(d => d.correction_task_id === task.correction_task_id);
                const decisionPhotoIds = new Set(taskDecisions.map(d => d.photo_id).filter(Boolean));
                const historyPhotos = Object.values(uploadsByShot).flat()
                  .filter(f => f.isFix && !f.preview && !f.isNewFixDraft &&
                    (f.correctionTaskId === task.correction_task_id || (f.photoId && decisionPhotoIds.has(f.photoId))))
                  .sort((a, b) => new Date(a.capturedAt || 0) - new Date(b.capturedAt || 0));
                const decisionsForPhoto = f => taskDecisions.filter(d => d.photo_id && d.photo_id === f.photoId);
                // Flagged photos load on demand, so an unavailable thumbnail cannot silently fail.
                return (
                  <details key={task.key} open={true} style={{ padding: 14, marginBottom: 14, border: '1px solid #3b82f6', borderRadius: 12, background: '#111c2e' }}>
                    <summary style={{ color: '#bfdbfe', fontWeight: 800, marginBottom: 12, cursor: 'pointer', padding: '4px 0', lineHeight: 1.5 }}>
                      Correction {index + 1} — {shot?.label || task.label || 'Photo correction'}
                      <span style={{ display: 'block', marginLeft: 20, fontSize: 12, color: '#fbbf24', fontWeight: 600 }}>Action needed · {historyPhotos.length} previous attempt(s)</span>
                    </summary>
                    <div style={{ whiteSpace: 'pre-wrap', marginBottom: 12, color: '#fef3c7' }}>
                      {task.managerText || 'Manager requested a correction.'}
                    </div>
                    {task.path && (
                      <details style={{ marginBottom: 12, padding: 10, background: '#0b1220', border: '1px solid #475569', borderRadius: 10 }}>
                        <summary style={{ fontSize: 13, fontWeight: 700, cursor: 'pointer', marginBottom: 8, color: '#cbd5e1' }}>Original flagged photo · View</summary>
                        {thumbByPath[task.path] && <img src={thumbByPath[task.path]} alt="Photo needing correction" style={{ width: 180, maxWidth: '100%', borderRadius: 8 }} onError={() => setThumbByPath(prev => { const next = { ...prev }; delete next[task.path]; return next; })} />}
                        <div><ThemedButton kind="secondary" onClick={() => viewFlaggedPhoto(task.path)}>View full-size photo</ThemedButton></div>
                      </details>
                    )}
                    <div style={{ marginBottom: 14, padding: 12, background: '#101d30', border: '1px solid #334155', borderRadius: 12 }}>
                      <div style={{ fontWeight: 800, color: '#bfdbfe', marginBottom: 8 }}>Previous correction attempts ({historyPhotos.length})</div>
                      {historyPhotos.length === 0 && <div style={{ fontSize: 13, color: '#cbd5e1' }}>No earlier correction photos linked to this task were returned. The original photo remains above.</div>}
                      {historyPhotos.map((f, historyIndex) => {
                        const decisions = decisionsForPhoto(f);
                        const latestDecision = decisions[decisions.length - 1];
                        if (!thumbByPath[f.url] && f.url?.startsWith('turns/')) ensureThumb(f.url);
                        return (
                          <details key={f.photoId || f.url} open={historyIndex === historyPhotos.length - 1} style={{ padding: 10, marginBottom: 10, borderRadius: 10, border: '1px solid #475569', background: '#0b1220' }}>
                            <summary style={{ fontSize: 13, fontWeight: 700, marginBottom: 7, cursor: 'pointer', color: '#e2e8f0' }}>Attempt {historyIndex + 1} · {latestDecision?.decision === 'rejected' ? 'Rejected' : latestDecision?.decision === 'accepted' ? 'Accepted' : 'Previously submitted'} {historyIndex === historyPhotos.length - 1 ? '· Latest' : ''}</summary>
                            {thumbByPath[f.url] && <img src={thumbByPath[f.url]} alt={`Previous correction attempt ${historyIndex + 1}`} style={{ width: 180, maxWidth: '100%', borderRadius: 8 }} />}
                            <div style={{ marginTop: 6 }}><ThemedButton kind="secondary" onClick={() => viewFlaggedPhoto(f.url)}>View correction photo</ThemedButton></div>
                            {f.capturedAt && <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 6 }}>{formatCapturedAt(f.capturedAt)}</div>}
                            {f.cleanerNote && <div style={{ fontSize: 13, marginTop: 8, whiteSpace: 'pre-wrap' }}><strong>Cleaner note:</strong> {typeof f.cleanerNote === 'string' ? f.cleanerNote : String(f.cleanerNote.note_sent || f.cleanerNote.note || '')}</div>}
                            {latestDecision?.decision === 'rejected' && <div style={{ fontSize: 13, marginTop: 8, padding: 10, borderRadius: 8, background: '#292111', whiteSpace: 'pre-wrap', color: '#fde68a' }}><strong>Manager feedback:</strong> {latestDecision.note_sent || latestDecision.note_translated || latestDecision.note_original || latestDecision.note || 'Another correction requested'}</div>}
                          </details>
                        );
                      })}
                    </div>
                    <div style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid #3b82f6', background: '#102744', marginBottom: 10 }}>
                      <div style={{ fontWeight: 800, color: '#bfdbfe', marginBottom: 6 }}>Next correction · Action needed</div>
                      <div style={{ fontSize: 13, color: '#cbd5e1' }}>Review the manager's latest feedback above, then upload your next correction photo.</div>
                    </div>
                    <ThemedButton kind="secondary" onClick={() => openPicker(shotId, task.correction_task_id)}
                      disabled={!task.correction_task_id}>
                      ➕ Add Correction Photo
                    </ThemedButton>
                    {!task.correction_task_id && <p style={{ color: '#fca5a5' }}>This task has no ID. Ask your manager to refresh the correction request.</p>}
                    {photos.map(f => {
                      const noteKey = f.url?.startsWith('turns/') ? f.url : (f.uploadId || f.url);
                      const note = cleanerNoteByNewPath[noteKey] || {};
                      const upload = getPhotoUploadStatus(f);
                      if (!f.preview && !thumbByPath[f.url] && f.url?.startsWith('turns/')) ensureThumb(f.url);
                      return (
                        <div key={f.uploadId || f.url} style={{ marginTop: 12, padding: 10, border: '1px solid #475569', borderRadius: 10 }}>
                          {(f.preview || thumbByPath[f.url]) && <img src={f.preview || thumbByPath[f.url]} alt="Correction awaiting review" style={{ width: 160, maxWidth: '100%', borderRadius: 8 }} />}
                          <div style={{ fontSize: 12, marginTop: 5 }}>Correction uploaded — awaiting manager review</div>
                          <div style={{ marginTop: 8, marginBottom: 10 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12, fontWeight: 600, marginBottom: 5, color: upload.status === 'uploaded' ? '#86efac' : upload.status === 'failed' ? '#fca5a5' : '#93c5fd' }}>
                              <span>{upload.status === 'uploaded' ? '✓ Uploaded' : upload.status === 'failed' ? '⚠ Upload failed' : upload.status === 'registering' ? 'Finishing upload...' : 'Uploading...'}</span>
                              {(upload.status === 'uploading' || upload.status === 'registering' || upload.status === 'uploaded') && <span>{upload.percent}%</span>}
                            </div>
                            {(upload.status === 'uploading' || upload.status === 'pending' || upload.status === 'registering') && (
                              <div role="progressbar" aria-label="Correction photo upload" aria-valuemin={0} aria-valuemax={100} aria-valuenow={upload.percent} style={{ height: 8, background: '#1e293b', borderRadius: 999, overflow: 'hidden' }}>
                                <div style={{ height: '100%', width: `${upload.percent}%`, background: '#3b82f6', borderRadius: 999, transition: 'width 150ms ease' }} />
                              </div>
                            )}
                          </div>
                          {upload.status === 'failed' && f.uploadId && <ThemedButton kind="secondary" onClick={() => retryPhotoUpload(shotId, f)}>Retry upload</ThemedButton>}
                          <div style={{ fontSize: 12, marginTop: 8 }}>Note to manager (Spanish)</div>
                          <textarea rows={2} value={note.original || ''} onChange={e => setCleanerNoteByNewPath(prev => ({ ...prev, [noteKey]: { ...(prev[noteKey] || {}), original: e.target.value } }))}
                            style={{ ...ui.input, width: '100%', background: '#0b1220' }} />
                          <ThemedButton kind="secondary" onClick={() => translatePhotoNoteToEnglish(noteKey)} loading={!!note.isTranslating}>🌐 Translate to English</ThemedButton>
                          {note.error && <div style={{ color: '#fca5a5' }}>{note.error}</div>}
                          <div style={{ fontSize: 12, marginTop: 8 }}>English (editable)</div>
                          <textarea rows={2} value={note.translated || ''} onChange={e => setCleanerNoteByNewPath(prev => ({ ...prev, [noteKey]: { ...(prev[noteKey] || {}), translated: e.target.value } }))}
                            style={{ ...ui.input, width: '100%', background: '#0b1220' }} />
                        </div>
                      );
                    })}
                    <div style={{ marginTop: 8, color: taskPhotoCounts[task.correction_task_id] ? '#93c5fd' : '#fbbf24', fontSize: 12 }}>
                      {taskPhotoCounts[task.correction_task_id] ? `${taskPhotoCounts[task.correction_task_id]} correction photo(s) ready` : 'Correction photo required'}
                    </div>
                  </details>
                );
              })}
            </div>
          )}
          {/* Shots: only shown during initial capture. */}
          {!isFixMode && renderShots.map((s, sectionIndex) => {
           const files = uploadsByShot[s.shot_id] || [];
            const required = getMinCount(s);
            
            // Only completed uploads count toward the required photos.
            const uploadedCount = files.filter(
              f => getPhotoUploadStatus(f).status === 'uploaded'
            ).length;
            
            const missing = Math.max(0, required - uploadedCount);

            // Normalize area key and label for AI summaries
            const areaKey = String(s.area_key || s.shot_id || '').toLowerCase();
            const areaIssues = scanIssuesByArea[areaKey] || [];
            const areaLabel = getSectionHeading(s);
            // Reference listing photos for this shot (optional)
            const referencePaths = Array.isArray(s.reference_paths) ? s.reference_paths : [];

            return (
              <div
                key={s.shot_id}
                style={{
                  border: '2px solid #425b7a',
                  borderLeft: '5px solid #38bdf8',
                  borderRadius: 16,
                  padding: 16,
                  margin: '22px 0',
                  background: sectionIndex % 2 === 0 ? '#17263c' : '#1b2b42',
                  boxShadow: '0 6px 20px rgba(0,0,0,0.22)'
                }}
              >
                {/* Clear section header: the room name stays above its reference and uploads. */}
                <div style={{
                  display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start',
                  gap: 12, flexWrap: 'wrap', paddingBottom: 14, marginBottom: 14,
                  borderBottom: '1px solid #506580'
                }}>
                  <div style={{ minWidth: 0, flex: '1 1 180px' }}>
                    <div style={{
                      fontSize: 12, fontWeight: 800, letterSpacing: '0.06em',
                      color: '#93c5fd', marginBottom: 5
                    }}>
                      PHOTO SECTION {sectionIndex + 1} OF {renderShots.length}
                    </div>
                    <div style={{ fontSize: 22, lineHeight: 1.2, fontWeight: 800, color: '#f8fafc' }}>
                      {areaLabel}
                    </div>
                    {s.notes ? <div style={{ ...smallMeta, marginTop: 5 }}>{s.notes}</div> : null}
                    <div style={{
                      fontSize: 13, marginTop: 8, fontWeight: 700,
                      color: missing > 0 ? '#fbbf24' : '#86efac'
                    }}>
                      Required: {required} · Uploaded: {uploadedCount}
                      {missing > 0 ? ` · Missing: ${missing}` : ' · ✓ Complete'}
                    </div>
                  </div>
                  <ThemedButton
                    kind="secondary"
                    onClick={() => openPicker(s.shot_id)}
                    ariaLabel={`Add photo for ${areaLabel}`}
                  >
                    ➕ Add photo
                  </ThemedButton>
                </div>

                {/* Reference listing photo(s) for this area */}
                {referencePaths.length > 0 && (
                  <div
                    style={{
                      margin: '0 0 14px',
                      padding: '12px 14px',
                      borderRadius: 12,
                      border: '1px solid #506580',
                      background: '#0b1729'
                    }}
                  >
                    <div
                      style={{
                        fontSize: 12,
                        fontWeight: 700,
                        color: '#e5e7eb',
                        marginBottom: 6
                      }}
                    >
                      Reference photo{referencePaths.length > 1 ? 's' : ''} – how this
                      area should look
                    </div>

                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      {referencePaths.map((path) => {
                        if (!thumbByPath[path]) ensureThumb(path);
                        const refThumb = thumbByPath[path] || null;
                        const startIndex = referencePaths.indexOf(path);

                        return (
                          <button
                            key={path}
                            type="button"
                            onClick={() => openRefLightbox(referencePaths, startIndex)}
                            style={{
                              padding: 0,
                              border: 'none',
                              background: 'transparent',
                              cursor: 'pointer'
                            }}
                          >
                            {refThumb ? (
                              <img
                                src={refThumb}
                                alt="Reference"
                                loading="lazy"
                                decoding="async"
                                style={{
                                  width: 80,
                                  height: 80,
                                  objectFit: 'cover',
                                  borderRadius: 6,
                                  border: '1px solid #334155'
                                }}
                              />
                            ) : (
                              <div
                                style={{
                                  width: 80,
                                  height: 80,
                                  borderRadius: 6,
                                  border: '1px solid #334155',
                                  background: '#0f172a'
                                }}
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* AI Scan message for this area (once per section) */}
                {scanStatus === 'ready' && (
                  <div
                    style={{
                      marginBottom: 10,
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: areaIssues.length
                        ? '1px solid #d97706'
                        : '1px solid #065f46',
                      background: areaIssues.length
                        ? '#3a2b10'
                        : '#052e2b',
                      color: areaIssues.length
                        ? '#fde68a'
                        : '#bbf7d0',
                      fontSize: 12,
                    }}
                  >
                    <div
                      style={{
                        fontWeight: 700,
                        marginBottom: areaIssues.length ? 4 : 0,
                      }}
                    >
                      {areaIssues.length
                        ? `AI Scan: potential issues in ${areaLabel}`
                        : `AI Scan: ${areaLabel} photos look good ✅`}
                    </div>

                    {areaIssues.length > 0 && (
                      <ul style={{ margin: 0, paddingLeft: 18 }}>
                        {areaIssues.map((msg, idx) => (
                          <li key={idx} style={{ marginBottom: 2 }}>
                            {msg}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                <div style={{
                  borderTop: '1px solid #506580',
                  paddingTop: 14,
                  marginTop: 4
                }}>
                  <div style={{ fontSize: 13, fontWeight: 800, color: '#cbd5e1', marginBottom: 10 }}>
                    YOUR PHOTOS · {uploadedCount} UPLOADED
                  </div>
                </div>

                {/* File cards */}
                {files.length === 0 && (
                  <div style={{
                    padding: '18px 14px', border: '1px dashed #64748b',
                    borderRadius: 12, color: '#cbd5e1', background: '#101d30',
                    fontSize: 13, textAlign: 'center'
                  }}>
                    No photos uploaded for this section yet. Use “Add photo” above.
                  </div>
                )}
                <div style={{ marginTop: 10, display:'grid', gridTemplateColumns:'repeat(auto-fill,minmax(260px,1fr))', gap:16 }}>
                  {files.map(f => {
                    if (!f.preview && !thumbByPath[f.url]) ensureThumb(f.url);
                    const thumb = f.preview || thumbByPath[f.url] || null;
                    const managerNote =
                      // prefer per-photo managerNote from this row (for originals)
                      (!f.isFix && f.managerNote) ||
                      // fallback to the notes API map keyed by path
                      fixNotes?.byPath?.[f.url] ||
                      null;

                    const noteKey = f.url?.startsWith('turns/') ? f.url : (f.uploadId || f.url);
                    const perPhoto = cleanerNoteByNewPath[noteKey] || {};
                    const perPhotoOriginal = String(perPhoto.original || '');
                    const perPhotoTranslated = String(perPhoto.translated || '');
                    const perPhotoLoading = !!perPhoto.isTranslating;
                    const perPhotoErr = String(perPhoto.error || '');

                    const capturedLabel = formatCapturedAt(f.capturedAt);
                    
                    // Current upload status for this photo.
                    const uploadInfo = getPhotoUploadStatus(f);
                    const uploadStatus = uploadInfo.status;
                    const uploadPercent = uploadInfo.percent;

                    return (
                      <div
                        key={f.uploadId || f.url}
                        style={{
                          border: f.isFix ? '1px solid #065f46' : (managerNote ? '1px solid #d97706' : ui.card.border),
                          boxShadow: f.isFix
                            ? '0 0 0 3px rgba(5, 150, 105, 0.20) inset'
                            : (managerNote ? '0 0 0 3px rgba(217,119,6,0.15)' : 'none'),
                          borderRadius:10,
                          padding:10,
                          background: f.isFix ? '#071a16' : '#0b1220'
                        }}
                      >
                        <div style={{ position:'relative', marginBottom:8, height:160 }}>
                          {thumb ? (
                            <button
                              type="button"
                              aria-label={`View ${f.name}`}
                              onClick={() => {
                                if (f.preview) window.open(f.preview, '_blank');
                                else openSignedPath(f.url);
                              }}
                              style={{ display:'block', width:'100%', height:160, padding:0, border:0, borderRadius:8, background:'transparent', cursor:'pointer' }}
                            >
                              <img
                                src={thumb}
                                alt={f.name}
                                loading="lazy"
                                decoding="async"
                                style={{ display:'block', width:'100%', height:160, objectFit:'cover', borderRadius:8 }}
                                draggable={false}
                              />
                            </button>
                          ) : (
                            <div style={{ width:'100%', height:160, borderRadius:8, background:'#0f172a' }} />
                          )}

                          {/* badges */}
                          {managerNote && (
                            <span style={{
                              position:'absolute', top:8, left:8,
                              background:'#4a2f04', color:'#fcd34d',
                              border:'1px solid #d97706', borderRadius:999,
                              fontSize:12, fontWeight:700, padding:'2px 8px'
                            }}>
                              Needs fix
                            </span>
                          )}
                          {f.isFix && (
                            <span style={{
                              position:'absolute', top:8, right:8,
                              background:'#064e3b', color:'#86efac',
                              border:'1px solid #065f46', borderRadius:999,
                              fontSize:12, fontWeight:700, padding:'2px 8px'
                            }}>
                              FIX
                            </span>
                          )}
                        </div>

                        {/* Photo upload status */}
                        {f.uploadId && (
                          <div style={{ marginBottom: 10 }}>
                            <div style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              fontSize: 12,
                              fontWeight: 600,
                              marginBottom: 5,
                              color: uploadStatus === 'uploaded'
                                ? '#86efac'
                                : uploadStatus === 'failed'
                                  ? '#fca5a5'
                                  : '#93c5fd',
                            }}>
                              <span>
                                {uploadStatus === 'uploaded'
                                  ? '✓ Uploaded'
                                  : uploadStatus === 'failed'
                                    ? '⚠ Upload failed'
                                    : 'Uploading...'}
                              </span>
                              {uploadStatus === 'uploaded' && <span>100%</span>}
                              {uploadStatus === 'uploading' && uploadPercent > 0 && (
                                <span>{uploadPercent}%</span>
                              )}
                            </div>
                        
                            {(uploadStatus === 'uploading' || uploadStatus === 'pending') && (
                              <div style={{
                                height: 6,
                                background: '#1e293b',
                                borderRadius: 999,
                                overflow: 'hidden',
                              }}>
                                <div style={{
                                  height: '100%',
                                  width: `${uploadPercent}%`,
                                  background: '#3b82f6',
                                  borderRadius: 999,
                                  transition: 'width 150ms ease',
                                }} />
                              </div>
                            )}
                          </div>
                        )}
                        {uploadStatus === 'failed' && (
                          <div style={{ marginBottom: 10 }}>
                            <ThemedButton
                              kind="secondary"
                              onClick={() => retryPhotoUpload(s.shot_id, f)}
                              ariaLabel={`Retry upload for ${f.name}`}
                            >
                              ↻ Retry upload
                            </ThemedButton>
                            <div style={{ fontSize: 11, color: '#fca5a5', marginTop: 4 }}>
                              Upload failed. Retry or retake this photo before submitting.
                            </div>
                          </div>
                        )}

                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'flex-start',
                                gap: 8,
                                marginBottom: 6,
                                flexWrap: 'wrap',          // ✅ allows buttons to drop to next line on mobile
                              }}
                            >
                              <div
                                style={{
                                  fontSize: 13,
                                  flex: '1 1 180px',        // ✅ left side can shrink/grow
                                  minWidth: 0,              // ✅ needed for ellipsis in flex items
                                }}
                              >
                                <b
                                  title={f.name}
                                  style={{
                                    display: 'block',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',   // ✅ keep filename to one line with …
                                  }}
                                >
                                  {f.name}
                                </b>
                            
                                {/* ✅ Capture badge stays exactly as you have it */}
                                {capturedLabel ? (
                                  <div style={{ marginTop: 4, fontSize: 12, color: '#93c5fd' }}>
                                    Captured: {capturedLabel}
                                  </div>
                                ) : null}
                              </div>
                            
                              <div
                                style={{
                                  display: 'flex',
                                  gap: 8,
                                  flex: '0 0 auto',
                                  marginLeft: 'auto',
                                }}
                              >
                                <ThemedButton
                                  kind="secondary"
                                  onClick={() => {
                                    if (f.preview) window.open(f.preview, '_blank');
                                    else openSignedPath(f.url);
                                  }}
                                  ariaLabel={`View ${f.name}`}
                                >
                                  👁️ View
                                </ThemedButton>
                            
                                {(!isFixMode || (f.isFix && !!f.uploadId && !f.registered && uploadStatus !== 'uploaded')) && (
                                  <ThemedButton
                                    kind="secondary"
                                    disabled={!!deletingPaths[f.url]}
                                    onClick={() => removePhoto(s.shot_id, f)}
                                    ariaLabel={`Remove draft photo ${f.name}`}
                                  >
                                    {deletingPaths[f.url] ? 'Removing…' : '🗑 Remove Draft'}
                                  </ThemedButton>
                                )}
                              </div>
                            </div>


                        {/* Manager note (if flagged) visible to cleaner */}
                        {managerNote && (
                          <div style={{
                            marginTop:6, padding:'8px 10px',
                            border:'1px dashed #d97706', background:'#3a2b10',
                            color:'#fde68a', borderRadius:8, fontSize:13, whiteSpace:'pre-wrap'
                          }}>
                            {managerNote}
                          </div>
                        )}

                        {/* Cleaner per-photo bilingual note editor ONLY for newly added fixes (with preview) */}
                        {(f.preview || f.isNewFixDraft) && f.isFix && (
                          <div style={{ marginTop:8 }}>
                            <div style={{ fontSize:12, color:'#9ca3af', marginBottom:4, fontWeight:700 }}>
                              Note to manager (Spanish → translate to English)
                            </div>

                            {/* Original (Spanish) */}
                            <textarea
                              rows={2}
                              value={perPhotoOriginal}
                              onChange={e => {
                                const v = e.target.value;
                                setCleanerNoteByNewPath(prev => ({
                                  ...prev,
                                  [noteKey]: { ...(prev[noteKey] || {}), original: v }
                                }));
                              }}
                              placeholder="Escribe tu nota en Español…"
                              style={{ ...ui.input, width:'100%', padding:'8px 10px', background:'#0b1220', resize:'vertical' }}
                            />

                            <div style={{ display:'flex', gap:10, alignItems:'center', marginTop:8 }}>
                              <ThemedButton
                                kind="secondary"
                                onClick={() => translatePhotoNoteToEnglish(noteKey)}
                                loading={perPhotoLoading}
                                disabled={perPhotoLoading || !String(perPhotoOriginal || '').trim()}
                                ariaLabel="Translate photo note to English"
                              >
                                🌐 Translate to English
                              </ThemedButton>

                              {perPhotoErr ? (
                                <div style={{ fontSize: 12, color: '#fca5a5' }}>{perPhotoErr}</div>
                              ) : null}
                            </div>

                            <div style={{ fontSize:12, color:'#9ca3af', marginTop:10, marginBottom:4, fontWeight:700 }}>
                              Translated (English — manager receives this)
                            </div>

                            {/* Translated (English) */}
                            <textarea
                              rows={2}
                              value={perPhotoTranslated}
                              onChange={e => {
                                const v = e.target.value;
                                setCleanerNoteByNewPath(prev => ({
                                  ...prev,
                                  [noteKey]: { ...(prev[noteKey] || {}), translated: v }
                                }));
                              }}
                              placeholder="English version will appear here… (editable)"
                              style={{ ...ui.input, width:'100%', padding:'8px 10px', background:'#0b1220', resize:'vertical' }}
                            />
                          </div>
                        )}

                        {/* Persisted cleaner note (when loaded later without preview) */}
                        {!f.preview && f.isFix && f.cleanerNote && (
                          <div style={{
                            marginTop:8, padding:'8px 10px',
                            background:'#052e2b', border:'1px solid #065f46',
                            borderRadius:8, color:'#86efac', whiteSpace:'pre-wrap'
                          }}>
                            {f.cleanerNote}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {/* Footer: AI scan + submit buttons */}
          <div style={{ display:'flex', flexDirection:'column', gap:12, marginTop:16, maxWidth:520 }}>
            {tab === 'needs-fix' ? (
              <>
                <div style={{ fontSize: 12, color: '#9ca3af', marginBottom: 6, fontWeight: 700 }}>
                  Message to manager (Spanish → translate to English)
                </div>

                <textarea
                  value={replyOriginal}
                  onChange={e => setReplyOriginal(e.target.value)}
                  placeholder="Escribe tu mensaje en Español…"
                  style={{
                    width:'100%', minHeight:80, padding:10,
                    borderRadius:8, border:'1px solid #334155',
                    color:'#e5e7eb', background:'#0b1220',
                    resize:'vertical'
                  }}
                />

                <div style={{ display:'flex', gap:10, alignItems:'center', marginTop:8 }}>
                  <ThemedButton
                    kind="secondary"
                    onClick={translateReplyToEnglish}
                    loading={isTranslatingReply}
                    disabled={isTranslatingReply || !String(replyOriginal || '').trim()}
                    ariaLabel="Translate to English"
                  >
                    🌐 Translate to English
                  </ThemedButton>

                  {translateReplyError ? (
                    <div style={{ fontSize: 12, color: '#fca5a5' }}>{translateReplyError}</div>
                  ) : null}
                </div>

                <div style={{ fontSize: 12, color: '#9ca3af', marginTop: 10, marginBottom: 6, fontWeight: 700 }}>
                  Translated (English — manager receives this)
                </div>

                <textarea
                  value={replyTranslated}
                  onChange={e => setReplyTranslated(e.target.value)}
                  placeholder="English version will appear here… (editable)"
                  style={{
                    width:'100%', minHeight:80, padding:10,
                    borderRadius:8, border:'1px solid #334155',
                    color:'#e5e7eb', background:'#0b1220',
                    resize:'vertical'
                  }}
                />

                <ThemedButton
                  onClick={submitFixes}
                  loading={submitting}
                  kind="secondary"
                  ariaLabel="Submit Fixes"
                  full
                  disabled={!hasNewFixPhoto || !allTasksHavePhotos || tasksLoading || !!tasksError}
                >
                  🔧 Submit Fixes
                </ThemedButton>

                {!allTasksHavePhotos && (
                  <div style={{ fontSize: 12, color: '#f59e0b', marginTop: 6 }}>
                    Add at least one correction photo for each outstanding task to enable Submit Fixes.
                  </div>
                )}

              </>
            ) : (
              <>
                <ThemedButton
                  onClick={runAiScan}
                  loading={scanStatus === 'running'}
                  kind="primary"
                  ariaLabel="Run AI Scan"
                  full
                >
                  🔍 Run AI Scan
                </ThemedButton>

                {/* AI Scan progress bar */}
                {scanStatus === 'running' && (
                  <div style={{ marginTop: 8 }}>
                    <div style={{ fontSize: 11, color: '#e5e7eb', marginBottom: 4 }}>
                      Analyzing photos… {Math.round(scanProgress)}%
                    </div>
                    <div
                      style={{
                        width: '100%',
                        height: 6,
                        borderRadius: 9999,
                        background: '#020617',
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          width: `${scanProgress}%`,
                          height: '100%',
                          borderRadius: 9999,
                          background: '#22c55e',
                          transition: 'width 0.2s ease-out',
                        }}
                      />
                    </div>
                  </div>
                )}

                <ThemedButton
                  onClick={submitAll}
                  loading={submitting}
                  kind="secondary"
                  ariaLabel="Submit Turn"
                  full
                >
                  ✅ Submit Turn
                </ThemedButton>
                {scanMessage && (
                  <div style={{
                    marginTop: 6,
                    fontSize: 12,
                    whiteSpace: 'pre-wrap',
                    color: scanIssues.length ? '#facc15' : '#22c55e'
                  }}>
                    {scanMessage}
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* In-page photo viewer avoids about:blank on Android Chrome. */}
        {flaggedViewer.open && (
          <div role="dialog" aria-modal="true" aria-label="Manager flagged photo"
            style={{ position: 'fixed', inset: 0, zIndex: 11000, background: 'rgba(0,0,0,.92)',
              display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
            onClick={() => setFlaggedViewer(prev => ({ ...prev, open: false }))}>
            <div onClick={e => e.stopPropagation()} style={{ width: '100%', maxWidth: 720, maxHeight: '90vh',
              overflowY: 'auto', padding: 16, border: '1px solid #475569', borderRadius: 14, background: '#0f172a',
              color: '#e2e8f0' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 14 }}>
                <strong>Photo flagged by manager</strong>
                <button type="button" onClick={() => setFlaggedViewer(prev => ({ ...prev, open: false }))}
                  style={{ ...ui.btnSecondary, padding: '8px 12px' }}>✕ Close</button>
              </div>
              {flaggedViewer.loading && <p>Loading photo securely…</p>}
              {flaggedViewer.error && <p role="alert" style={{ color: '#fca5a5', overflowWrap: 'anywhere' }}>
                {flaggedViewer.error}
              </p>}
              {flaggedViewer.url && !flaggedViewer.error && (
                <img src={flaggedViewer.url} alt="Manager flagged photo"
                  onError={() => setFlaggedViewer(prev => ({ ...prev, url: '', error: 'The signed photo link was created, but the image could not load on this device.' }))}
                  style={{ display: 'block', width: '100%', maxHeight: '65vh', objectFit: 'contain', borderRadius: 8 }} />
              )}
              {!flaggedViewer.loading && (flaggedViewer.error || !flaggedViewer.url) && (
                <button type="button" onClick={() => viewFlaggedPhoto(flaggedViewer.path)}
                  style={{ ...ui.btnSecondary, marginTop: 12 }}>↻ Retry photo</button>
              )}
            </div>
          </div>
        )}

        {/* Reference-photo lightbox overlay */}
        {refLightbox.open && refLightbox.urls.length > 0 && (
          <div
            onClick={closeRefLightbox}
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 10020,
              background: 'rgba(0,0,0,0.88)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 16,
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                position: 'relative',
                maxWidth: '100%',
                maxHeight: '100%',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 12,
              }}
            >
              <button
                type="button"
                onClick={closeRefLightbox}
                style={{
                position: 'absolute',
                top: 8,
                right: 8,
                borderRadius: 999,
                border: '1px solid rgba(148,163,184,0.7)',
                padding: '6px 10px',
                fontSize: 12,
                cursor: 'pointer',
                background: 'rgba(15,23,42,0.95)',
                color: '#e5e7eb',
                }}
              >
                ✕
              </button>

              <img
                src={refLightbox.urls[refLightbox.index]}
                alt="Reference"
                style={{
                  maxWidth: '100%',
                  maxHeight: '70vh',
                  borderRadius: 12,
                  boxShadow: '0 10px 40px rgba(0,0,0,0.6)',
                  objectFit: 'contain',
                }}
              />

              {refLightbox.urls.length > 1 && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    marginTop: 4,
                    color: '#e5e7eb',
                    fontSize: 13,
                  }}
                >
                  <button
                    type="button"
                    onClick={prevRefLightbox}
                    style={{
                    borderRadius: 999,
                    border: '1px solid rgba(148,163,184,0.6)',
                    padding: '6px 10px',
                    background: 'rgba(15,23,42,0.9)',
                    cursor: 'pointer',
                    color: '#e5e7eb',
                    fontSize: 13,
                    }}
                  >
                    ‹ Prev
                  </button>
                  <span>
                    {refLightbox.index + 1} / {refLightbox.urls.length}
                  </span>
                  <button
                    type="button"
                    onClick={nextRefLightbox}
                    style={{
                    borderRadius: 999,
                    border: '1px solid rgba(148,163,184,0.6)',
                    padding: '6px 10px',
                    background: 'rgba(15,23,42,0.9)',
                    cursor: 'pointer',
                    color: '#e5e7eb',
                    fontSize: 13,
                    }}
                  >
                    Next ›
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Debug widget (only if ?debug=1) */}
        {debugOn && (
          <div style={{
            position:'fixed', bottom:12, right:12, zIndex:9999,
            background:'#0b1220', border:'1px solid #334155', borderRadius:8,
            padding:'8px 10px', color:'#cbd5e1', fontSize:12
          }}>
            <div style={{fontWeight:700, marginBottom:4}}>Debug</div>
            <div>shots: {Array.isArray(shots) ? shots.length : '—'}</div>
            <div>sections with files: {
              Object.entries(uploadsByShot || {}).filter(([,list]) => (list||[]).length>0).length
            }</div>
          </div>
        )}

        {/* Global hidden camera input (camera-only) */}
        <input
          type="file"
          ref={cameraInputRef}
          accept="image/*"
          capture="environment"
          style={{ display: 'none' }}
          onChange={handleGlobalFileChange}
        />
      </section>
    </ChromeDark>
  );
}
