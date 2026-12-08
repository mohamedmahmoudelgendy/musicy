import { el, iconButton } from './ui-elements.js';
import { mountIcons } from './vendor-ui.js';

export function mountAccount() {
  const buttons = ['installPwaBtn', 'mobileInstallBtn'].map((id) => {
    const button = iconButton('user', 'Account', null, { className: 'btn btn-ghost icon-action account-button' });
    button.setAttribute('aria-haspopup', 'dialog');
    document.getElementById(id).before(button);
    return button;
  });

  const dialog = el('dialog', 'modal-dialog account-dialog');
  dialog.setAttribute('aria-labelledby', 'account-title');
  dialog.innerHTML = `
    <div class="modal-card account-card">
      <header class="account-heading">
        <span class="account-mark" data-icon="user"></span>
        <button type="button" class="icon-btn icon-action" data-close aria-label="Close account dialog"
          title="Close account dialog" data-icon="close"></button>
      </header>
      <div class="account-intro">
        <h2 id="account-title">Sign in</h2>
        <p class="modal-sub" data-description></p>
      </div>
      <form data-auth class="account-form">
        <label>Username
          <input name="username" required minlength="3" maxlength="32" pattern="[A-Za-z0-9_\\-]{3,32}"
            autocomplete="username" autocapitalize="none" spellcheck="false" autofocus>
        </label>
        <label>Password
          <input name="password" type="password" required minlength="12" maxlength="256" autocomplete="current-password">
        </label>
        <button type="submit" class="btn btn-primary account-submit">Sign in</button>
        <div class="account-footer">
          <span>New to Aymmora?</span>
          <button type="button" class="account-link" data-request-demo>Request a demo</button>
        </div>
      </form>
      <form data-demo class="account-form" hidden>
        <label><span class="account-field-label">Name <small>Optional</small></span>
          <input name="name" maxlength="80" autocomplete="name">
        </label>
        <label>Email address
          <input name="email" type="email" required maxlength="254" autocomplete="email">
        </label>
        <button type="submit" class="btn btn-primary account-submit">Send request</button>
      </form>
      <div data-member hidden>
        <button type="button" class="btn btn-secondary account-submit" data-logout>Sign out</button>
      </div>
      <p class="account-feedback" data-status role="status"></p>
      <button type="button" class="account-link account-back" data-back hidden>
        <span data-icon="back"></span>Back to sign in
      </button>
    </div>`;
  mountIcons(dialog);
  const notice = el('p', 'account-sync-notice');
  notice.setAttribute('role', 'status');
  notice.hidden = true;
  document.body.append(dialog, notice);
  return { dialog, buttons, notice };
}
