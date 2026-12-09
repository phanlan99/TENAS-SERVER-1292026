// ============ API dành cho ADMIN ============
// Quản lý người dùng, phiên đăng nhập, tình trạng hệ thống, nhật ký hoạt động.
const os = require('os');
const asyncRouter = require('../async-router');
const db = require('../db');
const auth = require('../auth');
const { logActivity } = require('../activity');
const { hashPassword, randomPassword, validateNewPassword } = require('../security');

const EMP_CODE_RE = /^[A-Za-z0-9._-]{1,32}$/;
const ROLES = ['admin', 'user'];
const LOG_LIMIT = 500;
const CSV_LIMIT = 50000;
const BULK_LIMIT = 200;
const serverStartedAt = new Date();

function createAdminRouter({ cameraCount = 0 } = {}) {
  const router = asyncRouter();
  router.use(auth.requireAdmin);

  const ip = req => auth.clientIp(req);
  const me = req => req.auth.user;

  async function findUser(id) {
    const [u] = await db.query('SELECT * FROM users WHERE id = ?', [Number(id) || 0]);
    return u;
  }

  /** Số admin đang hoạt động, không tính user có id = excludeId. */
  async function countOtherActiveAdmins(excludeId) {
    const [{ n }] = await db.query(
      `SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND is_active = 1 AND id <> ?`, [excludeId]
    );
    return n;
  }

  function validateUserInput({ emp_code, full_name, role }) {
    if (!EMP_CODE_RE.test(emp_code || '')) {
      return 'Mã nhân viên chỉ gồm chữ, số, dấu . _ - (tối đa 32 ký tự)';
    }
    if (!full_name || full_name.length > 128) return 'Họ tên không được trống (tối đa 128 ký tự)';
    if (!ROLES.includes(role)) return 'Vai trò không hợp lệ';
    return null;
  }

  async function insertUser({ emp_code, full_name, role, password }) {
    const result = await db.query(
      `INSERT INTO users (emp_code, full_name, role, password_hash, must_change_password, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
      [emp_code, full_name, role, await hashPassword(password)]
    );
    return result.insertId;
  }

  // ---------------- Người dùng ----------------
  router.get('/users', async (req, res) => {
    const rows = await db.query(
      `SELECT u.id, u.emp_code, u.full_name, u.role, u.is_active, u.must_change_password,
              u.locked_until, u.last_login_at, u.created_at,
              (SELECT COUNT(*) FROM sessions s
                WHERE s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > UTC_TIMESTAMP()
                  AND s.last_seen_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? MINUTE)) AS active_sessions
         FROM users u ORDER BY u.emp_code`,
      [auth.IDLE_MINUTES]
    );
    res.json({
      users: rows.map(u => ({
        ...u,
        is_active: !!u.is_active,
        must_change_password: !!u.must_change_password,
        temp_locked: !!(u.locked_until && u.locked_until.getTime() > Date.now()),
      })),
      me: me(req).id,
    });
  });

  router.post('/users', async (req, res) => {
    const data = {
      emp_code: String(req.body?.emp_code || '').trim(),
      full_name: String(req.body?.full_name || '').trim(),
      role: String(req.body?.role || 'user'),
      password: String(req.body?.password || ''),
    };
    const err = validateUserInput(data) || validateNewPassword(data.password, data.emp_code);
    if (err) return res.status(400).json({ message: err });

    try {
      const id = await insertUser(data);
      await logActivity({
        user: me(req), event: 'user_created',
        detail: { target: data.emp_code, name: data.full_name, role: data.role }, ip: ip(req),
      });
      res.status(201).json({ id });
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: `Mã nhân viên ${data.emp_code} đã tồn tại` });
      throw e;
    }
  });

  // Thêm nhiều người dùng: mỗi phần tử {emp_code, full_name, role}.
  // password để trống -> mỗi người được sinh 1 mật khẩu ngẫu nhiên riêng.
  router.post('/users/bulk', async (req, res) => {
    const list = Array.isArray(req.body?.users) ? req.body.users : [];
    const shared = String(req.body?.password || '');
    if (!list.length) return res.status(400).json({ message: 'Danh sách trống' });
    if (list.length > BULK_LIMIT) return res.status(400).json({ message: `Tối đa ${BULK_LIMIT} người mỗi lần` });

    const results = [];
    for (const item of list) {
      const data = {
        emp_code: String(item?.emp_code || '').trim(),
        full_name: String(item?.full_name || '').trim(),
        role: String(item?.role || 'user').trim().toLowerCase(),
        password: shared || randomPassword(10),
      };
      const err = validateUserInput(data) || validateNewPassword(data.password, data.emp_code);
      if (err) {
        results.push({ emp_code: data.emp_code, full_name: data.full_name, ok: false, message: err });
        continue;
      }
      try {
        await insertUser(data);
        await logActivity({
          user: me(req), event: 'user_created',
          detail: { target: data.emp_code, name: data.full_name, role: data.role, bulk: 1 }, ip: ip(req),
        });
        results.push({ emp_code: data.emp_code, full_name: data.full_name, role: data.role, ok: true, password: data.password });
      } catch (e) {
        if (e.code !== 'ER_DUP_ENTRY') throw e;
        results.push({ emp_code: data.emp_code, full_name: data.full_name, ok: false, message: 'Mã nhân viên đã tồn tại' });
      }
    }
    res.json({ results });
  });

  // Sửa họ tên / vai trò / khoá - mở khoá
  router.patch('/users/:id', async (req, res) => {
    const target = await findUser(req.params.id);
    if (!target) return res.status(404).json({ message: 'Không tìm thấy người dùng' });
    const isSelf = target.id === me(req).id;

    const changes = {};
    if (req.body?.full_name !== undefined) {
      const name = String(req.body.full_name).trim();
      if (!name || name.length > 128) return res.status(400).json({ message: 'Họ tên không được trống (tối đa 128 ký tự)' });
      if (name !== target.full_name) changes.full_name = name;
    }
    if (req.body?.role !== undefined) {
      const role = String(req.body.role);
      if (!ROLES.includes(role)) return res.status(400).json({ message: 'Vai trò không hợp lệ' });
      if (role !== target.role) changes.role = role;
    }
    if (req.body?.is_active !== undefined) {
      const active = req.body.is_active ? 1 : 0;
      if (active !== target.is_active) changes.is_active = active;
    }
    if (!Object.keys(changes).length) return res.json({ ok: true });

    const losesAdmin = target.role === 'admin' && target.is_active &&
      (changes.role === 'user' || changes.is_active === 0);
    if (isSelf && losesAdmin) {
      return res.status(400).json({ message: 'Bạn không thể tự hạ quyền hoặc tự khoá tài khoản của mình' });
    }
    if (losesAdmin && (await countOtherActiveAdmins(target.id)) === 0) {
      return res.status(400).json({ message: 'Phải còn ít nhất 1 admin đang hoạt động' });
    }

    const sets = Object.keys(changes).map(k => `${k} = ?`);
    const params = Object.values(changes);
    if (changes.is_active === 1) sets.push('failed_attempts = 0', 'locked_until = NULL');
    await db.query(
      `UPDATE users SET ${sets.join(', ')}, updated_at = UTC_TIMESTAMP() WHERE id = ?`,
      [...params, target.id]
    );

    if (changes.is_active === 0) await auth.revokeUserSessions(target.id, 'locked');
    else auth.invalidateUser(target.id);

    // Ghi nhật ký
    if (changes.is_active !== undefined) {
      await logActivity({
        user: me(req), event: changes.is_active ? 'user_unlocked' : 'user_locked',
        detail: { target: target.emp_code }, ip: ip(req),
      });
    }
    const edited = {};
    if (changes.full_name) edited.name = `${target.full_name} -> ${changes.full_name}`;
    if (changes.role) edited.role = `${target.role} -> ${changes.role}`;
    if (Object.keys(edited).length) {
      await logActivity({ user: me(req), event: 'user_updated', detail: { target: target.emp_code, ...edited }, ip: ip(req) });
    }
    res.json({ ok: true });
  });

  router.post('/users/:id/reset-password', async (req, res) => {
    const target = await findUser(req.params.id);
    if (!target) return res.status(404).json({ message: 'Không tìm thấy người dùng' });
    if (target.id === me(req).id) {
      return res.status(400).json({ message: 'Hãy dùng chức năng "Đổi mật khẩu" cho tài khoản của bạn' });
    }
    const password = String(req.body?.password || '');
    const err = validateNewPassword(password, target.emp_code);
    if (err) return res.status(400).json({ message: err });

    await db.query(
      `UPDATE users SET password_hash = ?, must_change_password = 1, failed_attempts = 0,
              locked_until = NULL, updated_at = UTC_TIMESTAMP() WHERE id = ?`,
      [await hashPassword(password), target.id]
    );
    await auth.revokeUserSessions(target.id, 'password_reset');
    await logActivity({ user: me(req), event: 'password_reset', detail: { target: target.emp_code }, ip: ip(req) });
    res.json({ ok: true });
  });

  router.delete('/users/:id', async (req, res) => {
    const target = await findUser(req.params.id);
    if (!target) return res.status(404).json({ message: 'Không tìm thấy người dùng' });
    if (target.id === me(req).id) return res.status(400).json({ message: 'Bạn không thể tự xoá tài khoản của mình' });
    if (target.role === 'admin' && target.is_active && (await countOtherActiveAdmins(target.id)) === 0) {
      return res.status(400).json({ message: 'Phải còn ít nhất 1 admin đang hoạt động' });
    }

    await db.query('DELETE FROM users WHERE id = ?', [target.id]); // sessions tự xoá theo (ON DELETE CASCADE)
    auth.invalidateUser(target.id);
    await logActivity({
      user: me(req), event: 'user_deleted',
      detail: { target: target.emp_code, name: target.full_name }, ip: ip(req),
    });
    res.json({ ok: true });
  });

  // ---------------- Phiên đăng nhập ----------------
  router.get('/sessions', async (req, res) => {
    const rows = await db.query(
      `SELECT s.id, s.ip, s.user_agent, s.created_at, s.last_seen_at, u.emp_code, u.full_name, u.role
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.revoked_at IS NULL AND s.expires_at > UTC_TIMESTAMP()
          AND s.last_seen_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? MINUTE)
        ORDER BY s.last_seen_at DESC`,
      [auth.IDLE_MINUTES]
    );
    res.json({ sessions: rows.map(s => ({ ...s, is_current: s.id === req.auth.sessionId })) });
  });

  router.delete('/sessions/:id', async (req, res) => {
    const id = Number(req.params.id) || 0;
    if (id === req.auth.sessionId) {
      return res.status(400).json({ message: 'Không thể buộc đăng xuất phiên bạn đang dùng. Hãy dùng "Đăng xuất".' });
    }
    const [s] = await db.query(
      `SELECT s.id, u.emp_code FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.id = ? AND s.revoked_at IS NULL`, [id]
    );
    if (!s) return res.status(404).json({ message: 'Phiên không tồn tại hoặc đã kết thúc' });

    await auth.revokeSession(id, 'forced');
    await logActivity({ user: me(req), event: 'session_revoked', detail: { target: s.emp_code, session: id }, ip: ip(req) });
    res.json({ ok: true });
  });

  // ---------------- Tình trạng hệ thống ----------------
  router.get('/system', async (req, res) => {
    let database;
    try {
      const p = await db.ping();
      database = { ok: true, ...db.info(), version: p.version, latency_ms: p.latencyMs };
    } catch (e) {
      database = { ok: false, ...db.info(), error: e.message };
    }

    const [stats] = await db.query(
      `SELECT
         (SELECT COUNT(*) FROM users)                                            AS users_total,
         (SELECT COUNT(*) FROM users WHERE is_active = 1)                        AS users_active,
         (SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1)     AS admins,
         (SELECT COUNT(*) FROM users WHERE is_active = 0)                        AS users_locked,
         (SELECT COUNT(*) FROM users WHERE must_change_password = 1)             AS users_pending_pw,
         (SELECT COUNT(*) FROM sessions WHERE revoked_at IS NULL AND expires_at > UTC_TIMESTAMP()
             AND last_seen_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? MINUTE))    AS sessions_active,
         (SELECT COUNT(*) FROM activity_logs WHERE event = 'login'
             AND created_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 24 HOUR))       AS logins_24h,
         (SELECT COUNT(*) FROM activity_logs WHERE event IN ('login_failed','login_locked')
             AND created_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 24 HOUR))       AS failed_24h,
         (SELECT COUNT(*) FROM activity_logs)                                    AS logs_total`,
      [auth.IDLE_MINUTES]
    );

    const mem = process.memoryUsage();
    res.json({
      server: {
        hostname: os.hostname(),
        platform: `${os.type()} ${os.release()}`,
        node: process.version,
        started_at: serverStartedAt,
        uptime_sec: Math.round(process.uptime()),
        memory_rss_mb: Math.round(mem.rss / 1048576),
        heap_used_mb: Math.round(mem.heapUsed / 1048576),
        system_free_mb: Math.round(os.freemem() / 1048576),
        system_total_mb: Math.round(os.totalmem() / 1048576),
        cpus: os.cpus().length,
        camera_count: cameraCount,
      },
      database,
      stats,
      policy: {
        session_idle_minutes: auth.IDLE_MINUTES,
        session_max_hours: auth.MAX_HOURS,
      },
    });
  });

  // ---------------- Nhật ký hoạt động ----------------
  function buildLogFilter(q) {
    const where = [];
    const params = [];
    const like = s => `%${String(s).replace(/[\\%_]/g, m => '\\' + m)}%`;

    if (q.emp) { where.push('emp_code LIKE ?'); params.push(like(String(q.emp).trim())); }
    if (q.event && /^[a-z_]{1,40}$/.test(q.event)) { where.push('event = ?'); params.push(q.event); }
    const from = q.from ? new Date(q.from) : null;
    const to = q.to ? new Date(q.to) : null;
    if (from && !isNaN(from)) { where.push('created_at >= ?'); params.push(from); }
    if (to && !isNaN(to)) { where.push('created_at <= ?'); params.push(to); }
    if (q.q) {
      const s = like(String(q.q).trim().slice(0, 100));
      where.push('(detail LIKE ? OR full_name LIKE ? OR emp_code LIKE ? OR ip LIKE ? OR event LIKE ?)');
      params.push(s, s, s, s, s);
    }
    return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
  }

  router.get('/logs', async (req, res) => {
    const f = buildLogFilter(req.query);
    const [{ total }] = await db.query(`SELECT COUNT(*) AS total FROM activity_logs ${f.sql}`, f.params);
    const rows = await db.query(
      `SELECT id, created_at, emp_code, full_name, event, detail, ip
         FROM activity_logs ${f.sql} ORDER BY created_at DESC, id DESC LIMIT ?`,
      [...f.params, LOG_LIMIT]
    );
    res.json({ total, limit: LOG_LIMIT, rows });
  });

  router.get('/logs.csv', async (req, res) => {
    const f = buildLogFilter(req.query);
    const rows = await db.query(
      `SELECT created_at, emp_code, full_name, event, detail, ip
         FROM activity_logs ${f.sql} ORDER BY created_at DESC, id DESC LIMIT ?`,
      [...f.params, CSV_LIMIT]
    );

    const pad = n => String(n).padStart(2, '0');
    const fmt = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
      `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    const cell = v => {
      let s = v == null ? '' : String(v);
      if (/^[=+\-@]/.test(s)) s = `'${s}`; // chặn CSV injection khi mở bằng Excel
      return `"${s.replace(/"/g, '""')}"`;
    };

    const lines = [['Thời gian', 'Mã nhân viên', 'Họ tên', 'Sự kiện', 'Chi tiết', 'IP'].map(cell).join(',')];
    for (const r of rows) {
      lines.push([fmt(r.created_at), r.emp_code, r.full_name, r.event, r.detail, r.ip].map(cell).join(','));
    }

    await logActivity({ user: me(req), event: 'log_exported', detail: { rows: rows.length }, ip: ip(req) });

    const stamp = fmt(new Date()).replace(/[-: ]/g, '').slice(0, 12);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="nhat-ky-${stamp}.csv"`);
    res.send('﻿' + lines.join('\r\n')); // BOM để Excel đọc đúng tiếng Việt
  });

  return router;
}

module.exports = createAdminRouter;
