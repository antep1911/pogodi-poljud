// Pogodi Poljud - podsjetnik prije roka za tip.
// Pokrece ga GitHub Actions svakih 15 minuta.
// Salje obavijest igracima koji jos nisu tipirali, 3 sata i 1 sat prije roka.
// Rok je 30 minuta prije pocetka utakmice, kao u aplikaciji.
import admin from 'firebase-admin';

const projects = [
  { name: 'test', key: process.env.FIREBASE_SERVICE_ACCOUNT_TEST },
  { name: 'produkcija', key: process.env.FIREBASE_SERVICE_ACCOUNT_PROD }
].filter(p => p.key);
if (!projects.length) { console.log('Nema kljuceva u secretima.'); process.exit(0); }
for (const project of projects) {
  console.log('--- Projekt:', project.name, '---');
  try {
    await runProject(project);
  } catch (e) {
    console.log('Greska u projektu', project.name, e.message || e);
  }
}

async function runProject(project) {
const app = admin.initializeApp(
  { credential: admin.credential.cert(JSON.parse(project.key)) },
  project.name
);
const db = admin.firestore(app);

const matchSnap = await db.doc('config/currentMatch').get();
if (!matchSnap.exists) { console.log('Nema trenutne utakmice.'); return; }
const match = matchSnap.data();
if (!match.date || !match.time || match.revealed) { console.log('Utakmica nije aktivna.'); return; }

// Vrijeme utakmice je u zoni Europe/Zagreb.
const startUtc = zagrebToUtc(match.date, match.time);
const deadline = startUtc - 30 * 60 * 1000;
const now = Date.now();
const minutesLeft = (deadline - now) / 60000;
console.log('Minuta do roka:', Math.round(minutesLeft));
if (minutesLeft <= 0) { console.log('Rok je prosao.'); return; }

// Koji podsjetnik je na redu: 3 sata prije, pa 1 sat prije.
const windows = [
  { key: '3h', from: 150, to: 195, text: 'Rok za tip istjece za oko 3 sata, a jos nisi tipirao.' },
  { key: '1h', from: 30, to: 75, text: 'Rok za tip istjece za oko sat vremena, a jos nisi tipirao.' }
];
const due = windows.find(w => minutesLeft >= w.from && minutesLeft <= w.to);
if (!due) { console.log('Nije vrijeme za podsjetnik.'); return; }

// Ne salji isti podsjetnik dvaput za istu utakmicu.
const matchKey = match.date + 'T' + match.time + '_' + (match.opponent || '');
const stateRef = db.doc('config/reminderState');
const stateSnap = await stateRef.get();
const state = stateSnap.exists ? stateSnap.data() : {};
const sent = state.matchKey === matchKey ? (state.sent || []) : [];
if (sent.includes(due.key)) { console.log('Podsjetnik', due.key, 'je vec poslan.'); return; }

// Tko je vec tipirao (betStatus se brise kod svake nove utakmice).
const statusSnap = await db.collection('betStatus').get();
const tipped = new Set(statusSnap.docs.map(d => d.data().email));

// Adrese uredjaja igraca koji nisu tipirali.
const tokensSnap = await db.collection('pushTokens').get();
const targets = tokensSnap.docs
  .map(d => ({ id: d.id, ...d.data() }))
  .filter(t => t.token && !tipped.has(t.email));
console.log('Uredjaja za podsjetnik:', targets.length);

let sentCount = 0;
for (const t of targets) {
  try {
    await admin.messaging(app).send({
      token: t.token,
      data: {
        title: 'Pogodi Poljud',
        body: due.text + (match.opponent ? ' Utakmica: Hajduk - ' + match.opponent + '.' : ''),
        url: './'
      },
      webpush: { headers: { Urgency: 'high' } }
    });
    sentCount++;
    console.log('Poslano:', t.email);
  } catch (e) {
    console.log('Greska za', t.email, e.code || '', e.message || '');
    if (e.code === 'messaging/registration-token-not-registered') {
      await db.collection('pushTokens').doc(t.id).delete().catch(() => {});
      console.log('Obrisana stara adresa:', t.email);
    }
  }
}

if (targets.length === 0 || sentCount > 0) {
  await stateRef.set({ matchKey, sent: [...sent, due.key], updatedAt: new Date().toISOString() });
} else {
  console.log('Nijedna obavijest nije prosla, podsjetnik se ne oznacava kao poslan.');
}
console.log('Gotovo.');
}

// Pretvori lokalno vrijeme Europe/Zagreb u UTC milisekunde.
function zagrebToUtc(date, time) {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Zagreb', hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(new Date(guess));
  const p = Object.fromEntries(parts.map(x => [x.type, Number(x.value)]));
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
  return guess - (asUtc - guess);
}
