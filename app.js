import { CoinbookCatalogEnglish } from './catalog-en.js?v=auto';

const { text: t, markup: m, locale, serverMessage } = CoinbookLanguage;
const catalogTranslations = new Map();
const toast = document.querySelector('#toast');
let toastTimer;
let currentUser = null;
let authMode = 'login';
let cloudUsernamePassword = false;
let userCoins = [];
let activeCollection = '';
const uncategorizedCollection = 'Χωρίς κατηγορία';
function collectionLabel(name) {
  return catalogText('collection', name);
}

function coinDescription(description) {
  return catalogText('description', description);
}

function catalogText(field, value) {
  if (locale !== 'en-GB' || typeof value !== 'string') return value;
  const curated = CoinbookCatalogEnglish[field](value);
  return curated === value ? catalogTranslations.get(value) ?? value : curated;
}

function coinMetadata(coin) {
  return `${catalogText('country', coin.country)} · ${coin.year ?? t('Άγνωστο έτος')} · ${catalogText('denomination', coin.denomination)}`;
}
let selectedCoinId = null;
let editingCoinId = null;
let currentFriends = [];
// The initial HTML mockups must never be mistaken for real friend requests.
document.querySelectorAll('.request-row[data-request]').forEach(row => row.remove());
document.querySelector('.request-number').textContent = '0';
let activeConversationId = null;
let activeConversationName = '';
let messagePollingTimer = null;
let messagingRefreshTimer = null;
let notificationUnreadCount = 0;
const mobileLayout = window.matchMedia('(max-width: 650px)');
const coinListElement = document.querySelector('#coin-list');
const coinDeleteDialog = document.querySelector('#coin-delete-dialog');
const deletingCoinIds = new Set();
const coinCatalogLayout = document.createElement('div');
coinCatalogLayout.className = 'coin-catalog-layout';
const coinDetailPane = document.createElement('section');
coinDetailPane.className = 'coin-detail-pane';
coinDetailPane.hidden = true;
coinListElement.replaceWith(coinCatalogLayout);
coinCatalogLayout.append(coinListElement, coinDetailPane);
const collectionFilter = document.createElement('label');
collectionFilter.className = 'catalog-filter';
collectionFilter.append(t('Συλλογή'));
const catalogSelect = document.createElement('select');
catalogSelect.append(new Option(t('Όλες οι συλλογές'), ''));
catalogSelect.addEventListener('change', () => showCollection(catalogSelect.value));
collectionFilter.append(catalogSelect);
coinCatalogLayout.before(collectionFilter);
const profileModal = document.createElement('div');
profileModal.id = 'profile-modal';
profileModal.className = 'profile-modal';
profileModal.hidden = true;
profileModal.innerHTML = m('<section class="profile-dialog" role="dialog" aria-modal="true" aria-labelledby="profile-modal-title"><button class="friend-modal-close" id="profile-modal-close" aria-label="Κλείσιμο">×</button><span class="widget-eyebrow">ΤΟ ΠΡΟΦΙΛ ΜΟΥ</span><h2 id="profile-modal-title">Το προφίλ μου</h2><p>Πες στους άλλους συλλέκτες λίγα πράγματα για εσένα.</p><form id="profile-form" class="profile-form"><label>Όνομα εμφάνισης<input name="display_name" required maxlength="60" /></label><label><span id="profile-identifier-label">Email</span><input name="email" type="email" readonly /></label><label>Πόλη ή περιοχή<input name="location" maxlength="80" placeholder="π.χ. Αθήνα" /></label><label>Σχετικά με εμένα<textarea name="bio" maxlength="280" placeholder="Τι συλλέγεις; Ποια νομίσματα σε συναρπάζουν;"></textarea></label><section class="profile-privacy"><h3>Ιδιωτικότητα</h3><label>Ποιος βλέπει το προφίλ σου<select id="privacy-profile"><option value="members">Όλα τα μέλη</option><option value="friends">Μόνο οι φίλοι μου</option><option value="private">Μόνο εγώ</option></select></label><label>Ποιος βλέπει τις αναρτήσεις σου<select id="privacy-posts"><option value="members">Όλα τα μέλη</option><option value="friends">Μόνο οι φίλοι μου</option></select></label><label>Online ένδειξη<select id="privacy-online"><option value="friends">Ορατή στους φίλους μου</option><option value="hidden">Κρυφή</option></select></label><button type="button" id="save-privacy" class="cancel-coin">Αποθήκευση ιδιωτικότητας</button><div id="privacy-error" class="profile-error" role="alert"></div></section><div class="profile-stats" id="profile-stats"></div><div class="profile-error" id="profile-error" role="alert"></div><div class="profile-actions"><button type="button" id="logout-button" class="cancel-coin">Αποσύνδεση</button><button type="submit" class="new-coin-button">Αποθήκευση προφίλ</button></div></form></section>');
const exploreModal = document.createElement('div');
exploreModal.id = 'explore-modal';
exploreModal.className = 'explore-modal';
exploreModal.hidden = true;
exploreModal.innerHTML = m('<section class="explore-dialog" role="dialog" aria-modal="true" aria-labelledby="explore-title"><button class="friend-modal-close" id="explore-close" aria-label="Κλείσιμο">×</button><span class="widget-eyebrow">ΑΝΟΙΧΤΗ ΚΟΙΝΟΤΗΤΑ</span><h2 id="explore-title">Εξερεύνησε συλλογές</h2><p>Ανακάλυψε νομίσματα και συλλέκτες που τα μοιράζονται δημόσια.</p><input id="explore-search" type="search" placeholder="Αναζήτηση συλλογής, νομίσματος ή συλλέκτη..." autocomplete="off" /><div id="explore-results" class="explore-results"></div></section>');
const messagesModal = document.createElement('div');
messagesModal.id = 'messages-modal';
messagesModal.className = 'messages-modal';
messagesModal.hidden = true;
messagesModal.innerHTML = m('<section class="messages-dialog" role="dialog" aria-modal="true" aria-labelledby="messages-title"><header class="messages-header"><div><span class="widget-eyebrow">ΙΔΙΩΤΙΚΗ ΕΠΙΚΟΙΝΩΝΙΑ</span><h2 id="messages-title">Μηνύματα</h2></div><button class="friend-modal-close" id="messages-close" aria-label="Κλείσιμο">×</button></header><div class="messages-layout"><aside class="conversation-sidebar"><button id="new-conversation" class="new-conversation-button">＋ Νέο μήνυμα</button><div id="conversation-friends" class="conversation-friends" hidden></div><div id="conversation-list" class="conversation-list"></div></aside><section class="chat-pane"><div id="chat-empty" class="chat-empty">Επίλεξε μια συνομιλία ή ξεκίνα νέο μήνυμα σε φίλο.</div><div id="chat-active" class="chat-active" hidden><header id="chat-header" class="chat-header"></header><div id="chat-messages" class="chat-messages"></div><form id="chat-form" class="chat-form"><textarea name="body" maxlength="2000" required placeholder="Γράψε ένα μήνυμα..."></textarea><button type="submit">Αποστολή</button></form><div id="chat-error" class="chat-error" role="alert"></div></div></section></div></section>');
const notificationsModal = document.createElement('div');
notificationsModal.id = 'notifications-modal';
notificationsModal.className = 'notifications-modal';
notificationsModal.hidden = true;
notificationsModal.innerHTML = m('<section class="notifications-dialog" role="dialog" aria-modal="true" aria-labelledby="notifications-title"><button class="friend-modal-close" id="notifications-close" aria-label="Κλείσιμο">×</button><span class="widget-eyebrow">ΤΑ ΝΕΑ ΣΟΥ</span><h2 id="notifications-title">Ειδοποιήσεις</h2><div id="notifications-list" class="notifications-list"></div></section>');
document.body.append(profileModal, exploreModal, messagesModal, notificationsModal);
const reportModal = document.createElement('div');
reportModal.id = 'report-modal';
reportModal.className = 'report-modal';
reportModal.hidden = true;
reportModal.innerHTML = m('<section class="report-dialog" role="dialog" aria-modal="true" aria-labelledby="report-title"><button type="button" class="friend-modal-close" id="report-close" aria-label="Κλείσιμο">×</button><span class="widget-eyebrow">ΑΣΦΑΛΕΙΑ ΚΟΙΝΟΤΗΤΑΣ</span><h2 id="report-title">Αναφορά περιεχομένου</h2><p>Η αναφορά θα σταλεί ιδιωτικά στην ομάδα συντονισμού.</p><form id="report-form"><label>Λόγος<select name="reason" required><option value="">Επίλεξε λόγο...</option><option value="scam">Απάτη ή παραπλανητικό περιεχόμενο</option><option value="harassment">Παρενόχληση ή προσβλητικό περιεχόμενο</option><option value="spam">Ανεπιθύμητο περιεχόμενο</option><option value="other">Άλλο</option></select></label><label>Περισσότερες πληροφορίες<textarea name="details" maxlength="500" placeholder="Προαιρετικά, πρόσθεσε λεπτομέρειες..."></textarea></label><div class="report-error" id="report-error" role="alert"></div><button class="new-coin-button" type="submit">Υποβολή αναφοράς</button></form></section>');
const moderationModal = document.createElement('div');
moderationModal.id = 'moderation-modal';
moderationModal.className = 'moderation-modal';
moderationModal.hidden = true;
moderationModal.innerHTML = m('<section class="moderation-dialog" role="dialog" aria-modal="true" aria-labelledby="moderation-title"><button type="button" class="friend-modal-close" id="moderation-close" aria-label="Κλείσιμο">×</button><span class="widget-eyebrow">ΕΡΓΑΛΕΙΑ ΣΥΝΤΟΝΙΣΜΟΥ</span><h2 id="moderation-title">Αναφορές κοινότητας</h2><div id="moderation-reports" class="moderation-reports"></div></section>');
document.body.append(reportModal, moderationModal);
const memberActions = document.createElement('div');
memberActions.className = 'members-member-actions';
memberActions.dataset.label = t('ΕΝΕΡΓΕΙΕΣ ΜΕΛΟΥΣ');
memberActions.hidden = true;
const memberFriendButton = document.createElement('button');
memberFriendButton.type = 'button';
memberFriendButton.className = 'friend-request-member-button';
memberFriendButton.textContent = t('Προσθήκη φίλου');
const memberReportButton = document.createElement('button');
memberReportButton.type = 'button';
memberReportButton.className = 'members-report-button';
memberReportButton.textContent = t('Αναφορά μέλους');
const memberBlockButton = document.createElement('button');
memberBlockButton.type = 'button';
memberBlockButton.textContent = t('Αποκλεισμός μέλους');
memberBlockButton.className = 'danger';
const memberRemoveFriendButton = document.createElement('button');
memberRemoveFriendButton.type = 'button';
memberRemoveFriendButton.textContent = t('Αφαίρεση φίλου');
memberRemoveFriendButton.className = 'unfriend';
memberActions.append(memberFriendButton, memberRemoveFriendButton, memberReportButton, memberBlockButton);
document.querySelector('.members-dialog>p').after(memberActions);
const blockedUsersButton = document.createElement('button');
blockedUsersButton.type = 'button';
blockedUsersButton.className = 'blocked-users-button';
blockedUsersButton.textContent = t('Αποκλεισμένα μέλη');
const blockedUsersPanel = document.createElement('div');
blockedUsersPanel.id = 'blocked-users-panel';
blockedUsersPanel.className = 'blocked-users-panel';
blockedUsersPanel.hidden = true;
blockedUsersPanel.innerHTML = '<div class="blocked-users-list"></div>';
document.querySelector('#profile-form').insertBefore(blockedUsersButton, document.querySelector('#profile-form .profile-actions'));
document.querySelector('#profile-form').insertBefore(blockedUsersPanel, document.querySelector('#profile-form .profile-actions'));
const moderationButton = document.createElement('button');
moderationButton.type = 'button';
moderationButton.id = 'moderation-button';
moderationButton.className = 'cancel-coin';
moderationButton.textContent = t('Αναφορές κοινότητας');
moderationButton.hidden = true;
document.querySelector('#profile-form .profile-actions').prepend(moderationButton);
let reportTarget = null;
let activeActionMenu = null;

function openReport(targetType, targetId, targetLabel) {
  reportTarget = { target_type: targetType, target_id: Number(targetId) };
  document.querySelector('#report-title').textContent = t`Αναφορά ${targetLabel}`;
  document.querySelector('#report-form').reset();
  document.querySelector('#report-error').textContent = '';
  reportModal.hidden = false;
}

function showActionMenu(anchor, actions) {
  activeActionMenu?.remove();
  const menu = document.createElement('div');
  menu.className = 'content-action-menu';
  actions.forEach(action => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = action.label;
    if (action.danger) button.className = 'danger';
    button.addEventListener('click', async () => {
      menu.remove();
      activeActionMenu = null;
      await action.run();
    });
    menu.append(button);
  });
  anchor.closest('.post-header, .comment-entry')?.append(menu);
  activeActionMenu = menu;
}

async function blockMember(userId, displayName) {
  if (!window.confirm(t`Να αποκλειστεί ο/η ${displayName}; Δεν θα βλέπεις τις δημοσιεύσεις και τα μηνύματά του/της.`)) return;
  try {
    await api('/api/blocks', { method: 'POST', body: JSON.stringify({ user_id: userId }) });
    notify(t`Ο/Η ${displayName} αποκλείστηκε.`);
    document.querySelector('#members-modal').hidden = true;
    await Promise.all([loadPosts(), loadFriends(), refreshConversationList()]);
    if (!profileModal.hidden) loadBlockedUsers();
  } catch (error) { notify(error.message); }
}

async function loadBlockedUsers() {
  const list = blockedUsersPanel.querySelector('.blocked-users-list');
  list.textContent = t('Φόρτωση...');
  try {
    const { blocks } = await api('/api/blocks');
    list.replaceChildren();
    if (!blocks.length) { list.textContent = t('Δεν έχεις αποκλείσει μέλη.'); return; }
    blocks.forEach(block => {
      const row = document.createElement('div');
      row.className = 'blocked-user-row';
      const name = document.createElement('span');
      name.textContent = block.display_name;
      const unblock = document.createElement('button');
      unblock.type = 'button';
      unblock.textContent = t('Άρση αποκλεισμού');
      unblock.addEventListener('click', async () => {
        try {
          await api(`/api/blocks/${block.user_id}`, { method: 'DELETE' });
          await loadBlockedUsers();
          await Promise.all([loadPosts(), loadFriends()]);
          notify(t('Ο αποκλεισμός καταργήθηκε.'));
        } catch (error) { notify(error.message); }
      });
      row.append(name, unblock);
      list.append(row);
    });
  } catch (error) { list.textContent = error.message; }
}

async function loadModerationReports() {
  const list = document.querySelector('#moderation-reports');
  list.textContent = t('Φόρτωση αναφορών...');
  try {
    const { reports } = await api('/api/moderation/reports');
    list.replaceChildren();
    if (!reports.length) { list.textContent = t('Δεν υπάρχουν εκκρεμείς αναφορές.'); return; }
    const reasonLabels = { scam: t('Απάτη/παραπλάνηση'), harassment: t('Παρενόχληση'), spam: t('Ανεπιθύμητο περιεχόμενο'), other: t('Άλλο') };
    reports.forEach(report => {
      const card = document.createElement('article');
      card.className = 'moderation-report';
      const title = document.createElement('strong');
      title.textContent = `${report.target_type === 'user' ? t('Μέλος') : report.target_type === 'post' ? t('Δημοσίευση') : t('Σχόλιο')} · ${reasonLabels[report.reason] || report.reason}`;
      const meta = document.createElement('small');
      meta.textContent = t`Αναφορά από ${report.reporter_name} · Στόχος: ${report.target_author}`;
      const preview = document.createElement('p');
      preview.textContent = report.target_preview;
      const details = document.createElement('p');
      details.textContent = report.details || t('Δεν προστέθηκαν επιπλέον πληροφορίες.');
      const actions = document.createElement('div');
      actions.className = 'moderation-report-actions';
      [['resolved', t('Επιλύθηκε')], ['dismissed', t('Απόρριψη αναφοράς')]].forEach(([status, label]) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.addEventListener('click', async () => {
          try {
            await api(`/api/moderation/reports/${report.id}`, { method: 'POST', body: JSON.stringify({ status }) });
            await loadModerationReports();
          } catch (error) { notify(error.message); }
        });
        actions.append(button);
      });
      card.append(title, meta, preview, details, actions);
      list.append(card);
    });
  } catch (error) { list.textContent = error.message; }
}

document.querySelector('#report-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!reportTarget) return;
  const form = event.currentTarget;
  const button = form.querySelector('[type="submit"]');
  const values = new FormData(form);
  button.disabled = true;
  try {
    await api('/api/reports', { method: 'POST', body: JSON.stringify({ ...reportTarget, reason: values.get('reason'), details: values.get('details') }) });
    reportModal.hidden = true;
    notify(t('Η αναφορά καταχωρίστηκε ιδιωτικά για έλεγχο.'));
  } catch (error) { document.querySelector('#report-error').textContent = error.message; }
  finally { button.disabled = false; }
});
document.querySelector('#report-close').addEventListener('click', () => { reportModal.hidden = true; });
document.querySelector('#moderation-close').addEventListener('click', () => { moderationModal.hidden = true; });
reportModal.addEventListener('click', event => { if (event.target === reportModal) reportModal.hidden = true; });
moderationModal.addEventListener('click', event => { if (event.target === moderationModal) moderationModal.hidden = true; });
moderationButton.addEventListener('click', () => { profileModal.hidden = true; moderationModal.hidden = false; loadModerationReports(); });
blockedUsersButton.addEventListener('click', () => {
  blockedUsersPanel.hidden = !blockedUsersPanel.hidden;
  if (!blockedUsersPanel.hidden) loadBlockedUsers();
});
document.addEventListener('click', event => {
  if (activeActionMenu && !activeActionMenu.contains(event.target) && !event.target.closest('.post-dots')) {
    activeActionMenu.remove();
    activeActionMenu = null;
  }
});
function notify(message) {
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 2600);
}

function activateComposer(text = '') {
  const editor = document.querySelector('#post-input');
  editor.hidden = false;
  document.querySelector('#compose-hint').hidden = true;
  document.querySelector('#compose-prompt').hidden = true;
  editor.focus();
  if (text) editor.value = text;
  document.querySelector('.composer').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

document.querySelector('#compose-prompt').addEventListener('click', () => activateComposer());
document.querySelector('#jump-compose').addEventListener('click', () => activateComposer());
document.querySelector('#start-story').addEventListener('click', () => activateComposer());
const postPhotoInput = document.querySelector('#post-photo-input');
const postPhotoPreview = document.querySelector('#post-photo-preview');
const postPhotoPreviewImage = postPhotoPreview.querySelector('img');
document.querySelector('#photo-post').addEventListener('click', () => postPhotoInput.click());
postPhotoInput.addEventListener('change', event => {
  const file = event.currentTarget.files[0];
  if (!file) return;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    event.currentTarget.value = '';
    notify(t('Επίλεξε φωτογραφία JPG, PNG ή WebP.'));
    return;
  }
  if (file.size > 4 * 1024 * 1024) {
    event.currentTarget.value = '';
    notify(t('Η φωτογραφία πρέπει να είναι μικρότερη από 4 MB.'));
    return;
  }
  postPhotoPreviewImage.src = URL.createObjectURL(file);
  postPhotoPreview.hidden = false;
  activateComposer();
});
postPhotoPreview.querySelector('.post-photo-remove').addEventListener('click', () => {
  if (postPhotoPreviewImage.src.startsWith('blob:')) URL.revokeObjectURL(postPhotoPreviewImage.src);
  postPhotoInput.value = '';
  postPhotoPreviewImage.removeAttribute('src');
  postPhotoPreview.hidden = true;
});
document.querySelector('#coin-post').addEventListener('click', () => activateComposer(t('Νόμισμα: ')));

document.querySelector('#share-post').addEventListener('click', () => {
  const editor = document.querySelector('#post-input');
  const content = editor.value.trim();
  if (!content) {
    activateComposer();
    notify(t('Γράψε πρώτα κάτι για να το μοιραστείς.'));
    return;
  }
  const post = document.createElement('article');
  post.className = 'post-card card';
  post.dataset.search = `αλέξανδρος ${content}`.toLocaleLowerCase('el');
  const header = document.createElement('div');
  header.className = 'post-header';
  header.innerHTML = m('<div class="avatar avatar-you">Α</div><div class="post-byline"><strong>Αλέξανδρος Νικολάου</strong><span>Συλλέκτης από το 2018 <b>·</b> μόλις τώρα</span></div><button class="dots post-dots" aria-label="Περισσότερα">···</button>');
  const copy = document.createElement('p');
  copy.className = 'post-copy';
  copy.textContent = content;
  post.append(header, copy);
  post.insertAdjacentHTML('beforeend', m('<div class="post-stats"><span>♡ 0 αγαπημένα</span><span class="comment-count">0 σχόλια</span></div><div class="post-actions"><button class="like-button"><span>♡</span> Μου αρέσει</button><button class="comment-button"><span>◯</span> Σχόλιο</button><button class="share-action"><span>↗</span> Κοινοποίηση</button></div>'));
  document.querySelector('#posts').prepend(post);
  editor.value = '';
  editor.hidden = true;
  document.querySelector('#compose-prompt').hidden = false;
  document.querySelector('#compose-hint').hidden = false;
  wirePost(post);
  applySearch();
  notify(t('Η δημοσίευσή σου εμφανίστηκε στη ροή.'));
});

function wirePost(post) {
  post.querySelector('.like-button')?.addEventListener('click', event => {
    const button = event.currentTarget;
    button.classList.toggle('liked');
    button.innerHTML = button.classList.contains('liked') ? m('<span>♥</span> Μου αρέσει') : m('<span>♡</span> Μου αρέσει');
  });
  post.querySelector('.comment-button')?.addEventListener('click', () => toggleComments(post, Number(post.dataset.postId), post.querySelector('.comment-count')));
  post.querySelector('.share-action')?.addEventListener('click', () => notify(t('Η κοινοποίηση θα προστεθεί σύντομα.')));
}
document.querySelectorAll('.post-card').forEach(wirePost);

document.querySelectorAll('.accept-request').forEach(button => button.addEventListener('click', () => {
  const row = button.closest('.request-row');
  row.style.opacity = '0';
  row.style.transform = 'translateX(12px)';
  setTimeout(() => row.remove(), 220);
  const count = document.querySelectorAll('.request-row').length - 1;
  document.querySelector('.request-number').textContent = Math.max(0, count);
  notify(t('Το αίτημα φιλίας έγινε αποδεκτό.'));
}));
document.querySelectorAll('.decline-request').forEach(button => button.addEventListener('click', () => {
  const row = button.closest('.request-row');
  row.style.opacity = '0';
  setTimeout(() => row.remove(), 220);
  const count = document.querySelectorAll('.request-row').length - 1;
  document.querySelector('.request-number').textContent = Math.max(0, count);
  notify(t('Το αίτημα αφαιρέθηκε.'));
}));

document.querySelector('#search').addEventListener('input', applySearch);
function applySearch() {
  const query = document.querySelector('#search').value.trim().toLocaleLowerCase('el');
  let visible = 0;
  document.querySelectorAll('.post-card').forEach(post => {
    const matches = !query || `${post.dataset.search || ''} ${post.textContent}`.toLocaleLowerCase('el').includes(query);
    post.hidden = !matches;
    if (matches) visible++;
  });
  document.querySelector('#empty-state').hidden = visible !== 0;
}

document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => {
  document.querySelectorAll('.nav-item, .mobile-nav button').forEach(item => item.classList.remove('active', 'selected'));
  document.querySelectorAll(`[data-view="${button.dataset.view}"]`).forEach(item => item.classList.add(item.closest('.mobile-nav') ? 'selected' : 'active'));
  const labels = { feed: t('Βρίσκεσαι στην αρχική ροή.') };
  if (button.dataset.view === 'friends') openFriendsCollections();
  else if (button.dataset.view === 'collection') showCollection();
  else if (button.dataset.view === 'explore') openExplore();
  else if (button.dataset.view === 'messages') openMessages();
  else if (button.dataset.view !== 'feed') notify(labels[button.dataset.view]);
  else window.scrollTo({ top: 0, behavior: 'smooth' });
}));

document.querySelector('#notification-button').addEventListener('click', () => openNotifications());
document.querySelector('#profile-button').addEventListener('click', () => notify(t('Το προφίλ σου θα μπορείς να το επεξεργαστείς μετά τη σύνδεση.')));
document.querySelector('#invite-button').addEventListener('click', async () => {
  const link = new URL(window.location.href);
  link.search = '';
  link.hash = '';
  link.searchParams.set('invite', '1');
  const shareData = { title: 'Coinbook', text: t('Έλα στην κοινότητα του Coinbook και μοιράσου τη συλλογή νομισμάτων σου.'), url: link.toString() };
  if (navigator.share) {
    try {
      await navigator.share(shareData);
      notify(t('Η πρόσκληση κοινοποιήθηκε.'));
      return;
    } catch (error) {
      if (error.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(link.toString());
    notify(t('Ο σύνδεσμος πρόσκλησης αντιγράφηκε.'));
  } catch {
    window.prompt(t('Αντέγραψε τον σύνδεσμο πρόσκλησης:'), link.toString());
  }
});
document.querySelector('#all-requests').addEventListener('click', () => notify(t('Εμφανίζονται όλα τα εκκρεμή αιτήματα.')));
document.querySelector('#filter-button').addEventListener('click', () => notify(t('Η ροή εμφανίζει τις πιο πρόσφατες δημοσιεύσεις.')));

document.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    document.querySelector('#search').focus();
  }
  if (event.key === 'Escape' && document.activeElement === document.querySelector('#search')) {
    document.querySelector('#search').value = '';
    applySearch();
    document.activeElement.blur();
  }
});

function setAuthMode(mode) {
  authMode = mode;
  const registering = mode === 'register';
  document.querySelector('#auth-title').innerHTML = registering ? m('Η συλλογή σου<br />ξεκινά εδώ.') : m('Οι συλλογές<br />φέρνουν κοντά.');
  document.querySelector('.auth-name-field').hidden = !registering;
  document.querySelector('#auth-form [name="display_name"]').required = registering;
  const password = document.querySelector('#auth-form [name="password"]');
  const identifier = document.querySelector('#auth-identifier');
  password.autocomplete = registering ? 'new-password' : 'current-password';
  password.minLength = cloudUsernamePassword ? (registering ? 15 : 1) : 12;
  password.placeholder = cloudUsernamePassword && !registering ? '' : t`Τουλάχιστον ${password.minLength} χαρακτήρες`;
  if (cloudUsernamePassword) {
    identifier.type = 'text';
    identifier.autocomplete = 'username';
    identifier.maxLength = registering ? 32 : 254;
    identifier.placeholder = registering ? t('π.χ. collector_01') : '';
    if (registering) {
      identifier.pattern = '[a-zA-Z0-9][a-zA-Z0-9._\\-]{2,31}';
      identifier.title = t('3–32 λατινικοί χαρακτήρες, αριθμοί, τελείες, παύλες ή κάτω παύλες.');
    } else {
      identifier.removeAttribute('pattern');
      identifier.removeAttribute('title');
    }
    document.querySelector('#auth-identifier-label').textContent = registering ? t('Όνομα χρήστη') : t('Όνομα χρήστη ή υπάρχον email');
  }
  document.querySelector('#auth-submit').innerHTML = registering ? m('Δημιουργία λογαριασμού <span>→</span>') : m('Σύνδεση <span>→</span>');
  document.querySelector('#auth-switch').innerHTML = registering
    ? m('Έχεις ήδη λογαριασμό; <button type="button" id="auth-toggle">Συνδέσου</button>')
    : m('Δεν έχεις λογαριασμό; <button type="button" id="auth-toggle">Δημιούργησε λογαριασμό</button>');
  document.querySelector('#auth-error').textContent = '';
  document.querySelector('#auth-feedback').hidden = true;
  document.querySelector('#auth-feedback').textContent = '';
  document.querySelector('#auth-help').hidden = registering || cloudUsernamePassword;
  document.querySelector('#auth-toggle').addEventListener('click', () => setAuthMode(registering ? 'login' : 'register'));
}

async function api(path, options = {}) {
  let response;
  try {
    response = await fetch(path, {
      credentials: 'same-origin',
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(locale === 'en-GB' ? { 'X-Coinbook-Language': 'en' } : {}),
        ...(options.headers || {}),
      },
    });
  } catch {
    throw new Error(t('Δεν υπάρχει σύνδεση με τον server του Coinbook. Έλεγξε ότι τρέχει και ανανέωσε τη σελίδα.'));
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(serverMessage(data.error, t('Παρουσιάστηκε σφάλμα.'))), { status: response.status });
  }
  if (locale === 'en-GB' && data.catalogEnglish) {
    for (const [original, english] of Object.entries(data.catalogEnglish)) {
      if (typeof english === 'string') catalogTranslations.set(original, english);
    }
  }
  return data;
}

document.querySelector('#auth-toggle').addEventListener('click', () => setAuthMode('register'));
document.querySelector('#auth-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const button = document.querySelector('#auth-submit');
  const errorBox = document.querySelector('#auth-error');
  button.disabled = true;
  errorBox.textContent = '';
  const body = { password: form.get('password') };
  body[cloudUsernamePassword ? 'username' : 'email'] = form.get('email');
  if (authMode === 'register') body.display_name = form.get('display_name');
  try {
    const result = await api(`/api/${authMode === 'register' ? 'register' : 'login'}`, { method: 'POST', body: JSON.stringify(body) });
    if (result.verification_required) {
      setAuthMode('login');
      document.querySelector('#auth-form [name="email"]').value = body.email;
      document.querySelector('#auth-form [name="password"]').value = '';
      const feedback = document.querySelector('#auth-feedback');
      feedback.textContent = serverMessage(result.message, t('Η ενέργεια ολοκληρώθηκε με επιτυχία.'));
      feedback.hidden = false;
      return;
    }
    await enterApp(result.user);
  } catch (error) {
    errorBox.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

async function requestAccountLink(endpoint) {
  const email = document.querySelector('#auth-form [name="email"]').value.trim();
  const feedback = document.querySelector('#auth-feedback');
  if (!email) {
    feedback.textContent = t('Συμπλήρωσε πρώτα το email σου στο πεδίο σύνδεσης.');
    feedback.hidden = false;
    document.querySelector('#auth-form [name="email"]').focus();
    return;
  }
  feedback.textContent = t('Επεξεργασία αιτήματος...');
  feedback.hidden = false;
  try {
    const result = await api(endpoint, { method: 'POST', body: JSON.stringify({ email }) });
    feedback.textContent = serverMessage(result.message, t('Η ενέργεια ολοκληρώθηκε με επιτυχία.'));
  } catch (error) { feedback.textContent = error.message; }
}
document.querySelector('#forgot-password').addEventListener('click', () => requestAccountLink('/api/request-password-reset'));
document.querySelector('#resend-verification').addEventListener('click', () => requestAccountLink('/api/request-verification'));

function initials(name) {
  return name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toLocaleUpperCase('el');
}

async function enterApp(user) {
  currentUser = user;
  document.querySelector('#auth-gate').hidden = true;
  document.querySelector('#app-shell').classList.add('authenticated');
  document.querySelectorAll('.avatar-you').forEach(avatar => avatar.textContent = initials(user.display_name));
  document.querySelector('.sidebar-profile strong').textContent = user.display_name;
  document.querySelector('.profile-chip>span:not(.avatar)').textContent = user.display_name.split(' ')[0];
  document.querySelector('.sidebar-profile span:not(.avatar)').textContent = t('Μέλος του Coinbook');
  setWelcomeName(user.display_name);
  await Promise.all([loadPosts(), loadFriendRequests(), loadFriends(), loadCoins(), refreshMessagingBadges()]);
  await openSharedPostFromUrl();
  clearInterval(messagingRefreshTimer);
  messagingRefreshTimer = setInterval(() => {
    refreshMessagingBadges();
    loadFriendRequests();
    loadFriends();
    if (!messagesModal.hidden && !activeConversationId) refreshConversationList();
  }, 7000);
}

function openMessages(conversationId = null) {
  messagesModal.hidden = false;
  document.querySelector('#chat-error').textContent = '';
  refreshConversationList(conversationId);
}

async function refreshConversationList(preferredId = null) {
  const list = document.querySelector('#conversation-list');
  try {
    const [{ conversations }, { friends }] = await Promise.all([api('/api/conversations'), api('/api/friends')]);
    currentFriends = friends;
    list.replaceChildren();
    if (!conversations.length) {
      const empty = document.createElement('p');
      empty.className = 'conversation-empty';
      empty.textContent = t('Δεν υπάρχουν ακόμη συνομιλίες.');
      list.append(empty);
    }
    conversations.forEach(conversation => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `conversation-item${conversation.id === activeConversationId ? ' selected' : ''}`;
      button.dataset.conversationId = conversation.id;
      const avatar = document.createElement('span');
      avatar.className = 'avatar avatar-small avatar-blue';
      avatar.textContent = initials(conversation.display_name);
      const copy = document.createElement('span');
      copy.className = 'conversation-copy';
      const name = document.createElement('strong');
      name.textContent = conversation.display_name;
      const preview = document.createElement('span');
      preview.textContent = conversation.last_message || t('Ξεκινήστε μια συζήτηση');
      copy.append(name, preview);
      button.append(avatar, copy);
      if (conversation.unread_count) {
        const unread = document.createElement('span');
        unread.className = 'conversation-unread';
        unread.textContent = conversation.unread_count;
        button.append(unread);
      }
      button.addEventListener('click', () => selectConversation(conversation.id, conversation.display_name));
      list.append(button);
    });
    const friendsList = document.querySelector('#conversation-friends');
    friendsList.replaceChildren();
    if (!friends.length) {
      const note = document.createElement('p');
      note.className = 'conversation-empty';
      note.textContent = t('Χρειάζεται να έχεις φίλους για να ξεκινήσεις συνομιλία.');
      friendsList.append(note);
    }
    friends.forEach(friend => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'conversation-friend';
      button.textContent = friend.display_name;
      button.addEventListener('click', async () => {
        try {
          const result = await api('/api/conversations', { method: 'POST', body: JSON.stringify({ user_id: friend.id }) });
          friendsList.hidden = true;
          await refreshConversationList(result.conversation_id);
        } catch (error) { notify(error.message); }
      });
      friendsList.append(button);
    });
    if (preferredId) {
      const target = conversations.find(item => item.id === Number(preferredId));
      if (target) await selectConversation(target.id, target.display_name);
    }
    await refreshMessagingBadges();
  } catch (error) {
    list.textContent = error.message;
  }
}

async function selectConversation(conversationId, displayName) {
  activeConversationId = Number(conversationId);
  activeConversationName = displayName;
  document.querySelector('#chat-empty').hidden = true;
  document.querySelector('#chat-active').hidden = false;
  const header = document.querySelector('#chat-header');
  header.replaceChildren();
  const avatar = document.createElement('span');
  avatar.className = 'avatar avatar-small avatar-blue';
  avatar.textContent = initials(displayName);
  const name = document.createElement('strong');
  name.textContent = displayName;
  header.append(avatar, name);
  document.querySelectorAll('.conversation-item').forEach(item => item.classList.toggle('selected', Number(item.dataset.conversationId) === activeConversationId));
  await loadConversationMessages();
  if (activeConversationId !== Number(conversationId) || messagesModal.hidden) return;
  clearInterval(messagePollingTimer);
  messagePollingTimer = setInterval(loadConversationMessages, 2500);
  if (!mobileLayout.matches) document.querySelector('#chat-form [name="body"]').focus();
}

async function loadConversationMessages() {
  if (!activeConversationId || messagesModal.hidden) return;
  const conversationId = activeConversationId;
  const list = document.querySelector('#chat-messages');
  try {
    const { messages } = await api(`/api/conversations/${conversationId}/messages`);
    if (conversationId !== activeConversationId || messagesModal.hidden) return;
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 72;
    list.replaceChildren();
    if (!messages.length) {
      const empty = document.createElement('p');
      empty.className = 'chat-start-hint';
      empty.textContent = t`Στείλε το πρώτο μήνυμα στον/στην ${activeConversationName}.`;
      list.append(empty);
    }
    messages.forEach(message => {
      const bubble = document.createElement('article');
      bubble.className = `message-bubble${message.sender_id === currentUser.id ? ' sent' : ' received'}`;
      const body = document.createElement('p');
      body.textContent = message.body;
      const meta = document.createElement('span');
      meta.textContent = `${message.sender_id === currentUser.id ? t('Εσύ') : message.display_name} · ${timeAgo(message.created_at)}`;
      bubble.append(body, meta);
      list.append(bubble);
    });
    if (atBottom || messages.length < 2) list.scrollTop = list.scrollHeight;
    await refreshConversationList();
  } catch (error) {
    document.querySelector('#chat-error').textContent = error.message;
  }
}

document.querySelector('#new-conversation').addEventListener('click', () => {
  const friends = document.querySelector('#conversation-friends');
  friends.hidden = !friends.hidden;
});
document.querySelector('#chat-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const input = form.elements.body;
  const body = input.value.trim();
  const button = form.querySelector('button');
  if (!body || !activeConversationId) return;
  button.disabled = true;
  try {
    await api(`/api/conversations/${activeConversationId}/messages`, { method: 'POST', body: JSON.stringify({ body }) });
    input.value = '';
    document.querySelector('#chat-error').textContent = '';
    await loadConversationMessages();
  } catch (error) { document.querySelector('#chat-error').textContent = error.message; }
  finally { button.disabled = false; input.focus(); }
});

async function refreshMessagingBadges() {
  if (!currentUser || !document.querySelector('#app-shell').classList.contains('authenticated')) return;
  try {
    const [{ unread_count: notificationsUnread }, { conversations }] = await Promise.all([api('/api/notifications'), api('/api/conversations')]);
    notificationUnreadCount = notificationsUnread;
    const messageUnread = conversations.reduce((sum, conversation) => sum + conversation.unread_count, 0);
    const dot = document.querySelector('.notification-dot');
    dot.hidden = notificationUnreadCount === 0;
    const desktopCount = document.querySelector('[data-view="messages"] .nav-count');
    desktopCount.textContent = messageUnread || '';
    desktopCount.hidden = messageUnread === 0;
    let mobileBadge = document.querySelector('.mobile-nav [data-view="messages"] .mobile-nav-count');
    if (!mobileBadge) {
      mobileBadge = document.createElement('i');
      mobileBadge.className = 'mobile-nav-count';
      document.querySelector('.mobile-nav [data-view="messages"]').append(mobileBadge);
    }
    mobileBadge.textContent = messageUnread || '';
    mobileBadge.hidden = messageUnread === 0;
  } catch { /* Keep counters visible during temporary connection interruptions. */ }
}

async function openNotifications() {
  notificationsModal.hidden = false;
  const list = document.querySelector('#notifications-list');
  list.textContent = t('Φόρτωση ειδοποιήσεων...');
  try {
    const { notifications } = await api('/api/notifications');
    list.replaceChildren();
    if (!notifications.length) {
      const empty = document.createElement('p');
      empty.className = 'notification-empty';
      empty.textContent = t('Δεν έχεις ακόμη ειδοποιήσεις.');
      list.append(empty);
    }
    notifications.forEach(item => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'notification-item';
      const actor = item.actor_name || t('Ένας συλλέκτης');
      const descriptions = {
        friend_request: t`${actor} σου έστειλε αίτημα φιλίας.`,
        friend_accepted: t`${actor} αποδέχτηκε το αίτημα φιλίας σου.`,
        comment: t`${actor} σχολίασε σε δημοσίευσή σου.`,
        message: t`${actor} σου έστειλε μήνυμα.`
      };
      const copy = document.createElement('span');
      copy.textContent = descriptions[item.kind] || t('Έχεις νέα ειδοποίηση.');
      const when = document.createElement('small');
      when.textContent = timeAgo(item.created_at);
      button.append(copy, when);
      button.addEventListener('click', () => {
        notificationsModal.hidden = true;
        if (item.kind === 'message') openMessages(item.target_id);
        else if (item.kind === 'comment') {
          const post = document.querySelector(`.post-card[data-post-id="${item.target_id}"]`);
          if (post) {
            post.scrollIntoView({ behavior: 'smooth', block: 'center' });
            post.querySelector('.comment-button')?.click();
          } else notify(t('Η δημοσίευση δεν βρίσκεται πλέον στην πρόσφατη ροή.'));
        } else if (item.kind === 'friend_request') {
          openFriendsCollections().then(openFriendRequestsPanel);
        } else openFriendsCollections();
      });
      list.append(button);
    });
    await api('/api/notifications/read', { method: 'POST', body: '{}' });
    await refreshMessagingBadges();
  } catch (error) { list.textContent = error.message; }
}

function resetConversation() {
  clearInterval(messagePollingTimer);
  messagePollingTimer = null;
  activeConversationId = null;
  document.querySelector('#chat-active').hidden = true;
  document.querySelector('#chat-empty').hidden = false;
  document.querySelector('#chat-error').textContent = '';
  document.querySelector('.conversation-item.selected')?.classList.remove('selected');
}

const conversationsBack = document.createElement('button');
conversationsBack.type = 'button';
conversationsBack.className = 'mobile-pane-back';
conversationsBack.textContent = t('← Συνομιλίες');
conversationsBack.addEventListener('click', () => {
  resetConversation();
  document.querySelector('#new-conversation').focus();
});
document.querySelector('#chat-active').prepend(conversationsBack);

document.querySelector('#messages-close').addEventListener('click', () => {
  messagesModal.hidden = true;
  resetConversation();
});
messagesModal.addEventListener('click', event => {
  if (event.target === messagesModal) document.querySelector('#messages-close').click();
});
document.querySelector('#notifications-close').addEventListener('click', () => { notificationsModal.hidden = true; });
notificationsModal.addEventListener('click', event => { if (event.target === notificationsModal) notificationsModal.hidden = true; });

function setWelcomeName(displayName) {
  const heading = document.querySelector('.welcome-row h1');
  heading.replaceChildren(document.createTextNode(t`Καλημέρα, ${displayName}`));
  const period = document.createElement('span');
  period.className = 'heading-period';
  period.textContent = '.';
  heading.append(period);
}

function renderPost(post) {
  const article = document.createElement('article');
  article.className = 'post-card card';
  article.dataset.search = `${post.display_name} ${post.body}`.toLocaleLowerCase('el');
  article.dataset.postId = post.id;
  const header = document.createElement('div');
  header.className = 'post-header';
  const avatar = document.createElement('div');
  avatar.className = `avatar ${post.user_id === currentUser.id ? 'avatar-you' : 'avatar-blue'}`;
  avatar.textContent = initials(post.display_name);
  const byline = document.createElement('div');
  byline.className = 'post-byline';
  const name = document.createElement('strong');
  name.textContent = post.display_name;
  const meta = document.createElement('span');
  meta.textContent = t`Μέλος του Coinbook · ${timeAgo(post.created_at)}`;
  byline.append(name, meta);
  const dots = document.createElement('button');
  dots.className = 'dots post-dots';
  dots.setAttribute('aria-label', t('Περισσότερα'));
  dots.textContent = '···';
  dots.addEventListener('click', event => {
    event.stopPropagation();
    const actions = [];
    if (post.user_id === currentUser.id) {
      actions.push({ label: t('Επεξεργασία δημοσίευσης'), run: () => openPostEditor(post) });
      actions.push({ label: t('Διαγραφή δημοσίευσης'), danger: true, run: async () => {
        if (!confirm(t('Να διαγραφεί οριστικά αυτή η δημοσίευση και τα σχόλιά της;'))) return;
        try {
          await api(`/api/posts/${post.id}/delete`, { method: 'POST', body: '{}' });
          article.remove();
          notify(t('Η δημοσίευση διαγράφηκε.'));
        } catch (error) { notify(error.message); }
      } });
    } else {
      actions.push({ label: t('Αναφορά δημοσίευσης'), run: () => openReport('post', post.id, t('δημοσίευσης')) });
      actions.push({ label: t('Αναφορά μέλους'), run: () => openReport('user', post.user_id, t('μέλους')) });
      actions.push({ label: t('Αποκλεισμός μέλους'), danger: true, run: () => blockMember(post.user_id, post.display_name) });
    }
    showActionMenu(dots, actions);
  });
  header.append(avatar, byline, dots);
  const copy = document.createElement('p');
  copy.className = 'post-copy';
  copy.textContent = post.body;
  if (!post.body.trim()) copy.hidden = true;
  let photo = null;
  if (post.image_path) {
    photo = document.createElement('img');
    photo.className = 'post-photo';
    photo.src = post.image_path;
    photo.alt = t`Φωτογραφία δημοσίευσης του ${post.display_name}`;
    photo.loading = 'lazy';
  }
  const stats = document.createElement('div');
  stats.className = 'post-stats';
  const likeCount = document.createElement('span');
  likeCount.className = 'like-count';
  likeCount.textContent = t`♡ ${post.likes} αγαπημένα`;
  const commentCount = document.createElement('button');
  commentCount.type = 'button';
  commentCount.className = 'comment-count comment-count-link';
  commentCount.textContent = t`${post.comment_count || 0} σχόλια`;
  commentCount.setAttribute('aria-label', t`Άνοιγμα ${post.comment_count || 0} σχολίων`);
  commentCount.addEventListener('click', () => toggleComments(article, post.id, commentCount));
  stats.append(likeCount, commentCount);
  const actions = document.createElement('div');
  actions.className = 'post-actions';
  actions.innerHTML = m('<button class="like-button"><span>♡</span> Μου αρέσει</button><button class="comment-button"><span>◯</span> Σχόλιο</button><button class="share-action"><span>↗</span> Κοινοποίηση</button>');
  const likeButton = actions.querySelector('.like-button');
  if (post.liked) {
    likeButton.classList.add('liked');
    likeButton.innerHTML = m('<span>♥</span> Μου αρέσει');
  }
  likeButton.addEventListener('click', async () => {
    try {
      const result = await api(`/api/posts/${post.id}/reaction`, { method: 'POST', body: '{}' });
      likeButton.classList.toggle('liked', result.liked);
      likeButton.innerHTML = result.liked ? m('<span>♥</span> Μου αρέσει') : m('<span>♡</span> Μου αρέσει');
      likeCount.textContent = t`♡ ${result.likes} αγαπημένα`;
    } catch (error) { notify(error.message); }
  });
  actions.querySelector('.comment-button').addEventListener('click', () => toggleComments(article, post.id, commentCount));
  actions.querySelector('.share-action').addEventListener('click', () => copyPostLink(post.id));
  article.append(header, copy);
  if (photo) article.append(photo);
  article.append(stats, actions);
  return article;
}

function openPostEditor(post) {
  const overlay = document.createElement('div');
  overlay.className = 'post-edit-modal';
  const dialog = document.createElement('form');
  dialog.className = 'post-edit-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'post-edit-title');
  dialog.innerHTML = m('<span class="widget-eyebrow">Η ΔΗΜΟΣΙΕΥΣΗ ΣΟΥ</span><h2 id="post-edit-title">Επεξεργασία δημοσίευσης</h2><label class="post-edit-label">Κείμενο<textarea maxlength="600" placeholder="Γράψε κάτι για τη συλλογή σου..."></textarea></label><p class="post-edit-error" role="alert"></p><div class="post-edit-actions"><button type="button" class="cancel-coin post-edit-cancel">Ακύρωση</button><button type="submit" class="new-coin-button post-edit-save">Αποθήκευση αλλαγών</button></div>');
  const textarea = dialog.querySelector('textarea');
  textarea.value = post.body.trim();
  if (post.image_path) {
    const photo = document.createElement('img');
    photo.className = 'post-edit-photo';
    photo.src = post.image_path;
    photo.alt = t('Φωτογραφία που συνοδεύει τη δημοσίευση');
    const note = document.createElement('p');
    note.className = 'post-edit-photo-note';
    note.textContent = t('Η φωτογραφία θα παραμείνει στη δημοσίευση.');
    dialog.insertBefore(photo, dialog.querySelector('.post-edit-label'));
    dialog.insertBefore(note, dialog.querySelector('.post-edit-label'));
  }
  overlay.append(dialog);
  document.body.append(overlay);
  const close = () => {
    document.removeEventListener('keydown', onEscape);
    overlay.remove();
  };
  const onEscape = event => { if (event.key === 'Escape') close(); };
  document.addEventListener('keydown', onEscape);
  overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
  dialog.querySelector('.post-edit-cancel').addEventListener('click', close);
  dialog.addEventListener('submit', async event => {
    event.preventDefault();
    const save = dialog.querySelector('.post-edit-save');
    const error = dialog.querySelector('.post-edit-error');
    save.disabled = true;
    error.textContent = '';
    try {
      await api(`/api/posts/${post.id}/edit`, { method: 'POST', body: JSON.stringify({ body: textarea.value }) });
      close();
      await loadPosts();
      notify(t('Η δημοσίευση ενημερώθηκε.'));
    } catch (err) { error.textContent = err.message; save.disabled = false; }
  });
  textarea.focus();
}

async function copyPostLink(postId) {
  const link = new URL(window.location.href);
  link.search = '';
  link.hash = '';
  link.searchParams.set('post', postId);
  try {
    await navigator.clipboard.writeText(link.toString());
    notify(t('Ο σύνδεσμος της δημοσίευσης αντιγράφηκε.'));
  } catch {
    window.prompt(t('Αντέγραψε τον σύνδεσμο της δημοσίευσης:'), link.toString());
  }
}

async function openSharedPostFromUrl() {
  const postId = new URLSearchParams(window.location.search).get('post');
  if (!postId || !/^\d+$/.test(postId)) return;
  try {
    const { post } = await api(`/api/posts/${postId}`);
    const feed = document.querySelector('#posts');
    let card = feed.querySelector(`.post-card[data-post-id="${post.id}"]`);
    if (!card) {
      card = renderPost(post);
      feed.prepend(card);
      document.querySelector('#empty-state').hidden = true;
    }
    card.dataset.sharedDirect = 'true';
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.classList.add('shared-post-highlight');
    setTimeout(() => card.classList.remove('shared-post-highlight'), 2400);
  } catch {
    notify(t('Η δημοσίευση δεν είναι διαθέσιμη ή δεν έχεις δικαίωμα να τη δεις.'));
  }
}

function renderComment(comment) {
  const item = document.createElement('article');
  item.className = 'comment-entry';
  item.dataset.commentId = comment.id;
  const avatar = document.createElement('span');
  avatar.className = `avatar avatar-tiny ${comment.user_id === currentUser.id ? 'avatar-you' : 'avatar-blue'}`;
  avatar.textContent = initials(comment.display_name);
  const content = document.createElement('div');
  content.className = 'comment-content';
  const byline = document.createElement('div');
  byline.className = 'comment-byline';
  const name = document.createElement('strong');
  name.textContent = comment.display_name;
  const time = document.createElement('span');
  time.textContent = timeAgo(comment.created_at);
  const body = document.createElement('p');
  body.textContent = comment.body;
  const reaction = document.createElement('button');
  reaction.type = 'button';
  reaction.className = 'comment-like-button';
  reaction.innerHTML = m('<span class="comment-like-heart" aria-hidden="true">♡</span><span class="comment-like-label">Μου αρέσει</span><span class="comment-like-count">0</span>');
  reaction.addEventListener('click', async () => {
    reaction.disabled = true;
    try {
      const result = await api(`/api/comments/${comment.id}/reaction`, { method: 'POST', body: '{}' });
      updateCommentReaction(item, result);
    } catch (error) { notify(error.message); }
    finally { reaction.disabled = false; }
  });
  byline.append(name, time);
  if (comment.user_id !== currentUser.id) {
    const report = document.createElement('button');
    report.type = 'button';
    report.className = 'comment-report-button';
    report.textContent = t('Αναφορά');
    report.addEventListener('click', () => openReport('comment', comment.id, t('σχολίου')));
    byline.append(report);
  } else {
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'comment-delete-button';
    remove.textContent = t('Διαγραφή');
    remove.addEventListener('click', async () => {
      if (!confirm(t('Να διαγραφεί αυτό το σχόλιο;'))) return;
      remove.disabled = true;
      try {
        const result = await api(`/api/comments/${comment.id}/delete`, { method: 'POST', body: '{}' });
        item.remove();
        const article = item.closest('.post-card');
        const countElement = article?.querySelector('.comment-count');
        if (countElement) {
          countElement.textContent = t`${result.comment_count} σχόλια`;
          countElement.setAttribute('aria-label', t`Άνοιγμα ${result.comment_count} σχολίων`);
        }
        notify(t('Το σχόλιο διαγράφηκε.'));
      } catch (error) { notify(error.message); remove.disabled = false; }
    });
    byline.append(remove);
  }
  content.append(byline, body, reaction);
  item.append(avatar, content);
  updateCommentReaction(item, comment);
  return item;
}

function updateCommentReaction(item, reaction) {
  const button = item.querySelector('.comment-like-button');
  if (!button) return;
  const liked = Boolean(reaction.liked);
  const count = Number(reaction.likes || 0);
  button.classList.toggle('liked', liked);
  button.setAttribute('aria-pressed', String(liked));
  button.setAttribute('aria-label', liked ? t`Αφαίρεση καρδιάς, ${count} καρδιές` : t`Μου αρέσει, ${count} καρδιές`);
  const likers = Array.isArray(reaction.liked_by) ? reaction.liked_by : [];
  const hiddenLikerCount = Math.max(0, count - likers.length);
  button.title = count
    ? t`Μου αρέσει από: ${likers.join(', ')}${hiddenLikerCount ? t`${likers.length ? ', ' : ''}${hiddenLikerCount} ακόμη ${hiddenLikerCount === 1 ? t('μέλος') : t('μέλη')} με κρυφό όνομα` : ''}`
    : t('Δεν έχει κάνει κάποιος like ακόμη.');
  button.querySelector('.comment-like-heart').textContent = liked ? '♥' : '♡';
  button.querySelector('.comment-like-count').textContent = String(count);
}

async function toggleComments(article, postId, countElement) {
  let thread = article.querySelector('.comment-thread');
  if (thread) {
    thread.hidden = !thread.hidden;
    if (thread.hidden) {
      clearInterval(thread.pollTimer);
      thread.pollTimer = null;
    } else {
      refreshCommentThread(thread, postId, countElement);
      startCommentPolling(thread, postId, countElement);
    }
    return;
  }
  thread = document.createElement('section');
  thread.className = 'comment-thread';
  thread.innerHTML = m('<div class="comment-thread-title">Συζήτηση</div><div class="comment-list"><span class="comments-loading">Φόρτωση σχολίων...</span></div><form class="comment-form"><textarea name="body" maxlength="500" required placeholder="Γράψε ένα σχόλιο..."></textarea><button type="submit">Αποστολή</button></form><div class="comment-error" role="alert"></div>');
  article.append(thread);
  const list = thread.querySelector('.comment-list');
  await refreshCommentThread(thread, postId, countElement);
  startCommentPolling(thread, postId, countElement);
  thread.querySelector('.comment-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const input = form.elements.body;
    const body = input.value.trim();
    if (!body) return;
    const button = form.querySelector('button');
    const error = thread.querySelector('.comment-error');
    button.disabled = true;
    error.textContent = '';
    try {
      const result = await api(`/api/posts/${postId}/comments`, { method: 'POST', body: JSON.stringify({ body }) });
      const empty = list.querySelector('.comments-loading');
      if (empty) empty.remove();
      if (![...list.querySelectorAll('.comment-entry')].some(item => item.dataset.commentId === String(result.comment.id))) {
        list.append(renderComment(result.comment));
      }
      input.value = '';
      if (countElement) countElement.textContent = t`${result.comment_count} σχόλια`;
      if (countElement) countElement.setAttribute('aria-label', t`Άνοιγμα ${result.comment_count} σχολίων`);
    } catch (err) { error.textContent = err.message; }
    finally { button.disabled = false; }
  });
}

function startCommentPolling(thread, postId, countElement) {
  if (thread.pollTimer) return;
  thread.pollTimer = setInterval(() => {
    if (!thread.isConnected) {
      clearInterval(thread.pollTimer);
      thread.pollTimer = null;
      return;
    }
    if (!thread.hidden) refreshCommentThread(thread, postId, countElement);
  }, 1800);
}

function refreshOpenCommentThreads() {
  if (document.visibilityState !== 'visible') return;
  document.querySelectorAll('.comment-thread:not([hidden])').forEach(thread => {
    const article = thread.closest('.post-card');
    const postId = Number(article?.dataset.postId);
    if (postId) refreshCommentThread(thread, postId, article.querySelector('.comment-count'));
  });
}

document.addEventListener('visibilitychange', refreshOpenCommentThreads);
window.addEventListener('focus', refreshOpenCommentThreads);

async function refreshCommentThread(thread, postId, countElement) {
  if (thread.dataset.refreshing === 'true') return;
  thread.dataset.refreshing = 'true';
  try {
    const { comments } = await api(`/api/posts/${postId}/comments`);
    if (!thread.isConnected) return;
    const list = thread.querySelector('.comment-list');
    const currentEntries = [...list.querySelectorAll('.comment-entry')];
    const liveIds = new Set(comments.map(comment => String(comment.id)));
    const liveComments = new Map(comments.map(comment => [String(comment.id), comment]));
    currentEntries.forEach(item => {
      const comment = liveComments.get(item.dataset.commentId);
      if (!comment) item.remove();
      else updateCommentReaction(item, comment);
    });
    const existing = new Set([...list.querySelectorAll('.comment-entry')].map(item => item.dataset.commentId));
    const empty = list.querySelector('.comments-loading');
    if (comments.length && empty) empty.remove();
    comments.forEach(comment => {
      if (!existing.has(String(comment.id))) list.append(renderComment(comment));
    });
    if (!comments.length && !list.querySelector('.comment-entry')) {
      const message = document.createElement('span');
      message.className = 'comments-loading';
      message.textContent = t('Δεν υπάρχουν ακόμη σχόλια. Ξεκίνα τη συζήτηση.');
      list.replaceChildren(message);
    }
    if (countElement) {
      countElement.textContent = t`${comments.length} σχόλια`;
      countElement.setAttribute('aria-label', t`Άνοιγμα ${comments.length} σχολίων`);
    }
  } catch {
    // Keep the open thread usable during a brief connection interruption.
  } finally {
    thread.dataset.refreshing = 'false';
  }
}

function timeAgo(timestamp) {
  const minutes = Math.max(0, Math.floor(Date.now() / 1000 - timestamp) / 60);
  if (minutes < 1) return t('μόλις τώρα');
  if (minutes < 60) return t`${Math.floor(minutes)} λεπτά`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t`${hours} ώρες`;
  return t`${Math.floor(hours / 24)} ημέρες`;
}

async function loadPosts() {
  const container = document.querySelector('#posts');
  container.replaceChildren();
  try {
    const { posts } = await api('/api/posts');
    posts.forEach(post => container.append(renderPost(post)));
    document.querySelector('#empty-state').hidden = posts.length !== 0;
  } catch (error) { notify(error.message); }
}

function syncPostCard(card, post) {
  let changed = false;
  const copy = card.querySelector('.post-copy');
  const body = post.body || '';
  if (copy && copy.textContent !== body.trim()) {
    copy.textContent = body.trim();
    changed = true;
  }
  if (copy) copy.hidden = !body.trim();
  let photo = card.querySelector('.post-photo');
  if (post.image_path) {
    if (!photo) {
      photo = document.createElement('img');
      photo.className = 'post-photo';
      photo.loading = 'lazy';
      card.insertBefore(photo, card.querySelector('.post-stats'));
      changed = true;
    }
    if (photo.getAttribute('src') !== post.image_path) {
      photo.src = post.image_path;
      changed = true;
    }
    photo.alt = t`Φωτογραφία δημοσίευσης του ${post.display_name}`;
  } else if (photo) {
    photo.remove();
    changed = true;
  }
  const likeCount = card.querySelector('.like-count');
  if (likeCount) likeCount.textContent = t`♡ ${post.likes || 0} αγαπημένα`;
  const commentCount = card.querySelector('.comment-count');
  if (commentCount) {
    commentCount.textContent = t`${post.comment_count || 0} σχόλια`;
    commentCount.setAttribute('aria-label', t`Άνοιγμα ${post.comment_count || 0} σχολίων`);
  }
  const likeButton = card.querySelector('.like-button');
  if (likeButton) {
    likeButton.classList.toggle('liked', Boolean(post.liked));
    likeButton.innerHTML = post.liked ? m('<span>♥</span> Μου αρέσει') : m('<span>♡</span> Μου αρέσει');
  }
  if (changed) {
    card.classList.remove('post-live-updated');
    void card.offsetWidth;
    card.classList.add('post-live-updated');
    setTimeout(() => card.classList.remove('post-live-updated'), 1500);
  }
}

let feedRefreshing = false;
async function refreshFeedCommentCounts() {
  if (feedRefreshing || !document.querySelector('#app-shell').classList.contains('authenticated') || document.visibilityState !== 'visible') return;
  feedRefreshing = true;
  try {
    const { posts } = await api('/api/posts');
    const container = document.querySelector('#posts');
    const postIds = new Set(posts.map(post => String(post.id)));
    const cards = new Map([...container.querySelectorAll('.post-card')].map(card => [card.dataset.postId, card]));
    for (const card of cards.values()) {
      if (postIds.has(card.dataset.postId)) continue;
      if (card.dataset.sharedDirect === 'true') {
        try {
          const { post } = await api(`/api/posts/${card.dataset.postId}`);
          syncPostCard(card, post);
        } catch { card.remove(); }
      } else card.remove();
    }
    [...posts].reverse().forEach(post => {
      const id = String(post.id);
      const card = cards.get(id);
      if (card?.isConnected) syncPostCard(card, post);
      else container.prepend(renderPost(post));
    });
    document.querySelector('#empty-state').hidden = container.querySelector('.post-card') !== null;
  } catch { /* Keep the current feed visible during a brief connection interruption. */ }
  finally { feedRefreshing = false; }
}
setInterval(refreshFeedCommentCounts, 3000);
document.addEventListener('visibilitychange', refreshFeedCommentCounts);
window.addEventListener('focus', refreshFeedCommentCounts);

async function loadFriendRequests() {
  try {
    const { requests } = await api('/api/friends/requests');
    document.querySelectorAll('.request-row').forEach(row => row.remove());
    document.querySelector('.requests-empty')?.remove();
    const card = document.querySelector('.requests-card');
    const heading = card.querySelector('.widget-heading');
    document.querySelector('.request-number').textContent = requests.length;
    document.querySelector('#member-request-count').textContent = requests.length;
    if (requests.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'requests-empty';
      empty.textContent = t('Δεν έχεις εκκρεμή αιτήματα.');
      heading.after(empty);
      return;
    }
    requests.forEach(request => {
      const row = document.createElement('div');
      row.className = 'request-row';
      row.dataset.request = request.id;
      const avatar = document.createElement('div');
      avatar.className = 'avatar avatar-lilac';
      avatar.textContent = initials(request.display_name);
      const info = document.createElement('div');
      info.className = 'request-info';
      const name = document.createElement('strong');
      name.textContent = request.display_name;
      info.append(name);
      const accept = document.createElement('button');
      accept.className = 'accept-request';
      accept.textContent = '+';
      accept.setAttribute('aria-label', t('Αποδοχή αιτήματος'));
      accept.addEventListener('click', async () => {
        try {
          await api(`/api/friends/requests/${request.id}/accept`, { method: 'POST', body: '{}' });
          await Promise.all([loadFriendRequests(), loadFriends()]);
          notify(t('Το αίτημα φιλίας έγινε αποδεκτό.'));
        } catch (error) { notify(error.message); }
      });
      const decline = document.createElement('button');
      decline.className = 'decline-request';
      decline.textContent = '×';
      decline.setAttribute('aria-label', t('Απόρριψη αιτήματος'));
      decline.addEventListener('click', async () => {
        try {
          await api(`/api/friends/requests/${request.id}/decline`, { method: 'POST', body: '{}' });
          await loadFriendRequests();
          notify(t('Το αίτημα αφαιρέθηκε.'));
        } catch (error) { notify(error.message); }
      });
      row.append(avatar, info, accept, decline);
      heading.after(row);
    });
  } catch (error) {
    if (!document.querySelector('.request-row')) {
      const card = document.querySelector('.requests-card');
      const heading = card.querySelector('.widget-heading');
      document.querySelector('.requests-empty')?.remove();
      const status = document.createElement('p');
      status.className = 'requests-empty requests-error';
      status.textContent = error.message;
      heading.after(status);
    }
  }
}

async function openFriendRequestsPanel() {
  const panel = document.querySelector('#friend-requests-panel');
  const list = document.querySelector('#member-requests');
  panel.hidden = false;
  document.querySelector('.member-browser').hidden = true;
  list.textContent = t('Φόρτωση αιτημάτων...');
  try {
    const { requests } = await api('/api/friends/requests');
    document.querySelector('#member-request-count').textContent = requests.length;
    list.replaceChildren();
    if (!requests.length) {
      const empty = document.createElement('span');
      empty.className = 'member-empty';
      empty.textContent = t('Δεν υπάρχουν εκκρεμή αιτήματα φιλίας.');
      list.append(empty);
      return;
    }
    requests.forEach(request => {
      const row = document.createElement('div');
      row.className = 'member-request-row';
      const name = document.createElement('strong');
      name.textContent = request.display_name;
      const actions = document.createElement('div');
      actions.className = 'member-request-actions';
      const accept = document.createElement('button');
      accept.type = 'button';
      accept.textContent = t('Αποδοχή');
      accept.addEventListener('click', async () => {
        try {
          await api(`/api/friends/requests/${request.id}/accept`, { method: 'POST', body: '{}' });
          notify(t`Έγινες φίλος με τον/την ${request.display_name}.`);
          await Promise.all([loadFriendRequests(), loadFriends(), openFriendRequestsPanel()]);
        } catch (error) { notify(error.message); }
      });
      const decline = document.createElement('button');
      decline.type = 'button';
      decline.textContent = t('Απόρριψη');
      decline.addEventListener('click', async () => {
        try {
          await api(`/api/friends/requests/${request.id}/decline`, { method: 'POST', body: '{}' });
          await Promise.all([loadFriendRequests(), openFriendRequestsPanel()]);
        } catch (error) { notify(error.message); }
      });
      actions.append(accept, decline);
      row.append(name, actions);
      list.append(row);
    });
  } catch (error) { list.textContent = error.message; }
}

document.querySelector('#show-friend-requests').addEventListener('click', () => {
  const panel = document.querySelector('#friend-requests-panel');
  panel.hidden = !panel.hidden;
  document.querySelector('.member-browser').hidden = !panel.hidden;
  if (!panel.hidden) openFriendRequestsPanel();
});

async function loadFriends() {
  try {
    const { friends } = await api('/api/friends');
    currentFriends = friends;
    const friendsCount = document.querySelector('[data-view="friends"] .nav-count');
    if (friendsCount) {
      friendsCount.textContent = friends.length;
      friendsCount.hidden = friends.length === 0;
    }
    const list = document.querySelector('.online-friends');
    list.replaceChildren();
    document.querySelector('.online-count').textContent = friends.length;
    const onlineFriends = friends.filter(friend => friend.online);
    const onlineTitle = document.querySelector('.online-now');
    onlineTitle.innerHTML = `<i></i> ${onlineFriends.length} online`;
    const stack = document.querySelector('.avatar-stack');
    stack.replaceChildren();
    onlineFriends.slice(0, 4).forEach((friend, index) => {
      const avatar = document.createElement('span');
      avatar.className = `avatar avatar-small ${['avatar-blue', 'avatar-terra', 'avatar-lilac', 'avatar-olive'][index]}`;
      avatar.textContent = initials(friend.display_name);
      stack.append(avatar);
      const person = document.createElement('div');
      person.className = 'online-person';
      const smallAvatar = document.createElement('span');
      smallAvatar.className = `avatar avatar-small ${['avatar-blue', 'avatar-terra', 'avatar-lilac', 'avatar-olive'][index]}`;
      smallAvatar.textContent = initials(friend.display_name);
      const name = document.createElement('span');
      name.textContent = friend.display_name;
      person.append(smallAvatar, name);
      person.addEventListener('click', () => openFriendsCollections(friend.id));
      if (friend.online) {
        const indicator = document.createElement('i');
        indicator.className = 'online-indicator';
        person.append(indicator);
      }
      list.append(person);
    });
    document.querySelector('.online-note').textContent = friends.length ? t`${friends.length} συνδέσεις στη συλλεκτική σου παρέα.` : t('Πρόσθεσε φίλους για να βλέπεις τη συλλεκτική σου παρέα εδώ.');
  } catch (error) { notify(error.message); }
}

async function openFriendsCollections(preferredFriendId = null) {
  const modal = document.querySelector('#members-modal');
  modal.hidden = false;
  document.querySelector('.members-dialog').classList.remove('public-view');
  memberFriendsSection.hidden = false;
  memberActions.hidden = true;
  document.querySelector('#friend-requests-panel').hidden = true;
  document.querySelector('.member-browser').hidden = false;
  document.querySelector('#members-title').textContent = t('Συλλογές φίλων');
  document.querySelector('.members-dialog>p').textContent = t('Οι φίλοι βλέπουν τις συλλογές που έχουν επιλέξει να μοιραστούν.');
  memberProfileSummary.replaceChildren();
  const friendList = document.querySelector('#member-friends');
  const collectionList = document.querySelector('#member-collections');
  const coinList = document.querySelector('#member-coins');
  friendList.textContent = t('Φόρτωση φίλων...');
  collectionList.innerHTML = m('<span class="member-empty">Επίλεξε φίλο για να δεις τις συλλογές του.</span>');
  coinList.innerHTML = m('<span class="member-empty">Επίλεξε συλλογή για να δεις τα νομίσματα.</span>');
  try {
    const { friends } = await api('/api/friends');
    currentFriends = friends;
    friendList.replaceChildren();
    if (!friends.length) {
      friendList.innerHTML = m('<span class="member-empty">Δεν έχεις ακόμη φίλους. Αναζήτησε συλλέκτες και στείλε αίτημα φιλίας.</span>');
      return;
    }
    friends.forEach(friend => {
      const button = document.createElement('button');
      button.className = 'member-select-button';
      button.textContent = friend.display_name;
      button.addEventListener('click', () => {
        friendList.querySelectorAll('.member-select-button').forEach(item => item.classList.remove('selected'));
        button.classList.add('selected');
        showFriendCollections(friend);
      });
      friendList.append(button);
    });
    const selected = friends.find(friend => friend.id === preferredFriendId) || friends[0];
    if (selected) {
      [...friendList.querySelectorAll('.member-select-button')].forEach((button, index) => button.classList.toggle('selected', friends[index].id === selected.id));
      await showFriendCollections(selected);
    }
  } catch (error) {
    friendList.textContent = error.message;
  }
}

async function showFriendCollections(friend) {
  memberActions.hidden = false;
  memberFriendButton.disabled = true;
  memberFriendButton.textContent = t('Έλεγχος σύνδεσης...');
  memberFriendButton.onclick = null;
  memberReportButton.onclick = () => openReport('user', friend.id, t('μέλους'));
  memberBlockButton.onclick = () => blockMember(friend.id, friend.display_name);
  const collectionList = document.querySelector('#member-collections');
  const coinList = document.querySelector('#member-coins');
  document.querySelector('#member-coins-title').textContent = t`Νομίσματα · ${friend.display_name}`;
  document.querySelector('#members-title').textContent = t`Συλλογή · ${friend.display_name}`;
  collectionList.textContent = t('Φόρτωση συλλογών...');
  coinList.innerHTML = m('<span class="member-empty">Επίλεξε συλλογή για να δεις τα νομίσματα.</span>');
  try {
    const [{ collections }, { profile }] = await Promise.all([
      api(`/api/users/${friend.id}/collections`),
      api(`/api/users/${friend.id}/profile`),
    ]);
    await updateMemberFriendAction(friend);
    memberProfileSummary.replaceChildren();
    const location = profile.location ? ` · ${profile.location}` : '';
    const biography = document.createElement('p');
    biography.textContent = profile.bio || t('Δεν έχει προστεθεί περιγραφή.');
    const memberSince = document.createElement('small');
    memberSince.textContent = t`Μέλος από ${new Date(profile.member_since * 1000).toLocaleDateString(locale, { year: 'numeric', month: 'long' })}${location}`;
    memberProfileSummary.append(biography, memberSince);
    document.querySelector('.members-dialog>p').textContent = profile.bio || (profile.location ? t`Συλλέκτης από ${profile.location}.` : t('Δες τις συλλογές που έχει επιλέξει να μοιραστεί.'));
    collectionList.replaceChildren();
    if (!collections.length) {
      collectionList.innerHTML = m('<span class="member-empty">Δεν έχει μοιραστεί κάποια συλλογή μαζί σου.</span>');
      return;
    }
    collections.forEach((collection, index) => {
      const button = document.createElement('button');
      button.className = 'member-select-button';
      const name = document.createElement('span');
      name.textContent = collectionLabel(collection.collection_name);
      const count = document.createElement('small');
      count.textContent = t`${collection.coin_count} νομίσματα`;
      button.append(name, count);
      button.addEventListener('click', async () => {
        collectionList.querySelectorAll('.member-select-button').forEach(item => item.classList.remove('selected'));
        button.classList.add('selected');
        await showFriendCoins(friend, collection.collection_name);
      });
      collectionList.append(button);
      if (index === 0) button.click();
    });
  } catch (error) {
    collectionList.textContent = error.message;
  }
}

async function updateMemberFriendAction(friend) {
  try {
    const { status, request_id } = await api(`/api/users/${friend.id}/friendship`);
    memberRemoveFriendButton.disabled = false;
    memberRemoveFriendButton.hidden = status !== 'friends';
    memberRemoveFriendButton.onclick = async () => {
      if (!window.confirm(t`Να αφαιρεθεί ο/η ${friend.display_name} από τη λίστα φίλων σου;`)) return;
      memberRemoveFriendButton.disabled = true;
      try {
        await api(`/api/friends/${friend.id}`, { method: 'DELETE' });
        document.querySelector('#members-modal').hidden = true;
        await Promise.all([loadFriends(), refreshConversationList()]);
        notify(t`Ο/Η ${friend.display_name} αφαιρέθηκε από τους φίλους σου.`);
      } catch (error) { memberRemoveFriendButton.disabled = false; notify(error.message); }
    };
    memberFriendButton.disabled = false;
    memberFriendButton.classList.toggle('is-connected', status === 'friends');
    memberFriendButton.classList.toggle('is-pending', status.startsWith('pending_'));
    if (status === 'self') {
      memberFriendButton.hidden = true;
    } else if (status === 'friends') {
      memberFriendButton.hidden = false;
      memberFriendButton.disabled = true;
      memberFriendButton.textContent = t('Ήδη φίλοι');
    } else if (status === 'pending_outgoing') {
      memberFriendButton.hidden = false;
      memberFriendButton.disabled = true;
      memberFriendButton.textContent = t('Το αίτημα στάλθηκε');
    } else if (status === 'pending_incoming') {
      memberFriendButton.hidden = false;
      memberFriendButton.textContent = t('Αποδοχή αιτήματος');
      memberFriendButton.onclick = async () => {
        memberFriendButton.disabled = true;
        try {
          await api(`/api/friends/requests/${request_id}/accept`, { method: 'POST', body: '{}' });
          memberFriendButton.textContent = t('Ήδη φίλοι');
          memberFriendButton.classList.add('is-connected');
          await loadFriends();
          notify(t`Έγινες φίλος/η με τον/την ${friend.display_name}.`);
        } catch (error) { memberFriendButton.disabled = false; notify(error.message); }
      };
    } else if (status === 'blocked') {
      memberFriendButton.hidden = false;
      memberFriendButton.disabled = true;
      memberFriendButton.textContent = t('Μη διαθέσιμο μέλος');
    } else {
      memberFriendButton.hidden = false;
      memberFriendButton.textContent = t('Προσθήκη φίλου');
      memberFriendButton.onclick = async () => {
        memberFriendButton.disabled = true;
        try {
          await api('/api/friends/requests', { method: 'POST', body: JSON.stringify({ user_id: friend.id }) });
          memberFriendButton.textContent = t('Το αίτημα στάλθηκε');
          memberFriendButton.classList.add('is-pending');
          notify(t`Το αίτημα φιλίας στάλθηκε στον/στην ${friend.display_name}.`);
        } catch (error) { memberFriendButton.disabled = false; notify(error.message); }
      };
    }
  } catch (error) {
    memberFriendButton.hidden = false;
    memberFriendButton.disabled = true;
    memberFriendButton.textContent = t('Δεν ήταν δυνατός ο έλεγχος φιλίας');
  }
}

async function showFriendCoins(friend, collectionName) {
  const coinList = document.querySelector('#member-coins');
  coinList.textContent = t('Φόρτωση νομισμάτων...');
  try {
    const { coins } = await api(`/api/users/${friend.id}/coins?collection=${encodeURIComponent(collectionName)}`);
    coinList.replaceChildren();
    if (!coins.length) {
      coinList.innerHTML = m('<span class="member-empty">Δεν υπάρχουν ορατά νομίσματα σε αυτή τη συλλογή.</span>');
      return;
    }
    coins.forEach(coin => {
      const card = document.createElement('article');
      card.className = 'shared-coin-card';
      const title = document.createElement('strong');
      const coinName = catalogText('name', coin.name);
      title.textContent = coinName;
      const metadata = document.createElement('span');
      metadata.textContent = `${coinMetadata(coin)} · ${t(coin.condition)}`;
      const photos = document.createElement('div');
      photos.className = 'shared-coin-photos';
      for (const [sideName, imagePath] of [[t('Μπροστινή όψη'), coin.front_image_path || coin.image_path], [t('Πίσω όψη'), coin.back_image_path]]) {
        if (!imagePath) continue;
        const image = document.createElement('img');
        image.src = imagePath;
        image.alt = `${sideName} · ${coinName}`;
        image.loading = 'lazy';
        image.addEventListener('click', () => openCoinPhoto(imagePath, `${sideName} · ${coinName}`));
        photos.append(image);
      }
      card.append(title, metadata);
      if (photos.childNodes.length) card.append(photos);
      if (coin.description) {
        const description = document.createElement('p');
        description.textContent = coinDescription(coin.description);
        card.append(description);
      }
      coinList.append(card);
    });
  } catch (error) { coinList.textContent = error.message; }
}

document.querySelector('#members-close').addEventListener('click', () => { document.querySelector('#members-modal').hidden = true; });
document.querySelector('#members-modal').addEventListener('click', event => {
  if (event.target.id === 'members-modal') event.currentTarget.hidden = true;
});
const memberFriendsSection = document.querySelector('#member-friends').parentElement;
const memberProfileSummary = document.createElement('div');
memberProfileSummary.className = 'member-profile-summary';
memberFriendsSection.insertBefore(memberProfileSummary, document.querySelector('#member-friends'));

async function openPublicCollections(member) {
  document.querySelector('#explore-modal').hidden = true;
  document.querySelector('#members-modal').hidden = false;
  document.querySelector('.members-dialog').classList.add('public-view');
  memberFriendsSection.hidden = true;
  document.querySelector('#member-friends').replaceChildren();
  document.querySelector('.members-dialog>p').textContent = t('Φόρτωση δημόσιου προφίλ...');
  await showFriendCollections(member);
}

function openExplore() {
  document.querySelector('#explore-modal').hidden = false;
  document.querySelector('#explore-search').focus();
  searchPublicCollections(document.querySelector('#explore-search').value.trim());
}

let exploreTimer;
document.querySelector('#explore-search').addEventListener('input', event => {
  clearTimeout(exploreTimer);
  const query = event.target.value.trim();
  document.querySelector('#explore-results').textContent = t('Αναζήτηση...');
  exploreTimer = setTimeout(() => searchPublicCollections(query), 220);
});

async function searchPublicCollections(query) {
  const results = document.querySelector('#explore-results');
  try {
    const { collections } = await api(`/api/explore?q=${encodeURIComponent(query)}`);
    results.replaceChildren();
    if (!collections.length) {
      results.innerHTML = m('<div class="explore-empty">Δεν βρέθηκαν δημόσιες συλλογές με αυτή την αναζήτηση.</div>');
      return;
    }
    collections.forEach(collection => {
      const card = document.createElement('button');
      card.className = 'explore-card';
      const cover = document.createElement('span');
      cover.className = 'explore-cover';
      if (collection.cover_image) {
        const image = document.createElement('img');
        image.src = collection.cover_image;
        image.alt = t`Νόμισμα από τη συλλογή ${collectionLabel(collection.collection_name)}`;
        image.loading = 'lazy';
        cover.append(image);
      } else cover.textContent = '✳';
      const name = document.createElement('strong');
      name.textContent = collectionLabel(collection.collection_name);
      const author = document.createElement('span');
      author.textContent = collection.display_name;
      const meta = document.createElement('small');
      meta.textContent = t`${collection.coin_count} νομίσματα${collection.featured_coin ? ` · ${catalogText('name', collection.featured_coin)}` : ''}`;
      card.append(cover, name, author, meta);
      card.addEventListener('click', () => openPublicCollections({ id: collection.user_id, display_name: collection.display_name }));
      results.append(card);
    });
  } catch (error) { results.textContent = error.message; }
}

document.querySelector('#explore-close').addEventListener('click', () => { document.querySelector('#explore-modal').hidden = true; });
document.querySelector('#explore-modal').addEventListener('click', event => {
  if (event.target.id === 'explore-modal') event.currentTarget.hidden = true;
});

async function openProfileModal() {
  profileModal.hidden = false;
  moderationButton.hidden = !currentUser?.is_moderator;
  const error = document.querySelector('#profile-error');
  error.textContent = '';
  try {
    const [{ profile, stats }, { privacy }] = await Promise.all([api('/api/profile'), api('/api/privacy')]);
    const form = document.querySelector('#profile-form');
    form.elements.display_name.value = profile.display_name;
    form.elements.email.type = cloudUsernamePassword ? 'text' : 'email';
    form.elements.email.value = (cloudUsernamePassword ? profile.username : profile.email) || '';
    document.querySelector('#profile-identifier-label').textContent = cloudUsernamePassword ? t('Όνομα χρήστη') : 'Email';
    form.elements.email.closest('label').hidden = cloudUsernamePassword && !profile.username;
    form.elements.location.value = profile.location || '';
    form.elements.bio.value = profile.bio || '';
    document.querySelector('#privacy-profile').value = privacy.profile_visibility;
    document.querySelector('#privacy-posts').value = privacy.posts_visibility;
    document.querySelector('#privacy-online').value = privacy.online_visibility;
    document.querySelector('#privacy-error').textContent = '';
    document.querySelector('#profile-stats').textContent = t`${stats.collection_count} συλλογές · ${stats.coin_count} νομίσματα`;
  } catch (err) { error.textContent = err.message; }
}

document.querySelector('#profile-modal-close').addEventListener('click', () => { profileModal.hidden = true; });
profileModal.addEventListener('click', event => { if (event.target === profileModal) profileModal.hidden = true; });
document.querySelector('#profile-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const values = new FormData(form);
  const submit = form.querySelector('[type="submit"]');
  const error = document.querySelector('#profile-error');
  submit.disabled = true;
  error.textContent = '';
  try {
    const { profile } = await api('/api/profile', { method: 'POST', body: JSON.stringify({ display_name: values.get('display_name'), bio: values.get('bio'), location: values.get('location') }) });
    currentUser = { ...currentUser, ...profile };
    document.querySelectorAll('.avatar-you').forEach(avatar => avatar.textContent = initials(profile.display_name));
    document.querySelector('.sidebar-profile strong').textContent = profile.display_name;
    document.querySelector('.profile-chip>span:not(.avatar)').textContent = profile.display_name.split(' ')[0];
    setWelcomeName(profile.display_name);
    profileModal.hidden = true;
    notify(t('Το προφίλ σου αποθηκεύτηκε.'));
  } catch (err) { error.textContent = err.message; }
  finally { submit.disabled = false; }
});

document.querySelector('#save-privacy').addEventListener('click', async event => {
  const button = event.currentTarget;
  const error = document.querySelector('#privacy-error');
  button.disabled = true;
  error.textContent = '';
  try {
    await api('/api/privacy', { method: 'POST', body: JSON.stringify({
      profile_visibility: document.querySelector('#privacy-profile').value,
      posts_visibility: document.querySelector('#privacy-posts').value,
      online_visibility: document.querySelector('#privacy-online').value,
    }) });
    await Promise.all([loadPosts(), loadFriends()]);
    notify(t('Οι ρυθμίσεις ιδιωτικότητας αποθηκεύτηκαν.'));
  } catch (err) { error.textContent = err.message; }
  finally { button.disabled = false; }
});

document.querySelector('#logout-button').addEventListener('click', async () => {
  try {
    await api('/api/session', { method: 'DELETE', body: '{}' });
    clearInterval(messagingRefreshTimer);
    clearInterval(messagePollingTimer);
    messagingRefreshTimer = null;
    messagePollingTimer = null;
    activeConversationId = null;
    profileModal.hidden = true;
    document.querySelector('#app-shell').classList.remove('authenticated');
    document.querySelector('#auth-gate').hidden = false;
    document.querySelector('#auth-form').reset();
    setAuthMode('login');
    currentUser = null;
    catalogTranslations.clear();
  } catch (error) { notify(error.message); }
});

let friendSearchTimer;
document.querySelector('#find-friends').addEventListener('click', event => {
  event.stopImmediatePropagation();
  const modal = document.querySelector('#friend-modal');
  modal.hidden = false;
  document.querySelector('#friend-search').focus();
});
document.querySelector('#friend-modal-close').addEventListener('click', () => { document.querySelector('#friend-modal').hidden = true; });
document.querySelector('#friend-modal').addEventListener('click', event => {
  if (event.target.id === 'friend-modal') event.currentTarget.hidden = true;
});
document.querySelector('#friend-search').addEventListener('input', event => {
  clearTimeout(friendSearchTimer);
  const query = event.target.value.trim();
  const resultBox = document.querySelector('#friend-results');
  resultBox.textContent = query.length < 2 ? t('Πληκτρολόγησε τουλάχιστον 2 χαρακτήρες.') : t('Αναζήτηση...');
  if (query.length < 2) return;
  friendSearchTimer = setTimeout(async () => {
    try {
      const { users } = await api(`/api/users?q=${encodeURIComponent(query)}`);
      resultBox.replaceChildren();
      if (!users.length) { resultBox.textContent = t('Δεν βρέθηκαν συλλέκτες με αυτό το όνομα.'); return; }
      users.forEach(user => {
        const row = document.createElement('div');
        row.className = 'friend-result';
        const avatar = document.createElement('span');
        avatar.className = 'avatar avatar-small avatar-blue';
        avatar.textContent = initials(user.display_name);
        const name = document.createElement('div');
        name.textContent = user.display_name;
        const send = document.createElement('button');
        send.textContent = t('Προσθήκη');
        send.addEventListener('click', async () => {
          send.disabled = true;
          try {
            await api('/api/friends/requests', { method: 'POST', body: JSON.stringify({ user_id: user.id }) });
            send.textContent = t('Στάλθηκε');
            notify(t('Το αίτημα φιλίας στάλθηκε.'));
          } catch (error) { send.disabled = false; notify(error.message); }
        });
        row.append(avatar, name, send);
        resultBox.append(row);
      });
    } catch (error) { resultBox.textContent = error.message; }
  }, 240);
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (coinDeleteDialog.open) return;
    document.querySelector('#friend-modal').hidden = true;
    document.querySelector('#collection-modal').hidden = true;
    document.querySelector('#members-modal').hidden = true;
    document.querySelector('#explore-modal').hidden = true;
    profileModal.hidden = true;
    if (!messagesModal.hidden) document.querySelector('#messages-close').click();
    notificationsModal.hidden = true;
    reportModal.hidden = true;
    moderationModal.hidden = true;
    activeActionMenu?.remove();
    activeActionMenu = null;
    const photoViewer = document.querySelector('#coin-photo-viewer');
    if (photoViewer) photoViewer.hidden = true;
  }
});

function showCollection(collection = '') {
  activeCollection = collection;
  coinCatalogLayout.removeAttribute('data-mobile-details');
  updateCollectionHeading();
  document.querySelector('#collection-modal').hidden = false;
  document.querySelector('#coin-form-wrap').hidden = true;
  coinCatalogLayout.hidden = false;
  renderCoins();
}

function updateCollectionHeading() {
  document.querySelector('#collection-title').textContent = collectionLabel(activeCollection) || t('Η συλλογή μου');
  document.querySelector('#delete-collection').hidden = !activeCollection ||
    activeCollection === uncategorizedCollection ||
    !userCoins.some(coin => coin.collection_name === activeCollection);
}

async function loadCoins() {
  try {
    const { coins } = await api('/api/coins');
    userCoins = coins;
    renderCollectionSidebar();
    renderCoins();
    document.querySelectorAll('.collection-item').forEach(item => {
      const label = item.dataset.collectionName;
      const count = userCoins.filter(coin => coin.collection_name === label).length;
      item.querySelector('span:last-child').textContent = count;
    });
  } catch (error) { notify(error.message); }
}

function renderCollectionSidebar() {
  const list = document.querySelector('.collection-list');
  list.replaceChildren();
  const collections = [...new Set(userCoins.map(coin => coin.collection_name))].sort((a, b) =>
    collectionLabel(a).localeCompare(collectionLabel(b), locale));
  catalogSelect.replaceChildren(new Option(t('Όλες οι συλλογές'), ''));
  collections.forEach((name, index) => {
    catalogSelect.append(new Option(collectionLabel(name), name));
    const button = document.createElement('button');
    button.className = 'collection-item';
    button.dataset.collectionName = name;
    const dot = document.createElement('span');
    dot.className = `collection-dot ${['gold', 'blue', 'coral'][index % 3]}`;
    const count = document.createElement('span');
    count.textContent = userCoins.filter(coin => coin.collection_name === name).length;
    button.append(dot, document.createTextNode(` ${collectionLabel(name)} `), count);
    button.addEventListener('click', event => openCollectionFromButton(button, event));
    list.append(button);
  });
  if (!collections.length) {
    const empty = document.createElement('p');
    empty.className = 'collection-sidebar-empty';
    empty.textContent = t('Οι συλλογές σου θα εμφανιστούν εδώ.');
    list.append(empty);
  }
}

function openCollectionFromButton(button, event) {
  event.stopImmediatePropagation();
  showCollection(button.dataset.collectionName || button.childNodes[1].textContent.trim());
}

function renderCoins() {
  catalogSelect.value = activeCollection;
  if (catalogSelect.selectedIndex < 0) catalogSelect.selectedIndex = 0;
  const list = coinListElement;
  list.replaceChildren();
  const visible = activeCollection ? userCoins.filter(coin => coin.collection_name === activeCollection) : userCoins;
  if (!visible.length) {
    coinDetailPane.hidden = true;
    coinCatalogLayout.dataset.active = 'false';
    coinCatalogLayout.removeAttribute('data-mobile-details');
    const empty = document.createElement('div');
    empty.className = 'coin-list-empty';
    const content = document.createElement('div');
    const strong = document.createElement('strong');
    strong.textContent = activeCollection ? t('Δεν έχεις νομίσματα σε αυτή τη συλλογή ακόμη.') : t('Ο κατάλογός σου είναι ακόμη άδειος.');
    const note = document.createElement('div');
    note.textContent = t('Πρόσθεσε ένα νόμισμα για να αρχίσεις την καταγραφή σου.');
    content.append(strong, note);
    empty.append(content);
    list.append(empty);
    return;
  }
  if (!visible.some(coin => coin.id === selectedCoinId)) selectedCoinId = visible[0].id;
  visible.forEach(coin => {
    const card = document.createElement('article');
    const coinName = catalogText('name', coin.name);
    card.className = 'coin-entry';
    if (coin.id === selectedCoinId) card.classList.add('selected');
    function selectCoin() {
      selectedCoinId = coin.id;
      coinCatalogLayout.dataset.mobileDetails = 'true';
      renderCoins();
      if (mobileLayout.matches) coinDetailPane.querySelector('.mobile-pane-back').focus();
      else list.querySelector('.selected .coin-entry-title').focus({ preventScroll: true });
    }
    card.addEventListener('click', event => {
      if (!event.target.closest('button')) selectCoin();
    });
    const images = document.createElement('div');
    images.className = 'coin-entry-images';
    const frontPath = coin.front_image_path || coin.image_path;
    for (const [side, imagePath] of [['front', frontPath], ['back', coin.back_image_path]]) {
      if (imagePath) {
        const photo = document.createElement('img');
        photo.className = 'coin-entry-photo';
        photo.src = imagePath;
        photo.alt = t`${side === 'front' ? t('Μπροστινή') : t('Πίσω')} όψη: ${coinName}`;
        photo.loading = 'lazy';
        images.append(photo);
      } else {
        const placeholder = document.createElement('span');
        placeholder.className = 'coin-entry-photo-placeholder';
        placeholder.textContent = side === 'front' ? t('Μπρ.') : t('Πίσω');
        images.append(placeholder);
      }
    }
    const title = document.createElement('h3');
    const titleButton = document.createElement('button');
    titleButton.type = 'button';
    titleButton.className = 'coin-entry-title';
    titleButton.textContent = coinName;
    titleButton.addEventListener('click', selectCoin);
    title.append(titleButton);
    const metadata = document.createElement('div');
    metadata.className = 'coin-entry-meta';
    metadata.textContent = coinMetadata(coin);
    const tag = document.createElement('span');
    tag.className = 'coin-entry-tag';
    tag.textContent = t(coin.condition);
    const visibilityTag = document.createElement('span');
    visibilityTag.className = `coin-entry-visibility visibility-${coin.visibility || 'private'}`;
    visibilityTag.textContent = { private: t('Μόνο εγώ'), friends: t('Φίλοι'), public: t('Δημόσιο') }[coin.visibility || 'private'];
    const remove = coinDeleteButton(coin);
    remove.className = 'delete-coin';
    remove.textContent = '×';
    const photoActions = document.createElement('div');
    photoActions.className = 'coin-photo-actions';
    for (const [side, sideName, sideChangeName] of [['front', t('Μπροστινή όψη'), t('μπροστινής όψης')], ['back', t('Πίσω όψη'), t('πίσω όψης')]]) {
      const photoAction = document.createElement('button');
      photoAction.className = 'coin-photo-action';
      photoAction.type = 'button';
      const savedPath = side === 'front' ? frontPath : coin.back_image_path;
      photoAction.textContent = savedPath ? t`Αλλαγή ${sideChangeName}` : `＋ ${sideName}`;
      photoAction.addEventListener('click', () => {
      const picker = document.createElement('input');
      picker.type = 'file';
      picker.accept = 'image/jpeg,image/png,image/webp';
      picker.addEventListener('change', async () => {
        const file = picker.files[0];
        if (!file) { picker.remove(); return; }
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 4 * 1024 * 1024) {
          notify(file.size > 4 * 1024 * 1024 ? t('Η φωτογραφία πρέπει να είναι μικρότερη από 4 MB.') : t('Επίλεξε φωτογραφία JPG, PNG ή WebP.'));
          picker.remove();
          return;
        }
        photoAction.disabled = true;
        try {
          const image_data = await fileAsDataUrl(file);
          const result = await api(`/api/coins/${coin.id}/photo/${side}`, { method: 'POST', body: JSON.stringify({ image_data }) });
          if (side === 'front') {
            coin.image_path = result.image_path;
            coin.front_image_path = result.image_path;
          } else coin.back_image_path = result.image_path;
          renderCoins();
          notify(t('Η φωτογραφία του νομίσματος αποθηκεύτηκε.'));
        } catch (error) { notify(error.message); }
        finally { photoAction.disabled = false; picker.remove(); }
      }, { once: true });
      picker.addEventListener('cancel', () => picker.remove(), { once: true });
      picker.hidden = true;
      document.body.append(picker);
      picker.click();
      });
      photoActions.append(photoAction);
    }
    card.append(images, title, metadata, tag, visibilityTag, remove, photoActions);
    if (coin.description) {
      const description = document.createElement('p');
      description.className = 'coin-entry-description';
      description.textContent = coinDescription(coin.description);
      card.append(description);
    }
    list.append(card);
  });
  const selectedCoin = visible.find(coin => coin.id === selectedCoinId) || visible[0];
  renderCoinDetails(selectedCoin);
}

function coinDeleteButton(coin) {
  const coinName = catalogText('name', coin.name);
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = t('Διαγραφή νομίσματος');
  button.setAttribute('aria-label', t`Διαγραφή νομίσματος: ${coinName}`);
  button.disabled = deletingCoinIds.has(coin.id);
  button.addEventListener('click', () => {
    if (coinDeleteDialog.open || deletingCoinIds.has(coin.id)) return;
    coinDeleteDialog.querySelector('#coin-delete-message').textContent =
      t`Να διαγραφεί οριστικά το «${coinName}» από τον κατάλογό σου;`;
    coinDeleteDialog.returnValue = '';
    coinDeleteDialog.showModal();
    coinDeleteDialog.addEventListener('close', () => {
      if (coinDeleteDialog.returnValue === 'delete') deleteCoin(coin);
    }, { once: true });
  });
  return button;
}

async function deleteCoin(coin) {
  if (deletingCoinIds.has(coin.id)) return;
  deletingCoinIds.add(coin.id);
  renderCoins();
  try {
    await api(`/api/coins/${coin.id}`, { method: 'DELETE', body: '{}' });
    userCoins = userCoins.filter(item => item.id !== coin.id);
    renderCollectionSidebar();
    if (selectedCoinId === coin.id) coinCatalogLayout.removeAttribute('data-mobile-details');
    if (activeCollection && !userCoins.some(item => item.collection_name === activeCollection)) {
      activeCollection = '';
      updateCollectionHeading();
    }
    notify(t('Το νόμισμα διαγράφηκε από τον κατάλογό σου.'));
  } catch (error) { notify(error.message); }
  finally {
    deletingCoinIds.delete(coin.id);
    renderCoins();
  }
}

function renderCoinDetails(coin) {
  const coinName = catalogText('name', coin.name);
  coinDetailPane.hidden = false;
  coinCatalogLayout.dataset.active = 'true';
  coinDetailPane.replaceChildren();
  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'mobile-pane-back';
  back.textContent = t('← Στη λίστα νομισμάτων');
  back.addEventListener('click', () => {
    coinCatalogLayout.removeAttribute('data-mobile-details');
    coinListElement.querySelector('.selected .coin-entry-title')?.focus();
  });
  coinDetailPane.append(back);
  const heading = document.createElement('div');
  heading.className = 'coin-detail-heading';
  const title = document.createElement('h3');
  title.textContent = coinName;
  const info = document.createElement('p');
  info.textContent = coinMetadata(coin);
  const condition = document.createElement('span');
  condition.className = 'coin-entry-tag';
  condition.textContent = t(coin.condition);
  heading.append(title, info, condition);
  const visibilityControl = document.createElement('label');
  visibilityControl.className = 'coin-visibility-control';
  const visibilityTitle = document.createElement('span');
  visibilityTitle.textContent = t('Ορατότητα αυτού του νομίσματος');
  const visibilitySelect = document.createElement('select');
  visibilitySelect.innerHTML = m('<option value="private">Μόνο εγώ</option><option value="friends">Οι φίλοι μου</option><option value="public">Δημόσια</option>');
  visibilitySelect.value = coin.visibility || 'private';
  visibilitySelect.addEventListener('change', async () => {
    const previous = coin.visibility || 'private';
    visibilitySelect.disabled = true;
    try {
      const result = await api(`/api/coins/${coin.id}/visibility`, { method: 'POST', body: JSON.stringify({ visibility: visibilitySelect.value }) });
      coin.visibility = result.visibility;
      const labels = { private: t('ορατό μόνο σε εσένα'), friends: t('ορατό στους φίλους σου'), public: t('δημόσιο στα συνδεδεμένα μέλη') };
      notify(t`Το «${coinName}» είναι πλέον ${labels[result.visibility]}.`);
      renderCoins();
    } catch (error) {
      visibilitySelect.value = previous;
      notify(error.message);
    } finally {
      visibilitySelect.disabled = false;
    }
  });
  visibilityControl.append(visibilityTitle, visibilitySelect);
  const editButton = document.createElement('button');
  editButton.type = 'button';
  editButton.className = 'edit-coin-button';
  editButton.textContent = t('Επεξεργασία νομίσματος');
  editButton.addEventListener('click', () => openCoinEditor(coin));
  const actions = document.createElement('div');
  actions.className = 'coin-detail-actions';
  const remove = coinDeleteButton(coin);
  remove.className = 'delete-collection-button';
  actions.append(editButton, remove);
  const images = document.createElement('div');
  images.className = 'coin-detail-images';
  const sides = [
    [t('Μπροστινή όψη'), coin.front_image_path || coin.image_path],
    [t('Πίσω όψη'), coin.back_image_path],
  ];
  sides.forEach(([label, path]) => {
    const figure = document.createElement('figure');
    figure.className = 'coin-detail-side';
    const caption = document.createElement('figcaption');
    caption.textContent = label;
    if (path) {
      const image = document.createElement('img');
      image.src = path;
      image.alt = `${label} · ${coinName}`;
      image.loading = 'lazy';
      figure.append(caption, image);
      image.addEventListener('click', () => openCoinPhoto(path, `${label} · ${coinName}`));
    } else {
      const empty = document.createElement('div');
      empty.className = 'coin-detail-empty-photo';
      empty.textContent = t('Δεν έχει προστεθεί φωτογραφία');
      figure.append(caption, empty);
    }
    images.append(figure);
  });
  coinDetailPane.append(heading, actions, visibilityControl, images);
  if (coin.description) {
    const description = document.createElement('p');
    description.className = 'coin-detail-description';
    description.textContent = coinDescription(coin.description);
    coinDetailPane.append(description);
  }
}

function openCoinPhoto(path, caption) {
  let viewer = document.querySelector('#coin-photo-viewer');
  if (!viewer) {
    viewer = document.createElement('div');
    viewer.id = 'coin-photo-viewer';
    viewer.className = 'coin-photo-viewer';
    viewer.innerHTML = m('<button type="button" aria-label="Κλείσιμο">×</button><img alt="" /><span></span>');
    viewer.addEventListener('click', event => { if (event.target === viewer || event.target.closest('button')) viewer.hidden = true; });
    document.body.append(viewer);
  }
  viewer.querySelector('img').src = path;
  viewer.querySelector('img').alt = caption;
  viewer.querySelector('span').textContent = caption;
  viewer.hidden = false;
}

document.querySelector('#add-collection').addEventListener('click', event => {
  event.stopImmediatePropagation();
  showCollection();
  openCoinEditor();
});
document.querySelectorAll('.collection-item').forEach(item => item.addEventListener('click', event => openCollectionFromButton(item, event)));
document.querySelector('#collection-modal-close').addEventListener('click', () => { document.querySelector('#collection-modal').hidden = true; });
document.querySelector('#collection-modal').addEventListener('click', event => {
  if (event.target.id === 'collection-modal') event.currentTarget.hidden = true;
});
document.querySelector('#new-coin').addEventListener('click', () => {
  openCoinEditor();
});
document.querySelector('#delete-collection').addEventListener('click', async () => {
  const collectionName = activeCollection;
  const coinCount = userCoins.filter(coin => coin.collection_name === collectionName).length;
  if (!collectionName || collectionName === uncategorizedCollection || !coinCount) return;
  const warning = t`Η συλλογή «${collectionLabel(collectionName)}» περιέχει ${coinCount} ${coinCount === 1 ? t('νόμισμα') : t('νομίσματα')}. Αν συνεχίσεις, η συλλογή θα διαγραφεί και τα νομίσματα θα μεταφερθούν στα «Χωρίς κατηγορία». Θέλεις να συνεχίσεις;`;
  if (!window.confirm(warning)) return;
  const button = document.querySelector('#delete-collection');
  button.disabled = true;
  try {
    const result = await api('/api/collections/delete', { method: 'POST', body: JSON.stringify({ collection_name: collectionName }) });
    const catalogOpen = !document.querySelector('#collection-modal').hidden;
    await loadCoins();
    if (catalogOpen && !document.querySelector('#collection-modal').hidden && activeCollection === collectionName) {
      showCollection(uncategorizedCollection);
    }
    notify(t`Η συλλογή διαγράφηκε. Μεταφέρθηκαν ${result.moved_coin_count} νομίσματα στα «Χωρίς κατηγορία».`);
  } catch (error) { notify(error.message); }
  finally { button.disabled = false; }
});
const photoForm = document.querySelector('#coin-form');
const photoPanel = document.createElement('div');
photoPanel.className = 'coin-photo-panel';
const frontPhotoSlot = document.createElement('div');
frontPhotoSlot.className = 'coin-image-slot';
const backPhotoSlot = document.createElement('div');
backPhotoSlot.className = 'coin-image-slot';
const photoUploadLabel = photoForm.querySelector('.coin-photo-upload');
const frontPhotoInput = photoUploadLabel.querySelector('input');
const frontPhotoPreview = document.querySelector('#coin-photo-preview');
frontPhotoInput.id = 'coin-photo-front';
frontPhotoInput.name = 'front_photo';
photoUploadLabel.firstChild.textContent = t('Μπροστινή όψη');
frontPhotoPreview.id = 'coin-photo-front-preview';
frontPhotoPreview.alt = t('Προεπισκόπηση μπροστινής όψης');
frontPhotoSlot.append(photoUploadLabel, frontPhotoPreview);
const backPhotoLabel = document.createElement('label');
backPhotoLabel.className = 'coin-photo-upload';
backPhotoLabel.append(document.createTextNode(t('Πίσω όψη')));
const backPhotoInput = document.createElement('input');
backPhotoInput.id = 'coin-photo-back';
backPhotoInput.name = 'back_photo';
backPhotoInput.type = 'file';
backPhotoInput.accept = 'image/jpeg,image/png,image/webp';
const backPhotoHint = document.createElement('span');
backPhotoHint.textContent = t('JPG, PNG ή WebP · έως 4 MB');
backPhotoLabel.append(backPhotoInput, backPhotoHint);
const backPhotoPreview = document.createElement('img');
backPhotoPreview.id = 'coin-photo-back-preview';
backPhotoPreview.className = 'coin-photo-preview';
backPhotoPreview.alt = t('Προεπισκόπηση πίσω όψης');
backPhotoPreview.hidden = true;
backPhotoSlot.append(backPhotoLabel, backPhotoPreview);
photoPanel.append(frontPhotoSlot, backPhotoSlot);
photoForm.insertBefore(photoPanel, document.querySelector('#coin-form-error'));

function openCoinEditor(coin = null) {
  const form = document.querySelector('#coin-form');
  const submit = form.querySelector('[type="submit"]');
  form.reset();
  editingCoinId = coin?.id ?? null;
  const collectionSelect = form.elements.namedItem('collection_choice');
  const newCollectionField = document.querySelector('#new-collection-field');
  const newCollectionInput = form.elements.namedItem('new_collection_name');
  const availableCollections = new Set(['Ελληνικά νομίσματα']);
  document.querySelectorAll('.collection-item').forEach(item => {
    const label = item.dataset.collectionName;
    if (label) availableCollections.add(label);
  });
  userCoins.forEach(item => availableCollections.add(item.collection_name));
  collectionSelect.replaceChildren(new Option(t('Επίλεξε συλλογή...'), ''));
  [...availableCollections].sort((a, b) => collectionLabel(a).localeCompare(collectionLabel(b), locale))
    .forEach(name => collectionSelect.add(new Option(collectionLabel(name), name)));
  collectionSelect.add(new Option(t('＋ Δημιουργία νέας συλλογής'), '__new_collection__'));
  newCollectionField.hidden = true;
  newCollectionInput.required = false;
  newCollectionInput.value = '';
  const wantedCollection = coin?.collection_name || activeCollection || 'Ελληνικά νομίσματα';
  if (availableCollections.has(wantedCollection)) collectionSelect.value = wantedCollection;
  else {
    collectionSelect.value = '__new_collection__';
    newCollectionField.hidden = false;
    newCollectionInput.required = true;
    newCollectionInput.value = wantedCollection;
  }
  collectionSelect.onchange = () => {
    const creating = collectionSelect.value === '__new_collection__';
    newCollectionField.hidden = !creating;
    newCollectionInput.required = creating;
    if (creating) newCollectionInput.focus();
    else newCollectionInput.value = '';
  };
  if (coin) {
    form.elements.namedItem('name').value = coin.name;
    form.elements.namedItem('country').value = coin.country;
    form.elements.namedItem('year').value = coin.year ?? '';
    form.elements.namedItem('denomination').value = coin.denomination;
    form.elements.namedItem('condition').value = coin.condition;
    form.elements.namedItem('description').value = coin.description || '';
  }
  for (const [preview, path] of [[frontPhotoPreview, coin?.front_image_path || coin?.image_path], [backPhotoPreview, coin?.back_image_path]]) {
    if (preview.src.startsWith('blob:')) URL.revokeObjectURL(preview.src);
    if (path) { preview.src = path; preview.hidden = false; }
    else { preview.removeAttribute('src'); preview.hidden = true; }
  }
  submit.textContent = coin ? t('Αποθήκευση αλλαγών') : t('Αποθήκευση νομίσματος');
  document.querySelector('#coin-form-error').textContent = '';
  document.querySelector('#coin-form-wrap').hidden = false;
  coinCatalogLayout.hidden = true;
  document.querySelector('#coin-form [name="name"]').focus();
}

document.querySelector('#cancel-coin').addEventListener('click', () => {
  document.querySelector('#coin-form').reset();
  document.querySelector('#coin-form-wrap').hidden = true;
  coinCatalogLayout.hidden = false;
  document.querySelector('#coin-form-error').textContent = '';
  editingCoinId = null;
  document.querySelector('#new-collection-field').hidden = true;
  document.querySelector('#coin-form [name="new_collection_name"]').required = false;
  document.querySelector('#coin-form [type="submit"]').textContent = t('Αποθήκευση νομίσματος');
  for (const preview of [frontPhotoPreview, backPhotoPreview]) {
    if (preview.src.startsWith('blob:')) URL.revokeObjectURL(preview.src);
    preview.hidden = true;
    preview.removeAttribute('src');
  }
});
for (const [inputId, preview] of [['coin-photo-front', frontPhotoPreview], ['coin-photo-back', backPhotoPreview]]) {
document.querySelector(`#${inputId}`).addEventListener('change', event => {
  const file = event.currentTarget.files[0];
  const error = document.querySelector('#coin-form-error');
  error.textContent = '';
  if (!file) { if (preview.src.startsWith('blob:')) URL.revokeObjectURL(preview.src); preview.hidden = true; preview.removeAttribute('src'); return; }
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    event.currentTarget.value = '';
    error.textContent = t('Επίλεξε φωτογραφία JPG, PNG ή WebP.');
    if (preview.src.startsWith('blob:')) URL.revokeObjectURL(preview.src);
    preview.hidden = true;
    return;
  }
  if (file.size > 4 * 1024 * 1024) {
    event.currentTarget.value = '';
    error.textContent = t('Η φωτογραφία πρέπει να είναι μικρότερη από 4 MB.');
    if (preview.src.startsWith('blob:')) URL.revokeObjectURL(preview.src);
    preview.hidden = true;
    return;
  }
  if (preview.src.startsWith('blob:')) URL.revokeObjectURL(preview.src);
  preview.src = URL.createObjectURL(file);
  preview.hidden = false;
});
}

async function fileAsDataUrl(file) {
  let imageFile = file;
  if (cloudUsernamePassword) {
    const image = await createImageBitmap(file);
    try {
      if (image.width * image.height > 24_000_000) throw new Error(t('Η φωτογραφία έχει υπερβολικά μεγάλες διαστάσεις.'));
      const scale = Math.min(1, 2400 / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) throw new Error(t('Δεν ήταν δυνατή η ανάγνωση της φωτογραφίας.'));
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      imageFile = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.88));
      if (!imageFile || imageFile.size > 4 * 1024 * 1024) throw new Error(t('Η φωτογραφία πρέπει να είναι μικρότερη από 4 MB.'));
    } finally {
      image.close();
    }
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error(t('Δεν ήταν δυνατή η ανάγνωση της φωτογραφίας.')));
    reader.readAsDataURL(imageFile);
  });
}

document.querySelector('#coin-form').addEventListener('submit', async event => {
  event.preventDefault();
  const formElement = event.currentTarget;
  const form = new FormData(formElement);
  const data = Object.fromEntries(form.entries());
  const frontPhoto = form.get('front_photo');
  const backPhoto = form.get('back_photo');
  delete data.front_photo;
  delete data.back_photo;
  data.collection_name = data.collection_choice === '__new_collection__' ? (data.new_collection_name || '').trim() : (data.collection_choice || '').trim();
  delete data.collection_choice;
  delete data.new_collection_name;
  const submit = formElement.querySelector('[type="submit"]');
  const error = document.querySelector('#coin-form-error');
  submit.disabled = true;
  error.textContent = '';
  try {
    const [frontImageData, backImageData] = await Promise.all([
      frontPhoto instanceof File && frontPhoto.size ? fileAsDataUrl(frontPhoto) : '',
      backPhoto instanceof File && backPhoto.size ? fileAsDataUrl(backPhoto) : '',
    ]);
    if (frontImageData) data.front_image_data = frontImageData;
    if (backImageData) data.back_image_data = backImageData;
    const savedCoinId = editingCoinId;
    const editing = savedCoinId !== null;
    await api(editing ? `/api/coins/${savedCoinId}` : '/api/coins', { method: 'POST', body: JSON.stringify(data) });
    formElement.reset();
    for (const preview of [frontPhotoPreview, backPhotoPreview]) {
      if (preview.src.startsWith('blob:')) URL.revokeObjectURL(preview.src);
      preview.hidden = true;
      preview.removeAttribute('src');
    }
    editingCoinId = null;
    submit.textContent = t('Αποθήκευση νομίσματος');
    document.querySelector('#coin-form-wrap').hidden = true;
    coinCatalogLayout.hidden = false;
    if (editing) {
      selectedCoinId = savedCoinId;
      activeCollection = data.collection_name;
      updateCollectionHeading();
    }
    await loadCoins();
    notify(editing ? t('Οι αλλαγές του νομίσματος αποθηκεύτηκαν.') : t('Το νόμισμα προστέθηκε στον κατάλογό σου.'));
  } catch (err) { error.textContent = err.message; }
  finally { submit.disabled = false; }
});

// Feed and friend requests now come from the authenticated database API.
document.querySelector('#share-post').addEventListener('click', async event => {
  event.stopImmediatePropagation();
  const editor = document.querySelector('#post-input');
  const body = editor.value.trim();
  const photo = postPhotoInput.files[0];
  if (!body && !photo) {
    activateComposer();
    notify(t('Γράψε κάτι ή πρόσθεσε μια φωτογραφία.'));
    return;
  }
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const payload = { body };
    if (photo) payload.image_data = await fileAsDataUrl(photo);
    await api('/api/posts', { method: 'POST', body: JSON.stringify(payload) });
    editor.value = '';
    editor.hidden = true;
    document.querySelector('#compose-prompt').hidden = false;
    document.querySelector('#compose-hint').hidden = false;
    if (postPhotoPreviewImage.src.startsWith('blob:')) URL.revokeObjectURL(postPhotoPreviewImage.src);
    postPhotoInput.value = '';
    postPhotoPreviewImage.removeAttribute('src');
    postPhotoPreview.hidden = true;
    await loadPosts();
    notify(t('Η δημοσίευσή σου αποθηκεύτηκε.'));
  } catch (error) { notify(error.message); }
  finally { button.disabled = false; }
}, true);

document.querySelector('#profile-button').addEventListener('click', event => {
  event.stopImmediatePropagation();
  openProfileModal();
}, true);

const sessionCheck = document.querySelector('#session-check');
const sessionCheckMessage = document.querySelector('#session-check-message');
const sessionCheckRetry = document.querySelector('#session-check-retry');

async function initialize() {
  sessionCheckMessage.textContent = t('Φόρτωση Coinbook…');
  sessionCheckRetry.hidden = true;
  const invited = new URLSearchParams(window.location.search).get('invite') === '1';
  const options = { signal: AbortSignal.timeout(12000) };
  const [config, session] = await Promise.all([
    api('/api/auth/config', options).catch(() => null),
    api('/api/me', options).catch(error => ({ error })),
  ]);
  cloudUsernamePassword = config?.usernamePassword === true;
  if (session.user) {
    sessionCheck.hidden = true;
    await enterApp(session.user).catch(error => notify(error.message));
    return;
  }
  if (session.error?.status === 401 && config) {
    setAuthMode(invited ? 'register' : 'login');
    sessionCheck.hidden = true;
    document.querySelector('#auth-gate').hidden = false;
    return;
  }
  sessionCheckMessage.textContent = t('Δεν ήταν δυνατός ο έλεγχος της σύνδεσης.');
  sessionCheckRetry.hidden = false;
}

sessionCheckRetry.addEventListener('click', initialize);
initialize();
