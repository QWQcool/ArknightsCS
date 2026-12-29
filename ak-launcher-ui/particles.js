/* ============================================================================
 * ArknightsCS Terra Luminous Glass Launcher — 60fps Lightweight Particle Engine
 * Presets:
 *   - terra_luminous : Refined glacier-sky diamond glints & warm champagne motes
 *   - terra_night    : Crisp Rhodes-gold sparks & arctic cyan bokeh on dark scenes
 *   - sky_motes      : Luminous sky-academy sunlit motes, airy diamond glints, soft petals
 *   - sakura         : Multi-toned tumbling cherry-blossom petals with gentle 3D sway
 *   - starlight      : Twinkling 4-point anime stars & drifting harbor light bokeh
 * 100% Offline: Pure Canvas 2D, zero external assets or URLs. Auto-pauses when hidden.
 * ============================================================================ */

(function attachParticleEngine(global) {
  "use strict";

  function rand(min, max) {
    return min + Math.random() * (max - min);
  }

  function pick(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  }

  class LauncherParticles {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas ? canvas.getContext("2d") : null;
      this.preset = "terra_luminous";
      this.enabled = true;
      this.pausedByVisibility = false;
      this.width = 1120;
      this.height = 640;
      this.dpr = Math.min(global.devicePixelRatio || 1, 2);
      this.particles = [];
      this.rafId = 0;
      this.lastTime = 0;
      this.pointerX = 0;
      this.pointerY = 0;

      this._onVisibility = () => {
        this.pausedByVisibility = Boolean(document.hidden);
        if (!this.pausedByVisibility && this.enabled && !this.rafId) {
          this.lastTime = 0;
          this.start();
        }
      };
      document.addEventListener("visibilitychange", this._onVisibility);

      if (this.canvas && this.ctx) {
        this.resize();
        this.seed();
        this.start();
      }
    }

    resize() {
      if (!this.canvas || !this.ctx) return;
      const rect = this.canvas.getBoundingClientRect();
      this.width = Math.max(320, Math.round(rect.width || 1120));
      this.height = Math.max(200, Math.round(rect.height || 640));
      this.dpr = Math.min(global.devicePixelRatio || 1, 2);
      this.canvas.width = Math.round(this.width * this.dpr);
      this.canvas.height = Math.round(this.height * this.dpr);
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    }

    setPreset(preset) {
      const next = preset || "terra_luminous";
      if (this.preset === next && this.particles.length > 0) return;
      this.preset = next;
      this.seed();
    }

    setEnabled(enabled) {
      this.enabled = Boolean(enabled);
      if (!this.enabled && this.ctx) {
        this.ctx.clearRect(0, 0, this.width, this.height);
      }
      if (this.enabled && !this.pausedByVisibility && !this.rafId) {
        this.lastTime = 0;
        this.start();
      }
    }

    setPointerOffset(nx, ny) {
      this.pointerX = nx || 0;
      this.pointerY = ny || 0;
    }

    seed() {
      this.particles = [];
      let count = 30;
      if (this.preset === "sakura") count = 36;
      else if (this.preset === "starlight") count = 40;
      else if (this.preset === "sky_motes") count = 34;
      else if (this.preset === "terra_luminous") count = 24;
      else if (this.preset === "terra_night") count = 28;
      for (let i = 0; i < count; i += 1) {
        this.particles.push(this.createParticle(true));
      }
    }

    createParticle(randomY) {
      const w = this.width;
      const h = this.height;

      if (this.preset === "terra_luminous") {
        const isBokeh = Math.random() < 0.42;
        return {
          kind: isBokeh ? "bokeh" : "diamond",
          x: rand(0, w),
          y: randomY ? rand(0, h) : h + rand(10, 40),
          vx: rand(-6, 12),
          vy: isBokeh ? rand(-16, -7) : rand(-22, -10),
          size: isBokeh ? rand(10, 26) : rand(3.5, 7.5),
          rot: rand(0, Math.PI * 2),
          vrot: rand(-0.35, 0.35),
          phase: rand(0, Math.PI * 2),
          twinkleSpeed: rand(1.4, 2.8),
          alpha: isBokeh ? rand(0.10, 0.24) : rand(0.32, 0.72),
          color: pick([
            "#ffffff",
            "#e0f2fe",
            "#7dd3fc",
            "#fde68a",
            "#f8fafc"
          ])
        };
      }

      if (this.preset === "terra_night") {
        const isBokeh = Math.random() < 0.36;
        return {
          kind: isBokeh ? "bokeh" : "diamond",
          x: rand(0, w),
          y: randomY ? rand(0, h) : h + rand(10, 40),
          vx: rand(-7, 9),
          vy: isBokeh ? rand(-18, -8) : rand(-20, -9),
          size: isBokeh ? rand(9, 24) : rand(3.5, 8.0),
          rot: rand(0, Math.PI * 2),
          vrot: rand(-0.4, 0.4),
          phase: rand(0, Math.PI * 2),
          twinkleSpeed: rand(1.5, 3.2),
          alpha: isBokeh ? rand(0.10, 0.24) : rand(0.36, 0.80),
          color: pick([
            "#38bdf8",
            "#bae6fd",
            "#fbbf24",
            "#fde68a",
            "#e2e8f0"
          ])
        };
      }

      if (this.preset === "sakura") {
        return {
          kind: Math.random() < 0.82 ? "petal" : "glint",
          x: rand(-40, w + 80),
          y: randomY ? rand(-30, h + 20) : rand(-60, -10),
          vx: rand(-34, -12),
          vy: rand(22, 52),
          size: rand(6, 13),
          rot: rand(0, Math.PI * 2),
          vrot: rand(-1.9, 1.9),
          phase: rand(0, Math.PI * 2),
          swayAmp: rand(12, 34),
          swayFreq: rand(0.9, 2.0),
          flipSpeed: rand(1.4, 3.2),
          alpha: rand(0.55, 0.94),
          color: pick([
            "#ffd6e7",
            "#ffb3d1",
            "#ffe8f1",
            "#ff9ec4",
            "#ffffff"
          ])
        };
      }

      if (this.preset === "starlight") {
        const isStar = Math.random() < 0.56;
        return {
          kind: isStar ? "star" : "bokeh",
          x: rand(0, w),
          y: randomY ? rand(0, h) : h + rand(10, 45),
          vx: rand(-8, 10),
          vy: isStar ? rand(-10, -4) : rand(-24, -10),
          size: isStar ? rand(4, 10) : rand(8, 26),
          rot: rand(0, Math.PI * 2),
          vrot: rand(-0.4, 0.4),
          phase: rand(0, Math.PI * 2),
          twinkleSpeed: rand(1.6, 3.8),
          alpha: isStar ? rand(0.5, 0.95) : rand(0.12, 0.34),
          color: pick([
            "#e0f2fe",
            "#7dd3fc",
            "#fbcfe8",
            "#fef08a",
            "#c4b5fd"
          ])
        };
      }

      // Default: sky_motes
      const r = Math.random();
      const kind = r < 0.45 ? "bokeh" : r < 0.78 ? "sparkle" : "petal";
      return {
        kind,
        x: rand(-20, w + 40),
        y: randomY ? rand(0, h) : kind === "petal" ? rand(-50, -10) : h + rand(10, 40),
        vx: kind === "petal" ? rand(-24, -8) : rand(4, 18),
        vy: kind === "petal" ? rand(18, 38) : rand(-24, -8),
        size: kind === "bokeh" ? rand(9, 28) : kind === "petal" ? rand(6, 11) : rand(4, 9),
        rot: rand(0, Math.PI * 2),
        vrot: rand(-1.2, 1.2),
        phase: rand(0, Math.PI * 2),
        swayAmp: rand(8, 22),
        swayFreq: rand(0.8, 1.8),
        flipSpeed: rand(1.4, 2.6),
        twinkleSpeed: rand(1.8, 3.6),
        alpha: kind === "bokeh" ? rand(0.14, 0.32) : rand(0.55, 0.92),
        color:
          kind === "petal"
            ? pick(["#ffffff", "#ffe4ec", "#e0f2fe"])
            : pick(["#ffffff", "#e0f2fe", "#bae6fd", "#fef9c3", "#fde68a"])
      };
    }

    start() {
      if (this.rafId) return;
      const tick = (now) => {
        if (!this.enabled || this.pausedByVisibility) {
          this.rafId = 0;
          return;
        }
        if (!this.lastTime) this.lastTime = now;
        const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
        this.lastTime = now;
        this.update(dt, now / 1000);
        this.render(now / 1000);
        this.rafId = global.requestAnimationFrame(tick);
      };
      this.rafId = global.requestAnimationFrame(tick);
    }

    update(dt, t) {
      const w = this.width;
      const h = this.height;
      const windX = this.pointerX * 14;
      const windY = this.pointerY * 6;

      for (let i = 0; i < this.particles.length; i += 1) {
        const p = this.particles[i];
        p.phase += dt * (p.swayFreq || 1.2);
        p.rot += p.vrot * dt;

        if (p.kind === "petal") {
          p.x += (p.vx + Math.sin(p.phase) * (p.swayAmp || 16) + windX) * dt;
          p.y += (p.vy + Math.cos(p.phase * 0.7) * 8 + windY) * dt;
          if (p.y > h + 40 || p.x < -70) {
            this.particles[i] = this.createParticle(false);
            this.particles[i].x = rand(w * 0.15, w + 80);
          }
        } else {
          p.x += (p.vx + Math.sin(p.phase + t * 0.3) * 8 + windX * 0.6) * dt;
          p.y += (p.vy + windY * 0.4) * dt;
          if (p.y < -50 || p.x > w + 60 || p.x < -60) {
            this.particles[i] = this.createParticle(false);
          }
        }
      }
    }

    drawPetal(ctx, p, t) {
      const s = p.size;
      const squash = 0.45 + 0.55 * Math.abs(Math.sin(t * (p.flipSpeed || 2) + p.phase));
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.scale(1, squash);
      ctx.globalAlpha = p.alpha;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.moveTo(0, -s * 0.55);
      ctx.bezierCurveTo(s * 0.72, -s * 0.65, s * 0.92, s * 0.25, 0, s * 0.78);
      ctx.bezierCurveTo(-s * 0.92, s * 0.25, -s * 0.72, -s * 0.65, 0, -s * 0.55);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    drawDiamond(ctx, p, t) {
      const pulse = 0.5 + 0.5 * Math.sin(t * (p.twinkleSpeed || 2.0) + p.phase);
      const s = p.size * (0.78 + pulse * 0.34);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot * 0.5);
      ctx.globalAlpha = p.alpha * (0.45 + 0.55 * pulse);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.moveTo(0, -s);
      ctx.lineTo(s * 0.62, 0);
      ctx.lineTo(0, s);
      ctx.lineTo(-s * 0.62, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    drawStar(ctx, p, t) {
      const pulse = 0.45 + 0.55 * Math.sin(t * (p.twinkleSpeed || 2.5) + p.phase);
      const r = p.size * (0.72 + pulse * 0.42);
      const inner = r * 0.24;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.globalAlpha = p.alpha * (0.45 + 0.55 * pulse);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      for (let i = 0; i < 8; i += 1) {
        const rad = i % 2 === 0 ? r : inner;
        const a = (i * Math.PI) / 4;
        const px = Math.cos(a) * rad;
        const py = Math.sin(a) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    drawBokeh(ctx, p, t) {
      const pulse = 0.72 + 0.28 * Math.sin(t * 1.4 + p.phase);
      const r = p.size * pulse;
      ctx.save();
      ctx.globalAlpha = p.alpha * pulse;
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
      g.addColorStop(0, p.color);
      g.addColorStop(0.55, p.color);
      g.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    render(t) {
      if (!this.ctx) return;
      const ctx = this.ctx;
      ctx.clearRect(0, 0, this.width, this.height);
      for (let i = 0; i < this.particles.length; i += 1) {
        const p = this.particles[i];
        if (p.kind === "petal") {
          this.drawPetal(ctx, p, t);
        } else if (p.kind === "diamond") {
          this.drawDiamond(ctx, p, t);
        } else if (p.kind === "bokeh") {
          this.drawBokeh(ctx, p, t);
        } else {
          this.drawStar(ctx, p, t);
        }
      }
    }
  }

  global.AK_PARTICLES = {
    LauncherParticles
  };
})(window);
