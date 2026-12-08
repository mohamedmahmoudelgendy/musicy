import { accountLibrary, requestAccount, restoreLibrary } from './account-library.js';
import { mountAccount } from './account-dialog.js';
import { state, useAccountLibrary } from './app-state.js';

export function createAccountView({ onChange }) {
  const { dialog, buttons, notice } = mountAccount();
  const form = dialog.querySelector('[data-auth]');
  const demo = dialog.querySelector('[data-demo]');
  const member = dialog.querySelector('[data-member]');
  const title = dialog.querySelector('#account-title');
  const description = dialog.querySelector('[data-description]');
  const status = dialog.querySelector('[data-status]');
  const requestDemo = dialog.querySelector('[data-request-demo]');
  const back = dialog.querySelector('[data-back]');
  const logout = dialog.querySelector('[data-logout]');
  const busyControls = [form.querySelector('[type="submit"]'), demo.querySelector('[type="submit"]'), requestDemo, back, logout];
  let demoOpen = false;
  let busy = false;
  let revision = 0;
  let synced = '';
  let flight;

  function message(text, success = false) {
    status.textContent = text;
    status.classList.toggle('success', success);
  }

  function notify(text) {
    notice.textContent = text;
    notice.hidden = !text;
  }

  function setBusy(value) {
    busy = value;
    for (const control of busyControls) control.disabled = value;
  }

  function showMember() {
    const signedIn = Boolean(state.accountName);
    form.hidden = signedIn || demoOpen;
    demo.hidden = signedIn || !demoOpen;
    member.hidden = !signedIn;
    back.hidden = demo.hidden;
    title.textContent = signedIn ? 'Your account' : demoOpen ? 'Request a demo' : 'Sign in';
    description.textContent = signedIn ? `Signed in as ${state.accountName}.`
      : demoOpen ? 'Leave your email and we’ll be in touch.'
      : 'Sync your playlists and liked songs across devices.';
    buttons.forEach((button) => {
      button.title = state.accountName ? `Account: ${state.accountName}` : 'Sign in to Aymmora';
    });
  }

  function applyAccount(data) {
    if (data.username) {
      revision = data.revision;
      useAccountLibrary(data.username, restoreLibrary(data.library));
      synced = JSON.stringify(accountLibrary(state));
    } else if (state.accountName) {
      useAccountLibrary(null);
      synced = '';
    }
    showMember();
    onChange();
  }

  async function restore() {
    setBusy(true);
    try {
      applyAccount(await requestAccount());
    } catch (error) {
      if (error.status !== 401 && dialog.open) message('Could not connect to your account.');
    } finally {
      setBusy(false);
    }
  }

  async function saveChanges() {
    while (state.accountName) {
      const library = accountLibrary(state);
      const snapshot = JSON.stringify(library);
      if (snapshot === synced) return true;
      try {
        const result = await requestAccount('/library', 'PUT', { username: state.accountName, revision, library });
        revision = result.revision;
        synced = snapshot;
        notify('');
      } catch (error) {
        if (error.status === 409) {
          try {
            applyAccount(await requestAccount());
            notify('Library updated on another device. Please repeat your last change.');
          } catch {
            notify('Could not refresh the library. Open Account to retry.');
          }
        } else if (error.status === 401) {
          applyAccount({ username: null });
          notify('Your session ended. Sign in and try the library change again.');
        } else {
          notify(error.status === 400 ? error.message : 'Library changes are pending. Open Account to retry.');
        }
        return false;
      }
    }
    return true;
  }

  function sync() {
    if (!flight && state.accountName) {
      flight = saveChanges().finally(() => { flight = undefined; });
    }
    return flight ?? Promise.resolve(true);
  }

  function openDemo(value) {
    demoOpen = value;
    message('');
    showMember();
    (value ? demo.elements.email : form.elements.username).focus();
  }

  buttons.forEach((button) => button.addEventListener('click', () => {
    demoOpen = false;
    message('');
    showMember();
    dialog.showModal();
    if (state.accountName) sync();
  }));
  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => { form.elements.password.value = ''; });
  requestDemo.addEventListener('click', () => openDemo(true));
  back.addEventListener('click', () => openDemo(false));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    message('');
    try {
      const credentials = Object.fromEntries(new FormData(form));
      applyAccount(await requestAccount('/login', 'POST', credentials));
      form.reset();
      dialog.close();
    } catch (error) {
      message(error.status ? error.message : 'Could not connect to your account.');
    } finally {
      setBusy(false);
    }
  });
  demo.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    message('Sending your request…');
    try {
      await requestAccount('/demo', 'POST', Object.fromEntries(new FormData(demo)));
      demo.reset();
      message('Demo request sent. We’ll reply by email.', true);
    } catch (error) {
      message(error.status ? error.message : 'Could not send your request. Please try again.');
    } finally {
      setBusy(false);
    }
  });
  logout.addEventListener('click', async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (!await sync()) {
        message('Your latest library change did not sync. Try signing out again.');
        return;
      }
      applyAccount(await requestAccount('/logout', 'POST', { username: state.accountName }));
      notify('');
      dialog.close();
    } catch {
      message('Could not sign out. Please try again.');
    } finally {
      setBusy(false);
    }
  });
  window.addEventListener('online', sync);
  return { restore, sync };
}
