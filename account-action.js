const { text: t, serverMessage } = CoinbookLanguage;
const params = new URLSearchParams(window.location.search);
const mode = params.get('mode');
const token = params.get('token') || '';
const form = document.querySelector('#action-form');
const message = document.querySelector('#action-message');
const submit = document.querySelector('#action-submit');
const passwordField = document.querySelector('#new-password-field');
const confirmField = document.querySelector('#confirm-password-field');

// Keep the one-use account token out of the visible address and browser history.
window.history.replaceState(null, '', `${window.location.pathname}${window.location.hash}`);

if (token.length < 30 || token.length > 100 || !['verify', 'reset'].includes(mode)) {
  document.querySelector('#action-title').textContent = t('Ο σύνδεσμος δεν είναι έγκυρος');
  document.querySelector('#action-description').textContent = t('Άνοιξε ξανά τον σύνδεσμο ή ζήτησε νέο από την οθόνη σύνδεσης.');
} else {
  form.hidden = false;
  if (mode === 'verify') {
    document.querySelector('#action-title').textContent = t('Επιβεβαίωση email');
    document.querySelector('#action-description').textContent = t('Πάτησε το κουμπί για να επιβεβαιώσεις τη διεύθυνση email του Coinbook.');
    submit.textContent = t('Επιβεβαίωση email');
  } else {
    document.querySelector('#action-title').textContent = t('Νέος κωδικός πρόσβασης');
    document.querySelector('#action-description').textContent = t('Διάλεξε νέο κωδικό τουλάχιστον 12 χαρακτήρων. Ο σύνδεσμος ισχύει για 30 λεπτά.');
    passwordField.hidden = false;
    confirmField.hidden = false;
    document.querySelector('#new-password').required = true;
    document.querySelector('#confirm-password').required = true;
    submit.textContent = t('Αποθήκευση νέου κωδικού');
  }
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  message.classList.remove('error');
  message.textContent = '';
  let path;
  let body = { token };
  if (mode === 'verify') {
    path = '/api/complete-email-verification';
  } else {
    const password = document.querySelector('#new-password').value;
    const confirmation = document.querySelector('#confirm-password').value;
    if (password !== confirmation) {
      message.textContent = t('Οι δύο κωδικοί δεν είναι ίδιοι.');
      message.classList.add('error');
      return;
    }
    path = '/api/complete-password-reset';
    body.password = password;
  }
  submit.disabled = true;
  try {
    const response = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(serverMessage(result.error, t('Δεν ήταν δυνατή η ολοκλήρωση της ενέργειας.')));
    message.textContent = serverMessage(result.message, t('Η ενέργεια ολοκληρώθηκε με επιτυχία.'));
    form.hidden = true;
    document.querySelector('#action-description').textContent = t('Η ενέργεια ολοκληρώθηκε με επιτυχία.');
  } catch (error) {
    message.textContent = error.message || t('Δεν υπάρχει σύνδεση με τον server του Coinbook.');
    message.classList.add('error');
  } finally { submit.disabled = false; }
});
