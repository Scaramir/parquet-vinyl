import ctypes as c
from ctypes import wintypes as w

class Limits(c.Structure):
    _fields_ = [
        ("process_time", c.c_longlong), ("job_time", c.c_longlong),
        ("flags", w.DWORD), ("min_ws", c.c_size_t), ("max_ws", c.c_size_t),
        ("processes", w.DWORD), ("affinity", c.c_size_t), ("priority", w.DWORD),
        ("scheduling", w.DWORD), ("io", c.c_ulonglong * 6),
        ("memory", c.c_size_t), ("job_memory", c.c_size_t),
        ("peak", c.c_size_t), ("job_peak", c.c_size_t),
    ]


def constrain_memory(mib):
    """Use a Windows Job Object to cap this probe's private committed memory."""
    kernel = c.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.restype = w.HANDLE
    job = w.HANDLE(kernel.CreateJobObjectW(None, None))
    limits = Limits(flags=0x100, memory=mib * 1024**2)
    if not kernel.SetInformationJobObject(job, 9, c.byref(limits), c.sizeof(limits)):
        raise c.WinError(c.get_last_error())
    if not kernel.AssignProcessToJobObject(job, w.HANDLE(-1)):
        raise c.WinError(c.get_last_error())
    print(f"Enforced process commit limit: {mib} MiB", flush=True)
