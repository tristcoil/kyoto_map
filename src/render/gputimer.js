// GPU time per frame and per pass, from WebGL timer queries (EXT_disjoint_timer_query_webgl2).
// Results arrive a few frames late; `ms` holds a smoothed value per pass and `total` the smoothed frame.
// Browsers without the extension (Firefox by default) get `available = false` and no numbers.

export class GpuTimer {
  constructor(gl) {
    this.gl = gl;
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    this.available = !!this.ext;
    this.enabled = this.available;
    this.pending = [];
    this.cur = null;
    this.active = null;
    this.ms = {};
    this.total = 0;
    this.samples = 0;
    this.dropped = 0;
  }

  begin() {
    if (!this.enabled) return;
    // results far behind (shader compiles at start-up, a busy GPU): drop the oldest frame
    while (this.pending.length > 24) {
      for (const [, q] of this.pending.shift()) this.gl.deleteQuery(q);
      // nothing ever came back: give up on timing
      if (++this.dropped > 300 && this.samples === 0) { this.enabled = this.available = false; return; }
    }
    this.cur = [];
  }

  // end the running segment and start the next one
  mark(name) {
    if (!this.cur) return;
    const gl = this.gl, T = this.ext.TIME_ELAPSED_EXT;
    if (this.active) gl.endQuery(T);
    const q = gl.createQuery();
    gl.beginQuery(T, q);
    this.active = q;
    this.cur.push([name, q]);
  }

  end() {
    if (!this.cur) return;
    if (this.active) { this.gl.endQuery(this.ext.TIME_ELAPSED_EXT); this.active = null; }
    if (this.cur.length) this.pending.push(this.cur);
    this.cur = null;
    this.poll();
  }

  poll() {
    const gl = this.gl;
    while (this.pending.length) {
      const f = this.pending[0];
      if (!gl.getQueryParameter(f[f.length - 1][1], gl.QUERY_RESULT_AVAILABLE)) break;
      this.pending.shift();
      const disjoint = gl.getParameter(this.ext.GPU_DISJOINT_EXT);
      const seg = {};
      let total = 0;
      for (const [name, q] of f) {
        const ms = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
        gl.deleteQuery(q);
        seg[name] = (seg[name] || 0) + ms;
        total += ms;
      }
      if (disjoint) continue;
      const a = this.samples < 10 ? 0.5 : 0.1;
      for (const k in seg) this.ms[k] = this.ms[k] == null ? seg[k] : this.ms[k] + (seg[k] - this.ms[k]) * a;
      for (const k in this.ms) if (!(k in seg)) this.ms[k] += (0 - this.ms[k]) * a;
      this.total = this.samples ? this.total + (total - this.total) * a : total;
      this.last = seg;
      this.samples++;
    }
  }
}
