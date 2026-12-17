(function () {
  'use strict';

  /* ---------- 헤더: 스크롤 시 흰 배경으로 전환 ---------- */
  var header = document.getElementById('site-header');
  function updateHeader() {
    header.classList.toggle('is-solid', window.scrollY > 40);
  }
  updateHeader();
  window.addEventListener('scroll', updateHeader, { passive: true });

  /* ---------- 모바일 메뉴 ---------- */
  var toggle = document.getElementById('nav-toggle');
  var nav = document.getElementById('main-nav');
  function setMenu(open) {
    nav.classList.toggle('is-open', open);
    header.classList.toggle('menu-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.querySelector('.visually-hidden').textContent = open ? '메뉴 닫기' : '메뉴 열기';
  }
  toggle.addEventListener('click', function () {
    setMenu(toggle.getAttribute('aria-expanded') !== 'true');
  });
  nav.addEventListener('click', function (e) {
    if (e.target.closest('a')) setMenu(false);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') {
      setMenu(false);
      toggle.focus();
    }
  });

  /* ---------- 표: 가로 스크롤 영역을 키보드로도 접근 ---------- */
  Array.prototype.forEach.call(document.querySelectorAll('.table-wrap'), function (el) {
    el.setAttribute('tabindex', '0');
    el.setAttribute('role', 'region');
    var cap = el.querySelector('caption');
    if (cap) el.setAttribute('aria-label', cap.textContent);
  });

  /* ---------- 신청 모달 ---------- */
  var dialog = document.getElementById('request-dialog');
  var form = document.getElementById('request-form');
  var formView = document.getElementById('modal-form-view');
  var doneView = document.getElementById('modal-done-view');
  var statusEl = document.getElementById('form-status');
  var submitBtn = document.getElementById('submit-btn');
  var ERROR_FIELDS = ['name', 'phone', 'email', 'school', 'detail', 'consent'];

  function showStatus(message, isError) {
    statusEl.textContent = message;
    statusEl.classList.toggle('is-error', !!isError);
  }
  function setFieldError(name, message) {
    var box = document.getElementById('err-' + name);
    var input = form.elements[name];
    if (box) box.textContent = message || '';
    if (input) {
      if (message) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    }
  }
  function clearErrors() {
    ERROR_FIELDS.forEach(function (n) { setFieldError(n, ''); });
    showStatus('', false);
  }
  function resetModal() {
    form.reset();
    clearErrors();
    formView.hidden = false;
    doneView.hidden = true;
    submitBtn.disabled = false;
  }
  function openModal(e) {
    if (e) e.preventDefault();
    if (typeof dialog.showModal !== 'function') { location.hash = 'request'; return; }
    setMenu(false);
    if (!dialog.open) dialog.showModal();
    if (!formView.hidden) form.elements.name.focus();
  }
  function closeModal() {
    if (dialog.open) dialog.close();
  }

  Array.prototype.forEach.call(document.querySelectorAll('[data-open-request]'), function (el) {
    el.addEventListener('click', openModal);
  });
  Array.prototype.forEach.call(document.querySelectorAll('[data-close-request]'), function (el) {
    el.addEventListener('click', closeModal);
  });
  // 바깥(배경) 클릭으로 닫기
  dialog.addEventListener('click', function (e) {
    if (e.target === dialog) closeModal();
  });
  // 닫힐 때(닫기 버튼·Esc 모두) 접수 완료 화면이었다면 초기 상태로 되돌림
  dialog.addEventListener('close', function () {
    if (!doneView.hidden) resetModal();
  });

  function validateClient() {
    var errors = {};
    var name = form.elements.name.value.trim();
    var phone = form.elements.phone.value.replace(/[\s\-.()]/g, '');
    var email = form.elements.email.value.trim();
    if (!name) errors.name = '교사명을 입력해 주세요.';
    if (!form.elements.phone.value.trim()) errors.phone = '연락처를 입력해 주세요.';
    else if (!/^0\d{8,10}$/.test(phone)) errors.phone = '연락처 형식을 확인해 주세요. 예: 010-1234-5678';
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = '이메일 형식을 확인해 주세요.';
    if (!form.elements.consent.checked) errors.consent = '개인정보 수집·이용에 동의해 주세요.';
    return errors;
  }

  function applyErrors(errors) {
    var first = null;
    ERROR_FIELDS.forEach(function (n) {
      setFieldError(n, errors[n] || '');
      if (errors[n] && !first) first = form.elements[n];
    });
    if (first) first.focus();
    return !!first;
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    clearErrors();
    if (applyErrors(validateClient())) {
      showStatus('입력 내용을 확인해 주세요.', true);
      return;
    }

    var payload = {
      name: form.elements.name.value.trim(),
      phone: form.elements.phone.value.trim(),
      email: form.elements.email.value.trim(),
      school: form.elements.school.value.trim(),
      level: form.elements.level.value,
      area: form.elements.area.value,
      detail: form.elements.detail.value.trim(),
      consent: form.elements.consent.checked,
      website: form.elements.website.value
    };

    submitBtn.disabled = true;
    showStatus('보내는 중입니다.', false);
    fetch('/api/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        return { status: res.status, ok: res.ok, data: data };
      });
    }).then(function (r) {
      if (r.ok) {
        form.reset();
        clearErrors();
        formView.hidden = true;
        doneView.hidden = false;
        document.getElementById('done-title').focus();
        return;
      }
      submitBtn.disabled = false;
      if (r.status === 400 && r.data.errors) {
        applyErrors(r.data.errors);
        showStatus('입력 내용을 확인해 주세요.', true);
      } else if (r.status === 429) {
        showStatus('요청이 많습니다. 잠시 후 다시 시도해 주세요.', true);
      } else {
        showStatus(r.data.message || '접수하지 못했습니다. 잠시 후 다시 시도해 주세요.', true);
      }
    }).catch(function () {
      submitBtn.disabled = false;
      showStatus('네트워크 연결을 확인한 뒤 다시 시도해 주세요.', true);
    });
  });
})();
