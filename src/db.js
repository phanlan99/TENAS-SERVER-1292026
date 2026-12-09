// ============ Kết nối MySQL + tự động tạo database/bảng ============
// Cấu hình đọc từ biến môi trường (file .env). Mật khẩu KHÔNG được ghi trong code.
//
// Quy ước thời gian: mọi cột DATETIME lưu theo giờ UTC (ghi bằng UTC_TIMESTAMP()),
// pool đặt timezone 'Z' để mysql2 đọc/ghi Date đúng UTC. Trình duyệt tự đổi sang giờ máy.
const mysql = require('mysql2/promise');
const { hashPassword, randomPassword } = require('./security');

const config = {
  host: process.env.DB_HOST || '192.168.122.10',
  port: Number(process.env.DB_PORT || 3307),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'Tenas_Server',
};

let pool = null;
let ready = false;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id                   INT UNSIGNED NOT NULL AUTO_INCREMENT,
    emp_code             VARCHAR(32)  NOT NULL COMMENT 'Mã nhân viên (dùng để đăng nhập)',
    full_name            VARCHAR(128) NOT NULL,
    role                 ENUM('admin','user') NOT NULL DEFAULT 'user',
    password_hash        VARCHAR(255) NOT NULL,
    is_active            TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '0 = bị admin khoá',
    must_change_password TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '1 = phải đổi mật khẩu ở lần đăng nhập tới',
    failed_attempts      INT UNSIGNED NOT NULL DEFAULT 0,
    locked_until         DATETIME     NULL COMMENT 'Khoá tạm do nhập sai mật khẩu nhiều lần',
    last_login_at        DATETIME     NULL,
    password_changed_at  DATETIME     NULL,
    created_at           DATETIME     NOT NULL,
    updated_at           DATETIME     NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_users_emp_code (emp_code)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS sessions (
    id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
    token_hash    CHAR(64)     NOT NULL COMMENT 'SHA-256 của token cookie (không lưu token gốc)',
    user_id       INT UNSIGNED NOT NULL,
    ip            VARCHAR(64)  NULL,
    user_agent    VARCHAR(255) NULL,
    created_at    DATETIME     NOT NULL,
    last_seen_at  DATETIME     NOT NULL,
    expires_at    DATETIME     NOT NULL,
    revoked_at    DATETIME     NULL,
    revoke_reason VARCHAR(32)  NULL COMMENT 'logout | forced | password_changed | password_reset | locked | expired',
    PRIMARY KEY (id),
    UNIQUE KEY uq_sessions_token (token_hash),
    KEY idx_sessions_user (user_id),
    KEY idx_sessions_active (revoked_at, expires_at),
    CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  // Không đặt khoá ngoại để giữ lại lịch sử kể cả khi người dùng đã bị xoá.
  `CREATE TABLE IF NOT EXISTS activity_logs (
    id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    created_at DATETIME      NOT NULL,
    user_id    INT UNSIGNED  NULL,
    emp_code   VARCHAR(32)   NULL,
    full_name  VARCHAR(128)  NULL,
    event      VARCHAR(40)   NOT NULL,
    detail     VARCHAR(1000) NULL,
    ip         VARCHAR(64)   NULL,
    PRIMARY KEY (id),
    KEY idx_logs_created (created_at),
    KEY idx_logs_emp (emp_code),
    KEY idx_logs_event (event)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

async function initDatabase() {
  if (!/^[A-Za-z0-9_]+$/.test(config.database)) {
    throw new Error(`DB_NAME "${config.database}" không hợp lệ (chỉ cho phép chữ, số, dấu _)`);
  }
  if (!config.password) {
    console.warn('[DB] Cảnh báo: DB_PASSWORD đang để trống. Hãy điền mật khẩu vào file .env');
  }

  // 1) Tạo database nếu chưa có
  const conn = await mysql.createConnection({
    host: config.host, port: config.port, user: config.user, password: config.password,
    connectTimeout: 10000,
  });
  try {
    await conn.query(
      `CREATE DATABASE IF NOT EXISTS \`${config.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } finally {
    await conn.end();
  }

  // 2) Tạo pool dùng chung cho toàn bộ ứng dụng
  if (!pool) {
    pool = mysql.createPool({
      ...config,
      waitForConnections: true,
      connectionLimit: 10,
      connectTimeout: 10000,
      timezone: 'Z',
      charset: 'utf8mb4',
    });
  }

  // 3) Tạo bảng nếu chưa có
  for (const sql of SCHEMA) await pool.query(sql);

  // 4) Tạo tài khoản admin đầu tiên nếu DB chưa có admin nào
  await ensureInitialAdmin();

  ready = true;
  console.log(`[DB] Đã kết nối ${config.host}:${config.port}/${config.database}`);
}

async function ensureInitialAdmin() {
  const [[{ n }]] = await pool.query(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin'`);
  if (n > 0) return;

  const empCode = (process.env.INIT_ADMIN_CODE || 'admin').trim();
  const fullName = (process.env.INIT_ADMIN_NAME || 'Administrator').trim();
  const fromEnv = !!process.env.INIT_ADMIN_PASSWORD;
  const password = process.env.INIT_ADMIN_PASSWORD || randomPassword(14);

  const [[exists]] = await pool.query('SELECT id FROM users WHERE emp_code = ?', [empCode]);
  if (exists) {
    console.warn(`[DB] Chưa có admin nào, nhưng mã "${empCode}" đã tồn tại với vai trò user. ` +
      'Hãy đổi INIT_ADMIN_CODE trong .env hoặc cập nhật role trực tiếp trong DB.');
    return;
  }

  await pool.query(
    `INSERT INTO users (emp_code, full_name, role, password_hash, must_change_password, created_at, updated_at)
     VALUES (?, ?, 'admin', ?, 1, UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
    [empCode, fullName, await hashPassword(password)]
  );

  console.log('==========================================================');
  console.log(' Đã tạo tài khoản ADMIN đầu tiên');
  console.log(`   Mã nhân viên : ${empCode}`);
  console.log(`   Mật khẩu     : ${fromEnv ? '(lấy từ INIT_ADMIN_PASSWORD trong .env)' : password}`);
  console.log(' Hệ thống sẽ yêu cầu đổi mật khẩu ở lần đăng nhập đầu tiên.');
  console.log('==========================================================');
}

/** Chạy câu SQL, trả về mảng rows (SELECT) hoặc kết quả (INSERT/UPDATE/DELETE). */
async function query(sql, params = []) {
  if (!pool) throw new Error('Database chưa sẵn sàng');
  const [rows] = await pool.query(sql, params);
  return rows;
}

/** Kiểm tra kết nối + đo độ trễ, dùng cho trang "Tình trạng hệ thống". */
async function ping() {
  const t0 = Date.now();
  const [[row]] = await pool.query('SELECT VERSION() AS version');
  return { version: row.version, latencyMs: Date.now() - t0 };
}

module.exports = {
  initDatabase,
  query,
  ping,
  isReady: () => ready,
  info: () => ({ host: config.host, port: config.port, database: config.database, user: config.user }),
};
