// watch.cpp — 字段监视与编辑
// ============================================================================
// 线程分工（这是本文件唯一需要看懂的东西）：
//   ArkWatchRefresh()       Worker 线程   → 读值、填缓存。UI 只读缓存，绝不自己碰托管堆
//   ArkWatchApplyWrites()   游戏线程       → 把 UI 收集的待写入真正写下去
//   ArkPanelWatch()         渲染线程       → 只画缓存 + 收集请求
//
// ★ 对象必须用 gchandle 钉住。裸 Il2CppObject* 不是 GC 根，
//   对象被回收后你读到的是一块自由链垃圾（内容非 0 ⇒ 看起来"还活着"），
//   然后就是一次莫名其妙的访问违例。
// ============================================================================
#include "panels/panels.h"
#include "core/log.h"
#include "core/reflect.h"
#include "core/taskbus.h"
#include "core/guard.h"
#include "mod_config.h"
#include "il2cpp/il2cpp_runtime.h"

#include <imgui.h>
#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <unordered_map>
#include <vector>

namespace ir = il2cpp::runtime;

struct ArkWatchEntry
{
    uint64_t     id;
    char         classFull[192];
    char         fieldName[96];
    Il2CppClass *klass;
    FieldInfo   *field;
    uint32_t     objHandle;      // gchandle（0 = 静态字段或无对象）
    int          isStatic;
    int          kind;

    char         value[192];     // Worker 刷新，UI 只读
    char         editBuf[64];    // 保留字段（UI 侧按 id 独立维护缓冲）
    int          editing;

    volatile LONG writePending;
    double        writeValue;
};

static std::mutex            g_watchMu;
static ArkWatchEntry         g_watch[MOD_WATCH_MAX];
static int                   g_watchCount = 0;
static uint64_t              g_nextWatchId = 1;
static std::vector<uint32_t> g_pendingFreeHandles;
// 仅在渲染线程访问的每行编辑缓冲，按稳定 id 索引避免删除后串行。
static std::unordered_map<uint64_t, std::array<char, 64>> g_uiEditBufs;

static void FlushPendingWatchHandlesOnAttachedThread(bool allowTempAttach)
{
    if (!ir::Ready() || !ir::Domain())
        return;
    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_gchandle_free)
        return;

    bool attachedTemporarily = false;
    Il2CppThread *th = nullptr;
    if (api.il2cpp_thread_current)
    {
        if (!api.il2cpp_thread_current())
        {
            if (!allowTempAttach || !api.il2cpp_thread_attach)
                return;
            th = api.il2cpp_thread_attach(ir::Domain());
            if (!th)
                return;
            attachedTemporarily = true;
        }
    }
    else if (!allowTempAttach)
    {
        return;
    }

    std::vector<uint32_t> toFree;
    {
        std::lock_guard<std::mutex> lk(g_watchMu);
        if (g_pendingFreeHandles.empty())
        {
            if (attachedTemporarily && th && api.il2cpp_thread_detach)
                api.il2cpp_thread_detach(th);
            return;
        }
        toFree.swap(g_pendingFreeHandles);
    }

    for (uint32_t h : toFree)
    {
        if (h != 0)
            api.il2cpp_gchandle_free(h);
    }

    if (attachedTemporarily && th && api.il2cpp_thread_detach)
        api.il2cpp_thread_detach(th);
}

int ArkWatchCount()
{
    std::lock_guard<std::mutex> lk(g_watchMu);
    return g_watchCount;
}

bool ArkWatchAdd(const char *classFullName, const char *fieldName,
                 Il2CppObject *instance, bool isStatic)
{
    if (!classFullName || !fieldName) return false;

    const ArkClassEntry *ce = ArkReflectFindClass(classFullName);
    Il2CppClass *klass = ce ? ce->klass : nullptr;
    FieldInfo *f = klass ? ArkReflectFindField(klass, fieldName, nullptr) : nullptr;
    if (!f)
    {
        Log("[watch] 找不到字段 %s::%s", classFullName, fieldName);
        return false;
    }

    const bool effStatic = isStatic || ArkReflectIsStaticField(f);
    Il2CppApi &api = ir::Api();
    Il2CppType *t = api.il2cpp_field_get_type ? api.il2cpp_field_get_type(f) : nullptr;
    const int kind = (int)ArkReflectKindOf(t);

    std::lock_guard<std::mutex> lk(g_watchMu);
    if (g_watchCount >= MOD_WATCH_MAX)
    {
        Log("[watch] 槽位满（%d）", MOD_WATCH_MAX);
        return false;
    }

    // 去重：同一个 (类,字段,对象) 只留一条
    for (int i = 0; i < g_watchCount; ++i)
    {
        if (strcmp(g_watch[i].classFull, classFullName) != 0) continue;
        if (strcmp(g_watch[i].fieldName, fieldName) != 0) continue;
        if (effStatic && g_watch[i].isStatic) return true;
        Il2CppObject *cur = (g_watch[i].objHandle && api.il2cpp_gchandle_get_target)
                                ? api.il2cpp_gchandle_get_target(g_watch[i].objHandle) : nullptr;
        if (!effStatic && cur == instance) return true;
    }

    uint32_t handle = 0;
    if (instance && !effStatic)
    {
        if (!api.il2cpp_gchandle_new || !api.il2cpp_gchandle_get_target || !api.il2cpp_gchandle_free)
        {
            Log("[watch] WARN: GCHandle API 不完整，无法监视实例字段 %s::%s", classFullName, fieldName);
            return false;
        }
        handle = api.il2cpp_gchandle_new(instance, true);
    }

    ArkWatchEntry *e = &g_watch[g_watchCount];
    memset(e, 0, sizeof(*e));
    e->id = g_nextWatchId++;
    strcpy_s(e->classFull, sizeof(e->classFull), classFullName);
    strcpy_s(e->fieldName, sizeof(e->fieldName), fieldName);
    e->klass = klass;
    e->field = f;
    e->isStatic = effStatic ? 1 : 0;
    e->kind = kind;
    e->objHandle = handle;

    ++g_watchCount;
    Log("[watch] + #%llu %s::%s（%s，obj=%p）", (unsigned long long)e->id,
        classFullName, fieldName, effStatic ? "静态" : "实例", (void *)instance);
    return true;
}

static void WatchRemoveById(uint64_t id)
{
    {
        std::lock_guard<std::mutex> lk(g_watchMu);
        for (int i = 0; i < g_watchCount; ++i)
        {
            if (g_watch[i].id != id)
                continue;
            if (g_watch[i].objHandle)
                g_pendingFreeHandles.push_back(g_watch[i].objHandle);
            if (i != g_watchCount - 1)
                g_watch[i] = g_watch[g_watchCount - 1];
            memset(&g_watch[g_watchCount - 1], 0, sizeof(ArkWatchEntry));
            --g_watchCount;
            break;
        }
    }
    FlushPendingWatchHandlesOnAttachedThread(false);
}

void ArkWatchClearAll()
{
    {
        std::lock_guard<std::mutex> lk(g_watchMu);
        for (int i = 0; i < g_watchCount; ++i)
        {
            if (g_watch[i].objHandle)
                g_pendingFreeHandles.push_back(g_watch[i].objHandle);
            memset(&g_watch[i], 0, sizeof(ArkWatchEntry));
        }
        g_watchCount = 0;
    }
    // 仅在当前线程已附加或关停时释放句柄；未附加的渲染线程会留给 Worker/游戏线程安全释放。
    FlushPendingWatchHandlesOnAttachedThread(false);
}

// ================================================================ Worker 侧
void ArkWatchRefresh()
{
    FlushPendingWatchHandlesOnAttachedThread(false);

    std::lock_guard<std::mutex> lk(g_watchMu);
    if (g_watchCount <= 0) return;

    Il2CppApi &api = ir::Api();
    for (int i = 0; i < g_watchCount; ++i)
    {
        ArkWatchEntry *e = &g_watch[i];
        if (!e->field) continue;

        Il2CppObject *obj = nullptr;
        if (!e->isStatic && e->objHandle && api.il2cpp_gchandle_get_target)
            obj = api.il2cpp_gchandle_get_target(e->objHandle);

        if (!e->isStatic && !obj)
        {
            strcpy_s(e->value, sizeof(e->value), "(对象已失效)");
            continue;
        }

        char buf[192];
        const int rc = ArkReflectReadFieldText(e->field, e->isStatic ? nullptr : obj, buf, sizeof(buf));
        if (rc == 0)
            strcpy_s(e->value, sizeof(e->value), buf);
        else
            _snprintf_s(e->value, sizeof(e->value), _TRUNCATE, "(读取失败 %d)", rc);
    }
}

void ArkWatchApplyWrites()
{
    FlushPendingWatchHandlesOnAttachedThread(false);

    std::lock_guard<std::mutex> lk(g_watchMu);
    for (int i = 0; i < g_watchCount; ++i)
    {
        ArkWatchEntry *e = &g_watch[i];
        if (InterlockedExchange(&e->writePending, 0) == 0) continue;
        if (!e->field) continue;

        Il2CppApi &api = ir::Api();
        Il2CppObject *obj = nullptr;
        if (!e->isStatic && e->objHandle && api.il2cpp_gchandle_get_target)
            obj = api.il2cpp_gchandle_get_target(e->objHandle);
        if (!e->isStatic && !obj) continue;

        ArkGuardSetAction("watch.write");
        if (ArkReflectWriteFieldNum(e->field, e->isStatic ? nullptr : obj, e->writeValue))
            Log("[watch] 写入 %s::%s = %.6g", e->classFull, e->fieldName, e->writeValue);
        else
            Log("[watch] WARN: %s::%s 类型不支持直接写", e->classFull, e->fieldName);
    }
}

// ================================================================ UI
// 待写入请求：使用稳定 monotonic id + 字段/句柄快照，防止删除项导致移位错写。
struct WriteReq
{
    uint64_t   id;
    FieldInfo *field;
    uint32_t   objHandle;
    double     value;
};

static void WriteTask(void *ud)
{
    WriteReq *r = (WriteReq *)ud;
    if (!r) return;

    FlushPendingWatchHandlesOnAttachedThread(false);
    {
        std::lock_guard<std::mutex> lk(g_watchMu);
        ArkWatchEntry *target = nullptr;
        for (int i = 0; i < g_watchCount; ++i)
        {
            if (g_watch[i].id == r->id)
            {
                target = &g_watch[i];
                break;
            }
        }
        if (!target || target->field != r->field || target->objHandle != r->objHandle)
        {
            Log("[watch] 跳过过期写入任务（监视项 #%llu 已被删除或变更）", (unsigned long long)r->id);
        }
        else if (target->field)
        {
            Il2CppApi &api = ir::Api();
            Il2CppObject *obj = nullptr;
            if (!target->isStatic && target->objHandle && api.il2cpp_gchandle_get_target)
                obj = api.il2cpp_gchandle_get_target(target->objHandle);

            if (target->isStatic || obj)
            {
                ArkGuardSetAction("watch.write");
                if (ArkReflectWriteFieldNum(target->field, target->isStatic ? nullptr : obj, r->value))
                    Log("[watch] 写入 #%llu %s::%s = %.6g", (unsigned long long)target->id,
                        target->classFull, target->fieldName, r->value);
                else
                    Log("[watch] WARN: #%llu %s::%s 类型不支持直接写", (unsigned long long)target->id,
                        target->classFull, target->fieldName);
            }
        }
    }
    free(r);
}

static void PostWrite(uint64_t id, FieldInfo *field, uint32_t objHandle, double value)
{
    WriteReq *r = (WriteReq *)malloc(sizeof(WriteReq));
    if (!r) return;
    r->id = id;
    r->field = field;
    r->objHandle = objHandle;
    r->value = value;
    if (!ArkTaskPost(WriteTask, r, "watch.write"))
        free(r);
}

static const char *KindName(int k)
{
    switch (k)
    {
    case VK_BOOL:   return "bool";
    case VK_INT:    return "int";
    case VK_LONG:   return "long";
    case VK_FLOAT:  return "float";
    case VK_DOUBLE: return "double";
    case VK_STRING: return "string";
    case VK_OBJECT: return "object";
    case VK_STRUCT: return "struct";
    default:        return "?";
    }
}

void ArkPanelWatch()
{
    ImGui::TextDisabled("值由后台线程每秒刷新；改动立即生效（投递到游戏线程写入）");
    ImGui::SameLine();
    if (ImGui::Button("全部清空")) ArkWatchClearAll();
    ImGui::SameLine();
    ImGui::TextDisabled("共 %d / %d", ArkWatchCount(), MOD_WATCH_MAX);

    // ---- 手动添加 ----
    static char sCls[192] = { 0 };
    static char sFld[96] = { 0 };
    static char sObj[32] = { 0 };

    if (ImGui::CollapsingHeader("手动添加（类.字段 + 可选对象指针）"))
    {
        ImGui::SetNextItemWidth(360);
        ImGui::InputTextWithHint("##cls", "命名空间.类名", sCls, sizeof(sCls));
        ImGui::SameLine();
        ImGui::SetNextItemWidth(200);
        ImGui::InputTextWithHint("##fld", "字段名（精确）", sFld, sizeof(sFld));
        ImGui::SameLine();
        ImGui::SetNextItemWidth(160);
        ImGui::InputTextWithHint("##obj", "对象指针 0x...", sObj, sizeof(sObj));

        if (ImGui::Button("添加"))
        {
            Il2CppObject *inst = nullptr;
            if (sObj[0])
            {
                unsigned long long v = 0;
                sscanf_s(sObj, "%llx", &v);
                inst = (Il2CppObject *)(uintptr_t)v;
            }
            if (ArkWatchAdd(sCls, sFld, inst, inst == nullptr))
                sFld[0] = 0;
        }
        ImGui::SameLine();
        ImGui::TextDisabled("不填对象指针 = 按静态字段处理");
    }

    // ---- 列表快照（在锁内拷贝，避免渲染与 Worker/游戏线程竞态）----
    struct WatchRowSnap
    {
        uint64_t   id;
        char       classFull[192];
        char       fieldName[96];
        FieldInfo *field;
        uint32_t   objHandle;
        int        isStatic;
        int        kind;
        char       value[192];
    };
    std::vector<WatchRowSnap> rows;
    {
        std::lock_guard<std::mutex> lk(g_watchMu);
        rows.reserve((size_t)g_watchCount);
        for (int i = 0; i < g_watchCount; ++i)
        {
            const ArkWatchEntry &e = g_watch[i];
            WatchRowSnap r{};
            r.id = e.id;
            memcpy(r.classFull, e.classFull, sizeof(r.classFull));
            memcpy(r.fieldName, e.fieldName, sizeof(r.fieldName));
            r.field = e.field;
            r.objHandle = e.objHandle;
            r.isStatic = e.isStatic;
            r.kind = e.kind;
            memcpy(r.value, e.value, sizeof(r.value));
            rows.push_back(r);
        }
    }

    if (rows.empty())
    {
        g_uiEditBufs.clear();
        ImGui::Spacing();
        ImGui::TextDisabled("还没有监视项。去「类浏览器」里点某个字段右侧的「监视」。");
        return;
    }

    uint64_t pendingRemoveId = 0;
    if (ImGui::BeginTable("##watch", 5,
                          ImGuiTableFlags_Borders | ImGuiTableFlags_RowBg |
                          ImGuiTableFlags_ScrollY | ImGuiTableFlags_Resizable))
    {
        ImGui::TableSetupColumn("目标", ImGuiTableColumnFlags_WidthStretch);
        ImGui::TableSetupColumn("类型", ImGuiTableColumnFlags_WidthFixed, 60.f);
        ImGui::TableSetupColumn("当前值", ImGuiTableColumnFlags_WidthStretch);
        ImGui::TableSetupColumn("写入", ImGuiTableColumnFlags_WidthFixed, 210.f);
        ImGui::TableSetupColumn("", ImGuiTableColumnFlags_WidthFixed, 44.f);
        ImGui::TableSetupScrollFreeze(0, 1);
        ImGui::TableHeadersRow();

        for (size_t i = 0; i < rows.size(); ++i)
        {
            const WatchRowSnap &e = rows[i];
            ImGui::PushID((int)(e.id & 0x7FFFFFFFu));
            ImGui::TableNextRow();

            ImGui::TableNextColumn();
            ImGui::TextDisabled("%s", e.classFull);
            ImGui::SameLine(0, 2);
            ImGui::TextColored(ImVec4(0.85f, 0.9f, 1.0f, 1), ".%s", e.fieldName);
            if (e.isStatic)
            {
                ImGui::SameLine(0, 4);
                ImGui::TextColored(ImVec4(0.55f, 0.8f, 1.f, 1), "[S]");
            }

            ImGui::TableNextColumn();
            ImGui::TextDisabled("%s", KindName(e.kind));

            ImGui::TableNextColumn();
            ImGui::TextUnformatted(e.value);

            ImGui::TableNextColumn();
            const bool writable = (e.kind == VK_BOOL || e.kind == VK_INT ||
                                   e.kind == VK_LONG || e.kind == VK_FLOAT ||
                                   e.kind == VK_DOUBLE);
            if (!writable)
            {
                ImGui::TextDisabled("只读");
            }
            else if (e.kind == VK_BOOL)
            {
                bool b = (strcmp(e.value, "true") == 0);
                if (ImGui::Checkbox("##b", &b))
                    PostWrite(e.id, e.field, e.objHandle, b ? 1.0 : 0.0);
            }
            else
            {
                auto &editBuf = g_uiEditBufs[e.id];
                ImGui::SetNextItemWidth(120);
                if (ImGui::InputText("##v", editBuf.data(), editBuf.size(),
                                     ImGuiInputTextFlags_EnterReturnsTrue |
                                     ImGuiInputTextFlags_CharsScientific))
                {
                    PostWrite(e.id, e.field, e.objHandle, atof(editBuf.data()));
                    editBuf[0] = 0;
                }
                ImGui::SameLine();
                if (ImGui::SmallButton("写"))
                {
                    PostWrite(e.id, e.field, e.objHandle, atof(editBuf.data()));
                    editBuf[0] = 0;
                }
            }

            ImGui::TableNextColumn();
            if (ImGui::SmallButton("×"))
                pendingRemoveId = e.id;

            ImGui::PopID();
        }
        ImGui::EndTable();
    }

    if (pendingRemoveId != 0)
    {
        g_uiEditBufs.erase(pendingRemoveId);
        WatchRemoveById(pendingRemoveId);
    }
}
