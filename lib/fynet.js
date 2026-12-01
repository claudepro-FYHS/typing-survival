/* =====================================================================
 *  fynet.js — rooms for the typing games without the PeerJS cloud service
 *  (the same file is in 钢弹, 数码怪兽 and 打字求生)
 *
 *  The school network blocks 0.peerjs.com, so this replaces the part of PeerJS the games use
 *  (window.Peer: open / connection / error, connect(), DataConnection send / data / close).
 *  Rooms are matched through our own Apps Script (apps-script/Signal.gs, Google is not blocked);
 *  only the connection details go through it. The game data then flows directly between the
 *  browsers over a WebRTC data channel, as before. Messages are JSON.
 *  Error types match PeerJS: unavailable-id (room code taken), peer-unavailable (no such room),
 *  network (server unreachable), webrtc (matched, but the two computers could not connect).
 * ===================================================================== */
(function () {
  "use strict";
  const DEFAULT_URL = "https://script.google.com/macros/s/AKfycbx1eZcqVJ-rYbU2d49FlKVRiwT6M7CMjiPLkF1pU5blfEE_QoDUKX9ClYCiteB3i9TvZQ/exec";
  const ICE = [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rid = () => Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
  const url = () => ((window.GAME_CONFIG || window.TS_CONFIG || {}).SIGNAL_URL) || DEFAULT_URL;

  // one request to the signaling script; busy / network errors are retried with a growing delay
  async function call(body, tries) {
    tries = tries || 4;
    for (let i = 0; i < tries; i++) {
      try {
        const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
        const t = ctl && setTimeout(() => ctl.abort(), 20000);
        const r = await fetch(url(), { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body), signal: ctl && ctl.signal });
        if (t) clearTimeout(t);
        const j = await r.json();
        if (j && (j.error === "busy" || j.error === "server")) throw new Error(j.error);
        return j || { ok: false, error: "network" };
      } catch (e) { if (i < tries - 1) await sleep(600 * (i + 1) + Math.random() * 600); }
    }
    return { ok: false, error: "network" };
  }
  // full connection details at once (no trickle ICE): wait until the candidates are gathered
  // (finishes early once there is a public-address candidate, so a slow interface doesn't hold it up)
  function gathered(pc, ms) {
    return new Promise((res) => {
      let over = false, early = null;
      const done = () => { if (over) return; over = true; clearTimeout(t); clearTimeout(early); res(pc.localDescription ? pc.localDescription.sdp : ""); };
      if (pc.iceGatheringState === "complete") return done();
      const t = setTimeout(done, ms || 2500);
      pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") done(); });
      pc.addEventListener("icecandidate", (e) => { if (!e.candidate) done(); else if (/ typ srflx /.test(e.candidate.candidate) && !early) early = setTimeout(done, 300); });
    });
  }
  class Emitter {
    constructor() { this._h = {}; }
    on(ev, fn) { (this._h[ev] = this._h[ev] || []).push(fn); return this; }
    off(ev, fn) { this._h[ev] = (this._h[ev] || []).filter((f) => f !== fn); return this; }
    emit(ev, ...a) { for (const f of (this._h[ev] || []).slice()) { try { f(...a); } catch (e) { setTimeout(() => { throw e; }); } } }
  }
  const err = (type, msg) => Object.assign(new Error(msg || type), { type });

  class FyConnection extends Emitter {
    constructor(peer, remoteId, pc) {
      super();
      this.peer = remoteId; this.provider = peer; this.pc = pc; this.dc = null; this.open = false; this.closed = false;
      this.metadata = null; this.serialization = "json"; this.reliable = true;
      pc.addEventListener("connectionstatechange", () => {
        const s = pc.connectionState;
        if (s === "failed" || s === "closed") this._end();
        else if (s === "disconnected") { clearTimeout(this._dt); this._dt = setTimeout(() => { if (pc.connectionState !== "connected") this._end(); }, 6000); }
      });
    }
    _attach(dc) {
      this.dc = dc;
      dc.onopen = () => { if (this.closed || this.open) return; this.open = true; clearTimeout(this._ot); this.emit("open"); };
      dc.onmessage = (e) => { let d; try { d = JSON.parse(e.data); } catch (x) { return; } this.emit("data", d); };
      dc.onclose = () => this._end();
      dc.onerror = () => {};
      if (dc.readyState === "open") setTimeout(() => dc.onopen(), 0);
    }
    send(d) { if (this.open && this.dc && this.dc.readyState === "open") this.dc.send(JSON.stringify(d)); }
    _end() {
      if (this.closed) return;
      this.closed = true; const was = this.open; this.open = false;
      clearTimeout(this._dt); clearTimeout(this._ot);
      try { if (this.dc) this.dc.close(); } catch (e) {}
      try { this.pc.close(); } catch (e) {}
      this.provider._conns.delete(this);
      this.emit("close", was);
    }
    close() { this._end(); }
  }

  class FyPeer extends Emitter {
    // new Peer(roomId, opts) = host a room;  new Peer(opts) = a player who will connect()
    constructor(id, opts) {
      super();
      if (id && typeof id === "object") { opts = id; id = null; }
      this.options = opts || {}; this.isHost = !!id; this.id = id || "g" + rid(); this.key = rid();
      this.destroyed = false; this.disconnected = false; this.open = false; this._conns = new Set(); this._seen = new Set();
      this.ice = (this.options.config && this.options.config.iceServers) || ICE;
      if (typeof RTCPeerConnection === "undefined") { setTimeout(() => this.emit("error", err("browser-incompatible", "This browser cannot connect to other players.")), 0); return; }
      if (this.isHost) this._host(); else setTimeout(() => { if (!this.destroyed) { this.open = true; this.emit("open", this.id); } }, 0);
    }
    _pc() { return new RTCPeerConnection({ iceServers: this.ice }); }

    /* ---------- host: keep the room, answer join requests ---------- */
    async _host() {
      const r = await call({ a: "host", room: this.id, key: this.key, since: 0 });
      if (this.destroyed) return;
      if (!r.ok) { this.emit("error", err(r.error === "unavailable-id" ? "unavailable-id" : "network", "Could not create the room.")); return; }
      this.open = true; this.emit("open", this.id);
      this._since = 0; this._idleSince = Date.now();
      this._offers(r.offers || []);
      this._loop();
    }
    async _loop() {
      while (!this.destroyed) {
        // check often while players are arriving, then slow down (less load on the server)
        const idle = Date.now() - this._idleSince;
        await sleep(idle < 60000 ? 1500 : idle < 300000 ? 4000 : 8000);
        if (this.destroyed) return;
        const r = await call({ a: "host", room: this.id, key: this.key, since: this._since }, 2);
        if (this.destroyed) return;
        if (r.ok) this._offers(r.offers || []);
      }
    }
    _offers(list) {
      for (const o of list) {
        this._since = Math.max(this._since, o.n);
        if (this._seen.has(o.cid)) continue;
        this._seen.add(o.cid); this._idleSince = Date.now();
        this._answer(o);
      }
    }
    async _answer(o) {
      const pc = this._pc(), conn = new FyConnection(this, o.cid, pc);
      this._conns.add(conn);
      pc.ondatachannel = (e) => conn._attach(e.channel);
      this.emit("connection", conn);
      try {
        await pc.setRemoteDescription({ type: "offer", sdp: o.sdp });
        await pc.setLocalDescription(await pc.createAnswer());
        const sdp = await gathered(pc);
        if (conn.closed || this.destroyed) return;
        const r = await call({ a: "answer", room: this.id, key: this.key, cid: o.cid, sdp });
        if (!r.ok) return conn.close();
        conn._ot = setTimeout(() => { if (!conn.open) conn.close(); }, 30000);
      } catch (e) { conn.close(); }
    }

    /* ---------- player: offer -> wait for the host's answer -> data channel ---------- */
    connect(roomId) {
      const pc = this._pc(), conn = new FyConnection(this, roomId, pc);
      this._conns.add(conn);
      conn._attach(pc.createDataChannel("game", { ordered: true }));
      this._join(conn, roomId);
      return conn;
    }
    async _join(conn, roomId) {
      const fail = (type, msg) => { if (conn.closed || this.destroyed) return; conn.closed = true; try { conn.pc.close(); } catch (e) {} this._conns.delete(conn); this.emit("error", err(type, msg)); };
      try {
        await conn.pc.setLocalDescription(await conn.pc.createOffer());
        const sdp = await gathered(conn.pc);
        if (conn.closed || this.destroyed) return;
        const r = await call({ a: "join", room: roomId, cid: this.id, sdp });
        if (!r.ok) return fail(r.error === "peer-unavailable" ? "peer-unavailable" : "network", r.error === "peer-unavailable" ? "Room not found." : "Could not reach the server.");
        const end = Date.now() + 30000;
        while (Date.now() < end) {
          await sleep(1000);
          if (conn.closed || this.destroyed) return;
          const w = await call({ a: "wait", room: roomId, cid: this.id }, 2);
          if (w.ok && w.sdp) {
            await conn.pc.setRemoteDescription({ type: "answer", sdp: w.sdp });
            conn._ot = setTimeout(() => { if (!conn.open) fail("webrtc", "Matched with the room, but the two computers could not connect."); }, 20000);
            return;
          }
          if (w.ok && w.gone) return fail("peer-unavailable", "Room not found.");
        }
        fail("network", "The room did not answer.");
      } catch (e) { fail("webrtc", String(e && e.message || e)); }
    }

    reconnect() {}
    disconnect() {}
    destroy() {
      if (this.destroyed) return;
      this.destroyed = true; this.open = false;
      for (const c of [...this._conns]) c.close();
      if (this.isHost) call({ a: "close", room: this.id, key: this.key }, 1);
      this.emit("close");
    }
  }
  window.FyPeer = FyPeer;
  window.Peer = FyPeer;            // the games keep calling new Peer(...)
  window.FYNET = { call, url, DEFAULT_URL };
})();
