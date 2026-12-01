from __future__ import annotations

import argparse
from collections import Counter
from contextlib import contextmanager, nullcontext
from datetime import datetime, timezone
import hashlib
from http.client import HTTPException
from io import BytesIO
import json
import os
from pathlib import Path
import re
import stat
import tempfile
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZipFile


DEFAULT_MAX_BYTES = 16 * 1024 * 1024
SOURCE_PATH = "/api/contacts/phonebook/yealink"
PHONE_FIELDS = tuple(f"Phone{i}" for i in range(1, 7))


class PublishError(Exception):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, new_url):
        return None


def fetch_export(url: str, token: str, byte_limit: int) -> bytes:
    address = urlsplit(url)
    if (
        address.scheme != "https" or not address.hostname or address.path != SOURCE_PATH
        or address.username is not None or address.query or address.fragment
        or any(character.isspace() for character in url)
    ):
        raise PublishError("source_url_invalid")
    request = Request(url, headers={
        "X-Phonebook-Token": token,
        "Accept": "text/xml, application/xml",
        "Cache-Control": "no-cache",
    })
    try:
        with build_opener(NoRedirect()).open(request, timeout=20) as response:
            if response.status != 200 or response.headers.get_content_type() not in ("text/xml", "application/xml"):
                raise PublishError("source_response_invalid")
            data = response.read(byte_limit + 1)
    except HTTPError as error:
        raise PublishError(f"source_http_{error.code}") from None
    except (URLError, OSError, HTTPException):
        raise PublishError("source_unavailable") from None

    if len(data) > byte_limit:
        raise PublishError("source_too_large")
    return data


def parse_book(data: bytes, error: str) -> ET.Element:
    try:
        text = data.decode("utf-8-sig")
        if "<!DOCTYPE" in text or "<!ENTITY" in text:
            raise PublishError(error)
        return ET.fromstring(text)
    except (UnicodeError, ET.ParseError):
        raise PublishError(error) from None


def book_menu(root: ET.Element, error: str) -> ET.Element:
    titles = root.findall("Title")
    menus = root.findall("Menu")
    if root.tag != "YealinkIPPhoneBook" or len(titles) > 1 or len(menus) != 1 or len(root) != len(titles) + 1:
        raise PublishError(error)
    menu = menus[0]
    if set(menu.attrib) != {"Name"} or not menu.get("Name"):
        raise PublishError(error)
    if any(unit.tag != "Unit" or len(unit) or not unit.get("Name") for unit in menu):
        raise PublishError(error)
    return menu


def destination_layout(data: bytes) -> tuple[ET.Element, ET.Element | None]:
    root = parse_book(data, "destination_xml_invalid")
    if root.tag == "YealinkIPPhoneBook":
        return root, book_menu(root, "destination_schema_unknown")
    titles = root.findall("Title")
    if root.tag != "YealinkIPPhoneDirectory" or len(titles) > 1 or any(
        entry.tag != "Title" and (
            entry.tag != "DirectoryEntry" or len(entry.findall("Name")) != 1
            or not entry.findall("Telephone")
            or any(field.tag not in ("Name", "Telephone") or len(field) for field in entry)
        )
        for entry in root
    ):
        raise PublishError("destination_schema_unknown")
    return root, None


def contact_rows(root: ET.Element, menu: ET.Element | None) -> Counter:
    if menu is not None:
        return Counter(
            (unit.get("Name"), tuple(unit.attrib[field] for field in PHONE_FIELDS if unit.get(field)))
            for unit in menu
        )
    return Counter(
        (entry.findtext("Name"), tuple(field.text for field in entry.findall("Telephone")))
        for entry in root.findall("DirectoryEntry")
    )


def render_replacement(stored: ET.Element, menu: ET.Element | None, export: bytes) -> tuple[bytes, int]:
    source = book_menu(parse_book(export, "source_xml_invalid"), "source_schema_unknown")
    target = menu if menu is not None else stored
    target[:] = [] if menu is not None else stored.findall("Title")
    for unit in source:
        phones = [unit.get(field, "") for field in PHONE_FIELDS if unit.get(field)]
        if not phones or any(re.fullmatch(r"[0-9]+", number) is None for number in phones):
            raise PublishError("source_phone_invalid")
        if menu is not None:
            menu.append(unit)
        else:
            entry = ET.SubElement(stored, "DirectoryEntry")
            ET.SubElement(entry, "Name").text = unit.attrib["Name"]
            for phone in phones:
                ET.SubElement(entry, "Telephone").text = phone

    ET.indent(stored)
    return ET.tostring(stored, encoding="utf-8", xml_declaration=True) + b"\n", len(source)


def read_token(private_dir: Path) -> str:
    token_file = private_dir / "publisher-token"
    info = token_file.lstat()
    if not stat.S_ISREG(info.st_mode) or (os.name == "posix" and stat.S_IMODE(info.st_mode) & 0o077):
        raise PublishError("token_file_not_private")
    with token_file.open("rb") as stream:
        raw_token = stream.read(513)
    token = raw_token.decode("ascii", errors="replace").strip()
    if len(raw_token) > 512 or re.fullmatch(r"[!-~]+", token) is None:
        raise PublishError("token_invalid")
    return token


@contextmanager
def publish_lock(private_dir: Path):
    with (private_dir / "publish.lock").open("a+b") as lock:
        try:
            if os.name == "nt":
                import msvcrt

                if lock.tell() == 0:
                    lock.write(b"\0")
                    lock.flush()
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise PublishError("publish_in_progress") from None
        yield


def snapshot_key(info: os.stat_result) -> tuple[int, ...]:
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def read_destination(target: Path, byte_limit: int) -> tuple[bytes, os.stat_result]:
    if not target.is_absolute():
        raise PublishError("destination_path_not_absolute")
    if byte_limit < 1:
        raise PublishError("byte_limit_invalid")
    info = target.lstat()
    if not stat.S_ISREG(info.st_mode):
        raise PublishError("destination_must_be_existing_xml")
    if info.st_size > byte_limit:
        raise PublishError("destination_too_large")
    with target.open("rb") as stream:
        if not os.path.samestat(os.fstat(stream.fileno()), info):
            raise PublishError("destination_changed")
        data = stream.read(byte_limit + 1)
    if len(data) > byte_limit:
        raise PublishError("destination_too_large")
    if snapshot_key(target.lstat()) != snapshot_key(info):
        raise PublishError("destination_changed")
    return data, info


def inspect_destination(target: Path, byte_limit: int) -> dict:
    data, _ = read_destination(target, byte_limit)
    digest = hashlib.sha256(data).hexdigest()
    if data.startswith(b"PK\x03\x04"):
        try:
            with ZipFile(BytesIO(data)) as package:
                workbook_parts = {"[Content_Types].xml", "xl/workbook.xml"}
                if workbook_parts.issubset(package.namelist()):
                    return dict(status="unsupported", format="xlsx-package", sha256=digest)
        except BadZipFile:
            raise PublishError("destination_archive_invalid") from None
    if data.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"):
        return dict(status="unsupported", format="office-binary-container", sha256=digest)
    root, menu = destination_layout(data)
    count = len(menu) if menu is not None else len(root.findall("DirectoryEntry"))
    return dict(status="inspected", format=root.tag, contacts=count, sha256=digest)


def atomic_write(path: Path, data: bytes, previous: os.stat_result | None = None) -> None:
    fd, name = tempfile.mkstemp(prefix=".phonebook-", suffix=".tmp", dir=path.parent)
    pending = Path(name)
    try:
        with os.fdopen(fd, "wb") as output:
            output.write(data)
            output.flush()
            if previous is not None and os.name == "posix":
                created = os.fstat(output.fileno())
                if (created.st_uid, created.st_gid) != (previous.st_uid, previous.st_gid):
                    os.fchown(output.fileno(), previous.st_uid, previous.st_gid)
                os.fchmod(output.fileno(), stat.S_IMODE(previous.st_mode))
            os.fsync(output.fileno())
        if previous is not None and snapshot_key(path.lstat()) != snapshot_key(previous):
            raise PublishError("destination_changed")
        os.replace(pending, path)
    finally:
        pending.unlink(missing_ok=True)


def run(source_url: str, target: Path, private_dir: Path, site_root: Path, publish: bool, byte_limit: int) -> dict:
    private_dir = private_dir.resolve(strict=True)
    site_root = site_root.resolve(strict=True)
    if not private_dir.is_dir() or not site_root.is_dir() or private_dir.is_relative_to(site_root):
        raise PublishError("private_directory_invalid")
    if os.name == "posix" and stat.S_IMODE(private_dir.stat().st_mode) & 0o077:
        raise PublishError("private_directory_permissions")
    if not target.is_absolute() or target.suffix.lower() != ".xml" or target.resolve().is_relative_to(private_dir):
        raise PublishError("destination_must_be_existing_xml")
    if byte_limit < 1:
        raise PublishError("byte_limit_invalid")

    token = read_token(private_dir)
    with publish_lock(private_dir) if publish else nullcontext():
        existing, info = read_destination(target, byte_limit)
        destination, menu = destination_layout(existing)
        previous_rows = contact_rows(destination, menu)
        book, count = render_replacement(destination, menu, fetch_export(source_url, token, byte_limit))
        if len(book) > byte_limit:
            raise PublishError("replacement_too_large")
        if snapshot_key(target.lstat()) != snapshot_key(info):
            raise PublishError("destination_changed")
        next_rows = contact_rows(destination, menu)

        status = "checked"
        if publish and existing == book:
            status = "unchanged"
        elif publish:
            atomic_write(private_dir / "previous-book.xml", existing)
            atomic_write(target, book, info)
            status = "published"

    return dict(
        status=status,
        format=destination.tag,
        contacts=count,
        previousContacts=sum(previous_rows.values()),
        added=sum((next_rows - previous_rows).values()),
        removed=sum((previous_rows - next_rows).values()),
        previousSha256=hashlib.sha256(existing).hexdigest(),
        sha256=hashlib.sha256(book).hexdigest(),
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate and refresh an existing Yealink phonebook.")
    parser.add_argument("--source-url")
    parser.add_argument("--target", type=Path, required=True)
    parser.add_argument("--site-root", type=Path)
    parser.add_argument("--private-dir", type=Path)
    parser.add_argument("--max-bytes", type=int, default=DEFAULT_MAX_BYTES)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--inspect", action="store_true", help="Identify the local file format without contacting CRM.")
    mode.add_argument("--publish", action="store_true", help="Replace the existing file after validation.")
    args = parser.parse_args()
    source_args = (args.source_url, args.private_dir, args.site_root)
    if args.inspect and any(value is not None for value in source_args):
        parser.error("--inspect accepts only --target and --max-bytes")
    if not args.inspect and not all(source_args):
        parser.error("--source-url, --private-dir and --site-root are required outside --inspect")

    code = 0
    try:
        if args.inspect:
            result = inspect_destination(args.target, args.max_bytes)
            code = 1 if result["status"] == "unsupported" else 0
        else:
            result = run(args.source_url, args.target, args.private_dir, args.site_root, args.publish, args.max_bytes)
    except PublishError as error:
        result = dict(status="error", error=str(error))
        code = 1
    except (OSError, ValueError):
        result = dict(status="error", error="filesystem_or_configuration")
        code = 1
    result["at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    print(json.dumps(result))
    return code


if __name__ == "__main__":
    raise SystemExit(main())
