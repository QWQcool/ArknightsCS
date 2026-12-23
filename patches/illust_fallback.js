(function () {
    "use strict";

    const cfg = {
        enabled: true,
        default_fallback_e1: "arts/characters/char_002_amiya/illust_char_002_amiya_1",
        default_fallback_e2: "arts/characters/char_002_amiya/illust_char_002_amiya_2",
        custom_illust_dir_abs: "",
        missing_use_placeholder_png: false,
        placeholder_png: "_placeholder.png",
        overrides: {},
        native_delay: 1500,
    };

    const classCache = new Map();
    const spriteCache = new Map();
    let hooksReady = false;
    let initError = null;
    let activeLoad = null;

    function listenConf() {
        recv("conf", function (msg) {
            if (msg && msg.k !== undefined) {
                cfg[msg.k] = msg.v;
            }
            listenConf();
        });
    }
    listenConf();

    function findClass(fullName) {
        if (classCache.has(fullName)) {
            return classCache.get(fullName);
        }
        for (const asm of Il2Cpp.domain.assemblies) {
            const cls = asm.image.tryClass(fullName);
            if (cls && !cls.isNull()) {
                classCache.set(fullName, cls);
                return cls;
            }
        }
        classCache.set(fullName, null);
        return null;
    }

    function normalizePath(p) {
        if (!p) return "";
        return String(p).replace(/\\/g, "/");
    }

    function joinPath(dir, name) {
        if (!name) return "";
        const n = normalizePath(name);
        if (/^[a-zA-Z]:\//.test(n) || n.startsWith("/")) {
            return n;
        }
        const d = normalizePath(dir).replace(/\/+$/, "");
        return d ? `${d}/${n.replace(/^\/+/, "")}` : n;
    }

    function fileExists(absPath) {
        if (!absPath) return false;
        try {
            const f = new File(absPath, "rb");
            f.close();
            return true;
        } catch (_) {
            return false;
        }
    }

    function resolvePngPath(charId, illustId, wasMissing) {
        const dir = cfg.custom_illust_dir_abs;
        if (!dir) return null;

        if (illustId) {
            const p1 = joinPath(dir, `${illustId}.png`);
            if (fileExists(p1)) return p1;
        }
        if (charId) {
            const p2 = joinPath(dir, `${charId}.png`);
            if (fileExists(p2)) return p2;
        }
        const overrides = cfg.overrides || {};
        if (illustId && overrides[illustId]) {
            const p3 = joinPath(dir, overrides[illustId]);
            if (fileExists(p3)) return p3;
        }
        if (charId && overrides[charId]) {
            const p4 = joinPath(dir, overrides[charId]);
            if (fileExists(p4)) return p4;
        }
        if (wasMissing && cfg.missing_use_placeholder_png && cfg.placeholder_png) {
            const p5 = joinPath(dir, cfg.placeholder_png);
            if (fileExists(p5)) return p5;
        }
        return null;
    }

    function makeValueType(cls, writeFloats) {
        const ptr = Memory.alloc(Math.max(16, cls.valueTypeSize));
        for (let i = 0; i < writeFloats.length; i++) {
            ptr.add(i * 4).writeFloat(writeFloats[i]);
        }
        return new Il2Cpp.ValueType(ptr, cls.type);
    }

    function loadCustomSprite(pngPath) {
        if (spriteCache.has(pngPath)) {
            return spriteCache.get(pngPath);
        }
        const texClass = findClass("UnityEngine.Texture2D");
        const imgConvClass = findClass("UnityEngine.ImageConversion");
        const spriteClass = findClass("UnityEngine.Sprite");
        const rectClass = findClass("UnityEngine.Rect");
        const vec2Class = findClass("UnityEngine.Vector2");
        if (!texClass || !imgConvClass || !spriteClass || !rectClass || !vec2Class) {
            throw new Error("Missing UnityEngine classes for PNG sprite loading");
        }

        const buf = File.readAllBytes(pngPath);
        if (!buf || buf.byteLength === 0) {
            throw new Error(`Empty PNG file: ${pngPath}`);
        }
        const byteArr = Il2Cpp.array(Il2Cpp.corlib.class("System.Byte"), buf.byteLength);
        byteArr.elements.handle.writeByteArray(buf);

        const tex = texClass.alloc();
        tex.method(".ctor", 2).overload("System.Int32", "System.Int32").invoke(2, 2);

        const loaded = imgConvClass.method("LoadImage", 3).invoke(tex, byteArr, false);
        if (!loaded) {
            throw new Error(`ImageConversion.LoadImage failed for ${pngPath}`);
        }

        const w = tex.method("get_width", 0).invoke();
        const h = tex.method("get_height", 0).invoke();

        const rect = makeValueType(rectClass, [0, 0, w, h]);
        const pivot = makeValueType(vec2Class, [0.5, 0.5]);

        let sprite = null;
        try {
            sprite = spriteClass
                .method("Create", 4)
                .overload("UnityEngine.Texture2D", "UnityEngine.Rect", "UnityEngine.Vector2", "System.Single")
                .invoke(tex, rect, pivot, 100.0);
        } catch (e) {
            const vec4Class = findClass("UnityEngine.Vector4");
            if (!vec4Class) throw e;
            const border = makeValueType(vec4Class, [0, 0, 0, 0]);
            sprite = spriteClass
                .method("CreateSprite_Injected", 8)
                .invoke(
                    tex,
                    Il2Cpp.reference(rect),
                    Il2Cpp.reference(pivot),
                    100.0,
                    0,
                    0,
                    Il2Cpp.reference(border),
                    false
                );
        }

        if (!sprite || sprite.isNull()) {
            throw new Error(`Sprite.Create returned null for ${pngPath}`);
        }

        const texHandle = tex.ref(true);
        const spriteHandle = sprite.ref(true);
        const entry = { sprite, tex, texHandle, spriteHandle, width: w, height: h };
        spriteCache.set(pngPath, entry);
        return entry;
    }

    function readSafeStringField(obj, fieldName) {
        try {
            const f = obj.tryField(fieldName);
            if (!f) return "";
            const val = f.value;
            if (!val || (typeof val.isNull === "function" && val.isNull())) return "";
            return typeof val.content === "string" ? val.content : "";
        } catch (_) {
            return "";
        }
    }

    function extractSkinIds(skinVal) {
        let charId = "";
        let illustId = "";
        if (!skinVal) return { charId, illustId };

        try {
            charId = readSafeStringField(skinVal, "charId");
            illustId = readSafeStringField(skinVal, "illustId");
            const skinId = readSafeStringField(skinVal, "skinId");
            if (!charId && skinId) {
                charId = skinId.split("#")[0].split("@")[0];
            }
            if (!charId || !illustId) {
                const cls = skinVal.type ? skinVal.type.class : skinVal.class;
                if (cls) {
                    for (const field of cls.fields) {
                        if (field.isStatic || field.type.name !== "System.String") continue;
                        const s = readSafeStringField(skinVal, field.name);
                        if (!s) continue;
                        if (!illustId && s.startsWith("illust_")) {
                            illustId = s;
                        } else if (!charId && s.startsWith("char_")) {
                            charId = s.split("#")[0].split("@")[0];
                        }
                    }
                }
            }
        } catch (_) {
            // ignore inspection errors
        }
        return { charId, illustId };
    }

    function listSkinFields() {
        const cls = findClass("Torappu.CharUISkinStruct");
        if (!cls) return [];
        return cls.fields.filter((f) => !f.isStatic).map((f) => `${f.type.name} ${f.name}`);
    }

    function installHooks() {
        if (!cfg.enabled) {
            console.log("[illust_fallback] disabled by config");
            hooksReady = true;
            return;
        }

        const abMgrClass = findClass("Torappu.Resource.AB.ABResourceManager");
        const loaderClass = findClass("Torappu.UI.UICharacterIllustLoader");
        if (!abMgrClass || !loaderClass) {
            throw new Error(
                `Required classes missing: ABResourceManager=${!!abMgrClass}, UICharacterIllustLoader=${!!loaderClass}`
            );
        }

        const illustPathRe = /^arts\/characters\/([^/]+)\/(illust_[^/]+)$/i;

        // Hook 1: ABResourceManager.Load(string)
        const loadMethod = abMgrClass.method("Load", 1).overload("System.String");
        loadMethod.implementation = function (pathStr) {
            try {
                const rawPath = pathStr && !pathStr.isNull() ? pathStr.content : "";
                const m = rawPath ? illustPathRe.exec(rawPath) : null;
                if (m) {
                    const charId = m[1];
                    const illustId = m[2];
                    let wasMissing = false;
                    const exists = this.method("CheckExists", 1).invoke(pathStr);
                    if (!exists) {
                        wasMissing = true;
                        const fallbackPath = illustId.endsWith("_2")
                            ? cfg.default_fallback_e2
                            : cfg.default_fallback_e1;
                        activeLoad = { charId, illustId, wasMissing };
                        console.log(`[illust_fallback] missing ${rawPath} -> fallback ${fallbackPath}`);
                        return this.method("Load", 1).overload("System.String").invoke(Il2Cpp.string(fallbackPath));
                    }
                    activeLoad = { charId, illustId, wasMissing: false };
                }
            } catch (e) {
                console.log(`[illust_fallback] ABResourceManager.Load hook err: ${e}`);
            }
            return this.method("Load", 1).overload("System.String").invoke(pathStr);
        };

        // Hook 2: UICharacterIllustLoader.ControllerOnlyLoadChrIllust(CharUISkinStruct, Transform)
        const ctrlLoad = loaderClass.method("ControllerOnlyLoadChrIllust", 2);
        ctrlLoad.implementation = function (skin, parent) {
            activeLoad = null;
            const img = this.method("ControllerOnlyLoadChrIllust", 2).invoke(skin, parent);
            try {
                if (!img || img.isNull()) {
                    return img;
                }
                const fromSkin = extractSkinIds(skin);
                const fromLoad = activeLoad || { charId: "", illustId: "", wasMissing: false };
                const charId = fromLoad.charId || fromSkin.charId;
                const illustId = fromLoad.illustId || fromSkin.illustId;
                const wasMissing = !!fromLoad.wasMissing;

                const pngPath = resolvePngPath(charId, illustId, wasMissing);
                if (pngPath) {
                    const entry = loadCustomSprite(pngPath);
                    if (entry && entry.sprite && !entry.sprite.isNull()) {
                        img.method("set_sprite", 1).invoke(entry.sprite);
                        try {
                            img.method("set_material", 1).invoke(NULL);
                        } catch (e) {
                            console.log(`[illust_fallback] set_material warn: ${e}`);
                        }
                        try {
                            img.method("set_preserveAspect", 1).invoke(true);
                        } catch (e) {
                            console.log(`[illust_fallback] set_preserveAspect warn: ${e}`);
                        }
                        console.log(
                            `[illust_fallback] custom PNG applied: ${illustId || charId} <- ${pngPath} (${entry.width}x${entry.height})`
                        );
                    }
                }
            } catch (e) {
                console.log(`[illust_fallback] ControllerOnlyLoadChrIllust hook err: ${e}`);
            } finally {
                activeLoad = null;
            }
            return img;
        };

        hooksReady = true;
        console.log(
            `[illust_fallback] hooks installed (E1=${cfg.default_fallback_e1}, E2=${cfg.default_fallback_e2}, dir=${cfg.custom_illust_dir_abs})`
        );
    }

    async function waitAndInit() {
        const start = Date.now();
        let found = false;
        for (let i = 0; i < 150; i++) {
            if (Process.findModuleByName("GameAssembly.dll") !== null) {
                found = true;
                break;
            }
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        if (!found) {
            initError = "GameAssembly.dll not found within 15s";
            console.log(`[illust_fallback] err: ${initError}`);
            return;
        }
        const delay = typeof cfg.native_delay === "number" && cfg.native_delay > 0 ? cfg.native_delay : 1500;
        const remaining = delay - (Date.now() - start);
        if (remaining > 0) {
            await new Promise((resolve) => setTimeout(resolve, remaining));
        }
        Il2Cpp.perform(function () {
            try {
                installHooks();
            } catch (e) {
                initError = String(e && e.stack ? e.stack : e);
                console.log(`[illust_fallback] init error: ${initError}`);
            }
        });
    }

    rpc.exports = {
        getStatus: function () {
            return { hooksReady, initError };
        },
        selfTest: function () {
            if (!hooksReady) {
                return { ok: false, hooksReady, error: initError || "hooks not ready yet" };
            }
            return new Promise((resolve) => {
                Il2Cpp.perform(function () {
                    Il2Cpp.mainThread.schedule(function () {
                        try {
                            const placeholderPath = joinPath(cfg.custom_illust_dir_abs, cfg.placeholder_png);
                            const exists = fileExists(placeholderPath);
                            if (!exists) {
                                resolve({
                                    ok: false,
                                    hooksReady,
                                    error: `placeholder PNG not found: ${placeholderPath}`,
                                });
                                return;
                            }
                            const entry = loadCustomSprite(placeholderPath);
                            const skinFields = listSkinFields();
                            resolve({
                                ok: true,
                                hooksReady,
                                placeholderPath,
                                spriteWidth: entry.width,
                                spriteHeight: entry.height,
                                skinFields,
                                fallbackE1: cfg.default_fallback_e1,
                                fallbackE2: cfg.default_fallback_e2,
                                resolved618E2: resolvePngPath("char_618_acrbot", "illust_char_618_acrbot_2", true),
                                error: null,
                            });
                        } catch (e) {
                            resolve({
                                ok: false,
                                hooksReady,
                                error: String(e && e.stack ? e.stack : e),
                            });
                        }
                    });
                });
            });
        },
    };

    setTimeout(function () {
        waitAndInit();
    }, 100);
})();
