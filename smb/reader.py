"""Read-only SMB access for one server folder, driven by JSON lines on stdin/stdout.

Kept deliberately gentle on the server:
  * one SMB session is reused; there is no login per poll
  * files are opened read-only with full sharing (read/write/delete), so VSM can always write to,
    rename and delete its logs, and every handle is closed again straight after the read
  * nothing here can write: no other operations exist

First line in:  {"host", "port", "username", "password", "folder"}   (stdin, so never visible in `ps`)
Then requests:  {"id", "op": "list"}  |  {"id", "op": "listAll"}  |  {"id", "op": "read", "name", "offset", "length"}
"""

import base64
import json
import logging
import ntpath
import sys

import smbclient
from smbprotocol.exceptions import SMBAuthenticationError, SMBException

logging.disable(logging.CRITICAL)
CONNECT_TIMEOUT = 8
MAX_SUBFOLDERS = 20

# NTSTATUS -> (kind, message). "auth" errors are not retried: repeats could lock the account.
STATUS = {
    0xC000006D: ("auth", "The server rejected the username or password"),
    0xC000006A: ("auth", "The server rejected the username or password"),
    0xC0000064: ("auth", "The server doesn't know this username"),
    0xC000006E: ("auth", "Windows won't let this account sign in (account restriction)"),
    0xC0000071: ("auth", "The account's password has expired"),
    0xC0000224: ("auth", "The account's password must be changed first"),
    0xC0000072: ("auth", "The account is disabled"),
    0xC0000234: ("auth", "The account is locked out"),
    0xC000015B: ("auth", "The account isn't allowed to sign in over the network"),
    0xC0000022: ("denied", "Signed in, but the account can't read this folder"),
    0xC00000CC: ("missing", "There is no share with that name on the server"),
    0xC0000225: ("missing", "There is no share or folder with that name on the server"),
    0xC000003A: ("missing", "The folder doesn't exist on the share"),
    0xC0000034: ("missing", "The folder or file doesn't exist"),
    0xC0000033: ("missing", "The folder name isn't valid"),
    0xC0000103: ("missing", "That path is a file, not a folder"),
    0xC0000043: ("locked", "VSM has the log locked against reading"),
}


def describe(exc):
    status = getattr(exc, "ntstatus", None) or getattr(exc, "status", None)
    if status in STATUS:
        return STATUS[status]
    if isinstance(exc, SMBAuthenticationError):
        # Raised from the underlying status when the server refused the login.
        cause = exc.__cause__ or exc.__context__
        inner = getattr(cause, "status", None)
        return STATUS.get(inner, ("auth", "The server refused the login"))
    text = str(exc)
    if "Failed to connect" in text or isinstance(exc, (ConnectionError, TimeoutError)):
        return ("unreachable", "Can't reach the server (check the address, and that SMB port 445 is open)")
    return ("other", text.splitlines()[0][:200] if text else type(exc).__name__)


def ms(dt):
    return int(dt.timestamp() * 1000)


class Folder:
    def __init__(self, cfg):
        self.cfg = cfg
        self.root = rf"\\{cfg['host']}\{cfg['folder']}"
        self.conn = {
            "username": cfg.get("username") or None,
            "password": cfg.get("password") or None,
            "port": cfg.get("port") or 445,
            "auth_protocol": "ntlm",
            "connection_timeout": CONNECT_TIMEOUT,
        }

    def scan(self, folder, pattern):
        files, folders = [], []
        path = ntpath.join(self.root, folder) if folder else self.root
        with smbclient.scandir(path, search_pattern=pattern, **self.conn) as it:
            for e in it:
                info = e.smb_info
                if e.is_dir():
                    folders.append(e.name)
                    continue
                name = f"{folder}/{e.name}" if folder else e.name
                created, written = ms(info.creation_time), ms(info.last_write_time)
                files.append({"name": name, "size": info.end_of_file, "created": created, "written": written})
        return files, folders

    def list(self, _req):
        return {"files": self.scan("", "*.log")[0]}

    def list_all(self, _req):
        """Old logs too: any file type (they may be zipped), and one level of folders."""
        files, folders = self.scan("", "*")
        for folder in folders[:MAX_SUBFOLDERS]:
            try:
                files += self.scan(folder, "*")[0]
            except (SMBException, OSError):
                pass  # not readable for this account
        return {"files": files}

    def read(self, req):
        path = ntpath.join(self.root, req["name"].replace("/", "\\"))
        try:
            f = smbclient.open_file(path, mode="rb", buffering=0, share_access="rwd", **self.conn)
        except OSError as exc:
            # Rotated away (or being deleted) between listing and reading.
            if getattr(exc, "ntstatus", None) in (0xC0000034, 0xC0000056):
                return {"missing": True}
            raise
        with f:
            # From the open itself. Directory listings can show a stale size while VSM is writing.
            size, created = f.fd.end_of_file, ms(f.fd.creation_time)
            want = max(0, min(req["length"], size - req["offset"]))
            data = bytearray()
            if want:
                f.seek(req["offset"])
            while len(data) < want:
                chunk = f.read(want - len(data))
                if not chunk:
                    break
                data += chunk
        return {"size": size, "created": created, "data": base64.b64encode(data).decode("ascii")}


def main():
    folder = Folder(json.loads(sys.stdin.readline()))
    ops = {"list": folder.list, "listAll": folder.list_all, "read": folder.read}
    for line in sys.stdin:
        req = json.loads(line)
        try:
            out = ops[req["op"]](req)
        except (SMBException, OSError, ValueError) as exc:
            kind, message = describe(exc)
            out = {"error": message, "kind": kind}
            if kind in ("other", "unreachable"):
                # The session may be dead; start clean next time.
                try:
                    smbclient.reset_connection_cache(fail_on_error=False)
                except Exception:
                    pass
        out["id"] = req["id"]
        sys.stdout.write(json.dumps(out) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
