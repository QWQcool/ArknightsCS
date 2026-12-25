// boot_detour.cpp — Zero-STL, zero-exception x64 inline detour for ak_bootstrap.dll
#include "boot_detour.h"

#include <windows.h>
#include <climits>
#include <cstdint>
#include <cstring>

extern void LogRaw(const char *fmt, ...);

namespace
{

int ModrmLen(const BYTE *p, int i)
{
    BYTE m = p[i];
    int mod = m >> 6, rm = m & 7, end = i + 1;
    if (mod != 3 && rm == 4)
    {
        end++;
        BYTE sib = p[i + 1];
        if (mod == 0 && (sib & 7) == 5)
            end += 4;
    }
    if (mod == 1)
        end += 1;
    else if (mod == 2)
        end += 4;
    else if (mod == 0 && rm == 5)
        end += 4;
    return end;
}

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
    case 0x68: return o + 1 + (has66 ? 2 : 4) - i;
    case 0x6B: return (ModrmLen(c, o + 1) - i) + 1;
    case 0x69: return (ModrmLen(c, o + 1) - i) + (has66 ? 2 : 4);
    case 0x80: case 0x82: case 0x83: case 0xC0: case 0xC1: case 0xC6:
        return (ModrmLen(c, o + 1) - i) + 1;
    case 0x81: case 0xC7:
        return (ModrmLen(c, o + 1) - i) + (has66 ? 2 : 4);
    default: break;
    }
    if (b >= 0x50 && b <= 0x5F)
        return o + 1 - i;
    if (b >= 0x91 && b <= 0x96)
        return o + 1 - i;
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

int ClassifyInsn(const BYTE *c, int i, int *lenOut)
{
    int k = i;
    for (;;)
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
    if (c[k] >= 0x40 && c[k] <= 0x4F)
        k++;
    BYTE op = c[k];
    if (op >= 0x50 && op <= 0x57) { *lenOut = k + 1 - i; return -8; }
    if (op >= 0x58 && op <= 0x5F) { *lenOut = k + 1 - i; return 8; }
    if (op == 0xE8) { *lenOut = k + 5 - i; return 0; }
    if (op == 0xC3 || op == 0xC2 || op == 0xCA || op == 0xCB) return INT_MIN;
    if (op == 0xFF && (((c[k + 1] >> 3) & 7) == 2)) return INT_MIN;
    if (op == 0x83 || op == 0x81)
    {
        BYTE m = c[k + 1];
        int reg = (m >> 3) & 7;
        if (reg == 0 || reg == 5)
        {
            int mod = m >> 6, rm = m & 7;
            bool isRsp = false;
            if (rm == 4)
            {
                if (mod == 3)
                    isRsp = true;
                else
                    isRsp = ((c[k + 2] & 7) == 4);
            }
            if (isRsp)
            {
                bool is32 = (op == 0x81);
                *lenOut = k + 1 + (is32 ? 5 : 2) - i;
                int imm = is32 ? *(const int *)(c + k + 2) : (signed char)c[k + 2];
                return (reg == 5) ? -imm : imm;
            }
        }
    }
    *lenOut = 0;
    return 0;
}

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
        j++;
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
    if ((m >> 6) == 0 && (m & 7) == 5)
        return o + 2 - i;
    return -1;
}

BYTE *AllocNear(void *target, size_t size)
{
    SYSTEM_INFO si;
    GetSystemInfo(&si);
    uintptr_t gran = si.dwAllocationGranularity ? (uintptr_t)si.dwAllocationGranularity : 0x10000;
    uintptr_t t = (uintptr_t)target;
    const uintptr_t RANGE = 0x70000000ULL;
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
        if (end <= addr)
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

static constexpr int kMaxBootDetours = 16;

struct SavedBootPatch
{
    void *target;
    int   len;
    void *detour;
    void *tramp;
    BYTE  orig[32];
    bool  used;
};

SavedBootPatch   g_saved[kMaxBootDetours] = {};
CRITICAL_SECTION g_lock;
volatile LONG    g_lockState = 0; // 0=uninit, 1=initing, 2=ready

CRITICAL_SECTION *GetLock()
{
    if (InterlockedCompareExchange(&g_lockState, 1, 0) == 0)
    {
        InitializeCriticalSection(&g_lock);
        InterlockedExchange(&g_lockState, 2);
    }
    while (InterlockedCompareExchange(&g_lockState, 2, 2) != 2)
        Sleep(0);
    return &g_lock;
}

SavedBootPatch *FindSaved(void *target)
{
    for (int i = 0; i < kMaxBootDetours; ++i)
        if (g_saved[i].used && g_saved[i].target == target)
            return &g_saved[i];
    return nullptr;
}

} // namespace

void *BootDetour_Install(void *target, void *detour)
{
    if (!target || !detour)
        return nullptr;

    BYTE *src = (BYTE *)target;
    int i = 0;
    while (i < 16)
    {
        bool rel = false;
        int L = InsnLen(src, i, &rel);
        if (L < 0)
        {
            LogRaw("[boot_detour] undecodable insn @+%d (target=%p)", i, target);
            return nullptr;
        }
        if (rel && !(L == 5 && (src[i] == 0xE8 || src[i] == 0xE9)))
        {
            LogRaw("[boot_detour] unsupported rel insn @+%d (target=%p)", i, target);
            return nullptr;
        }
        int L2 = 0;
        int delta = ClassifyInsn(src, i, &L2);
        if (delta == INT_MIN)
        {
            LogRaw("[boot_detour] ret/call-indirect @+%d (target=%p)", i, target);
            return nullptr;
        }
        if (L2) L = L2;
        i += L;
        if (i >= 12) break;
    }
    if (i < 12 || i > 32)
    {
        LogRaw("[boot_detour] invalid prologue length %d (target=%p)", i, target);
        return nullptr;
    }
    const int kLen = i;

    BYTE *tramp = AllocNear(target, 512);
    if (!tramp)
        tramp = (BYTE *)VirtualAlloc(nullptr, 512, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
    if (!tramp)
        return nullptr;

    int off = 0, p = 0;
    while (p < kLen)
    {
        bool rel = false;
        int L = InsnLen(src, p, &rel);
        int L2 = 0;
        ClassifyInsn(src, p, &L2);
        if (L2) L = L2;
        if (rel && L == 5 && src[p] == 0xE8)
        {
            int64_t tgt = (int64_t)(src + p + 5) + (int32_t)(*(const int32_t *)(src + p + 1));
            tramp[off] = 0xFF; tramp[off + 1] = 0x35; *(int32_t *)(tramp + off + 2) = 10;
            tramp[off + 6] = 0xFF; tramp[off + 7] = 0x25; *(int32_t *)(tramp + off + 8) = 12;
            for (int t = 12; t < 16; ++t) tramp[off + t] = 0x90;
            *(UINT64 *)(tramp + off + 16) = (UINT64)(src + kLen);
            *(UINT64 *)(tramp + off + 24) = (UINT64)tgt;
            off += 32;
        }
        else if (rel && L == 5 && src[p] == 0xE9)
        {
            int64_t tgt = (int64_t)(src + p + 5) + (int32_t)(*(const int32_t *)(src + p + 1));
            tramp[off] = 0xFF; tramp[off + 1] = 0x25; *(int32_t *)(tramp + off + 2) = 0;
            *(UINT64 *)(tramp + off + 6) = (UINT64)tgt;
            off += 14;
        }
        else
        {
            memcpy(tramp + off, src + p, (size_t)L);
            int d = RipRelDispOff(src, p);
            if (d >= 0 && d + 4 <= L)
            {
                int64_t oldDisp = (int32_t)(*(const int32_t *)(src + p + d));
                int64_t delta = (int64_t)(src + p) - (int64_t)(tramp + off);
                int64_t newDisp = oldDisp + delta;
                if (newDisp < INT_MIN || newDisp > INT_MAX)
                {
                    VirtualFree(tramp, 0, MEM_RELEASE);
                    return nullptr;
                }
                *(int32_t *)(tramp + off + d) = (int32_t)newDisp;
            }
            off += L;
        }
        p += L;
    }
    tramp[off] = 0xFF; tramp[off + 1] = 0x25; *(int32_t *)(tramp + off + 2) = 0;
    *(UINT64 *)(tramp + off + 6) = (UINT64)(src + kLen);

    CRITICAL_SECTION *lk = GetLock();
    EnterCriticalSection(lk);
    SavedBootPatch *sp = FindSaved(target);
    if (!sp)
    {
        for (int idx = 0; idx < kMaxBootDetours; ++idx)
            if (!g_saved[idx].used) { sp = &g_saved[idx]; break; }
    }
    if (!sp)
    {
        LeaveCriticalSection(lk);
        VirtualFree(tramp, 0, MEM_RELEASE);
        return nullptr;
    }
    sp->target = target;
    sp->len = kLen;
    sp->detour = detour;
    sp->tramp = tramp;
    memcpy(sp->orig, src, (size_t)kLen);
    sp->used = true;
    LeaveCriticalSection(lk);

    DWORD old = 0;
    if (!VirtualProtect(src, (size_t)kLen, PAGE_EXECUTE_READWRITE, &old))
    {
        EnterCriticalSection(lk);
        sp->used = false;
        LeaveCriticalSection(lk);
        VirtualFree(tramp, 0, MEM_RELEASE);
        return nullptr;
    }
    src[0] = 0x48; src[1] = 0xB8; *(UINT64 *)(src + 2) = (UINT64)detour;
    src[10] = 0xFF; src[11] = 0xE0;
    for (int t = 12; t < kLen; ++t) src[t] = 0x90;
    VirtualProtect(src, (size_t)kLen, old, &old);
    FlushInstructionCache(GetCurrentProcess(), src, (size_t)kLen);
    return (void *)tramp;
}

bool BootDetour_Remove(void *target)
{
    if (!target) return false;
    CRITICAL_SECTION *lk = GetLock();
    EnterCriticalSection(lk);
    SavedBootPatch *sp = FindSaved(target);
    if (!sp)
    {
        LeaveCriticalSection(lk);
        return false;
    }
    int kLen = sp->len;
    BYTE orig[32];
    memcpy(orig, sp->orig, (size_t)kLen);
    void *tramp = sp->tramp;
    sp->used = false;
    LeaveCriticalSection(lk);

    DWORD old = 0;
    if (!VirtualProtect(target, (size_t)kLen, PAGE_EXECUTE_READWRITE, &old))
        return false;
    memcpy(target, orig, (size_t)kLen);
    VirtualProtect(target, (size_t)kLen, old, &old);
    FlushInstructionCache(GetCurrentProcess(), target, (size_t)kLen);
    if (tramp) VirtualFree(tramp, 0, MEM_RELEASE);
    return true;
}

int BootDetour_RemoveAll()
{
    int n = 0;
    for (;;)
    {
        void *t = nullptr;
        CRITICAL_SECTION *lk = GetLock();
        EnterCriticalSection(lk);
        for (int i = 0; i < kMaxBootDetours; ++i)
            if (g_saved[i].used) { t = g_saved[i].target; break; }
        LeaveCriticalSection(lk);
        if (!t) break;
        if (!BootDetour_Remove(t)) break;
        ++n;
    }
    return n;
}
