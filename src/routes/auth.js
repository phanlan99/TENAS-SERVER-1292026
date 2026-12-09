// ============ API đăng nhập / đăng xuất / đổi mật khẩu ============
const asyncRouter = require('../async-router');
const db = require('../db');
const { logActivity } = require('../activity');
const { hashPassword, verifyPassword, randomToken, validateNewPassword } = require('../security');
const auth = require('../auth');

const router = asyncRouter();

const MAX_FAILED = Number(process.env.LOGIN_MAX_FAILED || 5);
const LOCK_MINUTES = Number(process.env.LOGIN_LOCK_MINUTES || 15);

// Băm giả để thời gian phản hồi giống nhau dù mã NV có tồn tại hay không
// (tránh dò ra mã nhân viên nào đang có tài khoản).
const dummyHash = hashPassword(randomToken());

const publicUser = u => ({
  id: u.id,
  emp_code: u.emp_code,
  full_name: u.full_name,
  role: u.role,
  must_change_password: !!u.must_change_password,
});

router.post('/login', async (req, res) => {
  if (!db.isReady()) {
    return res.status(503).json({ message: 'Chưa kết nối được database. Vui lòng thử lại sau hoặc báo admin.' });
  }

  const empCode = String(req.body?.emp_code || '').trim();
  const password = String(req.body?.password || '');
  const ip = auth.clientIp(req);

  if (!empCode || !password) {
    return res.status(400).json({ message: 'Vui lòng nhập mã nhân viên và mật khẩu' });
  }
  if (empCode.length > 32 || password.length > 200) {
    return res.status(400).json({ message: 'Thông tin đăng nhập không hợp lệ' });
  }

  const WRONG = 'Mã nhân viên hoặc mật khẩu không đúng';
  const [user] = await db.query('SELECT * FROM users WHERE emp_code = ? LIMIT 1', [empCode]);

  if (!user) {
    await verifyPassword(password, await dummyHash);
    await logActivity({ empCode, event: 'login_failed', detail: { reason: 'unknown_user' }, ip });
    return res.status(401).json({ message: WRONG });
  }

  if (user.locked_until && user.locked_until.getTime() > Date.now()) {
    const mins = Math.ceil((user.locked_until.getTime() - Date.now()) / 60000);
    await logActivity({ user, event: 'login_failed', detail: { reason: 'temporarily_locked' }, ip });
    return res.status(423).json({
      message: `Tài khoản tạm khoá do nhập sai mật khẩu nhiều lần. Thử lại sau ${mins} phút.`,
    });
  }

  if (!(await verifyPassword(password, user.password_hash))) {
    const failed = user.failed_attempts + 1;
    if (failed >= MAX_FAILED) {
      await db.query(
        `UPDATE users SET failed_attempts = 0,
                locked_until = DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE) WHERE id = ?`,
        [LOCK_MINUTES, user.id]
      );
      await logActivity({ user, event: 'login_locked', detail: { attempts: failed, minutes: LOCK_MINUTES }, ip });
      return res.status(423).json({
        message: `Nhập sai ${failed} lần. Tài khoản tạm khoá ${LOCK_MINUTES} phút.`,
      });
    }
    await db.query('UPDATE users SET failed_attempts = ? WHERE id = ?', [failed, user.id]);
    await logActivity({ user, event: 'login_failed', detail: { reason: 'wrong_password', attempts: failed }, ip });
    return res.status(401).json({ message: `${WRONG} (còn ${MAX_FAILED - failed} lần thử)` });
  }

  if (!user.is_active) {
    await logActivity({ user, event: 'login_failed', detail: { reason: 'disabled' }, ip });
    return res.status(403).json({ message: 'Tài khoản đã bị khoá. Vui lòng liên hệ admin.' });
  }

  await db.query(
    `UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = UTC_TIMESTAMP() WHERE id = ?`,
    [user.id]
  );
  const token = await auth.createSession(user, req);
  auth.setSessionCookie(res, token);
  await logActivity({ user, event: 'login', detail: { via: 'password' }, ip });

  res.json({ user: publicUser(user) });
});

// Các API dưới đây cần đã đăng nhập
router.use(auth.requireAuth);

router.get('/me', (req, res) => {
  res.json({ user: req.auth.user, session_id: req.auth.sessionId });
});

router.post('/logout', async (req, res) => {
  await auth.revokeSession(req.auth.sessionId, 'logout');
  auth.clearSessionCookie(res);
  await logActivity({ user: req.auth.user, event: 'logout', ip: auth.clientIp(req) });
  res.json({ ok: true });
});

router.post('/change-password', async (req, res) => {
  const current = String(req.body?.current_password || '');
  const next = String(req.body?.new_password || '');
  const me = req.auth.user;

  const [user] = await db.query('SELECT id, emp_code, password_hash FROM users WHERE id = ?', [me.id]);
  if (!user) return res.status(404).json({ message: 'Không tìm thấy tài khoản' });

  if (!(await verifyPassword(current, user.password_hash))) {
    return res.status(400).json({ message: 'Mật khẩu hiện tại không đúng' });
  }
  const err = validateNewPassword(next, user.emp_code);
  if (err) return res.status(400).json({ message: err });
  if (next === current) return res.status(400).json({ message: 'Mật khẩu mới phải khác mật khẩu hiện tại' });

  await db.query(
    `UPDATE users SET password_hash = ?, must_change_password = 0,
            password_changed_at = UTC_TIMESTAMP(), updated_at = UTC_TIMESTAMP() WHERE id = ?`,
    [await hashPassword(next), me.id]
  );
  // Đăng xuất các thiết bị khác, giữ lại phiên hiện tại
  await auth.revokeUserSessions(me.id, 'password_changed', req.auth.sessionId);
  await logActivity({ user: me, event: 'password_changed', ip: auth.clientIp(req) });

  res.json({ ok: true });
});

module.exports = router;
