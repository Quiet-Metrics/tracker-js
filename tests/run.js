/*
 * Harnais de test Node pour tracker.js (aucune dépendance).
 * Le fichier cible est du code navigateur ES5 : on simule window/document
 * a minima dans un contexte vm, puis on vérifie les payloads émis.
 *
 * Usage : node tests/run.js
 */
'use strict';

var fs = require('fs');
var path = require('path');
var vm = require('vm');
var assert = require('assert');

var zlib = require('zlib');
var servedCopy = require('../sync.js').servedCopy;

var SOURCE_TEXT = fs.readFileSync(path.join(__dirname, '..', 'tracker.js'), 'utf8');
var SERVED_TEXT = servedCopy(SOURCE_TEXT);
var SOURCE = SOURCE_TEXT; // variante en cours, voir la boucle en fin de fichier

/* -- Environnement navigateur simulé ---------------------------------- */

function makeEnv(options) {
  options = options || {};
  var attrs = options.attrs || {};
  if (!('data-site' in attrs)) attrs['data-site'] = 'qm_pub_test';

  var sent = [];       // hits sendBeacon
  var xhrSent = [];    // hits repli XHR
  var docListeners = {};
  var winListeners = {};

  function makeScript(attrs) {
    return {
      src: options.src !== undefined ? options.src : 'https://collect.example.fr/qm.js',
      getAttribute: function (name) {
        return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
      }
    };
  }
  var script = makeScript(attrs);

  var location = options.location || {
    protocol: 'https:', host: 'monsite.fr', hostname: 'monsite.fr',
    pathname: '/', search: '', hash: ''
  };

  var navigator = {
    language: 'fr-FR',
    languages: ['fr-FR', 'fr'],
    webdriver: !!options.webdriver,
    sendBeacon: options.noBeacon ? undefined : function (url, body) {
      sent.push({ url: url, body: JSON.parse(body) });
      return true;
    }
  };
  if (options.gpc) navigator.globalPrivacyControl = true;
  if (options.dnt) navigator.doNotTrack = '1';

  var win = {
    location: location,
    navigator: navigator,
    innerWidth: 1440,
    history: {
      pushState: function (state, title, url) { if (url) location.pathname = url; },
      replaceState: function (state, title, url) { if (url) location.pathname = url; }
    },
    addEventListener: function (type, fn) {
      (winListeners[type] = winListeners[type] || []).push(fn);
    },
    console: console
  };
  if (options.queue) {
    win.qm = function () {};
    win.qm.q = options.queue;
  }

  var doc = {
    currentScript: script,
    referrer: 'https://google.fr/',
    visibilityState: options.prerendering ? 'hidden' : 'visible',
    prerendering: !!options.prerendering,
    addEventListener: function (type, fn, capture) {
      fn.capture = capture;
      (docListeners[type] = docListeners[type] || []).push(fn);
    }
  };

  // document.cookie n'est pas une chaine ordinaire : la lecture rend tout le
  // bocal, l'ecriture n'en modifie qu'une entree. Simuler l'un sans l'autre
  // ferait passer un tracker qui ecrase tous les cookies du site hote.
  var cookieJar = Object.assign({}, options.cookies || {});
  // Les ecritures brutes sont conservees en plus du bocal : le bocal dit
  // quelle valeur reste, les ecritures disent avec quels attributs, et
  // l'expiration glissante du cookie de visite ne se lit que la.
  var cookieWrites = [];
  Object.defineProperty(doc, 'cookie', {
    get: function () {
      return Object.keys(cookieJar).map(function (k) { return k + '=' + cookieJar[k]; }).join('; ');
    },
    set: function (raw) {
      cookieWrites.push(String(raw));
      var first = String(raw).split(';')[0];
      var name = first.split('=')[0].trim();
      var value = first.split('=').slice(1).join('=').trim();
      if (value === '' || /max-age=0\b/i.test(raw)) { delete cookieJar[name]; }
      else { cookieJar[name] = value; }
    }
  });

  var storage = Object.assign({}, options.storage || {});
  win.localStorage = options.noStorage ? undefined : {
    getItem: function (k) {
      return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null;
    },
    setItem: function (k, v) { storage[k] = String(v); },
    removeItem: function (k) { delete storage[k]; }
  };

  function FakeXHR() {}
  FakeXHR.prototype.open = function (method, url) { this.method = method; this.url = url; };
  FakeXHR.prototype.send = function (body) {
    xhrSent.push({ method: this.method, url: this.url, body: JSON.parse(body) });
  };

  var context = {
    window: win,
    document: doc,
    console: console,
    setTimeout: function (fn) { fn(); },   // synchrone : onNav() devient testable
    XMLHttpRequest: FakeXHR
  };
  vm.createContext(context);
  vm.runInContext(SOURCE, context, { filename: 'tracker.js' });

  // Une autre balise qm.js exécutée dans la même fenêtre (seconde balise,
  // ou balise réinjectée par Turbo, wire:navigate, htmx).
  function runTag(tagAttrs) {
    if (!('data-site' in tagAttrs)) tagAttrs['data-site'] = 'qm_pub_test';
    doc.currentScript = makeScript(tagAttrs);
    vm.runInContext(SOURCE, context, { filename: 'tracker.js' });
  }

  return {
    runTag: runTag,
    win: win, doc: doc, location: location, sent: sent, xhrSent: xhrSent,
    docListeners: docListeners, winListeners: winListeners,
    cookies: cookieJar, cookieWrites: cookieWrites, storage: storage
  };
}

var tests = [];
function test(label, fn) {
  tests.push({ label: label, fn: fn });
}

/* -- Tests -------------------------------------------------------------- */

test('pageview initiale : payload k/t/u/r/l/w conforme a docs/05', function () {
  var env = makeEnv();
  assert.strictEqual(env.sent.length, 1);
  var hit = env.sent[0];
  assert.strictEqual(hit.url, 'https://collect.example.fr/collect'); // endpoint deduit du src
  assert.strictEqual(hit.body.k, 'qm_pub_test');
  assert.strictEqual(hit.body.t, 'pageview');
  assert.strictEqual(hit.body.u, 'https://monsite.fr/');
  assert.strictEqual(hit.body.r, 'https://google.fr/');
  assert.strictEqual(hit.body.l, 'fr-FR');
  assert.strictEqual(hit.body.w, 1440);
  assert.strictEqual(hit.body.n, undefined);
  assert.strictEqual(hit.body.p, undefined);
});

test('u : seuls les parametres de campagne quittent la page', function () {
  var env = makeEnv({ location: { protocol: 'https:', host: 'monsite.fr', hostname: 'monsite.fr',
    pathname: '/me-contacter', search: '?name=Jean&utm_source=nl&email=jean%40exemple.fr&ref=hn', hash: '' } });
  assert.strictEqual(env.sent[0].body.u, 'https://monsite.fr/me-contacter?utm_source=nl&ref=hn');
});

test('u : parametre de campagne en premier, les suivants retires', function () {
  var env = makeEnv({ location: { protocol: 'https:', host: 'monsite.fr', hostname: 'monsite.fr',
    pathname: '/p', search: '?utm_campaign=c&token=abc', hash: '' } });
  assert.strictEqual(env.sent[0].body.u, 'https://monsite.fr/p?utm_campaign=c');
});

test('u : voisins de nom retires, aucun parametre garde = aucune requete', function () {
  var env = makeEnv({ location: { protocol: 'https:', host: 'monsite.fr', hostname: 'monsite.fr',
    pathname: '/p', search: '?referrer=x&utm_source_platform=y&utm_term=t', hash: '' } });
  assert.strictEqual(env.sent[0].body.u, 'https://monsite.fr/p');
});

test('r : le referent se reduit a son origine', function () {
  var env = makeEnv();
  env.doc.referrer = 'https://monsite.fr/me-contacter?email=jean%40exemple.fr';
  env.win.history.pushState({}, '', '/merci');
  assert.strictEqual(env.sent[1].body.r, 'https://monsite.fr/');
});

test('r : absent quand le referent est vide', function () {
  var env = makeEnv();
  env.doc.referrer = '';
  env.win.history.pushState({}, '', '/autre');
  assert.strictEqual(env.sent[1].body.r, null);
});

test('data-endpoint prime sur la deduction depuis le src', function () {
  var env = makeEnv({ attrs: { 'data-endpoint': 'https://monsite.fr/wa-proxy.php' } });
  assert.strictEqual(env.sent[0].url, 'https://monsite.fr/wa-proxy.php');
});

test('evenement custom : wa(nom, props) => t=event, n, p', function () {
  var env = makeEnv();
  env.win.qm('inscription', { plan: 'pro' });
  assert.strictEqual(env.sent.length, 2);
  var hit = env.sent[1];
  assert.strictEqual(hit.body.t, 'event');
  assert.strictEqual(hit.body.n, 'inscription');
  assert.deepStrictEqual(hit.body.p, { plan: 'pro' });
});

test('wa() sans nom n\'emet rien (aurait ete un 400 serveur)', function () {
  var env = makeEnv();
  env.win.qm();
  assert.strictEqual(env.sent.length, 1); // seulement la pageview initiale
});

test('nom d\'evenement tronque a 120 caracteres', function () {
  var env = makeEnv();
  env.win.qm(new Array(200 + 1).join('x'));
  assert.strictEqual(env.sent[1].body.n.length, 120);
});

test('file d\'attente du snippet rejouee au chargement (avant la pageview)', function () {
  var env = makeEnv({ queue: [['signup', { plan: 'free' }]] });
  assert.strictEqual(env.sent.length, 2);
  assert.strictEqual(env.sent[0].body.t, 'event');
  assert.strictEqual(env.sent[0].body.n, 'signup');
  assert.deepStrictEqual(env.sent[0].body.p, { plan: 'free' });
  assert.strictEqual(env.sent[1].body.t, 'pageview');
});

test('SPA : pushState declenche une pageview, chemin identique deduplique', function () {
  var env = makeEnv();
  env.win.history.pushState({}, '', '/page-2');
  assert.strictEqual(env.sent.length, 2);
  assert.strictEqual(env.sent[1].body.u, 'https://monsite.fr/page-2');
  env.win.history.pushState({}, '', '/page-2'); // double pushState
  assert.strictEqual(env.sent.length, 2);
  env.win.history.replaceState({}, '', '/page-3');
  assert.strictEqual(env.sent.length, 3);
});

test('data-spa="false" : pushState non instrumente', function () {
  var env = makeEnv({ attrs: { 'data-spa': 'false' } });
  env.win.history.pushState({}, '', '/page-2');
  assert.strictEqual(env.sent.length, 1);
});

test('data-hash="true" : fragment dans u + ecouteur hashchange', function () {
  var env = makeEnv({
    attrs: { 'data-hash': 'true' },
    location: { protocol: 'https:', host: 'monsite.fr', hostname: 'monsite.fr',
                pathname: '/', search: '', hash: '#/accueil' }
  });
  assert.strictEqual(env.sent[0].body.u, 'https://monsite.fr/#/accueil');
  assert.ok(env.winListeners.hashchange && env.winListeners.hashchange.length === 1);
  env.location.hash = '#/contact';
  env.winListeners.hashchange[0]();
  assert.strictEqual(env.sent[1].body.u, 'https://monsite.fr/#/contact');
});

test('data-dnt="respect" : GPC (navigator.globalPrivacyControl) coupe l\'envoi', function () {
  var env = makeEnv({ attrs: { 'data-dnt': 'respect' }, gpc: true });
  assert.strictEqual(env.sent.length, 0);
});

test('data-dnt="respect" : DNT=1 coupe l\'envoi', function () {
  var env = makeEnv({ attrs: { 'data-dnt': 'respect' }, dnt: true });
  assert.strictEqual(env.sent.length, 0);
});

test('sans data-dnt, DNT/GPC n\'empechent pas la collecte (opt-in editeur)', function () {
  var env = makeEnv({ gpc: true, dnt: true });
  assert.strictEqual(env.sent.length, 1);
});

test('data-exclude : prefixe de chemin ignore', function () {
  var env = makeEnv({
    attrs: { 'data-exclude': '/admin, /preview' },
    location: { protocol: 'https:', host: 'monsite.fr', hostname: 'monsite.fr',
                pathname: '/admin/stats', search: '', hash: '' }
  });
  assert.strictEqual(env.sent.length, 0);
});

test('localhost ignore par defaut, autorise avec data-dev="true"', function () {
  var local = { protocol: 'http:', host: 'localhost:8000', hostname: 'localhost',
                pathname: '/', search: '', hash: '' };
  var env = makeEnv({ location: local });
  assert.strictEqual(env.sent.length, 0);
  var envDev = makeEnv({ attrs: { 'data-dev': 'true' },
    location: { protocol: 'http:', host: 'localhost:8000', hostname: 'localhost',
                pathname: '/', search: '', hash: '' } });
  assert.strictEqual(envDev.sent.length, 1);
});

test('navigateur pilote (webdriver) : aucun envoi', function () {
  var env = makeEnv();
  env.win.navigator.webdriver = true;
  env.win.qm('bot_event');
  assert.strictEqual(env.sent.length, 1); // rien apres la pageview initiale
});

test('kill switch __qmDisable', function () {
  var env = makeEnv();
  env.win.__qmDisable = true;
  env.win.qm('ignore');
  assert.strictEqual(env.sent.length, 1);
});

test('repli XHR quand sendBeacon et fetch sont absents', function () {
  var env = makeEnv({ noBeacon: true });
  assert.strictEqual(env.sent.length, 0);
  assert.strictEqual(env.xhrSent.length, 1);
  assert.strictEqual(env.xhrSent[0].method, 'POST');
  assert.strictEqual(env.xhrSent[0].url, 'https://collect.example.fr/collect');
  assert.strictEqual(env.xhrSent[0].body.t, 'pageview');
});

test('lien sortant : evenement auto sur clic externe, rien en interne', function () {
  var env = makeEnv();
  var handler = env.docListeners.click[0];
  handler({ target: { tagName: 'A', href: 'https://ailleurs.fr/page?email=jean%40exemple.fr#x',
                      protocol: 'https:', host: 'ailleurs.fr', pathname: '/page', parentElement: null } });
  assert.strictEqual(env.sent.length, 2);
  assert.strictEqual(env.sent[1].body.n, 'Lien sortant');
  assert.deepStrictEqual(env.sent[1].body.p, { url: 'https://ailleurs.fr/page' });
  handler({ target: { tagName: 'A', href: 'https://monsite.fr/interne',
                      protocol: 'https:', host: 'monsite.fr', pathname: '/interne', parentElement: null } });
  assert.strictEqual(env.sent.length, 2);
});

/* -- Evenements declares dans le HTML -------------------------------------
 * Doublures d'elements : attributs dans l'ordre du balisage (el.attributes),
 * getAttribute, tagName en capitales comme en HTML, parentElement.
 */

function makeElement(tagName, attrs, parent) {
  attrs = attrs || {};
  return {
    tagName: tagName,
    parentElement: parent || null,
    attributes: Object.keys(attrs).map(function (k) { return { name: k, value: attrs[k] }; }),
    getAttribute: function (name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    }
  };
}

function clickOn(env, target) { env.docListeners.click[0]({ target: target }); }
function submitForm(env, form) { env.docListeners.submit[0]({ target: form }); }
function events(env) { return env.sent.filter(function (hit) { return hit.body.t === 'event'; }); }

test('declared button sends one event with its properties', function () {
  var env = makeEnv();
  var button = makeElement('BUTTON', { 'data-qm-event': 'Demander un devis',
    'data-qm-event-offre': 'pro', 'data-qm-event-page': 'tarifs', 'class': 'btn' });
  var icon = makeElement('SPAN', {}, button);
  clickOn(env, button);
  clickOn(env, icon);
  assert.strictEqual(events(env).length, 2, 'un clic = un evenement, enfant compris');
  events(env).forEach(function (hit) {
    assert.strictEqual(hit.body.n, 'Demander un devis');
    assert.deepStrictEqual(hit.body.p, { offre: 'pro', page: 'tarifs' });
  });
});

test('declared element without properties sends no p', function () {
  var env = makeEnv();
  clickOn(env, makeElement('DIV', { 'data-qm-event': 'Carte' }));
  assert.strictEqual(events(env)[0].body.n, 'Carte');
  assert.strictEqual(events(env)[0].body.p, undefined);
});

test('empty or blank declaration sends nothing', function () {
  var env = makeEnv();
  clickOn(env, makeElement('BUTTON', { 'data-qm-event': '' }));
  clickOn(env, makeElement('BUTTON', { 'data-qm-event': '   ' }));
  submitForm(env, makeElement('FORM', { 'data-qm-event': ' ' }));
  assert.strictEqual(events(env).length, 0);
});

test('declared outbound link sends only the declared event', function () {
  var env = makeEnv();
  var link = makeElement('A', { 'data-qm-event': 'Prendre rendez-vous' });
  link.href = 'https://agenda.example.com/rdv';
  link.protocol = 'https:'; link.host = 'agenda.example.com'; link.pathname = '/rdv';
  clickOn(env, link);
  assert.strictEqual(events(env).length, 1);
  assert.strictEqual(events(env)[0].body.n, 'Prendre rendez-vous');
});

test('declared download link sends only the declared event', function () {
  var env = makeEnv({ attrs: { 'data-downloads': 'true' } });
  var link = makeElement('A', { 'data-qm-event': 'Brochure' });
  link.href = 'https://monsite.fr/brochure.pdf';
  link.protocol = 'https:'; link.host = 'monsite.fr'; link.pathname = '/brochure.pdf';
  clickOn(env, link);
  assert.strictEqual(events(env).length, 1);
  assert.strictEqual(events(env)[0].body.n, 'Brochure');
});

test('click listener exists with data-outbound=false and still sends declared events', function () {
  var env = makeEnv({ attrs: { 'data-outbound': 'false' } });
  assert.strictEqual(env.docListeners.click.length, 1);
  var link = makeElement('A', {});
  link.href = 'https://ailleurs.fr/'; link.protocol = 'https:'; link.host = 'ailleurs.fr'; link.pathname = '/';
  clickOn(env, link);
  assert.strictEqual(events(env).length, 0, 'lien sortant toujours eteint');
  clickOn(env, makeElement('BUTTON', { 'data-qm-event': 'Inscription' }));
  assert.strictEqual(events(env).length, 1);
  assert.strictEqual(events(env)[0].body.n, 'Inscription');
});

test('nearest declared element wins', function () {
  var env = makeEnv();
  var card = makeElement('DIV', { 'data-qm-event': 'Carte', 'data-qm-event-zone': 'grille' });
  var button = makeElement('BUTTON', { 'data-qm-event': 'Bouton' }, card);
  clickOn(env, makeElement('SPAN', {}, button));
  assert.strictEqual(events(env).length, 1);
  assert.strictEqual(events(env)[0].body.n, 'Bouton');
  assert.strictEqual(events(env)[0].body.p, undefined, 'les proprietes du parent ne remontent pas');
});

test('nothing is sent when excluded (qm_ignore, data-exclude)', function () {
  var ignored = makeEnv({ cookies: { qm_ignore: '1' } });
  clickOn(ignored, makeElement('BUTTON', { 'data-qm-event': 'Inscription' }));
  submitForm(ignored, makeElement('FORM', { 'data-qm-event': 'Contact' }));
  assert.strictEqual(ignored.sent.length, 0);

  var excludedPath = makeEnv({
    attrs: { 'data-exclude': '/admin' },
    location: { protocol: 'https:', host: 'monsite.fr', hostname: 'monsite.fr',
                pathname: '/admin/reglages', search: '', hash: '' }
  });
  clickOn(excludedPath, makeElement('BUTTON', { 'data-qm-event': 'Inscription' }));
  submitForm(excludedPath, makeElement('FORM', { 'data-qm-event': 'Contact' }));
  assert.strictEqual(excludedPath.sent.length, 0);
});

test('event name is cut at 120 characters', function () {
  var env = makeEnv();
  clickOn(env, makeElement('BUTTON', { 'data-qm-event': new Array(201).join('x') }));
  assert.strictEqual(events(env)[0].body.n.length, 120);
});

test('event name is trimmed after the cut (the server refuses a trailing space)', function () {
  var env = makeEnv();
  clickOn(env, makeElement('BUTTON', { 'data-qm-event': '  ' + new Array(119).join('x') + '  suite' }));
  var name = events(env)[0].body.n;
  assert.strictEqual(name, new Array(119).join('x'));
  assert.strictEqual(name, name.trim());
});

test('form submit sends no field name nor value', function () {
  var env = makeEnv();
  var reads = [];
  // Proxies : tout accès est journalisé. Sur le formulaire, seules les deux
  // proprietes que le traceur lit pour un submit ; sur le champ, aucune.
  var FORM_READS = ['getAttribute', 'attributes'];
  var target = makeElement('FORM', { method: 'post', 'data-qm-event': 'Contact', 'data-qm-event-source': 'pied' });
  var form = new Proxy(target, { get: function (t, key) { reads.push(['form', String(key)]); return t[key]; } });
  var field = new Proxy(makeElement('INPUT', { name: 'email', type: 'email', value: 'jean@example.fr' }, form),
    { get: function (t, key) { reads.push(['field', String(key)]); return t[key]; } });
  target[0] = field; target.length = 1; target.elements = [field]; target.email = field;
  assert.strictEqual(env.docListeners.submit[0].capture, true, 'en capture sur le document');
  submitForm(env, form);
  assert.strictEqual(events(env).length, 1);
  var hit = events(env)[0];
  assert.strictEqual(hit.body.n, 'Contact');
  assert.deepStrictEqual(hit.body.p, { source: 'pied' });
  var body = JSON.stringify(hit.body);
  assert.strictEqual(body.indexOf('email'), -1);
  assert.strictEqual(body.indexOf('jean@example.fr'), -1);
  reads.forEach(function (read) {
    assert.ok(read[0] === 'form' && FORM_READS.indexOf(read[1]) !== -1, 'lecture interdite : ' + read.join('.'));
  });
});

test('form with method=get sends nothing', function () {
  var env = makeEnv();
  submitForm(env, makeElement('FORM', { method: 'get', 'data-qm-event': 'Recherche' }));
  submitForm(env, makeElement('FORM', { method: 'GET', 'data-qm-event': 'Recherche' }));
  assert.strictEqual(events(env).length, 0);
  submitForm(env, makeElement('FORM', { 'data-qm-event': 'Sans methode' }));
  assert.strictEqual(events(env).length, 1, 'sans attribut method, le formulaire compte');
});

test('click inside a declared form sends nothing', function () {
  var env = makeEnv();
  var form = makeElement('FORM', { 'data-qm-event': 'Contact' });
  clickOn(env, makeElement('INPUT', { name: 'email' }, form));
  clickOn(env, form);
  assert.strictEqual(events(env).length, 0);
});

test('click inside a declared form nested in a declared container sends nothing', function () {
  var env = makeEnv();
  var section = makeElement('SECTION', { 'data-qm-event': 'Section' });
  var form = makeElement('FORM', { 'data-qm-event': 'Contact' }, section);
  clickOn(env, makeElement('LABEL', {}, form));
  assert.strictEqual(events(env).length, 0);
});

test('declared button inside a declared form sends only the form event on submit', function () {
  var env = makeEnv();
  var form = makeElement('FORM', { method: 'post', 'data-qm-event': 'Contact' });
  var button = makeElement('BUTTON', { type: 'submit', 'data-qm-event': 'Bouton envoyer' }, form);
  clickOn(env, button);
  assert.strictEqual(events(env).length, 0, 'le clic n emet rien');
  submitForm(env, form);
  assert.strictEqual(events(env).length, 1);
  assert.strictEqual(events(env)[0].body.n, 'Contact');
});

test('undeclared form sends nothing', function () {
  var env = makeEnv();
  submitForm(env, makeElement('FORM', { method: 'post' }));
  assert.strictEqual(events(env).length, 0);
});

test('outbound or download link inside a declared form sends nothing', function () {
  var env = makeEnv({ attrs: { 'data-downloads': 'true' } });
  var form = makeElement('FORM', { 'data-qm-event': 'Contact' });
  var outbound = makeElement('A', {}, form);
  outbound.href = 'https://ailleurs.fr/'; outbound.protocol = 'https:'; outbound.host = 'ailleurs.fr'; outbound.pathname = '/';
  var download = makeElement('A', {}, form);
  download.href = 'https://monsite.fr/cgv.pdf'; download.protocol = 'https:'; download.host = 'monsite.fr'; download.pathname = '/cgv.pdf';
  clickOn(env, outbound);
  clickOn(env, download);
  assert.strictEqual(events(env).length, 0);
});

test('a field named getAttribute throws nothing and keeps the outbound link of an undeclared form', function () {
  var env = makeEnv();
  var form = makeElement('FORM', { method: 'post' });
  form.getAttribute = makeElement('INPUT', { name: 'getAttribute' }, form); // masquage DOM des champs nommés
  var link = makeElement('A', {}, form);
  link.href = 'https://ailleurs.fr/'; link.protocol = 'https:'; link.host = 'ailleurs.fr'; link.pathname = '/';
  clickOn(env, link);
  submitForm(env, form);
  assert.strictEqual(events(env).length, 1);
  assert.strictEqual(events(env)[0].body.n, 'Lien sortant');
});

test('a lowercase form tag (XHTML) still stops the click', function () {
  var env = makeEnv();
  var form = makeElement('form', { 'data-qm-event': 'Contact' });
  clickOn(env, makeElement('button', { 'data-qm-event': 'Bouton' }, form));
  assert.strictEqual(events(env).length, 0);
});

test('declared button inside an undeclared form sends on click', function () {
  var env = makeEnv();
  var form = makeElement('FORM', { method: 'post' });
  clickOn(env, makeElement('BUTTON', { 'data-qm-event': 'Bouton' }, form));
  assert.strictEqual(events(env).length, 1);
  assert.strictEqual(events(env)[0].body.n, 'Bouton');
});

// Telechargements et 404 sont opt-in : les activer par defaut ajouterait des
// evenements au quota de comptes dont le trafic n'a pas bouge.
test('telechargements : rien sans data-downloads', function () {
  var env = makeEnv();
  var handler = env.docListeners.click[0];
  handler({ target: { tagName: 'A', href: 'https://monsite.fr/guide.pdf',
                      protocol: 'https:', pathname: '/guide.pdf', host: 'monsite.fr', parentElement: null } });
  assert.strictEqual(env.sent.length, 1, 'seule la page vue initiale');
});

test('telechargements : evenement auto quand data-downloads="true"', function () {
  var env = makeEnv({ attrs: { 'data-downloads': 'true' } });
  var handler = env.docListeners.click[0];
  handler({ target: { tagName: 'A', href: 'https://monsite.fr/guide.pdf?token=abc',
                      protocol: 'https:', pathname: '/guide.pdf', host: 'monsite.fr', parentElement: null } });
  assert.strictEqual(env.sent.length, 2);
  assert.strictEqual(env.sent[1].body.n, 'Téléchargement');
  assert.deepStrictEqual(env.sent[1].body.p, { url: 'https://monsite.fr/guide.pdf' });
});

test('telechargement externe : un seul evenement, jamais deux', function () {
  var env = makeEnv({ attrs: { 'data-downloads': 'true' } });
  var handler = env.docListeners.click[0];
  handler({ target: { tagName: 'A', href: 'https://ailleurs.fr/doc.zip',
                      protocol: 'https:', pathname: '/doc.zip', host: 'ailleurs.fr', parentElement: null } });
  assert.strictEqual(env.sent.length, 2, 'un clic = un evenement, pas deux');
  assert.strictEqual(env.sent[1].body.n, 'Téléchargement');
});

test('telechargements : une page normale n\'est pas comptee comme telechargement', function () {
  var env = makeEnv({ attrs: { 'data-downloads': 'true' } });
  var handler = env.docListeners.click[0];
  handler({ target: { tagName: 'A', href: 'https://monsite.fr/tarifs',
                      protocol: 'https:', pathname: '/tarifs', host: 'monsite.fr', parentElement: null } });
  assert.strictEqual(env.sent.length, 1);
});

test('404 : rien sans data-404', function () {
  var env = makeEnv();
  assert.strictEqual(env.sent.length, 1);
  assert.strictEqual(env.sent[0].body.t, 'pageview');
});

test('404 : la page vue est conservee, l\'evenement s\'y ajoute', function () {
  var env = makeEnv({ attrs: { 'data-404': 'true' } });
  assert.strictEqual(env.sent.length, 2);
  assert.strictEqual(env.sent[0].body.t, 'pageview');
  assert.strictEqual(env.sent[1].body.n, '404');
});

test('data-site manquant : le script ne fait rien et ne plante pas', function () {
  var env = makeEnv({ attrs: { 'data-site': null } });
  assert.strictEqual(env.sent.length, 0);
});

/* -- Marqueur d'exclusion ------------------------------------------------
 * Le SEUL stockage que ce traceur ecrive, et il sert a NE PAS compter. Pose
 * par la personne elle-meme via ?qm_ignore=1, il ne contient aucun
 * identifiant et n'est jamais transmis. C'est ce qui le distingue d'un
 * cookie d'identification ou de tracabilite, et ce qui le rend exempte.
 */

test('?qm_ignore=1 : aucun hit, et le marqueur est pose des deux cotes', function () {
  var env = makeEnv({
    location: { protocol: 'https:', host: 'monsite.fr', hostname: 'monsite.fr',
                pathname: '/', search: '?qm_ignore=1', hash: '' }
  });
  assert.strictEqual(env.sent.length, 0, 'la visite qui pose le marqueur ne se compte pas elle-meme');
  assert.strictEqual(env.storage.qm_ignore, '1');
  assert.strictEqual(env.cookies.qm_ignore, '1');
});

test('marqueur deja pose en cookie : aucun hit', function () {
  var env = makeEnv({ cookies: { qm_ignore: '1' } });
  assert.strictEqual(env.sent.length, 0);
});

test('marqueur deja pose en localStorage : aucun hit', function () {
  var env = makeEnv({ storage: { qm_ignore: '1' } });
  assert.strictEqual(env.sent.length, 0);
});

test('?qm_ignore=0 : le marqueur est retire et la visite recompte', function () {
  var env = makeEnv({
    cookies: { qm_ignore: '1' }, storage: { qm_ignore: '1' },
    location: { protocol: 'https:', host: 'monsite.fr', hostname: 'monsite.fr',
                pathname: '/', search: '?qm_ignore=0', hash: '' }
  });
  assert.strictEqual(env.storage.qm_ignore, undefined);
  assert.strictEqual(env.cookies.qm_ignore, undefined);
  assert.strictEqual(env.sent.length, 1, 'qui revient sur sa decision est compte des cette visite');
});

test('le marqueur ne se confond pas avec un cookie voisin du site hote', function () {
  var env = makeEnv({ cookies: { autre_qm_ignore: '1', qm_ignore_bis: '1' } });
  assert.strictEqual(env.sent.length, 1, 'seul le nom exact vaut exclusion');
});

test('le marqueur n ecrase aucun cookie du site hote', function () {
  var env = makeEnv({
    cookies: { session: 'abc' },
    location: { protocol: 'https:', host: 'monsite.fr', hostname: 'monsite.fr',
                pathname: '/', search: '?qm_ignore=1', hash: '' }
  });
  assert.strictEqual(env.cookies.session, 'abc');
});

test('localStorage indisponible (mode prive) : le cookie suffit', function () {
  var env = makeEnv({ noStorage: true, cookies: { qm_ignore: '1' } });
  assert.strictEqual(env.sent.length, 0);
});

/* -- Continuite de visite -------------------------------------------------
 * Cookie `qm_visit`, valeur constante `1` : la MEME chez tout le monde. Il
 * n'identifie personne, il dit seulement qu'une visite est deja en cours sur
 * ce navigateur. Sans lui, une empreinte qui change EN COURS DE VISITE (4G
 * puis wifi) fait compter la meme personne deux fois le meme jour.
 *
 * Ce que ces tests gardent : la valeur ne varie pas, l'expiration glisse a
 * chaque hit, `c` dit l'etat AU MOMENT du hit et non apres, et rien n'est
 * jamais ecrit chez une personne qui s'est exclue.
 */

function visitWrites(env) {
  return env.cookieWrites.filter(function (raw) { return raw.indexOf('qm_visit=') === 0; });
}

test('premier hit : pas de `c`, et le cookie de visite est pose', function () {
  var env = makeEnv();
  assert.strictEqual(env.sent[0].body.c, undefined, 'aucune visite en cours au moment du hit');
  assert.strictEqual(env.cookies.qm_visit, '1');
});

test('visite deja en cours : `c` vaut 1', function () {
  var env = makeEnv({ cookies: { qm_visit: '1' } });
  assert.strictEqual(env.sent[0].body.c, 1);
});

test('`c` dit l etat AU MOMENT du hit, pas apres le rafraichissement', function () {
  var env = makeEnv();
  env.win.history.pushState({}, '', '/page-2');
  assert.strictEqual(env.sent[0].body.c, undefined, 'premier hit : rien n etait pose');
  assert.strictEqual(env.sent[1].body.c, 1, 'le hit suivant voit le cookie pose par le premier');
});

test('expiration glissante : chaque hit repousse les 10 minutes', function () {
  var env = makeEnv();
  env.win.qm('inscription');
  var writes = visitWrites(env);
  assert.strictEqual(writes.length, 2, 'un rafraichissement par hit, evenements compris');
  writes.forEach(function (raw) {
    assert.ok(/(^|;)max-age=600(;|$)/.test(raw), 'dix minutes : ' + raw);
    assert.ok(/;path=\/(;|$)/.test(raw), 'tout le site : ' + raw);
    assert.ok(/;samesite=lax/.test(raw), raw);
    assert.ok(/;secure/.test(raw), 'page en https : ' + raw);
  });
});

test('en http, le cookie de visite n est pas secure (il serait rejete)', function () {
  var env = makeEnv({
    attrs: { 'data-dev': 'true' },
    location: { protocol: 'http:', host: 'localhost:8000', hostname: 'localhost',
                pathname: '/', search: '', hash: '' }
  });
  assert.strictEqual(visitWrites(env).length, 1);
  assert.strictEqual(visitWrites(env)[0].indexOf(';secure'), -1);
});

test('personne exclue : on n ecrit RIEN chez qui a refuse', function () {
  var env = makeEnv({ cookies: { qm_ignore: '1' } });
  assert.strictEqual(env.sent.length, 0);
  assert.strictEqual(env.cookies.qm_visit, undefined);
  assert.deepStrictEqual(env.cookieWrites, []);
});

test('?qm_ignore=1 : le refus se pose, la visite non', function () {
  var env = makeEnv({
    location: { protocol: 'https:', host: 'monsite.fr', hostname: 'monsite.fr',
                pathname: '/', search: '?qm_ignore=1', hash: '' }
  });
  assert.strictEqual(env.cookies.qm_ignore, '1');
  assert.strictEqual(env.cookies.qm_visit, undefined, 'la visite qui pose le refus n ouvre pas de visite');
});

test('aucun hit emis : aucun cookie de visite', function () {
  var local = makeEnv({ location: { protocol: 'http:', host: 'localhost:8000',
    hostname: 'localhost', pathname: '/', search: '', hash: '' } });
  assert.strictEqual(local.cookies.qm_visit, undefined, 'localhost n est pas mesure');

  var dnt = makeEnv({ attrs: { 'data-dnt': 'respect' }, dnt: true });
  assert.strictEqual(dnt.cookies.qm_visit, undefined, 'DNT respecte : rien envoye, rien ecrit');
});

test('valeur constante : rien qui distingue un navigateur d un autre', function () {
  assert.strictEqual(makeEnv().cookies.qm_visit, '1');
  assert.strictEqual(makeEnv().cookies.qm_visit, '1');
});

test('le cookie de visite n ecrase aucun cookie du site hote', function () {
  var env = makeEnv({ cookies: { session: 'abc' } });
  assert.strictEqual(env.cookies.session, 'abc');
  assert.strictEqual(env.cookies.qm_visit, '1');
});

test('le cookie de visite ne se confond pas avec un cookie voisin', function () {
  var env = makeEnv({ cookies: { autre_qm_visit: '1', qm_visit_bis: '1' } });
  assert.strictEqual(env.sent[0].body.c, undefined, 'seul le nom exact vaut visite en cours');
});

/* -- Preuve de rendu ------------------------------------------------------ */

var PROOF = '1800000000.0123456789abcdef.0123456789abcdef0123456789abcdef';

test('data-proof sends one confirm reduced to k, t, u, pr', function () {
  var env = makeEnv({ attrs: { 'data-proof': PROOF } });
  var confirms = env.sent.filter(function (hit) { return hit.body.t === 'confirm'; });
  assert.strictEqual(confirms.length, 1);
  assert.deepStrictEqual(Object.keys(confirms[0].body).sort(), ['k', 'pr', 't', 'u']);
  assert.strictEqual(confirms[0].body.pr, PROOF);
  assert.strictEqual(confirms[0].body.u, 'https://monsite.fr/');
  assert.strictEqual(confirms[0].url, 'https://collect.example.fr/collect');
  // Sans data-mode, la page vue part aussi, comme avant.
  assert.strictEqual(env.sent.filter(function (hit) { return hit.body.t === 'pageview'; }).length, 1);
});

test('confirm mode sends no pageview nor event and writes no cookie', function () {
  var env = makeEnv({ attrs: { 'data-proof': PROOF, 'data-mode': 'confirm', 'data-404': 'true' }, queue: [['achat']] });
  assert.deepStrictEqual(env.sent.map(function (hit) { return hit.body.t; }), ['confirm']);
  assert.deepStrictEqual(env.cookieWrites, []);
  assert.deepStrictEqual(env.storage, {});
  assert.strictEqual(env.docListeners.click, undefined, 'aucun ecouteur de clic');
  assert.strictEqual(env.winListeners.popstate, undefined, 'aucun crochet d historique');
});

test('without data-proof nothing changes', function () {
  var env = makeEnv();
  assert.deepStrictEqual(env.sent.map(function (hit) { return hit.body.t; }), ['pageview']);
  assert.strictEqual(env.sent[0].body.pr, undefined);
});

test('qm_ignore, webdriver and respected DNT send no confirm', function () {
  var attrs = function () { return { 'data-proof': PROOF, 'data-mode': 'confirm' }; };
  assert.strictEqual(makeEnv({ attrs: attrs(), cookies: { qm_ignore: '1' } }).sent.length, 0);
  assert.strictEqual(makeEnv({ attrs: attrs(), webdriver: true }).sent.length, 0);
  var dnt = attrs();
  dnt['data-dnt'] = 'respect';
  assert.strictEqual(makeEnv({ attrs: dnt, dnt: true }).sent.length, 0);
});

test('one confirm per document load, even after pushState', function () {
  var env = makeEnv({ attrs: { 'data-proof': PROOF } });
  env.win.history.pushState({}, '', '/autre');
  env.win.history.pushState({}, '', '/encore');
  assert.strictEqual(env.sent.filter(function (hit) { return hit.body.t === 'confirm'; }).length, 1);
  assert.strictEqual(env.sent.filter(function (hit) { return hit.body.t === 'pageview'; }).length, 3);
});

function types(env) { return env.sent.map(function (hit) { return hit.body.t; }); }

test('proof tag then regular tag: confirm, pageview and qm() all survive', function () {
  var env = makeEnv({ attrs: { 'data-proof': PROOF, 'data-mode': 'confirm' } });
  env.runTag({});
  assert.deepStrictEqual(types(env), ['confirm', 'pageview']);
  assert.strictEqual(typeof env.win.qm, 'function');
  assert.ok(env.docListeners.click, 'liens sortants et evenements declares');
});

test('regular tag then proof tag: the confirm still leaves', function () {
  var env = makeEnv();
  env.runTag({ 'data-proof': PROOF, 'data-mode': 'confirm' });
  assert.deepStrictEqual(types(env), ['pageview', 'confirm']);
});

test('a second regular tag in the same window still sends nothing', function () {
  var env = makeEnv();
  env.runTag({});
  assert.deepStrictEqual(types(env), ['pageview']);
});

test('two tokens on one page each confirm once, a repeated token once only', function () {
  var other = PROOF.replace('0123456789abcdef.', 'fedcba9876543210.');
  var env = makeEnv({ attrs: { 'data-proof': PROOF, 'data-mode': 'confirm' } });
  env.runTag({ 'data-proof': other, 'data-mode': 'confirm' });
  env.runTag({ 'data-proof': PROOF, 'data-mode': 'confirm' });
  assert.deepStrictEqual(env.sent.map(function (hit) { return hit.body.pr; }), [PROOF, other]);
});

test('a proof tag injected after a soft navigation confirms its own token', function () {
  var next = PROOF.replace('1800000000.', '1800000060.');
  var env = makeEnv({ attrs: { 'data-proof': PROOF } });
  env.win.history.pushState({}, '', '/suite');   // Turbo, wire:navigate, htmx boost
  env.runTag({ 'data-proof': next });
  var confirms = env.sent.filter(function (hit) { return hit.body.t === 'confirm'; });
  assert.deepStrictEqual(confirms.map(function (hit) { return hit.body.pr; }), [PROOF, next]);
  assert.strictEqual(confirms[1].body.u, 'https://monsite.fr/suite');
});

test('prerendering defers the confirm until activation', function () {
  var env = makeEnv({ prerendering: true, attrs: { 'data-proof': PROOF, 'data-mode': 'confirm' } });
  assert.strictEqual(env.sent.length, 0);
  env.docListeners.prerenderingchange.forEach(function (fn) { fn(); });
  assert.deepStrictEqual(types(env), ['confirm']);
});

/* -- Poids servi --------------------------------------------------------- */

// Promesse publique : « moins de 4 Ko ». Mesurée sur la copie SERVIE, celle
// que télécharge le visiteur, et non sur la source commentée.
test('la copie servie pese moins de 4 000 octets gzip', function () {
  var weight = zlib.gzipSync(Buffer.from(SERVED_TEXT, 'utf8'), { level: 9 }).length;
  assert.ok(weight < 4000, 'copie servie : ' + weight + ' octets gzip');
});

test('la copie servie garde son en-tete de licence et perd les commentaires de bloc', function () {
  assert.strictEqual(SERVED_TEXT.indexOf('/*!'), 0);
  assert.strictEqual(SERVED_TEXT.indexOf('/* --'), -1);
});

/* -- Exécution : chaque test sur la source, puis sur la copie servie ------ */

var passed = 0;
[['source', SOURCE_TEXT], ['copie servie', SERVED_TEXT]].forEach(function (variant) {
  SOURCE = variant[1];
  console.log('\n' + variant[0]);
  tests.forEach(function (t) {
    t.fn();
    passed++;
    console.log('  ok - ' + t.label);
  });
});

console.log('\n' + passed + ' tests OK');
