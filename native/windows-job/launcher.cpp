#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <cwchar>
#include <string>
#include <vector>

namespace {
// Only the launcher emits these statuses; target exit codes are not passed through.
constexpr int unknown = 70, failed = 71, timed_out = 72, not_started = 73;
constexpr DWORD cleanup_ms = 3000, descendant_grace_ms = 500;
struct Handle {
    HANDLE value = nullptr;
    ~Handle() { if (value) CloseHandle(value); }
    Handle() = default;
    explicit Handle(HANDLE h) : value(h) {}
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
};
struct Attributes {
    std::vector<unsigned char> bytes;
    LPPROC_THREAD_ATTRIBUTE_LIST list = nullptr;
    ~Attributes() { if (list) DeleteProcThreadAttributeList(list); }
    bool init() {
        SIZE_T size = 0;
        InitializeProcThreadAttributeList(nullptr, 2, 0, &size);
        if (!size) return false;
        bytes.resize(size);
        const auto storage = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(bytes.data());
        if (!InitializeProcThreadAttributeList(storage, 2, 0, &size)) return false;
        list = storage;
        return true;
    }
};

// Quote for the Windows CRT argv parser, including quotes and trailing backslashes.
std::wstring quote(const wchar_t* arg) {
    std::wstring out = L"\"";
    size_t slashes = 0;
    for (; *arg; ++arg) {
        if (*arg == L'\\') { ++slashes; continue; }
        out.append(*arg == L'\"' ? 2 * slashes + 1 : slashes, L'\\');
        slashes = 0;
        out += *arg;
    }
    out.append(2 * slashes, L'\\');
    return out + L'\"';
}

bool empty_by(HANDLE job, ULONGLONG deadline) {
    for (;;) {
        JOBOBJECT_BASIC_ACCOUNTING_INFORMATION counts{};
        if (!QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &counts, sizeof(counts), nullptr)) return false;
        if (!counts.ActiveProcesses) return true;
        if (GetTickCount64() >= deadline) return false;
        Sleep(10);
    }
}

int finish(HANDLE job, int outcome) {
    if (!TerminateJobObject(job, 74)) return unknown;
    return empty_by(job, GetTickCount64() + cleanup_ms) ? outcome : unknown;
}

int launch(DWORD timeout, const wchar_t* executable, std::wstring command) {
    Handle job(CreateJobObjectW(nullptr, nullptr));
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (!job.value || !SetInformationJobObject(job.value, JobObjectExtendedLimitInformation, &limits, sizeof(limits))) return not_started;
    Attributes attributes;
    Handle input, output, errors;
    const auto duplicate = [](DWORD kind, Handle& copy) {
        return DuplicateHandle(GetCurrentProcess(), GetStdHandle(kind), GetCurrentProcess(), &copy.value, 0, TRUE, DUPLICATE_SAME_ACCESS);
    };
    if (!duplicate(STD_INPUT_HANDLE, input) || !duplicate(STD_OUTPUT_HANDLE, output) || !duplicate(STD_ERROR_HANDLE, errors)) return not_started;
    HANDLE pipes[] = {input.value, output.value, errors.value};
    if (!attributes.init() ||
        !UpdateProcThreadAttribute(attributes.list, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, pipes, sizeof(pipes), nullptr, nullptr) ||
        !UpdateProcThreadAttribute(attributes.list, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST, &job.value, sizeof(job.value), nullptr, nullptr)) return not_started;
    STARTUPINFOEXW startup{};
    startup.StartupInfo.cb = sizeof(startup);
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = input.value;
    startup.StartupInfo.hStdOutput = output.value;
    startup.StartupInfo.hStdError = errors.value;
    startup.lpAttributeList = attributes.list;
    PROCESS_INFORMATION pi{};
    if (!CreateProcessW(executable, command.data(), nullptr, nullptr, TRUE, CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT,
                        nullptr, nullptr, &startup.StartupInfo, &pi)) return not_started;
    Handle process(pi.hProcess), thread(pi.hThread);
    BOOL member = FALSE;
    if (!IsProcessInJob(process.value, job.value, &member) || !member) {
        // Never resume; the root handle identifies only the suspended child created above.
        TerminateProcess(process.value, 74);
        return unknown;
    }
    if (ResumeThread(thread.value) == DWORD(-1)) return finish(job.value, failed);
    const ULONGLONG deadline = GetTickCount64() + timeout;
    const DWORD waited = WaitForSingleObject(process.value, timeout);
    if (waited != WAIT_OBJECT_0) return finish(job.value, waited == WAIT_TIMEOUT ? timed_out : failed);
    DWORD code = 1;
    if (!GetExitCodeProcess(process.value, &code)) return finish(job.value, failed);
    const ULONGLONG grace = GetTickCount64() + descendant_grace_ms;
    if (!empty_by(job.value, deadline < grace ? deadline : grace)) {
        return finish(job.value, GetTickCount64() >= deadline ? timed_out : failed);
    }
    return code == 0 ? 0 : failed;
}
}

int wmain(int argc, wchar_t** argv) {
    if (argc < 3) return not_started;
    wchar_t* end = nullptr;
    const unsigned long timeout = std::wcstoul(argv[1], &end, 10);
    if (*end || timeout == 0 || timeout > 185000) return not_started;
    try {
        std::wstring command = quote(argv[2]);
        for (int i = 3; i < argc; ++i) command += L" " + quote(argv[i]);
        return launch(timeout, argv[2], std::move(command));
    } catch (...) { return unknown; }
}
