// ============ Tiện ích bảo mật: băm mật khẩu, sinh token, kiểm tra mật khẩu ============
// Dùng crypto.scrypt có sẵn trong Node.js (không cần thư viện ngoài).
// Định dạng lưu trong DB: scrypt$N$r$p$<salt base64>$<hash base64>
const crypto = require('crypto');

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;

function scryptAsync(password, salt, keylen, opts) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, opts, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(String(password), salt, KEY_LEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  return ['scrypt', SCRYPT_N, SCRYPT_R, SCRYPT_P, salt.toString('base64'), key.toString('base64')].join('$');
}

async function verifyPassword(password, stored) {
  try {
    const [algo, n, r, p, saltB64, hashB64] = String(stored || '').split('$');
    if (algo !== 'scrypt') return false;
    const expected = Buffer.from(hashB64, 'base64');
    const key = await scryptAsync(String(password), Buffer.from(saltB64, 'base64'), expected.length, {
      N: Number(n), r: Number(r), p: Number(p),
    });
    return key.length === expected.length && crypto.timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}

// Bỏ các ký tự dễ nhầm (0/O, 1/l/I) để người dùng dễ đọc lại mật khẩu tạm
const PW_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';

function randomPassword(length = 12) {
  let out = '';
  for (let i = 0; i < length; i++) out += PW_ALPHABET[crypto.randomInt(PW_ALPHABET.length)];
  return out;
}

function randomToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

const PASSWORD_MIN = 8;
const PASSWORD_MAX = 128;

/** Trả về thông báo lỗi (string) nếu mật khẩu không hợp lệ, ngược lại null. */
function validateNewPassword(password, empCode) {
  const pw = String(password || '');
  if (pw.length < PASSWORD_MIN) return `Mật khẩu phải có tối thiểu ${PASSWORD_MIN} ký tự.`;
  if (pw.length > PASSWORD_MAX) return `Mật khẩu tối đa ${PASSWORD_MAX} ký tự.`;
  if (empCode && pw.toLowerCase() === String(empCode).toLowerCase()) {
    return 'Mật khẩu không được trùng mã nhân viên.';
  }
  return null;
}

module.exports = {
  hashPassword,
  verifyPassword,
  randomPassword,
  randomToken,
  sha256,
  validateNewPassword,
  PASSWORD_MIN,
};
