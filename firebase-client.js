/* =====================================================================
   Daylog Firebase Client — Email/Password Auth + Cloud-Only Firestore
   Zero Firebase keys or secrets are hardcoded in this repository.
   Each device stores only the Firebase web project config pointer;
   ALL tasks, reflections, templates, and settings live exclusively
   in Cloud Firestore under users/{uid}/.
   ===================================================================== */
(function () {
  'use strict';

  const CONFIG_KEY = 'daylog_fb_config_v1';
  const REQUIRED_KEYS = ['apiKey', 'authDomain', 'projectId', 'appId'];
  const ALLOWED_KEYS = ['apiKey', 'authDomain', 'projectId', 'storageBucket', 'messagingSenderId', 'appId', 'measurementId'];

  let app = null;
  let auth = null;
  let db = null;
  let currentUser = null;
  let unsubDays = null;
  let unsubMeta = null;

  /**
   * Safely parses either a raw JS firebaseConfig snippet or JSON object.
   * No eval() or new Function() is used.
   */
  function parseConfigInput(rawText) {
    const text = String(rawText || '').trim();
    if (!text) throw new Error('Paste your firebaseConfig block first.');

    // Try strict JSON first
    try {
      const obj = JSON.parse(text);
      return validateConfig(obj);
    } catch (e) {
      // Fall through to safe key: "value" extraction from JS object literal
    }

    const stripped = text
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    const extracted = {};
    for (const key of ALLOWED_KEYS) {
      const re = new RegExp(`["']?${key}["']?\\s*:\\s*["']([^"']+)["']`);
      const m = stripped.match(re);
      if (m && m[1]) extracted[key] = m[1].trim();
    }
    return validateConfig(extracted);
  }

  function validateConfig(obj) {
    if (!obj || typeof obj !== 'object') {
      throw new Error('Could not read firebaseConfig. Paste the full object from Firebase Project settings.');
    }
    const clean = {};
    for (const key of ALLOWED_KEYS) {
      if (obj[key] && typeof obj[key] === 'string') clean[key] = obj[key].trim();
    }
    const missing = REQUIRED_KEYS.filter(k => !clean[k]);
    if (missing.length > 0) {
      throw new Error(`Missing required field(s): ${missing.join(', ')}.`);
    }
    return clean;
  }

  function getStoredConfig() {
    try {
      const raw = localStorage.getItem(CONFIG_KEY);
      if (!raw) return null;
      return validateConfig(JSON.parse(raw));
    } catch (e) {
      return null;
    }
  }

  function saveConfig(rawOrObj) {
    const clean = typeof rawOrObj === 'string' ? parseConfigInput(rawOrObj) : validateConfig(rawOrObj);
    localStorage.setItem(CONFIG_KEY, JSON.stringify(clean));
    return clean;
  }

  function clearConfig() {
    localStorage.removeItem(CONFIG_KEY);
    app = null;
    auth = null;
    db = null;
    currentUser = null;
  }

  function isSdkLoaded() {
    return Boolean(window.firebase && window.firebase.auth && window.firebase.firestore);
  }

  function init(configOverride = null) {
    if (!isSdkLoaded()) {
      throw new Error('Firebase SDK could not load. Check your internet connection and refresh.');
    }
    const cfg = configOverride ? validateConfig(configOverride) : getStoredConfig();
    if (!cfg) return false;

    if (!window.firebase.apps || window.firebase.apps.length === 0) {
      app = window.firebase.initializeApp(cfg);
    } else {
      app = window.firebase.app();
    }
    auth = window.firebase.auth();
    db = window.firebase.firestore();
    return true;
  }

  function ensureReady() {
    if (!auth || !db) {
      const ok = init();
      if (!ok) throw new Error('Firebase is not configured on this device yet.');
    }
  }

  function mapAuthError(err) {
    const code = err && err.code ? err.code : '';
    switch (code) {
      case 'auth/invalid-credential':
      case 'auth/wrong-password':
      case 'auth/user-not-found':
        return 'Incorrect email or password.';
      case 'auth/invalid-email':
        return 'Please enter a valid email address.';
      case 'auth/too-many-requests':
        return 'Too many attempts. Please wait a minute and try again.';
      case 'auth/network-request-failed':
        return 'Network error. Check your internet connection.';
      case 'auth/unauthorized-domain':
        return `This domain (${location.hostname}) is not authorized in Firebase Authentication → Settings → Authorized domains.`;
      case 'auth/weak-password':
        return 'Password is too weak (use at least 6 characters).';
      case 'auth/requires-recent-login':
        return 'For security, sign out and sign back in before changing your password.';
      default:
        return (err && err.message) ? err.message : 'Authentication failed.';
    }
  }

  function onAuthChanged(callback) {
    ensureReady();
    return auth.onAuthStateChanged(user => {
      currentUser = user || null;
      callback(currentUser);
    });
  }

  async function signIn(email, password) {
    ensureReady();
    try {
      const cred = await auth.signInWithEmailAndPassword(email.trim(), password);
      currentUser = cred.user;
      return cred.user;
    } catch (err) {
      throw new Error(mapAuthError(err));
    }
  }

  async function sendResetEmail(email) {
    ensureReady();
    try {
      await auth.sendPasswordResetEmail(email.trim());
    } catch (err) {
      throw new Error(mapAuthError(err));
    }
  }

  async function changePassword(currentPassword, newPassword) {
    ensureReady();
    const user = auth.currentUser;
    if (!user || !user.email) throw new Error('Not signed in.');
    try {
      const cred = window.firebase.auth.EmailAuthProvider.credential(user.email, currentPassword);
      await user.reauthenticateWithCredential(cred);
      await user.updatePassword(newPassword);
    } catch (err) {
      throw new Error(mapAuthError(err));
    }
  }

  async function signOut() {
    unsubscribeAll();
    if (auth) {
      await auth.signOut();
    }
    currentUser = null;
  }

  function getUser() {
    return currentUser || (auth ? auth.currentUser : null);
  }

  function getProjectId() {
    const cfg = getStoredConfig();
    return cfg ? cfg.projectId : '';
  }

  function getUserRef() {
    ensureReady();
    const user = getUser();
    if (!user) throw new Error('Not signed in.');
    return db.collection('users').doc(user.uid);
  }

  function unsubscribeAll() {
    if (unsubDays) { unsubDays(); unsubDays = null; }
    if (unsubMeta) { unsubMeta(); unsubMeta = null; }
  }

  /**
   * Subscribes to users/{uid}/meta/app and users/{uid}/days/* in real time.
   * Calls onReady once both initial snapshots have arrived.
   */
  function subscribeAll({ onMeta, onDays, onError, onReady }) {
    unsubscribeAll();
    const userRef = getUserRef();
    let metaLoaded = false;
    let daysLoaded = false;
    let readyFired = false;

    const checkReady = () => {
      if (!readyFired && metaLoaded && daysLoaded) {
        readyFired = true;
        if (onReady) onReady();
      }
    };

    unsubMeta = userRef.collection('meta').doc('app').onSnapshot(
      snap => {
        metaLoaded = true;
        if (onMeta) onMeta(snap.exists ? snap.data() : null, snap.metadata.hasPendingWrites);
        checkReady();
      },
      err => {
        if (onError) onError(err);
      }
    );

    unsubDays = userRef.collection('days').onSnapshot(
      snap => {
        daysLoaded = true;
        const days = {};
        snap.forEach(doc => {
          days[doc.id] = doc.data();
        });
        if (onDays) onDays(days, snap.metadata.hasPendingWrites);
        checkReady();
      },
      err => {
        if (onError) onError(err);
      }
    );
  }

  async function saveDay(dateKey, dayObj) {
    const ref = getUserRef().collection('days').doc(dateKey);
    await ref.set(dayObj);
  }

  async function deleteDay(dateKey) {
    const ref = getUserRef().collection('days').doc(dateKey);
    await ref.delete();
  }

  async function saveMeta(metaObj) {
    const ref = getUserRef().collection('meta').doc('app');
    await ref.set(metaObj);
  }

  async function saveBatchDays(daysMap, metaObj = null) {
    const userRef = getUserRef();
    const entries = Object.entries(daysMap || {});
    const CHUNK = 400;

    for (let i = 0; i < entries.length; i += CHUNK) {
      const batch = db.batch();
      const slice = entries.slice(i, i + CHUNK);
      slice.forEach(([key, day]) => {
        batch.set(userRef.collection('days').doc(key), day);
      });
      await batch.commit();
    }
    if (metaObj) {
      await userRef.collection('meta').doc('app').set(metaObj);
    }
  }

  async function deleteAllDays(keys) {
    const userRef = getUserRef();
    const list = Array.isArray(keys) ? keys : [];
    const CHUNK = 400;
    for (let i = 0; i < list.length; i += CHUNK) {
      const batch = db.batch();
      list.slice(i, i + CHUNK).forEach(k => {
        batch.delete(userRef.collection('days').doc(k));
      });
      await batch.commit();
    }
  }

  function clearLegacyLocalStorage() {
    ['daylog_v1', 'daylog_sync_v1', 'daylog_auth_v1'].forEach(k => {
      try { localStorage.removeItem(k); } catch (e) {}
    });
    try { sessionStorage.removeItem('daylog_session_key'); } catch (e) {}
  }

  window.DaylogFirebase = {
    CONFIG_KEY,
    parseConfigInput,
    getStoredConfig,
    saveConfig,
    clearConfig,
    isSdkLoaded,
    init,
    onAuthChanged,
    signIn,
    sendResetEmail,
    changePassword,
    signOut,
    getUser,
    getProjectId,
    subscribeAll,
    unsubscribeAll,
    saveDay,
    deleteDay,
    saveMeta,
    saveBatchDays,
    deleteAllDays,
    clearLegacyLocalStorage
  };
})();
