// ====================================================================
// js/flows/desktop-qcag-flow.js — dedicated desktop UI for QCAG users
// ====================================================================
'use strict';

let _qcagDesktopFilterType = 'new';
let _qcagDesktopListScrollSave = 0; // preserves list scroll across renders
let _qcagDesktopStatusFilter = 'processing';
let _qcagDesktopRegionFilter = 'all';
let _qcagDesktopSearchQuery = '';
let _qcagDesktopCurrentId = null;
let _qcagDesktopOpenRequestSnapshot = null; // Snapshot of request when opened to freeze list position
let _qcagDesktopPendingCommentImages = [];
let _qcagCommentsCollapsed = false; // collapsible comment panel state
let _qcagDesktopSearchDebounce = null;
let _qcagDesktopFullRequestCache = {};
let _qcagDesktopFullRequestPending = {};
let _qcagDesktopImageBlobUrlCache = {};
let _qcagDesktopImageWarmPending = {};
let _qcagDesktopInitialWarmupPromise = null;
let _qcagDesktopBackgroundWarmScheduled = false;

let _qcagRequestsVersion = 0;
let _qcagRequestCodeCache = { version: 0, codes: {} };

// Index of the currently shown old design entry in the carousel
let _qcagOldDesignIdx = 0;

// Guard to prevent double-click on the confirm-complete button
let _qcagMarkProcessedInFlight = false;
let _qcagCurrentMqUploadToken = 0;
let _qcagActiveMqUploadPromise = null;

// Pagination for left-column request list
const _QCAG_PAGE_SIZE = 10;
let _qcagDesktopListPage = 0;

// Year filter (null = tất cả các năm)
let _qcagDesktopYearFilter = new Date().getFullYear();
// Year currently shown in the dropup picker (not yet applied until user clicks)
let _qcagDesktopYearDropupYear = new Date().getFullYear();
// Sort mode: 'time' | 'sale' | 'tag'
let _qcagDesktopSortMode = 'time';

function isDesktopViewport() {
  return (window.innerWidth || 0) >= 1024;
}

function isQCAGSession() {
  return !!(currentSession && String(currentSession.role || '').toLowerCase() === 'qcag');
}

function shouldUseQCAGDesktop() {
  return isQCAGSession() && isDesktopViewport();
}

function qcagDesktopGetRequestType(r) {
  if (!r) return 'new';
  const t = String(r.type || '').toLowerCase();
  if (t === 'warranty') return 'warranty';
  if (t === 'new') {
    // An toàn: nếu type là 'new' nhưng đơn không có items và có nội dung bảo hành/sự cố
    const content = String(r.content || '').toLowerCase();
    const isWarrantyKeywords = (
      content.includes('bảo hành') || content.includes('bao hanh') ||
      content.includes('đèn không sáng') || content.includes('không sáng đèn') || content.includes('ko sáng') ||
      content.includes('đèn tắt') || content.includes('đèn cọp đứt') || content.includes('mất điện') ||
      content.includes('bung ra') || content.includes('rớt đinh') || content.includes('trụ ngã') ||
      content.includes('trụ không vững') || content.includes('vi phạm hành lang')
    );
    if (isWarrantyKeywords) {
      let items = r.items;
      if (typeof items === 'string') {
        try { items = JSON.parse(items || '[]'); } catch (_) { items = []; }
      }
      if (!Array.isArray(items) || items.length === 0) {
        return 'warranty';
      }
    }
  }
  return 'new';
}

function qcagFormatRegionDisplay(val) {
  if (!val) return '';
  const s = String(val).trim();
  if (/^(4|5|16|17|19|24)$/.test(s)) return 'South ' + s;
  if (/^24\s*-/i.test(s)) return s.replace(/^24/i, 'South 24');
  if (/^s(\d+)\b/i.test(s)) return s.replace(/^s(\d+)\b/i, 'South $1');
  if (/^south\s*(\d+)\b/i.test(s)) return s.replace(/^south\s*(\d+)\b/i, 'South $1');
  if (/^mot8$/i.test(s) || /modern\s*on\s*trade\s*8/i.test(s) || /modern\s*on\s*team\s*8/i.test(s)) {
    return 'Modern On Team 8';
  }
  return s;
}

function qcagIsNppRequest(r) {
  if (!r || typeof r !== 'object') return false;
  if (r._cachedIsNpp !== undefined) return r._cachedIsNpp;
  const requester = qcagDesktopParseJson(r.requester, {});
  const saleType = String(r.saleType || requester.saleType || '').toLowerCase();
  if (saleType === 'npp' || Boolean(r.isNPP || r.is_npp) || Boolean(requester.isNPP || requester.is_npp)) {
    r._cachedIsNpp = true;
    return true;
  }
  const oName = String(r.outletName || r.outlet_name || '').trim();
  if (/^((cp|kp)\d*|kho\s*npp)\b/i.test(oName) || /\b(npp|nhà phân phối)\b/i.test(oName)) {
    r._cachedIsNpp = true;
    return true;
  }
  try {
    const items = Array.isArray(r.items) ? r.items : qcagDesktopParseJson(r.items, []);
    if ((items || []).some(it => it && /(nhà phân phối|\bnpp\b)/i.test(String(it.type || '')))) {
      r._cachedIsNpp = true;
      return true;
    }
  } catch (_) { }
  const content = String(r.content || '').trim();
  if (/\b(npp|nhà phân phối)\b/i.test(content)) {
    r._cachedIsNpp = true;
    return true;
  }
  r._cachedIsNpp = false;
  return false;
}

function qcagDesktopGetRequestRegionKey(r) {
  if (!r) return null;
  if (r._cachedRegKey) return r._cachedRegKey;
  if (qcagIsNppRequest(r)) {
    r._cachedRegKey = 'npp';
    return 'npp';
  }
  const requester = qcagDesktopParseJson(r.requester, {});
  const regionRaw = String(r.outletArea || r.area || requester.outletArea || r.region || requester.region || '').trim();
  let key = null;
  if (/south\s*4|\bs0?4\b/i.test(regionRaw)) key = 's4';
  else if (/south\s*5|\bs0?5\b/i.test(regionRaw)) key = 's5';
  else if (/south\s*16|\bs16\b/i.test(regionRaw)) key = 's16';
  else if (/south\s*17|\bs17\b/i.test(regionRaw)) key = 's17';
  else if (/south\s*24|\bs?24\b/i.test(regionRaw)) key = '24';
  else if (/south\s*19|\bs19\b/i.test(regionRaw)) key = 's19';
  else if (/mon?dern\W*on\W*team\W*8|\bmot8\b|modern\W*team\W*8/i.test(regionRaw)) key = 'mot8';

  if (key) r._cachedRegKey = key;
  return key;
}

const _qcagJsonParseCache = new Map();
const _QCAG_JSON_CACHE_MAX = 2000;

function qcagDesktopParseJson(raw, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  if (typeof raw === 'object') return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed === '[]' || trimmed === '["..."]') return Array.isArray(fallback) ? [] : fallback;
    if (trimmed === '{}') return (typeof fallback === 'object' && !Array.isArray(fallback)) ? {} : fallback;
    if (_qcagJsonParseCache.has(trimmed)) {
      const cached = _qcagJsonParseCache.get(trimmed);
      if (Array.isArray(fallback) && !Array.isArray(cached)) return fallback;
      return cached;
    }
  }
  try {
    let res = JSON.parse(raw);
    if (typeof res === 'string') {
      try {
        const inner = JSON.parse(res);
        if (inner !== null && inner !== undefined) res = inner;
      } catch (_) { }
    }
    if (res !== null && res !== undefined) {
      if (Array.isArray(fallback) && !Array.isArray(res)) {
        if (typeof res === 'string' && res.trim() && res.trim() !== '[]') {
          return [{
            authorRole: 'heineken',
            authorName: 'Sale Heineken',
            text: res.trim(),
            commentType: 'edit-request',
            editCategories: [],
            createdAt: new Date().toISOString()
          }];
        }
        return fallback;
      }
      if (typeof raw === 'string' && _qcagJsonParseCache.size < _QCAG_JSON_CACHE_MAX) {
        _qcagJsonParseCache.set(raw.trim(), res);
      }
      return res;
    }
    return fallback;
  } catch (e) {
    if (Array.isArray(fallback) && typeof raw === 'string' && raw.trim() && raw.trim() !== '[]' && !raw.trim().startsWith('{') && !raw.trim().startsWith('[')) {
      const fallbackArr = [{
        authorRole: 'heineken',
        authorName: 'Sale Heineken',
        text: raw.trim(),
        commentType: 'edit-request',
        editCategories: [],
        createdAt: new Date().toISOString()
      }];
      if (_qcagJsonParseCache.size < _QCAG_JSON_CACHE_MAX) {
        _qcagJsonParseCache.set(raw.trim(), fallbackArr);
      }
      return fallbackArr;
    }
    return fallback;
  }
}

// Normalize phone numbers: keep digits, convert +84 or leading 84 to leading 0
function qcagNormalizePhone(raw) {
  if (!raw && raw !== 0) return '';
  let s = String(raw || '').trim();
  if (!s) return '';
  // remove common separators
  s = s.replace(/[^+\d]/g, '');
  // Handle +84 or 84 country code -> replace with 0
  if (/^\+?84(\d{8,9})$/.test(s)) {
    s = s.replace(/^\+?84/, '0');
  }
  // If starts with '84' followed by digits and no plus
  if (/^84(\d{8,9})$/.test(s)) s = s.replace(/^84/, '0');
  // If it now starts with digits but missing leading zero (length 9 and starts with 9/1 etc.), prefix 0
  if (/^[1-9]\d{8}$/.test(s)) s = '0' + s;
  return s;
}

function qcagDesktopIsImagePlaceholder(value) {
  const v = String(value == null ? '' : value).trim();
  return /^\[["']\.+["']\]$/.test(v);
}

function qcagDesktopMergePreserveImageFields(nextReq, prevReq) {
  if (!nextReq || typeof nextReq !== 'object') return nextReq;
  if (!prevReq || typeof prevReq !== 'object') return nextReq;

  const _hasNonEmptyList = (val) => {
    if (!val) return false;
    if (Array.isArray(val)) return val.length > 0;
    if (typeof val === 'string') {
      const t = val.trim();
      return t !== '' && t !== '[]' && t !== 'null' && !qcagDesktopIsImagePlaceholder(t);
    }
    return false;
  };

  const merged = Object.assign({}, prevReq, nextReq);
  const isNextLite = !_hasNonEmptyList(nextReq.items);

  // Preserve designImages if incoming is missing or placeholder
  const incDesign = merged.designImages;
  const prevDesign = prevReq.designImages;
  if ((incDesign == null || String(incDesign).trim() === '' || qcagDesktopIsImagePlaceholder(incDesign)) && _hasNonEmptyList(prevDesign)) {
    merged.designImages = prevDesign;
  }

  // For lite-stripped fields (statusImages, acceptanceImages, oldContentImages, comments),
  // preserve prevReq's real data whenever incoming is empty ('[]') from a lite row or missing
  const strippedFields = ['statusImages', 'acceptanceImages', 'oldContentImages', 'comments'];
  for (const field of strippedFields) {
    const incoming = merged[field];
    const prev = prevReq[field];
    if (!_hasNonEmptyList(incoming) && _hasNonEmptyList(prev) && (isNextLite || incoming == null || String(incoming).trim() === '' || qcagDesktopIsImagePlaceholder(incoming))) {
      merged[field] = prev;
    }
  }

  // Preserve items if previous had valid items and incoming is empty/missing,
  // OR if prevReq has a strictly newer updatedAt timestamp than nextReq
  let prevIsNewer = false;
  if (prevReq.updatedAt && nextReq.updatedAt) {
    try {
      prevIsNewer = new Date(prevReq.updatedAt).getTime() > new Date(nextReq.updatedAt).getTime();
    } catch (_) { }
  }

  if ((!_hasNonEmptyList(merged.items) && _hasNonEmptyList(prevReq.items)) || (prevIsNewer && _hasNonEmptyList(prevReq.items))) {
    merged.items = prevReq.items;
    if ('hasPendingSurvey' in prevReq) merged.hasPendingSurvey = prevReq.hasPendingSurvey;
    if ('has_pending_survey' in prevReq) merged.has_pending_survey = prevReq.has_pending_survey;
  }
  if (prevIsNewer && _hasNonEmptyList(prevReq.comments)) {
    merged.comments = prevReq.comments;
  }

  // Preserve oldContent flag if previously true and incoming is falsy without content
  if (prevReq.oldContent && !nextReq.oldContent && !nextReq.content) {
    merged.oldContent = true;
  }

  // Preserve designFilename if previous had valid filename and incoming is missing/empty
  if (!merged.designFilename && prevReq.designFilename) {
    merged.designFilename = prevReq.designFilename;
  }

  // Bảo toàn trạng thái ảnh gốc và ảnh preview mới trong luồng Chờ chỉnh sửa
  if (prevReq._originalDesignImagesBeforeEdit && !qcagDesktopIsImagePlaceholder(prevReq._originalDesignImagesBeforeEdit)) {
    merged._originalDesignImagesBeforeEdit = prevReq._originalDesignImagesBeforeEdit;
  }
  if (prevReq._originalFilenameBeforeEdit) {
    merged._originalFilenameBeforeEdit = prevReq._originalFilenameBeforeEdit;
  }

  // Bảo toàn tuyệt đối cờ pending_edit nếu record trước đó đang trong luồng chỉnh sửa (tránh bị list lite ghi đè subStatus='pending')
  const prevWasPending = (typeof qcagDesktopIsPendingEditRequest === 'function' && qcagDesktopIsPendingEditRequest(prevReq))
    || prevReq.subStatus === 'pending_edit'
    || prevReq.sub_status === 'pending_edit'
    || prevReq.hasEditRequest === true
    || prevReq.isEditPending === true
    || Boolean(prevReq.editingRequestedAt || prevReq.editing_requested_at);

  const nextStatus = String(nextReq.status || '').toLowerCase().trim();
  const nextSub = String(nextReq.subStatus || nextReq.sub_status || '').toLowerCase().trim();
  const nextHasPendingEdit = nextSub === 'pending_edit' || nextSub === 'pending-edit' || Boolean(nextReq.editingRequestedAt || nextReq.editing_requested_at) || nextReq.hasEditRequest === true || nextReq.isEditPending === true;
  const isNextFinished = ['quoted', 'done', 'completed', 'processed'].includes(nextStatus) && !nextHasPendingEdit;

  if (nextReq._isExplicitStatusConfirm === true || nextReq.hasEditRequest === false || nextReq.isEditPending === false || isNextFinished) {
    // Record đã hoàn tất thiết kế / báo giá hoặc được xác nhận hết pending edit: Dọn sạch toàn bộ cờ chỉnh sửa & cờ thay MQ
    merged.subStatus = null;
    merged.sub_status = null;
    merged.hasEditRequest = false;
    merged.isEditPending = false;
    merged.editingRequestedAt = null;
    merged.editing_requested_at = null;
    merged._mqReplacedDuringEdit = false;
    merged._pendingNewMqUrl = null;
  } else if (nextHasPendingEdit || prevWasPending) {
    merged.subStatus = 'pending_edit';
    merged.sub_status = 'pending_edit';
    merged.hasEditRequest = true;
    merged.isEditPending = true;
    merged.status = 'processing';
    const effEditAt = nextReq.editingRequestedAt || nextReq.editing_requested_at || prevReq.editingRequestedAt || prevReq.editing_requested_at;
    if (effEditAt) {
      merged.editingRequestedAt = effEditAt;
      merged.editing_requested_at = effEditAt;
    }
  }

  const isMergedPendingEdit = typeof qcagDesktopIsPendingEditRequest === 'function'
    ? qcagDesktopIsPendingEditRequest(merged)
    : Boolean(merged.editingRequestedAt || merged.editing_requested_at || String(merged.subStatus || merged.sub_status || '').toLowerCase() === 'pending_edit');
  if (isMergedPendingEdit) {
    const prevEditTs = new Date(prevReq.editingRequestedAt || prevReq.editing_requested_at || 0).getTime() || 0;
    const nextEditTs = new Date(nextReq.editingRequestedAt || nextReq.editing_requested_at || 0).getTime() || 0;
    const isNewerEditCycle = nextEditTs > 0 && prevEditTs > 0 && nextEditTs > prevEditTs;
    if (nextReq._mqReplacedDuringEdit === false || isNewerEditCycle || !prevWasPending) {
      // Yêu cầu chỉnh sửa mới được tạo (hoặc vừa chuyển từ trạng thái đã xong sang Chờ chỉnh sửa) -> BẮT BUỘC ảnh gốc xám + tag "Đang chỉnh sửa", không có dấu X
      merged._mqReplacedDuringEdit = false;
      merged._pendingNewMqUrl = null;
    } else if (nextReq._mqReplacedDuringEdit === true && _hasNonEmptyList(nextReq.designImages)) {
      merged._mqReplacedDuringEdit = true;
      merged._pendingNewMqUrl = nextReq._pendingNewMqUrl || prevReq._pendingNewMqUrl || null;
    } else if (prevReq._mqReplacedDuringEdit === true && _hasNonEmptyList(prevReq.designImages)) {
      merged._mqReplacedDuringEdit = true;
      merged._pendingNewMqUrl = prevReq._pendingNewMqUrl || null;
      merged.designImages = prevReq.designImages;
      if (prevReq.designFilename) merged.designFilename = prevReq.designFilename;
    } else {
      merged._mqReplacedDuringEdit = false;
      merged._pendingNewMqUrl = null;
    }
  } else {
    merged._mqReplacedDuringEdit = false;
    merged._pendingNewMqUrl = null;
  }

  return merged;
}

// Global delegated handler for `.toggle-switch` elements to keep toggles responsive
(function qcagInitToggleSwitches() {
  if (typeof window === 'undefined' || !document) return;
  document.addEventListener('click', (ev) => {
    try {
      const btn = ev.target && (ev.target.closest ? ev.target.closest('.toggle-switch') : null);
      if (!btn) return;
      // If this toggle has its own onclick handler (inline or bound),
      // skip the global delegated toggle to avoid double-toggle.
      try {
        if (btn.getAttribute && btn.getAttribute('onclick')) return;
      } catch (e) { }
      // Prevent accidental form submissions
      ev.preventDefault();
      btn.classList.toggle('toggle-on');
      btn.classList.toggle('bg-gray-900');
      btn.classList.toggle('bg-gray-300');
    } catch (e) { }
  }, true);
})();

// ── Push notification bell for QCAG desktop ──────────────────────────
function qcagDesktopUpdateBellUI() {
  const dot = document.getElementById('qcagPushBellStatus');
  if (!dot) return;
  if (typeof Notification === 'undefined' || !('PushManager' in window)) {
    dot.className = 'qcag-push-bell-dot off';  // gray — not supported
    return;
  }
  const isStoredEnabled = (function () {
    try { return localStorage.getItem('ks_push_enabled') === 'true'; } catch (_) { return false; }
  })();
  if (Notification.permission === 'granted' || isStoredEnabled) {
    dot.className = 'qcag-push-bell-dot on';   // green
  } else if (Notification.permission === 'denied') {
    dot.className = 'qcag-push-bell-dot denied'; // red
  } else {
    dot.className = 'qcag-push-bell-dot off';    // gray — not yet asked
  }

  if (navigator.serviceWorker && navigator.serviceWorker.ready) {
    navigator.serviceWorker.ready.then(function (reg) {
      if (reg && reg.pushManager) {
        reg.pushManager.getSubscription().then(function (sub) {
          if (sub && dot) {
            dot.className = 'qcag-push-bell-dot on';
            try { localStorage.setItem('ks_push_enabled', 'true'); } catch (_) { }
          }
        }).catch(function () { });
      }
    }).catch(function () { });
  }
}

async function qcagDesktopTogglePush() {
  if (typeof Notification === 'undefined' || !('PushManager' in window)) {
    showToast('Trình duyệt này không hỗ trợ Push Notification');
    return;
  }
  if (Notification.permission === 'denied') {
    showToast('Thông báo đã bị chặn. Vui lòng mở Cài đặt trình duyệt → Thông báo (Notifications) → cho phép trang này.');
    return;
  }
  if (Notification.permission === 'granted') {
    showToast('Thông báo đã được kích hoạt. Bạn sẽ nhận push khi có yêu cầu mới từ Heineken.', 'done');
    try { localStorage.setItem('ks_push_enabled', 'true'); } catch (_) { }
    // Re-subscribe silently (refreshes endpoint + keeps subscription fresh)
    try {
      if (window.pushHelpers && window.pushHelpers.initPush) {
        const phone = currentSession && currentSession.phone || null;
        const role = (currentSession && currentSession.role) || 'qcag';
        await window.pushHelpers.initPush(phone, role, null);
      }
    } catch (_) { }
    qcagDesktopUpdateBellUI();
    return;
  }
  // permission === 'default' → ask user
  try {
    const result = await Notification.requestPermission();
    if (result === 'granted') {
      try { localStorage.setItem('ks_push_enabled', 'true'); } catch (_) { }
      showToast('Đã kích hoạt thông báo thành công', 'done');
      if (window.pushHelpers && window.pushHelpers.initPush) {
        const phone = currentSession && currentSession.phone || null;
        const role = (currentSession && currentSession.role) || 'qcag';
        await window.pushHelpers.initPush(phone, role, null);
      }
    } else if (result === 'denied') {
      showToast('Bạn đã từ chối thông báo. Để bật lại, vào Cài đặt trình duyệt → Thông báo.');
    } else {
      showToast('Bạn chưa cho phép thông báo.');
    }
  } catch (e) {
    showToast('Lỗi khi yêu cầu quyền thông báo: ' + e);
  }
  qcagDesktopUpdateBellUI();
}

function qcagDesktopNormalizeImageUrl(url) {
  const v = String(url || '').trim();
  // Filter out empty strings and the list-endpoint placeholder sentinel '...'
  if (!v || v === '...') return '';
  // `storage.cloud.google.com` often serves HTML/login flow, which breaks <img>.
  // Convert to direct object URL format for browser image rendering.
  return v.replace(
    /^https:\/\/storage\.cloud\.google\.com\/([^/]+)\/(.+)$/i,
    'https://storage.googleapis.com/$1/$2'
  );
}

function qcagDesktopRenderImageUrl(url) {
  const normalized = qcagDesktopNormalizeImageUrl(url);
  if (!normalized) return '';
  return _qcagDesktopImageBlobUrlCache[normalized] || normalized;
}

function qcagDesktopPrepareRenderImageList(rawList) {
  return (Array.isArray(rawList) ? rawList : [])
    .map(qcagDesktopRenderImageUrl)
    .filter(Boolean);
}

function qcagDesktopCollectRequestImageUrls(req) {
  if (!req || typeof req !== 'object') return [];
  const urls = [];
  const pushIfAny = (value) => {
    const normalized = qcagDesktopNormalizeImageUrl(value);
    if (normalized) urls.push(normalized);
  };

  qcagDesktopParseJson(req.statusImages, []).forEach(pushIfAny);
  qcagDesktopParseJson(req.oldContentImages, []).forEach(pushIfAny);
  qcagDesktopParseJson(req.designImages, []).forEach(pushIfAny);
  qcagDesktopParseJson(req.acceptanceImages, []).forEach(pushIfAny);

  const comments = qcagDesktopParseJson(req.comments, []);
  if (Array.isArray(comments)) {
    comments.forEach(c => {
      const images = Array.isArray(c && c.images) ? c.images : [];
      images.forEach(pushIfAny);
    });
  }

  return Array.from(new Set(urls));
}

function qcagDesktopCacheRequest(req) {
  if (!req) return;
  const ids = [req.__backendId, req.id, req.tkCode].filter(Boolean);
  ids.forEach(key => {
    const existing = _qcagDesktopFullRequestCache[key];
    _qcagDesktopFullRequestCache[key] = qcagDesktopMergePreserveImageFields(req, existing);
  });
}

async function qcagDesktopWarmImage(url) {
  const normalized = qcagDesktopNormalizeImageUrl(url);
  if (!normalized) return '';
  if (_qcagDesktopImageBlobUrlCache[normalized]) return _qcagDesktopImageBlobUrlCache[normalized];
  if (_qcagDesktopImageWarmPending[normalized]) return _qcagDesktopImageWarmPending[normalized];

  _qcagDesktopImageWarmPending[normalized] = new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      _qcagDesktopImageBlobUrlCache[normalized] = normalized;
      resolve(normalized);
    };
    img.onerror = () => {
      _qcagDesktopImageBlobUrlCache[normalized] = normalized;
      resolve(normalized);
    };
    img.src = normalized;
  });

  try {
    return await _qcagDesktopImageWarmPending[normalized];
  } finally {
    delete _qcagDesktopImageWarmPending[normalized];
  }
}

async function qcagDesktopWarmRequestAssets(req) {
  const urls = qcagDesktopCollectRequestImageUrls(req);
  if (urls.length === 0) return;
  // Chỉ warm tối đa 2 ảnh đầu tiên (MQ và hiện trạng) thay vì ép tải và decode đồng loạt cả album gây đơ main thread
  const previewUrls = urls.slice(0, 2);
  await Promise.all(previewUrls.map(qcagDesktopWarmImage));
}

async function qcagDesktopGetFullRequest(idOrReq, forceRefresh) {
  const id = typeof idOrReq === 'string'
    ? idOrReq
    : (idOrReq && idOrReq.__backendId);
  if (!id) return null;

  const base = (typeof idOrReq === 'object' && idOrReq)
    ? idOrReq
    : allRequests.find(r => r && (
      r.__backendId === id ||
      String(r.__backendId || '').trim() === String(id).trim() ||
      String(r.id || '').trim() === String(id).trim() ||
      String(r.tkCode || '').trim() === String(id).trim()
    ));
  if (!base) return null;

  const cached = _qcagDesktopFullRequestCache[id];
  const isWarranty = qcagDesktopGetRequestType(base) === 'warranty';
  const hasCachedItems = cached && (typeof cached.items === 'string' ? (cached.items.trim() !== '' && cached.items.trim() !== '[]') : (Array.isArray(cached.items) && cached.items.length > 0));
  if (cached && !forceRefresh && (isWarranty || hasCachedItems)) {
    if (base && (base.updatedAt !== cached.updatedAt || base.editingRequestedAt !== cached.editingRequestedAt || base.status !== cached.status || (base.comments || '').length !== (cached.comments || '').length)) {
      _qcagDesktopFullRequestCache[id] = qcagDesktopMergePreserveImageFields(base, cached);
    }
    return _qcagDesktopFullRequestCache[id];
  }
  if (_qcagDesktopFullRequestPending[id]) return _qcagDesktopFullRequestPending[id];

  _qcagDesktopFullRequestPending[id] = (async () => {
    let merged = cached ? qcagDesktopMergePreserveImageFields(base, cached) : base;
    if (window.dataSdk && typeof window.dataSdk.getOne === 'function') {
      try {
        const r = await window.dataSdk.getOne(id);
        if (r && r.isOk && r.data) {
          r.data._fullDetailFetched = true;
          const isOptimisticActive = !!(typeof window !== 'undefined' && window._qcagLastOptimisticSaveTs &&
            (Date.now() - window._qcagLastOptimisticSaveTs < 5000) &&
            (window._qcagLastOptimisticSaveId === id || window._qcagLastOptimisticSaveId === r.data.__backendId || window._qcagLastOptimisticSaveId === merged.__backendId));
          if (isOptimisticActive) {
            merged = qcagDesktopMergePreserveImageFields(merged, r.data);
            merged._fullDetailFetched = true;
          } else {
            merged = qcagDesktopMergePreserveImageFields(r.data, merged);
            merged._fullDetailFetched = true;
            if (
              !r.data.editingRequestedAt &&
              !r.data.editing_requested_at &&
              String(r.data.subStatus || r.data.sub_status || '').toLowerCase() !== 'pending_edit' &&
              !qcagDesktopHasHeinekenEditRequest(merged)
            ) {
              merged.hasEditRequest = false;
              merged.isEditPending = false;
              delete merged._cachedPendingEdit;
            }
          }
          const idx = allRequests.findIndex(x => x && (
            x.__backendId === id ||
            String(x.__backendId || '').trim() === String(id).trim() ||
            String(x.id || '').trim() === String(id).trim() ||
            String(x.tkCode || '').trim() === String(id).trim()
          ));
          if (idx !== -1) allRequests[idx] = merged;
        }
      } catch (e) {
        merged = base;
      }
    }

    qcagDesktopCacheRequest(merged);
    return merged;
  })();

  try {
    return await _qcagDesktopFullRequestPending[id];
  } finally {
    delete _qcagDesktopFullRequestPending[id];
  }
}

function qcagDesktopScheduleBackgroundWarmup() {
  if (_qcagDesktopBackgroundWarmScheduled) return;
  _qcagDesktopBackgroundWarmScheduled = true;

  const runner = async () => {
    try {
      const currentId = _qcagDesktopCurrentId;
      if (!currentId) return;
      const full = await qcagDesktopGetFullRequest(currentId);
      if (full && _qcagDesktopCurrentId === currentId) {
        await qcagDesktopWarmRequestAssets(full);
      }
    } catch (_) {
    } finally {
      _qcagDesktopBackgroundWarmScheduled = false;
    }
  };

  try {
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(() => { runner(); }, { timeout: 1200 });
      return;
    }
  } catch (_) { }

  setTimeout(() => { runner(); }, 250);
}

function qcagDesktopInitials(name) {
  const v = String(name || '').trim();
  if (!v) return 'U';
  const parts = v.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 1).toUpperCase();
  return (parts[0].slice(0, 1) + parts[parts.length - 1].slice(0, 1)).toUpperCase();
}

// Copy outlet code to clipboard and show toast
function qcagCopyOutletCode(code) {
  try {
    if (!code) { showToast('Không có Outlet Code để sao chép'); return; }
    if (navigator && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(String(code)).then(() => {
        showToast('Đã sao chép Outlet Code');
      }).catch(() => {
        // fallback
        const ta = document.createElement('textarea');
        ta.value = String(code);
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); showToast('Đã sao chép Outlet Code'); } catch (e) { showToast('Không thể sao chép'); }
        ta.remove();
      });
    } else {
      const ta = document.createElement('textarea');
      ta.value = String(code);
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); showToast('Đã sao chép Outlet Code'); } catch (e) { showToast('Không thể sao chép'); }
      ta.remove();
    }
  } catch (e) { console.error('qcagCopyOutletCode', e); showToast('Lỗi sao chép'); }
}

function qcagDesktopDesignState(req) {
  if (req.editingRequestedAt) return 'Chờ chỉnh sửa';
  const designImgs = qcagDesktopParseJson(req.designImages, []);
  return designImgs.length > 0 ? 'Có MQ thiết kế' : 'Chờ MQ thiết kế';
}

// Kiểm tra 1 hạng mục có cần số đo khảo sát thực địa hay không (chuẩn hóa toàn hệ thống)
function qcagExtractItemDimensions(it) {
  if (!it || typeof it !== 'object') return { w: 0, h: 0, isSurveySize: false, isOldSize: false };
  const isOldSize = Boolean(it.useOldSize || it.use_old_size);
  if (isOldSize) return { w: 0, h: 0, isSurveySize: false, isOldSize: true };

  let sw = 0, sh = 0;
  if (it.surveySize) {
    let sObj = it.surveySize;
    if (typeof sObj === 'string') {
      try { sObj = JSON.parse(sObj); } catch (_) { }
    }
    if (sObj && typeof sObj === 'object') {
      sw = parseFloat(sObj.width || sObj.w || 0);
      sh = parseFloat(sObj.height || sObj.h || 0);
    }
  }
  if (!sw && it.survey_width) sw = parseFloat(it.survey_width || 0);
  if (!sh && it.survey_height) sh = parseFloat(it.survey_height || 0);
  if (!sw && it.surveyWidth) sw = parseFloat(it.surveyWidth || 0);
  if (!sh && it.surveyHeight) sh = parseFloat(it.surveyHeight || 0);

  const nw = parseFloat(it.width || 0);
  const nh = parseFloat(it.height || 0);

  const hasSurvey = sw > 0 && sh > 0;
  const hasNormal = nw > 0 && nh > 0;

  if (hasSurvey) {
    return { w: sw, h: sh, isSurveySize: true, isOldSize: false, sw, sh };
  }
  if (hasNormal) {
    return { w: nw, h: nh, isSurveySize: false, isOldSize: false, sw, sh };
  }
  return { w: 0, h: 0, isSurveySize: false, isOldSize: false, sw, sh };
}

function qcagItemNeedsSurvey(it, req) {
  if (!it || typeof it !== 'object' || it.type === 'Hạng mục khác') return false;

  // 1. Chỉ khi hạng mục được chọn "Kích thước cũ" (useOldSize) -> KHÔNG khảo sát
  const isItemOldSize = Boolean(it.useOldSize || it.use_old_size);
  if (isItemOldSize) return false;

  // 2. Trích xuất số đo thực tế (cả kích thước nhập lẫn kích thước khảo sát)
  const dims = qcagExtractItemDimensions(it);
  // Nếu đã có bất kỳ số đo hợp lệ nào (>0) -> ĐÃ HOÀN THÀNH KHẢO SÁT, TUYỆT ĐỐI KHÔNG CẦN KHẢO SÁT LẠI
  if (dims.w > 0 && dims.h > 0) return false;

  // 3. Nếu chưa có số đo và có cờ yêu cầu khảo sát rõ ràng -> Cần khảo sát
  const isSurveyRequested = Boolean(
    it.survey === true || it.survey === 1 || String(it.survey) === 'true' ||
    it.survey_required || it.is_survey ||
    (it.note && String(it.note).toLowerCase().includes('yêu cầu khảo sát'))
  );
  if (isSurveyRequested) return true;

  // 4. Nếu chưa có kích thước nào -> Cần khảo sát
  return true;
}

// Kiểm tra thuần túy xem trong request có hạng mục nào đang thiếu số đo khảo sát hay không (bất kể trạng thái edit)
function qcagHasIncompleteSurveyItems(req) {
  if (!req || typeof req !== 'object') return false;
  const items = qcagDesktopParseJson(req.items || req.surveyItems, []);
  if (Array.isArray(items) && items.length > 0) {
    return items.some(it => qcagItemNeedsSurvey(it, req));
  }
  const hasSurveyFlag = Boolean(req.has_pending_survey || req.hasPendingSurvey || req.surveyRequired || req.survey_required || req.needSurvey || req.need_survey);
  const hasSurveyDone = Boolean(req.surveyMeasurements || req.survey_measurements || (Array.isArray(req.surveyImages) && req.surveyImages.length > 0) || (Array.isArray(req.survey_images) && req.survey_images.length > 0));
  return hasSurveyFlag && !hasSurveyDone;
}

// Kiểm tra 1 request có đang ở trạng thái hiển thị badge 'Chờ khảo sát' hay không (chuẩn hóa đồng bộ List & Detail)
function qcagRequestNeedsSurvey(req) {
  if (!req || typeof req !== 'object') return false;

  // 1. Đơn đã xong và KHÔNG có yêu cầu chỉnh sửa/sửa hạng mục -> Không chờ khảo sát
  const s = String(req.status || 'pending').toLowerCase();
  const isPendingEdit = typeof qcagDesktopIsPendingEditRequest === 'function' && qcagDesktopIsPendingEditRequest(req);
  const hasQuote = Boolean(req.quoteCode || req.quote_code || (req.bridge && (req.bridge.quote_code || req.bridge.quoteCode)));
  const isDone = !isPendingEdit && (s === 'done' || s === 'processed' || s === 'quoted' || s === 'completed' || hasQuote);
  if (isDone) return false;

  // 2. Chờ khảo sát là trạng thái cao nhất: nếu có hạng mục chưa hoàn thành khảo sát (thiếu số đo) -> Bắt buộc Chờ khảo sát
  return qcagHasIncompleteSurveyItems(req);
}

// Helper: Nhận diện request thuộc Dự án Menu Wall
function qcagIsMenuWallRequest(req) {
  if (!req || typeof req !== 'object') return false;
  const content = String(req.content || '').toLowerCase();
  if (content.includes('menu wall') || content.includes('menuwall') || content.includes('[menu wall]')) return true;
  const items = qcagDesktopParseJson(req.items, []);
  if (Array.isArray(items)) {
    return items.some(it => {
      const t = String(it.type || it.content || it.otherContent || '').toLowerCase();
      const c = String(it.code || '').toUpperCase();
      return t.includes('menu wall') || t.includes('menuwall') || c.startsWith('MW');
    });
  }
  return false;
}
if (typeof window !== 'undefined') window.qcagIsMenuWallRequest = qcagIsMenuWallRequest;

// Assign standardized tags for UI-independent classification (100% synchronized with qcagDesktopStatusBadge).
function assignStandardTags(req) {
  if (!req || typeof req !== 'object') return [];
  const tags = [];

  const designImgs = qcagDesktopParseJson(req.designImages, []);
  const status = String(req.status || 'pending').toLowerCase();
  if (qcagIsMenuWallRequest(req)) tags.push('Menu Wall');

  // Processing / Yêu cầu (new) — mutually exclusive primary workflow tag
  if (String(req.type || '').toLowerCase() === 'new') {
    const isPendingEdit = qcagDesktopIsPendingEditRequest(req);
    const hasQuote = Boolean(req.quoteCode || req.quote_code || (req.bridge && (req.bridge.quote_code || req.bridge.quoteCode)));
    const isDone = !isPendingEdit && (status === 'done' || status === 'processed' || status === 'quoted' || status === 'completed' || hasQuote);

    if (qcagRequestNeedsSurvey(req)) {
      tags.push('Chờ khảo sát');
    } else if (isPendingEdit) {
      tags.push('Chờ chỉnh sửa');
    } else if (!isDone && Array.isArray(designImgs) && designImgs.length > 0) {
      tags.push('Chờ xác nhận');
    } else if (!isDone) {
      tags.push('Chờ thiết kế');
    }
  }

  // Processing / Bảo hành (warranty)
  if (qcagDesktopGetRequestType(req) === 'warranty') {
    const _wstat = String(req.status || 'pending').toLowerCase();
    if (_wstat === 'done' || _wstat === 'processed') {
      if (req.warrantyOutOfScope) tags.push('Ngoài phạm vi BH');
      else tags.push('Đã Bảo hành');
    } else {
      tags.push('Chờ kiểm tra');
    }
  }

  // Done tab tags
  if (Array.isArray(designImgs) && designImgs.length > 0 && (status === 'done' || status === 'processed')) {
    tags.push('Đã có MQ');
    // placeholder for external施工 flag (Đã thi công) — controlled by external API later
    if (req.executed === true || req.installed === true || String(req.workStatus || '').toLowerCase() === 'done') {
      tags.push('Đã thi công');
    }
  }

  // warranty done tags are handled above in the warranty block

  // remove duplicates and preserve order
  return Array.from(new Set(tags));
}

function qcagDesktopHasHeinekenEditRequest(req) {
  const comments = qcagDesktopParseJson(req && req.comments, []);
  if (!Array.isArray(comments) || comments.length === 0) return false;

  // Tìm thời điểm yêu cầu chỉnh sửa gần nhất dựa trên timestamp thực tế (chống lỗi do thứ tự mảng)
  let latestEditReqTime = 0;
  for (let i = 0; i < comments.length; i++) {
    const c = comments[i] || {};
    const ct = String(c.commentType || c.type || '').toLowerCase();
    const txt = String(c.text || c.content || '');
    const isEditReq = ct === 'edit-request' || ct === 'edit_request' || /^yêu\s+cầu\s+chỉnh\s+sửa/i.test(txt);
    if (isEditReq) {
      const t = new Date(c.createdAt || c.created_at || 0).getTime();
      if (t > latestEditReqTime) latestEditReqTime = t;
    }
  }

  if (latestEditReqTime === 0) return false;

  // Kiểm tra xem ĐÃ CÓ tin nhắn giải quyết (edit-resolved / QCAG đã chỉnh sửa xong) SAU thời điểm yêu cầu sửa gần nhất chưa
  const hasResolvedAfter = comments.some((c) => {
    if (!c) return false;
    const ct = String(c.commentType || c.type || '').toLowerCase();
    const txt = String(c.text || c.content || '');
    const isResolved = ct === 'edit-resolved' || ct === 'edit_resolved' || /QCAG\s+(đã\s+)?chỉnh\s+sửa\s+xong/i.test(txt);
    if (!isResolved) return false;
    const t = new Date(c.createdAt || c.created_at || 0).getTime();
    return t > latestEditReqTime;
  });

  return !hasResolvedAfter;
}

function qcagDesktopHasLaterEditResolvedComment(comments, index) {
  if (!Array.isArray(comments) || comments.length === 0 || index < 0 || index >= comments.length) return false;
  const targetC = comments[index];
  if (!targetC) return false;
  const targetTime = new Date(targetC.createdAt || targetC.created_at || 0).getTime();
  return comments.some((c) => {
    if (!c) return false;
    const cType = String(c.commentType || c.type || '').toLowerCase();
    const text = String(c.text || c.content || '');
    const isResolved = cType === 'edit-resolved' || cType === 'edit_resolved' || /QCAG\s+(đã\s+)?chỉnh\s+sửa\s+xong/i.test(text);
    if (!isResolved) return false;
    const t = new Date(c.createdAt || c.created_at || 0).getTime();
    return targetTime > 0 ? (t > targetTime) : false;
  });
}

function qcagDesktopIsPendingEditRequest(req) {
  if (!req) return false;
  const s = String(req.status || req.productionApprovalStatus || req.production_approval_status || '').toLowerCase();
  const sub = String(req.subStatus || req.sub_status || req.design_status || '').toLowerCase();
  const hasQuote = Boolean(req.quoteCode || req.quote_code || (req.bridge && (req.bridge.quote_code || req.bridge.quoteCode)));
  const isExplicitDone = (s === 'done' || s === 'completed');
  const hasActiveEditTime = Boolean(req.editingRequestedAt || req.editing_requested_at);

  // 1. Ưu tiên tuyệt đối: sub_status từ DB hoặc status chính là yêu cầu chỉnh sửa
  if (sub === 'pending_edit' || sub === 'pending-edit' || sub === 'edit_requested' || sub === 'request-edit') {
    return true;
  }
  if (s === 'pending-edit' || s === 'edit_requested' || s === 'request-edit') {
    return true;
  }
  // 1b. Nếu đang có bình luận edit-request chưa được edit-resolved giải quyết (trừ khi vừa bấm xác nhận hoàn thành)
  if (req._isExplicitStatusConfirm !== true && qcagDesktopHasHeinekenEditRequest(req)) {
    return true;
  }
  // 2. Chặn cờ phủ quyết nếu client/server đã xác nhận không còn pending edit
  if (req.hasEditRequest === false || req.isEditPending === false) {
    return false;
  }
  // 3. Có mốc thời gian hoặc cờ yêu cầu sửa từ server
  if (req.editingRequestedAt || req.editing_requested_at) {
    // Nếu đơn đã có báo giá hoặc status là quoted/done, kiểm tra xem có bình luận edit chưa được resolve không
    if (s === 'quoted' || hasQuote || isExplicitDone) {
      return Boolean(qcagDesktopHasHeinekenEditRequest(req));
    }
    return true;
  }
  if (req.hasEditRequest || req.isEditPending) {
    const parsedComments = qcagDesktopParseJson(req.comments, []);
    if (Array.isArray(parsedComments) && parsedComments.length > 0 && !qcagDesktopHasHeinekenEditRequest(req)) {
      return false;
    }
    return true;
  }
  // 4. Nếu status đã hoàn thành/done/quoted mà không có cờ chỉnh sửa thì không xem là pending edit
  if (isExplicitDone || ((s === 'quoted' || hasQuote) && sub !== 'pending_edit' && sub !== 'pending-edit' && !hasActiveEditTime)) {
    return false;
  }
  return Boolean(qcagDesktopHasHeinekenEditRequest(req));
}
if (typeof window !== 'undefined') {
  window.qcagDesktopIsPendingEditRequest = qcagDesktopIsPendingEditRequest;
  window.qcagDesktopHasHeinekenEditRequest = qcagDesktopHasHeinekenEditRequest;
}

function qcagDesktopCanEditItems(req) {
  if (!req) return false;
  // Ưu tiên cao nhất: Khi đơn đang có yêu cầu chỉnh sửa từ Sale ("Chờ chỉnh sửa"), BẮT BUỘC cho phép QCAG sửa/thêm/xóa hạng mục
  if (typeof qcagDesktopIsPendingEditRequest === 'function' && qcagDesktopIsPendingEditRequest(req)) {
    return true;
  }
  // Quy tắc nghiệp vụ: Chỉ có duy nhất tag hoàn thành mới không cho phép sửa - thêm - xóa, còn lại các trạng thái khác đều được
  const s = String(req.status || '').toLowerCase().trim();
  if (s === 'done' || s === 'processed' || s === 'completed') {
    return false;
  }
  const _reqType = String(req.type || '').toLowerCase();
  if (_reqType === 'warranty') {
    const _ws = String(req.status || 'pending').toLowerCase().trim();
    if (_ws === 'done' || _ws === 'processed' || _ws === 'completed') {
      return false;
    }
  }
  if (typeof qcagDesktopStatusBadge === 'function') {
    try {
      const badge = qcagDesktopStatusBadge(req);
      if (badge && (badge.cls === 'done' || badge.label === 'Hoàn thành' || badge.label === 'Đã Bảo hành')) {
        return false;
      }
    } catch (e) { }
  }
  if (typeof qcagDesktopIsDone === 'function') {
    try {
      if (qcagDesktopIsDone(req)) return false;
    } catch (e) { }
  }
  return true;
}

function qcagDesktopIsDone(req) {
  if (!req) return false;
  // Nếu đơn đang có yêu cầu chỉnh sửa thì TUYỆT ĐỐI không coi là Done/Hoàn thành!
  if (typeof qcagDesktopIsPendingEditRequest === 'function' && qcagDesktopIsPendingEditRequest(req)) {
    return false;
  }
  const s = String((req.status || '')).toLowerCase();
  const sub = String(req.subStatus || req.sub_status || req.design_status || '').toLowerCase();
  if (sub === 'pending_edit' || sub === 'pending-edit') return false;
  if (s === 'processing' || s === 'pending') return false;
  return s === 'done' || s === 'processed' || s === 'quoted' || s === 'completed';
}

function qcagGetSaleProductionApprovalStatus(req) {
  if (!req) return { key: 'pending', label: 'Chờ Sale', cls: 'status-pending' };

  let raw = '';
  // 1. Tra cứu ưu tiên từ cache Map toàn cục từ DB (đồng bộ 100% với App 1)
  if (typeof window !== 'undefined' && window._qcagProductionApprovalStatusMap) {
    const map = window._qcagProductionApprovalStatusMap;
    // Tuyệt đối chỉ tra theo quote_code và tk_code (Sợi chỉ đỏ nghiệp vụ)
    // Nghiêm cấm dùng req.id (PK DB) hoặc outlet_code vì gây nhầm lẫn giữa các đơn
    const keys = [
      req.quoteCode, req.quote_code,
      req.tkCode, req.tk_code
    ].filter(Boolean);

    for (let i = 0; i < keys.length; i++) {
      const k = String(keys[i]).trim().toLowerCase();
      const cleanK = k.replace(/^bg[-_]?/i, '');
      const match = map.get(cleanK) || map.get(k);
      if (match && match.status) {
        raw = String(match.status).toLowerCase().trim();
        break;
      }
    }
  }

  // 2. Tra cứu từ thuộc tính của chính req nếu chưa có từ map
  if (!raw) {
    raw = String(
      req.productionApprovalStatus ||
      req.production_approval_status ||
      req.approval_status ||
      req.quoteStatus ||
      'pending'
    ).toLowerCase().trim();
  }

  if (raw === 'approved' || raw === 'đã duyệt' || raw === 'done' || raw === 'hoàn thành' || raw === 'processed' || raw === 'da_duyet') {
    return { key: 'approved', label: 'Đã duyệt', cls: 'status-approved' };
  }
  if (raw === 'pending-edit' || raw === 'edit_requested' || raw === 'request-edit' || raw.includes('sửa')) {
    return { key: 'pending-edit', label: 'Yêu cầu sửa', cls: 'status-edit' };
  }
  if (raw === 'rejected' || raw === 'từ chối' || raw === 'tu_choi') {
    return { key: 'rejected', label: 'Từ chối', cls: 'status-rejected' };
  }
  if (raw === 'pending' || raw === 'chờ duyệt' || raw === 'cho_duyet' || raw === 'chờ sale' || raw === 'cho_sale') {
    return { key: 'pending', label: 'Chờ Sale', cls: 'status-pending' };
  }
  return { key: 'pending', label: 'Chờ Sale', cls: 'status-pending' };
}
if (typeof window !== 'undefined') {
  window.qcagGetSaleProductionApprovalStatus = qcagGetSaleProductionApprovalStatus;
}

// ── Edit Outlet Info Modal ────────────────────────────────────────────

function qcagEnsureEditOutletModal() {
  if (document.getElementById('qcagEditOutletModal')) return;
  const wrap = document.createElement('div');
  wrap.id = 'qcagEditOutletModal';
  wrap.className = 'qcag-edit-items-modal hidden';
  wrap.innerHTML = `
    <div class="qcag-edit-items-backdrop" onclick="qcagCloseEditOutletModal()"></div>
    <div class="qcag-edit-items-panel">
      <div class="qcag-edit-items-header">Chỉnh sửa thông tin Outlet</div>
      <div class="qcag-edit-items-body">
        <label>Outlet Code
          <input id="qcagEditOutletCode" type="text" maxlength="20" placeholder="Chưa có code (nhập mã nếu có)..."/>
        </label>
        <label>Tên Outlet
          <input id="qcagEditOutletName" type="text" placeholder="Tên Outlet"/>
        </label>
        <label>Số điện thoại Outlet
          <input id="qcagEditOutletPhone" type="tel" inputmode="numeric" placeholder="SĐT Outlet" oninput="this.value=this.value.replace(/[^0-9+]/g,'')"/>
        </label>
        <label>Địa chỉ Outlet
          <input id="qcagEditOutletAddress" type="text" placeholder="Địa chỉ Outlet"/>
        </label>
        <div style="display:flex;gap:8px;align-items:flex-end;">
          <div style="flex:1;">
            <label style="margin-bottom:0;">Tọa độ GPS (Vĩ độ / Kinh độ)
              <div style="display:flex;gap:6px;margin-top:4px;">
                <input id="qcagEditOutletLat" type="text" placeholder="Vĩ độ (Lat)" style="flex:1;"/>
                <input id="qcagEditOutletLng" type="text" placeholder="Kinh độ (Lng)" style="flex:1;"/>
              </div>
            </label>
          </div>
          <button type="button" class="btn" style="height:36px;white-space:nowrap;padding:0 10px;font-size:12px;margin-bottom:2px;" onclick="qcagDesktopOpenPickLocationFromEditModal()">📍 Bản đồ</button>
        </div>
        <label>Ghi chú (tuỳ chọn)
          <textarea id="qcagEditOutletNote" rows="2" placeholder="Ghi chú chỉnh sửa (không bắt buộc)"></textarea>
        </label>
      </div>
      <div class="qcag-edit-items-actions">
        <button onclick="qcagCloseEditOutletModal()" class="btn">Hủy</button>
        <button onclick="qcagDesktopConfirmEditOutletModal()" class="btn primary">Xác nhận</button>
      </div>
    </div>
  `;
  document.body.appendChild(wrap);
}

function qcagDesktopOpenEditOutletModal() {
  if (!currentDetailRequest) return;
  qcagEnsureEditOutletModal();
  const curCode = currentDetailRequest.outletCode || '';
  document.getElementById('qcagEditOutletCode').value = isPlaceholderOutletCode(curCode) ? '' : curCode;
  document.getElementById('qcagEditOutletName').value = currentDetailRequest.outletName || '';
  document.getElementById('qcagEditOutletPhone').value = currentDetailRequest.phone || '';
  document.getElementById('qcagEditOutletAddress').value = currentDetailRequest.address || '';
  document.getElementById('qcagEditOutletLat').value = currentDetailRequest.outletLat || '';
  document.getElementById('qcagEditOutletLng').value = currentDetailRequest.outletLng || '';
  document.getElementById('qcagEditOutletNote').value = '';
  const modal = document.getElementById('qcagEditOutletModal');
  if (modal) modal.classList.remove('hidden');
}

function qcagCloseEditOutletModal() {
  const modal = document.getElementById('qcagEditOutletModal');
  if (modal) modal.classList.add('hidden');
}

function qcagDesktopOpenPickLocationFromEditModal() {
  const modal = document.getElementById('qcagEditOutletModal');
  if (modal) modal.classList.add('hidden');

  window._onLocationPicked = (lat, lng) => {
    if (modal) modal.classList.remove('hidden');
    const latInp = document.getElementById('qcagEditOutletLat');
    const lngInp = document.getElementById('qcagEditOutletLng');
    if (latInp) latInp.value = lat;
    if (lngInp) lngInp.value = lng;
  };

  const curLat = parseFloat(document.getElementById('qcagEditOutletLat')?.value || currentDetailRequest?.outletLat);
  const curLng = parseFloat(document.getElementById('qcagEditOutletLng')?.value || currentDetailRequest?.outletLng);
  if (!isNaN(curLat) && !isNaN(curLng) && curLat !== 0 && curLng !== 0) {
    if (typeof openSavedLocation === 'function') openSavedLocation(curLat, curLng);
    else if (typeof openLocationModal === 'function') openLocationModal();
  } else {
    if (typeof openLocationModal === 'function') openLocationModal();
  }
}

function qcagDesktopOpenPickLocation() {
  if (!currentDetailRequest) return;
  const targetId = currentDetailRequest.__backendId;

  window._onLocationPicked = async (lat, lng) => {
    if (!currentDetailRequest || currentDetailRequest.__backendId !== targetId) return;

    currentDetailRequest.outletLat = lat;
    currentDetailRequest.outletLng = lng;

    if (_qcagDesktopFullRequestCache[targetId]) {
      _qcagDesktopFullRequestCache[targetId].outletLat = lat;
      _qcagDesktopFullRequestCache[targetId].outletLng = lng;
    }
    const idxAll = allRequests.findIndex(r => r.__backendId === targetId);
    if (idxAll !== -1) {
      allRequests[idxAll].outletLat = lat;
      allRequests[idxAll].outletLng = lng;
    }

    const gpsCell = document.getElementById('qcagOutletGpsCell');
    if (gpsCell) {
      gpsCell.innerHTML = `<button type="button" class="qcag-map-btn" onclick="qcagDesktopOpenPickLocation()" title="Xem và sửa vị trí trên bản đồ">Xem map</button>`;
    }

    if (window.dataSdk) {
      try {
        await window.dataSdk.update({
          __backendId: targetId,
          outletLat: lat,
          outletLng: lng,
          updatedAt: new Date().toISOString()
        });
      } catch (e) {
        console.warn('[qcagDesktopOpenPickLocation] persist failed:', e);
      }
    }

    qcagDesktopRefreshMQInPlace(currentDetailRequest);
    showToast('Đã cập nhật tọa độ định vị GPS thành công', 'done');
  };

  const lat = parseFloat(currentDetailRequest.outletLat);
  const lng = parseFloat(currentDetailRequest.outletLng);
  if (!isNaN(lat) && !isNaN(lng) && lat !== 0 && lng !== 0) {
    if (typeof openSavedLocation === 'function') {
      openSavedLocation(lat, lng);
    } else if (typeof openLocationModal === 'function') {
      openLocationModal();
    }
  } else {
    if (typeof openLocationModal === 'function') {
      openLocationModal();
    }
  }
}

async function qcagDesktopConfirmEditOutletModal() {
  if (!currentDetailRequest) return;
  const newCode = (document.getElementById('qcagEditOutletCode').value || '').trim();
  const newName = (document.getElementById('qcagEditOutletName').value || '').trim();
  const newPhone = (document.getElementById('qcagEditOutletPhone').value || '').trim();
  const newAddress = (document.getElementById('qcagEditOutletAddress').value || '').trim();
  const newLatStr = (document.getElementById('qcagEditOutletLat').value || '').trim();
  const newLngStr = (document.getElementById('qcagEditOutletLng').value || '').trim();
  const note = (document.getElementById('qcagEditOutletNote').value || '').trim();

  if (!newCode || !newName) {
    showToast('Outlet Code và Tên Outlet không được để trống');
    return;
  }

  qcagCloseEditOutletModal();

  const now = new Date().toISOString();
  const editor = (currentSession && (currentSession.name || currentSession.phone)) || 'QCAG';
  const comments = qcagDesktopParseJson(currentDetailRequest.comments, []);

  const changes = [];
  if (newCode !== (currentDetailRequest.outletCode || '')) changes.push(`Outlet Code: ${currentDetailRequest.outletCode || '-'} → ${newCode}`);
  if (newName !== (currentDetailRequest.outletName || '')) changes.push(`Tên Outlet: ${currentDetailRequest.outletName || '-'} → ${newName}`);
  if (newPhone !== (currentDetailRequest.phone || '')) changes.push(`SĐT: ${currentDetailRequest.phone || '-'} → ${newPhone}`);
  if (newAddress !== (currentDetailRequest.address || '')) changes.push(`Địa chỉ: ${currentDetailRequest.address || '-'} → ${newAddress}`);
  if (newLatStr !== String(currentDetailRequest.outletLat || '') || newLngStr !== String(currentDetailRequest.outletLng || '')) {
    changes.push(`Định vị GPS: (${currentDetailRequest.outletLat || '-'}, ${currentDetailRequest.outletLng || '-'}) → (${newLatStr || '-'}, ${newLngStr || '-'})`);
  }
  if (note) changes.push(`Ghi chú: ${note}`);

  if (changes.length === 0) { showToast('Không có thay đổi nào'); return; }

  comments.push({
    authorRole: 'system',
    authorName: 'Hệ thống',
    text: `QCAG (${editor}) chỉnh sửa thông tin Outlet — ${changes.join('; ')}`,
    createdAt: now
  });

  const parsedLat = newLatStr ? parseFloat(newLatStr) : null;
  const parsedLng = newLngStr ? parseFloat(newLngStr) : null;

  const updated = {
    ...currentDetailRequest,
    outletCode: newCode,
    outletName: newName,
    phone: newPhone,
    address: newAddress,
    outletLat: (!isNaN(parsedLat) && parsedLat !== 0) ? parsedLat : null,
    outletLng: (!isNaN(parsedLng) && parsedLng !== 0) ? parsedLng : null,
    comments: JSON.stringify(comments),
    updatedAt: now
  };

  await qcagDesktopPersistRequest(updated, 'Đã cập nhật thông tin Outlet');
  qcagDesktopRefreshMQInPlace(currentDetailRequest);
}

// ── Edit Item Modal (edit existing item) ────────────────────────────────

let _qcagEditItemIndex = null;

function qcagEnsureEditSingleItemModal() {
  if (document.getElementById('qcagEditSingleItemModal')) return;
  const wrap = document.createElement('div');
  wrap.id = 'qcagEditSingleItemModal';
  wrap.className = 'qcag-edit-items-modal hidden';
  wrap.innerHTML = `
    <div class="qcag-edit-items-backdrop" onclick="qcagCloseEditSingleItemModal()"></div>
    <div class="qcag-edit-items-panel">
      <div class="qcag-edit-items-header">Sửa hạng mục</div>
      <div class="qcag-edit-items-body">
        <label>Loại bảng hiệu
          <select id="qcagEditSingleItemType" onchange="qcagEditSingleItemOnTypeChange()">
            <option value="">Chọn hạng mục</option>
            ${(typeof nppSignTypes !== 'undefined' ? ['Bảng Alu Nhà Phân Phối', ...signTypes] : signTypes).map(type => `<option value="${escapeHtml(type)}">${escapeHtml(type)}</option>`).join('')}
          </select>
        </label>
        <div class="qcag-edit-after-type">
          <div class="qcag-edit-grid">
            <label>Hình thức
              <select id="qcagEditSingleItemAction" onchange="qcagEditSingleItemOnActionChange()">
                <option value="">Chọn hình thức</option>
                <option value="Làm mới">Làm mới</option>
                <option value="Thay bạt">Thay bạt</option>
              </select>
            </label>
            <label>Brand
              <select id="qcagEditSingleItemBrand" onchange="qcagEditSingleItemOnBrandChange()">
                <option value="">Chọn brand</option>
                ${allBrands.map(b => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join('')}
              </select>
            </label>
          </div>
          <div id="qcagEditSingleItemSubTypeWrap" class="hidden" style="margin-top:8px;">
            <label>Phân loại
              <select id="qcagEditSingleItemSubType" onchange="qcagEditSingleItemOnSubTypeChange()">
                <option value="">Chọn phân loại</option>
                ${(typeof tigerLogoSubTypes !== 'undefined' ? tigerLogoSubTypes : []).map(st => `<option value="${escapeHtml(st.name)}">${escapeHtml(st.name)}</option>`).join('')}
              </select>
            </label>
          </div>
          <label>Ghi chú / Yêu cầu
            <input id="qcagEditSingleItemNote" type="text" placeholder="Ghi chú"/>
          </label>
          <div style="margin-top:8px;display:flex;gap:8px;align-items:center;">
            <label style="display:flex;gap:8px;align-items:center;">Khảo sát
              <button id="qcagEditSingleItemSurveyToggle" type="button" class="toggle-switch bg-gray-300 rounded-full p-0.5 relative" aria-pressed="false">
                <div class="toggle-slider w-5 h-5 bg-white rounded-full shadow"></div>
              </button>
            </label>
            <label style="display:flex;gap:8px;align-items:center;">Kích thước cũ
              <button id="qcagEditSingleItemUseOldSizeToggle" type="button" class="toggle-switch bg-gray-300 rounded-full p-0.5 relative" aria-pressed="false">
                <div class="toggle-slider w-5 h-5 bg-white rounded-full shadow"></div>
              </button>
            </label>
          </div>
          <div class="qcag-edit-grid-3" style="margin-top:8px;">
            <label>Chiều ngang (m)
              <input id="qcagEditSingleItemWidth" type="text" inputmode="decimal" oninput="sanitizeDecimalInput(this); qcagEditSingleItemOnWidthChange()"/>
            </label>
            <label>Chiều cao (m)
              <input id="qcagEditSingleItemHeight" type="text" inputmode="decimal" oninput="sanitizeDecimalInput(this); qcagEditSingleItemOnHeightChange()"/>
            </label>
            <label>Số trụ
              <input id="qcagEditSingleItemPoles" type="number" min="0" step="1" value="0" oninput="sanitizeIntegerInput(this)"/>
            </label>
          </div>
        </div>
      </div>
      <div class="qcag-edit-items-actions">
        <button onclick="qcagCloseEditSingleItemModal()" class="btn">Hủy</button>
        <button onclick="qcagDesktopConfirmEditSingleItemModal()" class="btn primary">Xác nhận</button>
      </div>
    </div>
  `;
  document.body.appendChild(wrap);
}

function qcagEditSingleItemOnBrandChange() {
  qcagEditSingleItemUpdateSubTypeUI();
}

function qcagEditSingleItemOnWidthChange() {
  const subEl = document.getElementById('qcagEditSingleItemSubType');
  const widthEl = document.getElementById('qcagEditSingleItemWidth');
  const heightEl = document.getElementById('qcagEditSingleItemHeight');
  if (!subEl || !widthEl || !heightEl) return;
  const pair = typeof getMatchingHeinekenPair === 'function' ? getMatchingHeinekenPair(subEl.value, 'width', widthEl.value) : null;
  if (pair) {
    heightEl.value = pair.height;
  }
}

function qcagEditSingleItemOnHeightChange() {
  const subEl = document.getElementById('qcagEditSingleItemSubType');
  const widthEl = document.getElementById('qcagEditSingleItemWidth');
  const heightEl = document.getElementById('qcagEditSingleItemHeight');
  if (!subEl || !widthEl || !heightEl) return;
  const pair = typeof getMatchingHeinekenPair === 'function' ? getMatchingHeinekenPair(subEl.value, 'height', heightEl.value) : null;
  if (pair) {
    widthEl.value = pair.width;
  }
}

function qcagEditSingleItemOnActionChange() {
  const actionEl = document.getElementById('qcagEditSingleItemAction');
  const noteEl = document.getElementById('qcagEditSingleItemNote');
  const act = actionEl ? actionEl.value : '';
  if (!noteEl) return;
  if (act === 'Di dời') {
    noteEl.placeholder = 'Nhập tên quán nơi lấy Logo (bắt buộc) và yêu cầu khác nếu có';
  } else if (act === 'Thu hồi') {
    noteEl.placeholder = 'Nhập nơi lưu trữ (bắt buộc) và yêu cầu khác nếu có';
  } else {
    noteEl.placeholder = 'Ghi chú';
  }
}

function qcagEditSingleItemUpdateSubTypeUI() {
  const typeEl = document.getElementById('qcagEditSingleItemType');
  const brandEl = document.getElementById('qcagEditSingleItemBrand');
  const subWrap = document.getElementById('qcagEditSingleItemSubTypeWrap');
  const subEl = document.getElementById('qcagEditSingleItemSubType');
  if (!subWrap || !subEl) return;
  const isLogoIndoorTiger = (typeEl && typeEl.value === 'Logo indoor') && (brandEl && brandEl.value === 'Tiger');
  const isLogoIndoorHeineken = (typeEl && typeEl.value === 'Logo indoor') && (brandEl && brandEl.value === 'Heineken');

  if (isLogoIndoorTiger) {
    subWrap.classList.remove('hidden');
    const prev = subEl.value;
    subEl.innerHTML = `<option value="">Chọn phân loại</option>` + (typeof tigerLogoSubTypes !== 'undefined' ? tigerLogoSubTypes : []).map(st => `<option value="${escapeHtml(st.name)}">${escapeHtml(st.name)}</option>`).join('');
    if ((typeof tigerLogoSubTypes !== 'undefined' ? tigerLogoSubTypes : []).some(s => s.name === prev)) subEl.value = prev;
    else subEl.value = '';
  } else if (isLogoIndoorHeineken) {
    subWrap.classList.remove('hidden');
    const prev = subEl.value;
    subEl.innerHTML = `<option value="">Chọn phân loại</option>` + (typeof heinekenLogoSubTypes !== 'undefined' ? heinekenLogoSubTypes : []).map(st => `<option value="${escapeHtml(st.name)}">${escapeHtml(st.name)}</option>`).join('');
    if ((typeof heinekenLogoSubTypes !== 'undefined' ? heinekenLogoSubTypes : []).some(s => s.name === prev)) subEl.value = prev;
    else subEl.value = '';
  } else {
    subWrap.classList.add('hidden');
    if (subEl.value) {
      subEl.value = '';
      qcagEditSingleItemOnSubTypeChange();
    }
  }
}

function qcagEditSingleItemOnSubTypeChange() {
  const typeEl = document.getElementById('qcagEditSingleItemType');
  const subEl = document.getElementById('qcagEditSingleItemSubType');
  const widthEl = document.getElementById('qcagEditSingleItemWidth');
  const heightEl = document.getElementById('qcagEditSingleItemHeight');
  const actionEl = document.getElementById('qcagEditSingleItemAction');
  const polesEl = document.getElementById('qcagEditSingleItemPoles');
  const subType = subEl ? subEl.value : '';
  const sl = String(subType || '').toLowerCase();
  const selectedType = typeEl ? typeEl.value : 'Logo indoor';

  if (actionEl) {
    actionEl.disabled = false;
    const prevAct = actionEl.value;
    const actions = typeof getActionsForItem === 'function' ? getActionsForItem(selectedType, { subType }) : ['Làm mới', 'Sửa chữa', 'Di dời', 'Thu hồi'];
    actionEl.innerHTML = `<option value="">Chọn hình thức</option>` + actions.map(a => `<option value="${escapeHtml(a)}">${escapeHtml(a)}</option>`).join('');
    if (actions.includes(prevAct)) {
      actionEl.value = prevAct;
    } else {
      actionEl.value = 'Làm mới';
    }
  }

  if (sl.includes('tranh đèn') || sl.includes('tranh den') || sl.includes('light poster')) {
    if (widthEl) { widthEl.value = '1.1'; widthEl.disabled = true; widthEl.style.opacity = '0.7'; }
    if (heightEl) { heightEl.value = '0.8'; heightEl.disabled = true; heightEl.style.opacity = '0.7'; }
    if (polesEl) { polesEl.value = 0; polesEl.disabled = true; polesEl.style.opacity = '0.5'; }
  } else if (sl.includes('emlemd') || sl.includes('emblemd')) {
    if (widthEl) { widthEl.value = '0.8'; widthEl.disabled = true; widthEl.style.opacity = '0.7'; }
    if (heightEl) { heightEl.value = '0.77'; heightEl.disabled = true; heightEl.style.opacity = '0.7'; }
    if (polesEl) { polesEl.disabled = false; polesEl.style.opacity = ''; }
  } else if (sl.includes('square') || sl.includes('suqare')) {
    if (widthEl) { widthEl.value = '0.8'; widthEl.disabled = true; widthEl.style.opacity = '0.7'; }
    if (heightEl) { heightEl.value = '0.71'; heightEl.disabled = true; heightEl.style.opacity = '0.7'; }
    if (polesEl) { polesEl.disabled = false; polesEl.style.opacity = ''; }
  } else if (sl.includes('group social') || sl.includes('ngôi sao') || sl.includes('ngoi sao')) {
    if (widthEl) {
      widthEl.disabled = false;
      widthEl.style.opacity = '';
      if (!widthEl.value || !['0.6', '0.8', '1.0', '1'].includes(widthEl.value)) widthEl.value = '0.6';
    }
    if (heightEl) {
      heightEl.disabled = false;
      heightEl.style.opacity = '';
      if (!heightEl.value || !['0.9', '1.2', '1.5'].includes(heightEl.value)) heightEl.value = '0.9';
    }
    if (polesEl) { polesEl.disabled = false; polesEl.style.opacity = ''; }
  } else if (sl.includes('young social') || sl.includes('lưới') || sl.includes('luoi')) {
    if (widthEl) {
      widthEl.disabled = false;
      widthEl.style.opacity = '';
      if (!widthEl.value || !['0.68', '0.9'].includes(widthEl.value)) widthEl.value = '0.68';
    }
    if (heightEl) {
      heightEl.disabled = false;
      heightEl.style.opacity = '';
      if (!heightEl.value || !['0.9', '1.186'].includes(heightEl.value)) heightEl.value = '0.9';
    }
    if (polesEl) { polesEl.disabled = false; polesEl.style.opacity = ''; }
  } else {
    // Khác hoặc rỗng
    if (widthEl) {
      if (widthEl.disabled || ['1.1', '0.8', '0.6', '0.68'].includes(widthEl.value)) widthEl.value = '';
      widthEl.disabled = false;
      widthEl.style.opacity = '';
    }
    if (heightEl) {
      if (heightEl.disabled || ['0.8', '0.77', '0.71', '0.9', '1.2', '1.5', '1.186'].includes(heightEl.value)) heightEl.value = '';
      heightEl.disabled = false;
      heightEl.style.opacity = '';
    }
    if (polesEl) { polesEl.disabled = false; polesEl.style.opacity = ''; }
  }
  qcagEditSingleItemOnActionChange();
}

function qcagEditSingleItemOnTypeChange() {
  const typeEl = document.getElementById('qcagEditSingleItemType');
  const brandEl = document.getElementById('qcagEditSingleItemBrand');
  const actionEl = document.getElementById('qcagEditSingleItemAction');
  if (!typeEl || !brandEl) return;
  const selectedType = typeEl.value || '';
  if (!selectedType) return;

  const previousBrand = brandEl.value || '';
  const previousAction = actionEl ? (actionEl.value || '') : '';

  const brands = getBrandsForType(selectedType);
  const stLower = String(selectedType || '').toLowerCase();
  const isRem = stLower.includes('rèm') || stLower.includes('rem');
  const isMaiChe = !isRem && (stLower.includes('mái che') || stLower.includes('mai che') || stLower.includes('mái hiên') || stLower.includes('mai hien'));
  const isNoPoles = isMaiChe || isRem;

  const isTranhDen = stLower.includes('tranh đèn') || stLower.includes('tranh den');
  const isEmlemd = stLower.includes('emlemd') || stLower.includes('emblemd');
  const isTigerSquare = stLower.includes('tiger square');

  if (Array.isArray(brands) && brands.length > 0) {
    brandEl.innerHTML = `<option value="">Chọn brand</option>${brands.map(b => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join('')}`;
    if (isMaiChe || isTranhDen || isEmlemd || isTigerSquare) {
      brandEl.value = 'Tiger';
      brandEl.disabled = true;
    } else if (brands.includes(previousBrand)) {
      brandEl.value = previousBrand;
      brandEl.disabled = false;
    } else if (brands.length === 1) {
      brandEl.value = brands[0];
      brandEl.disabled = false;
    } else {
      brandEl.value = '';
      brandEl.disabled = false;
    }
  } else {
    brandEl.innerHTML = '<option value="">Chọn brand</option>';
    brandEl.value = '';
    brandEl.disabled = false;
  }
  const widthEl = document.getElementById('qcagEditSingleItemWidth');
  const heightEl = document.getElementById('qcagEditSingleItemHeight');
  if (isTranhDen) {
    if (widthEl) { widthEl.value = '1.1'; widthEl.disabled = true; widthEl.style.opacity = '0.7'; }
    if (heightEl) { heightEl.value = '0.8'; heightEl.disabled = true; heightEl.style.opacity = '0.7'; }
  } else if (isEmlemd) {
    if (widthEl) { widthEl.value = '0.8'; widthEl.disabled = true; widthEl.style.opacity = '0.7'; }
    if (heightEl) { heightEl.value = '0.77'; heightEl.disabled = true; heightEl.style.opacity = '0.7'; }
  } else if (isTigerSquare) {
    if (widthEl) { widthEl.value = '0.8'; widthEl.disabled = true; widthEl.style.opacity = '0.7'; }
    if (heightEl) { heightEl.value = '0.71'; heightEl.disabled = true; heightEl.style.opacity = '0.7'; }
  } else {
    if (widthEl) {
      if (widthEl.disabled || widthEl.value === '1.1' || widthEl.value === '0.8') widthEl.value = '';
      widthEl.disabled = false;
      widthEl.style.opacity = '';
    }
    if (heightEl) {
      if (heightEl.disabled || heightEl.value === '0.8' || heightEl.value === '0.77' || heightEl.value === '0.71') heightEl.value = '';
      heightEl.disabled = false;
      heightEl.style.opacity = '';
    }
  }
  try {
    if (actionEl) {
      const subEl = document.getElementById('qcagEditSingleItemSubType');
      const validActions = typeof getActionsForItem === 'function' ? getActionsForItem(selectedType, { subType: subEl ? subEl.value : '' }) : ['Làm mới', 'Thay bạt'];
      if (isNoPoles) {
        actionEl.disabled = true;
        actionEl.innerHTML = `<option value="Làm mới">Làm mới</option>`;
        actionEl.value = 'Làm mới';
      } else {
        actionEl.disabled = false;
        actionEl.innerHTML = `<option value="">Chọn hình thức</option>` + validActions.map(a => `<option value="${escapeHtml(a)}">${escapeHtml(a)}</option>`).join('');
        actionEl.value = validActions.includes(previousAction) ? previousAction : '';
      }
      qcagEditSingleItemOnActionChange();
    }
  } catch (e) { }

  // Vô hiệu hóa hoặc bật lại input số trụ
  try {
    const polesEl = document.getElementById('qcagEditSingleItemPoles');
    if (polesEl) {
      if (isNoPoles) {
        polesEl.value = 0;
        polesEl.disabled = true;
        polesEl.style.opacity = '0.5';
        polesEl.style.cursor = 'not-allowed';
      } else {
        polesEl.disabled = false;
        polesEl.style.opacity = '';
        polesEl.style.cursor = '';
      }
    }
  } catch (e) { }

  qcagEditSingleItemUpdateSubTypeUI();
}

function qcagDesktopOpenEditItemModal(index) {
  if (!currentDetailRequest || !qcagDesktopCanEditItems(currentDetailRequest)) return;
  qcagEnsureEditSingleItemModal();
  _qcagEditItemIndex = index;

  const items = qcagDesktopParseJson(currentDetailRequest.items, []);
  const item = items[index] || {};

  // Pre-fill type
  const typeEl = document.getElementById('qcagEditSingleItemType');
  typeEl.value = item.type || '';
  // Populate brands/action UI according to type
  qcagEditSingleItemOnTypeChange();
  const brandEl = document.getElementById('qcagEditSingleItemBrand');
  if (brandEl) brandEl.value = item.brand || '';

  // Pre-fill subType
  const subEl = document.getElementById('qcagEditSingleItemSubType');
  if (subEl) {
    let preSub = item.subType || item.sub_type || (item.type === 'Logo indoor' ? (item.otherContent || item.other_content || '') : '');
    if (!preSub && item.type === 'Logo indoor' && String(item.brand || '').toLowerCase().includes('tiger') && typeof tigerLogoSubTypes !== 'undefined') {
      const w = parseFloat(item.width || 0), h = parseFloat(item.height || 0);
      const mSt = tigerLogoSubTypes.find(st => (Math.abs(w - st.width) <= 0.02 && Math.abs(h - st.height) <= 0.02) || (Math.abs(w - st.height) <= 0.02 && Math.abs(h - st.width) <= 0.02));
      if (mSt) preSub = mSt.name;
    }
    if (preSub) {
      subEl.value = (typeof getTigerSubTypeLabel === 'function' ? getTigerSubTypeLabel(preSub) : preSub);
    } else if (item.type && item.type.includes('Tranh đèn')) {
      subEl.value = 'Light Poster - Tranh đèn';
    } else if (item.type && (item.type.includes('Emlemd') || item.type.includes('Emblemd'))) {
      subEl.value = 'Emlemd 2 mặt';
    } else if (item.type && (item.type.includes('Tiger Square') || item.type.includes('Square') || item.type.includes('Suqare'))) {
      subEl.value = 'Suqare Flat 1 mặt (treo tường)';
    } else {
      subEl.value = '';
    }
  }
  qcagEditSingleItemUpdateSubTypeUI();
  if (subEl && subEl.value) {
    qcagEditSingleItemOnSubTypeChange();
  }

  // Pre-fill action & note
  document.getElementById('qcagEditSingleItemAction').value = item.action || '';
  document.getElementById('qcagEditSingleItemNote').value = item.note || item.otherContent || '';
  qcagEditSingleItemOnActionChange();

  // Pre-fill size fields
  const widthEl = document.getElementById('qcagEditSingleItemWidth');
  const heightEl = document.getElementById('qcagEditSingleItemHeight');
  const polesEl = document.getElementById('qcagEditSingleItemPoles');
  if (widthEl) widthEl.value = (item.surveySize && item.surveySize.width) || item.width || '';
  if (heightEl) heightEl.value = (item.surveySize && item.surveySize.height) || item.height || '';
  if (polesEl) polesEl.value = item.poles || 0;

  // Prefill toggles (survey / useOldSize)
  try {
    const sBtn = document.getElementById('qcagEditSingleItemSurveyToggle');
    const uBtn = document.getElementById('qcagEditSingleItemUseOldSizeToggle');
    if (sBtn) {
      if (item.survey) {
        sBtn.classList.add('bg-gray-900', 'toggle-on');
        sBtn.classList.remove('bg-gray-300');
        sBtn.setAttribute('aria-pressed', 'true');
      } else {
        sBtn.classList.remove('bg-gray-900', 'toggle-on');
        sBtn.classList.add('bg-gray-300');
        sBtn.setAttribute('aria-pressed', 'false');
      }
    }
    if (uBtn) {
      if (item.useOldSize) {
        uBtn.classList.add('bg-gray-900', 'toggle-on');
        uBtn.classList.remove('bg-gray-300');
        uBtn.setAttribute('aria-pressed', 'true');
      } else {
        uBtn.classList.remove('bg-gray-900', 'toggle-on');
        uBtn.classList.add('bg-gray-300');
        uBtn.setAttribute('aria-pressed', 'false');
      }
    }
  } catch (e) { }

  const modal = document.getElementById('qcagEditSingleItemModal');
  if (modal) modal.classList.remove('hidden');
}

function qcagCloseEditSingleItemModal() {
  const modal = document.getElementById('qcagEditSingleItemModal');
  if (modal) modal.classList.add('hidden');
  _qcagEditItemIndex = null;
}

async function qcagDesktopConfirmEditSingleItemModal() {
  if (!currentDetailRequest || !qcagDesktopCanEditItems(currentDetailRequest)) return;
  const idx = _qcagEditItemIndex;
  if (typeof idx !== 'number' || idx < 0) return;

  const newType = (document.getElementById('qcagEditSingleItemType').value || '').trim();
  const newAction = (document.getElementById('qcagEditSingleItemAction').value || '').trim();
  const newBrand = (document.getElementById('qcagEditSingleItemBrand').value || '').trim();
  const newNote = (document.getElementById('qcagEditSingleItemNote').value || '').trim();
  const newWidth = parseFloat((document.getElementById('qcagEditSingleItemWidth') || {}).value) || 0;
  const newHeight = parseFloat((document.getElementById('qcagEditSingleItemHeight') || {}).value) || 0;

  if (!newType) { showToast('Vui lòng chọn loại hạng mục'); return; }

  if (newAction === 'Di dời' && !newNote) {
    showToast('Vui lòng nhập tên quán nơi lấy Logo cho hình thức Di dời');
    return;
  }
  if (newAction === 'Thu hồi' && !newNote) {
    showToast('Vui lòng nhập nơi lưu trữ cho hình thức Thu hồi');
    return;
  }

  const ntLower = newType.toLowerCase();
  const isNoPoles = newType === 'Mái che di động' || newType === 'Rèm Mái Che' || ntLower.includes('mái che') || ntLower.includes('mai che') || ntLower.includes('rèm') || ntLower.includes('rem');
  const newPoles = isNoPoles ? 0 : (parseInt((document.getElementById('qcagEditSingleItemPoles') || {}).value, 10) || 0);

  const subTypeEl = document.getElementById('qcagEditSingleItemSubType');
  const newSubType = (newType === 'Logo indoor' && (newBrand === 'Tiger' || newBrand === 'Heineken') && subTypeEl) ? (subTypeEl.value || '').trim() : '';

  const sBtn = document.getElementById('qcagEditSingleItemSurveyToggle');
  const uBtn = document.getElementById('qcagEditSingleItemUseOldSizeToggle');
  const newSurvey = newType === 'Hạng mục khác' ? false : !!(sBtn && sBtn.classList.contains('toggle-on'));
  const newUseOldSize = !!(uBtn && uBtn.classList.contains('toggle-on'));

  if (newType === 'Logo indoor' && (newBrand === 'Tiger' || newBrand === 'Heineken') && !newSubType) {
    showToast(`Vui lòng chọn phân loại logo ${newBrand}`);
    return;
  }

  qcagCloseEditSingleItemModal();

  const items = Array.isArray(qcagDesktopParseJson(currentDetailRequest.items, []))
    ? [...qcagDesktopParseJson(currentDetailRequest.items, [])]
    : [];
  if (!items[idx]) { showToast('Không tìm thấy hạng mục'); return; }

  const oldItem = items[idx];
  const now = new Date().toISOString();
  const editor = (currentSession && (currentSession.name || currentSession.phone)) || 'QCAG';

  const changes = [];
  if (newType !== (oldItem.type || '')) changes.push(`Loại: ${oldItem.type || '-'} → ${newType}`);
  if (newSubType !== (oldItem.subType || '')) changes.push(`Phân loại: ${oldItem.subType || '-'} → ${newSubType || '-'}`);
  if (newBrand !== (oldItem.brand || '')) changes.push(`Brand: ${oldItem.brand || '-'} → ${newBrand}`);
  if (newAction !== (oldItem.action || '')) changes.push(`Hình thức: ${oldItem.action || '-'} → ${newAction}`);
  const oldNote = oldItem.note || oldItem.otherContent || '';
  if (newNote !== oldNote) changes.push(`Ghi chú: ${oldNote || '-'} → ${newNote || '-'}`);
  const oldWidth = oldItem.width || 0;
  const oldHeight = oldItem.height || 0;
  const oldPoles = oldItem.poles || 0;
  if (newWidth !== oldWidth) changes.push(`Chiều ngang: ${oldWidth}m → ${newWidth}m`);
  if (newHeight !== oldHeight) changes.push(`Chiều cao: ${oldHeight}m → ${newHeight}m`);
  if (newPoles !== oldPoles) changes.push(`Số trụ: ${oldPoles} → ${newPoles}`);
  if (newSurvey !== !!oldItem.survey) changes.push(`Khảo sát: ${oldItem.survey ? 'Có' : 'Không'} → ${newSurvey ? 'Có' : 'Không'}`);
  if (newUseOldSize !== !!oldItem.useOldSize) changes.push(`Kích thước cũ: ${oldItem.useOldSize ? 'Có' : 'Không'} → ${newUseOldSize ? 'Có' : 'Không'}`);

  items[idx] = {
    ...oldItem,
    type: newType,
    subType: (newType === 'Logo indoor' && newBrand === 'Tiger') ? (newSubType || undefined) : undefined,
    brand: newBrand,
    action: newAction,
    note: newNote,
    width: (newSurvey || newUseOldSize) ? null : (newWidth || oldItem.width || null),
    height: (newSurvey || newUseOldSize) ? null : (newHeight || oldItem.height || null),
    poles: newPoles,
    survey: newSurvey,
    useOldSize: newUseOldSize,
    otherContent: newType === 'Hạng mục khác' ? newNote : (newSubType || (oldItem.type === 'Logo indoor' ? '' : (oldItem.otherContent || ''))),
    editedByQCAG: true,
    editedByQCAGBy: editor,
    editedByQCAGAt: now
  };
  if (!newSurvey || newSurvey !== !!oldItem.survey || newUseOldSize) {
    delete items[idx].surveySize;
    items[idx].survey_width = null;
    items[idx].survey_height = null;
  }

  const comments = qcagDesktopParseJson(currentDetailRequest.comments, []);
  if (changes.length > 0) {
    comments.push({
      authorRole: 'system',
      authorName: 'Hệ thống',
      text: `QCAG (${editor}) sửa hạng mục #${idx + 1} — ${changes.join('; ')}`,
      createdAt: now
    });
  }

  const isCurrentlyPendingEdit = (typeof qcagDesktopIsPendingEditRequest === 'function' && qcagDesktopIsPendingEditRequest(currentDetailRequest))
    || currentDetailRequest.subStatus === 'pending_edit'
    || currentDetailRequest.sub_status === 'pending_edit'
    || currentDetailRequest.hasEditRequest === true
    || currentDetailRequest.isEditPending === true
    || Boolean(currentDetailRequest.editingRequestedAt || currentDetailRequest.editing_requested_at);
  const stillNeedsSurvey = items.some(it => qcagItemNeedsSurvey(it, currentDetailRequest));
  const rollbackRequest = { ...currentDetailRequest };
  const updated = {
    ...currentDetailRequest,
    items: JSON.stringify(items),
    hasPendingSurvey: stillNeedsSurvey,
    has_pending_survey: stillNeedsSurvey,
    comments: JSON.stringify(comments),
    updatedAt: now
  };
  if (isCurrentlyPendingEdit) {
    updated.subStatus = 'pending_edit';
    updated.sub_status = 'pending_edit';
    updated.hasEditRequest = true;
    updated.isEditPending = true;
    updated.status = 'processing';
    if (currentDetailRequest.editingRequestedAt) updated.editingRequestedAt = currentDetailRequest.editingRequestedAt;
    if (currentDetailRequest.editing_requested_at) updated.editing_requested_at = currentDetailRequest.editing_requested_at;
    updated._mqReplacedDuringEdit = Boolean(currentDetailRequest._mqReplacedDuringEdit);
  }
  if (typeof assignStandardTags === 'function') updated.standardTags = assignStandardTags(updated);

  // Optimistic UI: Cập nhật RAM state, cache và làm tươi DOM bảng hạng mục ngay lập tức
  if (typeof window !== 'undefined') {
    window._qcagLastOptimisticSaveTs = Date.now();
    window._qcagLastOptimisticSaveId = updated.__backendId;
  }
  currentDetailRequest = updated;
  qcagDesktopCacheRequest(updated);
  const idxAll = (typeof allRequests !== 'undefined' && Array.isArray(allRequests)) ? allRequests.findIndex(r => r.__backendId === updated.__backendId) : -1;
  if (idxAll !== -1) allRequests[idxAll] = updated;
  _qcagDesktopInPlaceRefresh(updated);

  try {
    const ok = await qcagDesktopPersistRequest(updated, 'Đã cập nhật hạng mục', true);
    if (!ok) throw new Error('Persist failed');
  } catch (err) {
    showToast('Lỗi khi lưu hạng mục, đang hoàn tác');
    currentDetailRequest = rollbackRequest;
    qcagDesktopCacheRequest(rollbackRequest);
    if (idxAll !== -1) allRequests[idxAll] = rollbackRequest;
    _qcagDesktopInPlaceRefresh(rollbackRequest);
  }
}

// ── Add Item Modal (existing) ─────────────────────────────────────────

function qcagEnsureEditItemsModal() {
  if (document.getElementById('qcagEditItemsModal')) return;
  const wrap = document.createElement('div');
  wrap.id = 'qcagEditItemsModal';
  wrap.className = 'qcag-edit-items-modal hidden';
  wrap.innerHTML = `
    <div class="qcag-edit-items-backdrop" onclick="qcagCloseEditItemsModal()"></div>
    <div class="qcag-edit-items-panel">
      <div class="qcag-edit-items-header">Thêm hạng mục</div>
      <div class="qcag-edit-items-body">
        <label>
          Loại bảng hiệu
          <select id="qcagEditItemType" onchange="qcagDesktopEditItemsOnTypeChange()">
            <option value="">Chọn hạng mục</option>
            ${(typeof nppSignTypes !== 'undefined' ? ['Bảng Alu Nhà Phân Phối', ...signTypes] : signTypes).map(type => `<option value="${escapeHtml(type)}">${escapeHtml(type)}</option>`).join('')}
          </select>
        </label>

        <div class="qcag-edit-after-type hidden">
          <div class="qcag-edit-grid">
            <label>
              Hình thức
              <select id="qcagEditItemAction" onchange="qcagEditItemOnActionChange()">
                <option value="">Chọn hình thức</option>
                <option value="Làm mới">Làm mới</option>
                <option value="Thay bạt">Thay bạt</option>
              </select>
            </label>

            <label>
              Brand
              <select id="qcagEditItemBrand" onchange="qcagEditItemOnBrandChange()">
                <option value="">Chọn brand</option>
                ${allBrands.map(b => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join('')}
              </select>
            </label>
          </div>

          <div id="qcagEditItemSubTypeWrap" class="hidden" style="margin-top:8px;">
            <label>Phân loại
              <select id="qcagEditItemSubType" onchange="qcagEditItemOnSubTypeChange()">
                <option value="">Chọn phân loại</option>
                ${(typeof tigerLogoSubTypes !== 'undefined' ? tigerLogoSubTypes : []).map(st => `<option value="${escapeHtml(st.name)}">${escapeHtml(st.name)}</option>`).join('')}
              </select>
            </label>
          </div>

          <label>Yêu cầu
            <input id="qcagEditItemNote" type="text" placeholder="Ghi chú" oninput="qcagEditItemsMaybeValidate()"/>
          </label>

          <div class="qcag-edit-grid-3">
            <label>Chiều ngang (m)
              <input id="qcagEditItemWidth" type="text" inputmode="decimal" oninput="sanitizeDecimalInput(this); qcagEditItemOnWidthChange(); qcagEditItemsMaybeValidate()" />
            </label>
            <label>Chiều cao (m)
              <input id="qcagEditItemHeight" type="text" inputmode="decimal" oninput="sanitizeDecimalInput(this); qcagEditItemOnHeightChange(); qcagEditItemsMaybeValidate()" />
            </label>
            <label>Số trụ
              <input id="qcagEditItemPoles" type="number" min="0" step="1" value="0" oninput="sanitizeIntegerInput(this); qcagEditItemsMaybeValidate()" />
            </label>
          </div>
          
          <div style="margin-top:8px;display:flex;gap:8px;align-items:center;">
            <label style="display:flex;gap:8px;align-items:center;">Khảo sát
              <button id="qcagEditItemSurveyToggle" type="button" class="toggle-switch bg-gray-300 rounded-full p-0.5 relative" aria-pressed="false">
                <div class="toggle-slider w-5 h-5 bg-white rounded-full shadow"></div>
              </button>
            </label>
            <label style="display:flex;gap:8px;align-items:center;">Kích thước cũ
              <button id="qcagEditItemUseOldSizeToggle" type="button" class="toggle-switch bg-gray-300 rounded-full p-0.5 relative" aria-pressed="false">
                <div class="toggle-slider w-5 h-5 bg-white rounded-full shadow"></div>
              </button>
            </label>
          </div>

          </label>
        </div>

        <div class="qcag-edit-other hidden">
          <label>Nội dung yêu cầu
            <textarea id="qcagEditItemOtherContent" rows="3" placeholder="Mô tả chi tiết yêu cầu" class="w-full px-3 py-2.5 border border-gray-200 rounded-lg bg-white text-sm resize-none"></textarea>
          </label>
        </div>
      </div>
      <div class="qcag-edit-items-actions">
        <button onclick="qcagCloseEditItemsModal()" class="btn">Hủy</button>
        <button id="qcagEditItemConfirmBtn" onclick="qcagDesktopConfirmEditItemsModal()" class="btn primary" disabled>Thêm</button>
      </div>
    </div>
  `;
  document.body.appendChild(wrap);
}

function qcagEditItemOnBrandChange() {
  qcagEditItemUpdateSubTypeUI();
  qcagEditItemsMaybeValidate();
}

function qcagEditItemOnWidthChange() {
  const subEl = document.getElementById('qcagEditItemSubType');
  const widthEl = document.getElementById('qcagEditItemWidth');
  const heightEl = document.getElementById('qcagEditItemHeight');
  if (!subEl || !widthEl || !heightEl) return;
  const pair = typeof getMatchingHeinekenPair === 'function' ? getMatchingHeinekenPair(subEl.value, 'width', widthEl.value) : null;
  if (pair) {
    heightEl.value = pair.height;
  }
}

function qcagEditItemOnHeightChange() {
  const subEl = document.getElementById('qcagEditItemSubType');
  const widthEl = document.getElementById('qcagEditItemWidth');
  const heightEl = document.getElementById('qcagEditItemHeight');
  if (!subEl || !widthEl || !heightEl) return;
  const pair = typeof getMatchingHeinekenPair === 'function' ? getMatchingHeinekenPair(subEl.value, 'height', heightEl.value) : null;
  if (pair) {
    widthEl.value = pair.width;
  }
}

function qcagEditItemUpdateSubTypeUI() {
  const typeEl = document.getElementById('qcagEditItemType');
  const brandEl = document.getElementById('qcagEditItemBrand');
  const subWrap = document.getElementById('qcagEditItemSubTypeWrap');
  const subEl = document.getElementById('qcagEditItemSubType');
  if (!subWrap || !subEl) return;
  const isLogoIndoorTiger = (typeEl && typeEl.value === 'Logo indoor') && (brandEl && brandEl.value === 'Tiger');
  const isLogoIndoorHeineken = (typeEl && typeEl.value === 'Logo indoor') && (brandEl && brandEl.value === 'Heineken');
  if (isLogoIndoorTiger) {
    subWrap.classList.remove('hidden');
    const prev = subEl.value;
    subEl.innerHTML = `<option value="">Chọn phân loại</option>` + (typeof tigerLogoSubTypes !== 'undefined' ? tigerLogoSubTypes : []).map(st => `<option value="${escapeHtml(st.name)}">${escapeHtml(st.name)}</option>`).join('');
    if ((typeof tigerLogoSubTypes !== 'undefined' ? tigerLogoSubTypes : []).some(s => s.name === prev)) subEl.value = prev;
    else subEl.value = '';
  } else if (isLogoIndoorHeineken) {
    subWrap.classList.remove('hidden');
    const prev = subEl.value;
    subEl.innerHTML = `<option value="">Chọn phân loại</option>` + (typeof heinekenLogoSubTypes !== 'undefined' ? heinekenLogoSubTypes : []).map(st => `<option value="${escapeHtml(st.name)}">${escapeHtml(st.name)}</option>`).join('');
    if ((typeof heinekenLogoSubTypes !== 'undefined' ? heinekenLogoSubTypes : []).some(s => s.name === prev)) subEl.value = prev;
    else subEl.value = '';
  } else {
    subWrap.classList.add('hidden');
    if (subEl.value) {
      subEl.value = '';
      qcagEditItemOnSubTypeChange();
    }
  }
}

function qcagEditItemOnActionChange() {
  const actionEl = document.getElementById('qcagEditItemAction');
  const noteEl = document.getElementById('qcagEditItemNote');
  const act = actionEl ? actionEl.value : '';
  if (noteEl) {
    if (act === 'Di dời') {
      noteEl.placeholder = 'Nhập tên quán nơi lấy Logo (bắt buộc) và yêu cầu khác nếu có';
    } else if (act === 'Thu hồi') {
      noteEl.placeholder = 'Nhập nơi lưu trữ (bắt buộc) và yêu cầu khác nếu có';
    } else {
      noteEl.placeholder = 'Ghi chú';
    }
  }
  qcagEditItemsMaybeValidate();
}

function qcagEditItemOnSubTypeChange() {
  const typeEl = document.getElementById('qcagEditItemType');
  const subEl = document.getElementById('qcagEditItemSubType');
  const widthEl = document.getElementById('qcagEditItemWidth');
  const heightEl = document.getElementById('qcagEditItemHeight');
  const actionEl = document.getElementById('qcagEditItemAction');
  const polesEl = document.getElementById('qcagEditItemPoles');
  const subType = subEl ? subEl.value : '';
  const sl = String(subType || '').toLowerCase();
  const selectedType = typeEl ? typeEl.value : 'Logo indoor';

  if (actionEl) {
    actionEl.disabled = false;
    const prevAct = actionEl.value;
    const actions = typeof getActionsForItem === 'function' ? getActionsForItem(selectedType, { subType }) : ['Làm mới', 'Sửa chữa', 'Di dời', 'Thu hồi'];
    actionEl.innerHTML = `<option value="">Chọn hình thức</option>` + actions.map(a => `<option value="${escapeHtml(a)}">${escapeHtml(a)}</option>`).join('');
    if (actions.includes(prevAct)) {
      actionEl.value = prevAct;
    } else {
      actionEl.value = 'Làm mới';
    }
  }

  if (sl.includes('tranh đèn') || sl.includes('tranh den') || sl.includes('light poster')) {
    if (widthEl) { widthEl.value = '1.1'; widthEl.disabled = true; widthEl.style.opacity = '0.7'; }
    if (heightEl) { heightEl.value = '0.8'; heightEl.disabled = true; heightEl.style.opacity = '0.7'; }
    if (polesEl) { polesEl.value = 0; polesEl.disabled = true; polesEl.style.opacity = '0.5'; }
  } else if (sl.includes('emlemd') || sl.includes('emblemd')) {
    if (widthEl) { widthEl.value = '0.8'; widthEl.disabled = true; widthEl.style.opacity = '0.7'; }
    if (heightEl) { heightEl.value = '0.77'; heightEl.disabled = true; heightEl.style.opacity = '0.7'; }
    if (polesEl) { polesEl.disabled = false; polesEl.style.opacity = ''; }
  } else if (sl.includes('square') || sl.includes('suqare')) {
    if (widthEl) { widthEl.value = '0.8'; widthEl.disabled = true; widthEl.style.opacity = '0.7'; }
    if (heightEl) { heightEl.value = '0.71'; heightEl.disabled = true; heightEl.style.opacity = '0.7'; }
    if (polesEl) { polesEl.disabled = false; polesEl.style.opacity = ''; }
  } else if (sl.includes('group social') || sl.includes('ngôi sao') || sl.includes('ngoi sao')) {
    if (widthEl) {
      widthEl.disabled = false;
      widthEl.style.opacity = '';
      if (!widthEl.value || !['0.6', '0.8', '1.0', '1'].includes(widthEl.value)) widthEl.value = '0.6';
    }
    if (heightEl) {
      heightEl.disabled = false;
      heightEl.style.opacity = '';
      if (!heightEl.value || !['0.9', '1.2', '1.5'].includes(heightEl.value)) heightEl.value = '0.9';
    }
    if (polesEl) { polesEl.disabled = false; polesEl.style.opacity = ''; }
  } else if (sl.includes('young social') || sl.includes('lưới') || sl.includes('luoi')) {
    if (widthEl) {
      widthEl.disabled = false;
      widthEl.style.opacity = '';
      if (!widthEl.value || !['0.68', '0.9'].includes(widthEl.value)) widthEl.value = '0.68';
    }
    if (heightEl) {
      heightEl.disabled = false;
      heightEl.style.opacity = '';
      if (!heightEl.value || !['0.9', '1.186'].includes(heightEl.value)) heightEl.value = '0.9';
    }
    if (polesEl) { polesEl.disabled = false; polesEl.style.opacity = ''; }
  } else {
    // Khác hoặc rỗng
    if (widthEl) {
      if (widthEl.disabled || ['1.1', '0.8', '0.6', '0.68'].includes(widthEl.value)) widthEl.value = '';
      widthEl.disabled = false;
      widthEl.style.opacity = '';
    }
    if (heightEl) {
      if (heightEl.disabled || ['0.8', '0.77', '0.71', '0.9', '1.2', '1.5', '1.186'].includes(heightEl.value)) heightEl.value = '';
      heightEl.disabled = false;
      heightEl.style.opacity = '';
    }
    if (polesEl) { polesEl.disabled = false; polesEl.style.opacity = ''; }
  }
  qcagEditItemOnActionChange();
  qcagEditItemsMaybeValidate();
}

function qcagDesktopOpenEditItemsModal() {
  if (!currentDetailRequest || !qcagDesktopCanEditItems(currentDetailRequest)) return;
  qcagEnsureEditItemsModal();
  const typeEl = document.getElementById('qcagEditItemType');
  const actionEl = document.getElementById('qcagEditItemAction');
  const brandEl = document.getElementById('qcagEditItemBrand');
  const subWrap = document.getElementById('qcagEditItemSubTypeWrap');
  const subEl = document.getElementById('qcagEditItemSubType');
  if (subWrap) subWrap.classList.add('hidden');
  if (subEl) subEl.value = '';
  typeEl.value = '';
  actionEl.value = '';
  brandEl.innerHTML = `<option value="">Chọn brand</option>${allBrands.map(b => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join('')}`;
  brandEl.value = '';
  document.getElementById('qcagEditItemNote').value = '';
  document.getElementById('qcagEditItemPoles').value = '0';
  document.getElementById('qcagEditItemWidth').value = '';
  document.getElementById('qcagEditItemHeight').value = '';
  document.getElementById('qcagEditItemOtherContent').value = '';
  const modal = document.getElementById('qcagEditItemsModal');
  if (modal) {
    // hide deferred fields until user selects Type
    const after = modal.querySelector('.qcag-edit-after-type');
    const other = modal.querySelector('.qcag-edit-other');
    if (after) after.classList.add('hidden');
    if (other) other.classList.add('hidden');
    const btn = modal.querySelector('#qcagEditItemConfirmBtn');
    if (btn) btn.disabled = true;
    modal.classList.remove('hidden');
  }
}

function qcagDesktopEditItemsOnTypeChange() {
  const typeEl = document.getElementById('qcagEditItemType');
  const brandEl = document.getElementById('qcagEditItemBrand');
  const modal = document.getElementById('qcagEditItemsModal');
  const after = modal ? modal.querySelector('.qcag-edit-after-type') : null;
  const confirmBtn = modal ? modal.querySelector('#qcagEditItemConfirmBtn') : null;
  if (!typeEl || !brandEl) return;

  const selectedType = typeEl.value || '';
  if (!selectedType) {
    if (after) { after.classList.add('hidden'); after.style.display = 'none'; }
    if (confirmBtn) confirmBtn.disabled = true;
    brandEl.innerHTML = '<option value="">Chọn brand</option>';
    return;
  }

  const previousBrand = brandEl.value || '';
  const actionEl = document.getElementById('qcagEditItemAction');
  const previousAction = actionEl ? (actionEl.value || '') : '';

  // If user selected "Hạng mục khác" → show only the other-content textarea and return early
  const otherBlock = modal ? modal.querySelector('.qcag-edit-other') : null;
  if (String(selectedType || '') === 'Hạng mục khác') {
    if (after) { after.classList.add('hidden'); }
    if (otherBlock) { otherBlock.classList.remove('hidden'); }
    if (confirmBtn) confirmBtn.disabled = false;
    return; // skip brands / validate — not needed for "Hạng mục khác"
  }

  // show deferred input fields for all other types
  if (otherBlock) { otherBlock.classList.add('hidden'); }
  if (after) { after.classList.remove('hidden'); after.style.display = ''; }
  if (confirmBtn) confirmBtn.disabled = false;

  const brands = getBrandsForType(selectedType);
  const stLower = String(selectedType || '').toLowerCase();
  const isRem = stLower.includes('rèm') || stLower.includes('rem');
  const isMaiChe = !isRem && (stLower.includes('mái che') || stLower.includes('mai che') || stLower.includes('mái hiên') || stLower.includes('mai hien'));
  const isNoPoles = isMaiChe || isRem;

  const isTranhDen = stLower.includes('tranh đèn') || stLower.includes('tranh den');
  const isEmlemd = stLower.includes('emlemd') || stLower.includes('emblemd');
  const isTigerSquare = stLower.includes('tiger square');

  if (!Array.isArray(brands) || brands.length === 0) {
    brandEl.innerHTML = '<option value="">Chọn brand</option>';
    return;
  }
  brandEl.innerHTML = `<option value="">Chọn brand</option>${brands.map(b => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join('')}`;
  if (isMaiChe || isTranhDen || isEmlemd || isTigerSquare) {
    brandEl.value = 'Tiger';
    brandEl.disabled = true;
  } else if (brands.includes(previousBrand)) {
    brandEl.value = previousBrand;
    brandEl.disabled = false;
  } else if (brands.length === 1) {
    brandEl.value = brands[0];
    brandEl.disabled = false;
  } else {
    brandEl.value = '';
    brandEl.disabled = false;
  }
  const widthEl = document.getElementById('qcagEditItemWidth');
  const heightEl = document.getElementById('qcagEditItemHeight');
  if (isTranhDen) {
    if (widthEl) { widthEl.value = '1.1'; widthEl.disabled = true; widthEl.style.opacity = '0.7'; }
    if (heightEl) { heightEl.value = '0.8'; heightEl.disabled = true; heightEl.style.opacity = '0.7'; }
  } else if (isEmlemd) {
    if (widthEl) { widthEl.value = '0.8'; widthEl.disabled = true; widthEl.style.opacity = '0.7'; }
    if (heightEl) { heightEl.value = '0.77'; heightEl.disabled = true; heightEl.style.opacity = '0.7'; }
  } else if (isTigerSquare) {
    if (widthEl) { widthEl.value = '0.8'; widthEl.disabled = true; widthEl.style.opacity = '0.7'; }
    if (heightEl) { heightEl.value = '0.71'; heightEl.disabled = true; heightEl.style.opacity = '0.7'; }
  } else {
    if (widthEl) {
      if (widthEl.disabled || widthEl.value === '1.1' || widthEl.value === '0.8') widthEl.value = '';
      widthEl.disabled = false;
      widthEl.style.opacity = '';
    }
    if (heightEl) {
      if (heightEl.disabled || heightEl.value === '0.8' || heightEl.value === '0.77' || heightEl.value === '0.71') heightEl.value = '';
      heightEl.disabled = false;
      heightEl.style.opacity = '';
    }
  }

  try {
    if (actionEl) {
      const actionLabel = actionEl.parentElement;
      const subEl = document.getElementById('qcagEditItemSubType');
      const validActions = typeof getActionsForItem === 'function' ? getActionsForItem(selectedType, { subType: subEl ? subEl.value : '' }) : ['Làm mới', 'Thay bạt'];
      if (isNoPoles) {
        actionEl.disabled = true;
        actionEl.innerHTML = `<option value="Làm mới">Làm mới</option>`;
        actionEl.value = 'Làm mới';
        if (actionLabel) actionLabel.style.display = '';
      } else {
        actionEl.disabled = false;
        actionEl.innerHTML = `<option value="">Chọn hình thức</option>` + validActions.map(a => `<option value="${escapeHtml(a)}">${escapeHtml(a)}</option>`).join('');
        actionEl.value = validActions.includes(previousAction) ? previousAction : '';
        if (actionLabel) actionLabel.style.display = '';
      }
      qcagEditItemOnActionChange();
    }
  } catch (e) { }

  // Vô hiệu hóa hoặc bật lại input số trụ
  try {
    const polesEl = document.getElementById('qcagEditItemPoles');
    if (polesEl) {
      if (isNoPoles) {
        polesEl.value = 0;
        polesEl.disabled = true;
        polesEl.style.opacity = '0.5';
        polesEl.style.cursor = 'not-allowed';
      } else {
        polesEl.disabled = false;
        polesEl.style.opacity = '';
        polesEl.style.cursor = '';
      }
    }
  } catch (e) { }

  qcagEditItemUpdateSubTypeUI();
  qcagEditItemsMaybeValidate();
}

function qcagCloseEditItemsModal() {
  const modal = document.getElementById('qcagEditItemsModal');
  if (modal) modal.classList.add('hidden');
}

function qcagEditItemsMaybeValidate() {
  const modal = document.getElementById('qcagEditItemsModal');
  if (!modal) return false;
  const typeEl = document.getElementById('qcagEditItemType');
  const actionEl = document.getElementById('qcagEditItemAction');
  const brandEl = document.getElementById('qcagEditItemBrand');
  const widthEl = document.getElementById('qcagEditItemWidth');
  const heightEl = document.getElementById('qcagEditItemHeight');
  const polesEl = document.getElementById('qcagEditItemPoles');
  const confirmBtn = modal.querySelector('#qcagEditItemConfirmBtn');
  if (!confirmBtn) return false;

  const typeVal = (typeEl || {}).value || '';
  if (!typeVal) { confirmBtn.disabled = true; return false; }

  // "Hạng mục khác" only needs its textarea — skip action/brand checks
  if (typeVal === 'Hạng mục khác') {
    confirmBtn.disabled = false;
    return true;
  }

  // If logo type, action not required
  // Action is required for all specific item types (except "Hạng mục khác")
  const actionVal = (actionEl || {}).value || '';
  if (!actionVal) { confirmBtn.disabled = true; return false; }

  // Brand required if options present
  const brandVal = (brandEl || {}).value || '';
  if (!brandVal) { confirmBtn.disabled = true; return false; }

  if (typeVal === 'Logo indoor' && (brandVal === 'Tiger' || brandVal === 'Heineken')) {
    const subEl = document.getElementById('qcagEditItemSubType');
    if (!subEl || !subEl.value) {
      confirmBtn.disabled = true;
      return false;
    }
  }

  const noteEl = document.getElementById('qcagEditItemNote');
  const noteVal = (noteEl || {}).value || '';
  if (actionVal === 'Di dời' && !noteVal.trim()) {
    confirmBtn.disabled = true;
    return false;
  }
  if (actionVal === 'Thu hồi' && !noteVal.trim()) {
    confirmBtn.disabled = true;
    return false;
  }

  // Width/height/poles accept only numbers (sanitizers on inputs), no further required checks
  confirmBtn.disabled = false;
  return true;
}

async function qcagDesktopConfirmEditItemsModal() {
  if (!currentDetailRequest || !qcagDesktopCanEditItems(currentDetailRequest)) return;
  const type = (document.getElementById('qcagEditItemType') || {}).value || '';
  const action = (document.getElementById('qcagEditItemAction') || {}).value || '';
  const brand = (document.getElementById('qcagEditItemBrand') || {}).value || '';
  const note = (document.getElementById('qcagEditItemNote') || {}).value || '';
  const polesVal = parseInt((document.getElementById('qcagEditItemPoles') || {}).value, 10) || 0;
  const width = parseFloat((document.getElementById('qcagEditItemWidth') || {}).value) || 0;
  const height = parseFloat((document.getElementById('qcagEditItemHeight') || {}).value) || 0;
  const sBtn = document.getElementById('qcagEditItemSurveyToggle');
  const uBtn = document.getElementById('qcagEditItemUseOldSizeToggle');
  const survey = type === 'Hạng mục khác' ? false : !!(sBtn && sBtn.classList.contains('toggle-on'));
  const useOldSize = !!(uBtn && uBtn.classList.contains('toggle-on'));
  const otherContent = (document.getElementById('qcagEditItemOtherContent') || {}).value || '';

  const subTypeEl = document.getElementById('qcagEditItemSubType');
  const subType = (type === 'Logo indoor' && (brand === 'Tiger' || brand === 'Heineken') && subTypeEl) ? (subTypeEl.value || '').trim() : '';

  if (!type) {
    showToast('Vui lòng nhập Loại bảng hiệu');
    return;
  }
  if (type === 'Logo indoor' && (brand === 'Tiger' || brand === 'Heineken') && !subType) {
    showToast(`Vui lòng chọn phân loại logo ${brand}`);
    return;
  }
  if (action === 'Di dời' && !note.trim()) {
    showToast('Vui lòng nhập tên quán nơi lấy Logo cho hình thức Di dời');
    return;
  }
  if (action === 'Thu hồi' && !note.trim()) {
    showToast('Vui lòng nhập nơi lưu trữ cho hình thức Thu hồi');
    return;
  }

  const items = Array.isArray(qcagDesktopParseJson(currentDetailRequest.items, []))
    ? [...qcagDesktopParseJson(currentDetailRequest.items, [])]
    : [];
  const now = new Date().toISOString();
  const tLower = type.toLowerCase();
  const isNoPoles = type === 'Mái che di động' || type === 'Rèm Mái Che' || tLower.includes('mái che') || tLower.includes('mai che') || tLower.includes('rèm') || tLower.includes('rem');
  const genItemId = `rqi_${String(currentDetailRequest.tkCode || currentDetailRequest.tk_code || 'rq').replace(/[^a-zA-Z0-9_-]/g, '_')}_${Date.now()}_${items.length + 1}`;
  items.push({
    id: genItemId,
    type,
    subType: subType || undefined,
    action,
    brand,
    note,
    poles: isNoPoles ? 0 : polesVal,
    width: width || undefined,
    height: height || undefined,
    survey,
    useOldSize: useOldSize,
    addedByQCAG: true,
    addedByQCAGBy: (currentSession && (currentSession.name || currentSession.phone)) || 'QCAG',
    addedByQCAGAt: now,
    otherContent: type === 'Hạng mục khác' ? otherContent : (subType || undefined)
  });
  const comments = qcagDesktopParseJson(currentDetailRequest.comments, []);
  comments.push({ authorRole: 'system', authorName: 'Hệ thống', text: `Thêm hạng mục: ${type}${subType ? ' - ' + subType : ''}${brand ? ' - ' + brand : ''}${action ? ' - ' + action : ''}`, createdAt: now });

  const isCurrentlyPendingEdit = (typeof qcagDesktopIsPendingEditRequest === 'function' && qcagDesktopIsPendingEditRequest(currentDetailRequest))
    || currentDetailRequest.subStatus === 'pending_edit'
    || currentDetailRequest.sub_status === 'pending_edit'
    || currentDetailRequest.hasEditRequest === true
    || currentDetailRequest.isEditPending === true
    || Boolean(currentDetailRequest.editingRequestedAt || currentDetailRequest.editing_requested_at);
  const stillNeedsSurvey = items.some(it => qcagItemNeedsSurvey(it, currentDetailRequest));
  const rollbackRequest = { ...currentDetailRequest };
  const updated = {
    ...currentDetailRequest,
    items: JSON.stringify(items),
    hasPendingSurvey: stillNeedsSurvey,
    has_pending_survey: stillNeedsSurvey,
    comments: JSON.stringify(comments),
    updatedAt: now
  };
  if (isCurrentlyPendingEdit) {
    updated.subStatus = 'pending_edit';
    updated.sub_status = 'pending_edit';
    updated.hasEditRequest = true;
    updated.isEditPending = true;
    updated.status = 'processing';
    if (currentDetailRequest.editingRequestedAt) updated.editingRequestedAt = currentDetailRequest.editingRequestedAt;
    if (currentDetailRequest.editing_requested_at) updated.editing_requested_at = currentDetailRequest.editing_requested_at;
    updated._mqReplacedDuringEdit = Boolean(currentDetailRequest._mqReplacedDuringEdit);
  }
  if (typeof assignStandardTags === 'function') updated.standardTags = assignStandardTags(updated);

  // Close modal and apply Optimistic UI immediately
  qcagCloseEditItemsModal();
  const confirmBtn = document.getElementById('qcagEditItemConfirmBtn');
  if (confirmBtn) confirmBtn.disabled = true;

  if (typeof window !== 'undefined') {
    window._qcagLastOptimisticSaveTs = Date.now();
    window._qcagLastOptimisticSaveId = updated.__backendId;
  }
  currentDetailRequest = updated;
  qcagDesktopCacheRequest(updated);
  const idxAll = (typeof allRequests !== 'undefined' && Array.isArray(allRequests)) ? allRequests.findIndex(r => r.__backendId === updated.__backendId) : -1;
  if (idxAll !== -1) allRequests[idxAll] = updated;
  _qcagDesktopInPlaceRefresh(updated);

  try {
    const ok = await qcagDesktopPersistRequest(updated, 'Đã thêm hạng mục', true);
    if (!ok) throw new Error('Persist failed');
  } catch (err) {
    showToast('Không thể thêm hạng mục, đang hoàn tác');
    currentDetailRequest = rollbackRequest;
    qcagDesktopCacheRequest(rollbackRequest);
    if (idxAll !== -1) allRequests[idxAll] = rollbackRequest;
    _qcagDesktopInPlaceRefresh(rollbackRequest);
  }
}

async function qcagDesktopRemoveItem(index) {
  if (!currentDetailRequest || !qcagDesktopCanEditItems(currentDetailRequest)) return;
  const items = Array.isArray(qcagDesktopParseJson(currentDetailRequest.items, []))
    ? [...qcagDesktopParseJson(currentDetailRequest.items, [])]
    : [];
  if (items.length === 0 || index < 0 || index >= items.length) return;

  // Show confirmation modal before deleting
  const itemLabel = items[index] && items[index].type ? items[index].type : `hạng mục số ${index + 1}`;
  const confirmed = await _qcagConfirmDialog(`Xóa hạng mục: ${itemLabel}?`);
  if (!confirmed) return;

  items.splice(index, 1);
  const comments = qcagDesktopParseJson(currentDetailRequest.comments, []);
  const now = new Date().toISOString();
  comments.push({ authorRole: 'system', authorName: 'Hệ thống', text: `Đã xóa hạng mục số ${index + 1} (${itemLabel})`, createdAt: now });

  const isCurrentlyPendingEdit = (typeof qcagDesktopIsPendingEditRequest === 'function' && qcagDesktopIsPendingEditRequest(currentDetailRequest))
    || currentDetailRequest.subStatus === 'pending_edit'
    || currentDetailRequest.sub_status === 'pending_edit'
    || currentDetailRequest.hasEditRequest === true
    || currentDetailRequest.isEditPending === true
    || Boolean(currentDetailRequest.editingRequestedAt || currentDetailRequest.editing_requested_at);
  const stillNeedsSurvey = items.some(it => qcagItemNeedsSurvey(it, currentDetailRequest));
  const rollbackRequest = { ...currentDetailRequest };
  const updated = {
    ...currentDetailRequest,
    items: JSON.stringify(items),
    hasPendingSurvey: stillNeedsSurvey,
    has_pending_survey: stillNeedsSurvey,
    comments: JSON.stringify(comments),
    updatedAt: now
  };
  if (isCurrentlyPendingEdit) {
    updated.subStatus = 'pending_edit';
    updated.sub_status = 'pending_edit';
    updated.hasEditRequest = true;
    updated.isEditPending = true;
    updated.status = 'processing';
    if (currentDetailRequest.editingRequestedAt) updated.editingRequestedAt = currentDetailRequest.editingRequestedAt;
    if (currentDetailRequest.editing_requested_at) updated.editing_requested_at = currentDetailRequest.editing_requested_at;
    updated._mqReplacedDuringEdit = Boolean(currentDetailRequest._mqReplacedDuringEdit);
  }
  if (typeof assignStandardTags === 'function') updated.standardTags = assignStandardTags(updated);

  // Optimistic UI: Cập nhật RAM state, cache và làm tươi DOM bảng hạng mục ngay lập tức
  if (typeof window !== 'undefined') {
    window._qcagLastOptimisticSaveTs = Date.now();
    window._qcagLastOptimisticSaveId = updated.__backendId;
  }
  currentDetailRequest = updated;
  qcagDesktopCacheRequest(updated);
  const idxAll = (typeof allRequests !== 'undefined' && Array.isArray(allRequests)) ? allRequests.findIndex(r => r.__backendId === updated.__backendId) : -1;
  if (idxAll !== -1) allRequests[idxAll] = updated;
  _qcagDesktopInPlaceRefresh(updated);

  qcagDesktopPersistRequest(updated, 'Đã xóa hạng mục', true).catch(() => {
    showToast('Lỗi khi xóa hạng mục, đang hoàn tác');
    currentDetailRequest = rollbackRequest;
    qcagDesktopCacheRequest(rollbackRequest);
    if (idxAll !== -1) allRequests[idxAll] = rollbackRequest;
    _qcagDesktopInPlaceRefresh(rollbackRequest);
  });
}

function qcagDesktopInlineChangeBrand(index, newBrand) {
  if (!currentDetailRequest) return;
  if (qcagDesktopIsDone(currentDetailRequest)) {
    showToast('Không thể thay đổi brand — yêu cầu đã hoàn thành');
    _qcagDesktopInPlaceRefresh(currentDetailRequest);
    return;
  }

  const items = qcagDesktopParseJson(currentDetailRequest.items, []);
  if (!Array.isArray(items) || index < 0 || index >= items.length) return;
  const oldBrand = items[index].brand || '';
  if (String(oldBrand || '') === String(newBrand || '')) return;

  items[index].brand = newBrand || '';
  // mark brand-changed metadata and record who made the change
  const now = new Date().toISOString();
  items[index].brandChangedByQCAG = true;
  items[index].brandChangedBy = (currentSession && (currentSession.name || currentSession.phone)) || 'QCAG';
  items[index].brandChangedAt = now;

  const comments = qcagDesktopParseJson(currentDetailRequest.comments, []);
  const itemLabel = items[index].type || `hạng mục #${index + 1}`;
  const commentText = `Đổi brand ${itemLabel}: ${oldBrand || '-'} → ${newBrand || '-'} bởi ${(items[index].brandChangedBy)}.`;
  comments.push({ authorRole: 'system', authorName: 'Hệ thống', text: commentText, createdAt: now });

  const updated = {
    ...currentDetailRequest,
    items: JSON.stringify(items),
    comments: JSON.stringify(comments),
    updatedAt: now
  };

  // Optimistic UI: update cache + UI immediately, persist in background
  currentDetailRequest = updated;
  qcagDesktopCacheRequest(updated);
  _qcagDesktopInPlaceRefresh(updated);

  qcagDesktopPersistRequest(updated, 'Đã đổi brand').catch(() => {
    showToast('Không thể lưu thay đổi brand');
  });
}

function qcagDesktopFocusInlineBrand(index) {
  const el = document.getElementById('qcagInlineBrandSelect_' + index);
  if (!el) return;
  try { el.focus(); } catch (e) { }
  // Best-effort attempt to hint browsers to open the native dropdown
  try { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); } catch (e) { }
}

async function qcagDesktopAutoSyncEditRequestedFromComments() {
  // In V12 3NF schema, edit requests are tracked dynamically via the notes table in database.
  // Client-side auto-sync is disabled to prevent stale localStorage cache from reverting completed items.
  window.__qcagEditSyncDone = true;
  window.__qcagEditSyncInFlight = false;
  return;
}



function qcagDesktopStatusBadge(req) {
  // Warranty type has its own independent badge logic
  const _reqType = qcagDesktopGetRequestType(req);
  if (_reqType === 'warranty') {
    const _ws = String(req && req.status || 'pending').toLowerCase();
    if (_ws === 'done' || _ws === 'processed') {
      if (req.warrantyOutOfScope) return { label: 'Ngoài phạm vi BH', cls: 'warranty-out-of-scope' };
      return { label: 'Đã Bảo hành', cls: 'done' };
    }
    return { label: 'Chờ kiểm tra', cls: 'processing' };
  }

  // 1. ƯU TIÊN SỐ 1 CAO NHẤT: Chờ khảo sát (Trạng thái cao nhất theo quy chuẩn: chưa có số đo khảo sát thì bắt buộc hiển thị Chờ khảo sát)
  const isWaitingSurvey = qcagRequestNeedsSurvey(req);
  if (isWaitingSurvey) {
    return { label: 'Chờ khảo sát', cls: 'pending-survey' };
  }

  // 2. ƯU TIÊN SỐ 2: Yêu cầu chỉnh sửa từ Sale Heineken hoặc QCAG
  if (qcagDesktopIsPendingEditRequest(req)) {
    const designImgs = qcagDesktopParseJson(req && (req.designImages || req.design_images), []);
    const hasValidDesignImgs = Array.isArray(designImgs) && designImgs.some(u => u && typeof u === 'string' && !u.startsWith('["') && !u.includes('placeholder'));
    const hasOldDesigns = (Array.isArray(req && req.oldDesigns) && req.oldDesigns.length > 0) || (Array.isArray(req && req.old_designs) && req.old_designs.length > 0);
    const hasHadDesign = Boolean((req && (req.hasHadDesign || req.has_had_design)) || hasValidDesignImgs || hasOldDesigns);
    if (!hasHadDesign) {
      return { label: 'Chờ thiết kế', cls: 'pending-design', hasEditDot: true };
    }
    return { label: 'Chờ chỉnh sửa', cls: 'pending-edit' };
  }

  // 3. ƯU TIÊN SỐ 3: Đã hoàn thành (nghiệm thu/sản xuất khi user đã bấm Hoàn thành hoặc App 1 đã ra báo giá)
  const s = String(req && req.status || 'pending').toLowerCase();
  const sub = String(req && (req.subStatus || req.sub_status || req.design_status) || '').toLowerCase();
  const hasQuote = Boolean(req && (req.quoteCode || req.quote_code || (req.bridge && (req.bridge.quote_code || req.bridge.quoteCode))));
  const isDone = (s === 'done' || s === 'processed' || s === 'completed' || (s === 'quoted' && sub !== 'pending_edit' && sub !== 'pending-edit') || (hasQuote && s !== 'processing' && s !== 'pending' && sub !== 'pending_edit' && sub !== 'pending-edit'));
  if (isDone) {
    return { label: 'Hoàn thành', cls: 'done' };
  }

  // 4. Kiểm tra ảnh MQ thiết kế
  const designImgs = qcagDesktopParseJson(req && (req.designImages || req.design_images), []);
  const hasMq = Array.isArray(designImgs) && designImgs.length > 0;

  // Đã có MQ (bao gồm request App 1 tạo tự điền hoặc vừa upload MQ) -> Chờ xác nhận
  if (hasMq) {
    return { label: 'Chờ xác nhận', cls: 'pending-confirm' };
  }

  // 5. Chưa có MQ thiết kế -> Chờ thiết kế
  return { label: 'Chờ thiết kế', cls: 'pending-design' };
}

function qcagDesktopGetDisplayBadge(req) {
  if (!req) return { label: 'Chờ thiết kế', cls: 'pending-design' };
  try {
    return qcagDesktopStatusBadge(req);
  } catch (e) {
    return { label: 'Chờ thiết kế', cls: 'pending-design' };
  }
}

function getQCAGDesktopVisibleRequests() {
  // NẾU ĐANG Ở CHẾ ĐỘ NHIỆM VỤ (TASK MODE): CHỈ HIỂN THỊ ĐÚNG CÁC ĐIỂM TRONG GÓI ĐƠN HÀNG ĐÓ
  const taskOrder = (typeof _qcagCurrentTaskOrder !== 'undefined' && _qcagCurrentTaskOrder)
    ? _qcagCurrentTaskOrder
    : (typeof window !== 'undefined' && window._qcagCurrentTaskOrder ? window._qcagCurrentTaskOrder : null);

  if (taskOrder && typeof qcagGetTaskOrderRequests === 'function') {
    let taskReqs = qcagGetTaskOrderRequests(taskOrder);
    if (_qcagDesktopSearchQuery) {
      const q = _qcagDesktopSearchQuery.toLowerCase().trim();
      taskReqs = taskReqs.filter(r => {
        const outletName = String(r.outletName || '').toLowerCase();
        const outletCode = String(r.outletCode || '').toLowerCase();
        const tkCode = String(r.tkCode || '').toLowerCase();
        const address = String(r.address || '').toLowerCase();
        return outletName.includes(q) || outletCode.includes(q) || tkCode.includes(q) || address.includes(q);
      });
    }
    return taskReqs;
  }

  let list = (allRequests || []).slice();
  const hasSearch = !!_qcagDesktopSearchQuery;

  // Wrap items so we filter and sort based on the snapshot (if it's the active request),
  // but keep the actual updated object for rendering.
  let wrapped = list.map(r => {
    const isCurrent = Boolean(_qcagDesktopCurrentId && (
      r.__backendId === _qcagDesktopCurrentId ||
      r.id === _qcagDesktopCurrentId ||
      r.tkCode === _qcagDesktopCurrentId
    ));
    // Nếu thẻ thực tế đã chuyển sang Chờ chỉnh sửa trong khi snapshot cũ vẫn là Hoàn thành -> luôn dùng bản live để không bị kẹt sai tab
    const liveIsPendingEdit = qcagDesktopIsPendingEditRequest(r);
    const snapIsPendingEdit = _qcagDesktopOpenRequestSnapshot ? qcagDesktopIsPendingEditRequest(_qcagDesktopOpenRequestSnapshot) : false;
    const sortKey = (isCurrent && _qcagDesktopOpenRequestSnapshot && !(liveIsPendingEdit && !snapIsPendingEdit))
      ? _qcagDesktopOpenRequestSnapshot
      : r;
    return { actual: r, sortKey };
  });

  // Apply status filter:
  if (!hasSearch && _qcagDesktopStatusFilter === 'done') {
    wrapped = wrapped.filter(w => {
      const r = w.sortKey;
      const status = String(r.status || 'pending').toLowerCase();
      const hasQuote = Boolean(r.quoteCode || r.quote_code || (r.bridge && (r.bridge.quote_code || r.bridge.quoteCode)));
      const isDone = (status === 'done' || status === 'processed' || status === 'quoted' || status === 'completed' || hasQuote);
      if (!isDone) return false;
      const hasEditRequest = qcagDesktopIsPendingEditRequest(r);
      return !hasEditRequest;
    });
  }

  // Only show requests based on the active tab (type) and processing rules
  if (!hasSearch && _qcagDesktopFilterType === 'new') {
    wrapped = wrapped.filter(w => {
      const r = w.sortKey;
      const typeMatch = qcagDesktopGetRequestType(r) === 'new';
      if (!typeMatch) return false;
      if (_qcagDesktopStatusFilter === 'done') return true;
      const status = String(r.status || 'pending').toLowerCase();
      const hasQuote = Boolean(r.quoteCode || r.quote_code || (r.bridge && (r.bridge.quote_code || r.bridge.quoteCode)));
      const isDone = (status === 'done' || status === 'processed' || status === 'quoted' || status === 'completed' || hasQuote);
      const needsEdit = qcagDesktopIsPendingEditRequest(r);
      // Nếu đã hoàn thành và không cần chỉnh sửa thì tuyệt đối không giữ ở tab Đang xử lý
      if (isDone && !needsEdit) return false;
      const designImgs = qcagDesktopParseJson(r.designImages, []);
      const needsMq = designImgs.length === 0;
      const hasDesignAwaitingConfirm = Array.isArray(designImgs) && designImgs.length > 0 && !isDone;
      return needsEdit || needsMq || hasDesignAwaitingConfirm;
    });
  } else if (!hasSearch && _qcagDesktopFilterType === 'warranty') {
    wrapped = wrapped.filter(w => {
      const r = w.sortKey;
      const t = qcagDesktopGetRequestType(r);
      if (t !== 'warranty') return false;
      if (_qcagDesktopStatusFilter === 'done') return true;
      const status = String(r.status || 'pending').toLowerCase();
      const isDone = status === 'done' || status === 'processed' || status === 'quoted' || status === 'completed';
      return !isDone;
    });
  }

  // Filter by region (support tokens like S4 -> 's4', MOT8 -> 'mot8', npp -> 'npp', 24/S24 -> '24')
  if (_qcagDesktopRegionFilter && _qcagDesktopRegionFilter !== 'all') {
    let token = String(_qcagDesktopRegionFilter || '').toLowerCase().trim();
    if (token === 's24' || token === '24') token = '24';

    wrapped = wrapped.filter(w => {
      const r = w.sortKey;
      const isNpp = qcagIsNppRequest(r);
      if (token === 'npp') {
        return isNpp;
      }
      // Các tab khu vực South (S4, S5, S16, S17, S24, S19, MOT8): TUYỆT ĐỐI KHÔNG CHỨA ĐƠN NPP
      if (isNpp) return false;
      const regKey = qcagDesktopGetRequestRegionKey(r);
      return regKey === token;
    });
  }

  if (_qcagDesktopSearchQuery) {
    const q = _qcagDesktopSearchQuery;
    wrapped = wrapped.filter(w => {
      const r = w.sortKey;
      const requester = qcagDesktopParseJson(r.requester, {});
      return String(r.tkCode || '').toLowerCase().includes(q) ||
        String(requester.saleName || requester.saleCode || requester.phone || '').toLowerCase().includes(q) ||
        String(requester.ssName || '').toLowerCase().includes(q) ||
        String(r.outletName || '').toLowerCase().includes(q) ||
        String(r.outletCode || '').toLowerCase().includes(q) ||
        String(r.designFilename || '').toLowerCase().includes(q);
    });
  }

  if (_qcagDesktopYearFilter !== null && !_qcagDesktopSearchQuery) {
    wrapped = wrapped.filter(w => {
      const r = w.sortKey;
      try { return new Date(r.createdAt || 0).getFullYear() === _qcagDesktopYearFilter; }
      catch (e) { return true; }
    });
  }

  if (_qcagDesktopSortMode === 'sale') {
    for (let i = 0; i < wrapped.length; i++) {
      const w = wrapped[i];
      if (w._saleName === undefined) {
        const req = qcagDesktopParseJson(w.sortKey.requester, {});
        w._saleName = String(req.saleName || req.phone || '').toLowerCase();
      }
    }
    wrapped.sort((wa, wb) => wa._saleName.localeCompare(wb._saleName, 'vi'));
  } else if (_qcagDesktopSortMode === 'tag') {
    wrapped.sort((wa, wb) => {
      const a = wa.sortKey;
      const b = wb.sortKey;
      const waitA = typeof qcagGetWaitBadgeInfo === 'function' ? qcagGetWaitBadgeInfo(a) : null;
      const waitB = typeof qcagGetWaitBadgeInfo === 'function' ? qcagGetWaitBadgeInfo(b) : null;
      const daysA = (waitA && typeof waitA.waitDays === 'number') ? waitA.waitDays : -1;
      const daysB = (waitB && typeof waitB.waitDays === 'number') ? waitB.waitDays : -1;
      if (daysA !== daysB) return daysB - daysA;
      const timeA = typeof qcagGetItemSortTime === 'function' ? qcagGetItemSortTime(a) : new Date(a.createdAt || 0).getTime();
      const timeB = typeof qcagGetItemSortTime === 'function' ? qcagGetItemSortTime(b) : new Date(b.createdAt || 0).getTime();
      return timeB - timeA;
    });
  } else {
    // Sắp xếp theo Thời gian: Đếm thời gian và sắp xếp dựa trên mốc thời gian của tag (dateRef) thay vì cố định createdAt
    wrapped.sort((wa, wb) => {
      const a = wa.sortKey;
      const b = wb.sortKey;
      const timeA = typeof qcagGetItemSortTime === 'function' ? qcagGetItemSortTime(a) : new Date(a.createdAt || 0).getTime();
      const timeB = typeof qcagGetItemSortTime === 'function' ? qcagGetItemSortTime(b) : new Date(b.createdAt || 0).getTime();
      if (timeA !== timeB) return timeB - timeA;
      return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    });
  }

  const result = wrapped.map(w => w.actual);
  // Enrich each request with standardized tags (non-destructive)
  try {
    const enriched = result.map(r => ({ ...r, standardTags: assignStandardTags(r) }));
    return enriched;
  } catch (e) {
    return result;
  }
}

async function openQCAGDesktop() {
  if (!shouldUseQCAGDesktop()) return;
  if (typeof window.updateAppTitle === 'function') window.updateAppTitle('qcag');
  // Update the push bell indicator on every load
  try { qcagDesktopUpdateBellUI(); } catch (_) { }
  const userLabel = document.getElementById('qcagDesktopUserLabel');
  if (userLabel) {
    // Prefer showing the QCAG employee name if provided; otherwise show phone or default label
    if (currentSession && currentSession.name) {
      userLabel.textContent = currentSession.name;
    } else if (currentSession && currentSession.phone) {
      userLabel.textContent = currentSession.phone;
    } else {
      userLabel.textContent = 'QCAG';
    }
  }

  showScreen('qcagDesktopScreen');
  _qcagRequestsVersion += 1;
  _qcagRequestCodeCache.version = 0;
  renderQCAGDesktopList();
  qcagDesktopScheduleBackgroundWarmup();
  setTimeout(() => {
    qcagDesktopAutoSyncEditRequestedFromComments().catch(e => console.warn('[autoSync] failed:', e));
  }, 500);

  let requests = getQCAGDesktopVisibleRequests();
  // Extra safety: if viewing 'done' ensure we don't include items without MQ (except warranty) or pulled-back edits
  if (_qcagDesktopStatusFilter === 'done') {
    requests = requests.filter(r => {
      const isWarranty = qcagDesktopGetRequestType(r) === 'warranty';
      const hasEditRequest = qcagDesktopIsPendingEditRequest(r);
      if (isWarranty) return !hasEditRequest;
      const designImgs = qcagDesktopParseJson(r.designImages, []);
      const hasMq = Array.isArray(designImgs) && designImgs.length > 0;
      return hasMq && !hasEditRequest;
    });
  }
  const targetId = (_qcagDesktopCurrentId && requests.find(r => r.__backendId === _qcagDesktopCurrentId))
    ? _qcagDesktopCurrentId
    : (requests[0] ? requests[0].__backendId : null);

  if (targetId) {
    openQCAGDesktopRequest(targetId, false, true);
  } else {
    _qcagDesktopCurrentId = null;
    const detailEl = document.getElementById('qcagDesktopDetail');
    if (detailEl) detailEl.innerHTML = '<div class="qcag-detail-empty">Chọn một request để xem chi tiết và trao đổi với Sale Heineken</div>';
  }
}

function qcagDesktopOnSearch(value) {
  _qcagDesktopListPage = 0;
  _qcagDesktopSearchQuery = String(value || '').trim().toLowerCase();
  if (_qcagDesktopSearchDebounce) clearTimeout(_qcagDesktopSearchDebounce);
  _qcagDesktopSearchDebounce = setTimeout(async () => {
    // 1) First render client matches instantly
    renderQCAGDesktopList();

    // 2) If query has at least 2 characters, search server-side B-tree index in parallel (< 15ms)
    if (_qcagDesktopSearchQuery && _qcagDesktopSearchQuery.length >= 2 && window.dataSdk && typeof window.dataSdk.search === 'function') {
      try {
        const res = await window.dataSdk.search(_qcagDesktopSearchQuery, 50);
        if (res && res.isOk && Array.isArray(res.data) && res.data.length > 0) {
          let added = false;
          res.data.forEach(item => {
            const exists = allRequests.some(r => r.__backendId === item.__backendId || (r.tkCode && r.tkCode === item.tkCode));
            if (!exists) {
              allRequests.push(item);
              added = true;
            }
          });
          if (added) {
            renderQCAGDesktopList();
          }
        }
      } catch (_) { }
    }
  }, 220);
}

function qcagDesktopSetTypeFilter(type) {
  _qcagDesktopListPage = 0;
  _qcagDesktopListScrollSave = 0; // reset scroll when changing filter
  _qcagDesktopFilterType = type || 'new';
  ['new', 'warranty'].forEach(t => {
    const isActive = t === _qcagDesktopFilterType;
    const btn = document.getElementById(`qcagFilter${t === 'new' ? 'New' : 'Warranty'}`);
    if (btn) btn.classList.toggle('active', isActive);
    const detailBtn = document.getElementById(`detailFilter${t === 'new' ? 'New' : 'Warranty'}`);
    if (detailBtn) detailBtn.classList.toggle('active', isActive);
  });
  renderQCAGDesktopList(true);

  const requests = getQCAGDesktopVisibleRequests();
  if (!requests.find(r => r.__backendId === _qcagDesktopCurrentId)) {
    _qcagDesktopCurrentId = null;
    const first = requests[0] ? requests[0].__backendId : null;
    if (first) {
      openQCAGDesktopRequest(first, false, true);
    } else {
      const detailEl = document.getElementById('qcagDesktopDetail');
      if (detailEl) detailEl.innerHTML = '<div class="qcag-detail-empty">Chọn một request để xem chi tiết và trao đổi với Sale Heineken</div>';
    }
  }
}

function qcagDesktopSetRegionFilter(region) {
  _qcagDesktopListPage = 0;
  _qcagDesktopListScrollSave = 0;
  _qcagDesktopRegionFilter = region || 'all';
  const curRegToken = (String(_qcagDesktopRegionFilter).toLowerCase() === 's24' || _qcagDesktopRegionFilter === '24') ? '24' : String(_qcagDesktopRegionFilter).toLowerCase();

  const regions = ['all', 'S4', 'S5', 'S16', 'S17', '24', 'S19', 'MOT8', 'npp'];
  regions.forEach(r => {
    let btnId = `qcagRegion${r}`;
    if (r === 'all') btnId = 'qcagRegionAll';
    else if (r.toLowerCase() === 'npp') btnId = 'qcagRegionNPP';
    const btn = document.getElementById(btnId);
    const targetToken = (r.toLowerCase() === 's24' || r.toLowerCase() === '24') ? '24' : r.toLowerCase();
    if (btn) btn.classList.toggle('active', targetToken === curRegToken);
  });
  renderQCAGDesktopList(true);
  const requests = getQCAGDesktopVisibleRequests();
  const currentMatches = _qcagDesktopCurrentId && requests.some(r => (
    (r.__backendId && r.__backendId === _qcagDesktopCurrentId) ||
    (r.id && r.id === _qcagDesktopCurrentId) ||
    (r.tkCode && r.tkCode === _qcagDesktopCurrentId)
  ));
  if (!currentMatches) {
    _qcagDesktopCurrentId = null;
    const firstReq = requests[0];
    const first = firstReq ? (firstReq.__backendId || firstReq.id || firstReq.tkCode) : null;
    if (first) {
      openQCAGDesktopRequest(first, false, true);
    } else {
      const detailEl = document.getElementById('qcagDesktopDetail');
      if (detailEl) detailEl.innerHTML = '<div class="qcag-detail-empty">Không có request nào thuộc bộ lọc này</div>';
    }
  }
}

function qcagDesktopSetStatusFilter(status) {
  _qcagDesktopListPage = 0;
  _qcagDesktopStatusFilter = status || 'processing';
  // Xóa thẻ đang mở và snapshot cũ TRƯỚC khi render danh sách để không lọc nhầm thẻ theo trạng thái trước khi đổi tab
  _qcagDesktopCurrentId = null;
  _qcagDesktopOpenRequestSnapshot = null;
  ['processing', 'done'].forEach(s => {
    const isActive = s === _qcagDesktopStatusFilter;
    const sideBtn = document.getElementById(`qcagStatus${s === 'processing' ? 'Processing' : 'Done'}`);
    if (sideBtn) sideBtn.classList.toggle('active', isActive);
    const detailBtn = document.getElementById(`detailStatus${s === 'processing' ? 'Processing' : 'Done'}`);
    if (detailBtn) detailBtn.classList.toggle('active', isActive);
  });
  renderQCAGDesktopList(true);

  // When switching between status tabs, clear the currently shown detail
  // so the right-hand panel displays the placeholder until user selects
  const detailEl = document.getElementById('qcagDesktopDetail');
  if (detailEl) detailEl.innerHTML = '<div class="qcag-detail-empty">Chọn một request để xem chi tiết và trao đổi với Sale Heineken</div>';
}

function qcagDesktopUpdateFilterCounts() {
  const rawAll = allRequests || [];
  const curRegFilter = String(_qcagDesktopRegionFilter || 'all').toLowerCase();
  const curRegToken = (curRegFilter === 's24' || curRegFilter === '24') ? '24' : curRegFilter;
  const curStatusFilter = String(_qcagDesktopStatusFilter || 'processing').toLowerCase();

  let newCount = 0;
  let warrantyCount = 0;
  let processingCount = 0;
  let doneCount = 0;
  let pendingWarrantyCount = 0;

  const regCounts = {
    all: 0,
    s4: 0,
    s5: 0,
    s16: 0,
    s17: 0,
    '24': 0,
    s19: 0,
    mot8: 0,
    npp: 0
  };

  for (let i = 0; i < rawAll.length; i++) {
    const r = rawAll[i];
    if (!r) continue;

    const t = qcagDesktopGetRequestType(r);
    const status = String(r.status || 'pending').toLowerCase();
    const hasQuote = Boolean(r.quoteCode || r.quote_code || (r.bridge && (r.bridge.quote_code || r.bridge.quoteCode)));
    const isDone = status === 'done' || status === 'processed' || status === 'quoted' || status === 'completed' || hasQuote;

    const isNPP = qcagIsNppRequest(r);
    const regKey = isNPP ? 'npp' : qcagDesktopGetRequestRegionKey(r);

    // Check if this item belongs to the active region filter for the main 4 tabs:
    let matchesCurrentRegion = true;
    if (curRegToken && curRegToken !== 'all') {
      matchesCurrentRegion = (curRegToken === 'npp') ? isNPP : (!isNPP && regKey === curRegToken);
    }

    let matchesStatus = false;
    if (t === 'new') {
      const needsEdit = qcagDesktopIsPendingEditRequest(r);
      const isNewDone = isDone && !needsEdit;
      const isNewProcessing = !isNewDone;

      if (curStatusFilter === 'processing') {
        matchesStatus = isNewProcessing;
      } else if (curStatusFilter === 'done') {
        matchesStatus = isNewDone;
      } else {
        matchesStatus = true;
      }

      if (matchesCurrentRegion) {
        if (curStatusFilter === 'processing') {
          if (isNewProcessing) newCount++;
        } else if (curStatusFilter === 'done') {
          if (isNewDone) newCount++;
        } else {
          newCount++;
        }
        if (isNewProcessing) processingCount++;
        if (isNewDone) doneCount++;
      }
    } else if (t === 'warranty') {
      const needsEdit = qcagDesktopIsPendingEditRequest(r);
      const isWarrantyDone = isDone && !needsEdit;

      if (curStatusFilter === 'processing') {
        matchesStatus = !isDone;
      } else if (curStatusFilter === 'done') {
        matchesStatus = isWarrantyDone;
      } else {
        matchesStatus = true;
      }

      if (matchesCurrentRegion) {
        if (curStatusFilter === 'processing') {
          if (!isDone) warrantyCount++;
        } else if (curStatusFilter === 'done') {
          if (isWarrantyDone) warrantyCount++;
        } else {
          warrantyCount++;
        }
        if (!isDone) {
          processingCount++;
          pendingWarrantyCount++;
        }
        if (isWarrantyDone) doneCount++;
      }
    } else {
      matchesStatus = isDone ? (curStatusFilter === 'done' || curStatusFilter === 'all') : (curStatusFilter === 'processing' || curStatusFilter === 'all');
      if (matchesCurrentRegion) {
        if (!isDone) processingCount++;
        else doneCount++;
      }
    }

    if (matchesStatus) {
      regCounts.all++;
      if (isNPP) {
        regCounts.npp++;
      } else if (regKey && regCounts[regKey] !== undefined) {
        regCounts[regKey]++;
      }
    }
  }

  // Update Main Tab DOM
  const newSpan = document.getElementById('qcagNewCount');
  const warrantySpan = document.getElementById('qcagWarrantyCount');
  const procSpan = document.getElementById('qcagProcessingCount');
  const doneSpan = document.getElementById('qcagDoneCount');
  if (newSpan) newSpan.textContent = String(newCount);
  if (warrantySpan) {
    warrantySpan.textContent = String(warrantyCount);
    const showBlink = (pendingWarrantyCount > 0) && (curStatusFilter !== 'done');
    warrantySpan.classList.toggle('qcag-blink', !!showBlink);
  }
  if (procSpan) procSpan.textContent = String(processingCount);
  if (doneSpan) doneSpan.textContent = String(doneCount);

  try {
    const warrantyBtn = document.getElementById('qcagFilterWarranty');
    if (warrantyBtn) {
      warrantyBtn.classList.toggle('qcag-filter-alert', (pendingWarrantyCount > 0) && (curStatusFilter !== 'done'));
    }
  } catch (e) { }

  // Update 9 Region Buttons DOM
  const regionDefList = [
    { id: 'qcagRegionAll', key: 'all', name: 'Tất Cả' },
    { id: 'qcagRegionS4', key: 's4', name: 'S4\u00A0\u00A0\u00A0Hậu Giang' },
    { id: 'qcagRegionS5', key: 's5', name: 'S5\u00A0\u00A0\u00A0Cà Mau' },
    { id: 'qcagRegionS16', key: 's16', name: 'S16\u00A0\u00A0\u00A0An Giang' },
    { id: 'qcagRegionS17', key: 's17', name: 'S17\u00A0\u00A0\u00A0Kiên Giang' },
    { id: 'qcagRegion24', key: '24', name: 'S24\u00A0\u00A0\u00A0Kiên Giang' },
    { id: 'qcagRegionS19', key: 's19', name: 'S19\u00A0\u00A0\u00A0Bạc Liêu' },
    { id: 'qcagRegionMOT8', key: 'mot8', name: 'MOT8\u00A0\u00A0\u00A0Phú Quốc' },
    { id: 'qcagRegionNPP', key: 'npp', name: 'NPP' }
  ];

  for (let j = 0; j < regionDefList.length; j++) {
    const reg = regionDefList[j];
    const btn = document.getElementById(reg.id);
    if (!btn) continue;
    const countForStatus = regCounts[reg.key] || 0;
    const labelEl = btn.querySelector('.qcag-region-label');
    if (labelEl && labelEl.textContent !== reg.name) {
      labelEl.textContent = reg.name;
    }
    const cntEl = btn.querySelector('.qcag-region-cnt');
    if (cntEl) {
      cntEl.textContent = String(countForStatus);
    } else {
      btn.innerHTML = `<span class="qcag-region-label">${escapeHtml(reg.name)}</span><span class="qcag-region-sep">|</span><span class="qcag-region-cnt">${countForStatus}</span>`;
    }
  }
}

// Debug helper: inject a single pending warranty request for UI testing.
function qcagDesktopAddTestPendingWarranty() {
  try {
    if (typeof allRequests === 'undefined' || !Array.isArray(allRequests)) return null;
    // avoid duplicating test entries on repeated calls
    const existing = allRequests.find(r => String(r.__backendId || '').startsWith('test-warranty-'));
    if (existing) return existing;

    const id = 'test-warranty-' + Date.now();
    const req = {
      __backendId: id,
      code: id,
      type: 'warranty',
      status: 'pending',
      createdAt: new Date().toISOString(),
      sale: 'TEST SALE',
      ss: 'TEST SS',
      se: 'TEST SE',
      outlet_name: 'TEST OUTLET',
      items: JSON.stringify([{ name: 'Test Warranty Item', quantity: 1, width: 100, height: 200 }]),
      designImages: JSON.stringify([]),
      comments: JSON.stringify([])
    };

    // insert at the front so it's visible immediately
    allRequests.unshift(req);
    _qcagRequestsVersion = (_qcagRequestsVersion || 0) + 1;
    try { qcagDesktopCacheRequest(req); } catch (e) { }
    try { renderQCAGDesktopList(); } catch (e) { }
    try { qcagDesktopUpdateFilterCounts(); } catch (e) { }
    try { if (typeof showToast === 'function') showToast('Đã thêm yêu cầu bảo hành thử nghiệm (chờ xử lý)', 'done'); } catch (e) { }
    return req;
  } catch (e) { return null; }
}


function qcagDesktopGoToPage(p) {
  const requests = getQCAGDesktopVisibleRequests();
  const totalPages = Math.max(1, Math.ceil(requests.length / _QCAG_PAGE_SIZE));
  const targetPage = Math.max(0, Math.min(totalPages - 1, p));

  if (targetPage === _qcagDesktopListPage) return;

  // 1. Chuyển trang NGAY LẬP TỨC (0ms latency, mượt mà 60fps, không await mạng)
  _qcagDesktopListPage = targetPage;
  _qcagDesktopListScrollSave = 0; // reset scroll when changing page
  renderQCAGDesktopList();

  // 2. Prefetch dữ liệu ngầm (background non-blocking) CHỈ KHI đang xem tab 'done'
  // Tuyệt đối KHÔNG await chặn luồng render UI và KHÔNG prefetch ở tab 'processing' (yêu cầu đang xử lý đã nạp đủ)
  if (_qcagDesktopStatusFilter === 'done' && targetPage >= totalPages - 1 && window.dataSdk && typeof window.dataSdk.loadMore === 'function') {
    const storeInfo = window.dataSdk.getStoreInfo ? window.dataSdk.getStoreInfo() : {};
    if (storeInfo.hasMore && !storeInfo.isLoadingMore) {
      window.dataSdk.loadMore().catch(err => console.warn('[qcagDesktopGoToPage] background loadMore error:', err));
    }
  }
}

function qcagCalculateWaitDays(dateRef) {
  if (!dateRef) return 0;
  const d = new Date(dateRef);
  if (isNaN(d.getTime())) return 0;
  const now = new Date();
  const startOfRef = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const startOfNow = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.max(0, Math.round((startOfNow - startOfRef) / 86400000));
}

var _qcagDesktopLastRenderFingerprint = '';

function renderQCAGDesktopList(forceRebuild = false) {
  if (forceRebuild) {
    _qcagDesktopLastRenderFingerprint = '';
  }
  qcagDesktopUpdateFilterCounts();
  const listEl = document.getElementById('qcagDesktopRequestList');
  if (!listEl || !shouldUseQCAGDesktop()) return;

  // Lưu vị trí cuộn thực tế trước khi tính toán/render để danh sách không bị nhảy về top
  if (listEl.scrollTop > 0) {
    _qcagDesktopListScrollSave = listEl.scrollTop;
  }
  if (!listEl._hasScrollTracker) {
    listEl._hasScrollTracker = true;
    listEl.addEventListener('scroll', () => {
      if (listEl.scrollTop > 0) {
        _qcagDesktopListScrollSave = listEl.scrollTop;
      }
    }, { passive: true });
  }

  const allVisible = getQCAGDesktopVisibleRequests();
  const totalPages = Math.max(1, Math.ceil(allVisible.length / _QCAG_PAGE_SIZE));
  // Clamp current page in case filter changed and reduced total pages
  if (_qcagDesktopListPage >= totalPages) _qcagDesktopListPage = totalPages - 1;
  if (_qcagDesktopListPage < 0) _qcagDesktopListPage = 0;

  const requests = allVisible.slice(
    _qcagDesktopListPage * _QCAG_PAGE_SIZE,
    (_qcagDesktopListPage + 1) * _QCAG_PAGE_SIZE
  );

  if (allVisible.length === 0) {
    listEl.innerHTML = '<div class="qcag-list-empty">Không có request</div>';
    _qcagDesktopRenderPagination(0, 1, 0);
    _qcagDesktopLastRenderFingerprint = 'empty';
    return;
  }

  const isTaskMode = !!((typeof _qcagCurrentTaskOrder !== 'undefined' && _qcagCurrentTaskOrder) || (typeof window !== 'undefined' && window._qcagCurrentTaskOrder));

  // Skip expensive DOM rebuild if the visible items, status, and filter haven't changed
  const listFingerprint = requests.map(r => {
    const vfd = (isTaskMode && typeof qcagIsTaskPointVerified === 'function' && qcagIsTaskPointVerified(r)) ? '1' : '0';
    const sa = isTaskMode ? String(r.productionApprovalStatus || r.quoteStatus || '') : '';
    return (r.__backendId || r.id || '') + ':' + (r.status || '') + ':' + (r.editingRequestedAt ? '1' : '0') + ':' + (r.deleteRequested ? '1' : '0') + ':' + (r.outletCode || '') + ':' + vfd + ':' + sa;
  }).join('|') + '::' + _qcagDesktopListPage + '::' + (isTaskMode ? '1' : '0') + '::' + _qcagDesktopStatusFilter + '::' + _qcagDesktopRegionFilter;
  if (!forceRebuild && _qcagDesktopLastRenderFingerprint === listFingerprint) {
    // Only update active card class without destroying the whole DOM
    const prevActive = listEl.querySelector('.qcag-request-item.active');
    if (prevActive) prevActive.classList.remove('active');
    const newActive = listEl.querySelector(`[data-req-id="${_qcagDesktopCurrentId}"]`) ||
      Array.from(listEl.querySelectorAll('.qcag-request-item')).find(el => el.getAttribute('onclick')?.includes(_qcagDesktopCurrentId));
    if (newActive) newActive.classList.add('active');
    _qcagDesktopRenderPagination(_qcagDesktopListPage, totalPages, allVisible.length);
    return;
  }
  _qcagDesktopLastRenderFingerprint = listFingerprint;

  listEl.innerHTML = requests.map(req => {
    try {
      const statusBadge = qcagDesktopStatusBadge(req);
      const reqId = req.__backendId || req.id || req.tkCode || '';
      const activeCls = (reqId && (reqId === _qcagDesktopCurrentId || req.__backendId === _qcagDesktopCurrentId || req.id === _qcagDesktopCurrentId || req.tkCode === _qcagDesktopCurrentId)) ? 'active' : '';
      const requester = qcagDesktopParseJson(req.requester, {});
      const saleName = (requester.saleName || requester.phone || '-').toUpperCase();
      const isNppCard = qcagIsNppRequest(req);
      const region = isNppCard ? 'Kênh NPP' : (qcagFormatRegionDisplay(req.outletArea || req.region || requester.outletArea || requester.region) || '-');
      const requestCode = req.tkCode || '-'; // Sử dụng tkCode từ server trả về

      let isTaskDone = false;
      let chkBadgeHtml = '';
      let saleApprBadgeHtml = '';

      if (isTaskMode) {
        if (typeof qcagIsTaskPointVerified === 'function' && qcagIsTaskPointVerified(req)) {
          isTaskDone = true;
        }
      }

      if (isTaskMode) {
        const saleApprFn = (typeof qcagGetSaleProductionApprovalStatus === 'function')
          ? qcagGetSaleProductionApprovalStatus
          : ((typeof window !== 'undefined' && typeof window.qcagGetSaleProductionApprovalStatus === 'function')
            ? window.qcagGetSaleProductionApprovalStatus
            : null);
        const saleAppr = saleApprFn
          ? saleApprFn(req)
          : { key: 'pending', label: 'Chờ Sale', cls: 'status-pending' };

        // Badge duy nhất trên thẻ trong Task Mode là trạng thái duyệt từ Sale: Chờ Sale - Yêu cầu sửa - Từ chối - Đã duyệt
        // Trạng thái "Đã kiểm tra" được thể hiện trực quan bằng viền xanh lá của cả khối thẻ (is-task-complete)
        chkBadgeHtml = `<span class="qcag-status-badge qcag-sale-appr-badge ${saleAppr.cls}" style="font-size:10px;padding:2px 8px;">${escapeHtml(saleAppr.label)}</span>`;
        saleApprBadgeHtml = '';
      }

      const stdTags = Array.isArray(req.standardTags) ? req.standardTags : (assignStandardTags(req) || []);
      const displayBadge = qcagDesktopGetDisplayBadge(req);

      // Waiting time badge & Nút Xóa: CHỈ hiển thị ở màn hình khảo sát thông thường, TUYỆT ĐỐI ẨN trong Task Mode
      const isDoneItem = (statusBadge.cls === 'done');
      let waitingBadgeHtml = '';
      let deleteBtnHtml = '';
      let waitInfo = null;
      if (!isDoneItem && !isTaskMode) {
        waitInfo = typeof qcagGetWaitBadgeInfo === 'function' ? qcagGetWaitBadgeInfo(req) : null;
        if (waitInfo) {
          waitingBadgeHtml = waitInfo.badgeHtml;
        }
      }

      if (!isDoneItem && !isTaskMode) {
        deleteBtnHtml = `<button class="qcag-delete-btn" onclick="(event.stopPropagation(), qcagDesktopDeleteRequest('${escapeHtml(reqId)}'))" title="Xóa yêu cầu"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg></button>`;
      }

      const displayDateRef = (waitInfo && waitInfo.dateRef) ? waitInfo.dateRef : req.createdAt;
      const dateStr = displayDateRef ? new Date(displayDateRef).toLocaleString('vi-VN') : '';
      const dateTitle = (waitInfo && waitInfo.isPendingEdit && waitInfo.hasHadDesign && waitInfo.dateRef && waitInfo.dateRef !== req.createdAt) ? 'Thời gian yêu cầu chỉnh sửa gần nhất' : 'Thời gian tạo yêu cầu';
      return `
        <div role="button" tabindex="0" data-req-id="${escapeHtml(reqId)}" class="qcag-request-item ${activeCls} ${isTaskDone ? 'is-task-complete qcag-task-card-done' : ''}" onclick="openQCAGDesktopRequest('${escapeHtml(reqId)}')">
          <div class="qcag-request-item-top">
            <div class="qcag-request-name">${escapeHtml(String(req.outletName || '-').toUpperCase())}${qcagIsMenuWallRequest(req) ? ' <span class="qcag-menu-wall-tag" style="background:rgba(245,158,11,0.18);color:#f59e0b;border:1px solid rgba(245,158,11,0.4);font-size:10px;padding:1px 6px;border-radius:4px;font-weight:700;letter-spacing:0.3px;vertical-align:middle;margin-left:4px;">MENU WALL</span>' : ''}</div>
            <div class="flex flex-col items-end gap-1 flex-shrink-0">
              ${isTaskMode ? (chkBadgeHtml || '') : `<div class="inline-flex items-center gap-1.5">${displayBadge.hasEditDot ? '<span class="qcag-edit-req-dot" style="display:inline-block;width:8px;height:8px;border-radius:9999px;background-color:#f97316;flex-shrink:0;" title="Có yêu cầu chỉnh sửa từ Sale"></span>' : ''}<span class="qcag-status-badge ${displayBadge.cls}">${displayBadge.label}</span></div>`}
              ${isTaskMode ? (saleApprBadgeHtml || '') : ''}
              ${req.deleteRequested ? `<span class="qcag-status-badge badge-del-pending" style="background:rgba(239,68,68,0.15);color:#f87171;border:1px solid rgba(239,68,68,0.35);font-size:10px;padding:1px 6px;display:inline-flex;align-items:center;gap:3px;" title="Sale Heineken đang xin xóa khảo sát"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>Chờ xóa</span>` : ''}
            </div>
          </div>
          <div class="qcag-request-code"><span class="qcag-sale-name-highlight">${escapeHtml(String(saleName || '-').toUpperCase())}</span> • ${escapeHtml(region)}</div>
          <div class="qcag-request-ss">${(() => {
          if (isNppCard) {
            const nppArea = qcagFormatRegionDisplay(req.outletArea || req.region || requester.outletArea || requester.region);
            return '<span class="qcag-ss-npp" style="color:#10b981;font-size:11px;font-weight:600;font-style:normal;">Kênh NPP' + (nppArea && nppArea !== '-' ? ` • ${escapeHtml(nppArea)}` : '') + '</span>';
          }
          const sType = String((requester && requester.saleType) || '').toLowerCase();
          const isTba = (sType === 'tba' || Boolean(requester && requester.isTBA) || Boolean(req.is_tba || req.isTba));
          if (isTba) return '<span class="qcag-ss-tba" style="color:#f97316;font-size:11px;font-weight:600;font-style:normal;">Kênh TBA</span>';
          const ss = (requester && requester.ssName) || (req && req.ssName) || (req && req.ss_name) || '';
          return ss && ss !== '-' ? 'Tên SS/SE: ' + escapeHtml(String(ss).toUpperCase()) : '<span class="qcag-ss-none" style="color:#64748b;font-size:11px;font-style:italic;">Chưa có SS</span>';
        })()}</div>
          <div class="qcag-request-footer">
            <div class="qcag-request-footer-left">
              <div class="qcag-request-design" title="${escapeHtml(dateTitle)}">Thời gian: ${escapeHtml(dateStr)}</div>
              <div class="qcag-request-date">Mã: ${escapeHtml(requestCode)}</div>
            </div>
            ${waitingBadgeHtml}${deleteBtnHtml}
          </div>
        </div>
      `;
    } catch (err) {
      console.warn('[renderQCAGDesktopList] card render error for req:', req, err);
      const safeId = escapeHtml(req && (req.__backendId || req.id || req.tkCode || ''));
      const safeName = escapeHtml(String((req && req.outletName) || '-').toUpperCase());
      return `<div class="qcag-request-item" onclick="openQCAGDesktopRequest('${safeId}')"><div class="qcag-request-name">${safeName}</div></div>`;
    }
  }).join('');

  // Cố định vị trí cuộn: giữ nguyên đúng vị trí người dùng đã cuộn
  if (_qcagDesktopListScrollSave > 0) {
    listEl.scrollTop = _qcagDesktopListScrollSave;
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (listEl && _qcagDesktopListScrollSave > 0) {
          listEl.scrollTop = _qcagDesktopListScrollSave;
        }
      });
    }
  }
  _qcagDesktopRenderPagination(_qcagDesktopListPage, totalPages, allVisible.length);
}

function _qcagDesktopRenderPagination(currentPage, totalPages, total) {
  const el = document.getElementById('qcagDesktopListPagination');
  if (!el) return;

  const yr = _qcagDesktopYearFilter;
  const yearLabel = yr !== null ? String(yr) : 'Tất cả';
  const dispYear = _qcagDesktopYearDropupYear;
  const allActiveCls = yr === null ? ' qcag-year-all--active' : '';
  const dispActiveCls = (yr !== null && yr === dispYear) ? ' qcag-year-disp--active' : '';

  let pageNavHtml = '';
  if (totalPages > 1) {
    const from = currentPage * _QCAG_PAGE_SIZE + 1;
    const to = Math.min((currentPage + 1) * _QCAG_PAGE_SIZE, total);
    pageNavHtml = `
      <button class="qcag-page-btn" onclick="qcagDesktopGoToPage(${currentPage - 1})" ${currentPage === 0 ? 'disabled' : ''}>‹</button>
      <span class="qcag-page-info">${from}–${to} / ${total}</span>
      <button class="qcag-page-btn" onclick="qcagDesktopGoToPage(${currentPage + 1})" ${currentPage >= totalPages - 1 ? 'disabled' : ''}>›</button>
    `;
  } else if (total > 0) {
    pageNavHtml = `<span class="qcag-page-info">${total} yêu cầu</span>`;
  }

  const _sortLabels = { time: 'Thời gian', sale: 'Tên Sale', tag: 'Theo Tag' };
  const _sortLabel = _sortLabels[_qcagDesktopSortMode] || 'Thời gian';

  el.innerHTML = `
    <div class="qcag-pagination-controls">
      <div class="qcag-year-wrap">
        <button class="qcag-year-btn" id="qcagYearBtn" onclick="qcagDesktopYearBtnToggle()">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
          <span id="qcagYearBtnLabel">${escapeHtml(yearLabel)}</span>
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"></polyline></svg>
        </button>
        <div class="qcag-year-dropup hidden" id="qcagYearDropup">
          <div class="qcag-year-dropup-head">Chọn Năm <span class="qcag-year-sel-ind">${yr !== null ? 'đang chọn ' + yr : 'đang xem tất cả'}</span></div>
          <button class="qcag-year-all${allActiveCls}" onclick="qcagDesktopSetYearFilter(null)">Hiển thị tất cả</button>
          <div class="qcag-year-picker">
            <button class="qcag-year-nav" onclick="qcagDesktopYearPickerStep(1)">◀</button>
            <div class="qcag-year-viewport">
              <div class="qcag-year-disp${dispActiveCls}" id="qcagYearDisp" onclick="qcagDesktopApplyDropupYear()" title="Nhấn để chọn năm này">${dispYear}</div>
            </div>
            <button class="qcag-year-nav" onclick="qcagDesktopYearPickerStep(-1)">▶</button>
          </div>
        </div>
      </div>
      <div class="qcag-sort-wrap">
        <button class="qcag-year-btn" id="qcagSortBtn" onclick="qcagDesktopSortBtnToggle()">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="6" x2="21" y2="6"></line><line x1="3" y1="12" x2="15" y2="12"></line><line x1="3" y1="18" x2="9" y2="18"></line></svg>
          <span id="qcagSortBtnLabel">${escapeHtml(_sortLabel)}</span>
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"></polyline></svg>
        </button>
        <div class="qcag-sort-dropup hidden" id="qcagSortDropup">
          <button class="qcag-sort-option${_qcagDesktopSortMode === 'time' ? ' active' : ''}" onclick="qcagDesktopSetSort('time')">Theo thời gian</button>
          <button class="qcag-sort-option${_qcagDesktopSortMode === 'sale' ? ' active' : ''}" onclick="qcagDesktopSetSort('sale')">Tên Sale</button>
          <button class="qcag-sort-option${_qcagDesktopSortMode === 'tag' ? ' active' : ''}" onclick="qcagDesktopSetSort('tag')">Theo Tag</button>
        </div>
      </div>
    </div>
    <div class="qcag-page-nav">${pageNavHtml}</div>
  `;

  // Bind outside-click handler once per pagination element lifetime
  if (!el._yearOutsideClick) {
    el._yearOutsideClick = (e) => {
      const dropupEl = document.getElementById('qcagYearDropup');
      const btnEl = document.getElementById('qcagYearBtn');
      if (dropupEl && btnEl &&
        !dropupEl.classList.contains('hidden') &&
        !dropupEl.contains(e.target) &&
        !btnEl.contains(e.target)) {
        dropupEl.classList.add('hidden');
      }
      const sortDropupEl = document.getElementById('qcagSortDropup');
      const sortBtnEl = document.getElementById('qcagSortBtn');
      if (sortDropupEl && sortBtnEl &&
        !sortDropupEl.classList.contains('hidden') &&
        !sortDropupEl.contains(e.target) &&
        !sortBtnEl.contains(e.target)) {
        sortDropupEl.classList.add('hidden');
      }
    };
    document.addEventListener('click', el._yearOutsideClick);
  }
}

function qcagDesktopYearBtnToggle() {
  const dropup = document.getElementById('qcagYearDropup');
  if (!dropup) return;
  if (dropup.classList.contains('hidden')) {
    // Sync picker to current filter year (fallback to current year)
    _qcagDesktopYearDropupYear = _qcagDesktopYearFilter !== null
      ? _qcagDesktopYearFilter
      : new Date().getFullYear();
    const dispEl = document.getElementById('qcagYearDisp');
    if (dispEl) {
      dispEl.textContent = _qcagDesktopYearDropupYear;
      if (_qcagDesktopYearFilter !== null && _qcagDesktopYearDropupYear === _qcagDesktopYearFilter) {
        dispEl.classList.add('qcag-year-disp--active');
      } else {
        dispEl.classList.remove('qcag-year-disp--active');
      }
    }
    // Close sort dropup if open
    const sortDropup = document.getElementById('qcagSortDropup');
    if (sortDropup) sortDropup.classList.add('hidden');
    dropup.classList.remove('hidden');
  } else {
    dropup.classList.add('hidden');
  }
}

function qcagDesktopSetYearFilter(year) {
  _qcagDesktopYearFilter = year;
  _qcagDesktopYearDropupYear = year !== null ? year : new Date().getFullYear();
  _qcagDesktopListPage = 0;
  const dropup = document.getElementById('qcagYearDropup');
  if (dropup) dropup.classList.add('hidden');
  renderQCAGDesktopList();
}

function qcagDesktopApplyDropupYear() {
  qcagDesktopSetYearFilter(_qcagDesktopYearDropupYear);
}

function qcagDesktopSortBtnToggle() {
  const sortDropup = document.getElementById('qcagSortDropup');
  if (!sortDropup) return;
  // Close year dropup if open
  const yearDropup = document.getElementById('qcagYearDropup');
  if (yearDropup) yearDropup.classList.add('hidden');
  sortDropup.classList.toggle('hidden');
}

function qcagDesktopSetSort(mode) {
  _qcagDesktopSortMode = mode || 'time';
  const sortDropup = document.getElementById('qcagSortDropup');
  if (sortDropup) sortDropup.classList.add('hidden');
  _qcagDesktopListPage = 0;
  renderQCAGDesktopList();
}

function qcagDesktopYearPickerStep(dir) {
  const dispEl = document.getElementById('qcagYearDisp');
  if (!dispEl) return;
  // Out animation: when stepping forward (dir>0) we slide current out to left,
  // and new value should slide in from right. Reverse for stepping backward.
  const outCls = dir < 0 ? 'qcag-year-slide-out-right' : 'qcag-year-slide-out-left';
  const inCls = dir < 0 ? 'qcag-year-slide-in-left' : 'qcag-year-slide-in-right';

  dispEl.classList.add(outCls);
  const afterOut = () => {
    dispEl.removeEventListener('animationend', afterOut);
    dispEl.classList.remove(outCls);
    _qcagDesktopYearDropupYear += dir;
    dispEl.textContent = _qcagDesktopYearDropupYear;
    if (_qcagDesktopYearFilter !== null && _qcagDesktopYearDropupYear === _qcagDesktopYearFilter) {
      dispEl.classList.add('qcag-year-disp--active');
    } else {
      dispEl.classList.remove('qcag-year-disp--active');
    }
    // play incoming animation from opposite side
    dispEl.classList.add(inCls);
    const afterIn = () => {
      dispEl.removeEventListener('animationend', afterIn);
      dispEl.classList.remove(inCls);
    };
    dispEl.addEventListener('animationend', afterIn);
  };
  dispEl.addEventListener('animationend', afterOut);
}

// Delete request from desktop list (only allowed for non-completed requests)
// Programmatic confirm dialog — works in PWA standalone mode (window.confirm is unreliable).
function _qcagDeleteWithReasonDialog(message) {
  return new Promise((resolve) => {
    const isDark = document.documentElement.classList.contains('theme-dark')
      || document.documentElement.getAttribute('data-theme') === 'dark';
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.55);backdrop-filter:blur(2px);z-index:9999;display:flex;align-items:center;justify-content:center';
    const cardBg = isDark ? '#0b1220' : '#ffffff';
    const cardBorder = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.04)';
    const textColor = isDark ? '#e6eef8' : '#111827';
    const subColor = isDark ? '#9ca3af' : '#6b7280';
    const cancelBg = isDark ? 'rgba(255,255,255,0.06)' : '#f3f4f6';
    const cancelClr = isDark ? '#e6eef8' : '#374151';
    const cancelBdr = isDark ? '1px solid rgba(255,255,255,0.1)' : '1px solid #e5e7eb';
    const inputBg = isDark ? '#1e293b' : '#f9fafb';
    const inputBdr = isDark ? 'rgba(255,255,255,0.12)' : '#e5e7eb';
    overlay.innerHTML =
      `<div style="background:${cardBg};border:1px solid ${cardBorder};border-radius:16px;padding:24px 20px 20px;max-width:440px;width:88%;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,0.4)">` +
      `<div style="width:48px;height:48px;border-radius:12px;background:rgba(239,68,68,0.12);display:flex;align-items:center;justify-content:center;margin:0 auto 14px">` +
      `<svg width="22" height="22" fill="none" stroke="#ef4444" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24"><path d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>` +
      `</div>` +
      `<p style="margin-bottom:6px;font-size:15px;font-weight:600;color:${textColor};line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${message}</p>` +
      `<p style="margin-bottom:12px;font-size:12px;color:${subColor}">Vui lòng nhập lý do xóa để thông báo cho Sale.</p>` +
      `<textarea id="_qcagDelReasonInput" placeholder="Nhập lý do xóa (bắt buộc)..." rows="3" style="width:100%;box-sizing:border-box;padding:10px 12px;border-radius:10px;background:${inputBg};border:1px solid ${inputBdr};color:${textColor};font-size:13px;resize:none;margin-bottom:12px;outline:none;font-family:inherit"></textarea>` +
      `<div style="display:flex;gap:8px">` +
      `<button id="_qcagCancelBtn" style="flex:1;padding:11px;border-radius:10px;background:${cancelBg};border:${cancelBdr};cursor:pointer;font-size:14px;font-weight:500;color:${cancelClr}">Hủy</button>` +
      `<button id="_qcagConfirmBtn" style="flex:1;padding:11px;border-radius:10px;background:#ef4444;color:#fff;border:none;cursor:pointer;font-size:14px;font-weight:600">Xóa</button>` +
      `</div>` +
      `</div>`;
    document.body.appendChild(overlay);
    const cleanup = (result, reason) => { document.body.removeChild(overlay); resolve({ confirmed: result, reason: reason || '' }); };
    overlay.querySelector('#_qcagConfirmBtn').onclick = () => {
      const reasonInput = overlay.querySelector('#_qcagDelReasonInput');
      const reason = (reasonInput ? reasonInput.value : '').trim();
      if (!reason) {
        if (reasonInput) { reasonInput.style.borderColor = '#ef4444'; reasonInput.focus(); }
        return;
      }
      cleanup(true, reason);
    };
    overlay.querySelector('#_qcagCancelBtn').onclick = () => cleanup(false, '');
    overlay.onclick = (e) => { if (e.target === overlay) cleanup(false, ''); };
  });
}

function _qcagConfirmDialog(message) {
  return new Promise((resolve) => {
    const isDark = document.documentElement.classList.contains('theme-dark')
      || document.documentElement.getAttribute('data-theme') === 'dark';
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.55);backdrop-filter:blur(2px);z-index:9999;display:flex;align-items:center;justify-content:center';
    const cardBg = isDark ? '#0b1220' : '#ffffff';
    const cardBorder = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.04)';
    const textColor = isDark ? '#e6eef8' : '#111827';
    const subColor = isDark ? '#9ca3af' : '#6b7280';
    const cancelBg = isDark ? 'rgba(255,255,255,0.06)' : '#f3f4f6';
    const cancelClr = isDark ? '#e6eef8' : '#374151';
    const cancelBdr = isDark ? '1px solid rgba(255,255,255,0.1)' : '1px solid #e5e7eb';
    overlay.innerHTML =
      `<div style="background:${cardBg};border:1px solid ${cardBorder};border-radius:16px;padding:24px 20px 20px;max-width:440px;width:88%;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,0.4)">` +
      `<div style="width:48px;height:48px;border-radius:12px;background:rgba(239,68,68,0.12);display:flex;align-items:center;justify-content:center;margin:0 auto 14px">` +
      `<svg width="22" height="22" fill="none" stroke="#ef4444" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24"><path d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>` +
      `</div>` +
      `<p style="margin-bottom:6px;font-size:15px;font-weight:600;color:${textColor};line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${message}</p>` +
      `<p style="margin-bottom:18px;font-size:12px;color:${subColor}">Hành động này không thể hoàn tác.</p>` +
      `<div style="display:flex;gap:8px">` +
      `<button id="_qcagCancelBtn" style="flex:1;padding:11px;border-radius:10px;background:${cancelBg};border:${cancelBdr};cursor:pointer;font-size:14px;font-weight:500;color:${cancelClr}">Hủy</button>` +
      `<button id="_qcagConfirmBtn" style="flex:1;padding:11px;border-radius:10px;background:#ef4444;color:#fff;border:none;cursor:pointer;font-size:14px;font-weight:600">Xóa</button>` +
      `</div>` +
      `</div>`;
    document.body.appendChild(overlay);
    const cleanup = (result) => { document.body.removeChild(overlay); resolve(result); };
    overlay.querySelector('#_qcagConfirmBtn').onclick = () => cleanup(true);
    overlay.querySelector('#_qcagCancelBtn').onclick = () => cleanup(false);
    overlay.onclick = (e) => { if (e.target === overlay) cleanup(false); };
  });
}

// Custom Delete Reason Dialog
function _qcagDeleteReasonDialog(message) {
  return new Promise((resolve) => {
    const isDark = document.documentElement.classList.contains('theme-dark')
      || document.documentElement.getAttribute('data-theme') === 'dark';
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.55);backdrop-filter:blur(2px);z-index:9999;display:flex;align-items:center;justify-content:center';
    const cardBg = isDark ? '#0b1220' : '#ffffff';
    const cardBorder = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.04)';
    const textColor = isDark ? '#e6eef8' : '#111827';
    const subColor = isDark ? '#9ca3af' : '#6b7280';
    const cancelBg = isDark ? 'rgba(255,255,255,0.06)' : '#f3f4f6';
    const cancelClr = isDark ? '#e6eef8' : '#374151';
    const cancelBdr = isDark ? '1px solid rgba(255,255,255,0.1)' : '1px solid #e5e7eb';
    const textareaBg = isDark ? '#1e293b' : '#f9fafb';
    const textareaBdr = isDark ? '1px solid rgba(255,255,255,0.1)' : '1px solid #e5e7eb';

    overlay.innerHTML =
      `<div style="background:${cardBg};border:1px solid ${cardBorder};border-radius:16px;padding:24px 20px 20px;max-width:440px;width:88%;box-shadow:0 20px 60px rgba(0,0,0,0.4)">` +
      `<div style="width:48px;height:48px;border-radius:12px;background:rgba(239,68,68,0.12);display:flex;align-items:center;justify-content:center;margin:0 auto 14px">` +
      `<svg width="22" height="22" fill="none" stroke="#ef4444" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24"><path d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>` +
      `</div>` +
      `<p style="margin-bottom:6px;font-size:15px;font-weight:600;color:${textColor};text-align:center;line-height:1.2">${message}</p>` +
      `<p style="margin-bottom:14px;font-size:12px;color:${subColor};text-align:center">Hành động này không thể hoàn tác. Vui lòng ghi rõ lý do xóa:</p>` +
      `<div style="margin-bottom:18px">` +
      `<textarea id="_qcagDeleteReasonInput" rows="3" style="width:100%;padding:10px;border-radius:8px;background:${textareaBg};border:${textareaBdr};color:${textColor};font-size:14px;resize:none" placeholder="Nhập lý do xóa yêu cầu..."></textarea>` +
      `</div>` +
      `<div style="display:flex;gap:8px">` +
      `<button id="_qcagCancelBtn" style="flex:1;padding:11px;border-radius:10px;background:${cancelBg};border:${cancelBdr};cursor:pointer;font-size:14px;font-weight:500;color:${cancelClr}">Hủy</button>` +
      `<button id="_qcagConfirmBtn" style="flex:1;padding:11px;border-radius:10px;background:#ef4444;color:#fff;border:none;cursor:pointer;font-size:14px;font-weight:600">Xóa</button>` +
      `</div>` +
      `</div>`;
    document.body.appendChild(overlay);
    overlay.querySelector('#_qcagDeleteReasonInput').focus();

    const cleanup = (result) => { document.body.removeChild(overlay); resolve(result); };
    overlay.querySelector('#_qcagConfirmBtn').onclick = () => {
      const reason = overlay.querySelector('#_qcagDeleteReasonInput').value.trim();
      if (!reason) {
        showToast('Vui lòng nhập lý do xóa');
        return;
      }
      cleanup(reason);
    };
    overlay.querySelector('#_qcagCancelBtn').onclick = () => cleanup(null);
    overlay.onclick = (e) => { if (e.target === overlay) cleanup(null); };
  });
}

async function qcagDesktopDeleteRequest(backendId) {
  try {
    const isTaskActive = !!((typeof _qcagCurrentTaskOrder !== 'undefined' && _qcagCurrentTaskOrder) || (typeof window !== 'undefined' && window._qcagCurrentTaskOrder));
    if (isTaskActive) {
      if (typeof showToast === 'function') {
        showToast('Không thể xóa yêu cầu khi đang trong gói nhiệm vụ sản xuất', 'warning');
      }
      return;
    }

    const req = (allRequests || []).find(r => r.__backendId === backendId);
    if (!req) { showToast('Không tìm thấy yêu cầu'); return; }
    const statusBadge = qcagDesktopStatusBadge(req);
    if (statusBadge && statusBadge.cls === 'done') {
      showToast('Không thể xóa request đã hoàn thành');
      return;
    }
    const { confirmed, reason } = await _qcagDeleteWithReasonDialog('Bạn có chắc muốn xóa yêu cầu này?');
    if (!confirmed) return;

    if (window.dataSdk && typeof window.dataSdk.delete === 'function') {
      const res = await window.dataSdk.delete(req, reason);
      if (res && res.isOk) {
        const idx = allRequests.findIndex(r => r && (r.__backendId === backendId || r.id === backendId || r.tkCode === backendId));
        if (idx !== -1) {
          allRequests.splice(idx, 1);
          try { saveAllRequestsToStorage(); } catch (e) { }
        }
        showToast('Đã xóa yêu cầu');
      } else {
        showToast('Lỗi khi xóa yêu cầu');
        return;
      }
    } else {
      // local fallback
      const idx = allRequests.findIndex(r => r.__backendId === backendId);
      if (idx !== -1) {
        allRequests.splice(idx, 1);
        try { saveAllRequestsToStorage(); } catch (e) { }
        showToast('Đã xóa yêu cầu');
      }
    }

    // Lưu log xóa vào localStorage và gửi push notification cho Sale
    try {
      const reqObj = (() => { try { return JSON.parse(req.requester || '{}'); } catch (_) { return {}; } })();
      const saleCode = reqObj.saleCode || null;
      const outletLabel = req.outletName || req.outletCode || 'Outlet';
      if (saleCode) {
        const logKey = 'ks_qcag_del_log_' + saleCode;
        let delLog = [];
        try { delLog = JSON.parse(localStorage.getItem(logKey) || '[]'); } catch (_) { delLog = []; }
        delLog.unshift({ outletName: req.outletName || '-', outletCode: req.outletCode || '-', reason: reason, deletedAt: new Date().toISOString() });
        if (delLog.length > 30) delLog = delLog.slice(0, 30);
        localStorage.setItem(logKey, JSON.stringify(delLog));
      }
      if (typeof sendPushNotification === 'function') {
        sendPushNotification({
          title: 'Yêu cầu đã bị xóa',
          body: outletLabel + ' — Lý do: ' + reason,
          phone: reqObj.phone || null,
          saleCode: saleCode,
          data: { type: 'qcag_deleted', backendId: backendId }
        });
      }
    } catch (e) { /* non-fatal */ }

    // Update UI
    try { _qcagRequestsVersion += 1; _qcagRequestCodeCache.version = 0; } catch (e) { }
    currentDetailRequest = null;
    _qcagDesktopCurrentId = null;
    if (typeof renderQCAGDesktopList === 'function') renderQCAGDesktopList();
    if (typeof renderRequestList === 'function') renderRequestList();
    // Update the detail panel to show the first available request or empty state
    const remaining = getQCAGDesktopVisibleRequests();
    if (remaining.length > 0) {
      openQCAGDesktopRequest(remaining[0].__backendId);
    } else {
      const detailEl = document.getElementById('qcagDesktopDetail');
      if (detailEl) detailEl.innerHTML = '<div class="qcag-detail-empty">Chưa có request phù hợp bộ lọc hiện tại</div>';
    }
  } catch (e) {
    console.warn('qcagDesktopDeleteRequest error', e);
    showToast('Lỗi khi xóa yêu cầu');
  }
}

// Hàng đợi tuần tự theo từng request để chống race condition giữa PATCH sửa hạng mục và PATCH Đã chỉnh sửa/Hoàn thành
const _qcagRequestPersistChains = new Map();
function _qcagEnqueueRequestPersist(reqId, taskFn) {
  const key = String(reqId || '_global');
  const prev = _qcagRequestPersistChains.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(() => taskFn());
  _qcagRequestPersistChains.set(key, next);
  next.finally(() => {
    if (_qcagRequestPersistChains.get(key) === next) _qcagRequestPersistChains.delete(key);
  });
  return next;
}

async function qcagDesktopPersistRequest(updated, successMsg, skipRerender) {
  if (!updated) return false;

  // Khóa chặn race condition với SSE / onDataChanged trong 4s
  if (typeof window !== 'undefined') {
    window._qcagLastOptimisticSaveTs = Date.now();
    window._qcagLastOptimisticSaveId = updated.__backendId;
  }

  const isSynth = !!(updated._isSynthetic || String(updated.__backendId || '').startsWith('task-quote-') || updated.isQuoteOnly);

  if (isSynth) {
    // Synthetic request từ Báo giá PO tay - không tồn tại trong bảng ks_requests
    // Cập nhật an toàn vào in-memory cache và danh sách báo giá của đơn hàng
    if (typeof _qcagCurrentTaskOrder !== 'undefined' && _qcagCurrentTaskOrder && Array.isArray(_qcagCurrentTaskOrder.quotes)) {
      const q = _qcagCurrentTaskOrder.quotes.find(item =>
        String(item.quote_code) === String(updated.quoteCode) ||
        String(item.id) === String(updated.id) ||
        String(item.__backendId) === String(updated.__backendId)
      );
      if (q) {
        if (updated.items) q.items = updated.items;
        if (updated.outletName) q.outlet_name = updated.outletName;
      }
    }
  } else if (window.dataSdk) {
    // Build a SLIM patch: strip image fields that were not intentionally changed.
    // Many callers do `{ ...currentDetailRequest, [changedField]: newVal }` which
    // spreads all image fields unchanged. If those image fields hold the
    // list-endpoint placeholder '["..."]', sending them would overwrite real
    // GCS URLs in the database.
    //
    // Rule: remove an image field from the patch if its value is IDENTICAL to
    // the snapshot before changes (i.e. was just spread in without modification).
    // Always preserve image fields if deliberately updated.
    const IMAGE_FIELDS = ['statusImages', 'designImages', 'acceptanceImages', 'oldContentImages'];
    const PLACEHOLDER_RE = /^\[["']\.+["']\]$/;  // matches ["..."], ["...."], etc.
    const patchToSend = Object.assign({}, updated);
    const baseSnapshot = _qcagDesktopOpenRequestSnapshot || currentDetailRequest;
    for (const field of IMAGE_FIELDS) {
      if (!(field in patchToSend)) continue;
      const v = String(patchToSend[field] == null ? '' : patchToSend[field]);
      // Strip if it's a placeholder sentinel
      if (PLACEHOLDER_RE.test(v)) { delete patchToSend[field]; continue; }
      // Strip if unchanged from original open snapshot
      if (baseSnapshot && patchToSend[field] === baseSnapshot[field]) {
        delete patchToSend[field];
      }
    }

    // Chống chồng chéo luồng nghiệp vụ: Nếu thao tác không phải là bấm nút Hoàn thành / Đã chỉnh sửa (_isExplicitStatusConfirm),
    // loại bỏ các trường trạng thái/chỉnh sửa không thay đổi so với snapshot để không vô tình xóa cờ pending_edit hoặc sinh log edit-resolved
    if (patchToSend._isExplicitStatusConfirm !== true) {
      delete patchToSend.processedAt;
      delete patchToSend.processed_at;
      delete patchToSend._isExplicitStatusConfirm;

      const updatedStatusLower = String(updated && updated.status || '').toLowerCase();
      const updatedAlreadyDone = ['done', 'completed', 'processed', 'quoted'].includes(updatedStatusLower) && !qcagDesktopIsPendingEditRequest(updated);
      const isPending = !updatedAlreadyDone && ((baseSnapshot && qcagDesktopIsPendingEditRequest(baseSnapshot)) || qcagDesktopIsPendingEditRequest(updated));
      if (isPending) {
        // Đang trong tiến trình chỉnh sửa: BẮT BUỘC giữ vững cờ pending_edit và status = 'processing',
        // không gửi editingRequestedAt từ đồng hồ client (tránh ghi đè timestamp chuẩn server)
        patchToSend.status = 'processing';
        patchToSend.subStatus = 'pending_edit';
        patchToSend.sub_status = 'pending_edit';
        patchToSend.hasEditRequest = true;
        patchToSend.isEditPending = true;
        delete patchToSend.editingRequestedAt;
        delete patchToSend.editing_requested_at;
      } else {
        const STATUS_GUARD_FIELDS = ['status', 'subStatus', 'sub_status', 'editingRequestedAt', 'editing_requested_at', 'hasEditRequest', 'isEditPending'];
        for (const sf of STATUS_GUARD_FIELDS) {
          if (sf in patchToSend && baseSnapshot && patchToSend[sf] === baseSnapshot[sf]) {
            delete patchToSend[sf];
          }
        }
      }
      // Nếu thao tác không thay đổi ảnh MQ thiết kế (designImages đã bị strip),
      // bắt buộc loại bỏ toàn bộ metadata thiết kế để Backend không cập nhật nhầm designs.updated_at = NOW() hoặc design_tasks.updated_at = NOW()
      if (!('designImages' in patchToSend)) {
        const DESIGN_META_FIELDS = [
          'designFilename', 'design_filename',
          'designCreatedBy', 'design_created_by',
          'designCreatedAt', 'design_created_at',
          'designLastEditedBy', 'design_last_edited_by',
          'designLastEditedAt', 'design_last_edited_at',
          'designUpdatedAt', 'design_updated_at',
          'designerId', 'designer_id'
        ];
        for (const df of DESIGN_META_FIELDS) {
          delete patchToSend[df];
        }
      }
    }

    // TRIỆT ĐỂ: Tuyệt đối không gửi items: "[]" nếu đơn chỉ đang giữ bản ghi lite hoặc items không được chủ động sửa
    if ('items' in patchToSend) {
      const itemsVal = patchToSend.items;
      const isEmpty = !itemsVal || itemsVal === '[]' || itemsVal === 'null' || (Array.isArray(itemsVal) && itemsVal.length === 0);
      if (isEmpty && !patchToSend.allowEmptyItems) {
        // Nếu không có yêu cầu chủ động xóa toàn bộ hạng mục, loại bỏ items khỏi payload để Backend không xóa nhầm
        delete patchToSend.items;
      }
    }
    const result = await _qcagEnqueueRequestPersist(
      patchToSend.__backendId || patchToSend.id || patchToSend.tkCode,
      () => window.dataSdk.update(patchToSend)
    );
    if (!result.isOk) {
      showToast('Không thể cập nhật request');
      return false;
    }
  } else {
    const idx = allRequests.findIndex(r => r.__backendId === updated.__backendId);
    if (idx === -1) return false;
    allRequests[idx] = updated;
    saveAllRequestsToStorage();
  }

  const prevCached = _qcagDesktopFullRequestCache[updated.__backendId];
  const prevAll = allRequests.find(r => r.__backendId === updated.__backendId);
  const prevCurrent = (currentDetailRequest && currentDetailRequest.__backendId === updated.__backendId)
    ? currentDetailRequest
    : null;
  const prevBest = prevCached || prevCurrent || prevAll || null;
  const localUpdated = qcagDesktopMergePreserveImageFields(updated, prevBest);
  if (prevBest && prevBest._fullDetailFetched) {
    localUpdated._fullDetailFetched = true;
  }
  if (typeof qcagHasIncompleteSurveyItems === 'function') {
    const incompleteSurvey = qcagHasIncompleteSurveyItems(localUpdated);
    localUpdated.hasPendingSurvey = incompleteSurvey;
    localUpdated.has_pending_survey = incompleteSurvey;
  }
  if (typeof assignStandardTags === 'function') {
    localUpdated.standardTags = assignStandardTags(localUpdated);
  }

  const idxAll = allRequests.findIndex(r => r.__backendId === updated.__backendId);
  if (idxAll !== -1) allRequests[idxAll] = localUpdated;
  currentDetailRequest = localUpdated;
  qcagDesktopCacheRequest(localUpdated);
  if (_qcagDesktopOpenRequestSnapshot && _qcagDesktopOpenRequestSnapshot.__backendId === localUpdated.__backendId) {
    const isFinishedOrQuoted = ['quoted', 'done', 'completed', 'processed'].includes(String(localUpdated.status || '').toLowerCase());
    const frozenStatus = isFinishedOrQuoted ? localUpdated.status : _qcagDesktopOpenRequestSnapshot.status;
    const frozenEditing = isFinishedOrQuoted ? null : _qcagDesktopOpenRequestSnapshot.editingRequestedAt;
    _qcagDesktopOpenRequestSnapshot = Object.assign({}, _qcagDesktopOpenRequestSnapshot, localUpdated, {
      status: frozenStatus,
      editingRequestedAt: frozenEditing
    });
  }

  if (successMsg) showToast(successMsg);

  _qcagRequestsVersion += 1;
  _qcagRequestCodeCache.version = 0;

  if (!skipRerender) _qcagDesktopInPlaceRefresh(localUpdated);
  return true;
}

// ── In-place targeted section refresh (thay thế full re-render) ──────
// Cập nhật từng section DOM riêng lẻ thay vì gọi openQCAGDesktopRequest.
// Tránh flicker, tránh nhảy scroll, tránh race condition với onDataChanged.
// ── Helper: refresh status thumbnails in-place ──
function qcagDesktopRefreshStatusThumbnails(statusImages) {
  const statusThumbEl = document.getElementById('qcagStatusThumbGrid');
  if (!statusThumbEl) return;
  const newSImgs = qcagDesktopPrepareRenderImageList(qcagDesktopParseJson(statusImages, []));
  if (newSImgs.length === 0) {
    statusThumbEl.innerHTML = '<span class="qcag-detail-muted">Đang trống</span>';
  } else {
    const enc = encodeURIComponent(JSON.stringify(newSImgs));
    const first = newSImgs[0];
    if (newSImgs.length === 1) {
      statusThumbEl.innerHTML = `<div class="qcag-gallery-rep" onclick="showImageFull('${first}',false)"><img src="${first}" alt="hiện trạng" onerror="_imgBrokenFallback(this)"></div>`;
    } else {
      statusThumbEl.innerHTML = `<div class="qcag-gallery-rep" onclick="qcagOpenGalleryEncoded('${enc}',0)"><img src="${first}" alt="hiện trạng" onerror="_imgBrokenFallback(this)"><div class="qcag-img-more">+${newSImgs.length - 1}</div></div>`;
    }
  }
}
window.qcagDesktopRefreshStatusThumbnails = qcagDesktopRefreshStatusThumbnails;

function _qcagDesktopInPlaceRefresh(updatedRequest) {
  if (!updatedRequest) return;

  // 0. Refresh Outlet info card in-place (Tên Outlet, Outlet Code, Định vị, Địa chỉ, Điện thoại)
  const outletGrid = document.querySelector('#qcagDesktopDetail .qcag-outlet-grid');
  if (outletGrid) {
    const isPlcDetailCode = isPlaceholderOutletCode(updatedRequest.outletCode);
    const dispDetailCode = isPlcDetailCode ? 'Chưa có code' : String(updatedRequest.outletCode || '').trim();
    const hasGps = updatedRequest.outletLat && updatedRequest.outletLng && Number(updatedRequest.outletLat) !== 0 && Number(updatedRequest.outletLng) !== 0;
    outletGrid.innerHTML = `
      <div class="ot-first"><span>Tên Outlet:</span><strong>${escapeHtml(String(updatedRequest.outletName || '-').toUpperCase())}</strong></div>
      <div class="ot-first"><span>Outlet Code:</span><strong class="qcag-outlet-code ${isPlcDetailCode ? 'font-normal text-gray-500 dark:text-gray-400' : ''}">${escapeHtml(dispDetailCode)}</strong>
        ${!isPlcDetailCode ? `
        <button type="button" class="qcag-copy-btn qcag-copy-btn-icon" onclick="qcagCopyOutletCode('${escapeHtml(updatedRequest.outletCode || '')}')" title="Sao chép Outlet Code">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
            <path d="M16 1H4a2 2 0 0 0-2 2v12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
            <rect x="8" y="5" width="13" height="13" rx="2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
        ` : ''}
      </div>
      <div class="ot-first"><span>Định vị:</span><strong id="qcagOutletGpsCell">${hasGps ? `<button type="button" class="qcag-map-btn" onclick="qcagDesktopOpenPickLocation()" title="Xem và sửa vị trí trên bản đồ">Xem map</button>` : `<button type="button" class="qcag-btn-missing-gps" onclick="qcagDesktopOpenPickLocation()" title="Bắt buộc chọn tọa độ GPS để hoàn thành"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z"/><circle cx="12" cy="9" r="2.5"/></svg> Chưa có GPS • Chọn định vị</button>`}</strong></div>
      <div class="ot-second ot-address"><span>Địa chỉ:</span><strong>${escapeHtml(updatedRequest.address || '-')}</strong></div>
      <div class="ot-second ot-phone"><span>Điện thoại:</span><strong>${escapeHtml(updatedRequest.phone || '-')}</strong></div>
    `;
  }

  // 1. Refresh bảng hạng mục (items table)
  const itemsSec = document.getElementById('qcagItemsSection');
  if (itemsSec) {
    const _hasInPlaceItems = (val) => {
      if (!val) return false;
      if (Array.isArray(val)) return val.length > 0;
      if (typeof val === 'string') {
        const t = val.trim();
        return t !== '' && t !== '[]' && t !== 'null';
      }
      return false;
    };
    let itemsToRender = updatedRequest.items;
    if (!_hasInPlaceItems(itemsToRender)) {
      const cached = (typeof _qcagDesktopFullRequestCache !== 'undefined') ? _qcagDesktopFullRequestCache[updatedRequest.__backendId || _qcagDesktopCurrentId] : null;
      if (cached && _hasInPlaceItems(cached.items)) {
        itemsToRender = cached.items;
      } else if (typeof currentDetailRequest !== 'undefined' && currentDetailRequest && _hasInPlaceItems(currentDetailRequest.items)) {
        itemsToRender = currentDetailRequest.items;
      }
    }
    const items = qcagDesktopParseJson(itemsToRender, []);
    const canManageItems = qcagDesktopCanEditItems(updatedRequest);
    itemsSec.innerHTML = qcagDesktopBuildItemsHtml(items, canManageItems, updatedRequest);

    // Nếu cả updatedRequest lẫn cache đều chưa có items, tự động fetch full items từ backend
    const isWarranty = typeof qcagDesktopGetRequestType === 'function' && qcagDesktopGetRequestType(updatedRequest) === 'warranty';
    if (!isWarranty && !_hasInPlaceItems(itemsToRender) && updatedRequest.__backendId && typeof qcagDesktopGetFullRequest === 'function') {
      qcagDesktopGetFullRequest(updatedRequest.__backendId, true).then(full => {
        if (full && _hasInPlaceItems(full.items) && _qcagDesktopCurrentId === updatedRequest.__backendId) {
          const fullItems = qcagDesktopParseJson(full.items, []);
          itemsSec.innerHTML = qcagDesktopBuildItemsHtml(fullItems, qcagDesktopCanEditItems(full), full);
        }
      }).catch(() => { });
    }
  }

  // 2. Refresh comment timeline & badge
  const timeline = document.getElementById('qcagCommentTimeline');
  const comments = qcagDesktopParseJson(updatedRequest.comments, []);
  if (timeline) {
    timeline.innerHTML = comments.length > 0
      ? comments.map((c, idx) => qcagDesktopCommentHtml(c, comments, idx)).join('')
      : '<div class="qcag-detail-muted">Chưa có bình luận</div>';
    setTimeout(() => { if (timeline) timeline.scrollTop = timeline.scrollHeight; }, 30);
  }

  const expandTab = document.getElementById('qcagExpandCommentsTab');
  if (expandTab) {
    expandTab.innerHTML = `
      ${comments.length > 0 ? `<span class="qcag-comments-count-badge">${comments.length}</span>` : ''}
      <span class="qcag-expand-comments-tab-label">Bình luận ▸</span>
    `;
  }

  // 3. Refresh MQ preview + complete button
  qcagDesktopRefreshMQInPlace(updatedRequest);

  // 3b. Refresh status images (ảnh hiện trạng) in-place
  if (updatedRequest && updatedRequest.statusImages) {
    qcagDesktopRefreshStatusThumbnails(updatedRequest.statusImages);
  }

  // 4. Refresh old designs section for this outlet
  if (updatedRequest.__backendId) {
    qcagDesktopRefreshOldDesignSection(updatedRequest.__backendId);
  }

  // 4b. Refresh delete request banner in-place
  const detailLeft = document.querySelector('#qcagDesktopDetail .qcag-detail-left');
  if (detailLeft) {
    const existingBanner = detailLeft.querySelector('.qcag-delete-alert-banner');
    if (updatedRequest.deleteRequested) {
      const bannerHtml = qcagDesktopBuildDeleteRequestBannerHtml(updatedRequest);
      if (existingBanner) {
        existingBanner.outerHTML = bannerHtml;
      } else {
        detailLeft.insertAdjacentHTML('afterbegin', bannerHtml);
      }
    } else if (existingBanner) {
      existingBanner.remove();
    }
  }

  // 5. Refresh header status badge & sidebar request list
  const newBadge = qcagDesktopStatusBadge(updatedRequest);
  const detailBadgeEl = document.querySelector('#qcagDesktopDetail .qcag-detail-title-row .qcag-status-badge');
  if (detailBadgeEl && newBadge) {
    detailBadgeEl.className = `qcag-status-badge ${newBadge.cls}`;
    detailBadgeEl.textContent = newBadge.label;
  }
  renderQCAGDesktopList();
}

// ── Check if request was created directly from App 1 Quotation ─────────
function qcagIsCreatedFromApp1(req) {
  if (!req) return false;
  const c = String(req.content || '').toLowerCase();
  const src = String(req.source || req.created_from || '').toLowerCase();
  if (src === 'app1' || src === 'po_tay' || src === 'quotation') return true;
  if (c.includes('báo giá app 1') || c.includes('tao truc tiep tu bao gia') || c.includes('tạo trực tiếp từ báo giá')) return true;
  return false;
}

// ── Check All Completion Conditions ──────────────────────────────────
function qcagCheckCompletionConditions(req) {
  if (!req) return { canComplete: false, missing: [], isApp1: false, isMenuWall: false, isSurveySizeIncomplete: false };

  const isApp1 = qcagIsCreatedFromApp1(req);
  const isMenuWall = typeof qcagIsMenuWallRequest === 'function' && qcagIsMenuWallRequest(req);
  const isPendingEdit = typeof qcagDesktopIsPendingEditRequest === 'function' && qcagDesktopIsPendingEditRequest(req);
  const isWarranty = qcagDesktopGetRequestType(req) === 'warranty';
  const missing = [];

  // 1. MQ thiết kế (hoặc ảnh nghiệm thu đối với bảo hành)
  if (isWarranty) {
    const acceptImgs = qcagDesktopPrepareRenderImageList(qcagDesktopParseJson(req.acceptanceImages, []));
    if (acceptImgs.length === 0) {
      missing.push('MQ thiết kế');
    }
  } else {
    const designImgs = qcagDesktopPrepareRenderImageList(qcagDesktopParseJson(req.designImages, []));
    if (designImgs.length === 0) {
      missing.push('MQ thiết kế');
    } else if (isPendingEdit) {
      // Yêu cầu đang chờ chỉnh sửa: Bắt buộc phải upload bản vẽ MQ mới thay thế (_mqReplacedDuringEdit === true) mới cho phép bấm "Đã chỉnh sửa"
      const hasNewMq = Boolean(req._mqReplacedDuringEdit);
      if (!hasNewMq) {
        missing.push('bản vẽ MQ mới thay thế (vui lòng upload bản vẽ đã sửa)');
      }
    }
  }

  // 2. Với request tạo từ App 1: Bắt buộc chọn định vị GPS và upload hiện trạng
  // ĐẶC BIỆT LƯU Ý: Dự án Menu Wall (tạo trực tiếp từ Báo giá App 1) hoặc khi đơn đang ở luồng chỉnh sửa (isPendingEdit)
  // TUYỆT ĐỐI KHÔNG bắt buộc ảnh hiện trạng Outlet và định vị GPS!
  if (isApp1 && !isMenuWall && !isPendingEdit) {
    const lat = parseFloat(req.outletLat);
    const lng = parseFloat(req.outletLng);
    const hasGps = !isNaN(lat) && !isNaN(lng) && lat !== 0 && lng !== 0;
    if (!hasGps) {
      missing.push('Định vị GPS của Outlet');
    }

    const statusImgs = qcagDesktopPrepareRenderImageList(qcagDesktopParseJson(req.statusImages, []));
    if (statusImgs.length === 0) {
      missing.push('Ảnh hiện trạng Outlet (tối thiểu 1 ảnh)');
    }
  }

  // 3. Kích thước khảo sát (Menu Wall không có khảo sát thực địa)
  const isSurveySizeIncomplete = !isMenuWall && typeof qcagDesktopIsSurveySizeIncomplete === 'function' && qcagDesktopIsSurveySizeIncomplete(req);
  if (isSurveySizeIncomplete) {
    missing.push('Kích thước khảo sát của hạng mục');
  }

  return {
    canComplete: missing.length === 0,
    missing,
    isApp1,
    isMenuWall,
    isSurveySizeIncomplete
  };
}

// ── In-place MQ section refresh (no scroll jump) ─────────────────────
function qcagDesktopRefreshMQInPlace(updatedRequest) {
  if (!updatedRequest) return;
  const _isWarrantyRefresh = String(updatedRequest.type || '').toLowerCase() === 'warranty';
  const designImgs = _isWarrantyRefresh
    ? qcagDesktopPrepareRenderImageList(qcagDesktopParseJson(updatedRequest.acceptanceImages, []))
    : qcagDesktopPrepareRenderImageList(qcagDesktopParseJson(updatedRequest.designImages, []));

  // Update filename title in-place
  const filenameEl = document.getElementById('qcagMQFilenameTitle');
  if (filenameEl) {
    if (!_isWarrantyRefresh && updatedRequest.designFilename) {
      const cleanName = updatedRequest.designFilename.replace(/\.[^/.]+$/, "");
      filenameEl.textContent = `(${cleanName})`;
    } else {
      filenameEl.textContent = '';
    }
  }

  // Rebuild thumb grid in-place
  const previewEl = document.getElementById('qcagMQPreview');
  if (previewEl) {
    if (_isWarrantyRefresh) {
      previewEl.innerHTML = designImgs.length > 0
        ? designImgs.map((img, i) => `
          <div class="qcag-thumb-item">
            <img src="${img}" onclick="showImageFull(this.src,false)" title="Xem ảnh kích thước lớn">
            <button type="button" class="qcag-thumb-remove" onclick="event.stopPropagation(); event.preventDefault(); qcagDesktopRemoveAcceptanceImage(${i})" title="Xóa ảnh nghiệm thu">✕</button>
          </div>`).join('')
        : '<div class="qcag-detail-muted">Chưa có ảnh nghiệm thu</div>';
    } else {
      // Vị trí MQ thiết kế QCAG: CHỈ XUẤT HIỆN DUY NHẤT 1 ẢNH!
      const singleMq = designImgs.length > 0 ? designImgs[designImgs.length - 1] : null;
      const isPendingEdit = qcagDesktopIsPendingEditRequest(updatedRequest);
      const isOldReferencedMq = isPendingEdit && !updatedRequest._mqReplacedDuringEdit;
      const reqStatus = String(updatedRequest.status || '').toLowerCase();
      const hasQuote = Boolean(updatedRequest.quoteCode || updatedRequest.quote_code || (updatedRequest.bridge && (updatedRequest.bridge.quote_code || updatedRequest.bridge.quoteCode)));
      const isDone = (reqStatus === 'done' || reqStatus === 'processed' || reqStatus === 'quoted' || reqStatus === 'completed' || hasQuote) && !isPendingEdit;
      const canRemove = !isOldReferencedMq && !isDone;

      previewEl.innerHTML = singleMq
        ? `<div class="qcag-thumb-item mq-thumb-editing-wrap">
            <img src="${singleMq}" class="${isOldReferencedMq ? 'mq-img-editing' : ''}" onclick="showImageFull(this.src,false)" title="${isOldReferencedMq ? 'Đang chỉnh sửa - Bấm để xem ảnh tham chiếu' : 'Xem ảnh kích thước lớn'}">
            ${isOldReferencedMq ? `<span class="mq-editing-badge-overlay"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>Đang chỉnh sửa</span>` : ''}
            ${canRemove ? `<button type="button" class="qcag-thumb-remove" onclick="event.stopPropagation(); event.preventDefault(); qcagDesktopRemoveDesignImage(0)" title="${isPendingEdit && updatedRequest._mqReplacedDuringEdit ? 'Hủy ảnh mới, khôi phục ảnh cũ' : 'Xóa ảnh MQ này'}">✕</button>` : ''}
          </div>`
        : '<div class="qcag-detail-muted">Chưa có MQ</div>';
    }
  }

  // Check completion conditions & update Button state
  const cond = qcagCheckCompletionConditions(updatedRequest);
  const completeBtn = document.querySelector('.qcag-complete-btn');

  if (completeBtn) {
    const isPendingEdit = qcagDesktopIsPendingEditRequest(updatedRequest);
    const reqStatus = String(updatedRequest.status || '').toLowerCase();
    const hasQuote = Boolean(updatedRequest.quoteCode || updatedRequest.quote_code || (updatedRequest.bridge && (updatedRequest.bridge.quote_code || updatedRequest.bridge.quoteCode)));
    const isDone = (reqStatus === 'done' || reqStatus === 'processed' || reqStatus === 'quoted' || reqStatus === 'completed' || hasQuote) && !isPendingEdit;

    if (isDone) {
      completeBtn.textContent = 'Đã hoàn thành';
      completeBtn.disabled = true;
      completeBtn.classList.add('qcag-complete-btn--disabled');
      completeBtn.classList.remove('qcag-btn-waiting-survey');
      completeBtn.title = 'Yêu cầu này đã được hoàn thành';
    } else if (cond.isSurveySizeIncomplete) {
      // Gộp trực tiếp cảnh báo vào button block: Chờ Khảo Sát
      completeBtn.textContent = 'Chờ Khảo Sát';
      completeBtn.disabled = true;
      completeBtn.classList.add('qcag-complete-btn--disabled', 'qcag-btn-waiting-survey');
      completeBtn.title = 'Vui lòng xác nhận kích thước khảo sát trước khi hoàn thành';
    } else {
      completeBtn.classList.remove('qcag-btn-waiting-survey');
      const label = isPendingEdit
        ? 'Đã chỉnh sửa'
        : ((reqStatus === 'done' || reqStatus === 'processed' || reqStatus === 'quoted' || reqStatus === 'completed') ? 'Cập nhật MQ' : 'Hoàn thành');
      completeBtn.textContent = label;
      if (cond.canComplete) {
        completeBtn.disabled = false;
        completeBtn.classList.remove('qcag-complete-btn--disabled');
        completeBtn.removeAttribute('title');
      } else {
        completeBtn.disabled = true;
        completeBtn.classList.add('qcag-complete-btn--disabled');
        completeBtn.title = isPendingEdit
          ? 'Vui lòng upload MQ thiết kế trước khi xác nhận đã chỉnh sửa'
          : 'Vui lòng upload MQ thiết kế trước khi hoàn thành';
      }
    }
  }

  // Dọn sạch hoàn toàn các badge / alert rườm rà
  const headerSurveyEl = document.getElementById('qcagHeaderSurveyWarn');
  if (headerSurveyEl) headerSurveyEl.remove();
  const alertEl = document.getElementById('qcagCompletionAlert');
  if (alertEl) alertEl.remove();
  const oldWarn = document.querySelector('.qcag-survey-warning');
  if (oldWarn) oldWarn.remove();

  // Refresh creator and last editor info in-place inside .qcag-mq-footer-left
  if (!_isWarrantyRefresh) {
    const creatorEl = document.querySelector('.qcag-mq-created');
    const editedEl = document.querySelector('.qcag-mq-edited');
    const createdBy = updatedRequest.designCreatedBy || '';
    const createdAt = updatedRequest.designCreatedAt || '';
    const lastEditedBy = updatedRequest.designLastEditedBy || '';
    const lastEditedAt = updatedRequest.designLastEditedAt || '';

    const displayCreator = createdBy || lastEditedBy || '';
    const displayCreatorTime = createdBy ? createdAt : (lastEditedAt || '');

    let showEdited = false;
    if (lastEditedBy) {
      if (createdBy) {
        try {
          const ca = createdAt ? new Date(createdAt).getTime() : 0;
          const la = lastEditedAt ? new Date(lastEditedAt).getTime() : 0;
          if (lastEditedBy !== createdBy || la > ca) showEdited = true;
        } catch (e) { if (lastEditedBy !== createdBy) showEdited = true; }
      } else {
        showEdited = false;
      }
    }

    if (creatorEl) {
      creatorEl.className = displayCreator ? 'qcag-mq-created' : 'qcag-mq-created qcag-mq-empty';
      creatorEl.textContent = displayCreator
        ? `Thiết Kế: ${displayCreator}${displayCreatorTime ? ' • ' + new Date(displayCreatorTime).toLocaleString('vi-VN') : ''}`
        : 'Thiết Kế: Chưa có người thiết kế';
    }
    if (editedEl) {
      editedEl.className = showEdited ? 'qcag-mq-edited' : 'qcag-mq-edited qcag-mq-empty';
      editedEl.textContent = showEdited
        ? `Chỉnh sửa: ${lastEditedBy}${lastEditedAt ? ' • ' + new Date(lastEditedAt).toLocaleString('vi-VN') : ''}`
        : 'Chỉnh sửa: chưa có chỉnh sửa nào';
    }
  }

  // Update single item badge in list if present, without destroying the whole DOM list!
  const listEl = document.getElementById('qcagDesktopRequestList');
  if (listEl) {
    const reqId = updatedRequest.__backendId || updatedRequest.id || updatedRequest.tkCode;
    const cardEl = listEl.querySelector(`[data-req-id="${reqId}"]`);
    if (cardEl) {
      const isTaskMode = !!((typeof _qcagCurrentTaskOrder !== 'undefined' && _qcagCurrentTaskOrder) || (typeof window !== 'undefined' && window._qcagCurrentTaskOrder));
      if (isTaskMode) {
        // Trong Task Mode: TUYỆT ĐỐI KHÔNG ghi đè displayBadge ("Hoàn thành") lên thẻ task card!
        // Cập nhật lại Sale Approval badge theo đúng trạng thái duyệt thực tế
        const saleBadgeEl = cardEl.querySelector('.qcag-sale-appr-badge');
        if (saleBadgeEl) {
          const saleApprFn = (typeof qcagGetSaleProductionApprovalStatus === 'function')
            ? qcagGetSaleProductionApprovalStatus
            : ((typeof window !== 'undefined' && typeof window.qcagGetSaleProductionApprovalStatus === 'function')
              ? window.qcagGetSaleProductionApprovalStatus
              : null);
          if (saleApprFn) {
            const saleAppr = saleApprFn(updatedRequest);
            saleBadgeEl.className = `qcag-status-badge qcag-sale-appr-badge ${saleAppr.cls}`;
            saleBadgeEl.textContent = saleAppr.label;
          }
        }
      } else {
        // Ngoài Task Mode (danh sách khảo sát thông thường): cập nhật displayBadge
        const badgeContainer = cardEl.querySelector('.qcag-status-badge:not(.qcag-sale-appr-badge):not(.badge-del-pending)');
        if (badgeContainer) {
          const displayBadge = qcagDesktopGetDisplayBadge(updatedRequest);
          badgeContainer.className = `qcag-status-badge ${displayBadge.cls}`;
          badgeContainer.textContent = displayBadge.label;
          const wrap = badgeContainer.parentElement;
          if (wrap) {
            const existingDot = wrap.querySelector('.qcag-edit-req-dot');
            if (displayBadge.hasEditDot && !existingDot) {
              const dot = document.createElement('span');
              dot.className = 'qcag-edit-req-dot';
              dot.style.cssText = 'display:inline-block;width:8px;height:8px;border-radius:9999px;background-color:#f97316;flex-shrink:0;';
              dot.title = 'Có yêu cầu chỉnh sửa từ Sale';
              badgeContainer.insertAdjacentElement('beforebegin', dot);
            } else if (!displayBadge.hasEditDot && existingDot) {
              existingDot.remove();
            }
          }
          // Khi chuyển sang Hoàn thành -> gỡ ngay tag chờ/SỬA và nút xóa trên thẻ danh sách bên trái
          if (displayBadge.cls === 'done') {
            cardEl.querySelectorAll('.qcag-wait-badge, .qcag-delete-btn').forEach(el => el.remove());
          }
        }
      }
    }
  }
}

function qcagDesktopSyncReadStatus(request) {
  if (!request || !currentSession) return;
  const me = `qcag:${currentSession.phone || 'unknown'}`;
  const comments = qcagDesktopParseJson(request.comments, []);
  let changed = false;

  const nextComments = comments.map(c => {
    const role = String(c.authorRole || '').toLowerCase();
    if (role === 'qcag') return c;
    const readBy = Array.isArray(c.readBy) ? c.readBy.slice() : [];
    if (!readBy.includes(me)) {
      readBy.push(me);
      changed = true;
      return { ...c, readBy };
    }
    return c;
  });

  if (!changed) return;
  const commentsJson = JSON.stringify(nextComments);
  request.comments = commentsJson;
  const reqId = request.__backendId || request.id || request.tkCode;
  if (reqId && _qcagDesktopFullRequestCache[reqId]) {
    _qcagDesktopFullRequestCache[reqId].comments = commentsJson;
  }
  if (currentDetailRequest && (currentDetailRequest.__backendId === reqId || currentDetailRequest.id === reqId)) {
    currentDetailRequest.comments = commentsJson;
  }
}

function qcagGetCommentAuthorInfo(comment, currentRequest) {
  let isQCAG = false;
  const role = String((comment && (comment.authorRole || comment.role)) || '').toLowerCase();
  const rawAuthor = String((comment && (comment.authorName || comment.author)) || '').trim();
  const text = String((comment && comment.text) || '');
  const cType = String((comment && (comment.commentType || comment.noteType)) || '').toLowerCase();

  const isSystem = (
    cType === 'system' ||
    role === 'system' ||
    rawAuthor.toLowerCase().includes('hệ thống') ||
    text.startsWith('[HỆ THỐNG]') ||
    text.startsWith('Hệ thống:')
  );

  if (isSystem) {
    return {
      name: 'Hệ Thống',
      roleTag: 'Tự động',
      roleCls: 'role-system',
      isQCAG: false,
      isSystem: true
    };
  }

  const authorLower = rawAuthor.toLowerCase();

  // 1. Lấy thông tin Sale phụ trách request này để đối soát
  let reqSaleName = '';
  let reqSaleCode = '';
  let reqSalePhone = '';
  if (currentRequest) {
    const reqObj = (() => {
      try {
        return typeof currentRequest.requester === 'string'
          ? JSON.parse(currentRequest.requester || '{}')
          : (currentRequest.requester || {});
      } catch (_) { return {}; }
    })();
    reqSaleName = String(reqObj.saleName || reqObj.name || currentRequest.createdByName || '').toLowerCase().trim();
    reqSaleCode = String(reqObj.saleCode || '').toLowerCase().trim();
    reqSalePhone = String(reqObj.phone || '').toLowerCase().trim();
  }

  // 2. Danh sách nhân sự nội bộ QCAG chính thức (Bao gồm Trần Huỳnh Phong, Thái, Hiển, Mến, Linh, Thảo,...)
  const isKnownQcagMember = (
    authorLower === 'phong' ||
    authorLower.includes('phong') ||
    authorLower.includes('trần huỳnh phong') ||
    authorLower.includes('đoàn minh thái') ||
    authorLower.includes('đòan minh thái') ||
    authorLower.includes('thanh hiển') ||
    authorLower.includes('nguyễn thanh hiển') ||
    authorLower.includes('võ thị mến') ||
    authorLower.includes('mến') ||
    authorLower.includes('mỹ linh') ||
    authorLower.includes('thảo võ') ||
    authorLower === 'thảo' ||
    authorLower.includes('qcag') ||
    authorLower.includes('designer') ||
    authorLower.includes('thiết kế')
  );

  let currentDesignerName = '';
  if (currentRequest) {
    currentDesignerName = String(currentRequest.designCreatedBy || currentRequest.designLastEditedBy || '').toLowerCase().trim();
  }

  // 3. Quy chuẩn phân định danh tính QCAG vs Sale Heineken:
  // - Nếu tên tác giả trùng với Sale của request này -> 100% LÀ SALE HEINEKEN
  // - Nếu role truyền vào là sale/heineken/sales -> 100% LÀ SALE HEINEKEN
  // - Nếu thuộc danh sách nhân sự nội bộ QCAG (Phong, Thái, Hiển, Mến, Linh, Thảo,...) -> 100% LÀ QCAG
  // - Nếu tác giả là designer được giao cho request này -> 100% LÀ QCAG
  // - Nếu là thông báo hoàn tất sửa (edit-resolved) -> 100% LÀ QCAG
  // - MỌI TRƯỜNG HỢP CÒN LẠI: MẶC ĐỊNH AN TOÀN TUYỆT ĐỐI LÀ SALE HEINEKEN
  if (reqSaleName && (authorLower === reqSaleName || authorLower.includes(reqSaleName) || reqSaleName.includes(authorLower))) {
    isQCAG = false;
  } else if (reqSaleCode && authorLower === reqSaleCode) {
    isQCAG = false;
  } else if (reqSalePhone && authorLower === reqSalePhone) {
    isQCAG = false;
  } else if (role === 'sale' || role === 'heineken' || role === 'sales') {
    isQCAG = false;
  } else if (isKnownQcagMember) {
    isQCAG = true;
  } else if (currentDesignerName && authorLower.includes(currentDesignerName)) {
    isQCAG = true;
  } else if (cType === 'edit-resolved' || /QCAG\s+(đã\s+)?chỉnh\s+sửa\s+xong/i.test(text)) {
    isQCAG = true;
  } else {
    // Mặc định an toàn tuyệt đối là Sale Heineken
    isQCAG = false;
  }

  let displayName = rawAuthor;
  if (!displayName || displayName === 'QCAG' || displayName === 'Sale Heineken' || displayName === 'Người dùng' || displayName === 'heineken' || displayName === 'unknown') {
    if (isQCAG) {
      displayName = 'QCAG Thiết Kế';
    } else if (reqSaleName) {
      displayName = String(reqSaleName).toUpperCase();
    } else {
      displayName = 'Sale Heineken';
    }
  }

  return {
    name: displayName,
    roleTag: isQCAG ? 'QCAG Thiết Kế' : 'Sale Heineken',
    roleCls: isQCAG ? 'role-qcag' : 'role-sale',
    isQCAG: isQCAG,
    isSystem: false
  };
}

function qcagFormatCommentDateTime(dateObj) {
  try {
    const d = new Date(dateObj);
    if (isNaN(d.getTime())) return '';
    const h = String(d.getHours()).padStart(2, '0');
    const m = String(d.getMinutes()).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    const y = d.getFullYear();
    return `${h}:${m} ${day}/${mo}/${y}`;
  } catch (_) { return ''; }
}

function qcagFormatSystemCommentText(rawText) {
  if (!rawText) return '';
  const text = String(rawText).trim();
  // Trường hợp: QCAG (...) sửa hạng mục #X — Chiều ngang: ...; Chiều cao: ...
  const dashMatch = text.match(/^(.*?sửa hạng mục\s*#?\d*.*?)\s*[—–-]\s*(.*)$/i);
  if (dashMatch) {
    const lead = dashMatch[1].trim();
    const rest = dashMatch[2].trim();
    const items = rest.split(';').map(s => s.trim()).filter(Boolean);
    if (items.length > 0) {
      return `
        <div class="qcag-sys-lead">${escapeHtml(lead)}:</div>
        <div class="qcag-sys-bullet-list">
          ${items.map(it => `<div class="qcag-sys-bullet-row"><span class="qcag-sys-bullet">•</span><span class="qcag-sys-bullet-text">${escapeHtml(it)}</span></div>`).join('')}
        </div>
      `;
    }
  }

  // Trường hợp chuỗi có chứa dấu chấm phẩy phân tách nhiều nội dung
  if (text.includes(';') && (text.toLowerCase().includes('hạng mục') || text.toLowerCase().includes('sửa'))) {
    const items = text.split(';').map(s => s.trim()).filter(Boolean);
    if (items.length > 1) {
      return `
        <div class="qcag-sys-bullet-list">
          ${items.map(it => `<div class="qcag-sys-bullet-row"><span class="qcag-sys-bullet">•</span><span class="qcag-sys-bullet-text">${escapeHtml(it)}</span></div>`).join('')}
        </div>
      `;
    }
  }

  return escapeHtml(text);
}

function qcagDesktopCommentHtml(comment, allComments, commentIndex) {
  const reqObj = (typeof currentDetailRequest !== 'undefined') ? currentDetailRequest : null;
  const { name, roleTag, roleCls, isQCAG, isSystem } = qcagGetCommentAuthorInfo(comment, reqObj);
  const dateTimeStr = qcagFormatCommentDateTime(comment.createdAt);
  const images = qcagDesktopPrepareRenderImageList(Array.isArray(comment.images) ? comment.images : []);
  const readBy = Array.isArray(comment.readBy) ? comment.readBy : [];
  const readText = isQCAG ? (readBy.length > 0 ? 'Đã đọc' : 'Chưa đọc') : '';
  const commentText = String((comment && comment.text) || '').trim();
  const cType = String((comment && comment.commentType) || '').toLowerCase();

  // 1. Thẻ Thông Báo Hệ Thống (Ghi dọc xuống, mỗi hạng mục sửa là 1 gạch đầu dòng)
  if (isSystem || roleCls === 'role-system') {
    let sysText = commentText.replace(/^\[HỆ THỐNG\]\s*/i, '').replace(/^Hệ thống:\s*/i, '').trim();
    const formattedSysHtml = qcagFormatSystemCommentText(sysText);
    return `
      <div class="qcag-chat-system-row">
        <div class="qcag-chat-system-card">
          <div class="qcag-sys-head">
            <div class="qcag-sys-badge-wrap">
              <svg class="qcag-sys-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>
              <span class="qcag-sys-badge">Hệ Thống</span>
            </div>
            <span class="qcag-sys-time">${escapeHtml(dateTimeStr)}</span>
          </div>
          <div class="qcag-sys-text">${formattedSysHtml}</div>
        </div>
      </div>
    `;
  }

  // Tự động phân loại chính xác Yêu Cầu Chỉnh Sửa vs Đã Chỉnh Sửa Xong
  const isEditResolved = isQCAG && (cType === 'edit-resolved' || /QCAG\s+(đã\s+)?chỉnh\s+sửa\s+xong/i.test(commentText));
  const isEditRequest = (!isSystem && (cType === 'edit-request' || /^yêu\s+cầu\s+chỉnh\s+sửa/i.test(commentText)));

  // 2. Thẻ Yêu Cầu Sửa
  if (isEditRequest) {
    const catsArr = Array.isArray(comment.editCategories) ? comment.editCategories : [];
    let displayText = commentText;
    displayText = displayText.replace(/^Yêu\s+cầu\s+chỉnh\s+sửa\s+được\s+gửi\s+từ\s+[^\n\r]+[\n\r]*/i, '').trim();
    if (displayText.startsWith('Yêu cầu chỉnh sửa: ')) {
      displayText = displayText.slice('Yêu cầu chỉnh sửa: '.length).trim();
    } else if (displayText === 'Yêu cầu chỉnh sửa') {
      displayText = '';
    }
    const displayTextStr = escapeHtml(displayText);
    const catsHtml = catsArr.length > 0 ? `<div class="qcag-chat-edit-cats">${catsArr.map(ct => `<span class="qcag-chat-cat-tag">${escapeHtml(ct)}</span>`).join('')}</div>` : '';
    const imagesHtml = images.length > 0
      ? `<div class="qcag-chat-images-grid">${images.map(img => `<img src="${img}" alt="đính kèm" onclick="showImageFull(this.src,false)">`).join('')}</div>`
      : '';

    const editLabelText = isQCAG ? 'QCAG yêu cầu sửa' : 'Sale yêu cầu sửa';
    const rowSideCls = isQCAG ? 'is-mine' : 'is-other';

    return `
      <div class="qcag-chat-msg-row ${rowSideCls} is-edit-request">
        <div class="qcag-chat-bubble edit-request-card">
          <div class="qcag-chat-bubble-top">
            <span class="qcag-chat-author-name">${escapeHtml(name)}</span>
            <span class="qcag-chat-role-tag ${roleCls}">${escapeHtml(roleTag)}</span>
          </div>
          ${catsHtml}
          ${displayTextStr ? `<div class="qcag-chat-text">${displayTextStr}</div>` : ''}
          ${imagesHtml}
          <div class="qcag-chat-bubble-footer is-split">
            <div class="qcag-chat-footer-status is-edit-request" title="${escapeHtml(editLabelText)}">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>
              <span>${escapeHtml(editLabelText)}</span>
            </div>
            <div class="qcag-chat-footer-right">
              <span class="qcag-chat-bubble-time">${escapeHtml(dateTimeStr)}</span>
              ${readText ? `<span class="qcag-chat-read-status">${escapeHtml(readText)}</span>` : ''}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  // 3. Thẻ Đã Chỉnh Sửa Xong (Icon dấu tích xanh ngang với dòng thời gian, canh trái - không banner to)
  if (isEditResolved) {
    const resolvedText = escapeHtml(commentText || 'QCAG đã chỉnh sửa xong theo yêu cầu của Sale Heineken.');
    return `
      <div class="qcag-chat-msg-row is-mine is-edit-resolved">
        <div class="qcag-chat-bubble edit-resolved-card">
          <div class="qcag-chat-bubble-top">
            <span class="qcag-chat-author-name">${escapeHtml(name)}</span>
            <span class="qcag-chat-role-tag role-qcag">QCAG Thiết Kế</span>
          </div>
          <div class="qcag-chat-text">${resolvedText}</div>
          ${images.length > 0 ? `
            <div class="qcag-chat-images-grid">
              ${images.map(img => `<img src="${img}" alt="đính kèm" onclick="showImageFull(this.src,false)">`).join('')}
            </div>
          ` : ''}
          <div class="qcag-chat-bubble-footer is-split">
            <div class="qcag-chat-footer-status is-edit-resolved" title="Đã hoàn tất chỉnh sửa">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
              <span>Đã chỉnh sửa</span>
            </div>
            <div class="qcag-chat-footer-right">
              <span class="qcag-chat-bubble-time">${escapeHtml(dateTimeStr)}</span>
              ${readText ? `<span class="qcag-chat-read-status">${escapeHtml(readText)}</span>` : ''}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  // 4. Thẻ Tin Nhắn Chat Thông Thường
  return `
    <div class="qcag-chat-msg-row ${isQCAG ? 'is-mine' : 'is-other'}">
      <div class="qcag-chat-bubble">
        <div class="qcag-chat-bubble-top">
          <span class="qcag-chat-author-name">${escapeHtml(name)}</span>
          <span class="qcag-chat-role-tag ${roleCls}">${escapeHtml(roleTag)}</span>
        </div>
        <div class="qcag-chat-text">${escapeHtml(commentText)}</div>
        ${images.length > 0 ? `
          <div class="qcag-chat-images-grid">
            ${images.map(img => `<img src="${img}" alt="đính kèm" onclick="showImageFull(this.src,false)">`).join('')}
          </div>
        ` : ''}
        <div class="qcag-chat-bubble-footer">
          <span class="qcag-chat-bubble-time">${escapeHtml(dateTimeStr)}</span>
          ${readText ? `<span class="qcag-chat-read-status">${escapeHtml(readText)}</span>` : ''}
        </div>
      </div>
    </div>
  `;
}

function qcagDesktopIsSurveySizeIncomplete(request) {
  if (!request) return false;
  return qcagHasIncompleteSurveyItems(request);
}

function qcagFormatDim(val) {
  if (val == null || val === '' || val === '-') return '-';
  const num = parseFloat(val);
  if (isNaN(num)) return String(val).trim();
  // Strip trailing zeros: 3.00 -> 3, 3.50 -> 3.5, 3.25 -> 3.25
  return String(parseFloat(num.toFixed(4)));
}
if (typeof window !== 'undefined') window.qcagFormatDim = qcagFormatDim;

function qcagFormatDimensionText(width, height) {
  const wStr = qcagFormatDim(width);
  const hStr = qcagFormatDim(height);
  if (wStr === '-' && hStr === '-') return '-';
  if (wStr === '-') return `${hStr}m`;
  if (hStr === '-') return `${wStr}m`;
  return `${wStr}m x ${hStr}m`;
}
if (typeof window !== 'undefined') window.qcagFormatDimensionText = qcagFormatDimensionText;

function qcagDesktopBuildItemsHtml(items, canManageItems = false, request = null) {
  if (!items.length) return '<div class="qcag-detail-muted">Không có hạng mục</div>';

  const isTaskMode = !!((typeof _qcagCurrentTaskOrder !== 'undefined' && _qcagCurrentTaskOrder) || (typeof window !== 'undefined' && window._qcagCurrentTaskOrder));
  const reqObj = request || (typeof _qcagDesktopFullRequestCache !== 'undefined' ? _qcagDesktopFullRequestCache[_qcagDesktopCurrentId] : null) || (typeof currentDetailRequest !== 'undefined' ? currentDetailRequest : null);
  const reqId = reqObj ? (reqObj.__backendId || reqObj.id || reqObj.tkCode || '') : '';

  let quote = null;
  let quoteItems = [];
  let saved = {};
  if (isTaskMode && reqObj) {
    quote = (typeof qcagGetTaskQuoteForRequest === 'function') ? qcagGetTaskQuoteForRequest(reqObj) : null;
    let rawQItems = (quote && Array.isArray(quote.items)) ? quote.items : ((quote && Array.isArray(quote.quote_items)) ? quote.quote_items : []);
    // CHỈ lấy các hạng mục đủ điều kiện QC hoặc SHOPNAME từ Báo giá
    if (typeof qcagIsSignageProductionItem === 'function') {
      quoteItems = rawQItems.filter(qcagIsSignageProductionItem);
    } else {
      quoteItems = rawQItems;
    }
    saved = (typeof qcagGetTaskChecklistSaved === 'function') ? qcagGetTaskChecklistSaved(reqObj) : {};
  }

  // BẢNG HẠNG MỤC: Hiển thị đầy đủ các hạng mục khảo sát thực tế (bao gồm Bảng hiệu, Hộp đèn, Shopname, Logo và Hạng mục khác)
  const displayItems = Array.isArray(items)
    ? items.filter(it => it && (it.type || it.product_name || it.otherContent || it.action || it.brand))
    : [];

  // Khởi tạo bản đồ khớp 1-1 thông minh giữa Request Items và Quote Items
  const matchMap = (isTaskMode && reqId && typeof qcagMatchSignageItemsWithQuotes === 'function')
    ? qcagMatchSignageItemsWithQuotes(displayItems, quoteItems)
    : new Map();

  return `
    <div class="qcag-items-table">
          <div class="qcag-items-head">
            <div>STT</div><div>Loại bảng hiệu</div><div>Hình thức</div><div>Brand</div><div>Kích thước</div><div>Số trụ</div><div>Yêu cầu</div><div></div>
          </div>
      ${displayItems.map((item, idx) => {
    // Decide type color class for desktop QCAG view
    let typeClass = '';
    let isNoPoles = false;
    try {
      const tt = String(item.type || '').toLowerCase();
      if (tt.includes('rèm') || tt.includes('rem')) {
        typeClass = 'qcag-type-bang';
        isNoPoles = true;
      } else if (tt.includes('mái che') || tt.includes('mai che') || tt.includes('mái hiên') || tt.includes('mai hien')) {
        typeClass = 'qcag-type-maiche';
        isNoPoles = true;
      } else if (tt.includes('bảng')) {
        typeClass = 'qcag-type-bang';
      } else if (tt.includes('hộp đèn') || tt.includes('hộp') || tt.includes('hop')) {
        typeClass = 'qcag-type-hopden';
      } else if (tt.includes('logo')) {
        typeClass = 'qcag-type-logo';
      } else if (tt.includes('hạng mục khác') || tt === 'khác') {
        typeClass = 'qcag-type-other';
      }
    } catch (e) { typeClass = ''; }
    const isOther = item.type === 'Hạng mục khác' || String(item.type || '').toLowerCase().includes('khác');
    const requestText = isOther ? (item.otherContent || item.other_content || '-') : (item.note || item.notes || '-');
    let size = '-';
    let sizeExtraNote = '';
    let rawW = parseFloat(item.width || 0);
    let rawH = parseFloat(item.height || 0);
    if (item.type !== 'Hạng mục khác') {
      const dims = qcagExtractItemDimensions(item);
      const isNeedsSurvey = qcagItemNeedsSurvey(item, reqObj);

      if (dims.isOldSize) {
        size = 'KT cũ';
      } else if (dims.w > 0 && dims.h > 0) {
        rawW = dims.w;
        rawH = dims.h;
        size = qcagFormatDimensionText(dims.w, dims.h);
        if (dims.isSurveySize) {
          if (canManageItems) {
            size = `${size} <button class="qcag-survey-btn" onclick="qcagOpenSurveySizeModal(${idx})" title="Sửa kích thước khảo sát">\
                <svg class="qcag-survey-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">\
                  <path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1.003 1.003 0 0 0 0-1.42l-2.34-2.34a1.003 1.003 0 0 0-1.42 0l-1.83 1.83 3.75 3.75 1.84-1.82z" fill="currentColor"/>\
                </svg>\
              </button>`;
          }
          sizeExtraNote = '<div class="qcag-survey-size-note">Kích thước khảo sát</div>';
        } else {
          sizeExtraNote = '';
        }
      } else if (isNeedsSurvey) {
        const editBtn = canManageItems ? ` <button class="qcag-survey-btn" onclick="qcagOpenSurveySizeModal(${idx})" title="Nhập số đo khảo sát">\
              <svg class="qcag-survey-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">\
                <path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1.003 1.003 0 0 0 0-1.42l-2.34-2.34a1.003 1.003 0 0 0-1.42 0l-1.83 1.83 3.75 3.75 1.84-1.82z" fill="currentColor"/>\
              </svg>\
            </button>` : '';
        size = `<span class="qcag-survey-badge">Khảo sát</span>${editBtn}`;
      } else {
        size = qcagFormatDimensionText(item.width, item.height);
      }
    }
    const poles = (item.type !== 'Hạng mục khác' && !isNoPoles) ? ((item.poles || 0) + ' trụ') : '-';
    const sizeHtml = typeof size === 'string' ? size : escapeHtml(String(size));
    const actionCell = canManageItems
      ? `<div class="qcag-item-actions-cell"><button class="qcag-item-edit-btn" onclick="qcagDesktopOpenEditItemModal(${idx})" title="Sửa hạng mục"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg></button><button class="qcag-item-delete-btn" onclick="qcagDesktopRemoveItem(${idx})" title="Xóa hạng mục">✕</button></div>`
      : '<div></div>';
    const isBrandChanged = !!(item && (item.brandChangedByQCAG || item.brandChangedByQcag || item.brand_changed_by_qcag));
    const isAdded = !!(item && (item.addedByQCAG || item.addedByQcag || item.added_by_qcag || item.addedByQCAGBy || item.addedByQcagBy || item.added_by_qcag_by));
    const isEdited = !!(item && (item.editedByQCAG || item.editedByQcag || item.edited_by_qcag || item.editedByQCAGBy || item.editedByQcagBy || item.edited_by_qcag_by));

    const brandBadge = isBrandChanged
      ? `<span class="qcag-brand-changed-badge" title="${escapeHtml('Brand được ' + (item.brandChangedBy || item.brand_changed_by || 'QCAG') + ' QCAG đổi theo yêu cầu của sale')}"></span>`
      : '';
    const addedBadgeHtml = isAdded
      ? `<span class="qcag-added-badge" title="${escapeHtml('Hạng mục được thêm bởi ' + (item.addedByQCAGBy || item.addedByQcagBy || item.added_by_qcag_by || 'QCAG') + ' theo yêu cầu chỉnh sửa' + (item.type ? ': ' + item.type : ''))}"></span>`
      : '';
    const editedBadgeHtml = isEdited
      ? `<span class="qcag-edited-badge" title="${escapeHtml('Hạng mục được sửa bởi ' + (item.editedByQCAGBy || item.editedByQcagBy || item.edited_by_qcag_by || 'QCAG') + ((item.editedByQCAGAt || item.editedByQcagAt || item.edited_by_qcag_at) ? ' lúc ' + new Date(item.editedByQCAGAt || item.editedByQcagAt || item.edited_by_qcag_at).toLocaleString('vi-VN') : ''))}"></span>`
      : '';
    let brandClass = 'brand-default';
    try {
      const bb = String(item.brand || '').toLowerCase().trim();
      if (bb.indexOf('heineken') !== -1) brandClass = 'brand-heineken';
      else if (bb.indexOf('tiger') !== -1) brandClass = 'brand-tiger';
      else if (bb.indexOf('bivina') !== -1) brandClass = 'brand-bivina';
      else if (bb.indexOf('bia việt') !== -1 || bb.indexOf('bia viet') !== -1) brandClass = 'brand-biaviet';
      else if (bb.indexOf('larue') !== -1) brandClass = 'brand-larue';
      else if (bb.indexOf('strongbow') !== -1) brandClass = 'brand-strongbow';
      else if (bb.indexOf('shopname') !== -1) brandClass = 'brand-shopname';
    } catch (e) { }

    const badgesHtml = `${brandBadge}${addedBadgeHtml}${editedBadgeHtml}`;

    // ── Task Mode: Chỉ check hạng mục đủ điều kiện QC hoặc SHOPNAME ──
    let typeSubnote = '';
    let actionSubnote = '';
    let brandSubnote = '';
    let sizeSubnote = '';

    const isSignageItem = (typeof qcagIsSignageProductionItem === 'function') ? qcagIsSignageProductionItem(item) : true;

    if (isTaskMode && reqId && isSignageItem && !isOther) {
      const matchedQ = (matchMap && matchMap.has(idx))
        ? matchMap.get(idx)
        : ((typeof qcagFindMatchingQuoteItem === 'function') ? qcagFindMatchingQuoteItem(item, quoteItems) : null);

      if (!matchedQ) {
        typeSubnote = '<div class="qcag-cell-subnote unquoted qcag-cell-subnote--unquoted" title="Hạng mục này chưa có trong Báo giá">✕ Chưa báo giá</div>';
      } else {
        const parsedQ = (typeof qcagParseQuoteItemInfo === 'function')
          ? (matchedQ._parsed || qcagParseQuoteItemInfo(matchedQ))
          : {
            rawFullName: matchedQ.type || matchedQ.product_name || '',
            displayType: matchedQ.type || matchedQ.product_name || '',
            displayAction: matchedQ.action || 'Làm mới',
            normType: (typeof qcagNormalizeSignageType === 'function' ? qcagNormalizeSignageType(matchedQ.type || matchedQ.product_name) : '')
          };

        // Type diff: Tinh gọn nhãn "✕ Lệch BG", tooltip title hiển thị chi tiết tên gốc từ Báo giá
        const reqTypeNorm = (typeof qcagNormalizeSignageType === 'function') ? qcagNormalizeSignageType(item.type) : String(item.type || '').toLowerCase().trim();
        const isTypeMatch = (reqTypeNorm === parsedQ.normType);
        typeSubnote = isTypeMatch
          ? '<div class="qcag-cell-subnote match qcag-cell-subnote--match" title="Đã khớp loại bảng hiệu trong Báo giá">✓ Khớp BG</div>'
          : `<div class="qcag-cell-subnote diff qcag-cell-subnote--diff" title="Báo giá: ${escapeHtml(parsedQ.rawFullName || parsedQ.displayType)}">✕ Lệch BG</div>`;

        // Action diff: Tinh gọn nhãn "✕ Lệch BG", tooltip title hiển thị chi tiết hình thức
        const reqAct = String(item.action || 'Làm mới').toLowerCase().includes('thay') ? 'Thay bạt' : 'Làm mới';
        const qAct = String(parsedQ.displayAction || 'Làm mới').toLowerCase().includes('thay') ? 'Thay bạt' : 'Làm mới';
        const isActMatch = (reqAct === qAct);
        actionSubnote = isActMatch
          ? '<div class="qcag-cell-subnote match qcag-cell-subnote--match" title="Đã khớp hình thức trong Báo giá">✓ Khớp BG</div>'
          : `<div class="qcag-cell-subnote diff qcag-cell-subnote--diff" title="Báo giá hình thức: ${escapeHtml(qAct)}">✕ Lệch BG</div>`;

        // Brand diff: Tinh gọn nhãn "✕ Lệch BG", tooltip title hiển thị brand từ Báo giá
        const qBr = matchedQ.brand || '-';
        const reqBr = item.brand || '-';
        const isBrMatch = String(qBr).toLowerCase().trim() === String(reqBr).toLowerCase().trim();
        brandSubnote = isBrMatch
          ? '<div class="qcag-cell-subnote match qcag-cell-subnote--match" title="Đã khớp brand trong Báo giá">✓ Khớp BG</div>'
          : `<div class="qcag-cell-subnote diff qcag-cell-subnote--diff" title="Báo giá brand: ${escapeHtml(qBr)}">✕ Lệch BG</div>`;

        // Size diff (sai số <= 5cm hoặc so khớp tuyệt đối): Tinh gọn nhãn "✕ Lệch BG"
        const qW = parseFloat(matchedQ.width || matchedQ.w || 0);
        const qH = parseFloat(matchedQ.height || matchedQ.h || 0);
        const isSzMatch = (qW > 0 && qH > 0 && Math.abs(rawW - qW) <= 0.05 && Math.abs(rawH - qH) <= 0.05);
        const qSzStr = (qW > 0 || qH > 0) ? qcagFormatDimensionText(qW, qH) : '-';
        sizeSubnote = isSzMatch
          ? '<div class="qcag-cell-subnote match qcag-cell-subnote--match" title="Đã khớp kích thước trong Báo giá">✓ Khớp BG</div>'
          : `<div class="qcag-cell-subnote diff qcag-cell-subnote--diff" title="Báo giá kích thước: ${escapeHtml(qSzStr)}">✕ Lệch BG</div>`;
      }
    }

    const itemMainName = getItemDisplayName(item, { includeSubType: false });
    const itemSubLabel = typeof getItemSubTypeLabel === 'function' ? getItemSubTypeLabel(item) : '';
    const itemSubHtml = itemSubLabel ? `<div class="text-[11px] font-normal text-slate-500 dark:text-slate-400 leading-tight mt-0.5 whitespace-nowrap truncate" title="${escapeHtml(itemSubLabel)}">${escapeHtml(itemSubLabel)}</div>` : '';

    return `<div class="qcag-items-row">
          <div class="qcag-stt-cell"><div class="qcag-stt-num">${idx + 1}</div><div class="qcag-stt-badges">${badgesHtml}</div></div>
          <div class="qcag-item-type ${typeClass}" style="min-width:0;"><div class="qcag-cell-val">${escapeHtml(itemMainName)}</div>${itemSubHtml}${typeSubnote}</div>
          <div class="qcag-col-action"><div class="qcag-cell-val">${escapeHtml(!isOther ? (item.action || '-') : '-')}</div>${actionSubnote}</div>
          <div class="qcag-col-brand"><div class="qcag-cell-val"><span class="qcag-brand-badge ${isOther ? 'brand-default' : brandClass}">${escapeHtml(!isOther ? (item.brand || '-') : '-')}</span></div>${brandSubnote}</div>
          <div class="qcag-col-size"><div class="qcag-cell-val"><span class="qcag-size-val">${sizeHtml}</span></div>${sizeExtraNote}${sizeSubnote}</div>
          <div class="qcag-col-poles"><div class="qcag-cell-val">${escapeHtml(poles)}</div></div>
          <div class="qcag-col-req"><div class="qcag-cell-val qcag-cell-val--wrap" title="${escapeHtml(requestText)}"><span>${escapeHtml(requestText)}</span></div></div>
          ${actionCell}
        </div>`;
  }).join('')}
      ${(() => {
      // Render các dòng Báo giá dư thừa chưa được ghép cặp (Báo giá nhiều dòng hơn Khảo sát)
      if (!isTaskMode || !reqId || !Array.isArray(quoteItems) || quoteItems.length === 0) return '';
      const matchedQuoteIdxs = new Set();
      if (matchMap && matchMap.size > 0) {
        matchMap.forEach(q => { if (q && typeof q._qIdx !== 'undefined') matchedQuoteIdxs.add(q._qIdx); });
      }
      const unassignedQuotes = quoteItems.filter((q, qIdx) => !matchedQuoteIdxs.has(qIdx) && !matchedQuoteIdxs.has(q._qIdx));
      if (unassignedQuotes.length === 0) return '';

      return unassignedQuotes.map((q, uIdx) => {
        const parsed = (typeof qcagParseQuoteItemInfo === 'function') ? qcagParseQuoteItemInfo(q) : {};
        const qName = parsed.displayType || q.type || q.product_name || q.content || 'Hạng mục Báo giá';
        const qAct = parsed.displayAction || q.action || 'Làm mới';
        const qBr = q.brand || '-';
        const qW = parseFloat(q.width || q.w || 0);
        const qH = parseFloat(q.height || q.h || 0);
        // Định dạng kích thước chuẩn không có .00 (ví dụ 3m x 1m)
        const qSz = (qW > 0 || qH > 0) ? qcagFormatDimensionText(qW, qH) : '-';
        const sttNum = displayItems.length + uIdx + 1;

        // Xác định màu brandClass chuẩn theo App 2
        let qBrandClass = 'brand-default';
        try {
          const bb = String(qBr).toLowerCase().trim();
          if (bb.indexOf('heineken') !== -1) qBrandClass = 'brand-heineken';
          else if (bb.indexOf('tiger') !== -1) qBrandClass = 'brand-tiger';
          else if (bb.indexOf('bivina') !== -1) qBrandClass = 'brand-bivina';
          else if (bb.indexOf('bia việt') !== -1 || bb.indexOf('bia viet') !== -1) qBrandClass = 'brand-biaviet';
          else if (bb.indexOf('larue') !== -1) qBrandClass = 'brand-larue';
          else if (bb.indexOf('strongbow') !== -1) qBrandClass = 'brand-strongbow';
          else if (bb.indexOf('shopname') !== -1) qBrandClass = 'brand-shopname';
        } catch (_) { }

        // Xác định màu loại bảng hiệu theo App 2
        let qTypeClass = '';
        try {
          const tt = String(qName).toLowerCase();
          if (tt.includes('rèm') || tt.includes('rem')) qTypeClass = 'qcag-type-bang';
          else if (tt.includes('mái che') || tt.includes('mai che') || tt.includes('mái hiên') || tt.includes('mai hien')) qTypeClass = 'qcag-type-maiche';
          else if (tt.includes('bảng')) qTypeClass = 'qcag-type-bang';
          else if (tt.includes('hộp đèn') || tt.includes('hộp') || tt.includes('hop')) qTypeClass = 'qcag-type-hopden';
          else if (tt.includes('logo')) qTypeClass = 'qcag-type-logo';
        } catch (_) { }

        return `<div class="qcag-items-row qcag-items-row--unmatched-quote" style="opacity: 0.9; border-left: 3px solid #f59e0b;">
            <div class="qcag-stt-cell"><div class="qcag-stt-num">${sttNum}</div></div>
            <div class="qcag-item-type ${qTypeClass}"><div class="qcag-cell-val font-semibold">${escapeHtml(qName)}</div><div class="qcag-cell-subnote diff" style="background: rgba(245, 158, 11, 0.15); color: #f59e0b;" title="Hạng mục có trong Báo giá nhưng chưa có trong Yêu cầu khảo sát">⚠️ Chưa có trong Khảo sát</div></div>
            <div class="qcag-col-action"><div class="qcag-cell-val">${escapeHtml(qAct)}</div></div>
            <div class="qcag-col-brand"><div class="qcag-cell-val"><span class="qcag-brand-badge ${qBrandClass}">${escapeHtml(qBr)}</span></div></div>
            <div class="qcag-col-size"><div class="qcag-cell-val"><span class="qcag-size-val">${escapeHtml(qSz)}</span></div></div>
            <div class="qcag-col-poles"><div class="qcag-cell-val">-</div></div>
            <div class="qcag-col-req"><div class="qcag-cell-val qcag-cell-val--wrap" style="color: #94a3b8; font-style: italic;">(Hạng mục có trong Báo giá nhưng chưa có trong Yêu cầu khảo sát)</div></div>
            <div class="qcag-col-action-btns"></div>
          </div>`;
      }).join('');
    })()}
    </div>
  `;
}

// Survey size modal utilities
function qcagEnsureSurveyModal() {
  if (document.getElementById('qcagSurveySizeModal')) return;
  const wrap = document.createElement('div');
  wrap.id = 'qcagSurveySizeModal';
  wrap.className = 'qcag-survey-modal hidden';
  wrap.innerHTML = `
    <div class="qcag-survey-backdrop" onclick="qcagCloseSurveySizeModal()"></div>
    <div class="qcag-survey-panel">
      <div class="qcag-survey-header">Nhập kích thước khảo sát</div>
      <div class="qcag-survey-body">
        <label>Chiều ngang (m)<input id="qcagSurveyWidth" type="number" step="0.01" min="0"/></label>
        <label>Chiều cao (m)<input id="qcagSurveyHeight" type="number" step="0.01" min="0"/></label>
      </div>
      <div class="qcag-survey-actions">
        <button onclick="qcagCloseSurveySizeModal()" class="btn">Hủy</button>
        <button onclick="qcagReopenSurveyForItem()" class="btn">Khảo sát lại</button>
        <button onclick="qcagConfirmSurveySize()" class="btn primary">Xác nhận</button>
      </div>
    </div>
  `;
  document.body.appendChild(wrap);
}

let _qcagSurveyEditingIndex = null;
function qcagOpenSurveySizeModal(itemIndex) {
  qcagEnsureSurveyModal();
  _qcagSurveyEditingIndex = itemIndex;
  const wEl = document.getElementById('qcagSurveyWidth');
  const hEl = document.getElementById('qcagSurveyHeight');
  const items = qcagDesktopParseJson(currentDetailRequest.items, []);
  const item = items[itemIndex] || {};
  if (item.surveySize) {
    wEl.value = item.surveySize.width || '';
    hEl.value = item.surveySize.height || '';
  } else {
    wEl.value = '';
    hEl.value = '';
  }
  const modal = document.getElementById('qcagSurveySizeModal');
  if (modal) modal.classList.remove('hidden');
}

function qcagCloseSurveySizeModal() {
  const modal = document.getElementById('qcagSurveySizeModal');
  if (modal) modal.classList.add('hidden');
  _qcagSurveyEditingIndex = null;
}

let _qcagSurveyConfirmInFlight = false;

async function qcagConfirmSurveySize() {
  if (_qcagSurveyConfirmInFlight) return;
  if (_qcagSurveyEditingIndex === null || !currentDetailRequest) return qcagCloseSurveySizeModal();
  const wEl = document.getElementById('qcagSurveyWidth');
  const hEl = document.getElementById('qcagSurveyHeight');
  const w = parseFloat((wEl && wEl.value) || 0);
  const h = parseFloat((hEl && hEl.value) || 0);
  if (!w || !h) {
    showToast('Vui lòng nhập chiều ngang và chiều cao hợp lệ');
    return;
  }

  const items = qcagDesktopParseJson(currentDetailRequest.items, []);
  if (!items[_qcagSurveyEditingIndex]) return qcagCloseSurveySizeModal();
  _qcagSurveyConfirmInFlight = true;
  try {
    const curItem = items[_qcagSurveyEditingIndex];
    curItem.surveySize = { width: w, height: h };
    curItem.survey = true;
    curItem.survey_width = w;
    curItem.survey_height = h;
    curItem.width = w;
    curItem.height = h;

    // Append a system comment recording this confirmation
    const comments = qcagDesktopParseJson(currentDetailRequest.comments, []);
    const now = new Date().toISOString();
    const displayTime = new Date(now).toLocaleString('vi-VN');
    const outletName = currentDetailRequest.outletName || '-';
    const itemType = curItem.type || `hạng mục #${_qcagSurveyEditingIndex + 1}`;
    const autoCommentText = `Outlet ${outletName}: Xác nhận kích thước khảo sát ${itemType} là ${qcagFormatDimensionText(w, h)} vào ${displayTime}.`;
    comments.push({ authorRole: 'system', authorName: 'Hệ thống', text: autoCommentText, createdAt: now });

    const stillNeedsSurvey = items.some(it => qcagItemNeedsSurvey(it, currentDetailRequest));

    const reqBackendId = currentDetailRequest.__backendId || currentDetailRequest.id;
    const inAll = (typeof allRequests !== 'undefined' && Array.isArray(allRequests)) ? allRequests.find(r => r.__backendId === reqBackendId || r.id === reqBackendId || (currentDetailRequest.tkCode && (r.tkCode === currentDetailRequest.tkCode || r.tk_code === currentDetailRequest.tkCode))) : null;
    if (inAll) {
      inAll.items = JSON.stringify(items);
      inAll.hasPendingSurvey = stillNeedsSurvey;
      inAll.has_pending_survey = stillNeedsSurvey;
      if (typeof assignStandardTags === 'function') inAll.standardTags = assignStandardTags(inAll);
    }

    const updated = { ...currentDetailRequest, items: JSON.stringify(items), hasPendingSurvey: stillNeedsSurvey, has_pending_survey: stillNeedsSurvey, comments: JSON.stringify(comments), updatedAt: now };
    if (typeof assignStandardTags === 'function') updated.standardTags = assignStandardTags(updated);
    const ok = await qcagDesktopPersistRequest(updated, 'Đã lưu kích thước khảo sát');
    if (ok) {
      qcagCloseSurveySizeModal();
      // Re-render ngay lập tức bảng hạng mục trên màn hình chi tiết
      const itemsEl = document.getElementById('qcagItemsSection');
      if (itemsEl) {
        itemsEl.innerHTML = qcagDesktopBuildItemsHtml(items, qcagDesktopCanEditItems(updated), updated);
      }
      // Re-render ngay lập tức khung tin nhắn để hiển thị log xác nhận kích thước
      if (typeof qcagDesktopRenderComments === 'function') {
        qcagDesktopRenderComments(comments);
      }
      renderQCAGDesktopList();
      const newBadge = qcagDesktopStatusBadge(updated);
      const detailBadgeEl = document.querySelector('#qcagDesktopDetail .qcag-detail-title-row .qcag-status-badge');
      if (detailBadgeEl && newBadge) {
        detailBadgeEl.className = `qcag-status-badge ${newBadge.cls}`;
        detailBadgeEl.textContent = newBadge.label;
      }
      const dtModal = document.getElementById('requestDetailModal');
      if (dtModal && !dtModal.classList.contains('hidden') && typeof showRequestDetail === 'function') {
        showRequestDetail(currentDetailRequest.__backendId);
      }
    }
  } finally {
    _qcagSurveyConfirmInFlight = false;
  }
}

// Mark the current editing item as needing survey again (remove surveySize)
async function qcagReopenSurveyForItem() {
  if (_qcagSurveyConfirmInFlight) return;
  if (_qcagSurveyEditingIndex === null || !currentDetailRequest) return qcagCloseSurveySizeModal();
  const items = qcagDesktopParseJson(currentDetailRequest.items, []);
  if (!items[_qcagSurveyEditingIndex]) return qcagCloseSurveySizeModal();

  _qcagSurveyConfirmInFlight = true;
  try {
    const curItem = items[_qcagSurveyEditingIndex];
    try { delete curItem.surveySize; } catch (e) { curItem.surveySize = null; }
    curItem.survey = true;
    curItem.survey_width = null;
    curItem.survey_height = null;
    curItem.width = null;
    curItem.height = null;

    // Append a system comment recording this action
    const comments = qcagDesktopParseJson(currentDetailRequest.comments, []);
    const now = new Date().toISOString();
    const displayTime = new Date(now).toLocaleString('vi-VN');
    const outletName = currentDetailRequest.outletName || '-';
    const itemType = curItem.type || `hạng mục #${_qcagSurveyEditingIndex + 1}`;
    const autoCommentText = `Outlet ${outletName}: Đặt lại trạng thái khảo sát cho ${itemType} vào ${displayTime}.`;
    comments.push({ authorRole: 'system', authorName: 'Hệ thống', text: autoCommentText, createdAt: now });

    const reqBackendId = currentDetailRequest.__backendId || currentDetailRequest.id;
    const inAll = (typeof allRequests !== 'undefined' && Array.isArray(allRequests)) ? allRequests.find(r => r.__backendId === reqBackendId || r.id === reqBackendId || (currentDetailRequest.tkCode && (r.tkCode === currentDetailRequest.tkCode || r.tk_code === currentDetailRequest.tkCode))) : null;
    if (inAll) {
      inAll.items = JSON.stringify(items);
      inAll.hasPendingSurvey = true;
      inAll.has_pending_survey = true;
      if (typeof assignStandardTags === 'function') inAll.standardTags = assignStandardTags(inAll);
    }

    const updated = { ...currentDetailRequest, items: JSON.stringify(items), hasPendingSurvey: true, has_pending_survey: true, comments: JSON.stringify(comments), updatedAt: now };
    if (typeof assignStandardTags === 'function') updated.standardTags = assignStandardTags(updated);
    const ok = await qcagDesktopPersistRequest(updated, 'Đã đặt lại trạng thái khảo sát');
    if (ok) {
      qcagCloseSurveySizeModal();
      renderQCAGDesktopList();
      const newBadge = qcagDesktopStatusBadge(updated);
      const detailBadgeEl = document.querySelector('#qcagDesktopDetail .qcag-detail-title-row .qcag-status-badge');
      if (detailBadgeEl && newBadge) {
        detailBadgeEl.className = `qcag-status-badge ${newBadge.cls}`;
        detailBadgeEl.textContent = newBadge.label;
      }
      const dtModal = document.getElementById('requestDetailModal');
      if (dtModal && !dtModal.classList.contains('hidden') && typeof showRequestDetail === 'function') {
        showRequestDetail(currentDetailRequest.__backendId);
      }
    }
  } finally {
    _qcagSurveyConfirmInFlight = false;
  }
}

function qcagToggleComments() {
  _qcagCommentsCollapsed = !_qcagCommentsCollapsed;
  const layout = document.getElementById('qcagDetailLayout');
  const expandTab = document.getElementById('qcagExpandCommentsTab');
  const toggleBtn = document.getElementById('qcagCommentsToggleBtn');
  if (layout) {
    layout.classList.toggle('qcag-chat-collapsed', _qcagCommentsCollapsed);
  }
  if (expandTab) {
    expandTab.style.display = _qcagCommentsCollapsed ? '' : 'none';
  }
  if (!_qcagCommentsCollapsed) {
    setTimeout(() => {
      const timeline = document.getElementById('qcagCommentTimeline');
      if (timeline) timeline.scrollTop = timeline.scrollHeight;
    }, 40);
  }
}

function qcagDesktopAttachCommentPaste() {
  const ta = document.getElementById('qcagCommentInput');
  if (!ta || ta._pasteAttached) return;
  ta._pasteAttached = true;
  ta.addEventListener('paste', (e) => {
    const items = (e.clipboardData || {}).items;
    if (!items) return;
    let hasImage = false;
    for (const item of items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        hasImage = true;
        const file = item.getAsFile();
        if (!file) continue;
        const reader = new FileReader();
        reader.onload = (ev) => {
          _qcagDesktopPendingCommentImages.push(ev.target.result);
          qcagDesktopRenderCommentPreview();
        };
        reader.readAsDataURL(file);
      }
    }
  });

  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      qcagDesktopSendComment();
    }
  });
}

function qcagDesktopComposerInput(textarea) {
  if (!textarea) return;
  textarea.style.height = 'auto';
  textarea.style.height = Math.min(Math.max(textarea.scrollHeight, 36), 110) + 'px';
  const sendBtn = document.getElementById('qcagSendCommentBtn');
  if (sendBtn) {
    const hasContent = textarea.value.trim().length > 0 || (Array.isArray(_qcagDesktopPendingCommentImages) && _qcagDesktopPendingCommentImages.length > 0);
    if (hasContent) {
      sendBtn.classList.add('is-active');
    } else {
      sendBtn.classList.remove('is-active');
    }
  }
}

function qcagDesktopRenderCommentPreview() {
  const wrap = document.getElementById('qcagCommentUploadPreview');
  if (!wrap) return;
  if (_qcagDesktopPendingCommentImages.length === 0) {
    wrap.innerHTML = '';
    wrap.classList.add('hidden');
  } else {
    wrap.classList.remove('hidden');
    wrap.innerHTML = _qcagDesktopPendingCommentImages.map((img, idx) => `
      <div class="qcag-preview-item">
        <img src="${img}">
        <button onclick="qcagDesktopRemovePendingCommentImage(${idx})" type="button">✕</button>
      </div>
    `).join('');
  }
  const ta = document.getElementById('qcagCommentInput');
  qcagDesktopComposerInput(ta);
}

var _qcagDesktopOutletOldDesignCache = {};
var _qcagDesktopOutletOldDesignFetching = {};

function resolveApp2BackendUrl() {
  const defaultBackend = 'https://ks-backend-493469512136.asia-southeast1.run.app';
  if (typeof window !== 'undefined' && (window.API_BASE_URL || (window.__env && window.__env.BACKEND_URL))) {
    const candidate = String(window.API_BASE_URL || window.__env.BACKEND_URL).replace(/\/+$/, '');
    if (candidate && !candidate.includes('-staging')) return candidate;
  }
  return defaultBackend;
}

function extractDesignImagesFromReq(r) {
  if (!r) return [];
  const src = (typeof _qcagDesktopFullRequestCache !== 'undefined' && r.__backendId && _qcagDesktopFullRequestCache[r.__backendId]) || r;
  const raw = src.designImages || src.design_images || src.mqImages || src.mq_images || src.images || src.design || src.quote_image_url || src.qcag_image_url || src.survey_images;
  const parsed = qcagDesktopParseJson(raw, []);
  if (Array.isArray(parsed) && parsed.length > 0) return parsed;
  if (typeof raw === 'string' && raw.trim()) {
    const s = raw.trim();
    if (s.startsWith('http') || s.startsWith('data:image/') || s.startsWith('/')) return [s];
  }
  return [];
}

function isPlaceholderOutletCode(code) {
  if (!code) return true;
  const s = String(code).trim().toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  return !s || s === '-' || s === 'null' || s === 'undefined' || s === 'new outlet' ||
    s.startsWith('chua co') || s.startsWith('khong co') ||
    s.startsWith('temp_') || s.startsWith('out_temp_');
}

function qcagFormatDisplayOutletCode(code) {
  if (isPlaceholderOutletCode(code)) return 'Chưa có code';
  return String(code).trim().toUpperCase();
}

function isCandidatePastDesign(r, currentId, targetOutletCode, targetOutletName, currentReq = null) {
  if (!r) return false;
  const reqId = r.__backendId || r.id;
  if (reqId && currentId && String(reqId) === String(currentId)) return false;

  const rCode = String(r.outletCode || r.outlet_code || (r.requester && (r.requester.outletCode || r.requester.outlet_code)) || '').trim().toLowerCase();
  const tCode = String(targetOutletCode || '').trim().toLowerCase();

  const rName = String(r.outletName || r.outlet_name || (r.requester && (r.requester.outletName || r.requester.outlet_name)) || '').trim().toLowerCase();
  const tName = String(targetOutletName || '').trim().toLowerCase();

  const validTargetCode = !isPlaceholderOutletCode(tCode);
  const validReqCode = !isPlaceholderOutletCode(rCode);

  let isMatch = false;
  if (validTargetCode && validReqCode) {
    // 1. Nếu có mã điểm bán chính thức: Bắt buộc khớp chính xác 100% outlet code
    isMatch = (rCode === tCode);
  } else if (currentReq) {
    // 2. Nếu là New Outlet: Ngăn chặn triệt để việc nhầm lẫn giữa các Sale hoặc tỉnh thành khác nhau
    const curOutletId = String(currentReq.outletId || currentReq.outlet_id || '').trim();
    const rOutletId = String(r.outletId || r.outlet_id || '').trim();

    if (curOutletId && rOutletId && curOutletId === rOutletId) {
      // Khớp chính xác ID điểm bán (OUT_NEWOUTLET-...)
      isMatch = true;
    } else if (tName && rName && tName === rName) {
      // Nếu so khớp theo tên: Bắt buộc trùng khớp 100% (cấm includes mơ hồ) VÀ cùng Sale hoặc cùng tỉnh thành
      const curReqUser = String(currentReq.requesterId || currentReq.requester_id || (currentReq.requester && (currentReq.requester.id || currentReq.requester.username || currentReq.requester.name)) || '').trim().toLowerCase();
      const rReqUser = String(r.requesterId || r.requester_id || (r.requester && (r.requester.id || r.requester.username || r.requester.name)) || '').trim().toLowerCase();
      const curProvince = String(currentReq.province || currentReq.area || '').trim().toLowerCase();
      const rProvince = String(r.province || r.area || '').trim().toLowerCase();

      const sameRequester = Boolean(curReqUser && rReqUser && curReqUser === rReqUser);
      const sameProvince = Boolean(curProvince && rProvince && (curProvince === rProvince || curProvince.includes(rProvince) || rProvince.includes(curProvince)));

      if (sameRequester || sameProvince) {
        isMatch = true;
      }
    }
  }

  if (!isMatch) return false;

  const st = String(r.status || r.qcagStatus || r.qcag_status || '').toLowerCase().trim();
  const normSt = st.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');

  const isDoneStatus = (
    st === 'done' || st === 'processed' || st === 'completed' || st === 'hoan_thanh' || st === 'approved' ||
    normSt.includes('hoan thanh') || normSt.includes('hoan tat') || normSt.includes('da xu ly') || normSt.includes('processed') || normSt.includes('done') ||
    Boolean(r.isDone || r.is_done) || String(r.qcag_order_status || '').toLowerCase().includes('done')
  );

  const imgs = extractDesignImagesFromReq(r);
  const hasImages = imgs.length > 0;

  return isDoneStatus || hasImages;
}

let _qcagOutletRequestsMap = null;
let _qcagOutletRequestsMapRef = null;

function qcagGetOutletRequests(targetOutletCode) {
  if (!targetOutletCode) return [];
  if (!_qcagOutletRequestsMap || _qcagOutletRequestsMapRef !== allRequests) {
    _qcagOutletRequestsMap = new Map();
    (allRequests || []).forEach(r => {
      const c = String(r.outletCode || r.outlet_code || (r.requester && (r.requester.outletCode || r.requester.outlet_code)) || '').trim().toLowerCase();
      if (c && !isPlaceholderOutletCode(c)) {
        if (!_qcagOutletRequestsMap.has(c)) {
          _qcagOutletRequestsMap.set(c, []);
        }
        _qcagOutletRequestsMap.get(c).push(r);
      }
    });
    _qcagOutletRequestsMapRef = allRequests;
  }
  return _qcagOutletRequestsMap.get(targetOutletCode) || [];
}

function ksGetOldDesignsForOutlet(currentReq) {
  if (!currentReq) return [];
  const outletCode = String(currentReq.outletCode || currentReq.outlet_code || (currentReq.requester && (currentReq.requester.outletCode || currentReq.requester.outlet_code)) || '').trim().toLowerCase();

  // Điểm bán chưa có mã chính thức (New Outlet / Chưa có code) không có lịch sử thiết kế cũ
  if (isPlaceholderOutletCode(outletCode)) return [];

  const currentId = currentReq.__backendId || currentReq.id;
  const candidateMap = {};

  // 1. Lọc từ Map index O(1) thay vì duyệt toàn bộ 3600 items
  const matchedOutletReqs = qcagGetOutletRequests(outletCode);
  matchedOutletReqs.forEach(r => {
    if (isCandidatePastDesign(r, currentId, outletCode, '', currentReq)) {
      candidateMap[r.__backendId || r.id] = r;
    }
  });

  // 2. Add items from outlet API cache
  if (outletCode && _qcagDesktopOutletOldDesignCache[outletCode]) {
    _qcagDesktopOutletOldDesignCache[outletCode].forEach(r => {
      if (isCandidatePastDesign(r, currentId, outletCode, '', currentReq)) {
        const id = r.__backendId || r.id;
        if (!candidateMap[id]) candidateMap[id] = r;
      }
    });
  }

  // 3. Trigger background fetch duy nhất 1 lần theo mã outlet_code chính thức
  if (outletCode && !_qcagDesktopOutletOldDesignFetching[outletCode]) {
    _qcagDesktopOutletOldDesignFetching[outletCode] = true;
    try {
      const base = resolveApp2BackendUrl();
      const queryUrl = base + '/api/ks/requests?outlet_code=' + encodeURIComponent(outletCode);
      fetch(queryUrl)
        .then(res => res.json())
        .then(json => {
          if (json && json.ok && Array.isArray(json.data)) {
            const validRows = json.data.filter(r => isCandidatePastDesign(r, currentId, outletCode, '', currentReq));
            _qcagDesktopOutletOldDesignCache[outletCode] = validRows;
            if (currentDetailRequest && (currentDetailRequest.__backendId || currentDetailRequest.id) === currentId) {
              qcagDesktopRefreshOldDesignSection(currentId);
            }
          }
        })
        .catch(e => {
          console.warn('[ksGetOldDesignsForOutlet] fetch error:', e);
        });
    } catch (_) { }
  }

  return Object.values(candidateMap)
    .sort((a, b) => new Date(b.createdAt || b.created_at || 0).getTime() - new Date(a.createdAt || a.created_at || 0).getTime());
}

function qcagDesktopRefreshOldDesignSection(currentId) {
  if (!currentDetailRequest || (currentDetailRequest.__backendId || currentDetailRequest.id) !== currentId) return;
  const section = document.getElementById('qcagOldDesignSection');
  if (!section) return;
  try {
    const oldList = ksGetOldDesignsForOutlet(currentDetailRequest);
    if (oldList.length === 0) {
      section.innerHTML = '<div class="qcag-detail-muted">Outlet này chưa có thiết kế nào hoàn thành</div>';
      return;
    }
    _qcagOldDesignIdx = Math.max(0, Math.min(oldList.length - 1, _qcagOldDesignIdx || 0));
    section.innerHTML = qcagRenderOldDesignViewer(oldList[_qcagOldDesignIdx], _qcagOldDesignIdx, oldList.length);
  } catch (e) {
    console.error('qcagOldDesignSection refresh error', e);
  }
}

/**
 * Builds the inner HTML for one old-design carousel entry.
 * @param {object} entry - old request object
 * @param {number} idx   - 0-based current index
 * @param {number} total - total number of old requests
 */
function qcagRenderOldDesignViewer(entry, idx, total) {
  if (!entry) return '<div class="qcag-detail-muted">Không có thiết kế cũ</div>';
  const fullEntry = (_qcagDesktopFullRequestCache && (entry.__backendId || entry.id) && _qcagDesktopFullRequestCache[entry.__backendId || entry.id]) || entry;
  const designImgs = qcagDesktopPrepareRenderImageList(extractDesignImagesFromReq(fullEntry));
  const requester = typeof fullEntry.requester === 'object' && fullEntry.requester ? fullEntry.requester : qcagDesktopParseJson(fullEntry.requester, {});
  const reqCode = fullEntry.tkCode || fullEntry.tk_code || entry.tkCode || entry.tk_code || '-';
  const uploadedBy = fullEntry.designUploadedBy || fullEntry.design_uploaded_by || fullEntry.designCreatedBy || fullEntry.design_created_by || '-';
  const saleName = (requester.saleName || requester.sale_name || fullEntry.saleName || fullEntry.sale_name || requester.phone || '-').toUpperCase();
  const requestTime = (fullEntry.createdAt || fullEntry.created_at) ? new Date(fullEntry.createdAt || fullEntry.created_at).toLocaleString('vi-VN') : '-';
  const uploadTime = (fullEntry.designUpdatedAt || fullEntry.design_updated_at || fullEntry.updatedAt || fullEntry.updated_at) ? new Date(fullEntry.designUpdatedAt || fullEntry.design_updated_at || fullEntry.updatedAt || fullEntry.updated_at).toLocaleString('vi-VN') : '-';

  let imgsHtml = '<div class="qcag-detail-muted">Không có ảnh</div>';
  if (designImgs.length === 1) {
    imgsHtml = `<div class="qcag-gallery-rep qcag-old-gallery-rep" onclick="showImageFull(this.querySelector('img').src,false)"><img src="${designImgs[0]}" alt="MQ thiết kế cũ"></div>`;
  } else if (designImgs.length > 1) {
    const enc = encodeURIComponent(JSON.stringify(designImgs));
    imgsHtml = `<div class="qcag-gallery-rep qcag-old-gallery-rep" onclick="qcagOpenGalleryEncoded('${enc}',0)"><img src="${designImgs[0]}" alt="MQ thiết kế cũ"><div class="qcag-img-more">+${designImgs.length - 1}</div></div>`;
  }

  const safeIdx = Math.max(0, Math.min(total - 1, idx));

  return `
    <div class="qcag-old-carousel">
      <div class="qcag-old-viewer">
        <div class="qcag-old-req-code">${escapeHtml(reqCode)}</div>
        <div class="qcag-old-img-area">${imgsHtml}</div>
        <div class="qcag-old-nav-row">
          <button class="qcag-old-nav-btn qcag-old-nav-prev" onclick="qcagOldDesignGo(-1)" ${safeIdx === 0 ? 'disabled' : ''}></button>
          <span class="qcag-old-nav-count">${safeIdx + 1}&nbsp;/&nbsp;${total}</span>
          <button class="qcag-old-nav-btn qcag-old-nav-next" onclick="qcagOldDesignGo(1)" ${safeIdx >= total - 1 ? 'disabled' : ''}></button>
        </div>
      </div>
      <div class="qcag-old-info">
        <div class="qcag-old-info-row"><span>Người upload MQ</span><strong>${escapeHtml(uploadedBy)}</strong></div>
        <div class="qcag-old-info-row"><span>Sale yêu cầu</span><strong>${escapeHtml(saleName)}</strong></div>
        <div class="qcag-old-info-row"><span>Thời gian yêu cầu</span><strong>${escapeHtml(requestTime)}</strong></div>
        <div class="qcag-old-info-row"><span>Thời gian upload MQ</span><strong>${escapeHtml(uploadTime)}</strong></div>
      </div>
    </div>
  `;
}

/** Navigate the old-design carousel by dir (+1 / -1). */
function qcagOldDesignGo(dir) {
  if (!currentDetailRequest) return;
  const oldList = ksGetOldDesignsForOutlet(currentDetailRequest);
  if (oldList.length === 0) return;
  _qcagOldDesignIdx = Math.max(0, Math.min(oldList.length - 1, (_qcagOldDesignIdx || 0) + dir));
  const section = document.getElementById('qcagOldDesignSection');
  if (section) {
    section.innerHTML = qcagRenderOldDesignViewer(oldList[_qcagOldDesignIdx], _qcagOldDesignIdx, oldList.length);
  }
}


function qcagDesktopBuildEditRequestAlertBannerHtml(req) {
  if (!req || !qcagDesktopIsPendingEditRequest(req)) return '';
  const comments = qcagDesktopParseJson(req.comments, []);
  let latestEditComment = null;
  for (let i = comments.length - 1; i >= 0; i--) {
    const c = comments[i];
    if (c && String(c.commentType || '').toLowerCase() === 'edit-request') {
      latestEditComment = c;
      break;
    }
  }

  const editTime = (latestEditComment && latestEditComment.createdAt) || req.editingRequestedAt || req.updatedAt || '';
  const dateStr = editTime ? new Date(editTime).toLocaleString('vi-VN') : '';
  let author = (latestEditComment && latestEditComment.authorName) || '';
  if (!author || author === 'Sale Heineken' || author === 'Người dùng' || author === 'heineken') {
    const reqObj = (() => { try { return JSON.parse(req.requester || '{}'); } catch (_) { return {}; } })();
    author = reqObj.saleName || reqObj.name || req.createdByName || reqObj.phone || 'Sale Heineken';
  }

  let text = (latestEditComment && latestEditComment.text) ? latestEditComment.text.trim() : (req.editReason || req.productionRejectReason || 'Yêu cầu điều chỉnh lại thiết kế.');
  if (text.startsWith('Yêu cầu chỉnh sửa: ')) text = text.slice('Yêu cầu chỉnh sửa: '.length).trim();

  const imgs = (latestEditComment && Array.isArray(latestEditComment.images)) ? latestEditComment.images : [];
  const imgsHtml = imgs.length > 0
    ? `<div class="alert-imgs">${imgs.map(url => `<img class="alert-img-thumb" src="${escapeHtml(url)}" onclick="showImageFull(this.src,false)" alt="ảnh đính kèm">`).join('')}</div>`
    : '';

  return `
    <div class="qcag-edit-request-alert-banner">
      <div class="alert-top">
        <div class="alert-title">
          <svg class="w-4 h-4 text-amber-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/></svg>
          <span>Yêu cầu chỉnh sửa</span>
        </div>
        <div class="alert-time">🕒 ${escapeHtml(dateStr)}</div>
      </div>
      <div class="alert-body">
        <div class="alert-author">👤 Người yêu cầu: ${escapeHtml(author)}</div>
        <div style="margin-top:4px;">${escapeHtml(text)}</div>
        ${imgsHtml}
      </div>
    </div>
  `;
}

function qcagDesktopBuildDeleteRequestBannerHtml(req) {
  if (!req || !req.deleteRequested) return '';
  const delTimeStr = req.deleteRequestedAt ? new Date(req.deleteRequestedAt).toLocaleString('vi-VN') : '';
  const requester = qcagDesktopParseJson(req.requester, {});
  const saleName = req.deleteRequestedBy || requester.saleName || requester.name || req.sale_name || 'Sale Heineken';
  const salePhone = req.deleteRequestedPhone || requester.phone || req.phone || '';
  const saleInfo = salePhone ? `${saleName} (${salePhone})` : saleName;
  const reason = req.deleteReason || 'Không có lý do';
  const reqId = req.__backendId || req.id || req.tkCode || '';

  return `
    <div class="qcag-delete-alert-banner">
      <div class="qcag-delete-alert-left">
        <div class="qcag-delete-alert-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
            <line x1="12" y1="9" x2="12" y2="13"></line>
            <line x1="12" y1="17" x2="12.01" y2="17"></line>
          </svg>
        </div>
        <div class="qcag-delete-alert-content">
          <div class="qcag-delete-alert-title">Sale yêu cầu xóa khảo sát</div>
          <div class="qcag-delete-alert-meta"><strong>${escapeHtml(String(saleInfo).toUpperCase())}</strong> • ${escapeHtml(delTimeStr)}</div>
          <div class="qcag-delete-alert-reason">Lý do: ${escapeHtml(reason)}</div>
        </div>
      </div>
      <div class="qcag-delete-alert-actions">
        <button type="button" class="qcag-del-reject-btn" onclick="qcagDesktopRejectDeleteRequest('${escapeHtml(reqId)}')">✕ Từ chối</button>
        <button type="button" class="qcag-del-approve-btn" onclick="qcagDesktopApproveDeleteRequest('${escapeHtml(reqId)}')">✓ Duyệt xóa</button>
      </div>
    </div>
  `;
}

window.qcagDesktopRejectDeleteRequest = async function (reqId) {
  if (!reqId || !currentDetailRequest || !window.dataSdk) return;
  if (!confirm('Bạn có chắc chắn muốn TỪ CHỐI yêu cầu xóa này? Khảo sát sẽ được giữ lại trong danh sách.')) return;

  const reqSnapshot = currentDetailRequest;
  const patchPayload = {
    __backendId: reqSnapshot.__backendId,
    deleteRequested: false,
    deleteStatus: 'rejected',
    deleteRejectReason: 'QCAG đã từ chối yêu cầu xóa',
    updatedAt: new Date().toISOString()
  };
  const updatedPayload = Object.assign({}, reqSnapshot, patchPayload);

  const result = await window.dataSdk.update(patchPayload);
  if (result && result.isOk) {
    currentDetailRequest = updatedPayload;
    if (_qcagDesktopFullRequestCache[reqId]) _qcagDesktopFullRequestCache[reqId] = updatedPayload;
    showToast('Đã từ chối yêu cầu xóa');
    openQCAGDesktopRequest(reqId, false, true);
  } else {
    showToast('Lỗi khi từ chối yêu cầu xóa');
  }
};

window.qcagDesktopApproveDeleteRequest = async function (reqId) {
  if (!reqId || !currentDetailRequest || !window.dataSdk) return;
  const ok = await _qcagConfirmDialog('Xác nhận DUYỆT XÓA yêu cầu khảo sát này? Hành động không thể hoàn tác.');
  if (!ok) return;

  const reqSnapshot = currentDetailRequest;
  const targetTk = reqSnapshot.tkCode || '';
  const targetBid = reqSnapshot.__backendId || reqId;
  const targetId = reqSnapshot.id || '';

  const result = await window.dataSdk.delete(reqSnapshot, reqSnapshot.deleteReason || 'QCAG duyệt xóa');
  if (result && result.isOk) {
    showToast('Đã duyệt xóa yêu cầu khảo sát');
    delete _qcagDesktopFullRequestCache[targetBid];
    if (targetTk) delete _qcagDesktopFullRequestCache[targetTk];
    if (targetId) delete _qcagDesktopFullRequestCache[targetId];

    // Xóa ngay lập tức khỏi allRequests trong RAM để UI cập nhật tức thì 0ms
    if (typeof allRequests !== 'undefined' && Array.isArray(allRequests)) {
      allRequests = allRequests.filter(r =>
        (r.__backendId !== targetBid) &&
        (!targetTk || r.tkCode !== targetTk) &&
        (!targetId || r.id !== targetId)
      );
    }

    _qcagDesktopCurrentId = null;
    currentDetailRequest = null;
    const detailEl = document.getElementById('qcagDesktopDetail');
    if (detailEl) detailEl.innerHTML = '<div class="qcag-desktop-empty-placeholder">Chọn một yêu cầu khảo sát từ danh sách bên trái để xem chi tiết.</div>';
    renderQCAGDesktopList();
    if (typeof updateRequestCount === 'function') updateRequestCount();
    if (typeof updateDesktopTaskBadge === 'function') updateDesktopTaskBadge();
  } else {
    showToast('Lỗi khi duyệt xóa yêu cầu');
  }
};

window.showQCAGDesktopDetail = function (id) {
  if (!id) return;
  if (typeof qcagNavClosePanel === 'function') qcagNavClosePanel();
  if (typeof qcagNavCloseQuickView === 'function') qcagNavCloseQuickView();
  if (typeof openQCAGDesktopRequest === 'function') {
    openQCAGDesktopRequest(id, false, true);
  }
};

async function openQCAGDesktopRequest(id, keepPendingComment, forceRerender) {
  if (!shouldUseQCAGDesktop()) return;

  // Avoid forcing image re-load when clicking the already selected item unless forceRerender is true.
  if (id && id === _qcagDesktopCurrentId && !forceRerender && document.getElementById('qcagDetailLayout')) {
    return;
  }

  // ── Two-phase render ────────────────────────────────────────────────
  // Phase 1: render immediately using list data or in-memory cache (no network wait).
  //   The list endpoint returns image arrays as ['...'] placeholder to save bandwidth.
  //   qcagDesktopNormalizeImageUrl already filters '...' → images show as empty until loaded.
  // Phase 2: if not yet fully cached, fetch full request in background and refresh image
  //   sections in-place so the user sees real images appear without a full re-render.
  const taskOrder = (typeof _qcagCurrentTaskOrder !== 'undefined' && _qcagCurrentTaskOrder)
    ? _qcagCurrentTaskOrder
    : (typeof window !== 'undefined' && window._qcagCurrentTaskOrder ? window._qcagCurrentTaskOrder : null);
  let taskReq = null;
  if (taskOrder && typeof qcagGetTaskOrderRequests === 'function') {
    const taskReqs = qcagGetTaskOrderRequests(taskOrder);
    taskReq = taskReqs.find(r => (
      String(r.__backendId) === String(id) ||
      String(r.id) === String(id) ||
      String(r.tkCode) === String(id) ||
      (r.quoteCode && String(r.quoteCode) === String(id))
    ));
  }
  const _cachedFull = _qcagDesktopFullRequestCache[id];
  const _latestInAll = taskReq || (allRequests || []).find(r => (
    String(r.__backendId) === String(id) ||
    String(r.id) === String(id) ||
    String(r.tkCode) === String(id) ||
    (r.quoteCode && String(r.quoteCode) === String(id))
  ));
  let request = _cachedFull
    ? qcagDesktopMergePreserveImageFields(_latestInAll || _cachedFull, _cachedFull)
    : _latestInAll;
  if (!request) return;

  if (_cachedFull) {
    _qcagDesktopFullRequestCache[id] = request;
  }
  const isWarrantyReq = qcagDesktopGetRequestType(request) === 'warranty';
  const _hasReqItems = (r) => {
    if (!r || !r.items) return false;
    if (Array.isArray(r.items)) return r.items.length > 0;
    if (typeof r.items === 'string') {
      const t = r.items.trim();
      return t !== '' && t !== '[]' && t !== 'null';
    }
    return false;
  };
  const _hasPlaceholderStatusImgs = (r) => {
    if (!r || r.statusImages == null) return true;
    const v = String(r.statusImages).trim();
    return v === '' || v === '["..."]' || qcagDesktopIsImagePlaceholder(v);
  };
  const _needsFullFetch = !_cachedFull || !_cachedFull._fullDetailFetched || (!isWarrantyReq && !_hasReqItems(request)) || _hasPlaceholderStatusImgs(request);

  const _prevDetail = currentDetailRequest;
  const isSameReq = _qcagDesktopCurrentId === id;
  _qcagDesktopCurrentId = id;
  currentDetailRequest = request;
  _qcagDesktopOpenRequestSnapshot = Object.assign({}, request);
  if (qcagDesktopIsPendingEditRequest(request)) {
    const curOrig = request._originalDesignImagesBeforeEdit;
    if (!curOrig || curOrig === '[]' || qcagDesktopIsImagePlaceholder(curOrig)) {
      if (request.designImages && !qcagDesktopIsImagePlaceholder(request.designImages) && request.designImages !== '[]') {
        request._originalDesignImagesBeforeEdit = request.designImages;
      }
      if (request.designFilename) {
        request._originalFilenameBeforeEdit = request.designFilename;
      }
    }
  }
  if (!keepPendingComment) _qcagDesktopPendingCommentImages = [];

  const listEl = document.getElementById('qcagDesktopRequestList');
  if (listEl && listEl.scrollTop > 0) {
    _qcagDesktopListScrollSave = listEl.scrollTop;
  }

  // Khi người dùng chuyển sang thẻ khác:
  // - Nếu trong tab "Đang xử lý" có bất kỳ thẻ nào đã hoàn thành (done/processed) mà không phải thẻ đang xem (id),
  //   thì thẻ đó phải được dọn dẹp và tự động chuyển sang tab "Hoàn thành".
  // - Ngược lại nếu ở tab "Hoàn thành" có thẻ bị Sale yêu cầu sửa, cũng tự động chuyển về "Đang xử lý".
  const hasCompletedInProcessing = _qcagDesktopStatusFilter === 'processing' && Array.isArray(allRequests) && allRequests.some(r => {
    if (!r) return false;
    const isTarget = String(r.__backendId || r.id || r.tkCode || '') === String(id);
    if (isTarget) return false;
    const s = String(r.status || '').toLowerCase();
    const isDone = (s === 'done' || s === 'processed' || s === 'quoted' || s === 'completed');
    return isDone && !qcagDesktopIsPendingEditRequest(r);
  });

  const hasPendingInDone = _qcagDesktopStatusFilter === 'done' && Array.isArray(allRequests) && allRequests.some(r => {
    if (!r) return false;
    const isTarget = String(r.__backendId || r.id || r.tkCode || '') === String(id);
    if (isTarget) return false;
    const s = String(r.status || '').toLowerCase();
    const isDone = (s === 'done' || s === 'processed' || s === 'quoted' || s === 'completed');
    return !isDone || qcagDesktopIsPendingEditRequest(r);
  });

  if ((hasCompletedInProcessing || hasPendingInDone) && typeof renderQCAGDesktopList === 'function') {
    renderQCAGDesktopList(true);
  } else if (listEl) {
    // Fast in-place active toggle to eliminate UI lag/freezing on normal card clicks
    const prevActive = listEl.querySelector('.qcag-request-item.active');
    if (prevActive) prevActive.classList.remove('active');
    const newActive = listEl.querySelector(`[data-req-id="${id}"]`) ||
      Array.from(listEl.querySelectorAll('.qcag-request-item')).find(el => el.getAttribute('onclick')?.includes(id));
    if (newActive) newActive.classList.add('active');
  }

  const detailEl = document.getElementById('qcagDesktopDetail');
  if (!detailEl) return;

  let prevLeftScroll = 0;
  if (isSameReq) {
    const existingLeft = detailEl.querySelector('.qcag-detail-left');
    if (existingLeft) prevLeftScroll = existingLeft.scrollTop || 0;
  }

  try {
    const isTaskMode = !!((typeof _qcagCurrentTaskOrder !== 'undefined' && _qcagCurrentTaskOrder) || (typeof window !== 'undefined' && window._qcagCurrentTaskOrder));
    const reqId = request.__backendId || request.id || request.tkCode || id;
    const items = qcagDesktopParseJson(request.items, []);
    const statusImgs = qcagDesktopPrepareRenderImageList(qcagDesktopParseJson(request.statusImages, []));
    const designImgs = qcagDesktopPrepareRenderImageList(qcagDesktopParseJson(request.designImages, []));
    const acceptImgs = qcagDesktopPrepareRenderImageList(qcagDesktopParseJson(request.acceptanceImages, []));
    const isWarranty = qcagDesktopGetRequestType(request) === 'warranty';
    // For warranty requests, the MQ preview panel shows acceptanceImages
    const mqPreviewImgs = isWarranty ? acceptImgs : designImgs;
    const comments = qcagDesktopParseJson(request.comments, []);
    const isPendingEditRequest = qcagDesktopIsPendingEditRequest(request);
    const canManageItems = qcagDesktopCanEditItems(request);
    const completeBtnLabel = isPendingEditRequest ? 'Đã chỉnh sửa' : 'Hoàn thành';
    const completeBtnDisabledTitle = isPendingEditRequest
      ? 'Vui lòng upload MQ thiết kế trước khi xác nhận đã chỉnh sửa'
      : 'Vui lòng upload MQ thiết kế trước';
    const requester = qcagDesktopParseJson(request.requester, {});
    const chatSaleName = requester.saleName || requester.name || request.createdByName || 'Sale Heineken';
    const statusBadge = qcagDesktopStatusBadge(request);

    const showCompleteBtn = _qcagDesktopStatusFilter !== 'done';
    const editBtn = `<button onclick="window._editRequestOrigin='desktop'; openEditRequestSheet();" class="qcag-desktop-edit-btn">Yêu cầu chỉnh sửa</button>`;

    detailEl.innerHTML = `
    <div class="qcag-detail-layout${_qcagCommentsCollapsed ? ' qcag-chat-collapsed' : ''}" id="qcagDetailLayout">
      <div class="qcag-detail-left">
        ${qcagDesktopBuildDeleteRequestBannerHtml(request)}
        ${isTaskMode ? '' : `
        <div class="qcag-card">
          <div class="qcag-card-header">
            <div class="qcag-card-title">Thông tin Sale</div>
            <div class="qcag-request-time">${request.createdAt ? escapeHtml(new Date(request.createdAt).toLocaleString('vi-VN')) : '-'}</div>
          </div>
          <div class="qcag-requester-grid">
            <div><span>Tên Sale</span><strong>${escapeHtml(String(requester.saleName || requester.sale_name || requester.name || requester.phone || '-').toUpperCase())}</strong></div>
            <div><span>Mã Sale</span><strong>${(() => {
          const sc = String(requester.saleCode || requester.sale_code || '').trim();
          if (!sc || sc.startsWith('USR_PHONE_') || sc.startsWith('USR_REQ_') || sc.startsWith('USR_')) return '-';
          return escapeHtml(sc);
        })()}</strong></div>
            <div><span>SĐT Sale</span><strong>${escapeHtml(requester.phone || requester.salePhone || requester.sale_phone || '-')}</strong></div>
            <div><span>Khu vực</span><strong>${escapeHtml(qcagFormatRegionDisplay(requester.region || '-'))}</strong></div>
            <div><span>${(() => {
          const isNpp = qcagIsNppRequest(request);
          const sType = String(requester.saleType || '').toLowerCase();
          const isTba = (sType === 'tba' || Boolean(requester.isTBA) || Boolean(request.is_tba || request.isTba)) && !isNpp;
          if (isNpp) return 'Phân loại</span><strong style="color:#10b981;">Kênh NPP</strong>';
          if (isTba) return 'Phân loại</span><strong style="color:#f97316;">Kênh TBA</strong>';
          return 'Tên SS/SE</span><strong>' + escapeHtml(String(requester.ssName || requester.ss_name || requester.seName || requester.se_name || '-').toUpperCase()) + '</strong>';
        })()}</div>
          </div>
        </div>`}

        <div class="qcag-card">
          <div class="qcag-card-title" style="display:flex;align-items:center;justify-content:space-between;">
            <div style="display:flex;align-items:center;gap:8px;">
              <span>Thông tin Outlet</span>
              ${qcagIsMenuWallRequest(request) ? '<span class="qcag-menu-wall-tag" style="background:rgba(245,158,11,0.18);color:#f59e0b;border:1px solid rgba(245,158,11,0.4);font-size:11px;padding:2px 8px;border-radius:4px;font-weight:700;">DỰ ÁN MENU WALL</span>' : ''}
            </div>
            <div style="display:flex;align-items:center;gap:10px;">
              ${isTaskMode ? `<span class="qcag-request-time" style="font-size:12px;font-weight:normal;opacity:0.75;">${request.createdAt ? escapeHtml(new Date(request.createdAt).toLocaleString('vi-VN')) : '-'}</span>` : ''}
              <button type="button" class="qcag-edit-outlet-btn" onclick="qcagDesktopOpenEditOutletModal()" title="Chỉnh sửa thông tin Outlet"><svg class="qcag-icon-pencil" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg> Sửa thông tin</button>
            </div>
          </div>
          <div class="qcag-outlet-grid">
            <div class="ot-first"><span>Tên Outlet:</span><strong>${escapeHtml(String(request.outletName || '-').toUpperCase())}</strong></div>
            ${(() => {
        const isPlcDetailCode = isPlaceholderOutletCode(request.outletCode);
        const dispDetailCode = isPlcDetailCode ? 'Chưa có code' : String(request.outletCode || '').trim();
        return `
              <div class="ot-first"><span>Outlet Code:</span><strong class="qcag-outlet-code ${isPlcDetailCode ? 'font-normal text-gray-500 dark:text-gray-400' : ''}">${escapeHtml(dispDetailCode)}</strong>
                ${!isPlcDetailCode ? `
                <button type="button" class="qcag-copy-btn qcag-copy-btn-icon" onclick="qcagCopyOutletCode('${escapeHtml(request.outletCode || '')}')" title="Sao chép Outlet Code">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
                    <path d="M16 1H4a2 2 0 0 0-2 2v12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
                    <rect x="8" y="5" width="13" height="13" rx="2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
                  </svg>
                </button>
                ` : ''}
              </div>`;
      })()}
            <div class="ot-first"><span>Định vị:</span><strong id="qcagOutletGpsCell">${request.outletLat && request.outletLng && Number(request.outletLat) !== 0 && Number(request.outletLng) !== 0 ? `<button type="button" class="qcag-map-btn" onclick="qcagDesktopOpenPickLocation()" title="Xem và sửa vị trí trên bản đồ">Xem map</button>` : `<button type="button" class="qcag-btn-missing-gps" onclick="qcagDesktopOpenPickLocation()" title="Bắt buộc chọn tọa độ GPS để hoàn thành"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z"/><circle cx="12" cy="9" r="2.5"/></svg> Chưa có GPS • Chọn định vị</button>`}</strong></div>
            <div class="ot-second ot-address"><span>Địa chỉ:</span><strong>${escapeHtml(request.address || '-')}</strong></div>
            <div class="ot-second ot-phone"><span>Điện thoại:</span><strong>${escapeHtml(request.phone || '-')}</strong></div>
          </div>
        </div>

        ${isWarranty ? '' : `<div class="qcag-card">
          <div class="qcag-card-title qcag-card-title--items">
            <div class="qcag-card-title-left">
              <span>Hạng mục yêu cầu</span>
            </div>
            <div class="qcag-card-title-right">
              ${(() => {
          if (!isTaskMode) return '';
          // Nếu điểm đang có yêu cầu chỉnh sửa (từ Sale hoặc QCAG), ẩn đi phần "Xác nhận đã kiểm tra"
          if (isPendingEditRequest) return '';

          const isPointVfd = (typeof qcagIsTaskPointVerified === 'function') ? qcagIsTaskPointVerified(request) : false;
          const matchInfo = (typeof qcagCheckPointQuoteMatch === 'function') ? qcagCheckPointQuoteMatch(request) : null;
          let statusText = '';
          if (matchInfo && matchInfo.hasQuote) {
            if (matchInfo.isAllMatched) {
              statusText = '<span style="color:#10b981;font-weight:600;font-size:12px;display:inline-flex;align-items:center;gap:4px;"><svg width="13" height="13" viewBox="0 0 20 20" fill="currentColor"><path fill-rule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clip-rule="evenodd"/></svg> Toàn bộ hạng mục đã khớp Báo giá</span>';
            } else {
              statusText = `<span style="color:#ef4444;font-weight:600;font-size:12px;display:inline-flex;align-items:center;gap:4px;">✕ Có ${matchInfo.diffCount} hạng mục chưa khớp Báo giá</span>`;
            }
          }
          const unverifiedIconSvg = `<svg class="qcag-verify-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:inline-block;flex-shrink:0;"><circle cx="12" cy="12" r="9"/></svg>`;
          const verifiedIconSvg = `<svg class="qcag-verify-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="display:inline-block;flex-shrink:0;"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>`;
          const activeIconSvg = isPointVfd ? verifiedIconSvg : unverifiedIconSvg;
          const activeBtnLabel = isPointVfd ? 'Đã kiểm tra điểm này' : 'Xác nhận đã kiểm tra';
          return `
                  <div class="qcag-task-point-action-bar">
                    <div class="qcag-task-point-summary">${statusText}</div>
                    <button type="button" id="qcagVerifyPointBtn" onclick="qcagToggleTaskPointVerified('${escapeHtml(reqId)}')" class="qcag-btn-verify-point ${isPointVfd ? 'verified' : ''}" title="${isPointVfd ? 'Bấm để hủy xác nhận điểm' : 'Bấm để xác nhận đã kiểm tra đối soát điểm này'}">
                      ${activeIconSvg}
                      <span class="qcag-verify-btn-label">${activeBtnLabel}</span>
                    </button>
                  </div>
                `;
        })()}
              ${canManageItems ? '<button type="button" class="qcag-add-item-btn" onclick="qcagDesktopOpenEditItemsModal()">+ Thêm hạng mục</button>' : ''}
            </div>
          </div>
          <div id="qcagItemsSection">${qcagDesktopBuildItemsHtml(items, canManageItems, request)}</div>
        </div>`}


        <div class="qcag-card qcag-card--no-frame">
          <div class="qcag-content-split">
              <div class="qcag-subcard">
                <div class="qcag-card-title">${isWarranty ? 'Nội dung kiểm tra bảo hành' : 'Nội dung bảng hiệu'}</div>
                <div class="qcag-subcard-body">
                  ${(() => {
        try {
          const scInfo = (typeof qcagResolveSignageContent === 'function')
            ? qcagResolveSignageContent(request)
            : null;

          const isOld = scInfo ? scInfo.isOld : Boolean(
            checkBool(request.oldContent) || checkBool(request.old_content)
          );
          const oldImgs = (scInfo && scInfo.oldImgs && scInfo.oldImgs.length > 0)
            ? scInfo.oldImgs
            : qcagDesktopPrepareRenderImageList(qcagDesktopParseJson(request.oldContentImages, []));
          const oldExtra = scInfo ? scInfo.oldExtra : (request.oldContentExtra || request.old_content_extra || '').trim();
          let signContentToDisplay = scInfo ? scInfo.rawContent : (request.content || request.signContent || '').trim();

          let contentHtml = '';

          if (isOld) {
            // Badge màu vàng phẳng (Flat SVG, viên thuốc pill chuẩn 2 theme)
            let html = `
                          <div class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/15 text-amber-500 dark:text-amber-400 border border-amber-500/40 text-xs font-semibold tracking-wide mb-2.5 shadow-sm" style="background:rgba(245,158,11,0.12);border-color:rgba(245,158,11,0.45);color:#f59e0b;">
                            <svg class="w-3.5 h-3.5 flex-shrink-0" style="color:#f59e0b;" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
                              <path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                            </svg>
                            <span>Nội dung cũ</span>
                          </div>`;

            // Lấy nội dung cũ của bảng hiệu nếu có
            if (signContentToDisplay && signContentToDisplay.toLowerCase() !== 'cũ' && signContentToDisplay.toLowerCase() !== 'nội dung cũ') {
              html += `<div class="qcag-content-pre font-medium text-gray-800 dark:text-gray-100 mb-2">${escapeHtml(signContentToDisplay)}</div>`;
            }

            // Hiển thị ảnh cũ nếu có (backward-compatibility)
            if (oldImgs.length > 0) {
              const encOld = encodeURIComponent(JSON.stringify(oldImgs));
              const firstOld = oldImgs[0];
              const moreOld = oldImgs.length > 1 ? (oldImgs.length - 1) : 0;
              if (oldImgs.length === 1) {
                html += `<div class="qcag-gallery-rep mb-2" onclick="showImageFull(this.querySelector('img').src,false)"><img src="${firstOld}" alt="nội dung cũ"></div>`;
              } else {
                html += `<div class="qcag-gallery-rep mb-2" onclick="qcagOpenGalleryEncoded('${encOld}',0)"><img src="${firstOld}" alt="nội dung cũ"><div class="qcag-img-more">${moreOld > 0 ? '+' + moreOld : ''}</div></div>`;
              }
            }

            // Hiển thị yêu cầu thêm nếu có (chữ nổi bật tương phản 2 theme, tinh gọn không dùng badge cồng kềnh)
            if (oldExtra) {
              html += `
                <div class="qcag-supplement">
                  <div class="qcag-supplement-label">Yêu cầu thêm:</div>
                  <div class="qcag-supplement-text">${escapeHtml(oldExtra)}</div>
                </div>`;
            }

            contentHtml = html;
          } else if (signContentToDisplay) {
            contentHtml = `<div class="qcag-content-pre font-medium text-gray-800 dark:text-gray-100">${escapeHtml(signContentToDisplay)}</div>`;
            if (oldExtra) {
              contentHtml += `
                <div class="qcag-supplement">
                  <div class="qcag-supplement-label">Yêu cầu thêm:</div>
                  <div class="qcag-supplement-text">${escapeHtml(oldExtra)}</div>
                </div>`;
            }
          } else {
            contentHtml = `<div class="qcag-detail-muted">Không có mô tả</div>`;
          }

          return contentHtml;
        } catch (e) { return `<div class="qcag-detail-muted">Không có mô tả</div>`; }
      })()}
                </div>
              </div>

            <div class="qcag-subcard">
              <div class="qcag-card-title" style="display:flex;align-items:center;justify-content:space-between;">
                <span>Hiện trạng Outlet</span>
                ${editBtn}
              </div>
              <div class="qcag-subcard-body qcag-content-images">
                <div class="qcag-action-block">
                  <label class="qcag-upload-square qcag-status-upload-square" data-upload-target="status" title="Thêm ảnh hiện trạng (kéo thả hoặc click phải để dán)">
                    <input type="file" accept="image/*" multiple onchange="qcagDesktopUploadStatusImage(this)">
                    <div class="qcag-upload-plus">+</div>
                  </label>
                  <div id="qcagStatusThumbGrid">
                    ${(() => {
        if (statusImgs.length === 0) return '<span class="qcag-detail-muted">Đang trống</span>';
        const enc = encodeURIComponent(JSON.stringify(statusImgs));
        const first = statusImgs[0];
        const more = statusImgs.length - 1;
        if (statusImgs.length === 1) {
          return `<div class="qcag-gallery-rep" onclick="showImageFull('${first}',false)"><img src="${first}" alt="hiện trạng" onerror="_imgBrokenFallback(this)"></div>`;
        }
        return `<div class="qcag-gallery-rep" onclick="qcagOpenGalleryEncoded('${enc}',0)"><img src="${first}" alt="hiện trạng" onerror="_imgBrokenFallback(this)"><div class="qcag-img-more">+${more}</div></div>`;
      })()}
                  </div>
                  ${isWarranty && request.warrantyOutOfScope && request.warrantyOutOfScopeNote
        ? `<div class="qcag-warranty-scope-note"><span class="qcag-warranty-scope-label">Ngoài phạm vi:</span> ${escapeHtml(request.warrantyOutOfScopeNote)}</div>`
        : ''}
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="qcag-card">
          <div class="qcag-actions qcag-split-cards">
            <div class="qcag-subcard">
              <div class="qcag-card-title" style="display:flex;align-items:center;justify-content:space-between;width:100%;">
                <div style="display:flex;align-items:center;min-width:0;">
                  <span>${isWarranty ? 'Nghiệm thu bảo hành' : 'Upload MQ thiết kế'}</span>
                  <span id="qcagMQFilenameTitle" class="qcag-mq-filename text-xs font-normal text-gray-500 ml-2" style="color: #6b7280; font-size: 12px; font-weight: normal; margin-left: 8px;">${(!isWarranty && request.designFilename) ? `(${escapeHtml(request.designFilename.replace(/\.[^/.]+$/, ""))})` : ''}</span>
                </div>
              </div>
              <div class="qcag-subcard-body">
                <div class="qcag-action-block">
                  <label class="qcag-upload-square qcag-mq-upload-square" data-upload-target="mq" title="${isWarranty ? 'Upload ảnh nghiệm thu (kéo thả hoặc click phải để dán)' : 'Upload MQ thiết kế (kéo thả hoặc click phải để dán)'}">
                    <input type="file" accept="image/*" ${isWarranty ? 'multiple' : ''} onchange="qcagDesktopUploadMQ(this)">
                    <div class="qcag-upload-plus">+</div>
                  </label>
                  <div id="qcagMQPreview" class="qcag-thumb-grid">
                    ${(() => {
        if (isWarranty) {
          return mqPreviewImgs.length > 0 ? mqPreviewImgs.map((img, i) => `
                          <div class="qcag-thumb-item">
                            <img src="${img}" onclick="showImageFull(this.src,false)" title="Xem ảnh kích thước lớn">
                            <button type="button" class="qcag-thumb-remove" onclick="event.stopPropagation(); event.preventDefault(); qcagDesktopRemoveAcceptanceImage(${i})" title="Xóa ảnh nghiệm thu">✕</button>
                          </div>
                        `).join('') : '<div class="qcag-detail-muted">Chưa có ảnh nghiệm thu</div>';
        }
        // Vị trí MQ thiết kế QCAG: CHỈ XUẤT HIỆN DUY NHẤT 1 ẢNH!
        const singleMq = mqPreviewImgs.length > 0 ? mqPreviewImgs[mqPreviewImgs.length - 1] : null;
        if (!singleMq) return '<div class="qcag-detail-muted">Chưa có MQ</div>';
        const isPendingEdit = qcagDesktopIsPendingEditRequest(request);
        const isOldReferencedMq = isPendingEdit && !request._mqReplacedDuringEdit;
        const reqStatus = String(request.status || '').toLowerCase();
        const hasQuoteThumb = Boolean(request.quoteCode || request.quote_code || (request.bridge && (request.bridge.quote_code || request.bridge.quoteCode)));
        const isDone = (reqStatus === 'done' || reqStatus === 'processed' || reqStatus === 'quoted' || reqStatus === 'completed' || hasQuoteThumb) && !isPendingEdit;
        const canRemove = !isOldReferencedMq && !isDone;
        return `
                        <div class="qcag-thumb-item mq-thumb-editing-wrap">
                          <img src="${singleMq}" class="${isOldReferencedMq ? 'mq-img-editing' : ''}" onclick="showImageFull(this.src,false)" title="${isOldReferencedMq ? 'Đang chỉnh sửa - Bấm để xem ảnh tham chiếu' : 'Xem ảnh kích thước lớn'}">
                          ${isOldReferencedMq ? `<span class="mq-editing-badge-overlay"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>Đang chỉnh sửa</span>` : ''}
                          ${canRemove ? `<button type="button" class="qcag-thumb-remove" onclick="event.stopPropagation(); event.preventDefault(); qcagDesktopRemoveDesignImage(0)" title="${isPendingEdit && request._mqReplacedDuringEdit ? 'Hủy ảnh mới, khôi phục ảnh cũ' : 'Xóa ảnh MQ này'}">✕</button>` : ''}
                        </div>`;
      })()}
                  </div>
                </div>
                
                <div class="qcag-mq-footer">
                  ${(() => {
        // ── Warranty type: dedicated footer ──────────────────────
        if (isWarranty) {
          const wPerson = request.warrantyPersonName || '';
          const wTime = request.processedAt || '';
          const personLine = wPerson
            ? `Ng\u01b0\u1eddi b\u1ea3o h\u00e0nh: ${escapeHtml(wPerson)}${wTime ? ' \u2022 ' + escapeHtml(new Date(wTime).toLocaleString('vi-VN')) : ''}`
            : 'Ng\u01b0\u1eddi b\u1ea3o h\u00e0nh: Ch\u01b0a c\u00f3 th\u00f4ng tin';
          const personClass = wPerson ? 'qcag-mq-created' : 'qcag-mq-created qcag-mq-empty';
          const showBtns = _qcagDesktopStatusFilter !== 'done';
          const btns = showBtns
            ? `<button onclick="qcagDesktopMarkWarrantyResult(true)" class="qcag-warranty-btn qcag-warranty-btn--out">Ngo\u00e0i ph\u1ea1m vi BH</button><button onclick="qcagDesktopMarkWarrantyResult(false)" class="qcag-warranty-btn qcag-warranty-btn--done">\u0110\u00e3 b\u1ea3o h\u00e0nh</button>`
            : '';
          return `<div class="qcag-mq-footer-left"><div class="${personClass}">${personLine}</div></div><div class="qcag-mq-footer-right qcag-warranty-btns">${btns}</div>`;
        }

        // ── Normal type: design creator / edited info + complete btn ──
        const createdBy = request.designCreatedBy || '';
        const createdAt = request.designCreatedAt || '';
        const lastEditedBy = request.designLastEditedBy || '';
        const lastEditedAt = request.designLastEditedAt || '';

        const displayCreator = createdBy || lastEditedBy || '';
        const displayCreatorTime = createdBy ? createdAt : (lastEditedAt || '');

        let showEdited = false;
        if (lastEditedBy) {
          if (createdBy) {
            try {
              const ca = createdAt ? new Date(createdAt).getTime() : 0;
              const la = lastEditedAt ? new Date(lastEditedAt).getTime() : 0;
              if (lastEditedBy !== createdBy || la > ca) showEdited = true;
            } catch (e) { if (lastEditedBy !== createdBy) showEdited = true; }
          } else {
            showEdited = false;
          }
        }

        const creatorLine = displayCreator
          ? `Thi\u1ebft K\u1ebf: ${escapeHtml(displayCreator)}${displayCreatorTime ? ' \u2022 ' + escapeHtml(new Date(displayCreatorTime).toLocaleString('vi-VN')) : ''}`
          : 'Thi\u1ebft K\u1ebf: Ch\u01b0a c\u00f3 ng\u01b0\u1eddi thi\u1ebft k\u1ebf';

        const editedLine = showEdited
          ? `Ch\u1ec9nh s\u1eeda: ${escapeHtml(lastEditedBy)}${lastEditedAt ? ' \u2022 ' + escapeHtml(new Date(lastEditedAt).toLocaleString('vi-VN')) : ''}`
          : 'Ch\u1ec9nh s\u1eeda: ch\u01b0a c\u00f3 ch\u1ec9nh s\u1eeda n\u00e0o';

        const creatorClass = displayCreator ? 'qcag-mq-created' : 'qcag-mq-created qcag-mq-empty';
        const editedClass = showEdited ? 'qcag-mq-edited' : 'qcag-mq-edited qcag-mq-empty';

        const cond = qcagCheckCompletionConditions(request);
        const isPendingEdit = qcagDesktopIsPendingEditRequest(request);
        const reqStatus = String(request.status || '').toLowerCase();
        const hasQuote = Boolean(request.quoteCode || request.quote_code || (request.bridge && (request.bridge.quote_code || request.bridge.quoteCode)));
        const isDone = (reqStatus === 'done' || reqStatus === 'processed' || reqStatus === 'quoted' || reqStatus === 'completed' || hasQuote) && !isPendingEdit;

        const showCompleteBtn = _qcagDesktopStatusFilter !== 'done';
        let finalBtnLabel = 'Hoàn thành';
        let completeDisabled = false;
        let completeTitle = '';
        let extraBtnClass = '';

        if (isDone) {
          finalBtnLabel = 'Đã hoàn thành';
          completeDisabled = true;
          completeTitle = 'Yêu cầu đã hoàn thành';
        } else if (cond.isSurveySizeIncomplete) {
          // Gộp trực tiếp cảnh báo vào button block: Chờ Khảo Sát
          finalBtnLabel = 'Chờ Khảo Sát';
          completeDisabled = true;
          completeTitle = 'Vui lòng xác nhận kích thước khảo sát trước khi hoàn thành';
          extraBtnClass = ' qcag-btn-waiting-survey';
        } else {
          finalBtnLabel = isPendingEdit
            ? 'Đã chỉnh sửa'
            : ((reqStatus === 'done' || reqStatus === 'processed' || reqStatus === 'quoted' || reqStatus === 'completed') ? 'Cập nhật MQ' : completeBtnLabel);
          completeDisabled = !cond.canComplete;
          if (!cond.canComplete) {
            completeTitle = isPendingEdit
              ? 'Vui lòng upload MQ thiết kế trước khi xác nhận đã chỉnh sửa'
              : 'Vui lòng upload MQ thiết kế trước khi hoàn thành';
          }
        }

        const btn = showCompleteBtn
          ? `<button onclick="qcagDesktopMarkProcessed()" class="qcag-complete-btn${completeDisabled ? ' qcag-complete-btn--disabled' : ''}${extraBtnClass}" ${completeDisabled ? `disabled title="${escapeHtml(completeTitle)}"` : ''}>${escapeHtml(finalBtnLabel)}</button>`
          : '';

        return `<div class="qcag-mq-footer-left"><div class="${creatorClass}">${creatorLine}</div><div class="${editedClass}">${editedLine}</div></div><div class="qcag-mq-footer-right">${btn}</div>`;
      })()}
                </div>
              </div>
            </div>

            <div class="qcag-subcard">
              <div class="qcag-card-title" style="display:flex;align-items:center;justify-content:space-between;">
                <span>Những thiết kế cũ của Outlet</span>
                ${(() => {
        return '';
      })()}
              </div>
              <div class="qcag-subcard-body" id="qcagOldDesignSection">
                ${(() => {
        try {
          _qcagOldDesignIdx = 0;
          const oldList = ksGetOldDesignsForOutlet(request);
          if (oldList.length === 0) return '<div class="qcag-detail-muted">Outlet này chưa có thiết kế nào hoàn thành</div>';
          return qcagRenderOldDesignViewer(oldList[0], 0, oldList.length);
        } catch (e) {
          console.error('qcagOldDesignSection render error', e);
          return '<div class="qcag-detail-muted">Outlet này chưa có thiết kế nào hoàn thành</div>';
        }
      })()}
              </div>
            </div>
          </div>
        </div>
      </div>

      <button id="qcagExpandCommentsTab" class="qcag-expand-comments-tab" onclick="qcagToggleComments()" type="button" ${_qcagCommentsCollapsed ? '' : 'style="display:none"'}>
        ${comments.length > 0 ? `<span class="qcag-comments-count-badge">${comments.length}</span>` : ''}
        <span class="qcag-expand-comments-tab-label">Bình luận ▸</span>
      </button>
      <div class="qcag-detail-right">
        <div class="qcag-chat-card">
          <div class="qcag-chat-head">
            <div class="qcag-chat-head-main">
              <div class="qcag-chat-head-icon" aria-hidden="true">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
                </svg>
              </div>
              <div class="qcag-chat-head-meta">
                <span class="qcag-chat-head-title">Trao đổi QCAG ↔ Sale</span>
                <span class="qcag-chat-head-sub">
                  <span class="qcag-chat-online-dot"></span>
                  <span class="qcag-chat-sale-name">${escapeHtml(chatSaleName)}</span>
                  <span class="qcag-chat-sub-sep">•</span>
                  <span class="qcag-chat-count-label">${comments.length} tin</span>
                </span>
              </div>
            </div>
            <button id="qcagCommentsToggleBtn" class="qcag-comments-toggle-btn" onclick="qcagToggleComments()" type="button" title="Thu gọn khung chat" aria-label="Thu gọn khung chat">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="9 18 15 12 9 6"></polyline>
              </svg>
            </button>
          </div>
          <div id="qcagChatBody" class="qcag-chat-body">
            <div id="qcagCommentTimeline" class="qcag-comment-timeline">
              ${comments.length > 0 ? comments.map((c, idx) => qcagDesktopCommentHtml(c, comments, idx)).join('') : '<div class="qcag-detail-muted">Chưa có bình luận</div>'}
            </div>
            <div class="qcag-chat-input-wrap">
              <div class="qcag-chat-composer" id="qcagChatComposer">
                <div id="qcagCommentUploadPreview" class="qcag-upload-preview hidden"></div>
                <textarea id="qcagCommentInput" rows="1" placeholder="Nhập tin nhắn trao đổi... (Enter để gửi)" oninput="qcagDesktopComposerInput(this)" onkeydown="qcagDesktopCommentKeyDown(event)"></textarea>
                <div class="qcag-composer-bottom">
                  <span class="qcag-composer-hint">Shift+Enter xuống dòng</span>
                  <div class="qcag-composer-actions">
                    <label class="qcag-attach-btn" title="Đính kèm ảnh">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"></path></svg>
                      <input type="file" accept="image/*" multiple onchange="qcagDesktopPickCommentImages(this)">
                    </label>
                    <button id="qcagSendCommentBtn" onclick="qcagDesktopSendComment()" class="qcag-send-plane-btn" type="button" title="Gửi tin nhắn (Enter)">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <line x1="22" y1="2" x2="11" y2="13"></line>
                        <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>
                      </svg>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

    qcagDesktopRenderCommentPreview();
    qcagDesktopAttachCommentPaste();

    if (prevLeftScroll > 0) {
      const newLeft = detailEl.querySelector('.qcag-detail-left');
      if (newLeft) newLeft.scrollTop = prevLeftScroll;
    }

    if (!_qcagCommentsCollapsed) {
      setTimeout(() => {
        const timeline = document.getElementById('qcagCommentTimeline');
        if (timeline) timeline.scrollTop = timeline.scrollHeight;
      }, 40);
    }

    qcagDesktopSyncReadStatus(request);

  } catch (err) {
    console.error('[openQCAGDesktopRequest] render error:', err);
    detailEl.innerHTML = `
      <div class="p-8 text-center text-gray-400 bg-gray-900/60 rounded-xl border border-red-500/30 m-4">
        <div class="text-red-400 font-bold mb-2">⚠️ Không thể hiển thị thông tin thẻ</div>
        <div class="text-xs font-mono text-gray-400">${escapeHtml(err.message || String(err))}</div>
      </div>
    `;
  }

  // ── Phase 2: background full-request fetch (only when not yet cached) ──
  // Fetches real image URLs to replace ['...'] placeholders, then refreshes
  // status-image and MQ-image sections in-place — no flicker, no scroll jump.
  const isSyntheticReq = !!(request && (request._isSynthetic || request.isQuoteOnly)) || String(id || '').startsWith('task-quote-') || String(id || '').startsWith('BG-');
  if (_needsFullFetch && !isSyntheticReq) {
    qcagDesktopGetFullRequest(id, true).then(full => {
      if (!full || _qcagDesktopCurrentId !== id) return;
      currentDetailRequest = full;
      if (_qcagDesktopOpenRequestSnapshot && (_qcagDesktopOpenRequestSnapshot.__backendId === id || _qcagDesktopOpenRequestSnapshot.id === id || _qcagDesktopOpenRequestSnapshot.tkCode === id)) {
        const fullIsPendingEdit = qcagDesktopIsPendingEditRequest(full);
        const isFinishedOrQuoted = !fullIsPendingEdit && ['quoted', 'done', 'completed', 'processed'].includes(String(full.status || '').toLowerCase());
        const frozenStatus = (isFinishedOrQuoted || fullIsPendingEdit) ? full.status : _qcagDesktopOpenRequestSnapshot.status;
        const frozenEditing = isFinishedOrQuoted ? null : (full.editingRequestedAt || _qcagDesktopOpenRequestSnapshot.editingRequestedAt || null);
        _qcagDesktopOpenRequestSnapshot = Object.assign({}, full, {
          status: frozenStatus,
          subStatus: fullIsPendingEdit ? 'pending_edit' : full.subStatus,
          sub_status: fullIsPendingEdit ? 'pending_edit' : full.sub_status,
          editingRequestedAt: frozenEditing
        });
      }
      if (qcagDesktopIsPendingEditRequest(full)) {
        const curOrig = full._originalDesignImagesBeforeEdit;
        if (!curOrig || curOrig === '[]' || qcagDesktopIsImagePlaceholder(curOrig)) {
          full._originalDesignImagesBeforeEdit = full.designImages || '[]';
          full._originalFilenameBeforeEdit = full.designFilename || '';
        }
      }
      // Refresh hiện trạng (status) images section
      const statusThumbEl = document.getElementById('qcagStatusThumbGrid');
      if (statusThumbEl) {
        const newSImgs = qcagDesktopPrepareRenderImageList(qcagDesktopParseJson(full.statusImages, []));
        if (newSImgs.length === 0) {
          statusThumbEl.innerHTML = '<span class="qcag-detail-muted">Đang trống</span>';
        } else {
          const enc = encodeURIComponent(JSON.stringify(newSImgs));
          const first = newSImgs[0];
          if (newSImgs.length === 1) {
            statusThumbEl.innerHTML = `<div class="qcag-gallery-rep" onclick="showImageFull('${first}',false)"><img src="${first}" alt="hiện trạng" onerror="_imgBrokenFallback(this)"></div>`;
          } else {
            statusThumbEl.innerHTML = `<div class="qcag-gallery-rep" onclick="qcagOpenGalleryEncoded('${enc}',0)"><img src="${first}" alt="hiện trạng" onerror="_imgBrokenFallback(this)"><div class="qcag-img-more">+${newSImgs.length - 1}</div></div>`;
          }
        }
      }

      // Refresh items section
      const itemsEl = document.getElementById('qcagItemsSection');
      if (itemsEl) {
        const fullItems = qcagDesktopParseJson(full.items, []);
        const canManage = qcagDesktopCanEditItems(full);
        itemsEl.innerHTML = qcagDesktopBuildItemsHtml(fullItems, canManage, full);
      }

      // Sync full item metadata back into allRequests and cache so list sorting/filtering remains consistent
      if (full) {
        const stillNeedsSurvey = qcagHasIncompleteSurveyItems(full);
        full.hasPendingSurvey = stillNeedsSurvey;
        full.has_pending_survey = stillNeedsSurvey;
        const inAll = (typeof allRequests !== 'undefined' && Array.isArray(allRequests)) ? allRequests.find(r => r.__backendId === id || r.id === id || (full.tkCode && (r.tkCode === full.tkCode || r.tk_code === full.tkCode))) : null;
        if (inAll) {
          inAll.hasPendingSurvey = stillNeedsSurvey;
          inAll.has_pending_survey = stillNeedsSurvey;
          if (full.items) inAll.items = full.items;
          if (full.comments) inAll.comments = full.comments;
          if (qcagDesktopIsPendingEditRequest(full)) {
            inAll.status = 'processing';
            inAll.subStatus = 'pending_edit';
            inAll.sub_status = 'pending_edit';
            inAll.hasEditRequest = true;
            inAll.isEditPending = true;
            if (full.editingRequestedAt || full.editing_requested_at) {
              inAll.editingRequestedAt = full.editingRequestedAt || full.editing_requested_at;
              inAll.editing_requested_at = inAll.editingRequestedAt;
            }
          }
          if (typeof assignStandardTags === 'function') inAll.standardTags = assignStandardTags(inAll);
        }
      }

      // Cập nhật lại badge trạng thái (Chờ khảo sát / Chờ thiết kế / ...) trên Header chi tiết và thẻ danh sách
      const newBadge = qcagDesktopStatusBadge(full);
      const detailBadgeEl = detailEl.querySelector('.qcag-detail-title-row .qcag-status-badge');
      if (detailBadgeEl && newBadge) {
        detailBadgeEl.className = `qcag-status-badge ${newBadge.cls}`;
        detailBadgeEl.textContent = newBadge.label;
      }
      const cardElForBadge = document.querySelector(`.qcag-request-item[data-req-id="${id}"]`) ||
        Array.from(document.querySelectorAll('.qcag-request-item')).find(el => el.getAttribute('onclick')?.includes(id));
      if (cardElForBadge && newBadge) {
        const cardBadgeEl = cardElForBadge.querySelector('.qcag-status-badge');
        if (cardBadgeEl) {
          cardBadgeEl.className = `qcag-status-badge ${newBadge.cls}`;
          cardBadgeEl.textContent = newBadge.label;
          const wrap = cardBadgeEl.parentElement;
          if (wrap) {
            const existingDot = wrap.querySelector('.qcag-edit-req-dot');
            if (newBadge.hasEditDot && !existingDot) {
              const dot = document.createElement('span');
              dot.className = 'qcag-edit-req-dot';
              dot.style.cssText = 'display:inline-block;width:8px;height:8px;border-radius:9999px;background-color:#f97316;flex-shrink:0;';
              dot.title = 'Có yêu cầu chỉnh sửa từ Sale';
              cardBadgeEl.insertAdjacentElement('beforebegin', dot);
            } else if (!newBadge.hasEditDot && existingDot) {
              existingDot.remove();
            }
          }
        }
      }

      // Refresh requester region and metadata
      const reqObj = qcagDesktopParseJson(full.requester, {});
      if (reqObj) {
        const regSpans = detailEl.querySelectorAll('.qcag-requester-grid div');
        regSpans.forEach(div => {
          const span = div.querySelector('span');
          if (span) {
            const label = span.textContent.trim();
            const strong = div.querySelector('strong');
            if (strong) {
              if (label === 'Khu vực' && (reqObj.region || full.region)) strong.textContent = qcagFormatRegionDisplay(reqObj.region || full.region);
              if (label === 'Tên Sale' && reqObj.saleName) strong.textContent = String(reqObj.saleName).toUpperCase();
              if (label === 'Mã Sale') {
                const sc = String(reqObj.saleCode || '').trim();
                strong.textContent = (!sc || sc.startsWith('USR_PHONE_') || sc.startsWith('USR_REQ_') || sc.startsWith('USR_')) ? '-' : sc;
              }
              if (label === 'SĐT Sale' && reqObj.phone) strong.textContent = reqObj.phone;
              if (label === 'Tên SS/SE' && reqObj.ssName) strong.textContent = String(reqObj.ssName).toUpperCase();
            }
          }
        });

        // Đồng bộ tức thì tên Sale và thông tin sang thẻ bên danh sách trái
        const cardEl = document.querySelector(`.qcag-request-item[data-req-id="${id}"]`) ||
          Array.from(document.querySelectorAll('.qcag-request-item')).find(el => el.getAttribute('onclick')?.includes(id));
        if (cardEl && reqObj.saleName) {
          const saleEl = cardEl.querySelector('.qcag-sale-name-highlight');
          if (saleEl) saleEl.textContent = String(reqObj.saleName).toUpperCase();
        }

        // Đồng bộ vào mảng bộ nhớ RAM allRequests
        if (typeof allRequests !== 'undefined' && Array.isArray(allRequests)) {
          const targetInAll = allRequests.find(r => (
            String(r.__backendId) === String(id) ||
            String(r.id) === String(id) ||
            String(r.tkCode) === String(id)
          ));
          if (targetInAll) {
            targetInAll.requester = full.requester;
            if (reqObj.saleName) targetInAll.saleName = reqObj.saleName;
          }
        }
      }

      // Refresh MQ / design / acceptance images + complete button state
      qcagDesktopRefreshMQInPlace(full);

      // Refresh delete request banner in-place
      const detailLeftEl = detailEl.querySelector('.qcag-detail-left');
      if (detailLeftEl) {
        const existingBanner = detailLeftEl.querySelector('.qcag-delete-alert-banner');
        if (full.deleteRequested) {
          const bannerHtml = qcagDesktopBuildDeleteRequestBannerHtml(full);
          if (existingBanner) {
            existingBanner.outerHTML = bannerHtml;
          } else {
            detailLeftEl.insertAdjacentHTML('afterbegin', bannerHtml);
          }
        } else if (existingBanner) {
          existingBanner.remove();
        }
      }

      // Refresh comment timeline & badge
      const timeline = document.getElementById('qcagCommentTimeline');
      const comments = qcagDesktopParseJson(full.comments, []);
      if (timeline) {
        timeline.innerHTML = comments.length > 0
          ? comments.map((c, idx) => qcagDesktopCommentHtml(c, comments, idx)).join('')
          : '<div class="qcag-detail-muted">Chưa có bình luận</div>';
        setTimeout(() => { if (timeline) timeline.scrollTop = timeline.scrollHeight; }, 30);
      }
      const expandTab = document.getElementById('qcagExpandCommentsTab');
      if (expandTab) {
        expandTab.innerHTML = `
          ${comments.length > 0 ? `<span class="qcag-comments-count-badge">${comments.length}</span>` : ''}
          <span class="qcag-expand-comments-tab-label">Bình luận ▸</span>
        `;
      }
      qcagDesktopSyncReadStatus(full);
    }).catch(() => { });
  }

  // Background refresh: fetch full data for old design entries so real image URLs replace
  // the '["..."]' placeholder that the list endpoint uses for bandwidth efficiency.
  (async () => {
    const snapshotId = _qcagDesktopCurrentId;
    const oldList = ksGetOldDesignsForOutlet(request);
    if (oldList.length === 0) return;
    const curOld = oldList[_qcagOldDesignIdx || 0] || oldList[0];
    if (curOld && curOld.__backendId && !_qcagDesktopFullRequestCache[curOld.__backendId]) {
      await qcagDesktopGetFullRequest(curOld.__backendId).catch(() => { });
      if (_qcagDesktopCurrentId !== snapshotId) return;
      const section = document.getElementById('qcagOldDesignSection');
      if (!section) return;
      const freshList = ksGetOldDesignsForOutlet(currentDetailRequest);
      if (freshList.length > 0) {
        section.innerHTML = qcagRenderOldDesignViewer(freshList[_qcagOldDesignIdx || 0], _qcagOldDesignIdx || 0, freshList.length);
      }
    }
  })().catch(() => { });
}

async function qcagDesktopUploadStatusImage(input) {
  if (!currentDetailRequest || !input) return;
  const files = Array.from(input.files || []);
  if (files.length === 0) return;
  input.value = '';

  // Capture request identity BEFORE any await — prevents saving to the wrong
  // request (e.g. TKy) if the user switches away from TKx while the async
  // compress/upload is still in flight.
  const targetRequest = currentDetailRequest;
  const targetId = targetRequest.__backendId;

  // If statusImages is still the list-endpoint placeholder '["..."]', fetch the real
  // GCS URLs from the server first to avoid losing existing hiện trạng photos.
  let baseStatusImages = targetRequest.statusImages;
  if (baseStatusImages === '["..."]' && window.dataSdk && typeof window.dataSdk.getOne === 'function') {
    try {
      const r = await window.dataSdk.getOne(targetId);
      if (r && r.isOk && r.data && r.data.statusImages && r.data.statusImages !== '["..."]' && r.data.statusImages !== '[]') {
        baseStatusImages = r.data.statusImages;
        // Update local store with real value so subsequent renders are correct
        const bsIdx = allRequests.findIndex(x => x.__backendId === targetId);
        if (bsIdx !== -1) allRequests[bsIdx] = Object.assign({}, allRequests[bsIdx], { statusImages: baseStatusImages });
      }
    } catch (e) { /* proceed with existing data */ }
  }
  const currentImgs = qcagDesktopPrepareRenderImageList(qcagDesktopParseJson(baseStatusImages, [])).slice();

  for (const file of files) {
    // Compress immediately (WebP preferred) — much faster upload
    let dataUrl;
    try {
      dataUrl = await _compressImageFile(file, 1600, 0.82);
    } catch (_) {
      dataUrl = await new Promise(resolve => {
        const reader = new FileReader();
        reader.onload = (e) => { dataUrl = e.target.result; resolve(); };
        reader.readAsDataURL(file);
      });
    }
    let imageUrl = dataUrl;
    if (window.dataSdk && window.dataSdk.uploadImage && targetId) {
      try {
        const uploaded = await window.dataSdk.uploadImage(
          dataUrl, file.name || 'status.jpg', targetId, 'hien-trang'
        );
        if (typeof uploaded === 'string' && uploaded.trim()) {
          imageUrl = uploaded.trim();
        }
      } catch (e) { /* keep base64 fallback */ }
    }
    currentImgs.push(imageUrl);
  }

  // Spread targetRequest for all non-image fields, override statusImages with the
  // correct up-to-date list (real existing URLs + newly uploaded).
  // Drop designImages/acceptanceImages if they are still the list-endpoint
  // placeholder so they are NOT sent to PATCH and do not clear real DB values.
  const updated = { ...targetRequest, statusImages: JSON.stringify(currentImgs), updatedAt: new Date().toISOString() };
  if (updated.designImages === '["..."]') delete updated.designImages;
  if (updated.acceptanceImages === '["..."]') delete updated.acceptanceImages;
  const ok = await qcagDesktopPersistRequest(updated, 'Đã thêm ảnh hiện trạng', true);
  if (ok) {
    // Only update the UI section for the request that was active when upload started.
    // If the user has navigated to a different request, skip the DOM update entirely.
    if (_qcagDesktopCurrentId !== targetId) return;
    const thumbGrid = document.getElementById('qcagStatusThumbGrid');
    if (thumbGrid) {
      const newImgs = qcagDesktopPrepareRenderImageList(currentImgs);
      if (newImgs.length === 0) {
        thumbGrid.innerHTML = '<span class="qcag-detail-muted">Đang trống</span>';
      } else {
        const enc = encodeURIComponent(JSON.stringify(newImgs));
        const first = newImgs[0];
        const more = newImgs.length - 1;
        if (newImgs.length === 1) {
          thumbGrid.innerHTML = `<div class="qcag-gallery-rep" onclick="showImageFull('${first}',false)"><img src="${first}" alt="hiện trạng" onerror="_imgBrokenFallback(this)"></div>`;
        } else {
          thumbGrid.innerHTML = `<div class="qcag-gallery-rep" onclick="qcagOpenGalleryEncoded('${enc}',0)"><img src="${first}" alt="hiện trạng" onerror="_imgBrokenFallback(this)"><div class="qcag-img-more">+${more}</div></div>`;
        }
      }
    }
    qcagDesktopRefreshMQInPlace(updated);
  }
}

async function qcagDesktopUploadMQ(input) {
  if (!currentDetailRequest || !input) return;
  const files = Array.from(input.files || []);
  if (files.length === 0) return;

  // Vị trí MQ thiết kế: Luôn lấy duy nhất 1 ảnh mới nhất
  const file = files[files.length - 1];

  // Ghi nhận targetRequest ngay trước async — bảo vệ đúng TK request
  const targetRequest = currentDetailRequest;
  const targetId = targetRequest.__backendId;
  const uploadToken = ++_qcagCurrentMqUploadToken;

  const isWarrantyReq = String((targetRequest.type || '')).toLowerCase() === 'warranty';

  // Nén ảnh nhanh (WebP/Canvas 2048px chất lượng 0.88, cực nhanh ~60ms, đọc rõ số đo MQ)
  let dataUrl;
  try {
    dataUrl = await _compressImageFile(file, 2048, 0.88);
  } catch (_) {
    dataUrl = await new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = (e) => resolve(e.target.result);
      reader.readAsDataURL(file);
    });
  }

  // Guard: Nếu user chuyển sang TK khác trong lúc nén thì hủy
  if (uploadToken !== _qcagCurrentMqUploadToken || _qcagDesktopCurrentId !== targetId) return;

  if (isWarrantyReq) {
    // Luồng bảo hành: upload nghiệm thu
    let imageUrl = dataUrl;
    if (window.dataSdk && window.dataSdk.uploadImage && targetId) {
      showToast('Đang upload ảnh nghiệm thu...');
      try {
        const uploaded = await window.dataSdk.uploadImage(
          dataUrl, file.name || 'accept.jpg', targetId, 'nghiem-thu'
        );
        if (typeof uploaded === 'string' && uploaded.trim()) {
          imageUrl = qcagDesktopNormalizeImageUrl(uploaded);
        } else if (uploaded && typeof uploaded.url === 'string' && uploaded.url.trim()) {
          imageUrl = qcagDesktopNormalizeImageUrl(uploaded.url);
        }
      } catch (e) {
        console.warn('[qcagDesktopUploadMQ] GCS upload failed for acceptance, keeping base64:', e);
      }
    }
    if (uploadToken !== _qcagCurrentMqUploadToken || _qcagDesktopCurrentId !== targetId) return;
    const existingAccept = qcagDesktopParseJson(currentDetailRequest.acceptanceImages, []);
    existingAccept.push(imageUrl);
    const updated = {
      ...currentDetailRequest,
      acceptanceImages: JSON.stringify(existingAccept),
      updatedAt: new Date().toISOString()
    };
    const ok = await qcagDesktopPersistRequest(updated, 'Đã upload ảnh nghiệm thu', true);
    if (ok && uploadToken === _qcagCurrentMqUploadToken) qcagDesktopRefreshMQInPlace(updated);
    if (input && input.value !== undefined) input.value = '';
    return;
  }

  // ── Luồng MQ thiết kế chuẩn Production (tham khảo G:\10. Code) ──
  const isPendingEdit = qcagDesktopIsPendingEditRequest(currentDetailRequest);

  // Bảo toàn ảnh gốc trước khi thay thế draft trong luồng chỉnh sửa để nút X luôn khôi phục đúng ảnh cũ
  if (isPendingEdit && (!currentDetailRequest._originalDesignImagesBeforeEdit || currentDetailRequest._originalDesignImagesBeforeEdit === '[]' || qcagDesktopIsImagePlaceholder(currentDetailRequest._originalDesignImagesBeforeEdit))) {
    if (currentDetailRequest.designImages && currentDetailRequest.designImages !== '[]' && !qcagDesktopIsImagePlaceholder(currentDetailRequest.designImages)) {
      currentDetailRequest._originalDesignImagesBeforeEdit = currentDetailRequest.designImages;
      currentDetailRequest._originalFilenameBeforeEdit = currentDetailRequest.designFilename || '';
    }
  }

  // 1. Phản hồi tức thì 0ms: Chuyển trạng thái sang 'processing' (chỉ giữ done/quoted nếu thẻ thực sự đang done/quoted và KHÔNG phải pending_edit)
  // Tuyệt đối KHÔNG tự hoàn thành khi đang ở trạng thái processing hoặc đang chờ chỉnh sửa
  const _existingSt = String((currentDetailRequest && currentDetailRequest.status) || '').toLowerCase();
  const _isAlreadyDone = !isPendingEdit && _existingSt !== 'processing' && _existingSt !== 'new' && (
    _existingSt === 'done' || _existingSt === 'processed' || _existingSt === 'quoted' || _existingSt === 'completed'
  );
  const _targetUploadStatus = _isAlreadyDone ? _existingSt : 'processing';

  currentDetailRequest.status = _targetUploadStatus;
  currentDetailRequest.designImages = JSON.stringify([dataUrl]);
  currentDetailRequest.designFilename = file.name;
  currentDetailRequest._mqReplacedDuringEdit = true;

  const idxPreview = allRequests.findIndex(r => r.__backendId === targetId);
  if (idxPreview !== -1) {
    allRequests[idxPreview].status = _targetUploadStatus;
    allRequests[idxPreview].designImages = currentDetailRequest.designImages;
    allRequests[idxPreview].designFilename = file.name;
    allRequests[idxPreview]._mqReplacedDuringEdit = true;
  }
  if (typeof _qcagDesktopFullRequestCache !== 'undefined' && _qcagDesktopFullRequestCache[targetId]) {
    _qcagDesktopFullRequestCache[targetId].status = _targetUploadStatus;
    _qcagDesktopFullRequestCache[targetId].designImages = currentDetailRequest.designImages;
    _qcagDesktopFullRequestCache[targetId].designFilename = file.name;
    _qcagDesktopFullRequestCache[targetId]._mqReplacedDuringEdit = true;
  }

  // Cập nhật giao diện in-place: preview MQ, mở khóa nút Hoàn thành và cập nhật badge thẻ bên trái
  // Tuyệt đối không gọi renderQCAGDesktopList() ở đây để giữ nguyên vị trí cuộn danh sách (không bị nhảy về top)
  qcagDesktopRefreshMQInPlace(currentDetailRequest);

  // 2. Upload GCS nền: Tạo promise tải nền để qcagDesktopMarkProcessed có thể tái sử dụng ngay lập tức
  let finalImageUrl = dataUrl;
  if (window.dataSdk && window.dataSdk.uploadImage && targetId) {
    showToast('Đang tải MQ lên cloud...', 2000);
    const mqSubfolder = 'mq-' + String(targetRequest.outletCode || 'OUTLET')
      .replace(/[^a-zA-Z0-9]/g, '-').replace(/-{2,}/g, '-').replace(/^-|-$/g, '').slice(0, 32);
    _qcagActiveMqUploadPromise = (async () => {
      try {
        const uploaded = await window.dataSdk.uploadImage(
          dataUrl, file.name || 'mq.webp', targetId, mqSubfolder
        );
        if (typeof uploaded === 'string' && uploaded.trim()) {
          return qcagDesktopNormalizeImageUrl(uploaded);
        } else if (uploaded && typeof uploaded.url === 'string' && uploaded.url.trim()) {
          return qcagDesktopNormalizeImageUrl(uploaded.url);
        }
      } catch (e) {
        console.warn('[qcagDesktopUploadMQ] GCS upload failed, fallback to base64:', e);
      }
      return dataUrl;
    })();

    finalImageUrl = await _qcagActiveMqUploadPromise;
    _qcagActiveMqUploadPromise = null;
  }

  // Guard sau async upload: user chuyển sang yêu cầu khác thì dừng
  if (uploadToken !== _qcagCurrentMqUploadToken || _qcagDesktopCurrentId !== targetId) return;

  // Nếu người dùng đã bấm "Hoàn thành" trong lúc upload GCS đang chạy, tuyệt đối không ghi đè lại status 'processing'
  const curSt = String((currentDetailRequest && currentDetailRequest.status) || '').toLowerCase();
  if (_qcagMarkProcessedInFlight || curSt === 'done' || curSt === 'processed') {
    if (input && input.value !== undefined) input.value = '';
    return;
  }

  const now = new Date().toISOString();
  const updated = {
    ...currentDetailRequest,
    designImages: JSON.stringify([finalImageUrl]),
    designFilename: file.name,
    designUpdatedAt: now,
    _mqReplacedDuringEdit: true,
    designLastEditedBy: currentSession ? (currentSession.fullname || currentSession.name || currentSession.saleName || currentSession.phone || 'QCAG') : 'QCAG',
    designLastEditedAt: now,
    editingRequestedAt: isPendingEdit
      ? (currentDetailRequest.editingRequestedAt || now)
      : null,
    status: _targetUploadStatus,
    updatedAt: now
  };

  // Ghi nhận mốc thời gian để chặn vòng lặp giật lag từ websocket realtime
  window._qcagLastOptimisticSaveTs = Date.now();
  window._qcagLastOptimisticSaveId = targetId;

  // Luồng chỉnh sửa: chỉ preview draft in-memory để Designer xem trước,
  // TUYỆT ĐỐI không persist đè lên database cho đến khi người dùng bấm xác nhận "Đã chỉnh sửa"
  if (isPendingEdit) {
    currentDetailRequest.designImages = JSON.stringify([finalImageUrl]);
    currentDetailRequest.designFilename = file.name;
    currentDetailRequest.designUpdatedAt = now;
    currentDetailRequest._mqReplacedDuringEdit = true;
    currentDetailRequest._pendingNewMqUrl = finalImageUrl;

    if (typeof _qcagDesktopFullRequestCache !== 'undefined' && _qcagDesktopFullRequestCache[targetId]) {
      _qcagDesktopFullRequestCache[targetId].designImages = currentDetailRequest.designImages;
      _qcagDesktopFullRequestCache[targetId].designFilename = file.name;
      _qcagDesktopFullRequestCache[targetId]._mqReplacedDuringEdit = true;
      _qcagDesktopFullRequestCache[targetId]._pendingNewMqUrl = finalImageUrl;
      _qcagDesktopFullRequestCache[targetId]._originalDesignImagesBeforeEdit = currentDetailRequest._originalDesignImagesBeforeEdit;
    }
    if (typeof allRequests !== 'undefined' && Array.isArray(allRequests)) {
      const idxAll = allRequests.findIndex(r => r.__backendId === targetId);
      if (idxAll !== -1) {
        allRequests[idxAll].designImages = currentDetailRequest.designImages;
        allRequests[idxAll].designFilename = file.name;
        allRequests[idxAll]._mqReplacedDuringEdit = true;
      }
    }

    qcagDesktopRefreshMQInPlace(currentDetailRequest);
    showToast('Đã tải preview ảnh mới — nhấn "Đã chỉnh sửa" để thay thế vĩnh viễn', 3000);
    if (input && input.value !== undefined) input.value = '';
    return;
  }

  // Persist chuẩn qua qcagDesktopPersistRequest (skipRerender: true để tránh re-render giật lag)
  const ok = await qcagDesktopPersistRequest(
    updated,
    'Đã tải MQ lên — nhấn "Hoàn thành" để xác nhận',
    true
  );

  if (ok && uploadToken === _qcagCurrentMqUploadToken) {
    qcagDesktopRefreshMQInPlace(updated);
  }
  if (input && input.value !== undefined) input.value = '';
}

async function qcagDesktopUpdateStatus(status) {
  if (!currentDetailRequest) return;
  const normalized = String(status || 'pending');
  const updated = { ...currentDetailRequest, status: normalized, updatedAt: new Date().toISOString() };
  await qcagDesktopPersistRequest(updated, 'Đã cập nhật trạng thái');
}

async function qcagDesktopMarkProcessed() {
  if (!currentDetailRequest) return;
  // Prevent double-click / concurrent calls
  if (_qcagMarkProcessedInFlight) return;
  _qcagMarkProcessedInFlight = true;

  // Disable button immediately so user gets instant visual feedback
  const _completeBtnEl = document.querySelector('.qcag-complete-btn');
  if (_completeBtnEl) {
    _completeBtnEl.disabled = true;
    _completeBtnEl.classList.add('qcag-complete-btn--disabled');
  }

  try {
    const isPendingEdit = qcagDesktopIsPendingEditRequest(currentDetailRequest);
    // Must have MQ before marking done
    const designImgs = qcagDesktopParseJson(currentDetailRequest.designImages, []);
    if (!designImgs || designImgs.length === 0) {
      showToast(isPendingEdit
        ? 'Vui lòng upload MQ thiết kế trước khi xác nhận đã chỉnh sửa'
        : 'Vui lòng upload MQ thiết kế trước khi hoàn thành');
      qcagDesktopRefreshMQInPlace(currentDetailRequest);
      return;
    }
    if (isPendingEdit) {
      const hasNewMq = Boolean(currentDetailRequest._mqReplacedDuringEdit);
      if (!hasNewMq) {
        showToast('Vui lòng upload bản vẽ MQ mới thay thế trước khi xác nhận đã chỉnh sửa');
        qcagDesktopRefreshMQInPlace(currentDetailRequest);
        return;
      }
    }
    const isMenuWallReq = typeof qcagIsMenuWallRequest === 'function' && qcagIsMenuWallRequest(currentDetailRequest);
    const isSurveySizeIncomplete = !isMenuWallReq && qcagDesktopIsSurveySizeIncomplete(currentDetailRequest);
    if (isSurveySizeIncomplete) {
      showToast('Vui lòng xác nhận kích thước khảo sát trước khi hoàn thành');
      qcagDesktopRefreshMQInPlace(currentDetailRequest);
      return;
    }

    // ── Upload any remaining base64 MQ images to GCS if needed ──────────
    const _confirmBackendId = currentDetailRequest.__backendId;
    let finalDesignImages = designImgs.slice();

    // Tận dụng promise upload đang chạy nếu người dùng vừa chọn ảnh xong bấm Hoàn thành ngay (triệt tiêu upload kép)
    if (_qcagActiveMqUploadPromise) {
      try {
        const gcsUrl = await _qcagActiveMqUploadPromise;
        if (gcsUrl && !gcsUrl.startsWith('data:')) {
          finalDesignImages = [gcsUrl];
        }
      } catch (_) { }
    }

    if (finalDesignImages.some(img => typeof img === 'string' && img.startsWith('data:'))
      && window.dataSdk && window.dataSdk.uploadImage && _confirmBackendId) {
      showToast('Đang lưu MQ lên cloud...');
      const mqSubfolder = 'mq-' + String(currentDetailRequest.outletCode || 'OUTLET')
        .replace(/[^a-zA-Z0-9]/g, '-').replace(/-{2,}/g, '-').replace(/^-|-$/g, '').slice(0, 32);
      const uploadedImgs = [];
      for (const img of finalDesignImages) {
        if (typeof img === 'string' && img.startsWith('data:')) {
          try {
            const uploaded = await window.dataSdk.uploadImage(img, 'mq.webp', _confirmBackendId, mqSubfolder);
            if (typeof uploaded === 'string' && uploaded.trim()) {
              uploadedImgs.push(qcagDesktopNormalizeImageUrl(uploaded));
            } else if (uploaded && typeof uploaded.url === 'string' && uploaded.url.trim()) {
              uploadedImgs.push(qcagDesktopNormalizeImageUrl(uploaded.url));
            } else {
              uploadedImgs.push(img);
            }
          } catch (e) {
            console.warn('[qcagDesktopMarkProcessed] GCS upload failed, keeping base64:', e);
            uploadedImgs.push(img);
          }
        } else {
          uploadedImgs.push(img);
        }
      }
      finalDesignImages = uploadedImgs;
      if (!currentDetailRequest || currentDetailRequest.__backendId !== _confirmBackendId) {
        showToast('Đã hủy xác nhận: chuyển sang yêu cầu khác trong lúc đang lưu');
        return;
      }
    }

    const comments = qcagDesktopParseJson(currentDetailRequest.comments, []);
    if (isPendingEdit) {
      // Chống duplicate: Chỉ push nếu tin nhắn cuối cùng chưa phải là edit-resolved vừa tạo
      const lastC = comments.length > 0 ? comments[comments.length - 1] : null;
      const isAlreadyResolvedLast = lastC && (lastC.commentType === 'edit-resolved' || String(lastC.text || '').includes('đã chỉnh sửa xong'));
      if (!isAlreadyResolvedLast) {
        const activeDesigner = (currentSession && (currentSession.name || currentSession.fullname || currentSession.username))
          || (currentDetailRequest && (currentDetailRequest.designLastEditedBy || currentDetailRequest.design_last_edited_by || currentDetailRequest.designerName))
          || 'QCAG';
        comments.push({
          authorRole: 'qcag',
          authorName: activeDesigner,
          commentType: 'edit-resolved',
          text: 'QCAG đã chỉnh sửa xong theo yêu cầu của Sale Heineken.',
          readBy: [],
          createdAt: new Date().toISOString()
        });
      }
    }

    // Dọn dẹp triệt để tin nhắn edit-resolved trùng lặp liên tiếp (nếu từng bị click nhiều lần)
    const dedupedComments = [];
    for (let i = 0; i < comments.length; i++) {
      const cur = comments[i];
      const prev = dedupedComments[dedupedComments.length - 1];
      if (prev && cur && cur.commentType === 'edit-resolved' && prev.commentType === 'edit-resolved' && cur.text === prev.text) {
        continue; // Bỏ qua tin nhắn trùng lặp liên tiếp
      }
      dedupedComments.push(cur);
    }
    const now = new Date().toISOString();
    // If this is the first time a MQ is confirmed (complete), record the creator
    const extraFields = {};
    const sessionDesignerName = currentSession ? (currentSession.fullname || currentSession.name || currentSession.saleName || currentSession.phone || 'QCAG') : 'QCAG';
    const sessionDesignerId = currentSession ? (currentSession.id || currentSession.username || '') : '';
    extraFields.designerId = sessionDesignerId || (currentDetailRequest.designerId || '');
    if (!currentDetailRequest.designCreatedBy) {
      extraFields.designCreatedBy = sessionDesignerName;
      extraFields.designCreatedAt = now;
    } else {
      extraFields.designCreatedBy = currentDetailRequest.designCreatedBy;
    }
    // If this was an edit flow, record the last editor and increment revision counter
    if (isPendingEdit) {
      extraFields.designLastEditedBy = sessionDesignerName;
      extraFields.designLastEditedAt = now;
      extraFields.editRevisionCount = (currentDetailRequest.editRevisionCount || 0) + 1;
    }

    // Đảm bảo MQ thiết kế luôn là 1 ảnh duy nhất
    const isWarrantyReq = String((currentDetailRequest.type || '')).toLowerCase() === 'warranty';
    if (!isWarrantyReq && finalDesignImages.length > 0) {
      finalDesignImages = [finalDesignImages[finalDesignImages.length - 1]];
    }

    // Build PATCH payload with ONLY changed fields
    const _finalDesignImgStr = JSON.stringify(finalDesignImages);
    const patchPayload = {
      __backendId: currentDetailRequest.__backendId,
      _isExplicitStatusConfirm: true,
      status: 'done',
      subStatus: null,
      sub_status: null,
      processedAt: now,
      updatedAt: now,
      editingRequestedAt: null,
      editing_requested_at: null,
      hasEditRequest: false,
      isEditPending: false,
      productionApprovalStatus: 'approved',
      production_approval_status: 'approved',
      comments: JSON.stringify(dedupedComments),
      designImages: _finalDesignImgStr,
      designFilename: currentDetailRequest.designFilename || '',
      mqRevisedAt: isPendingEdit ? now : (currentDetailRequest.mqRevisedAt || null),
      quotePendingRevision: isPendingEdit ? true : false,
      ...extraFields
    };

    // Save pre-confirm snapshot for rollback
    const _rollbackRequest = { ...currentDetailRequest };
    const updated = {
      ...currentDetailRequest,
      ...patchPayload,
      mqRevisedAt: isPendingEdit ? now : (currentDetailRequest.mqRevisedAt || null),
      quotePendingRevision: isPendingEdit ? true : false,
      subStatus: null,
      sub_status: null,
      hasEditRequest: false,
      isEditPending: false,
      editingRequestedAt: null,
      editing_requested_at: null,
      _mqReplacedDuringEdit: false,
      _pendingNewMqUrl: null,
      _originalDesignImagesBeforeEdit: null,
      productionApprovalStatus: 'approved',
      production_approval_status: 'approved'
    };

    // Đồng bộ tức thì bộ nhớ đệm RAM trạng thái duyệt sản xuất (triệt tiêu tình trạng nhảy ngược về 'Yêu cầu sửa')
    if (typeof window !== 'undefined' && window._qcagProductionApprovalStatusMap) {
      const keysToApprove = [
        updated.quoteCode, updated.quote_code,
        updated.tkCode, updated.tk_code,
        updated.outletCode, updated.outlet_code,
        updated.__backendId, updated.id
      ].filter(Boolean);
      for (const k of keysToApprove) {
        const cleanK = String(k).trim().toLowerCase().replace(/^bg[-_]?/i, '');
        const rawK = String(k).trim().toLowerCase();
        window._qcagProductionApprovalStatusMap.set(cleanK, { status: 'approved' });
        window._qcagProductionApprovalStatusMap.set(rawK, { status: 'approved' });
      }
    }

    // Nếu đang trong Task Mode của Đơn hàng, cập nhật ngay quote tương ứng trong gói nhiệm vụ
    if (typeof _qcagCurrentTaskOrder !== 'undefined' && _qcagCurrentTaskOrder) {
      let tQuotes = [];
      if (Array.isArray(_qcagCurrentTaskOrder.quotes)) tQuotes = _qcagCurrentTaskOrder.quotes;
      else if (typeof _qcagCurrentTaskOrder.quotes === 'string') {
        try { tQuotes = JSON.parse(_qcagCurrentTaskOrder.quotes); } catch (_) { }
      }
      const curTk = String(updated.tkCode || updated.tk_code || '').trim().toLowerCase();
      const curQ = String(updated.quoteCode || updated.quote_code || '').trim().toLowerCase();
      const matchQ = tQuotes.find(q => {
        if (!q) return false;
        const qTk = String(q.tk_code || q.tkCode || '').trim().toLowerCase();
        const qCode = String(q.quote_code || q.quoteCode || '').trim().toLowerCase();
        return (qTk && curTk && qTk === curTk) || (qCode && curQ && qCode === curQ);
      });
      if (matchQ) {
        matchQ.productionApprovalStatus = 'approved';
        matchQ.status = 'approved';
        matchQ.hasEditRequest = false;
        matchQ.isPendingEdit = false;
        matchQ.editingRequestedAt = null;
      }
    }

    // Optimistically update local state & caches (0ms UI latency — chuẩn Production chính)
    const idxAll = allRequests.findIndex(r => r.__backendId === updated.__backendId);
    if (idxAll !== -1) allRequests[idxAll] = updated;
    currentDetailRequest = updated;
    _qcagDesktopFullRequestCache[updated.__backendId] = updated;
    // Cập nhật sạch cờ chỉnh sửa trên snapshot (chỉ giữ nguyên vị trí thẻ cho đến khi chọn thẻ khác, tuyệt đối không giữ pending_edit cũ)
    if (_qcagDesktopOpenRequestSnapshot && _qcagDesktopOpenRequestSnapshot.__backendId === updated.__backendId) {
      _qcagDesktopOpenRequestSnapshot = Object.assign({}, _qcagDesktopOpenRequestSnapshot, {
        subStatus: null,
        sub_status: null,
        hasEditRequest: false,
        isEditPending: false,
        editingRequestedAt: null,
        editing_requested_at: null,
        _mqReplacedDuringEdit: false,
        _pendingNewMqUrl: null,
        _originalDesignImagesBeforeEdit: null,
        designImages: updated.designImages,
        designFilename: updated.designFilename
      });
    }
    _qcagRequestsVersion += 1;
    _qcagRequestCodeCache.version = 0;

    // Ghi nhận mốc thời gian để chặn vòng lặp giật lag từ websocket realtime
    window._qcagLastOptimisticSaveTs = Date.now();
    window._qcagLastOptimisticSaveId = updated.__backendId;

    // Cập nhật giao diện in-place chuẩn mực như G:\10. Code:
    // Nút bấm lập tức chuyển sang "Đã hoàn thành" (disabled), badge thẻ bên trái chuyển "Đã duyệt" tại chỗ.
    // Không gọi renderQCAGDesktopList() ở đây để giữ nguyên scroll và giữ thẻ cố định tại chỗ.
    qcagDesktopRefreshMQInPlace(updated);
    if (typeof qcagDesktopUpdateFilterCounts === 'function') {
      qcagDesktopUpdateFilterCounts();
    }
    if (typeof qcagUpdateTaskCardChecklistBadge === 'function') {
      qcagUpdateTaskCardChecklistBadge(updated);
    }

    const actionLabel = isPendingEdit ? 'Đã chỉnh sửa MQ' : 'Đã hoàn thành MQ';
    showToast(actionLabel, 'done', 2500);

    // Persist: gửi slim PATCH payload lên backend theo đúng hàng đợi tuần tự (chống race condition sau khi sửa hạng mục)
    if (window.dataSdk) {
      const result = await _qcagEnqueueRequestPersist(
        patchPayload.__backendId || currentDetailRequest.id || currentDetailRequest.tkCode,
        () => window.dataSdk.update(patchPayload)
      );
      if (!result || !result.isOk) {
        showToast('Không thể cập nhật yêu cầu lên hệ thống', 'error');
        // Rollback optimistic update on failure
        const idxRb = allRequests.findIndex(r => r.__backendId === _rollbackRequest.__backendId);
        if (idxRb !== -1) allRequests[idxRb] = _rollbackRequest;
        currentDetailRequest = _rollbackRequest;
        _qcagDesktopFullRequestCache[_rollbackRequest.__backendId] = _rollbackRequest;
        _qcagDesktopOpenRequestSnapshot = JSON.parse(JSON.stringify(_rollbackRequest));
        qcagDesktopRefreshMQInPlace(_rollbackRequest);
        if (typeof renderQCAGDesktopList === 'function') renderQCAGDesktopList();
        return;
      }
    }

    // Push notification to Sale Heineken (kèm phản hồi trạng thái nhận thông báo của Sale)
    try {
      const reqObj = (() => { try { return JSON.parse(currentDetailRequest.requester || '{}'); } catch (_) { return {}; } })();
      const requesterPhone = reqObj.phone || null;
      const requesterSaleCode = reqObj.saleCode || null;
      const outletLabel = currentDetailRequest.outletName || currentDetailRequest.outletCode || 'Outlet';
      const pushTitle = isPendingEdit
        ? 'QCAG — Đã hoàn thành chỉnh sửa'
        : 'QCAG uploaded to MQ';
      const pushBody = isPendingEdit
        ? `Outlet "${outletLabel}" đã được QCAG chỉnh sửa xong. Vui lòng mở app để kiểm tra MQ.`
        : `Outlet "${outletLabel}" đã có MQ, vui lòng mở app để xem chi tiết`;
      const app2Base = (typeof window !== 'undefined' && window.API_BASE_URL)
        ? window.API_BASE_URL.replace(/\/+$/, '')
        : 'https://ks-backend-493469512136.asia-southeast1.run.app';
      const pushEndpoint = app2Base + '/api/ks/push/send';
      fetch(pushEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: pushTitle,
          body: pushBody,
          data: { backendId: currentDetailRequest.__backendId },
          phone: requesterPhone,
          saleCode: requesterSaleCode,
        })
      })
        .then(function (r) { return r && r.ok ? r.json() : null; })
        .then(function (res) {
          if (res && res.ok) {
            if (res.sent > 0) {
              const devText = res.sent > 1 ? ` (${res.sent} thiết bị)` : '';
              showToast(`${actionLabel} • Đã gửi thông báo tới Sale${devText}`, 'done', 3500);
            } else {
              showToast(`${actionLabel} • Sale chưa kích hoạt nhận thông báo`, 'done', 4000);
            }
          } else {
            showToast(`${actionLabel} • Chưa thể gửi thông báo tới Sale`, 'done', 3500);
          }
        })
        .catch(function (e) {
          console.warn('[push] confirm push error (non-fatal):', e);
        });
    } catch (pushErr) {
      console.warn('[push] confirm-done push error (non-fatal):', pushErr);
    }

  } finally {
    _qcagMarkProcessedInFlight = false;
    _qcagActiveMqUploadPromise = null;
    if (typeof qcagDesktopRefreshMQInPlace === 'function' && currentDetailRequest) {
      qcagDesktopRefreshMQInPlace(currentDetailRequest);
    }
  }
}

async function qcagDesktopMarkWarrantyResult(outOfScope) {
  if (!currentDetailRequest) return;
  const isDark = document.documentElement.classList.contains('theme-dark')
    || document.documentElement.getAttribute('data-theme') === 'dark';
  const cardBg = isDark ? '#0b1220' : '#ffffff';
  const cardBdr = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.04)';
  const textColor = isDark ? '#e6eef8' : '#111827';
  const subColor = isDark ? '#9ca3af' : '#6b7280';
  const inputBg = isDark ? 'rgba(255,255,255,0.05)' : '#f9fafb';
  const inputBdr = isDark ? 'rgba(255,255,255,0.12)' : '#d1d5db';
  const cancelBg = isDark ? 'rgba(255,255,255,0.06)' : '#f3f4f6';
  const cancelClr = isDark ? '#e6eef8' : '#374151';
  const confirmColor = outOfScope ? '#f97316' : '#059669';

  const title = outOfScope ? 'Xác nhận: Ngoài phạm vi BH' : 'Xác nhận: Đã bảo hành';
  const btnLabel = outOfScope ? 'Ngoài phạm vi BH' : 'Đã bảo hành';
  const inputLabel = outOfScope ? 'Lý do ngoài phạm vi (sẽ hiển thị cạnh ảnh):' : 'Tên người bảo hành:';
  const inputPlaceholder = outOfScope ? 'Nhập lý do...' : 'Nhập tên người bảo hành...';
  const inputTag = outOfScope ? 'textarea' : 'input type="text"';
  const inputClose = outOfScope ? '</textarea>' : '';
  const inputExtra = outOfScope ? ' rows="3" style="resize:vertical"' : '';

  const result = await new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.55);backdrop-filter:blur(2px);z-index:9999;display:flex;align-items:center;justify-content:center';
    const inputHtml = outOfScope
      ? `<textarea id="_qcagWarrantyInput" rows="3" style="width:100%;box-sizing:border-box;padding:10px;border-radius:8px;border:1px solid ${inputBdr};background:${inputBg};color:${textColor};font-size:13px;resize:vertical;outline:none" placeholder="${inputPlaceholder}"></textarea>`
      : `<input id="_qcagWarrantyInput" type="text" style="width:100%;box-sizing:border-box;padding:10px;border-radius:8px;border:1px solid ${inputBdr};background:${inputBg};color:${textColor};font-size:13px;outline:none" placeholder="${inputPlaceholder}">`;
    overlay.innerHTML =
      `<div style="background:${cardBg};border:1px solid ${cardBdr};border-radius:16px;padding:24px 20px 20px;max-width:440px;width:88%;box-shadow:0 20px 60px rgba(0,0,0,0.4)">` +
      `<p style="margin-bottom:4px;font-size:15px;font-weight:700;color:${textColor}">${title}</p>` +
      `<p style="margin-bottom:14px;font-size:12px;color:${subColor}">${inputLabel}</p>` +
      inputHtml +
      `<div style="display:flex;gap:8px;margin-top:14px">` +
      `<button id="_wCancelBtn" style="flex:1;padding:11px;border-radius:10px;background:${cancelBg};border:1px solid ${inputBdr};cursor:pointer;font-size:14px;font-weight:500;color:${cancelClr}">Hủy</button>` +
      `<button id="_wConfirmBtn" style="flex:1;padding:11px;border-radius:10px;background:${confirmColor};color:#fff;border:none;cursor:pointer;font-size:14px;font-weight:600">${btnLabel}</button>` +
      `</div>` +
      `</div>`;
    document.body.appendChild(overlay);
    const cleanup = (val) => { document.body.removeChild(overlay); resolve(val); };
    overlay.querySelector('#_wConfirmBtn').onclick = () => {
      const v = (overlay.querySelector('#_qcagWarrantyInput').value || '').trim();
      cleanup({ confirmed: true, note: v });
    };
    overlay.querySelector('#_wCancelBtn').onclick = () => cleanup(null);
    overlay.onclick = (e) => { if (e.target === overlay) cleanup(null); };
    requestAnimationFrame(() => { const inp = overlay.querySelector('#_qcagWarrantyInput'); if (inp) inp.focus(); });
  });

  if (!result || !result.confirmed) return;

  const now = new Date().toISOString();
  const actorName = currentSession ? (currentSession.fullname || currentSession.name || currentSession.saleName || currentSession.phone || 'QCAG') : 'QCAG';
  const comments = qcagDesktopParseJson(currentDetailRequest.comments, []);
  comments.push({
    authorRole: 'qcag',
    authorName: 'Hệ thống',
    commentType: 'system',
    text: outOfScope
      ? `QCAG xác nhận ngoài phạm vi bảo hành${result.note ? ': ' + result.note : '.'}`
      : `QCAG xác nhận đã bảo hành xong. Người thực hiện: ${result.note || actorName}.`,
    readBy: [],
    createdAt: now
  });

  const updated = {
    ...currentDetailRequest,
    status: 'done',
    subStatus: null,
    sub_status: null,
    _isExplicitStatusConfirm: true,
    processedAt: now,
    updatedAt: now,
    warrantyOutOfScope: !!outOfScope,
    warrantyOutOfScopeNote: outOfScope ? (result.note || '') : '',
    warrantyPersonName: outOfScope ? '' : (result.note || actorName),
    comments: JSON.stringify(comments)
  };

  const label = outOfScope ? 'Ngoài phạm vi BH' : 'Đã bảo hành';
  await qcagDesktopPersistRequest(updated, label);
}

async function qcagDesktopPickCommentImages(input) {
  if (!input) return;
  const files = Array.from(input.files || []);
  input.value = '';
  for (const file of files) {
    // Compress immediately (WebP preferred)
    try {
      const dataUrl = await _compressImageFile(file, 1600, 0.82);
      _qcagDesktopPendingCommentImages.push(dataUrl);
    } catch (_) {
      // Fallback to raw base64
      await new Promise(resolve => {
        const reader = new FileReader();
        reader.onload = (e) => {
          _qcagDesktopPendingCommentImages.push(e.target.result);
          resolve();
        };
        reader.readAsDataURL(file);
      });
    }
  }
  qcagDesktopRenderCommentPreview();
}

async function qcagDesktopRemoveDesignImage(index) {
  if (!currentDetailRequest) return;
  // Hủy bỏ upload ngầm nếu đang có
  _qcagCurrentMqUploadToken++;
  _qcagActiveMqUploadPromise = null;

  const isPendingEdit = qcagDesktopIsPendingEditRequest(currentDetailRequest);
  if (isPendingEdit) {
    if (!currentDetailRequest._mqReplacedDuringEdit) {
      showToast('Ảnh cũ đang chờ chỉnh sửa không thể xóa — hãy upload ảnh MQ mới để thay thế');
      return;
    }
    // Luồng chỉnh sửa: Hủy ảnh mới draft, trả lại trạng thái ảnh cũ xám xịt có tag chờ chỉnh sửa
    const oldImgs = currentDetailRequest._originalDesignImagesBeforeEdit ||
      (_qcagDesktopOpenRequestSnapshot && _qcagDesktopOpenRequestSnapshot.designImages) ||
      '';
    const oldFilename = currentDetailRequest._originalFilenameBeforeEdit ||
      (_qcagDesktopOpenRequestSnapshot && _qcagDesktopOpenRequestSnapshot.designFilename) ||
      '';
    const hasValidOld = oldImgs && oldImgs !== '[]' && !qcagDesktopIsImagePlaceholder(oldImgs);
    if (!hasValidOld) {
      showToast('Không tìm thấy ảnh cũ để khôi phục');
      return;
    }

    currentDetailRequest.designImages = oldImgs;
    currentDetailRequest.designFilename = oldFilename;
    currentDetailRequest._mqReplacedDuringEdit = false;
    currentDetailRequest._pendingNewMqUrl = null;

    if (typeof _qcagDesktopFullRequestCache !== 'undefined' && currentDetailRequest.__backendId) {
      _qcagDesktopFullRequestCache[currentDetailRequest.__backendId] = currentDetailRequest;
    }
    if (typeof allRequests !== 'undefined' && Array.isArray(allRequests)) {
      const idxAll = allRequests.findIndex(r => r.__backendId === currentDetailRequest.__backendId);
      if (idxAll !== -1) {
        allRequests[idxAll].designImages = oldImgs;
        allRequests[idxAll].designFilename = oldFilename;
        allRequests[idxAll]._mqReplacedDuringEdit = false;
      }
    }

    qcagDesktopRefreshMQInPlace(currentDetailRequest);
    showToast('Đã hủy ảnh mới, khôi phục ảnh cũ để tham chiếu');
    return;
  }

  // Yêu cầu bình thường: đã hoàn thành thì không cho phép xóa
  const reqStatus = String(currentDetailRequest.status || '').toLowerCase();
  const isDone = (reqStatus === 'done' || reqStatus === 'processed' || reqStatus === 'quoted' || reqStatus === 'completed');
  if (isDone) {
    showToast('Yêu cầu đã hoàn thành, không thể xóa ảnh');
    return;
  }

  // Vị trí MQ thiết kế QCAG chỉ có 1 ảnh duy nhất: Xóa sạch toàn bộ ảnh MQ thành []
  const updated = {
    ...currentDetailRequest,
    designImages: JSON.stringify([]),
    designFilename: '',
    allowClearDesign: true,
    updatedAt: new Date().toISOString()
  };

  // Optimistic UI 0ms: Cập nhật giao diện ngay lập tức
  currentDetailRequest = updated;
  if (typeof _qcagDesktopFullRequestCache !== 'undefined' && updated.__backendId) {
    _qcagDesktopFullRequestCache[updated.__backendId] = updated;
  }
  if (typeof allRequests !== 'undefined' && Array.isArray(allRequests)) {
    const idxAll = allRequests.findIndex(r => r.__backendId === updated.__backendId);
    if (idxAll !== -1) allRequests[idxAll] = updated;
  }

  qcagDesktopRefreshMQInPlace(updated);

  // Gửi PATCH xóa sạch trên server và DB V12
  const ok = await qcagDesktopPersistRequest(updated, 'Đã xóa ảnh MQ', true);
  if (!ok) {
    showToast('Không thể cập nhật xóa ảnh trên server');
  }
}

async function qcagDesktopRemoveAcceptanceImage(index) {
  if (!currentDetailRequest) return;
  _qcagCurrentMqUploadToken++;
  _qcagActiveMqUploadPromise = null;

  const imgs = qcagDesktopParseJson(currentDetailRequest.acceptanceImages, []);
  if (!Array.isArray(imgs) || index < 0 || index >= imgs.length) return;
  imgs.splice(index, 1);
  const updated = {
    ...currentDetailRequest,
    acceptanceImages: JSON.stringify(imgs),
    updatedAt: new Date().toISOString()
  };

  // Optimistic UI 0ms
  currentDetailRequest = updated;
  qcagDesktopRefreshMQInPlace(updated);

  const ok = await qcagDesktopPersistRequest(updated, 'Đã xóa ảnh nghiệm thu', true);
  if (!ok) {
    showToast('Không thể cập nhật xóa ảnh trên server');
  }
}


function qcagDesktopRemovePendingCommentImage(index) {
  _qcagDesktopPendingCommentImages.splice(index, 1);
  qcagDesktopRenderCommentPreview();
}

function qcagDesktopCommentKeyDown(e) {
  if (e && e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    qcagDesktopSendComment();
  }
}

async function qcagDesktopSendComment() {
  if (!currentDetailRequest || !currentSession) return;
  const ta = document.getElementById('qcagCommentInput');
  if (!ta) return;

  const text = String(ta.value || '').trim();
  const pendingImgs = _qcagDesktopPendingCommentImages.slice();
  if (!text && pendingImgs.length === 0) {
    showToast('Nhập nội dung hoặc chọn hình trước khi gửi');
    return;
  }

  // Clear input immediately so user sees responsiveness
  ta.value = '';
  ta.style.height = 'auto';
  _qcagDesktopPendingCommentImages = [];
  qcagDesktopRenderCommentPreview();
  const sendBtn = document.getElementById('qcagSendCommentBtn');
  if (sendBtn) sendBtn.classList.remove('is-active');

  const reqId = currentDetailRequest.__backendId || currentDetailRequest.id || currentDetailRequest.tkCode;
  const senderDisplayName = currentSession.fullname || currentSession.name || currentSession.saleName || currentSession.phone || 'QCAG';
  let uploadedImgs = pendingImgs.slice();
  if (uploadedImgs.length > 0 && window.dataSdk && typeof window.dataSdk.uploadImage === 'function' && reqId) {
    uploadedImgs = await Promise.all(uploadedImgs.map(async (img, idx) => {
      if (typeof img === 'string' && img.startsWith('data:image')) {
        try {
          const u = await window.dataSdk.uploadImage(img, `comment_${Date.now()}_${idx}.webp`, reqId, 'comments');
          if (typeof u === 'string' && u.trim()) return u.trim();
          if (u && typeof u.url === 'string' && u.url.trim()) return u.url.trim();
        } catch (_) { }
      }
      return img;
    }));
  }

  const newComment = {
    authorRole: 'qcag',
    authorName: senderDisplayName,
    text,
    images: uploadedImgs,
    readBy: [],
    createdAt: new Date().toISOString()
  };

  try {
    const base = resolveApp2BackendUrl();
    const resp = await fetch(base + '/api/ks/requests/' + encodeURIComponent(reqId) + '/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        authorName: senderDisplayName,
        authorRole: 'qcag',
        noteType: 'comment',
        images: uploadedImgs
      })
    });
    const res = await resp.json().catch(() => null);
    if (res && res.ok && res.data) {
      Object.assign(newComment, res.data);
      if ((!Array.isArray(newComment.images) || newComment.images.length === 0) && uploadedImgs.length > 0) {
        newComment.images = uploadedImgs;
      }
    }
  } catch (e) {
    console.warn('[notes API fallback to local]', e);
  }

  // In-place memory and DOM update (Zero Full Re-render, Zero SSE Storm)
  const comments = qcagDesktopParseJson(currentDetailRequest.comments, []);
  comments.push(newComment);
  const commentsJson = JSON.stringify(comments);
  currentDetailRequest.comments = commentsJson;
  if (_qcagDesktopFullRequestCache[reqId]) {
    _qcagDesktopFullRequestCache[reqId].comments = commentsJson;
  }
  const idxAll = allRequests.findIndex(r => r.__backendId === reqId);
  if (idxAll !== -1) allRequests[idxAll].comments = commentsJson;

  const timeline = document.getElementById('qcagCommentTimeline');
  if (timeline) {
    timeline.innerHTML = comments.map((c, idx) => qcagDesktopCommentHtml(c, comments, idx)).join('');
    setTimeout(() => { if (timeline) timeline.scrollTop = timeline.scrollHeight; }, 30);
  }
  const expandTab = document.getElementById('qcagExpandCommentsTab');
  if (expandTab) {
    expandTab.innerHTML = `
      <span class="qcag-comments-count-badge">${comments.length}</span>
      <span class="qcag-expand-comments-tab-label">Bình luận ▸</span>
    `;
  }
  showToast('Đã gửi bình luận');
}

function syncQCAGDesktopMode() {
  if (!currentSession || !isQCAGSession()) return;
  if (shouldUseQCAGDesktop()) {
    openQCAGDesktop();
    return;
  }

  const desktopScreen = document.getElementById('qcagDesktopScreen');
  if (desktopScreen && desktopScreen.classList.contains('flex')) {
    showScreen('homeScreen');
  }
}

window.addEventListener('resize', () => {
  syncQCAGDesktopMode();
});

// --- QCAG gallery overlay helpers ---
function qcagOpenGalleryEncoded(encoded, startIndex) {
  try {
    const imgs = JSON.parse(decodeURIComponent(encoded || '[]'));
    qcagOpenGallery(Array.isArray(imgs) ? imgs : [], startIndex || 0);
  } catch (e) { console.error('qcagOpenGalleryEncoded', e); }
}

async function qcagCopyImageToClipboard(src, imgElement, btn) {
  // If called without imgElement but with btn (for backward compatibility)
  if (btn === undefined && imgElement && imgElement.tagName !== 'IMG') {
    btn = imgElement;
    imgElement = null;
  }

  try {
    if (!navigator.clipboard || !window.ClipboardItem) {
      if (typeof showToast === 'function') {
        showToast('Trình duyệt không hỗ trợ copy ảnh. Yêu cầu Desktop HTTPS hoặc localhost.');
      }
      return;
    }

    if (btn) btn.textContent = '...';

    const pngBlob = await qcagFetchImageAsPngBlob(src);
    await navigator.clipboard.write([
      new ClipboardItem({ 'image/png': pngBlob })
    ]);

    if (btn) btn.textContent = '✓ Đã copy';
    setTimeout(() => { if (btn) btn.textContent = '⎘ Copy'; }, 1800);
    if (typeof showToast === 'function') {
      showToast('Đã sao chép ảnh vào Clipboard! Bạn có thể dán (Ctrl+V) vào Corel / Illustrator / Zalo.');
    }
  } catch (e) {
    console.warn('Image copy failed:', e);
    const msg = e.message || '';
    if (typeof showToast === 'function') {
      showToast('Lỗi khi copy ảnh: ' + msg);
    }
    if (btn) btn.textContent = '✗ Lỗi';
    setTimeout(() => { if (btn) btn.textContent = '⎘ Copy'; }, 1800);
  }
}
// qcagCopyImageToClipboard removed — copy-image feature disabled
function qcagOpenGallery(images, startIndex) {
  qcagCloseGallery();
  const wrap = document.createElement('div');
  wrap.id = 'qcagGalleryOverlay';
  wrap.className = 'qcag-gallery-overlay';

  const closeBtn = document.createElement('button');
  closeBtn.className = 'qcag-gallery-close';
  closeBtn.textContent = '✕';
  closeBtn.onclick = function (e) { e.stopPropagation(); qcagCloseGallery(); };
  wrap.appendChild(closeBtn);

  const thumbs = document.createElement('div');
  thumbs.className = 'qcag-gallery-thumbs';
  images.forEach((src, i) => {
    const t = document.createElement('div');
    t.className = 'qcag-gallery-thumb';
    const img = document.createElement('img');
    img.src = src;
    img.alt = 'Ảnh ' + (i + 1);
    img.onclick = function (e) { e.stopPropagation(); try { showImageFull(images, false, i); } catch (err) { console.error(err); } };
    t.appendChild(img);
    // Copy button removed — feature disabled per request
    thumbs.appendChild(t);
  });

  wrap.appendChild(thumbs);

  // prevent clicks inside panel from reaching page (which could trigger logout buttons)
  thumbs.addEventListener('click', function (e) { e.stopPropagation(); });
  document.body.appendChild(wrap);

  // clicking outside the thumbnails panel (i.e. on the overlay) closes the gallery
  wrap.addEventListener('click', function (e) {
    if (e.target === wrap) qcagCloseGallery();
  });

  // focus + keyboard handling
  function onKey(e) { if (e.key === 'Escape') qcagCloseGallery(); }
  document.addEventListener('keydown', onKey);
  wrap._qcag_key = onKey;
}

function qcagCloseGallery() {
  const g = document.getElementById('qcagGalleryOverlay');
  if (!g) return;
  const k = g._qcag_key;
  if (k) document.removeEventListener('keydown', k);
  g.remove();
}

/* =====================================================
   NAV SIDEBAR & PANELS
   ===================================================== */

function qcagToggleNavSidebar() {
  const sidebar = document.getElementById('qcagNavSidebar');
  const backdrop = document.getElementById('qcagNavBackdrop');
  if (!sidebar) return;
  const isOpen = sidebar.classList.contains('is-open');
  if (isOpen) {
    sidebar.classList.remove('is-open');
    backdrop && backdrop.classList.add('hidden');
  } else {
    sidebar.classList.add('is-open');
    backdrop && backdrop.classList.remove('hidden');
  }
}

function qcagCloseNavSidebar() {
  const sidebar = document.getElementById('qcagNavSidebar');
  const backdrop = document.getElementById('qcagNavBackdrop');
  sidebar && sidebar.classList.remove('is-open');
  backdrop && backdrop.classList.add('hidden');
}


function qcagNavShowView(viewName) {
  qcagCloseNavSidebar();
  // Hide all panels first
  ['qcagNavListPanel', 'qcagNavMapPanel', 'qcagNavStatsPanel', 'qcagNavOrdersPanel'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  });
  if (viewName === 'list') {
    const panel = document.getElementById('qcagNavListPanel');
    if (!panel) return;
    panel.classList.remove('hidden');
    _qcagNavListSearchQ = '';
    _qcagNavListCurrentPage = 1;
    _qcagNavListSelected.clear();
    const si = document.getElementById('qcagNavListSearch');
    if (si) si.value = '';
    qcagNavRenderList();
  } else if (viewName === 'orders') {
    const panel = document.getElementById('qcagNavOrdersPanel');
    if (!panel) return;
    panel.classList.remove('hidden');
    const si = document.getElementById('qcagNavOrdersSearch');
    if (si) si.value = '';
    if (typeof qcagFetchProductionOrders === 'function') {
      qcagFetchProductionOrders().then(() => {
        if (typeof qcagRenderProductionOrdersTable === 'function') qcagRenderProductionOrdersTable();
      });
    }
  } else if (viewName === 'map') {
    const panel = document.getElementById('qcagNavMapPanel');
    if (!panel) return;
    panel.classList.remove('hidden');
    _qcagNavMapSearchQ = '';
    _qcagNavMapRegion = 'all';
    _qcagNavMapStatus = 'all';
    const si = document.getElementById('qcagNavMapSearch');
    if (si) si.value = '';
    const selS = document.getElementById('qcagMapStatusFilter');
    if (selS) selS.value = 'all';
    const bar = document.querySelector('.qcag-map-region-bar');
    if (bar) {
      bar.querySelectorAll('.qcag-map-reg-btn').forEach(btn => btn.classList.remove('active'));
      const allBtn = document.getElementById('qcagMapReg_all');
      if (allBtn) allBtn.classList.add('active');
    }
    // Defer so the panel is visible before Leaflet measures the container
    setTimeout(() => qcagNavRenderMap(), 100);
  } else if (viewName === 'stats') {
    const panel = document.getElementById('qcagNavStatsPanel');
    if (panel) {
      panel.classList.remove('hidden');
      if (typeof renderApp2StatsPanel === 'function') {
        renderApp2StatsPanel();
      }
    }
  }
}

function qcagNavClosePanel() {
  ['qcagNavListPanel', 'qcagNavMapPanel', 'qcagNavStatsPanel', 'qcagNavOrdersPanel'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  });
}

// ---------- LIST VIEW -----------------------------------
const _QCAG_LIST_PAGE_SIZE = 10;
let _qcagNavListSearchQ = '';
let _qcagNavListSearchDebounce = null;
let _qcagNavListStatusFilter = ''; // empty = all
let _qcagNavListRegionFilter = ''; // empty = all regions
let _qcagNavListCurrentPage = 1;
let _qcagNavListFiltered = []; // filtered rows cache
let _qcagNavListSelected = new Set(); // selected __backendId or indices
let _qcagNavListYearFilter = new Date().getFullYear(); // null = tất cả các năm
let _qcagNavListYearDropupYear = new Date().getFullYear();

function qcagNavListSetStatusFilter(btn, statusCls) {
  _qcagNavListStatusFilter = statusCls || '';
  _qcagNavListCurrentPage = 1;
  _qcagNavListSelected.clear();
  // update pill active states
  const bar = document.getElementById('qcagNavListFilterBar');
  if (bar) {
    bar.querySelectorAll('.qcag-nav-filter-pill').forEach(b => {
      const bStat = (b.dataset.status || '').toLowerCase();
      const targetStat = (_qcagNavListStatusFilter || '').toLowerCase();
      const isMatch = (bStat === targetStat) ||
        ((bStat === 'survey' || bStat === 'pending-survey') && (targetStat === 'survey' || targetStat === 'pending-survey'));
      b.classList.toggle('active', isMatch);
    });
  }
  qcagNavRenderList();
}

function qcagNavListSetRegionFilter(region) {
  _qcagNavListRegionFilter = region || '';
  _qcagNavListCurrentPage = 1;
  _qcagNavListSelected.clear();
  const bar = document.getElementById('qcagNavListRegionBar');
  if (bar) {
    bar.querySelectorAll('.qcag-nav-region-btn').forEach(b => {
      b.classList.toggle('active', (b.dataset.region || '') === _qcagNavListRegionFilter.toLowerCase());
    });
  }
  qcagNavRenderList();
}

function qcagNavListResetAllFilters() {
  _qcagNavListSearchQ = '';
  _qcagNavListStatusFilter = '';
  _qcagNavListRegionFilter = '';
  _qcagNavListCurrentPage = 1;
  _qcagNavListSelected.clear();

  const searchInput = document.getElementById('qcagNavListSearch');
  if (searchInput) searchInput.value = '';

  const regionBar = document.getElementById('qcagNavListRegionBar');
  if (regionBar) {
    regionBar.querySelectorAll('.qcag-nav-region-btn').forEach(b => {
      b.classList.toggle('active', (b.dataset.region || '') === '');
    });
  }

  const filterBar = document.getElementById('qcagNavListFilterBar');
  if (filterBar) {
    filterBar.querySelectorAll('.qcag-nav-filter-pill').forEach(b => {
      b.classList.toggle('active', (b.dataset.status || '') === '');
    });
  }

  qcagNavRenderList();
}

function qcagNavListOnSearch(val) {
  _qcagNavListSearchQ = (val || '').toLowerCase().trim();
  _qcagNavListCurrentPage = 1;
  _qcagNavListSelected.clear();
  if (_qcagNavListSearchDebounce) clearTimeout(_qcagNavListSearchDebounce);
  _qcagNavListSearchDebounce = setTimeout(() => {
    _qcagNavListSearchDebounce = null;
    _qcagNavListRender();
  }, 300);
}

function qcagNavListToggleAll(checked) {
  const page = _qcagNavListGetPage();
  page.forEach(({ r }) => {
    const key = r.__backendId || JSON.stringify(r);
    if (checked) _qcagNavListSelected.add(key);
    else _qcagNavListSelected.delete(key);
  });
  _qcagNavListRenderBody();
}

function qcagNavListToggleRow(key, checked) {
  if (checked) _qcagNavListSelected.add(key);
  else _qcagNavListSelected.delete(key);
  _qcagNavListRenderBody();
}

function qcagNavListToggleRowByKey(key) {
  if (_qcagNavListSelected.has(key)) _qcagNavListSelected.delete(key);
  else _qcagNavListSelected.add(key);
  _qcagNavListRenderBody();
}

function qcagNavListClearSelection() {
  _qcagNavListSelected.clear();
  _qcagNavListRenderBody();
}

function qcagNavListSelectAllVisible() {
  if (!_qcagNavListSelected) _qcagNavListSelected = new Set();

  const items = (_qcagNavListFiltered && _qcagNavListFiltered.length > 0)
    ? _qcagNavListFiltered
    : ((typeof allRequests !== 'undefined' ? allRequests : []) || []).map(r => ({ r }));

  items.forEach(item => {
    const r = item.r || item;
    const key = r.__backendId || JSON.stringify(r);
    _qcagNavListSelected.add(key);
  });

  _qcagNavListRenderBody();
}

function qcagNavListPrintPDF() {
  if (!_qcagNavListSelected || _qcagNavListSelected.size === 0) {
    alert('Vui lòng chọn ít nhất 1 dòng trong danh sách để in PDF.');
    return;
  }

  const reqs = (typeof allRequests !== 'undefined' ? allRequests : []) || [];
  const targets = reqs.filter(r => {
    const key = r.__backendId || JSON.stringify(r);
    return _qcagNavListSelected.has(key) || _qcagNavListSelected.has(r.__backendId);
  });

  if (!targets || targets.length === 0) {
    alert('Không tìm thấy dữ liệu yêu cầu được chọn để in PDF.');
    return;
  }

  const sheetsHtml = targets.map((r, idx) => {
    const requester = qcagDesktopParseJson(r.requester, {});
    const items = qcagDesktopParseJson(r.items, []);
    const itemArr = Array.isArray(items) ? items : [];
    const status = _qcagNavListBuildStatus(r);
    const isSurvey = (status.cls === 'survey' || (status.label || '').toLowerCase().includes('khảo sát'));

    const outletPhone = (
      r.outletPhone ||
      r.outlet_phone ||
      r.phone ||
      r.outletContactPhone ||
      r.contact_phone ||
      r.contactPhone ||
      (requester && (requester.outletPhone || requester.outlet_phone || requester.outletContactPhone)) ||
      ''
    ).trim();

    const salePhone = (
      requester.salePhone ||
      requester.sale_phone ||
      requester.phone ||
      r.salePhone ||
      r.sale_phone ||
      ''
    ).trim();

    const lat = parseFloat(r.outletLat);
    const lng = parseFloat(r.outletLng);
    const hasGps = !isNaN(lat) && !isNaN(lng) && lat !== 0 && lng !== 0;
    const mapsUrl = hasGps
      ? `https://www.google.com/maps?q=${lat},${lng}`
      : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(r.outletAddress || r.outletName || '')}`;
    const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=150x150&data=${encodeURIComponent(mapsUrl)}`;

    const dateStr = r.createdAt ? new Date(r.createdAt).toLocaleDateString('vi-VN') : '-';

    const addressStr = (
      r.outletAddress ||
      r.address ||
      r.outlet_address ||
      r.outletLocation ||
      r.fullAddress ||
      requester.address ||
      requester.outletAddress ||
      requester.outlet_address ||
      requester.fullAddress ||
      (r.street ? `${r.street}${r.district ? ', ' + r.district : ''}${r.province ? ', ' + r.province : ''}` : '') ||
      '-'
    ).trim() || '-';

    const itemsRowsHtml = itemArr.map((it, iIdx) => {
      const rawName = (it.type || it.itemType || it.item_type || it.category || it.title || it.name || '').trim();
      const name = escapeHtml(rawName || `Hạng mục ${iIdx + 1}`);
      const brand = escapeHtml(it.brand || r.brand || '-');
      const qty = it.quantity || it.qty || 1;
      const specs = escapeHtml(it.specs || it.note || it.description || it.specifications || '-');
      const subItem = escapeHtml(it.subType || it.subItem || it.secondaryCategory || '');

      let dimCellHtml = '';
      if (isSurvey) {
        dimCellHtml = `
          <div style="display:flex; align-items:center; justify-content:center; gap:4px;">
            <div style="width:48px; height:24px; border:1.5px solid #475569; border-radius:3px; background:#ffffff;"></div>
            <span style="font-weight:800; font-size:11px; color:#475569;">x</span>
            <div style="width:48px; height:24px; border:1.5px solid #475569; border-radius:3px; background:#ffffff;"></div>
          </div>
        `;
      } else {
        const w = it.width ? qcagFormatDim(it.width) : '';
        const h = it.height ? qcagFormatDim(it.height) : '';
        const dimStr = (w || h) ? `${w} x ${h}` : '-';
        dimCellHtml = `<span class="std-dim-text">${escapeHtml(dimStr)}</span>`;
      }

      let subItemCellHtml = '';
      if (isSurvey) {
        subItemCellHtml = `<div style="width:100%; height:24px; border:1.5px solid #475569; border-radius:3px; background:#ffffff;"></div>`;
      } else {
        subItemCellHtml = subItem || '-';
      }

      return `
        <tr>
          <td class="text-center font-bold">${iIdx + 1}</td>
          <td style="width: 185px; max-width: 185px; padding: 4px 5px;">
            <div class="item-name" style="font-size: 9.5px; font-weight: 700; color: #111827; line-height: 1.25; word-break: break-word;">${name}</div>
            <div class="item-brand" style="font-size: 8.5px; font-weight: 500; color: #4b5563; margin-top: 1px; line-height: 1.2; word-break: break-word;">Brand: <strong>${brand}</strong></div>
          </td>
          <td class="text-center font-bold">${qty}</td>
          <td class="text-center">${dimCellHtml}</td>
          <td class="text-center">${subItemCellHtml}</td>
          <td class="item-specs">${specs}</td>
        </tr>
      `;
    }).join('');

    return `
      <div class="print-page">
        <!-- Page Header with Official QCAG SVG Logo -->
        <div class="print-header">
          <div class="header-left" style="display:flex; align-items:center; gap:12px;">
            <img src="app/assets/qcag-logo.svg" style="height:36px; max-width:140px; object-fit:contain;" alt="QCAG Logo" />
            <div>
              <h2 class="company-title" style="font-size:14px; font-weight:700; color:#111827; margin:0; line-height:1.2;">QUẢNG CÁO AN GIANG</h2>
              <div style="font-size:11px; font-weight:700; color:#111827; letter-spacing:0.2px;">PHIẾU KHẢO SÁT & YÊU CẦU THI CÔNG</div>
              <div class="header-sub" style="font-size:10px; color:#4b5563;">Mã TK: <strong>${escapeHtml(r.tkCode || '-')}</strong> | Ngày tạo: ${escapeHtml(dateStr)}</div>
            </div>
          </div>
          <div class="header-right">
            ${isSurvey
        ? `<span class="badge-survey-print">PHIẾU KHẢO SÁT</span>`
        : `<span class="badge-status-print">${escapeHtml(status.label)}</span>`
      }
          </div>
        </div>

        <!-- Info Grid (Outlet & Sale & QR) -->
        <div class="info-grid-container">
          <div class="info-box outlet-box">
            <h3 class="box-title">THÔNG TIN ĐIỂM BÁN (OUTLET)</h3>
            <table class="info-table">
              <tr><td class="lbl">Tên điểm bán:</td><td class="val highlight">${escapeHtml(r.outletName || '-')}</td></tr>
              <tr><td class="lbl">Mã Outlet:</td><td class="val font-mono">${escapeHtml(r.outletCode || '-')}</td></tr>
              <tr><td class="lbl">SĐT Outlet:</td><td class="val">${escapeHtml(outletPhone || '-')}</td></tr>
              <tr><td class="lbl">Địa chỉ:</td><td class="val">${escapeHtml(addressStr)}</td></tr>
            </table>
          </div>

          <div class="info-box sale-box">
            <h3 class="box-title">THÔNG TIN NHÂN SỰ (SALE / SS)</h3>
            <table class="info-table">
              <tr><td class="lbl">Tên Sale:</td><td class="val highlight">${escapeHtml(requester.saleName || requester.phone || '-')}</td></tr>
              <tr><td class="lbl">SĐT Sale:</td><td class="val">${escapeHtml(salePhone || '-')}</td></tr>
              <tr><td class="lbl">Giám sát SS:</td><td class="val">${escapeHtml(requester.ssName || '-')}</td></tr>
              <tr><td class="lbl">Khu vực:</td><td class="val">${escapeHtml(qcagFormatRegionDisplay(requester.region || r.region) || '-')}</td></tr>
            </table>
          </div>

          <div class="info-box qr-box">
            <h3 class="box-title">ĐỊNH VỊ MAPS</h3>
            <div class="qr-code-wrap">
              <img src="${qrUrl}" alt="QR Code Maps" class="qr-img" />
              <div class="qr-hint">Quét QR mở Google Maps</div>
            </div>
          </div>
        </div>

        <!-- Items Table -->
        <div class="items-table-container">
          <h3 class="items-section-title">DANH SÁCH HẠNG MỤC CẦN ${isSurvey ? 'KHẢO SÁT / ĐO ĐẠC' : 'THI CÔNG'}</h3>
          <table class="print-items-table">
            <thead>
              <tr>
                <th style="width: 28px; text-align:center;">STT</th>
                <th style="width: 185px; text-align:left;">Tên Hạng Mục & Brand</th>
                <th style="width: 32px; text-align:center;">SL</th>
                <th style="width: 120px; text-align:center;">Kích Thước (R x C)</th>
                <th style="width: 120px; text-align:center;">Hạng Mục Phụ</th>
                <th>Ghi Chú / Quy Cách</th>
              </tr>
            </thead>
            <tbody>
              ${itemsRowsHtml || '<tr><td colspan="6" style="text-align:center; padding: 12px;">Chưa có hạng mục chi tiết.</td></tr>'}
            </tbody>
          </table>
        </div>

        <!-- Field Survey & Technical Notes Section -->
        <div class="survey-field-notes-container" style="display:grid; grid-template-columns: 1fr 1fr; gap:8px; margin-top:4px; margin-bottom:4px;">
          <div class="survey-field-box" style="border:1px solid #1e293b; border-radius:4px; padding:6px 8px; background:#ffffff !important; height:185px; min-height:185px; display:flex; flex-direction:column; justify-content:space-between;">
            <div>
              <div style="font-weight:700; font-size:10px; color:#111827; border-bottom:1px solid #1e293b; padding-bottom:3px; margin-bottom:6px; text-transform:uppercase;">
                PHƯƠNG THỨC & ĐIỀU KIỆN THI CÔNG
              </div>
              <div style="font-size:10.5px; color:#111827; display:grid; grid-template-columns: 1fr 1fr; gap:5px 12px; margin-bottom:6px; font-weight:500;">
                <div>[ &nbsp; ] Cần kéo điện xa</div>
                <div>[ &nbsp; ] Cần thang / giàn giáo</div>
                <div>[ &nbsp; ] Cần xe cẩu / nâng</div>
                <div>[ &nbsp; ] Cần tháo dỡ bảng cũ</div>
                <div>[ &nbsp; ] Thi công trên cao</div>
                <div>[ &nbsp; ] Cấm tải</div>
              </div>
              <div style="font-weight:700; font-size:10px; color:#111827; margin-bottom:2px;">Công cụ / Phương án đặc biệt:</div>
            </div>
            <div>
              <div class="dotted-line"></div>
              <div class="dotted-line"></div>
              <div class="dotted-line"></div>
              <div class="dotted-line"></div>
            </div>
          </div>

          <div class="survey-field-box" style="border:1px solid #1e293b; border-radius:4px; padding:6px 8px; background:#ffffff !important; height:185px; min-height:185px; display:flex; flex-direction:column;">
            <div style="font-weight:700; font-size:10px; color:#111827; border-bottom:1px solid #1e293b; padding-bottom:3px; margin-bottom:4px; width:100%; text-transform:uppercase; text-align:left;">
              SƠ ĐỒ VỊ TRÍ LẮP ĐẶT (VẼ TAY)
            </div>
            <div style="flex:1; width:100%; border:none; background:#ffffff !important;"></div>
          </div>
        </div>

        <!-- 5-Line Sign Content Section -->
        <div style="margin-top:4px; margin-bottom:4px;">
          <div style="font-weight:700; font-size:10px; color:#111827; margin-bottom:2px; text-transform:uppercase;">Nội dung bảng hiệu:</div>
          <div class="dotted-line"></div>
          <div class="dotted-line"></div>
          <div class="dotted-line"></div>
          <div class="dotted-line"></div>
          <div class="dotted-line"></div>
        </div>

        <!-- Extra Notes & Surveyor Recommendations (5 Dotted Lines) -->
        <div class="extra-notes-container" style="margin-top:4px; margin-bottom:4px;">
          <div class="extra-notes-title" style="font-weight:700; font-size:10px; color:#111827; margin-bottom:2px; text-transform:uppercase;">Yêu cầu thêm nếu có:</div>
          <div class="dotted-line"></div>
          <div class="dotted-line"></div>
          <div class="dotted-line"></div>
          <div class="dotted-line"></div>
          <div class="dotted-line"></div>
        </div>

        <!-- Footer Signatures -->
        <div class="print-footer-signatures">
          <div class="sig-box">
            <div>NGƯỜI LẬP PHIẾU</div>
            <div class="sig-note">(Ký & ghi rõ họ tên)</div>
          </div>
          <div class="sig-box">
            <div>ĐẠI DIỆN ĐIỂM BÁN</div>
            <div class="sig-note">(Ký & ghi rõ họ tên)</div>
          </div>
          <div class="sig-box">
            <div>NGƯỜI KHẢO SÁT</div>
            <div class="sig-note">(Ký & ghi rõ họ tên)</div>
          </div>
        </div>
      </div>
    `;
  }).join('');

  const printDocHtml = `
    <!DOCTYPE html>
    <html lang="vi">
    <head>
      <meta charset="UTF-8">
      <title>In PDF Danh Sách Yêu Cầu - QCAG</title>
      <style>
        @page {
          size: A4 portrait;
          margin: 6mm;
        }
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body {
          font-family: Arial, "Helvetica Neue", Helvetica, sans-serif;
          font-size: 10.5px;
          color: #111827;
          background: #ffffff;
          -webkit-print-color-adjust: exact;
          print-color-adjust: exact;
        }
        .print-page {
          page-break-after: always;
          break-after: page;
          height: 278mm;
          max-height: 278mm;
          padding: 4px 6px;
          position: relative;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          overflow: hidden;
        }
        .print-page:last-child {
          page-break-after: avoid;
          break-after: avoid;
        }
        
        .print-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          border-bottom: 1.5px solid #1e293b;
          padding-bottom: 4px;
          margin-bottom: 6px;
        }
        .company-title {
          font-size: 14px;
          font-weight: 700;
          color: #111827;
          margin: 0;
          line-height: 1.2;
        }
        .header-sub {
          font-size: 10px;
          color: #4b5563;
          margin-top: 1px;
        }
        .badge-survey-print, .badge-status-print {
          background: #ffffff !important;
          color: #111827 !important;
          border: 1px solid #1e293b !important;
          font-weight: 700;
          font-size: 10.5px;
          padding: 2px 8px;
          border-radius: 4px;
        }

        .info-grid-container {
          display: grid;
          grid-template-columns: 1.25fr 1.25fr 0.8fr;
          gap: 6px;
          margin-bottom: 6px;
        }
        .info-box {
          border: 1px solid #1e293b;
          border-radius: 4px;
          padding: 5px 7px;
          background: #ffffff !important;
        }
        .box-title {
          font-size: 10px;
          font-weight: 700;
          color: #111827;
          margin-bottom: 4px;
          border-bottom: 1px solid #1e293b;
          padding-bottom: 2px;
          text-transform: uppercase;
        }
        .info-table { width: 100%; border-collapse: collapse; font-size: 10px; }
        .info-table td { padding: 1.5px 0; vertical-align: top; }
        .info-table .lbl { width: 75px; color: #4b5563; font-weight: 500; }
        .info-table .val { color: #111827; font-weight: 600; }
        .info-table .val.highlight { color: #111827; font-weight: 700; font-size: 11px; }
        .font-mono { font-family: monospace; }

        .qr-box {
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          text-align: center;
        }
        .qr-code-wrap { text-align: center; }
        .qr-img { width: 72px; height: 72px; border: 1px solid #1e293b; border-radius: 4px; padding: 1px; background: #fff; }
        .qr-hint { font-size: 8.5px; color: #4b5563; margin-top: 2px; font-weight: 600; }

        .items-section-title {
          font-size: 10.5px;
          font-weight: 700;
          color: #111827;
          margin-bottom: 4px;
          text-transform: uppercase;
        }
        .print-items-table {
          width: 100%;
          border-collapse: collapse;
          font-size: 10px;
          margin-bottom: 6px;
        }
        .print-items-table th {
          background: #ffffff !important;
          color: #111827;
          font-weight: 700;
          text-transform: uppercase;
          font-size: 9.5px;
          padding: 5px 6px;
          border: 1px solid #1e293b;
        }
        .print-items-table td {
          padding: 4px 6px;
          border: 1px solid #334155;
          vertical-align: middle;
        }
        .text-center { text-align: center; }
        .font-bold { font-weight: 700; }
        .item-name { font-weight: 700; color: #111827; font-size: 11px; }
        .item-brand { font-size: 9.5px; color: #4b5563; margin-top: 1px; }

        .dotted-line {
          border-bottom: 1px dashed #4b5563;
          height: 16px;
          margin-bottom: 3px;
        }

        .print-footer-signatures {
          display: grid;
          grid-template-columns: 1fr 1fr 1fr;
          gap: 10px;
          margin-top: auto;
          padding-top: 6px;
          text-align: center;
          border-top: 1px solid #1e293b;
        }
        .sig-box {
          font-weight: 700;
          font-size: 10px;
          color: #111827;
        }
        .sig-note {
          font-weight: 400;
          font-size: 8.5px;
          color: #4b5563;
          margin-top: 1px;
          margin-bottom: 35px;
        }
      </style>
    </head>
    <body>
      ${sheetsHtml}
      <script>
        var isPrinted = false;
        function doPrint() {
          if (isPrinted) return;
          isPrinted = true;
          try { window.focus(); } catch(e) {}
          window.print();
        }
        function triggerPrintWhenImagesLoaded() {
          if (isPrinted) return;
          var imgs = Array.from(document.images);
          if (imgs.length === 0) {
            setTimeout(doPrint, 150);
            return;
          }
          var loadedCount = 0;
          function onImgDone() {
            loadedCount++;
            if (loadedCount >= imgs.length) {
              setTimeout(doPrint, 150);
            }
          }
          imgs.forEach(function(img) {
            if (img.complete && img.naturalWidth !== 0) {
              onImgDone();
            } else {
              img.onload = onImgDone;
              img.onerror = onImgDone;
            }
          });
          setTimeout(doPrint, 1200);
        }
        if (document.readyState === 'complete') {
          triggerPrintWhenImagesLoaded();
        } else {
          window.addEventListener('load', triggerPrintWhenImagesLoaded);
        }
      </script>
    </body>
    </html>
  `;

  let iframe = document.getElementById('qcagNavPrintIframe');
  if (!iframe) {
    iframe = document.createElement('iframe');
    iframe.id = 'qcagNavPrintIframe';
    iframe.style.position = 'fixed';
    iframe.style.top = '-9999px';
    iframe.style.left = '-9999px';
    iframe.style.width = '1px';
    iframe.style.height = '1px';
    iframe.style.border = '0';
    iframe.style.visibility = 'hidden';
    document.body.appendChild(iframe);
  }

  const pDoc = iframe.contentWindow.document;
  pDoc.open();
  pDoc.write(printDocHtml);
  pDoc.close();
}

function qcagNavListExportCSV() {
  const reqs = (typeof allRequests !== 'undefined' ? allRequests : []) || [];
  let targets = [];

  if (_qcagNavListSelected && _qcagNavListSelected.size > 0) {
    targets = reqs.filter(r => {
      const key = r.__backendId || JSON.stringify(r);
      return _qcagNavListSelected.has(key) || _qcagNavListSelected.has(r.__backendId);
    });
  } else if (_qcagNavListFiltered && _qcagNavListFiltered.length > 0) {
    targets = _qcagNavListFiltered.map(item => item.r || item);
  } else {
    targets = reqs;
  }

  if (!targets || targets.length === 0) {
    alert('Không có dữ liệu để xuất Excel.');
    return;
  }

  const rows = [
    ['STT', 'Mã TK', 'Ngày tạo', 'Khu vực', 'Sale', 'SĐT Sale', 'SS', 'Mã Outlet', 'Tên Outlet', 'SĐT Outlet', 'Địa chỉ', 'Brand', 'Trạng thái']
  ];

  targets.forEach((r, idx) => {
    const requester = qcagDesktopParseJson(r.requester, {});
    const status = _qcagNavListBuildStatus(r);
    const dateStr = r.createdAt ? new Date(r.createdAt).toLocaleDateString('vi-VN') : '-';

    const outletPhone = (
      r.outletPhone ||
      r.outlet_phone ||
      r.phone ||
      r.outletContactPhone ||
      r.contact_phone ||
      r.contactPhone ||
      (requester && (requester.outletPhone || requester.outlet_phone || requester.outletContactPhone)) ||
      ''
    ).trim();

    const salePhone = (
      requester.salePhone ||
      requester.sale_phone ||
      requester.phone ||
      r.salePhone ||
      r.sale_phone ||
      ''
    ).trim();

    rows.push([
      idx + 1,
      r.tkCode || '',
      dateStr,
      requester.region || r.region || '',
      requester.saleName || requester.phone || '',
      salePhone,
      requester.ssName || '',
      r.outletCode || '',
      r.outletName || '',
      outletPhone,
      r.outletAddress || requester.address || '',
      _qcagNavListGetBrands(r),
      status.label || ''
    ]);
  });

  const csvContent = '\uFEFF' + rows.map(e => e.map(val => `"${String(val).replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.setAttribute('download', `QCAG_DanhSach_YeuCau_${new Date().toISOString().slice(0, 10)}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function qcagNavListGoPage(page) {
  _qcagNavListCurrentPage = page;
  _qcagNavListRenderBody();
  _qcagNavListRenderPagination();
}

function _qcagNavListGetPage() {
  const start = (_qcagNavListCurrentPage - 1) * _QCAG_LIST_PAGE_SIZE;
  return _qcagNavListFiltered.slice(start, start + _QCAG_LIST_PAGE_SIZE);
}

function _qcagNavListBuildStatus(r) {
  return qcagDesktopStatusBadge(r);
}

function _qcagNavListMatchStatus(statusCls, filterValue) {
  if (!filterValue) return true;
  const s = String(statusCls || '').toLowerCase();
  const f = String(filterValue || '').toLowerCase();
  if (f === 'processing') {
    return s !== 'done';
  }
  if (f === 'survey' || f === 'pending-survey') {
    return s === 'survey' || s === 'pending-survey';
  }
  if (f === 'pending') {
    return s === 'pending' || s === 'pending-design' || s === 'pending-survey';
  }
  return s === f;
}

function qcagNavUpdateMetricsAndCounts(reqs) {
  const all = (typeof allRequests !== 'undefined' ? allRequests : []) || [];
  const yf = _qcagNavListYearFilter;

  // Lọc theo năm để số lượng badge khớp với tập dữ liệu đang xem
  const targetList = (yf !== null)
    ? all.filter(r => {
      try { return new Date(r.createdAt || 0).getFullYear() === yf; }
      catch (e) { return false; }
    })
    : all;

  let total = targetList.length;
  let surveyCnt = 0;
  let processingCnt = 0;
  let doneCnt = 0;

  let cntSurvey = 0, cntDesign = 0, cntEdit = 0, cntConfirm = 0, cntProc = 0, cntDone = 0;

  targetList.forEach(r => {
    const status = _qcagNavListBuildStatus(r);
    const cls = status.cls || '';

    if (cls === 'done') {
      doneCnt++;
    } else {
      processingCnt++;
      cntProc++;
    }

    if (cls === 'survey' || cls === 'pending-survey') {
      surveyCnt++;
      cntSurvey++;
    } else if (cls === 'pending-design') {
      cntDesign++;
    } else if (cls === 'pending-edit') {
      cntEdit++;
    } else if (cls === 'pending-confirm') {
      cntConfirm++;
    }
  });

  const kpiTot = document.getElementById('qcagNavKpiTotal');
  const kpiSurv = document.getElementById('qcagNavKpiSurvey');
  const kpiProc = document.getElementById('qcagNavKpiProcessing');
  const kpiDone = document.getElementById('qcagNavKpiDone');

  if (kpiTot) kpiTot.textContent = total;
  if (kpiSurv) kpiSurv.textContent = surveyCnt;
  if (kpiProc) kpiProc.textContent = processingCnt;
  if (kpiDone) kpiDone.textContent = doneCnt;

  const setCnt = (id, val) => {
    const el = document.getElementById(id);
    if (el) {
      if (typeof val === 'number' && val > 0) {
        el.textContent = val;
        el.style.display = 'inline-flex';
      } else {
        el.textContent = '';
        el.style.display = 'none';
      }
    }
  };
  setCnt('cntStatusAll', total);
  setCnt('cntStatusProcessing', cntProc);
  setCnt('cntStatusSurvey', cntSurvey);
  setCnt('cntStatusDesign', cntDesign);
  setCnt('cntStatusEdit', cntEdit);
  setCnt('cntStatusConfirm', cntConfirm);
  setCnt('cntStatusDone', cntDone);
  setCnt('cntStatusPending', 0);
}

function qcagNavRenderList() {
  const reqs = (typeof allRequests !== 'undefined' ? allRequests : []) || [];
  const q = _qcagNavListSearchQ;

  const sf = _qcagNavListStatusFilter;
  const rf = _qcagNavListRegionFilter;
  const yf = _qcagNavListYearFilter;

  qcagNavUpdateMetricsAndCounts(reqs);

  const regionPatterns = {
    's4': /south\s*4|\bs0?4\b/i,
    's5': /south\s*5|\bs0?5\b/i,
    's16': /south\s*16|\bs16\b/i,
    's17': /south\s*17|\bs17\b/i,
    '24': /south\s*24|\bs?24\b/i,
    's19': /south\s*19|\bs19\b/i,
    'mot8': /mon?dern\W*on\W*team\W*8|\bmot8\b|modern\W*team\W*8/i
  };

  _qcagNavListFiltered = reqs
    .map((r, originalIdx) => ({ r, idx: originalIdx }))
    .filter(({ r }) => {
      // year filter
      if (yf !== null) {
        try { if (new Date(r.createdAt || 0).getFullYear() !== yf) return false; }
        catch (e) { return false; }
      }
      // region filter
      if (rf) {
        const targetRf = (rf.toLowerCase() === 's24' || rf === '24') ? '24' : rf.toLowerCase();
        const regKey = qcagDesktopGetRequestRegionKey(r);
        if (targetRf === 'npp') {
          if (regKey !== 'npp') return false;
        } else if (regKey) {
          if (regKey !== targetRf) return false;
        } else {
          const requester = qcagDesktopParseJson(r.requester, {});
          const regionRaw = String(r.outletArea || r.area || requester.region || r.region || '');
          const pattern = regionPatterns[targetRf] || new RegExp(targetRf.replace(/[^a-z0-9]/gi, ''), 'i');
          if (!pattern.test(regionRaw)) return false;
        }
      }
      // text search
      if (q) {
        const requester = qcagDesktopParseJson(r.requester, {});
        const textMatch = (
          String(r.tkCode || '').toLowerCase().includes(q) ||
          String(requester.saleCode || '').toLowerCase().includes(q) ||
          String(requester.saleName || requester.phone || '').toLowerCase().includes(q) ||
          String(requester.ssName || '').toLowerCase().includes(q) ||
          String(requester.region || '').toLowerCase().includes(q) ||
          String(r.outletCode || '').toLowerCase().includes(q) ||
          String(r.outletName || '').toLowerCase().includes(q) ||
          String(r.outletAddress || requester.address || '').toLowerCase().includes(q) ||
          _qcagNavListGetBrands(r).toLowerCase().includes(q)
        );
        if (!textMatch) return false;
      }
      // status filter
      if (sf) {
        const status = _qcagNavListBuildStatus(r);
        if (!_qcagNavListMatchStatus(status.cls, sf)) return false;
      }
      return true;
    });

  const countEl = document.getElementById('qcagNavListCount');
  if (countEl) {
    const isFiltered = q || sf || yf !== null;
    countEl.textContent = isFiltered
      ? `${_qcagNavListFiltered.length} / ${reqs.length} yêu cầu`
      : `${reqs.length} yêu cầu`;
  }

  _qcagNavListRenderBody();
  _qcagNavListRenderPagination();
}

function _qcagNavListGetBrands(r) {
  const items = qcagDesktopParseJson(r.items, []);
  const brands = [...new Set((Array.isArray(items) ? items : []).map(it => it && it.brand).filter(Boolean))];
  return brands.join(', ');
}

function _qcagNavListGetBrandChipsHtml(r) {
  const items = qcagDesktopParseJson(r.items, []);
  const itemArr = Array.isArray(items) ? items : [];
  const brands = [...new Set(itemArr.map(it => it && it.brand).filter(Boolean))];

  const chips = brands.slice(0, 3).map(b => {
    const bLower = b.toLowerCase();
    let cls = 'brand-default';
    if (bLower.includes('heineken')) cls = 'brand-heineken';
    else if (bLower.includes('tiger')) cls = 'brand-tiger';
    else if (bLower.includes('larue')) cls = 'brand-larue';
    else if (bLower.includes('bia viet') || bLower.includes('bia việt')) cls = 'brand-biaviet';
    else if (bLower.includes('edelweiss')) cls = 'brand-edelweiss';
    else if (bLower.includes('strongbow')) cls = 'brand-strongbow';
    return `<span class="qcag-brand-chip ${cls}">${escapeHtml(b)}</span>`;
  }).join(' ');

  const extra = brands.length > 3 ? `<span class="qcag-brand-more">+${brands.length - 3}</span>` : '';
  const itemBadge = `<div class="qcag-item-count-badge font-medium text-xs text-gray-500 mt-0.5"><strong>${itemArr.length}</strong> hạng mục</div>`;

  return `<div class="qcag-brands-wrap flex flex-wrap gap-1">${chips}${extra}</div>${itemBadge}`;
}

function _qcagNavListRenderBody() {
  const tbody = document.getElementById('qcagNavListBody');
  if (!tbody) return;

  const table = document.getElementById('qcagNavListTable');
  const page = _qcagNavListGetPage();

  if (table) {
    table.classList.toggle('is-full-page', page.length >= 10);
  }

  if (page.length === 0) {
    const colspan = 8;
    tbody.innerHTML = `<tr><td colspan="${colspan}" class="qcag-empty-cell">Không tìm thấy yêu cầu nào phù hợp.</td></tr>`;
    return;
  }

  tbody.innerHTML = page.map(({ r, idx }) => {
    const requester = qcagDesktopParseJson(r.requester, {});
    const status = _qcagNavListBuildStatus(r);
    const key = r.__backendId || JSON.stringify(r);
    const reqId = r.__backendId || key;
    const isSelected = _qcagNavListSelected.has(key);
    const hasGps = !!(r.outletLat && r.outletLng);
    const dateStr = r.createdAt ? new Date(r.createdAt).toLocaleDateString('vi-VN') : '-';

    const brandChipsHtml = _qcagNavListGetBrandChipsHtml(r);

    const mapsSvgPin = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="display:inline-block;vertical-align:-1px;margin-right:3px;"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>`;

    const gpsBtn = hasGps
      ? `<a class="qcag-nav-act-btn act-map" href="https://www.google.com/maps?q=${parseFloat(r.outletLat)},${parseFloat(r.outletLng)}" target="_blank" rel="noopener" onclick="event.stopPropagation()" title="Xem vị trí trên bản đồ">${mapsSvgPin}Maps</a>`
      : '';

    return `<tr class="qcag-table-row ${isSelected ? 'is-selected' : ''}" data-key="${escapeHtml(key)}" onclick="qcagNavListToggleRowByKey('${escapeHtml(key)}')">
      <td class="cell-stt">${idx + 1}</td>
      <td class="cell-tk">
        <div class="qcag-tk-code">${escapeHtml(r.tkCode || '-')}</div>
        <div class="qcag-tk-date">${escapeHtml(dateStr)}</div>
      </td>
      <td class="cell-region">
        <span class="qcag-region-chip">${escapeHtml(qcagFormatRegionDisplay(requester.region || r.region) || '-')}</span>
      </td>
      <td class="cell-personnel">
        <div class="qcag-sale-name">${escapeHtml(requester.saleName || requester.phone || '-')}</div>
        <div class="qcag-ss-name">SS: ${escapeHtml(requester.ssName || '-')}</div>
      </td>
      <td class="cell-outlet">
        <div class="qcag-outlet-name" title="${escapeHtml(r.outletName || '')}">${escapeHtml(r.outletName || '-')}</div>
        <div class="qcag-outlet-code">Mã: ${escapeHtml(r.outletCode || '-')}</div>
        <div class="qcag-outlet-addr" title="${escapeHtml(r.outletAddress || requester.address || '')}">${escapeHtml(r.outletAddress || requester.address || '')}</div>
      </td>
      <td class="cell-brand">${brandChipsHtml}</td>
      <td class="cell-status">
        <span class="qcag-nav-status-badge ${escapeHtml(status.cls)}">
          <span class="status-dot"></span>${escapeHtml(status.label)}
        </span>
      </td>
      <td class="cell-actions">
        <div class="qcag-table-actions" onclick="event.stopPropagation()">
          <button class="qcag-nav-act-btn act-qv" onclick="qcagNavOpenQuickView('${escapeHtml(reqId)}', event)" title="Xem nhanh thông tin chi tiết">Xem nhanh</button>
          <button class="qcag-nav-act-btn act-open" onclick="qcagNavOpenInMainView('${escapeHtml(reqId)}', event)" title="Mở trên màn hình làm việc chính">Mở trang</button>
          ${gpsBtn}
        </div>
      </td>
    </tr>`;
  }).join('');
}

async function qcagNavListPrintSummaryPDF() {
  if (!_qcagNavListSelected || _qcagNavListSelected.size === 0) {
    alert('Vui lòng chọn ít nhất 1 dòng trong danh sách để in bảng danh sách.');
    return;
  }

  const reqs = (typeof allRequests !== 'undefined' ? allRequests : []) || [];
  const targets = reqs.filter(r => {
    const key = r.__backendId || JSON.stringify(r);
    return _qcagNavListSelected.has(key) || _qcagNavListSelected.has(r.__backendId);
  });

  if (!targets || targets.length === 0) {
    alert('Không tìm thấy dữ liệu yêu cầu được chọn để in bảng danh sách.');
    return;
  }

  // Đảm bảo tất cả các yêu cầu được chọn đều có đầy đủ hạng mục thi công (kể cả khi chưa từng mở thẻ)
  const needFetch = targets.filter(r => {
    const items = qcagDesktopParseJson(r.items, []);
    return !Array.isArray(items) || items.length === 0;
  });

  if (needFetch.length > 0 && typeof qcagDesktopGetFullRequest === 'function') {
    await Promise.all(needFetch.map(async r => {
      try {
        const full = await qcagDesktopGetFullRequest(r.__backendId || r.id || r.tkCode);
        if (full && full.items) {
          r.items = full.items;
          const idx = allRequests.findIndex(x => x && (x.__backendId === r.__backendId || x.tkCode === r.tkCode));
          if (idx !== -1) allRequests[idx].items = full.items;
        }
      } catch (err) {
        console.warn('[qcagNavListPrintSummaryPDF] Cannot fetch full items for', r.tkCode, err);
      }
    }));
  }

  const currentDateStr = new Date().toLocaleDateString('vi-VN');
  const ITEMS_PER_PAGE = 12;
  const pages = [];
  for (let i = 0; i < targets.length; i += ITEMS_PER_PAGE) {
    pages.push(targets.slice(i, i + ITEMS_PER_PAGE));
  }

  const sheetsHtml = pages.map((pageTargets, pageIdx) => {
    const rowsHtml = pageTargets.map((r, rIdx) => {
      const globalIdx = pageIdx * ITEMS_PER_PAGE + rIdx + 1;
      const requester = qcagDesktopParseJson(r.requester, {});
      const items = qcagDesktopParseJson(r.items, []);
      const itemArr = Array.isArray(items) ? items : [];
      const dateStr = r.createdAt ? new Date(r.createdAt).toLocaleDateString('vi-VN') : '-';

      const addressStr = (
        r.outletAddress ||
        r.address ||
        r.outlet_address ||
        r.outletLocation ||
        r.fullAddress ||
        requester.address ||
        requester.outletAddress ||
        requester.outlet_address ||
        requester.fullAddress ||
        (r.street ? `${r.street}${r.district ? ', ' + r.district : ''}${r.province ? ', ' + r.province : ''}` : '') ||
        '-'
      ).trim() || '-';

      const outletPhone = (
        r.outletPhone ||
        r.outlet_phone ||
        r.phone ||
        r.outletContactPhone ||
        r.contact_phone ||
        r.contactPhone ||
        (requester && (requester.outletPhone || requester.outlet_phone || requester.outletContactPhone)) ||
        ''
      ).trim();

      const salePhone = (
        requester.salePhone ||
        requester.sale_phone ||
        requester.phone ||
        r.salePhone ||
        r.sale_phone ||
        ''
      ).trim();

      const itemsSummaryHtml = itemArr.map((it, iIdx) => {
        const rawName = (it.type || it.itemType || it.item_type || it.category || it.title || it.name || '').trim();
        const name = escapeHtml(rawName || `Hạng mục ${iIdx + 1}`);
        const brand = escapeHtml(it.brand || r.brand || '');
        const brandText = brand ? ` (${brand})` : '';
        return `<div><strong>${iIdx + 1}.</strong> ${name}${brandText}</div>`;
      }).join('') || (r.content ? `<div>${escapeHtml(r.content)}</div>` : '<div>Chưa có hạng mục</div>');

      return `
        <tr>
          <td style="text-align:center; font-weight:700;">${globalIdx}</td>
          <td>
            <div style="font-weight:700; font-size:10px;">${escapeHtml(r.tkCode || '-')}</div>
            <div style="font-size:8.5px; color:#4b5563;">${escapeHtml(dateStr)}</div>
          </td>
          <td>
            <div class="outlet-name">${escapeHtml(r.outletName || '-')}</div>
            <div class="outlet-code">Mã: ${escapeHtml(r.outletCode || '-')}</div>
            <div class="outlet-phone">SĐT: ${escapeHtml(outletPhone || '-')}</div>
          </td>
          <td style="font-size:9.5px; word-break:break-word;">${escapeHtml(addressStr)}</td>
          <td>
            <div style="font-weight:700; font-size:9.5px;">${escapeHtml(requester.saleName || requester.phone || '-')}</div>
            <div style="font-size:8.5px; color:#4b5563;">SĐT: ${escapeHtml(salePhone || '-')}</div>
            <div style="font-size:8.5px; color:#4b5563;">KV: ${escapeHtml(requester.region || r.region || '-')}</div>
          </td>
          <td style="font-size:9px; line-height:1.3;">${itemsSummaryHtml}</td>
          <td style="background:#ffffff;"></td>
        </tr>
      `;
    }).join('');

    return `
      <div class="summary-page">
        <!-- Header -->
        <div class="summary-header">
          <div style="display:flex; align-items:center; gap:12px;">
            <img src="app/assets/qcag-logo.svg" style="height:32px; max-width:130px; object-fit:contain;" alt="QCAG Logo" />
            <div>
              <h2 class="company-title">QUẢNG CÁO AN GIANG</h2>
              <div style="font-size:11px; font-weight:700; color:#111827;">DANH SÁCH TỔNG HỢP CÔNG VIỆC KHẢO SÁT & THI CÔNG (KHỔ NGANG A4)</div>
            </div>
          </div>
          <div style="text-align:right;">
            <div class="summary-meta">Ngày in: <strong>${currentDateStr}</strong></div>
            <div class="summary-meta">Tổng số điểm: <strong>${targets.length} điểm</strong> | Trang <strong>${pageIdx + 1} / ${pages.length}</strong></div>
          </div>
        </div>

        <!-- Table -->
        <table class="summary-table">
          <thead>
            <tr>
              <th style="width:28px;">STT</th>
              <th style="width:85px;">Mã TK & Ngày</th>
              <th style="width:160px;">Thông Tin Outlet</th>
              <th style="width:230px;">Địa Chỉ Điểm Bán</th>
              <th style="width:130px;">Sale / SS</th>
              <th>Danh Sách Hạng Mục Cần Làm</th>
              <th style="width:120px;">Ghi Chú Field</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
      </div>
    `;
  }).join('');

  const printDocHtml = `
    <!DOCTYPE html>
    <html lang="vi">
    <head>
      <meta charset="UTF-8">
      <title>Bảng Danh Sách Khảo Sát & Thi Công - QCAG</title>
      <style>
        @page {
          size: A4 landscape;
          margin: 6mm 8mm;
        }
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body {
          font-family: Arial, "Helvetica Neue", Helvetica, sans-serif;
          font-size: 9.5px;
          color: #111827;
          background: #ffffff;
          -webkit-print-color-adjust: exact;
          print-color-adjust: exact;
        }
        .summary-page {
          page-break-after: always;
          break-after: page;
          padding: 2px;
          min-height: 192mm;
        }
        .summary-page:last-child {
          page-break-after: avoid;
          break-after: avoid;
        }

        .summary-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          border-bottom: 1.5px solid #111827;
          padding-bottom: 4px;
          margin-bottom: 6px;
        }
        .company-title {
          font-size: 13.5px;
          font-weight: 700;
          color: #111827;
          margin: 0;
        }
        .summary-meta {
          font-size: 9px;
          color: #374151;
        }

        .summary-table {
          width: 100%;
          border-collapse: collapse;
          font-size: 9.5px;
        }
        .summary-table th {
          background: #f3f4f6 !important;
          color: #111827;
          font-weight: 700;
          text-transform: uppercase;
          font-size: 9px;
          padding: 5px 4px;
          border: 1px solid #1e293b;
          text-align: center;
        }
        .summary-table td {
          padding: 5px 6px;
          border: 1px solid #334155;
          vertical-align: top;
          line-height: 1.3;
        }

        .outlet-name { font-weight: 700; color: #111827; font-size: 10px; }
        .outlet-code { font-family: monospace; font-size: 8.5px; color: #4b5563; }
        .outlet-phone { font-size: 8.5px; color: #111827; font-weight: 600; }
      </style>
    </head>
    <body>
      ${sheetsHtml}
      <script>
        var isPrinted = false;
        function doPrint() {
          if (isPrinted) return;
          isPrinted = true;
          try { window.focus(); } catch(e) {}
          window.print();
        }
        function triggerPrintWhenImagesLoaded() {
          if (isPrinted) return;
          var imgs = Array.from(document.images);
          var total = imgs.length;

          if (total === 0) {
            setTimeout(doPrint, 150);
            return;
          }

          var loaded = 0;
          function checkAll() {
            loaded++;
            if (loaded >= total) {
              setTimeout(doPrint, 150);
            }
          }

          imgs.forEach(function(img) {
            if (img.complete && img.naturalWidth !== 0) {
              checkAll();
            } else {
              img.onload = checkAll;
              img.onerror = checkAll;
            }
          });
          setTimeout(doPrint, 1200);
        }

        if (document.readyState === 'complete') {
          triggerPrintWhenImagesLoaded();
        } else {
          window.addEventListener('load', triggerPrintWhenImagesLoaded);
        }
      </script>
    </body>
    </html>
  `;

  let iframe = document.getElementById('qcagNavPrintIframe');
  if (!iframe) {
    iframe = document.createElement('iframe');
    iframe.id = 'qcagNavPrintIframe';
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);
  }

  const doc = iframe.contentWindow.document;
  doc.open();
  doc.write(printDocHtml);
  doc.close();
}

/* =====================================================
   QUICK-VIEW SIDE DRAWER LOGIC
   ===================================================== */
let _qcagNavQuickViewCurrentReqId = null;

function qcagNavOpenQuickView(reqId, event) {
  if (event) event.stopPropagation();
  const reqs = (typeof allRequests !== 'undefined' ? allRequests : []) || [];
  const req = reqs.find(r => (r.__backendId || JSON.stringify(r)) === reqId || r.__backendId === reqId);
  if (!req) return;

  _qcagNavQuickViewCurrentReqId = reqId;

  const backdrop = document.getElementById('qcagNavQuickViewBackdrop');
  const drawer = document.getElementById('qcagNavQuickViewDrawer');
  const tkCodeEl = document.getElementById('qcagQvTkCode');
  const outletTitleEl = document.getElementById('qcagQvOutletTitle');
  const bodyEl = document.getElementById('qcagNavQuickViewBody');

  if (tkCodeEl) tkCodeEl.textContent = req.tkCode || 'Mã TK';
  if (outletTitleEl) outletTitleEl.textContent = req.outletName || 'Thông tin Outlet';

  if (bodyEl) {
    bodyEl.innerHTML = _qcagNavBuildQuickViewBodyHtml(req);
  }

  if (backdrop) backdrop.classList.remove('hidden');
  if (drawer) drawer.classList.remove('hidden');
}

function qcagNavCloseQuickView() {
  const backdrop = document.getElementById('qcagNavQuickViewBackdrop');
  const drawer = document.getElementById('qcagNavQuickViewDrawer');
  if (backdrop) backdrop.classList.add('hidden');
  if (drawer) drawer.classList.add('hidden');
  _qcagNavQuickViewCurrentReqId = null;
}

function qcagNavOpenInMainView(reqId, event) {
  if (event) event.stopPropagation();
  qcagNavCloseQuickView();
  qcagNavClosePanel();
  if (typeof openQCAGDesktopRequest === 'function') {
    openQCAGDesktopRequest(reqId);
  }
}

function qcagNavOpenCurrentInMainView() {
  if (_qcagNavQuickViewCurrentReqId) {
    qcagNavOpenInMainView(_qcagNavQuickViewCurrentReqId);
  }
}

function _qcagNavBuildQuickViewBodyHtml(req) {
  const requester = qcagDesktopParseJson(req.requester, {});
  const items = qcagDesktopParseJson(req.items, []);
  const itemArr = Array.isArray(items) ? items : [];
  const status = _qcagNavListBuildStatus(req);
  const images = typeof qcagDesktopCollectRequestImageUrls === 'function' ? qcagDesktopCollectRequestImageUrls(req) : [];
  const createdDate = req.createdAt ? new Date(req.createdAt).toLocaleString('vi-VN') : 'N/A';

  const itemsHtml = itemArr.length > 0 ? itemArr.map((it, i) => {
    const dim = (it.width && it.height) ? `${it.width} x ${it.height} cm` : (it.size || 'N/A');
    const brand = it.brand ? `<span class="qcag-qv-item-brand">${escapeHtml(it.brand)}</span>` : '';
    return `
      <div class="qcag-qv-item-card">
        <div class="qcag-qv-item-header">
          <span class="qcag-qv-item-num">#${i + 1}</span>
          <span class="qcag-qv-item-name">${escapeHtml(it.type || it.name || 'Hạng mục')}</span>
          ${brand}
        </div>
        <div class="qcag-qv-item-specs">
          <div><span style="color:#94a3b8;">Kích thước:</span> <strong>${escapeHtml(dim)}</strong></div>
          ${it.quantity ? `<div><span style="color:#94a3b8;">Số lượng:</span> <strong>${escapeHtml(it.quantity)}</strong></div>` : ''}
          ${it.material ? `<div><span style="color:#94a3b8;">Chất liệu:</span> <span>${escapeHtml(it.material)}</span></div>` : ''}
          ${it.notes ? `<div class="qcag-qv-item-notes"><span style="color:#94a3b8;">Ghi chú:</span> ${escapeHtml(it.notes)}</div>` : ''}
        </div>
      </div>
    `;
  }).join('') : '<div class="qcag-qv-empty">Không có thông tin hạng mục</div>';

  const photosHtml = images.length > 0 ? `
    <div class="qcag-qv-photos-grid">
      ${images.map(img => `
        <div class="qcag-qv-photo-item" onclick="if(typeof qcagOpenGallery==='function') qcagOpenGallery('${escapeHtml(img.url || img)}')">
          <img src="${escapeHtml(img.url || img)}" alt="Ảnh" loading="lazy">
          ${img.label ? `<span class="qcag-qv-photo-label">${escapeHtml(img.label)}</span>` : ''}
        </div>
      `).join('')}
    </div>
  ` : '<div class="qcag-qv-empty">Chưa có hình ảnh tài liệu</div>';

  const hasGps = !!(req.outletLat && req.outletLng);
  const gpsPinSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:inline-block;vertical-align:-1px;margin-right:4px;"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>`;
  const gpsBtn = hasGps
    ? `<a class="qcag-qv-gps-link" href="https://www.google.com/maps?q=${parseFloat(req.outletLat)},${parseFloat(req.outletLng)}" target="_blank" rel="noopener">${gpsPinSvg}Xem trên Google Maps (${req.outletLat.slice(0, 7)}, ${req.outletLng.slice(0, 7)})</a>`
    : '<span class="qcag-qv-no-gps">Không có tọa độ GPS</span>';

  return `
    <div class="qcag-qv-section">
      <div class="qcag-qv-status-row">
        <span class="qcag-nav-status-badge ${escapeHtml(status.cls)}">${escapeHtml(status.label)}</span>
        <span class="qcag-qv-date">Ngày tạo: ${escapeHtml(createdDate)}</span>
      </div>
    </div>

    <div class="qcag-qv-section">
      <h4 class="qcag-qv-sec-title">Điểm bán & Nhân sự phụ trách</h4>
      <div class="qcag-qv-info-grid">
        <div class="qcag-qv-info-item">
          <span class="lbl">Outlet Code:</span>
          <span class="val font-mono">${escapeHtml(req.outletCode || 'N/A')}</span>
        </div>
        <div class="qcag-qv-info-item">
          <span class="lbl">Khu vực:</span>
          <span class="val font-semibold text-blue-600">${escapeHtml(requester.region || req.region || 'N/A')}</span>
        </div>
        <div class="qcag-qv-info-item">
          <span class="lbl">Tên Sale:</span>
          <span class="val">${escapeHtml(requester.saleName || requester.phone || 'N/A')}</span>
        </div>
        <div class="qcag-qv-info-item">
          <span class="lbl">Tên SS:</span>
          <span class="val">${escapeHtml(requester.ssName || 'N/A')}</span>
        </div>
        <div class="qcag-qv-info-item full">
          <span class="lbl">Địa chỉ:</span>
          <span class="val">${escapeHtml(req.outletAddress || requester.address || 'N/A')}</span>
        </div>
        <div class="qcag-qv-info-item full">
          <span class="lbl">Tọa độ GPS:</span>
          <span class="val">${gpsBtn}</span>
        </div>
      </div>
    </div>

    <div class="qcag-qv-section">
      <h4 class="qcag-qv-sec-title">Danh sách hạng mục thi công (${itemArr.length})</h4>
      <div class="qcag-qv-items-list">${itemsHtml}</div>
    </div>

    <div class="qcag-qv-section">
      <h4 class="qcag-qv-sec-title">Hình ảnh tài liệu & Phối cảnh (${images.length})</h4>
      ${photosHtml}
    </div>
  `;
}

function _qcagNavListRenderPagination() {
  const el = document.getElementById('qcagNavListPagination');
  if (!el) return;
  const total = _qcagNavListFiltered.length;
  const totalPages = Math.max(1, Math.ceil(total / _QCAG_LIST_PAGE_SIZE));
  const cur = _qcagNavListCurrentPage;

  const yr = _qcagNavListYearFilter;
  const yearLabel = yr !== null ? String(yr) : 'Tất cả';
  const dispYear = _qcagNavListYearDropupYear;
  const allActiveCls = yr === null ? ' qcag-year-all--active' : '';
  const dispActiveCls = (yr !== null && yr === dispYear) ? ' qcag-year-disp--active' : '';
  const yrSelText = yr !== null ? 'đang chọn ' + yr : 'đang xem tất cả';

  el.innerHTML = `
    <div class="qcag-year-wrap">
      <button class="qcag-year-btn" id="qcagNavListYearBtn" onclick="qcagNavListYearBtnToggle()">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
        <span id="qcagNavListYearBtnLabel">${escapeHtml(yearLabel)}</span>
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>
      </button>
      <div class="qcag-year-dropup hidden" id="qcagNavListYearDropup">
        <div class="qcag-year-dropup-head">Chọn Năm <span class="qcag-year-sel-ind" id="qcagNavListYearSel">${yrSelText}</span></div>
        <button class="qcag-year-all${allActiveCls}" onclick="qcagNavListSetYearFilter(null)">Hiển thị tất cả</button>
        <div class="qcag-year-picker">
          <button class="qcag-year-nav" onclick="qcagNavListYearPickerStep(1)">◄</button>
          <div class="qcag-year-viewport">
            <div class="qcag-year-disp${dispActiveCls}" id="qcagNavListYearDisp" onclick="qcagNavListApplyYear()" title="Nhấn để chọn năm này">${dispYear}</div>
          </div>
          <button class="qcag-year-nav" onclick="qcagNavListYearPickerStep(-1)">►</button>
        </div>
      </div>
    </div>
    <button class="qcag-nav-page-btn" onclick="qcagNavListGoPage(${cur - 1})" ${cur === 1 ? 'disabled' : ''}>◀</button>
    <div class="qcag-nav-page-jump">
      <input type="number" class="qcag-nav-page-input" min="1" max="${totalPages}" value="${cur}"
        onchange="qcagNavListGoPageInput(this)"
        onkeydown="if(event.key==='Enter'){qcagNavListGoPageInput(this);this.blur()}"
      >&nbsp;/ ${totalPages}
    </div>
    <button class="qcag-nav-page-btn" onclick="qcagNavListGoPage(${cur + 1})" ${cur === totalPages ? 'disabled' : ''}>▶</button>
    <span class="qcag-nav-page-info">&nbsp;·&nbsp; ${total} yêu cầu</span>
  `;

  if (!el._yearOutsideClick) {
    el._yearOutsideClick = (e) => {
      const dropupEl = document.getElementById('qcagNavListYearDropup');
      const btnEl = document.getElementById('qcagNavListYearBtn');
      if (dropupEl && btnEl &&
        !dropupEl.classList.contains('hidden') &&
        !dropupEl.contains(e.target) &&
        !btnEl.contains(e.target)) {
        dropupEl.classList.add('hidden');
      }
    };
    document.addEventListener('click', el._yearOutsideClick);
  }
}

function qcagNavListGoPageInput(input) {
  const totalPages = Math.max(1, Math.ceil(_qcagNavListFiltered.length / _QCAG_LIST_PAGE_SIZE));
  let page = parseInt(input.value, 10);
  if (isNaN(page)) page = _qcagNavListCurrentPage;
  page = Math.max(1, Math.min(page, totalPages));
  input.value = page;
  qcagNavListGoPage(page);
}

function qcagNavListYearBtnToggle() {
  const dropup = document.getElementById('qcagNavListYearDropup');
  if (!dropup) return;
  if (dropup.classList.contains('hidden')) {
    _qcagNavListYearDropupYear = _qcagNavListYearFilter !== null
      ? _qcagNavListYearFilter
      : new Date().getFullYear();
    const dispEl = document.getElementById('qcagNavListYearDisp');
    if (dispEl) {
      dispEl.textContent = _qcagNavListYearDropupYear;
      dispEl.classList.toggle('qcag-year-disp--active', _qcagNavListYearFilter !== null && _qcagNavListYearDropupYear === _qcagNavListYearFilter);
    }
    dropup.classList.remove('hidden');
  } else {
    dropup.classList.add('hidden');
  }
}

function qcagNavListSetYearFilter(year) {
  _qcagNavListYearFilter = year;
  _qcagNavListYearDropupYear = year !== null ? year : new Date().getFullYear();
  _qcagNavListCurrentPage = 1;
  const dropup = document.getElementById('qcagNavListYearDropup');
  if (dropup) dropup.classList.add('hidden');
  qcagNavRenderList();
}

function qcagNavListApplyYear() {
  qcagNavListSetYearFilter(_qcagNavListYearDropupYear);
}

function qcagNavListYearPickerStep(dir) {
  _qcagNavListYearDropupYear += dir;
  const dispEl = document.getElementById('qcagNavListYearDisp');
  if (dispEl) {
    dispEl.textContent = _qcagNavListYearDropupYear;
    dispEl.classList.toggle('qcag-year-disp--active', _qcagNavListYearFilter !== null && _qcagNavListYearDropupYear === _qcagNavListYearFilter);
  }
  const selEl = document.getElementById('qcagNavListYearSel');
  if (selEl) selEl.textContent = _qcagNavListYearFilter !== null ? 'đang chọn ' + _qcagNavListYearFilter : 'đang xem tất cả';
}

function qcagNavListExportCSV() {
  const reqs = (typeof allRequests !== 'undefined' ? allRequests : []) || [];
  // Use selected rows if any, else all filtered
  let exportList;
  if (_qcagNavListSelected.size > 0) {
    exportList = _qcagNavListFiltered.filter(({ r }) => _qcagNavListSelected.has(r.__backendId || JSON.stringify(r)));
  } else {
    exportList = _qcagNavListFiltered;
  }
  if (exportList.length === 0) { showToast && showToast('Không có dữ liệu để xuất'); return; }

  const header = ['STT', 'Mã TK', 'Khu vực', 'Tên Sale', 'SĐT Sale', 'Tên SS', 'Outlet Code', 'Tên Outlet', 'SĐT Outlet', 'Brand', 'SL hạng mục', 'Trạng thái', 'Định vị (Google Maps)'];
  const csvRows = [header];

  exportList.forEach(({ r, idx }) => {
    const requester = qcagDesktopParseJson(r.requester, {});
    const items = qcagDesktopParseJson(r.items, []);
    const itemArr = Array.isArray(items) ? items : [];
    const brands = [...new Set(itemArr.map(it => it && it.brand).filter(Boolean))].join(', ');
    const status = _qcagNavListBuildStatus(r);
    const gpsUrl = (r.outletLat && r.outletLng)
      ? `https://www.google.com/maps?q=${parseFloat(r.outletLat)},${parseFloat(r.outletLng)}`
      : '';
    // Sale phone: try common requester fields
    const rawSalePhone = (requester && (requester.salePhone || requester.sale_phone || requester.phone || '')) || '';
    const salePhone = qcagNormalizePhone(rawSalePhone);
    const salePhoneCell = salePhone ? `="${salePhone}"` : '';

    // Outlet phone: try multiple locations (row fields, requester fields, nested outlet JSON)
    let rawOutletPhone = (r && (r.outletPhone || r.outlet_phone || r.phone || r.contact_phone || r.contactPhone || r.outletContactPhone || r.mobile)) || '';
    if (!rawOutletPhone && requester) rawOutletPhone = requester.outletPhone || requester.outlet_phone || requester.outletContactPhone || requester.contact_phone || '';
    // Try parsing a nested outlet JSON block if present
    try {
      const parsedOutlet = qcagDesktopParseJson(r.outlet || r.outletData || r.outlet_block || '', null);
      if (parsedOutlet && typeof parsedOutlet === 'object') {
        rawOutletPhone = rawOutletPhone || parsedOutlet.phone || parsedOutlet.outletPhone || parsedOutlet.outlet_phone || parsedOutlet.contact_phone || parsedOutlet.mobile || parsedOutlet.phoneNumber || '';
      }
    } catch (e) { }
    const outletPhone = qcagNormalizePhone(rawOutletPhone);
    const outletPhoneCell = outletPhone ? `="${outletPhone}"` : '';
    csvRows.push([
      idx + 1,
      r.tkCode || '',
      requester.region || '',
      requester.saleName || '',
      salePhoneCell,
      requester.ssName || '',
      r.outletCode || '',
      r.outletName || '',
      outletPhoneCell,
      brands || '-',
      itemArr.length,
      status.label,
      gpsUrl
    ]);
  });

  const csvContent = '\uFEFF' + csvRows.map(row =>
    row.map(cell => '"' + String(cell).replace(/"/g, '""') + '"').join(',')
  ).join('\r\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'qcag-danh-sach-' + new Date().toISOString().slice(0, 10) + '.csv';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 500);
}

// ============================================================================
// MAP VIEW — TEARDROP MAP PINS (THẢ GHIM BẢN ĐỒ CHUYÊN NGHIỆP THEO MÀU NGHIỆP VỤ)
// ============================================================================
let _qcagNavMapInstance = null;
let _qcagNavMapLayerGroup = null;     // LayerGroup chứa toàn bộ Marker cây ghim
let _qcagStoreLabelsLayer = null;     // LayerGroup chứa nhãn Store Badge khi Zoom >= 14
let _qcagNavOutlets = [];             // Toàn bộ danh sách Điểm Bán (Outlets)
let _qcagNavFilteredOutlets = [];     // Danh sách Điểm Bán sau khi áp dụng bộ lọc
let _qcagNavMapMarkersMap = new Map(); // outletKey -> { marker, outlet }
let _qcagNavActiveOutletKey = null;
let _qcagNavMapSearchQ = '';
let _qcagNavMapRegion = 'all';
let _qcagNavMapStatus = 'all';
let _qcagNavSearchDebounce = null;
let _qcagNavUserLocMarker = null;

/**
 * Lấy thông số màu sắc nghiệp vụ chuẩn doanh nghiệp (Heineken Green, Amber, Cyan, Rose)
 */
function _qcagNavGetOutletColor(statusKey) {
  if (statusKey === 'pending_survey') {
    return { fill: '#f59e0b', stroke: '#ffffff', glow: 'rgba(245, 158, 11, 0.45)', label: 'Chờ khảo sát' };
  }
  if (statusKey === 'pending_design') {
    return { fill: '#06b6d4', stroke: '#ffffff', glow: 'rgba(6, 182, 212, 0.45)', label: 'Chờ thiết kế' };
  }
  if (statusKey === 'pending_edit') {
    return { fill: '#f43f5e', stroke: '#ffffff', glow: 'rgba(244, 63, 94, 0.55)', label: 'Chờ sửa' };
  }
  // Mặc định là Hoàn thành: Xanh lá Heineken / Emerald sang trọng
  return { fill: '#10b981', stroke: '#ffffff', glow: 'rgba(16, 185, 129, 0.35)', label: 'Hoàn thành' };
}

/**
 * Bộ nhớ đệm Icon Ghim (Icon Cache) - Tránh khởi tạo DOM & chuỗi HTML lặp lại cho 4,000+ điểm bán
 */
const _qcagPinIconCache = new Map();
let _qcagLastRenderedZoomTier = null;

function _qcagGetZoomTier(zoom) {
  if (zoom <= 7) return 'xs';
  if (zoom <= 9) return 'sm';
  if (zoom <= 12) return 'md';
  if (zoom <= 14) return 'lg';
  return 'xl';
}

/**
 * Tạo Icon Cây Ghim (Teardrop Pin) theo màu trạng thái và co giãn thông minh theo Zoom
 * ĐÃ TỐI ƯU: Triệt tiêu CSS filter drop-shadow trên hàng ngàn pin thường, chống lag GPU và vệt đen dày đặc
 */
function _qcagBuildPinIcon(outlet, zoom, isActive) {
  const statusKey = (outlet && outlet.statusKey) || 'done';
  const tier = _qcagGetZoomTier(zoom);
  const cacheKey = `${statusKey}_${tier}_${isActive ? 1 : 0}`;

  if (_qcagPinIconCache.has(cacheKey)) {
    return _qcagPinIconCache.get(cacheKey);
  }

  const color = _qcagNavGetOutletColor(statusKey);
  let w = 18;
  let h = 24;
  let strokeW = '1.2';

  if (tier === 'xs') {
    w = 11;
    h = 15;
    strokeW = '0.9';
  } else if (tier === 'sm') {
    w = 14;
    h = 19;
    strokeW = '1.0';
  } else if (tier === 'md') {
    w = 18;
    h = 24;
    strokeW = '1.2';
  } else if (tier === 'lg') {
    w = 23;
    h = 30;
    strokeW = '1.4';
  } else {
    w = 28;
    h = 36;
    strokeW = '1.6';
  }

  if (isActive) {
    w = Math.round(w * 1.3);
    h = Math.round(h * 1.3);
    strokeW = '2.4';
  }

  const strokeColor = isActive ? '#38bdf8' : '#ffffff';
  // CHỈ áp dụng drop-shadow glow khi pin đang được chọn (Active)
  // Tuyệt đối KHÔNG áp dụng drop-shadow lên hàng ngàn pin thường để GPU không bị quá tải blur và không tích tụ bóng đen dầy đặc
  const filterStyle = isActive
    ? 'filter: drop-shadow(0 0 10px rgba(56, 189, 248, 0.95)) drop-shadow(0 3px 6px rgba(0, 0, 0, 0.5));'
    : '';

  const html = `
    <div class="qcag-map-pin ${isActive ? 'is-active' : ''}" style="width:${w}px;height:${h}px;display:flex;align-items:center;justify-content:center;cursor:pointer;">
      <svg width="${w}" height="${h}" viewBox="0 0 24 31" fill="none" xmlns="http://www.w3.org/2000/svg" style="${filterStyle}display:block;transition:transform 0.15s ease;">
        <path d="M12 0.8C5.814 0.8 0.8 5.814 0.8 12C0.8 19.8 12 30.2 12 30.2C12 30.2 23.2 19.8 23.2 12C23.2 5.814 18.186 0.8 12 0.8Z" 
              fill="${color.fill}" 
              stroke="${strokeColor}" 
              stroke-width="${strokeW}"/>
        <circle cx="12" cy="11.5" r="4.2" fill="#ffffff"/>
      </svg>
    </div>
  `;

  const icon = L.divIcon({
    className: 'qcag-pin-div-icon',
    html: html,
    iconSize: [w, h],
    iconAnchor: [w / 2, h],
    popupAnchor: [0, -h + 2],
    tooltipAnchor: [0, -h]
  });

  _qcagPinIconCache.set(cacheKey, icon);
  return icon;
}

/**
 * Hiển thị nhãn Thẻ Điểm Bán (Store Badge) trực tiếp trên bản đồ khi phóng to gần (Zoom >= 14)
 */
function _qcagUpdateStoreLabelsOnMap() {
  if (!_qcagNavMapInstance || !_qcagStoreLabelsLayer) return;
  _qcagStoreLabelsLayer.clearLayers();

  const z = _qcagNavMapInstance.getZoom();
  if (z < 14) return; // Chỉ hiển thị Store Badge khi zoom cấp Xã/Phường/Tuyến đường

  const bounds = _qcagNavMapInstance.getBounds();
  let count = 0;

  _qcagNavFilteredOutlets.forEach(ot => {
    if (count >= 120) return; // Bảo vệ hiệu năng 60 FPS, tối đa 120 nhãn nổi trong màn hình
    if (!bounds.contains([ot.lat, ot.lng])) return;

    count++;
    const color = _qcagNavGetOutletColor(ot.statusKey);
    const labelIcon = L.divIcon({
      className: 'qcag-store-badge-pin',
      html: `
        <div class="qcag-store-badge-pill" onclick="qcagNavSelectOutlet('${escapeHtml(ot.key)}')">
          <span class="qcag-badge-dot" style="background:${color.fill}"></span>
          <span class="qcag-badge-name">${escapeHtml(ot.outletName)}</span>
        </div>
      `,
      iconSize: [0, 0],
      iconAnchor: [0, -8]
    });

    const m = L.marker([ot.lat, ot.lng], {
      icon: labelIcon,
      interactive: true,
      zIndexOffset: 50
    });
    _qcagStoreLabelsLayer.addLayer(m);
  });
}

/**
 * Vẽ toàn bộ các cây ghim lên bản đồ (Có cơ chế Viewport Virtualization & Smart Icon Caching mượt 60 FPS)
 */
function _qcagRenderMapPins() {
  if (!_qcagNavMapInstance || !_qcagNavMapLayerGroup) return;

  const z = _qcagNavMapInstance.getZoom();
  const currentTier = _qcagGetZoomTier(z);
  const tierChanged = (currentTier !== _qcagLastRenderedZoomTier);
  _qcagLastRenderedZoomTier = currentTier;

  const bounds = _qcagNavMapInstance.getBounds().pad(0.35); // Vùng đệm 35% ra ngoài màn hình
  const isLargeSet = _qcagNavFilteredOutlets.length > 800;

  _qcagNavMapLayerGroup.clearLayers();

  _qcagNavFilteredOutlets.forEach(ot => {
    // Nếu danh sách lọc quá lớn (>800 điểm), chỉ render những điểm trong khung nhìn + buffer để giữ 60 FPS
    if (isLargeSet && !bounds.contains([ot.lat, ot.lng])) return;

    let markerItem = _qcagNavMapMarkersMap.get(ot.key);
    if (!markerItem || !markerItem.marker) return;

    const isActive = (ot.key === _qcagNavActiveOutletKey);
    // Tối ưu vượt bậc: chỉ setIcon khi zoom tier thay đổi hoặc pin này đang active
    if (tierChanged || isActive || markerItem._renderedTier !== currentTier) {
      markerItem.marker.setIcon(_qcagBuildPinIcon(ot, z, isActive));
      markerItem._renderedTier = currentTier;
    }
    _qcagNavMapLayerGroup.addLayer(markerItem.marker);
  });

  _qcagUpdateStoreLabelsOnMap();
}

function qcagNavMapSetRegion(regionKey) {
  _qcagNavMapRegion = String(regionKey || 'all').toLowerCase().trim();
  // Cập nhật class active trên các button ở Header đồng bộ chuẩn UI
  const bar = document.querySelector('.qcag-map-region-bar');
  if (bar) {
    bar.querySelectorAll('.qcag-map-reg-btn').forEach(btn => btn.classList.remove('active'));
    const targetBtn = document.getElementById('qcagMapReg_' + _qcagNavMapRegion);
    if (targetBtn) targetBtn.classList.add('active');
  }
  qcagNavApplyMapFilter();
}

function qcagNavMapSetStatus(statusKey) {
  _qcagNavMapStatus = String(statusKey || 'all').toLowerCase().trim();
  const segWrap = document.querySelector('.qcag-map-status-segment');
  if (segWrap) {
    segWrap.querySelectorAll('.qcag-status-seg-btn').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-status') === _qcagNavMapStatus);
    });
  }
  qcagNavApplyMapFilter();
}

function qcagNavMapOnSearch(val) {
  _qcagNavMapSearchQ = (val || '').toLowerCase().trim();
  if (_qcagNavSearchDebounce) clearTimeout(_qcagNavSearchDebounce);
  _qcagNavSearchDebounce = setTimeout(() => {
    qcagNavApplyMapFilter();
  }, 200);
}

function qcagNavMapToggleSidebar() {
  const sidebar = document.getElementById('qcagMapSidebar');
  const btn = document.getElementById('qcagMapToggleSidebarBtn');
  if (!sidebar) return;
  sidebar.classList.toggle('is-collapsed');
  if (btn) btn.classList.toggle('is-active', !sidebar.classList.contains('is-collapsed'));
  setTimeout(() => {
    if (_qcagNavMapInstance) _qcagNavMapInstance.invalidateSize();
  }, 220);
}

function qcagNavMapFitAll() {
  if (!_qcagNavMapInstance) return;
  if (_qcagNavFilteredOutlets.length > 0) {
    const latlngs = _qcagNavFilteredOutlets.map(o => [o.lat, o.lng]);
    try {
      _qcagNavMapInstance.fitBounds(L.latLngBounds(latlngs), { padding: [40, 40], maxZoom: 15 });
    } catch (_) { }
  }
}

function qcagNavMapLocateMe() {
  if (!navigator.geolocation) {
    if (typeof showToast === 'function') showToast('Trình duyệt không hỗ trợ định vị GPS.');
    return;
  }
  if (typeof showToast === 'function') showToast('Đang lấy toạ độ vị trí hiện tại...');
  navigator.geolocation.getCurrentPosition(
    pos => {
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      if (!_qcagNavMapInstance) return;
      if (_qcagNavUserLocMarker) {
        try { _qcagNavMapInstance.removeLayer(_qcagNavUserLocMarker); } catch (_) { }
      }
      const myIcon = L.divIcon({
        className: 'qcag-user-location-pin',
        html: `<div style="width:16px;height:16px;border-radius:50%;background:#0284c7;border:3px solid #ffffff;box-shadow:0 0 12px rgba(2,132,199,0.8);animation:pulse 2s infinite"></div>`,
        iconSize: [16, 16],
        iconAnchor: [8, 8]
      });
      _qcagNavUserLocMarker = L.marker([lat, lng], { icon: myIcon }).addTo(_qcagNavMapInstance);
      _qcagNavUserLocMarker.bindPopup('<div style="font-weight:600;font-size:12px;padding:4px">Vị trí hiện tại của bạn</div>').openPopup();
      _qcagNavMapInstance.flyTo([lat, lng], 15, { duration: 0.8 });
    },
    err => {
      if (typeof showToast === 'function') showToast('Không thể lấy vị trí hiện tại: ' + (err.message || 'Bị từ chối'));
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
  );
}

/**
 * Gom gộp các yêu cầu khảo sát theo Điểm Bán duy nhất (Deduplication by Outlet)
 */
function _qcagNavAggregateOutlets(requests) {
  const reqs = Array.isArray(requests) ? requests : [];
  const mapByOutlet = new Map();

  reqs.forEach(r => {
    if (!r) return;
    const lat = parseFloat(r.outletLat || r.outlet_lat);
    const lng = parseFloat(r.outletLng || r.outlet_lng);
    if (isNaN(lat) || isNaN(lng) || lat === 0 || lng === 0) return;

    const rawCode = String(r.outletCode || r.outlet_code || '').trim();
    const rawName = String(r.outletName || r.outlet_name || '').trim();
    const key = rawCode ? rawCode.toUpperCase() : (rawName ? rawName.toUpperCase() : `${lat.toFixed(5)}_${lng.toFixed(5)}`);

    const requester = qcagDesktopParseJson(r.requester, {});
    let regionKey = String(qcagDesktopGetRequestRegionKey(r) || requester.region || '').toLowerCase().trim();
    if (regionKey === '24') regionKey = 's24';
    const regionDisplay = qcagFormatRegionDisplay(regionKey);

    let outlet = mapByOutlet.get(key);
    if (!outlet) {
      outlet = {
        key: key,
        outletCode: rawCode,
        outletName: rawName || 'Điểm bán không tên',
        address: r.address || r.outletAddress || requester.address || '',
        lat: lat,
        lng: lng,
        regionKey: regionKey,
        regionDisplay: regionDisplay,
        saleName: requester.saleName || requester.name || requester.phone || '',
        saleCode: requester.saleCode || '',
        salePhone: requester.phone || requester.salePhone || '',
        ssName: requester.ssName || '',
        requests: []
      };
      mapByOutlet.set(key, outlet);
    }

    outlet.requests.push(r);
  });

  // Xác định trạng thái nghiệp vụ ưu tiên cho từng Điểm Bán
  const outlets = Array.from(mapByOutlet.values());
  outlets.forEach(ot => {
    ot.requests.sort((a, b) => {
      const ta = new Date(a.createdAt || a.created_at || 0).getTime();
      const tb = new Date(b.createdAt || b.created_at || 0).getTime();
      return tb - ta;
    });
    ot.latestRequest = ot.requests[0] || {};

    let statusKey = 'done';
    let statusLabel = 'Hoàn thành';

    const hasSurvey = ot.requests.some(r => {
      const st = String(r.status || '').toLowerCase();
      return st === 'pending_survey' || st === 'chờ khảo sát' || (!st && !r.content);
    });
    const hasEdit = ot.requests.some(r => qcagDesktopHasHeinekenEditRequest(r));
    const hasDesign = ot.requests.some(r => {
      const st = String(r.status || '').toLowerCase();
      return st === 'pending_design' || st === 'chờ thiết kế';
    });

    if (hasSurvey) {
      statusKey = 'pending_survey';
      statusLabel = 'Chờ khảo sát';
    } else if (hasEdit) {
      statusKey = 'pending_edit';
      statusLabel = 'Chờ chỉnh sửa';
    } else if (hasDesign) {
      statusKey = 'pending_design';
      statusLabel = 'Chờ thiết kế';
    }

    ot.statusKey = statusKey;
    ot.statusLabel = statusLabel;
  });

  return outlets;
}

/**
 * Cập nhật số lượng điểm bán lên thanh tab Khu Vực tại Header
 */
function _qcagNavUpdateRegionHeaderCounts() {
  const counts = { all: _qcagNavOutlets.length, s4: 0, s5: 0, s16: 0, s17: 0, s24: 0, s19: 0, mot8: 0, npp: 0 };
  _qcagNavOutlets.forEach(ot => {
    const rk = ot.regionKey;
    if (counts[rk] !== undefined) counts[rk]++;
  });

  Object.keys(counts).forEach(k => {
    const el = document.getElementById('qcagMapCnt_' + k);
    if (el) el.textContent = counts[k];
  });
}

/**
 * Tạo nội dung popup chi tiết cho Điểm Bán (kèm danh sách các đợt khảo sát)
 */
function _qcagNavBuildPopupHtml(outlet) {
  const latest = outlet.latestRequest || {};
  const latestReqId = latest.id || latest.__backendId || '';
  const navUrl = `https://www.google.com/maps/dir/?api=1&destination=${outlet.lat},${outlet.lng}`;

  let badgeClass = 'badge-done';
  if (outlet.statusKey === 'pending_survey') badgeClass = 'badge-survey';
  else if (outlet.statusKey === 'pending_design') badgeClass = 'badge-design';
  else if (outlet.statusKey === 'pending_edit') badgeClass = 'badge-edit';

  let reqListHtml = '';
  if (outlet.requests && outlet.requests.length > 0) {
    reqListHtml = `
      <div style="font-size:11px;font-weight:700;margin:6px 0 3px;color:#64748b">CÁC ĐỢT YÊU CẦU KHẢO SÁT (${outlet.requests.length}):</div>
      <div class="qcag-map-popup-req-list">
    `;
    outlet.requests.forEach((req, idx) => {
      const tk = req.tkCode || req.tk_code || req.code || ('Đợt ' + (idx + 1));
      const stBadge = qcagDesktopStatusBadge(req);
      const stLabel = stBadge ? stBadge.label : (req.status || 'Chờ xử lý');
      const rid = req.id || req.__backendId || '';
      reqListHtml += `
        <div class="qcag-map-popup-req-item">
          <div>
            <span style="font-weight:700;color:#2563eb">${escapeHtml(tk)}</span>
            <span style="font-size:10px;color:#94a3b8;margin-left:4px">${req.createdAt ? new Date(req.createdAt).toLocaleDateString('vi-VN') : ''}</span>
          </div>
          <button type="button" onclick="qcagNavOpenInMainView('${escapeHtml(String(rid))}')" style="background:none;border:none;color:#0284c7;font-size:10.5px;font-weight:600;cursor:pointer;text-decoration:underline">Mở đơn</button>
        </div>`;
    });
    reqListHtml += `</div>`;
  }

  return `
    <div class="qcag-map-popup-card">
      <div class="flex items-center justify-between gap-2 mb-1">
        <span class="qcag-point-badge ${badgeClass}">${escapeHtml(outlet.statusLabel)}</span>
        <span style="font-size:11px;font-weight:600;color:#64748b">${escapeHtml(outlet.regionDisplay || '-')}</span>
      </div>
      <div class="qcag-map-popup-title">${escapeHtml(outlet.outletName)}</div>
      <div class="qcag-map-popup-meta">
        <span>Mã Outlet: <strong>${escapeHtml(outlet.outletCode || 'Chưa có')}</strong></span>
      </div>
      <div class="qcag-map-popup-info">
        ${outlet.address ? `<div><strong>Đ/C:</strong> ${escapeHtml(outlet.address)}</div>` : ''}
        <div><strong>Sale:</strong> ${escapeHtml(outlet.saleName || '-')} ${outlet.salePhone ? `(${escapeHtml(outlet.salePhone)})` : ''}</div>
        ${outlet.ssName ? `<div><strong>SS/SE:</strong> ${escapeHtml(outlet.ssName)}</div>` : ''}
      </div>
      ${reqListHtml}
      <div class="qcag-map-popup-actions">
        <a href="${navUrl}" target="_blank" rel="noopener noreferrer" class="qcag-map-act-btn btn-navigate" title="Chỉ đường Google Maps">
          <svg width="13" height="13" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polygon points="3 11 22 2 13 21 11 13 3 11" />
          </svg>
          Chỉ đường
        </a>
        <button type="button" class="qcag-map-act-btn btn-open" onclick="qcagNavOpenInMainView('${escapeHtml(String(latestReqId))}')" title="Mở đơn mới nhất ở màn hình chính">
          <svg width="13" height="13" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
            <polyline points="15 3 21 3 21 9" />
            <line x1="10" y1="14" x2="21" y2="3" />
          </svg>
          Mở đơn
        </button>
      </div>
    </div>`;
}

/**
 * Render danh sách các thẻ Điểm Bán (Outlets) bên Sidebar trái
 */
function _qcagNavRenderOutletCards(outlets) {
  const container = document.getElementById('qcagMapOutletList');
  if (!container) return;

  if (!outlets.length) {
    container.innerHTML = `
      <div style="padding:40px 16px;text-align:center;color:#64748b;font-size:13px">
        Không tìm thấy điểm bán phù hợp với bộ lọc.
      </div>`;
    return;
  }

  let html = '';
  outlets.forEach(ot => {
    const isActive = ot.key === _qcagNavActiveOutletKey;
    let badgeClass = 'badge-done';
    if (ot.statusKey === 'pending_survey') badgeClass = 'badge-survey';
    else if (ot.statusKey === 'pending_design') badgeClass = 'badge-design';
    else if (ot.statusKey === 'pending_edit') badgeClass = 'badge-edit';

    const reqCountText = `${ot.requests.length} đợt`;

    html += `
      <div class="qcag-map-card ${isActive ? 'is-active' : ''}" data-key="${escapeHtml(ot.key)}" onclick="qcagNavSelectOutlet('${escapeHtml(ot.key)}')">
        <div class="flex items-start justify-between gap-2">
          <div class="qcag-map-card-name">${escapeHtml(ot.outletName)}</div>
          <span style="font-size:10px;font-weight:700;color:#38bdf8;background:rgba(56,189,248,0.12);padding:1px 5px;border-radius:4px;flex-shrink:0">${escapeHtml(ot.regionDisplay || '')}</span>
        </div>
        <div class="qcag-map-card-sub">
          <span>Mã: <strong style="color:var(--text-main,#0f172a)">${escapeHtml(ot.outletCode || 'Chưa có')}</strong></span>
          <span class="qcag-outlet-req-count">${escapeHtml(reqCountText)}</span>
        </div>
        ${ot.address ? `<div class="qcag-map-card-addr" title="${escapeHtml(ot.address)}">${escapeHtml(ot.address)}</div>` : ''}
        <div class="qcag-map-card-meta">
          <span style="color:#64748b;font-size:10.5px">Sale: <strong>${escapeHtml(ot.saleName || '-')}</strong></span>
          <span class="qcag-point-badge ${badgeClass}">${escapeHtml(ot.statusLabel)}</span>
        </div>
      </div>`;
  });

  container.innerHTML = html;
}

/**
 * Chọn điểm bán từ Sidebar hoặc khi click vào điểm bán trên Map
 */
function qcagNavSelectOutlet(key) {
  const curZoom = _qcagNavMapInstance ? _qcagNavMapInstance.getZoom() : 10;

  // Bỏ active điểm cũ, khôi phục icon cây ghim bình thường
  if (_qcagNavActiveOutletKey && _qcagNavMapMarkersMap.has(_qcagNavActiveOutletKey)) {
    const prevItem = _qcagNavMapMarkersMap.get(_qcagNavActiveOutletKey);
    if (prevItem && prevItem.marker) {
      prevItem.marker.setIcon(_qcagBuildPinIcon(prevItem.outlet, curZoom, false));
    }
  }

  _qcagNavActiveOutletKey = key;

  // Cập nhật thẻ active trong Sidebar
  const container = document.getElementById('qcagMapOutletList');
  if (container) {
    container.querySelectorAll('.qcag-map-card').forEach(c => {
      const isCur = c.getAttribute('data-key') === key;
      c.classList.toggle('is-active', isCur);
      if (isCur) c.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }

  const item = _qcagNavMapMarkersMap.get(key);
  if (!item || !_qcagNavMapInstance) return;

  const { marker, outlet } = item;
  // Làm nổi bật ghim đang chọn (Phóng to + Neon Cyan)
  marker.setIcon(_qcagBuildPinIcon(outlet, curZoom, true));

  _qcagNavMapInstance.flyTo([outlet.lat, outlet.lng], Math.max(_qcagNavMapInstance.getZoom(), 16), { duration: 0.8 });
  setTimeout(() => marker.openPopup(), 400);
}

/**
 * Áp dụng bộ lọc (Khu vực tại Header, Segmented Status, Từ khoá tìm kiếm)
 */
function qcagNavApplyMapFilter() {
  const q = _qcagNavMapSearchQ;
  const region = _qcagNavMapRegion;
  const status = _qcagNavMapStatus;

  // Đếm theo toàn bộ Điểm Bán trong khu vực đang chọn
  let kpiAll = 0;
  let kpiSurvey = 0;
  let kpiDesign = 0;
  let kpiEdit = 0;
  let kpiDone = 0;

  _qcagNavFilteredOutlets = _qcagNavOutlets.filter(ot => {
    // 1. Lọc theo Khu Vực
    if (region !== 'all' && ot.regionKey !== region) return false;

    // Đếm KPI theo khu vực trước khi lọc trạng thái
    kpiAll++;
    if (ot.statusKey === 'pending_survey') kpiSurvey++;
    else if (ot.statusKey === 'pending_design') kpiDesign++;
    else if (ot.statusKey === 'pending_edit') kpiEdit++;
    else if (ot.statusKey === 'done') kpiDone++;

    // 2. Lọc theo Trạng Thái
    if (status !== 'all' && ot.statusKey !== status) return false;

    // 3. Lọc theo Từ Khoá
    if (q) {
      const matchText = (
        ot.outletCode + ' ' +
        ot.outletName + ' ' +
        ot.address + ' ' +
        ot.saleName + ' ' +
        ot.saleCode + ' ' +
        ot.ssName + ' ' +
        ot.regionDisplay + ' ' +
        ot.requests.map(r => (r.tkCode || r.tk_code || r.code || '')).join(' ')
      ).toLowerCase();
      if (!matchText.includes(q)) return false;
    }

    return true;
  });

  // Cập nhật bộ đếm hiển thị ở danh sách điểm bán
  const countEl = document.getElementById('qcagNavMapCount');
  if (countEl) {
    if (_qcagNavFilteredOutlets.length === _qcagNavOutlets.length) {
      countEl.textContent = `${_qcagNavOutlets.length.toLocaleString('vi-VN')} điểm`;
    } else {
      countEl.textContent = `${_qcagNavFilteredOutlets.length.toLocaleString('vi-VN')} / ${_qcagNavOutlets.length.toLocaleString('vi-VN')} điểm`;
    }
  }

  // Cập nhật dải Segmented Tabs số lượng
  const elAll = document.getElementById('kpiAll');
  const elSurvey = document.getElementById('kpiPendingSurvey');
  const elDesign = document.getElementById('kpiPendingDesign');
  const elEdit = document.getElementById('kpiPendingEdit');
  const elDone = document.getElementById('kpiDone');
  if (elAll) elAll.textContent = kpiAll;
  if (elSurvey) elSurvey.textContent = kpiSurvey;
  if (elDesign) elDesign.textContent = kpiDesign;
  if (elEdit) elEdit.textContent = kpiEdit;
  if (elDone) elDone.textContent = kpiDone;

  // Vẽ danh sách Card Outlet bên trái
  _qcagNavRenderOutletCards(_qcagNavFilteredOutlets);

  // Vẽ các Cây Ghim (Teardrop Pins) lên bản đồ
  _qcagRenderMapPins();
}

/**
 * Khởi tạo và render bản đồ chính (Thả Ghim Bản Đồ Teardrop Pins Chuyên Nghiệp)
 */
function qcagNavRenderMap() {
  const container = document.getElementById('qcagNavMapContainer');
  if (!container) return;

  if (typeof L === 'undefined') {
    container.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;font-size:15px;color:#9ca3af">Thư viện Leaflet chưa sẵn sàng. Vui lòng tải lại trang.</div>';
    return;
  }

  // 1. Gom gộp dữ liệu thành danh sách Điểm Bán (Outlets)
  const reqs = (typeof allRequests !== 'undefined' ? allRequests : []) || [];
  _qcagNavOutlets = _qcagNavAggregateOutlets(reqs);

  // Cập nhật số đếm lên thanh tab Khu Vực tại Header (nếu có)
  _qcagNavUpdateRegionHeaderCounts();

  // 2. Dọn dẹp bản đồ cũ nếu có
  if (_qcagNavMapInstance) {
    try { _qcagNavMapInstance.remove(); } catch (e) { }
    _qcagNavMapInstance = null;
  }
  _qcagNavMapMarkersMap.clear();
  _qcagNavActiveOutletKey = null;
  container.innerHTML = '';

  // 3. Khởi tạo Leaflet Map
  const defaultCenter = [10.3, 105.5];
  const map = L.map(container, {
    center: defaultCenter,
    zoom: 8,
    maxZoom: 22,
    preferCanvas: true
  });
  _qcagNavMapInstance = map;

  // 4. Tile layers Google Maps & Satellite
  const _osmDesktop = L.tileLayer('https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', {
    attribution: '© Google Maps',
    subdomains: '0123',
    maxZoom: 22,
    maxNativeZoom: 21,
    keepBuffer: 6
  });
  const _satDesktop = L.tileLayer('https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', {
    attribution: '© Google Maps Satellite',
    subdomains: '0123',
    maxZoom: 22,
    maxNativeZoom: 21,
    keepBuffer: 6
  });
  _osmDesktop.addTo(map);

  // 5. Nút chuyển đổi Vệ tinh / Bản đồ đường bộ Flat
  let _desktopMapSat = false;
  const layerCtrl = L.control({ position: 'topright' });
  layerCtrl.onAdd = function () {
    const div = L.DomUtil.create('div', 'leaflet-bar');
    div.innerHTML = `
      <a href="#" title="Chuyển sang ảnh vệ tinh" style="display:flex;align-items:center;justify-content:center;width:34px;height:34px;background:#fff;color:#333;text-decoration:none;cursor:pointer;border-radius:6px;box-shadow:0 1px 4px rgba(0,0,0,0.2)" id="qcagMapLayerBtn">
        <svg width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <polygon points="12 2 2 7 12 12 22 7 12 2" />
          <polyline points="2 17 12 22 22 17" />
          <polyline points="2 12 12 17 22 12" />
        </svg>
      </a>`;
    L.DomEvent.disableClickPropagation(div);
    div.querySelector('a').addEventListener('click', function (e) {
      e.preventDefault();
      if (_desktopMapSat) {
        map.removeLayer(_satDesktop);
        _osmDesktop.addTo(map);
        _desktopMapSat = false;
        this.title = 'Chuyển sang ảnh vệ tinh';
        this.style.background = '#ffffff';
      } else {
        map.removeLayer(_osmDesktop);
        _satDesktop.addTo(map);
        _desktopMapSat = true;
        this.title = 'Chuyển sang bản đồ đường phố';
        this.style.background = '#e2e8f0';
      }
    });
    return div;
  };
  layerCtrl.addTo(map);

  // 6. LayerGroup hiển thị Marker Cây Ghim & LayerGroup hiển thị Store Badge khi zoom gần
  _qcagNavMapLayerGroup = L.layerGroup();
  map.addLayer(_qcagNavMapLayerGroup);

  _qcagStoreLabelsLayer = L.layerGroup();
  map.addLayer(_qcagStoreLabelsLayer);

  // 7. Mini Legend Chú thích Màu Sắc Nghiệp Vụ ở góc dưới trái
  const legendCtrl = L.control({ position: 'bottomleft' });
  legendCtrl.onAdd = function () {
    const div = L.DomUtil.create('div', 'qcag-map-legend-wrap');
    div.innerHTML = `
      <div class="qcag-map-legend">
        <span class="qcag-legend-item"><span class="qcag-legend-dot" style="background:#10b981"></span> Hoàn thành</span>
        <span class="qcag-legend-item"><span class="qcag-legend-dot" style="background:#f59e0b"></span> Chờ KS</span>
        <span class="qcag-legend-item"><span class="qcag-legend-dot" style="background:#06b6d4"></span> Chờ TK</span>
        <span class="qcag-legend-item"><span class="qcag-legend-dot" style="background:#f43f5e"></span> Chờ sửa</span>
      </div>`;
    L.DomEvent.disableClickPropagation(div);
    return div;
  };
  legendCtrl.addTo(map);

  const initialZoom = map.getZoom();

  // 8. Tạo Cây Ghim (Teardrop Marker) cho từng Điểm Bán
  _qcagNavOutlets.forEach(ot => {
    const color = _qcagNavGetOutletColor(ot.statusKey);
    const marker = L.marker([ot.lat, ot.lng], {
      icon: _qcagBuildPinIcon(ot, initialZoom, false),
      riseOnHover: true
    });

    marker.bindPopup(() => _qcagNavBuildPopupHtml(ot), { maxWidth: 360 });

    // Hiệu ứng hover: hiển thị tooltip tên quán + mã outlet + màu sắc trạng thái
    marker.bindTooltip(`
      <div style="font-weight:700;font-size:12px;display:flex;align-items:center;gap:5px">
        <span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${color.fill}"></span>
        <span>${escapeHtml(ot.outletName)}</span>
      </div>
      <div style="font-size:10.5px;color:#94a3b8;margin-top:2px">Mã: ${escapeHtml(ot.outletCode || 'Chưa có')} · ${escapeHtml(ot.statusLabel)}</div>
    `, {
      direction: 'top',
      offset: [0, -26],
      className: 'qcag-map-store-tooltip'
    });

    marker.on('click', () => {
      qcagNavSelectOutlet(ot.key);
    });

    _qcagNavMapMarkersMap.set(ot.key, { marker: marker, outlet: ot, _renderedTier: _qcagGetZoomTier(initialZoom) });
  });

  // 9. Lắng nghe Zoom & Move để render Ghim mượt mà theo Viewport Virtualization
  map.on('zoomend', () => {
    _qcagRenderMapPins();
  });

  map.on('moveend', () => {
    _qcagRenderMapPins();
  });

  // 10. Áp dụng bộ lọc ban đầu và vẽ danh sách
  qcagNavApplyMapFilter();

  // 11. Tự động bao quát toàn bộ điểm
  if (_qcagNavOutlets.length > 0) {
    const latlngs = _qcagNavOutlets.map(o => [o.lat, o.lng]);
    try {
      map.fitBounds(L.latLngBounds(latlngs), { padding: [40, 40], maxZoom: 14 });
    } catch (_) { }
  }

  setTimeout(() => map.invalidateSize(), 120);
}

// ── Tra cứu ĐVHC 2 cấp (34 tỉnh mới + lịch sử sáp nhập) ─────────────
let _dvhcNewWards = null; // Map<newCode, {wardName, provinceName}>
let _dvhcOldWards = null; // Map<oldCode, {wardName, districtName, provinceName}>
let _dvhcMappings = null; // Map<newCode, oldCode[]>
let _dvhcIndex = null; // [{newProvinceName, oldProvinceList[], pSearchable, wards:[...]}]
let _dvhcSearchTmr = null;
const _DVHC_BASE = 'https://cdn.jsdelivr.net/gh/trongthanh/wx-tra-cuu-dvhcvn@main/public/data/';

function qcagDesktopOpenDVHCLookup() {
  let modal = document.getElementById('qcagDVHCModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'qcagDVHCModal';
    modal.className = 'qcag-edit-items-modal hidden';
    modal.innerHTML = `
      <div class="qcag-dvhc-panel">
        <div class="qcag-dvhc-header">
          <span>🗺️ Tra cứu ĐVHC sau sáp nhập (34 tỉnh/thành)</span>
          <button onclick="qcagDesktopCloseDVHCLookup()" class="qcag-dvhc-close-btn" title="Đóng">✕</button>
        </div>
        <input id="qcagDVHCSearch" type="search" class="qcag-dvhc-search-input"
          placeholder="Nhập tên xã/phường mới, cũ hoặc tên tỉnh... (Nhấn Enter để tìm)" autocomplete="off"
          onkeydown="if(event.key==='Enter') qcagDVHCOnSearch(this.value)" />
        <div id="qcagDVHCStatus" class="qcag-dvhc-status">Đang tải dữ liệu...</div>
        <div id="qcagDVHCResults" class="qcag-dvhc-results"></div>
      </div>
    `;
    document.body.appendChild(modal);
  }
  modal.classList.remove('hidden');
  if (!_dvhcIndex) {
    _qcagDVHCLoadData();
  } else {
    const total = _dvhcIndex.reduce((s, p) => s + p.wards.length, 0);
    const statusEl = document.getElementById('qcagDVHCStatus');
    if (statusEl) statusEl.textContent = `${total} đơn vị hành chính. Nhập để tìm.`;
  }
  setTimeout(() => {
    const inp = document.getElementById('qcagDVHCSearch');
    if (inp) { inp.value = ''; inp.focus(); }
    const res = document.getElementById('qcagDVHCResults');
    if (res) res.innerHTML = '';
  }, 50);
}

function qcagDesktopCloseDVHCLookup() {
  const modal = document.getElementById('qcagDVHCModal');
  if (modal) modal.classList.add('hidden');
}

function qcagDesktopToggleDVHCLookup() {
  const modal = document.getElementById('qcagDVHCModal');
  if (modal && !modal.classList.contains('hidden')) {
    qcagDesktopCloseDVHCLookup();
  } else {
    qcagDesktopOpenDVHCLookup();
  }
}

// Minimal RFC-4180 CSV parser that handles quoted fields with embedded newlines/commas
function _dvhcParseCsv(text) {
  const rows = [];
  let headers = null;
  let pos = 0;
  const len = text.length;

  function parseField() {
    if (pos < len && text[pos] === '"') {
      pos++; // skip opening quote
      let val = '';
      while (pos < len) {
        if (text[pos] === '"') {
          pos++;
          if (pos < len && text[pos] === '"') { val += '"'; pos++; } // escaped ""
          else break; // closing quote
        } else {
          val += text[pos++];
        }
      }
      return val;
    } else {
      let val = '';
      while (pos < len && text[pos] !== ',' && text[pos] !== '\n' && text[pos] !== '\r') {
        val += text[pos++];
      }
      return val;
    }
  }

  while (pos < len) {
    // skip leading CR
    while (pos < len && text[pos] === '\r') pos++;
    if (pos >= len) break;
    if (text[pos] === '\n') { pos++; continue; } // blank line

    // parse one row's fields
    const row = [];
    while (pos < len && text[pos] !== '\n' && text[pos] !== '\r') {
      row.push(parseField());
      if (pos < len && text[pos] === ',') pos++;
      else break;
    }
    // consume line ending
    while (pos < len && (text[pos] === '\r' || text[pos] === '\n')) {
      if (text[pos] === '\n') { pos++; break; }
      pos++;
    }
    if (!headers) {
      headers = row;
    } else if (row.length > 0) {
      const obj = {};
      headers.forEach((h, i) => { obj[h] = (row[i] || '').replace(/\n/g, ' ').trim(); });
      rows.push(obj);
    }
  }
  return rows;
}

async function _qcagDVHCLoadData() {
  const statusEl = document.getElementById('qcagDVHCStatus');
  if (statusEl) statusEl.textContent = 'Đang tải dữ liệu (3 tệp CSV)...';
  try {
    const [r1, r2, r3] = await Promise.all([
      fetch(_DVHC_BASE + 'new_wards.csv'),
      fetch(_DVHC_BASE + 'old_wards.csv'),
      fetch(_DVHC_BASE + 'ward_mappings.csv'),
    ]);
    if (!r1.ok || !r2.ok || !r3.ok) throw new Error(`HTTP ${[r1, r2, r3].find(r => !r.ok).status}`);
    const [t1, t2, t3] = await Promise.all([r1.text(), r2.text(), r3.text()]);

    // Build maps
    _dvhcNewWards = new Map();
    for (const row of _dvhcParseCsv(t1)) {
      _dvhcNewWards.set(row.ward_code, {
        wardName: row.ward_name,
        provinceName: row.province_name,
      });
    }

    _dvhcOldWards = new Map();
    for (const row of _dvhcParseCsv(t2)) {
      _dvhcOldWards.set(row.ward_code, {
        wardName: row.ward_name,
        districtName: row.district_name,
        provinceName: row.province_name,
      });
    }

    _dvhcMappings = new Map();
    for (const row of _dvhcParseCsv(t3)) {
      const nc = row.new_ward_code, oc = row.old_ward_code;
      if (!_dvhcMappings.has(nc)) _dvhcMappings.set(nc, []);
      _dvhcMappings.get(nc).push(oc);
    }

    // Build 2-level index grouped by new province
    const provinceMap = new Map(); // newProvinceName → {oldProvinces:Set, wards:[]}
    for (const [newCode, newInfo] of _dvhcNewWards) {
      const pName = newInfo.provinceName;
      if (!provinceMap.has(pName)) provinceMap.set(pName, { oldProvinces: new Set(), wards: [] });
      const pEntry = provinceMap.get(pName);

      const oldCodes = _dvhcMappings.get(newCode) || [];
      const oldWards = oldCodes.map(oc => _dvhcOldWards.get(oc)).filter(Boolean);

      // Track old provinces for this province group
      for (const ow of oldWards) pEntry.oldProvinces.add(ow.provinceName);

      // Build unique old origins (Quận/Huyện cũ, Tỉnh/Thành cũ)
      const originSet = new Set();
      for (const ow of oldWards) {
        const parts = [ow.districtName, ow.provinceName].filter(Boolean);
        if (parts.length > 0) originSet.add(parts.join(', '));
      }
      const oldOrigins = [...originSet];
      const hasMultiOrigins = oldOrigins.length > 1;

      // Build old ward labels (ghi rõ huyện/tỉnh cũ từng xã nếu sáp nhập từ nhiều huyện/tỉnh khác nhau)
      const oldWardLabels = oldWards.length === 0
        ? ['(không có thông tin)']
        : oldWards.map(ow => {
          if (hasMultiOrigins) {
            const origin = [ow.districtName, ow.provinceName].filter(Boolean).join(', ');
            return origin ? `${ow.wardName} (${origin})` : ow.wardName;
          }
          return ow.wardName;
        });

      // Build searchable string (newline-stripped values joined)
      const wardSearchable = [
        newInfo.wardName.toLowerCase(),
        ...oldWards.map(ow => ow.wardName.toLowerCase()),
        ...oldWards.map(ow => ow.districtName.toLowerCase()),
        ...oldWards.map(ow => ow.provinceName.toLowerCase()),
      ].join(' ');

      pEntry.wards.push({ newWardName: newInfo.wardName, oldOrigins, oldWardLabels, wardSearchable });
    }

    // Flatten to sorted array
    _dvhcIndex = [];
    for (const [pName, pData] of provinceMap) {
      const oldProvinceList = [...pData.oldProvinces];
      const pSearchable = [pName.toLowerCase(), ...oldProvinceList.map(p => p.toLowerCase())].join(' ');
      pData.wards.sort((a, b) => a.newWardName.localeCompare(b.newWardName, 'vi'));
      _dvhcIndex.push({ newProvinceName: pName, oldProvinceList, pSearchable, wards: pData.wards });
    }
    _dvhcIndex.sort((a, b) => a.newProvinceName.localeCompare(b.newProvinceName, 'vi'));

    const total = _dvhcIndex.reduce((s, p) => s + p.wards.length, 0);
    if (statusEl) statusEl.textContent = `✅ ${total} đơn vị hành chính. Nhập để tìm.`;
  } catch (e) {
    if (statusEl) statusEl.textContent = '❌ Không tải được dữ liệu: ' + e.message;
  }
}

function qcagDVHCOnSearch(val) {
  // Search only when user confirms (Enter). Use whole-phrase matching, not incremental token matching.
  _qcagDVHCDoSearch(val.trim());
}

function _qcagDVHCDoSearch(q) {
  const resultsEl = document.getElementById('qcagDVHCResults');
  const statusEl = document.getElementById('qcagDVHCStatus');
  if (!resultsEl) return;
  if (!q) { resultsEl.innerHTML = ''; return; }
  if (!_dvhcIndex) {
    resultsEl.innerHTML = '<div class="qcag-dvhc-empty">Dữ liệu đang tải, vui lòng chờ...</div>';
    return;
  }
  const ql = q.toLowerCase();

  const html = [];
  let totalWards = 0;

  for (const pEntry of _dvhcIndex) {
    // Province matches if the whole phrase appears in province searchable text
    const pMatches = pEntry.pSearchable.includes(ql);
    // A ward matches if the whole phrase appears in its searchable OR in the province searchable
    const matchedWards = pEntry.wards.filter(w => w.wardSearchable.includes(ql) || pEntry.pSearchable.includes(ql));
    if (!pMatches && matchedWards.length === 0) continue;

    // If province matched by name only (not by ward), show up to 30 wards
    const wardsToShow = matchedWards.length > 0
      ? matchedWards
      : (pMatches ? pEntry.wards.slice(0, 30) : []);
    if (wardsToShow.length === 0) continue;

    totalWards += wardsToShow.length;
    if (totalWards > 300) break; // safety cap

    const newProvHL = _dvhcHighlight(pEntry.newProvinceName, q);
    const oldProvHL = pEntry.oldProvinceList.map(p => _dvhcHighlight(p, q)).join(', ');
    const truncNote = pMatches && matchedWards.length === 0 && pEntry.wards.length > 30
      ? `<div class="qcag-dvhc-more">Hiển thị 30/${pEntry.wards.length} xã/phường. Nhập tên xã để lọc.</div>`
      : '';

    const wardHtml = wardsToShow.map(w => {
      const newWardHL = _dvhcHighlight(w.newWardName, q);
      const oldLabelsHL = w.oldWardLabels.map(l => _dvhcHighlight(l, q)).join(', ');
      const originBadgesHtml = Array.isArray(w.oldOrigins) && w.oldOrigins.length > 0
        ? w.oldOrigins.map(orig => `<span class="qcag-dvhc-ward-origin">${_dvhcHighlight(orig, q)}</span>`).join('')
        : '';
      return `<div class="qcag-dvhc-ward-item">
        <div class="qcag-dvhc-ward-head">
          <span class="qcag-dvhc-ward-name">• ${newWardHL}</span>
          ${originBadgesHtml}
        </div>
        <span class="qcag-dvhc-ward-sources">Sáp nhập từ: ${oldLabelsHL}</span>
      </div>`;
    }).join('');

    html.push(`<div class="qcag-dvhc-province-group">
      <div class="qcag-dvhc-province-title">🏙️ <span class="qcag-dvhc-new-province">${newProvHL}</span>: <span class="qcag-dvhc-old-provinces">Sáp nhập từ (${oldProvHL})</span></div>
      <div class="qcag-dvhc-ward-list">${wardHtml}${truncNote}</div>
    </div>`);
  }

  if (html.length === 0) {
    resultsEl.innerHTML = '<div class="qcag-dvhc-empty">Không tìm thấy kết quả nào.</div>';
  } else {
    resultsEl.innerHTML = html.join('');
    if (totalWards > 300) {
      resultsEl.innerHTML += '<div class="qcag-dvhc-more">Quá nhiều kết quả. Hãy nhập cụ thể hơn.</div>';
    }
  }
  if (statusEl) statusEl.textContent = `${totalWards} xã/phường trong ${html.length} tỉnh`;
}

function _dvhcHighlight(text, query) {
  if (!text) return '';
  const safe = text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  if (!query) return safe;
  const ql = query.toLowerCase().trim();
  if (!ql) return safe;
  const esc = ql.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(esc, 'gi');
  return safe.replace(re, m => `<mark>${m}</mark>`);
}

// ====================================================================
// QCAG Desktop Image Actions: Right-Click Copy, Right-Click Paste & Drag-Drop
// ====================================================================

async function qcagFetchImageAsPngBlob(rawUrl) {
  if (!rawUrl) throw new Error('Không có URL ảnh');
  let url = String(rawUrl).trim().replace(/^https:\/\/storage\.cloud\.google\.com\//i, 'https://storage.googleapis.com/');

  // 1. Kiểm tra RAM Blob cache của App 2 (0ms Network)
  let rawBlob = null;
  if (typeof _qcagDesktopImageBlobUrlCache !== 'undefined' && _qcagDesktopImageBlobUrlCache[url]) {
    try {
      const cachedRes = await fetch(_qcagDesktopImageBlobUrlCache[url]);
      if (cachedRes.ok) rawBlob = await cachedRes.blob();
    } catch (_) { }
  }

  // 2. Tải trực tiếp qua GCS CDN / Local URL (siêu nhanh ~80ms, bỏ qua Cloud Run trung gian)
  if (!rawBlob) {
    if (url.startsWith('data:image/') || url.startsWith('blob:')) {
      const res = await fetch(url);
      rawBlob = await res.blob();
    } else {
      try {
        const directRes = await fetch(url, { mode: 'cors' });
        if (directRes.ok) {
          rawBlob = await directRes.blob();
        }
      } catch (_) { }

      // Nếu gặp lỗi CORS thì mới fallback sang backend proxy Production
      if (!rawBlob) {
        const be = typeof resolveApp2BackendUrl === 'function'
          ? resolveApp2BackendUrl()
          : ((typeof window !== 'undefined' && (window.API_BASE_URL || (window.__env && window.__env.BACKEND_URL))) || 'https://ks-backend-493469512136.asia-southeast1.run.app');
        const proxyUrl = `${be}/api/ks/proxy-image?url=${encodeURIComponent(url)}`;
        const res = await fetch(proxyUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        rawBlob = await res.blob();
      }
    }
  }

  if (!rawBlob) throw new Error('Không đọc được dữ liệu nhị phân ảnh');

  // 3. Tối ưu hóa GPU Decoding & Giới hạn Canvas 2048px (Giảm thời gian nén PNG từ 1.8s xuống ~0.15s)
  let pngBlob = null;
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(rawBlob);
      let w = bitmap.width;
      let h = bitmap.height;
      const maxDim = 2048; // Giới hạn 2048px vẫn siêu nét khi dán vào Corel/Illustrator mà giảm 75% tải CPU
      if (w > maxDim || h > maxDim) {
        if (w > h) {
          h = Math.round((h * maxDim) / w);
          w = maxDim;
        } else {
          w = Math.round((w * maxDim) / h);
          h = maxDim;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0, w, h);
      if (typeof bitmap.close === 'function') bitmap.close();

      pngBlob = await new Promise((resolve, reject) => {
        canvas.toBlob(b => b ? resolve(b) : reject(new Error('toBlob failed')), 'image/png');
      });
    } catch (_) { }
  }

  // Fallback thẻ Image() truyền thống nếu browser cũ không hỗ trợ createImageBitmap
  if (!pngBlob) {
    const objUrl = URL.createObjectURL(rawBlob);
    try {
      const img = new Image();
      await new Promise((resolve, reject) => {
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Không thể render ảnh vào Canvas'));
        img.src = objUrl;
      });

      let w = img.naturalWidth || img.width || 800;
      let h = img.naturalHeight || img.height || 600;
      const maxDim = 2048;
      if (w > maxDim || h > maxDim) {
        if (w > h) {
          h = Math.round((h * maxDim) / w);
          w = maxDim;
        } else {
          w = Math.round((w * maxDim) / h);
          h = maxDim;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);

      pngBlob = await new Promise((resolve, reject) => {
        canvas.toBlob((b) => {
          if (b) resolve(b);
          else reject(new Error('Canvas sang PNG thất bại'));
        }, 'image/png');
      });
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  }

  return pngBlob;
}

(function initQcagImageInteractions() {
  let activeContextMenu = null;

  function closeAllContextMenus() {
    if (activeContextMenu && activeContextMenu.parentNode) {
      activeContextMenu.parentNode.removeChild(activeContextMenu);
    }
    activeContextMenu = null;
  }

  // 1. Sao chép ảnh vào Clipboard (Hỗ trợ dán trực tiếp vào Corel, Illustrator, Photoshop, Zalo)
  async function copyImageToClipboard(imgUrl) {
    if (!imgUrl) return;
    if (typeof showToast === 'function') showToast('Đang sao chép ảnh vào bộ nhớ tạm...');
    try {
      if (!navigator.clipboard || !window.ClipboardItem) {
        throw new Error('Trình duyệt không hỗ trợ ClipboardItem');
      }

      const pngPromise = qcagFetchImageAsPngBlob(imgUrl);
      let item;
      try {
        item = new ClipboardItem({ 'image/png': pngPromise });
      } catch (_) {
        const resolvedBlob = await pngPromise;
        item = new ClipboardItem({ 'image/png': resolvedBlob });
      }

      await navigator.clipboard.write([item]);
      if (typeof showToast === 'function') {
        showToast('Đã sao chép ảnh vào Clipboard! Bạn có thể dán (Ctrl+V) vào Corel / Illustrator / Zalo.');
      }
    } catch (e) {
      console.warn('[Copy] Image blob copy failed, fallback URL:', e);
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(imgUrl);
          if (typeof showToast === 'function') {
            showToast('Không thể sao chép trực tiếp tệp ảnh, đã sao chép đường link ảnh');
          }
        }
      } catch (err) {
        if (typeof showToast === 'function') showToast('Không thể sao chép ảnh');
      }
    }
  }

  // Sao chép riêng liên kết URL ảnh
  async function copyImageUrlToClipboard(imgUrl) {
    if (!imgUrl) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(imgUrl);
        if (typeof showToast === 'function') showToast('Đã sao chép link ảnh vào bộ nhớ tạm');
      }
    } catch (err) {
      if (typeof showToast === 'function') showToast('Không thể sao chép link ảnh');
    }
  }

  // Tải tệp ảnh xuống máy
  async function downloadImageFile(imgUrl) {
    if (!imgUrl) return;
    if (typeof showToast === 'function') showToast('Đang tải ảnh xuống máy...');
    try {
      let blob = null;
      let ext = 'jpg';
      if (imgUrl.startsWith('data:image/') || imgUrl.startsWith('blob:')) {
        const res = await fetch(imgUrl);
        blob = await res.blob();
      } else {
        const be = (typeof window !== 'undefined' && window.__env && window.__env.BACKEND_URL && !String(window.__env.BACKEND_URL).includes('-staging'))
          ? window.__env.BACKEND_URL
          : 'https://ks-backend-493469512136.asia-southeast1.run.app';
        const isExternal = imgUrl.startsWith('http') && !imgUrl.startsWith(window.location.origin) && !imgUrl.includes('localhost') && !imgUrl.includes('127.0.0.1');
        const proxyUrl = isExternal ? `${be}/api/ks/proxy-image?url=${encodeURIComponent(imgUrl)}` : imgUrl;
        let res;
        try {
          res = await fetch(proxyUrl);
        } catch (_) {
          if (proxyUrl !== imgUrl) res = await fetch(imgUrl);
        }
        if (res && res.ok) {
          blob = await res.blob();
          const ct = res.headers.get('content-type') || '';
          if (ct.includes('png')) ext = 'png';
          else if (ct.includes('webp')) ext = 'webp';
        }
      }

      if (blob) {
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = 'anh_' + Date.now() + '.' + ext;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
        if (typeof showToast === 'function') showToast('Tải ảnh xuống thành công');
      } else {
        const a = document.createElement('a');
        a.href = imgUrl;
        a.target = '_blank';
        a.download = 'anh_' + Date.now() + '.jpg';
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
    } catch (err) {
      console.warn('Download image failed, fallback direct link:', err);
      const a = document.createElement('a');
      a.href = imgUrl;
      a.target = '_blank';
      a.download = 'anh_' + Date.now() + '.jpg';
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
  }


  // 2. Dán ảnh từ Clipboard vào ô upload
  async function pasteImageFromClipboard(targetType, squareEl) {
    try {
      if (!navigator.clipboard || !navigator.clipboard.read) {
        if (typeof showToast === 'function') {
          showToast('Trình duyệt không cho đọc clipboard tự động. Vui lòng bấm phím Ctrl+V.');
        }
        return;
      }
      const items = await navigator.clipboard.read();
      const imageFiles = [];
      for (const item of items) {
        for (const type of item.types) {
          if (type.startsWith('image/')) {
            const blob = await item.getType(type);
            const ext = type.split('/')[1] || 'png';
            const f = new File([blob], `pasted_${Date.now()}.${ext}`, { type: blob.type });
            imageFiles.push(f);
          }
        }
      }
      if (imageFiles.length === 0) {
        if (typeof showToast === 'function') {
          showToast('Không tìm thấy hình ảnh trong bộ nhớ tạm (Clipboard trống)');
        }
        return;
      }

      executeUploadForTarget(targetType, imageFiles, squareEl);
    } catch (err) {
      console.warn('[Paste] Lỗi clipboard:', err);
      if (typeof showToast === 'function') {
        showToast('Không thể dán ảnh từ clipboard. Hãy nhấn tổ hợp phím Ctrl+V.');
      }
    }
  }

  function executeUploadForTarget(targetType, files, squareEl) {
    if (!files || files.length === 0) return;
    if (targetType === 'mq' && typeof qcagDesktopUploadMQ === 'function') {
      const singleFile = Array.isArray(files) && files.length > 0 ? [files[files.length - 1]] : files;
      qcagDesktopUploadMQ({ files: singleFile });
      if (typeof showToast === 'function') showToast('Đang tải MQ lên...');
    } else if (targetType === 'status' && typeof qcagDesktopUploadStatusImage === 'function') {
      qcagDesktopUploadStatusImage({ files });
      if (typeof showToast === 'function') showToast('Đang tải ảnh hiện trạng lên...');
    } else if (squareEl) {
      const fileInput = squareEl.querySelector('input[type="file"]');
      if (fileInput) {
        try {
          const dt = new DataTransfer();
          files.forEach(f => dt.items.add(f));
          fileInput.files = dt.files;
          fileInput.dispatchEvent(new Event('change', { bubbles: true }));
        } catch (_) { }
      }
    }
  }

  // 3. Hiển thị Menu ngữ cảnh (Context Menu)
  function showContextMenu(x, y, menuItems) {
    closeAllContextMenus();
    const menu = document.createElement('div');
    menu.className = 'qcag-floating-context-menu';

    menuItems.forEach(item => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'qcag-context-menu-item';
      btn.innerHTML = `${item.iconHtml}<span>${item.label}</span>`;
      btn.onclick = (e) => {
        e.stopPropagation();
        closeAllContextMenus();
        item.onClick();
      };
      menu.appendChild(btn);
    });

    document.body.appendChild(menu);

    // Căn vị trí không để tràn viewport
    const menuWidth = 180;
    const menuHeight = menuItems.length * 40 + 10;
    let posX = x;
    let posY = y;
    if (posX + menuWidth > window.innerWidth) posX = window.innerWidth - menuWidth - 10;
    if (posY + menuHeight > window.innerHeight) posY = window.innerHeight - menuHeight - 10;
    if (posX < 10) posX = 10;
    if (posY < 10) posY = 10;

    menu.style.left = posX + 'px';
    menu.style.top = posY + 'px';
    activeContextMenu = menu;
  }

  // Lắng nghe click ngoài & cuộn chuột để đóng menu
  document.addEventListener('click', closeAllContextMenus);
  document.addEventListener('contextmenu', (e) => {
    // Nếu click ra ngoài vùng menu đang mở
    if (activeContextMenu && !activeContextMenu.contains(e.target)) {
      closeAllContextMenus();
    }
  });
  window.addEventListener('scroll', closeAllContextMenus, true);

  // 4. Ủy quyền sự kiện Context Menu (Right Click)
  document.addEventListener('contextmenu', (e) => {
    // TRƯỜNG HỢP A: Click phải vào ô upload hình ảnh (ô dấu +)
    const uploadSquare = e.target.closest('.qcag-upload-square');
    if (uploadSquare) {
      e.preventDefault();
      e.stopPropagation();
      const targetType = uploadSquare.getAttribute('data-upload-target') ||
        (uploadSquare.classList.contains('qcag-mq-upload-square') ? 'mq' : 'status');

      showContextMenu(e.clientX, e.clientY, [
        {
          label: targetType === 'mq' ? 'Dán MQ từ Clipboard' : 'Dán ảnh hiện trạng',
          iconHtml: `<svg class="w-4 h-4 text-emerald-500 flex-shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4"/></svg>`,
          onClick: () => pasteImageFromClipboard(targetType, uploadSquare)
        },
        {
          label: 'Chọn file từ máy tính...',
          iconHtml: `<svg class="w-4 h-4 text-blue-500 flex-shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"/></svg>`,
          onClick: () => {
            const fi = uploadSquare.querySelector('input[type="file"]');
            if (fi) fi.click();
          }
        }
      ]);
      return;
    }

    // TRƯỜNG HỢP B: Click phải vào hình ảnh
    let targetImg = null;
    if (e.target.tagName === 'IMG') {
      targetImg = e.target;
    } else {
      const container = e.target.closest('.qcag-gallery-rep, .qcag-thumb-item, .hk-mq-rect-box, .hk-detail-loc-preview, .qcag-thumb-grid');
      if (container) {
        targetImg = container.querySelector('img');
      }
    }

    if (targetImg && targetImg.src && !targetImg.src.includes('data:image/svg')) {
      e.preventDefault();
      e.stopPropagation();
      const imgUrl = targetImg.currentSrc || targetImg.src;

      showContextMenu(e.clientX, e.clientY, [
        {
          label: 'Sao Chép ảnh',
          iconHtml: `<svg class="w-4 h-4 text-blue-500 flex-shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>`,
          onClick: () => copyImageToClipboard(imgUrl)
        },
        {
          label: 'Sao chép link ảnh',
          iconHtml: `<svg class="w-4 h-4 text-amber-500 flex-shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1"/></svg>`,
          onClick: () => copyImageUrlToClipboard(imgUrl)
        },
        {
          label: 'Tải ảnh xuống',
          iconHtml: `<svg class="w-4 h-4 text-emerald-500 flex-shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>`,
          onClick: () => downloadImageFile(imgUrl)
        }
      ]);
    }
  });

  // 5. Kéo thả (Drag & Drop) vào các ô upload
  document.addEventListener('dragover', (e) => {
    const uploadSquare = e.target.closest('.qcag-upload-square');
    if (uploadSquare) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      uploadSquare.classList.add('qcag-dropzone-dragover');
    }
  });

  document.addEventListener('dragleave', (e) => {
    const uploadSquare = e.target.closest('.qcag-upload-square');
    if (uploadSquare && !uploadSquare.contains(e.relatedTarget)) {
      uploadSquare.classList.remove('qcag-dropzone-dragover');
    }
  });

  document.addEventListener('drop', (e) => {
    const uploadSquare = e.target.closest('.qcag-upload-square');
    if (uploadSquare) {
      e.preventDefault();
      e.stopPropagation();
      uploadSquare.classList.remove('qcag-dropzone-dragover');

      const dt = e.dataTransfer;
      if (!dt || !dt.files || dt.files.length === 0) return;
      const imageFiles = Array.from(dt.files).filter(f => f.type.startsWith('image/'));
      if (imageFiles.length === 0) {
        if (typeof showToast === 'function') showToast('Vui lòng thả file hình ảnh (JPG, PNG, WebP)');
        return;
      }

      const targetType = uploadSquare.getAttribute('data-upload-target') ||
        (uploadSquare.classList.contains('qcag-mq-upload-square') ? 'mq' : 'status');

      executeUploadForTarget(targetType, imageFiles, uploadSquare);
    }
  });

  // 6. Phím tắt Ctrl+V toàn trang khi đang mở chi tiết QCAG
  window.addEventListener('paste', (e) => {
    const activeEl = document.activeElement;
    if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.isContentEditable)) {
      return; // Không can thiệp khi đang nhập văn bản bình thường
    }

    const clipboardData = e.clipboardData || window.clipboardData;
    if (!clipboardData) return;

    const files = [];
    if (clipboardData.items) {
      for (let i = 0; i < clipboardData.items.length; i++) {
        const item = clipboardData.items[i];
        if (item.type.indexOf('image') !== -1) {
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
    } else if (clipboardData.files) {
      for (let i = 0; i < clipboardData.files.length; i++) {
        if (clipboardData.files[i].type.startsWith('image/')) {
          files.push(clipboardData.files[i]);
        }
      }
    }

    if (files.length > 0) {
      e.preventDefault();
      // Xác định mục tiêu ưu tiên:
      // Nếu con trỏ chuột đang hover trong card Hiện trạng -> nạp Hiện trạng
      const statusSquare = document.querySelector('.qcag-status-upload-square:hover');
      if (statusSquare) {
        executeUploadForTarget('status', files, statusSquare);
        return;
      }
      // Mặc định trên màn hình chi tiết QCAG: nạp vào MQ thiết kế
      const mqSquare = document.querySelector('.qcag-mq-upload-square');
      if (mqSquare && typeof qcagDesktopUploadMQ === 'function') {
        executeUploadForTarget('mq', files, mqSquare);
        return;
      }
      // Nếu ở form hiện trạng khảo sát
      const statusUploadLabel = document.getElementById('statusUploadLabel');
      if (statusUploadLabel) {
        executeUploadForTarget('status', files, statusUploadLabel);
      }
    }
  });
})();

