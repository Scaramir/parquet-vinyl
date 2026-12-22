"""Respect the CPUs assigned to the launcher, including restricted affinity masks."""

import logging
import os
import sys

logger = logging.getLogger(__name__)


def _windows_mask(new_mask: int | None = None) -> int:
    import ctypes as ct

    kernel = ct.WinDLL("kernel32", use_last_error=True)
    process = ct.c_void_p(-1)
    mask, system = ct.c_size_t(), ct.c_size_t()
    if new_mask is not None:
        if not kernel.SetProcessAffinityMask(process, ct.c_size_t(new_mask)):
            raise ct.WinError(ct.get_last_error())
    if not kernel.GetProcessAffinityMask(process, ct.byref(mask), ct.byref(system)):
        raise ct.WinError(ct.get_last_error())
    return mask.value


def _available() -> list[int]:
    try:
        if sys.platform == "win32":
            mask = _windows_mask()
            return [i for i in range(mask.bit_length()) if mask & (1 << i)]
        if hasattr(os, "sched_getaffinity"):
            return sorted(os.sched_getaffinity(0))
    except OSError:
        logger.exception("Could not read CPU affinity")
    return list(range(getattr(os, "process_cpu_count", os.cpu_count)() or 1))


CPUS = _available()
CPU_LIMIT = max(1, len(CPUS) // 2)


def limit_process() -> None:
    """Pin the desktop launcher before it creates workers or imports Polars."""
    selected = CPUS[:CPU_LIMIT]
    try:
        if sys.platform == "win32":
            _windows_mask(sum(1 << i for i in selected))
        elif hasattr(os, "sched_setaffinity"):
            os.sched_setaffinity(0, selected)
        else:
            logger.warning("Process affinity unavailable, limiting Polars workers only")
    except OSError:
        logger.exception("Cannot set CPU affinity, limiting Polars workers only")
