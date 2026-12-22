// Banc de test des ventes en magasin (admin) : chiffrement et fusion avec la
// liste en ligne. Usage : node .github/tests/test-ventes.js
const fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', '..', 'admin', 'admin.js'), 'utf8').replace(/\r\n/g, '\n');

function extrait(nom) {
  const d = src.indexOf('  function ' + nom + '(');
  if (d < 0) throw new Error('fonction introuvable : ' + nom);
  const f = src.indexOf('\n  }\n', d);
  return src.slice(d, f + 4);
}
const noms = ['octetsVersB64', 'b64VersOctets', 'cleVentes', 'chiffrerVentes', 'dechiffrerVentes',
  'lireVentesEnLigne', 'fichierVentes', 'ventesMisesEnLigne', 'toutesLesVentes'];

let enLigne = null;        // contenu du fichier « en ligne » (objet) ou null = absent
let panne = false;         // GitHub injoignable
const state = { token: 'jeton-A', ventes: [], ventesAttente: [], ventesAnnulees: [], ventesChargees: false, ventesErreur: false };
const VENTES_PATH = 'data/ventes.json';
function gh() {
  if (panne) return Promise.resolve({ status: 500, ok: false });
  if (!enLigne) return Promise.resolve({ status: 404, ok: false });
  return Promise.resolve({ status: 200, ok: true, json: () => Promise.resolve(enLigne) });
}
function contenuDepuisMeta(meta) { return Promise.resolve(JSON.stringify(meta)); }
function b64EncodeUtf8(s) { return Buffer.from(s, 'utf8').toString('base64'); }
function sauverVentesLocales() {}
const api = new Function('state', 'VENTES_PATH', 'gh', 'contenuDepuisMeta', 'b64EncodeUtf8', 'sauverVentesLocales',
  noms.map(extrait).join('\n') + '\nreturn { ' + noms.join(', ') + ' };')(state, VENTES_PATH, gh, contenuDepuisMeta, b64EncodeUtf8, sauverVentesLocales);

let ok = 0, ko = 0;
function check(nom, cond, detail) { if (cond) { ok++; console.log('OK  ' + nom); } else { ko++; console.log('KO  ' + nom, detail === undefined ? '' : JSON.stringify(detail)); } }
const v = (id, q) => ({ id, t: 1000 + q, art: 'a-' + id, nom: 'Article ' + id, rayon: 'R', univers: 'U', prix: 10, q, code: '' });
const publier = async () => {
  const inst = {};
  const f = await api.fichierVentes(inst);
  if (f) { enLigne = JSON.parse(Buffer.from(f.base64, 'base64').toString('utf8')); api.ventesMisesEnLigne(inst); }
  return { f, inst };
};

(async () => {
  // V1 : rien à envoyer -> pas de fichier
  let r = await publier();
  check('V1 aucune vente : aucun fichier écrit', r.f === null && enLigne === null);

  // V2 : première vente, fichier absent en ligne
  state.ventesAttente.push(v('1', 2), v('2', 1));
  r = await publier();
  check('V2 fichier créé au bon endroit', r.f && r.f.path === 'data/ventes.json');
  check('V2 contenu chiffré (aucun nom d\'article en clair)', !/Article/.test(JSON.stringify(enLigne)) && enLigne.v === 1 && !!enLigne.data, enLigne);
  check('V2 les 2 ventes sont en ligne, plus rien en attente', state.ventes.length === 2 && state.ventesAttente.length === 0);
  check('V2 relecture identique', JSON.stringify(await api.lireVentesEnLigne()) === JSON.stringify([v('1', 2), v('2', 1)]));

  // V3 : une vente ajoutée ailleurs entre-temps est gardée
  const ailleurs = await api.chiffrerVentes([v('1', 2), v('2', 1), v('9', 5)]);
  enLigne = ailleurs;
  state.ventesAttente.push(v('3', 4));
  r = await publier();
  check('V3 fusion : vente d\'un autre appareil gardée + la nouvelle', state.ventes.map(x => x.id).join() === '1,2,9,3', state.ventes.map(x => x.id));

  // V4 : annulation d'une vente en ligne
  state.ventesAnnulees.push('2');
  check('V4 vente annulée masquée tout de suite', api.toutesLesVentes().every(x => x.id !== '2'));
  r = await publier();
  check('V4 vente annulée retirée du fichier', state.ventes.map(x => x.id).join() === '1,9,3' && state.ventesAnnulees.length === 0, state.ventes.map(x => x.id));

  // V5 : même vente envoyée deux fois -> pas de doublon
  state.ventesAttente.push(v('3', 4));
  r = await publier();
  check('V5 pas de doublon', state.ventes.filter(x => x.id === '3').length === 1);

  // V6 : GitHub en panne -> on n'écrit rien, la vente reste en attente
  const avant = JSON.stringify(enLigne);
  panne = true;
  state.ventesAttente.push(v('4', 1));
  r = await publier();
  check('V6 panne : aucun fichier écrit, vente gardée en attente', r.f === null && JSON.stringify(enLigne) === avant && state.ventesAttente.length === 1 && state.ventesErreur === true);
  panne = false;

  // V7 : fichier en ligne illisible (autre clé) -> jamais écrasé
  state.token = 'jeton-B';
  r = await publier();
  check('V7 fichier illisible : jamais écrasé, vente gardée en attente', r.f === null && JSON.stringify(enLigne) === avant && state.ventesAttente.length === 1);
  let lu = null;
  try { lu = await api.lireVentesEnLigne(); } catch (e) { lu = 'ERREUR'; }
  check('V7 une autre clé ne peut pas lire les ventes', lu === 'ERREUR', lu);
  state.token = 'jeton-A';
  r = await publier();
  check('V8 la vente en attente part dès que possible', state.ventes.map(x => x.id).join() === '1,9,3,4' && state.ventesAttente.length === 0, state.ventes.map(x => x.id));

  // V9 : l'ordre d'affichage est du plus récent au plus ancien
  const ordre = api.toutesLesVentes().map(x => x.t);
  check('V9 affichage du plus récent au plus ancien', ordre.every((t, i) => i === 0 || ordre[i - 1] >= t), ordre);

  console.log(ko ? '\n' + ko + ' ÉCHEC(S) sur ' + (ok + ko) : '\nTOUS LES TESTS PASSENT (' + ok + ')');
  process.exit(ko ? 1 : 0);
})();
