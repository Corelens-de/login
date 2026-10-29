// Konfiguration der Login-Seite des Firmengehirns.
//
// HIER STEHEN KEINE GEHEIMNISSE UND DÜRFEN NIE WELCHE STEHEN.
// Beide Werte sind öffentlich: Jeder Browser, der die Seite öffnet, bekommt sie.
// Sie öffnen nur, was die Datenbankregeln (RLS) ohnehin erlauben.
//
// Zwei Platzhalter unten ersetzen (die spitzen Klammern kommen mit weg):
//   1. PROJEKT-REF      die Projekt-Kennung aus Supabase (20 Kleinbuchstaben,
//                       steht in der Adresse des Dashboards). Dieselbe Kennung
//                       kommt auch in index.html in die Zeile Content-Security-Policy.
//   2. PUBLISHABLE-KEY  der öffentliche Schlüssel, beginnt mit sb_publishable_
//
// NIE den geheimen Schlüssel eintragen (beginnt mit sb_secret_, früher service_role).
// Die Seite erkennt das und sperrt sich dann selbst.

window.FIRMENGEHIRN_KONFIG = Object.freeze({
  projektUrl: 'https://zuujyqcuxnllrsiwppjr.supabase.co',
  publishableKey: 'sb_publishable_hTlnKygGvR7375aRC0Z5Ew_B0GXKAYs',
})
