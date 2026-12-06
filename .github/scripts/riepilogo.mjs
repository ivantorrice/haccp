// Riepilogo coperti: a pranzo (12:30) nei giorni con turno pranzo, e alle 20 nei giorni con turno cena.
// I turni seguono quelli impostati nell'app (Prenotazioni > Orari di apertura).
import admin from "firebase-admin";
import {fileURLToPath} from "node:url";

const TZ = "Europe/Rome";

const TDEF = {0: ["Pranzo", "Cena"]};
export function turniDi(data, wd){
  const get = (k, d) => { try { const v = data[k]; return v ? JSON.parse(v) : d; } catch(e){ return d; } };
  const closed = get("haccp-closed-v1", [2]);
  if (Array.isArray(closed) && closed.includes(wd)) return [];
  const m = (get("haccp-turni-v1", {}) || {})[wd];
  return Array.isArray(m) && m.length ? m : (TDEF[wd] || ["Cena"]);
}

export function riepilogo(data, date, turno){
  const get = (k, d) => { try { const v = data[k]; return v ? JSON.parse(v) : d; } catch(e){ return d; } };
  const CLOSED = get("haccp-closed-v1", [2]), XCL = get("haccp-closedx-v1", []), OPN = get("haccp-openx-v1", []);
  const wd = new Date(date + "T12:00:00Z").getUTCDay();
  if (!OPN.includes(date) && (CLOSED.includes(wd) || XCL.includes(date))) return null;
  const lim = Number(get("haccp-prenlim-v1", 54)) > 0 ? Number(get("haccp-prenlim-v1", 54)) : 54;
  if (!turno) turno = wd === 0 ? "Pranzo" : "Cena";
  if (!turniDi(data, wd).includes(turno)) return null;
  const isP = b => String(b.t || "") < "17:00";
  const list = get("haccp-pren-v1", []).filter(b => b && !b.x && b.st !== "ann" && !(b.ev && b.es === "prev") && b.d === date && (turno === "Pranzo" ? isP(b) : !isP(b)));
  const tot = list.reduce((a, b) => a + (Number(b.p) || 0), 0), by = {};
  list.forEach(b => { const h = String(b.t || "").slice(0, 2); by[h] = (by[h] || 0) + (Number(b.p) || 0); });
  const fasce = Object.keys(by).sort().map(h => h + ":00 " + by[h]).join(" · ");
  const quando = turno === "Pranzo" ? "A pranzo" : "Stasera";
  const body = list.length
    ? `${quando} ${tot} coperti · ${list.length} ${list.length === 1 ? "prenotazione" : "prenotazioni"} · ` + (tot > lim ? `${tot - lim} oltre il limite` : `${lim - tot} liberi`) + (fasce ? ` (${fasce})` : "")
    : `${quando} nessuna prenotazione.`;
  return {wd, body};
}

async function main(){
  admin.initializeApp({credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SA))});
  const db = admin.firestore();
  const s = new Date().toLocaleString("sv-SE", {timeZone: TZ}), date = s.slice(0, 10), mins = +s.slice(11, 13) * 60 + +s.slice(14, 16);
  const wd = new Date(date + "T12:00:00Z").getUTCDay(), force = process.env.FORCE === "true";
  console.log("Ora a Roma:", s, force ? "(prova forzata)" : "");
  const turno = mins < 17 * 60 ? "Pranzo" : "Cena";
  const ok = turno === "Pranzo" ? (mins >= 12 * 60 + 30 && mins < 15 * 60) : (mins >= 20 * 60 && mins < 22 * 60);
  if (!force && !ok){ console.log("Non è l'ora del riepilogo, esco."); return; }
  const chiave = date + "-" + turno;
  const devs = await db.collectionGroup("devices").get();
  const byKitchen = {};
  devs.forEach(d => { const code = d.ref.parent.parent && d.ref.parent.parent.id; if (code) (byKitchen[code] = byKitchen[code] || []).push(d); });
  for (const code of Object.keys(byKitchen)){
    const metaRef = db.doc(`kitchens/${code}/meta/riepilogo`), meta = await metaRef.get();
    if (!force && meta.exists && (meta.data().key === chiave || (!meta.data().key && turno === "Cena" && meta.data().date === date))){ console.log("Già inviato oggi."); continue; }
    const data = {}; (await db.collection(`kitchens/${code}/data`).get()).forEach(d => { data[d.id] = d.data().v; });
    const r = riepilogo(data, date, turno);
    if (!r){ console.log("Turno chiuso: nessuna notifica."); continue; }
    let sent = 0;
    for (const d of byKitchen[code]){
      try { await admin.messaging().send({token: d.data().token, data: {title: "Prenotazioni", body: r.body, tag: "riep-" + chiave}, webpush: {headers: {Urgency: "high", TTL: "3600"}}}); sent++; }
      catch(e){ console.log("Errore invio:", e.code || e.message); if (/registration-token-not-registered|invalid-argument|invalid-registration/.test(e.code || "")) await d.ref.delete(); }
    }
    console.log("Notifiche inviate:", sent, "-", r.body);
    if (!force) await metaRef.set({date, key: chiave, sent});
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch(e => { console.error(e); process.exit(1); });
