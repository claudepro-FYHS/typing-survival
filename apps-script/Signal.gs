/* =====================================================================
 *  Typing games room signaling 开房配对 (one deployment serves 钢弹, 数码怪兽 and 打字求生)
 *
 *  The school network blocks the public PeerJS service, so rooms are matched here instead.
 *  This only passes the WebRTC connection details (SDP) between a room's host and the players
 *  who join; after that the game data goes directly between the browsers (lib/fynet.js).
 *  Script cache only: no spreadsheet, nothing is kept for more than 10 minutes.
 *  The same file is in every typing game repo (tests run it); it is deployed once from typing-game.
 *
 *  Actions (POST text/plain JSON {a, room, ...}):
 *    host   {room, key, since}  register / keep the room, get join requests newer than `since`
 *    join   {room, cid, sdp}    a player's offer for the room
 *    answer {room, key, cid, sdp}  the host's answer for that player
 *    wait   {room, cid}         the player's answer, if the host has sent it
 *    close  {room, key}         the host closed the room
 * ===================================================================== */
var SIG_TTL = 600, SIG_MAX_SDP = 8000, SIG_KEEP = 8;

function doGet() { return sigOut_({ ok: true, service: 'typing-games-signal' }); }
function doPost(e) {
  var b;
  try { b = JSON.parse(e.postData.contents); } catch (x) { return sigOut_({ ok: false, error: 'bad_request' }); }
  try { return sigOut_(sig_(b || {})); } catch (x) { return sigOut_({ ok: false, error: 'server' }); }
}
function sigOut_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function sigId_(s) { s = String(s == null ? '' : s); return /^[A-Za-z0-9_-]{1,80}$/.test(s) ? s : ''; }

function sig_(b) {
  var C = CacheService.getScriptCache(), room = sigId_(b.room), a = String(b.a || '');
  if (!room) return { ok: false, error: 'bad_request' };
  var rk = 'r:' + room, ok = 'o:' + room;
  if (a === 'host') {
    var key = sigId_(b.key); if (!key) return { ok: false, error: 'bad_request' };
    var cur = C.get(rk);
    if (cur && cur !== key) return { ok: false, error: 'unavailable-id' };
    C.put(rk, key, SIG_TTL);
    var since = Number(b.since) || 0;
    var list = JSON.parse(C.get(ok) || '[]').filter(function (o) { return o.n > since; });
    return { ok: true, offers: list };
  }
  if (a === 'join') {
    var cid = sigId_(b.cid), sdp = String(b.sdp || '');
    if (!cid || !sdp || sdp.length > SIG_MAX_SDP) return { ok: false, error: 'bad_request' };
    if (!C.get(rk)) return { ok: false, error: 'peer-unavailable' };
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(5000)) return { ok: false, error: 'busy' };
    try {
      var l = JSON.parse(C.get(ok) || '[]');
      if (!l.some(function (o) { return o.cid === cid; })) {
        l.push({ n: (l.length ? l[l.length - 1].n : 0) + 1, cid: cid, sdp: sdp });
        C.put(ok, JSON.stringify(l.slice(-SIG_KEEP)), SIG_TTL);
      }
    } finally { lock.releaseLock(); }
    return { ok: true };
  }
  if (a === 'answer') {
    var k2 = sigId_(b.key), c2 = sigId_(b.cid), s2 = String(b.sdp || '');
    if (!k2 || !c2 || !s2 || s2.length > SIG_MAX_SDP) return { ok: false, error: 'bad_request' };
    if (C.get(rk) !== k2) return { ok: false, error: 'not_host' };
    C.put('a:' + room + ':' + c2, s2, SIG_TTL);
    return { ok: true };
  }
  if (a === 'wait') {
    var c3 = sigId_(b.cid); if (!c3) return { ok: false, error: 'bad_request' };
    var ans = C.get('a:' + room + ':' + c3);
    return { ok: true, sdp: ans || '', gone: !C.get(rk) };
  }
  if (a === 'close') {
    if (C.get(rk) && C.get(rk) === sigId_(b.key)) C.removeAll([rk, ok]);
    return { ok: true };
  }
  return { ok: false, error: 'unknown_action' };
}
