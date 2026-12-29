// il2cpp_hook.cpp — IL2CPP 方法挂钩实现（x64 函数体 detour）
#include "hook/il2cpp_hook.h"
#include "il2cpp/il2cpp_runtime.h"

#include <windows.h>
#include <tlhelp32.h>
#include <climits>
#include <cstdarg>
#include <cstdio>
#include <cstring>

namespace il2cpp
{
namespace hook
{

namespace
{

LogFn g_log = nullptr;

void HLog(const char *fmt, ...)
{
    if (!g_log)
        return;
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof(buf), fmt, ap);
    va_end(ap);
    g_log(buf);
}

// ---- 最小 x86-64 指令长度解析（只覆盖函数头常见 prologue 形态）----
int ModrmLen(const BYTE *p, int i)
{
    BYTE m = p[i];
    int mod = m >> 6, rm = m & 7, end = i + 1;
    if (mod != 3 && rm == 4)
    {
        // 有 SIB 字节
        end++;
        // mod=0 且 SIB.base=101 -> [disp32] 绝对寻址（**不是** RIP 相对，克隆时无需重定位）
        BYTE sib = p[i + 1];
        if (mod == 0 && (sib & 7) == 5)
            end += 4;
    }
    // ★ 注意：这里绝不能 return —— SIB 之外还要再算 mod 的位移字节
    //   （mod=01 disp8 / mod=02 disp32）。2026-10-12 踩过：早退导致
    //   `mov [rsp+8],rbx`（48 89 5C 24 08）被算成 3 字节而非 5 字节。
    if (mod == 1)
        end += 1;
    else if (mod == 2)
        end += 4;
    else if (mod == 0 && rm == 5)
        end += 4; // RIP-rel disp32
    return end;
}

// 返回指令总长度；无法解码返回 -1。rel=true 表示该指令是相对位移跳转/调用。
int InsnLen(const BYTE *c, int i, bool *rel)
{
    const int LIM = 15;
    int j = i;
    *rel = false;
    while (j < i + LIM)
    {
        BYTE pr = c[j];
        if (pr == 0xF0 || pr == 0xF2 || pr == 0xF3 || pr == 0x2E || pr == 0x36 || pr == 0x3E || pr == 0x26 ||
            pr == 0x64 || pr == 0x65 || pr == 0x66 || pr == 0x67)
        {
            j++;
            continue;
        }
        break;
    }
    bool rexW = false, has66 = false;
    if (j < i + LIM && c[j] >= 0x40 && c[j] <= 0x4F)
    {
        if (c[j] & 8)
            rexW = true;
        j++;
    }
    for (int k = i; k < j; ++k)
        if (c[k] == 0x66)
            has66 = true;
    if (j >= i + LIM)
        return -1;
    int o = j;
    BYTE b = c[o];
    // 相对跳转：须在操作码起点判定
    if (b == 0xE8 || b == 0xE9)
    {
        *rel = true;
        return o + 5 - i;
    }
    if (b == 0xEB)
    {
        *rel = true;
        return o + 2 - i;
    }
    if (b >= 0x70 && b <= 0x7F)
    {
        *rel = true;
        return o + 2 - i;
    }
    if (b == 0x0F)
    {
        if (c[o + 1] >= 0x80 && c[o + 1] <= 0x8F)
        {
            *rel = true;
            return o + 6 - i;
        }
        return -1;
    }
    switch (b)
    {
    case 0xC3: case 0xC9: case 0x90: case 0xF4: case 0xF8: case 0xF9: case 0xCC: case 0xF5:
    case 0x98: case 0x99: case 0x9B: case 0x9E: case 0x9C: case 0x9D: return o + 1 - i;
    case 0xC2: case 0xCA: return o + 3 - i;
    case 0x6A: return o + 2 - i;
    case 0x68: return o + 1 + ((has66 && !rexW) ? 2 : 4) - i;
    case 0x6B: return (ModrmLen(c, o + 1) - i) + 1;
    case 0x69: return (ModrmLen(c, o + 1) - i) + ((has66 && !rexW) ? 2 : 4);
    case 0x80: case 0x82: case 0x83: case 0xC0: case 0xC1: case 0xC6:
        return (ModrmLen(c, o + 1) - i) + 1;
    case 0x81: case 0xC7:
        return (ModrmLen(c, o + 1) - i) + ((has66 && !rexW) ? 2 : 4);
    default: break;
    }
    if (b >= 0x50 && b <= 0x5F)
        return o + 1 - i; // push/pop reg
    if (b >= 0x91 && b <= 0x96)
        return o + 1 - i; // xchg reg,rax
    if (b >= 0xB8 && b <= 0xBF)
        return o + 1 + (rexW ? 8 : (has66 ? 2 : 4)) - i;
    switch (b)
    {
    case 0x88: case 0x89: case 0x8A: case 0x8B: case 0x8C: case 0x8D: case 0x8E:
    case 0x8F: case 0x63: case 0xFF: case 0x01: case 0x03: case 0x29: case 0x2B:
        return ModrmLen(c, o + 1) - i;
    default: break;
    }
    return -1;
}

// 指令分类：返回 rsp 净变化（push=-8 / pop=+8 / sub rsp,imm=-imm / add rsp,imm=+imm / 其他=0）；
// 不可钩（ret / call-indirect）返回 INT_MIN 哨兵。
// ★ 绝不返回或覆盖指令长度：真实指令长度统一由 InsnLen 计算（N-P1-1）。
int ClassifyInsn(const BYTE *c, int i)
{
    const int LIM = 15;
    int k = i;
    while (k < i + LIM)
    {
        BYTE p = c[k];
        if (p == 0xF0 || p == 0xF2 || p == 0xF3 || p == 0x2E || p == 0x36 || p == 0x3E || p == 0x26 ||
            p == 0x64 || p == 0x65 || p == 0x66 || p == 0x67)
        {
            k++;
            continue;
        }
        break;
    }
    if (k >= i + LIM)
        return 0;
    BYTE rex = 0;
    if (c[k] >= 0x40 && c[k] <= 0x4F)
    {
        rex = c[k];
        k++; // REX
    }
    if (k >= i + LIM)
        return 0;
    BYTE op = c[k];
    if (op >= 0x50 && op <= 0x57) return -8;   // push
    if (op >= 0x58 && op <= 0x5F) return 8;    // pop
    if (op == 0xE8) return 0;                  // call rel32（仅允许出现在搬运区末尾）
    if (op == 0xC3 || op == 0xC2 || op == 0xCA || op == 0xCB) return INT_MIN;
    if (op == 0xFF)
    {
        int regOp = (c[k + 1] >> 3) & 7;
        if (regOp == 2 || regOp == 3 || regOp == 5) return INT_MIN;     // call-indirect / far call / far jmp
    }
    if (op == 0x83 || op == 0x81)                                       // add/sub rsp,imm
    {
        BYTE m = c[k + 1];
        int reg = (m >> 3) & 7;
        if (reg == 0 || reg == 5)
        {
            int mod = m >> 6, rm = m & 7;
            // 仅寄存器直接寻址 (mod == 3) 且目标确为 RSP (rm == 4 且 REX.B == 0；REX.B=1 为 R12)
            if (mod == 3 && rm == 4 && ((rex & 1) == 0))
            {
                bool is32 = (op == 0x81);
                bool has66 = false;
                for (int t = i; t < k; ++t)
                    if (c[t] == 0x66)
                        has66 = true;
                int imm = 0;
                if (is32)
                {
                    if (has66 && !(rex & 8))
                    {
                        int16_t v16 = 0;
                        memcpy(&v16, c + k + 2, sizeof(v16));
                        imm = (int)v16;
                    }
                    else
                    {
                        int32_t v32 = 0;
                        memcpy(&v32, c + k + 2, sizeof(v32));
                        imm = (int)v32;
                    }
                }
                else
                {
                    imm = (int)(signed char)c[k + 2];
                }
                return (reg == 5) ? -imm : imm; // sub rsp -> rsp 减少
            }
        }
    }
    return 0;
}

bool IsUncondJump(const BYTE *c, int i)
{
    const int LIM = 15;
    int k = i;
    while (k < i + LIM)
    {
        BYTE p = c[k];
        if (p == 0xF0 || p == 0xF2 || p == 0xF3 || p == 0x2E || p == 0x36 || p == 0x3E || p == 0x26 ||
            p == 0x64 || p == 0x65 || p == 0x66 || p == 0x67)
        {
            k++;
            continue;
        }
        break;
    }
    if (k >= i + LIM)
        return false;
    if (c[k] >= 0x40 && c[k] <= 0x4F)
        k++;
    if (k >= i + LIM)
        return false;
    BYTE op = c[k];
    if (op == 0xE9 || op == 0xEB)
        return true;
    if (op == 0xFF && (k + 1) < i + LIM && (((c[k + 1] >> 3) & 7) == 4))
        return true;
    return false;
}

// 暂停本进程其余线程并检查 RIP 均不在 [target, target+len) 内，再原子改写指令字节与刷新指令缓存。
// 暂停期间绝不调用日志/堆分配/用户锁，杜绝死锁。
bool PatchCodeAtomic(void *target, const BYTE *bytes, size_t len, DWORD *outVpErr, bool *outIpCollision)
{
    if (outVpErr) *outVpErr = 0;
    if (outIpCollision) *outIpCollision = false;
    if (!target || !bytes || len == 0)
        return false;

    const DWORD curPid = GetCurrentProcessId();
    const DWORD curTid = GetCurrentThreadId();
    const DWORD64 rangeStart = (DWORD64)(uintptr_t)target;
    const DWORD64 rangeEnd   = rangeStart + (DWORD64)len;

    static constexpr int kMaxThreads  = 1024;
    static constexpr int kMaxAttempts = 8;

    for (int attempt = 0; attempt < kMaxAttempts; ++attempt)
    {
        // 在暂停任何线程之前完成 Toolhelp 快照，避免快照内部分配与被暂停线程持有的堆锁死锁。
        DWORD tids[kMaxThreads];
        int nTids = 0;
        HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
        if (snap != INVALID_HANDLE_VALUE)
        {
            THREADENTRY32 te;
            te.dwSize = sizeof(te);
            if (Thread32First(snap, &te))
            {
                do
                {
                    if (te.dwSize >= FIELD_OFFSET(THREADENTRY32, th32OwnerProcessID) + sizeof(te.th32OwnerProcessID) &&
                        te.th32OwnerProcessID == curPid &&
                        te.th32ThreadID != curTid &&
                        nTids < kMaxThreads)
                    {
                        tids[nTids++] = te.th32ThreadID;
                    }
                    te.dwSize = sizeof(te);
                } while (Thread32Next(snap, &te));
            }
            CloseHandle(snap);
        }

        HANDLE suspended[kMaxThreads];
        int nSusp = 0;
        bool collision = false;

        for (int idx = 0; idx < nTids; ++idx)
        {
            HANDLE hTh = OpenThread(THREAD_SUSPEND_RESUME | THREAD_GET_CONTEXT | THREAD_QUERY_INFORMATION,
                                    FALSE, tids[idx]);
            if (!hTh)
                continue;
            if (SuspendThread(hTh) == (DWORD)-1)
            {
                CloseHandle(hTh);
                continue;
            }
            suspended[nSusp++] = hTh;

            alignas(16) CONTEXT ctx;
            memset(&ctx, 0, sizeof(ctx));
            ctx.ContextFlags = CONTEXT_CONTROL;
            if (GetThreadContext(hTh, &ctx))
            {
                if (ctx.Rip >= rangeStart && ctx.Rip < rangeEnd)
                {
                    collision = true;
                    break;
                }
            }
        }

        if (collision)
        {
            for (int idx = nSusp - 1; idx >= 0; --idx)
            {
                ResumeThread(suspended[idx]);
                CloseHandle(suspended[idx]);
            }
            Sleep(1);
            continue;
        }

        DWORD oldProt = 0;
        bool patched = false;
        DWORD vpErr = 0;
        if (VirtualProtect(target, len, PAGE_EXECUTE_READWRITE, &oldProt))
        {
            memcpy(target, bytes, len);
            DWORD dummyOld = 0;
            VirtualProtect(target, len, oldProt, &dummyOld);
            FlushInstructionCache(GetCurrentProcess(), target, len);
            patched = true;
        }
        else
        {
            vpErr = GetLastError();
        }

        for (int idx = nSusp - 1; idx >= 0; --idx)
        {
            ResumeThread(suspended[idx]);
            CloseHandle(suspended[idx]);
        }

        if (!patched && outVpErr)
            *outVpErr = vpErr;
        return patched;
    }

    if (outIpCollision)
        *outIpCollision = true;
    return false;
}

// 返回指令内 RIP 相对 disp32 相对 i 的偏移；无则 -1。
// ★ 必须与 InsnLen 支持的 ModRM 指令集合保持一致 —— 凡是 InsnLen 能算出长度的
//   ModRM 指令（即能被克隆的），这里都要能识别出它的 RIP 相对操作数。
//   否则克隆进 trampoline 后，[rip+disp] 会算到错误地址 → AV。
//   （2026-10-12 实测：BattleFactory::CreateEnemy 的 prologue 里
//    `cmp byte ptr [rip+0x83A875C],0` 被原样克隆 → 崩在 tramp+0xA。）
int RipRelDispOff(const BYTE *c, int i)
{
    int j = i;
    for (;;)
    {
        BYTE p = c[j];
        if (p == 0xF0 || p == 0xF2 || p == 0xF3 || p == 0x2E || p == 0x36 || p == 0x3E || p == 0x26 ||
            p == 0x64 || p == 0x65 || p == 0x66 || p == 0x67)
        {
            j++;
            continue;
        }
        break;
    }
    if (c[j] >= 0x40 && c[j] <= 0x4F)
        j++; // REX
    int o = j;
    BYTE b = c[o];
    bool modrmInsn = false;
    switch (b)
    {
    case 0x88: case 0x89: case 0x8A: case 0x8B: case 0x8C: case 0x8D: case 0x8E: case 0x8F:
    case 0x01: case 0x03: case 0x29: case 0x2B: case 0x63: case 0xFF:
    case 0x69: case 0x6B:
    case 0x80: case 0x81: case 0x82: case 0x83: case 0xC0: case 0xC1: case 0xC6: case 0xC7:
        modrmInsn = true;
        break;
    default:
        break;
    }
    if (!modrmInsn)
        return -1;
    BYTE m = c[o + 1];
    if ((m >> 6) == 0 && (m & 7) == 5)   // mod=00, r/m=101 -> RIP+disp32（无 SIB）
        return o + 2 - i;
    return -1;
}

// 申请一块距 target 在 ±2GB 内的可执行内存 —— 这样克隆指令里的 RIP 相对 disp32
// 可以直接用 int32 加法平移（远了就表达不了）。
BYTE *AllocNear(void *target, size_t size)
{
    SYSTEM_INFO si;
    GetSystemInfo(&si);
    uintptr_t gran = si.dwAllocationGranularity ? (uintptr_t)si.dwAllocationGranularity : 0x10000;
    uintptr_t t = (uintptr_t)target;
    const uintptr_t RANGE = 0x70000000ULL;      // 1.75GB，留足余量
    uintptr_t lo = (t > RANGE) ? (t - RANGE) : gran;
    uintptr_t hi = t + RANGE;

    uintptr_t addr = (lo + gran - 1) & ~(gran - 1);
    int guard = 0;
    while (addr < hi && guard++ < 100000)
    {
        MEMORY_BASIC_INFORMATION mbi;
        if (VirtualQuery((LPCVOID)addr, &mbi, sizeof(mbi)) != sizeof(mbi))
            break;
        uintptr_t base = (uintptr_t)mbi.BaseAddress;
        uintptr_t end = base + mbi.RegionSize;
        if (end <= addr)                    // 防呆：RegionSize 异常
            break;
        if (mbi.State == MEM_FREE)
        {
            uintptr_t cand = (addr + gran - 1) & ~(gran - 1);
            if (cand >= lo && cand + size <= end)
            {
                void *p = VirtualAlloc((LPVOID)cand, size, MEM_COMMIT | MEM_RESERVE,
                                       PAGE_EXECUTE_READWRITE);
                if (p)
                    return (BYTE *)p;
            }
        }
        addr = end;
    }
    return nullptr;
}

// =============================================================================
//  原始字节保存表（支撑热重载的函数体还原）
//
//  为什么必须：函数体 detour 把 12+字节跳板写进**目标模块的代码页**
//  （GameAssembly 里）。热重载时我们只释放自己的镜像，
//  那些写进 GameAssembly 的跳板**没人还原** —— 后果是：
//    1) 旧跳板还指向已释放的旧镜像 -> 旧钩子仍在生效（计数还在涨）
//    2) 新一次 InstallDetour 把**已被改写的字节**当正常指令解析
//       -> insns 从 8 变成 2，装出残缺 hook，而且**返回 true 看起来成功**
//  （2026-10-11 实测：连续三次热重载后 class_from_name 命中数 1569 -> 777 -> 0）
//
//  所以：InstallDetour 时把被覆盖的原始字节存下来，RemoveDetour 原样写回。
//  一个 target 只允许有一个记录（重复 Install 前必须先 Remove）。
// =============================================================================
namespace {

struct SavedPatch
{
    void *target;        // 被改写的函数地址
    int   len;                // 覆盖了多少字节
    void *detour;             // 装上去的钩子（用来核对，防误还原）
    void *tramp;              // 克隆出来的跳板（VirtualAlloc 的），撤钩时要一起释放
    BYTE  orig[32];           // 原始字节（kLen <= 32，InstallDetour 已保证）
    bool  used;
};
static constexpr int kMaxSavedPatches = 128;
SavedPatch g_saved[kMaxSavedPatches] = {};
CRITICAL_SECTION g_savedLock;
volatile LONG g_savedLockState = 0; // 0=uninit, 1=initing, 2=ready

CRITICAL_SECTION *SavedLock()
{
    if (InterlockedCompareExchange(&g_savedLockState, 1, 0) == 0)
    {
        InitializeCriticalSection(&g_savedLock);
        InterlockedExchange(&g_savedLockState, 2);
    }
    while (InterlockedCompareExchange(&g_savedLockState, 2, 2) != 2)
        Sleep(0);
    return &g_savedLock;
}

SavedPatch *FindSaved(void *target, void *detour)
{
    for (int i = 0; i < kMaxSavedPatches; ++i)
        if (g_saved[i].used && g_saved[i].target == target &&
            (detour == nullptr || g_saved[i].detour == detour))
            return &g_saved[i];
    return nullptr;
}

} // namespace

} // namespace

bool InstallDetour(void *target, void *detour, void **outTramp)
{
    if (!target || !detour)
    {
        if (outTramp)
            InterlockedExchangePointer(outTramp, nullptr);
        return false;
    }

    CRITICAL_SECTION *lk = SavedLock();
    EnterCriticalSection(lk);

    // N-P1-4: 必须在解码、分配跳板或写目标字节之前拒绝重复安装，防止覆盖原始字节。
    if (FindSaved(target, nullptr) != nullptr)
    {
        LeaveCriticalSection(lk);
        HLog("detour already installed for target=%p; abort duplicate", target);
        return false;
    }

    SavedPatch *sp = nullptr;
    for (int idx = 0; idx < kMaxSavedPatches; ++idx)
    {
        if (!g_saved[idx].used)
        {
            sp = &g_saved[idx];
            break;
        }
    }
    if (!sp)
    {
        LeaveCriticalSection(lk);
        HLog("saved-patch table full; abort detour (target=%p)", target);
        return false;
    }

    BYTE *src = (BYTE *)target;
    int i = 0, netRsp = 0, nInsn = 0;
    while (i < 16)
    {
        bool rel = false;
        int L = InsnLen(src, i, &rel);
        if (L <= 0)
        {
            LeaveCriticalSection(lk);
            HLog("undecodable insn @%d; abort detour", i);
            return false;
        }
        if (rel && !(L == 5 && (src[i] == 0xE8 || src[i] == 0xE9)))
        {
            LeaveCriticalSection(lk);
            HLog("rel insn @%d without reloc support; abort detour", i);
            return false;
        }
        // N-P1-2: 若 CALL rel32 (0xE8) 后面还有待搬运指令（i + L < 12 必有 i + L < kLen），
        // 伪返回地址 src+kLen 会跳过后续被搬运指令导致栈破坏，直接拒绝安装。
        if (rel && L == 5 && src[i] == 0xE8 && (i + L) < 12)
        {
            LeaveCriticalSection(lk);
            HLog("mid-prologue call rel32 @+%d; abort detour", i);
            return false;
        }
        // T5-P2-4: 若 12 字节前出现无条件跳转（短 thunk，如 0xE9 或 0xFF /4），
        // 仅当其后到第 12 字节全是 0xCC/0x90 填充时允许覆盖，否则会踩坏相邻函数代码。
        if (IsUncondJump(src, i) && (i + L) < 12)
        {
            bool allPad = true;
            for (int t = i + L; t < 12; ++t)
            {
                if (src[t] != 0xCC && src[t] != 0x90)
                {
                    allPad = false;
                    break;
                }
            }
            if (!allPad)
            {
                LeaveCriticalSection(lk);
                HLog("short uncond jmp thunk @+%d (L=%d) without CC/90 pad to 12; abort detour", i, L);
                return false;
            }
        }
        int delta = ClassifyInsn(src, i);
        if (delta == INT_MIN)
        {
            LeaveCriticalSection(lk);
            HLog("ret/call-indirect @%d; abort detour", i);
            return false;
        }
        netRsp += delta;
        i += L;
        nInsn++;
        if (i >= 12)
            break; // 至少覆盖 12 字节跳板
    }
    if (i < 12)
    {
        LeaveCriticalSection(lk);
        HLog("prologue too short (%d bytes); abort detour", i);
        return false;
    }
    if (i > 32)
    {
        LeaveCriticalSection(lk);
        HLog("prologue too long (%d bytes); abort detour", i);
        return false;
    }
    const int kLen = i;

    // trampoline 预算放宽：最坏情况（前 32 字节全是 call rel32）会膨胀到约 200 字节。
    // ★ 优先申请「距 target ±2GB 内」的内存：克隆指令若含 RIP 相对操作数，disp32 才能用
    //   int32 平移修好。拿不到近地址时退化为普通 VirtualAlloc —— 此时若 prologue 真含
    //   RIP 相对指令，下面会因 disp 溢出而**放弃装钩**（宁可失败也不能装出会崩的钩子）。
    BYTE *tramp = AllocNear(target, 512);
    bool trampNear = (tramp != nullptr);
    if (!tramp)
        tramp = (BYTE *)VirtualAlloc(NULL, 512, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
    if (!tramp)
    {
        LeaveCriticalSection(lk);
        HLog("VirtualAlloc for trampoline failed");
        return false;
    }

    // 逐条克隆。trampoline 内的跳转一律用「jmp/push qword ptr [rip+disp]」+ 内联绝对地址，
    // 不占用任何通用寄存器：被克隆的 prologue 指令可能在 RAX/R11 等寄存器里留下活跃值，
    // 若用 mov reg,imm64 回跳会把它覆盖掉，导致原函数从 src+kLen 继续执行时读到错误数据。
    int off = 0, p = 0;
    while (p < kLen)
    {
        bool rel = false;
        int L = InsnLen(src, p, &rel);
        if (L <= 0 || p + L > kLen)
        {
            LeaveCriticalSection(lk);
            VirtualFree(tramp, 0, MEM_RELEASE);
            HLog("re-decode mismatch @+%d (L=%d kLen=%d); abort detour", p, L, kLen);
            return false;
        }
        if (rel && L == 5 && src[p] == 0xE8)
        {
            // N-P1-2 双重防线：禁止任何非末尾相对 CALL
            if (p + L < kLen)
            {
                LeaveCriticalSection(lk);
                VirtualFree(tramp, 0, MEM_RELEASE);
                HLog("mid-prologue call rel32 @+%d (kLen=%d); abort detour", p, kLen);
                return false;
            }
            if (off + 32 + 14 > 512)
            {
                LeaveCriticalSection(lk);
                VirtualFree(tramp, 0, MEM_RELEASE);
                HLog("trampoline buffer overflow; abort detour");
                return false;
            }
            int64_t tgt = (int64_t)(src + p + 5) + (int32_t)(*(const int32_t *)(src + p + 1));
            // push qword [rip+10] ; jmp qword [rip+12] ; 4B pad ; 伪返回地址 ; 目标地址
            tramp[off] = 0xFF; tramp[off + 1] = 0x35; *(int32_t *)(tramp + off + 2) = 10;
            tramp[off + 6] = 0xFF; tramp[off + 7] = 0x25; *(int32_t *)(tramp + off + 8) = 12;
            for (int t = 12; t < 16; ++t)
                tramp[off + t] = 0x90;
            // 伪返回地址取 src+kLen（落在原模块图像内），避免 ret 落到堆区 trampoline
            // 触发 dxgi/反作弊的返回地址校验。
            *(UINT64 *)(tramp + off + 16) = (UINT64)(src + kLen);
            *(UINT64 *)(tramp + off + 24) = (UINT64)tgt;
            off += 32;
        }
        else if (rel && L == 5 && src[p] == 0xE9)
        {
            if (off + 14 + 14 > 512)
            {
                LeaveCriticalSection(lk);
                VirtualFree(tramp, 0, MEM_RELEASE);
                HLog("trampoline buffer overflow; abort detour");
                return false;
            }
            int64_t tgt = (int64_t)(src + p + 5) + (int32_t)(*(const int32_t *)(src + p + 1));
            tramp[off] = 0xFF; tramp[off + 1] = 0x25; *(int32_t *)(tramp + off + 2) = 0;
            *(UINT64 *)(tramp + off + 6) = (UINT64)tgt;
            off += 14;
        }
        else
        {
            if (off + L + 14 > 512)
            {
                LeaveCriticalSection(lk);
                VirtualFree(tramp, 0, MEM_RELEASE);
                HLog("trampoline buffer overflow; abort detour");
                return false;
            }
            memcpy(tramp + off, src + p, (size_t)L);
            // ★ RIP 相对内存操作数必须重定位：克隆到别处后 [rip+disp] 会指向错误地址。
            //   保持「有效地址不变」：new = old + (src+p) - (tramp+off)
            int d = RipRelDispOff(src, p);
            if (d >= 0 && d + 4 <= L)
            {
                int64_t oldDisp = (int32_t)(*(const int32_t *)(src + p + d));
                int64_t delta = (int64_t)(src + p) - (int64_t)(tramp + off);
                int64_t newDisp = oldDisp + delta;
                if (newDisp < INT_MIN || newDisp > INT_MAX)
                {
                    LeaveCriticalSection(lk);
                    VirtualFree(tramp, 0, MEM_RELEASE);
                    HLog("rip-rel disp overflow (near=%d) at +%d; abort detour", (int)trampNear, p);
                    return false;
                }
                *(int32_t *)(tramp + off + d) = (int32_t)newDisp;
                HLog("rip-rel relocated +%d: disp %lld -> %lld", p, (long long)oldDisp,
                     (long long)newDisp);
            }
            off += L;
        }
        p += L;
    }
    // 克隆段执行完，jmp qword ptr [rip+0] + 绝对地址 回跳原函数体 src+kLen
    tramp[off] = 0xFF; tramp[off + 1] = 0x25; *(int32_t *)(tramp + off + 2) = 0;
    *(UINT64 *)(tramp + off + 6) = (UINT64)(src + kLen);
    off += 14;
    FlushInstructionCache(GetCurrentProcess(), tramp, (size_t)off);

    BYTE origBytes[32];
    memcpy(origBytes, src, (size_t)kLen);

    BYTE patchBytes[32];
    patchBytes[0] = 0x48; patchBytes[1] = 0xB8;
    *(UINT64 *)(patchBytes + 2) = (UINT64)detour;                           // mov rax, detour
    patchBytes[10] = 0xFF; patchBytes[11] = 0xE0;                           // jmp rax
    for (int t = 12; t < kLen; ++t)
        patchBytes[t] = 0x90;                                               // NOP 填充

    // N-P1-3: 必须在写入跳转补丁并刷新指令缓存之前发布 *outTramp 并施加内存屏障，
    // 确保并发进入 detour 的任意线程都能读到有效且已刷新指令缓存的 trampoline。
    if (outTramp)
        InterlockedExchangePointer(outTramp, (void *)tramp);
    MemoryBarrier();

    // T5-P0-8: 暂停同进程其余线程并校验 RIP 均不在 [src, src+kLen) 后再原子写入指令补丁。
    DWORD vpErr = 0;
    bool ipCollision = false;
    if (!PatchCodeAtomic(src, patchBytes, (size_t)kLen, &vpErr, &ipCollision))
    {
        if (outTramp)
            InterlockedExchangePointer(outTramp, nullptr);
        LeaveCriticalSection(lk);
        VirtualFree(tramp, 0, MEM_RELEASE);
        if (ipCollision)
            HLog("InstallDetour: thread IP remained in patch range (target=%p kLen=%d); abort detour", target, kLen);
        else
            HLog("InstallDetour: VirtualProtect failed (target=%p err=%lu); abort detour",
                 target, (unsigned long)vpErr);
        return false;
    }

    // 登记原始字节（仅在原子补丁成功后占用表槽）
    sp->target = target;
    sp->len    = kLen;
    sp->detour = detour;
    sp->tramp  = tramp;
    memcpy(sp->orig, origBytes, (size_t)kLen);
    sp->used   = true;

    LeaveCriticalSection(lk);

    HLog("detour installed: target=%p kLen=%d insns=%d netRsp=%d tramp=%p", target, kLen, nInsn, netRsp,
         (void *)tramp);
    return true;
}

// 按 "命名空间.类名" 解析类。刻意只用定长 C 缓冲 + il2cpp 导出表，不碰 std::string/std::vector：
// 一旦依赖 libstdc++ 的 STL，链接器会连带拉入 EH/emutls 目标文件，而 libgcc 的 emutls 又引用
// pthread，最终给 DLL 造出静态 TLS 段（.tls + TLS 回调）——本模块的目标注入方式是「手动映射」，
// 不模拟静态 TLS，因此必须保持产物零 .tls。
static Il2CppClass *FindClassC(const char *fullName)
{
    char ns[256] = {0};
    char nm[256] = {0};
    const char *dot = strrchr(fullName, '.');
    if (dot)
    {
        size_t n = (size_t)(dot - fullName);
        if (n >= sizeof(ns))
            n = sizeof(ns) - 1;
        memcpy(ns, fullName, n);
        ns[n] = 0;
        strncpy(nm, dot + 1, sizeof(nm) - 1);
    }
    else
    {
        strncpy(nm, fullName, sizeof(nm) - 1);
    }

    Il2CppApi &api = runtime::Api();
    if (!api.il2cpp_domain_get_assemblies || !api.il2cpp_class_from_name)
        return nullptr;
    size_t count = 0;
    Il2CppAssembly **assemblies = api.il2cpp_domain_get_assemblies(runtime::Domain(), &count);
    if (!assemblies)
        return nullptr;
    for (size_t i = 0; i < count; ++i)
    {
        Il2CppImage *img = api.il2cpp_assembly_get_image ? api.il2cpp_assembly_get_image(assemblies[i]) : nullptr;
        if (!img)
            continue;
        Il2CppClass *k = api.il2cpp_class_from_name(img, ns, nm);
        if (k)
            return k;
    }
    return nullptr;
}

void SetLogger(LogFn fn)
{
    g_log = fn;
}

static bool RestorePatch(void *target, void **outTramp, bool *outFound = nullptr)
{
    if (outTramp) *outTramp = nullptr;
    if (outFound) *outFound = false;
    if (!target) return false;

    CRITICAL_SECTION *lk = SavedLock();
    EnterCriticalSection(lk);
    SavedPatch *sp = FindSaved(target, nullptr);
    if (!sp)
    {
        LeaveCriticalSection(lk);
        return false;
    }
    if (outFound) *outFound = true;

    int kLen = sp->len;
    void *tramp = sp->tramp;
    BYTE origBytes[32];
    memcpy(origBytes, sp->orig, (size_t)kLen);

    DWORD vpErr = 0;
    bool ipCollision = false;
    if (!PatchCodeAtomic(target, origBytes, (size_t)kLen, &vpErr, &ipCollision))
    {
        // N-P1-5 / T5-P0-8: 还原失败时绝不能清掉 sp->used，否则记录丢失且目标仍指向 detour。
        LeaveCriticalSection(lk);
        if (ipCollision)
            HLog("RestorePatch: thread IP remained in patch range (target=%p kLen=%d)", target, kLen);
        else
            HLog("RestorePatch: VirtualProtect failed (target=%p err=%lu)", target, (unsigned long)vpErr);
        return false;
    }

    // 仅在原子还原成功后释放记录
    sp->used = false;
    sp->target = nullptr;
    sp->detour = nullptr;
    sp->tramp = nullptr;
    sp->len = 0;
    LeaveCriticalSection(lk);

    if (outTramp) *outTramp = tramp;
    HLog("RestorePatch: restored %d bytes at %p (tramp %p deferred)", kLen, target, tramp);
    return true;
}

int RestoreAllDetours(void **outTramps, int maxTramps, int *outTrampCount, int *outFailed)
{
    if (outTrampCount) *outTrampCount = 0;
    if (outFailed) *outFailed = 0;

    void *targets[kMaxSavedPatches] = {};
    int targetCount = 0;
    {
        CRITICAL_SECTION *lk = SavedLock();
        EnterCriticalSection(lk);
        for (int i = 0; i < kMaxSavedPatches; ++i)
        {
            if (g_saved[i].used && targetCount < kMaxSavedPatches)
                targets[targetCount++] = g_saved[i].target;
        }
        LeaveCriticalSection(lk);
    }

    int trampCount = 0;
    int restored = 0;
    int failed = 0;
    for (int i = 0; i < targetCount; ++i)
    {
        void *tramp = nullptr;
        bool found = false;
        if (RestorePatch(targets[i], &tramp, &found))
        {
            ++restored;
            if (tramp)
            {
                if (outTramps && trampCount < maxTramps)
                    outTramps[trampCount++] = tramp;
                else
                    HLog("RestoreAllDetours: outTramps full (max=%d), deferring leak of %p to avoid UAF",
                         maxTramps, tramp);
            }
        }
        else if (found)
        {
            ++failed;
        }
    }

    if (outTrampCount) *outTrampCount = trampCount;
    if (outFailed) *outFailed = failed;
    return restored;
}

void FreeRestoredTrampolines(void *const *tramps, int count)
{
    if (!tramps || count <= 0)
        return;
    for (int i = 0; i < count; ++i)
    {
        if (tramps[i])
            VirtualFree(tramps[i], 0, MEM_RELEASE);
    }
}

// 还原某个函数体的原始字节（撤掉 detour）。成功返回 true。
// 由热重载的 EspUnload 调用 —— 必须在镜像被释放之前！
bool RemoveDetour(void *target)
{
    void *tramp = nullptr;
    if (!RestorePatch(target, &tramp))
        return false;
    // 跳板是独立 VirtualAlloc 的，不在镜像里 —— 不释放就是每次热重载漏 512 字节。
    // 还原字节后再短暂等待，降低正在跳板中执行的线程踩到释放页的风险。
    if (tramp)
    {
        Sleep(15);
        VirtualFree(tramp, 0, MEM_RELEASE);
    }
    return true;
}

int RemoveAllDetours()
{
    void *tramps[kMaxSavedPatches] = {};
    int trampCount = 0;
    int failed = 0;
    int restored = RestoreAllDetours(tramps, kMaxSavedPatches, &trampCount, &failed);
    if (trampCount > 0)
    {
        Sleep(50);
        FreeRestoredTrampolines(tramps, trampCount);
    }
    return restored;
}

void *Detour(void *target, void *detour)
{
    if (!target || !detour)
        return nullptr;
    void *tramp = nullptr;
    if (!InstallDetour(target, detour, &tramp))
        return nullptr;
    return tramp;
}

void *ResolveMethod(const char *classFullName, const char *methodName, int argsCount)
{
    if (!classFullName || !methodName)
        return nullptr;
    // 空串也早退：否则会拿空/乱码类名去 il2cpp_class_from_name 反复 probe 刷屏。
    if (!classFullName[0] || !methodName[0])
    {
        HLog("ResolveMethod: empty class/method name, skip");
        return nullptr;
    }
    if (!runtime::Ready())
    {
        HLog("il2cpp not ready; cannot resolve %s::%s", classFullName, methodName);
        return nullptr;
    }

    Il2CppClass *klass = FindClassC(classFullName);
    if (!klass)
    {
        HLog("class not found: %s", classFullName);
        return nullptr;
    }

    MethodInfo *mi = runtime::ClassMethod(klass, methodName, argsCount);
    if (!mi)
    {
        HLog("method not found: %s::%s(%d)", classFullName, methodName, argsCount);
        return nullptr;
    }

    void *ptr = ((MethodInfoHeader *)mi)->methodPointer;
    if (!ptr)
    {
        HLog("method has null code pointer (abstract/generic/hotfix?): %s::%s", classFullName, methodName);
        return nullptr;
    }
    HLog("resolved %s::%s(%d) -> %p", classFullName, methodName, argsCount, ptr);
    return ptr;
}

void *HookMethod(const char *classFullName, const char *methodName, int argsCount, void *detour)
{
    void *target = ResolveMethod(classFullName, methodName, argsCount);
    if (!target)
        return nullptr;
    void *tramp = Detour(target, detour);
    if (tramp)
        HLog("hooked %s::%s(%d) target=%p tramp=%p", classFullName, methodName, argsCount, target, tramp);
    else
        HLog("detour install FAILED: %s::%s target=%p", classFullName, methodName, target);
    return tramp;
}

} // namespace hook
} // namespace il2cpp