/* ============================================================================
 * ArknightsCS Terra Luminous Glass Launcher — Offline Spine 2D WebGL Stage
 * Renders official Spine 3.8 dynamic characters (.skel / .json + .atlas + PNG)
 * inside the full-bleed 1120 × 640 canvas with:
 *   - Artifact-free premultiplied WebGL compositing for both straight & PMA PNGs
 *   - Auto-framing bounding-box anchor (~44% X, generous headroom, balanced bottom)
 *   - Smooth Start -> Idle & click-to-poke Interact / Special crossfades
 *   - Live hero_transform (x, y, scale 0.40..2.40, flip_x), mouse parallax, speed & DPR
 *   - Visibility pause (0% idle GPU/CPU when hidden) & clean WebGL texture disposal
 * 100% Offline: Uses local vendor/spine-webgl.js (Spine 3.8.75) only.
 * ============================================================================ */

(function attachSpineStage(global) {
  "use strict";

  const VIEWPORT_W = 1120;
  const VIEWPORT_H = 640;
  const STAGE_CENTER_X = Math.round(VIEWPORT_W * 0.44); // 493px — slightly left-of-center
  const TOP_HEADROOM = Math.round(VIEWPORT_H * 0.05); // 32px (~5% generous headroom)
  const BOTTOM_MARGIN = 4;
  const TARGET_HERO_H = VIEWPORT_H - TOP_HEADROOM - BOTTOM_MARGIN; // 604px
  const MAX_HERO_W = Math.round(VIEWPORT_W * 0.88); // 986px — lets wide E2 arts breathe

  function isPowerOfTwo(v) {
    return v > 0 && (v & (v - 1)) === 0;
  }

  function ensureTrailingSlash(url) {
    const s = String(url || "").trim();
    if (!s) return "";
    return s.endsWith("/") ? s : `${s}/`;
  }

  function joinUrl(base, file) {
    const cleanFile = String(file || "").replace(/^\/+/, "");
    const encoded = cleanFile
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/");
    return `${ensureTrailingSlash(base)}${encoded}`;
  }

  function loadImageElement(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`Failed to load Spine texture: ${url}`));
      img.src = url;
    });
  }

  function parseAtlasPageNames(atlasText) {
    const lines = String(atlasText || "").split(/\r?\n/);
    const pages = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line) continue;
      if (/\.(png|webp|jpg|jpeg)$/i.test(line) && !line.includes(":")) {
        if (!pages.includes(line)) pages.push(line);
      }
    }
    return pages;
  }

  function findAnimByCandidates(animNames, candidates) {
    if (!Array.isArray(animNames) || animNames.length === 0) return "";
    const lowerMap = new Map();
    for (let i = 0; i < animNames.length; i += 1) {
      lowerMap.set(animNames[i].toLowerCase(), animNames[i]);
    }
    for (let i = 0; i < candidates.length; i += 1) {
      const c = String(candidates[i] || "").trim();
      if (!c) continue;
      const exact = animNames.indexOf(c);
      if (exact >= 0) return animNames[exact];
      const ci = lowerMap.get(c.toLowerCase());
      if (ci) return ci;
    }
    return "";
  }

  class SpineStage {
    constructor(canvas) {
      this.canvas = canvas || null;
      this.gl = null;
      this.context = null;
      this.shader = null;
      this.batcher = null;
      this.skeletonRenderer = null;
      this.mvp = null;

      this.dpr = Math.min(global.devicePixelRatio || 1, 2);
      this.loadToken = 0;
      this.rafId = 0;
      this.lastFrameMs = 0;
      this.visible = false;
      this.pausedByVisibility = Boolean(document.hidden);

      this.activeModel = null;
      this.activeKey = "";
      this.pendingKey = "";
      this.speed = 1.0;
      this.popoutEnabled = true;
      this.isDragging = false;
      this.transform = { x: 0, y: 0, scale: 1.0, flip_x: false };
      this.parallax = { targetX: 0, targetY: 0, curX: 0, curY: 0 };

      this._onVisibilityChange = () => {
        this.pausedByVisibility = Boolean(document.hidden);
        if (!this.pausedByVisibility && this.visible && this.activeModel && !this.rafId) {
          this.lastFrameMs = 0;
          this._startLoop();
        }
      };
      document.addEventListener("visibilitychange", this._onVisibilityChange);

      this._initWebGL();
    }

    isRuntimeReady() {
      return Boolean(
        global.spine &&
          global.spine.webgl &&
          this.gl &&
          this.context &&
          this.shader &&
          this.batcher &&
          this.skeletonRenderer
      );
    }

    _initWebGL() {
      if (!this.canvas || !global.spine || !global.spine.webgl) {
        return false;
      }
      const spine = global.spine;
      const glOpts = {
        alpha: true,
        premultipliedAlpha: true,
        antialias: true,
        depth: false,
        stencil: true,
        preserveDrawingBuffer: false
      };
      this.context = new spine.webgl.ManagedWebGLRenderingContext(this.canvas, glOpts);
      const gl = this.context.gl;
      if (!gl) {
        this.context = null;
        return false;
      }
      this.gl = gl;
      this.shader = spine.webgl.Shader.newTwoColoredTextured(this.context);
      this.batcher = new spine.webgl.PolygonBatcher(this.context, true);
      this.skeletonRenderer = new spine.webgl.SkeletonRenderer(this.context, true);
      // Straight-alpha PNGs are uploaded with UNPACK_PREMULTIPLY_ALPHA_WEBGL=true and
      // PMA PNGs with UNPACK_PREMULTIPLY_ALPHA_WEBGL=false so GPU texels are ALWAYS
      // premultiplied -> exact Porter-Duff compositing over transparent HTML canvas.
      this.skeletonRenderer.premultipliedAlpha = true;
      this.mvp = new spine.webgl.Matrix4();

      this.resize();
      return true;
    }

    resize() {
      if (!this.canvas || !this.gl) return;
      this.dpr = Math.min(global.devicePixelRatio || 1, 2);
      const targetW = Math.round(VIEWPORT_W * this.dpr);
      const targetH = Math.round(VIEWPORT_H * this.dpr);
      if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
        this.canvas.width = targetW;
        this.canvas.height = targetH;
      }
      this.gl.viewport(0, 0, targetW, targetH);
      if (this.mvp) {
        this.mvp.ortho2d(0, 0, VIEWPORT_W, VIEWPORT_H);
      }
    }

    cancelPendingLoad() {
      this.loadToken += 1;
      this.pendingKey = "";
    }

    setVisible(visible) {
      this.visible = Boolean(visible);
      if (this.canvas) {
        this.canvas.classList.toggle("is-hidden", !this.visible);
      }
      if (!this.visible) {
        // Invalidate any in-flight Spine load so leaving Spine mode cannot be undone late
        this.cancelPendingLoad();
        this._stopLoop();
        this._clearCanvas();
      } else if (this.activeModel && !this.pausedByVisibility) {
        this.lastFrameMs = 0;
        this._startLoop();
      }
    }

    setTransform(ht) {
      if (!ht || typeof ht !== "object") return;
      this.transform = {
        x: Number.isFinite(Number(ht.x)) ? Number(ht.x) : 0,
        y: Number.isFinite(Number(ht.y)) ? Number(ht.y) : 0,
        scale: Number.isFinite(Number(ht.scale)) ? Number(ht.scale) : 1.0,
        flip_x: Boolean(ht.flip_x)
      };
      if (this.activeModel && this.visible) {
        this._applySkeletonLayout(this.activeModel);
      }
    }

    setPopoutEnabled(enabled) {
      this.popoutEnabled = Boolean(enabled);
      if (this.activeModel && this.visible) {
        this._applySkeletonLayout(this.activeModel);
      }
    }

    setParallax(nx, ny) {
      this.parallax.targetX = Number.isFinite(nx) ? nx : 0;
      this.parallax.targetY = Number.isFinite(ny) ? ny : 0;
    }

    setDragging(dragging) {
      this.isDragging = Boolean(dragging);
    }

    setSpeed(speed) {
      const s = Number(speed);
      this.speed = Number.isFinite(s) ? Math.min(2.0, Math.max(0.25, s)) : 1.0;
    }

    hasActiveModel() {
      return Boolean(this.activeModel);
    }

    getActiveKey() {
      return this.activeKey;
    }

    getPendingKey() {
      return this.pendingKey;
    }

    getActiveAnimations() {
      if (!this.activeModel) return [];
      return this.activeModel.animations.slice();
    }

    _disposeResources(glTextures, atlas) {
      const disposed = new Set();
      if (atlas && Array.isArray(atlas.pages)) {
        for (let i = 0; i < atlas.pages.length; i += 1) {
          const p = atlas.pages[i];
          if (p && p.texture) disposed.add(p.texture);
        }
        if (typeof atlas.dispose === "function") {
          try {
            atlas.dispose();
          } catch (_) {
            // ignore disposal error
          }
        }
      }
      if (Array.isArray(glTextures)) {
        for (let i = 0; i < glTextures.length; i += 1) {
          const tex = glTextures[i];
          if (!tex || disposed.has(tex)) continue;
          disposed.add(tex);
          try {
            if (typeof tex.dispose === "function") {
              tex.dispose();
            }
          } catch (_) {
            // ignore disposal error
          }
        }
      }
    }

    async load(baseUrl, manifestInput) {
      if (!this.isRuntimeReady()) {
        this._initWebGL();
      }
      if (!this.isRuntimeReady()) {
        throw new Error("Spine WebGL runtime unavailable");
      }

      const normBase = ensureTrailingSlash(baseUrl);
      if (!normBase) {
        throw new Error("Missing Spine base URL");
      }

      const token = ++this.loadToken;
      let manifest = manifestInput && typeof manifestInput === "object" ? manifestInput : null;
      const initialSkel = manifest ? manifest.skel_file || "model.skel" : "";
      const initialGen = manifest && manifest.generation ? String(manifest.generation) : "";
      const reqKey = `${normBase}|${initialSkel}|${initialGen}`;
      this.pendingKey = reqKey;

      try {
        if (!manifest) {
          const mRes = await fetch(joinUrl(normBase, "manifest.json"));
          if (token !== this.loadToken) return { stale: true };
          if (!mRes.ok) {
            throw new Error(`Failed to fetch Spine manifest (${mRes.status})`);
          }
          manifest = await mRes.json();
          if (token !== this.loadToken) return { stale: true };
        }

        const skelFile = manifest.skel_file || "model.skel";
        const atlasFile = manifest.atlas_file || "model.atlas";
        const genTag = manifest.generation ? String(manifest.generation) : "";
        const modelKey = `${normBase}|${skelFile}|${genTag}`;
        this.pendingKey = modelKey;
        const isJson =
          manifest.format === "json" || /\.json$/i.test(String(skelFile));

        const [atlasResp, skelResp] = await Promise.all([
          fetch(joinUrl(normBase, atlasFile)),
          fetch(joinUrl(normBase, skelFile))
        ]);
        if (token !== this.loadToken) return { stale: true };

        if (!atlasResp.ok) {
          throw new Error(`Failed to fetch Spine atlas (${atlasResp.status})`);
        }
        if (!skelResp.ok) {
          throw new Error(`Failed to fetch Spine skeleton (${skelResp.status})`);
        }

        const [atlasText, skelPayload] = await Promise.all([
          atlasResp.text(),
          isJson ? skelResp.json() : skelResp.arrayBuffer()
        ]);
        if (token !== this.loadToken) return { stale: true };

        const pageNames = parseAtlasPageNames(atlasText);
        const manifestTextures = Array.isArray(manifest.textures) ? manifest.textures : [];
        const allTextureNames = Array.from(new Set([...pageNames, ...manifestTextures]));

        const loadedImages = new Map();
        await Promise.all(
          allTextureNames.map(async (texName) => {
            const img = await loadImageElement(joinUrl(normBase, texName));
            loadedImages.set(texName, img);
          })
        );
        if (token !== this.loadToken) return { stale: true };

        // Build Spine WebGL textures and skeleton; dispose partial GPU resources on any error or stale cancellation
        const spine = global.spine;
        const gl = this.gl;
        const isPma = Boolean(manifest.pma);
        const glTextures = [];
        let atlas = null;

        spine.webgl.GLTexture.DISABLE_UNPACK_PREMULTIPLIED_ALPHA_WEBGL = false;

        let nextModel = null;
        try {
          atlas = new spine.TextureAtlas(atlasText, (pagePath) => {
            const cleanName = String(pagePath || "").trim();
            let img = loadedImages.get(cleanName);
            if (!img) {
              const base = cleanName.replace(/^.*\//, "");
              img = loadedImages.get(base) || loadedImages.values().next().value;
            }
            if (!img) {
              throw new Error(`Missing atlas texture page: ${cleanName}`);
            }
            // Straight-alpha PNG (pma=false): premultiply on GPU upload once.
            // Pre-multiplied PNG (pma=true): keep pixels untouched on upload.
            let tex = null;
            try {
              gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !isPma);
              const isWebGL2 =
                typeof global.WebGL2RenderingContext !== "undefined" &&
                gl instanceof global.WebGL2RenderingContext;
              const canMipMap = isWebGL2 || (isPowerOfTwo(img.width) && isPowerOfTwo(img.height));
              tex = new spine.webgl.GLTexture(this.context, img, canMipMap);
              glTextures.push(tex);
            } finally {
              try {
                gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
              } catch (_) {
                // ignore GL pixelStore reset errors
              }
            }
            return tex;
          });

          const atlasLoader = new spine.AtlasAttachmentLoader(atlas);
          const skeletonData = isJson
            ? new spine.SkeletonJson(atlasLoader).readSkeletonData(skelPayload)
            : new spine.SkeletonBinary(atlasLoader).readSkeletonData(new Uint8Array(skelPayload));

          const skeleton = new spine.Skeleton(skeletonData);
          skeleton.setToSetupPose();

          const animNames = (skeletonData.animations || []).map((a) => a.name);
          const idleAnim =
            findAnimByCandidates(animNames, [
              manifest.default_idle,
              "Idle",
              "Default",
              "Relax",
              "Stand"
            ]) ||
            animNames[0] ||
            "";

          let startAnim = findAnimByCandidates(animNames, [manifest.start_anim, "Start"]);
          if (startAnim === idleAnim) startAnim = "";

          const manifestInteracts = Array.isArray(manifest.interact_anims)
            ? manifest.interact_anims
            : [];
          const interactAnims = [];
          for (let i = 0; i < manifestInteracts.length; i += 1) {
            const found = findAnimByCandidates(animNames, [manifestInteracts[i]]);
            if (found && found !== idleAnim && !interactAnims.includes(found)) {
              interactAnims.push(found);
            }
          }
          if (interactAnims.length === 0) {
            for (let i = 0; i < animNames.length; i += 1) {
              const name = animNames[i];
              if (name !== idleAnim && name !== startAnim) {
                interactAnims.push(name);
              }
            }
          }

          const stateData = new spine.AnimationStateData(skeletonData);
          stateData.defaultMix = 0.25;
          const state = new spine.AnimationState(stateData);

          // Compute stable bounding box on Idle pose for Auto-Framing
          const bounds = this._measureIdleBounds(skeleton, state, idleAnim);
          const autoScale = this._computeAutoScale(bounds);

          // Start with Start -> Idle if present, else straight into looping Idle
          state.clearTracks();
          skeleton.setToSetupPose();
          if (startAnim && idleAnim) {
            state.setAnimation(0, startAnim, false);
            state.addAnimation(0, idleAnim, true, 0);
          } else if (idleAnim) {
            state.setAnimation(0, idleAnim, true);
          }
          state.update(0);
          state.apply(skeleton);

          if (token !== this.loadToken) {
            this._disposeResources(glTextures, atlas);
            return { stale: true };
          }

          nextModel = {
            key: modelKey,
            id: manifest.id || "",
            atlas,
            glTextures,
            skeleton,
            state,
            bounds,
            autoScale,
            animations: animNames,
            idleAnim,
            startAnim,
            interactAnims,
            interactCursor: 0
          };
        } catch (buildErr) {
          this._disposeResources(glTextures, atlas);
          throw buildErr;
        }

        // Dispose previous active model cleanly before swapping
        this._disposeActiveModel();
        this.activeModel = nextModel;
        this.activeKey = nextModel.key;
        if (this.pendingKey === modelKey) {
          this.pendingKey = "";
        }

        this._applySkeletonLayout(nextModel);
        this.setVisible(true);
        this.renderFrame(0);
        if (!this.pausedByVisibility) {
          this.lastFrameMs = 0;
          this._startLoop();
        }

        return {
          stale: false,
          id: nextModel.id,
          key: nextModel.key,
          animations: nextModel.animations,
          idleAnim: nextModel.idleAnim,
          interactAnims: nextModel.interactAnims,
          bounds: nextModel.bounds
        };
      } finally {
        if (token === this.loadToken) {
          this.pendingKey = "";
        }
      }
    }

    _measureIdleBounds(skeleton, state, idleAnim) {
      const spine = global.spine;
      const offset = new spine.Vector2();
      const size = new spine.Vector2();
      const temp = [];

      skeleton.scaleX = 1;
      skeleton.scaleY = 1;
      skeleton.x = 0;
      skeleton.y = 0;
      skeleton.setToSetupPose();

      if (idleAnim) {
        state.setAnimation(0, idleAnim, true);
        state.update(0);
        state.apply(skeleton);
      }
      skeleton.updateWorldTransform();
      skeleton.getBounds(offset, size, temp);

      // Fallback sample mid-idle if t=0 starts invisible
      if ((size.x < 16 || size.y < 16) && idleAnim) {
        state.update(0.8);
        state.apply(skeleton);
        skeleton.updateWorldTransform();
        skeleton.getBounds(offset, size, temp);
      }

      if (!Number.isFinite(size.x) || !Number.isFinite(size.y) || size.x < 16 || size.y < 16) {
        return { x: -400, y: 0, w: 800, h: 1600 };
      }

      return {
        x: offset.x,
        y: offset.y,
        w: size.x,
        h: size.y
      };
    }

    _computeAutoScale(bounds) {
      const w = Math.max(1, bounds.w);
      const h = Math.max(1, bounds.h);
      const scaleByH = TARGET_HERO_H / h;
      const scaleByW = MAX_HERO_W / w;
      const raw = Math.min(scaleByH, scaleByW);
      return Math.min(1.6, Math.max(0.16, raw));
    }

    _applySkeletonLayout(model) {
      if (!model || !model.skeleton) return;
      const skel = model.skeleton;
      const b = model.bounds;
      const autoScale = model.autoScale;
      const userScale = this.transform.scale;
      const finalScale = autoScale * userScale;
      const flip = this.transform.flip_x ? -1 : 1;

      const moveX = -this.parallax.curX * 13;
      const moveY = -this.parallax.curY * 7;

      const cx = b.x + b.w * 0.5;
      const baseH = b.h * autoScale;
      const maxFitH = VIEWPORT_H - TOP_HEADROOM - BOTTOM_MARGIN;
      const extraSpace = Math.max(0, maxFitH - baseH);
      const baseBottomY = BOTTOM_MARGIN + extraSpace * 0.28;

      // Anchor scale around chest/torso height (~44%) so wheel zoom feels centered and natural
      const anchorRatioY = 0.44;
      const anchorLocalY = b.y + b.h * anchorRatioY;
      const anchorScreenY = baseBottomY + b.h * anchorRatioY * autoScale;

      skel.scaleX = finalScale * flip;
      skel.scaleY = finalScale;
      skel.x = STAGE_CENTER_X + this.transform.x + moveX - cx * (finalScale * flip);
      skel.y = anchorScreenY - this.transform.y - moveY - anchorLocalY * finalScale;
    }

    triggerInteract() {
      const m = this.activeModel;
      if (!m || !m.state || !m.interactAnims || m.interactAnims.length === 0) {
        return null;
      }
      const anim = m.interactAnims[m.interactCursor % m.interactAnims.length];
      m.interactCursor = (m.interactCursor + 1) % m.interactAnims.length;
      m.state.setAnimation(0, anim, false);
      if (m.idleAnim) {
        m.state.addAnimation(0, m.idleAnim, true, 0);
      }
      return anim;
    }

    _startLoop() {
      if (this.rafId) return;
      const tick = (now) => {
        if (!this.visible || !this.activeModel || this.pausedByVisibility) {
          this.rafId = 0;
          return;
        }
        if (!this.lastFrameMs) this.lastFrameMs = now;
        const dt = Math.min(0.05, Math.max(0, (now - this.lastFrameMs) / 1000));
        this.lastFrameMs = now;
        this.renderFrame(dt);
        this.rafId = global.requestAnimationFrame(tick);
      };
      this.rafId = global.requestAnimationFrame(tick);
    }

    _stopLoop() {
      if (this.rafId) {
        global.cancelAnimationFrame(this.rafId);
        this.rafId = 0;
      }
    }

    _clearCanvas() {
      if (!this.gl) return;
      this.gl.clearColor(0, 0, 0, 0);
      this.gl.clear(this.gl.COLOR_BUFFER_BIT);
    }

    renderFrame(dt) {
      const m = this.activeModel;
      if (!m || !this.gl || !this.shader || !this.batcher || !this.skeletonRenderer) return;

      // Smoothly ease mouse parallax (paused cleanly while user drags heroine)
      if (!this.isDragging) {
        this.parallax.curX += (this.parallax.targetX - this.parallax.curX) * 0.085;
        this.parallax.curY += (this.parallax.targetY - this.parallax.curY) * 0.085;
      }

      this.resize();
      this._applySkeletonLayout(m);

      m.state.update(dt * this.speed);
      m.state.apply(m.skeleton);
      m.skeleton.updateWorldTransform();

      const gl = this.gl;
      const spine = global.spine;
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);

      this.shader.bind();
      this.shader.setUniformi(spine.webgl.Shader.SAMPLER, 0);
      this.shader.setUniform4x4f(spine.webgl.Shader.MVP_MATRIX, this.mvp.values);

      this.batcher.begin(this.shader);
      this.skeletonRenderer.draw(this.batcher, m.skeleton);
      this.batcher.end();

      this.shader.unbind();
    }

    _disposeActiveModel() {
      const m = this.activeModel;
      if (!m) return;
      this.activeModel = null;
      this.activeKey = "";
      this._disposeResources(m.glTextures, m.atlas);
    }

    unload() {
      this.cancelPendingLoad();
      this._stopLoop();
      this._disposeActiveModel();
      this._clearCanvas();
      this.setVisible(false);
    }

    dispose() {
      this.unload();
      document.removeEventListener("visibilitychange", this._onVisibilityChange);
      try {
        if (this.batcher) this.batcher.dispose();
      } catch (_) {
        // ignore
      }
      try {
        if (this.shader) this.shader.dispose();
      } catch (_) {
        // ignore
      }
      this.batcher = null;
      this.shader = null;
      this.skeletonRenderer = null;
      this.context = null;
      this.gl = null;
    }
  }

  global.AK_SPINE_STAGE = {
    SpineStage
  };
})(window);
