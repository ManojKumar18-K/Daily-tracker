/* =====================================================================
   Daylog Crypto — Client-side PBKDF2-SHA256 hashing & AES-256-GCM
   Zero passwords, hashes, or API keys are ever stored in source code.
   ===================================================================== */
(function () {
  'use strict';

  const AUTH_KEY = 'daylog_auth_v1';
  const SESSION_KEY = 'daylog_session_key';
  const DATA_KEY = 'daylog_v1';
  const SYNC_KEY = 'daylog_sync_v1';
  const ITERATIONS = 210000;

  function isSupported() {
    return Boolean(window.crypto && window.crypto.subtle && window.TextEncoder && window.TextDecoder);
  }

  function bytesToBase64(bytes) {
    let bin = '';
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    for (let i = 0; i < arr.length; i++) {
      bin += String.fromCharCode(arr[i]);
    }
    return btoa(bin);
  }

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }

  function constantTimeEqual(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
      diff |= a[i] ^ b[i];
    }
    return diff === 0;
  }

  function randomBytes(length) {
    const buf = new Uint8Array(length);
    crypto.getRandomValues(buf);
    return buf;
  }

  async function sha256(bytes) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return new Uint8Array(digest);
  }

  /**
   * Derives 512 bits via PBKDF2-SHA256:
   *  - first 32 bytes -> AES-256-GCM encryption key material
   *  - last 32 bytes  -> SHA-256 hashed into stored verifier (key separation)
   */
  async function deriveMaterials(password, saltBytes, iterations = ITERATIONS) {
    const enc = new TextEncoder();
    const baseKey = await crypto.subtle.importKey(
      'raw',
      enc.encode(password),
      { name: 'PBKDF2' },
      false,
      ['deriveBits']
    );
    const bits = await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: saltBytes,
        iterations,
        hash: 'SHA-256'
      },
      baseKey,
      512
    );
    const all = new Uint8Array(bits);
    const encKeyBytes = all.slice(0, 32);
    const verifierSeed = all.slice(32, 64);
    const verifierBytes = await sha256(verifierSeed);
    return { encKeyBytes, verifierBytes };
  }

  async function importAesKey(rawBytes) {
    return crypto.subtle.importKey(
      'raw',
      rawBytes,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  function getAuthRecord() {
    try {
      const raw = localStorage.getItem(AUTH_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.salt || !parsed.verifier) return null;
      return parsed;
    } catch (e) {
      return null;
    }
  }

  function isPasswordSet() {
    return Boolean(getAuthRecord());
  }

  function isUnlocked() {
    try {
      const k = sessionStorage.getItem(SESSION_KEY);
      return Boolean(k && k.length > 20);
    } catch (e) {
      return false;
    }
  }

  async function getSessionAesKey() {
    const b64 = sessionStorage.getItem(SESSION_KEY);
    if (!b64) return null;
    return importAesKey(base64ToBytes(b64));
  }

  async function encryptWithAesKey(aesKey, obj) {
    const iv = randomBytes(12);
    const enc = new TextEncoder();
    const plaintext = enc.encode(JSON.stringify(obj));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, plaintext);
    return {
      __daylogEncrypted: true,
      version: 1,
      algo: 'AES-256-GCM',
      iv: bytesToBase64(iv),
      data: bytesToBase64(ct)
    };
  }

  async function decryptWithAesKey(aesKey, envelope) {
    if (!envelope || !envelope.__daylogEncrypted) return envelope;
    const iv = base64ToBytes(envelope.iv);
    const ct = base64ToBytes(envelope.data);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, ct);
    const dec = new TextDecoder();
    return JSON.parse(dec.decode(plain));
  }

  async function encryptJSON(obj) {
    const key = await getSessionAesKey();
    if (!key) throw new Error('Vault is locked.');
    return encryptWithAesKey(key, obj);
  }

  async function decryptJSON(envelope) {
    if (!envelope || !envelope.__daylogEncrypted) return envelope;
    const key = await getSessionAesKey();
    if (!key) throw new Error('Vault is locked.');
    return decryptWithAesKey(key, envelope);
  }

  /**
   * Encrypts/decrypts portable payloads (e.g. GitHub Gist or exported backup)
   * using the active session key + auth salt so the same password decrypts them.
   * For cross-device Gist pull, caller passes the password explicitly.
   */
  async function encryptForPortableSync(obj) {
    const auth = getAuthRecord();
    const key = await getSessionAesKey();
    if (!auth || !key) throw new Error('Unlock Daylog before encrypting sync data.');
    const env = await encryptWithAesKey(key, obj);
    return Object.assign(env, {
      kdf: 'PBKDF2-SHA256',
      iterations: auth.iterations || ITERATIONS,
      salt: auth.salt
    });
  }

  async function decryptPortableWithPassword(envelope, password) {
    if (!envelope || !envelope.__daylogEncrypted) return envelope;
    const salt = base64ToBytes(envelope.salt);
    const iterations = envelope.iterations || ITERATIONS;
    const { encKeyBytes } = await deriveMaterials(password, salt, iterations);
    const key = await importAesKey(encKeyBytes);
    return decryptWithAesKey(key, envelope);
  }

  async function decryptPortableAuto(envelope) {
    if (!envelope || !envelope.__daylogEncrypted) return envelope;
    // Try current session key first (works when salt matches this device)
    const auth = getAuthRecord();
    if (auth && envelope.salt === auth.salt && isUnlocked()) {
      try {
        return await decryptJSON(envelope);
      } catch (e) {
        // Fall through to password prompt
      }
    }
    return null;
  }

  function isEncryptedEnvelope(val) {
    return Boolean(val && typeof val === 'object' && val.__daylogEncrypted === true && val.iv && val.data);
  }

  /**
   * Reads a localStorage key that may currently be plaintext (migration)
   * or already AES-256-GCM encrypted.
   */
  async function readLocalEncrypted(storageKey, aesKey) {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (isEncryptedEnvelope(parsed)) {
        return await decryptWithAesKey(aesKey, parsed);
      }
      return parsed;
    } catch (e) {
      return null;
    }
  }

  async function setupPassword(password) {
    if (!isSupported()) throw new Error('Web Crypto API is unavailable in this browser context. Open via HTTPS (GitHub Pages) or localhost.');
    if (!password || password.length < 6) throw new Error('Password must be at least 6 characters.');

    // Read any existing plaintext data BEFORE saving the new lock record so nothing is lost
    const existingDataRaw = localStorage.getItem(DATA_KEY);
    const existingSyncRaw = localStorage.getItem(SYNC_KEY);

    const salt = randomBytes(16);
    const { encKeyBytes, verifierBytes } = await deriveMaterials(password, salt, ITERATIONS);
    const aesKey = await importAesKey(encKeyBytes);

    const authRecord = {
      version: 1,
      algo: 'PBKDF2-SHA256',
      iterations: ITERATIONS,
      salt: bytesToBase64(salt),
      verifier: bytesToBase64(verifierBytes),
      createdAt: new Date().toISOString()
    };

    // Encrypt existing plaintext records immediately if present
    if (existingDataRaw) {
      try {
        const parsed = JSON.parse(existingDataRaw);
        if (!isEncryptedEnvelope(parsed)) {
          const enc = await encryptWithAesKey(aesKey, parsed);
          localStorage.setItem(DATA_KEY, JSON.stringify(enc));
        }
      } catch (e) {
        // leave untouched if corrupt
      }
    }
    if (existingSyncRaw) {
      try {
        const parsed = JSON.parse(existingSyncRaw);
        if (!isEncryptedEnvelope(parsed)) {
          const enc = await encryptWithAesKey(aesKey, parsed);
          localStorage.setItem(SYNC_KEY, JSON.stringify(enc));
        }
      } catch (e) {
        // leave untouched if corrupt
      }
    }

    localStorage.setItem(AUTH_KEY, JSON.stringify(authRecord));
    sessionStorage.setItem(SESSION_KEY, bytesToBase64(encKeyBytes));
    return true;
  }

  async function verifyAndUnlock(password) {
    if (!isSupported()) throw new Error('Web Crypto API is unavailable in this browser context.');
    const auth = getAuthRecord();
    if (!auth) throw new Error('No password has been set yet.');

    const salt = base64ToBytes(auth.salt);
    const expected = base64ToBytes(auth.verifier);
    const iterations = auth.iterations || ITERATIONS;
    const { encKeyBytes, verifierBytes } = await deriveMaterials(password, salt, iterations);

    if (!constantTimeEqual(verifierBytes, expected)) {
      return false;
    }
    sessionStorage.setItem(SESSION_KEY, bytesToBase64(encKeyBytes));
    return true;
  }

  async function changePassword(currentPassword, newPassword) {
    if (!newPassword || newPassword.length < 6) {
      throw new Error('New password must be at least 6 characters.');
    }
    const auth = getAuthRecord();
    if (!auth) throw new Error('No password is set.');

    const oldSalt = base64ToBytes(auth.salt);
    const expected = base64ToBytes(auth.verifier);
    const oldIter = auth.iterations || ITERATIONS;
    const oldMat = await deriveMaterials(currentPassword, oldSalt, oldIter);
    if (!constantTimeEqual(oldMat.verifierBytes, expected)) {
      throw new Error('Current password is incorrect.');
    }
    const oldAesKey = await importAesKey(oldMat.encKeyBytes);

    // Decrypt existing local data & sync config with old key
    const existingData = await readLocalEncrypted(DATA_KEY, oldAesKey);
    const existingSync = await readLocalEncrypted(SYNC_KEY, oldAesKey);

    // Derive new salt, key, and verifier
    const newSalt = randomBytes(16);
    const newMat = await deriveMaterials(newPassword, newSalt, ITERATIONS);
    const newAesKey = await importAesKey(newMat.encKeyBytes);

    // Re-encrypt everything
    if (existingData) {
      const enc = await encryptWithAesKey(newAesKey, existingData);
      localStorage.setItem(DATA_KEY, JSON.stringify(enc));
    }
    if (existingSync) {
      const enc = await encryptWithAesKey(newAesKey, existingSync);
      localStorage.setItem(SYNC_KEY, JSON.stringify(enc));
    }

    const newAuth = {
      version: 1,
      algo: 'PBKDF2-SHA256',
      iterations: ITERATIONS,
      salt: bytesToBase64(newSalt),
      verifier: bytesToBase64(newMat.verifierBytes),
      createdAt: auth.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    localStorage.setItem(AUTH_KEY, JSON.stringify(newAuth));
    sessionStorage.setItem(SESSION_KEY, bytesToBase64(newMat.encKeyBytes));
    return true;
  }

  function lockNow() {
    sessionStorage.removeItem(SESSION_KEY);
  }

  function resetAllLockedData() {
    localStorage.removeItem(AUTH_KEY);
    localStorage.removeItem(DATA_KEY);
    localStorage.removeItem(SYNC_KEY);
    sessionStorage.removeItem(SESSION_KEY);
  }

  function generateStrongPassword(length = 20) {
    const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const lower = 'abcdefghijkmnopqrstuvwxyz';
    const digits = '23456789';
    const symbols = '!@#$%^&*-_+=?';
    const all = upper + lower + digits + symbols;

    const pick = (charset) => {
      const limit = Math.floor(256 / charset.length) * charset.length;
      let val;
      do {
        val = randomBytes(1)[0];
      } while (val >= limit);
      return charset[val % charset.length];
    };

    const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
    while (chars.length < length) chars.push(pick(all));

    // Fisher-Yates shuffle with CSPRNG
    for (let i = chars.length - 1; i > 0; i--) {
      const limit = Math.floor(256 / (i + 1)) * (i + 1);
      let r;
      do {
        r = randomBytes(1)[0];
      } while (r >= limit);
      const j = r % (i + 1);
      const tmp = chars[i];
      chars[i] = chars[j];
      chars[j] = tmp;
    }
    return chars.join('');
  }

  function passwordStrength(pw) {
    if (!pw) return { score: 0, label: 'Enter a password' };
    let score = 0;
    if (pw.length >= 6) score++;
    if (pw.length >= 10) score++;
    if (pw.length >= 14) score++;
    if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score++;
    if (/\d/.test(pw)) score++;
    if (/[^A-Za-z0-9]/.test(pw)) score++;
    if (score <= 2) return { score: 1, label: 'Weak' };
    if (score <= 3) return { score: 2, label: 'Fair' };
    if (score <= 4) return { score: 3, label: 'Good' };
    return { score: 4, label: 'Strong' };
  }

  window.DaylogCrypto = {
    AUTH_KEY,
    SESSION_KEY,
    DATA_KEY,
    SYNC_KEY,
    ITERATIONS,
    isSupported,
    isPasswordSet,
    isUnlocked,
    isEncryptedEnvelope,
    setupPassword,
    verifyAndUnlock,
    changePassword,
    lockNow,
    resetAllLockedData,
    encryptJSON,
    decryptJSON,
    encryptForPortableSync,
    decryptPortableAuto,
    decryptPortableWithPassword,
    generateStrongPassword,
    passwordStrength
  };
})();
