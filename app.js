// Firmengehirn Corelens: Login- und Zustimmungsseite
// Stand 29.10.2026. Entwurf, noch nicht gegen ein echtes Supabase-Projekt getestet.
//
// Ablauf:
//  1. Supabase schickt die Person hierher, mit ?authorization_id=... in der Adresse.
//  2. Ist niemand angemeldet: Mailadresse, dann der Code aus der Mail.
//  3. Details der Anfrage zeigen: Programm, Ziel (groß), Berechtigungen, Konto.
//  4. Erlauben oder Ablehnen.
//  5. Weiterleiten, nur zur Adresse aus der Antwort von Supabase.
//
// Regeln: keine Geheimnisse, keine Ausgaben in der Konsole, kein innerHTML.
// Texte kommen nur über textContent auf die Seite.

(function () {
  'use strict'

  // Nicht in fremde Seiten einbetten lassen (Schutz gegen untergeschobene Klicks).
  // GitHub Pages kann dafür keinen Sicherheitskopf setzen, darum hier im Skript:
  // In einem Rahmen bleibt die Seite leer.
  if (window.top !== window.self) return

  const SPEICHER_SCHLUESSEL = 'firmengehirn-login'
  const ERWARTETE_ZIELE = ['claude.ai']
  const LOKALE_ZIELE = ['localhost', '127.0.0.1', '[::1]']
  const WARTEZEIT_NEUER_CODE = 60 // Sekunden, wie das Standardlimit von Supabase
  const ALLGEMEINER_FEHLER = 'Das hat nicht geklappt. Bitte in Claude neu verbinden.'
  const ANFRAGE_UNGUELTIG = 'Diese Anfrage ist abgelaufen oder ungültig. Bitte in Claude neu verbinden.'

  const RECHTE_TEXTE = {
    openid: 'Anmeldung bestätigen',
    email: 'deine Mailadresse',
    profile: 'dein Name und Profil',
    phone: 'deine Telefonnummer',
  }

  const ANSICHTEN = [
    'ansicht-laden',
    'ansicht-ohne-anfrage',
    'ansicht-nicht-eingerichtet',
    'ansicht-gesperrt',
    'ansicht-mail',
    'ansicht-code',
    'ansicht-zustimmung',
    'ansicht-weiter',
    'ansicht-fehler',
  ]

  const el = (id) => document.getElementById(id)

  let sb = null
  let anfrageId = null
  let aktuelleMail = ''
  let aktuelleAnfrage = null
  let wartenBis = 0
  let uhr = null

  // ---------------------------------------------------------------- Anzeige

  function zeige(id) {
    for (const a of ANSICHTEN) el(a).hidden = a !== id
    meldung('')
  }

  function meldung(text) {
    const m = el('meldung')
    m.textContent = text || ''
    m.hidden = !text
  }

  function fehler(text) {
    el('fehler-text').textContent = text || ALLGEMEINER_FEHLER
    zeige('ansicht-fehler')
    el('abmelden').hidden = true
  }

  function sperren(ids, an) {
    for (const id of ids) el(id).disabled = an
  }

  function warte(ms) {
    return new Promise((fertig) => setTimeout(fertig, ms))
  }

  // ----------------------------------------------------------- Konfiguration

  // Liefert 'ok', 'fehlt' (Platzhalter oder falsches Format) oder 'geheim'.
  function konfigPruefen(k) {
    if (!k || typeof k.projektUrl !== 'string' || typeof k.publishableKey !== 'string') return 'fehlt'
    const schluessel = k.publishableKey.trim()
    if (istGeheimerSchluessel(schluessel)) return 'geheim'
    if (k.projektUrl.includes('<') || schluessel.includes('<')) return 'fehlt'
    if (!istOeffentlicherSchluessel(schluessel)) return 'fehlt'
    let u
    try {
      u = new URL(k.projektUrl)
    } catch (_) {
      return 'fehlt'
    }
    if (u.protocol !== 'https:' || u.pathname !== '/' || u.search || u.hash) return 'fehlt'
    return 'ok'
  }

  // Alte Schlüssel sind JWTs: Teil 2 enthält die Rolle (anon oder service_role).
  function jwtRolle(s) {
    const teile = s.split('.')
    if (teile.length !== 3) return null
    try {
      const daten = JSON.parse(atob(teile[1].replace(/-/g, '+').replace(/_/g, '/')))
      return typeof daten.role === 'string' ? daten.role : null
    } catch (_) {
      return null
    }
  }

  function istGeheimerSchluessel(s) {
    if (s.startsWith('sb_secret_')) return true
    const rolle = jwtRolle(s)
    return rolle !== null && rolle !== 'anon'
  }

  function istOeffentlicherSchluessel(s) {
    return s.startsWith('sb_publishable_') || jwtRolle(s) === 'anon'
  }

  // ------------------------------------------------------------- Hilfen

  function istLokal(host) {
    return LOKALE_ZIELE.includes(host)
  }

  function istLoginFehler(e) {
    if (!e) return false
    if (e.name === 'AuthSessionMissingError') return true
    if (e.status === 401) return true
    return e.status === 403 && (e.code === 'bad_jwt' || e.code === 'session_not_found')
  }

  // Meldet die Seite nur in diesem Tab ab (scope 'local'). Die Sitzung, die Claude
  // nach dem Erlauben bekommt, ist eine eigene und bleibt bestehen.
  async function lokalAbmelden() {
    if (sb) {
      try {
        await Promise.race([sb.auth.signOut({ scope: 'local' }), warte(3000)])
      } catch (_) {
        // egal, unten wird der Speicher ohnehin geleert
      }
    }
    try {
      window.sessionStorage.clear()
    } catch (_) {
      // kein Speicher verfügbar, nichts zu tun
    }
    el('abmelden').hidden = true
  }

  // --------------------------------------------------------------- Login

  function zeigeMail() {
    zeige('ansicht-mail')
    el('abmelden').hidden = true
    sperren(['mail', 'knopf-mail'], false)
    el('mail').focus()
  }

  function zeigeCode() {
    el('code-mail').textContent = aktuelleMail
    el('code').value = ''
    zeige('ansicht-code')
    sperren(['code', 'knopf-code', 'andere-adresse'], false)
    el('code').focus()
  }

  // Fragt den Code an. Die Antwort ist immer gleich, egal ob die Adresse bekannt
  // ist oder ein Fehler kam. So verrät die Seite nicht, wer freigeschaltet ist.
  async function codeAnfordern(mail) {
    wartenBis = Date.now() + WARTEZEIT_NEUER_CODE * 1000
    starteUhr()
    try {
      await sb.auth.signInWithOtp({ email: mail, options: { shouldCreateUser: false } })
    } catch (_) {
      // bewusst still
    }
  }

  function starteUhr() {
    if (uhr) clearInterval(uhr)
    const knopf = el('neu-anfordern')
    const tick = () => {
      const rest = Math.ceil((wartenBis - Date.now()) / 1000)
      if (rest > 0) {
        knopf.disabled = true
        knopf.textContent = 'Neuen Code anfordern (in ' + rest + ' s)'
      } else {
        knopf.disabled = false
        knopf.textContent = 'Neuen Code anfordern'
        clearInterval(uhr)
        uhr = null
      }
    }
    tick()
    uhr = setInterval(tick, 1000)
  }

  async function beiMail(ereignis) {
    ereignis.preventDefault()
    const mail = el('mail').value.trim()
    if (!mail || !mail.includes('@')) {
      meldung('Bitte eine Mailadresse eingeben.')
      return
    }
    if (Date.now() < wartenBis && mail === aktuelleMail) {
      zeigeCode()
      return
    }
    sperren(['mail', 'knopf-mail'], true)
    aktuelleMail = mail
    await codeAnfordern(mail)
    zeigeCode()
  }

  async function beiCode(ereignis) {
    ereignis.preventDefault()
    const code = el('code').value.replace(/\s+/g, '')
    // Wie lang der Code ist, stellt Supabase ein (Email OTP Length, 6 bis 10 Ziffern).
    if (!/^[0-9]{6,10}$/.test(code)) {
      meldung('Bitte alle Ziffern aus der Mail eingeben.')
      return
    }
    sperren(['code', 'knopf-code', 'andere-adresse'], true)
    let ergebnis = null
    try {
      ergebnis = await sb.auth.verifyOtp({ email: aktuelleMail, token: code, type: 'email' })
    } catch (_) {
      ergebnis = null
    }
    if (!ergebnis || ergebnis.error || !ergebnis.data || !ergebnis.data.session) {
      sperren(['code', 'knopf-code', 'andere-adresse'], false)
      el('code').value = ''
      el('code').focus()
      meldung('Der Code stimmt nicht oder ist abgelaufen. Bitte neu anfordern.')
      return
    }
    el('code').value = ''
    await ladeAnfrage()
  }

  async function beiNeuAnfordern() {
    if (!aktuelleMail || Date.now() < wartenBis) return
    await codeAnfordern(aktuelleMail)
    meldung('Neuer Code ist angefordert.')
  }

  function beiAndereAdresse() {
    el('mail').value = ''
    zeigeMail()
  }

  async function beiAbmelden() {
    await lokalAbmelden()
    zeigeMail()
  }

  // ---------------------------------------------------------- Zustimmung

  async function ladeAnfrage() {
    zeige('ansicht-laden')
    let ergebnis = null
    try {
      ergebnis = await sb.auth.oauth.getAuthorizationDetails(anfrageId)
    } catch (_) {
      ergebnis = null
    }
    if (!ergebnis) {
      fehler(ALLGEMEINER_FEHLER)
      return
    }
    const { data, error } = ergebnis
    if (error) {
      if (istLoginFehler(error)) {
        await lokalAbmelden()
        zeigeMail()
        return
      }
      fehler(ANFRAGE_UNGUELTIG)
      return
    }
    if (!data || typeof data !== 'object') {
      fehler(ALLGEMEINER_FEHLER)
      return
    }
    // Ohne authorization_id in der Antwort hat die Person schon früher zugestimmt.
    // Dann liefert Supabase direkt die Rücksprungadresse.
    if (!('authorization_id' in data)) {
      await weiterleiten(data.redirect_url, null)
      return
    }
    zeigeZustimmung(data)
  }

  function zeigeZustimmung(d) {
    let ziel
    try {
      ziel = new URL(d.redirect_uri)
    } catch (_) {
      fehler(ALLGEMEINER_FEHLER)
      return
    }
    aktuelleAnfrage = d
    const host = ziel.hostname
    const lokal = istLokal(host)

    el('z-programm').textContent = d.client && d.client.name ? d.client.name : 'Unbekanntes Programm'
    el('z-ziel').textContent = host
    el('z-ziel-voll').textContent = ziel.origin + ziel.pathname

    const liste = el('z-rechte')
    liste.replaceChildren()
    const rechte = typeof d.scope === 'string' ? d.scope.split(' ').filter(Boolean) : []
    if (rechte.length === 0) rechte.push('email')
    for (const r of rechte) {
      const li = document.createElement('li')
      li.textContent = RECHTE_TEXTE[r] ? RECHTE_TEXTE[r] + ' (' + r + ')' : r
      liste.appendChild(li)
    }

    el('z-konto').textContent = d.user && d.user.email ? d.user.email : aktuelleMail || 'unbekannt'
    el('warnung-lokal').hidden = !lokal
    el('warnung-unbekannt').hidden = lokal || ERWARTETE_ZIELE.includes(host)

    zeige('ansicht-zustimmung')
    sperren(['erlauben', 'ablehnen'], false)
    el('abmelden').hidden = false
  }

  async function entscheiden(erlauben) {
    if (!aktuelleAnfrage) return
    sperren(['erlauben', 'ablehnen'], true)
    el('abmelden').hidden = true
    // skipBrowserRedirect: Sonst leitet supabase-js selbst weiter. Wir prüfen die
    // Adresse vorher und leiten dann selbst weiter.
    let ergebnis = null
    try {
      ergebnis = erlauben
        ? await sb.auth.oauth.approveAuthorization(anfrageId, { skipBrowserRedirect: true })
        : await sb.auth.oauth.denyAuthorization(anfrageId, { skipBrowserRedirect: true })
    } catch (_) {
      ergebnis = null
    }
    if (!ergebnis || ergebnis.error || !ergebnis.data || !ergebnis.data.redirect_url) {
      fehler(ergebnis && ergebnis.error && !istLoginFehler(ergebnis.error) ? ANFRAGE_UNGUELTIG : ALLGEMEINER_FEHLER)
      return
    }
    await weiterleiten(ergebnis.data.redirect_url, aktuelleAnfrage.redirect_uri)
  }

  // Leitet nur zu der Adresse weiter, die Supabase geliefert hat. Nie zu einer
  // Adresse aus der Seitenadresse oder einer Eingabe.
  async function weiterleiten(adresse, erwartet) {
    let u
    try {
      u = new URL(adresse)
    } catch (_) {
      fehler(ALLGEMEINER_FEHLER)
      return
    }
    const lokal = istLokal(u.hostname)
    if (!(u.protocol === 'https:' || (u.protocol === 'http:' && lokal))) {
      fehler(ALLGEMEINER_FEHLER)
      return
    }
    // Automatische Weiterleitung (frühere Zustimmung, nichts wurde angezeigt):
    // nur zu claude.ai oder zum eigenen Rechner. Ein anderes Ziel hat die Person
    // nie gesehen, darum hier nicht stumm weiterleiten.
    if (!erwartet && !(lokal || ERWARTETE_ZIELE.includes(u.hostname))) {
      fehler(ALLGEMEINER_FEHLER)
      return
    }
    // Das Ziel muss genau das sein, was vorher angezeigt wurde.
    if (erwartet) {
      let e
      try {
        e = new URL(erwartet)
      } catch (_) {
        fehler(ALLGEMEINER_FEHLER)
        return
      }
      if (u.origin !== e.origin || u.pathname !== e.pathname) {
        fehler(ALLGEMEINER_FEHLER)
        return
      }
    }
    el('weiter-ziel').textContent = u.hostname
    zeige('ansicht-weiter')
    await lokalAbmelden()
    window.location.assign(u.href)
  }

  // --------------------------------------------------------------- Start

  async function start() {
    zeige('ansicht-laden')

    const zustand = konfigPruefen(window.FIRMENGEHIRN_KONFIG)
    if (zustand === 'geheim') {
      zeige('ansicht-gesperrt')
      return
    }
    if (zustand !== 'ok') {
      zeige('ansicht-nicht-eingerichtet')
      return
    }

    const id = new URLSearchParams(window.location.search).get('authorization_id')
    if (!id || !/^[A-Za-z0-9_-]{8,128}$/.test(id)) {
      zeige('ansicht-ohne-anfrage')
      return
    }
    anfrageId = id

    if (!window.supabase || typeof window.supabase.createClient !== 'function') {
      fehler('Die Seite konnte nicht vollständig laden. Bitte neu laden.')
      return
    }

    const k = window.FIRMENGEHIRN_KONFIG
    try {
      sb = window.supabase.createClient(k.projektUrl, k.publishableKey.trim(), {
        auth: {
          storage: window.sessionStorage, // Anmeldung gilt nur in diesem Tab
          storageKey: SPEICHER_SCHLUESSEL,
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: false, // keine Logins über Links
        },
      })
    } catch (_) {
      fehler(ALLGEMEINER_FEHLER)
      return
    }

    el('form-mail').addEventListener('submit', beiMail)
    el('form-code').addEventListener('submit', beiCode)
    el('neu-anfordern').addEventListener('click', beiNeuAnfordern)
    el('andere-adresse').addEventListener('click', beiAndereAdresse)
    el('abmelden').addEventListener('click', beiAbmelden)
    el('erlauben').addEventListener('click', () => entscheiden(true))
    el('ablehnen').addEventListener('click', () => entscheiden(false))

    let sitzung = null
    try {
      const { data } = await sb.auth.getSession()
      sitzung = data && data.session
    } catch (_) {
      sitzung = null
    }
    if (!sitzung) {
      zeigeMail()
      return
    }
    aktuelleMail = (sitzung.user && sitzung.user.email) || ''
    await ladeAnfrage()
  }

  start().catch(() => fehler(ALLGEMEINER_FEHLER))
})()
