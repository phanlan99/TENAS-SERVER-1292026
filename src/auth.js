// ============ Phiên đăng nhập (session) + middleware phân quyền ============
// - Cookie chỉ chứa token ngẫu nhiên; DB chỉ lưu SHA-256 của token.
// - Có cache trong RAM vài giây để các API gọi liên tục (camera 5s/lần) không
//   phải truy vấn DB ở mỗi request. Khi admin khoá/xoá/buộc đăng xuất, cache
//   được xoá ngay nên thay đổi có hiệu lực tức thì.
const db = require('./db');
const { randomToken, sha256 } = require('./security');
const { logActivity } = require('./activity');

const COOKIE_NAME = 'tenas_sid';
const COOKIE_SECURE = String(process.env.COOKIE_SECURE || 'false').toLowerCase() === 'true';
const IDLE_MINUTES = Number(process.env.SESSION_IDLE_MINUTES || 120);
const MAX_HOURS = Number(process.env.SESSION_MAX_HOURS || 12);

const CACHE_MS = 15 * 1000;   // thời gian tin cache trước khi kiểm tra lại DB
const TOUCH_MS = 60 * 1000;   // cập nhật last_seen_at tối đa 1 lần/phút

/** tokenHash -> { ctx, checkedAt } */
const cache = new Map();

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of cache) if (now - v.checkedAt > CACHE_MS) cache.delete(k);
}, 60 * 1000).unref();

// ---------- tiện ích ----------
function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

function clientIp(req) {
  return String(req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
}

function setSessionCookie(res, token) {
  const parts = [
    `${COOKIE_NAME}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${MAX_HOURS * 3600}`,
  ];
  if (COOKIE_SECURE) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

// ---------- quản lý session ----------
async function createSession(user, req) {
  const token = randomToken();
  await db.query(
    `INSERT INTO sessions (token_hash, user_id, ip, user_agent, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP(), DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? HOUR))`,
    [sha256(token), user.id, clientIp(req), String(req.headers['user-agent'] || '').slice(0, 255), MAX_HOURS]
  );
  return token;
}

async function loadSession(req) {
  const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
  if (!token || token.length > 100) return null;

  const hash = sha256(token);
  const now = Date.now();
  const cached = cache.get(hash);
  if (cached && now - cached.checkedAt < CACHE_MS) return cached.ctx;

  const rows = await db.query(
    `SELECT s.id AS session_id, s.last_seen_at, s.expires_at, s.revoked_at,
            u.id, u.emp_code, u.full_name, u.role, u.is_active, u.must_change_password
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? LIMIT 1`,
    [hash]
  );
  const r = rows[0];
  const expired = r && (
    r.expires_at.getTime() <= now ||
    now - r.last_seen_at.getTime() > IDLE_MINUTES * 60 * 1000
  );

  if (!r || r.revoked_at || !r.is_active || expired) {
    cache.delete(hash);
    if (r && !r.revoked_at && expired) {
      await db.query(
        `UPDATE sessions SET revoked_at = UTC_TIMESTAMP(), revoke_reason = 'expired' WHERE id = ?`,
        [r.session_id]
      );
    }
    return null;
  }

  if (now - r.last_seen_at.getTime() > TOUCH_MS) {
    await db.query('UPDATE sessions SET last_seen_at = UTC_TIMESTAMP() WHERE id = ?', [r.session_id]);
  }

  const ctx = {
    sessionId: r.session_id,
    user: {
      id: r.id,
      emp_code: r.emp_code,
      full_name: r.full_name,
      role: r.role,
      must_change_password: !!r.must_change_password,
    },
  };
  cache.set(hash, { ctx, checkedAt: now });
  return ctx;
}

/** Thu hồi 1 session theo id. */
async function revokeSession(sessionId, reason) {
  await db.query(
    `UPDATE sessions SET revoked_at = UTC_TIMESTAMP(), revoke_reason = ?
      WHERE id = ? AND revoked_at IS NULL`,
    [reason, sessionId]
  );
  for (const [k, v] of cache) if (v.ctx.sessionId === sessionId) cache.delete(k);
}

/** Thu hồi mọi session của 1 user (tuỳ chọn giữ lại 1 session). */
async function revokeUserSessions(userId, reason, exceptSessionId = 0) {
  await db.query(
    `UPDATE sessions SET revoked_at = UTC_TIMESTAMP(), revoke_reason = ?
      WHERE user_id = ? AND revoked_at IS NULL AND id <> ?`,
    [reason, userId, exceptSessionId]
  );
  invalidateUser(userId);
}

/** Xoá cache của user để lần request sau đọc lại quyền/trạng thái từ DB. */
function invalidateUser(userId) {
  for (const [k, v] of cache) if (v.ctx.user.id === userId) cache.delete(k);
}

// ---------- middleware ----------
const isApi = req => req.originalUrl.startsWith('/api/');

/** Gắn req.auth = { sessionId, user } nếu đã đăng nhập, ngược lại null. */
async function attachAuth(req, res, next) {
  req.auth = null;
  if (!db.isReady()) return next();
  try {
    req.auth = await loadSession(req);
  } catch (err) {
    console.error('[Auth] Lỗi đọc session:', err.message);
  }
  next();
}

function requireAuth(req, res, next) {
  if (req.auth) return next();
  if (isApi(req)) {
    if (!db.isReady()) return res.status(503).json({ message: 'Database chưa sẵn sàng' });
    return res.status(401).json({ message: 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại' });
  }
  if (req.method === 'GET' && req.accepts('html')) return res.redirect('/login');
  return res.status(401).end();
}

/** Người dùng bị bắt đổi mật khẩu thì chưa được gọi các API khác. */
function requirePasswordChanged(req, res, next) {
  if (!req.auth.user.must_change_password) return next();
  return res.status(403).json({ code: 'MUST_CHANGE_PASSWORD', message: 'Bạn cần đổi mật khẩu trước khi tiếp tục' });
}

function requireAdmin(req, res, next) {
  if (req.auth && req.auth.user.role === 'admin') return next();
  logActivity({
    user: req.auth?.user,
    event: 'access_denied',
    detail: { path: `${req.method} ${req.originalUrl.split('?')[0]}` },
    ip: clientIp(req),
  });
  return res.status(403).json({ message: 'Bạn không có quyền thực hiện thao tác này' });
}

module.exports = {
  COOKIE_NAME,
  IDLE_MINUTES,
  MAX_HOURS,
  clientIp,
  setSessionCookie,
  clearSessionCookie,
  createSession,
  revokeSession,
  revokeUserSessions,
  invalidateUser,
  attachAuth,
  requireAuth,
  requirePasswordChanged,
  requireAdmin,
};
