const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const AUTH_COOKIE_NAME = 'apex_auth';

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

function readJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch (err) {
    console.error(`authStore read error (${path.basename(filePath)}):`, err.message);
    return fallback;
  }
}

function writeJson(filePath, value) {
  ensureDataDir();
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2), { encoding: 'utf-8', mode: 0o600 });
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string' || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derived = crypto.scryptSync(String(password), salt, keyBuf.length);
    return keyBuf.length === derived.length && crypto.timingSafeEqual(keyBuf, derived);
  } catch (_) {
    return false;
  }
}

function toPublicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    picture: user.picture || null,
    provider: user.provider || 'email',
    hasPassword: Boolean(user.passwordHash),
    hasGoogle: Boolean(user.googleSub),
    role: user.role || 'member',
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt || user.createdAt,
  };
}

function loadUsers() {
  const arr = readJson(USERS_FILE, []);
  return Array.isArray(arr) ? arr : [];
}

function saveUsers(users) {
  writeJson(USERS_FILE, users);
}

function loadSessions() {
  const obj = readJson(SESSIONS_FILE, {});
  const now = Date.now();
  let pruned = false;
  for (const [tokenHash, sess] of Object.entries(obj)) {
    if (!sess || !sess.expiresAt || sess.expiresAt < now) {
      delete obj[tokenHash];
      pruned = true;
    }
  }
  if (pruned) writeJson(SESSIONS_FILE, obj);
  return obj;
}

function saveSessions(sessions) {
  writeJson(SESSIONS_FILE, sessions);
}

function hashSessionToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function registerUser({ name, email, password }) {
  const cleanName = String(name || '').trim();
  const cleanEmail = normalizeEmail(email);
  const pwd = String(password || '');

  if (cleanName.length < 2) {
    return { ok: false, status: 400, error: 'Please enter your full name (at least 2 characters).' };
  }
  if (!isValidEmail(cleanEmail)) {
    return { ok: false, status: 400, error: 'Please enter a valid email address.' };
  }
  if (pwd.length < 8) {
    return { ok: false, status: 400, error: 'Password must be at least 8 characters long.' };
  }

  const users = loadUsers();
  if (users.some((u) => u.email === cleanEmail)) {
    return { ok: false, status: 409, error: 'An account with this email already exists. Try signing in instead.' };
  }

  const now = new Date().toISOString();
  const user = {
    id: `usr_${crypto.randomBytes(12).toString('hex')}`,
    name: cleanName,
    email: cleanEmail,
    passwordHash: hashPassword(pwd),
    googleSub: null,
    picture: null,
    provider: 'email',
    role: users.length === 0 ? 'owner' : 'member',
    createdAt: now,
    lastLoginAt: now,
  };
  users.push(user);
  saveUsers(users);
  return { ok: true, user: toPublicUser(user) };
}

function authenticatePassword({ email, password }) {
  const cleanEmail = normalizeEmail(email);
  const pwd = String(password || '');
  if (!isValidEmail(cleanEmail) || !pwd) {
    return { ok: false, status: 400, error: 'Please enter both your email and password.' };
  }
  const users = loadUsers();
  const user = users.find((u) => u.email === cleanEmail);
  if (!user) {
    return { ok: false, status: 401, error: 'Invalid email or password.' };
  }
  if (!user.passwordHash) {
    return { ok: false, status: 401, error: 'This account uses Google Sign-In. Click "Continue with Google" below.' };
  }
  if (!verifyPassword(pwd, user.passwordHash)) {
    return { ok: false, status: 401, error: 'Invalid email or password.' };
  }
  user.lastLoginAt = new Date().toISOString();
  saveUsers(users);
  return { ok: true, user: toPublicUser(user) };
}

function upsertGoogleUser({ googleSub, email, name, picture }) {
  const cleanEmail = normalizeEmail(email);
  const cleanSub = String(googleSub || '').trim();
  if (!cleanSub || !isValidEmail(cleanEmail)) {
    return { ok: false, status: 400, error: 'Google did not return a valid email identity.' };
  }

  const users = loadUsers();
  const now = new Date().toISOString();
  let user = users.find((u) => u.googleSub === cleanSub) || users.find((u) => u.email === cleanEmail);

  if (user) {
    user.googleSub = cleanSub;
    if (name && String(name).trim()) user.name = String(name).trim();
    if (picture) user.picture = String(picture);
    user.provider = user.passwordHash ? 'both' : 'google';
    user.lastLoginAt = now;
  } else {
    user = {
      id: `usr_${crypto.randomBytes(12).toString('hex')}`,
      name: String(name || cleanEmail.split('@')[0]).trim(),
      email: cleanEmail,
      passwordHash: null,
      googleSub: cleanSub,
      picture: picture ? String(picture) : null,
      provider: 'google',
      role: users.length === 0 ? 'owner' : 'member',
      createdAt: now,
      lastLoginAt: now,
    };
    users.push(user);
  }
  saveUsers(users);
  return { ok: true, user: toPublicUser(user) };
}

function createSession(userId, meta = {}) {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(token);
  const sessions = loadSessions();
  const now = Date.now();
  sessions[tokenHash] = {
    userId,
    createdAt: new Date(now).toISOString(),
    expiresAt: now + SESSION_TTL_MS,
    userAgent: String(meta.userAgent || '').slice(0, 180),
  };
  saveSessions(sessions);
  return { token, expiresAt: now + SESSION_TTL_MS };
}

function getUserBySessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const tokenHash = hashSessionToken(token);
  const sessions = loadSessions();
  const sess = sessions[tokenHash];
  if (!sess || !sess.userId || sess.expiresAt < Date.now()) return null;
  const users = loadUsers();
  const user = users.find((u) => u.id === sess.userId);
  return user ? toPublicUser(user) : null;
}

function destroySession(token) {
  if (!token || typeof token !== 'string') return;
  const tokenHash = hashSessionToken(token);
  const sessions = loadSessions();
  if (sessions[tokenHash]) {
    delete sessions[tokenHash];
    saveSessions(sessions);
  }
}

function changePassword(userId, { currentPassword, newPassword }) {
  const next = String(newPassword || '');
  if (next.length < 8) {
    return { ok: false, status: 400, error: 'New password must be at least 8 characters long.' };
  }
  const users = loadUsers();
  const user = users.find((u) => u.id === userId);
  if (!user) return { ok: false, status: 404, error: 'User account not found.' };
  if (user.passwordHash && !verifyPassword(String(currentPassword || ''), user.passwordHash)) {
    return { ok: false, status: 401, error: 'Current password is incorrect.' };
  }
  user.passwordHash = hashPassword(next);
  user.provider = user.googleSub ? 'both' : 'email';
  saveUsers(users);
  return { ok: true, user: toPublicUser(user) };
}

function safeReturnTo(raw) {
  const s = String(raw || '').trim();
  if (!s || !s.startsWith('/') || s.startsWith('//') || s.startsWith('/\\')) return '/app';
  if (s.startsWith('/login') || s.startsWith('/signup')) return '/app';
  return s;
}

function setAuthCookie(res, token, req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const hostName = host.split(':')[0].toLowerCase();
  const opts = {
    httpOnly: true,
    sameSite: 'lax',
    secure: Boolean(isHttps && !hostName.includes('localhost') && !hostName.startsWith('127.')),
    maxAge: SESSION_TTL_MS,
    path: '/',
  };
  res.cookie(AUTH_COOKIE_NAME, token, opts);
}

function clearAuthCookie(res) {
  res.clearCookie(AUTH_COOKIE_NAME, { path: '/' });
}

module.exports = {
  AUTH_COOKIE_NAME,
  registerUser,
  authenticatePassword,
  upsertGoogleUser,
  createSession,
  getUserBySessionToken,
  destroySession,
  changePassword,
  safeReturnTo,
  setAuthCookie,
  clearAuthCookie,
  hasAnyUsers: () => loadUsers().length > 0,
};
