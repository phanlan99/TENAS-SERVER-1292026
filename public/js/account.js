/* =========================================================
   MENU TÀI KHOẢN + QUẢN TRỊ (Quản lý người dùng, Tình trạng hệ thống,
   Nhật ký hoạt động, Đổi mật khẩu, Đăng xuất)
   - Admin: thấy đủ các mục.
   - User : chỉ có Đổi mật khẩu + Đăng xuất.
   Phân quyền thật sự được kiểm tra ở server; phần này chỉ là giao diện.
   ========================================================= */
(function () {
  'use strict';

  // ---------- 1) Hết phiên -> tự chuyển về trang đăng nhập ----------
  const nativeFetch = window.fetch.bind(window);
  let redirecting = false;
  window.fetch = async (input, init) => {
    const res = await nativeFetch(input, init);
    if (res.status === 401 && !redirecting) {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      if (path.startsWith('/api/') && path !== '/api/auth/login') {
        redirecting = true;
        location.replace('/login');
      }
    }
    return res;
  };

  // ---------- 2) Tiện ích ----------
  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.message || `Lỗi máy chủ (${res.status})`);
      err.status = res.status;
      err.code = data.code;
      throw err;
    }
    return data;
  }

  /** Tạo phần tử DOM an toàn (không dùng innerHTML -> tránh XSS). */
  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'style') el.style.cssText = v;
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k in el && !k.includes('-')) el[k] = v;
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const c of children.flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  const pad = n => String(n).padStart(2, '0');
  function fmtTime(value) {
    if (!value) return '';
    const d = new Date(value);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ` +
      `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
  }
  function fmtDuration(sec) {
    const d = Math.floor(sec / 86400);
    const hh = Math.floor((sec % 86400) / 3600);
    const mm = Math.floor((sec % 3600) / 60);
    return d ? `${d} ngày ${hh} giờ` : hh ? `${hh} giờ ${mm} phút` : `${mm} phút`;
  }
  function initials(name) {
    const parts = String(name || '?').trim().split(/\s+/);
    const first = parts[0][0] || '?';
    const last = parts.length > 1 ? parts[parts.length - 1][0] : '';
    return (first + last).toUpperCase();
  }

  const PW_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  function randomPassword(len = 12) {
    const buf = new Uint32Array(len);
    crypto.getRandomValues(buf);
    return Array.from(buf, n => PW_ALPHABET[n % PW_ALPHABET.length]).join('');
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Đã sao chép');
    } catch {
      toast('Không sao chép được, hãy bôi đen và Ctrl+C', true);
    }
  }

  let toastHost = null;
  function toast(message, isError = false) {
    if (!toastHost) toastHost = document.body.appendChild(h('div', { class: 'acc-toast-host', 'aria-live': 'polite' }));
    const t = toastHost.appendChild(h('div', { class: `acc-toast${isError ? ' is-error' : ''}` }, message));
    setTimeout(() => t.remove(), isError ? 6000 : 3200);
  }

  const ROLE_LABEL = { admin: 'Admin', user: 'User' };

  const EVENTS = {
    login:            ['Đăng nhập', 'ok'],
    logout:           ['Đăng xuất', 'neutral'],
    login_failed:     ['Đăng nhập sai', 'warn'],
    login_locked:     ['Khoá tạm (sai MK)', 'danger'],
    session_revoked:  ['Buộc đăng xuất', 'danger'],
    password_changed: ['Đổi mật khẩu', 'info'],
    password_reset:   ['Đặt lại mật khẩu', 'info'],
    user_created:     ['Tạo người dùng', 'info'],
    user_updated:     ['Sửa người dùng', 'info'],
    user_locked:      ['Khoá người dùng', 'danger'],
    user_unlocked:    ['Mở khoá người dùng', 'info'],
    user_deleted:     ['Xoá người dùng', 'danger'],
    access_denied:    ['Bị từ chối quyền', 'danger'],
    log_exported:     ['Xuất nhật ký', 'neutral'],
  };
  const eventBadge = ev => {
    const [label, tone] = EVENTS[ev] || [ev, 'neutral'];
    return h('span', { class: `acc-badge ${tone}` }, label);
  };

  const state = { user: null };

  // ---------- 3) Hộp thoại dùng chung ----------
  function openDialog({ title, size, body, headActions = [], closable = true, onClose }) {
    const close = () => { if (dlg.open) dlg.close(); };
    const dlg = h('dialog', { class: `acc-dialog${size ? ' is-' + size : ''}`, 'aria-label': title },
      h('div', { class: 'acc-dialog-head' },
        h('div', { class: 'acc-dialog-title' }, title),
        h('div', { class: 'acc-dialog-head-actions' },
          headActions,
          closable && h('button', { class: 'acc-btn', type: 'button', onclick: close }, 'Đóng'))),
      h('div', { class: 'acc-dialog-body' }, body));
    dlg.addEventListener('cancel', e => { if (!closable) e.preventDefault(); });
    dlg.addEventListener('close', () => { dlg.remove(); if (onClose) onClose(); });
    document.body.appendChild(dlg);
    dlg.showModal();
    return { dlg, close };
  }

  function confirmDialog({ title, message, confirmText = 'Xác nhận', danger = false }) {
    return new Promise(resolve => {
      let result = false;
      const ok = h('button', {
        class: `acc-btn ${danger ? 'acc-btn-danger' : 'acc-btn-primary'}`, type: 'button',
        onclick: () => { result = true; d.close(); },
      }, confirmText);
      const d = openDialog({
        title,
        body: [
          h('p', { style: 'font-size:14px;line-height:1.55' }, message),
          h('div', { class: 'acc-dialog-foot' },
            h('button', { class: 'acc-btn', type: 'button', onclick: () => d.close() }, 'Hủy'), ok),
        ],
        onClose: () => resolve(result),
      });
      ok.focus();
    });
  }

  function secretDialog({ title, message, secret }) {
    openDialog({
      title,
      body: [
        h('p', { style: 'font-size:14px;line-height:1.55' }, message),
        h('div', { class: 'acc-secret' }, secret),
        h('p', { class: 'acc-hint' }, 'Mật khẩu này chỉ hiện một lần. Hãy gửi cho người dùng qua kênh an toàn.'),
        h('div', { class: 'acc-dialog-foot' },
          h('button', { class: 'acc-btn acc-btn-primary', type: 'button', onclick: () => copyText(secret) }, 'Sao chép mật khẩu')),
      ],
    });
  }

  const loadingRow = cols => h('tr', null, h('td', { class: 'empty', colSpan: cols }, 'Đang tải…'));
  const emptyRow = (cols, text) => h('tr', null, h('td', { class: 'empty', colSpan: cols }, text));
  const table = (headers, tbody, tall) =>
    h('div', { class: `acc-table-wrap${tall ? ' is-tall' : ''}` },
      h('table', { class: 'acc-table' },
        h('thead', null, h('tr', null, headers.map(t => h('th', null, t)))),
        tbody));

  // ---------- 4) Đổi mật khẩu ----------
  function openChangePassword({ forced = false } = {}) {
    const cur = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    const nw = h('input', { type: 'password', autocomplete: 'new-password', required: true });
    const cf = h('input', { type: 'password', autocomplete: 'new-password', required: true });
    const err = h('div', { class: 'acc-error', role: 'alert', hidden: true });
    const save = h('button', { class: 'acc-btn acc-btn-primary', type: 'submit' }, 'Lưu mật khẩu');

    const showErr = msg => { err.textContent = msg; err.hidden = !msg; };

    const form = h('form', {
      style: 'display:flex;flex-direction:column;gap:14px',
      onsubmit: async e => {
        e.preventDefault();
        if (!cur.value || !nw.value) return showErr('Vui lòng nhập đủ thông tin.');
        if (nw.value.length < 8) return showErr('Mật khẩu mới phải có tối thiểu 8 ký tự.');
        if (nw.value.toLowerCase() === state.user.emp_code.toLowerCase()) return showErr('Mật khẩu không được trùng mã nhân viên.');
        if (nw.value !== cf.value) return showErr('Nhập lại mật khẩu mới không khớp.');
        showErr('');
        save.disabled = true;
        try {
          await api('POST', '/api/auth/change-password', { current_password: cur.value, new_password: nw.value });
          d.close();
          toast('Đã đổi mật khẩu thành công');
          if (forced) location.reload();
        } catch (ex) {
          showErr(ex.message);
          save.disabled = false;
        }
      },
    },
      forced && h('div', { class: 'acc-badge warn', style: 'white-space:normal;padding:10px 12px;border-radius:9px;font-size:13px' },
        'Đây là lần đăng nhập đầu tiên hoặc mật khẩu vừa được admin đặt lại. Vui lòng đổi mật khẩu để tiếp tục.'),
      h('label', { class: 'acc-field' }, h('span', null, 'Mật khẩu hiện tại'), cur),
      h('label', { class: 'acc-field' }, h('span', null, 'Mật khẩu mới'), nw),
      h('label', { class: 'acc-field' }, h('span', null, 'Nhập lại mật khẩu mới'), cf),
      h('p', { class: 'acc-hint' }, 'Tối thiểu 8 ký tự và không được trùng mã nhân viên.'),
      err,
      h('div', { class: 'acc-dialog-foot' },
        forced
          ? h('button', { class: 'acc-btn', type: 'button', onclick: logout }, 'Đăng xuất')
          : h('button', { class: 'acc-btn', type: 'button', onclick: () => d.close() }, 'Hủy'),
        save));

    const d = openDialog({ title: 'Đổi mật khẩu', body: form, closable: !forced });
    cur.focus();
  }

  async function logout() {
    try { await api('POST', '/api/auth/logout'); } catch { /* vẫn chuyển trang */ }
    location.replace('/login');
  }

  // ---------- 5) Quản lý người dùng ----------
  function openUsersDialog() {
    const tbody = h('tbody');
    let meId = state.user.id;

    async function load() {
      tbody.replaceChildren(loadingRow(6));
      try {
        const data = await api('GET', '/api/admin/users');
        meId = data.me;
        tbody.replaceChildren(...(data.users.length ? data.users.map(renderRow) : [emptyRow(6, 'Chưa có người dùng')]));
      } catch (e) {
        tbody.replaceChildren(emptyRow(6, e.message));
      }
    }

    function renderRow(u) {
      const self = u.id === meId;
      const url = `/api/admin/users/${u.id}`;

      const nameInput = h('input', { class: 'acc-input acc-input-sm', value: u.full_name, maxLength: 128, 'aria-label': 'Họ tên' });
      nameInput.addEventListener('change', async () => {
        const v = nameInput.value.trim();
        if (!v) { nameInput.value = u.full_name; return; }
        try {
          await api('PATCH', url, { full_name: v });
          u.full_name = v;
          toast(`Đã lưu họ tên ${u.emp_code}`);
        } catch (e) {
          toast(e.message, true);
          nameInput.value = u.full_name;
        }
      });

      const roleSel = h('select', { class: 'acc-select acc-select-sm', disabled: self, 'aria-label': 'Vai trò' },
        h('option', { value: 'user' }, 'User'),
        h('option', { value: 'admin' }, 'Admin'));
      roleSel.value = u.role;
      roleSel.addEventListener('change', async () => {
        const role = roleSel.value;
        const ok = await confirmDialog({
          title: 'Đổi vai trò',
          message: `Đổi vai trò của ${u.full_name} (${u.emp_code}) thành ${ROLE_LABEL[role]}?`,
        });
        if (!ok) { roleSel.value = u.role; return; }
        try {
          await api('PATCH', url, { role });
          u.role = role;
          toast('Đã cập nhật vai trò');
        } catch (e) {
          toast(e.message, true);
          roleSel.value = u.role;
        }
      });

      const status = [
        u.is_active ? h('span', { class: 'acc-badge ok' }, 'Hoạt động') : h('span', { class: 'acc-badge danger' }, 'Đã khoá'),
        u.temp_locked && h('span', { class: 'acc-badge danger' }, 'Tạm khoá (sai MK)'),
        u.must_change_password && h('span', { class: 'acc-badge warn' }, 'Chờ đổi mật khẩu'),
        u.active_sessions > 0 && h('span', { class: 'acc-badge info' }, 'Đang online'),
      ];

      const actions = h('div', { class: 'acc-actions' },
        h('button', { class: 'acc-btn acc-btn-sm', type: 'button', disabled: self, onclick: () => resetPassword(u) }, 'Đặt lại mật khẩu'),
        h('button', { class: 'acc-btn acc-btn-sm', type: 'button', disabled: self, onclick: () => toggleActive(u) }, u.is_active ? 'Khoá' : 'Mở khoá'),
        h('button', { class: 'acc-btn acc-btn-sm acc-btn-danger', type: 'button', disabled: self, onclick: () => removeUser(u) }, 'Xoá'));

      return h('tr', { class: self ? 'is-current' : '' },
        h('td', { class: 'mono nowrap' }, u.emp_code, self && h('span', { class: 'you-tag' }, '(bạn)')),
        h('td', null, nameInput),
        h('td', null, roleSel),
        h('td', null, status),
        h('td', { class: 'nowrap' }, u.last_login_at ? fmtTime(u.last_login_at) : 'Chưa đăng nhập'),
        h('td', null, actions));
    }

    async function toggleActive(u) {
      const lock = u.is_active;
      const ok = await confirmDialog({
        title: lock ? 'Khoá tài khoản' : 'Mở khoá tài khoản',
        message: lock
          ? `Khoá ${u.full_name} (${u.emp_code})? Người này sẽ bị đăng xuất ngay và không thể đăng nhập.`
          : `Mở khoá cho ${u.full_name} (${u.emp_code})?`,
        confirmText: lock ? 'Khoá' : 'Mở khoá',
        danger: lock,
      });
      if (!ok) return;
      try {
        await api('PATCH', `/api/admin/users/${u.id}`, { is_active: !lock });
        toast(lock ? 'Đã khoá tài khoản' : 'Đã mở khoá tài khoản');
        load();
      } catch (e) { toast(e.message, true); }
    }

    async function removeUser(u) {
      const ok = await confirmDialog({
        title: 'Xoá người dùng',
        message: `Xoá vĩnh viễn ${u.full_name} (${u.emp_code})? Nhật ký hoạt động cũ của người này vẫn được giữ lại.`,
        confirmText: 'Xoá', danger: true,
      });
      if (!ok) return;
      try {
        await api('DELETE', `/api/admin/users/${u.id}`);
        toast('Đã xoá người dùng');
        load();
      } catch (e) { toast(e.message, true); }
    }

    function resetPassword(u) {
      const pw = h('input', { class: 'acc-input', value: randomPassword(), autocomplete: 'off', spellcheck: false });
      const err = h('div', { class: 'acc-error', hidden: true });
      const submit = h('button', { class: 'acc-btn acc-btn-primary', type: 'button' }, 'Đặt lại');
      submit.addEventListener('click', async () => {
        submit.disabled = true;
        try {
          await api('POST', `/api/admin/users/${u.id}/reset-password`, { password: pw.value });
          d.close();
          secretDialog({
            title: 'Đã đặt lại mật khẩu',
            message: `Mật khẩu tạm của ${u.full_name} (${u.emp_code}). Người dùng sẽ phải đổi mật khẩu khi đăng nhập.`,
            secret: pw.value,
          });
          load();
        } catch (e) {
          err.textContent = e.message; err.hidden = false; submit.disabled = false;
        }
      });
      const d = openDialog({
        title: 'Đặt lại mật khẩu',
        body: [
          h('p', { style: 'font-size:14px;line-height:1.55' },
            `Đặt mật khẩu tạm cho ${u.full_name} (${u.emp_code}). Mọi phiên đăng nhập hiện tại của người này sẽ bị đăng xuất.`),
          h('label', { class: 'acc-field' }, h('span', null, 'Mật khẩu tạm'),
            h('div', { class: 'acc-inline' }, pw,
              h('button', { class: 'acc-btn', type: 'button', onclick: () => { pw.value = randomPassword(); } }, 'Tạo ngẫu nhiên'))),
          err,
          h('div', { class: 'acc-dialog-foot' },
            h('button', { class: 'acc-btn', type: 'button', onclick: () => d.close() }, 'Hủy'), submit),
        ],
      });
    }

    // --- Form thêm 1 người dùng ---
    const addEmp = h('input', { class: 'acc-input', maxLength: 32, autocomplete: 'off' });
    const addName = h('input', { class: 'acc-input', maxLength: 128, autocomplete: 'off' });
    const addRole = h('select', { class: 'acc-select' }, h('option', { value: 'user' }, 'User'), h('option', { value: 'admin' }, 'Admin'));
    const addPw = h('input', { class: 'acc-input', value: randomPassword(), autocomplete: 'off', spellcheck: false });
    const addBtn = h('button', { class: 'acc-btn acc-btn-primary', type: 'submit', style: 'min-height:40px' }, 'Tạo người dùng');

    const addForm = h('form', {
      class: 'acc-add-grid',
      onsubmit: async e => {
        e.preventDefault();
        const body = { emp_code: addEmp.value.trim(), full_name: addName.value.trim(), role: addRole.value, password: addPw.value };
        if (!body.emp_code || !body.full_name) return toast('Vui lòng nhập mã nhân viên và họ tên', true);
        addBtn.disabled = true;
        try {
          await api('POST', '/api/admin/users', body);
          secretDialog({
            title: 'Đã tạo người dùng',
            message: `Đã tạo ${body.full_name} (${body.emp_code}) với vai trò ${ROLE_LABEL[body.role]}. Mật khẩu ban đầu:`,
            secret: body.password,
          });
          addEmp.value = ''; addName.value = ''; addRole.value = 'user'; addPw.value = randomPassword();
          load();
        } catch (ex) {
          toast(ex.message, true);
        } finally {
          addBtn.disabled = false;
        }
      },
    },
      h('label', { class: 'acc-field' }, h('span', null, 'Mã nhân viên'), addEmp),
      h('label', { class: 'acc-field' }, h('span', null, 'Họ tên'), addName),
      h('label', { class: 'acc-field' }, h('span', null, 'Vai trò'), addRole),
      h('label', { class: 'acc-field' }, h('span', null, 'Mật khẩu ban đầu'),
        h('div', { class: 'acc-inline' }, addPw,
          h('button', { class: 'acc-btn acc-btn-sm', type: 'button', onclick: () => { addPw.value = randomPassword(); } }, 'Tạo ngẫu nhiên'))),
      addBtn);

    // --- Thêm nhiều người dùng ---
    const bulkText = h('textarea', {
      placeholder: 'Mỗi dòng 1 người: Mã NV, Họ tên, Vai trò (admin/user — bỏ trống = user)\n' +
        '21386, Nguyễn Văn A\n21525, Trần Thị B, admin\n(Có thể dán trực tiếp từ Excel)',
      spellcheck: false,
    });
    const bulkPw = h('input', { class: 'acc-input', placeholder: 'Để trống = mỗi người 1 mật khẩu ngẫu nhiên', autocomplete: 'off' });
    const bulkBtn = h('button', { class: 'acc-btn acc-btn-primary', type: 'button' }, 'Thêm danh sách');
    bulkBtn.addEventListener('click', async () => {
      const users = bulkText.value.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(line => {
        const [emp_code = '', full_name = '', role = ''] = line.split(/\t|,|;/).map(s => s.trim());
        return { emp_code, full_name, role: role || 'user' };
      });
      if (!users.length) return toast('Danh sách trống', true);
      bulkBtn.disabled = true;
      try {
        const { results } = await api('POST', '/api/admin/users/bulk', { users, password: bulkPw.value });
        showBulkResults(results);
        if (results.every(r => r.ok)) bulkText.value = '';
        load();
      } catch (e) {
        toast(e.message, true);
      } finally {
        bulkBtn.disabled = false;
      }
    });

    function showBulkResults(results) {
      const okRows = results.filter(r => r.ok);
      const tsv = ['Mã NV\tHọ tên\tVai trò\tMật khẩu ban đầu', ...okRows.map(r => `${r.emp_code}\t${r.full_name}\t${r.role}\t${r.password}`)].join('\n');
      openDialog({
        title: `Kết quả: ${okRows.length}/${results.length} người dùng được tạo`,
        size: 'medium',
        body: [
          table(['Mã NV', 'Họ tên', 'Kết quả', 'Mật khẩu ban đầu'], h('tbody', null, results.map(r =>
            h('tr', null,
              h('td', { class: 'mono' }, r.emp_code || '—'),
              h('td', null, r.full_name || '—'),
              h('td', null, r.ok ? h('span', { class: 'acc-badge ok' }, 'Đã tạo') : h('span', { class: 'acc-badge danger' }, r.message)),
              h('td', { class: 'mono' }, r.ok ? r.password : ''))))),
          h('p', { class: 'acc-hint' }, 'Mật khẩu chỉ hiện một lần. Bấm sao chép rồi dán vào Excel để gửi cho từng người.'),
          okRows.length && h('div', { class: 'acc-dialog-foot' },
            h('button', { class: 'acc-btn acc-btn-primary', type: 'button', onclick: () => copyText(tsv) }, 'Sao chép danh sách')),
        ],
      });
    }

    openDialog({
      title: 'Quản lý người dùng',
      size: 'wide',
      headActions: [h('button', { class: 'acc-btn', type: 'button', onclick: load }, 'Làm mới')],
      body: [
        table(['Mã nhân viên', 'Họ tên', 'Vai trò', 'Trạng thái', 'Đăng nhập gần nhất', 'Thao tác'], tbody),
        h('div', { class: 'acc-section-title' }, 'Thêm người dùng'),
        addForm,
        h('details', { class: 'acc-details' },
          h('summary', null, 'Thêm nhiều người dùng'),
          h('div', { class: 'acc-details-body' },
            h('label', { class: 'acc-field' }, h('span', null, 'Danh sách'), bulkText),
            h('label', { class: 'acc-field' }, h('span', null, 'Mật khẩu ban đầu chung (tuỳ chọn)'), bulkPw),
            h('div', null, bulkBtn))),
      ],
    });
    load();
  }

  // ---------- 6) Tình trạng hệ thống + phiên đăng nhập ----------
  function openSystemDialog() {
    const statsBox = h('div', { class: 'acc-stats' });
    const infoBox = h('dl', { class: 'acc-kv' });
    const sessBody = h('tbody');

    const stat = (label, value, sub, tone) =>
      h('div', { class: 'acc-stat' },
        h('div', { class: 'acc-stat-label' }, label),
        h('div', { class: 'acc-stat-value', style: tone ? `color:var(--state-${tone}-fg)` : '' }, value),
        sub && h('div', { class: 'acc-stat-sub' }, sub));

    async function loadSystem() {
      statsBox.replaceChildren(h('div', { class: 'acc-hint' }, 'Đang tải…'));
      try {
        const { server: s, database: db, stats: st, policy } = await api('GET', '/api/admin/system');
        statsBox.replaceChildren(
          stat('Database', db.ok ? 'Kết nối tốt' : 'Lỗi', db.ok ? `Độ trễ ${db.latency_ms} ms` : db.error, db.ok ? 'online' : 'off'),
          stat('Máy chủ web', 'Đang chạy', `Đã chạy ${fmtDuration(s.uptime_sec)}`, 'online'),
          stat('Phiên đang đăng nhập', st.sessions_active),
          stat('Người dùng', st.users_total, `${st.users_active} hoạt động · ${st.users_locked} bị khoá`),
          stat('Admin', st.admins),
          stat('Chờ đổi mật khẩu', st.users_pending_pw, null, st.users_pending_pw ? 'warn' : null),
          stat('Đăng nhập (24 giờ)', st.logins_24h),
          stat('Đăng nhập sai (24 giờ)', st.failed_24h, null, st.failed_24h ? 'warn' : null));

        const kv = [
          ['Tên máy chủ', s.hostname],
          ['Hệ điều hành', s.platform],
          ['Node.js', s.node],
          ['Khởi động lúc', fmtTime(s.started_at)],
          ['RAM ứng dụng', `${s.memory_rss_mb} MB (heap ${s.heap_used_mb} MB)`],
          ['RAM hệ thống', `còn trống ${s.system_free_mb} / ${s.system_total_mb} MB`],
          ['CPU', `${s.cpus} nhân`],
          ['Camera đang giám sát', s.camera_count],
          ['Database', `${db.host}:${db.port} / ${db.database}`],
          ['Phiên bản DB', db.version || '—'],
          ['Tổng số nhật ký', st.logs_total],
          ['Chính sách phiên', `Tự đăng xuất sau ${policy.session_idle_minutes} phút không hoạt động, tối đa ${policy.session_max_hours} giờ`],
        ];
        infoBox.replaceChildren(...kv.flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v)]));
      } catch (e) {
        statsBox.replaceChildren(h('div', { class: 'acc-error' }, e.message));
      }
    }

    async function loadSessions() {
      sessBody.replaceChildren(loadingRow(6));
      try {
        const { sessions } = await api('GET', '/api/admin/sessions');
        if (!sessions.length) return sessBody.replaceChildren(emptyRow(6, 'Không có phiên nào'));
        sessBody.replaceChildren(...sessions.map(s => h('tr', { class: s.is_current ? 'is-current' : '', title: s.user_agent || '' },
          h('td', { class: 'mono' }, s.emp_code, s.is_current && h('span', { class: 'you-tag' }, '(phiên này)')),
          h('td', null, s.full_name),
          h('td', { class: 'mono' }, s.ip || ''),
          h('td', { class: 'mono nowrap' }, fmtTime(s.created_at)),
          h('td', { class: 'mono nowrap' }, fmtTime(s.last_seen_at)),
          h('td', null, h('button', {
            class: 'acc-btn acc-btn-sm acc-btn-danger', type: 'button', disabled: s.is_current,
            onclick: async () => {
              const ok = await confirmDialog({
                title: 'Buộc đăng xuất', confirmText: 'Buộc đăng xuất', danger: true,
                message: `Buộc đăng xuất phiên của ${s.full_name} (${s.emp_code}) từ IP ${s.ip || '?'}?`,
              });
              if (!ok) return;
              try {
                await api('DELETE', `/api/admin/sessions/${s.id}`);
                toast('Đã buộc đăng xuất');
                loadSessions();
              } catch (e) { toast(e.message, true); }
            },
          }, 'Buộc đăng xuất')))));
      } catch (e) {
        sessBody.replaceChildren(emptyRow(6, e.message));
      }
    }

    const refresh = () => { loadSystem(); loadSessions(); };
    openDialog({
      title: 'Tình trạng hệ thống',
      size: 'wide',
      headActions: [h('button', { class: 'acc-btn', type: 'button', onclick: refresh }, 'Làm mới')],
      body: [
        statsBox,
        h('div', { class: 'acc-section-title' }, 'Thông tin máy chủ'),
        infoBox,
        h('div', { class: 'acc-section-title' }, 'Phiên đang đăng nhập'),
        table(['Mã nhân viên', 'Họ tên', 'IP', 'Bắt đầu', 'Hoạt động gần nhất', 'Thao tác'], sessBody),
      ],
    });
    refresh();
  }

  // ---------- 7) Nhật ký hoạt động ----------
  function openLogsDialog() {
    const fEmp = h('input', { class: 'acc-input', maxLength: 32 });
    const fEvent = h('select', { class: 'acc-select' },
      h('option', { value: '' }, 'Tất cả sự kiện'),
      Object.entries(EVENTS).map(([k, [label]]) => h('option', { value: k }, label)));
    const fFrom = h('input', { class: 'acc-input', type: 'date' });
    const fTo = h('input', { class: 'acc-input', type: 'date' });
    const fQ = h('input', { class: 'acc-input', placeholder: 'Tìm trong nhật ký…', maxLength: 100 });
    const summary = h('p', { class: 'acc-hint' });
    const tbody = h('tbody');

    const CHIPS = [
      ['', 'Tất cả sự kiện'], ['login', 'Đăng nhập'], ['login_failed', 'Đăng nhập sai'],
      ['access_denied', 'Bị từ chối quyền'], ['user_updated', 'Sửa người dùng'], ['session_revoked', 'Buộc đăng xuất'],
    ];
    const chipEls = CHIPS.map(([ev, label]) => h('button', {
      class: 'acc-chip', type: 'button', dataset: null,
      onclick: () => { fEvent.value = ev; load(); },
    }, label));
    const syncChips = () => chipEls.forEach((c, i) => c.classList.toggle('active', CHIPS[i][0] === fEvent.value));

    function params() {
      const p = new URLSearchParams();
      if (fEmp.value.trim()) p.set('emp', fEmp.value.trim());
      if (fEvent.value) p.set('event', fEvent.value);
      if (fFrom.value) p.set('from', new Date(`${fFrom.value}T00:00:00`).toISOString());
      if (fTo.value) p.set('to', new Date(`${fTo.value}T23:59:59.999`).toISOString());
      if (fQ.value.trim()) p.set('q', fQ.value.trim());
      return p;
    }

    async function load() {
      syncChips();
      tbody.replaceChildren(loadingRow(6));
      try {
        const { rows, total, limit } = await api('GET', `/api/admin/logs?${params()}`);
        summary.textContent = `${total} sự kiện${total > limit ? ` (hiển thị ${limit} mới nhất — dùng Xuất CSV để lấy đầy đủ)` : ''}. ` +
          'Mật khẩu không bao giờ được ghi lại. Giờ hiển thị theo máy của bạn.';
        tbody.replaceChildren(...(rows.length ? rows.map(r => h('tr', null,
          h('td', { class: 'nowrap' }, fmtTime(r.created_at)),
          h('td', { class: 'mono' }, r.emp_code || ''),
          h('td', null, r.full_name || ''),
          h('td', null, eventBadge(r.event)),
          h('td', { class: 'detail' }, r.detail || ''),
          h('td', { class: 'mono' }, r.ip || ''))) : [emptyRow(6, 'Không có sự kiện nào')]));
      } catch (e) {
        tbody.replaceChildren(emptyRow(6, e.message));
      }
    }

    const filterForm = h('form', { class: 'acc-filter-grid', onsubmit: e => { e.preventDefault(); load(); } },
      h('label', { class: 'acc-field' }, h('span', null, 'Mã nhân viên'), fEmp),
      h('label', { class: 'acc-field' }, h('span', null, 'Sự kiện'), fEvent),
      h('label', { class: 'acc-field' }, h('span', null, 'Từ ngày'), fFrom),
      h('label', { class: 'acc-field' }, h('span', null, 'Đến ngày'), fTo),
      h('label', { class: 'acc-field' }, h('span', null, 'Từ khoá'), fQ),
      h('button', { class: 'acc-btn acc-btn-primary', type: 'submit', style: 'min-height:40px' }, 'Lọc'));
    fEvent.addEventListener('change', load);

    openDialog({
      title: 'Nhật ký hoạt động',
      size: 'wide',
      headActions: [h('button', {
        class: 'acc-btn', type: 'button',
        onclick: () => { location.href = `/api/admin/logs.csv?${params()}`; },
      }, 'Xuất CSV')],
      body: [
        filterForm,
        h('div', { class: 'acc-chips' }, chipEls),
        summary,
        table(['Thời gian', 'Mã nhân viên', 'Họ tên', 'Sự kiện', 'Chi tiết', 'IP'], tbody, true),
      ],
    });
    load();
  }

  // ---------- 8) Menu tài khoản trên topbar ----------
  function renderAccount(user) {
    const topbar = document.querySelector('.topbar');
    if (!topbar) return;
    const isAdmin = user.role === 'admin';

    const item = (label, onClick, danger) => h('button', {
      class: `account-menu-item${danger ? ' is-danger' : ''}`, type: 'button', role: 'menuitem',
      onclick: () => { closeMenu(); onClick(); },
    }, label);

    const menu = h('div', { class: 'account-menu', role: 'menu', hidden: true },
      h('div', { class: 'account-menu-head' },
        h('span', { class: 'avatar avatar-lg' }, initials(user.full_name)),
        h('div', null,
          h('div', { class: 'account-menu-name' }, user.full_name),
          h('div', { class: 'account-menu-meta' }, `${ROLE_LABEL[user.role]}, MSNV ${user.emp_code}`))),
      isAdmin && [
        item('Quản lý người dùng', openUsersDialog),
        item('Tình trạng hệ thống', openSystemDialog),
        item('Nhật ký hoạt động', openLogsDialog),
      ],
      item('Đổi mật khẩu', () => openChangePassword()),
      h('div', { class: 'account-menu-sep' }),
      item('Đăng xuất', logout, true));

    const btn = h('button', {
      class: 'account-btn', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
      title: `${user.full_name} (${user.emp_code})`,
    }, h('span', { class: 'avatar' }, initials(user.full_name)), h('span', { class: 'menu-icon', 'aria-hidden': 'true' }, '☰'));

    function closeMenu() { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); }
    btn.addEventListener('click', e => {
      e.stopPropagation();
      menu.hidden = !menu.hidden;
      btn.setAttribute('aria-expanded', String(!menu.hidden));
    });
    document.addEventListener('click', e => { if (!menu.contains(e.target)) closeMenu(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(); });

    topbar.appendChild(h('div', { class: 'account-area' },
      h('span', { class: `role-pill${isAdmin ? '' : ' is-user'}` }, ROLE_LABEL[user.role]),
      btn, menu));
  }

  // ---------- 9) Khởi động ----------
  async function init() {
    try {
      const { user } = await api('GET', '/api/auth/me');
      state.user = user;
      renderAccount(user);
      if (user.must_change_password) openChangePassword({ forced: true });
    } catch (e) {
      if (e.status !== 401) console.error('[Account]', e);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
