#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <cstdio>
#include <cwchar>
#include <cstdint>
#include <string>

struct Handle {
    HANDLE value;
    explicit Handle(HANDLE h = nullptr) : value(h) {}
    ~Handle() { if (value) CloseHandle(value); }
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    operator HANDLE() const { return value; }
};

struct Failure { const char* stage; DWORD error; };
void require(bool ok, const char* stage) {
    if (!ok) throw Failure{stage, GetLastError()};
}
void expect(bool ok, const char* stage) {
    if (!ok) throw Failure{stage, ERROR_INVALID_DATA};
}

constexpr DWORD linger_ms = 20000;
constexpr DWORD check_ms = 4000;
std::wstring self;

Handle make_job() {
    Handle job(CreateJobObjectW(nullptr, nullptr));
    require(job.value != nullptr, "CreateJobObjectW");
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
    // Neither BREAKAWAY_OK nor SILENT_BREAKAWAY_OK is set; this handle is not inherited.
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    require(SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits)), "set job limits");
    HANDLE raw = job.value;
    job.value = nullptr;
    return Handle(raw);
}

Handle spawn_self(const std::wstring& args, HANDLE job = nullptr, bool inherit = false) {
    std::wstring command = L"\"" + self + L"\" " + args;
    STARTUPINFOEXW startup{};
    startup.StartupInfo.cb = job ? sizeof(startup) : sizeof(STARTUPINFOW);
    SIZE_T size = 0;
    if (job) {
        InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
        expect(size != 0, "attribute list size");
        startup.lpAttributeList = static_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(HeapAlloc(GetProcessHeap(), 0, size));
        expect(startup.lpAttributeList != nullptr, "allocate attribute list");
        if (!InitializeProcThreadAttributeList(startup.lpAttributeList, 1, 0, &size)) {
            const DWORD error = GetLastError();
            HeapFree(GetProcessHeap(), 0, startup.lpAttributeList);
            throw Failure{"init attribute list", error};
        }
        if (!UpdateProcThreadAttribute(startup.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST,
                                       &job, sizeof(job), nullptr, nullptr)) {
            const DWORD error = GetLastError();
            DeleteProcThreadAttributeList(startup.lpAttributeList);
            HeapFree(GetProcessHeap(), 0, startup.lpAttributeList);
            throw Failure{"set job-list attribute", error};
        }
    }
    PROCESS_INFORMATION pi{};
    const DWORD flags = job ? EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED : 0;
    const BOOL created = CreateProcessW(self.c_str(), command.data(), nullptr, nullptr, inherit,
                                       flags, nullptr, nullptr, &startup.StartupInfo, &pi);
    const DWORD error = GetLastError();
    if (job) {
        DeleteProcThreadAttributeList(startup.lpAttributeList);
        HeapFree(GetProcessHeap(), 0, startup.lpAttributeList);
    }
    if (!created) throw Failure{job ? "CreateProcessW with job list" : "CreateProcessW fixture", error};
    Handle thread(pi.hThread);
    Handle process(pi.hProcess);
    if (job) {
        BOOL member = FALSE;
        if (!IsProcessInJob(process, job, &member) || !member || ResumeThread(thread) == DWORD(-1)) {
            // Never run outside verified containment. Only this freshly created child can be targeted.
            const DWORD error_before_cleanup = GetLastError();
            TerminateProcess(process, 99);
            WaitForSingleObject(process, check_ms);
            throw Failure{"verify membership and resume", error_before_cleanup};
        }
    }
    HANDLE raw = process.value;
    process.value = nullptr;
    return Handle(raw);
}

JOBOBJECT_BASIC_ACCOUNTING_INFORMATION accounting(HANDLE job) {
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION counts{};
    require(QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &counts, sizeof(counts), nullptr),
            "query job accounting");
    return counts;
}

bool wait_active(HANDLE job, DWORD wanted, DWORD ms = check_ms) {
    const ULONGLONG deadline = GetTickCount64() + ms;
    do {
        if (accounting(job).ActiveProcesses == wanted) return true;
        Sleep(10);
    } while (GetTickCount64() < deadline);
    return accounting(job).ActiveProcesses == wanted;
}

void check_exit(HANDLE process) {
    expect(WaitForSingleObject(process, check_ms) == WAIT_OBJECT_0, "fixture exit timeout");
    DWORD code = 1;
    require(GetExitCodeProcess(process, &code), "read fixture exit");
    expect(code == 0, "nonzero fixture exit");
}

struct Members {
    DWORD assigned;
    DWORD listed;
    ULONG_PTR ids[2];
};

Members two_members(HANDLE job) {
    Members list{};
    require(QueryInformationJobObject(job, JobObjectBasicProcessIdList, &list, sizeof(list), nullptr), "query job members");
    expect(list.assigned == 2 && list.listed == 2 && list.ids[0] != list.ids[1], "expected exactly two members");
    return list;
}

void report(const char* message) {
    std::puts(message);
    std::fflush(stdout);
}

void terminate_job(HANDLE job) {
    require(TerminateJobObject(job, 73), "terminate private job");
    expect(wait_active(job, 0), "private job did not reach zero active processes");
}

void crash_launcher(HANDLE pipe) {
    Handle output(pipe);
    auto job = make_job();
    auto root = spawn_self(L"--tree-wait", job);
    expect(wait_active(job, 2), "launcher did not observe both job members");
    const auto members = two_members(job);
    expect(members.ids[0] == GetProcessId(root) || members.ids[1] == GetProcessId(root), "root missing from job list");
    DWORD written = 0;
    require(WriteFile(output, &members, sizeof(members), &written, nullptr), "send job member IDs");
    expect(written == sizeof(members), "incomplete job member message");
    // The observer kills only this launcher, not the members. The job handle is not shared.
    Sleep(check_ms * 3);
    throw Failure{"observer never terminated launcher", WAIT_TIMEOUT};
}

void check_launcher_loss() {
    SECURITY_ATTRIBUTES sa{sizeof(sa), nullptr, TRUE};
    HANDLE in_raw = nullptr, out_raw = nullptr;
    require(CreatePipe(&in_raw, &out_raw, &sa, 0), "open fixture reporting pipe");
    Handle input(in_raw), output(out_raw);
    require(SetHandleInformation(input, HANDLE_FLAG_INHERIT, 0), "protect pipe reader");
    auto launcher = spawn_self(L"--crash-launcher " + std::to_wstring(reinterpret_cast<uintptr_t>(output.value)), nullptr, true);
    CloseHandle(output.value);
    output.value = nullptr;
    DWORD available = 0;
    const ULONGLONG deadline = GetTickCount64() + check_ms;
    while (GetTickCount64() < deadline) {
        require(PeekNamedPipe(input, nullptr, 0, nullptr, &available, nullptr), "poll fixture pipe");
        if (available >= sizeof(Members)) break;
        Sleep(10);
    }
    expect(available >= sizeof(Members), "launcher did not report live job members");
    Members members{};
    DWORD read = 0;
    require(ReadFile(input, &members, sizeof(members), &read, nullptr), "receive job members");
    expect(read == sizeof(members) && members.assigned == 2 && members.listed == 2, "invalid fixture member message");
    Handle first(OpenProcess(SYNCHRONIZE, FALSE, static_cast<DWORD>(members.ids[0])));
    require(first.value != nullptr, "open first fixture for observation");
    Handle second(OpenProcess(SYNCHRONIZE, FALSE, static_cast<DWORD>(members.ids[1])));
    require(second.value != nullptr, "open second fixture for observation");
    const HANDLE fixtures[] = {first.value, second.value};
    expect(WaitForSingleObject(first, 0) == WAIT_TIMEOUT && WaitForSingleObject(second, 0) == WAIT_TIMEOUT,
           "both members must still be live before launcher termination");
    require(TerminateProcess(launcher, 91), "terminate fixture launcher by retained handle");
    expect(WaitForSingleObject(launcher, check_ms) == WAIT_OBJECT_0, "launcher termination not observed");
    expect(WaitForMultipleObjects(2, fixtures, TRUE, check_ms) == WAIT_OBJECT_0,
           "not all enumerated members terminated after launcher loss");
    report("PASS launcher termination: both previously live job members exited after last job handle closed");
}

int wmain(int argc, wchar_t** argv) {
    try {
        wchar_t path[32768];
        const DWORD length = GetModuleFileNameW(nullptr, path, _countof(path));
        expect(length > 0 && length < _countof(path), "find fixture executable");
        self.assign(path, length);
        if (argc == 2 && !std::wcscmp(argv[1], L"--exit")) return 0;
        if (argc == 2 && !std::wcscmp(argv[1], L"--linger")) { Sleep(linger_ms); return 0; }
        if (argc == 2 && !std::wcscmp(argv[1], L"--breakaway")) {
            BOOL member = FALSE;
            require(IsProcessInJob(GetCurrentProcess(), nullptr, &member), "query fixture job membership");
            expect(member, "breakaway fixture requires a job");
            std::wstring command = L"\"" + self + L"\" --exit";
            STARTUPINFOW startup{};
            startup.cb = sizeof(startup);
            PROCESS_INFORMATION pi{};
            if (CreateProcessW(self.c_str(), command.data(), nullptr, nullptr, FALSE,
                               CREATE_BREAKAWAY_FROM_JOB | CREATE_SUSPENDED, nullptr, nullptr, &startup, &pi)) {
                Handle process(pi.hProcess), thread(pi.hThread);
                TerminateProcess(process, 98); // Never resume a potential escapee.
                throw Failure{"breakaway unexpectedly succeeded", ERROR_INVALID_DATA};
            }
            require(GetLastError() == ERROR_ACCESS_DENIED, "expected OS denial of breakaway request");
            report("PASS deliberate breakaway: Windows refused CREATE_BREAKAWAY_FROM_JOB");
            return 0;
        }
        if (argc == 2 && (!std::wcscmp(argv[1], L"--tree-exit") || !std::wcscmp(argv[1], L"--tree-wait"))) {
            auto leaf = spawn_self(L"--linger");
            if (!std::wcscmp(argv[1], L"--tree-wait")) Sleep(linger_ms);
            return 0;
        }
        if (argc == 3 && !std::wcscmp(argv[1], L"--crash-launcher")) {
            wchar_t* end = nullptr;
            const auto pipe = std::wcstoull(argv[2], &end, 10);
            expect(pipe != 0 && *end == L'\0', "invalid reporting pipe handle");
            crash_launcher(reinterpret_cast<HANDLE>(static_cast<uintptr_t>(pipe)));
            return 1;
        }
        expect(argc == 1, "unsupported fixture arguments");
        BOOL outer_job = FALSE;
        require(IsProcessInJob(GetCurrentProcess(), nullptr, &outer_job), "check ambient job membership");
        report(outer_job ? "Probe is running in an existing Windows job" : "Probe is not running in an ambient Windows job");
        {
            auto job = make_job();
            auto root = spawn_self(L"--exit", job);
            check_exit(root);
            expect(wait_active(job, 0) && accounting(job).TotalProcesses == 1, "normal job accounting");
            report("PASS normal completion: membership checked before resume; whole job reached zero active processes");
        }
        {
            auto job = make_job();
            auto root = spawn_self(L"--tree-exit", job);
            check_exit(root);
            expect(wait_active(job, 1) && accounting(job).TotalProcesses == 2, "descendant survived root outside accounting");
            terminate_job(job);
            report("PASS descendant containment: root exited, descendant remained in the job, then active count reached zero");
        }
        {
            auto job = make_job();
            auto root = spawn_self(L"--tree-wait", job);
            expect(wait_active(job, 2), "timeout fixture did not create two job members");
            expect(WaitForSingleObject(root, 75) == WAIT_TIMEOUT, "fixture failed to outlast the timeout");
            terminate_job(job);
            report("PASS timeout cleanup: two active processes before termination and zero afterward");
        }
        check_launcher_loss();
        return 0;
    } catch (const Failure& failure) {
        std::fprintf(stderr, "FAIL: %s (Win32 %lu)\n", failure.stage, failure.error);
        return 1;
    }
}
