(function () {
  'use strict';

  window.KrikUI.renderHeader('');
  window.KrikUI.attachPasswordToggle('toggle-password', 'password');

  const errorBox = document.getElementById('auth-error');
  const submitBtn = document.getElementById('submit-btn');

  function showError(msg) {
    errorBox.textContent = msg;
    errorBox.classList.remove('hidden');
  }

  function clearError() {
    errorBox.textContent = '';
    errorBox.classList.add('hidden');
  }

  function setLoading(loading, label) {
    submitBtn.disabled = loading;
    submitBtn.innerHTML = loading
      ? `<span class="spinner" aria-hidden="true"></span><span>${window.KrikUI.escapeHtml(label)}</span>`
      : window.KrikUI.escapeHtml(label);
  }

  const loginForm = document.getElementById('login-form');
  if (loginForm) {
    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      clearError();

      const email = loginForm.email.value.trim();
      const password = loginForm.password.value;
      if (!email || !password) {
        showError('Please enter both your email address and password.');
        return;
      }

      setLoading(true, 'Logging in...');
      try {
        const res = await window.KrikAPI.login({ email, password });
        window.KrikAPI.setSession(res.token, res.user);
        window.KrikUI.showToast(`Welcome back, ${res.user.name}!`);
        const target = res.user.role === 'admin' ? '/admin.html' : '/dashboard.html';
        setTimeout(() => { window.location.href = target; }, 250);
      } catch (err) {
        showError(err.message || 'Login failed. Please check your credentials.');
      } finally {
        setLoading(false, 'Log In');
      }
    });
  }

  const signupForm = document.getElementById('signup-form');
  if (signupForm) {
    signupForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      clearError();

      const name = signupForm.name.value.trim();
      const email = signupForm.email.value.trim();
      const password = signupForm.password.value;

      if (name.length < 2) {
        showError('Name must be at least 2 characters.');
        return;
      }
      if (!email || !email.includes('@')) {
        showError('Please enter a valid email address.');
        return;
      }
      if (password.length < 6) {
        showError('Password must be at least 6 characters.');
        return;
      }

      setLoading(true, 'Creating account...');
      try {
        const res = await window.KrikAPI.signup({ name, email, password });
        window.KrikAPI.setSession(res.token, res.user);
        window.KrikUI.showToast(`Account created! Welcome, ${res.user.name}!`);
        setTimeout(() => { window.location.href = '/dashboard.html'; }, 250);
      } catch (err) {
        showError(err.message || 'Signup failed. Please try again.');
      } finally {
        setLoading(false, 'Create Account');
      }
    });
  }
})();
