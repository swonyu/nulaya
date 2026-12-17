"""Keep a new-session child waitable until its process group is cleaned up.

Popen.wait(), poll() and communicate() reap the group leader. After that, its
numeric PID can be reused as an unrelated process group's ID. WNOWAIT lets us
observe completion without surrendering that identity before the last signal.
"""

import os
import signal
import subprocess
import time


class ProcessOwnershipLost(RuntimeError):
    """The group leader was reaped before its group could be cleaned up."""


def require_waitid():
    required = ("waitid", "P_PID", "WEXITED", "WNOHANG", "WNOWAIT",
                "CLD_EXITED", "CLD_KILLED", "CLD_DUMPED")
    if any(not hasattr(os, name) for name in required):
        raise RuntimeError("Native runners require Python with Darwin os.waitid/WNOWAIT; "
                           "use the installed /opt/homebrew/bin/python3 or put /opt/homebrew/bin first in PATH.")


def peek_exit(process):
    """Return the owned leader's exit event without reaping it, or None if live."""
    require_waitid()
    if process.returncode is not None:
        raise ProcessOwnershipLost("Process group leader was already reaped.")
    try:
        return os.waitid(os.P_PID, process.pid, os.WEXITED | os.WNOHANG | os.WNOWAIT)
    except ChildProcessError as error:
        raise ProcessOwnershipLost("Process group leader is no longer our waitable child.") from error


def wait_exit(process, timeout):
    """Wait for the leader, retaining its PID until stop_group sends all signals."""
    deadline = time.monotonic() + timeout
    while True:
        status = peek_exit(process)
        if status is not None:
            return status
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return None
        time.sleep(min(0.05, remaining))


def observed_returncode(process):
    """Read an emulator's status without Popen.poll() reaping its group leader."""
    status = peek_exit(process)
    if status is None:
        return None
    if status.si_code == os.CLD_EXITED:
        return status.si_status
    if status.si_code in (os.CLD_KILLED, os.CLD_DUMPED):
        return -status.si_status
    raise RuntimeError(f"Unexpected child exit event: {status.si_code}.")


def stop_group(process, term_grace=8, reap_timeout=5):
    """Signal only a group whose leader remains our unreaped child, then reap."""
    if process is None:
        return False
    try:
        exited = peek_exit(process)
    except ProcessOwnershipLost:
        return False
    try:
        os.killpg(process.pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    except PermissionError:
        # Darwin can report EPERM for a group containing only the exited
        # leader. A live child with EPERM is a real cleanup failure.
        if exited is None:
            raise
    if exited is None:
        try:
            exited = wait_exit(process, term_grace)
        except ProcessOwnershipLost:
            return False
    # No wait()/poll()/communicate() has reaped the leader. Check again before
    # the final group signal; a lost child must never be addressed by old PID.
    try:
        peek_exit(process)
    except ProcessOwnershipLost:
        return False
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    except PermissionError:
        if exited is None:
            raise
    process.wait(timeout=reap_timeout)
    return True
