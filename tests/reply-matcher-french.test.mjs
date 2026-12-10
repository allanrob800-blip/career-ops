import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyReply } from '../reply-matcher.mjs';
import { inviteEvidence, parseProposedTime } from '../lib/invite-evidence.mjs';

// French replies used to fall through every keyword list and come back as
// "Unknown", so a French-speaking search got no status proposals at all.
const cls = (subject, body, from = 'Recrutement <recrutement@exemple-sa.fr>') =>
  classifyReply({ subject, body_snippet: body, from, received_at: '2026-12-03T09:00:00Z' });

test('French rejection, with an adverb inside the phrase', () => {
  const r = cls('Suite à votre candidature',
    'Bonjour, nous vous remercions pour votre candidature. Après étude, nous ne donnerons malheureusement pas suite à votre candidature pour ce poste.');
  assert.equal(r.type, 'Rejected');
  assert.equal(r.suggestedTrackerUpdate, 'Rejected');
});

test('French rejection variants', () => {
  for (const body of [
    "Votre candidature n'a pas été retenue.",
    "Nous avons le regret de vous informer que nous avons retenu un autre profil.",
    'Le poste a été pourvu.',
    'Nous ne pouvons pas donner une suite favorable à votre candidature.',
  ]) assert.equal(cls('Votre candidature', body).type, 'Rejected', body);
});

test('French application receipt', () => {
  for (const body of [
    'Nous avons bien reçu votre candidature et nous vous en remercions.',
    'Merci pour votre candidature au poste de Business Developer. Votre candidature a bien été transmise.',
    'Ceci est un accusé de réception automatique.',
    "Merci d'avoir envoyé votre candidature chez Exemple ! Nous reviendrons vers vous rapidement.",
    'Candidature Account Executive bien reçue !',
    'Votre candidature chez Exemple est confirmée.',
  ]) {
    const r = cls('Confirmation de candidature', body, 'Ne pas répondre <noreply@ats.example>');
    assert.equal(r.type, 'Auto-confirmation', body);
    assert.equal(r.suggestedTrackerUpdate, 'none');
  }
});

test('a French receipt that describes the process is not an invite', () => {
  const r = cls('Candidature reçue',
    'Nous avons bien reçu votre candidature. Si votre profil correspond, nous vous proposerons un entretien.',
    'Ne pas répondre <noreply@ats.example>');
  assert.equal(r.type, 'Auto-confirmation');
});

test('French invitation to book a slot is an action that leads to an interview', () => {
  const r = cls('Ton profil nous intéresse : Club x Candidat',
    "Hello, ton profil nous intéresse ! Je te propose un échange en visio de 30 minutes. Tu peux réserver un créneau ici : https://calendly.com/recruteuse/30min",
    'Victoria M <victoria@club.example>');
  assert.equal(r.type, 'Need Action');
  assert.equal(r.suggestedTrackerUpdate, 'Interview');
});

test('French direct interview invitation with a date', () => {
  const r = cls('Invitation à un entretien',
    'Bonjour, nous souhaiterions vous rencontrer pour un entretien le 15 décembre 2026 à 14h30 dans nos locaux.',
    'Claire Martin <claire.martin@exemple-sa.fr>');
  assert.equal(r.type, 'Interview');
  assert.equal(r.suggestedTrackerUpdate, 'Interview');
});

test('French reply showing interest is Responded', () => {
  const r = cls('Votre candidature', 'Bonjour, votre profil a retenu notre attention et nous aimerions échanger avec vous.',
    'Paul Durand <paul.durand@exemple-sa.fr>');
  assert.ok(['Responded', 'Interview'].includes(r.type), r.type);
  assert.notEqual(r.suggestedTrackerUpdate, 'Needs Review');
});

test('French offer', () => {
  const r = cls('Proposition', "Nous avons le plaisir de vous adresser notre promesse d'embauche.");
  assert.equal(r.type, 'Offer');
});

test('French job alert is noise', () => {
  const r = cls('Alerte emploi : 12 nouvelles offres', 'Des offres qui pourraient vous intéresser à Rennes.', 'Alertes <alertes@jobs.example>');
  assert.equal(r.type, 'Noise');
});

test('French months and times are read', () => {
  const ref = new Date('2026-12-03T09:00:00');
  assert.deepEqual(parseProposedTime('entretien le 15 décembre 2026 à 14h30', ref), { y: 2026, mo: 12, d: 15, h: 14, mi: 30 });
  assert.deepEqual(parseProposedTime('entretien le 5 février à 10:00', ref), { y: 2027, mo: 2, d: 5, h: 10, mi: 0 });
  assert.equal(parseProposedTime('entretien le 3 juin à 9h15', new Date('2027-05-20T09:00:00')).mo, 6);
  assert.equal(parseProposedTime('entretien le 3 juillet à 9h15', new Date('2027-06-20T09:00:00')).mo, 7);
  assert.equal(parseProposedTime('entretien le 4 août à 9h15', new Date('2027-07-20T09:00:00')).mo, 8);
  assert.equal(parseProposedTime('entretien le 8 avril à 11:00', new Date('2027-03-20T09:00:00')).mo, 4);
});

test('French invite evidence', () => {
  const e = inviteEvidence({ subject: 'Invitation à un entretien', text: 'Nous souhaiterions vous rencontrer.', from: 'Claire Martin <claire@exemple.fr>' });
  assert.ok(e.invite, e.reasons.join(', '));
  const receipt = inviteEvidence({ subject: 'Candidature reçue', text: 'Nous avons bien reçu votre candidature. Si votre profil correspond, nous reviendrons vers vous.', from: 'noreply@ats.example' });
  assert.equal(receipt.invite, false);
});
