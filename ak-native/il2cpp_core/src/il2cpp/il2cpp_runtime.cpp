// il2cpp_runtime.cpp — 高层 IL2CPP 反射封装实现
#include "il2cpp_runtime.h"
#include "platform/il2cpp_module.h"

#include <cstdio>
#include <cstring>
#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#endif

namespace il2cpp
{
namespace runtime
{

namespace
{
Il2CppApi g_api;
bool g_ready = false;

const char *DefaultModuleName()
{
#ifdef _WIN32
    return "GameAssembly.dll";
#else
    return "libil2cpp.so";
#endif
}

const char *LastError()
{
#ifdef _WIN32
    static char buf[256];
    snprintf(buf, sizeof(buf), "(windows) module not attached");
    return buf;
#else
    return "(posix) module not attached";
#endif
}

} // namespace

Il2CppApi &Api()
{
    return g_api;
}

bool Ready()
{
    return g_ready && il2cpp_api_has_required_exports(&g_api);
}

bool Init(const char *module_name)
{
    if (g_ready)
        return true;

    const char *name = module_name ? module_name : DefaultModuleName();
    void *handle = il2cpp_module_open(name);
    if (!handle)
    {
        std::fprintf(stderr, "[il2cpp] open module '%s' failed: %s\n", name, LastError());
        return false;
    }

    il2cpp_api_reset(&g_api);
    int n = il2cpp_api_resolve(&g_api, handle);
    std::printf("[il2cpp] module '%s' resolved %d exports\n", name, n);

    g_ready = il2cpp_api_has_required_exports(&g_api);
    if (!g_ready)
    {
        std::fprintf(stderr,
                     "[il2cpp] module '%s' missing required exports "
                     "(domain_get=%d assembly_open=%d thread_current=%d thread_attach=%d thread_detach=%d)\n",
                     name,
                     g_api.il2cpp_domain_get != nullptr ? 1 : 0,
                     g_api.il2cpp_domain_assembly_open != nullptr ? 1 : 0,
                     g_api.il2cpp_thread_current != nullptr ? 1 : 0,
                     g_api.il2cpp_thread_attach != nullptr ? 1 : 0,
                     g_api.il2cpp_thread_detach != nullptr ? 1 : 0);
    }
    return g_ready;
}

bool EnsureAttached()
{
    if (!Ready())
        return false;
    if (g_api.il2cpp_thread_current && g_api.il2cpp_thread_current())
        return true;
    if (!g_api.il2cpp_thread_attach)
        return false;
    auto *domain = Domain();
    if (!domain)
        return false;
    auto *thread = g_api.il2cpp_thread_attach(domain);
    return thread != nullptr;
}

void Detach()
{
    if (!g_ready || !g_api.il2cpp_thread_current)
        return;
    auto *self = g_api.il2cpp_thread_current();
    if (self && g_api.il2cpp_thread_detach)
        g_api.il2cpp_thread_detach(self);
}

Il2CppDomain *Domain()
{
    return g_api.il2cpp_domain_get ? g_api.il2cpp_domain_get() : nullptr;
}

Il2CppAssembly *Assembly(const char *name)
{
    if (!g_ready || !name || !g_api.il2cpp_domain_assembly_open)
        return nullptr;
    auto *dom = Domain();
    if (!dom)
        return nullptr;
    return g_api.il2cpp_domain_assembly_open(dom, name);
}

Il2CppImage *Image(Il2CppAssembly *assembly)
{
    return (assembly && g_api.il2cpp_assembly_get_image) ? g_api.il2cpp_assembly_get_image(assembly) : nullptr;
}

Il2CppImage *Image(const char *assemblyName)
{
    return Image(Assembly(assemblyName));
}

// 以下四个函数使用 std::vector / std::string。定义 IL2CPP_CORE_NO_STL 时整体编译剔除，
// 让产物不引用 libstdc++ 的 STL 目标文件——否则链接器会连带拉入 EH/emutls/pthread，
// 在 DLL 里生成静态 TLS 段（.tls + TLS 回调），使「手动映射（不模拟静态 TLS）」失败。
#ifndef IL2CPP_CORE_NO_STL
std::vector<Il2CppImage *> Images()
{
    std::vector<Il2CppImage *> out;
    if (!g_ready || !g_api.il2cpp_domain_get_assemblies)
        return out;
    auto *dom = Domain();
    if (!dom)
        return out;
    size_t size = 0;
    auto *assemblies = g_api.il2cpp_domain_get_assemblies(dom, &size);
    if (!assemblies)
        return out;
    out.reserve(size);
    for (size_t i = 0; i < size; ++i)
    {
        auto *img = Image(assemblies[i]);
        if (img)
            out.push_back(img);
    }
    return out;
}
#endif

Il2CppClass *ClassFromNS(Il2CppImage *image, const char *ns, const char *name)
{
    if (!image || !name || !g_api.il2cpp_class_from_name)
        return nullptr;
    return g_api.il2cpp_class_from_name(image, ns ? ns : "", name);
}

#ifndef IL2CPP_CORE_NO_STL
Il2CppClass *FindClass(const char *ns, const char *name)
{
    for (auto *img : Images())
    {
        auto *klass = ClassFromNS(img, ns, name);
        if (klass)
            return klass;
    }
    return nullptr;
}

Il2CppClass *FindClass(const char *fullName)
{
    if (!fullName || !*fullName)
        return nullptr;
    std::string s = fullName;
    size_t dot = s.rfind('.');
    if (dot == std::string::npos)
        return FindClass("", fullName);
    return FindClass(s.substr(0, dot).c_str(), s.substr(dot + 1).c_str());
}

std::string ClassFullName(Il2CppClass *klass)
{
    if (!klass)
        return "";
    const char *ns = g_api.il2cpp_class_get_namespace ? g_api.il2cpp_class_get_namespace(klass) : nullptr;
    const char *nm = g_api.il2cpp_class_get_name ? g_api.il2cpp_class_get_name(klass) : nullptr;
    std::string out;
    if (ns && *ns)
    {
        out += ns;
        out += '.';
    }
    out += nm ? nm : "";
    return out;
}
#endif

FieldInfo *ClassField(Il2CppClass *klass, const char *name)
{
    if (!klass || !name || !g_api.il2cpp_class_get_field_from_name)
        return nullptr;
    return g_api.il2cpp_class_get_field_from_name(klass, name);
}

bool ReadField(Il2CppObject *object, FieldInfo *field, void *outValue)
{
    if (!object || !field || !outValue || !g_api.il2cpp_field_get_value)
        return false;
    g_api.il2cpp_field_get_value(object, field, outValue);
    return true;
}

bool ReadStaticField(FieldInfo *field, void *outValue)
{
    if (!field || !outValue || !g_api.il2cpp_field_static_get_value)
        return false;
    g_api.il2cpp_field_static_get_value(field, outValue);
    return true;
}

Il2CppObject *ReadFieldObject(Il2CppObject *object, FieldInfo *field)
{
    if (!field || !g_api.il2cpp_field_get_value_object)
        return nullptr;
    return g_api.il2cpp_field_get_value_object(field, object);
}

bool WriteField(Il2CppObject *object, FieldInfo *field, const void *value)
{
    if (!object || !field || !value || !g_api.il2cpp_field_set_value)
        return false;
    // il2cpp_field_set_value 预期非法输入会静默失败；这里仅做基础判空。
    g_api.il2cpp_field_set_value(object, field, const_cast<void *>(value));
    return true;
}

MethodInfo *ClassMethod(Il2CppClass *klass, const char *name, int argsCount)
{
    if (!klass || !name || !g_api.il2cpp_class_get_method_from_name)
        return nullptr;
    return g_api.il2cpp_class_get_method_from_name(klass, name, argsCount);
}

Il2CppObject *Invoke(MethodInfo *method, void *object, void **params)
{
    if (!method || !g_api.il2cpp_runtime_invoke)
        return nullptr;
    Il2CppException *exc = nullptr;
    auto *ret = g_api.il2cpp_runtime_invoke(method, object, params, &exc);
    if (exc)
    {
        if (g_api.il2cpp_format_exception)
        {
            char emsg[256] = {0};
            g_api.il2cpp_format_exception(exc, emsg, (int)sizeof(emsg) - 1);
            std::fprintf(stderr, "[il2cpp] runtime_invoke threw: %s\n", emsg);
        }
        return nullptr;
    }
    return ret;
}

#ifndef IL2CPP_CORE_NO_STL
std::string DotNetStringToUtf8(Il2CppObject *stringObj)
{
    if (stringObj && g_api.il2cpp_string_chars && g_api.il2cpp_string_length)
    {
        auto *cs = g_api.il2cpp_string_chars((Il2CppString *)stringObj);
        int32_t len = g_api.il2cpp_string_length((Il2CppString *)stringObj);
        if (cs && len > 0)
        {
#ifdef _WIN32
            static_assert(sizeof(Il2CppChar) == sizeof(wchar_t), "Il2CppChar must match UTF-16 wchar_t on Windows");
            int needed = WideCharToMultiByte(CP_UTF8, 0,
                                             reinterpret_cast<const wchar_t *>(cs), len,
                                             nullptr, 0, nullptr, nullptr);
            if (needed > 0)
            {
                std::string out((size_t)needed, '\0');
                int written = WideCharToMultiByte(CP_UTF8, 0,
                                                  reinterpret_cast<const wchar_t *>(cs), len,
                                                  &out[0], needed, nullptr, nullptr);
                if (written > 0)
                {
                    out.resize((size_t)written);
                    return out;
                }
            }
            return std::string();
#else
            std::string out;
            out.reserve((size_t)len);
            for (int32_t i = 0; i < len; ++i)
            {
                uint32_t cp = cs[i];
                if (cp >= 0xD800u && cp <= 0xDBFFu)
                {
                    if (i + 1 < len && cs[i + 1] >= 0xDC00u && cs[i + 1] <= 0xDFFFu)
                    {
                        uint32_t lo = cs[++i];
                        cp = 0x10000u + (((cp - 0xD800u) << 10) | (lo - 0xDC00u));
                    }
                    else
                    {
                        cp = 0xFFFDu;
                    }
                }
                else if (cp >= 0xDC00u && cp <= 0xDFFFu)
                {
                    cp = 0xFFFDu;
                }
                if (cp < 0x80u)
                {
                    out.push_back((char)cp);
                }
                else if (cp < 0x800u)
                {
                    out.push_back((char)(0xC0u | (cp >> 6)));
                    out.push_back((char)(0x80u | (cp & 0x3Fu)));
                }
                else if (cp < 0x10000u)
                {
                    out.push_back((char)(0xE0u | (cp >> 12)));
                    out.push_back((char)(0x80u | ((cp >> 6) & 0x3Fu)));
                    out.push_back((char)(0x80u | (cp & 0x3Fu)));
                }
                else
                {
                    out.push_back((char)(0xF0u | (cp >> 18)));
                    out.push_back((char)(0x80u | ((cp >> 12) & 0x3Fu)));
                    out.push_back((char)(0x80u | ((cp >> 6) & 0x3Fu)));
                    out.push_back((char)(0x80u | (cp & 0x3Fu)));
                }
            }
            return out;
#endif
        }
    }
    return std::string();
}
#endif

int32_t UnboxInt(Il2CppObject *boxed)
{
    if (!boxed || !g_api.il2cpp_object_unbox)
        return 0;
    void *p = g_api.il2cpp_object_unbox(boxed);
    if (!p)
        return 0;
    int32_t v = 0;
    std::memcpy(&v, p, sizeof(v));
    return v;
}

} // namespace runtime
} // namespace il2cpp