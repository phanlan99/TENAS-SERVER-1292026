// Xử lý form đăng nhập
(function () {
  const form = document.getElementById('loginForm');
  const empInput = document.getElementById('empCode');
  const pwInput = document.getElementById('password');
  const errorBox = document.getElementById('loginError');
  const submitBtn = document.getElementById('loginSubmit');
  const pwToggle = document.getElementById('pwToggle');

  // Nhớ mã nhân viên lần trước cho tiện (không lưu mật khẩu)
  try {
    const last = localStorage.getItem('tenas.lastEmpCode');
    if (last) { empInput.value = last; pwInput.focus(); }
  } catch { /* bỏ qua */ }

  pwToggle.addEventListener('click', () => {
    const show = pwInput.type === 'password';
    pwInput.type = show ? 'text' : 'password';
    pwToggle.textContent = show ? 'Ẩn' : 'Hiện';
    pwToggle.setAttribute('aria-label', show ? 'Ẩn mật khẩu' : 'Hiện mật khẩu');
  });

  function showError(msg) {
    errorBox.textContent = msg;
    errorBox.hidden = !msg;
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const emp_code = empInput.value.trim();
    const password = pwInput.value;
    if (!emp_code || !password) {
      showError('Vui lòng nhập mã nhân viên và mật khẩu.');
      (emp_code ? pwInput : empInput).focus();
      return;
    }

    showError('');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Đang đăng nhập…';

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emp_code, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || 'Đăng nhập thất bại');

      try { localStorage.setItem('tenas.lastEmpCode', emp_code); } catch { /* bỏ qua */ }
      window.location.replace('/');
    } catch (err) {
      showError(err.message === 'Failed to fetch' ? 'Không kết nối được máy chủ.' : err.message);
      pwInput.value = '';
      pwInput.focus();
      submitBtn.disabled = false;
      submitBtn.textContent = 'Đăng nhập';
    }
  });
})();
