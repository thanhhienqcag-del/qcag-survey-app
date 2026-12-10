// app/js/push.js — Web Push client helper
'use strict';

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

async function getVapidPublicKey() {
  try {
    const base = (typeof window !== 'undefined' && window.API_BASE_URL)
      ? window.API_BASE_URL
      : 'https://ks-backend-493469512136.asia-southeast1.run.app';
    const res = await fetch(base.replace(/\/+$/, '') + '/api/push').catch(() => null);
    if (!res || !res.ok) return null;
    const data = await res.json().catch(() => null);
    return data && data.ok ? data.publicKey : null;
  } catch (_) {
    return null;
  }
}

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) throw new Error('Service workers not supported');
  // Register at root or relative scope
  const swUrl = new URL('sw.js', window.location.href).pathname;
  const reg = await navigator.serviceWorker.register(swUrl);

  // Force-update SW if a new version is waiting (especially important on iOS PWA)
  if (reg.waiting) {
    reg.waiting.postMessage({ type: 'SKIP_WAITING' });
  }
  reg.addEventListener('updatefound', function () {
    const newWorker = reg.installing;
    if (!newWorker) return;
    newWorker.addEventListener('statechange', function () {
      if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
        // New SW installed and waiting — force activate immediately
        newWorker.postMessage({ type: 'SKIP_WAITING' });
      }
    });
  });

  return reg;
}

async function subscribeForPush() {
  if (!('PushManager' in window)) throw new Error('Push not supported');
  const reg = await registerServiceWorker();
  const vapidKey = await getVapidPublicKey();
  if (!vapidKey) return null;
  try {
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidKey)
    });
    return sub;
  } catch (err) {
    // If subscription exists but was created with a different VAPID key,
    // browsers throw InvalidStateError. Try to unsubscribe existing one then retry.
    if (err && err.name === 'InvalidStateError') {
      try {
        const existing = await reg.pushManager.getSubscription();
        if (existing) {
          await existing.unsubscribe();
        }
        // Retry subscribe
        const sub2 = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidKey)
        });
        return sub2;
      } catch (err2) {
        throw err2;
      }
    }
    throw err;
  }
}

async function saveSubscriptionToServer(subscription, phone, role, saleCode) {
  // Call KS backend directly to bypass Vercel serverless function invocations
  const base = (typeof window !== 'undefined' && window.API_BASE_URL)
    ? window.API_BASE_URL
    : 'https://ks-backend-493469512136.asia-southeast1.run.app';
  const res = await fetch(base.replace(/\/+$/, '') + '/api/ks/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ subscription, phone: phone || null, role: role || null, saleCode: saleCode || null })
  });
  return res.json();
}

async function initPush(phone, role, saleCode) {
  if (!('Notification' in window)) return { ok: false, error: 'Notifications not supported' };
  if (!('PushManager' in window)) return { ok: false, error: 'Push not supported' };
  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') return { ok: false, error: 'Permission not granted' };
    const sub = await subscribeForPush();
    // Save subscription to backend so server can push to this device
    await saveSubscriptionToServer(sub, phone, role, saleCode);
    try { localStorage.setItem('ks_push_enabled', 'true'); } catch (_) {}
    return { ok: true, subscription: sub };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

// Expose for console/testing
window.pushHelpers = { initPush, subscribeForPush, registerServiceWorker, getVapidPublicKey, saveSubscriptionToServer };

// Listen for push messages forwarded by the SW while the app is open (foreground toast)
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', function (event) {
    if (!event.data || event.data.type !== 'PUSH_RECEIVED') return;
    try {
      // Chặn hoàn toàn toast từ Web Push khi chưa đăng nhập
      if (typeof _ksGetRealtimeViewerInfo === 'function') {
        const viewer = _ksGetRealtimeViewerInfo();
        if (!viewer || !viewer.loggedIn) return;
      } else {
        const hasSession = Boolean((typeof window !== 'undefined' && window.currentSession) || localStorage.getItem('ks_session'));
        if (!hasSession) return;
      }

      const title = event.data.title || 'QCAG';
      const body  = event.data.body  || '';
      const data  = event.data.data  || {};
      const backendId = data.backendId || null;
      let type = 'new';
      const lowTitle = (title + ' ' + body).toLowerCase();
      if (lowTitle.includes('sửa') || lowTitle.includes('chỉnh')) type = 'editing';
      else if (lowTitle.includes('bảo hành')) type = 'warranty';
      else if (lowTitle.includes('hoàn thành') || lowTitle.includes('xong')) type = 'done';

      const isQuote = lowTitle.includes('báo giá') || lowTitle.includes('báo gia');
      const handledByInvalidate = Boolean(
        typeof window.__ksOnInvalidate === 'function' &&
        (isQuote || type === 'editing' || ((type === 'new' || type === 'warranty') && backendId))
      );

      // Chỉ bật toast trực tiếp tại push.js nếu __ksOnInvalidate không xử lý sự kiện này (tránh tự gọi trùng 2 lần)
      if (!handledByInvalidate) {
        if (typeof _ksShowDesktopBanner === 'function') {
          _ksShowDesktopBanner(title, body, backendId, type);
        } else if (typeof showToast === 'function') {
          showToast(title + (body ? '\n' + body : ''), 3000);
        }
      }

      // Kích hoạt ngay lập tức luồng SWR + In-Place DOM Patch + kiểm tra quyền sở hữu qua __ksOnInvalidate
      if (typeof window.__ksOnInvalidate === 'function') {
        if (isQuote) {
          window.__ksOnInvalidate({
            resource: 'quotations',
            quote_ready: true,
            id: backendId || data.quote_code || data.tk_code,
            tk_code: data.tk_code || data.tkCode,
            data: data
          });
        } else if (type === 'editing') {
          window.__ksOnInvalidate({
            resource: 'ks_requests',
            action: 'note',
            id: backendId || data.tk_code || data.tkCode,
            note: {
              text: body || title,
              authorRole: 'heineken',
              authorName: 'Sale Heineken',
              noteType: 'edit_requested',
              createdAt: new Date().toISOString()
            }
          });
        } else if (type === 'new' || type === 'warranty') {
          if (backendId) {
            const richData = data.request || {
              __backendId: backendId,
              id: backendId,
              tkCode: data.tk_code || data.tkCode || '',
              type: type,
              outletCode: data.outlet_code || data.outletCode || '',
              outletName: data.outlet_name || data.outletName || (body ? body.replace(/^.*?cho Outlet\s*/i, '').replace(/\.$/, '').trim() : 'Điểm bán'),
              region: data.region || '',
              status: data.status || 'pending',
              requester: data.requester || JSON.stringify({
                saleName: data.saleName || data.sale_name || 'Sale Heineken',
                region: data.region || ''
              }),
              createdAt: data.createdAt || new Date().toISOString(),
              updatedAt: new Date().toISOString()
            };
            window.__ksOnInvalidate({
              resource: 'ks_requests',
              action: 'create',
              id: backendId,
              data: richData
            });

            // Ngay lập tức fetch full record từ server để nạp toàn bộ items, hình ảnh hiện trạng và metadata
            if (window.dataSdk) {
              if (typeof window.dataSdk.getOne === 'function') {
                window.dataSdk.getOne(backendId).then(function (res) {
                  if (res && res.data && typeof window.__ksOnInvalidate === 'function') {
                    window.__ksOnInvalidate({ resource: 'ks_requests', action: 'update', id: backendId, data: res.data });
                  }
                }).catch(function () {});
              }
              if (typeof window.dataSdk.refresh === 'function') {
                window.dataSdk.refresh(true).catch(function () {});
              }
            }
          }
        }
      }

      // Luôn kích hoạt revalidation dataSdk khi có bất kỳ push notification nào
      if (window.dataSdk && typeof window.dataSdk.refresh === 'function') {
        window.dataSdk.refresh(true).catch(function () {});
      }
    } catch (e) {}
  });
}

// Auto re-subscribe on page load if user already has a session saved
// This ensures subscriptions stay fresh after a new deployment without re-login
// Also handles the case where session is restored from localStorage (bootApp path)
// without going through launchApp() — e.g. Machine B that was never explicitly logged in.
(function autoInitPushOnLoad() {
  if (!('PushManager' in window) || !('serviceWorker' in navigator)) return;
  if (typeof Notification === 'undefined') return;
  // Only auto re-subscribe if permission was already granted or user previously enabled it.
  // Do NOT show the browser permission prompt automatically — browsers block
  // prompts that aren't triggered by a user gesture and silently fail.
  // The prompt is shown explicitly via launchApp() or the QCAG desktop bell button.
  const isStoredPush = (function () {
    try { return localStorage.getItem('ks_push_enabled') === 'true'; } catch (_) { return false; }
  })();
  if (Notification.permission !== 'granted' && !isStoredPush) return;

  function updateAllBellUIs() {
    try { if (typeof updateHomePushBtn === 'function') updateHomePushBtn(); } catch (_) {}
    try { if (typeof qcagDesktopUpdateBellUI === 'function') qcagDesktopUpdateBellUI(); } catch (_) {}
  }

  // Update UI immediately on script load if permission is already known
  updateAllBellUIs();

  function tryAutoSubscribe() {
    updateAllBellUIs();
    let session = null;
    try { session = JSON.parse(localStorage.getItem('ks_session') || 'null'); } catch (_) {}
    if (!session) return; // not logged in yet

    const phone    = session.phone    || null;
    const role     = session.role     || null;
    const saleCode = session.saleCode || null;

    initPush(phone, role, saleCode).then(function (res) {
      if (res && res.ok) {
        console.log('[push] auto re-subscribed on page load, phone:', phone, 'role:', role);
      } else {
        console.warn('[push] auto re-subscribe failed:', res && res.error);
      }
      updateAllBellUIs();
    }).catch(function (err) {
      console.warn('[push] auto re-subscribe exception:', err);
      updateAllBellUIs();
    });
  }

  // Wait for DOM to be ready before reading localStorage session
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', tryAutoSubscribe);
  } else {
    // Small delay to allow app.js to restore session first
    setTimeout(tryAutoSubscribe, 800);
  }
})();
