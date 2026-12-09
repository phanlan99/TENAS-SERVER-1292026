// ============ Ghi nhật ký hoạt động ============
// Lưu ý: KHÔNG bao giờ truyền mật khẩu vào detail.
const db = require('./db');

/**
 * @param {object} p
 * @param {object} [p.user]    {id, emp_code, full_name} người thực hiện
 * @param {string} [p.empCode] dùng khi chưa có user (VD: đăng nhập sai)
 * @param {string} p.event     mã sự kiện, VD: 'login', 'login_failed', 'user_created'
 * @param {object|string} [p.detail] object sẽ được ghi dạng "key=value, key=value"
 * @param {string} [p.ip]
 */
async function logActivity({ user, empCode, event, detail, ip }) {
  let text = null;
  if (detail && typeof detail === 'object') {
    text = Object.entries(detail)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => `${k}=${v}`)
      .join(', ');
  } else if (detail) {
    text = String(detail);
  }

  try {
    await db.query(
      `INSERT INTO activity_logs (created_at, user_id, emp_code, full_name, event, detail, ip)
       VALUES (UTC_TIMESTAMP(), ?, ?, ?, ?, ?, ?)`,
      [
        user ? user.id : null,
        (user ? user.emp_code : empCode || '').slice(0, 32) || null,
        user ? String(user.full_name).slice(0, 128) : null,
        String(event).slice(0, 40),
        text ? text.slice(0, 1000) : null,
        ip ? String(ip).slice(0, 64) : null,
      ]
    );
  } catch (err) {
    // Ghi log lỗi không được làm hỏng thao tác chính
    console.error('[Activity] Không ghi được nhật ký:', err.message);
  }
}

module.exports = { logActivity };
